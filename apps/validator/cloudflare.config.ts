import { defineConfig, defineWorker } from "cf/config";

export const validator = defineWorker({
  name: "orbit-foundry-validator",
  entrypoint: "./src/index.ts",
  compatibilityDate: "2026-12-04",
  workersDev: false,
  previewUrls: false,
});

export default defineConfig({ worker: validator });
