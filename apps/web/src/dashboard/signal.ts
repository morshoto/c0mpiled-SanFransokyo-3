import type { HistoryPoint } from "../../../../packages/contracts/src/index.ts";

/**
 * Display-only shaping that makes simulation history read like field telemetry: sensors respond with
 * lag, readings carry slow drift plus fine jitter, and cumulative ledgers accrue at an uneven rate.
 * The simulation values themselves are untouched; noise is seeded by series id and tick, so every
 * viewer and every re-render draws the same curve.
 */
export interface SignalShape {
  /** First-order response time in simulated seconds. */
  lag?: number;
  /** Noise amplitude as a fraction of the reading. */
  noise?: number;
  /** Smallest magnitude the relative noise is scaled from, so near-zero readings still wiggle. */
  floor?: number;
  /** Monotonic series: jitter the accrual rate instead of the level, keeping start and end exact. */
  cumulative?: boolean;
  min?: number;
  max?: number;
}

function hash(text: string, salt: number): number {
  let value = 2166136261 ^ salt;
  for (let index = 0; index < text.length; index++) value = Math.imul(value ^ text.charCodeAt(index), 16777619);
  value ^= value >>> 13;
  value = Math.imul(value, 0x5bd1e995);
  value ^= value >>> 15;
  return (value >>> 0) / 4294967296;
}

/** Smooth drift plus per-sample jitter, roughly within [-1, 1]. */
export function wobble(id: string, tick: number, time: number): number {
  const phaseA = hash(id, 1) * Math.PI * 2;
  const phaseB = hash(id, 2) * Math.PI * 2;
  const drift = 0.5 * Math.sin(time * 0.37 + phaseA) + 0.3 * Math.sin(time * 1.9 + phaseB);
  const jitter = hash(id, tick + 7) * 2 - 1;
  return drift + 0.35 * jitter;
}

export function shapeSeries(id: string, history: readonly HistoryPoint[], raw: readonly number[], shape: SignalShape): number[] {
  if (raw.length < 2) return [...raw];
  const noise = shape.noise ?? 0;
  const clamp = (value: number) => Math.min(shape.max ?? Infinity, Math.max(shape.min ?? -Infinity, value));

  if (shape.cumulative) {
    const steps = raw.map((value, index) => (index ? Math.max(0, value - raw[index - 1]) : 0));
    const jittered = steps.map((step, index) => step * Math.max(0, 1 + noise * wobble(id, history[index].tick, history[index].time)));
    const target = raw[raw.length - 1] - raw[0];
    const total = jittered.reduce((sum, step) => sum + step, 0);
    const scale = total > 0 ? target / total : 0;
    let level = raw[0];
    return jittered.map((step) => (level += step * scale));
  }

  const out: number[] = [];
  let level = raw[0];
  for (let index = 0; index < raw.length; index++) {
    if (index && shape.lag) {
      const dt = Math.max(0, history[index].time - history[index - 1].time);
      level += (raw[index] - level) * (1 - Math.exp(-dt / shape.lag));
    } else {
      level = raw[index];
    }
    const scale = Math.max(Math.abs(level), shape.floor ?? 0);
    out.push(clamp(level + noise * scale * wobble(id, history[index].tick, history[index].time)));
  }
  return out;
}
