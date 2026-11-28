#!/usr/bin/env node
//
//  lint comments — コードのコメントを止める検査（harness lint comments。依存ゼロの Node）
//
//  コメントは、コードが変わっても古いまま残り、守らせる力も無い。回避策の言い訳の置き場にもなる。
//  「書くな」と文章で頼むのではなく、宣言した範囲のコメントを機械で違反にする（ADR-0084）。
//  コメントで伝えていたことは、lint の規則（設定の rules と反例）・型・名前・テスト・ADR へ移す。
//
//  設定（harness.config.json）:
//    "comments": { "dirs": ["src", "tests"], "allow": [{ "pattern": "<正規表現>", "reason": "<道具が読む理由>" }] }
//    "comments": { "none": "<理由>" }        まだ範囲を宣言していない（検査しない。件数だけ表示する）
//  dirs はパスか glob の配列（! で除外）。この範囲のコードのファイルにコメントがあれば違反にする。
//  対象のファイルは、source・tests・tests.system の extensions に挙げた拡張子のもの。
//
//  残してよいコメント:
//    - テストの注釈（@covers / @scenario。covers_pattern などに一致し、注釈のほかに何も書いていないコメント）。tests と tests.system の範囲のファイルだけ
//    - allow の pattern に一致するコメント（道具が読む指示など。プロジェクトが理由と一緒に宣言する）
//
//  検査項目:
//    M1  範囲の中のファイルに、残してよいもの以外のコメントがある
//    M2  設定を読めない（comments が未宣言、形の誤り、正規表現の誤り、コメントの書き方を知らない拡張子）
//    M3  allow の項目が、範囲の中のどのコメントにも一致しない（使っていない許可は消す）
//
//  使い方:
//    harness lint comments [--root <プロジェクトのルート>] [--config <設定ファイル>] [--all]
//      --all   違反をすべて表示する（既定では、1 ファイルにつき 3 件まで）
//
//  終了コード: 0 = 違反なし / 1 = 違反あり / 2 = 使い方・設定ファイルが無い・JSON として読めない

import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { inScope, isGlob } from "../_shared/glob.mjs";
import { commentsOf, isJsFile } from "../_shared/js-imports.mjs";
import { isMap, isNone, isText, openProject, posixPath, tagOf } from "../_shared/entry.mjs";

const TAG = tagOf("comments");
const PER_FILE = 3;

//  ---- コメントの集め方 ---------------------------------------------------------

//  JS / TS 以外の言語のコメントの書き方。行のコメントは行頭（空白の後）のものだけを数える
//  （行の途中から始まるコメントは、文字列の中との区別がつかないので数えない）。notLine は、行のコメントの印で始まるがコメントでない書き方
const C_STYLE = { line: ["//"], block: ["/*", "*/"] };
const HASH = { line: ["#"] };
const SYNTAX = {
	".php": { line: ["//", "#"], block: ["/*", "*/"], notLine: /^#\[/ },
	".swift": C_STYLE,
	".kt": C_STYLE,
	".kts": C_STYLE,
	".java": C_STYLE,
	".go": C_STYLE,
	".rs": C_STYLE,
	".cs": C_STYLE,
	".dart": C_STYLE,
	".scss": C_STYLE,
	".css": { line: [], block: ["/*", "*/"] },
	".sql": { line: ["--"], block: ["/*", "*/"] },
	".py": HASH,
	".rb": HASH,
	".sh": HASH,
	".yaml": HASH,
	".yml": HASH,
	".html": { line: [], block: ["<!--", "-->"] },
};
const syntaxOf = (path) => Object.entries(SYNTAX).find(([ext]) => path.endsWith(ext))?.[1] ?? null;
export const knowsComments = (ext) => isJsFile(`x${ext}`) || syntaxOf(`x${ext}`) !== null;

//  1 ファイルのコメント: [{ line, text }]
function commentsIn(path, text) {
	if (isJsFile(path)) return commentsOf(text);
	const syn = syntaxOf(path);
	const out = [];
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trimStart();
		if (i === 0 && t.startsWith("#!")) continue;
		if (syn.block && t.startsWith(syn.block[0])) {
			const start = i;
			const body = [];
			let rest = t.slice(syn.block[0].length);
			for (;;) {
				const end = rest.indexOf(syn.block[1]);
				if (end >= 0) {
					body.push(rest.slice(0, end));
					break;
				}
				body.push(rest);
				if (++i >= lines.length) break;
				rest = lines[i];
			}
			out.push({ line: start + 1, text: body.join("\n") });
			continue;
		}
		const mark = (syn.line ?? []).find((m) => t.startsWith(m));
		if (mark && !(syn.notLine && syn.notLine.test(t))) out.push({ line: i + 1, text: t.slice(mark.length) });
	}
	return out;
}

//  コメントの中身から、飾り（行頭の * や余白）を除いた文
const plain = (text) =>
	text
		.split("\n")
		.map((l) => l.replace(/^\s*\*+\s?/, "").trim())
		.filter(Boolean)
		.join(" ")
		.trim();

//  ---- ファイルの走査 -----------------------------------------------------------

//  node_modules と .git の中は見ない。ディレクトリを指すシンボリックリンクは辿らない
function walk(dir, exts, out = []) {
	let names;
	try {
		names = readdirSync(dir);
	} catch {
		return out;
	}
	for (const name of names.sort()) {
		if (name === "node_modules" || name === ".git") continue;
		const p = join(dir, name);
		let st;
		try {
			st = lstatSync(p);
			if (st.isSymbolicLink()) {
				st = statSync(p);
				if (st.isDirectory()) continue;
			}
		} catch {
			continue;
		}
		if (st.isDirectory()) walk(p, exts, out);
		else if (exts.some((e) => name.endsWith(e))) out.push(p);
	}
	return out;
}

//  パスか glob の配列が指すファイル（相対パス）。走査は、各パターンの glob より前の固定部分から始める
function filesIn(root, patterns, exts) {
	const bases = new Set();
	for (const pat of patterns) {
		if (pat.startsWith("!")) continue;
		const fixed = [];
		for (const seg of pat.replace(/\/+$/, "").split("/")) {
			if (isGlob(seg)) break;
			fixed.push(seg);
		}
		bases.add(fixed.join("/") || ".");
	}
	const out = new Set();
	for (const b of bases) {
		const abs = join(root, b);
		if (!existsSync(abs)) continue;
		const list = statSync(abs).isDirectory() ? walk(abs, exts) : exts.some((e) => abs.endsWith(e)) ? [abs] : [];
		for (const f of list) {
			const rel = posixPath(relative(root, f));
			if (inScope(rel, patterns)) out.add(rel);
		}
	}
	return [...out].sort();
}

//  ---- 設定 -------------------------------------------------------------------

const DEFAULT_PATTERNS = { scenario_pattern: "@scenario\\s+(UC-\\d{3})(?!\\d)", nfr_pattern: "@covers\\s+(NFR-\\d{3})(?!\\d)", br_pattern: "@covers\\s+(BR-\\d{3})(?!\\d)" };
const paths = (v) => Array.isArray(v) && v.length > 0 && v.every(isText);
const section = (v) => (isMap(v) && !isNone(v) ? v : null);

function check(cfg, root, opts) {
	const errs = [];
	const source = section(cfg.source);
	const tests = section(cfg.tests);
	const system = tests ? section(tests.system) : null;
	//  コードのファイルの範囲と拡張子（source・tests・tests.system の宣言から）
	const code = [source, tests, system].filter((s) => s && paths(s.dirs) && paths(s.extensions));
	const exts = [...new Set(code.flatMap((s) => s.extensions))];
	for (const e of exts) if (!knowsComments(e)) errs.push(`M2  拡張子 ${e} のコメントの書き方を知らない（知っている拡張子: JS / TS と ${Object.keys(SYNTAX).join(" ")}）。この拡張子のファイルは検査できない`);
	const known = exts.filter(knowsComments);
	const testDirs = [tests, system].filter((s) => s && paths(s.dirs)).map((s) => s.dirs);
	const isTestFile = (rel) => testDirs.some((d) => inScope(rel, d));

	//  テストの注釈（lint refs が読むもの）。注釈のほかに何も書いていないコメントだけを残してよい
	const annotations = [];
	for (const key of ["covers_pattern", "scenario_pattern", "nfr_pattern", "br_pattern"]) {
		const src = isText(cfg[key]) ? cfg[key] : DEFAULT_PATTERNS[key];
		if (!src) continue;
		try {
			annotations.push(new RegExp(src, "gu"));
		} catch (e) {
			errs.push(`M2  ${key} の正規表現をコンパイルできない: ${e.message}`);
		}
	}
	const onlyAnnotations = (text) => {
		let rest = text;
		let hit = false;
		for (const re of annotations) rest = rest.replace(re, () => ((hit = true), ""));
		return hit && rest.trim() === "";
	};

	const decl = cfg.comments;
	let scope = null;
	const allow = [];
	if (decl === undefined)
		errs.push('M2  comments が宣言されていない（コメントを禁止する範囲を { "dirs": [<パスか glob>, …] } で書く。まだ決めていないなら { "none": "<理由>" }）');
	else if (isMap(decl) && "none" in decl) {
		if (!isNone(decl) || Object.keys(decl).length !== 1) errs.push('M2  comments の none は、理由の文字列だけを持つ（{ "none": "<理由>" }）');
	} else if (!isMap(decl) || !paths(decl.dirs)) errs.push('M2  comments は { "dirs": [<パスか glob>, …], "allow": [{ "pattern", "reason" }] } か { "none": "<理由>" } で書く');
	else {
		for (const k of Object.keys(decl)) if (!["_comment", "dirs", "allow"].includes(k)) errs.push(`M2  comments に知らないキー「${k}」がある（dirs と allow だけ）`);
		scope = decl.dirs;
		if (decl.allow !== undefined && !Array.isArray(decl.allow)) errs.push('M2  comments.allow は配列で書く（[{ "pattern", "reason" }]）');
		else
			(decl.allow ?? []).forEach((a, i) => {
				const at = `comments.allow[${i}]`;
				if (!isMap(a) || !isText(a.pattern) || !isText(a.reason) || Object.keys(a).some((k) => k !== "pattern" && k !== "reason"))
					return errs.push(`M2  ${at} は { "pattern": <正規表現>, "reason": <そのコメントを道具が読む理由> } で書く`);
				try {
					allow.push({ at, re: new RegExp(a.pattern, "u"), pattern: a.pattern, reason: a.reason.trim(), hits: 0 });
				} catch (e) {
					errs.push(`M2  ${at}.pattern の正規表現をコンパイルできない: ${e.message}`);
				}
			});
	}

	//  コードのファイルを、範囲の中（検査する）と外（件数だけ数える）に分ける
	const all = new Set(code.flatMap((s) => filesIn(root, s.dirs, known)));
	if (scope) for (const f of filesIn(root, scope, known)) all.add(f);
	const bad = new Map(); //  ファイル → [{ line, text }]
	let kept = 0;
	const outside = { files: 0, comments: 0 };
	for (const rel of [...all].sort()) {
		const found = commentsIn(rel, readFileSync(join(root, rel), "utf8"));
		if (!scope || !inScope(rel, scope)) {
			if (found.length) (outside.files++, (outside.comments += found.length));
			continue;
		}
		for (const c of found) {
			const text = plain(c.text);
			if (isTestFile(rel) && onlyAnnotations(text)) kept++;
			else {
				const a = allow.find((x) => x.re.test(text));
				if (a) (a.hits++, kept++);
				else bad.set(rel, [...(bad.get(rel) ?? []), { line: c.line, text }]);
			}
		}
	}

	for (const e of errs) console.log(`  err  ${e}`);
	let count = errs.length;
	for (const [rel, list] of bad) {
		count += list.length;
		const shown = opts.all ? list : list.slice(0, PER_FILE);
		for (const c of shown) console.log(`  err  M1  ${rel}:${c.line}: コメント「${c.text.length > 60 ? `${c.text.slice(0, 60)}…` : c.text}」`);
		if (shown.length < list.length) console.log(`  err  M1  ${rel}: ほか ${list.length - shown.length} 件（--all ですべて表示する）`);
	}
	if (scope)
		for (const a of allow)
			if (a.hits === 0) {
				count++;
				console.log(`  err  M3  ${a.at}（${a.pattern}）は、範囲の中のどのコメントにも一致しない。使っていない許可は消す（理由: ${a.reason}）`);
			}
	if (bad.size)
		console.log(
			"  コメントは書かない。消したうえで、伝えていたことを移す: 守らせたい制約は lint の規則（設定の rules と反例。エラーの文に根本的な直し方を書く）か型へ、" +
				"何をしているかの説明は名前と関数の分け方へ、振る舞いの説明はテストへ、決めた理由は ADR かコミットメッセージへ。" +
				"道具が読むコメントは、comments.allow に理由と一緒に宣言する（設定の変更なので、人の承認が要る）",
		);

	//  検査していない範囲は、毎回見えるままにする
	if (isMap(decl) && isNone(decl)) console.log(`  comments = none（${decl.none.trim()}）: コメントを検査していない（source と tests の範囲に、コメントのあるファイル ${outside.files} 件・コメント ${outside.comments} 件）`);
	else if (scope && outside.comments) console.log(`  未検査: comments.dirs の外の source と tests の範囲に、コメントのあるファイル ${outside.files} 件・コメント ${outside.comments} 件`);

	if (count) {
		console.log(`${TAG} 違反 ${count} 件`);
		return 1;
	}
	if (scope) console.log(`${TAG} OK: 範囲の中に、残してよいもの以外のコメントは無い（テストの注釈と allow に一致したコメント ${kept} 件）`);
	return 0;
}

function main() {
	const { opts, cfg, root } = openProject("comments", process.argv.slice(2));
	return check(cfg, root, opts);
}

process.exitCode = main();
