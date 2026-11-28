# run cases

harness に同梱する依存なしの Node ツール。利用プロジェクトの実装に対して境界契約を**実行**する。
`harness lint spec` は契約の*書式*、`harness lint refs` は docs とコードの*参照*の解決を証明する。
このツールは残る隔たり、すなわち実装が契約どおりに応答することを確認する。

## 検査内容

すべての `fixed` 契約（仕様の木の UC のフォルダの `contract.yaml`）は、操作ごとに実値の `examples` を持つ。
少なくとも成功例一つと、各 `errors[].code` の失敗例一つがある（lint spec が保証）。それらを fixture とする。
run cases は各例を**利用プロジェクトが書いたアダプタープロセス**で実装へ渡し、応答を例に照らして判定する。

- 成功例（`response:` があり `error:` がない）は、例の response を含む response を返す必要がある
  （部分集合の一致。下記参照）。返した response は、契約の `response` の形にも合う必要がある
  （型、`required`、`enum` など。契約の `properties` に無い項目を返せば失敗。下記「応答の形」）。
- 失敗例（`error: CODE`）は、正確にそのコードの error を返す必要がある。

これにより、agent が両方を読む代わりに機械で契約 ↔ 実装の接続を検査する。意味は検査しない。
一致する `response: { status: ok }` は形状を証明するが、その背後の REQ の充足は証明しない。
それは各 REQ の `## 検証方針` に宣言したテストの担当。

## 使い方

```bash
harness run cases [--root <host root>] [--config harness.config.json] [--docs docs]
                                          [--uc UC-012 ...] [--all] [--include-external] [--json] [--timeout 120]
```

| フラグ | 意味 |
| --- | --- |
| `--root` | 利用プロジェクト直下（既定: 現在のディレクトリ）。アダプターはここを cwd に実行 |
| `--config` | 読む `harness.config.json`（既定: `<root>/harness.config.json`）。設定欠落は exit `2`。探索はしない |
| `--docs` | root からの docs 相対ディレクトリ（既定: `docs`）。契約は、`<docs>/goals` の直下のゴールのフォルダの、直下の UC のフォルダの `contract.yaml`（数え方は lint spec・lint refs・lint entries と同じ `../_shared/spec-tree.mjs`。それより深い場所や、`.`・`_` で始まるフォルダの契約は、どのツールも読まない）。`<docs>/goals` が無いか、設定の `docs.goals_dir` と別の場所を指していれば exit `2` |
| `--uc` | `x-uc` が一致する契約だけ（繰り返し指定、またはカンマ区切り） |
| `--all` | `draft` 契約も実行（既定: `x-status: fixed` のみ） |
| `--include-external` | `owned: false` 操作も実行（既定: `owned: true` のみ）。外部境界は写しであり自身のものではないため明示選択 |
| `--json` | テキストの代わりに `{ results: [{uc, operation, case, verdict, detail}], summary: {pass, fail, skip} }` を表示 |
| `--timeout` | アダプターを含む全実行の秒数（既定 `120`） |

テキスト出力は例ごとに一行、続いて集計:

```
pass  UC-012 createItem.ok
fail  UC-012 createItem.ok  items[0].status: 期待 "ok" / 実際 "pending"
pass  UC-012 createItem.invalid  error INVALID_INPUT
skip  UC-012 openItem.ok  XCTest 経由でのみ到達可能
pass 2 / fail 1 / skip 1 (skip は検査されていないので失敗に数える)
```

終了コード: `0` = `fail` も `skip` もない / `1` = 一つ以上の `fail` か `skip`、または実行する実例があるのにアダプターが無い /
`2` = 設定またはアダプターエラー（`harness.config.json` 欠落、`<docs>/goals` が無い、解析不能な契約、アダプターの異常終了 /
タイムアウト / プロトコル違反）。`<docs>/goals` の不在を失敗にするのは、`--docs` の書き損じで「実行する実例が無い」と
黙って通らないため（ADR-0056）。docs をまだ持たない利用プロジェクトは `docs/goals/` を作る（空なら `.gitkeep` を置く）。`operations: {}` の操作は表示せずスキップする。
`response` も `error` も `events` もない例は、それ自体を `fail` として報告する（不正な例。アダプターへは送らない）。

`commands.contract_adapter` が**未宣言**で、実行する実例があれば失敗（`1`）にする（ADR-0056）:

```
[run cases] commands.contract_adapter 未宣言: 実行する実例が 2 件あるのに実行できない（アダプタを書いて宣言する）
```

実行する実例が 1 件も無い（fixed 契約が無い、すべて `operations: {}` など）ときだけ、アダプターなしで `0` で終える。
利用プロジェクトがアダプター作成前に harness の残りを導入でき、接続が検証済みだと装わないためのもの。

## アダプターの契約

アダプターだけが利用プロジェクトの実装への到達方法を知る。run cases は:

1. `commands.contract_adapter` を**一実行につき一度**起動する（`shell: true`、`cwd` = 利用プロジェクト直下）。POSIX では、アダプターを別のプロセスグループで起動する。制限時間や応答の異常で止めるときに、シェルの子として動くアダプター（とその子）までまとめて止めるためである。端末の Ctrl-C などグループ宛てのシグナルはアダプターに直接は届かないので、run cases が `SIGINT` / `SIGTERM` / `SIGHUP` を受けたらアダプターを止めてから終わる。`SIGKILL` で止められたときは止められず、アダプターが残る。Windows ではシェルだけを止める。
2. **例ごとに JSON 一行**を契約順で stdin に書き、stdin を閉じる。
3. stdout を**一行ずつ**読み、`id` でリクエストと応答を対応付ける。
4. 終了を待つ。

リクエスト行（例ごとに一つ）:

```json
{"id":1,"uc":"UC-012","operation":"createItem","transport":"http","direction":"outbound","owned":true,
 "auth":"bearer","wire":{"method":"POST","path":"/items","success":201},"entry":null,
 "request":{"title":"abc"},"case":"ok","observe":null}
```

契約に `wire`、`entry`、`request` がない場合は `null`。`observe` は例が `events` を持つとき（`transport: stream`）、
その観測者名の配列（`self` と契約の `observers` に宣言した名前）。それ以外は `null`。`auth` は契約の scheme 名
（`none` または `_shared` の `authSchemes` キー）。

応答行 — リクエストの `id` を付け、次の三つのうち正確に一つ:

```json
{"id":1,"response":{"id":42,"status":"ok"}}
{"id":1,"error":"INVALID_INPUT"}
{"id":1,"skip":"XCTest 経由でのみ到達可能"}
```

`observe` が配列の要求には、応答に `events` を添える。観測者ごとに、その例の実行で届いたイベントを届いた順に並べる:

```json
{"id":2,"response":{"id":"m1"},"events":{"self":[],"roommate":[{"entry":"messagePosted","payload":{"id":"m1","text":"こんにちは"}}]}}
{"id":3,"events":{"roommate":[{"entry":"memberLeft","payload":{"userId":"u1"}}]}}
```

2 行目は届くイベント自身の例（`events` だけの例）への応答で、`response` も `error` も要らない。アダプターは
`case` 名からその状況（時間経過、失効など）を作り、観測者を用意して届いたイベントを集める。

規則:

- 応答順序は任意だが、各リクエストには正確に一つの応答が必要。欠落 / 未知 / 重複の `id`、
  stdout の非 JSON 行、`response` / `error` / `skip` が一つもない応答（`events` だけの例を除く）、`observe` が配列なのに `events` がない応答、
  非ゼロ終了は**アダプターエラー**。
  exit `2` とし、診断用にアダプター stderr の末尾 20 行を表示する。
- アダプター自身の出力は **stderr** へ。stdout はプロトコルの経路。
- `skip` には一行の理由を入れる。skip した例は失敗に数える（紐づきに例外を作らない。ADR-0056）。
- アダプターは契約を読む必要がない。振り分けに必要なすべてをリクエスト行が持つ。

## 応答が JSON でない操作

画像、HTML、ファイルを返す操作（静的なファイルや画面の配信など）も、契約に書いて実例で実行する。契約の `response` と実例には、アダプターが返す JSON の形を書く。アダプターは、実装の応答から確かめたい事実だけを JSON にして返す（例: `{"id":3,"response":{"contentType":"image/png"}}`）。本文そのものは実例に書かない。判定は、ほかの操作と同じ部分集合の一致である。何でも受ける経路（`wire.path: /assets/*`）の実例は、`request` に具体的なパスを書く。書き方の全体は `../lint-entries/README.md` の「機能の仕様ではない入口」。

## アダプターの作成

アダプターは利用プロジェクトのコードで、その repository に置く（例: `scripts/contract-adapter.ts`）。
小さな振り分け器として、stdin を一行ずつ読み、`operation`（UC 間で名前が重複するなら `uc` も）で実装を選び、
呼び出して結果を応答に変換する。スタックごとの指針:

- **Next.js** — route handler または server action を直接 import し、**プロセス内**で呼ぶ。
  `request` から `Request`（または action の引数）を構築し、例同士が依存しないようメモリー内または
  トランザクション内のテスト DB で実行し、JSON body を `response` に読む。throw された domain error や
  エラー body を契約 `code` に変換する（利用プロジェクトには既に単一エラーコード正本 — `harness.config.json` の
  `contract.error_source` — があるので、通常は一行の対応）。開発サーバーを起動して HTTP で呼ばない。
  目的はネットワークでなく境界の形状。
- **PHP（Crow / 素の PHP）** — フレームワークを一度初期化し、操作を所有するモジュールを読み込み、
  デコードした `request` で action 関数を呼ぶ。返った配列 / throw された例外を捕捉して `response` / `error` に
  変換する。例ごとにロールバックするトランザクションか使い捨て DB を使う。
- **Swift / SwiftUI** — 通常の実行可能 target（SwiftPM ライブラリの use-case 型）から到達できる操作はそこで呼ぶ。
  XCTest **のみ**で到達できる操作（UI に結合したコード、デバイス機能）は、ライブラリ target から呼べる形に
  境界を切り出す。`skip` は失敗に数えるので、到達できないままにはできない。
- **外部境界**（`owned: false`）— `--include-external` の場合だけ記録済み fixture または sandbox アカウントで実行し、
  本番には接続してはならない。既定では `owned: false` の操作は実行しない（写しであり自身の実装ではない。
  このアプリが呼ばれる側の操作の入口は、`harness lint entries` が入口の一覧と突き合わせる）。

## 判定規則

**成功例**の応答は `response` であり、`subset(example.response, reply.response)` が成立しなければならない:

- プリミティブ（string / number / boolean / null）は厳密に等しい（`===`）。
- 配列は**同じ長さ**で、各要素が同じ index の要素の部分集合。
- object は例の全キーが応答に存在し、その部分集合であること。例に書いていないキーは、この一致では見ない
  （契約に無い項目を返していないかは、下の「応答の形」が見る）。

最初の不一致をパスで報告する: `items[0].status: 期待 "ok" / 実際 "pending"`。
欠落キーは `実際 (無し)`、長さの不一致は `期待 長さ 2 / 実際 長さ 3`。
成功例への `error` 応答は `期待: 正常 / 実際: error CODE` で失敗する。

### 応答の形

成功例では、上の一致に加えて、実際の `response` 全体を契約の `response` の形と照合する（ADR-0081）。
実例に書いていない項目も対象になる。

- 読むキー: `type`（`integer` は整数だけ）、`nullable`、`enum`、`const`、`required`、`properties`、`additionalProperties`、
  `items`、`minItems` / `maxItems`、`minLength` / `maxLength`、`pattern`、`minimum` / `maximum`、`allOf` / `anyOf` / `oneOf`、`$ref`
  （契約の `#/schemas/<名前>` と、`_shared/components.yaml#/schemas/<名前>`）。ほかのキー（`description`、`format` など）は読まない。
- **`properties` を書いた object は閉じている。** `properties` に無い項目が返れば失敗にする
  （`desk: 契約に無い項目（実際 "A-1"）`）。入れ子の object と配列の要素も同じ。
- 余分な項目を認めるのは、契約がその object に `additionalProperties: true` と書いたときだけ。
  `additionalProperties` に形を書けば、余分な項目をその形と照合する。
- `properties` を書いていない object（`type: object` だけ）は、項目を宣言していないので中を見ない。
  `additionalProperties: false` を足せば、空でなければ失敗になる。
- `allOf` は、枝の `properties` を合わせて 1 つの object として見る。
- 契約の操作に `response` が無ければ、形の照合はしない。
- アダプターが、実装の応答から確かめたい事実だけを JSON にして返す操作（画像や HTML を返す操作）も同じ。
  アダプターが返す項目は、契約の `response` に書く。

不一致はパスで報告する: `seat.desk: 契約に無い項目…`、`name: 契約の型は string / 実際 5`、`name: 契約の required の項目が無い`。

**失敗例**の応答は**同じコード**の `error` でなければならない。`response` は失敗
（`期待: error CODE / 実際: 正常`）。異なるコードも失敗（`期待: error A / 実際: error B`）。

**`events` を持つ例**（`transport: stream`。ADR-0061）は、上の判定に加えて観測者ごとに届いたイベントを照合する。
失敗例でも照合する（拒否された操作が何も配信しないことを `[]` で検査できる）:

- 例に書いた観測者ごとに、応答の `events.<観測者>` が**同じ件数・同じ順序**で、各項目の `entry` が厳密に等しく、
  `payload` は上と同じ部分集合の一致。余分なイベントも、届くはずのない相手への配信も失敗になる。
- 届いたイベントの `payload` は、そのイベントの操作（`transport: stream`、`direction: inbound` で `entry` が同じもの）の
  `request` の形とも照合する（「応答の形」と同じ規則。契約に無い項目を持つ payload は失敗）。
- 例に書いた観測者の `[]` は「届かない」の宣言。例に書いていない観測者は照合しない。
- 不一致は `events.roommate[0].entry: 期待 "messagePosted" / 実際 "memberLeft"`、
  `events.self: 期待 長さ 0 / 実際 長さ 1` のようにパスで報告する。

## ほかの検査との関係

| ツール | 証明するもの | 証明しないもの |
| --- | --- | --- |
| `lint spec` | 契約の書式とライフサイクル（語彙、`examples` の存在と `request` との整合） | コードの存在 |
| `lint refs` | 参照の解決: テストの `@covers` / `@scenario`、エラーコード ⊆ `_shared` の `errorCodes`（C7）、層 | コードの動作 |
| `lint entry`・`lint coverage`・`lint entries` | テストが本番と同じ組み立てを通ること、どのテストからも実行されないソースと関数が無いこと、アプリの入口と契約の inbound の操作が双方向に合うこと（`lint entries`） | 入口の先の動作 |
| **`run cases`** | 実装が各例に契約の**形状**と**コード**で応答すること | REQ の**意味** |
| テスト（`## 検証方針`） | 分割クラスごとの REQ の意味 | — |

run cases は形状を実行する。正常な実行 + テスト成功 + lint refs 違反ゼロは、
「機械で確認できる範囲で docs と実装が一致する」状態。

## `harness.config.json` への宣言

```json
"commands": {
  "typecheck": "npx tsc --noEmit",
  "lint": "npx eslint .",
  "test": "npm test --silent",
  "contract_adapter": "npx tsx scripts/contract-adapter.ts"
}
```

`commands` ブロックは 完了の判定（`harness verify`）とこのツールだけが読み、lint refs は無視する。
`contract_adapter` はテンプレートに無い。アダプターを書いてから宣言する（`harness.config.json` の変更なので人間が承認する。ADR-0057）。
アダプターができるまでは、実行する実例があれば run cases は失敗する。推測でアダプターを作らない。

## 制約

- アダプターは利用プロジェクトのコード。正しさ（正しいハンドラー、分離データ、誠実なエラー変換）は
  利用プロジェクトの責任。run cases は伝えられた内容を信頼する。
- **ベースラインファイルはない。** 実行結果は台帳化する負債ではない。`fail` は正本（契約または実装）で
  直すか、例が誤っている。
- skip は失敗。集計は未実行の例の数を示し、終了コードを `1` にする。
- 一実行一プロセス。アダプターは一つの寿命で全例を扱う。例間の分離が必要ならアダプターが行う
  （一行ごとのトランザクション、新規メモリー内ストア）。
- YAML reader は lint spec・lint refs と共有する `tools/_shared/strict-yaml.mjs`（厳格な部分集合。anchors、aliases、
  block scalars はエラー）。二重引用符の中のエスケープ（`\n`・`\t`・`\u0000`・`\\` など）は YAML の決まりどおりに解き、知らないエスケープは違反にする。単一引用符の中は解かない（`''` だけを `'` に戻す）。正規表現のように `\d` を書く値は、単一引用符で囲むか `\\d` と書く。ツールごとに契約を違う値に読まない（ADR-0056）。lint spec が拒否する契約は、ここでは `fail` でなく exit `2`。
