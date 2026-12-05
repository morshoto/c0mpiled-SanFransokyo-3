import { describe, expect, it, vi } from "vitest";
import type {
  FactoryEvent,
  MidExecutionFaultType,
  RunbookStep,
} from "../../src/domain/index.js";
import { SoftwareFactoryPipeline } from "../../src/factory/index.js";
import {
  LiveAgentAdapter,
  RulesAgentAdapter,
  type LiveStructuredRunner,
} from "../../src/modes/index.js";
import {
  createInitialWorldState,
  defaultIncidentRegistry,
  injectMidExecutionFault,
  stepWorld,
} from "../../src/sim/index.js";

describe("Phase 2: Mid-Execution Anomaly Detection & Adaptive Replanning", () => {
  it.each<MidExecutionFaultType>([
    "battery_sag",
    "solar_flare",
    "warehouse_stockout",
  ])(
    "recovers automatically to RESOLVED after mid-execution %s fault in RULES mode",
    async (faultType) => {
      const events: FactoryEvent[] = [];
      const pipeline = new SoftwareFactoryPipeline({
        adapter: new RulesAgentAdapter(),
        maxRevisions: 4,
        maxAdaptiveReplans: 2,
        onEvent: (evt) => events.push(evt),
      });

      const { world: faulted } = defaultIncidentRegistry.inject(
        createInitialWorldState(),
        "cooling_pump_failure"
      );

      let world = faulted;
      for (let i = 0; i < 10; i++) {
        world = stepWorld(world, 1);
      }

      const initial = await pipeline.processIncident(world);
      world = initial.world;
      expect(pipeline.getStage()).toBe("EXECUTING");

      // Advance a few execution ticks before injecting secondary fault
      for (let i = 0; i < 4; i++) {
        world = pipeline.tickExecution(world);
        world = stepWorld(world, 1);
      }

      const injected = injectMidExecutionFault(world, faultType);
      world = injected.world;

      const replanResult = await pipeline.triggerAdaptiveReplan(
        world,
        injected.fault.summary
      );
      world = replanResult.world;

      expect(replanResult.approvedRunbook.version).toBeGreaterThan(
        initial.approvedRunbook.version
      );
      expect(replanResult.approvedRunbook.review_status.status).toBe("APPROVED");
      expect(pipeline.getStage()).toBe("EXECUTING");

      // Finish execution and cooling cooldown
      for (let i = 0; i < 160 && pipeline.getStage() !== "RESOLVED"; i++) {
        world = pipeline.tickExecution(world);
        world = stepWorld(world, 1);
        world = pipeline.evaluatePostStep(world);
      }

      expect(pipeline.getStage()).toBe("RESOLVED");
      expect(world.buildings.compute_block_a.coolingPumpStatus).toBe("NOMINAL");
      expect(world.buildings.compute_block_a.inspectorCleared).toBe(true);
      expect(world.powerGrid.blackoutBuildings).toEqual([]);

      const eventTypes = events.map((e) => e.type);
      expect(eventTypes).toContain("execution.anomaly_detected");
      expect(eventTypes).toContain("execution.replan_started");
      expect(eventTypes).toContain("execution.replan_applied");
    }
  );

  it("enforces maxAdaptiveReplans limit to prevent infinite replan loops", async () => {
    const pipeline = new SoftwareFactoryPipeline({
      adapter: new RulesAgentAdapter(),
      maxAdaptiveReplans: 1,
    });

    const { world: faulted } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );
    const initial = await pipeline.processIncident(faulted);
    let world = injectMidExecutionFault(initial.world, "battery_sag").world;

    const first = await pipeline.triggerAdaptiveReplan(world, "Battery sag #1");
    world = injectMidExecutionFault(first.world, "battery_sag").world;

    await expect(
      pipeline.triggerAdaptiveReplan(world, "Battery sag #2")
    ).rejects.toThrow(/max adaptive replans/i);
  });

  it("supports adaptive replanning via LiveAgentAdapter with tools", async () => {
    const recoverySteps: RunbookStep[] = [
      {
        step_id: "r1_iso",
        assigned_agent: "GRID",
        action_type: "ISOLATE_SUBCIRCUIT",
        target_building: "compute_block_a",
        params: { circuit: "compute_sub_a" },
        depends_on: [],
        safety_preconditions: [],
      },
      {
        step_id: "r2_part",
        assigned_agent: "CARGO",
        action_type: "DISPATCH_SPARE_PART",
        target_building: "compute_block_a",
        params: { part_type: "cooling_pump", source_building: "warehouse" },
        depends_on: [],
        safety_preconditions: [],
      },
      {
        step_id: "r3_swap",
        assigned_agent: "THERMAL",
        action_type: "REPLACE_COOLING_PUMP",
        target_building: "compute_block_a",
        params: { pump_slot: "pump_b" },
        depends_on: ["r1_iso", "r2_part"],
        safety_preconditions: [
          { type: "POWER_ISOLATED", target_building: "compute_block_a", expected: true },
          {
            type: "SPARE_PART_DELIVERED",
            target_building: "compute_block_a",
            part_type: "cooling_pump",
          },
        ],
      },
      {
        step_id: "r4_recharge",
        assigned_agent: "GRID",
        action_type: "RECHARGE_BATTERY_BUFFER",
        target_building: "solar_array",
        params: { target_pct: 40 },
        depends_on: ["r3_swap"],
        safety_preconditions: [],
      },
      {
        step_id: "r5_check",
        assigned_agent: "GRID",
        action_type: "CHECK_BATTERY_RESERVE",
        target_building: "solar_array",
        params: { min_pct: 25 },
        depends_on: ["r4_recharge"],
        safety_preconditions: [{ type: "BATTERY_RESERVE_MIN_PCT", min_pct: 25 }],
      },
      {
        step_id: "r6_staged",
        assigned_agent: "GRID",
        action_type: "STAGED_REENERGIZE",
        target_building: "compute_block_a",
        params: { stages_pct: [40, 75, 100] },
        depends_on: ["r5_check"],
        safety_preconditions: [
          { type: "PUMP_STATUS", target_building: "compute_block_a", expected: "NOMINAL" },
        ],
      },
      {
        step_id: "r7_verify",
        assigned_agent: "INSPECTOR",
        action_type: "VERIFY_THERMAL_AND_VOLTAGE",
        target_building: "compute_block_a",
        params: {},
        depends_on: ["r6_staged"],
        safety_preconditions: [],
      },
    ];

    const plannerPrompts: string[] = [];
    const mockRunner: LiveStructuredRunner = vi.fn(async (req) => {
      if (req.agentName === "ORBIT_PLANNER") {
        plannerPrompts.push(req.prompt);
        return {
          rationale: "Adaptive recovery plan including RECHARGE_BATTERY_BUFFER.",
          thought: "Replanning around battery sag with recharge step.",
          steps: recoverySteps,
        };
      }
      if (req.agentName === "ORBIT_REVIEWER") {
        return {
          status: "APPROVED",
          reviewer_comment: "Approved adaptive recovery plan.",
          missing_checks: [],
          thought: "Verified recovery sandbox.",
        };
      }
      if (req.agentName === "ORBIT_TRIAGE") {
        return {
          urgency: "CRITICAL",
          probable_cause: "COOLING_LOOP",
          field_diagnosis_required: true,
          summary: "Pump failure",
          handoff_roles: ["THERMAL", "GRID", "CARGO"],
          thought: "Triaged",
        };
      }
      if (req.agentName === "THERMAL_FIELD") {
        return {
          thermal_report: "Pump seized",
          failed_component: "cooling_pump_b",
          thought: "Thermal checked",
        };
      }
      if (req.agentName === "GRID_FIELD") {
        return {
          grid_report: "Isolated ok",
          requires_power_isolation: true,
          thought: "Grid checked",
        };
      }
      if (req.agentName === "CARGO_FIELD") {
        return {
          cargo_report: "Stock ok",
          spare_available: true,
          thought: "Cargo checked",
        };
      }
      if (req.agentName === "INSPECTOR_FIELD") {
        return {
          inspector_criteria: "Zero blackouts",
          thought: "Inspector ready",
        };
      }
      throw new Error(`Unexpected agent ${req.agentName}`);
    });

    const adapter = new LiveAgentAdapter({
      apiKey: "test-key",
      runner: mockRunner,
    });
    const pipeline = new SoftwareFactoryPipeline({ adapter });
    const { world: faulted } = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    );

    const initial = await pipeline.processIncident(faulted);
    const sagged = injectMidExecutionFault(initial.world, "battery_sag");
    const replan = await pipeline.triggerAdaptiveReplan(
      sagged.world,
      sagged.fault.summary
    );

    expect(replan.approvedRunbook.version).toBe(2);
    expect(plannerPrompts.length).toBeGreaterThanOrEqual(2);
    expect(plannerPrompts[1]).toContain("anomaly_reason");
  });
});
