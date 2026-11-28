---
id: ADR-0081
title: run cases は実際の応答を契約の response の形と照合し、契約に無い項目を失敗にする
status: accepted
date: 2026-11-28
---

# ADR-0081 run cases は実際の応答を契約の response の形と照合し、契約に無い項目を失敗にする

## Context

`harness run cases` の成功例の判定は、実例の `response` が実際の応答の部分集合であること、だけだった。応答の追加キーは許すと README に明記し、契約の `response` の形（`type`、`required`、`properties`）は判定に使っていなかった。

そのため、契約に無い項目を返す実装が通る。利用プロジェクトで、契約の `response` に無い `desk` を返す操作が run cases を通り、応答の形を厳密に見る検査を、そのプロジェクトが自前で書き足していた。`harness verify` が通ったことを「実装が契約どおりに応答する」と読むと、ここで誤る。fixed の契約は人が承認した境界の形であり、そこに無い項目が外へ出ていることは、契約からの逸脱である。

## Decision

1. **成功例では、実際の `response` 全体を、契約の `response` の形と照合する。** 実例との部分集合の一致（値の確認）はそのまま残し、その後に形を見る。読むキーは `type` / `nullable` / `enum` / `const` / `required` / `properties` / `additionalProperties` / `items` / `minItems` / `maxItems` / `minLength` / `maxLength` / `pattern` / `minimum` / `maximum` / `allOf` / `anyOf` / `oneOf` / `$ref`。ほかのキーは読まない。
2. **`properties` を書いた object は閉じているものとして読む。** `properties` に無い項目が返れば失敗にする。余分を認めるのは、契約がその object に `additionalProperties: true`（または余分な項目の形）を書いたときだけ。`properties` を書いていない object は、項目を宣言していないので中を見ない。
3. **届いたイベントの `payload` も、そのイベントの操作（stream / inbound）の `request` の形と同じ規則で照合する。**
4. baseline や、操作ごとに照合を外す手段は持たない（ADR-0056）。

保証する場所は `tools/run-cases/run-cases.mjs` の `shapeMismatch` と、そのテスト。規則の説明の正本は `tools/run-cases/README.md` の「応答の形」。

## Consequences

- 契約に無い項目、型の違い、`required` の欠落を、実例に書いていなくても検出する。利用プロジェクトが自前で書いていた形の検査は要らなくなる。
- **破壊的変更。** 版を上げた利用プロジェクトで、契約に無い項目を返している操作と、契約の型と違う値を返している操作が、run cases で落ちるようになる。直し方は、契約の `properties` に書く（fixed の契約の本文の変更なので、人の承認が要る）、返すのをやめる、その object に `additionalProperties: true` と書く、のどれか。
- `properties` を閉じたものとして読むのは、JSON Schema の既定（書かなければ余分を認める）と逆である。JSON Schema に慣れた人は、最初に戸惑う。ひな形のコメントと README に書いて補う。
- アダプターが返す JSON と契約の形が食い違っていた操作（画像や HTML の配信で、確かめたい事実だけを返すもの）も落ちる。アダプターが返す項目を契約の `response` に書く必要がある。
- 形の読み方を run cases が自前で持つ。JSON Schema の全部ではないので、読まないキー（`format`、`dependentRequired` など）に書いた制約は、これまでどおり確かめていない。

## 却下した選択肢

- **`additionalProperties: false` と書いた object だけ余分を失敗にする**: JSON Schema の読み方どおりで、既存のプロジェクトは落ちない。しかし、書き忘れた契約では今と同じく見逃す。見逃しをなくすには全部の object に書かせる検査が要り、契約の行数が増えるだけになる。
- **実例との一致を、部分集合でなく完全一致にする**: 契約に無い項目は検出できるが、採番した ID や時刻のように実行ごとに変わる値を実例に書けなくなる。
- **利用プロジェクトの JSON Schema のライブラリで検証する**: 同梱ツールは依存ゼロの Node で、契約の形は JSON Schema そのものではない（厳格な YAML の部分集合、`properties` を閉じたものとして読む）。ライブラリの既定と harness の読み方がずれる。
- **形の照合を lint spec に置く**: lint spec は文書だけを読み、実装を実行しない。実際の応答を持っているのは run cases だけである。
