# Issue tracker: ローカル Markdown

このリポジトリの課題（イシュー）と仕様書は、`.scratch/` 配下の Markdown ファイルとして管理する。

## 規約

- 1 機能につき 1 ディレクトリ: `.scratch/<feature-slug>/`
- 仕様書は `.scratch/<feature-slug>/spec.md` とする
- 実装用イシューは 1 チケットにつき 1 ファイルとし、`.scratch/<feature-slug>/issues/<NN>-<slug>.md` に `01` から連番で作成する（1 つのファイルに複数チケットをまとめない）
- トリアージ状態は、各イシューファイルの上部付近に `Status:` 行として記録する（ロール文字列は `triage-labels.md` を参照）
- コメントや議論の履歴は、ファイル末尾の `## Comments` 見出しの下に追記する

## スキルが「イシュートラッカーに公開する（publish to the issue tracker）」と指示した場合

`.scratch/<feature-slug>/` 配下に新しいファイルを作成する（必要に応じてディレクトリも作成する）。

## スキルが「該当チケットを取得する（fetch the relevant ticket）」と指示した場合

参照されたパスのファイルを読み込む。通常、ユーザーはファイルパスまたはイシュー番号を直接指定する。

## Wayfinding 操作

`/wayfinder` で使用する。**マップ（map）** は 1 つのファイルとし、**子チケット（child）** は 1 チケットにつき 1 ファイルとする。

- **マップ（Map）**: `.scratch/<effort>/map.md`（Notes / Decisions-so-far / Fog を記述する本体）
- **子チケット（Child ticket）**: `.scratch/<effort>/issues/NN-<slug>.md` に `01` から連番で作成し、本文に問いを記述する。`Type:` 行にチケット種別（`research`/`prototype`/`grilling`/`task`）を、`Status:` 行に状態（`claimed`/`resolved`）を記録する
- **ブロッキング（Blocking）**: 上部付近に `Blocked by: NN, NN` 行を記述する。列挙されたすべてのファイルが `resolved` になった時点でブロック解除とみなす
- **フロンティア（Frontier）**: `.scratch/<effort>/issues/` を走査し、オープンかつブロック解除済みで未着手（unclaimed）のファイルを探す。番号が最も小さいものを優先する
- **着手（Claim）**: 作業を始める前に `Status: claimed` を設定して保存する
- **解決（Resolve）**: `## Answer` 見出しの下に回答を追記して `Status: resolved` に更新し、`map.md` の `## Decisions so far` 見出しの下にコンテキストポインタ（要点とリンク）を追加する
