import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createServer } from "vite";
import { buildWorker } from "./workers.mjs";

const host = "127.0.0.1";
const port = 5173;
const backendPort = 8791;
const origin = `http://${host}:${port}`;
const secret = "orbit-loopback-development";
const persist = process.env.ORBIT_TEST === "1" ? false : ".cloudflare/state";

const names = [
  "OPENAI_API_KEY", "PLANNER_MODEL", "REVIEWER_MODEL", "GRID_MODEL", "THERMAL_MODEL", "CARGO_MODEL",
  "INSPECTOR_MODEL", "DECISIONS_MODEL", "AI_MAX_CONCURRENT", "AI_BUDGET_USD", "AI_TURN_TIMEOUT_MS", "SIM_SEED",
];
const file = existsSync(".dev.vars") ? parseEnv(readFileSync(".dev.vars", "utf8")) : {};
const env = Object.fromEntries(names.flatMap((name) => {
  const value = process.env[name] ?? file[name];
  return value ? [[name, value]] : [];
}));
const [serverScript, validatorScript] = await Promise.all([buildWorker("server"), buildWorker("validator")]);
const options = { modules: true, compatibilityDate: "2026-12-04" };
const miniflare = new Miniflare(convertV4MiniflareOptions({
  host,
  port: backendPort,
  durableObjectsPersist: persist,
  workers: [
    {
      ...options,
      name: "orbit-foundry-sim",
      script: serverScript,
      compatibilityFlags: ["nodejs_compat"],
      bindings: { ...env, SITE_ORIGIN: origin, GATEWAY_SECRET: secret },
      serviceBindings: { VALIDATOR: "orbit-foundry-validator" },
      durableObjects: { ORBIT_ROOM: { className: "OrbitRoom", useSQLite: true } },
    },
    { ...options, name: "orbit-foundry-validator", script: validatorScript },
  ],
}));
const backend = (await miniflare.ready).origin;
const server = await createServer({
  root: "apps/web",
  server: {
    host, port, strictPort: true,
    proxy: {
      "/api": {
        target: backend,
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (upstream) => {
            upstream.setHeader("Authorization", `Bearer ${secret}`);
            upstream.setHeader("X-Orbit-Operator", "1");
          });
        },
      },
    },
  },
});
async function shutdown() {
  await server.close();
  await miniflare.dispose();
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
await server.listen();
server.printUrls();

const mode = process.argv[2];
if (mode) {
  const response = await fetch(`${origin}/api/control`, { method: "POST", body: JSON.stringify({ action: "start", mode }) });
  if (!response.ok) console.error("Could not start the requested mode: ", await response.text());
}
