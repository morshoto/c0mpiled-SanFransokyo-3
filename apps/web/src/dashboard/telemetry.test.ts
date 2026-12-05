import { describe, expect, it } from "vitest";
import { ROLES, TICK_SECONDS } from "../../../../packages/contracts/src/index.ts";
import type { Frame, HistoryPoint, Metrics } from "../../../../packages/contracts/src/index.ts";
import { createWorld, snapshot } from "../../../../packages/sim/src/index.ts";
import { stableUsd } from "../format.ts";
import {
  SLO_BUDGET_SECONDS,
  classifyNotice,
  computeNetworkSummary,
  computeRecoveryEconomics,
  computeSeriesStats,
  computeSloSummary,
  evaluateAlertPolicies,
  extractChartAnnotations,
  filterHistoryByWindow,
  findNearestHistoryIndex,
  fulfillmentTone,
} from "./telemetry.ts";

function makeFrame(overrides?: {
  metrics?: Partial<Metrics>;
  simTime?: number;
  incident?: Frame["world"]["incident"];
  trace?: Frame["trace"];
  aiErrors?: number;
  coolingDown?: boolean;
}): Frame {
  const world = snapshot(createWorld(20261205, "test-sim", true));
  world.simTime = overrides?.simTime ?? 120;
  Object.assign(world.metrics, {
    demand: 200,
    served: 200,
    solarWatts: 280_000,
    demandWatts: 250_000,
    batteryJoules: 200_000_000,
    maxKelvin: 325,
    protectedLoad: true,
    outageSeconds: 0,
    ...(overrides?.metrics ?? {}),
  });
  if (overrides?.incident !== undefined) {
    world.incident = overrides.incident;
  }
  if (overrides?.coolingDown) {
    for (const edge of world.network) {
      if (edge.kind === "cooling") edge.active = false;
    }
  }
  return {
    schemaVersion: 1,
    seq: 1,
    mode: "RULES",
    speed: 1,
    world,
    plan: null,
    previousPlans: [],
    evidence: null,
    roles: ROLES.map((role) => ({ role, session: null, status: "idle", detail: "Ready" })),
    ai: {
      calls: 4,
      errors: overrides?.aiErrors ?? 0,
      inputTokens: 1200,
      outputTokens: 320,
      costUsd: 0.01,
      lastLatencyMs: 420,
      ready: true,
      detail: "Nominal",
    },
    trace: overrides?.trace ?? [],
    history: [],
    comparison: null,
    replayAvailable: false,
    message: null,
  };
}

function makeHistory(times: number[]): HistoryPoint[] {
  const base = makeFrame().world.metrics;
  return times.map((time, index) => ({
    tick: Math.round(time / TICK_SECONDS),
    time,
    metrics: { ...base, served: 180 + index * 5 },
  }));
}

describe("dashboard telemetry helpers", () => {
  it("filters history by time window while keeping at least two points", () => {
    const history = makeHistory([0, 10, 20, 40, 80, 120]);
    expect(filterHistoryByWindow(history, "all")).toHaveLength(6);
    expect(filterHistoryByWindow(history, 60).map((p) => p.time)).toEqual([80, 120]);
    expect(filterHistoryByWindow(history, 30).map((p) => p.time)).toEqual([80, 120]);
  });

  it("computes series stats accurately", () => {
    expect(computeSeriesStats([])).toBeNull();
    expect(computeSeriesStats([10, 25, 15, 30])).toEqual({
      current: 30,
      min: 10,
      avg: 20,
      max: 30,
    });
  });

  it("finds the nearest history sample for a target timestamp", () => {
    const history = makeHistory([0, 10, 20, 35]);
    expect(findNearestHistoryIndex([], 5)).toBe(-1);
    expect(findNearestHistoryIndex(history, 14)).toBe(1);
    expect(findNearestHistoryIndex(history, 16)).toBe(2);
    expect(findNearestHistoryIndex(history, 999)).toBe(3);
  });

  it("computes SLO availability and error budget burn states", () => {
    const healthy = computeSloSummary(makeFrame({ simTime: 100, metrics: { outageSeconds: 0, served: 200, demand: 200 } }));
    expect(healthy.availability).toBe(1);
    expect(healthy.burnState).toBe("healthy");
    expect(healthy.budgetRemainingRatio).toBe(1);

    const burning = computeSloSummary(makeFrame({ simTime: 100, metrics: { outageSeconds: 12, served: 100, demand: 200 } }));
    expect(burning.availability).toBeCloseTo(0.88, 4);
    expect(burning.burnState).toBe("burning");
    expect(burning.budgetRemainingSeconds).toBeCloseTo(SLO_BUDGET_SECONDS - 12, 4);

    const exhausted = computeSloSummary(makeFrame({ simTime: 100, metrics: { outageSeconds: SLO_BUDGET_SECONDS + 4 } }));
    expect(exhausted.burnState).toBe("exhausted");
    expect(exhausted.budgetRemainingRatio).toBe(0);
  });

  it("evaluates alert policies across nominal and incident states", () => {
    const nominal = evaluateAlertPolicies(makeFrame());
    expect(nominal.every((policy) => policy.severity === "ok")).toBe(true);

    const incidentFrame = makeFrame({
      metrics: {
        maxKelvin: 350, // ~76.85 °C (throttled)
        served: 90,
        demand: 200,
        protectedLoad: false,
        batteryJoules: 20_000_000, // < 20%
      },
      incident: {
        id: "inc-1",
        targetId: "pump-alpha",
        detectedTick: 50,
        status: "diagnosed",
        baselineDemand: 200,
        contractIds: ["contract-1"],
        observations: [],
      },
      coolingDown: true,
      aiErrors: 2,
    });
    const alerts = evaluateAlertPolicies(incidentFrame);
    const byId = new Map(alerts.map((policy) => [policy.id, policy]));
    expect(byId.get("thermal-envelope")?.severity).toBe("firing");
    expect(byId.get("compute-sla")?.severity).toBe("firing");
    expect(byId.get("cooling-integrity")?.severity).toBe("firing");
    expect(byId.get("habitat-priority")?.severity).toBe("firing");
    expect(byId.get("battery-reserve")?.severity).toBe("firing");
    expect(byId.get("fleet-and-agents")?.severity).toBe("warning");
    // Firing policies sorted first
    expect(alerts[0].severity).toBe("firing");
  });

  it("extracts and deduplicates timeline annotations and summarizes network edges", () => {
    const frame = makeFrame({
      incident: {
        id: "inc-1",
        targetId: "pump-alpha",
        detectedTick: 50,
        status: "recovered",
        baselineDemand: 200,
        contractIds: ["contract-1"],
        observations: [],
      },
      trace: [
        { id: 1, tick: 70, kind: "world", label: "protection", detail: "Compute A thermal protection: throttled at 344.2 K" },
        { id: 2, tick: 110, kind: "factory", label: "Runbook approved", detail: "Approved v2" },
        { id: 3, tick: 250, kind: "world", label: "recovered", detail: "Service restored" },
      ],
    });
    const notes = extractChartAnnotations(frame);
    expect(notes.map((n) => n.label)).toEqual(["Incident", "Throttle", "Approved", "Recovered"]);

    const net = computeNetworkSummary(frame);
    expect(net.map((n) => n.kind)).toEqual(["power", "cooling", "communications"]);
    expect(net.every((n) => n.total > 0)).toBe(true);
  });

  it("formats stable currency and evaluates fulfillment tone & notice severity", () => {
    expect(stableUsd(8.9)).toBe("$8.90");
    expect(stableUsd(14.01)).toBe("$14.01");
    expect(stableUsd(1250)).toBe("$1.25K");

    expect(fulfillmentTone(undefined)).toBe("neutral");
    expect(fulfillmentTone(1)).toBe("good");
    expect(fulfillmentTone(0.9)).toBe("warn");
    expect(fulfillmentTone(0.399)).toBe("alert");

    const anomaly = makeFrame();
    anomaly.message = "Cooling anomaly detected. Localizing the fault.";
    expect(classifyNotice(anomaly)).toEqual({ tone: "alert", action: "factory" });

    const fixture = makeFrame();
    fixture.message = "RULES test fixture: Step dependencies contain a cycle";
    expect(classifyNotice(fixture)).toEqual({ tone: "warning", action: "factory" });

    const done = makeFrame();
    done.speed = 0;
    done.replayAvailable = true;
    done.message = "Recovery evidence saved. Replay is available.";
    expect(classifyNotice(done)).toEqual({ tone: "success", action: "replay" });
  });

  it("computes lunar edge FRU payback and 24h avoided outage loss from comparison data", () => {
    const base = makeFrame();
    expect(computeRecoveryEconomics(base)).toBeNull();

    const recovered = makeFrame();
    recovered.comparison = {
      outageSeconds: 96.2,
      unservedHours: 4.2,
      repairCostUsd: 4_800,
      revenueDeltaUsd: 75.6,
    };
    const economics = computeRecoveryEconomics(recovered)!;
    expect(economics.avoidedRevenueUsd).toBeCloseTo(75.6, 4);
    expect(economics.avoidedCreditsUsd).toBeCloseTo(50.4, 4);
    expect(economics.windowAvoidedLossUsd).toBeCloseTo(126.0, 4);
    expect(economics.avoidedLossPerHourUsd).toBeGreaterThan(4_500);
    expect(economics.avoided24hLossUsd).toBeGreaterThan(100_000);
    expect(economics.paybackMinutes).toBeGreaterThan(45);
    expect(economics.paybackMinutes).toBeLessThan(75);
    expect(economics.roi24hMultiple).toBeGreaterThan(20);
  });
});
