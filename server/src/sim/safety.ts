import type { RunbookStep, SafetyPrecondition, WorldState } from "../domain/index.js";

export interface SafetyEvaluationResult {
  safe: boolean;
  violations: string[];
}

function checkPrecondition(
  world: WorldState,
  precondition: SafetyPrecondition
): string | null {
  switch (precondition.type) {
    case "POWER_ISOLATED": {
      if (precondition.target_building === "compute_block_a") {
        const actual = world.buildings.compute_block_a.powerIsolated;
        if (actual !== precondition.expected) {
          return `Precondition POWER_ISOLATED failed on ${precondition.target_building}: expected ${precondition.expected}, actual ${actual}`;
        }
      }
      return null;
    }
    case "SPARE_PART_DELIVERED": {
      if (
        precondition.target_building === "compute_block_a" &&
        precondition.part_type === "cooling_pump"
      ) {
        if (!world.buildings.compute_block_a.sparePumpDelivered) {
          return `Precondition SPARE_PART_DELIVERED failed: ${precondition.part_type} not delivered to ${precondition.target_building}`;
        }
      }
      return null;
    }
    case "BATTERY_RESERVE_MIN_PCT": {
      const actual = world.powerGrid.batteryReservePct;
      if (actual < precondition.min_pct) {
        return `Precondition BATTERY_RESERVE_MIN_PCT failed: reserve ${actual}% < minimum ${precondition.min_pct}%`;
      }
      return null;
    }
    case "PUMP_STATUS": {
      if (precondition.target_building === "compute_block_a") {
        const actual = world.buildings.compute_block_a.coolingPumpStatus;
        if (actual !== precondition.expected) {
          return `Precondition PUMP_STATUS failed on ${precondition.target_building}: expected ${precondition.expected}, actual ${actual}`;
        }
      }
      return null;
    }
  }
}

export function evaluateSafetyPreconditions(
  world: WorldState,
  step: RunbookStep
): SafetyEvaluationResult {
  const violations: string[] = [];
  for (const precondition of step.safety_preconditions) {
    const err = checkPrecondition(world, precondition);
    if (err) {
      violations.push(err);
    }
  }
  return {
    safe: violations.length === 0,
    violations,
  };
}
