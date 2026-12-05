import { describe, expect, it } from "vitest";
import type { HistoryPoint } from "../../../../packages/contracts/src/index.ts";
import { shapeSeries } from "./signal.ts";

const history = Array.from({ length: 40 }, (_, index) => ({ tick: index * 5, time: index * 1.25 })) as unknown as HistoryPoint[];
const step = history.map((_, index) => (index < 10 ? 300 : 120));

describe("display signal shaping", () => {
  it("turns an instant step into a gradual response and is the same on every render", () => {
    const shaped = shapeSeries("served", history, step, { lag: 2.5 });
    expect(shaped[10]).toBeGreaterThan(120);
    expect(shaped[10]).toBeLessThan(300);
    expect(shaped.at(-1)).toBeCloseTo(120, 0);
    expect(shapeSeries("served", history, step, { lag: 2.5, noise: 0.02 })).toEqual(shapeSeries("served", history, step, { lag: 2.5, noise: 0.02 }));
  });

  it("adds bounded noise that varies between samples", () => {
    const flat = history.map(() => 200);
    const shaped = shapeSeries("load", history, flat, { noise: 0.02 });
    expect(new Set(shaped.map((value) => value.toFixed(3))).size).toBeGreaterThan(10);
    expect(Math.max(...shaped.map((value) => Math.abs(value - 200)))).toBeLessThanOrEqual(200 * 0.02 * 1.2);
  });

  it("keeps cumulative series monotonic with exact start and end", () => {
    const ledger = history.map((_, index) => index * 0.8);
    const shaped = shapeSeries("revenue", history, ledger, { cumulative: true, noise: 0.5 });
    expect(shaped[0]).toBe(0);
    expect(shaped.at(-1)).toBeCloseTo(ledger.at(-1)!, 9);
    expect(shaped.every((value, index) => !index || value >= shaped[index - 1])).toBe(true);
    expect(shaped.some((value, index) => Math.abs(value - ledger[index]) > 0.05)).toBe(true);
  });

  it("respects bounds", () => {
    const full = history.map(() => 100);
    expect(Math.max(...shapeSeries("fulfillment", history, full, { noise: 0.05, max: 100 }))).toBeLessThanOrEqual(100);
  });
});
