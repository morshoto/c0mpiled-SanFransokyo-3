import { CommanderAgent } from "../agents/commanderAgent.js";
import {
  type AgentRole,
  type AgentStatusState,
  type ChatMessage,
  type EconomicsSample,
  type ExecutionMode,
  type FactoryEvent,
  type FactoryEventType,
  type HumanApprovalDecision,
  type IncidentRecord,
  type MidExecutionFaultRecord,
  type MidExecutionFaultType,
  type OperatorConstraint,
  type PendingApproval,
  type PipelineStage,
  type Runbook,
  type WorldState,
} from "../domain/index.js";
import {
  PolicyConstraintStore,
  SoftwareFactoryPipeline,
  type CreateConstraintInput,
  type FactoryAgentAdapter,
} from "../factory/index.js";
import {
  LiveAgentAdapter,
  loadDefaultReplayRecording,
  ReplayAgentAdapter,
  RulesAgentAdapter,
  SessionRecorderAdapter,
  type ReplayRecording,
} from "../modes/index.js";
import {
  cloneWorldState,
  createInitialWorldState,
  defaultIncidentRegistry,
  injectMidExecutionFault,
  stepWorld,
  type IncidentRegistry,
} from "../sim/index.js";

export type EventSubscriber = (event: FactoryEvent) => void;

export interface OrchestratorSnapshot {
  mode: ExecutionMode;
  paused: boolean;
  speed: number;
  pipelineStage: PipelineStage;
  world: WorldState;
  agents: Record<AgentRole, AgentStatusState>;
  runbooks: Runbook[];
  constraints: OperatorConstraint[];
  pendingApproval: PendingApproval | null;
  chatHistory: ChatMessage[];
  availableScenarios: Array<{ id: string; title: string; summary: string }>;
  recentEvents: FactoryEvent[];
}

export interface DashboardSnapshot {
  tick: number;
  simTimeSec: number;
  mode: ExecutionMode;
  pipelineStage: PipelineStage;
  gpuTotal: number;
  gpuAvailable: number;
  temperatureC: number;
  uptimePct: number;
  currentHourlyRevenueUsd: number;
  potentialHourlyRevenueUsd: number;
  monthlyProjectedRevenueUsd: number;
  opportunityLossUsd: number;
  cumulativeRevenueUsd: number;
  cumulativeProfitUsd: number;
  history: EconomicsSample[];
}

export interface OrbitFoundryOrchestratorOptions {
  initialMode?: ExecutionMode;
  tickIntervalMs?: number;
  autoStart?: boolean;
  respectThoughtDelays?: boolean;
  requireHumanApproval?: boolean;
  incidentRegistry?: IncidentRegistry;
  replayRecording?: ReplayRecording;
  liveAdapter?: LiveAgentAdapter;
  commanderAgent?: CommanderAgent;
}

const MAX_EVENT_BUFFER = 200;

export class OrbitFoundryOrchestrator {
  private mode: ExecutionMode;
  private readonly tickIntervalMs: number;
  private readonly registry: IncidentRegistry;
  private readonly respectThoughtDelays: boolean;
  private readonly defaultReplayRecording: ReplayRecording;
  private readonly liveAdapter: LiveAgentAdapter;

  private world: WorldState;
  private paused = false;
  private speed = 1;
  private timer: NodeJS.Timeout | null = null;
  private eventSeq = 0;
  private readonly eventBuffer: FactoryEvent[] = [];
  private readonly subscribers = new Set<EventSubscriber>();

  private recorderAdapter: SessionRecorderAdapter;
  private readonly constraintStore = new PolicyConstraintStore();
  private readonly commander: CommanderAgent;
  private pipeline: SoftwareFactoryPipeline;
  private processingIncident = false;
  private replanningInProgress = false;

  constructor(options: OrbitFoundryOrchestratorOptions = {}) {
    this.mode = options.initialMode ?? "RULES";
    this.tickIntervalMs = options.tickIntervalMs ?? 500;
    this.respectThoughtDelays = options.respectThoughtDelays ?? true;
    this.registry = options.incidentRegistry ?? defaultIncidentRegistry;
    this.defaultReplayRecording =
      options.replayRecording ?? loadDefaultReplayRecording();
    this.liveAdapter =
      options.liveAdapter ??
      new LiveAgentAdapter({
        fallbackAdapter: new ReplayAgentAdapter(this.defaultReplayRecording),
      });
    this.commander = options.commanderAgent ?? new CommanderAgent();

    this.world = createInitialWorldState();
    this.recorderAdapter = new SessionRecorderAdapter(
      this.createAdapterForMode(this.mode)
    );
    this.pipeline = new SoftwareFactoryPipeline({
      adapter: this.recorderAdapter,
      maxRevisions: 4,
      requireHumanApproval: options.requireHumanApproval ?? false,
      respectThoughtDelays: this.respectThoughtDelays,
      getConstraints: () => this.constraintStore.list(),
      onEvent: (evt) => this.broadcast(evt),
    });

    if (options.autoStart ?? true) {
      this.start();
    }
  }

  private createAdapterForMode(mode: ExecutionMode): FactoryAgentAdapter {
    switch (mode) {
      case "RULES":
        return new RulesAgentAdapter();
      case "REPLAY":
        return new ReplayAgentAdapter(this.defaultReplayRecording);
      case "LIVE":
        return this.liveAdapter;
    }
  }

  private broadcast(event: FactoryEvent): void {
    // Keep high-frequency world.tick out of timeline ring buffer so agent logs are never evicted
    if (event.type !== "world.tick") {
      this.eventBuffer.push(event);
      if (this.eventBuffer.length > MAX_EVENT_BUFFER) {
        this.eventBuffer.splice(0, this.eventBuffer.length - MAX_EVENT_BUFFER);
      }
    }
    for (const sub of this.subscribers) {
      sub(event);
    }
  }

  private emit(type: FactoryEventType, payload: Record<string, unknown>): void {
    this.eventSeq += 1;
    this.broadcast({
      id: `orch-${this.eventSeq}`,
      type,
      timestamp: new Date().toISOString(),
      payload,
    });
  }

  start(): void {
    if (this.timer) return;
    const interval = Math.max(50, Math.round(this.tickIntervalMs / this.speed));
    this.timer = setInterval(() => {
      if (!this.paused) {
        this.stepTick();
      }
    }, interval);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  subscribe(subscriber: EventSubscriber): () => void {
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  setMode(mode: ExecutionMode): void {
    this.mode = mode;
    this.recorderAdapter = new SessionRecorderAdapter(
      this.createAdapterForMode(mode)
    );
    this.pipeline.setAdapter(this.recorderAdapter);
  }

  setControl(control: { paused?: boolean; speed?: number }): void {
    if (typeof control.paused === "boolean") {
      this.paused = control.paused;
    }
    if (typeof control.speed === "number" && control.speed > 0) {
      this.speed = Math.min(10, Math.max(0.25, control.speed));
      if (this.timer) {
        this.stop();
        this.start();
      }
    }
  }

  reset(): void {
    this.world = createInitialWorldState();
    this.paused = false;
    this.processingIncident = false;
    this.replanningInProgress = false;
    this.pipeline.reset();
    this.constraintStore.clear();
    this.commander.reset();
    this.recorderAdapter.resetRecording();
    this.eventBuffer.length = 0;
    this.emit("world.tick", {
      tick: this.world.tick,
      world: cloneWorldState(this.world),
    });
  }

  stepTick(): WorldState {
    // 1. Advance single RunbookExecutor if currently executing approved Runbook
    this.world = this.pipeline.tickExecution(this.world);
    // 2. Step deterministic physics & economics
    this.world = stepWorld(this.world, this.world.tickDurationSec);
    // 3. Check cooling recovery / automatic incident resolution
    this.world = this.pipeline.evaluatePostStep(this.world);

    // 4. Trigger autonomous adaptive replanning if an execution anomaly occurred
    if (
      this.pipeline.hasPendingAnomaly() &&
      !this.replanningInProgress &&
      !this.processingIncident
    ) {
      const reason = this.pipeline.getPendingAnomaly()!;
      this.replanningInProgress = true;
      void this.pipeline
        .triggerAdaptiveReplan(this.world, reason)
        .then((res) => {
          this.world = res.world;
        })
        .catch(() => {
          // Max replans or failure already reflected on pipeline/agent status
        })
        .finally(() => {
          this.replanningInProgress = false;
        });
    }

    this.emit("world.tick", {
      tick: this.world.tick,
      simTimeSec: this.world.simTimeSec,
      temperatureC: this.world.buildings.compute_block_a.temperatureC,
      gpuAvailable: this.world.buildings.compute_block_a.gpuAvailable,
      hourlyRevenueUsd: this.world.economics.currentHourlyRevenueUsd,
      opportunityLossUsd: this.world.economics.opportunityLossUsd,
      world: cloneWorldState(this.world),
    });

    return cloneWorldState(this.world);
  }

  async triggerChaos(
    scenarioId = "cooling_pump_failure"
  ): Promise<IncidentRecord> {
    if (this.processingIncident) {
      throw new Error("An incident is already being processed by the factory");
    }

    this.processingIncident = true;
    try {
      const { world: faulted, incident } = this.registry.inject(
        this.world,
        scenarioId
      );
      this.world = faulted;

      this.emit("incident.triggered", { incident });

      // Simulate brief physical thermal onset so overheating & revenue dip are immediately visible
      for (let i = 0; i < 12; i++) {
        this.world = stepWorld(this.world, this.world.tickDurationSec);
      }

      const result = await this.pipeline.processIncident(this.world);
      this.world = result.world;
      return incident;
    } finally {
      this.processingIncident = false;
    }
  }

  async triggerMidExecutionChaos(faultType: MidExecutionFaultType): Promise<{
    fault: MidExecutionFaultRecord;
    approvedRunbook: Runbook;
  }> {
    if (this.processingIncident || this.replanningInProgress) {
      throw new Error("Factory is currently busy processing an incident or replanning");
    }
    if (this.pipeline.getStage() !== "EXECUTING") {
      throw new Error(
        `Mid-execution chaos requires EXECUTING stage (current: ${this.pipeline.getStage()})`
      );
    }

    this.replanningInProgress = true;
    try {
      const { world: faulted, fault } = injectMidExecutionFault(
        this.world,
        faultType
      );
      this.world = faulted;
      const result = await this.pipeline.triggerAdaptiveReplan(
        this.world,
        fault.summary
      );
      this.world = result.world;
      return {
        fault,
        approvedRunbook: result.approvedRunbook,
      };
    } finally {
      this.replanningInProgress = false;
    }
  }

  listConstraints(): OperatorConstraint[] {
    return this.constraintStore.list();
  }

  addConstraint(input: CreateConstraintInput): OperatorConstraint {
    const constraint = this.constraintStore.add(input);
    this.emit("policy.updated", {
      action: "ADDED",
      constraint,
      constraints: this.constraintStore.list(),
    });
    return constraint;
  }

  removeConstraint(id: string): boolean {
    const removed = this.constraintStore.remove(id);
    if (removed) {
      this.emit("policy.updated", {
        action: "REMOVED",
        constraint_id: id,
        constraints: this.constraintStore.list(),
      });
    }
    return removed;
  }

  async submitApprovalDecision(
    runbookId: string,
    decision: HumanApprovalDecision,
    updatedConstraints?: CreateConstraintInput[]
  ): Promise<{ runbook: Runbook; stage: PipelineStage }> {
    if (updatedConstraints && updatedConstraints.length > 0) {
      for (const c of updatedConstraints) {
        this.addConstraint(c);
      }
    }
    const result = await this.pipeline.submitHumanDecision(runbookId, decision);
    this.world = result.world;
    return { runbook: result.runbook, stage: result.stage };
  }

  getChatHistory(): ChatMessage[] {
    return this.commander.getHistory();
  }

  async chatWithCommander(message: string): Promise<ChatMessage> {
    this.emit("operator.chat", {
      sender: "OPERATOR",
      message,
    });

    const reply = await this.commander.respond({
      mode: this.mode,
      message,
      world: cloneWorldState(this.world),
      pipelineStage: this.pipeline.getStage(),
      runbooks: this.pipeline.getRunbooks(),
      constraints: this.constraintStore.list(),
      actions: {
        addConstraint: (input) => this.addConstraint(input),
        setHumanApprovalGate: (enabled, note) =>
          this.addConstraint({
            type: "REQUIRE_HUMAN_APPROVAL",
            value: enabled,
            note,
            created_by: "COMMANDER_AGENT",
          }),
        requestReplan: async (instruction) => {
          try {
            const res = await this.pipeline.replanWithInstruction(
              this.world,
              instruction
            );
            this.world = res.world;
            return {
              triggered: true,
              detail: `Synthesized Runbook v${res.runbook.version} (${res.stage}) following directive.`,
              runbook_id: res.runbook.runbook_id,
            };
          } catch (err) {
            return {
              triggered: false,
              detail:
                err instanceof Error ? err.message : "Unable to replan right now",
            };
          }
        },
      },
      trace: {
        onToolCalled: (evt) => this.emit("agent.tool_called", { ...evt }),
        onToolResult: (evt) =>
          this.emit("agent.tool_result", {
            agent: evt.agent,
            tool: evt.tool,
            ok: evt.ok,
            summary: evt.summary,
          }),
        onHandoff: (evt) => this.emit("agent.handoff", { ...evt }),
      },
    });

    this.emit("agent.reply", { ...reply });
    return reply;
  }

  getLatestRecording(): ReplayRecording | null {
    return this.recorderAdapter.getRecording() ?? this.defaultReplayRecording;
  }

  getSnapshot(): OrchestratorSnapshot {
    return {
      mode: this.mode,
      paused: this.paused,
      speed: this.speed,
      pipelineStage: this.pipeline.getStage(),
      world: cloneWorldState(this.world),
      agents: this.pipeline.getAgentStatuses(),
      runbooks: this.pipeline.getRunbooks(),
      constraints: this.constraintStore.list(),
      pendingApproval: this.pipeline.getPendingApproval(),
      chatHistory: this.commander.getHistory(),
      availableScenarios: this.registry.list().map((s) => ({
        id: s.id,
        title: s.title,
        summary: s.summary,
      })),
      recentEvents: [...this.eventBuffer],
    };
  }

  getDashboard(): DashboardSnapshot {
    const compute = this.world.buildings.compute_block_a;
    const econ = this.world.economics;
    return {
      tick: this.world.tick,
      simTimeSec: this.world.simTimeSec,
      mode: this.mode,
      pipelineStage: this.pipeline.getStage(),
      gpuTotal: compute.gpuTotal,
      gpuAvailable: compute.gpuAvailable,
      temperatureC: compute.temperatureC,
      uptimePct: econ.uptimePct,
      currentHourlyRevenueUsd: econ.currentHourlyRevenueUsd,
      potentialHourlyRevenueUsd: econ.potentialHourlyRevenueUsd,
      monthlyProjectedRevenueUsd: Number(
        (econ.currentHourlyRevenueUsd * 24 * 30).toFixed(2)
      ),
      opportunityLossUsd: econ.opportunityLossUsd,
      cumulativeRevenueUsd: econ.cumulativeRevenueUsd,
      cumulativeProfitUsd: econ.cumulativeProfitUsd,
      history: structuredClone(econ.history),
    };
  }
}
