//
//  run cases のテスト（node --test）。
//  一時ディレクトリに最小の host（harness.config.json / docs / エコーアダプタ）を組み立て、
//  アダプタの返答を adapter-table.json で差し替えながら終了コードと出力を検証する。
//  アダプタは cwd = host root で起動される契約なので、表と「見た要求」の記録はどちらも cwd 相対で読む。
//

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TOOL = join(dirname(fileURLToPath(import.meta.url)), "..", "run-cases.mjs");

//  エコーアダプタ: 要求ごとに adapter-table.json の replies["<operation>:<request.i_xxx または request.id>"]
//  （無ければ "<operation>:*"）を id つきで返す。crash / hang / silent / garbage で異常系を再現する
const ADAPTER = `
import { readFileSync, appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const table = JSON.parse(readFileSync("adapter-table.json", "utf8"));
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
	const req = JSON.parse(line);
	appendFileSync("adapter-seen.jsonl", line + "\\n");
	if (table.crash !== undefined) { console.error("boom"); process.exit(table.crash); }
	if (table.hang) { setInterval(() => appendFileSync("adapter-alive.log", "."), 50); return; }
	if (table.silent) return;
	if (table.garbage) { process.stdout.write("not json\\n"); return; }
	const r = req.request ?? {};
	const key = req.operation + ":" + (r.i_xxx ?? r.id ?? "");
	const reply = table.replies[key] ?? table.replies[req.operation + ":*"] ?? { error: "UNMAPPED" };
	process.stdout.write(JSON.stringify({ id: req.id, ...reply }) + "\\n");
});
`;

const COMPONENTS = `
authSchemes:
  bearer: { type: http, scheme: bearer }
errorCodes:
  INVALID_INPUT: { summary: 入力が不正 }
  NOT_FOUND: { summary: 見つからない }
`;

const CONTRACT = `
x-uc: UC-001
x-status: fixed
x-spec: ./UC.md
x-updated: 2026-09-14
operations:
  doThing:
    transport: http
    direction: outbound
    owned: true
    auth: bearer
    summary: 何かをする
    wire:
      method: POST
      path: /things
      success: 200
    request:
      type: object
      required: [i_xxx]
      properties:
        i_xxx: { type: string, minLength: 1 }
    response:
      type: object
      required: [id, status]
      properties:
        id: { type: integer }
        status: { type: string, const: ok }
    errors:
      - code: INVALID_INPUT
        when: i_xxx が空
        wire: { status: 400 }
    examples:
      ok:
        request: { i_xxx: "abc" }
        response: { id: 1, status: ok }
      invalid:
        request: { i_xxx: "" }
        error: INVALID_INPUT
  readThing:
    transport: sdk
    direction: outbound
    owned: false
    source: "https://example.com/sdk@1.2"
    auth: bearer
    summary: 外部 SDK から読む
    response: { type: object, properties: { id: { type: integer } } }
    errors:
      - code: NOT_FOUND
        when: 該当なし
    examples:
      ok: { request: { id: 7 }, response: { id: 7 } }
      missing: { request: { id: 0 }, error: NOT_FOUND }
`;

//  全 pass になる既定の表
const OK_TABLE = {
	replies: {
		"doThing:abc": { response: { id: 1, status: "ok" } },
		"doThing:": { error: "INVALID_INPUT" },
		"readThing:7": { response: { id: 7 } },
		"readThing:0": { error: "NOT_FOUND" },
	},
};

function makeHost({ table = OK_TABLE, adapter = "node adapter.mjs", contract = CONTRACT } = {}) {
	const root = mkdtempSync(join(tmpdir(), "run-cases-"));
	mkdirSync(join(root, "docs", "_shared"), { recursive: true });
	const ucDir = join(root, "docs", "goals", "GOAL-01-a", "UC-001-b");
	mkdirSync(ucDir, { recursive: true });
	writeFileSync(join(root, "docs", "_shared", "components.yaml"), COMPONENTS);
	writeFileSync(join(ucDir, "contract.yaml"), contract);
	writeFileSync(join(root, "adapter.mjs"), ADAPTER);
	writeFileSync(join(root, "adapter-table.json"), JSON.stringify(table));
	const commands = adapter === null ? { test: "true" } : { test: "true", contract_adapter: adapter };
	writeFileSync(join(root, "harness.config.json"), JSON.stringify({ docs: { goals_dir: "docs/goals" }, commands }, null, 2));
	return root;
}

//  hang のアダプタは 50 ミリ秒ごとに adapter-alive.log へ追記する。止まったプロセスが回収されるまで pid は残りうるので、
//  生存は「追記が続いているか」で見る
const heartbeat = (root) => (existsSync(join(root, "adapter-alive.log")) ? readFileSync(join(root, "adapter-alive.log"), "utf8").length : 0);
function assertAdapterStopped(root, message) {
	const before = heartbeat(root);
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
	assert.equal(heartbeat(root), before, message);
}

function run(root, ...args) {
	const r = spawnSync(process.execPath, [TOOL, "--root", root, ...args], { encoding: "utf8" });
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const seenOps = (root) =>
	existsSync(join(root, "adapter-seen.jsonl"))
		? readFileSync(join(root, "adapter-seen.jsonl"), "utf8")
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l).operation)
		: [];

test("全例が契約どおりなら exit 0 で pass 2", (t) => {
	const root = makeHost();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /pass {2}UC-001 doThing\.ok/);
	assert.match(r.stdout, /pass {2}UC-001 doThing\.invalid {2}error INVALID_INPUT/);
	assert.match(r.stdout, /pass 2 \/ fail 0 \/ skip 0/);
	//  既定では owned: false は送られない
	assert.deepEqual(seenOps(root), ["doThing", "doThing"]);
});

test("正常例の response が部分集合でなければ exit 1 で不一致パスを出す", (t) => {
	const root = makeHost({
		table: { replies: { ...OK_TABLE.replies, "doThing:abc": { response: { id: 1, status: "pending" } } } },
	});
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /fail {2}UC-001 doThing\.ok {2}status: 期待 "ok" \/ 実際 "pending"/);
	assert.match(r.stdout, /pass 1 \/ fail 1 \/ skip 0/);
});

test("異常例に別のコードが返れば exit 1", (t) => {
	const root = makeHost({ table: { replies: { ...OK_TABLE.replies, "doThing:": { error: "NOT_FOUND" } } } });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /fail {2}UC-001 doThing\.invalid {2}期待: error INVALID_INPUT \/ 実際: error NOT_FOUND/);
});

test("異常例に正常応答が返れば exit 1", (t) => {
	const root = makeHost({ table: { replies: { ...OK_TABLE.replies, "doThing:": { response: { id: 2 } } } } });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /期待: error INVALID_INPUT \/ 実際: 正常/);
});

test("skip 応答は skip に数え、失敗として exit 1 にする（ADR-0056）", (t) => {
	const root = makeHost({
		table: { replies: { ...OK_TABLE.replies, "doThing:abc": { skip: "XCTest からしか到達できない" } } },
	});
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root);
	assert.equal(r.status, 1, r.stderr);
	assert.match(r.stdout, /skip {2}UC-001 doThing\.ok {2}XCTest からしか到達できない/);
	assert.match(r.stdout, /pass 1 \/ fail 0 \/ skip 1 \(skip は検査されていないので失敗に数える\)/);
});

test("アダプタが異常終了すれば exit 2 で stderr の末尾を出す", (t) => {
	const root = makeHost({ table: { crash: 3, replies: {} } });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root);
	assert.equal(r.status, 2);
	assert.match(r.stderr, /アダプタ異常/);
	assert.match(r.stderr, /\| boom/);
});

test("JSON でない行を返せば exit 2", (t) => {
	const root = makeHost({ table: { garbage: true, replies: {} } });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root);
	assert.equal(r.status, 2);
	assert.match(r.stderr, /アダプタ異常: stdout に JSON でない行がある/);
});

test("応答が来ないまま生き続ければ --timeout で exit 2", (t) => {
	const root = makeHost({ table: { hang: true, replies: {} } });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root, "--timeout", "1");
	assert.equal(r.status, 2);
	assert.match(r.stderr, /タイムアウト（1 秒）/);
	//  シェルの子として動いていたアダプタも止まっている（シェルだけを止めると残り、run cases が終わらなくなる）
	assert.ok(heartbeat(root) > 0, "アダプタが動き始めていない（テストの前提が成り立っていない）");
	assertAdapterStopped(root, "タイムアウトの後もアダプタが動き続けている");
});

test("run cases が SIGTERM で止められたら、アダプタも止めてから終わる", async (t) => {
	const root = makeHost({ table: { hang: true, replies: {} } });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const child = spawn(process.execPath, [TOOL, "--root", root, "--timeout", "30"], { stdio: "ignore" });
	const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
	//  アダプタが動き始めるまで待つ（最長 10 秒）
	for (let i = 0; i < 200 && heartbeat(root) === 0; i++) await new Promise((r) => setTimeout(r, 50));
	assert.ok(heartbeat(root) > 0, "アダプタが動き始めていない（テストの前提が成り立っていない）");
	child.kill("SIGTERM");
	const { signal } = await exited;
	assert.equal(signal, "SIGTERM");
	assertAdapterStopped(root, "run cases が止められた後もアダプタが動き続けている");
});

test("応答を返さずに終了すれば未応答の id を挙げて exit 2", (t) => {
	const root = makeHost({ table: { silent: true, replies: {} } });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root);
	assert.equal(r.status, 2);
	assert.match(r.stderr, /アダプタ異常: 応答が無い要求がある（id=1,2 \/ 2 件）/);
});

test("commands.contract_adapter が無く、実行する実例があれば exit 1（ADR-0056）", (t) => {
	const root = makeHost({ adapter: null });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root);
	assert.equal(r.status, 1, r.stderr);
	assert.match(r.stdout, /commands\.contract_adapter 未宣言: 実行する実例が 2 件あるのに実行できない/);
	assert.equal(seenOps(root).length, 0);
});

test("commands.contract_adapter が無くても、実行する実例が無ければ exit 0", (t) => {
	const root = makeHost({ adapter: null });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root, "--uc", "UC-999");
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /実行する実例が無い/);
});

test("harness.config.json が無ければ exit 2", (t) => {
	const root = makeHost();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	rmSync(join(root, "harness.config.json"));
	const r = run(root);
	assert.equal(r.status, 2);
	assert.match(r.stderr, /設定が無い/);
});

test("--include-external で owned: false の操作も送る", (t) => {
	const root = makeHost();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root, "--include-external");
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(seenOps(root), ["doThing", "doThing", "readThing", "readThing"]);
	assert.match(r.stdout, /pass {2}UC-001 readThing\.ok/);
	assert.match(r.stdout, /pass {2}UC-001 readThing\.missing/);
	assert.match(r.stdout, /pass 4 \/ fail 0 \/ skip 0/);
});

test("--json は results と summary を出す", (t) => {
	const root = makeHost({
		table: { replies: { ...OK_TABLE.replies, "doThing:abc": { response: { id: 1, status: "pending" } } } },
	});
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root, "--json");
	assert.equal(r.status, 1);
	const out = JSON.parse(r.stdout);
	assert.deepEqual(Object.keys(out), ["results", "summary"]);
	assert.deepEqual(out.summary, { pass: 1, fail: 1, skip: 0 });
	assert.deepEqual(out.results[0], {
		uc: "UC-001",
		operation: "doThing",
		case: "ok",
		verdict: "fail",
		detail: 'status: 期待 "ok" / 実際 "pending"',
	});
	assert.deepEqual(out.results[1], { uc: "UC-001", operation: "doThing", case: "invalid", verdict: "pass", detail: "error INVALID_INPUT" });
});

test("--uc で絞れる。該当なしなら何も送らず exit 0", (t) => {
	const root = makeHost();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root, "--uc", "UC-999");
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /pass 0 \/ fail 0 \/ skip 0/);
	assert.equal(seenOps(root).length, 0);
});

test("draft の契約は既定で飛ばし、--all で実行する", (t) => {
	const root = makeHost({ contract: CONTRACT.replace("x-status: fixed", "x-status: draft") });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	assert.match(run(root).stdout, /pass 0 \/ fail 0 \/ skip 0/);
	const r = run(root, "--all");
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /pass 2 \/ fail 0 \/ skip 0/);
});

test("response も error も events も無い例は fail（例の不備）として報告する", (t) => {
	const root = makeHost({
		contract: CONTRACT.replace("        error: INVALID_INPUT\n", "        note: forgot\n"),
	});
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /fail {2}UC-001 doThing\.invalid {2}例が不正: response も error も events も無い/);
	//  不備の例はアダプタに送らない
	assert.deepEqual(seenOps(root), ["doThing"]);
});

test("配列は長さと要素ごとの部分集合で比べ、ネストしたパスを報告する", (t) => {
	const contract = CONTRACT.replace(
		"        response: { id: 1, status: ok }",
		"        response: { id: 1, items: [{ status: ok }, { status: ok }] }",
	);
	const root = makeHost({
		contract,
		table: { replies: { ...OK_TABLE.replies, "doThing:abc": { response: { id: 1, items: [{ status: "ok" }, { status: "pending", n: 1 }] } } } },
	});
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /items\[1\]\.status: 期待 "ok" \/ 実際 "pending"/);
});

test("--docs の指す場所が、設定の docs.goals_dir と違えば、実例が無いとして通さず exit 2（ほかの検査ツールと別の木を読まない）", (t) => {
	const root = makeHost();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root, "--docs", "documentation");
	assert.equal(r.status, 2, r.stdout + r.stderr);
	assert.match(r.stderr, /仕様の置き場が 2 通りに決まっている: 設定の docs\.goals_dir は .*docs\/goals、docs のフォルダ（--docs）から決まる場所は .*documentation\/goals/);
});

//  ---- stream の例: 観測者ごとに届いたイベントを照合する（ADR-0061）----

const STREAM_CONTRACT = `
x-uc: UC-001
x-status: fixed
x-spec: ./UC.md
x-updated: 2026-09-14
observers:
  neighbor: 同じ場所を見ている別の利用者
operations:
  move:
    transport: stream
    direction: outbound
    owned: true
    auth: none
    summary: 位置を動かす
    entry: move
    request:
      type: object
      required: [i_xxx]
      properties:
        i_xxx: { type: string }
    response: { type: object, properties: { at: { type: string } } }
    errors:
      - code: INVALID_INPUT
        when: 動けない位置
    examples:
      ok:
        request: { i_xxx: "abc" }
        response: { at: "abc" }
        events:
          self: []
          neighbor:
            - { entry: avatarMoved, payload: { userId: u1, at: "abc" } }
      invalid:
        request: { i_xxx: "" }
        error: INVALID_INPUT
        events: { neighbor: [] }
  avatarMoved:
    transport: stream
    direction: inbound
    owned: true
    auth: none
    summary: ほかの利用者が動いた
    entry: avatarMoved
    request: { type: object, properties: { userId: { type: string }, at: { type: string } } }
  avatarLeft:
    transport: stream
    direction: inbound
    owned: true
    auth: none
    summary: ほかの利用者が去った
    entry: avatarLeft
    request: { type: object, properties: { userId: { type: string } } }
    examples:
      graceExpired:
        events:
          neighbor:
            - { entry: avatarLeft, payload: { userId: u1 } }
`;

const STREAM_OK = {
	replies: {
		"move:abc": {
			response: { at: "abc" },
			//  例に書いていない観測者（stranger）は見ない
			events: { self: [], neighbor: [{ entry: "avatarMoved", payload: { userId: "u1", at: "abc" } }], stranger: [{ entry: "x" }] },
		},
		"move:": { error: "INVALID_INPUT", events: { neighbor: [] } },
		"avatarLeft:": { events: { neighbor: [{ entry: "avatarLeft", payload: { userId: "u1" } }] } },
	},
};

const streamHost = (t, replies = {}) => {
	const root = makeHost({ contract: STREAM_CONTRACT, table: { replies: { ...STREAM_OK.replies, ...replies } } });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	return root;
};

test("stream: 応答と観測者ごとの events が例どおりなら pass。events だけの例も実行し、observe を渡す", (t) => {
	const root = streamHost(t);
	const r = run(root);
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.match(r.stdout, /pass {2}UC-001 avatarLeft\.graceExpired/);
	assert.match(r.stdout, /pass 3 \/ fail 0 \/ skip 0/);
	const seen = readFileSync(join(root, "adapter-seen.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
	assert.deepEqual(seen.map((q) => [q.operation, q.case, q.entry, q.observe]), [
		["move", "ok", "move", ["self", "neighbor"]],
		["move", "invalid", "move", ["neighbor"]],
		["avatarLeft", "graceExpired", "avatarLeft", ["neighbor"]],
	]);
});

test("stream: 余分なイベント・届くはずのない相手への配信は fail", (t) => {
	const root = streamHost(t, {
		"move:abc": { response: { at: "abc" }, events: { self: [{ entry: "avatarMoved", payload: {} }], neighbor: [{ entry: "avatarMoved", payload: { userId: "u1", at: "abc" } }] } },
		"move:": { error: "INVALID_INPUT", events: { neighbor: [{ entry: "avatarMoved", payload: {} }] } },
	});
	const r = run(root);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /fail {2}UC-001 move\.ok {2}events\.self: 期待 長さ 0 \/ 実際 長さ 1/);
	assert.match(r.stdout, /fail {2}UC-001 move\.invalid {2}events\.neighbor: 期待 長さ 0 \/ 実際 長さ 1/);
});

test("stream: イベントの種別・payload・順序の不一致、観測者の欠落は fail", (t) => {
	const root = streamHost(t, {
		"move:abc": { response: { at: "abc" }, events: { self: [], neighbor: [{ entry: "avatarLeft", payload: { userId: "u1", at: "abc" } }] } },
		"avatarLeft:": { events: {} },
	});
	const r = run(root);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /move\.ok {2}events\.neighbor\[0\]\.entry: 期待 "avatarMoved" \/ 実際 "avatarLeft"/);
	assert.match(r.stdout, /avatarLeft\.graceExpired {2}events\.neighbor: 期待 .* \/ 実際 \(無し\)/);
});

test("stream: 例が events を持つのに応答に events が無ければアダプタ異常（exit 2）", (t) => {
	const root = streamHost(t, { "move:abc": { response: { at: "abc" } } });
	const r = run(root);
	assert.equal(r.status, 2, r.stdout + r.stderr);
	assert.match(r.stdout + r.stderr, /例が events を持つのに応答に events が無い/);
});

//  ---- 応答の形の照合（ADR-0081） ---------------------------------------------------

//  doThing の response を差し替えた契約と、その応答で実行する
const shapeRun = (t, { response, reply, example = "{ id: 1 }", extraTop = "", components = null }) => {
	const contract = CONTRACT.replace(/    response:\n      type: object\n      required: \[id, status\]\n      properties:\n        id: \{ type: integer \}\n        status: \{ type: string, const: ok \}\n/, `    response: ${response}\n`).replace("response: { id: 1, status: ok }", `response: ${example}`) + extraTop;
	assert.notEqual(contract, CONTRACT + extraTop);
	const root = makeHost({ contract, table: { replies: { ...OK_TABLE.replies, "doThing:abc": { response: reply } } } });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	if (components) writeFileSync(join(root, "docs", "_shared", "components.yaml"), COMPONENTS + components);
	return run(root);
};

test("形: 契約の properties に無い項目を返せば fail（実例に書いていない項目も見逃さない）", (t) => {
	const root = makeHost({ table: { replies: { ...OK_TABLE.replies, "doThing:abc": { response: { id: 1, status: "ok", desk: "A-1" } } } } });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const r = run(root);
	assert.equal(r.status, 1, r.stdout);
	assert.match(r.stdout, /fail {2}UC-001 doThing\.ok {2}desk: 契約に無い項目（実際 "A-1"）。契約の properties に書くか、返すのをやめる/);
});

for (const [name, response, reply, want] of [
	["additionalProperties: true と書いた object は余分を認める", "{ type: object, properties: { id: { type: integer } }, additionalProperties: true }", { id: 1, more: 1 }, null],
	["additionalProperties に形を書けば、余分な項目をその形で照合する", "{ type: object, properties: { id: { type: integer } }, additionalProperties: { type: string } }", { id: 1, more: 1 }, /more: 契約の型は string \/ 実際 1/],
	["properties を書いていない object は、中を見ない", "{ type: object }", { id: 1, more: 1 }, null],
	["properties が無くても additionalProperties: false なら余分は fail", "{ type: object, additionalProperties: false }", { id: 1 }, /id: 契約に無い項目/],
	["入れ子の object の余分も fail", "{ type: object, properties: { id: { type: integer }, seat: { type: object, properties: { no: { type: integer } } } } }", { id: 1, seat: { no: 2, desk: "A" } }, /seat\.desk: 契約に無い項目/],
	["配列の要素の余分も fail", "{ type: object, properties: { id: { type: integer }, items: { type: array, items: { type: object, properties: { no: { type: integer } } } } } }", { id: 1, items: [{ no: 1 }, { no: 2, x: 0 }] }, /items\[1\]\.x: 契約に無い項目/],
	["型が違う", "{ type: object, properties: { id: { type: integer }, name: { type: string } } }", { id: 1, name: 5 }, /name: 契約の型は string \/ 実際 5/],
	["integer に小数", "{ type: object, properties: { id: { type: number }, n: { type: integer } } }", { id: 1, n: 1.5 }, /n: 契約の型は integer \/ 実際 1\.5/],
	["required の項目が無い（実例に書いていなくても）", "{ type: object, required: [id, name], properties: { id: { type: integer }, name: { type: string } } }", { id: 1 }, /name: 契約の required の項目が無い/],
	["enum に無い値", "{ type: object, properties: { id: { type: integer }, state: { type: string, enum: [open, closed] } } }", { id: 1, state: "lost" }, /state: 契約の enum（"open" \/ "closed"）に無い値 "lost"/],
	["nullable: true は null を通す", "{ type: object, properties: { id: { type: integer }, note: { type: string, nullable: true } } }", { id: 1, note: null }, null],
	["nullable でない項目の null は fail", "{ type: object, properties: { id: { type: integer }, note: { type: string } } }", { id: 1, note: null }, /note: 契約の型は string \/ 実際 null/],
	["allOf は、枝の項目を合わせて 1 つの object として見る", "{ allOf: [{ type: object, properties: { id: { type: integer } } }, { type: object, properties: { name: { type: string } } }] }", { id: 1, name: "a" }, null],
	["allOf のどの枝にも無い項目は fail", "{ allOf: [{ type: object, properties: { id: { type: integer } } }, { type: object, properties: { name: { type: string } } }] }", { id: 1, name: "a", desk: 1 }, /desk: 契約に無い項目/],
	["anyOf のどの形にも合わない", "{ type: object, properties: { id: { anyOf: [{ type: string }, { type: boolean }] } } }", { id: 1 }, /id: 契約の anyOf のどの形にも合わない/],
]) {
	test(`形: ${name}`, (t) => {
		const r = shapeRun(t, { response, reply });
		if (want === null) return assert.equal(r.status, 0, r.stdout + r.stderr);
		assert.equal(r.status, 1, r.stdout + r.stderr);
		assert.match(r.stdout, want);
	});
}

test("形: $ref（契約の schemas と _shared）の先の形で照合し、先に無い項目は fail", (t) => {
	const response = '{ type: object, properties: { id: { type: integer }, seat: { $ref: "#/schemas/Seat" }, owner: { $ref: "../../../_shared/components.yaml#/schemas/Owner" } } }';
	const extraTop = "schemas:\n  Seat:\n    type: object\n    properties:\n      no: { type: integer }\n";
	const components = "schemas:\n  Owner:\n    type: object\n    required: [name]\n    properties:\n      name: { type: string }\n";
	assert.equal(shapeRun(t, { response, extraTop, components, reply: { id: 1, seat: { no: 1 }, owner: { name: "a" } } }).status, 0);
	assert.match(shapeRun(t, { response, extraTop, components, reply: { id: 1, seat: { no: 1, desk: "A" }, owner: { name: "a" } } }).stdout, /seat\.desk: 契約に無い項目/);
	assert.match(shapeRun(t, { response, extraTop, components, reply: { id: 1, seat: { no: 1 }, owner: {} } }).stdout, /owner\.name: 契約の required の項目が無い/);
	assert.match(shapeRun(t, { response: '{ type: object, properties: { id: { $ref: "#/schemas/Nothing" } } }', reply: { id: 1 } }).stdout, /fail {2}UC-001 doThing\.ok {2}id: 契約の \$ref の先が無い: #\/schemas\/Nothing/);
});

test("形: 届いたイベントの payload も、そのイベントの操作の request の形と照合する", (t) => {
	const r = run(streamHost(t, { "move:abc": { response: { at: "abc" }, events: { self: [], neighbor: [{ entry: "avatarMoved", payload: { userId: "u1", at: "abc", seq: 9 } }] } } }));
	assert.equal(r.status, 1, r.stdout);
	assert.match(r.stdout, /fail {2}UC-001 move\.ok {2}events\.neighbor\[0\]\.payload\.seq: 契約に無い項目/);
});
