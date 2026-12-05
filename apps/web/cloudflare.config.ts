import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  accountId: "6d9f32993984ea6bc477c9606e47b8db",
  worker: {
    name: "orbit-foundry",
    entrypoint: "../../dist/cloudflare/web.js",
    compatibilityDate: "2026-12-04",
    workersDev: true,
    previewUrls: false,
    env: {
      SIMULATION: bindings.worker({ worker: "orbit-foundry-sim" }),
      GATEWAY_SECRET: bindings.secret(),
      DEMO_LINK_TOKEN: bindings.secret(),
    },
  },
});
