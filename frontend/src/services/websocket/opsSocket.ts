import { env, resolveWsBaseUrl } from "@/config/env";
import type { BackendOpsWsSnapshot, WsConnectionStatus } from "@/types";

export type OpsWsControlFrame =
  | { action: "play" }
  | { action: "pause" }
  | { action: "set_speed"; speed: number }
  | { action: "step"; ticks: number }
  | { action: "jump"; target_min: number; preserve_obstacles?: boolean }
  | { action: "ping" };

export interface OpsWebSocketHandlers {
  onSnapshot: (snapshot: BackendOpsWsSnapshot) => void;
  onStatusChange?: (status: WsConnectionStatus) => void;
  onSessionNotFound?: (sessionId: string) => void;
  onError?: (message: string) => void;
}

export class OpsWebSocketClient {
  private readonly sessionId: string;
  private readonly handlers: OpsWebSocketHandlers;
  private socket: WebSocket | null = null;
  private status: WsConnectionStatus = "disconnected";
  private closedManually = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private pendingFrames: OpsWsControlFrame[] = [];

  constructor(sessionId: string, handlers: OpsWebSocketHandlers) {
    this.sessionId = sessionId;
    this.handlers = handlers;
  }

  getStatus(): WsConnectionStatus {
    return this.status;
  }

  connect(): void {
    if (typeof window === "undefined" || typeof WebSocket === "undefined") {
      return;
    }
    this.closedManually = false;
    this.clearReconnectTimer();
    this.openSocket(false);
  }

  close(): void {
    this.closedManually = true;
    this.clearReconnectTimer();
    this.clearHeartbeat();
    this.pendingFrames = [];
    if (this.socket) {
      const ws = this.socket;
      this.socket = null;
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (
          ws.readyState === WebSocket.OPEN ||
          ws.readyState === WebSocket.CONNECTING
        ) {
          ws.close(1000, "client_closed");
        }
      } catch {
        // Ignore close errors
      }
    }
    this.setStatus("disconnected");
  }

  sendControl(frame: OpsWsControlFrame): boolean {
    if (this.closedManually) return false;
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      try {
        this.socket.send(JSON.stringify(frame));
        return true;
      } catch {
        return false;
      }
    }
    // Buffer latest non-ping control frames while connecting/reconnecting
    if (frame.action !== "ping") {
      if (frame.action === "play" || frame.action === "pause") {
        this.pendingFrames = this.pendingFrames.filter(
          (f) => f.action !== "play" && f.action !== "pause",
        );
      } else if (frame.action === "set_speed") {
        this.pendingFrames = this.pendingFrames.filter(
          (f) => f.action !== "set_speed",
        );
      }
      if (this.pendingFrames.length < 16) {
        this.pendingFrames.push(frame);
      }
    }
    return false;
  }

  play(): boolean {
    return this.sendControl({ action: "play" });
  }

  pause(): boolean {
    return this.sendControl({ action: "pause" });
  }

  setSpeed(speed: number): boolean {
    const clamped = Math.max(0.25, Math.min(50, speed));
    return this.sendControl({ action: "set_speed", speed: clamped });
  }

  step(ticks = 1): boolean {
    return this.sendControl({ action: "step", ticks: Math.max(1, ticks) });
  }

  jump(targetMin: number, preserveObstacles = true): boolean {
    return this.sendControl({
      action: "jump",
      target_min: Math.max(0, targetMin),
      preserve_obstacles: preserveObstacles,
    });
  }

  private setStatus(next: WsConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.handlers.onStatusChange?.(next);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        try {
          this.socket.send(JSON.stringify({ action: "ping" }));
        } catch {
          // Ignore send errors; onclose will handle reconnect
        }
      }
    }, env.wsHeartbeatIntervalMs);
  }

  private openSocket(isReconnect: boolean): void {
    if (this.closedManually) return;
    this.setStatus(isReconnect ? "reconnecting" : "connecting");

    const wsUrl = `${resolveWsBaseUrl()}/ws/v1/ops/${encodeURIComponent(this.sessionId)}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      this.handlers.onError?.(
        err instanceof Error ? err.message : "Failed to construct WebSocket",
      );
      this.scheduleReconnect();
      return;
    }

    this.socket = ws;

    ws.onopen = () => {
      if (this.closedManually || this.socket !== ws) return;
      this.reconnectAttempt = 0;
      this.setStatus("connected");
      this.startHeartbeat();

      if (this.pendingFrames.length > 0) {
        const queued = [...this.pendingFrames];
        this.pendingFrames = [];
        for (const frame of queued) {
          this.sendControl(frame);
        }
      }
    };

    ws.onmessage = (event) => {
      if (this.closedManually || this.socket !== ws) return;
      try {
        const payload = JSON.parse(String(event.data)) as Record<
          string,
          unknown
        >;
        if (!payload || typeof payload !== "object") return;
        if (typeof payload.error === "string") {
          this.handlers.onError?.(payload.error);
          return;
        }
        if ("session_id" in payload && "stores" in payload) {
          this.handlers.onSnapshot(
            payload as unknown as BackendOpsWsSnapshot,
          );
        }
      } catch {
        // Ignore malformed non-JSON frame
      }
    };

    ws.onerror = () => {
      if (this.closedManually || this.socket !== ws) return;
      this.handlers.onError?.("WebSocket transport error");
    };

    ws.onclose = (event) => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.clearHeartbeat();

      if (this.closedManually) {
        this.setStatus("disconnected");
        return;
      }

      if (event.code === 4404) {
        this.setStatus("disconnected");
        this.handlers.onSessionNotFound?.(this.sessionId);
        return;
      }

      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.closedManually) return;
    this.clearReconnectTimer();
    this.setStatus("reconnecting");

    const exp = Math.min(
      env.wsReconnectMaxMs,
      env.wsReconnectBaseMs * Math.pow(1.8, this.reconnectAttempt),
    );
    const jitter = Math.floor(Math.random() * 250);
    this.reconnectAttempt += 1;

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket(true);
    }, exp + jitter);
  }
}
