#!/usr/bin/env node
//
//  run cases — 契約 ↔ 実装の実行検査（harness 同梱ツール。依存ゼロの Node）
//
//  lint spec は契約の「書式」を、lint refs は「参照」を検査する。本ツールはその先、
//  fixed な契約に書かれた examples（正常 1 件以上＋エラーコードごとの異常 1 件以上の実値）を
//  ホスト実装に対して実際に呼び、返答が契約どおりかを機械で判定する。
//  examples はテンプレートで既に必須の実値なので、そのままフィクスチャとして使う。
//
//  実装の呼び方はホストごとに違うため、本ツールは「アダプタ」を通してしか実装に触れない:
//    harness.config.json の commands.contract_adapter に書かれた 1 行を cwd = host root で 1 回だけ起動し、
//    stdin に 1 例 1 行の JSON（要求）を順に流し、stdout の 1 行 1 JSON（応答）を id で突き合わせる。
//      要求: {"id":1,"uc":"UC-012","operation":"createItem","transport":"http","direction":"outbound",
//             "owned":true,"auth":"bearer","wire":{...}|null,"entry":"..."|null,"request":{...}|null,"case":"ok",
//             "observe":["self","<観測者>"]|null}
//      応答: {"id":1,"response":{...}} | {"id":1,"error":"CODE"} | {"id":1,"skip":"<理由>"}
//            stream の例（observe が配列）には events: {"<観測者>":[{"entry":"...","payload":{...}}]} を添える。
//            events だけの例（届くイベント自身の例）は {"id":1,"events":{...}} だけでよい
//    実行する実例があるのにアダプタが未宣言なら失敗（1）。実例が 1 件も無いときだけアダプタなしで 0 で終わる（ADR-0056）。
//
//  判定（1 例ごと）:
//    正常例（response あり / error なし）: 応答が response で、次の 2 つが成り立つこと
//      1. 例の response が実際の response の部分集合（プリミティブは厳密一致、配列は同じ長さで要素ごとに部分集合、オブジェクトは例のキーが全部ある）
//      2. 実際の response が、契約の response の形に合う（型・required・enum など。properties に無い項目が返れば fail。
//         余分を認めるのは、契約が additionalProperties: true か形を書いた object だけ。ADR-0081）
//      届いたイベントの payload も、そのイベントの操作（stream / inbound）の request の形と同じように照合する
//    異常例（error あり）: 応答が同じ code の error であること。response が返れば fail、別 code も fail
//    skip 応答: 理由つきで skip に数え、失敗として扱う（紐づきに例外を作らない。ADR-0056）
//    response も error も無い例: 例の不備として fail
//
//  使い方:
//    harness run cases [--root <host root>] [--config harness.config.json] [--docs docs]
//                          [--uc UC-012 ...] [--all] [--include-external] [--json] [--timeout 120]
//      --uc                 x-uc で絞る（複数可）
//      --all                draft の契約も実行する（既定は x-status: fixed だけ）
//      --include-external   owned: false の操作も実行する（既定は owned: true だけ）
//      --json               {results:[{uc,operation,case,verdict,detail}], summary:{pass,fail,skip}} を出力
//      --timeout            実行全体の秒数（既定 120）
//
//  終了コード: 0 = fail も skip もない / 1 = fail か skip がある、または実例があるのにアダプタが無い / 2 = 設定・アダプタの異常
//  baseline は持たない（実行結果は負債ではなく、その場で直すもの）。
//

import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { lineOf, parseStrictYaml } from "../_shared/strict-yaml.mjs";
import { CONFIG_FILE, renamedConfigHint } from "../_shared/config.mjs";
import { allUcDirs, goalsRootOf } from "../_shared/spec-tree.mjs";

const TAG = "[run cases]";

//  ---- 設定 -------------------------------------------------------------------

const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

//  harness.config.json は探さない。無ければ 2（アダプタの宣言はここにしか無い）
function loadConfig(configPath) {
	if (!existsSync(configPath)) {
		console.error(`${TAG} 設定が無い: ${configPath}（テンプレート templates/develop/harness.config.json を host 直下に置く）${renamedConfigHint(configPath)}`);
		return null;
	}
	try {
		return JSON.parse(readFileSync(configPath, "utf8"));
	} catch (e) {
		console.error(`${TAG} 設定が JSON として読めない: ${configPath}（${e.message}）`);
		return null;
	}
}

//  ---- 契約の収集 ---------------------------------------------------------------

//  仕様の木の UC のフォルダの contract.yaml を集める。どのフォルダを UC として数えるかは tools/_shared/spec-tree.mjs
//  （lint spec・lint refs・lint entries と同じ。ほかのツールが検査しない場所の契約は、実行もしない）
function findContracts(goalsRoot) {
	return allUcDirs(goalsRoot)
		.map(({ ucDir }) => join(ucDir, "contract.yaml"))
		.filter((c) => existsSync(c))
		.sort();
}

//  契約 1 件を「実行する例」の列に落とす。書式の妥当性は lint spec の仕事なので、
//  ここでは実行に要る最小限（operations がマップ、example がマップ）だけを見る
function planContract(file, root, opts) {
	const uc = root["x-uc"] || basename(join(file, ".."));
	const status = root["x-status"];
	if (!opts.all && status !== "fixed") return null;
	if (opts.uc.size && !opts.uc.has(uc)) return null;

	const ops = root["operations"];
	if (!isMap(ops) || Object.keys(ops).length === 0) return { uc, items: [] }; //  境界ゼロは黙って飛ばす

	//  届くイベントの形（entry → その操作の request）。payload の照合に使う
	const eventShapes = new Map();
	for (const op of Object.values(ops))
		if (isMap(op) && op["transport"] === "stream" && op["direction"] === "inbound" && typeof op["entry"] === "string" && isMap(op["request"])) eventShapes.set(op["entry"], op["request"]);
	const resolveRef = refResolver(file, root);

	const items = [];
	for (const [name, op] of Object.entries(ops)) {
		if (!isMap(op)) continue;
		if (op["owned"] !== true && !opts.includeExternal) continue;
		const ex = op["examples"];
		if (!isMap(ex)) continue;
		for (const [caseName, c] of Object.entries(ex)) {
			const item = { uc, operation: name, case: caseName, file, line: lineOf(ex, caseName) };
			if (!isMap(c) || (c["response"] === undefined && c["error"] === undefined && !isMap(c["events"]))) {
				//  例の不備。アダプタには送らず、その場で fail にする
				item.malformed = "例が不正: response も error も events も無い";
			} else {
				item.expected = c;
				item.shape = { response: isMap(op["response"]) ? op["response"] : null, events: eventShapes, file, resolveRef };
				item.request = {
					uc,
					operation: name,
					transport: op["transport"] ?? null,
					direction: op["direction"] ?? null,
					owned: op["owned"] === true,
					auth: op["auth"] ?? null,
					wire: op["wire"] ?? null,
					entry: op["entry"] ?? null,
					request: c["request"] ?? null,
					case: caseName,
					//  stream の例が照合する観測者の名前（self と契約の observers）。アダプタはこの全員分の届いたイベントを返す
					observe: isMap(c["events"]) ? Object.keys(c["events"]) : null,
				};
			}
			items.push(item);
		}
	}
	return { uc, items };
}

//  ---- 判定 -------------------------------------------------------------------

const show = (v) => (v === undefined ? "(無し)" : JSON.stringify(v));

//  例（expected）が実際（actual）の部分集合か。最初の不一致を {path, expected, actual} で返す
function subsetMismatch(expected, actual, path = "") {
	if (Array.isArray(expected)) {
		if (!Array.isArray(actual)) return { path: path || "(root)", expected, actual };
		if (expected.length !== actual.length)
			return { path: path || "(root)", expected: `長さ ${expected.length}`, actual: `長さ ${actual.length}`, raw: true };
		for (let i = 0; i < expected.length; i++) {
			const m = subsetMismatch(expected[i], actual[i], `${path}[${i}]`);
			if (m) return m;
		}
		return null;
	}
	if (isMap(expected)) {
		if (!isMap(actual)) return { path: path || "(root)", expected, actual };
		for (const k of Object.keys(expected)) {
			const m = subsetMismatch(expected[k], actual[k], path ? `${path}.${k}` : k);
			if (m) return m;
		}
		return null;
	}
	//  プリミティブは厳密一致（YAML の ok と JSON の "ok" は同じ文字列に落ちている）
	if (expected !== actual) return { path: path || "(root)", expected, actual };
	return null;
}

const mismatchText = (m) =>
	m.raw ? `${m.path}: 期待 ${m.expected} / 実際 ${m.actual}` : `${m.path}: 期待 ${show(m.expected)} / 実際 ${show(m.actual)}`;

//  ---- 応答の形の照合 -----------------------------------------------------------
//
//  実例との部分集合の一致だけでは、契約に無い項目を返していても通る。実際の応答を、契約の response の形と照合する（ADR-0081）。
//  読むキー: type / nullable / enum / const / required / properties / additionalProperties / items / minItems / maxItems /
//  minLength / maxLength / pattern / minimum / maximum / allOf / anyOf / oneOf / $ref。ほかのキー（description、format など）は読まない。
//  properties を書いた object は閉じている: properties に無い項目は fail。余分を認めるのは additionalProperties: true か、形を書いたときだけ。
//  properties を書いていない object（type: object だけ）は、項目を宣言していないので中を見ない

//  $ref（"#/schemas/X"、"../../../_shared/components.yaml#/schemas/X"）を引く。戻り: { schema, file } | { error }
function refResolver(file, doc) {
	const docs = new Map([[file, doc]]);
	return (ref, from) => {
		const hash = ref.indexOf("#");
		const pathPart = hash < 0 ? ref : ref.slice(0, hash);
		const target = pathPart ? resolve(dirname(from), pathPart) : from;
		if (!docs.has(target)) {
			if (!existsSync(target)) return { error: `$ref のファイルが無い: ${ref}` };
			const { root, problems } = parseStrictYaml(readFileSync(target, "utf8"));
			if (problems.length) return { error: `$ref のファイルが読めない: ${ref}` };
			docs.set(target, root);
		}
		let node = docs.get(target);
		for (const key of (hash < 0 ? "" : ref.slice(hash + 1)).split("/").filter(Boolean)) {
			if (!isMap(node) || !(key in node)) return { error: `$ref の先が無い: ${ref}` };
			node = node[key];
		}
		return isMap(node) ? { schema: node, file: target } : { error: `$ref の先が形でない: ${ref}` };
	};
}

const MAX_REF_DEPTH = 50; //  自分を指す $ref で止まらなくならないための上限
const kindOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "object" ? "object" : typeof v);
const typeOk = (t, v) => (t === "integer" ? Number.isInteger(v) : t === "number" ? typeof v === "number" : kindOf(v) === t);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

//  その object の形が宣言している項目の名前（$ref と allOf をたどって集める）。
//  戻り: { keys, declared（properties を 1 つでも書いたか）, extra（additionalProperties の値。未指定は undefined） }
function declaredKeys(schema, ctx, depth = 0, acc = { keys: new Set(), declared: false, extra: undefined }) {
	if (!isMap(schema) || depth > MAX_REF_DEPTH) return acc;
	if (typeof schema["$ref"] === "string") {
		const r = ctx.resolveRef(schema["$ref"], ctx.file);
		if (r.schema) declaredKeys(r.schema, { ...ctx, file: r.file }, depth + 1, acc);
	}
	if (isMap(schema["properties"])) {
		acc.declared = true;
		for (const k of Object.keys(schema["properties"])) acc.keys.add(k);
	}
	if (schema["additionalProperties"] !== undefined && acc.extra !== true) acc.extra = schema["additionalProperties"];
	if (Array.isArray(schema["allOf"])) for (const b of schema["allOf"]) declaredKeys(b, ctx, depth + 1, acc);
	return acc;
}

//  値が形に合うか。最初の不一致を文で返す（合えば null）。
//  inner は、allOf の枝と $ref の先を読んでいる間（余分な項目は、外側の object でまとめて 1 回だけ見る）
function shapeMismatch(schema, value, path, ctx, depth = 0, inner = false) {
	if (!isMap(schema)) return null;
	const at = path || "(root)";
	if (depth > MAX_REF_DEPTH) return `${at}: 契約の $ref が循環している`;
	if (value === null && schema["nullable"] === true) return null;
	if (typeof schema["$ref"] === "string") {
		const r = ctx.resolveRef(schema["$ref"], ctx.file);
		if (r.error) return `${at}: 契約の ${r.error}`;
		const m = shapeMismatch(r.schema, value, path, { ...ctx, file: r.file }, depth + 1, true);
		if (m) return m;
	}
	const types = schema["type"] === undefined ? null : [].concat(schema["type"]);
	if (types && !types.some((t) => typeOk(t, value))) return `${at}: 契約の型は ${types.join(" | ")} / 実際 ${show(value)}`;
	if (Array.isArray(schema["enum"]) && !schema["enum"].some((e) => same(e, value))) return `${at}: 契約の enum（${schema["enum"].map(show).join(" / ")}）に無い値 ${show(value)}`;
	if (schema["const"] !== undefined && !same(schema["const"], value)) return `${at}: 契約の const は ${show(schema["const"])} / 実際 ${show(value)}`;
	if (typeof value === "string") {
		if (typeof schema["minLength"] === "number" && [...value].length < schema["minLength"]) return `${at}: 契約の minLength ${schema["minLength"]} より短い（実際 ${show(value)}）`;
		if (typeof schema["maxLength"] === "number" && [...value].length > schema["maxLength"]) return `${at}: 契約の maxLength ${schema["maxLength"]} より長い（実際 ${[...value].length} 字）`;
		if (typeof schema["pattern"] === "string") {
			let re = null;
			try {
				re = new RegExp(schema["pattern"], "u");
			} catch {
				return `${at}: 契約の pattern が正規表現として読めない: ${schema["pattern"]}`;
			}
			if (!re.test(value)) return `${at}: 契約の pattern ${schema["pattern"]} に合わない（実際 ${show(value)}）`;
		}
	}
	if (typeof value === "number") {
		if (typeof schema["minimum"] === "number" && value < schema["minimum"]) return `${at}: 契約の minimum ${schema["minimum"]} より小さい（実際 ${value}）`;
		if (typeof schema["maximum"] === "number" && value > schema["maximum"]) return `${at}: 契約の maximum ${schema["maximum"]} より大きい（実際 ${value}）`;
	}
	if (Array.isArray(value)) {
		if (typeof schema["minItems"] === "number" && value.length < schema["minItems"]) return `${at}: 契約の minItems ${schema["minItems"]} より少ない（実際 長さ ${value.length}）`;
		if (typeof schema["maxItems"] === "number" && value.length > schema["maxItems"]) return `${at}: 契約の maxItems ${schema["maxItems"]} より多い（実際 長さ ${value.length}）`;
		if (isMap(schema["items"]))
			for (let i = 0; i < value.length; i++) {
				const m = shapeMismatch(schema["items"], value[i], `${path}[${i}]`, ctx, depth + 1);
				if (m) return m;
			}
	}
	if (isMap(value)) {
		const sub = (k) => (path ? `${path}.${k}` : k);
		if (Array.isArray(schema["required"])) for (const k of schema["required"]) if (!(k in value)) return `${sub(k)}: 契約の required の項目が無い`;
		if (isMap(schema["properties"]))
			for (const [k, s] of Object.entries(schema["properties"])) {
				if (!(k in value)) continue;
				const m = shapeMismatch(s, value[k], sub(k), ctx, depth + 1);
				if (m) return m;
			}
	}
	for (const b of Array.isArray(schema["allOf"]) ? schema["allOf"] : []) {
		const m = shapeMismatch(b, value, path, ctx, depth + 1, true);
		if (m) return m;
	}
	for (const word of ["anyOf", "oneOf"]) {
		if (!Array.isArray(schema[word])) continue;
		const misses = schema[word].map((b) => shapeMismatch(b, value, path, ctx, depth + 1));
		const hit = misses.filter((m) => m === null).length;
		if (hit === 0) return `${at}: 契約の ${word} のどの形にも合わない（1 つ目: ${misses[0] ?? "形が無い"}）`;
		if (word === "oneOf" && hit > 1) return `${at}: 契約の oneOf の形の ${hit} つに合う（1 つだけに合うこと）`;
	}
	//  余分な項目は、$ref と allOf をたどり終えた外側で 1 回だけ見る
	if (isMap(value) && !inner) {
		const d = declaredKeys(schema, ctx);
		const closed = d.extra === false || (d.declared && d.extra !== true && !isMap(d.extra));
		for (const k of Object.keys(value)) {
			if (d.keys.has(k)) continue;
			const p = path ? `${path}.${k}` : k;
			if (closed) return `${p}: 契約に無い項目（実際 ${show(value[k])}）。契約の properties に書くか、返すのをやめる（余分を認める object には additionalProperties: true と書く）`;
			if (isMap(d.extra)) {
				const m = shapeMismatch(d.extra, value[k], p, ctx, depth + 1);
				if (m) return m;
			}
		}
	}
	return null;
}

//  1 例の判定。応答の「形」が壊れている場合は fail ではなくアダプタ異常（呼び出し側が 2 で落とす）
function judge(item, reply) {
	if (typeof reply.skip === "string") return { verdict: "skip", detail: reply.skip };
	const hasResponse = reply.response !== undefined;
	const hasError = reply.error !== undefined;
	const ex = item.expected;
	const wantsEvents = isMap(ex["events"]);
	//  events だけの例（届くイベント自身の例）は、応答も events だけでよい
	const eventsOnly = wantsEvents && ex["response"] === undefined && ex["error"] === undefined;
	if (wantsEvents && !isMap(reply.events)) return { protocol: `例が events を持つのに応答に events が無い（id=${reply.id}）` };
	if (!eventsOnly && !hasResponse && !hasError) return { protocol: `応答に response / error / skip のいずれも無い（id=${reply.id}）` };
	if (ex["error"] !== undefined) {
		//  異常例: 同じ code の error だけが pass
		if (hasResponse) return { verdict: "fail", detail: `期待: error ${ex["error"]} / 実際: 正常` };
		if (reply.error !== ex["error"]) return { verdict: "fail", detail: `期待: error ${ex["error"]} / 実際: error ${reply.error}` };
		return judgeEvents(ex, reply, item.shape) ?? { verdict: "pass", detail: `error ${reply.error}` };
	}
	if (!eventsOnly) {
		//  正常例: response で、例が実際の部分集合
		if (hasError) return { verdict: "fail", detail: `期待: 正常 / 実際: error ${reply.error}` };
		const m = subsetMismatch(ex["response"], reply.response);
		if (m) return { verdict: "fail", detail: mismatchText(m) };
		const s = item.shape.response && shapeMismatch(item.shape.response, reply.response, "", item.shape);
		if (s) return { verdict: "fail", detail: s };
	}
	return judgeEvents(ex, reply, item.shape) ?? { verdict: "pass", detail: "" };
}

//  届いたイベントの照合。観測者ごとに種別・件数・順序が一致し、payload は例が実際の部分集合（ADR-0061）で、
//  そのイベントの操作（stream / inbound）の request の形に合うこと。
//  例に書いていない観測者は見ない（書いた観測者の [] は「届かない」の宣言）。不一致が無ければ null
function judgeEvents(ex, reply, shape) {
	if (!isMap(ex["events"])) return null;
	for (const [who, list] of Object.entries(ex["events"])) {
		const m = subsetMismatch(list, reply.events[who], `events.${who}`);
		if (m) return { verdict: "fail", detail: mismatchText(m) };
		for (const [i, ev] of reply.events[who].entries()) {
			const schema = isMap(ev) ? shape.events.get(ev.entry) : null;
			const s = schema && ev.payload !== undefined && shapeMismatch(schema, ev.payload, `events.${who}[${i}].payload`, shape);
			if (s) return { verdict: "fail", detail: s };
		}
	}
	return null;
}

//  ---- アダプタの実行 ------------------------------------------------------------

//  1 プロセスを 1 回だけ起動し、要求を全部流して応答を id で集める。
//  戻り: { replies: Map<id, reply>, stderr: string[], error: string|null }
function runAdapter(cmd, root, requests, timeoutSec) {
	return new Promise((resolvePromise) => {
		const replies = new Map();
		const stderrLines = [];
		let error = null;
		let done = false;
		const known = new Set(requests.map((r) => r.id));
		//  shell 経由なので、child はシェルで、アダプタはその子になることがある（dash は fork する）。
		//  シェルだけを止めるとアダプタが残り、パイプが閉じずに close が来ない。プロセスグループごと止める
		const posix = process.platform !== "win32";
		const child = spawn(cmd, { cwd: root, shell: true, stdio: ["pipe", "pipe", "pipe"], detached: posix });
		const killTree = () => {
			try {
				if (posix && child.pid) process.kill(-child.pid, "SIGKILL");
				else child.kill("SIGKILL");
			} catch {
				child.kill("SIGKILL");
			}
		};
		//  グループを分けたので、端末の Ctrl-C や呼び出し側の停止（グループ宛てのシグナル）はアダプタに届かない。
		//  こちらがシグナルで止められるときに、アダプタを止めてから同じシグナルで終わる（SIGKILL は受け取れないので防げない）
		const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
		const onSignal = (sig) => {
			killTree();
			for (const s of SIGNALS) process.removeListener(s, onSignal);
			process.kill(process.pid, sig);
		};
		for (const s of SIGNALS) process.on(s, onSignal);

		const finish = (code, signal) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			for (const s of SIGNALS) process.removeListener(s, onSignal);
			if (!error && code !== 0) error = `アダプタが異常終了した（exit ${code ?? signal}）`;
			if (!error) {
				const missing = requests.filter((r) => !replies.has(r.id));
				if (missing.length)
					error = `応答が無い要求がある（id=${missing.map((r) => r.id).join(",")} / ${missing.length} 件）`;
			}
			resolvePromise({ replies, stderr: stderrLines, error });
		};
		const abort = (msg) => {
			if (error) return;
			error = msg;
			killTree();
		};
		const timer = setTimeout(() => abort(`タイムアウト（${timeoutSec} 秒）`), timeoutSec * 1000);

		//  応答は行単位。JSON でない行・未知 / 欠落 / 重複の id は即座に異常
		let buf = "";
		const onLine = (line) => {
			if (error || line.trim() === "") return;
			let reply;
			try {
				reply = JSON.parse(line);
			} catch {
				return abort(`stdout に JSON でない行がある: ${line.slice(0, 200)}`);
			}
			if (!isMap(reply) || reply.id === undefined) return abort(`応答に id が無い: ${line.slice(0, 200)}`);
			if (!known.has(reply.id)) return abort(`未知の id の応答: ${reply.id}`);
			if (replies.has(reply.id)) return abort(`id=${reply.id} の応答が重複している`);
			replies.set(reply.id, reply);
		};
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			buf += chunk;
			let nl;
			while ((nl = buf.indexOf("\n")) >= 0) {
				onLine(buf.slice(0, nl));
				buf = buf.slice(nl + 1);
			}
		});
		child.stdout.on("end", () => {
			if (buf.trim()) onLine(buf);
			buf = "";
		});
		child.stderr.setEncoding("utf8");
		let ebuf = "";
		child.stderr.on("data", (chunk) => {
			ebuf += chunk;
			let nl;
			while ((nl = ebuf.indexOf("\n")) >= 0) {
				stderrLines.push(ebuf.slice(0, nl));
				ebuf = ebuf.slice(nl + 1);
			}
		});
		child.stderr.on("end", () => {
			if (ebuf) stderrLines.push(ebuf);
		});

		child.on("error", (e) => {
			error = `アダプタを起動できない: ${e.message}`;
			finish(null, null);
		});
		child.on("close", (code, signal) => finish(code, signal));

		//  要求を順に流し、最後で stdin を閉じる。先に落ちたアダプタへの書き込み（EPIPE）は close 側で拾う
		child.stdin.on("error", () => {});
		for (const r of requests) child.stdin.write(JSON.stringify(r) + "\n");
		child.stdin.end();
	});
}

//  ---- 出力 -------------------------------------------------------------------

function summarize(results) {
	const summary = { pass: 0, fail: 0, skip: 0 };
	for (const r of results) summary[r.verdict]++;
	return summary;
}

function report(results, summary, opts) {
	if (opts.json) {
		const out = results.map(({ uc, operation, case: c, verdict, detail }) => ({ uc, operation, case: c, verdict, detail }));
		console.log(JSON.stringify({ results: out, summary }, null, 2));
		return;
	}
	for (const r of results)
		console.log(`${r.verdict.padEnd(4)}  ${r.uc} ${r.operation}.${r.case}${r.detail ? `  ${r.detail}` : ""}`);
	console.log(`pass ${summary.pass} / fail ${summary.fail} / skip ${summary.skip} (skip は検査されていないので失敗に数える)`);
}

function adapterFailure(msg, stderrLines) {
	console.error(`${TAG} アダプタ異常: ${msg}`);
	const tail = stderrLines.slice(-20);
	if (tail.length) {
		console.error(`${TAG} アダプタの stderr（末尾 ${tail.length} 行）:`);
		for (const l of tail) console.error(`  | ${l}`);
	}
	return 2;
}

//  ---- 引数と main ---------------------------------------------------------------

function parseArgs(argv) {
	const opts = { root: null, config: null, docs: "docs", uc: new Set(), all: false, includeExternal: false, json: false, timeout: 120 };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--root") opts.root = argv[++i];
		else if (a === "--config") opts.config = argv[++i];
		else if (a === "--docs") opts.docs = argv[++i];
		else if (a === "--uc") {
			for (const u of String(argv[++i] ?? "").split(",")) if (u.trim()) opts.uc.add(u.trim());
		} else if (a === "--all") opts.all = true;
		else if (a === "--include-external") opts.includeExternal = true;
		else if (a === "--json") opts.json = true;
		else if (a === "--timeout") opts.timeout = Number(argv[++i]);
		else {
			console.error(`${TAG} 不明な引数 ${a}`);
			return null;
		}
	}
	if (!Number.isFinite(opts.timeout) || opts.timeout <= 0) {
		console.error(`${TAG} --timeout は正の秒数`);
		return null;
	}
	return opts;
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (!opts) return 2;
	const root = resolve(opts.root ?? process.cwd());
	const cfg = loadConfig(opts.config ? resolve(opts.config) : join(root, CONFIG_FILE));
	if (!cfg) return 2;
	const docsDir = resolve(root, opts.docs);
	//  仕様の木の根は、ほかの検査ツールと同じ決め方で決める（設定の docs.goals_dir と食い違えば設定エラー）
	const tree = goalsRootOf({ docsDir, hostRoot: root, cfg });
	if (tree.error) {
		console.error(`${TAG} ${tree.error}`);
		return 2;
	}
	//  docs の場所の書き損じで「実行する実例が無い」と黙って通らないよう、goals が無ければ設定エラー（ADR-0056）
	if (!existsSync(tree.root)) {
		console.error(`${TAG} ${join(opts.docs, "goals")} が無い。--docs の指定を確かめるか、goals/ を作る（空なら .gitkeep を置く）`);
		return 2;
	}

	//  契約を集めて実行計画に落とす。読めない契約は fail（実装の不一致）ではなく設定異常
	const items = [];
	for (const file of findContracts(tree.root)) {
		const { root: node, problems } = parseStrictYaml(readFileSync(file, "utf8"));
		if (problems.length) {
			console.error(`${TAG} 契約が読めない: ${file}:${problems[0].line} ${problems[0].msg}（lint spec で直す）`);
			return 2;
		}
		const plan = planContract(file, node, opts);
		if (plan) items.push(...plan.items);
	}

	//  アダプタ未宣言で実行する実例があれば失敗。実例が無いときだけ、検査するものが無いとして 0 で終える
	const cmd = cfg.commands && typeof cfg.commands.contract_adapter === "string" ? cfg.commands.contract_adapter.trim() : "";
	if (!cmd) {
		const runnable = items.filter((it) => !it.malformed).length;
		const note = runnable
			? `${TAG} commands.contract_adapter 未宣言: 実行する実例が ${runnable} 件あるのに実行できない（アダプタを書いて宣言する）`
			: `${TAG} 実行する実例が無い（commands.contract_adapter は未宣言）`;
		if (opts.json) {
			console.error(note);
			console.log(JSON.stringify({ results: [], summary: { pass: 0, fail: 0, skip: 0 }, note }, null, 2));
		} else console.log(note);
		return runnable ? 1 : 0;
	}

	const requests = [];
	let nextId = 1;
	for (const it of items) {
		if (it.malformed) continue;
		it.id = nextId++;
		requests.push({ id: it.id, ...it.request });
	}

	let replies = new Map();
	if (requests.length) {
		const run = await runAdapter(cmd, root, requests, opts.timeout);
		if (run.error) return adapterFailure(run.error, run.stderr);
		replies = run.replies;
	}

	const results = [];
	for (const it of items) {
		const base = { uc: it.uc, operation: it.operation, case: it.case };
		if (it.malformed) {
			results.push({ ...base, verdict: "fail", detail: it.malformed });
			continue;
		}
		const j = judge(it, replies.get(it.id));
		if (j.protocol) return adapterFailure(j.protocol, []);
		results.push({ ...base, verdict: j.verdict, detail: j.detail });
	}

	const summary = summarize(results);
	report(results, summary, opts);
	return summary.fail > 0 || summary.skip > 0 ? 1 : 0;
}

process.exitCode = await main();
