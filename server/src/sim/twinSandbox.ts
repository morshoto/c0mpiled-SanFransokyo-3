import {
  SandboxTestResultSchema,
  type Runbook,
  type SandboxTestResult,
  type WorldState,
} from "../domain/index.js";
import { RunbookExecutor } from "../executor/runbookExecutor.js";
import { cloneWorldState } from "./world.js";
import { stepWorld } from "./physics.js";

export interface TwinSandboxOptions {
  maxTicks?: number;
  postExecutionCoolingTicks?: number;
}

export function runTwinSandbox(
  productionWorld: WorldState,
  runbook: Runbook,
  options: TwinSandboxOptions = {}
): SandboxTestResult {
  const maxTicks = options.maxTicks ?? 140;
  const postExecutionCoolingTicks = options.postExecutionCoolingTicks ?? 30;

  // Deep clone production state so sandbox never mutates production
  let twin = cloneWorldState(productionWorld);
  const startTempC = twin.buildings.compute_block_a.temperatureC;

  let executor: RunbookExecutor;
  try {
    executor = new RunbookExecutor(runbook, { sandboxMode: true });
  } catch (err) {
    return SandboxTestResultSchema.parse({
      passed: false,
      predicted_temp_drop: 0,
      final_temp_c: startTempC,
      max_power_draw: twin.powerGrid.totalDemandKw,
      min_battery_reserve_pct: twin.powerGrid.batteryReservePct,
      other_buildings_blackout: false,
      safety_violations: [
        err instanceof Error ? err.message : "Invalid runbook for sandbox",
      ],
      ticks_simulated: 0,
    });
  }

  let ticksSimulated = 0;
  let maxPowerDraw = twin.powerGrid.totalDemandKw;
  let minBatteryReservePct = twin.powerGrid.batteryReservePct;
  let otherBuildingsBlackout = false;
  let postCoolingRemaining = postExecutionCoolingTicks;

  while (ticksSimulated < maxTicks) {
    if (!executor.isDone()) {
      twin = executor.tick(twin);
    } else {
      postCoolingRemaining -= 1;
      if (postCoolingRemaining <= 0) {
        break;
      }
    }

    twin = stepWorld(twin, 1);
    ticksSimulated += 1;

    maxPowerDraw = Math.max(
      maxPowerDraw,
      twin.powerGrid.totalDemandKw,
      twin.powerGrid.peakSurgeKw
    );
    minBatteryReservePct = Math.min(
      minBatteryReservePct,
      twin.powerGrid.batteryReservePct
    );
    if (twin.powerGrid.blackoutBuildings.length > 0) {
      otherBuildingsBlackout = true;
    }

    if (executor.hasFailed()) {
      break;
    }
  }

  const finalTempC = twin.buildings.compute_block_a.temperatureC;
  const predictedTempDrop = Number((startTempC - finalTempC).toFixed(2));
  const violations = executor.getSafetyViolations();

  if (otherBuildingsBlackout) {
    violations.push(
      `Grid inrush overload caused blackout on: ${twin.powerGrid.blackoutBuildings.join(", ")}`
    );
  }

  if (!executor.isSucceeded() && violations.length === 0) {
    violations.push("Runbook did not finish within sandbox tick budget");
  }

  const reachedSafeTemp =
    finalTempC <= twin.buildings.compute_block_a.safeResumeTempC;
  if (!reachedSafeTemp) {
    violations.push(
      `Final temperature ${finalTempC}°C did not reach safe threshold ${twin.buildings.compute_block_a.safeResumeTempC}°C`
    );
  }

  const passed =
    executor.isSucceeded() &&
    !otherBuildingsBlackout &&
    reachedSafeTemp &&
    violations.length === 0;

  return SandboxTestResultSchema.parse({
    passed,
    predicted_temp_drop: predictedTempDrop,
    final_temp_c: finalTempC,
    max_power_draw: Number(maxPowerDraw.toFixed(2)),
    min_battery_reserve_pct: Number(minBatteryReservePct.toFixed(2)),
    other_buildings_blackout: otherBuildingsBlackout,
    safety_violations: violations,
    ticks_simulated: ticksSimulated,
  });
}
