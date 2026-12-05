import { Agent, run, tool, type FunctionTool } from "@openai/agents";
import { z } from "zod";
import {
  AgentRoleSchema,
  OperatorConstraintTypeSchema,
  OperatorPriorityModeSchema,
  type AgentRole,
  type ChatMessage,
  type ChatToolCallSummary,
  type ExecutionMode,
  type OperatorConstraint,
  type PipelineStage,
  type Runbook,
  type WorldState,
} from "../domain/index.js";
import type { CreateConstraintInput } from "../factory/constraints.js";
import { AGENT_INSTRUCTIONS } from "./prompts.js";
import {
  createFactoryToolHandlers,
  createFactoryTools,
  type AgentTraceCallbacks,
} from "./tools.js";

export const CommanderReplyOutputSchema = z.object({
  reply: z.string().min(1),
  summary_note: z.string(),
});

export interface CommanderLiveRequest {
  agentName: string;
  model: string;
  instructions: string;
  prompt: string;
  tools?: FunctionTool<any, any, any>[];
}

export type CommanderLiveRunner = (
  req: CommanderLiveRequest
) => Promise<{ reply: string; summary_note?: string }>;

export interface CommanderActionHooks {
  addConstraint: (input: CreateConstraintInput) => OperatorConstraint;
  setHumanApprovalGate: (enabled: boolean, note?: string) => OperatorConstraint;
  requestReplan: (
    instruction: string
  ) => Promise<{ triggered: boolean; detail: string; runbook_id?: string }>;
}

export interface CommanderRespondInput {
  mode: ExecutionMode;
  message: string;
  world: WorldState;
  pipelineStage: PipelineStage;
  runbooks: Runbook[];
  constraints: OperatorConstraint[];
  actions: CommanderActionHooks;
  trace?: AgentTraceCallbacks;
}

export interface CommanderAgentOptions {
  apiKey?: string;
  model?: string;
  liveRunner?: CommanderLiveRunner;
}

async function defaultCommanderLiveRunner(
  req: CommanderLiveRequest
): Promise<{ reply: string; summary_note?: string }> {
  const agent = new Agent({
    name: req.agentName,
    model: req.model,
    instructions: req.instructions,
    tools: req.tools ?? [],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    outputType: CommanderReplyOutputSchema as any,
  });

  const result = await run(agent, req.prompt);
  if (!result.finalOutput) {
    throw new Error("Commander agent returned no structured reply");
  }
  return CommanderReplyOutputSchema.parse(result.finalOutput);
}

export class CommanderAgent {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly liveRunner: CommanderLiveRunner;
  private history: ChatMessage[] = [];
  private seq = 0;

  constructor(options: CommanderAgentOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.OPENAI_API_KEY ?? "";
    this.model = options.model ?? process.env.OPENAI_MODEL ?? "gpt-4.1-mini";
    this.liveRunner = options.liveRunner ?? defaultCommanderLiveRunner;
  }

  getHistory(): ChatMessage[] {
    return this.history.map((m) => ({
      ...m,
      tool_calls: [...m.tool_calls],
    }));
  }

  reset(): void {
    this.history = [];
  }

  private pushMessage(
    sender: "OPERATOR" | "COMMANDER",
    message: string,
    tool_calls: ChatToolCallSummary[] = []
  ): ChatMessage {
    this.seq += 1;
    const msg: ChatMessage = {
      id: `chat-${this.seq}`,
      sender,
      message,
      timestamp: new Date().toISOString(),
      tool_calls,
    };
    this.history.push(msg);
    if (this.history.length > 100) {
      this.history.splice(0, this.history.length - 100);
    }
    return { ...msg, tool_calls: [...msg.tool_calls] };
  }

  private consultSpecialist(
    role: AgentRole,
    question: string,
    input: CommanderRespondInput
  ): { role: AgentRole; response: string } {
    input.trace?.onHandoff?.({
      from: "COMMANDER",
      to: role,
      reason: `Operator consultation: ${question}`,
    });

    const compute = input.world.buildings.compute_block_a;
    const grid = input.world.powerGrid;
    const warehouse = input.world.buildings.warehouse;

    switch (role) {
      case "REVIEWER": {
        const rejected = input.runbooks.filter(
          (r) => r.review_status.status === "REJECTED"
        );
        if (rejected.length > 0) {
          const summary = rejected
            .map(
              (r) =>
                `v${r.version} was REJECTED: ${r.review_status.reviewer_comment} (missing: ${r.review_status.missing_checks.join(", ") || "none"})`
            )
            .join(" | ");
          return { role, response: summary };
        }
        return {
          role,
          response: `No rejected runbooks yet (${input.runbooks.length} reviewed). Active constraints: ${input.constraints.length}.`,
        };
      }
      case "THERMAL":
        return {
          role,
          response: `Compute Block A is at ${compute.temperatureC}°C (safe resume <= ${compute.safeResumeTempC}°C), cooling pump status=${compute.coolingPumpStatus}.`,
        };
      case "GRID":
        return {
          role,
          response: `Solar output=${grid.solarOutputKw} kW, total demand=${grid.totalDemandKw} kW, battery reserve=${grid.batteryReservePct}%, powerIsolated=${compute.powerIsolated}.`,
        };
      case "CARGO":
        return {
          role,
          response: `Warehouse holds ${warehouse.inventory.cooling_pump} cooling_pump spare(s); spare delivered=${compute.sparePumpDelivered}.`,
        };
      case "INSPECTOR":
        return {
          role,
          response: `Inspector cleared=${compute.inspectorCleared}; active blackouts=${grid.blackoutBuildings.length}.`,
        };
      case "PLANNER":
        return {
          role,
          response: `Pipeline stage is ${input.pipelineStage} with ${input.runbooks.length} runbook version(s) generated.`,
        };
    }
  }

  private buildCommanderTools(
    input: CommanderRespondInput,
    collectedTools: ChatToolCallSummary[]
  ): FunctionTool<any, any, any>[] {
    const wrappedTrace: AgentTraceCallbacks = {
      onToolCalled: (evt) => input.trace?.onToolCalled?.(evt),
      onToolResult: (evt) => {
        collectedTools.push({ tool: evt.tool, summary: evt.summary });
        input.trace?.onToolResult?.(evt);
      },
      onHandoff: (evt) => input.trace?.onHandoff?.(evt),
    };

    const baseTools = createFactoryTools({
      agent: "COMMANDER",
      world: input.world,
      constraints: input.constraints,
      includeSandboxPreview: false,
      trace: wrappedTrace,
    });

    const recordExtra = <T>(
      toolName: string,
      args: Record<string, unknown>,
      fn: () => { ok: boolean; summary: string; result: T }
    ): T => {
      wrappedTrace.onToolCalled?.({ agent: "COMMANDER", tool: toolName, args });
      const out = fn();
      wrappedTrace.onToolResult?.({
        agent: "COMMANDER",
        tool: toolName,
        ok: out.ok,
        summary: out.summary,
        result: out.result,
      });
      return out.result;
    };

    const extraTools: FunctionTool<any, any, any>[] = [
      tool({
        name: "get_pipeline_status",
        description:
          "Get current Software Factory pipeline stage, active incident, and runbook count.",
        parameters: z.object({}),
        execute: async () =>
          recordExtra("get_pipeline_status", {}, () => {
            const result = {
              pipeline_stage: input.pipelineStage,
              active_incident: input.world.activeIncident,
              runbook_count: input.runbooks.length,
              constraint_count: input.constraints.length,
            };
            return {
              ok: true,
              summary: `stage=${input.pipelineStage} runbooks=${input.runbooks.length}`,
              result,
            };
          }),
      }),
      tool({
        name: "get_runbook_history",
        description:
          "Retrieve all generated Runbook versions with Twin Sandbox and Reviewer outcomes.",
        parameters: z.object({}),
        execute: async () =>
          recordExtra("get_runbook_history", {}, () => {
            const result = input.runbooks.map((rb) => ({
              runbook_id: rb.runbook_id,
              version: rb.version,
              review_status: rb.review_status,
              sandbox_passed: rb.sandbox_test_result?.passed ?? null,
              step_count: rb.steps.length,
            }));
            return {
              ok: true,
              summary: `${result.length} runbook version(s)`,
              result,
            };
          }),
      }),
      tool({
        name: "ask_specialist",
        description:
          "Consult a specialist agent (THERMAL, GRID, CARGO, INSPECTOR, PLANNER, REVIEWER) on a specific operational question.",
        parameters: z.object({
          role: AgentRoleSchema,
          question: z.string().min(1),
        }),
        execute: async ({ role, question }) =>
          recordExtra("ask_specialist", { role, question }, () => {
            const answer = this.consultSpecialist(role, question, input);
            return {
              ok: true,
              summary: `${role}: ${answer.response.slice(0, 80)}`,
              result: answer,
            };
          }),
      }),
      tool({
        name: "add_operator_constraint",
        description:
          "Add a live operator policy constraint enforced by PLANNER and REVIEWER.",
        parameters: z.object({
          type: OperatorConstraintTypeSchema,
          value: z.union([z.number(), z.boolean(), OperatorPriorityModeSchema]),
          note: z.string().nullable(),
        }),
        execute: async ({ type, value, note }) =>
          recordExtra<OperatorConstraint | { error: string }>(
            "add_operator_constraint",
            { type, value, note: note ?? "" },
            () => {
              try {
                const created = input.actions.addConstraint({
                  type,
                  value,
                  note: note ?? "",
                  created_by: "COMMANDER_AGENT",
                } as CreateConstraintInput);
                return {
                  ok: true,
                  summary: `Added constraint ${created.type}=${String(created.value)}`,
                  result: created,
                };
              } catch (err) {
                const message =
                  err instanceof Error ? err.message : "Invalid constraint value";
                return {
                  ok: false,
                  summary: `Constraint rejected: ${message}`,
                  result: { error: message },
                };
              }
            }
          ),
      }),
      tool({
        name: "set_human_approval_gate",
        description:
          "Enable or disable the Human-in-the-Loop approval gate prior to physical Runbook execution.",
        parameters: z.object({
          enabled: z.boolean(),
          note: z.string().nullable(),
        }),
        execute: async ({ enabled, note }) =>
          recordExtra(
            "set_human_approval_gate",
            { enabled, note: note ?? "" },
            () => {
              const created = input.actions.setHumanApprovalGate(
                enabled,
                note ?? "Updated by Commander Agent"
              );
              return {
                ok: true,
                summary: `Human approval gate set to ${enabled}`,
                result: created,
              };
            }
          ),
      }),
      tool({
        name: "request_replan_with_instruction",
        description:
          "Request PLANNER to immediately synthesize a revised Runbook following an operator directive.",
        parameters: z.object({
          instruction: z.string().min(1),
        }),
        execute: async ({ instruction }) => {
          wrappedTrace.onToolCalled?.({
            agent: "COMMANDER",
            tool: "request_replan_with_instruction",
            args: { instruction },
          });
          const result = await input.actions.requestReplan(instruction);
          wrappedTrace.onToolResult?.({
            agent: "COMMANDER",
            tool: "request_replan_with_instruction",
            ok: result.triggered,
            summary: result.detail,
            result,
          });
          return result;
        },
      }),
    ];

    return [...baseTools, ...extraTools];
  }

  private async respondDeterministically(
    input: CommanderRespondInput,
    collectedTools: ChatToolCallSummary[]
  ): Promise<string> {
    const text = input.message.trim();
    const lower = text.toLowerCase();

    const wrappedTrace: AgentTraceCallbacks = {
      onToolCalled: (evt) => input.trace?.onToolCalled?.(evt),
      onToolResult: (evt) => {
        collectedTools.push({ tool: evt.tool, summary: evt.summary });
        input.trace?.onToolResult?.(evt);
      },
      onHandoff: (evt) => input.trace?.onHandoff?.(evt),
    };

    const handlers = createFactoryToolHandlers({
      agent: "COMMANDER",
      world: input.world,
      constraints: input.constraints,
      includeSandboxPreview: false,
      trace: wrappedTrace,
    });

    const notes: string[] = [];

    // 1. Constraint updates via natural language
    const batteryMatch = text.match(/battery[^\d]*(\d{2})\s*%?/i) ??
      text.match(/(\d{2})\s*%.*(battery|reserve|バッテリー)/i);
    if (
      batteryMatch &&
      /(maintain|keep|at least|minimum|min|set|維持|以上)/i.test(text)
    ) {
      const pct = Math.min(90, Math.max(10, Number(batteryMatch[1])));
      const created = input.actions.addConstraint({
        type: "MIN_BATTERY_RESERVE_PCT",
        value: pct,
        note: `Set via Commander chat: "${text}"`,
        created_by: "COMMANDER_AGENT",
      });
      collectedTools.push({
        tool: "add_operator_constraint",
        summary: `Added MIN_BATTERY_RESERVE_PCT=${pct}`,
      });
      notes.push(
        `Applied operator constraint ${created.type} = ${pct}% (id=${created.id}).`
      );
    }

    const stageCapMatch = text.match(/(?:cap|limit|max)[^\d]*(\d{2,3})\s*%/i);
    if (stageCapMatch && /(stage|power|ramp|re-?energize|出力|上限)/i.test(text)) {
      const maxPct = Math.min(100, Math.max(25, Number(stageCapMatch[1])));
      const created = input.actions.addConstraint({
        type: "MAX_REENERGIZE_STAGE_PCT",
        value: maxPct,
        note: `Set via Commander chat: "${text}"`,
        created_by: "COMMANDER_AGENT",
      });
      collectedTools.push({
        tool: "add_operator_constraint",
        summary: `Added MAX_REENERGIZE_STAGE_PCT=${maxPct}`,
      });
      notes.push(
        `Applied operator constraint ${created.type} = ${maxPct}% (id=${created.id}).`
      );
    }

    if (/(require|enable|turn on)[^\n]*(human approval|approval gate)|人間承認.*有効/i.test(text)) {
      input.actions.setHumanApprovalGate(true, `Enabled via chat: "${text}"`);
      collectedTools.push({
        tool: "set_human_approval_gate",
        summary: "Human approval gate enabled",
      });
      notes.push("Enabled Human-in-the-Loop approval gate before execution.");
    } else if (/(disable|turn off|skip)[^\n]*(human approval|approval gate)|人間承認.*無効/i.test(text)) {
      input.actions.setHumanApprovalGate(false, `Disabled via chat: "${text}"`);
      collectedTools.push({
        tool: "set_human_approval_gate",
        summary: "Human approval gate disabled",
      });
      notes.push("Disabled Human-in-the-Loop approval gate.");
    }

    if (/(safety first|safety-first|安全優先)/i.test(text)) {
      input.actions.addConstraint({
        type: "PRIORITY_MODE",
        value: "SAFETY_FIRST",
        note: `Set via Commander chat: "${text}"`,
        created_by: "COMMANDER_AGENT",
      });
      collectedTools.push({
        tool: "add_operator_constraint",
        summary: "Set PRIORITY_MODE=SAFETY_FIRST",
      });
      notes.push("Switched operational priority to SAFETY_FIRST.");
    } else if (/(revenue first|revenue-first|収益優先|利益優先)/i.test(text)) {
      input.actions.addConstraint({
        type: "PRIORITY_MODE",
        value: "REVENUE_FIRST",
        note: `Set via Commander chat: "${text}"`,
        created_by: "COMMANDER_AGENT",
      });
      collectedTools.push({
        tool: "add_operator_constraint",
        summary: "Set PRIORITY_MODE=REVENUE_FIRST",
      });
      notes.push("Switched operational priority to REVENUE_FIRST.");
    }

    // 2. Explicit replan directive
    if (/(replan|re-plan|revise plan|再計画|計画し直)/i.test(text)) {
      const replanOut = await input.actions.requestReplan(text);
      collectedTools.push({
        tool: "request_replan_with_instruction",
        summary: replanOut.detail,
      });
      notes.push(replanOut.detail);
    }

    // 3. Specialist consultation & review queries
    if (/(reviewer|why.*reject|rejected|却下|v1)/i.test(lower)) {
      const ans = this.consultSpecialist("REVIEWER", text, input);
      collectedTools.push({
        tool: "ask_specialist",
        summary: `REVIEWER consulted`,
      });
      notes.push(`REVIEWER: ${ans.response}`);
    }
    if (/(thermal|temp|cooling|pump|温度|冷却)/i.test(lower)) {
      handlers.inspectBuildingTelemetry({ building_id: "compute_block_a" });
      const ans = this.consultSpecialist("THERMAL", text, input);
      notes.push(`THERMAL: ${ans.response}`);
    }
    if (/(power|grid|solar|battery|headroom|電力|バッテリー)/i.test(lower)) {
      const grid = handlers.inspectPowerGrid();
      notes.push(
        `Power Grid: solar=${grid.solar_output_kw} kW, demand=${grid.total_demand_kw} kW, battery reserve=${grid.battery_reserve_pct}%, breaker headroom=${grid.breaker_headroom_kw} kW.`
      );
    }
    if (/(warehouse|inventory|spare|cargo|在庫|部品)/i.test(lower)) {
      const inv = handlers.inspectWarehouseInventory();
      notes.push(
        `Warehouse: cooling_pump=${inv.inventory.cooling_pump} (stockout risk=${inv.stockout_risk}).`
      );
    }

    // 4. Default status overview if nothing matched specifically
    if (notes.length === 0) {
      const grid = handlers.inspectPowerGrid();
      const telemetry = handlers.inspectBuildingTelemetry({
        building_id: "compute_block_a",
      });
      const activeConstraints = handlers.inspectActiveConstraints();
      notes.push(
        `Stage=${input.pipelineStage} | Compute Block A=${String(telemetry.details.temperatureC)}°C (pump=${String(telemetry.details.coolingPumpStatus)}) | Battery=${grid.battery_reserve_pct}% | Runbooks=${input.runbooks.length} | Active constraints=${activeConstraints.constraints.length}.`
      );
    }

    return notes.join(" ");
  }

  async respond(input: CommanderRespondInput): Promise<ChatMessage> {
    this.pushMessage("OPERATOR", input.message);
    const collectedTools: ChatToolCallSummary[] = [];

    const useLive =
      input.mode === "LIVE" && this.apiKey.trim().length > 0;

    if (useLive) {
      const tools = this.buildCommanderTools(input, collectedTools);
      const out = await this.liveRunner({
        agentName: "ORBIT_COMMANDER",
        model: this.model,
        instructions: AGENT_INSTRUCTIONS.COMMANDER,
        tools,
        prompt: JSON.stringify({
          operator_message: input.message,
          recent_history: this.history.slice(-10),
          pipeline_stage: input.pipelineStage,
          active_incident: input.world.activeIncident,
          constraints: input.constraints,
        }),
      });
      return this.pushMessage("COMMANDER", out.reply, collectedTools);
    }

    const replyText = await this.respondDeterministically(input, collectedTools);
    return this.pushMessage("COMMANDER", replyText, collectedTools);
  }
}
