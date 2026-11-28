# lint config

プロジェクトの設定（`harness.config.json`）の形を検査し、機械で確かめていない決めごとを一覧する。入口からは `harness lint config`。

設定には 3 種類のことを書く。同じ決めごとを 2 か所に書かないために、種類ごとに書き方を分ける。

| 種類 | キー | 書くもの |
| --- | --- | --- |
| harness が直接使う事実 | `docs` / `source` / `tests` / `schema` / `contract` / `commands` / `git` / `entry` / `coverage` など | 値そのもの。意味と検査は、読むツールの README が正本（`tools/lint-refs/README.md` など） |
| ほかに正本がある決めごと | `rules` | 正本のファイル、確かめる `commands` のキー、決めごとに違反する反例。決めごとの中身は書き写さない |
| ほかに置き場が無い決めごと | `conventions` | 決めごとを 1 文と、機械で確かめていない理由 |
| 人間が認めた例外 | `exceptions` | 何を認めたかを 1 文と、認めた日 |

```json
{
  "rules": {
    "layers": {
      "source": "eslint.config.mjs",
      "check": "lint",
      "counterexample": { "file": "counterexamples/layers.ts.txt", "as": "src/usecase/__counterexample-layers.ts", "expect": "no-restricted-imports" }
    },
    "types": {
      "source": "tsconfig.base.json",
      "check": "typecheck",
      "counterexample": { "file": "counterexamples/types.ts.txt", "as": "src/__counterexample-types.ts" }
    }
  },
  "conventions": [
    { "rule": "機能をまたぐ判断は features/relationships/ に置く", "unchecked_because": "どの判断が機能をまたぐかは、依存の向きでは表せない" }
  ],
  "exceptions": [
    { "what": "tests/support/avatar-unset.ts だけが DB の偽物を直接操作してよい", "approved": "2026-10-15" }
  ]
}
```

- `rules` の `check` は、`commands` にコマンドとして宣言されたキーを指す。確かめる手段が無い決めごとは `rules` に書けないので、`conventions` に書く。
- `rules` の `counterexample` は、その決めごとに違反するファイル（`file`）と、検査のときだけそれを置く場所（`as`）。完了の判定（`harness verify`）が、反例を `as` に一時的に置いて `check` のコマンドを実行し、落ちることを確かめる（下の「反例」）。反例を書けない決めごとは `rules` に書けないので、`conventions` に書く。
- `conventions` の決めごとを機械で確かめられるようになったら（lint の規則を足した、など）、`conventions` から消して `rules` に移す。
- `conventions` は、違反が無くても毎回、件数と一覧を表示する。機械が見ていない範囲を、見えるままにしておくためである。
- `exceptions` は、どの検査も読まない。書いても、検査の違反は違反のままである。紐づきの検査に例外は無い（ADR-0056）。書くのは、機械が確かめていない決めごと（`conventions`）に対して人間が認めた例外である。
- 3 つとも省略できる。省略したものは「未宣言」と表示し、「0 件」とは区別する。

## 検査項目

| ID | 内容 |
| --- | --- |
| K1 | 最上位のキーは、ひな形（`templates/develop/harness.config.json`）にあるものと、ひな形に値を置けない任意のキー（`tools/_shared/config.mjs` の `OPTIONAL_TOP_KEYS`。いまは `comment_pattern`）だけ。名前の打ち間違いを通さない |
| K2 | `rules` は `{ <名前>: { "source", "check", "counterexample" } }`。`counterexample` は `{ "file", "as", "expect"? }` で、省略できない。`file` は実在するファイル、`as` はいまファイルが無い場所（どちらも設定ファイルがあるディレクトリの中の相対パス）、`expect` は 1 行の文字列。`source` は、設定ファイルがあるディレクトリの中の実在するファイル（相対パス）。`check` は `commands` にコマンドの文字列で宣言されたキー（`none` の宣言、未宣言、説明の欄 `_comment`、`contract_adapter` は不可） |
| K3 | `conventions` は `[{ "rule", "unchecked_because" }]`。どちらも 1 行の文。同じ `rule` を 2 回書かない |
| K4 | `exceptions` は `[{ "what", "approved" }]`。`what` は 1 行の文、`approved` は実在する日付（`YYYY-MM-DD`）。先の日付は不可（時差があるので、明日の日付までは通す） |
| K5 | `git.units` の値は、設定ファイルがあるディレクトリの中の、別のディレクトリ（相対パス）。外やルート自身を指す unit は読まずに違反にする |
| K6 | 廃止したキーが残っていない。実装のコードの注釈を読むためのキー（`implements_pattern`・`operation_pattern`、`source` の `unit_dirs`・`support_dirs`・`unit_pattern`・`implements_placement`・`entry_pattern`・`entry_exclude`・`entry_file_pattern`、`schema` の `constraint_pattern`・`implements_placement`）と、契約の外の入口を認める宣言 `entries` は、ADR-0070 で廃止した。残っていれば、代わりにすることを添えて違反にする（黙って読み飛ばすと、もう検査されていない注釈と設定を保ち続けることになる）。一覧と案内の正本は `tools/_shared/config.mjs` の `RETIRED_KEYS` |
| K7 | monorepo のルートの設定（`git.units` を持つ設定）に、`commands.list_entries` のコマンドを書いていない。入口の一覧の検査は unit ごとに、unit の設定で実行するので、ルートに書いても実行されない。unit の設定に書くよう案内して違反にする（ひな形から写した none は通す）。ルートの `entry` は、同じく実行されないが、違反にしていない |

検査するのは形だけである。次のことは確かめない。

- `rules` の `source` が、その決めごとを本当に定めているか（`check` のコマンドが `source` を読んでいるかも見ない）。
- `check` のコマンドが反例を落とすか。これは lint config ではなく、完了の判定が実行で確かめる（下の「反例」）。確かめるのは、書かれた反例 1 つを落とすことまでで、その決めごとの違反をすべて落とすことではない。
- `conventions` に書くべき決めごとが、書かれずに残っていないか。
- `exceptions` の項目が、`conventions` のどの決めごとに対する例外か（対応を書く欄は無い）。
- `source` がシンボリックリンクの場合の、リンクの先（リンクそのものが中にあれば通す）。
- `exceptions` の日付に、人間が本当に認めたか。設定ファイルへの書き込みは、guard が人間の承認を求める（ADR-0057）。
- `docs` / `source` / `tests` / `commands` などの値が正しいか。それぞれを読むツールが検査する。

monorepo（`git.units`）では、ルートの設定に続けて、設定ファイルを持つ unit を検査する。`rules` の `source` と unit は、設定ファイルがあるディレクトリから探す（`--config` で別の場所を指しても同じ。`--root` と `--config` は同時に指定できない）。unit に古い名前（`traceconfig.json`）のファイルだけが残っていれば、改名の案内を出して 2 で終わる。

## 反例（`rules` の `counterexample`）

「設定 X の決めごとは、コマンド Y で確かめる」と書くだけでは、Y が本当にその決めごとを確かめているかが分からない。lint の規則を外しても、対象のフォルダを設定から外しても、`rules` の宣言は通ったままになる。そこで、決めごとごとに違反の実例を 1 つ持たせ、Y がそれを落とすことを実行で確かめる（ADR-0083。fixed の契約がエラーコードごとに失敗例を持つのと同じ考え方）。

- `file`: 決めごとに違反する内容のファイル。ふだんの `check` のコマンドが読まない場所か拡張子で置く（例: `counterexamples/layers.ts.txt`）。
- `as`: 検査のときだけ、`file` の写しを置く場所。その決めごとが効くはずの場所を書く（層の向きなら、その層のフォルダの中）。ふだんはファイルが無い場所にする。
- `expect`（任意）: `check` のコマンドの出力に現れるはずの文字（lint の規則の名前など）。反例が、別の決めごとで落ちているのに通ることを防ぐ。

完了の判定は、`check` のコマンドが通った後に、次のことをする（`tools/_shared/suite.mjs`）。

1. 同じ `check` を指す決めごとの反例を、それぞれの `as` にまとめて置く（無いフォルダは作る）。
2. `check` のコマンドをもう一度実行する。
3. 決めごとごとに、コマンドが落ちたこと、出力に `as` の場所が出ていること、`expect` があればその文字が出ていることを確かめる。
4. 出力に場所が出なかった反例（最初の違反で止まるコマンドなど）だけ、1 つずつ置いて実行し直す。それでも落とさなければ、`rules.<名前>` の失敗にする。
5. 置いた反例と、作ったフォルダを消す（失敗しても、止められても消す）。

- `as` の場所にすでにファイルがあれば、上書きせずに失敗にする。
- `check` のコマンドが通っていないとき（プロジェクトに本物の違反があるとき）と、`--level` がそのコマンドを実行しないときは、反例を実行せず、skip として表示する。
- 反例を置いている間は、プロジェクトのツリーに違反のファイルが 1 つ増える。その間に同じツリーで別の検査や開発サーバーを動かしていると、そのファイルを拾うことがある。
- `check` のコマンドを、決めごとの数ではなく、`check` のキーの数だけ余分に実行する（まとめて確かめられなかった反例の分は、さらに増える）。

## 使い方

```bash
harness lint config [--root <プロジェクトのルート>]
harness lint config --config <設定ファイル>
```

終了コード: 0 = 違反なし / 1 = 違反あり / 2 = 使い方の誤り、設定ファイルが無い、JSON として読めない。

## テスト

```bash
node --test tools/lint-config/test/*.test.mjs < /dev/null
```
