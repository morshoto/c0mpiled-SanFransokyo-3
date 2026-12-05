import { describe, expect, it } from "vitest";
import { ALL_ROBOTS, DEFAULT_SEED, ROBOTS, TICK_SECONDS } from "../../contracts/src/index";
import type { EngineCommand, RecoveryPlan, RecoveryStep, RobotRole, WorldEvent } from "../../contracts/src/index";
import {
  BATTERY_MAX_JOULES, HABITAT_WATTS, HOURLY_PRICE_USD, PART_PRICE_USD, PUMP_ID, SWITCHBOARD_ID, THERMAL_SHUTDOWN_K, WAREHOUSE_ID,
  acceptCommand, advanceWorld, createWorld, perturbWorld, registerPlan, revokePlan, snapshot,
} from "./index";
import type { WorldState } from "./index";
import { BATTERIES, BATTERY_CHARGE_EFFICIENCY, BATTERY_DISCHARGE_EFFICIENCY, MAINS_LIMIT_WATTS } from "./scenario";
import { stepPhysics } from "./physics";
import { canHop, cellKey, distance, findPath } from "./roads";
import { facility } from "./state";

const approvedHash = "a".repeat(64);

function diagnostic(world: WorldState, role: RobotRole = "INSPECTOR"): EngineCommand {
  return { commandId: "diagnose", simulationId: world.simulationId, role, op: "inspect", targetId: PUMP_ID, authorization: { kind: "diagnostic" } };
}

function diagnosedWorld(roleStations?: true): WorldState {
  const world = createWorld(DEFAULT_SEED, "simulation-tests", roleStations);
  advanceWorld(world, world.hazards.ticks[0]);
  expect(world.incident?.status).toBe("detected");
  expect(acceptCommand(world, diagnostic(world)).accepted).toBe(true);
  for (let attempt = 0; attempt < 200 && world.incident?.status !== "diagnosed"; attempt++) advanceWorld(world);
  expect(world.incident?.status).toBe("diagnosed");
  return world;
}

function program(world: WorldState): RecoveryPlan {
  const incident = world.incident!;
  const step = (op: RecoveryStep["op"], role: RobotRole, dependsOn: string[], targetId: string = PUMP_ID): RecoveryStep => ({
    id: op, op, role, targetId, dependsOn, params: {}, preconditions: [], onFailure: "stop_and_replan",
  });
  return {
    schemaVersion: 1, simulationId: world.simulationId, incidentId: incident.id, version: 1, basedOnTick: world.tick,
    resourceVersions: { ...world.resourceVersions },
    goal: { contractIds: [...incident.contractIds], baselineDemand: incident.baselineDemand, serviceFraction: 0.90, stableForSeconds: 5 },
    limits: { maxPartsCostUsd: PART_PRICE_USD, expiresAtSimTime: 180 },
    steps: [
      step("isolate", "GRID", []),
      step("reroute", "GRID", ["isolate"], SWITCHBOARD_ID),
      step("pickup", "CARGO", [], WAREHOUSE_ID),
      step("deliver", "CARGO", ["pickup", "isolate"]),
      step("repair", "THERMAL", ["reroute", "deliver"]),
      step("test_power", "GRID", ["repair"]),
      step("inspect", "INSPECTOR", ["test_power"]),
      step("resume_service", "GRID", ["inspect"]),
    ],
  };
}

function order(world: WorldState, { id, role, op, targetId }: RecoveryStep, planHash = approvedHash): EngineCommand {
  return { role, op, targetId, commandId: `plan-${id}`,
    simulationId: world.simulationId, authorization: { kind: "approved", planHash, stepId: id } };
}

function execute(world: WorldState, plan: RecoveryPlan, stop?: (world: WorldState) => boolean) {
  const submitted = new Set<string>();
  const completed = new Set<string>();
  const timeline: { tick: number; command: EngineCommand }[] = [];
  const events: WorldEvent[] = [];
  const temperatures: number[] = [];
  for (let attempt = 0; attempt < 900 && world.incident?.status !== "recovered" && !stop?.(world); attempt++) {
    for (const step of plan.steps) {
      if (submitted.has(step.id) || !step.dependsOn.every((dependency) => completed.has(dependency))) continue;
      const command = order(world, step);
      expect(acceptCommand(world, command), step.id).toEqual({ accepted: true, commandId: command.commandId });
      timeline.push({ tick: world.tick, command });
      submitted.add(step.id);
    }
    for (const event of advanceWorld(world)) {
      expect(event.type, event.message).not.toBe("command.failed");
      if (event.type === "command.completed") completed.add(event.commandId!.slice(5));
      events.push(event);
    }
    const occupied = ROBOTS.flatMap((role) => {
      const rover = world.rovers[role];
      return [cellKey(rover.cell), ...(rover.nextCell ? [cellKey(rover.nextCell)] : [])];
    });
    expect(new Set(occupied).size).toBe(occupied.length);
    expect(world.metrics.protectedLoad).toBe(true);
    expect(world.parts.length).toBe(2);
    temperatures.push(world.thermal[0].computeKelvin);
  }
  return { timeline, events, temperatures };
}

describe("fixed-step lunar physics", () => {
  it("replays independent seeded demand and hazards across JSON checkpoints", () => {
    const live = createWorld(DEFAULT_SEED, "fixed-world");
    const initial = snapshot(live);
    expect(initial.facilities).toHaveLength(15);
    expect(initial.gridSize).toBe(32);
    expect(initial.cellMeters).toBe(8);
    expect(initial.metrics.served).toBe(301);
    expect(initial.metrics.revenue).toBe(0);
    expect(initial.contracts?.filter(({ active }) => active)).toHaveLength(7);
    expect(initial.contracts?.[0]).toMatchObject({
      id: "contract-1",
      mission: "Shackleton Ice-Mining Fleet",
      category: "robotics",
    });
    expect(createWorld(DEFAULT_SEED + 1, "fixed-world").hazards.ticks).not.toEqual(live.hazards.ticks);
    advanceWorld(live, 50);
    const clone: WorldState = JSON.parse(JSON.stringify(live));
    const events = advanceWorld(live, 100);
    expect(advanceWorld(clone, 100)).toEqual(events);
    expect(clone).toEqual(live);
    expect(events.find(({ type }) => type === "incident")).toMatchObject({ tick: 75, targetId: PUMP_ID });
    expect(snapshot(live).incident?.contractIds).toHaveLength(7);
  });

  it("warms, throttles and shuts down the damaged loop while protecting habitat and accounting for unmet service", () => {
    const world = createWorld(DEFAULT_SEED, "protection-only");
    const originalKelvin = world.metrics.maxKelvin;
    const events = advanceWorld(world, 900);
    expect(events.filter(({ type }) => type === "protection").map(({ message }) => message)).toEqual([
      expect.stringMatching(/warning/), expect.stringMatching(/throttled/), expect.stringMatching(/shutdown/),
    ]);
    expect(world.thermal[0].computeKelvin).toBeGreaterThan(originalKelvin);
    expect(world.thermal[0].computeKelvin).toBeLessThan(THERMAL_SHUTDOWN_K);
    expect(world.metrics.served).toBe(120);
    expect(world.metrics.protectedLoad).toBe(true);
    const { billableHours, cash, demand, operatingCost, outageSeconds, partsCost, revenue, serviceCredits, unservedHours } = world.metrics;
    expect([billableHours, cash, operatingCost, outageSeconds, partsCost, revenue, serviceCredits, unservedHours].every((value) => value >= 0)).toBe(true);
    expect(unservedHours).toBeGreaterThan(0);
    expect(outageSeconds).toBeGreaterThan(100);
    expect(billableHours + unservedHours).toBeCloseTo(demand * 180 / 3_600, 9);
    expect(revenue).toBeCloseTo(billableHours * HOURLY_PRICE_USD, 9);
    expect(cash).toBeCloseTo(revenue - operatingCost - partsCost - serviceCredits, 9);
  });

  it("balances power and energy, suppresses excess solar, and does not power disconnected loads", () => {
    const world = createWorld(DEFAULT_SEED, "power-meters");
    world.batteries.main = BATTERIES.main.capacityJoules - 100;
    world.batteries.habitat = BATTERIES.habitat.capacityJoules - 100;
    advanceWorld(world);
    expect(world.metrics.batteryJoules).toBe(BATTERY_MAX_JOULES);
    expect(world.electrical.solarWatts).toBeLessThan(world.electrical.potentialSolarWatts);
    expect(facility(world, SWITCHBOARD_ID).watts).toBeLessThanOrEqual(MAINS_LIMIT_WATTS);

    const priorEnergy = world.metrics.batteryJoules;
    world.sunVisibilityInput = 0;
    world.disconnectedLinks.push("power/switchboard-1/compute-1");
    advanceWorld(world, 1);
    const power = world.electrical;
    expect(world.metrics.solarWatts).toBe(0);
    expect(facility(world, "compute-1").watts).toBe(0);
    const summedStorageDelta = TICK_SECONDS * (
      (power.mainChargeWatts + power.reserveChargeWatts) * BATTERY_CHARGE_EFFICIENCY
      - (power.mainDischargeWatts + power.reserveDischargeWatts) / BATTERY_DISCHARGE_EFFICIENCY
    );
    expect(world.metrics.batteryJoules - priorEnergy).toBeCloseTo(summedStorageDelta, 7);
    expect(power.solarWatts + power.mainDischargeWatts).toBeCloseTo(power.mainDeliveredWatts + power.mainChargeWatts + power.reserveChargeWatts, 8);

    world.batteries.main = 0;
    advanceWorld(world);
    expect(world.metrics.served).toBe(0);
    expect(world.electrical.protectedWatts).toBe(HABITAT_WATTS);
    expect(world.metrics.protectedLoad).toBe(true);
    world.batteries.habitat = 1;
    advanceWorld(world);
    expect(world.metrics.batteryJoules).toBe(0);
    expect(world.metrics.protectedLoad).toBe(false);
  });

  it("falls back to mains before an exhausted reserve can interrupt a protected load", () => {
    const world = createWorld(DEFAULT_SEED, "protected-load-transfer");
    world.pump.rerouted = true;
    advanceWorld(world);
    expect(world.electrical.reserveDischargeWatts).toBe(HABITAT_WATTS);
    world.batteries.habitat = 1;
    advanceWorld(world, 2);
    expect(world.metrics.protectedLoad).toBe(true);
    expect(world.electrical.reserveDischargeWatts).toBe(0);
    expect(world.electrical.reserveChargeWatts).toBe(0);
    expect(facility(world, "habitat-1").status).toBe("protected");
    expect(world.pump.rerouted).toBe(true);
  });

  it("converges when the explicit thermal substep is halved", () => {
    const broad = createWorld(DEFAULT_SEED, "thermal-convergence");
    advanceWorld(broad, broad.hazards.ticks[0] + 1);
    const actual = structuredClone(broad);
    const refined = structuredClone(broad);
    for (let step = 0; step < 24; step++) {
      for (const [world, substeps] of [[broad, 1], [actual, 2], [refined, 4]] as const) {
        world.tick += 1;
        stepPhysics(world, [], true, substeps);
      }
    }
    const error = Math.abs(actual.thermal[0].computeKelvin - refined.thermal[0].computeKelvin);
    expect(error).toBeLessThan(0.05);
    expect(error).toBeLessThan(Math.abs(broad.thermal[0].computeKelvin - refined.thermal[0].computeKelvin));
  });
});

describe("local command execution", () => {
  it("rejects unregistered, stale, unauthenticated, early, or unreachable assignments", () => {
    const world = diagnosedWorld();
    const plan = program(world);
    const repair = plan.steps.find(({ op }) => op === "repair")!;
    const command = order(world, repair);
    expect(acceptCommand(world, command).reason).toMatch(/absent/);
    expect(acceptCommand(world, { ...command, simulationId: "prior-world" }).reason).toMatch(/different/);
    expect(acceptCommand(world, { ...command, commandId: "diagnostic-repair", authorization: { kind: "diagnostic" } }).reason).toMatch(/approved/);
    const stale = structuredClone(plan);
    stale.resourceVersions[PUMP_ID]--;
    expect(registerPlan(world, approvedHash, stale).reason).toMatch(/stale/);

    expect(registerPlan(world, approvedHash, plan).accepted).toBe(true);
    expect(acceptCommand(world, { ...command, commandId: "test-dependency" }).reason).toMatch(/dependency/);
    const isolation = order(world, plan.steps[0]);
    expect(acceptCommand(world, { ...isolation, commandId: "forged-hash", authorization: { kind: "approved", stepId: "isolate", planHash: "b".repeat(64) } }).reason).toMatch(/absent/);
    const receipt = acceptCommand(world, isolation);
    expect(receipt.accepted).toBe(true);
    expect(acceptCommand(world, isolation)).toEqual(receipt);
    expect(acceptCommand(world, { ...isolation, targetId: WAREHOUSE_ID }).reason).toMatch(/another request/);

    world.closedRoads = world.roads.filter((road) => distance(road, facility(world, WAREHOUSE_ID)) === 1);
    const pickup = order(world, plan.steps.find(({ op }) => op === "pickup")!);
    expect(acceptCommand(world, pickup).reason).toMatch(/No passable road/);
  });

  it("runs the approved workflow with four rovers and replays the resulting costs and service", () => {
    const world = diagnosedWorld();
    const plan = program(world);
    expect(registerPlan(world, approvedHash, plan).accepted).toBe(true);
    const checkpoint = structuredClone(world);
    const result = execute(world, plan);
    expect(world.incident?.status).toBe("recovered");
    expect(new Set(result.events.filter(({ type }) => type === "command.completed").map(({ role }) => role)).size).toBe(4);
    expect(result.events.find(({ type }) => type === "recovered")?.tick).toBe(world.tick);
    expect(world.parts.map(({ location }) => location)).toEqual(["installed", "warehouse"]);
    expect(world.metrics.partsCost).toBe(PART_PRICE_USD);
    expect(world.metrics.served).toBe(301);
    const thermalAtRepair = result.events.find(({ commandId }) => commandId === "plan-repair")!.tick - checkpoint.tick - 1;
    expect(Math.abs(result.temperatures[thermalAtRepair] - result.temperatures[thermalAtRepair - 1])).toBeLessThan(0.1);
    expect(world.thermal[0].computeKelvin).toBeLessThan(result.temperatures[thermalAtRepair]);

    const replayEvents: WorldEvent[] = [];
    for (const { tick, command } of result.timeline) {
      replayEvents.push(...advanceWorld(checkpoint, tick - checkpoint.tick));
      expect(acceptCommand(checkpoint, command).accepted).toBe(true);
    }
    replayEvents.push(...advanceWorld(checkpoint, world.tick - checkpoint.tick));
    expect(replayEvents).toEqual(result.events);
    expect(snapshot(checkpoint)).toEqual(snapshot(world));
  });

  it("runs the complete recovery from role stations and drives each rover back to its bay", () => {
    const initial = snapshot(createWorld(DEFAULT_SEED, "station-layout", true));
    expect(new Set(initial.rovers.map(({ x, z }) => cellKey({ x, z }))).size).toBe(ALL_ROBOTS.length);
    expect(initial.rovers.every(({ x, z, station }) => x === station?.x && z === station.z)).toBe(true);
    expect(snapshot(createWorld(DEFAULT_SEED, "legacy-layout")).rovers.every(({ station }) => !station)).toBe(true);

    const world = diagnosedWorld(true);
    const plan = program(world);
    expect(registerPlan(world, approvedHash, plan).accepted).toBe(true);
    const run = execute(world, plan);
    expect(world.incident?.status).toBe("recovered");
    expect(new Set(run.events.filter(({ type }) => type === "command.completed").map(({ role }) => role)).size).toBe(4);
    advanceWorld(world, 200);
    const parked = snapshot(world).rovers;
    expect(parked.every(({ x, z, state, station }) => state === "at station" && x === station?.x && z === station.z)).toBe(true);
  });

  it("dispatches support rovers independently on roads and across regolith", () => {
    const world = createWorld(DEFAULT_SEED, "support-fleet", true);
    const roadMove = acceptCommand(world, {
      commandId: "move-grid-2", simulationId: world.simulationId, role: "GRID", roverId: "GRID-2",
      op: "move", targetId: "solar-1", authorization: { kind: "diagnostic" },
    });
    const hopMove = acceptCommand(world, {
      commandId: "move-inspector-2", simulationId: world.simulationId, role: "INSPECTOR", roverId: "INSPECTOR-2",
      op: "move", targetId: "compute-1", authorization: { kind: "diagnostic" },
    });
    expect(roadMove.accepted).toBe(true);
    expect(hopMove.accepted).toBe(true);
    const completed = new Set<string>();
    for (let i = 0; i < 200 && completed.size < 2; i++) {
      for (const event of advanceWorld(world)) {
        if (event.type === "command.completed" && event.roverId) completed.add(event.roverId);
      }
    }
    expect(completed).toEqual(new Set(["GRID-2", "INSPECTOR-2"]));
  });

  it("does not apply a remote assignment or commit a repair revoked while the rover works locally", () => {
    const world = diagnosedWorld();
    const plan = program(world);
    expect(registerPlan(world, approvedHash, plan).accepted).toBe(true);
    execute(world, plan, (state) => state.rovers.THERMAL.task?.phase === "travel");
    const mechanic = world.rovers.THERMAL;
    expect(mechanic.task?.command.op).toBe("repair");
    expect(distance(mechanic.cell, facility(world, PUMP_ID))).toBeGreaterThan(1);
    expect(facility(world, PUMP_ID).health).toBeLessThan(1);
    expect(world.parts.some(({ location }) => location === "field")).toBe(true);

    for (let attempt = 0; attempt < 100 && mechanic.task?.phase === "travel"; attempt++) advanceWorld(world);
    expect(mechanic.task?.phase).toBe("work");
    expect(distance(mechanic.cell, facility(world, PUMP_ID))).toBe(1);
    revokePlan(world, approvedHash);
    const events = advanceWorld(world, 50);
    expect(events).toContainEqual(expect.objectContaining({ type: "command.failed", commandId: "plan-repair" }));
    expect(facility(world, PUMP_ID).health).toBeLessThan(1);
    expect(world.metrics.partsCost).toBe(0);
    expect(world.parts.some(({ location }) => location === "field")).toBe(true);
    expect(world.pump.phase).toBe("isolated");
  });

  it("requires isolation, physically delivered parts and the approved financial limit", () => {
    const world = diagnosedWorld();
    const plan = program(world);
    const repair = { ...plan.steps.find(({ op }) => op === "repair")!, dependsOn: [] };
    const narrowPlan = { ...plan, limits: { ...plan.limits, maxPartsCostUsd: 0 }, steps: [repair] };
    expect(registerPlan(world, approvedHash, narrowPlan).accepted).toBe(true);
    const command = order(world, repair);
    expect(acceptCommand(world, command).reason).toMatch(/isolation/);

    world.pump.phase = "isolated";
    world.pump.rerouted = true;
    advanceWorld(world);
    expect(acceptCommand(world, { ...command, commandId: "missing-module" }).reason).toMatch(/worksite/);
    world.parts[0].location = "field";
    expect(acceptCommand(world, { ...command, commandId: "underfunded" }).reason).toMatch(/parts cost/);
    expect(world.metrics.partsCost).toBe(0);
    expect(world.parts[0].location).toBe("field");
  });

  it("rechecks the route and never double-charges an alternative run with late parts or a road closure", () => {
    for (const variant of ["late_part", "closed_road"] as const) {
      const world = diagnosedWorld();
      const plan = program(world);
      expect(registerPlan(world, approvedHash, plan).accepted).toBe(true);
      perturbWorld(world, variant);
      const result = execute(world, plan);
      expect(world.incident?.status, variant).toBe("recovered");
      expect(world.metrics.partsCost).toBe(PART_PRICE_USD);
      expect(acceptCommand(world, result.timeline.find(({ command }) => command.op === "repair")!.command).accepted).toBe(true);
      expect(world.metrics.partsCost).toBe(PART_PRICE_USD);
    }
  });
});

describe("hopper rovers", () => {
  it("lets only the Inspector hop off-road, around facilities and over closed roads", () => {
    const world = createWorld(DEFAULT_SEED, "hopper-test", true);
    expect(ROBOTS.filter(canHop)).toEqual(["INSPECTOR"]);
    const inspector = world.rovers.INSPECTOR;
    const pump = facility(world, PUMP_ID);
    const driven = findPath(world, inspector.cell, pump, new Set())!;
    const hopped = findPath(world, inspector.cell, pump, new Set(), false, true)!;
    expect(hopped.length).toBeLessThanOrEqual(driven.length);
    const facilities = new Set(world.facilities.map(cellKey));
    expect(hopped.some((cell) => facilities.has(cellKey(cell)))).toBe(false);
    world.closedRoads = world.roads.filter((cell) => cellKey(cell) !== cellKey(inspector.cell));
    expect(findPath(world, inspector.cell, pump, new Set())).toBeNull();
    expect(findPath(world, inspector.cell, pump, new Set(), false, true)?.length).toBe(hopped.length);
  });
});

