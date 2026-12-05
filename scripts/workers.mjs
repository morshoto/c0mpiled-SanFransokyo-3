import { build } from "esbuild";

export async function buildWorker(name, minify = false) {
  const result = await build({
    entryPoints: [`apps/${name}/src/index.ts`],
    bundle: true,
    minify,
    write: false,
    platform: "browser",
    format: "esm",
    target: "es2024",
    external: ["cloudflare:workers", "node:*"],
  });
  return result.outputFiles[0].text;
}
