---
id: ADR-0082
title: 層の向き（C6）は、JS / TS の import を字句で集め、参照先のパスが属する層で判定する
status: accepted
date: 2026-11-28
---

# ADR-0082 層の向き（C6）は、JS / TS の import を字句で集め、参照先のパスが属する層で判定する

## Context

lint refs の C6 は、設定の `layering.import_patterns` の正規表現を、`{layer}` を禁止された層の名前に置き換えてファイルの文字に当てていた。ひな形のパターンは `^\s*import\s.*from\s+['"][^'"]*/{layer}(/|['"])` で、1 行に収まる `import … from` しか拾わない。

このため、複数行に分けた import、動的 `import()`、型の位置の `import("…")` が通る。利用プロジェクトで、usecase 層から infra 層への依存 8 か所が C6 を通っていた。C6 が通ったことを「層の向きが守られている」と読むと、ここで誤る。逆に、参照先の文字に層と同じ名前の区切りがあるだけの外のパッケージ（`firebase/app`）は、層への依存として誤って拾う。

同梱ツールは依存ゼロの Node で、C6 は PHP や Swift の層にも同じ宣言で使える形にしてある。

## Decision

1. **JS / TS のファイル（`.js` `.jsx` `.mjs` `.cjs` `.ts` `.tsx` `.mts` `.cts`）は、import の参照先を字句で集める。** コメント、文字列、テンプレート、正規表現を読み分け、字句の並びで `import … from` / `export … from` / `import "x"` / `import("x")`（型の位置を含む）/ `require("x")` を見つける。置き場は `tools/_shared/js-imports.mjs`。
2. **判定は、参照先の文字ではなく、参照先が指すパスで行う。** 相対パスはそのファイルから解決する。別名は `layering.aliases`（接頭辞 → ディレクトリ）で解決する。解決したパスが属する層（`layer_pattern` の読み方は同じ）が、そのファイルの層の `forbidden` にあれば違反にする。
3. **判定できないものは違反にする。** 相対パスでも別名でもなく、`node:` などの接頭辞つきでも、Node の組み込みでも、上の `package.json` の依存でもない参照先は「どこを指すか分からない」、参照先が文字列 1 つでない `import()` / `require()` は「判定できない」として違反にする。例外の印は持たない（ADR-0056）。
4. **`import_patterns` は、JS / TS でない言語のファイルにだけ使う。** `source.extensions` が JS / TS だけなのに書いてあれば設定エラー、JS / TS でない拡張子があるのに無ければ設定エラーにする。ひな形からは外し、`aliases` を置く。
5. **見るファイルを `source` の範囲に絞る。** `source.dirs` から外したテストの import は、層の判定に含めない。

保証する場所は `tools/_shared/refs.mjs` の `checkLayering` と設定の検査、`tools/lint-refs/test/layering.test.mjs`。説明の正本は `tools/lint-refs/README.md` の「層の向き（C6）」。

## Consequences

- 複数行の import、動的 import、型の位置の import、`require`、別名での import を検出する。コメントや文字列の中の import、層と同じ名前の区切りを持つ外のパッケージは拾わなくなる。
- **破壊的変更。** 版を上げた JS / TS の利用プロジェクトは、`layering.import_patterns` を削除し、tsconfig の `paths` の別名を `layering.aliases` に書くまで、設定エラーか C6 の違反になる。これまで通っていた層をまたぐ import も、違反として現れる。
- 別名を tsconfig と `aliases` の 2 か所に書くことになる。tsconfig に別名を足して `aliases` に書き忘れると、その参照先は「分からない」として落ちるので、黙ってずれることはない。
- `package.json` の依存に挙げていないパッケージ（ほかのパッケージ経由で入っているだけのもの）を import していると、「分からない」として落ちる。依存に挙げるのが直し方になる。
- 構文木ではないので、字句の区切りを誤る行がありうる（JSX の本文に引用符や `/` を書いた行、`}` の直後の正規表現）。文字列と正規表現を行末で打ち切るので、誤りはその行の中に留まるが、その行に書いた import は見落としうる。
- JS / TS でない言語は、行の正規表現のままで、同じ見落としが残る。
- テストのファイルを層の判定から外したので、`source.dirs` にテストを含めていないプロジェクトでは、層のディレクトリに置いたテストの import を見なくなる。

## 却下した選択肢

- **利用プロジェクトの typescript を読み込み、構文木で読む**: 最も正確だが、同梱ツールの依存ゼロをやめることになり、typescript が無い（インストール前の）環境では検査できない。import の参照先を集めるだけなら、字句で足りる。
- **C6 をやめ、層の向きを各スタックの linter（eslint、dependency-cruiser）に任せる**: 道具としては正確だが、その linter の設定が層の決めごとを本当に確かめているかを harness が見られず、宣言と検査がずれる。
- **`import_patterns` の正規表現を、複数行と動的 import に合うように書き直す**: 行頭の固定を外せば拾えるが、コメントと文字列の中も拾い、参照先の文字で判定するので、別名と外のパッケージを区別できない。
- **tsconfig の `paths` を読んで別名を解決する**: tsconfig はコメントつきの JSON で、`extends` で継ぎ、`baseUrl` と組み合わさる。読み方を harness が持つと、tsc の解決とずれうる。別名を 1 か所に宣言させ、書き漏らしを違反にするほうが、ずれが見える。
- **解決できない参照先を、外のパッケージとみなして通す**: 別名の書き漏らしで、層をまたぐ import が黙って通る。直す前と同じ穴が残る。
