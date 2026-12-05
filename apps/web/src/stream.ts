import { STREAM_PROTOCOL } from "../../../packages/contracts/src/index.ts";
import type { Bootstrap, Control, Frame, StreamTicket } from "../../../packages/contracts/src/index.ts";

type Connection = "connecting" | "online" | "reconnecting" | "offline";

interface TelemetryState {
  connection: Connection;
  detail: string | null;
  frame: Frame | null;
  operator: boolean;
  busy: boolean;
  controlError: string | null;
}

const UI_UPDATE_MS = 250;

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(new URL(path.slice(1), window.location.href), { cache: "no-store", ...options });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: unknown; error?: unknown } | null;
    const message = [body?.message, body?.error].find((value): value is string => typeof value === "string");
    throw new Error(message ?? `Server returned HTTP ${response.status}.`);
  }
  return response.json() as Promise<T>;
}

function isFrame(value: unknown): value is Frame {
  const frame = value as Partial<Frame> | null;
  return frame?.schemaVersion === 1 && Number.isSafeInteger(frame.seq) &&
    typeof frame.world?.simulationId === "string" && typeof frame.world.metrics?.served === "number" &&
    Array.isArray(frame.world.facilities) && Array.isArray(frame.world.rovers) &&
    Array.isArray(frame.history) && Array.isArray(frame.trace) && Array.isArray(frame.roles);
}

function socketUrl(url: string): string {
  const endpoint = new URL(url, window.location.href);
  if (endpoint.protocol === "https:") endpoint.protocol = "wss:";
  if (endpoint.protocol === "http:") endpoint.protocol = "ws:";
  return endpoint.href;
}

export class OperationsStream {
  private state: TelemetryState = {
    connection: "connecting", detail: null, frame: null, operator: false, busy: false, controlError: null,
  };
  private latest: Frame | null = null;
  private listeners = new Set<() => void>();
  private frameListeners = new Set<(frame: Frame) => void>();
  private socket: WebSocket | null = null;
  private controller: AbortController | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private uiTimer: ReturnType<typeof setTimeout> | null = null;
  private retryCount = 0;
  private generation = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  snapshot = () => this.state;

  listenToFrames(listener: (frame: Frame) => void): () => void {
    this.frameListeners.add(listener);
    if (this.latest) listener(this.latest);
    return () => { this.frameListeners.delete(listener); };
  }

  start = () => {
    this.stop();
    this.retryCount = 0;
    this.controller = new AbortController();
    this.publish({ connection: this.latest ? "reconnecting" : "connecting", detail: null, busy: false, controlError: null });
    void this.connect(this.controller.signal);
  };

  stop = () => {
    this.controller?.abort();
    this.controller = null;
    this.socket?.close();
    this.socket = null;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    if (this.uiTimer !== null) clearTimeout(this.uiTimer);
    this.retryTimer = null;
    this.uiTimer = null;
  };

  async apply(control: Control) {
    if (!this.state.operator || this.state.busy || this.state.connection !== "online") return;
    const currentSignal = this.controller?.signal;
    const generation = this.generation;
    const current = () => !currentSignal?.aborted && generation === this.generation;
    this.publish({ busy: true, controlError: null });
    try {
      const response = await request<Bootstrap>("/api/control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(control),
        signal: AbortSignal.timeout(25000),
      });
      if (!current()) return;
      this.accept(response.frame);
      this.publish({ operator: response.operator, busy: false });
    } catch (error) {
      if (current()) {
        this.publish({ busy: false, controlError: error instanceof Error ? error.message : "Control request failed." });
      }
    }
  }

  private publish(patch: Partial<TelemetryState> = {}) {
    this.state = { ...this.state, frame: this.latest, ...patch };
    for (const listener of this.listeners) listener();
  }

  private accept(frame: unknown, bootstrap = false): boolean {
    if (!isFrame(frame)) throw new Error("The server sent an invalid telemetry snapshot.");
    if (!bootstrap && this.latest && frame.seq <= this.latest.seq) return false;
    this.latest = frame;
    for (const listener of this.frameListeners) listener(frame);
    if (this.uiTimer === null) {
      this.uiTimer = setTimeout(() => {
        this.uiTimer = null;
        this.publish();
      }, UI_UPDATE_MS);
    }
    return true;
  }

  private reconnect(signal: AbortSignal, detail: string) {
    if (signal.aborted || this.retryTimer !== null) return;
    this.publish({ connection: this.latest ? "reconnecting" : "offline", detail, busy: false });
    const delay = Math.min(12000, 1000 * 2 ** this.retryCount);
    this.retryCount += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect(signal);
    }, delay);
  }

  private async connect(signal: AbortSignal) {
    let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
    let socket: WebSocket | null = null;
    let ended = false;
    const end = (detail: string) => {
      if (ended) return;
      ended = true;
      this.generation += 1;
      signal.removeEventListener("abort", abort);
      if (handshakeTimer !== null) clearTimeout(handshakeTimer);
      if (this.socket === socket) this.socket = null;
      socket?.close();
      this.reconnect(signal, detail);
    };
    const abort = () => end("Telemetry disconnected.");
    signal.addEventListener("abort", abort, { once: true });

    try {
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
      const bootstrap = await request<Bootstrap>("/api/bootstrap", { signal: timeout });
      if (signal.aborted) return;
      this.accept(bootstrap.frame, true);
      this.publish({ operator: bootstrap.operator });
      const ticket = await request<StreamTicket>("/api/ws-ticket", { method: "POST", signal: timeout });
      if (signal.aborted) return;
      socket = new WebSocket(socketUrl(ticket.url), [STREAM_PROTOCOL, ticket.token]);
      this.socket = socket;
      handshakeTimer = setTimeout(() => end("Telemetry did not arrive before the connection timeout."), 10000);
      socket.onmessage = (event) => {
        if (signal.aborted || ended) return;
        try {
          if (typeof event.data !== "string") throw new Error("Telemetry must be a text snapshot.");
          this.accept(JSON.parse(event.data) as unknown);
          if (handshakeTimer !== null) clearTimeout(handshakeTimer);
          this.retryCount = 0;
          if (this.state.connection !== "online") this.publish({ connection: "online", detail: null });
        } catch (error) {
          end(error instanceof Error ? error.message : "Telemetry could not be decoded.");
        }
      };
      socket.onerror = () => end("The telemetry connection failed.");
      socket.onclose = () => end("The telemetry connection closed.");
    } catch (error) {
      end(error instanceof Error ? error.message : "Unable to connect to mission control.");
    }
  }
}
