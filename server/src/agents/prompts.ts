import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = resolve(CURRENT_DIR, "../../prompts");

export const AGENT_PROMPT_FILES = {
  TRIAGE: "triage.md",
  THERMAL: "thermal.md",
  GRID: "grid.md",
  CARGO: "cargo.md",
  INSPECTOR: "inspector.md",
  PLANNER: "planner.md",
  ADAPTIVE_REPLAN: "adaptive-replan.md",
  REVIEWER: "reviewer.md",
  COMMANDER: "commander.md",
} as const;

export type AgentPromptRole = keyof typeof AGENT_PROMPT_FILES;

export function resolvePromptPath(fileName: string): string {
  return resolve(PROMPTS_DIR, fileName);
}

export function loadPromptFile(fileName: string): string {
  const filePath = resolvePromptPath(fileName);
  return readFileSync(filePath, "utf-8").trim();
}

export function loadAgentPrompt(role: AgentPromptRole): string {
  return loadPromptFile(AGENT_PROMPT_FILES[role]);
}

export const AGENT_INSTRUCTIONS: Record<AgentPromptRole, string> = {
  TRIAGE: loadAgentPrompt("TRIAGE"),
  THERMAL: loadAgentPrompt("THERMAL"),
  GRID: loadAgentPrompt("GRID"),
  CARGO: loadAgentPrompt("CARGO"),
  INSPECTOR: loadAgentPrompt("INSPECTOR"),
  PLANNER: loadAgentPrompt("PLANNER"),
  ADAPTIVE_REPLAN: loadAgentPrompt("ADAPTIVE_REPLAN"),
  REVIEWER: loadAgentPrompt("REVIEWER"),
  COMMANDER: loadAgentPrompt("COMMANDER"),
};
