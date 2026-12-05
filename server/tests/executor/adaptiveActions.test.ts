import { describe, expect, it } from "vitest";
import { createRunbook, type Runbook } from "../../src/domain/index.js";
import { RunbookExecutor } from "../../src/executor/index.js";
import {
  createInitialWorldState,
  defaultIncidentRegistry,
  injectMidExecutionFault,
  stepWorld,
} from "../../src/sim/index.js";

function approveForTest(runbook: Runbook): Runbook {
  return {
    ...runbook,
    review_status: {
      status: "APPROVED",
      reviewer_comment: "Test approved",
      missing_checks: [],
      approved_hash: runbook.content_hash,
      reviewed_at: new Date().toISOString(),
    },
  };
}

describe("Phase 2: Mid-Execution Faults & Adaptive Runbook Actions", () => {
  it("injects battery_sag, solar_flare, and warehouse_stockout faults deterministically", () => {
    const base = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    ).world;

    const sag = injectMidExecutionFault(base, "battery_sag");
    expect(sag.world.powerGrid.batteryReservePct).toBeLessThanOrEqual(20);
    expect(sag.fault.fault_type).toBe("battery_sag");

    const flare = injectMidExecutionFault(base, "solar_flare");
    expect(flare.world.buildings.solar_array.efficiency).toBeLessThanOrEqual(0.6);
    expect(flare.world.powerGrid.solarOutputKw).toBeLessThan(800);

    const stockout = injectMidExecutionFault(base, "warehouse_stockout");
    expect(stockout.world.buildings.warehouse.inventory.cooling_pump).toBe(0);
    expect(stockout.world.buildings.compute_block_a.sparePumpDelivered).toBe(false);
  });

  it("executes SHED_NON_CRITICAL_LOAD, RECHARGE_BATTERY_BUFFER, and REROUTE_SPARE_PART and tracks execution progress", () => {
    let world = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    ).world;
    world = injectMidExecutionFault(world, "battery_sag").world;
    world = injectMidExecutionFault(world, "solar_flare").world;
    world = injectMidExecutionFault(world, "warehouse_stockout").world;

    const runbook = approveForTest(
      createRunbook({
        runbook_id: "rb-adaptive-actions",
        incident_id: "inc-test",
        version: 1,
        steps: [
          {
            step_id: "s1_shed",
            assigned_agent: "GRID",
            action_type: "SHED_NON_CRITICAL_LOAD",
            target_building: "solar_array",
            params: { target_base_kw: 100 },
            depends_on: [],
            safety_preconditions: [],
          },
          {
            step_id: "s2_reroute",
            assigned_agent: "CARGO",
            action_type: "REROUTE_SPARE_PART",
            target_building: "compute_block_a",
            params: { part_type: "cooling_pump", source_building: "radiator_bank" },
            depends_on: [],
            safety_preconditions: [],
          },
          {
            step_id: "s3_recharge",
            assigned_agent: "GRID",
            action_type: "RECHARGE_BATTERY_BUFFER",
            target_building: "solar_array",
            params: { target_pct: 42 },
            depends_on: ["s1_shed"],
            safety_preconditions: [],
          },
        ],
      })
    );

    const executor = new RunbookExecutor(runbook);
    for (let i = 0; i < 60 && !executor.isDone(); i++) {
      world = executor.tick(world);
      world = stepWorld(world, 1);
    }

    expect(executor.isSucceeded()).toBe(true);
    expect(world.powerGrid.baseFacilityDemandKw).toBeLessThanOrEqual(100);
    expect(world.powerGrid.batteryReservePct).toBeGreaterThanOrEqual(38);
    expect(world.buildings.compute_block_a.sparePumpDelivered).toBe(true);

    const progress = executor.getExecutionProgress();
    expect(progress.runbook_id).toBe("rb-adaptive-actions");
    expect(progress.completed_step_ids).toEqual(
      expect.arrayContaining(["s1_shed", "s2_reroute", "s3_recharge"])
    );
    expect(progress.failed_step_id).toBeNull();
    expect(progress.safety_violations).toEqual([]);
  });
});
