import type { Approval, PlanArtifact, RecoveryStep, RobotRole, TestReport, WorldSnapshot } from "../../contracts/src/index.ts";
import { ENGINE_VERSION, registerPlan, snapshot } from "../../sim/src/index.ts";
import type { WorldState } from "../../sim/src/index.ts";
import { hashCanonical, predicatesHold, readySteps, validatePlan } from "./plan.ts";
import { TEST_SCENARIOS } from "./test-plan.ts";

const sha256 = /^[0-9a-f]{64}$/;

function testsPassed(report: TestReport, artifact: PlanArtifact): boolean {
  if (report.planHash !== artifact.hash || !sha256.test(report.snapshotHash) || report.engineVersion !== ENGINE_VERSION || !report.passed) return false;
  if (report.scenarios.length !== TEST_SCENARIOS.length) return false;
  return TEST_SCENARIOS.every((name) => {
    const scenario = report.scenarios.find((entry) => entry.name === name);
    return scenario?.safe === true && typeof scenario.recovered === "boolean" && (name !== "baseline" || scenario.recovered)
      && Number.isFinite(scenario.simSeconds) && scenario.simSeconds >= 0 && (!scenario.recovered || scenario.simSeconds > 0)
      && Number.isFinite(scenario.costUsd) && scenario.costUsd >= 0 && scenario.costUsd <= artifact.plan.limits.maxPartsCostUsd
      && scenario.assertions.length > 0;
  });
}

async function verifyEvidence(artifact: PlanArtifact): Promise<string> {
  const { hash, report, reportHash } = artifact;
  if (!report || !reportHash || !testsPassed(report, artifact)) throw new Error("A passing report for this plan and engine version is required");
  const [calculatedPlanHash, calculatedReportHash] = await Promise.all([hashCanonical(artifact.plan), hashCanonical(report)]);
  if (calculatedPlanHash !== hash) throw new Error("Plan hash mismatch");
  if (calculatedReportHash !== reportHash) throw new Error("Test report hash mismatch");
  return reportHash;
}

function approvalMatches(artifact: PlanArtifact): boolean {
  const { approval } = artifact;
  return !!approval && sha256.test(artifact.hash) && artifact.reportHash !== null
    && approval.planHash === artifact.hash && approval.reportHash === artifact.reportHash
    && approval.author === artifact.author && !!approval.author.trim() && !!approval.reviewer.trim()
    && approval.reviewer.trim() !== artifact.author.trim() && !!approval.reason.trim()
    && Number.isFinite(Date.parse(approval.approvedAt));
}

export async function issueApproval(
  artifact: PlanArtifact,
  reviewer: string,
  reason: string,
  world: WorldSnapshot | (() => WorldSnapshot),
  now: Date | string,
): Promise<Approval> {
  if (artifact.phase !== "IN_REVIEW") throw new Error("Submit the tested plan for review before approving it");
  if (!reviewer.trim() || !artifact.author.trim() || reviewer.trim() === artifact.author.trim()) {
    throw new Error("Approval requires an independent reviewer identity");
  }
  if (!reason.trim() || reason.trim().length > 2000) throw new Error("Approval requires a reason of 1 to 2000 characters");
  const reportHash = await verifyEvidence(artifact);
  const issues = validatePlan(artifact.plan, typeof world === "function" ? world() : world);
  if (issues.length) throw new Error(issues.join("; "));
  return Object.freeze({
    planHash: artifact.hash,
    reportHash,
    author: artifact.author,
    reviewer: reviewer.trim(),
    approvedAt: new Date(now).toISOString(),
    reason: reason.trim(),
  });
}

export async function activatePlan(world: WorldState, artifact: PlanArtifact, isCurrent = (): boolean => true): Promise<boolean | void> {
  if (artifact.phase !== "APPROVED" || !approvalMatches(artifact)) throw new Error("The plan is missing a matching approval");
  await verifyEvidence(artifact);
  if (!isCurrent()) return false;
  if (artifact.phase !== "APPROVED" || !approvalMatches(artifact)) throw new Error("The plan approval changed during validation");
  const issues = validatePlan(artifact.plan, snapshot(world));
  if (issues.length) throw new Error(issues.join("; "));
  const receipt = registerPlan(world, artifact.hash, artifact.plan);
  if (!receipt.accepted) throw new Error(receipt.reason ?? "The engine rejected plan registration");
}

function executionBlocker(artifact: PlanArtifact, world: WorldSnapshot): string | null {
  if ((artifact.phase !== "APPROVED" && artifact.phase !== "EXECUTING") || !approvalMatches(artifact)) {
    return "A matching active approval is required";
  }
  const { plan } = artifact;
  if (plan.simulationId !== world.simulationId || plan.incidentId !== world.incident?.id || world.incident.status !== "diagnosed") {
    return "The approved incident is no longer active in this simulation";
  }
  if (world.simTime >= plan.limits.expiresAtSimTime) return "The approved plan has expired";
  if (!world.metrics.protectedLoad) return "Critical load protection is unavailable";
  return null;
}

export function availableSteps(artifact: PlanArtifact, world: WorldSnapshot, role?: RobotRole): RecoveryStep[] {
  if (executionBlocker(artifact, world)) return [];
  return readySteps(artifact.plan.steps, artifact.steps).filter((step) => (
    (!role || role === step.role) && predicatesHold(step, world)
  ));
}

export function authorizeStep(artifact: PlanArtifact, world: WorldSnapshot, role: RobotRole, stepId: string): RecoveryStep {
  const blocker = executionBlocker(artifact, world);
  if (blocker) throw new Error(blocker);
  const step = artifact.plan.steps.find((entry) => entry.id === stepId);
  if (!step || step.role !== role) throw new Error("This robot is not authorized for the requested step");
  const status = artifact.steps[stepId];
  if (status !== "pending" && status !== "ready" && status !== "claimed") throw new Error("The requested step is not ready to execute");
  if (!step.dependsOn.every((id) => artifact.steps[id] === "completed")) throw new Error("The requested step has unfinished dependencies");
  if (!predicatesHold(step, world)) throw new Error("The requested step no longer satisfies its preconditions");
  return step;
}
