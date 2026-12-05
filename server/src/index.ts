import { serve } from "@hono/node-server";
import { pathToFileURL } from "node:url";
import { ExecutionModeSchema } from "./domain/index.js";
import { createApp } from "./api/index.js";
import { OrbitFoundryOrchestrator } from "./orchestrator/index.js";

export * from "./domain/index.js";
export * from "./sim/index.js";
export * from "./executor/index.js";
export * from "./agents/index.js";
export * from "./factory/index.js";
export * from "./modes/index.js";
export * from "./orchestrator/index.js";
export * from "./api/index.js";

export function startServer(): void {
  const port = Number(process.env.PORT ?? 3001);
  const rawMode = (process.env.ORBIT_MODE ?? "RULES").toUpperCase();
  const parsedMode = ExecutionModeSchema.safeParse(rawMode);
  const initialMode = parsedMode.success ? parsedMode.data : "RULES";

  const orchestrator = new OrbitFoundryOrchestrator({
    initialMode,
    tickIntervalMs: Number(process.env.TICK_INTERVAL_MS ?? 500),
    autoStart: true,
    respectThoughtDelays: initialMode !== "RULES",
  });

  const app = createApp(orchestrator);

  const server = serve(
    {
      fetch: app.fetch,
      port,
    },
    (info) => {
      console.log(
        `[ORBIT FOUNDRY] server listening on http://localhost:${info.port} (mode=${initialMode})`
      );
    }
  );

  const shutdown = () => {
    orchestrator.stop();
    server.close();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const isDirectEntry =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  startServer();
}
