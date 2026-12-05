import {
  WorldStateSchema,
  type BuildingId,
  type Vec3,
  type WorldState,
} from "../domain/index.js";

export const BUILDING_POSITIONS: Record<BuildingId, Vec3> = {
  solar_array: { x: -24, y: 0, z: -18 },
  compute_block_a: { x: 0, y: 0, z: 0 },
  radiator_bank: { x: 18, y: 0, z: -12 },
  warehouse: { x: -18, y: 0, z: 20 },
};

export function createInitialWorldState(): WorldState {
  const gpuTotal = 1000;
  const revenuePerGpuHourUsd = 2.4;
  const potentialHourlyRevenueUsd = gpuTotal * revenuePerGpuHourUsd;
  const opexPerHourUsd = 650;

  return WorldStateSchema.parse({
    tick: 0,
    simTimeSec: 0,
    tickDurationSec: 1,
    buildings: {
      solar_array: {
        id: "solar_array",
        name: "Solar Array Alpha",
        position: { ...BUILDING_POSITIONS.solar_array },
        outputKw: 1200,
        maxOutputKw: 1200,
        efficiency: 1.0,
        online: true,
      },
      compute_block_a: {
        id: "compute_block_a",
        name: "Compute Block A",
        position: { ...BUILDING_POSITIONS.compute_block_a },
        temperatureC: 52,
        ambientTempC: 35,
        safeResumeTempC: 68,
        throttleTempC: 75,
        criticalTempC: 95,
        gpuTotal,
        gpuAvailable: gpuTotal,
        powerDrawKw: 780,
        ratedPowerDrawKw: 780,
        powerIsolated: false,
        stagedPowerLimitPct: 100,
        coolingPumpStatus: "NOMINAL",
        sparePumpDelivered: false,
        inspectorCleared: true,
        online: true,
      },
      radiator_bank: {
        id: "radiator_bank",
        name: "Radiator Bank East",
        position: { ...BUILDING_POSITIONS.radiator_bank },
        coolingCapacityKw: 900,
        maxCoolingCapacityKw: 900,
        activeLoops: 2,
        online: true,
      },
      warehouse: {
        id: "warehouse",
        name: "Logistics Warehouse",
        position: { ...BUILDING_POSITIONS.warehouse },
        inventory: {
          cooling_pump: 3,
        },
        online: true,
      },
    },
    powerGrid: {
      solarOutputKw: 1200,
      totalDemandKw: 1040,
      baseFacilityDemandKw: 260,
      batteryCapacityKwh: 500,
      batteryChargeKwh: 380,
      batteryReservePct: 76,
      peakSurgeKw: 1040,
      blackoutBuildings: [],
    },
    robots: {
      GRID: {
        id: "robot-grid-1",
        agentRole: "GRID",
        position: { x: -20, y: 0, z: -14 },
        targetPosition: null,
        targetBuilding: null,
        status: "IDLE",
        carryingPart: null,
        batteryPct: 94,
        currentStepId: null,
      },
      THERMAL: {
        id: "robot-thermal-1",
        agentRole: "THERMAL",
        position: { x: 14, y: 0, z: -10 },
        targetPosition: null,
        targetBuilding: null,
        status: "IDLE",
        carryingPart: null,
        batteryPct: 91,
        currentStepId: null,
      },
      CARGO: {
        id: "robot-cargo-1",
        agentRole: "CARGO",
        position: { x: -16, y: 0, z: 18 },
        targetPosition: null,
        targetBuilding: null,
        status: "IDLE",
        carryingPart: null,
        batteryPct: 96,
        currentStepId: null,
      },
      INSPECTOR: {
        id: "robot-inspector-1",
        agentRole: "INSPECTOR",
        position: { x: 8, y: 0, z: 14 },
        targetPosition: null,
        targetBuilding: null,
        status: "IDLE",
        carryingPart: null,
        batteryPct: 98,
        currentStepId: null,
      },
    },
    economics: {
      revenuePerGpuHourUsd,
      opexPerHourUsd,
      currentHourlyRevenueUsd: potentialHourlyRevenueUsd,
      potentialHourlyRevenueUsd,
      opportunityLossUsd: 0,
      cumulativeRevenueUsd: 0,
      cumulativeProfitUsd: 0,
      uptimePct: 100,
      history: [],
    },
    activeIncident: null,
    resolvedIncidents: [],
  });
}

export function cloneWorldState(world: WorldState): WorldState {
  return structuredClone(world);
}
