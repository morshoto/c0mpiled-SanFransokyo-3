/**
 * Timeline for the autonomous build-out of the expansion sites. Builder drones raise one site after
 * another, two at a time, on simulation time: every viewer sees the same stage, construction pauses
 * with the run, and a reset starts the campus over from bare ground.
 */

export type BuildStage = "planned" | "survey" | "raise" | "finish" | "built";

export interface BuildState {
  stage: BuildStage;
  /** 0 → 1 across the whole job. */
  progress: number;
  /** 0 → 1 inside the current stage. */
  local: number;
  /** Seconds of simulation time since this job started (negative before it starts). */
  since: number;
}

/** Seconds of simulation time before the first site is surveyed. */
export const BUILD_START = 4;
/** Seconds one site takes from survey to handover. */
export const BUILD_DURATION = 26;
/** Seconds between consecutive site starts, so two sites are under way at once. */
export const BUILD_STAGGER = 13;

const SURVEY_END = 0.15;
const RAISE_END = 0.88;

export function buildStart(index: number): number {
  return BUILD_START + index * BUILD_STAGGER;
}

export function buildState(index: number, simTime: number): BuildState {
  const since = simTime - buildStart(index);
  const progress = Math.min(1, Math.max(0, since / BUILD_DURATION));
  if (since < 0) return { stage: "planned", progress: 0, local: 0, since };
  if (progress >= 1) return { stage: "built", progress: 1, local: 1, since };
  if (progress < SURVEY_END) return { stage: "survey", progress, local: progress / SURVEY_END, since };
  if (progress < RAISE_END) return { stage: "raise", progress, local: (progress - SURVEY_END) / (RAISE_END - SURVEY_END), since };
  return { stage: "finish", progress, local: (progress - RAISE_END) / (1 - RAISE_END), since };
}

/** Floors a structure is laid in; height grows floor by floor with a short ease on each lift. */
export const BUILD_FLOORS = 6;

/** Visible height fraction of the structure for a raise-stage local progress. */
export function raisedHeight(local: number): number {
  const scaled = Math.min(1, Math.max(0, local)) * BUILD_FLOORS;
  const floor = Math.floor(scaled);
  const lift = scaled - floor;
  const eased = lift < 0.6 ? 0 : (lift - 0.6) / 0.4;
  return Math.min(1, (floor + eased * eased * (3 - 2 * eased)) / BUILD_FLOORS);
}

export function buildLabel(state: BuildState): string | null {
  switch (state.stage) {
    case "survey": return "Surveying site";
    case "raise": return `Building · ${Math.round(state.progress * 100)}%`;
    case "finish": return "Commissioning";
    default: return null;
  }
}
