import { describe, expect, it } from "vitest";
import { INTRO_LINES, computeTypedLines, shouldShowIntro, totalTypingMs } from "./intro-state.ts";

describe("mission briefing intro state", () => {
  it("shows by default and skips only when ?skipIntro=1 is present", () => {
    expect(shouldShowIntro("")).toBe(true);
    expect(shouldShowIntro("?mode=RULES")).toBe(true);
    expect(shouldShowIntro("?skipIntro=0")).toBe(true);
    expect(shouldShowIntro("?skipIntro=1")).toBe(false);
    expect(shouldShowIntro("?mode=RULES&skipIntro=1")).toBe(false);
  });

  it("types lines sequentially with pauses and marks completion accurately", () => {
    const start = computeTypedLines(0);
    expect(start.done).toBe(false);
    expect(start.lines[0]).toMatchObject({ id: INTRO_LINES[0].id, visibleText: "", active: true, complete: false });
    expect(start.lines.slice(1).every((line) => line.visibleText === "" && !line.active)).toBe(true);

    const first = INTRO_LINES[0];
    const midFirst = computeTypedLines(first.msPerChar * 4);
    expect(midFirst.lines[0].visibleText).toBe(first.text.slice(0, 4));
    expect(midFirst.lines[0].active).toBe(true);
    expect(midFirst.lines[1].visibleText).toBe("");

    const duringFirstPause = computeTypedLines(first.text.length * first.msPerChar + 100);
    expect(duringFirstPause.lines[0].visibleText).toBe(first.text);
    expect(duringFirstPause.lines[0].complete).toBe(true);
    expect(duringFirstPause.lines[1].visibleText).toBe("");

    const intoSecond = computeTypedLines(first.text.length * first.msPerChar + first.pauseAfterMs + INTRO_LINES[1].msPerChar * 8);
    expect(intoSecond.lines[0].complete).toBe(true);
    expect(intoSecond.lines[1].visibleText).toBe(INTRO_LINES[1].text.slice(0, 8));
    expect(intoSecond.lines[1].active).toBe(true);

    const finished = computeTypedLines(totalTypingMs());
    expect(finished.done).toBe(true);
    expect(finished.lines.every((line, index) => line.visibleText === INTRO_LINES[index].text && line.complete && !line.active)).toBe(true);
  });
});
