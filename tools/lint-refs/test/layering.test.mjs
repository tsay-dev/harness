//  層の向き（C6）のテスト。JS / TS の import は字句で読み、参照先のパスが属する層で判定する（ADR-0082）。
//  紐づきの揃った最小のプロジェクトに layering を宣言し、usecase から infra への依存を、書き方を変えて 1 つずつ置く
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { foldReqFiles } from "../../_shared/test/fold-reqs.mjs";
import { foldOverview } from "../../_shared/test/fold-overview.mjs";
import { toolOf, project } from "../../_shared/test/refs-linked-fixture.mjs";
import { importsOf } from "../../_shared/js-imports.mjs";

const LAYERING = { root: "src", forbidden: { domain: ["usecase", "infra"], usecase: ["infra"] }, aliases: { "@/": "src/" } };
const run = (t, { files = {}, layering = LAYERING, configure = () => {} } = {}) => {
	const root = project(t, {
		files: { "package.json": JSON.stringify({ dependencies: { zod: "1", "@prisma/client": "1", "firebase": "1" }, devDependencies: { "@types/lodash": "1" } }), ...files },
		configure: (cfg) => {
			cfg.layering = layering;
			configure(cfg);
		},
	});
	foldReqFiles(root);
	foldOverview(root);
	return spawnSync("node", [toolOf("lint-refs"), "--root", root, "--only", "C6"], { encoding: "utf8" });
};
const usecase = (body) => ({ "src/usecase/x.ts": `${body}\nexport function createX() {}\n` });

test("C6: 層の向きを守っていれば違反なし（外のパッケージ、node の組み込み、同じ層、許された層への import）", (t) => {
	const r = run(t, {
		files: {
			...usecase('import { z } from "zod";\nimport { readFileSync } from "node:fs";\nimport path from "path";\nimport _ from "lodash";\nimport { Prisma } from "@prisma/client/runtime";\nimport { y } from "./y";\nimport { E } from "../domain/errors";\nimport type { D } from "@/domain/errors";'),
			"src/infra/db.ts": 'import { createX } from "../usecase/x";\nimport { initializeApp } from "firebase/app";\nexport const db = {};\n',
		},
	});
	assert.equal(r.status, 0, r.stdout + r.stderr);
});

for (const [name, body, want] of [
	["1 行の import", 'import { db } from "../infra/db";', /src\/usecase\/x\.ts:1: usecase 層が infra 層へ依存（\.\.\/infra\/db）/],
	["複数行に分けた import", 'import {\n  db,\n  tx,\n} from "../infra/db";', /src\/usecase\/x\.ts:4: usecase 層が infra 層へ依存/],
	["import type", "import type { Db } from '../infra/db';", /usecase 層が infra 層へ依存/],
	["副作用だけの import", 'import "../infra/setup";', /usecase 層が infra 層へ依存/],
	["export … from", 'export * from "../infra/db";', /usecase 層が infra 層へ依存/],
	["動的 import", 'const m = await import("../infra/db");', /usecase 層が infra 層へ依存/],
	["複数行の動的 import", 'const m = await import(\n  "../infra/db"\n);', /src\/usecase\/x\.ts:1: usecase 層が infra 層へ依存/],
	["型の位置の import()", 'type Db = import("../infra/db").Db;', /usecase 層が infra 層へ依存/],
	["require", 'const db = require("../infra/db");', /usecase 層が infra 層へ依存/],
	["別名（layering.aliases）での import", 'import { db } from "@/infra/db";', /usecase 層が infra 層へ依存（@\/infra\/db）/],
	["層のディレクトリそのもの（index）への import", 'import { db } from "../infra";', /usecase 層が infra 層へ依存（\.\.\/infra）/],
	["${} の無いテンプレートで書いた動的 import", "const m = await import(`../infra/db`);", /usecase 層が infra 層へ依存/],
	["参照先が文字列でない動的 import は、判定できないとして違反にする", "const m = await import(`../infra/${name}`);", /src\/usecase\/x\.ts:1: usecase 層の import\(\) の参照先が文字列 1 つでないので、どの層を指すか判定できない/],
	["依存にも aliases にも無い参照先は、分からないとして違反にする", 'import { db } from "~/infra/db";', /usecase 層の参照先 "~\/infra\/db" がどこを指すか分からない（package\.json の依存にも layering\.aliases にも無い/],
]) {
	test(`C6: ${name}`, (t) => {
		const r = run(t, { files: usecase(body) });
		assert.equal(r.status, 1, r.stdout + r.stderr);
		assert.match(r.stdout, want);
	});
}

test("C6: コメント・文字列・正規表現の中に書いた import は数えない", (t) => {
	const body = '// import { db } from "../infra/db";\n/* import("../infra/db") */\nconst s = "import x from \'../infra/db\'";\nconst t = `from "../infra/db"`;\nconst re = /from "..\\/infra\\/db"/;';
	assert.equal(run(t, { files: usecase(body) }).status, 0);
});

test("C6: source の範囲の外（source.dirs から外したテスト）の import は見ない", (t) => {
	const files = { "src/usecase/x.test.ts": 'import { db } from "../infra/db";\n' };
	assert.equal(run(t, { files }).status, 0);
	const r = run(t, { files, configure: (cfg) => (cfg.source.dirs = ["src"]) });
	assert.match(r.stdout, /src\/usecase\/x\.test\.ts:1: usecase 層が infra 層へ依存/);
});

test("C6: layer_pattern が */{layer} なら、第 2 階層を層として読み、参照先も同じ読み方で判定する", (t) => {
	const layering = { root: "src/features", layer_pattern: "*/{layer}", forbidden: { domain: ["data"] }, aliases: { "@/": "src/" } };
	const ok = run(t, { layering, files: { "src/features/order/domain/a.ts": 'import { b } from "./b";\nimport { c } from "../ui/c";\n' } });
	assert.equal(ok.status, 0, ok.stdout + ok.stderr);
	const r = run(t, { layering, files: { "src/features/order/domain/a.ts": 'import { r } from "../data/repo";\nimport { s } from "@/features/stock/data/repo";\n' } });
	assert.match(r.stdout, /src\/features\/order\/domain\/a\.ts:1: domain 層が data 層へ依存/);
	assert.match(r.stdout, /src\/features\/order\/domain\/a\.ts:2: domain 層が data 層へ依存（@\/features\/stock\/data\/repo）/);
});

test("C6: JS / TS でない言語のファイルは、import_patterns の正規表現で読む", (t) => {
	const layering = { root: "src", forbidden: { usecase: ["infra"] }, import_patterns: ["^\\s*use\\s+App\\\\{layer}\\\\"] };
	const configure = (cfg) => (cfg.source.extensions = [".ts", ".php"]);
	const r = run(t, { layering, configure, files: { "src/usecase/a.php": "<?php\nuse App\\infra\\Db;\n" } });
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.match(r.stdout, /src\/usecase\/a\.php: usecase 層が infra 層へ依存/);
});

test("C6 の設定エラー（exit 2）: JS / TS だけなのに import_patterns がある、JS / TS でない拡張子があるのに無い、aliases の型、知らないキー", (t) => {
	const err = (layering, configure) => {
		const r = run(t, { layering: { root: "src", forbidden: { usecase: ["infra"] }, ...layering }, configure });
		assert.equal(r.status, 2, r.stdout + r.stderr);
		return r.stderr;
	};
	assert.match(err({ import_patterns: ["x{layer}"] }), /layering\.import_patterns は、JS \/ TS のファイルには使わない[^]*キーを削除する/);
	assert.match(err({}, (cfg) => (cfg.source.extensions = [".ts", ".php"])), /layering\.import_patterns が無い（source\.extensions に JS \/ TS でない拡張子 \.php がある/);
	assert.match(err({ aliases: ["@/"] }), /layering\.aliases は/);
	assert.match(err({ import_pattern: [] }), /layering に知らないキー「import_pattern」がある/);
});

test("importsOf: 字句の読み違いは、その行の中に留まる（JSX の本文の引用符や / の後ろの import を落とさない）", () => {
	const src = 'const a = <p title="x">don\'t stop / go</p>;\nconst q = a / b / c;\nconst o = { from: "../infra/key" };\nobj.import("../infra/method");\nfunction require(name) {}\nimport k from "../infra/after";\n';
	assert.deepEqual(importsOf(src), [{ spec: "../infra/after", line: 6, how: "from" }]);
});
