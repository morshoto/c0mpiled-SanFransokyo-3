import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { runDecision, runProviderTurn, providerError, type AiEnvironment } from "../apps/server/src/openai.ts";
import { createWorld, advanceWorld, snapshot } from "../packages/sim/src/index.ts";
import { DEFAULT_SEED } from "../packages/contracts/src/index.ts";

const file = existsSync(".dev.vars") ? parseEnv(readFileSync(".dev.vars", "utf8")) : {};
const env: AiEnvironment = { ...file, ...process.env };
if (!env.OPENAI_API_KEY) {
  console.error("No OpenAI project key is configured.");
  process.exit(1);
}

try {
  const simulationId = "smoke-" + crypto.randomUUID();
  let sessionId: string | null = null;
  await runProviderTurn(env, {
    id: crypto.randomUUID(), simulationId, role: "INSPECTOR", input: "Reply briefly to confirm this independent simulation session. Do not call any tools.",
    sessionId: null, phase: "queued",
  }, {
    isCurrent: () => true,
    saveSession: (id) => { sessionId = id; },
    dispatch: async () => ({ ok: false, error: "No action is permitted during setup." }),
  });
  if (!sessionId) throw new Error("No Managed Agents session ID was observed.");
  const world = createWorld(DEFAULT_SEED, simulationId);
  for (let i = 0; i < 500 && !snapshot(world).incident; i += 1) advanceWorld(world);
  const { evidence } = await runDecision(env, snapshot(world));
  console.log(JSON.stringify({ managedAgents: "confirmed", decisions: evidence.status, category: evidence.category, model: "gpt-6-luna" }));
} catch (error) {
  console.error(providerError(error));
  process.exitCode = 1;
}
