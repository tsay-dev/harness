//  lint comments のテスト。範囲の中にコメントを 1 つずつ置き、残してよいもの以外が M1 で落ちることを確かめる
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOL = join(HERE, "..", "lint-comments.mjs");
const TEMPLATE = join(HERE, "..", "..", "..", "templates", "develop", "harness.config.json");
const TEMP = [];
after(() => TEMP.forEach((d) => rmSync(d, { recursive: true, force: true })));

const base = () => ({
	covers_pattern: "@covers\\s+(REQ-\\d{3})(?!\\d)(?:#([\\w-]+))?",
	source: { dirs: ["src", "!**/*.test.*"], extensions: [".ts"] },
	tests: { dirs: ["tests"], extensions: [".ts"], system: { dirs: ["e2e"], extensions: [".ts"] } },
	comments: { dirs: ["src", "tests", "e2e"] },
});
const CLEAN = { "src/a.ts": "export const a = 1;\n", "tests/a.test.ts": '// @covers REQ-001#ok\ntest("ok", () => {});\n', "e2e/a.spec.ts": '// @scenario UC-001\ntest("flow", () => {});\n' };
function run({ cfg = base(), files = {}, args = [] } = {}) {
	const d = mkdtempSync(join(tmpdir(), "lint-comments-"));
	TEMP.push(d);
	writeFileSync(join(d, "harness.config.json"), JSON.stringify(cfg));
	for (const [f, body] of Object.entries({ ...CLEAN, ...files })) {
		mkdirSync(dirname(join(d, f)), { recursive: true });
		writeFileSync(join(d, f), body);
	}
	return spawnSync(process.execPath, [TOOL, "--root", d, ...args], { encoding: "utf8", input: "" });
}
const change = (f) => {
	const c = base();
	f(c);
	return c;
};

test("コメントが、テストの注釈だけなら通る", () => {
	const r = run();
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.match(r.stdout, /OK: 範囲の中に、残してよいもの以外のコメントは無い（テストの注釈と allow に一致したコメント 2 件）/);
});

for (const [name, files, want] of [
	["行のコメント", { "src/a.ts": "// 説明\nexport const a = 1;\n" }, /M1  src\/a\.ts:1: コメント「説明」/],
	["行の途中からのコメント", { "src/a.ts": "export const a = 1; // 理由\n" }, /M1  src\/a\.ts:1: コメント「理由」/],
	["ブロックのコメント", { "src/a.ts": "export const a = /* 途中 */ 1;\n" }, /M1  src\/a\.ts:1: コメント「途中」/],
	["doc comment", { "src/a.ts": "/**\n * 何かをする\n * @param x 値\n */\nexport const a = 1;\n" }, /M1  src\/a\.ts:1: コメント「何かをする @param x 値」/],
	["コメントアウトしたコード", { "src/a.ts": "// const old = 2;\nexport const a = 1;\n" }, /M1  src\/a\.ts:1/],
	["テストの、注釈でないコメント", { "tests/a.test.ts": '// @covers REQ-001#ok\n// 準備\ntest("ok", () => {});\n' }, /M1  tests\/a\.test\.ts:2: コメント「準備」/],
	["注釈に説明を書き足したコメント", { "tests/a.test.ts": '// @covers REQ-001#ok 正常系を確かめる\ntest("ok", () => {});\n' }, /M1  tests\/a\.test\.ts:1/],
	["本番コードに書いた注釈（テストの範囲でしか残せない）", { "src/a.ts": "// @covers REQ-001#ok\nexport const a = 1;\n" }, /M1  src\/a\.ts:1/],
	["lint を抑えるコメント", { "src/a.ts": "// eslint-disable-next-line no-console\nconsole.log(1);\n" }, /M1  src\/a\.ts:1: コメント「eslint-disable-next-line no-console」/],
]) {
	test(`M1: ${name} は違反`, () => {
		const r = run({ files });
		assert.equal(r.status, 1, r.stdout + r.stderr);
		assert.match(r.stdout, want);
		assert.match(r.stdout, /コメントは書かない。消したうえで、伝えていたことを移す: 守らせたい制約は lint の規則/);
	});
}

test("文字列・テンプレート・正規表現の中の // や /* は、コメントに数えない", () => {
	const r = run({ files: { "src/a.ts": 'export const u = "http://example.com"; export const t = `/* x */ ${1}`; export const re = /\\/\\//;\n' } });
	assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("allow に宣言した形のコメントは残してよい。使っていない allow は M3", () => {
	const allow = [{ pattern: "^/ <reference ", reason: "型の参照の指定（tsc が読む）" }];
	const files = { "src/a.ts": '/// <reference types="node" />\nexport const a = 1;\n' };
	assert.match(run({ files }).stdout, /M1  src\/a\.ts:1/);
	const ok = run({ files, cfg: change((c) => (c.comments.allow = allow)) });
	assert.equal(ok.status, 0, ok.stdout + ok.stderr);
	const unused = run({ cfg: change((c) => (c.comments.allow = allow)) });
	assert.equal(unused.status, 1);
	assert.match(unused.stdout, /M3  comments\.allow\[0\]（\^\/ <reference ）は、範囲の中のどのコメントにも一致しない。使っていない許可は消す/);
});

test("範囲の外のコメントは違反にせず、未検査として件数を表示する。none でも件数を表示する", () => {
	const files = { "src/a.ts": "// a\n// b\nexport const a = 1;\n" };
	const r = run({ files, cfg: change((c) => (c.comments.dirs = ["tests", "e2e"])) });
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.match(r.stdout, /未検査: comments\.dirs の外の source と tests の範囲に、コメントのあるファイル 1 件・コメント 2 件/);
	const none = run({ files, cfg: change((c) => (c.comments = { none: "これから掃除する" })) });
	assert.equal(none.status, 0, none.stdout + none.stderr);
	assert.match(none.stdout, /comments = none（これから掃除する）: コメントを検査していない（source と tests の範囲に、コメントのあるファイル 3 件・コメント 4 件）/);
});

test("範囲は glob と ! で書ける。source の範囲の外のフォルダも、範囲に書けば検査する", () => {
	const files = { "src/gen/x.ts": "// generated\nexport {};\n", "scripts/s.ts": "// s\nexport {};\n" };
	assert.match(run({ files }).stdout, /M1  src\/gen\/x\.ts:1/);
	assert.equal(run({ files, cfg: change((c) => c.comments.dirs.push("!src/gen/**")) }).status, 0);
	assert.match(run({ files, cfg: change((c) => c.comments.dirs.push("!src/gen/**", "scripts")) }).stdout, /M1  scripts\/s\.ts:1/);
});

test("1 ファイルにつき 3 件まで表示し、--all ですべて表示する。件数は全部を数える", () => {
	const files = { "src/a.ts": "// 1\n// 2\n// 3\n// 4\n// 5\nexport const a = 1;\n" };
	const r = run({ files });
	assert.match(r.stdout, /src\/a\.ts: ほか 2 件（--all ですべて表示する）/);
	assert.match(r.stdout, /違反 5 件/);
	assert.match(run({ files, args: ["--all"] }).stdout, /src\/a\.ts:5: コメント「5」/);
});

test("JS / TS でない言語は、行頭のコメントとブロックのコメントを数える（属性やシバンは数えない）", () => {
	const cfg = change((c) => ((c.source.extensions = [".ts", ".php", ".py", ".sql"]), 0));
	const files = { "src/b.php": "<?php\n#[Attr]\n# note\n// x\n/* b\n c */\n$a = 1;\n", "src/c.py": "#!/usr/bin/env python\n# note\nx = 1\n", "src/d.sql": "-- note\nselect 1;\n" };
	const r = run({ cfg, files, args: ["--all"] });
	assert.equal(r.status, 1);
	for (const want of [/src\/b\.php:3: コメント「note」/, /src\/b\.php:4: コメント「x」/, /src\/b\.php:5: コメント「b c」/, /src\/c\.py:2: コメント「note」/, /src\/d\.sql:1: コメント「note」/]) assert.match(r.stdout, want);
	assert.match(r.stdout, /違反 5 件/);
});

for (const [name, f, want] of [
	["comments が未宣言", (c) => delete c.comments, /M2  comments が宣言されていない/],
	["none に理由が無い", (c) => (c.comments = { none: "" }), /M2  comments の none は、理由の文字列だけを持つ/],
	["dirs が無い", (c) => (c.comments = { allow: [] }), /M2  comments は \{ "dirs"/],
	["知らないキー", (c) => (c.comments.exclude = []), /M2  comments に知らないキー「exclude」/],
	["allow の項目に理由が無い", (c) => (c.comments.allow = [{ pattern: "x" }]), /M2  comments\.allow\[0\] は \{ "pattern"/],
	["allow の正規表現が壊れている", (c) => (c.comments.allow = [{ pattern: "(", reason: "x" }]), /M2  comments\.allow\[0\]\.pattern の正規表現をコンパイルできない/],
	["コメントの書き方を知らない拡張子", (c) => c.source.extensions.push(".vue"), /M2  拡張子 \.vue のコメントの書き方を知らない/],
]) {
	test(`M2: ${name} は違反`, () => {
		const r = run({ cfg: change(f) });
		assert.equal(r.status, 1, r.stdout + r.stderr);
		assert.match(r.stdout, want);
	});
}

test("ひな形の設定は comments を none で持ち、そのまま通る", () => {
	const cfg = JSON.parse(readFileSync(TEMPLATE, "utf8"));
	assert.ok(typeof cfg.comments?.none === "string" && cfg.comments.none.trim());
	const r = run({ cfg });
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.match(r.stdout, /comments = none（/);
});
