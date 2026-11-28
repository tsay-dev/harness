# lint refs

docs の SSOT（GOAL → UC → REQ、BR、NFR、契約、用語集）とコード
（テスト、ソース、スキーマ）の**トレーサビリティ**を機械的に検証する（`harness lint refs`。依存なしの Node）。対象はカバレッジ、参照、配置、
層、契約語彙。sdd-kit の `trace_check.py` の Node 移植（移植理由: `docs/adr/ADR-0003`）。

- **検証するもの**: 下記の 21 検査（C1〜C26。C5・C14・C19・C21・C23 と C27 は欠番）。**書式とライフサイクル**（frontmatter、節、ステータス語彙、
  契約構造）は `harness lint spec`（`../lint-spec/README.md`）の担当。2 つは重複しない。frontmatter と契約 YAML は `../_shared/` の
  共有パーサーで読むので、lint spec・guard と同じ値に読む。
- **例外を作らない**（ADR-0056）: baseline（既知の違反を通す台帳）、コードに書く例外の印、検査の黙った省略は無い。
  違反は 1 件でも失敗にする。対象が本当に無い範囲だけを、`harness.config.json` に理由付きで宣言する（下記「宣言」）。
  宣言の変更は人間が承認する（ADR-0057）。
- **手で書く紐づきはテストの側だけ**（ADR-0070）: 読む注釈は、テストの `@covers`（REQ のクラス、NFR、BR）と、シナリオテストの `@scenario` だけ。
  実装とスキーマのコードの注釈（`@implements` / `@operation`）は読まない。実装との対応は、注釈ではなく実行して確かめる:
  どのテストからも実行されないソースと関数は `harness lint coverage`、契約に無い入口と入口の無い操作は `harness lint entries`（`../lint-coverage/README.md`、`../lint-entries/README.md`）。
- **読むもの**: 利用プロジェクト直下の `harness.config.json`（`templates/develop/harness.config.json` から一度ひな形を置き、
  利用プロジェクトが維持する）。注釈は正規表現で探し、
  **コメントの中にあるものだけ**を数える（下記「注釈と窓」）ので、任意の言語に対応する。
- **生成するもの**: カバレッジ行列（レポート）。全プロジェクトの索引は `harness index`（`../index/README.md`）が、同じ読み方で生成する。
  両方とも導出物であり、コミットしてはならない（R-1003 / R-603）。次の空き ID の予約は `harness next-id`（`../next-id/README.md`）。
- **使い方**: 作成者が直接実行する（`--only` で関心範囲に絞る）。orchestrator がスライスの最後に実行する
  （merge 条件はテスト成功 + 違反ゼロ、R-803）。完了の判定（`harness verify`。Stop フックと CI の `verify.yml`）でも実行する。

```bash
harness lint refs [--root .] [--config harness.config.json]   # 検査。違反が 1 件でもあれば exit 1
harness lint refs --as-active                              # draft の文書を active とみなして検査（承認前の自己検査）
harness lint refs --only C9,C12                            # 指定検査だけを判定（作成者の自己検査）。出力に「部分検査」と出す
```

- `--as-active`: spec-author と reviewer が承認前に、文書が active になったときに出る違反（C16〜C18、C22 など）を先に見る。
- `--only`: 未知の ID（`C99`）、欠番（`C5` など）、空は使い方エラー（exit 2）。宣言の不足・設定エラーは `--only` でも exit 2。

終了コード: `0` = 違反なし / `1` = 違反あり / `2` = 使用法・設定エラー（宣言の不足、型の誤り、コンパイルできない正規表現、
廃止したキーやフラグを含む）。Node のみ。
廃止したもの: `--update-baseline` / `--strict`（使用法エラー）、`baseline_file`・`tests.exempt_pattern`・`tests.system.exempt_pattern`・
`source.exempt_pattern`・`contract.exclude_codes`・`source.entry_files`（設定エラー）。残った `.trace-baseline.json` は読まずに警告する。
実装の注釈を読むためのキー（`implements_pattern`・`operation_pattern`、`source` の `unit_dirs`・`support_dirs`・`unit_pattern`・
`implements_placement`・`entry_pattern`・`entry_exclude`・`entry_file_pattern`、`schema` の `constraint_pattern`・`implements_placement`）も
設定エラーにする（ADR-0070。一覧と案内の正本は `../_shared/config.mjs`。`harness lint config` の K6 も同じ一覧で失敗にする）。

走査は `node_modules` と `.git` だけを除き、ドットで始まるディレクトリも見る（壊れたシンボリックリンクとディレクトリへのシンボリックリンクは辿らない）。違反の位置はリポジトリ直下からの相対パス:行で出す。

## 宣言

紐づきの検査に要るキーは省略できない。省略は設定エラー（exit 2）で、足りないキーをまとめて表示する。
対象が本当に無いなら `{ "none": "<理由>" }` と書く。その範囲は検査せず、レポートの末尾に「宣言された不在」として理由を出す。
省略と不在を区別するのは、契約の `auth: none` / `operations: {}`（R-1206）と同じ考え方。
none が通るのは、それを求める active な文書・fixed な契約が無い間だけ（下記「義務表」）。

| キー | 必須 / none | 意味 | 読む検査 |
| --- | --- | --- | --- |
| `id_patterns.br` / `id_patterns.req` | 必須 / 不可 | 文書の中の BR / REQ の ID の形 | C4 / C16 / C17 |
| `covers_pattern` | 必須 / 不可 | テストの注釈。捕捉 1 = REQ、捕捉 2 = 分割クラス | C1 / C3 / C10 / C11 |
| `br_pattern` | 任意（既定 `@covers\s+(BR-\d{3})(?!\d)`） | 規則を確かめるテストの注釈（クラスは付けない） | C3 / C11 / C13 / C22 |
| `scenario_pattern` | 任意（既定 `@scenario\s+(UC-\d{3})(?!\d)`） | シナリオテストの注釈 | C15 |
| `nfr_pattern` | 任意（既定 `@covers\s+(NFR-\d{3})(?!\d)`） | NFR を検証するテストの注釈 | C11 / C20 |
| `comment_pattern` | 任意（既定 `^\s*(?:\/\/|\/\*|\*|#|--|@|<!--)`） | コメント行の印。各セクションで上書きできる | 注釈を数えるすべて |
| `docs.goals_dir` / `rules_dir` / `nfr_dir` / `adr_dir` | 必須 / 不可 | docs の木と横断文書の場所 | 全体 |
| `docs.overview` | 必須 / 可 | 1 枚の概要（GOAL の表、アクター表、KPI 表）。書けるのは `<docs>/00-overview.md`（docs は `docs.goals_dir` の親）か none だけ（ADR-0076） | C8 / C9 / C12 / C15 / C18 |
| `docs.glossary` | 必須 / 可 | 用語集 | C25 |
| `docs.shared` | 必須 / 可 | 共有語彙（`errorCodes`） | C7 / C24 |
| `source` | 必須 / 可 | 本番コード。子: `dirs`・`extensions`（必須）、`comment_pattern`（任意）。注釈は読まない。用語集の識別子を探す範囲（C25）と層の拡張子（C6）に使い、lint coverage の実行の記録の検査も同じ範囲を読む | C6 / C25 |
| `tests` | 必須 / 可 | 仕様のテスト。子: `dirs`・`extensions`・`test_pattern`（必須 / 不可）、`pending_pattern`（必須 / 可）、`covers_placement`・`comment_pattern`（任意）、`system` | C1 / C3 / C10 / C11 / C13 / C20 / C22 |
| `tests.system` | 必須 / 可 | シナリオテスト。子: `dirs`・`extensions`・`test_pattern`（必須 / 不可）、`pending_pattern`（必須 / 可）、`scenario_placement`・`comment_pattern`（任意） | C15 / C20 |
| `schema` | 必須 / 可 | スキーマ源。子: `files` か `dirs`（どちらか必須）、`extensions`（任意、既定 `.sql` `.prisma`）、`comment_pattern`（任意）。注釈は読まない。用語集の識別子を探す範囲に使う | C25 |
| `contract` | 必須 / 可 | 子: `error_source`（エラーコードの正本のファイル）、`error_code_pattern`（捕捉 1 = コード） | C7 |
| `layering` | 任意 | 層の向き。紐づきではないので省略できる。子: `root`・`forbidden`（必須）、`layer_pattern`・`aliases`・`import_patterns`（下の「層の向き（C6）」） | C6 |

`commands`・`policy`・`git`・`entry`・`coverage` の中身は lint refs の判定には使わない（`commands` は完了の判定と run cases、`entry`・`coverage` は lint coverage が読む）。`coverage` だけは、宣言されているかどうかを義務表（C26）が見る。
`git.units` がある monorepo のルートで宣言が足りなければ、「unit ごとに `--root <unit>` で実行する」と案内して exit 2 にする。

- **範囲**（`source.dirs`、`tests.dirs`、`tests.system.dirs`、`schema.files` / `dirs`）は、
  パスか glob（`**` `*` `?`）の配列。`!` で始まるものは除外、ファイルも書ける。固定パスはそのファイルか配下を指す。
- **正規表現**はすべて `u` フラグでコンパイルし、失敗はキー名付きの設定エラーにする。`u` フラグでも `\w` は ASCII だけなので、
  日本語の名前（`test_ログインできる`、`func test_UC012_案件を登録する`）は `[\p{L}\p{N}_]` で書く。
  テストの印（`test_pattern`）と注釈の正規表現は捕捉グループが要る（テストの同一性は名前で、指す先は ID で持つ）。
- 型の誤り（配列のはずが文字列、文字列のはずがオブジェクトなど）と、理由の無い none も設定エラー。

## 義務表（C26）

active な文書・fixed な契約は「義務」を生む。義務がある範囲で、宣言が none であること、範囲・印の一致が 0 件であることを違反にする。
義務が無い間は none も空の範囲も 0 件も通る（新規プロジェクトの最初のターンと、移行の途中が none の往復なしで通る）。

| 義務を生むもの | none にできないキー |
| --- | --- |
| active な REQ | `source`、`tests`、`tests.pending_pattern` |
| active な REQ があり、`source` を宣言している | `coverage`（none も省略も違反。記録のファイル `report` を指していない形（`{}`、`null`、文字列）も違反。実装と仕様の対応を確かめる検査が、実行の記録のほかに無い） |
| 人間がアクターの active な UC | `tests`、`tests.system`、`tests.system.pending_pattern` |
| active な UC | `docs.glossary` |
| fixed 契約に owned かつ inbound の操作 | `source`（入口の一覧 `commands.list_entries` を none にできないことは、lint coverage の E4 が見る） |
| fixed 契約の owned の操作に `errors` | `contract` |
| 撤回されていない契約に `errors` | `contract`、`docs.shared` |
| `enforced_at` が database の active な BR | `schema`、`tests`、`tests.pending_pattern` |
| active な GOAL / UC が `ACT-nn` を持つ | `docs.overview` |
| active な GOAL が `KPI-nn` を持つ | `docs.overview` |
| GOAL のフォルダ（UC）がある | `docs.overview` |

- 義務がある `tests`（`test_pattern`）、`tests.system`（`system.test_pattern`）の一致 0 件も違反（範囲か印の正規表現の書き損じ）。
- 宣言した**固定パス**（glob を含まないパス）が無いとき: active な UC があるか、そのキーに義務があれば違反
  （「作る（ディレクトリなら `.gitkeep` を置く）か、none にする（理由付き）」。docs の 4 ディレクトリは none 不可なので「作る」だけ）。
  それ以外はレポートに「未作成」と出すだけ。

## 注釈と窓

**注釈はコメントの中だけを数える。** `comment_pattern`（セクション > 最上位 > 既定の順に決まる）に一致する行にある注釈か、
同じ行で注釈より前に `//` `/*` `#` `--` `<!--` がある注釈（行末コメント）だけ。文字列リテラルの中の注釈は数えない。

- 既定の `comment_pattern` は多言語の和集合なので、`#` / `@` で始まる行（デコレーター、属性、TS の `#private`）は窓をつなぐが、
  その行の注釈は前に `//` `/*` `--` `<!--` があるときだけ数える。数えなかったときは違反メッセージで `comment_pattern` の上書きを案内する。
  `#` を行コメントにする言語（YAML、Python、シェル）は、そのセクションで `comment_pattern` を上書きする。

**単位への帰属は窓で決める。** 注釈の位置（`*_placement`）は推測せず**宣言**する。

- `before`（既定）: 単位の印の行と、その直上に連続するコメント行（空行・コード行・別の単位の印で切れる）。doc コメントの流儀。
- `after`: 単位の印の行と、次の行がコメント行ならその行。本体 1 行目の流儀。

窓を広く取ると、別の単位の本体に書いた注釈が隣の単位の紐づきに数えられ、紐づかない単位が紐づいて見えるため（ADR-0056）。
どのテストにも属さない注釈は、テストの `@covers` は C11、シナリオテストの `@scenario` は C15 の違反。
1 つのテストの窓に REQ の `@covers` が 2 つ以上あれば C11 違反（NFR と BR の `@covers` は別に数える）。
規則の `@covers BR-nnn` を数えるのは `tests` の範囲だけで、シナリオテスト（`tests.system`）に書かれたものは C11 の違反にする（黙って読み飛ばさない）。

行末が `(` の行（Prettier が折り返したテストの頭）は、続く行を関数の本体が始まる行（`=>` / `function` / 行末の `{`）まで最大 6 行つなげてから
単位の印と `pending_pattern` を当てる（つなげた行は単位の一部で、`after` の窓はその次の行）。それ以外の判定は行単位なので、複数行にまたがる文字列（テンプレートリテラル）の中の `// @covers` は注釈と数え、`/*` だけの行で始まるブロックコメントの中の
`@covers`（行頭に `*` が無い）は数えない（ブロックコメントでは行頭に `*` を付ける）。前者で紐づいて見えるのは reviewer が見る範囲（主張の外）。

## 保留（`pending_pattern`）

`tests.pending_pattern` / `tests.system.pending_pattern` は、保留中のテスト（`test.fixme(`、`it.skip(`、`xit(` など）の印。

- 単位の印の行か窓に一致すれば、そのテストが保留。それ以外の行（`describe.skip`、本体の `XCTSkip`、Maestro のヘッダーの tag など）に
  一致すれば、そのファイルの全テストを保留とみなす（保守的）。
- 保留のテストは C1 / C10 / C13 / C15 / C20 / C22 の被覆に数えない。被覆が保留のテストにしか無いときは「skip を外す」
  「（ファイル全体が保留なら）ファイルを分ける」と案内する。注釈の要求（C11 / C15）は保留でも変わらない。
- テストの本体で条件付きに skip する書き方（Playwright の `test.skip(browserName === "webkit")` など）も、印の行の外にあるのでファイル全体を保留にする。
  条件付きの skip は別のファイルに分ける。
- phase は使わない。FE の配線までシナリオテストが fixme の間は C15 が赤のままで、完了時に保留が残れば機械が止める。

## 規則を確かめるテスト（`@covers BR-nnn`）

テストは、規則（BR）を直接指せる。クラスは付けない（`// @covers BR-007`）。

- **DB で守る規則**（`enforced_at` に `database`・`db`（語として。大文字小文字は問わない）か、「データベース」「ＤＢ」を含む active な BR）は、制約が効くことを確かめるテストを必ず持つ（C13）。
  テストは、アプリの入口を通さずに、規則に反する行を DB に直接入れて、断られることを確かめる。入口を通すと、手前の検証が断ったのか
  DB の制約が断ったのかを区別できない。`br:` に持つ REQ があっても、このテストの代わりにはならない。
- それ以外の active な BR は、`br:` に持つ active な REQ があるか、保留でないテストが `@covers BR-nnn` していれば通る（C22）。
- `@covers BR-nnn` が、定義されていない規則や撤回済みの規則を指せば C3 の違反。
- **テストが実行されること**は、C13 では確かめていない（見るのは `@covers BR-nnn` の注釈があることまで）。規則のテストは `tests.dirs` の中に置き、`tests.dirs` のテストは `commands.test` か `commands.extra` のどれかが実行する、という決まりにする。実 DB が要るので、スタックの規約が定める結合スイートに置くことが多い。そのスイートのコマンドを `commands.extra` に書かなければ、完了の判定は実行しない。
- 「どの規則にも対応しない DB の制約」は検出しない（スキーマの制約は読まない）。

## 層の向き（C6）

`layering` は、どの層がどの層を import してはいけないかを宣言する。

```json
"layering": {
  "root": "src",
  "layer_pattern": "{layer}",
  "forbidden": { "domain": ["usecase", "infra"], "usecase": ["infra"] },
  "aliases": { "@/": "src/" }
}
```

- **層の決め方**: `root` の下のパスのどの階層が層の名前かを、`layer_pattern` で決める。`{layer}`（既定）は `root` の直下の第一階層、`*/{layer}` は第二階層（`root` が `src/features` なら `src/features/<機能>/<層>`）。
- **見るファイル**: `root` の下の、`source` の範囲（`source.dirs`・`source.extensions`）に入るファイル。テストを `source.dirs` から外していれば、テストの import は見ない。
- **JS / TS のファイル**（`.js` `.jsx` `.mjs` `.cjs` `.ts` `.tsx` `.mts` `.cts`）は、import の参照先を字句で集める（`tools/_shared/js-imports.mjs`。ADR-0082）。`import … from`（何行に分かれていてもよい）、`export … from`、副作用だけの `import "x"`、動的 `import("x")`、型の位置の `import("x")`、`require("x")` を拾い、コメント・文字列・正規表現の中は数えない。
  - 参照先は、文字ではなく**指している先のパス**で判定する。相対パスはそのファイルから解決し、解決したパスが属する層が `forbidden` にあれば違反。層のディレクトリそのもの（`../infra`）を指す import も、その層への依存に数える。
  - `@/` のような別名は、`aliases` に `{ "<接頭辞>": "<プロジェクトのルートからのディレクトリ>" }` で書く。tsconfig の `paths` は読まない。
  - 相対パスでも別名でもない参照先は、`node:` などの接頭辞つき、Node の組み込み、そのファイルから上の `package.json` が依存（`dependencies` / `devDependencies` / `peerDependencies` / `optionalDependencies`）に挙げるパッケージなら、外のパッケージとして層の判定から外す。どれでもなければ、「どこを指すか分からない」として違反にする（別名の書き漏らしで、層をまたぐ import を黙って通さない）。
  - `import()` / `require()` の参照先が文字列 1 つでない（変数、`${}` を含むテンプレート、連結）ときは、「判定できない」として違反にする。
  - JS / TS のファイルには `import_patterns` を使わない。`source.extensions` が JS / TS だけなのに書いてあれば設定エラー。
- **それ以外の言語のファイル**は、`import_patterns`（`{layer}` を含む正規表現の配列）をファイルの文字に当てる。`{layer}` を禁止された層の名前に置き換え、どれかが一致すれば違反。行ごとの正規表現なので、複数行に分けた書き方や、パターンに書いていない書き方は見落とす。`source.extensions` に JS / TS でない拡張子があるのに `import_patterns` が無ければ設定エラー。
- **限界**: 構文木は作らない。JSX の本文に引用符や `/` を書いた行は字句の区切りを誤りうるが、誤りはその行の中に留まる。層をファイルの接尾辞で分ける構成（`*.service.ts`）と、同じモジュールに層があり互いに import しない言語（単一モジュールの Swift アプリ）は、C6 では表せない。一致する対象が無いときの C6 の沈黙は証明ではないので、プラットフォームの linter で方向を保証し、`layering` は省略する。

## 検査の一覧（C1〜C26）

C5・C14・C19・C21・C23・C27 は欠番。実装とスキーマの注釈（`@implements` / `@operation`）と、実現単位・技術部品の置き場の分類を読む検査だったので廃止した（ADR-0070）。
番号は詰めない（過去の記録の番号と食い違わせない）。`--only` に欠番を渡すと使い方エラーになる。

| # | 失敗条件 | 規則 |
| --- | --- | --- |
| C1 | `active` REQ に、保留でないテストの `@covers` がない | R-1104 |
| C2 | `active` REQ に `## 検証方針` 節がない | R-1002 |
| C3 | テストが存在しない、または撤回済みの REQ / BR を `@covers` する | R-602 |
| C4 | 撤回済みでない BR がどの UC / REQ にも参照されない（死んだ規則。撤回済みの BR は対象外。ADR-0069） | R-103 |
| C6 | 層が禁止された層を import する（設定の `layering`。下の「層の向き（C6）」）。JS / TS では、参照先を文字列 1 つで書いていない `import()` / `require()` と、`package.json` の依存にも `layering.aliases` にも無い参照先も違反 | R-702 |
| C7 | 実装のエラーコード（`contract.error_source` の `error_code_pattern` の一致）が `docs.shared` の `errorCodes` の部分集合ではない | R-703 |
| C8 | `active` GOAL を実現する UC がない | — |
| C9 | GOAL のフォルダと概要の GOAL の行の対応（行が無い、行が `planned`、同じ GOAL のフォルダが 2 つ、`docs.overview` が none）、概要へ移した古い文書（`00-vision.md`・`02-actors.md`・`goals-backlog.md`・`GOAL.md`。frontmatter の id でも見つける）の残り、やめた文書（`design.md`・`verification/GLOBAL.md`。frontmatter の id `VERIFICATION_GLOBAL` でも見つける。ADR-0077）の残り、概要の表の読めない行。配置と frontmatter が不一致: ディレクトリ接頭辞 ≠ `id`、`UC.md` 欠落、`REQ-nnn.md` が残っている（REQ は `UC.md` の「要件」の節に書く。ADR-0067）、「要件」の節の書き方の誤り（節の外の `### REQ-nnn`、節が 2 つ、書けない項目）、UC の `goal:` ≠ そのディレクトリ。goals 配下で検査の対象にならない文書（`_shared` 以外の `_` ディレクトリ、`id` を持つのに配置に無い md）も違反 | R-1006 / R-1007 |
| C10 | 宣言された分割クラスに保留でないテストがない、または `active` REQ がクラスを一つも宣言しない（下限） | R-1101 / R-1104 |
| C11 | テストがクラスを指定しない、または未宣言のクラスを指定する（生成テストの上限）。`tests.test_pattern` に一致する `tests.dirs` の全テストに窓の `@covers`（REQ のクラス、NFR、BR のどれか）を求め、REQ の `@covers` が 2 つ以上のテストと、どのテストにも属さない `@covers`、シナリオテストに書かれた `@covers BR-nnn` も違反。仕様を持たないテスト（技術部品の自己検査）は `tests.dirs` の外に置く（ADR-0055） | R-1102 / R-1103 |
| C12 | 同じ ID が複数ファイルで定義される（採番衝突） | R-204 |
| C13 | `enforced_at` が DB を指定する `active` BR に、保留でないテストの `@covers BR-nnn` がない（規則に反する行を DB に直接入れて断られることを確かめるテスト） | R-704 |
| C15 | 人間アクターの `active` UC（`docs.overview` のアクター表の `種別` が `システム` で始まるもの以外。表にないアクターも人間と数える）に、保留でない `@scenario UC-nnn` のシナリオテスト（`tests.system`）がない。`@scenario` が存在しない・撤回済みの UC を指す場合、`tests.system.test_pattern` に一致する `@scenario` の無いテスト、どのテストにも属さない `@scenario` も違反。「UC ごとに一つ、成功経路のみ」は reviewer が確認する | R-1106 / R-1107 |
| C16 | `active` UC / REQ の本文（frontmatter の `br:` を含む）が、定義されていない、`draft` の、または撤回済みの BR を参照する（C4 の逆方向。ADR-0052） | R-203 |
| C17 | `active` UC の「## 状態 × イベント表」「## 例外系の走査」の節と、その UC に属する REQ が 1 対 1 に対応しない: 表が未定義・撤回済みの REQ や別の UC の REQ を指す、REQ（`withdrawn` を除く）が表のどのセルからも導出されていない、または `active` / `draft` の REQ が 1 件も無い | R-404 |
| C18 | `active` GOAL の `actor` / `origin`、`active` UC の `actor` が、`docs.overview` のアクター表（`ACT-nn`）または KPI の表（`ID` の列が `KPI-nn` の行）に無い | R-203 |
| C20 | `active` NFR が、保留でないテスト（`tests` と `tests.system`）の `@covers NFR-nnn`（`nfr_pattern`）も、条件を満たす `measured_by` も持たない。`measured_by` はリポジトリ内のファイル（URL・絶対パス・リポジトリ外・ディレクトリは違反）で、`docs.*` で宣言した文書（4 つのディレクトリ、`verification_deferred`、`shared`、`overview`、`glossary` など）の外にあり、中にその NFR の ID が現れること。テストが存在しない・撤回済みの NFR を `@covers` する場合と、どのシナリオテストにも属さない `@covers` も違反（ADR-0054） | R-104 |
| C22 | `active` BR に、`br:` に持つ `active` REQ も、保留でないテストの `@covers BR-nnn` も無い（規則を確かめるテストに辿れない） | R-105 |
| C24 | 撤回されていない契約が 1 件以上あるとき、`docs.shared` の `errorCodes` のコードが、どの契約の `errors` でも使われていない（C7 の逆方向） | R-703 |
| C25 | `active` な UC / REQ の本文が使う用語集（`docs.glossary`。用語集の status によらない）の用語の「コード識別子」列の識別子が、ソース（とスキーマ）のコメント行以外に無い。用語は長いものから照合し（「予約枠」に含まれる「枠」は単独で現れたときだけ使われたと数える）、セルの装飾（`**` `` ` `` リンク）を剥がし、セル全体が `<…>` の行だけを捨てる。`A.B` は A と B に分けて探し、識別子の形でない語は数えない。文字列リテラルの中の語も数える | R-203 |
| C26 | 宣言と義務の矛盾: 義務がある範囲の none、範囲・印の一致 0 件、固定パスの不在（上記「義務表」） | R-804 |

C1 / C2 / C8 / C10 / C13 / C15–C18 / C20 / C22 は `active` docs が対象。`draft` はまだ要求せず、
`withdrawn` はもう要求しない（`withdrawn` を指す参照は C3 / C15–C17 / C20 が違反にする）。C11 はすべてのテストに適用する。
C16–C18 は HTML コメントの中の ID と、番号が 0 だけのプレースホルダー（`BR-000` など。残っていれば lint spec が報告する）を数えない。

## 既存プロジェクトへの導入

baseline は無い（ADR-0056）。既知の違反を台帳に載せて通すことはせず、違反ゼロを保ったまま検査の範囲を広げる。

- 義務が無い間（active な文書・fixed な契約が無い間）は、none も空の範囲も通る。文書を active にした時点で義務表が宣言を求める。
- 紐づきの揃っていない文書は `draft` に留める。`active` にするのは、テストと注釈が揃ってから。
- テストの無い既存のコードは、特性テストを書くまで、実行の記録の範囲（`coverage.scope`）の外に置くか、`coverage.not_run` に理由と一緒に書く（`../lint-coverage/README.md`）。揃った範囲から広げる。
- 宣言を変えるたびに `harness.config.json` の変更として人間が承認する（ADR-0057）。

手順は `/docs-migrate` が持つ。

## NFR の計測（`measured_by`）

テストで測れない NFR は、計測の所在を NFR の frontmatter の `measured_by:` に書く（C20）。指すのは負荷試験のスクリプト、
CI ジョブの定義、runbook などのリポジトリ内のファイルで、中に NFR の ID を書く。
外部の SaaS やダッシュボードで測るなら、リポジトリ内の runbook に **NFR の ID と計測先**（サービス名、ダッシュボードや監視の名前）を書き、
その runbook を `measured_by` に書く。URL を直接書くと違反になる（実在を確かめられない）。

## 正常な検査が保証することと限界

テストと上の検査がすべて正常なら、宣言した範囲では機械的に以下が成立する。すべての active GOAL に UC があり、
active REQ に保留でないテストがあり、宣言された全分割クラスにテストがあり、**方針外のテストも注釈の無いテストも存在しない**。
テストと文書が参照する ID はすべて存在し、撤回されていない。active な文書が参照する BR は active。
active BR は、REQ を通じてか、規則を直接指すテストで、確かめるテストに辿れる。DB で守る active BR には、制約が効くことを確かめるテストがある。
active NFR は検証するテストか計測の所在を持つ。UC の表と REQ は 1 対 1 に対応する。共有語彙のエラーコードは実装と契約の両方に現れる。
人間向け active UC はシナリオテストを持ち、シナリオテストはすべて UC を指す。用語集のコード識別子はコードに存在する。
配置と frontmatter が一致し、依存方向が守られる。検査しなかった範囲は、レポート末尾の「宣言された不在」と「未作成」にすべて現れる。

実装の側は、lint refs ではなく、実行で確かめる 3 つの検査が受け持つ（ADR-0070）: テストが本番と同じ組み立てを通ること（`lint entry`）、
どのテストからも実行されないソースのファイルと関数が無いこと（`lint coverage`）、アプリの入口と契約の操作が双方向に合うこと（`lint entries`）。

主張の外:

- **テストが実際に実行されたこと**（ADR-0056 の M9）。lint refs は紐づきの有無を見るだけで、`@covers` したテストが CI で走って通ったかは突き合わせない。
  実行は完了の判定（`harness verify`）と利用プロジェクトの CI が `commands` の宣言どおりに行う。
- 行単位の正規表現で拾えない書き方のテスト。義務のある範囲の 0 件は C26 が落とすが、一部の取りこぼしは見えない。
- コードを読んだその場で、どの要件のためのコードかは分からない（実装に注釈を書かない。ADR-0070）。辿るには、`harness index` で要件のテストを引き、
  そのテストが実行するコードを実行の記録で見る。
- 撤回した要件のためのコードが、ほかのテストから実行されている限り残ること（撤回した要件を `@covers` するテストは C3、契約から消した操作の入口は
  lint entries の E1、どこからも呼ばれなくなった関数は lint coverage の V6 が見つける。まだ呼ばれている関数の中の枝として残る処理は見つからない）。
- どの規則にも対応しない DB の制約（スキーマの制約は読まない）。

レビューに残るもの（R-901）: 分割が入力空間を尽くすか、アサーションが EARS 文の意味を検証するか、
EARS 文そのものが正しいか、`@covers BR-nnn` のテストが実際にその規則の違反を DB に入れて確かめているか（C13 は注釈を見るが意味は見ない）、
どの規則も説明しない制約がスキーマに無いか、none の理由と宣言の範囲が正しいか。

## 宣言の変更を守る（推奨）

`harness.config.json` と docs の status の変更は、guard が Claude Code の Write / Edit で人間の承認を求める（ADR-0057）。
Bash や Claude Code 以外のプロバイダーでの変更は止まらないので、利用プロジェクトは merge 時に CODEOWNERS とブランチ保護で
必須レビューにする（harness はテンプレートを置かない）。呼び出し側の CI ワークフローも PR で書き換えられるので、`.github/workflows/**` も含める。

```text
# .github/CODEOWNERS の例（ブランチ保護で「Require review from Code Owners」を有効にする）
**/harness.config.json      @<レビューする人かチーム>
docs/                    @<レビューする人かチーム>
/.github/workflows/      @<レビューする人かチーム>
# commands が呼ぶテストの設定も（書き換えれば完了の判定の test / system を空振りにできる）
package.json             @<レビューする人かチーム>
vitest.config.*          @<レビューする人かチーム>
playwright.config.*      @<レビューする人かチーム>
```
