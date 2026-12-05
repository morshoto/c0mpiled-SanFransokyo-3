import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deployReview, reviewTarget } from './review-deploy.mjs';
import { openReviewLink, reviewSha, sealReviewLink } from './review-link.mjs';

const config = {
  REVIEW_SHA: 'a'.repeat(40), CLOUDFLARE_WORKERS_SUBDOMAIN: 'review-test',
  CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32), CLOUDFLARE_API_TOKEN: 'synthetic-api-token',
  ORBIT_REVIEW_LINK_KEY: 'b'.repeat(64),
};
const target = reviewTarget(config.REVIEW_SHA, config.CLOUDFLARE_WORKERS_SUBDOMAIN, config.ORBIT_REVIEW_LINK_KEY);
const json = (result) => Response.json({ success: true, result });

async function fixture(test) {
  const directory = await mkdtemp(join(tmpdir(), 'orbit-review-build-'));
  test.after(() => rm(directory, { recursive: true, force: true }));
  await Promise.all(['validator', 'sim', 'web'].map(name => writeFile(join(directory, `${name}.js`), `// ${name}`)));
  return { ...config, REVIEW_BUNDLES: directory };
}

function cloudflareMock(options = {}) {
  const uploads = new Map();
  const routes = new Map();
  const writes = [];
  if (options.existing) routes.set(target.web, { enabled: true, previews_enabled: false });
  return { uploads, routes, writes, request: async (input, request) => {
    const url = new URL(input);
    if (url.origin === target.origin) {
      assert.equal(request.headers.Authorization, undefined);
      if (url.pathname === '/') return new Response('', { status: 404 });
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n');
      if (url.pathname === `/demo/${target.demoToken}/api/bootstrap`) {
        return Response.json({ operator: true, frame: { world: {} } });
      }
      if (url.pathname === `/demo/${target.demoToken}/assets/index-example.js`) {
        return new Response('// review', { headers: { 'Content-Type': 'text/javascript' }, status: options.missingAsset ? 404 : 200 });
      }
      assert.equal(url.href, target.url);
      if (request.headers['User-Agent'] === 'Googlebot/2.1') return new Response('', { status: 403 });
      return new Response('<script src="./assets/index-example.js"></script><div id="root"></div>', { headers: { 'X-Robots-Tag': 'noindex' } });
    }
    assert.equal(url.origin, 'https://api.cloudflare.com');
    assert.equal(request.headers.Authorization, `Bearer ${config.CLOUDFLARE_API_TOKEN}`);
    const base = `/client/v4/accounts/${config.CLOUDFLARE_ACCOUNT_ID}/workers`;
    if (url.pathname === `${base}/subdomain`) return json({ subdomain: options.subdomain ?? config.CLOUDFLARE_WORKERS_SUBDOMAIN });
    const [worker, operation] = url.pathname.slice(`${base}/scripts/`.length).split('/');
    assert.ok([target.web, target.sim, target.validator].includes(worker));
    if (request.method === 'PUT') {
      const metadata = JSON.parse(await request.body.get('metadata').text());
      assert.equal(metadata.main_module, 'worker.js');
      assert.equal(request.body.get('worker.js').type, 'application/javascript+module');
      uploads.set(worker, metadata);
      writes.push(worker);
      return json({});
    }
    assert.equal(operation, 'subdomain');
    if (request.method === 'POST') {
      const route = JSON.parse(request.body);
      routes.set(worker, route);
      writes.push([worker, route.enabled]);
      return json(route);
    }
    return routes.has(worker) ? json(routes.get(worker)) : new Response('', { status: 404 });
  } };
}

test('a SHA has a stable unlisted URL and a separate gateway key', () => {
  assert.equal(target.validator.length, 63);
  assert.match(target.demoToken, /^[a-f0-9]{32}$/);
  assert.ok(!target.gatewaySecret.startsWith(target.demoToken));
  assert.deepEqual(reviewTarget(config.REVIEW_SHA, config.CLOUDFLARE_WORKERS_SUBDOMAIN, config.ORBIT_REVIEW_LINK_KEY), target);
  const other = reviewTarget('c'.repeat(40), config.CLOUDFLARE_WORKERS_SUBDOMAIN, config.ORBIT_REVIEW_LINK_KEY);
  assert.notEqual(other.origin, target.origin);
  assert.notEqual(other.demoToken, target.demoToken);
  assert.throws(() => reviewTarget('../orbit-foundry', 'review-test', config.ORBIT_REVIEW_LINK_KEY));
});

test('uploads only three isolated workers, with private dependencies and no stable keys', async (t) => {
  const env = await fixture(t);
  const mock = cloudflareMock();
  const result = await deployReview(env, mock.request, async () => {});
  assert.deepEqual(result, { origin: target.origin, reused: false });
  assert.deepEqual(mock.writes, [target.validator, [target.validator, false], target.sim, [target.sim, false], target.web, [target.web, true]]);
  const sim = mock.uploads.get(target.sim);
  const web = mock.uploads.get(target.web);
  assert.equal(sim.exports.OrbitRoom.storage, 'sqlite');
  assert.equal(sim.bindings.find(x => x.name === 'VALIDATOR').service, target.validator);
  assert.equal(sim.bindings.find(x => x.name === 'APP_ORIGIN').text, target.origin);
  assert.equal(web.bindings.find(x => x.name === 'SIMULATION').service, target.sim);
  assert.equal(web.bindings.find(x => x.name === 'GATEWAY_SECRET').text, sim.bindings.find(x => x.name === 'GATEWAY_SECRET').text);
  assert.ok(!sim.bindings.some(x => x.name === 'OPENAI_API_KEY'));
  assert.ok([...mock.routes.values()].every(route => !route.previews_enabled));
  assert.ok(!JSON.stringify(result).includes(target.demoToken));
});

test('reuses a healthy deployment without modifying any Worker', async () => {
  const mock = cloudflareMock({ existing: true });
  assert.deepEqual(await deployReview(config, mock.request, async () => {}), { origin: target.origin, reused: true });
  assert.deepEqual(mock.writes, []);
});

test('disables only the new entry point if verification fails', async (t) => {
  const env = await fixture(t);
  const mock = cloudflareMock({ missingAsset: true });
  await assert.rejects(deployReview(env, mock.request, async () => {}), /smoke check failed/);
  assert.deepEqual(mock.writes.at(-1), [target.web, false]);
});

test('missing credentials and a mismatched account never write to Cloudflare', async () => {
  const mock = cloudflareMock({ subdomain: 'different-account' });
  await assert.rejects(deployReview({ ...config, CLOUDFLARE_API_TOKEN: '' }, mock.request), /Set CLOUDFLARE_API_TOKEN/);
  await assert.rejects(deployReview(config, mock.request), /account subdomain did not match/);
  assert.deepEqual(mock.writes, []);
});

test('a verified review link is readable only with the one-time recipient key', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
  const env = { ...config, REVIEW_RECIPIENT_KEY: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  assert.equal(reviewSha(target.origin), config.REVIEW_SHA);
  assert.equal(reviewSha(config.REVIEW_SHA), config.REVIEW_SHA);
  assert.throws(() => reviewSha('https://example.org/'));
  const encrypted = await sealReviewLink(env, async (url, request) => {
    assert.equal(url, target.url);
    assert.equal(request.method, 'HEAD');
    assert.equal(request.redirect, 'manual');
    return new Response(null, { status: 200, headers: { 'X-Robots-Tag': 'noindex' } });
  });
  assert.ok(!encrypted.includes(target.demoToken));
  assert.equal(openReviewLink(encrypted, privateKey, config.REVIEW_SHA), target.url);
  assert.throws(() => openReviewLink(encrypted, privateKey, 'c'.repeat(40)), /requested commit/);
  await assert.rejects(sealReviewLink(env, async () => new Response(null, { status: 404 })), /did not respond/);
});
