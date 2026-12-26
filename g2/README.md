# g2/ — Even G2 News Scroll ウィジェット用データ

Even Realities Even G2 の自作アプリ「News Scroll」のダッシュボード
ウィジェットが取得する JSON の置き場です。

- `news-widget.json` — ウィジェットのデータ受け口。
  Even アプリが5分間隔で取得する
  (URL: https://kurashi13.github.io/g2/news-widget.json)
- `scripts/generate.mjs` — JSON の生成スクリプト。
  情報源と鮮度ルール (24時間以内・降順・重複排除) は News Scroll
  プラグイン v0.2.4 と同一
- 生成は GitHub Actions が20分間隔で実行し、変化があれば自動で
  コミットする (ワークフロー定義は `workflow/g2-news-widget.yml` に
  置いてある。これを `.github/workflows/` へ設置すると有効になる。
  GitHub App の権限ではワークフローファイルを直接書けないため、
  設置は GitHub の画面から行う)

このフォルダ以外 (定年・マネー判定所の道具) とは無関係です。
