# Grok bot 振り分け対応表 (2026-12-22 本人の決め)

Grok bot は用途ごとに分け、送る内容で宛先を決める。対応表は
oh-git-my-playbook の `states.json` の `grok_bot_routing` (SNSオペレーター
だけの話ではないため)。このファイルはその写しと、宛先切り替えの段取り。
SNSオペレーターの分を Grok bot へ送らない。振り分けの
基準は 2026-12-22 に Grok 自身にも質問して案を出し、本人の決めと合わせて
下記の形にした。bot の正確な名前は 2026-12-22 に本人の共有で確定済み
(`states.json` の `grok_bot_routing` 参照)。"mcp-gateway" は別 bot ではなく、
Grok bot のルーチン名。

## 既定の宛先と切り替え

- SNSオペレーターのサイドチャット (作業チャット) からは、基本的に
  SNSオペレーター ダッシュボード bot へ入れる。
- 話題が違うものは、内容に応じてそれぞれの bot へ切り替える
  (SNSオペレーターと無関係な相談は Grok bot へ)。

## 振り分けの基準 (上から順に判定)

| 順 | 判定 | 宛先 |
| --- | --- | --- |
| 1 | 営業・CEO判断 (DM下書き、相手への返答案、価格・条件・約束、優先順位や方針の決定) | KNCT CEOエージェント |
| 2 | アプリ開発 (xxちゃんに叱られたい、oh-my-money、パスワードマネージャー、oh-git-my-playbook の仕様・コード・不具合・ビルド・公開) | My Engineer |
| 3 | SNSオペレーターの実務 (進捗、記録、数字、画面、運用作業)。SNSオペレーターのサイドチャット発で 1・2 に当たらないものもここ | SNSオペレーター ダッシュボード |
| 4 | film-editing (映画・動画編集) | Film Director |
| 5 | Dラボ | Dラボ |
| 6 | どれでもない相談・調べもの | Grok bot |
| 7 | 両方が混ざる | 話題ごとに分けて送る。分けられなければ、結果を使う側の bot |
| 8 | それでも迷う | 送る前に本人に一言で確認する (SNSオペレーターの分かもしれないものは Grok bot へ流さない) |

境目の例: DM下書きが SNSオペレーター業務と CEO判断の両方に当たる場合は
KNCT CEOエージェントを優先する (下書き本文と判断は CEO、送信後の記録や返信状況の
確認だけならダッシュボード bot)。

## 振り分けのやり方 (2026-12-22 本人の提案)

振り分けの判断は LLM に毎回やらせず、次の順で分ける。

1. まず oh-git-my-playbook の `states.json` を読み込む。振り分けの
   キーワード条件は、別の設定ファイル (`grok-bot-routing.json` や
   `settings.json`) を作らず、`states.json` の `grok_bot_routing` に
   全部入れる。`destinations` を上から順に見て、キーワードが入って
   いたらその宛先に決定的に分ける。条件はここだけに置き、コードに
   散らさない。`states.json` が大きくなってしまったら、そのときに
   `grok-bot-routing.json` へ入れ直してよい (2026-12-22 本人の決め)。
2. キーワードで決まらなかった残りを、判断専用モデル Jev に判定させる
   (渡すのは要旨だけ。個人情報・クライアントのデータは渡さない)。
3. Jev でも迷うものは送らず、本人に一言で確認する。SNSオペレーターの
   分かもしれないものを Grok bot へ流さない。

## 対応表

| 内容の分類 | 宛先 bot | 経路 | 状態 |
| --- | --- | --- | --- |
| DM下書き、営業、CEO判断 | KNCT CEOエージェント | このサーバー (`bot: "knct-ceo"`) | 名前は確定済み。経路の整備までは保留 |
| xxちゃんに叱られたい、oh-my-money、パスワードマネージャー、oh-git-my-playbook (アプリ開発) | My Engineer | このサーバー (`bot: "my-engineer"`) | 名前は確定済み。経路の整備までは保留 |
| film-editing (映画・動画編集) | Film Director | 対象外 | 未整備 |
| Dラボ | Dラボ | 対象外 | 未整備 |
| SNSオペレーターの実務・記録・数字・画面の相談 | SNSオペレーター ダッシュボード | このサーバーの宛先切り替え (`bot: "operator-dashboard"`) | 未整備 (下記。整備までは保留し、Grok bot へ送らない) |
| 指示・状態の共有 (見える形) | SNSオペレーター ダッシュボード | 同上 | 同上。作業そのものは渡さない (WR-350) |
| SNSオペレーターのサイドチャットで出た話 | 基本は SNSオペレーター ダッシュボード | 同上 | 話題が違えば内容で切り替える |
| 汎用の相談・調べもの | Grok bot | このサーバー (`ask_bot`、既定の宛先) | 稼働中 (2026-12-22 疎通確認済み) |
| SNSと無関係な技術・生活・アイデアの相談 | Grok bot | 同上 | 同上 |
| 迷うもの | 保留して本人に確認 | - | SNSオペレーターの分かもしれないものは Grok bot へ流さない |

## bot を増やすときの考え方 (2026-12-22 Grok の案)

- 増やす合図: ある話題が相談の大半を占める、専用の定期仕事がある、
  必要な権限や資料が違う (理由がはっきりしているとき)。
- 分ける単位はツールではなく「用途・目的」。1 bot = 1つの役割。
- 追加前に「担当すること／しないこと」を1行ずつ書き、対応表に1行足す。
- どれにも当たらないものは Grok bot が受け皿。
- 送り先の迷いや誤送が続く分類は基準を直す。ほとんど使わない bot は統合する。

対応表は oh-git-my-playbook の `states.json` の `grok_bot_routing`。
ダッシュボードの仕事を渡さない境界の正本は sns-operator リポジトリ
`docs/作業のルール.md` の WR-350。

## 境界 (WR-350)

宛先を分けても決まりは変わらない。ダッシュボード用 bot へ送ってよいのは
質問・相談と、指示・状態が見える形の共有まで。ダッシュボードの仕事
そのものを Grok に渡す形にはしない (一時的な決まり、2026-12-22)。

## 現在の構成 (2026-12-22 確認)

- Grok bot: どれでもない相談・調べものの宛先。webhook ルーチン
  `mcp-gateway` を持ち、このサーバーの secret `GROK_BOT_WEBHOOK_URL` /
  `GROK_BOT_WEBHOOK_KEY` / `REPLY_SECRET` で接続済み。`ask_bot` の
  1往復確認済み。呼び出し元は Muse と Claude Duet (鍵は別々)。
- SNSオペレーター ダッシュボード: 既存 bot。ダッシュボード Worker の
  secret `GROK_INSTRUCTION_WEBHOOK_URL` /
  `GROK_INSTRUCTION_WEBHOOK_AUTHORIZATION` で指示起こし通知を受ける
  経路があるが、再送失敗が残っている。このサーバーからの質問・返信の
  経路 (webhook ルーチン) はまだ無い。

## 宛先切り替えと整備の段取り

`ask_bot` の `bot` は `grok-bot` (省略時)、`my-engineer`、
`operator-dashboard`、`knct-ceo`。宛先別に webhook URL、送信鍵、返信鍵を使う。
Grok bot は `GROK_BOT_WEBHOOK_URL` / `GROK_BOT_WEBHOOK_KEY` /
`REPLY_SECRET`、他はそれぞれ `MY_ENGINEER`、`OPERATOR_DASHBOARD`、
`KNCT_CEO` に `_WEBHOOK_URL` / `_WEBHOOK_KEY` / `_REPLY_SECRET` を付ける。
返信は job の宛先の返信鍵だけで認証し、旧 job は Grok bot と扱う。
未設定時は不足する環境変数名を返し、別の bot へ送らない。

宛先選択は実装済み。Grok bot のみ稼働中で、他の3宛先は未整備。
本人が各 bot にルーチンを発行し、secret を登録してデプロイした後、
宛先ごとに1往復確認する。それまでは対象の相談を保留する。
