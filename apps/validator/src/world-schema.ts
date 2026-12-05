import { z } from "zod";
import { ALL_ROBOTS, OPS, ROBOTS, planSchema, robotRoleOf } from "../../../packages/contracts/src/index.ts";
import { BATTERIES, CELL_METERS, FACILITIES, GRID_SIZE, LOOPS, NETWORK, ROVER_BATTERY_JOULES } from "../../../packages/sim/src/scenario.ts";
import type { WorldState } from "../../../packages/sim/src/state.ts";

const id = z.string().regex(/^[\w.-]{1,96}$/);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const details = z.string().max(1024);
const natural = z.number().int().nonnegative();
const finite = z.number().finite();
const quantity = finite.nonnegative();
const fraction = quantity.max(1);
const role = z.enum(ROBOTS);
const roverId = z.enum(ALL_ROBOTS);
const coordinate = natural.max(GRID_SIZE - 1);
const cell = z.strictObject({ x: coordinate, z: coordinate });
const roadCells = z.array(cell).max(GRID_SIZE ** 2);

const knownIds = new Set<string>(FACILITIES.map((facility) => facility.id));
const facilityId = id.refine((value) => knownIds.has(value));
const facility = cell.extend({
  id: facilityId,
  label: details,
  kind: z.enum(["compute", "solar", "battery", "radiator", "pump", "switchboard", "warehouse", "relay", "habitat"]),
  health: fraction,
  kelvin: finite.positive().nullable(),
  watts: finite,
  status: details,
});
const facilities = z.array(facility).length(FACILITIES.length).refine((entries) => (
  FACILITIES.every(({ id, kind }) => entries.some((entry) => entry.id === id && entry.kind === kind))
));

const command = z.strictObject({
  commandId: id,
  simulationId: id,
  role,
  roverId: roverId.optional(),
  op: z.enum([...OPS, "move"]),
  targetId: facilityId,
  authorization: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("diagnostic") }),
    z.strictObject({ kind: z.literal("approved"), planHash: hash, stepId: id }),
  ]),
});
const rover = z.strictObject({
  id: roverId,
  role,
  cell,
  nextCell: cell.nullable(),
  distanceOnEdgeMeters: quantity.max(CELL_METERS),
  batteryJoules: quantity.max(ROVER_BATTERY_JOULES),
  task: z.strictObject({
    command, leaseUntilTick: natural, phase: z.enum(["travel", "work"]), path: roadCells,
    workStartedTick: natural, workTicks: natural, partId: id.nullable(),
  }).nullable(),
  state: details,
});

const incident = z.strictObject({
  id,
  targetId: facilityId,
  detectedTick: natural,
  status: z.enum(["detected", "diagnosed", "recovered", "queued"]),
  contractIds: z.array(id).max(32),
  baselineDemand: quantity,
  observations: z.array(details).max(256),
});
const resourceVersions = z.record(id, natural);

export const worldSchema = z.strictObject({
  simulationId: id,
  seed: natural.max(2147483647),
  roleStations: z.literal(true).optional(),
  tick: natural.max(1_000_000_000),
  facilities,
  roads: roadCells,
  closedRoads: roadCells,
  network: z.array(z.strictObject({
    from: facilityId, to: facilityId, kind: z.enum(["power", "cooling", "communications"]), active: z.boolean(),
  })).max(NETWORK.length),
  disconnectedLinks: z.array(details).max(NETWORK.length),
  rovers: z.record(roverId, rover).refine((entries) => ALL_ROBOTS.every((unit) => entries[unit].id === unit && entries[unit].role === robotRoleOf(unit))),
  metrics: z.strictObject({
    customerCount: natural, activeCustomers: natural, demand: quantity, served: quantity, billableHours: quantity,
    unservedHours: quantity, revenue: quantity, partsCost: quantity, operatingCost: quantity, cash: finite,
    serviceCredits: quantity, outageSeconds: quantity, solarWatts: quantity, demandWatts: quantity, batteryJoules: quantity,
    maxKelvin: finite.positive(), protectedLoad: z.boolean(), hourlyPriceUsd: quantity, capacity: quantity,
  }),
  customers: z.array(z.strictObject({
    id,
    mission: details,
    category: z.enum(["robotics", "navigation", "science", "life-support", "relay", "isru"]),
    earthConstraint: details,
    demandUnits: quantity,
    startsTick: natural,
    endsTick: natural,
    servedUnits: quantity,
  })).max(32),
  sunVisibilityInput: fraction,
  sunVisibility: fraction,
  thermal: z.array(z.strictObject({
    computeKelvin: finite.positive(), radiatorKelvin: finite.positive(), protection: z.enum(["normal", "warning", "throttled", "shutdown"]),
  })).length(LOOPS.length),
  batteries: z.strictObject({ main: quantity.max(BATTERIES.main.capacityJoules), habitat: quantity.max(BATTERIES.habitat.capacityJoules) }),
  electrical: z.strictObject({
    potentialSolarWatts: quantity, solarWatts: quantity, mainChargeWatts: quantity, mainDischargeWatts: quantity,
    reserveChargeWatts: quantity, reserveDischargeWatts: quantity, mainDeliveredWatts: quantity, protectedWatts: quantity,
  }),
  powerLimited: z.boolean(),
  hazards: z.strictObject({ ticks: z.array(natural).max(256), next: natural }).refine(({ ticks, next }) => next <= ticks.length),
  incident: incident.nullable(),
  queue: z.array(incident).max(256),
  nextIncident: natural,
  pump: z.strictObject({ phase: z.enum(["online", "isolated", "test"]), rerouted: z.boolean(), testPassed: z.boolean(), fieldVerified: z.boolean() }),
  parts: z.array(z.strictObject({
    id, location: z.enum(["warehouse", "reserved", "cargo", "field", "installed"]), readyTick: natural, reservedFor: id.nullable(),
  })).max(16),
  resourceVersions,
  authority: z.strictObject({
    hash, plan: planSchema, versions: resourceVersions, completed: z.array(id).max(16), startingPartsCost: quantity, stableTicks: natural,
  }).nullable(),
  receipts: z.record(z.string().regex(/^command\/[\w.-]{1,96}$/), z.strictObject({
    signature: details,
    receipt: z.strictObject({ commandId: id, accepted: z.boolean(), reason: details.optional() }),
  })),
  locks: z.record(facilityId, id),
}) satisfies z.ZodType<WorldState>;
