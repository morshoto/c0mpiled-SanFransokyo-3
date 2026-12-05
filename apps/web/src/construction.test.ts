import { describe, expect, it } from "vitest";
import { BUILD_DURATION, BUILD_FLOORS, buildLabel, buildStart, buildState, raisedHeight } from "./construction.ts";

describe("autonomous construction timeline", () => {
  it("moves each site through survey, raise and commissioning in order", () => {
    const start = buildStart(2);
    expect(buildState(2, start - 1).stage).toBe("planned");
    expect(buildState(2, start + 1).stage).toBe("survey");
    expect(buildState(2, start + BUILD_DURATION * 0.5).stage).toBe("raise");
    expect(buildState(2, start + BUILD_DURATION * 0.95).stage).toBe("finish");
    expect(buildState(2, start + BUILD_DURATION + 1).stage).toBe("built");
  });

  it("keeps two sites under way at once", () => {
    const time = buildStart(3) + 1;
    const active = [0, 1, 2, 3, 4, 5].filter((index) => !["planned", "built"].includes(buildState(index, time).stage));
    expect(active).toEqual([2, 3]);
  });

  it("raises the structure floor by floor up to full height", () => {
    expect(raisedHeight(0)).toBe(0);
    expect(raisedHeight(1)).toBe(1);
    expect(raisedHeight(1.5 / BUILD_FLOORS)).toBeCloseTo(1 / BUILD_FLOORS);
    const samples = Array.from({ length: 101 }, (_, index) => raisedHeight(index / 100));
    expect(samples.every((value, index) => !index || value >= samples[index - 1])).toBe(true);
  });

  it("labels only active sites", () => {
    expect(buildLabel(buildState(0, 0))).toBeNull();
    expect(buildLabel(buildState(0, buildStart(0) + BUILD_DURATION / 2))).toBe("Building · 50%");
    expect(buildLabel(buildState(0, buildStart(0) + BUILD_DURATION * 2))).toBeNull();
  });
});
