# push ごとの Cloudflare 審査環境

このリポジトリへのブランチ push で GitHub Actions が型チェック・テスト・ビルドを実行します。成功したコミットごとに、審査用の Web、シミュレーション、検証 Worker を現在の Cloudflare アカウントに作成します。Web のホスト名は `orbit-review-<40桁のSHA>.<サブドメイン>.workers.dev` です。シミュレーションはコミット専用の SQLite Durable Object を持ちます。同じ SHA の正常な環境は再利用します。

既存の `orbit-foundry`、`orbit-foundry-sim`、`orbit-foundry-validator` と、その審査 URL・記録を保持します。新しい Web Worker も審査トークン付きのパスで開きます。検索クローラー対策は既存アプリのルーティングを使用し、デプロイ後に HTTP 応答を検証します。シミュレーションと検証 Worker の直接公開・Version URL は無効です。

## 初回設定（リポジトリ所有者）

GitHub の **Settings → Environments** に `cloudflare-review` を作成し、**Deployment branches and tags** を **Selected branches and tags** にして `main` のみを許可します。デプロイのワークフローは既定ブランチのコードで動くため、他のブランチのビルド結果はこの設定でもデプロイできます。ビルドにはデプロイ権限を渡しません。 [GitHub の環境設定](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) · [workflow_run](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run)

| 種別 | 名前 | 設定値 |
| --- | --- | --- |
| Environment variable | `CLOUDFLARE_ACCOUNT_ID` | 既存の ORBIT FOUNDRY があるアカウントの ID |
| Environment variable | `CLOUDFLARE_WORKERS_SUBDOMAIN` | 現在の `workers.dev` サブドメイン（`wildman-codex`） |
| Environment secret | `CLOUDFLARE_API_TOKEN` | 対象アカウントに限定した、専用の **Workers Scripts → Edit** トークン |
| Environment secret | `ORBIT_REVIEW_LINK_KEY` | `openssl rand -hex 32` で生成した64文字。チームのシークレット保管先にも登録 |
| Environment secret（任意） | `ORBIT_REVIEW_OPENAI_API_KEY` | 審査専用の OpenAI キー。`main` の審査環境だけに設定され、API 費用は別途発生 |

設定は `cloudflare-review` 環境の中で行います。`ORBIT_REVIEW_LINK_KEY` は URL の再現に使うため、同じキーをチーム内で安全に保管します。キーを変更すると、新規コミットの URL は新しいキーから生成されます。発行済み環境はそのまま残るので、既存 URL を再取得する場合は発行時のキーを使用します。

設定後にリポジトリへ push するか、既に成功した **Build Cloudflare review bundle** を再実行します。公開確認には **Deploy isolated Cloudflare review** の成功と Summary を使用します。シークレットを設定するまではデプロイは失敗し、Cloudflare の変更は発生しません。`RULES` は OpenAI キーなしで動作します。

## 審査 URL を取得する

審査 URL には `/demo/…/` が必要です。ホスト名だけを開くと HTTP 404 が返ります。GitHub CLI にリポジトリの書き込み権限を持つアカウントでログインし、最新の `main` を取得してから、リポジトリのルートで以下を実行します。

```bash
node scripts/review-link.mjs 'SUMMARY_に表示された40桁の_SHA'
```

以前の Summary に表示されたホスト URL 全体も引数に指定できます。このコマンドは GitHub Actions に一度限りの公開鍵を渡し、暗号化された URL を受け取ってローカルで復号します。完全な URL は手元の端末に表示されます。公開の Summary にはコマンドと SHA を記載します。 [GitHub Actions の手動実行権限](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)

発行時のキーを保管している運用担当者は、次のコマンドでも URL を取得できます。

```bash
REVIEW_SHA='GITHUB_ACTIONS_SUMMARY_SHA'
read -rsp 'Team review link key: ' ORBIT_REVIEW_LINK_KEY
printf '\n'
ORBIT_REVIEW_LINK_KEY="$ORBIT_REVIEW_LINK_KEY" \
  node scripts/review-deploy.mjs link "$REVIEW_SHA" wildman-codex
unset ORBIT_REVIEW_LINK_KEY
```

URL 自体がアクセス権です。審査の共有先にだけ渡します。開いたら `World` と `Dashboard` の接続、`RULES` の復旧、必要に応じて `REPLAY` を確認します。Actions のスモークテストでは審査ページと JavaScript、`api/bootstrap`、`robots.txt`、検索クローラー拒否を確認します。

## 運用

- デプロイはコミットごとに3 Worker を消費します。レビュー終了後に整理する場合は、Cloudflare ダッシュボードで明示的に対象 SHA と3 Worker の名前を照合します。シミュレーション Worker の削除はその審査環境の記録にも影響します。
- デプロイが途中で失敗した場合は Actions の失敗ステップを確認し、同じ SHA を再実行します。新しい Web ルートの確認が失敗した場合、そのルートは自動で無効に戻ります。既存の正常な審査環境は再利用時に読み取り検証します。
- ビルドとデプロイは別ワークフローです。公開リポジトリの分岐先や外部 PR では、元リポジトリのデプロイを実行しません。
