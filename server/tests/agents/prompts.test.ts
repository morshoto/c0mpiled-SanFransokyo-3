import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AGENT_INSTRUCTIONS,
  AGENT_PROMPT_FILES,
  loadAgentPrompt,
  resolvePromptPath,
  type AgentPromptRole,
} from "../../src/agents/prompts.js";

describe("Phase 1: Separate Markdown Agent Prompt Files", () => {
  const roles: AgentPromptRole[] = [
    "TRIAGE",
    "THERMAL",
    "GRID",
    "CARGO",
    "INSPECTOR",
    "PLANNER",
    "ADAPTIVE_REPLAN",
    "REVIEWER",
    "COMMANDER",
  ];

  it("stores each agent prompt in its own markdown file under server/prompts/", () => {
    for (const role of roles) {
      const filePath = resolvePromptPath(AGENT_PROMPT_FILES[role]);
      expect(filePath.endsWith(".md")).toBe(true);
      expect(existsSync(filePath)).toBe(true);
    }
  });

  it("loads non-empty markdown instructions for every role and exposes AGENT_INSTRUCTIONS", () => {
    for (const role of roles) {
      const loaded = loadAgentPrompt(role);
      expect(loaded.length).toBeGreaterThan(30);
      expect(AGENT_INSTRUCTIONS[role]).toBe(loaded);
    }
  });
});
