import { execFile } from 'node:child_process';
import { constants, createPublicKey, generateKeyPairSync, privateDecrypt, publicEncrypt } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { reviewTarget } from './review-deploy.mjs';

const repository = 'morshoto/c0mpiled-SanFransokyo-3';
const encryption = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' };
const host = /^orbit-review-([a-f0-9]{40})\.[a-z0-9-]+\.workers\.dev$/;
const exec = promisify(execFile);

export function reviewSha(input) {
  if (/^[a-f0-9]{40}$/.test(input ?? '')) return input;
  const match = /^https:\/\/([^/]+)\/?$/.exec(input ?? '');
  const sha = match && host.exec(match[1])?.[1];
  if (sha) return sha;
  throw new Error('Usage: node scripts/review-link.mjs <40-character SHA or review host URL>');
}

export async function sealReviewLink(env, request = fetch) {
  const target = reviewTarget(env.REVIEW_SHA, env.CLOUDFLARE_WORKERS_SUBDOMAIN, env.ORBIT_REVIEW_LINK_KEY);
  const key = env.REVIEW_RECIPIENT_KEY ?? '';
  if (!/^[a-zA-Z0-9+/]{500,600}={0,2}$/.test(key)) throw new Error('Invalid review-link recipient key.');
  const publicKey = createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' });
  if (publicKey.asymmetricKeyType !== 'rsa' || publicKey.asymmetricKeyDetails?.modulusLength !== 3072) {
    throw new Error('The review-link recipient must have a 3072-bit RSA key.');
  }
  const response = await request(target.url, {
    method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': 'OrbitFoundryReviewLink/1.0' },
    signal: AbortSignal.timeout(12_000),
  }).catch(() => null);
  if (response?.status !== 200 || !/\bnoindex\b/.test(response.headers.get('X-Robots-Tag') ?? '')) {
    throw new Error('The complete review URL did not respond. Check deployment success and the original link key.');
  }
  return publicEncrypt({ ...encryption, key: publicKey }, Buffer.from(target.url));
}

export function openReviewLink(encrypted, privateKey, sha) {
  if (encrypted.length !== 384) throw new Error('Unexpected encrypted review-link size.');
  const plaintext = privateDecrypt({ ...encryption, key: privateKey }, encrypted).toString('utf8');
  const url = new URL(plaintext);
  if (url.origin !== `https://${url.hostname}` || url.href !== plaintext ||
      host.exec(url.hostname)?.[1] !== sha || !/^\/demo\/[a-f0-9]{32}\/$/.test(url.pathname) || url.search || url.hash) {
    throw new Error('The review link does not match the requested commit.');
  }
  return url.href;
}

async function requestReviewLink(sha) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
  const recipient = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const { stdout } = await exec('gh', [
    'api', '--method', 'POST', '-H', 'X-GitHub-Api-Version: 2026-03-10',
    `repos/${repository}/actions/workflows/review-link.yml/dispatches`,
    '-f', 'ref=main', '-f', `inputs[review_sha]=${sha}`, '-f', `inputs[recipient_key]=${recipient}`,
  ], { timeout: 25_000 });
  const id = JSON.parse(stdout).workflow_run_id;
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('GitHub did not return a workflow run ID.');
  const runPage = `https://github.com/${repository}/actions/runs/${id}`;
  console.error(`Waiting for encrypted link: ${runPage}`);
  await exec('gh', ['run', 'watch', String(id), '--repo', repository, '--interval', '3', '--exit-status'], { timeout: 240_000 })
    .catch(() => { throw new Error(`Review link retrieval did not succeed: ${runPage}`); });
  const directory = await mkdtemp(join(tmpdir(), 'orbit-review-link-'));
  try {
    await exec('gh', ['run', 'download', String(id), '--repo', repository, '--name', 'orbit-private-review-link', '--dir', directory], { timeout: 30_000 });
    return openReviewLink(await readFile(join(directory, 'review-link.bin')), privateKey, sha);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function main() {
  if (process.argv[2] === '--seal') {
    const encrypted = await sealReviewLink(process.env);
    await writeFile(process.env.REVIEW_LINK_OUTPUT, encrypted, { flag: 'wx' });
  } else {
    console.log(await requestReviewLink(reviewSha(process.argv[2])));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
