export type IntroPhase = "BOOT" | "TYPING" | "COUNTDOWN" | "EXITING" | "DONE";

export interface IntroLine {
  id: string;
  tone: "eyebrow" | "lead" | "body" | "mission";
  text: string;
  msPerChar: number;
  pauseAfterMs: number;
}

export const INTRO_BOOT_MS = 400;
export const INTRO_COUNTDOWN_MS = 4_000;
export const INTRO_EXIT_MS = 600;

export const INTRO_LINES: readonly IntroLine[] = [
  {
    id: "era",
    tone: "eyebrow",
    text: "YEAR 203X // LUNAR SURFACE OPERATIONS",
    msPerChar: 22,
    pauseAfterMs: 320,
  },
  {
    id: "context",
    tone: "lead",
    text: "Humanity is building permanent Artemis-era lunar bases, autonomous ice-mining fleets, and deep-space optical relays.",
    msPerChar: 20,
    pauseAfterMs: 360,
  },
  {
    id: "constraint",
    tone: "body",
    text: "This is not Earth cloud. A 2.6-second Earth-Moon round-trip delay and narrow downlinks make remote compute physically impossible.",
    msPerChar: 20,
    pauseAfterMs: 360,
  },
  {
    id: "mission",
    tone: "mission",
    text: "ORBIT FOUNDRY operates the Lunar Edge & Power Outpost — autonomous edge compute, thermal control, and robotic FRU maintenance built for the Moon.",
    msPerChar: 20,
    pauseAfterMs: 0,
  },
];

export function shouldShowIntro(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.get("skipIntro") !== "1";
}

export function totalTypingMs(lines: readonly IntroLine[] = INTRO_LINES): number {
  return lines.reduce((sum, line) => sum + line.text.length * line.msPerChar + line.pauseAfterMs, 0);
}

export interface TypedLineView {
  id: string;
  tone: IntroLine["tone"];
  visibleText: string;
  complete: boolean;
  active: boolean;
}

export function computeTypedLines(
  elapsedMs: number,
  lines: readonly IntroLine[] = INTRO_LINES,
): { lines: TypedLineView[]; done: boolean } {
  let remaining = Math.max(0, elapsedMs);
  const views: TypedLineView[] = [];
  let activeAssigned = false;

  for (const line of lines) {
    const typingDuration = line.text.length * line.msPerChar;
    if (remaining >= typingDuration + line.pauseAfterMs) {
      views.push({ id: line.id, tone: line.tone, visibleText: line.text, complete: true, active: false });
      remaining -= typingDuration + line.pauseAfterMs;
      continue;
    }
    const chars = Math.min(line.text.length, Math.floor(remaining / line.msPerChar));
    views.push({
      id: line.id,
      tone: line.tone,
      visibleText: line.text.slice(0, chars),
      complete: chars >= line.text.length,
      active: !activeAssigned,
    });
    activeAssigned = true;
    remaining = 0;
  }

  const done = views.every((view) => view.complete) && elapsedMs >= totalTypingMs(lines);
  return { lines: views, done };
}
