import {
  validateRunbookDag,
  type Runbook,
  type WorldState,
} from "../domain/index.js";

export interface PolicyAuditOptions {
  world?: WorldState;
  isAdaptiveReplan?: boolean;
}

export interface PolicyAuditResult {
  approved: boolean;
  missingChecks: string[];
  summary: string;
}

/**
 * Deterministic engineering safety checklist enforced by the independent REVIEWER.
 * REVIEWER never writes Runbook steps — it audits structure, safety preconditions,
 * staged grid restart discipline, and Twin Sandbox evidence.
 */
export function auditRunbookPolicy(
  runbook: Runbook,
  options: PolicyAuditOptions = {}
): PolicyAuditResult {
  const missingChecks: string[] = [];

  const dag = validateRunbookDag(runbook.steps);
  if (!dag.valid) {
    missingChecks.push(`DAG invalid: ${dag.errors.join("; ")}`);
  }

  // 1. Twin Sandbox test must be attached and passing with no blackouts
  if (!runbook.sandbox_test_result) {
    missingChecks.push("Missing Twin Sandbox verification report");
  } else {
    if (!runbook.sandbox_test_result.passed) {
      missingChecks.push(
        `Twin Sandbox failed: ${runbook.sandbox_test_result.safety_violations.join("; ") || "criteria not met"}`
      );
    }
    if (runbook.sandbox_test_result.other_buildings_blackout) {
      missingChecks.push(
        "Un-staged re-energize caused blackout in other lunar buildings"
      );
    }
  }

  // 2. Electrical isolation safety precondition before thermal pump replacement
  const pumpAlreadyNominal =
    options.world?.buildings.compute_block_a.coolingPumpStatus === "NOMINAL";
  const replaceStep = runbook.steps.find(
    (s) => s.action_type === "REPLACE_COOLING_PUMP"
  );
  if (!replaceStep && !pumpAlreadyNominal) {
    missingChecks.push("Missing REPLACE_COOLING_PUMP step");
  } else if (replaceStep) {
    const hasPowerIsolationPrecondition = replaceStep.safety_preconditions.some(
      (p) => p.type === "POWER_ISOLATED" && p.expected === true
    );
    if (!hasPowerIsolationPrecondition) {
      missingChecks.push(
        "Missing POWER_ISOLATED safety precondition on REPLACE_COOLING_PUMP"
      );
    }
  }

  // 3. Battery reserve check before re-energization
  const hasBatteryCheck = runbook.steps.some(
    (s) => s.action_type === "CHECK_BATTERY_RESERVE"
  );
  if (!hasBatteryCheck) {
    missingChecks.push("Missing battery reserve verification (CHECK_BATTERY_RESERVE)");
  }

  // 4. Staged load-limited re-energization instead of full inrush restart
  const hasStagedReenergize = runbook.steps.some(
    (s) => s.action_type === "STAGED_REENERGIZE"
  );
  const hasUnstagedFull = runbook.steps.some(
    (s) => s.action_type === "FULL_REENERGIZE"
  );
  if (!hasStagedReenergize || hasUnstagedFull) {
    missingChecks.push(
      "Must use staged load-limited re-energization (STAGED_REENERGIZE) instead of FULL_REENERGIZE"
    );
  }

  // 5. Independent Inspector verification step
  const hasInspectorStep = runbook.steps.some(
    (s) =>
      s.assigned_agent === "INSPECTOR" &&
      s.action_type === "VERIFY_THERMAL_AND_VOLTAGE"
  );
  if (!hasInspectorStep) {
    missingChecks.push(
      "Missing INSPECTOR thermal and voltage clearance (VERIFY_THERMAL_AND_VOLTAGE)"
    );
  }

  const approved = missingChecks.length === 0;
  const summary = approved
    ? "Approved: Twin Sandbox passed with zero blackouts, electrical isolation interlock verified, battery reserve checked, and staged re-energization configured."
    : `Rejected: ${missingChecks.join(" | ")}`;

  return {
    approved,
    missingChecks,
    summary,
  };
}
