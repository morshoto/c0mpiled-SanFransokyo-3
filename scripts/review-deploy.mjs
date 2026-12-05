import { createHmac } from 'node:crypto';
import { appendFile, lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const compatibilityDate = '2026-12-04';
const accountsApi = 'https://api.cloudflare.com/client/v4/accounts';

export function reviewTarget(sha, subdomain, key) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('Provide a full lowercase Git commit SHA.');
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain ?? '')) {
    throw new Error('Set CLOUDFLARE_WORKERS_SUBDOMAIN to the account subdomain.');
  }
  if (!/^[a-f0-9]{64}$/i.test(key ?? '')) throw new Error('Set ORBIT_REVIEW_LINK_KEY to a 32-byte hex key.');
  const derive = (purpose) => createHmac('sha256', Buffer.from(key, 'hex'))
    .update(`orbit-foundry/review/v1/${subdomain}/${sha}/${purpose}`).digest('hex');
  const web = `orbit-review-${sha}`;
  const origin = `https://${web}.${subdomain}.workers.dev`;
  const demoToken = derive('link').slice(0, 32);
  return { web, sim: `${web}-sim`, validator: `${web}-validator`, origin, demoToken,
    gatewaySecret: derive('gateway'), url: `${origin}/demo/${demoToken}/` };
}

async function readBundle(directory, name) {
  const path = join(directory, `${name}.js`);
  const file = await lstat(path);
  if (!file.isFile() || file.size <= 0 || file.size > 64 * 1024 * 1024) {
    throw new Error(`Invalid ${name} Worker bundle.`);
  }
  return readFile(path);
}

const service = (name, target) => ({ name, type: 'service', service: target, environment: 'production' });
const secret = (name, text) => ({ name, type: 'secret_text', text });

export async function deployReview(env, request = fetch, wait = sleep) {
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.CLOUDFLARE_API_TOKEN;
  if (!/^[a-f0-9]{32}$/i.test(account ?? '')) throw new Error('Set CLOUDFLARE_ACCOUNT_ID in cloudflare-review.');
  if (!token) throw new Error('Set CLOUDFLARE_API_TOKEN in the cloudflare-review environment.');
  const target = reviewTarget(env.REVIEW_SHA, env.CLOUDFLARE_WORKERS_SUBDOMAIN, env.ORBIT_REVIEW_LINK_KEY);

  async function api(path, { method = 'GET', body } = {}, allowMissing = false) {
    const headers = { Authorization: `Bearer ${token}` };
    if (typeof body === 'string') headers['Content-Type'] = 'application/json';
    const response = await request(`${accountsApi}/${account}/workers${path}`, {
      method, headers, body, redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    if (allowMissing && response.status === 404) return null;
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.success !== true) {
      const codes = result?.errors?.map(({ code }) => code).filter(Number.isInteger).join(', ');
      throw new Error(`Cloudflare ${method} ${path} failed (HTTP ${response.status}${codes ? `, codes ${codes}` : ''}).`);
    }
    return result.result;
  }

  const routePath = (name) => `/scripts/${name}/subdomain`;
  async function setRoute(name, enabled) {
    await api(routePath(name), { method: 'POST', body: JSON.stringify({ enabled, previews_enabled: false }) });
    const route = await api(routePath(name));
    if (route?.enabled !== enabled || route.previews_enabled !== false) {
      throw new Error(`Cloudflare route settings did not match for ${name}.`);
    }
  }

  async function upload(name, code, config) {
    const form = new FormData();
    form.set('metadata', new Blob([JSON.stringify({
      main_module: 'worker.js', compatibility_date: compatibilityDate, ...config,
    })], { type: 'application/json' }));
    form.set('worker.js', new Blob([code], { type: 'application/javascript+module' }), 'worker.js');
    await api(`/scripts/${name}`, { method: 'PUT', body: form });
  }

  async function smoke() {
    async function probe(url, userAgent = 'OrbitFoundryReviewCheck/1.0') {
      return request(url, {
        headers: { 'User-Agent': userAgent }, redirect: 'manual', signal: AbortSignal.timeout(8_000),
      });
    }
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const [home, root, robots, crawler, bootstrap] = await Promise.all([
          probe(target.url), probe(`${target.origin}/`), probe(`${target.origin}/robots.txt`),
          probe(target.url, 'Googlebot/2.1'), probe(`${target.url}api/bootstrap`),
        ]);
        const [html, policy, state] = await Promise.all([home.text(), robots.text(), bootstrap.json().catch(() => null)]);
        const bundle = html.match(/\bsrc="\.\/(assets\/[\w.-]+\.js)"/)?.[1];
        if (home.status === 200 && bundle && root.status === 404 && robots.status === 200 &&
            /^Disallow:\s*\/\s*$/m.test(policy) && crawler.status === 403 && /\bnoindex\b/.test(home.headers.get('X-Robots-Tag') ?? '') &&
            bootstrap.status === 200 && state?.operator === true && state?.frame?.world) {
          const asset = await probe(target.url + bundle);
          await asset.body?.cancel();
          if (asset.status === 200 && /javascript/i.test(asset.headers.get('Content-Type') ?? '')) return;
        }
      } catch {
        // A new route can take time to propagate. Probe failures can contain the unlisted URL.
      }
      if (attempt < 7) await wait(2_000);
    }
    throw new Error('Review smoke check failed. Verify the route, crawler policy, and simulation binding.');
  }

  const { subdomain } = await api('/subdomain');
  if (subdomain !== env.CLOUDFLARE_WORKERS_SUBDOMAIN) throw new Error('The Cloudflare account subdomain did not match.');
  const existing = await api(routePath(target.web), {}, true);
  if (existing?.enabled === true) {
    if (existing.previews_enabled !== false) throw new Error('Existing review has unexpected version URL settings.');
    await smoke();
    return { origin: target.origin, reused: true };
  }

  const [validator, sim, web] = await Promise.all(['validator', 'sim', 'web'].map(name => readBundle(env.REVIEW_BUNDLES, name)));
  await upload(target.validator, validator, { bindings: [] });
  await setRoute(target.validator, false);
  const simBindings = [
    service('VALIDATOR', target.validator),
    { name: 'ORBIT_ROOM', type: 'durable_object_namespace', class_name: 'OrbitRoom' },
    { name: 'APP_ORIGIN', type: 'plain_text', text: target.origin },
    secret('GATEWAY_SECRET', target.gatewaySecret),
  ];
  if (env.ORBIT_REVIEW_OPENAI_API_KEY) simBindings.push(secret('OPENAI_API_KEY', env.ORBIT_REVIEW_OPENAI_API_KEY));
  await upload(target.sim, sim, {
    compatibility_flags: ['nodejs_compat'],
    exports: { OrbitRoom: { type: 'durable-object', storage: 'sqlite' } },
    bindings: simBindings,
  });
  await setRoute(target.sim, false);
  await upload(target.web, web, {
    bindings: [service('SIMULATION', target.sim), secret('GATEWAY_SECRET', target.gatewaySecret), secret('DEMO_LINK_TOKEN', target.demoToken)],
  });
  try {
    await setRoute(target.web, true);
    await smoke();
  } catch (error) {
    await setRoute(target.web, false).catch(() => {
      throw new Error('Review verification failed and the new route could not be disabled. Check its Cloudflare settings.');
    });
    throw error;
  }
  return { origin: target.origin, reused: false };
}

async function main() {
  const [command, sha, subdomain] = process.argv.slice(2);
  if (command === 'link') {
    console.log(reviewTarget(sha, subdomain, process.env.ORBIT_REVIEW_LINK_KEY).url);
    return;
  }
  if (command !== 'deploy') throw new Error('Usage: review-deploy.mjs deploy | link <sha> <workers-subdomain>');
  const { reused } = await deployReview(process.env);
  const deployedSha = process.env.REVIEW_SHA;
  const message = `Cloudflare review ${reused ? 'verified' : 'published'} for \`${deployedSha}\`.\n\n` +
    `Get the complete private review URL with \`node scripts/review-link.mjs ${deployedSha}\` ` +
    'from an updated checkout. [Team link instructions](https://github.com/morshoto/c0mpiled-SanFransokyo-3/blob/main/docs/cloudflare-review-ci.md#審査-url-を取得する).\n';
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, message);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
