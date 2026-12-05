import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import {
  INTRO_BOOT_MS,
  INTRO_COUNTDOWN_MS,
  INTRO_EXIT_MS,
  INTRO_LINES,
  computeTypedLines,
  totalTypingMs,
} from "./intro-state.ts";
import type { IntroPhase } from "./intro-state.ts";

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function IntroBriefing({ onComplete }: { onComplete: () => void }) {
  const reducedMotion = prefersReducedMotion();
  const [phase, setPhase] = useState<IntroPhase>(() => (reducedMotion ? "COUNTDOWN" : "BOOT"));
  const [typingElapsedMs, setTypingElapsedMs] = useState<number>(() => (reducedMotion ? totalTypingMs() : 0));
  const [countdownElapsedMs, setCountdownElapsedMs] = useState(0);
  const completedRef = useRef(false);

  const finishImmediately = useCallback(() => {
    setPhase((current) => (current === "EXITING" || current === "DONE" ? current : "EXITING"));
  }, []);

  const revealAll = useCallback(() => {
    setTypingElapsedMs(totalTypingMs());
    setCountdownElapsedMs(0);
    setPhase("COUNTDOWN");
  }, []);

  const handleAdvance = useCallback(() => {
    if (phase === "BOOT" || phase === "TYPING") {
      revealAll();
    } else if (phase === "COUNTDOWN") {
      finishImmediately();
    }
  }, [finishImmediately, phase, revealAll]);

  useEffect(() => {
    if (phase !== "BOOT") return;
    const timer = window.setTimeout(() => setPhase("TYPING"), INTRO_BOOT_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    if (phase !== "TYPING") return;
    let frameId = 0;
    const startedAt = performance.now();
    const total = totalTypingMs();
    const tick = (now: number) => {
      const elapsed = now - startedAt;
      setTypingElapsedMs(elapsed);
      if (elapsed >= total) {
        setCountdownElapsedMs(0);
        setPhase("COUNTDOWN");
        return;
      }
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  }, [phase]);

  useEffect(() => {
    if (phase !== "COUNTDOWN") return;
    let frameId = 0;
    const startedAt = performance.now();
    const tick = (now: number) => {
      const elapsed = Math.min(INTRO_COUNTDOWN_MS, now - startedAt);
      setCountdownElapsedMs(elapsed);
      if (elapsed >= INTRO_COUNTDOWN_MS) {
        setPhase("EXITING");
        return;
      }
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  }, [phase]);

  useEffect(() => {
    if (phase !== "EXITING") return;
    const delay = reducedMotion ? 0 : INTRO_EXIT_MS;
    const timer = window.setTimeout(() => {
      setPhase("DONE");
      if (!completedRef.current) {
        completedRef.current = true;
        onComplete();
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [onComplete, phase, reducedMotion]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finishImmediately();
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        handleAdvance();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [finishImmediately, handleAdvance]);

  if (phase === "DONE") return null;

  const typed = computeTypedLines(phase === "BOOT" ? 0 : typingElapsedMs, INTRO_LINES);
  const secondsLeft = Math.max(1, Math.ceil((INTRO_COUNTDOWN_MS - countdownElapsedMs) / 1000));
  const progressRatio = phase === "COUNTDOWN" ? Math.min(1, countdownElapsedMs / INTRO_COUNTDOWN_MS) : 0;

  const onSkipClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    finishImmediately();
  };

  return (
    <div
      className={`intro-overlay${phase === "EXITING" ? " is-exiting" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label="Mission briefing"
      onClick={handleAdvance}
    >
      <div className="intro-topbar">
        <span className="intro-tag">
          <i className="status-dot" aria-hidden="true" />
          ORBIT FOUNDRY // MISSION BRIEFING
        </span>
        <button type="button" className="intro-skip" onClick={onSkipClick}>
          Skip briefing <span>ESC</span>
        </button>
      </div>

      <div className="intro-stage">
        <div className="intro-terminal" aria-live="polite">
          {typed.lines.map((line, index) => {
            const showLine = phase === "BOOT" ? index === 0 : line.visibleText.length > 0 || line.active;
            if (!showLine) return null;
            const showCursor = (phase === "BOOT" && index === 0)
              || (phase === "TYPING" && line.active)
              || (phase === "COUNTDOWN" && index === typed.lines.length - 1);
            return (
              <p key={line.id} className={`intro-line tone-${line.tone}`}>
                <span>{line.visibleText}</span>
                {showCursor && <span className="intro-cursor" aria-hidden="true" />}
              </p>
            );
          })}
        </div>

        <div className="intro-footer">
          {phase === "COUNTDOWN" ? (
            <>
              <div className="intro-countdown-row">
                <span>Entering Lunar Operations in {secondsLeft}s</span>
                <span>Click anywhere or press Enter</span>
              </div>
              <div className="intro-progress-track" aria-hidden="true">
                <div className="intro-progress-fill" style={{ width: `${progressRatio * 100}%` }} />
              </div>
            </>
          ) : (
            <p className="intro-hint">
              {phase === "BOOT"
                ? "Initializing lunar telemetry link…"
                : "Click or press Space to reveal · Esc to skip"}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
