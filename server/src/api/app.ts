import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  ExecutionModeSchema,
  HumanApprovalDecisionSchema,
  MidExecutionFaultTypeSchema,
} from "../domain/index.js";
import { CreateConstraintInputSchema } from "../factory/constraints.js";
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

const ChatRequestSchema = z.object({
  message: z.string().trim().min(1),
});

const ApprovalDecisionRequestSchema = HumanApprovalDecisionSchema.extend({
  updatedConstraints: z.array(CreateConstraintInputSchema).optional(),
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

  app.get("/api/policies/constraints", (c) => {
    return c.json({ constraints: orchestrator.listConstraints() });
  });

  app.post("/api/policies/constraints", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = CreateConstraintInputSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid constraint payload", details: parsed.error.issues },
        400
      );
    }
    const constraint = orchestrator.addConstraint(parsed.data);
    return c.json(
      {
        ok: true,
        constraint,
        constraints: orchestrator.listConstraints(),
      },
      201
    );
  });

  app.delete("/api/policies/constraints/:id", (c) => {
    const id = c.req.param("id");
    const removed = orchestrator.removeConstraint(id);
    if (!removed) {
      return c.json({ error: `Constraint "${id}" not found` }, 404);
    }
    return c.json({
      ok: true,
      deleted: id,
      constraints: orchestrator.listConstraints(),
    });
  });

  app.post("/api/approvals/:runbookId/decision", async (c) => {
    const runbookId = c.req.param("runbookId");
    const body = await c.req.json().catch(() => null);
    const parsed = ApprovalDecisionRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid approval decision payload", details: parsed.error.issues },
        400
      );
    }

    try {
      const result = await orchestrator.submitApprovalDecision(
        runbookId,
        { decision: parsed.data.decision, comment: parsed.data.comment },
        parsed.data.updatedConstraints
      );
      return c.json({
        ok: true,
        decision: parsed.data.decision,
        runbook: result.runbook,
        stage: result.stage,
        snapshot: orchestrator.getSnapshot(),
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to submit approval decision";
      const status = message.toLowerCase().includes("does not match") ? 404 : 409;
      return c.json({ error: message }, status);
    }
  });

  app.get("/api/agent/chat", (c) => {
    return c.json({ history: orchestrator.getChatHistory() });
  });

  app.post("/api/agent/chat", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = ChatRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid chat message payload", details: parsed.error.issues },
        400
      );
    }

    const reply = await orchestrator.chatWithCommander(parsed.data.message);
    const snap = orchestrator.getSnapshot();
    return c.json({
      ok: true,
      reply,
      history: snap.chatHistory,
      constraints: snap.constraints,
      pipelineStage: snap.pipelineStage,
    });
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
