# APM パッケージの導入と移行

## 正本と確認した仕様

正本は `packages/`、実行アセットは `tools/` と入口の `bin/`、文書書式は `templates/` に置く。`.claude/`・`.agents/`・`.codex/`・`.cursor/`・`.grok/` は生成先であり、直接編集しない。全部入りの manifest は置かない。

2026-09-08 に **Microsoft APM CLI 0.30.0** と公式資料を確認した。公式サイトは更新されるため、APM 更新時は下記を再検証する。

| 契約 | 採用する形・根拠 |
| --- | --- |
| package anatomy | パッケージごとに `apm.yml` と `.apm/`。必須 identity は `name` と `version`。[公式 anatomy](https://microsoft.github.io/apm/concepts/package-anatomy/) |
| モノレポの選択 | `dependencies.apm` に `owner/repo/path` を指定し、必要なサブディレクトリだけを選ぶ。固定 ref は末尾の `#<ref>`。[manifest schema](https://microsoft.github.io/apm/reference/manifest-schema/) |
| primitives | `.apm/skills/<name>/SKILL.md`、`.apm/agents/**/*.agent.md`、`.apm/instructions/*.instructions.md`。対象は中立メタデータ `applyTo`（カンマ区切り文字列）。instructions は `.apm/instructions/` 直下だけを探索する。[instructions / agents](https://microsoft.github.io/apm/producer/author-primitives/instructions-and-agents/) |
| install | `--target` または消費側 `targets` で対象を明示する。複数は `--target claude,codex` のように 1 つのオプションにまとめる。[install CLI](https://microsoft.github.io/apm/reference/cli/install/) |
| 本文の相対参照 | skill 本文の Markdown link は APM の integrator が installed package への参照に変換する。Codex の agent TOML は変換しないため、agent 本文は相対リンクを持たない（ADR-0047 / ADR-0048）。[package-relative links](https://microsoft.github.io/apm/producer/package-relative-links/) |
| compile | 規約を対象向けの文脈ファイルへ構成する標準機能。常駐ゼロのため使わない。Codex compile は glob に一致するファイルがなくても root `AGENTS.md` へ本文を fallback し、常駐化する。[compile CLI](https://microsoft.github.io/apm/reference/cli/compile/) |
| provider 差異 | 対応する primitive と出力先は target ごとに異なり、同じ実行時能力を保証しない。[targets matrix](https://microsoft.github.io/apm/reference/targets-matrix/) |

## 新規消費プロジェクト

消費プロジェクトの `apm.yml` に、選ぶパッケージだけを書く。

```yaml
name: my-next-app
version: 1.0.0
targets: [codex]
dependencies:
  apm:
    - tsay-dev/harness/packages/develop-core
    - tsay-dev/harness/packages/rules-next
```

```bash
apm install
# CLI から依存を追加する場合
apm install --target codex tsay-dev/harness/packages/develop-core
apm install --target codex tsay-dev/harness/packages/rules-next
```

スタックは `rules-next` を `rules-cloudflare-hono-react`、`rules-righthub`、`rules-expo`、`rules-swiftui`、`rules-crow` に替える。各スタックの配置と規約はそのパッケージの葉が正本で、ここには再掲しない。`rules-cloudflare-hono-react` と `rules-righthub` は、共通の規約 `rules-hono-react-spa` を `apm.yml` の依存（`../rules-hono-react-spa`）で引き込む。利用プロジェクトは引き込まれる側を書かない。APM 0.30.0 では、相対パスの依存は依存元と同じリポジトリの同じ ref から解決され、`apm_modules/<owner>/<repo>/packages/rules-hono-react-spa/` に置かれ、`apm.lock.yaml` に `depth: 2` で記録される（2026-11-18 に確認）。

GitHub の例はこの構成が公開された版に対して有効。ref を固定するなら `tsay-dev/harness/packages/rules-next#<release-tag>` と書き、実在する公開タグに置き換える。依存を変えたら `apm.lock.yaml` と manifest の変更を保存し、CI では `apm install --frozen` を使う。更新は `apm update` で計画を確認して行う。

### 出力と常駐ゼロ

- skills はフォルダ単位（`SKILL.md` と同梱の `references/*.md`）で原則 `.agents/skills/` に共有配置され、target に必要な発見経路も生成される。agents の出力は Claude `.claude/agents/`、Codex `.codex/agents/`、Cursor `.cursor/agents/`、Grok Build `.grok/agents/`。配布名に package 名が付くことがあるため、短いファイル名を展開後の識別子だと決めつけない。
- Claude / Cursor では scoped instructions をそれぞれの形式へ展開し、書くファイルに合わせて自動で読み込まれる。Codex / Grok Build では install だけで root `AGENTS.md` は作られない。Codex では instructions は `apm_modules/` に残る。Grok Build では `.grok/rules/` にも展開されるが、Grok Build がこれをいつ読むかは確かめていない（ADR-0062）。どちらも、オーケストレーターが選択済み package の `applyTo` と書くパスを照合し、合う葉だけをパスで渡す（develop skill の `references/bundles.md`）。本文を常駐させるルーターは作らない。
- agent 本文は読む規約を名指しせず、相対リンクも持たない。規約の配送と `HARNESS_ROOT` はオーケストレーターの Task 入力が担う（ADR-0047 / ADR-0048）。

### モデル設定の差異

中立 agent ソースは provider 固有の `model:` を持たず、`x-model-tier: top | mid | light` を各 agent の frontmatter に 1 つ宣言する。Claude family の対応は `tools/apm/claude-models.json`、Codex catalog ID と reasoning effort は `tools/codex-sync/models.json` に置き、どちらにも agent 名を列挙しない（ADR-0028 / ADR-0029）。

APM は中立拡張の `x-model-tier` を provider の model field に変換しない。install 後は、オーケストレーターが `apm_modules/` の元 source から tier を読み、上の対応表に従って起動時に適用する（Claude では opus / sonnet / haiku、Codex では JSON の 3 段、Cursor では同段の family）。Grok Build は per-launch の model 指定がないため親を継承し、要求段を保証できなければその制約を報告する。

## tools / bin / templates を別途用意する

APM packages は tools / bin / templates を含まない。develop の検証と文書生成に必要なアセットは、消費プロジェクトの `.harness/` にこのリポジトリの別 checkout として用意し、版を固定する。コマンドのファイル（`tools/<コマンド>/<コマンド>.mjs`）は `tools/_shared/`（複数のコマンドが使う処理）を相対パスで読むため、個々のコマンドのディレクトリだけを取り出して配置せず、`tools/` をディレクトリごと（`_shared/` を含めて）置く。入口の `bin/harness.mjs` は `../tools/` を相対パスで読むので、`bin/` も同じ checkout のまま置く。利用プロジェクトは、入口のコマンド（`harness <コマンド>`）で呼ぶ。入口は、コマンドの語を `-` でつないだものを置き場とファイルの名前にして、引数をそのまま渡す（`harness lint git branch` → `tools/lint-git-branch/lint-git-branch.mjs`。ADR-0071）。各手続きは `HARNESS_ROOT` をその絶対パスとして解決する（このリポジトリ自身では root）。

```bash
# <release-tag> を実在する、package と整合するタグに置き換える
# git clone --branch <release-tag> https://github.com/tsay-dev/harness.git .harness

node .harness/bin/harness.mjs                    # 使えるコマンドの一覧
node .harness/bin/harness.mjs lint config        # 設定（harness.config.json）の形。機械で確かめていない決めごとを一覧する
node .harness/bin/harness.mjs lint spec          # 仕様の文書の書式と状態の決まり
node .harness/bin/harness.mjs lint refs          # 仕様・コード・テストの ID の紐づき
node .harness/bin/harness.mjs lint entry         # テストの入口が、本番と同じ組み立てを呼んでいるか
node .harness/bin/harness.mjs lint comments      # 宣言した範囲のコードに、残してよいもの以外のコメントが無いか（設定の comments）
node .harness/bin/harness.mjs lint coverage      # テストの実行の記録から、どのテストからも実行されなかったソースと関数を洗い出す
node .harness/bin/harness.mjs lint entries --from <一覧>  # アプリの入口の一覧を契約と突き合わせる（一覧は commands.list_entries が出す）
node .harness/bin/harness.mjs lint git branch    # harness.config.json に git を宣言したホストのみ実行される
node .harness/bin/harness.mjs run cases          # 実行する実例があれば commands.contract_adapter が必要（未宣言は失敗）
node .harness/bin/harness.mjs verify --level fast  # 完了の判定（Stop フックと CI と同じ検査の並び。lint / fast / full）
node .harness/tools/_shared/gate-log.mjs --summary   # 2 つのフック（guard、verify --hook）の拒否ログ集計（これだけは入口にコマンドが無い）
```

- Stop hook の終端ゲート（`harness verify --hook`）と PreToolUse の着手ゲート（`harness guard`）は、ホストが `.claude/settings.local.json` に明示して設置する（設定例は `tools/guard/README.md`）。
- ブランチ名とコミットメッセージの書式（`harness lint git branch`、`harness lint git message`）は、ホストが `harness.config.json` に `git` を宣言すると有効になる。PR での強制は再利用ワークフロー `.github/workflows/verify.yml` が担い（検査器は `harness_ref` の版を checkout して使い、`uses:` の ref と同じ値にする）、merge を止めるにはホストが既定ブランチの保護でそのジョブを必須チェックにする（`tools/lint-git-branch/README.md`）。
- 同じ再利用ワークフローが、完了の判定（`harness verify`）も実行する。既定の level は `lint`（設定の形・仕様の書式・紐づき。読むだけ）。テストまで CI で実行するなら、`with:` に `level: fast`（シナリオテストまでなら `full`）と、依存を入れる `setup_command` を渡す（`tools/verify/README.md`）。

## 旧方式からの移行

旧方式（`.claude` の symlink / submodule / copy、`init.sh` による互換展開）は廃止した（ADR-0062）。新方式へ上書きせず、次の順で移行する。削除した用途（翻訳、動画制作、メディア生成）に移行先はない（ADR-0046）。

1. 現在の導入方式、固定版、`.claude` が symlink か実体かを調べ、ホスト固有の skills / rules / settings と未保存の変更を退避する。
2. 必要な用途・スタックと target を決める。全体導入に相当する root 依存は作らない。
3. 新しい consumer または移行用 checkout で APM install を先に検証し、選択した packages だけが存在してホスト独自ファイルを上書きしないことを確認する。
4. 旧方式が所有する symlink・生成物・導入記録（`.harness-legacy.json` と、それが記録するファイル）を対象を確認してから外す。リンク先を再帰削除せず、`.harness` の gitlink を通常 clone で上書きしない。
5. APM の manifest / lock と別アセットを設置して install し、ホストの事実・検証コマンド・フックの参照先を新配置へ更新する。
6. 以後の更新は APM で行う。

## 設定ファイルの名前を変える（traceconfig.json → harness.config.json）

設定ファイルの名前は `harness.config.json` に変わった（ADR-0064）。`traceconfig.json` は読まれない。中身のキーは変わっていないので、名前を変えるだけで移れる。自動では移らない。

1. プロジェクトのルートと、monorepo なら設定を持つ unit のそれぞれで、`git mv traceconfig.json harness.config.json` を実行する。
2. プロジェクトの側で `traceconfig.json` を名指ししている場所を直す。フックの設定、CI のワークフロー、`CLAUDE.md` / `AGENTS.md`、変更されたファイルから unit を選ぶスクリプトなど。
3. `node .harness/bin/harness.mjs lint` を実行し、設定を読めていることを確かめる。
4. 書き込み前の関門（`harness guard`）の拒否ログの理由 `traceconfig` は `config` に変わった。古いログを集計している場合は、名前を読み替える。

古い名前のファイルだけが残っていると、完了の判定と CI が、改名したことを添えて失敗する。

## REQ を UC の文書へ移す（REQ-nnn.md → UC.md の「要件」の節）

REQ は、`UC.md` の「要件」の節に小節として書く形に変わった（ADR-0067）。`REQ-nnn.md` が残っていると、`harness lint spec` と `harness lint refs` が失敗する。意味を変えずに移すスクリプトがある。自動では移らない。

1. 文書を持つディレクトリ（monorepo では unit ごと）で、`node .harness/bin/harness.mjs migrate reqs` を実行し、移せることを確かめる。移せないものがあれば、表示された理由を直す。
2. `node .harness/bin/harness.mjs migrate reqs --write` で書き換える。
3. 文書の中の `…/REQ-nnn.md` への参照（保留の一覧の対象など）を、`…/UC.md#REQ-nnn` に直す。
4. `node .harness/bin/harness.mjs lint` を実行し、検査が通ることを確かめる。

## ビジョン・アクター表・GOAL を 1 枚の概要へ移す（00-overview.md）

`00-vision.md`・`02-actors.md`・`goals-backlog.md`・各ゴールの `GOAL.md` は、1 枚の概要 `docs/00-overview.md` にまとめた（ADR-0076）。GOAL は概要の GOAL の表の行（未着手は `planned`）で定義する。古い文書と、設定のキー `docs.vision`・`docs.actors`・`docs.goals_backlog` が残っていると、`harness lint spec`・`harness lint refs`・`harness lint config` が失敗する。意味を変えずに移すスクリプトがある。自動では移らない。

1. 文書を持つディレクトリ（monorepo では unit ごと）で、`node .harness/bin/harness.mjs migrate overview --root <unit>` を実行し、移せることを確かめる。移せないもの（定形の外の行、案内でない HTML コメント、vision とアクター表の status の食い違いなど）があれば、表示された箇所を直してから実行し直す。
2. `node .harness/bin/harness.mjs migrate overview --root <unit> --write` で書き換える。
3. 表示された案のとおり、`harness.config.json` の `docs` に `"overview": "docs/00-overview.md"`（文書を持たない unit は理由付きの none）を足し、`vision`・`actors`・`goals_backlog` を消す。設定の変更なので、書き込み前の関門を有効にしていれば人間の承認に回る。
4. 表示された「古い文書の名前を書いている箇所」（docs、`CLAUDE.md`・`AGENTS.md`）を直す。ADR は過去の記録なのでそのまま。
5. `node .harness/bin/harness.mjs verify --level lint` を実行し、検査が通ることを確かめる。全体の方針は未記入のままでよい（埋まるまでは、UC の例外系の並行性・外部依存の行を今までどおり書く）。

## 契約の引用符の中のエスケープ

契約と共有語彙の YAML で、二重引用符の中のエスケープを YAML の決まりどおりに解くようにした。これまでは、ブロックの値ではバックスラッシュをそのまま残し、フロー記法の値ではバックスラッシュだけを落として読んでいた（`"a\nb"` が「a\nb」や「anb」になっていた）。

- 版を上げたら `harness lint spec` を実行する。二重引用符の中に知らないエスケープ（`"^\d+$"` の `\d` など）があれば違反として出る。単一引用符で囲むか、`\\d` と書き直す。
- 契約アダプターに、読み違えた値を書かれた値へ戻す対応表を持っていたら、外す（改行・タブ・NUL を含む例が、書いたとおりの値で届く）。
- **違反にならずに値が変わる書き方がある。** YAML が知っているエスケープを、正規表現のつもりで二重引用符の中に書いていた値は、黙って別の文字になる（`"\bfoo\b"` の `\b` は語の境界ではなく後退の文字、`"\P{L}"` の `\P` は段落区切り、`"a\x2eb"` は `a.b`）。`\0`・`\a`・`\e`・`\N`・`\_`・`\L` も同じ。二重引用符の中にバックスラッシュを持つ `pattern` は、単一引用符に書き直す。
- 二重引用符の中に `\\` を書いていた値は、バックスラッシュ 1 つとして読まれる。pattern の意味が変わっていないかを `harness run cases` で確かめる。

## 保留の一覧を凍結する（DEFERRED.md）

レビューの指摘を保留の一覧に書く運用をやめた（ADR-0068）。指摘は、機械検査にするか、そのスライスの中で人間に聞いて仕様に書く。

- `docs/verification/DEFERRED.md` を持つプロジェクトは、frontmatter に `frozen_at: YYYY-MM-DD`（版を上げた日）を足す。これが無いと `harness lint spec` が失敗する。書き込み前の関門を有効にしていれば、この書き込みも人間の承認に回る（`frozen_at` の変更に当たるため）ので、許可する。その日より後の起票日の行を足しても失敗する。
- 残っている行は、そのままでよい。解消したら消す。残っている件数は、`harness lint spec` が毎回 1 行で表示する。
- 一覧を持たないプロジェクトは、新しく作らない。
- 書き込み前の関門（`harness guard`）を有効にしていれば、一覧を新しく作る・`frozen_at` を変える・行を足す書き込みは、人間の承認に回る。

## 実装の注釈をやめ、紐づきをテストの側に集める（ADR-0070）

実装とスキーマのコードの注釈（`@implements`・`@operation`）を読むのをやめた。手で書く紐づきは、テストの `@covers`（REQ のクラス、NFR、BR）とシナリオテストの `@scenario` だけになる。実装との対応は、テストの実行の記録と、アプリが出す入口の一覧で確かめる。自動では移らない。版を上げたら、文書を持つディレクトリ（monorepo では unit ごと）で次を行う。

1. **廃止したキーを設定から消す。** `implements_pattern`、`operation_pattern`、`source` の `unit_dirs`・`support_dirs`・`unit_pattern`・`implements_placement`・`entry_pattern`・`entry_exclude`・`entry_file_pattern`、`schema` の `constraint_pattern`・`implements_placement`。残っていると、`harness lint config`（K6）と `harness lint refs` が、キーごとに代わりにすることを添えて失敗する。`source` に残すのは `dirs`・`extensions`（と、使っていれば `comment_pattern`）、`schema` に残すのは `files` か `dirs`（と `extensions`・`comment_pattern`）。
2. **`commands.list_entries` を宣言する。** アプリの入口の一覧を、標準出力へ 1 行 1 件の JSON で出すコマンドを用意して書く（形は `tools/lint-entries/README.md` の「一覧の形」）。本番と同じ組み立てで作ったアプリから、登録済みの経路を取り出して出す。撤回されていない UC の fixed の契約に inbound の操作が 1 つも無いプロジェクトは、`{ "none": "<理由>" }` と書く。未宣言は失敗する。
3. **契約に無い入口を、契約に書く。** `harness verify --level fast` で「契約に無い入口」（E1）として出たものは、契約の inbound の操作として書くか、入口を消す。突き合わせ先は fixed の契約の操作だけで、draft の契約に操作を書いただけの入口は「契約が fixed でない入口」（同じ E1）として残る。突き合わせは文字の完全一致なので、一覧の `method`・`path`・`name` は、契約の `wire.method`・`wire.path`・`entry` に書いたとおりの文字で出す（パラメーターの書き方と名前、末尾の `/`、大文字小文字も含めて。`tools/lint-entries/README.md` の「一覧の形」）。契約の外に入口を置く宣言の手段は無い。これまで `source.entry_exclude` で外していたファイルの入口（生存確認、準備の確認、静的なファイルや画面の配信など）も、ここに出る。これらは、運用のための入口をまとめる UC を 1 つ立てて、その契約に書く（アクターの種別は「システム」。何でも受ける経路は `wire.path` に `/assets/*` のように書く。画像や HTML を返す操作の実例は、アダプターが返す JSON の形で書く。書き方は `tools/lint-entries/README.md` の「機能の仕様ではない入口」）。その UC にも REQ とテストが要り、fixed にした契約の操作は実例で実行される。
4. **DB で守る規則にテストを書く。** `enforced_at` が DB を指す（database・DB・データベース）active な BR ごとに、アプリの入口を通さず、規則に反する行を DB に直接入れて断られることを確かめるテストを `tests.dirs` に書き、`@covers BR-nnn` を付ける。実 DB が要るので、スタックの規約が定める結合スイートに置き、そのスイートのコマンドを `commands.extra` に書いて、完了の判定が実行するようにする（既定のテストで DB を動かせるスタックなら `commands.test` のままでよい）。無いと `harness lint refs` の C13 が失敗する。スキーマの制約に付けていた `@implements BR-nnn` の代わりになる。
5. **コードの `@implements`・`@operation` を外す。** もう読まないので、残っていても検査は落ちないが、検査されない印は古くなる。実装とスキーマのコメントから消す。撤回済みの ID を指したままの印も、これで無くなる。
6. **実行の記録を宣言し、呼ばれていない関数を片付ける。** active な REQ があり `source` を宣言しているプロジェクトは、`coverage` を none にも省略にもできなくなった（`harness lint refs` の C26）。テストのコマンドが lcov の記録を書き出すようにして、`"coverage": { "report": "<記録のファイル>", "not_run": [] }` を宣言する（`report` の無い形も C26 で失敗する）。既定のテストで実行しない範囲（画面のコードなど）は `coverage.scope` で外す。実行の記録の検査は、ファイルの単位から関数の単位に細かくなった。版を上げると、どのテストからも 1 回も呼ばれなかった名前のある関数が違反（V6）として出る。1 件ずつ、使っていなければ消す、テストを足す、理由を書いて認める（`coverage.not_run` に `{ "path": "<ファイル>#<関数の名前>", "reason": "<理由>" }`）のどれかにする。記録に関数ごとの情報（lcov の `FN:` / `FNDA:`）が無いと V7 で失敗するので、テストのコマンドが出す設定にする。出せない道具（記録に関数ごとの情報が 1 つも無い）のときだけ、`coverage` に `"functions": { "none": "<理由>" }` を足せる（その間は、ファイルの単位までしか確かめない）。
7. **手順の中の検査の番号を直す。** `harness lint refs` の C5・C14・C19・C21・C23・C27 は欠番になった。CI や手順書で `--only` にこれらを渡していると、使い方エラー（exit 2）になる。
8. `node .harness/bin/harness.mjs verify --level fast` を実行し、検査が通ることを確かめる。

設定（`harness.config.json`）の変更は、これまでどおり人間が承認する。`templates/develop/harness.config.json` に、新しい形（`br_pattern`、`commands.list_entries`）がある。monorepo では、`commands.list_entries` を unit の設定に書く（ルートの設定に書くと `harness lint config` の K7 で失敗する）。

## 同梱ツールのファイルの名前を、コマンドの名前にそろえる（ADR-0071）

同梱ツールのファイルと置き場の名前を、コマンドの名前と 1 つにした。`harness <コマンド>` で呼んでいるプロジェクトは、コマンドの名前も引数も変わらないので、次の 1〜3 に当たる箇所だけを直す。自動では移らない。

| これまで（ファイルを直接実行） | これから |
| --- | --- |
| `tools/config-lint/config-lint.mjs` | `harness lint config`（`tools/lint-config/lint-config.mjs`） |
| `tools/spec-lint/spec-lint.mjs validate` | `harness lint spec`（`tools/lint-spec/lint-spec.mjs`） |
| `tools/spec-lint/spec-lint.mjs gate` | `harness lint git uc`（`tools/lint-git-uc/lint-git-uc.mjs`） |
| `tools/spec-lint/spec-lint.mjs convert` | `harness convert`（`tools/convert/convert.mjs`） |
| `tools/trace-check/trace-check.mjs` | `harness lint refs`（`tools/lint-refs/lint-refs.mjs`） |
| `tools/trace-check/trace-check.mjs --next <種類>` | `harness next-id <種類>`（`tools/next-id/next-id.mjs`） |
| `tools/trace-check/trace-check.mjs --index` | `harness index`（`tools/index/index.mjs`） |
| `tools/exec-check/exec-check.mjs entry` / `coverage` / `entries` | `harness lint entry` / `harness lint coverage` / `harness lint entries`（`tools/lint-entry/`、`tools/lint-coverage/`、`tools/lint-entries/`） |
| `tools/git-lint/git-lint.mjs branch` / `message` | `harness lint git branch` / `harness lint git message`（`tools/lint-git-branch/`、`tools/lint-git-message/`） |
| `tools/contract-run/contract-run.mjs` | `harness run cases`（`tools/run-cases/run-cases.mjs`） |
| `tools/gate-hook/gate-hook.mjs` | `harness guard`（`tools/guard/guard.mjs`） |
| `tools/gate-hook/stop-gate.mjs` | `harness verify --hook`（`tools/verify/verify.mjs`） |
| `tools/gate-hook/verify.mjs` | `harness verify`（`tools/verify/verify.mjs`） |
| `tools/docs-migrate/merge-reqs.mjs` | `harness migrate reqs`（`tools/migrate-reqs/migrate-reqs.mjs`） |
| `tools/gate-hook/gate-log.mjs --summary` | `tools/_shared/gate-log.mjs --summary`（入口にコマンドは無い） |
| `.github/workflows/spec-gate.yml` | `.github/workflows/verify.yml` |

1. **ツールのファイルを直接実行している箇所を、入口のコマンドに直す。** フックの設定（`.claude/settings.local.json` の PreToolUse と Stop、`.git/hooks/commit-msg` など）、CI、手順書、`package.json` のスクリプトで、上の表の左の列のパスを呼んでいれば、右の列の `node .harness/bin/harness.mjs <コマンド>` に書き換える。古いパスのファイルはもう無いので、直さないとフックが「ファイルが無い」で失敗する。Claude Code のフック（PreToolUse、Stop）は、終了コードが 2 でない失敗では書き込みも終了も止めないので、直し忘れると関門が黙って外れた状態になる。版を上げたら、フックが止めることを 1 回確かめる（`tools/guard/README.md` の「動作確認」）。`trace-check.mjs --next adr` のように、1 つのファイルにオプションで別の役目をさせていた呼び方は、コマンドが分かれた（`harness next-id adr`）。`harness lint refs --next adr` や `harness lint refs --index` は、使い方エラー（exit 2）になる。
2. **再利用ワークフローの名前を直す。** 呼び出し側のワークフローの `uses:` を `tsay-dev/harness/.github/workflows/verify.yml@<版>` に変える。入力の `spec_lint_args: --ignore-legacy-layout` は、`ignore_legacy_layout: true` に変わった（ほかの入力は同じ）。ジョブの名前を `spec-gate` のままにするか `verify` に変えるかは、呼び出し側が決める。ブランチ保護の必須チェックは「呼び出し側のジョブの名前 / `verify`」になるので、保護の設定の名前を合わせる（合わせないと、必須チェックが報告されないままになり、merge できなくなる）。
3. **出力の頭の名前を読んでいる箇所を直す。** 検査の出力の頭に付く名前は、コマンドの名前になった（`spec-lint: OK` → `lint spec: OK`、`[git-lint]` → `[lint git branch]`・`[lint git message]`、`[exec-check]` → `[lint entry]`・`[lint coverage]`・`[lint entries]`、`[gate-hook]` → `[guard]`、`[stop-gate]` → `[verify]` など）。完了の判定が出す検査の名前も同じ（`spec-lint` → `lint spec`、`trace-check` → `lint refs`、`config-lint` → `lint config`、`contract-run` → `run cases`。`entry`・`entries`・`coverage`・`typecheck`・`lint`・`test`・`system` は変わらない）。出力を文字で照合しているスクリプトがあれば直す。違反の文、検査の番号（C・X・V・E・K・B・M）、終了コードは変わっていない。
4. **拒否ログ（`.harness-gate/log.jsonl`）の `hook` の値が変わった。** `gate-hook` → `guard`、`stop-gate` → `verify`。集計（`gate-log.mjs --summary`）は新しい値だけを数えるので、版を上げる前の行は集計に入らない。自分で集計しているなら、名前を読み替える。
5. **テスト用の環境変数の名前が変わった。** 完了の判定が実行するコマンドの探索先を差し替える `STOP_GATE_TOOLS_DIR` は、入口と同じ `HARNESS_TOOLS_DIR` になった（harness 自身のテストだけが使う）。
6. **変わらないもの。** 入口のコマンドの名前と引数、設定（`harness.config.json`）のキー、フックの記録の置き場（`.harness-gate/`）、採番の予約のファイル（`.trace-reservations.json`）、凍結済みの保留の一覧（`DEFERRED.md`）の `昇格先` の語（`spec-lint`・`trace-check`・`contract-run` など。行を書き換えないので、語も変えない）。

## 検証手順

リポジトリ直下で実行する。

```bash
python3 tools/apm/test_projection.py     # パッケージ境界、リンク到達性、参照方向、行数上限、モデルの対応表
node --test tools/*/test/*.test.mjs bin/test/*.test.mjs < /dev/null   # コマンドごとのテスト（tools/<コマンド>/test/）、共有の処理のテスト（tools/_shared/test/）、入口と名前の決まり（bin/test/）
node bin/harness.mjs lint                # lint config → lint spec → lint refs → lint entry → lint git branch（lint coverage と lint entries は、記録や一覧が要るので入らない）
node bin/harness.mjs verify --level fast # 上の検査とテストを、完了の判定と同じ並びでまとめて実行する（harness 自身の設定に宣言したコマンド）
```

native APM install は別の fresh consumer で確認する。公開前はローカルパッケージを絶対パスで指定する。

```bash
apm install --target codex /absolute/path/to/harness/packages/develop-core
apm install --target codex /absolute/path/to/harness/packages/rules-next
```

確認する項目:

1. 各パッケージを単独で install でき、develop-core + rules-next の consumer にほかのスタックの葉が出ない。
2. installed package に tools / bin / templates が同梱されない。
3. Claude 出力の `paths` と Cursor 出力の `globs` が元の `applyTo` と同じ対象を表し、Cursor 出力が常駐指示にならない。
4. どの target の install も `.claude/settings.json` を作らない。Codex / Grok の install が root `AGENTS.md` や全文の rules router を生成しない。Grok Build の `.grok/rules/` が常に読まれる設定になっていない。
5. skill 本文のリンクが `apm_modules/` 内で解決し、`.claude/` がなくても到達できる。
6. agent の名前が重複せず、複数の `rules-*` を選んだときに同じ名前の規約が互いを上書きしていない。

各 provider 上での対話、委譲、モデル選択の実行確認は、ファイルの install と参照の検証とは別に、実際のセッションで行う。
