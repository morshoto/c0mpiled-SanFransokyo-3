import type { RunbookStep } from "../domain/index.js";
import type {
  AdapterDiagnosisOutput,
  AdapterPlanOutput,
  AdapterReviewOutput,
  AdapterTriageOutput,
  DiagnosisContext,
  FactoryAgentAdapter,
  PlanContext,
  ReviewContext,
  TriageContext,
} from "../factory/adapter.js";
import { auditRunbookPolicy } from "../factory/reviewPolicy.js";

function buildCoolingRunbookV1(): RunbookStep[] {
  return [
    {
      step_id: "step_1_isolate",
      assigned_agent: "GRID",
      action_type: "ISOLATE_SUBCIRCUIT",
      target_building: "compute_block_a",
      params: { circuit: "compute_sub_a" },
      depends_on: [],
      safety_preconditions: [],
    },
    {
      step_id: "step_2_dispatch_pump",
      assigned_agent: "CARGO",
      action_type: "DISPATCH_SPARE_PART",
      target_building: "compute_block_a",
      params: { part_type: "cooling_pump", source_building: "warehouse" },
      depends_on: [],
      safety_preconditions: [],
    },
    {
      step_id: "step_3_replace_pump",
      assigned_agent: "THERMAL",
      action_type: "REPLACE_COOLING_PUMP",
      target_building: "compute_block_a",
      params: { pump_slot: "pump_b" },
      depends_on: ["step_1_isolate", "step_2_dispatch_pump"],
      safety_preconditions: [
        {
          type: "POWER_ISOLATED",
          target_building: "compute_block_a",
          expected: true,
        },
        {
          type: "SPARE_PART_DELIVERED",
          target_building: "compute_block_a",
          part_type: "cooling_pump",
        },
      ],
    },
    {
      step_id: "step_4_full_reenergize",
      assigned_agent: "GRID",
      action_type: "FULL_REENERGIZE",
      target_building: "compute_block_a",
      params: { target_pct: 100 },
      depends_on: ["step_3_replace_pump"],
      safety_preconditions: [
        {
          type: "PUMP_STATUS",
          target_building: "compute_block_a",
          expected: "NOMINAL",
        },
      ],
    },
    {
      step_id: "step_5_inspect",
      assigned_agent: "INSPECTOR",
      action_type: "VERIFY_THERMAL_AND_VOLTAGE",
      target_building: "compute_block_a",
      params: {},
      depends_on: ["step_4_full_reenergize"],
      safety_preconditions: [],
    },
  ];
}

function buildCoolingRunbookV2(): RunbookStep[] {
  return [
    {
      step_id: "step_1_isolate",
      assigned_agent: "GRID",
      action_type: "ISOLATE_SUBCIRCUIT",
      target_building: "compute_block_a",
      params: { circuit: "compute_sub_a" },
      depends_on: [],
      safety_preconditions: [],
    },
    {
      step_id: "step_2_dispatch_pump",
      assigned_agent: "CARGO",
      action_type: "DISPATCH_SPARE_PART",
      target_building: "compute_block_a",
      params: { part_type: "cooling_pump", source_building: "warehouse" },
      depends_on: [],
      safety_preconditions: [],
    },
    {
      step_id: "step_3_replace_pump",
      assigned_agent: "THERMAL",
      action_type: "REPLACE_COOLING_PUMP",
      target_building: "compute_block_a",
      params: { pump_slot: "pump_b" },
      depends_on: ["step_1_isolate", "step_2_dispatch_pump"],
      safety_preconditions: [
        {
          type: "POWER_ISOLATED",
          target_building: "compute_block_a",
          expected: true,
        },
        {
          type: "SPARE_PART_DELIVERED",
          target_building: "compute_block_a",
          part_type: "cooling_pump",
        },
      ],
    },
    {
      step_id: "step_4_check_battery",
      assigned_agent: "GRID",
      action_type: "CHECK_BATTERY_RESERVE",
      target_building: "solar_array",
      params: { min_pct: 25 },
      depends_on: ["step_3_replace_pump"],
      safety_preconditions: [
        {
          type: "BATTERY_RESERVE_MIN_PCT",
          min_pct: 25,
        },
      ],
    },
    {
      step_id: "step_5_staged_reenergize",
      assigned_agent: "GRID",
      action_type: "STAGED_REENERGIZE",
      target_building: "compute_block_a",
      params: { stages_pct: [40, 75, 100] },
      depends_on: ["step_4_check_battery"],
      safety_preconditions: [
        {
          type: "PUMP_STATUS",
          target_building: "compute_block_a",
          expected: "NOMINAL",
        },
      ],
    },
    {
      step_id: "step_6_inspect",
      assigned_agent: "INSPECTOR",
      action_type: "VERIFY_THERMAL_AND_VOLTAGE",
      target_building: "compute_block_a",
      params: {},
      depends_on: ["step_5_staged_reenergize"],
      safety_preconditions: [],
    },
  ];
}

export class RulesAgentAdapter implements FactoryAgentAdapter {
  readonly mode = "RULES" as const;

  async triage(ctx: TriageContext): Promise<AdapterTriageOutput> {
    const temp = ctx.world.buildings.compute_block_a.temperatureC;
    return {
      result: {
        urgency: "CRITICAL",
        probable_cause: "COOLING_LOOP",
        field_diagnosis_required: true,
        summary: `Compute Block A over-temperature (${temp}°C) with GPU throttling detected. Immediate field diagnosis required.`,
      },
      thoughts: [
        {
          agent: "PLANNER",
          message: `Triage classified incident as CRITICAL (COOLING_LOOP). Compute Block A at ${temp}°C; dispatching field diagnostics immediately.`,
        },
      ],
    };
  }

  async diagnose(ctx: DiagnosisContext): Promise<AdapterDiagnosisOutput> {
    const temp = ctx.world.buildings.compute_block_a.temperatureC;
    const batteryPct = ctx.world.powerGrid.batteryReservePct;
    return {
      result: {
        thermal_report: `Cooling pump B impeller seized on Compute Block A (${temp}°C). Spare pump replacement required.`,
        grid_report: `Sub-circuit A live at ${ctx.world.buildings.compute_block_a.powerDrawKw} kW; must isolate before mechanical pump swap. Battery reserve at ${batteryPct}%.`,
        failed_component: "cooling_pump_b",
        requires_power_isolation: true,
        measured_temp_c: temp,
        measured_battery_reserve_pct: batteryPct,
      },
      thoughts: [
        {
          agent: "THERMAL",
          message: `On-site telemetry confirmed: Cooling Pump B is seized (${temp}°C). Replacement needed, cannot touch hardware until power is isolated.`,
        },
        {
          agent: "GRID",
          message: `Electrical bus check complete: Sub-circuit A can be safely isolated. Lunar battery reserve currently ${batteryPct}%.`,
        },
      ],
    };
  }

  async planRunbook(ctx: PlanContext): Promise<AdapterPlanOutput> {
    if (ctx.version === 1) {
      return {
        steps: buildCoolingRunbookV1(),
        rationale:
          "Draft v1: isolate sub-circuit and dispatch spare pump in parallel, replace pump, restore full power, and inspect.",
        thoughts: [
          {
            agent: "PLANNER",
            message:
              "Generated Runbook v1 DAG (parallel GRID isolation + CARGO pump delivery -> THERMAL swap -> re-energize -> INSPECTOR verify). Submitting to Twin Sandbox.",
          },
        ],
      };
    }

    return {
      steps: buildCoolingRunbookV2(),
      rationale:
        "Revision v2: addressed Reviewer findings by inserting CHECK_BATTERY_RESERVE and replacing FULL_REENERGIZE with STAGED_REENERGIZE (40% -> 75% -> 100%).",
      thoughts: [
        {
          agent: "PLANNER",
          message: `Revising Runbook to v${ctx.version} based on Reviewer rejection: adding battery reserve verification and staged 40/75/100% power ramp.`,
        },
      ],
    };
  }

  async reviewRunbook(ctx: ReviewContext): Promise<AdapterReviewOutput> {
    const policy = auditRunbookPolicy(ctx.runbook);

    if (!policy.approved) {
      return {
        decision: {
          status: "REJECTED",
          reviewer_comment: `REJECTED Runbook v${ctx.runbook.version}: ${policy.missingChecks.join("; ")}.`,
          missing_checks: policy.missingChecks,
        },
        thoughts: [
          {
            agent: "REVIEWER",
            message: `Audit REJECTED Runbook v${ctx.runbook.version}: Twin Sandbox recorded peak surge ${ctx.sandboxResult.max_power_draw} kW (blackout=${ctx.sandboxResult.other_buildings_blackout}). Returning to PLANNER for staged restart and battery check.`,
          },
        ],
      };
    }

    return {
      decision: {
        status: "APPROVED",
        reviewer_comment: `APPROVED Runbook v${ctx.runbook.version}: Twin Sandbox passed (predicted temp drop ${ctx.sandboxResult.predicted_temp_drop}°C, max draw ${ctx.sandboxResult.max_power_draw} kW, zero blackouts). Signed with content hash.`,
        missing_checks: [],
      },
      thoughts: [
        {
          agent: "REVIEWER",
          message: `Audit APPROVED Runbook v${ctx.runbook.version}: Twin Sandbox verified safe cooldown to ${ctx.sandboxResult.final_temp_c}°C with zero blackouts. Attaching cryptographic approval signature.`,
        },
      ],
    };
  }
}
