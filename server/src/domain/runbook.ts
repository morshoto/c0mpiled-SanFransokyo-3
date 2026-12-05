import { createHash } from "node:crypto";
import {
  RunbookSchema,
  type Runbook,
  type RunbookStep,
} from "./schemas.js";

export interface RunbookHashInput {
  runbook_id: string;
  incident_id: string;
  version: number;
  steps: RunbookStep[];
}

export interface DagValidationResult {
  valid: boolean;
  errors: string[];
  topologicalOrder: string[];
}

export interface IntegrityCheckResult {
  valid: boolean;
  errors: string[];
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function computeRunbookHash(input: RunbookHashInput): string {
  const canonicalPayload = canonicalize({
    runbook_id: input.runbook_id,
    incident_id: input.incident_id,
    version: input.version,
    steps: input.steps,
  });
  return createHash("sha256")
    .update(JSON.stringify(canonicalPayload))
    .digest("hex");
}

export function validateRunbookDag(steps: RunbookStep[]): DagValidationResult {
  const errors: string[] = [];
  const stepMap = new Map<string, RunbookStep>();

  for (const step of steps) {
    if (stepMap.has(step.step_id)) {
      errors.push(`Duplicate step_id detected: "${step.step_id}"`);
    } else {
      stepMap.set(step.step_id, step);
    }
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const step of stepMap.values()) {
    inDegree.set(step.step_id, 0);
    dependents.set(step.step_id, []);
  }

  for (const step of stepMap.values()) {
    for (const depId of step.depends_on) {
      if (!stepMap.has(depId)) {
        errors.push(
          `Step "${step.step_id}" depends on unknown step_id "${depId}"`
        );
        continue;
      }
      if (depId === step.step_id) {
        errors.push(`Cycle detected: step "${step.step_id}" depends on itself`);
        continue;
      }
      inDegree.set(step.step_id, (inDegree.get(step.step_id) ?? 0) + 1);
      dependents.get(depId)?.push(step.step_id);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) {
      queue.push(id);
    }
  }

  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    topologicalOrder.push(current);
    for (const next of dependents.get(current) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
      }
    }
  }

  if (topologicalOrder.length !== stepMap.size) {
    errors.push("Cycle detected in runbook step dependencies");
  }

  return {
    valid: errors.length === 0,
    errors,
    topologicalOrder: errors.length === 0 ? topologicalOrder : [],
  };
}

export function createRunbook(input: {
  runbook_id: string;
  incident_id: string;
  version: number;
  steps: RunbookStep[];
  created_at?: string;
}): Runbook {
  const dag = validateRunbookDag(input.steps);
  if (!dag.valid) {
    throw new Error(`Invalid Runbook DAG: ${dag.errors.join("; ")}`);
  }

  const content_hash = computeRunbookHash({
    runbook_id: input.runbook_id,
    incident_id: input.incident_id,
    version: input.version,
    steps: input.steps,
  });

  return RunbookSchema.parse({
    runbook_id: input.runbook_id,
    incident_id: input.incident_id,
    version: input.version,
    content_hash,
    steps: input.steps,
    sandbox_test_result: null,
    review_status: {
      status: "PENDING",
      reviewer_comment: "",
      missing_checks: [],
      approved_hash: null,
      reviewed_at: null,
    },
    created_at: input.created_at ?? new Date().toISOString(),
  });
}

export function verifyRunbookIntegrity(
  runbook: Runbook,
  options: { requireApproved?: boolean } = {}
): IntegrityCheckResult {
  const errors: string[] = [];

  const parsed = RunbookSchema.safeParse(runbook);
  if (!parsed.success) {
    errors.push(`Schema validation failed: ${parsed.error.message}`);
    return { valid: false, errors };
  }

  const dag = validateRunbookDag(runbook.steps);
  if (!dag.valid) {
    errors.push(...dag.errors);
  }

  const expectedHash = computeRunbookHash({
    runbook_id: runbook.runbook_id,
    incident_id: runbook.incident_id,
    version: runbook.version,
    steps: runbook.steps,
  });

  if (runbook.content_hash !== expectedHash) {
    errors.push(
      `Content hash mismatch: expected ${expectedHash}, got ${runbook.content_hash}`
    );
  }

  if (options.requireApproved) {
    if (runbook.review_status.status !== "APPROVED") {
      errors.push(
        `Runbook must be APPROVED before execution (current: ${runbook.review_status.status})`
      );
    }
    if (runbook.review_status.approved_hash !== expectedHash) {
      errors.push(
        `Approval hash mismatch: approved_hash does not match verified content hash`
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
