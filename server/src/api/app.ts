import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  ExecutionModeSchema,
  MidExecutionFaultTypeSchema,
} from "../domain/index.js";
import type { OrbitFoundryOrchestrator } from "../orchestrator/index.js";
import { openApiSpec, renderSwaggerHtml } from "./openapi.js";

const ChaosRequestSchema = z.object({
  scenarioId: z.string().min(1).default("cooling_pump_failure"),
});

const MidExecutionChaosRequestSchema = z.object({
  faultType: MidExecutionFaultTypeSchema,
});

const ModeRequestSchema = z.object({
  mode: ExecutionModeSchema,
});

const ControlRequestSchema = z.object({
  paused: z.boolean().optional(),
  speed: z.number().positive().max(10).optional(),
});

export function createApp(orchestrator: OrbitFoundryOrchestrator): Hono {
  const app = new Hono();

  app.use("/*", cors());

  app.get("/openapi.json", (c) => c.json(openApiSpec));
  app.get("/docs", (c) => c.html(renderSwaggerHtml("/openapi.json")));
  app.get("/doc", (c) => c.html(renderSwaggerHtml("/openapi.json")));

  app.get("/health", (c) => {
    const snap = orchestrator.getSnapshot();
    return c.json({
      ok: true,
      service: "orbit-foundry-server",
      mode: snap.mode,
      tick: snap.world.tick,
      stage: snap.pipelineStage,
    });
  });

  app.get("/api/state", (c) => {
    return c.json(orchestrator.getSnapshot());
  });

  app.get("/api/dashboard", (c) => {
    return c.json(orchestrator.getDashboard());
  });

  app.post("/api/mode", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = ModeRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid execution mode", details: parsed.error.issues },
        400
      );
    }
    orchestrator.setMode(parsed.data.mode);
    return c.json({ ok: true, mode: parsed.data.mode });
  });

  app.post("/api/chaos", async (c) => {
    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = ChaosRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid chaos payload", details: parsed.error.issues },
        400
      );
    }

    try {
      const incident = await orchestrator.triggerChaos(parsed.data.scenarioId);
      return c.json(
        {
          ok: true,
          incident,
          snapshot: orchestrator.getSnapshot(),
        },
        202
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to trigger chaos";
      const status = message.toLowerCase().includes("unknown scenario")
        ? 400
        : 409;
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/chaos/mid-execution", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = MidExecutionChaosRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid mid-execution fault payload", details: parsed.error.issues },
        400
      );
    }

    try {
      const result = await orchestrator.triggerMidExecutionChaos(
        parsed.data.faultType
      );
      return c.json(
        {
          ok: true,
          fault: result.fault,
          approvedRunbook: result.approvedRunbook,
          snapshot: orchestrator.getSnapshot(),
        },
        202
      );
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Failed to trigger mid-execution chaos";
      return c.json({ error: message }, 409);
    }
  });

  app.post("/api/sim/control", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = ControlRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid control payload", details: parsed.error.issues },
        400
      );
    }
    orchestrator.setControl(parsed.data);
    const snap = orchestrator.getSnapshot();
    return c.json({
      ok: true,
      paused: snap.paused,
      speed: snap.speed,
    });
  });

  app.post("/api/sim/reset", (c) => {
    orchestrator.reset();
    return c.json(orchestrator.getSnapshot());
  });

  app.get("/api/replay/recording", (c) => {
    const recording = orchestrator.getLatestRecording();
    if (!recording) {
      return c.json({ error: "No replay recording available" }, 404);
    }
    return c.json(recording);
  });

  app.get("/api/events", (c) => {
    return streamSSE(c, async (stream) => {
      let closed = false;
      let resolveDone: (() => void) | null = null;
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });

      const unsubscribe = orchestrator.subscribe((evt) => {
        if (closed) return;
        void stream.writeSSE({
          id: evt.id,
          event: evt.type,
          data: JSON.stringify(evt),
        });
      });

      const cleanup = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        resolveDone?.();
      };

      stream.onAbort(cleanup);
      c.req.raw.signal.addEventListener("abort", cleanup, { once: true });

      await stream.writeSSE({
        event: "snapshot",
        data: JSON.stringify(orchestrator.getSnapshot()),
      });

      await done;
    });
  });

  return app;
}
