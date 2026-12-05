import { build } from "esbuild";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { extname, join } from "node:path";

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};
const directory = "dist/client";
const assets = {};
for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const type = types[extname(entry.name)];
  if (!type) throw new Error(`Unsupported deploy asset: ${entry.name}`);
  const path = join(entry.parentPath, entry.name);
  assets[`/${path.slice(directory.length + 1)}`] = { type, data: (await readFile(path)).toString("base64") };
}
if (!assets["/index.html"]) throw new Error("The Vite build is missing index.html.");
await mkdir("dist/cloudflare", { recursive: true });
await build({
  bundle: true,
  format: "esm",
  platform: "browser",
  minify: true,
  outfile: "dist/cloudflare/web.js",
  stdin: {
    contents: `import { createWebWorker } from './apps/web/src/cloudflare-worker.ts'; export default createWebWorker(${JSON.stringify(assets)});`,
    resolveDir: process.cwd(),
  },
});
