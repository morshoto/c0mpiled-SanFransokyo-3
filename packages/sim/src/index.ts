import { ALL_ROBOTS, TICK_SECONDS } from "../../contracts/src/index";
import type { Incident, WorldEvent, WorldSnapshot } from "../../contracts/src/index";
import { advanceRovers } from "./commands";
import { primaryCoolingFlow, stepPhysics } from "./physics";
import { roadIsClosed } from "./roads";
import { ALL_ROVER_STATIONS, CELL_METERS, DEMO_HAZARD_MULTIPLIER, GRID_SIZE, PUMP_ID, ROVER_BATTERY_JOULES } from "./scenario";
import { changeResource, facility, initialState, inventory, nowSeconds } from "./state";
import type { WorldState } from "./state";

export { acceptCommand, registerPlan, revokePlan } from "./commands";
export {
  BATTERY_MAX_JOULES, CREDIT_USD_PER_UNSERVED_HOUR, ENGINE_VERSION, HABITAT_WATTS, HOURLY_PRICE_USD, PART_PRICE_USD,
  PUMP_ID, SWITCHBOARD_ID, THERMAL_RESUME_K, THERMAL_SHUTDOWN_K, WAREHOUSE_ID,
} from "./scenario";
export type { WorldState } from "./state";

export function createWorld(seed: number, simulationId: string, roleStations?: true): WorldState {
  if (!Number.isSafeInteger(seed) || !/^[\w.-]{1,96}$/.test(simulationId)) throw new Error("Invalid simulation seed or ID");
  const world = initialState(seed, simulationId, roleStations);
  stepPhysics(world, [], false);
  return world;
}

export function snapshot(world: WorldState): WorldSnapshot {
  return {
    simulationId: world.simulationId,
    seed: world.seed,
    tick: world.tick,
    simTime: nowSeconds(world),
    gridSize: GRID_SIZE,
    cellMeters: CELL_METERS,
    sunVisibility: world.sunVisibility,
    facilities: world.facilities.map((item) => ({ ...item })),
    roads: world.roads.filter((cell) => !roadIsClosed(world, cell)).map((cell) => ({ ...cell })),
    network: world.network.map((edge) => ({ ...edge })),
    rovers: ALL_ROBOTS.map((id) => {
      const { role, task, state, nextCell, cell, distanceOnEdgeMeters, batteryJoules } = world.rovers[id];
      const moved = distanceOnEdgeMeters / CELL_METERS;
      const progress = task?.phase === "work" ? Math.min(1, (world.tick - task.workStartedTick) / task.workTicks) : moved;
      return {
        id, role, state, progress, battery: batteryJoules / ROVER_BATTERY_JOULES,
        ...(world.roleStations ? { station: { ...ALL_ROVER_STATIONS[id] } } : {}),
        x: cell.x + (nextCell ? (nextCell.x - cell.x) * moved : 0),
        z: cell.z + (nextCell ? (nextCell.z - cell.z) * moved : 0),
        cargo: id === "CARGO" ? world.parts.filter(({ location }) => location === "cargo").length : 0,
        targetId: task?.command.targetId ?? null, taskId: task?.command.commandId ?? null,
      };
    }),
    metrics: { ...world.metrics },
    contracts: world.customers.map(({ id, mission, category, earthConstraint, demandUnits, servedUnits, startsTick, endsTick }) => ({
      id,
      mission,
      category,
      earthConstraint,
      demandUnits,
      servedUnits,
      active: startsTick <= world.tick && endsTick > world.tick,
    })),
    incident: world.incident ? { ...world.incident, observations: [...world.incident.observations], contractIds: [...world.incident.contractIds] } : null,
    queuedIncidents: world.queue.length,
    resourceVersions: { ...world.resourceVersions },
    inventory: inventory(world),
    hazardMultiplier: DEMO_HAZARD_MULTIPLIER,
  };
}

export function incidentContractIds(world: WorldState): string[] {
  return [...(world.incident?.contractIds ?? [])];
}

function detectImpact(world: WorldState, events: WorldEvent[]): void {
  const pump = facility(world, PUMP_ID);
  pump.health = Math.min(pump.health, 0.045);
  if (world.pump.phase === "test") world.pump.phase = "isolated";
  world.pump.testPassed = false;
  world.pump.fieldVerified = false;
  changeResource(world, PUMP_ID);
  changeResource(world, "incident");

  const activeContracts = world.customers.filter(({ startsTick, endsTick }) => startsTick <= world.tick && world.tick < endsTick);
  const observation = "Pump A coolant circulation has dropped sharply. Local inspection is needed to identify the cause.";
  const ongoing = world.incident && world.incident.status !== "recovered";
  const incident: Incident = {
    id: `coolant-${world.nextIncident++}`, targetId: PUMP_ID, detectedTick: world.tick,
    baselineDemand: activeContracts.reduce((sum, customer) => sum + customer.demandUnits, 0),
    contractIds: activeContracts.map(({ id }) => id),
    status: ongoing ? "queued" : "detected",
    observations: [observation],
  };
  if (ongoing) {
    world.queue.push(incident);
    world.incident?.observations.push("A new cooling-loop fault was queued at this worksite. Revalidate any active recovery authorization.");
    events.push({ tick: world.tick, type: "queued", targetId: PUMP_ID, message: `${incident.id} queued after a new loop disturbance` });
  } else {
    world.incident = incident;
    events.push({ tick: world.tick, type: "incident", targetId: PUMP_ID, message: observation });
  }
}

function monitorRecovery(world: WorldState, events: WorldEvent[]): void {
  const approved = world.authority;
  const incident = world.incident;
  if (!approved || !incident || incident.status !== "diagnosed" || approved.completed.length !== approved.plan.steps.length) return;
  const goal = approved.plan.goal;
  const service = world.customers.filter(({ id }) => goal.contractIds.includes(id)).reduce((sum, customer) => sum + customer.servedUnits, 0);
  const stable = nowSeconds(world) <= approved.plan.limits.expiresAtSimTime
    && Object.keys(approved.versions).every((id) => approved.versions[id] === world.resourceVersions[id])
    && world.pump.phase === "online" && world.pump.fieldVerified && facility(world, PUMP_ID).health === 1
    && primaryCoolingFlow(world) && world.metrics.protectedLoad
    && service >= goal.baselineDemand * goal.serviceFraction;
  approved.stableTicks = stable ? approved.stableTicks + 1 : 0;
  if (approved.stableTicks <= Math.ceil(goal.stableForSeconds / TICK_SECONDS)) return;

  incident.status = "recovered";
  const message = `Engine verified ${service.toFixed(0)} delivered units for the affected contracts and protected habitat power for ${goal.stableForSeconds} s`;
  incident.observations.push(message);
  events.push({ tick: world.tick, type: "recovered", targetId: PUMP_ID, message });
  if (world.queue.length > 0) {
    const resolved = world.queue.filter(({ targetId }) => targetId === PUMP_ID);
    incident.observations.push(`${resolved.length} queued faults at the same worksite were cleared by the verified replacement.`);
    world.queue = world.queue.filter(({ targetId }) => targetId !== PUMP_ID);
  }
  world.authority = null;
}

export function advanceWorld(world: WorldState, ticks = 1): WorldEvent[] {
  if (!Number.isSafeInteger(ticks) || ticks < 0) throw new Error("Simulation tick count must be a nonnegative integer");
  const events: WorldEvent[] = [];
  for (let step = 0; step < ticks; step++) {
    world.tick += 1;
    while (world.hazards.ticks[world.hazards.next] <= world.tick) {
      world.hazards.next += 1;
      detectImpact(world, events);
    }
    advanceRovers(world, events);
    stepPhysics(world, events);
    monitorRecovery(world, events);
  }
  return events;
}

export function perturbWorld(world: WorldState, variant: "late_part" | "closed_road"): void {
  if (variant === "late_part") {
    for (const part of world.parts.filter(({ location }) => location === "warehouse")) {
      part.readyTick = Math.max(part.readyTick, world.tick + Math.ceil(18 / TICK_SECONDS));
    }
  } else if (!roadIsClosed(world, { x: 18, z: 15 })) {
    world.closedRoads.push({ x: 18, z: 15 });
  }
}
