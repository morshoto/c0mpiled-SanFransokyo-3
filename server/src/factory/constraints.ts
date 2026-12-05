import { z } from "zod";
import {
  OperatorConstraintSchema,
  OperatorPriorityModeSchema,
  type OperatorConstraint,
  type OperatorPriorityMode,
} from "../domain/index.js";

export const CreateConstraintInputSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("MIN_BATTERY_RESERVE_PCT"),
    value: z.number().min(0).max(95),
    note: z.string().optional(),
    created_by: z.enum(["OPERATOR", "COMMANDER_AGENT", "SYSTEM"]).optional(),
  }),
  z.object({
    type: z.literal("MAX_REENERGIZE_STAGE_PCT"),
    value: z.number().min(25).max(100),
    note: z.string().optional(),
    created_by: z.enum(["OPERATOR", "COMMANDER_AGENT", "SYSTEM"]).optional(),
  }),
  z.object({
    type: z.literal("REQUIRE_HUMAN_APPROVAL"),
    value: z.boolean(),
    note: z.string().optional(),
    created_by: z.enum(["OPERATOR", "COMMANDER_AGENT", "SYSTEM"]).optional(),
  }),
  z.object({
    type: z.literal("PRIORITY_MODE"),
    value: OperatorPriorityModeSchema,
    note: z.string().optional(),
    created_by: z.enum(["OPERATOR", "COMMANDER_AGENT", "SYSTEM"]).optional(),
  }),
]);
export type CreateConstraintInput = z.infer<typeof CreateConstraintInputSchema>;

export function resolveMinBatteryConstraint(
  constraints: OperatorConstraint[]
): number | null {
  const values = constraints
    .filter(
      (c) => c.type === "MIN_BATTERY_RESERVE_PCT" && typeof c.value === "number"
    )
    .map((c) => c.value as number);
  if (values.length === 0) return null;
  return Math.max(...values);
}

export function resolveMaxStagePctConstraint(
  constraints: OperatorConstraint[]
): number | null {
  const values = constraints
    .filter(
      (c) =>
        c.type === "MAX_REENERGIZE_STAGE_PCT" && typeof c.value === "number"
    )
    .map((c) => c.value as number);
  if (values.length === 0) return null;
  return Math.min(...values);
}

export function resolveHumanApprovalConstraint(
  constraints: OperatorConstraint[]
): boolean {
  const entries = constraints.filter(
    (c) => c.type === "REQUIRE_HUMAN_APPROVAL" && typeof c.value === "boolean"
  );
  if (entries.length === 0) return false;
  return Boolean(entries[entries.length - 1]!.value);
}

export function resolvePriorityModeConstraint(
  constraints: OperatorConstraint[]
): OperatorPriorityMode | null {
  const entries = constraints.filter(
    (c) => c.type === "PRIORITY_MODE" && typeof c.value === "string"
  );
  if (entries.length === 0) return null;
  return entries[entries.length - 1]!.value as OperatorPriorityMode;
}

export class PolicyConstraintStore {
  private constraints: OperatorConstraint[] = [];
  private seq = 0;

  list(): OperatorConstraint[] {
    return this.constraints.map((c) => ({ ...c }));
  }

  add(rawInput: CreateConstraintInput): OperatorConstraint {
    const input = CreateConstraintInputSchema.parse(rawInput);
    this.seq += 1;
    const constraint = OperatorConstraintSchema.parse({
      id: `constraint-${this.seq}`,
      type: input.type,
      value: input.value,
      note: input.note ?? "",
      created_at: new Date().toISOString(),
      created_by: input.created_by ?? "OPERATOR",
    });
    this.constraints.push(constraint);
    return { ...constraint };
  }

  remove(id: string): boolean {
    const idx = this.constraints.findIndex((c) => c.id === id);
    if (idx === -1) return false;
    this.constraints.splice(idx, 1);
    return true;
  }

  clear(): void {
    this.constraints = [];
  }

  getMinBatteryReservePct(): number | null {
    return resolveMinBatteryConstraint(this.constraints);
  }

  getMaxReenergizeStagePct(): number | null {
    return resolveMaxStagePctConstraint(this.constraints);
  }

  isHumanApprovalRequired(): boolean {
    return resolveHumanApprovalConstraint(this.constraints);
  }

  getPriorityMode(): OperatorPriorityMode | null {
    return resolvePriorityModeConstraint(this.constraints);
  }
}
