import { bindings, defineConfig, exports } from "cf/config";
import { validator } from "../validator/cloudflare.config.ts";

export default defineConfig(({ mode }) => ({
  accountId: "6d9f32993984ea6bc477c9606e47b8db",
  worker: {
    name: "orbit-foundry-sim",
    entrypoint: "./src/index.ts",
    compatibilityDate: "2026-12-04",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: true,
    previewUrls: false,
    env: {
      VALIDATOR: bindings.worker({ worker: validator }),
      ORBIT_ROOM: bindings.durableObject({ worker: "orbit-foundry-sim", exportName: "OrbitRoom" }),
      SITE_ORIGIN: bindings.text(mode === "development" ? "http://127.0.0.1:5173" : "https://orbit-foundry.yasei-no-otoko.chatgpt.site"),
      GATEWAY_SECRET: mode === "development" ? bindings.text("orbit-loopback-development") : bindings.secret(),
      OPENAI_API_KEY: bindings.secret(),
    },
    exports: { OrbitRoom: exports.durableObject({ storage: "sqlite" }) },
  },
}));
