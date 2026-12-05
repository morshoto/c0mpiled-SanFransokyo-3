import { describe, expect, it } from "vitest";
import {
  cloneWorldState,
  createInitialWorldState,
  defaultIncidentRegistry,
  moveRobotToBuilding,
  stepWorld,
  triggerPowerSurgeCheck,
} from "../../src/sim/index.js";

describe("Deterministic Physics & Economics Simulator", () => {
  it("creates nominal initial world state and clones independently", () => {
    const world = createInitialWorldState();
    expect(world.buildings.compute_block_a.coolingPumpStatus).toBe("NOMINAL");
    expect(world.buildings.compute_block_a.gpuAvailable).toBe(
      world.buildings.compute_block_a.gpuTotal
    );
    expect(world.economics.opportunityLossUsd).toBe(0);
    expect(world.buildings.warehouse.inventory.cooling_pump).toBeGreaterThan(0);

    const twin = cloneWorldState(world);
    twin.buildings.compute_block_a.temperatureC = 99;
    twin.robots.THERMAL.position.x = 999;
    expect(world.buildings.compute_block_a.temperatureC).not.toBe(99);
    expect(world.robots.THERMAL.position.x).not.toBe(999);
  });

  it("heats compute_block_a, throttles GPUs, and accrues opportunity loss during cooling pump failure", () => {
    const initial = createInitialWorldState();
    let world = defaultIncidentRegistry.inject(
      initial,
      "cooling_pump_failure"
    ).world;

    const startTemp = world.buildings.compute_block_a.temperatureC;
    for (let i = 0; i < 20; i++) {
      world = stepWorld(world, 1);
    }

    expect(world.buildings.compute_block_a.temperatureC).toBeGreaterThan(
      startTemp + 15
    );
    expect(world.buildings.compute_block_a.gpuAvailable).toBeLessThan(
      world.buildings.compute_block_a.gpuTotal
    );
    expect(world.economics.currentHourlyRevenueUsd).toBeLessThan(
      world.economics.potentialHourlyRevenueUsd
    );
    expect(world.economics.opportunityLossUsd).toBeGreaterThan(0);
    expect(world.economics.history.length).toBeGreaterThanOrEqual(20);
  });

  it("cools gradually after pump repair (not instant) and automatically resumes compute & revenue below safeResumeTempC", () => {
    let world = defaultIncidentRegistry.inject(
      createInitialWorldState(),
      "cooling_pump_failure"
    ).world;

    // Let compute block overheat
    for (let i = 0; i < 25; i++) {
      world = stepWorld(world, 1);
    }
    const hotTemp = world.buildings.compute_block_a.temperatureC;
    expect(hotTemp).toBeGreaterThan(world.buildings.compute_block_a.throttleTempC);

    // Simulate completed repair + staged re-energize + inspector clearance
    world.buildings.compute_block_a.coolingPumpStatus = "NOMINAL";
    world.buildings.radiator_bank.activeLoops = 2;
    world.buildings.compute_block_a.powerIsolated = false;
    world.buildings.compute_block_a.stagedPowerLimitPct = 100;
    world.buildings.compute_block_a.inspectorCleared = true;

    // 1 tick after repair: should still be hot (gradual cooling, NOT instant!)
    const afterOneTick = stepWorld(world, 1);
    expect(afterOneTick.buildings.compute_block_a.temperatureC).toBeLessThan(hotTemp);
    expect(afterOneTick.buildings.compute_block_a.temperatureC).toBeGreaterThan(
      afterOneTick.buildings.compute_block_a.safeResumeTempC
    );

    // Advance enough ticks for physical cooling below safeResumeTempC
    let cooled = afterOneTick;
    for (let i = 0; i < 40; i++) {
      cooled = stepWorld(cooled, 1);
    }
    expect(cooled.buildings.compute_block_a.temperatureC).toBeLessThanOrEqual(
      cooled.buildings.compute_block_a.safeResumeTempC
    );
    expect(cooled.buildings.compute_block_a.gpuAvailable).toBe(
      cooled.buildings.compute_block_a.gpuTotal
    );
    expect(cooled.economics.currentHourlyRevenueUsd).toBeCloseTo(
      cooled.economics.potentialHourlyRevenueUsd,
      1
    );
  });

  it("detects inrush power overload / other-building blackout on un-staged FULL_REENERGIZE vs safe STAGED_REENERGIZE", () => {
    let world = createInitialWorldState();
    world.buildings.compute_block_a.powerIsolated = true;
    world.buildings.compute_block_a.stagedPowerLimitPct = 0;

    // Un-staged immediate 100% re-energize causes an inrush surge exceeding solar + safe breaker limit
    const surgeResult = triggerPowerSurgeCheck(world, {
      staged: false,
      targetPct: 100,
    });
    expect(surgeResult.inrushSurgeKw).toBeGreaterThan(
      world.powerGrid.solarOutputKw
    );
    expect(surgeResult.causedBlackout).toBe(true);

    // Staged re-energize (e.g., 40% -> 75% -> 100%) stays within safe power envelope
    const safeResult = triggerPowerSurgeCheck(world, {
      staged: true,
      targetPct: 40,
    });
    expect(safeResult.causedBlackout).toBe(false);
  });

  it("moves robots deterministically toward target building over ticks", () => {
    let world = createInitialWorldState();
    world = moveRobotToBuilding(world, "CARGO", "compute_block_a");
    expect(world.robots.CARGO.status).toBe("MOVING");

    const startX = world.robots.CARGO.position.x;
    const targetX = world.buildings.compute_block_a.position.x;
    expect(startX).not.toBe(targetX);

    for (let i = 0; i < 20; i++) {
      world = stepWorld(world, 1);
    }
    expect(world.robots.CARGO.position.x).toBeCloseTo(targetX, 2);
    expect(world.robots.CARGO.position.z).toBeCloseTo(
      world.buildings.compute_block_a.position.z,
      2
    );
  });
});
