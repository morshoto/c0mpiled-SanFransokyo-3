import { describe, expect, it } from "vitest";
import type { PlanArtifact } from "../../../packages/contracts/src/index.ts";
import { assemblePlan, builtInDraft } from "../../../packages/factory/src/index.ts";
import { advanceWorld, snapshot } from "../../../packages/sim/src/index.ts";
import { toolSchemas } from "./openai.ts";
import { createState, matchesReviewSelection, reviewInputKey } from "./state.ts";

function fixture(): PlanArtifact {
  const { world } = createState("LIVE AI");
  let observation = snapshot(world);
  while (!observation.incident && observation.tick < 1200) {
    advanceWorld(world);
    observation = snapshot(world);
  }
  const plan = assemblePlan(builtInDraft(observation), observation, 3);
  return {
    plan, phase: "IN_REVIEW", hash: "a".repeat(64), reportHash: "b".repeat(64),
    report: null, author: "planner", approval: null, steps: {}, reason: null,
  };
}

describe("LIVE approval tool selection", () => {
  it("resolves a version to both digests pinned to the assigned reviewer turn", () => {
    const artifact = fixture();
    const assignment = reviewInputKey(artifact);
    const selection = toolSchemas.approve_plan.parse({ reviewVersion: 3, reason: "Passing baseline and perturbation evidence" });
    expect(matchesReviewSelection(artifact, assignment, selection, true)).toBe(true);
    expect(matchesReviewSelection({ ...artifact, reportHash: "c".repeat(64) }, assignment, selection, true)).toBe(false);
    expect(matchesReviewSelection(artifact, assignment, { ...selection, reviewVersion: 2 }, true)).toBe(false);
    expect(matchesReviewSelection({ ...artifact, phase: "TESTED" }, assignment, selection, true)).toBe(false);
  });

  it("preserves approval from existing sessions only with both exact digests", () => {
    const artifact = fixture();
    const oldAssignment = `${artifact.hash}:review`;
    const selection = toolSchemas.approve_plan.parse({ planHash: artifact.hash, reportHash: artifact.reportHash, reason: "Verified the findings" });
    expect(matchesReviewSelection(artifact, oldAssignment, selection, true)).toBe(true);
    expect(matchesReviewSelection(artifact, oldAssignment, { planHash: artifact.hash }, true)).toBe(false);
    expect(matchesReviewSelection(artifact, "setup", selection, true)).toBe(false);
  });
});
