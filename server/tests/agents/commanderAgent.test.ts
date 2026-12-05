import { describe, expect, it, vi } from "vitest";
import { CommanderAgent } from "../../src/agents/commanderAgent.js";
import type { FactoryEvent } from "../../src/domain/index.js";
import { OrbitFoundryOrchestrator } from "../../src/orchestrator/index.js";

describe("Phase 3: Commander Chat Agent (RULES & LIVE)", () => {
  it("answers status/power/runbook questions, consults specialists, sets constraints, and toggles approval gate in RULES mode", async () => {
    const events: FactoryEvent[] = [];
    const orchestrator = new OrbitFoundryOrchestrator({
      initialMode: "RULES",
      autoStart: false,
      respectThoughtDelays: false,
    });
    orchestrator.subscribe((evt) => events.push(evt));

    // 1. Ask about power & battery margin
    const powerReply = await orchestrator.chatWithCommander(
      "What is the current power grid headroom and battery reserve?"
    );
    expect(powerReply.sender).toBe("COMMANDER");
    expect(powerReply.message).toMatch(/battery|power|solar/i);
    expect(powerReply.tool_calls.some((t) => t.tool === "inspect_power_grid")).toBe(
      true
    );

    // 2. Add operator constraint via natural language chat
    const constraintReply = await orchestrator.chatWithCommander(
      "Maintain battery reserve at least 45% and require human approval"
    );
    expect(constraintReply.message).toMatch(/45%|constraint|approval/i);
    const snapAfterConstraint = orchestrator.getSnapshot();
    expect(
      snapAfterConstraint.constraints.some(
        (c) => c.type === "MIN_BATTERY_RESERVE_PCT" && c.value === 45
      )
    ).toBe(true);
    expect(
      snapAfterConstraint.constraints.some(
        (c) => c.type === "REQUIRE_HUMAN_APPROVAL" && c.value === true
      )
    ).toBe(true);

    // 3. Trigger incident -> pauses for human approval, then ask why v1 was rejected
    await orchestrator.triggerChaos("cooling_pump_failure");
    expect(orchestrator.getSnapshot().pipelineStage).toBe("WAITING_HUMAN_APPROVAL");

    const whyReply = await orchestrator.chatWithCommander(
      "Ask REVIEWER why v1 was rejected?"
    );
    expect(whyReply.message).toMatch(/v1|reject|staged|battery/i);
    expect(events.some((e) => e.type === "agent.handoff")).toBe(true);
    expect(events.some((e) => e.type === "operator.chat")).toBe(true);
    expect(events.some((e) => e.type === "agent.reply")).toBe(true);
    expect(orchestrator.getChatHistory().length).toBeGreaterThanOrEqual(6);
  });

  it("supports LIVE Commander runner with tools and conversation history", async () => {
    const orchestrator = new OrbitFoundryOrchestrator({
      initialMode: "RULES",
      autoStart: false,
      respectThoughtDelays: false,
    });

    const mockLiveRunner = vi.fn(async (req: { prompt: string; tools?: unknown[] }) => {
      expect(req.tools && req.tools.length).toBeGreaterThanOrEqual(6);
      return {
        reply: `Commander live report for: ${req.prompt.slice(0, 40)}`,
        summary_note: "Live checked",
      };
    });

    const commander = new CommanderAgent({
      apiKey: "test-key",
      liveRunner: mockLiveRunner,
    });

    const reply = await commander.respond({
      mode: "LIVE",
      message: "Check thermal status on compute block A",
      world: orchestrator.getSnapshot().world,
      pipelineStage: orchestrator.getSnapshot().pipelineStage,
      runbooks: orchestrator.getSnapshot().runbooks,
      constraints: orchestrator.getSnapshot().constraints,
      actions: {
        addConstraint: (input) => orchestrator.addConstraint(input),
        setHumanApprovalGate: (enabled, note) =>
          orchestrator.addConstraint({
            type: "REQUIRE_HUMAN_APPROVAL",
            value: enabled,
            note,
          }),
        requestReplan: async () => ({
          triggered: false,
          detail: "No active incident",
        }),
      },
    });

    expect(mockLiveRunner).toHaveBeenCalledTimes(1);
    expect(reply.sender).toBe("COMMANDER");
    expect(reply.message).toContain("Commander live report");
  });
});
