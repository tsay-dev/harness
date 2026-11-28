//  suite — 完了の判定が実行する検査の並び（共有の部品。単独では実行しない）
//
//  Stop フック（harness verify --hook）と、CI・手元から呼ぶ harness verify が、同じ並びを同じ規則で実行する。
//  検査の並びを 2 か所に書くと、フックで通って CI で落ちる（またはその逆の）食い違いになる。
//
//  検査の並び（level で、どこまで実行するかを選ぶ）:
//    level lint 以上（読むだけ。利用プロジェクトのコマンドは実行しない）
//      1. lint config                  設定の形（ルートで 1 回。unit の設定も lint config が読む）
//      2. lint spec                    仕様の文書の書式と状態の決まり
//      3. lint refs                    仕様・コード・テストの ID の紐づき
//         lint entry                   テストの入口が、本番と同じ組み立てを呼んでいるか
//         lint comments                宣言した範囲のコードに、残してよいもの以外のコメントが無いか（ADR-0084）
//         lint entries                 commands.list_entries がコマンドでないとき（未宣言・none・形の誤り）は、ここで読むだけの判定をする
//                                      （none にできるのは、撤回されていない UC の fixed の契約に inbound の操作が無い間だけ）
//      commands の宣言の検査（typecheck / lint / test / system は、コマンドか理由付きの none が必須）
//    level fast 以上
//      4. commands.list_entries → lint entries
//                                      アプリの入口の一覧をコマンドに出させ、契約と突き合わせる（契約に無い入口・入口の無い操作）。
//                                      lint entries は読むだけなので、コマンドはここで実行し、標準出力を一時ファイルに書いて渡す
//         run cases                    契約の実例を実装に当てて実行する
//      5. commands.typecheck → lint → test → lint coverage（test が書いた実行の記録で、どのテストからも
//         実行されなかったソースが無いか）→ commands.extra の各コマンド（書いた順）
//    level full
//      6. commands.system              シナリオテスト全件
//    5〜6 の後
//      7. rules の反例                  設定の rules の各項目の反例（counterexample.file）を、決まった場所（as）に一時的に置いて、
//                                      check のコマンドをもう一度実行し、落ちることと、出力に反例の場所が出ることを確かめる（ADR-0083）。
//                                      check のコマンドが通っていないとき、level が届かないときは、実行せずに skip として表示する
//  1〜4 は全部実行して失敗を集める。5〜6 は、最初の失敗で止める（型が通らないのにテストを回しても意味がない）。
//  読むだけの同梱の検査（lint config・lint spec・lint refs・lint entry・lint comments と、一覧を渡さない lint entries）は、
//  同時に動かす（--jobs。既定は CPU の数）。結果は呼んだ順に並べるので、表示・失敗の一覧・終了コードは、1 つずつ実行したときと同じ。
//  利用プロジェクトのコマンドと、その結果を読む検査（list_entries → lint entries、run cases、typecheck 以降、rules の反例）は、
//  それまでに始めた検査が全部終わってから、1 つずつ実行する（ADR-0085）。
//  level で実行しなかった検査は、skip として理由と一緒に返す（黙って省かない）。
//
//  monorepo（設定の git.units = { 単位名: ディレクトリ }）:
//    2〜6 を unit ごとに、<dir>/harness.config.json と <dir>/docs で実行する。commands は unit の設定のものを、
//    unit のディレクトリで実行する。ルートの設定に commands があれば、最後にルートで実行する（無くてもよい）。
//    docs も設定も持たない unit は「docs なし」と表示するだけ。docs を持つのに設定が無い unit は失敗。
//    only（--unit）で名前を挙げたら、その unit だけを検査する（ルートの commands は実行しない）。
//
//  コマンドは、設定に宣言されたものしか実行しない。推測・発明はしない。
//  制限時間を過ぎたコマンドは、プロセスグループごと止める（シェルの子として動くテストランナーを残さない）。

import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { commandFile } from "./command-file.mjs";
import { CONFIG_FILE, renamedConfigHint } from "./config.mjs";
import { goalsRootOf } from "./spec-tree.mjs";

export const LEVELS = ["lint", "fast", "full"];
export const COMMAND_KEYS = ["typecheck", "lint", "test", "system"];
//  検査の並びが実行するコマンド。ファイルの場所は、コマンドの語から決まる（command-file.mjs）。
//  検査の指紋にも入れる（コマンドのファイルが変われば、同じツリーでも結果が変わる。共有の処理 _shared/*.mjs は、指紋を作る側が足す）
export const SUITE_COMMANDS = ["lint config", "lint spec", "lint refs", "lint entry", "lint comments", "lint entries", "lint coverage", "run cases"];
export const suiteCommandFiles = (toolsDir) => SUITE_COMMANDS.map((c) => commandFile(toolsDir, c.split(" ")));

const MAX_OUTPUT = 8 * 1024 * 1024; //  1 つの検査の出力のうち、覚えておく末尾の量
const posix = process.platform !== "win32";

//  ---- 設定 ------------------------------------------------------------------

//  読めなければ { error }。無ければ { missing: true }
export function readConfig(path) {
	if (!existsSync(path)) return { missing: true };
	try {
		const cfg = JSON.parse(readFileSync(path, "utf8"));
		if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return { error: `${path}: 最上位が JSON のオブジェクトでない` };
		return { cfg };
	} catch (e) {
		return { error: `${path}: JSON として読めない（${e.message}）` };
	}
}

const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

//  git.units（{ 単位名: ディレクトリ }）。無ければ null
export function unitsOf(cfg) {
	const u = cfg?.git?.units;
	return isMap(u) && Object.keys(u).length > 0 ? u : null;
}

//  monorepo の unit の docs のフォルダ（絶対パス）。<unit のディレクトリ>/docs に固定する（--docs はルートの docs だけに効く）。
//  verify（検査の並び）と guard が同じものを使う（unit ごとに別の場所を見ないように）
export const unitDocsOf = (unitRoot) => join(unitRoot, "docs");

const isNone = (v) => isMap(v) && "none" in v;

//  coverage が none でなく宣言されているか
const declaresCoverage = (cfg) => cfg && isMap(cfg.coverage) && !isNone(cfg.coverage);

//  tests が none でなく宣言されているか
const declaresTests = (cfg) => cfg && cfg.tests !== undefined && !isNone(cfg.tests);

//  commands の宣言を検査する。戻り: { keys: { k: { cmd } | { none: 理由 } | { error } }, extra: [{ name, cmd }], extraError }
function readCommands(cfg, testsDeclared) {
	const commands = isMap(cfg.commands) ? cfg.commands : null;
	const keys = {};
	for (const k of COMMAND_KEYS) {
		const v = commands ? commands[k] : undefined;
		if (v === undefined) keys[k] = { error: `commands.${k} が宣言されていない（無いなら none に理由を書く: "${k}": { "none": "<理由>" }）` };
		else if (typeof v === "string" && v.trim()) keys[k] = { cmd: v };
		else if (isNone(v)) {
			if (typeof v.none !== "string" || !v.none.trim()) keys[k] = { error: `commands.${k} の none に理由が無い（{ "none": "<理由>" }）` };
			else if (k === "test" && testsDeclared)
				keys[k] = { error: `commands.test は none にできない（${CONFIG_FILE} が tests を宣言している。テストがあるなら実行するコマンドを書く）` };
			else keys[k] = { none: v.none };
		} else keys[k] = { error: `commands.${k} は文字列のコマンドか { "none": "<理由>" }（実際: ${JSON.stringify(v)}）` };
	}
	const extra = [];
	let extraError = null;
	const x = commands ? commands.extra : undefined;
	if (x !== undefined) {
		if (!isMap(x)) extraError = `commands.extra は { "<名前>": "<コマンド>" } で書く（実際: ${JSON.stringify(x)}）`;
		else
			for (const [name, cmd] of Object.entries(x)) {
				if (name.startsWith("_")) continue; //  説明の欄
				if (typeof cmd === "string" && cmd.trim()) extra.push({ name, cmd });
				else extraError ??= `commands.extra.${name} は文字列のコマンドで書く（実際: ${JSON.stringify(cmd)}）`;
			}
	}
	return { keys, extra, extraError };
}

//  rules のうち、反例を実行で確かめられる形の項目: [{ name, check, file, as, expect }]。形の誤りは lint config（K2）が報告するので、ここでは読める分だけ使う
const isText = (v) => typeof v === "string" && v.trim() !== "";
function readRules(cfg) {
	if (!isMap(cfg.rules)) return [];
	const out = [];
	for (const [name, r] of Object.entries(cfg.rules)) {
		const ce = isMap(r) ? r.counterexample : null;
		if (!isMap(ce) || !isText(r.check) || !isText(ce.file) || !isText(ce.as)) continue;
		out.push({ name, check: r.check, file: ce.file, as: ce.as, expect: isText(ce.expect) ? ce.expect : null });
	}
	return out;
}
const outsideOf = (root, p) => {
	const r = relative(root, p);
	return r === "" || r === ".." || r.startsWith(`..${sep}`) || isAbsolute(r);
};

//  ---- 検査の実行 ------------------------------------------------------------

//  実行中のコマンド（プロセスグループの先頭）と、その打ち切りの関数（コマンド自身が終わっているのに、孫が出力の口を握って戻らないときに使う）。
//  読むだけの同梱の検査は同時に複数動くので、全部を覚えておく。止められたら、これを全部止めてから自分も止まる
const running = new Map(); //  child -> abort
const killTree = (child) => {
	try {
		if (posix && child.pid) process.kill(-child.pid, "SIGKILL");
		else child.kill("SIGKILL");
	} catch {
		try {
			child.kill("SIGKILL");
		} catch {}
	}
};
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];
let stopBy = null;
const onStop = (sig) => {
	stopBy ??= sig;
	if (running.size) {
		for (const [child, abort] of [...running]) {
			killTree(child);
			abort();
		}
	} else stopSelf();
};
//  検査の途中で作った一時フォルダと、プロジェクトの中に一時的に置いた反例。止められたときは finally に戻らないので、ここから消す
const tempDirs = new Set();
function stopSelf() {
	for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
	for (const s of STOP_SIGNALS) process.removeListener(s, onStop);
	process.kill(process.pid, stopBy);
}
let listening = false;
function listen() {
	if (listening) return;
	listening = true;
	for (const s of STOP_SIGNALS) process.on(s, onStop);
}

//  1 ステップ実行。戻り: { name, ok, code, signal, timedOut, output }
function runStep(name, cmd, cwd, timeoutSec) {
	listen();
	return new Promise((done) => {
		let output = "";
		let timedOut = false;
		const child = spawn(cmd, { cwd, shell: true, stdio: ["ignore", "pipe", "pipe"], detached: posix });
		const keep = (chunk) => {
			output += chunk;
			if (output.length > MAX_OUTPUT * 2) output = output.slice(-MAX_OUTPUT);
		};
		child.stdout.setEncoding("utf8").on("data", keep);
		child.stderr.setEncoding("utf8").on("data", keep);
		//  制限時間 0 は「制限なし」。setTimeout が扱える上限（約 24 日）を超える値は上限に丸める
		const timer =
			timeoutSec > 0
				? setTimeout(() => {
						timedOut = true;
						killTree(child);
						abort();
					}, Math.min(timeoutSec * 1000, 2 ** 31 - 1))
				: null;
		let spawnError = null;
		let finished = false;
		let exited = null; //  コマンド自身が終わっていれば { code, signal }
		const finish = (code, signal) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			running.delete(child);
			if (stopBy) {
				if (running.size === 0) stopSelf(); //  止められた。続きを実行しない（同時に動いているものが全部終わってから）
				return;
			}
			if (spawnError) output += `\n${spawnError.message}`;
			done({ name: timedOut ? `timeout:${name}` : name, ok: !timedOut && !spawnError && code === 0, code, signal, timedOut, output });
		};
		child.on("error", (e) => {
			spawnError = e;
		});
		child.on("close", finish);
		//  コマンドが、プロセスグループを抜けた孫（setsid したデーモンなど）を残していると、孫が出力の口を
		//  握ったままになり close が来ない。止めたとき（制限時間・停止）は、コマンド自身が終わっていれば、
		//  口を閉じて打ち切る。コマンドが先に終わっていた場合も、後から止めた時点で打ち切る
		const abort = () => {
			if (!exited) return;
			child.stdout.destroy();
			child.stderr.destroy();
			finish(exited.code, exited.signal);
		};
		running.set(child, abort);
		child.on("exit", (code, signal) => {
			exited = { code, signal };
			if (timedOut || stopBy) abort();
		});
	});
}

//  同時に動かす数を limit までに抑えて実行する関数を作る。止められた後は、待っている検査を始めない
//  （止められた検査は結果を返さないので、次を始める処理に進まない）
function poolOf(limit) {
	let active = 0;
	const waiting = [];
	return (start) =>
		new Promise((done) => {
			const go = () => {
				active++;
				start().then((r) => {
					active--;
					waiting.shift()?.();
					done(r);
				});
			};
			if (active < limit) go();
			else waiting.push(go);
		});
}

//  実行せずに失敗にする項目（設定の誤り・欠落）
const configFailure = (name, output) => ({ name, ok: false, code: null, signal: null, timedOut: false, config: true, output });

export const tailLines = (text, n) => {
	const lines = text.replace(/\s+$/, "").split(/\r?\n/);
	return lines.slice(Math.max(0, lines.length - n));
};

//  検査を実行する。
//    root: プロジェクトのルート / configPath: ルートの設定 / loaded: readConfig(configPath) の結果
//    opts: { docs, timeout, level, jobs: 読むだけの検査を同時に動かす数（省略すると CPU の数）, only: [unit の名前], ignoreLegacyLayout: 旧レイアウトが残っていても続ける（lint spec へ渡す。移行中だけ） }
//  戻り: { failures, skipped, notes, ran, outputs }
export async function runSuite(root, opts, toolsDir, configPath, loaded) {
	const q = (p) => `"${p.replace(/"/g, '\\"')}"`;
	const level = LEVELS.indexOf(opts.level ?? "full");
	const failures = [];
	const skipped = [];
	//  表示は判定が終わってから呼び出し側が出す（フックの解放時は、stdout を systemMessage の JSON だけにするため）
	const notes = [];
	//  実行した検査の出力（通ったものも）。verify --verbose が、警告などを CI のログに出すのに使う
	const outputs = [];
	let ran = 0;
	//  読むだけの同梱の検査（readOnly）は待たずに始め、opts.jobs（既定は CPU の数）まで同時に動かす。結果は、呼んだ順に failures と outputs へ入れる
	//  （表示と終了コードを、1 つずつ実行したときと同じにする）。利用プロジェクトのコマンドは、それまでに始めた検査が
	//  全部終わってから 1 つずつ実行する（コマンドが書き換えたファイルを、後の検査が読む順序を変えない）
	const pooled = poolOf(Number.isInteger(opts.jobs) && opts.jobs > 0 ? opts.jobs : Math.max(1, availableParallelism()));
	const queue = []; //  呼んだ順の、結果を入れる関数の Promise
	const settle = async () => {
		while (queue.length) (await queue.shift())();
	};
	const record = (r) => {
		outputs.push({ name: r.name, ok: r.ok, output: r.output });
		if (!r.ok) failures.push(r);
	};
	const run = async (name, cmd, cwd = root, readOnly = false) => {
		ran++;
		if (readOnly) {
			queue.push(pooled(() => runStep(name, cmd, cwd, opts.timeout)).then((r) => () => record(r)));
			return;
		}
		await settle();
		const r = await runStep(name, cmd, cwd, opts.timeout);
		record(r);
		return r.ok;
	};
	const fail = (name, output) => {
		ran++;
		const f = configFailure(name, output);
		queue.push(Promise.resolve(() => failures.push(f)));
	};
	const skip = (name, why) => {
		skipped.push(name);
		notes.push(`[verify] skip: ${why}`);
	};
	const tool = (command) => q(commandFile(toolsDir, command.split(" ")));
	const specLint = (label, docsDir) => run(`lint spec${label}`, `node ${tool("lint spec")} --docs ${q(docsDir)}${opts.ignoreLegacyLayout ? " --ignore-legacy-layout" : ""}`, root, true);

	const { cfg } = loaded;
	if (loaded.missing) {
		//  設定が無いことは「検査しない理由」ではなく失敗（紐づきの検査は黙って省かない / ADR-0056）
		await specLint("", resolve(root, opts.docs));
		fail(
			"lint refs",
			`${CONFIG_FILE} が無い。紐づきの検査は省略できない（ADR-0056）。templates/develop/${CONFIG_FILE} から置き、対象が無い範囲は { "none": "<理由>" } と宣言する${renamedConfigHint(configPath)}`,
		);
		await settle();
		return { failures, skipped, notes, ran, outputs };
	}
	if (loaded.error) {
		await specLint("", resolve(root, opts.docs));
		fail("config", `${loaded.error}。${CONFIG_FILE} を直す（検査の範囲とコマンドを読めないので、紐づきの検査と commands を実行できない）`);
		await settle();
		return { failures, skipped, notes, ran, outputs };
	}

	//  1. 設定の形（unit の設定も lint config が読む）
	run("lint config", `node ${tool("lint config")} --config ${q(configPath)}`, root, true);

	//  2〜4 を 1 組の docs / 設定に対して実行する（失敗を集める）
	const checkDocs = async (label, unitRoot, docsDir, cfgPath, unitCfg) => {
		//  lint spec・run cases には docs のフォルダを、lint refs・lint entry・lint entries には設定を渡す。2 つが別の木を指していれば、
		//  コマンドごとに別の契約を読むので、検査を実行せずに失敗にする（根の決め方は tools/_shared/spec-tree.mjs）
		const tree = goalsRootOf({ docsDir, hostRoot: unitRoot, cfg: unitCfg });
		if (tree.error) {
			fail(`config${label}`, `${tree.error}（${cfgPath}）`);
			return;
		}
		await specLint(label, docsDir);
		run(`lint refs${label}`, `node ${tool("lint refs")} --root ${q(unitRoot)} --config ${q(cfgPath)}`, root, true);
		run(`entry${label}`, `node ${tool("lint entry")} --root ${q(unitRoot)} --config ${q(cfgPath)}`, root, true);
		run(`comments${label}`, `node ${tool("lint comments")} --root ${q(unitRoot)} --config ${q(cfgPath)}`, root, true);
		//  入口の一覧と契約の突き合わせ。一覧を出すコマンドは利用プロジェクトのものなので、level fast 以上でだけ実行する。
		//  コマンドでない宣言（未宣言・none・形の誤り）は、lint entries が読むだけで判定できるので、level によらず渡す
		const entriesCheck = `node ${tool("lint entries")} --root ${q(unitRoot)} --config ${q(cfgPath)}`;
		const listCmd = isMap(unitCfg.commands) ? unitCfg.commands.list_entries : undefined;
		if (typeof listCmd !== "string" || !listCmd.trim()) run(`entries${label}`, entriesCheck, root, true);
		else if (level < 1) skip(`entries${label}`, `entries${label}（--level lint では、入口の一覧を出すコマンド commands.list_entries を実行しない）`);
		else {
			//  一覧は標準出力だけを受け取る（標準エラーは、失敗したときの表示に残す）。置き場はプロジェクトの外（ツリーを変えない）
			const dir = mkdtempSync(join(tmpdir(), "harness-entries-"));
			tempDirs.add(dir);
			const listFile = join(dir, "entries.jsonl");
			//  コマンドの後ろに改行を置く（末尾が「# コメント」でも、閉じ括弧とリダイレクトがコメントに飲まれない）。
			//  「a | b」の左側の失敗を見逃さないよう、シェルが対応していれば pipefail を付ける（対応していないシェルで
			//  set -o pipefail をそのまま実行すると、シェルごと止まるので、先にサブシェルで試す）。
			//  対応していないシェル（古い dash など）では、左側の失敗は終了コードに出ない。fixed の契約に inbound の操作があれば、空の一覧は E4、途中までの一覧は E2 が見る（無い間は、空の一覧も通る）
			const wrapped = posix
				? `(set -o pipefail) 2>/dev/null && set -o pipefail\n(\n${listCmd}\n) > ${q(listFile)}`
				: `(${listCmd}) > ${q(listFile)}`;
			try {
				if (await run(`list_entries${label}`, wrapped, unitRoot)) await run(`entries${label}`, `${entriesCheck} --from ${q(listFile)}`);
			} finally {
				rmSync(dir, { recursive: true, force: true });
				tempDirs.delete(dir);
			}
		}
		if (level >= 1) await run(`run cases${label}`, `node ${tool("run cases")} --root ${q(unitRoot)} --config ${q(cfgPath)} --docs ${q(docsDir)}`);
		else skip(`run cases${label}`, `run cases${label}（--level lint では実行しない）`);
	};

	//  5〜6: commands の宣言（欠落・型の誤りは失敗）と実行
	const runCommands = async (label, cwd, unitCfg, cfgPath) => {
		const { keys, extra, extraError } = readCommands(unitCfg, declaresTests(unitCfg));
		for (const k of COMMAND_KEYS)
			if (keys[k].error) fail(`commands.${k}${label}`, keys[k].error);
		if (extraError) fail(`commands.extra${label}`, extraError);
		const steps = [];
		for (const k of ["typecheck", "lint", "test"]) steps.push({ key: k, name: `${k}${label}`, decl: keys[k], need: 1 });
		//  extra の形が誤っているときは、どれを実行すべきかが決まらないので、extra から先を実行しない
		if (extraError) steps.push({ key: "extra", name: `extra${label}`, decl: { error: extraError }, need: 1 });
		for (const x of extra) steps.push({ key: `extra.${x.name}`, name: `extra.${x.name}${label}`, decl: { cmd: x.cmd }, need: 1 });
		steps.push({ key: "system", name: `system${label}`, decl: keys.system, need: 2 });
		const passed = new Set(); //  実行して通ったコマンドのキー
		for (const s of steps) {
			if (s.decl.error) break; //  順序に意味がある（前提が欠けたまま後続を実行しない）
			//  実行の記録の検査は test の直後にだけ実行する。宣言しているのに test を実行しないときは、その旨を表示する
			const noCoverage = (why) => {
				if (s.key === "test" && declaresCoverage(unitCfg)) skip(`coverage${label}`, `coverage${label}（${why}）`);
			};
			if (s.decl.none !== undefined) {
				skip(s.name, `commands.${s.key}${label} = none（${s.decl.none}）`);
				noCoverage("commands.test が none なので、実行の記録が無い");
				continue;
			}
			if (level < s.need) {
				skip(s.name, `commands.${s.key}${label}（--level ${LEVELS[level]} では実行しない）`);
				noCoverage(`--level ${LEVELS[level]} では実行しない`);
				continue;
			}
			//  実行の記録は test が書く。前回の記録で通さないよう、test を始めた時刻より新しいことを確かめる
			//  （ファイルの時刻の粒度の分だけ、2 秒さかのぼる）
			const since = Date.now() - 2000;
			if (!(await run(s.name, s.decl.cmd, cwd))) break;
			passed.add(s.key);
			if (s.key === "test" && !(await run(`coverage${label}`, `node ${tool("lint coverage")} --root ${q(cwd)} --config ${q(cfgPath)} --since ${since}`))) break;
		}
		await probeRules(label, cwd, unitCfg, keys, passed);
	};

	//  7. rules の反例。check のコマンドごとに、反例をまとめて置いて 1 回実行する。出力に場所が出なかった反例
	//  （最初の違反で止まるコマンドなど）だけ、1 つずつ置いて実行し直す
	const probeRules = async (label, cwd, unitCfg, keys, passed) => {
		const byCheck = new Map();
		for (const r of readRules(unitCfg)) byCheck.set(r.check, [...(byCheck.get(r.check) ?? []), r]);
		for (const [check, rules] of byCheck) {
			const decl = keys[check];
			if (!decl || !decl.cmd) continue; //  check がコマンドでない（lint config の K2 が報告する）
			const names = rules.map((r) => `rules.${r.name}${label}`).join("、");
			if (level < (check === "system" ? 2 : 1)) {
				skip(`rules:${check}${label}`, `${names} の反例（--level ${LEVELS[level]} では commands.${check} を実行しない）`);
				continue;
			}
			if (!passed.has(check)) {
				skip(`rules:${check}${label}`, `${names} の反例（commands.${check}${label} が通っていないので、反例を落とすかを確かめられない）`);
				continue;
			}
			let pending = rules;
			const verdict = new Map(); //  rule → 落とさなかった理由（最後の実行のもの）
			for (const group of rules.length > 1 ? [rules, ...rules.map((r) => [r])] : [rules]) {
				const batch = group.filter((r) => pending.includes(r));
				if (!batch.length) continue;
				const placed = [];
				let placeError = null;
				try {
					for (const r of batch) {
						const src = resolve(cwd, r.file);
						const dst = resolve(cwd, r.as);
						if (outsideOf(cwd, src) || outsideOf(cwd, dst)) placeError = `rules.${r.name}: 反例の file と as は、設定ファイルがあるディレクトリの中に書く`;
						else if (!existsSync(src)) placeError = `rules.${r.name}: 反例のファイルが無い: ${r.file}`;
						else if (existsSync(dst)) placeError = `rules.${r.name}: 反例を置く場所に、すでにファイルがある: ${r.as}（ふだんは無い場所を書く。前の実行が残したものなら消す）`;
						if (placeError) break;
						const made = mkdirSync(dirname(dst), { recursive: true }); //  作ったフォルダのうち、いちばん上のもの
						for (const p of [dst, made]) if (p) (placed.push(p), tempDirs.add(p));
						copyFileSync(src, dst);
					}
					if (placeError) {
						fail(`rules:${check}${label}`, placeError);
						pending = [];
						break;
					}
					ran++;
					await settle();
					const res = await runStep(`rules:${check}${label}`, decl.cmd, cwd, opts.timeout);
					const text = res.output.replace(/\\/g, "/");
					for (const r of batch) {
						const where = r.as.replace(/\\/g, "/").replace(/^\.\//, "");
						const why = res.timedOut
							? `commands.${check} が制限時間を過ぎた`
							: res.ok
								? `反例を置いても commands.${check} が通った。このコマンドは、この決めごとを確かめていない`
								: !text.includes(where)
									? `commands.${check} は落ちたが、出力に反例の場所 ${where} が出ていない（反例ではなく、別の理由で落ちている）`
									: r.expect && !res.output.includes(r.expect)
										? `commands.${check} は反例を落としたが、出力に expect の文字「${r.expect}」が出ていない（別の決めごとで落ちている）`
										: null;
						if (why === null) {
							pending = pending.filter((x) => x !== r);
							verdict.delete(r);
							outputs.push({ name: `rules.${r.name}${label}`, ok: true, output: `反例 ${r.file} を ${where} に置くと、commands.${check} が落とす` });
						} else verdict.set(r, { why, output: res.output });
					}
				} finally {
					for (const p of placed.reverse()) {
						rmSync(p, { recursive: true, force: true });
						tempDirs.delete(p);
					}
				}
			}
			await settle();
			for (const r of pending) {
				const v = verdict.get(r);
				if (!v) continue;
				const out = `rules.${r.name}: ${v.why}（反例 ${r.file} を ${r.as} に置いて実行した）\n${tailLines(v.output, 30).join("\n")}`;
				outputs.push({ name: `rules.${r.name}${label}`, ok: false, output: out });
				failures.push(configFailure(`rules.${r.name}${label}`, out));
			}
		}
	};

	const units = unitsOf(cfg);
	const only = [...new Set(opts.only ?? [])];
	if (!units) {
		if (only.length) fail("config", `--unit は、設定に git.units を宣言したプロジェクトでだけ使える（指定: ${only.join(", ")}）`);
		await checkDocs("", root, resolve(root, opts.docs), configPath, cfg);
		await runCommands("", root, cfg, configPath);
		await settle();
		return { failures, skipped, notes, ran, outputs };
	}

	//  monorepo: 紐づきの宣言と commands は unit の側が持つ
	for (const name of only) if (!Object.hasOwn(units, name)) fail(`config:${name}`, `--unit ${name} は、設定の git.units に無い（宣言された unit: ${Object.keys(units).join(", ")}）`);
	for (const [name, dir] of Object.entries(units)) {
		if (only.length && !only.includes(name)) continue;
		if (typeof dir !== "string" || !dir.trim()) {
			fail(`config:${name}`, `git.units.${name} の値がディレクトリの文字列でない（実際: ${JSON.stringify(dir)}）`);
			continue;
		}
		const unitRoot = resolve(root, dir);
		const unitDocs = unitDocsOf(unitRoot);
		const unitCfgPath = join(unitRoot, CONFIG_FILE);
		if (!existsSync(unitCfgPath)) {
			if (existsSync(unitDocs))
				fail(
					`lint refs:${name}`,
					`unit ${name}（${dir}）は docs を持つのに ${dir}/${CONFIG_FILE} が無い。紐づきの検査は省略できない（ADR-0056）。templates/develop/${CONFIG_FILE} から置く${renamedConfigHint(unitCfgPath)}`,
				);
			else if (renamedConfigHint(unitCfgPath)) fail(`config:${name}`, `unit ${name}（${dir}）に ${dir}/${CONFIG_FILE} が無い${renamedConfigHint(unitCfgPath)}`);
			else notes.push(`[verify] unit ${name}（${dir}）: docs なし`);
			continue;
		}
		const u = readConfig(unitCfgPath);
		if (u.error) {
			fail(`config:${name}`, `${u.error}。${dir}/${CONFIG_FILE} を直す`);
			continue;
		}
		await checkDocs(`:${name}`, unitRoot, unitDocs, unitCfgPath, u.cfg);
		await runCommands(`:${name}`, unitRoot, u.cfg, unitCfgPath);
	}
	//  ルートの commands は、宣言があるときだけ実行する（リポジトリ全体に掛ける検査）
	if (cfg.commands !== undefined) {
		if (only.length) notes.push("[verify] --unit を指定したので、ルートの commands は実行しない");
		else await runCommands("", root, cfg, configPath);
	}
	await settle();
	return { failures, skipped, notes, ran, outputs };
}
