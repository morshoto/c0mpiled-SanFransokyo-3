import type {
  BuildingId,
  FieldAgentRole,
  Vec3,
  WorldState,
} from "../domain/index.js";
import { cloneWorldState } from "./world.js";

export const ROBOT_SPEED_UNITS_PER_SEC = 5.0;
const MAX_HISTORY_SAMPLES = 300;
export const SAFE_GRID_BREAKER_LIMIT_KW = 1350;

export interface PowerSurgeCheckResult {
  inrushSurgeKw: number;
  causedBlackout: boolean;
  blackoutBuildings: BuildingId[];
}

export function getBuildingPosition(world: WorldState, id: BuildingId): Vec3 {
  return { ...world.buildings[id].position };
}

export function distanceVec3(a: Vec3, b: Vec3): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function moveRobotToBuilding(
  world: WorldState,
  role: FieldAgentRole,
  buildingId: BuildingId
): WorldState {
  const next = cloneWorldState(world);
  const target = getBuildingPosition(next, buildingId);
  const robot = next.robots[role];
  robot.targetBuilding = buildingId;
  robot.targetPosition = target;
  robot.status = distanceVec3(robot.position, target) <= 0.1 ? "IDLE" : "MOVING";
  return next;
}

export function triggerPowerSurgeCheck(
  world: WorldState,
  options: { staged: boolean; targetPct: number }
): PowerSurgeCheckResult {
  const compute = world.buildings.compute_block_a;
  const grid = world.powerGrid;
  const clampedPct = Math.max(0, Math.min(100, options.targetPct));
  const targetComputeKw = compute.ratedPowerDrawKw * (clampedPct / 100);

  // Un-staged immediate energization produces a high inductive inrush current
  const inrushMultiplier = options.staged ? 1.08 : 1.8;
  const inrushSurgeKw = Number(
    (grid.baseFacilityDemandKw + targetComputeKw * inrushMultiplier).toFixed(2)
  );

  const exceedsBreaker =
    inrushSurgeKw > SAFE_GRID_BREAKER_LIMIT_KW ||
    (!options.staged && inrushSurgeKw > grid.solarOutputKw);

  const blackoutBuildings: BuildingId[] = exceedsBreaker
    ? ["warehouse", "radiator_bank"]
    : [];

  return {
    inrushSurgeKw,
    causedBlackout: exceedsBreaker,
    blackoutBuildings,
  };
}

function advanceRobots(world: WorldState, dtSec: number): void {
  const maxStep = ROBOT_SPEED_UNITS_PER_SEC * dtSec;
  for (const robot of Object.values(world.robots)) {
    if (!robot.targetPosition || robot.status !== "MOVING") {
      continue;
    }
    const dist = distanceVec3(robot.position, robot.targetPosition);
    if (dist <= maxStep) {
      robot.position = { ...robot.targetPosition };
      robot.targetPosition = null;
      robot.status = "IDLE";
    } else {
      const ratio = maxStep / dist;
      robot.position = {
        x: Number(
          (
            robot.position.x +
            (robot.targetPosition.x - robot.position.x) * ratio
          ).toFixed(3)
        ),
        y: Number(
          (
            robot.position.y +
            (robot.targetPosition.y - robot.position.y) * ratio
          ).toFixed(3)
        ),
        z: Number(
          (
            robot.position.z +
            (robot.targetPosition.z - robot.position.z) * ratio
          ).toFixed(3)
        ),
      };
    }
  }
}

function computeAvailableGpus(world: WorldState): number {
  const compute = world.buildings.compute_block_a;
  if (compute.powerIsolated || !compute.online || compute.stagedPowerLimitPct <= 0) {
    return 0;
  }

  const powerCapGpus = Math.round(
    compute.gpuTotal * (compute.stagedPowerLimitPct / 100)
  );

  // When pump is repaired and cleared by inspector, wait for temperature to drop
  // below safeResumeTempC before restoring full GPU output
  if (compute.coolingPumpStatus === "NOMINAL") {
    if (!compute.inspectorCleared) {
      // Partial safe diagnostic load until Inspector verifies & clears
      if (compute.temperatureC > compute.safeResumeTempC) {
        return Math.min(powerCapGpus, Math.round(compute.gpuTotal * 0.2));
      }
      return Math.min(powerCapGpus, Math.round(compute.gpuTotal * 0.4));
    }
    if (compute.temperatureC <= compute.safeResumeTempC) {
      return powerCapGpus;
    }
    // Cooling down toward safeResumeTempC: ramp smoothly as temp falls
    const ratio = Math.max(
      0,
      Math.min(
        1,
        (compute.criticalTempC - compute.temperatureC) /
          (compute.criticalTempC - compute.safeResumeTempC)
      )
    );
    return Math.round(powerCapGpus * ratio);
  }

  // Degraded or failed cooling: throttle linearly above throttleTempC
  if (compute.temperatureC <= compute.throttleTempC) {
    return powerCapGpus;
  }
  if (compute.temperatureC >= compute.criticalTempC) {
    return 0;
  }

  const throttleFraction =
    (compute.criticalTempC - compute.temperatureC) /
    (compute.criticalTempC - compute.throttleTempC);
  return Math.max(0, Math.round(powerCapGpus * throttleFraction));
}

export function stepWorld(world: WorldState, dtSec = world.tickDurationSec): WorldState {
  const next = cloneWorldState(world);
  next.tick += 1;
  next.simTimeSec = Number((next.simTimeSec + dtSec).toFixed(3));

  // 1. Advance robot kinematics
  advanceRobots(next, dtSec);

  // 2. Solar & Radiator updates
  const solar = next.buildings.solar_array;
  solar.outputKw = solar.online
    ? Number((solar.maxOutputKw * solar.efficiency).toFixed(2))
    : 0;

  const compute = next.buildings.compute_block_a;
  const radiator = next.buildings.radiator_bank;

  if (compute.coolingPumpStatus === "NOMINAL" && radiator.online) {
    radiator.activeLoops = Math.max(radiator.activeLoops, 2);
    radiator.coolingCapacityKw = radiator.maxCoolingCapacityKw;
  } else if (compute.coolingPumpStatus === "DEGRADED" && radiator.online) {
    radiator.coolingCapacityKw = radiator.maxCoolingCapacityKw * 0.5;
  } else {
    radiator.coolingCapacityKw = radiator.maxCoolingCapacityKw * 0.15;
  }

  // 3. Thermal dynamics (Newton's law of cooling + compute heat generation)
  const loadFraction = compute.powerIsolated
    ? 0
    : 0.25 + 0.75 * (compute.gpuAvailable / compute.gpuTotal);

  const heatRateCPerSec = compute.powerIsolated ? 0.08 : 2.6 * loadFraction;
  const coolingCoeff =
    compute.coolingPumpStatus === "NOMINAL" && radiator.online
      ? 0.153
      : compute.coolingPumpStatus === "DEGRADED"
        ? 0.075
        : 0.018;

  const coolingRateCPerSec =
    coolingCoeff * Math.max(0, compute.temperatureC - compute.ambientTempC);

  const deltaT = (heatRateCPerSec - coolingRateCPerSec) * dtSec;
  compute.temperatureC = Number(
    Math.max(compute.ambientTempC, Math.min(115, compute.temperatureC + deltaT)).toFixed(2)
  );

  // 4. GPU availability based on updated temperature, isolation, and inspector clearance
  compute.gpuAvailable = computeAvailableGpus(next);

  // 5. Power grid balance & battery reserve
  compute.powerDrawKw = compute.powerIsolated
    ? 0
    : Number(
        (
          compute.ratedPowerDrawKw *
          (0.15 + 0.85 * (compute.gpuAvailable / compute.gpuTotal))
        ).toFixed(2)
      );

  const grid = next.powerGrid;
  grid.solarOutputKw = solar.outputKw;
  grid.totalDemandKw = Number(
    (grid.baseFacilityDemandKw + compute.powerDrawKw).toFixed(2)
  );
  grid.peakSurgeKw = Math.max(grid.peakSurgeKw, grid.totalDemandKw);

  const netPowerKw = grid.solarOutputKw - grid.totalDemandKw;
  const dtHours = dtSec / 3600;
  // Amplify battery delta slightly for observable simulation dynamics
  grid.batteryChargeKwh = Number(
    Math.max(
      0,
      Math.min(
        grid.batteryCapacityKwh,
        grid.batteryChargeKwh + netPowerKw * dtHours * 10
      )
    ).toFixed(2)
  );
  grid.batteryReservePct = Number(
    ((grid.batteryChargeKwh / grid.batteryCapacityKwh) * 100).toFixed(2)
  );

  // 6. Economics calculation (simulated hour scale: 1 tick = 30s business telemetry window)
  const econ = next.economics;
  const billingHoursPerTick = (dtSec * 30) / 3600;
  econ.potentialHourlyRevenueUsd = Number(
    (compute.gpuTotal * econ.revenuePerGpuHourUsd).toFixed(2)
  );
  econ.currentHourlyRevenueUsd = Number(
    (compute.gpuAvailable * econ.revenuePerGpuHourUsd).toFixed(2)
  );

  const revenueThisTick = econ.currentHourlyRevenueUsd * billingHoursPerTick;
  const potentialThisTick = econ.potentialHourlyRevenueUsd * billingHoursPerTick;
  const opexThisTick = econ.opexPerHourUsd * billingHoursPerTick;

  econ.opportunityLossUsd = Number(
    (econ.opportunityLossUsd + Math.max(0, potentialThisTick - revenueThisTick)).toFixed(2)
  );
  econ.cumulativeRevenueUsd = Number(
    (econ.cumulativeRevenueUsd + revenueThisTick).toFixed(2)
  );
  econ.cumulativeProfitUsd = Number(
    (econ.cumulativeProfitUsd + (revenueThisTick - opexThisTick)).toFixed(2)
  );
  econ.uptimePct = Number(
    ((compute.gpuAvailable / compute.gpuTotal) * 100).toFixed(2)
  );

  econ.history.push({
    tick: next.tick,
    simTimeSec: next.simTimeSec,
    gpuAvailable: compute.gpuAvailable,
    temperatureC: compute.temperatureC,
    hourlyRevenueUsd: econ.currentHourlyRevenueUsd,
    opportunityLossUsd: econ.opportunityLossUsd,
    cumulativeRevenueUsd: econ.cumulativeRevenueUsd,
    cumulativeProfitUsd: econ.cumulativeProfitUsd,
    uptimePct: econ.uptimePct,
  });

  if (econ.history.length > MAX_HISTORY_SAMPLES) {
    econ.history.splice(0, econ.history.length - MAX_HISTORY_SAMPLES);
  }

  return next;
}
