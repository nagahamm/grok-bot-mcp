# Grok bot 振り分け対応表 (2026-12-22 本人の決め)

Grok bot は2つあり、送る内容で宛先を分ける。SNSオペレーターの分を
相談専用 bot (MCP Gateway) へ送らない。

| 内容 | 宛先 bot | 経路 | 状態 |
| --- | --- | --- | --- |
| SNSオペレーター／ダッシュボードに関する質問・相談・指示・状態の共有 | SNSオペレーター ダッシュボード | このサーバーの宛先切り替え (`bot: "sns-dashboard"`) | 未整備 (下記) |
| 上記以外 (汎用の相談・調べもの) | MCP Gateway (相談専用) | このサーバー (`ask_bot`、既定の宛先) | 稼働中 (2026-12-22 疎通確認済み) |

正本は sns-operator リポジトリ `docs/作業のルール.md` の WR-350。
このファイルはその写しと、宛先切り替えの段取り。

## 境界 (WR-350)

宛先を分けても決まりは変わらない。ダッシュボード用 bot へ送ってよいのは
質問・相談と、指示・状態が見える形の共有まで。ダッシュボードの仕事
そのものを Grok に渡す形にはしない (一時的な決まり、2026-12-22)。

## 現在の構成 (2026-12-22 確認)

- MCP Gateway: 本人が新規作成した相談専用 bot。webhook ルーチン
  `mcp-gateway` を持ち、このサーバーの secret `GROK_BOT_WEBHOOK_URL` /
  `GROK_BOT_WEBHOOK_KEY` / `REPLY_SECRET` で接続済み。`ask_bot` の
  1往復確認済み。呼び出し元は Muse と Claude Duet (鍵は別々)。
- SNSオペレーター ダッシュボード: 既存 bot。ダッシュボード Worker の
  secret `GROK_INSTRUCTION_WEBHOOK_URL` /
  `GROK_INSTRUCTION_WEBHOOK_AUTHORIZATION` で指示起こし通知を受ける
  経路があるが、再送失敗が残っている。このサーバーからの質問・返信の
  経路 (webhook ルーチン) はまだ無い。

## 宛先切り替えを効かせる段取り

1. 本人の作業: 「SNSオペレーター ダッシュボード」bot に、MCP Gateway と
   同じ形の webhook ルーチンを作る (プロンプトは README「Routine prompt」、
   `REPLY_SECRET` は bot に生成させる)。表示された webhook URL と送信鍵と
   REPLY_SECRET を、チャットに貼らず受け渡しフォームで渡す。
2. 実装 (Codex) → QA (Claude Code): `ask_bot` に任意の引数
   `bot: "gateway" | "sns-dashboard"` (既定 `gateway`) を足し、
   `sns-dashboard` のときは secret `GROK_BOT_WEBHOOK_URL_SNS` /
   `GROK_BOT_WEBHOOK_KEY_SNS` へ送る。返信の受け口 `/api/reply` は共通で、
   bot ごとに `REPLY_SECRET` を分ける場合は受け口側で両方を受け付ける。
   宛先が未設定のときに黙って gateway へ送らず、エラーを返すこと。
3. secret 登録とデプロイのあと、`bot: "sns-dashboard"` で1往復確認する。
4. 整備が終わるまでの間、SNSオペレーターの分は MCP Gateway へ送らず保留する。
