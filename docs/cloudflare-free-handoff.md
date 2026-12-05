# Cloudflare Workers Free デプロイ引き継ぎ

ORBIT FOUNDRY を、チームメイトが管理する Cloudflare アカウントの `workers.dev` に公開する手順です。`RULES` と `REPLAY` は OpenAI キーなしで使えます。`LIVE AI` の API 利用料は OpenAI 側で別に計上されます。

## 1. アカウントと公開先を準備する

- 対象アカウントが **Workers Free** であることを確認し、**Workers & Pages** で `workers.dev` サブドメインを登録します。アカウント ID とサブドメインを控えます。独自ドメインは不要です。 [workers.dev の設定](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
- 対象アカウントだけにスコープを絞った API トークンを発行します。以下のアップロードとルート設定に必要な権限は **Workers Scripts Write**（ダッシュボードの **Workers Scripts → Edit**）です。 [API トークンの作成](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) · [Workers Script Upload API](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/)
- 次の3つの Worker 名が空いていることを確認します。既存のチーム環境を更新する場合は、各 Worker のバインディングと現在のバージョンを照合してから進めます。

| Worker | 役割 | 公開設定 |
| --- | --- | --- |
| `orbit-foundry-validator` | SQLite Durable Object `RunbookValidator` で復旧計画を隔離テスト | `workers.dev` とプレビューを無効 |
| `orbit-foundry-sim` | SQLite Durable Object `OrbitRoom` とシミュレーション | `workers.dev` とプレビューを無効 |
| `orbit-foundry` | WebGPU UI、API ゲートウェイ、静的ファイル配信用 SQLite Durable Object `WebAssets` | `workers.dev` のみ有効 |

## 2. バンドルを作る

Node.js 24.22 以降、Bash、`curl`（`--fail-with-body` 対応）、`jq` を使用します。クローン後のコマンドはリポジトリのルートから、同じ Bash セッションで実行します。アップロードではこの手順のアカウント ID と URL を使用します。リポジトリ内の `cloudflare.config.ts` にある元のデプロイ先を書き換える必要はありません。

```bash
set -euo pipefail
git clone https://github.com/morshoto/c0mpiled-SanFransokyo-3.git
cd c0mpiled-SanFransokyo-3

export CF_ACCOUNT_ID='YOUR_CLOUDFLARE_ACCOUNT_ID'
export APP_ORIGIN='https://orbit-foundry.YOUR_SUBDOMAIN.workers.dev'

npm ci
npm run typecheck
npm test
npm run build
```

Web バンドルは `dist/cloudflare/web.js` に出力されます。以下のスクリプトは3つのアップロード用メタデータと追加のエントリーポイントを生成します。Free の通常 Worker には CPU の上限があるため、計算負荷の高い隔離テストと `/assets/` の配信を、それぞれ専用の SQLite Durable Object に転送します。審査トークンの判定とバインディングは既存のアプリを使います。2つの補助 Durable Object はデータを書き込みません。 [Workers の CPU 上限](https://developers.cloudflare.com/workers/platform/limits/#cpu-time) · [Durable Objects の CPU 上限](https://developers.cloudflare.com/durable-objects/platform/limits/)

`APP_ORIGIN` には Web Worker の HTTPS オリジンを末尾の `/` なしで設定します。パスや審査トークンは含めません。

```bash
node --input-type=module <<'NODE'
import { mkdir, writeFile } from 'node:fs/promises';
import { buildWorker } from './scripts/workers.mjs';

const origin = new URL(process.env.APP_ORIGIN);
if (origin.protocol !== 'https:' || origin.origin !== process.env.APP_ORIGIN ||
    !/^orbit-foundry\.[a-z0-9-]+\.workers\.dev$/.test(origin.hostname)) {
  throw new Error('Set APP_ORIGIN to the HTTPS orbit-foundry workers.dev origin.');
}

const directory = '.cloudflare/handoff';
await mkdir(directory, { recursive: true });
const service = (name, target) => ({ name, type: 'service', service: target, environment: 'production' });
const durableObject = (name, className) => ({
  name, type: 'durable_object_namespace', class_name: className,
});
const sqlite = (className) => ({ [className]: { type: 'durable-object', storage: 'sqlite' } });
const definitions = {
  validator: {
    main_module: 'worker.js', compatibility_flags: [], exports: sqlite('RunbookValidator'),
    bindings: [durableObject('RUNBOOK_VALIDATOR', 'RunbookValidator')],
  },
  sim: {
    main_module: 'worker.js',
    compatibility_flags: ['nodejs_compat'],
    exports: sqlite('OrbitRoom'),
    bindings: [
      { name: 'APP_ORIGIN', type: 'plain_text', text: origin.origin },
      durableObject('ORBIT_ROOM', 'OrbitRoom'),
      service('VALIDATOR', 'orbit-foundry-validator'),
    ],
  },
  web: {
    main_module: 'worker.js', compatibility_flags: [], exports: sqlite('WebAssets'),
    bindings: [service('SIMULATION', 'orbit-foundry-sim'), durableObject('WEB_ASSETS', 'WebAssets')],
  },
};
for (const [name, definition] of Object.entries(definitions)) {
  await writeFile(`${directory}/${name}.json`, JSON.stringify({
    compatibility_date: '2026-12-04', keep_bindings: ['secret_text'], ...definition,
  }));
}
await writeFile(`${directory}/validator.js`, await buildWorker('validator', true));
await writeFile(`${directory}/sim.js`, await buildWorker('server', true));

const durableEntry = (className, binding, transfer) => `
import { DurableObject } from 'cloudflare:workers';
import app from './app.js';
export class ${className} extends DurableObject {
  fetch(request) { return app.fetch(request, this.env); }
}
export default {
  fetch(request, env) {
    ${transfer}
    return env.${binding}.getByName('orbit-foundry').fetch(request);
  },
};
`;
await writeFile(`${directory}/validator-entry.js`, durableEntry('RunbookValidator', 'RUNBOOK_VALIDATOR', ''));
await writeFile(`${directory}/web-entry.js`, durableEntry('WebAssets', 'WEB_ASSETS', `
    const prefix = '/demo/' + env.DEMO_LINK_TOKEN + '/assets/';
    if (!env.DEMO_LINK_TOKEN || !new URL(request.url).pathname.startsWith(prefix)) return app.fetch(request, env);`));
NODE
```

3つの `exports` 宣言が初回の SQLite 名前空間を作成します。同じアカウントでの更新では Worker 名、クラス名、ストレージ種別を維持します。リポジトリ側で互換性日付や既存バインディングを変えるリリースでは、アップロード用メタデータにも反映します。 [Durable Object の宣言](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/) · [multipart メタデータ](https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/)

## 3. プライベート Worker から順にアップロードする

このリポジトリのビルドは、同梱の `cf deploy` が必要とするビルドツールを登録していません。既存の本番でも使用した Workers Script Upload API で、作成済みのバンドルをアップロードします。`PUT` はアップロードしたコードを有効化します。

```bash
[[ "$CF_ACCOUNT_ID" =~ ^[[:xdigit:]]{32}$ ]] || { echo 'Set CF_ACCOUNT_ID first.' >&2; exit 1; }
read -rsp 'Cloudflare API token: ' CF_API_TOKEN
printf '\n'
CF_SCRIPTS="https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/workers/scripts"

cf_api() {
  printf 'Authorization: Bearer %s\n' "$CF_API_TOKEN" |
    curl --silent --show-error --fail-with-body --header @- "$@" |
    jq -e 'if .success == true then . else error(.errors | tostring) end'
}

upload_worker() {
  local name="$1" metadata="$2" entry="$3"
  shift 3
  cf_api --request PUT \
    --form "metadata=@.cloudflare/handoff/$metadata.json;type=application/json" \
    --form "worker.js=@$entry;filename=worker.js;type=application/javascript+module" \
    "$@" \
    "$CF_SCRIPTS/$name" | jq '{worker: .result.id, version: .result.deployment_id}'
}

set_route() {
  cf_api --request POST --header 'Content-Type: application/json' \
    --data "{\"enabled\":$2,\"previews_enabled\":false}" \
    "$CF_SCRIPTS/$1/subdomain" | jq '.result'
}

upload_worker orbit-foundry-validator validator .cloudflare/handoff/validator-entry.js \
  --form 'app.js=@.cloudflare/handoff/validator.js;filename=app.js;type=application/javascript+module'
set_route orbit-foundry-validator false
upload_worker orbit-foundry-sim sim .cloudflare/handoff/sim.js
set_route orbit-foundry-sim false
upload_worker orbit-foundry web .cloudflare/handoff/web-entry.js \
  --form 'app.js=@dist/cloudflare/web.js;filename=app.js;type=application/javascript+module'
```

初回は Web Worker のルートも `set_route orbit-foundry false` で無効にした状態で、次のシークレット設定へ進みます。既に公開済みのチーム環境を更新する場合は、ルートを維持し、アップロード後に設定を読み戻します。

## 4. シークレットを設定して公開する

各 Worker の **Settings → Variables and Secrets** で **Production** を選び、種類を **Secret** にして保存・デプロイします。ランダム値はパスワードマネージャー、または `openssl rand -hex 32` と `openssl rand -hex 16` で生成できます。既存環境の更新では、`keep_bindings` により設定済みのシークレットが引き継がれます。 [Cloudflare のシークレット設定](https://developers.cloudflare.com/workers/configuration/secrets/#adding-secrets-to-your-project)

| シークレット | 設定先 | 値 |
| --- | --- | --- |
| `GATEWAY_SECRET` | `orbit-foundry` と `orbit-foundry-sim` | 32バイトのランダム値を16進数にした**同じ値** |
| `DEMO_LINK_TOKEN` | `orbit-foundry` | 16バイトのランダム値を小文字の16進数32文字にした値 |
| `OPENAI_API_KEY` | `orbit-foundry-sim` | `LIVE AI` が必要な場合のみ、Managed Agents の読み書きと推論にアクセスできる専用プロジェクトキー |

シークレットは Git やチャットに保存せず、チームのシークレット保管先で管理します。審査 URL 自体がアクセス権になるため、共有先も限定します。

```bash
set_route orbit-foundry true
for worker in orbit-foundry-validator orbit-foundry-sim orbit-foundry; do
  cf_api "$CF_SCRIPTS/$worker/subdomain" |
    jq --arg worker "$worker" '{worker: $worker, route: .result}'
done
unset CF_API_TOKEN
```

Web の `enabled` だけが `true` で、3 Worker の `previews_enabled` はすべて `false` です。ダッシュボードで上の表のシークレット名も確認します。

## 5. 引き渡し前に検証する

1. シークレットを設定した Web Worker の `$APP_ORIGIN/demo/<DEMO_LINK_TOKEN>/` をログインしていないブラウザで開きます。`World` と `Dashboard` が同じ状態を表示し、WebGPU 対応端末では地図の表示が `WebGPU` になることを確認します。ブラウザのネットワーク欄では `api/bootstrap` が HTTP 200、`api/stream` の WebSocket が HTTP 101 です。
2. `$APP_ORIGIN/` が HTTP 404、`$APP_ORIGIN/robots.txt` が全パスを拒否することを確認します。審査ページは `X-Robots-Tag: noindex` を返します。同じ URL に `Googlebot` などの対象 User-Agent でアクセスすると HTTP 403 です。これは対応クローラーへの制御で、URL を知る人のアクセスは許可されます。
3. 最初は `RULES` を1回実行し、`Open Factory` で隔離テストと承認を確認します。`Recovered` と4台の `At station` を確認し、`REPLAY` が記録された物理・会計状態と一致するところまで確認します。最初の意図的な循環計画の差し戻しは正常です。
4. `LIVE AI` も引き継ぐ場合は、キーを設定してから一度だけ実行し、6セッション、Decisions、Reviewer の承認を確認します。引き継ぎ記録には Git の SHA、3 Worker のバージョン、検証結果、Cloudflare アカウントの管理者を残します。審査 URL とシークレットの保存先は非公開の引き継ぎ先へ共有します。

## 無料枠の上限と切り分け

2026年12月5日時点の主な上限です。アカウント内の他の Worker と使用量を共有します。 [Workers の上限](https://developers.cloudflare.com/workers/platform/limits/) · [Durable Objects の無料枠](https://developers.cloudflare.com/durable-objects/platform/pricing/)

| 項目 | Workers Free |
| --- | --- |
| Workers リクエスト | 100,000件/日 |
| 通常の Worker の HTTP リクエスト当たり CPU | 10 ms |
| Durable Objects | 100,000リクエスト/日、13,000 GB秒/日 |
| SQLite Durable Objects | 読み取り500万行/日、書き込み10万行/日、全体5 GB |

シミュレーションは稼働中におおむね毎秒5回、状態を SQLite に保存します。アラームや接続チケットにも書き込みが発生するため、デモを使わない時間は **Pause** にし、ダッシュボードで使用量を確認します。

既存の本番検証は Workers Paid の環境で実施しました。この手順で生成する Free 用バンドルは、Miniflare で静的ファイルの配信と、OpenAI キーなしの `RULES` の復旧・記録保存まで確認しました。新しい Free アカウントで公開後に、手順5の通し動作とダッシュボードの使用量を確認してください。

| 症状 | 確認先 |
| --- | --- |
| 審査ページが `404`、または `503` | URL の32文字トークン、Web 側のシークレット名と公開ルートを確認します。シミュレーションへのリクエストで失敗する場合は、両 Worker の `GATEWAY_SECRET` の一致と `SIMULATION` バインディングを確認します。 |
| ページは開くが API 操作や WebSocket が `403` | `APP_ORIGIN` が実際に開いた Web Worker の HTTPS オリジンと完全に一致しているか確認します。 |
| `Isolated validator returned HTTP …` や `1102` | `RunbookValidator` と `WebAssets` のエクスポート、バインディング、アップロードしたエントリーポイントを確認します。**Metrics → Errors → Invocation Statuses** の `Exceeded CPU Time Limits` や使用量も確認します。通しデモはローカルの `npm run demo:rules` でも検証できます。 |
| 新しいコードが反映されない | **Deployments** のバージョンとシークレット名を照合します。実行中の Durable Object はコード更新を既定で最大5分遅らせるため、実行を一時停止してから再確認します。 [Durable Objects のコード更新](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/) |

## 再デプロイとロールバック

更新するコミットを取得し、手順2で全バンドルを作り直します。手順3の順番でアップロードし、手順4でルートとシークレット名を読み戻してから手順5を実行します。`GATEWAY_SECRET` をローテーションする場合は両 Worker を更新します。`DEMO_LINK_TOKEN` を更新すると、審査 URL も変わります。

更新前に記録したバージョンへ戻す場合は、対象 Worker の **Deployments** でロールバックします。Cloudflare は Durable Object のクラスを作成・変更する前のバージョンへのロールバックを制限します。その場合は現在のクラス宣言を保った修正版をアップロードします。名前空間は維持し、ロールバック後は現在のシークレットとバインディングを再確認します。 [Cloudflare のロールバック手順](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
