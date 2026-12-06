import type { DeviceRow, Env, SmsTaskRow } from "./types";
import { claimTask, leasePayload, validClaimId } from "./claims";
import { json, nowSec } from "./util";

interface SessionInfo {
  deviceId: string;
  tokenHash?: string;
  connectedAt: number;
  readyKey?: string;
  offer?: { id: string; lease: string; retries: number };
}

export class DeviceSession implements DurableObject {
  private state: DurableObjectState;
  private env: Env;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const upgrade = request.headers.get("Upgrade")?.toLowerCase();
    if (upgrade === "websocket") return this.handleWebSocket(request);

    if (url.pathname === "/notify" && request.method === "POST") {
      let payload: unknown = { type: "hint" };
      try {
        payload = await request.json();
      } catch {
        // 保持默认提示
      }
      const sockets = this.state.getWebSockets();
      if (payload && typeof payload === "object" && (payload as { type?: unknown }).type === "revoked") {
        let closed = 0;
        for (const ws of sockets) {
          try {
            ws.close(1008, "device_revoked");
            closed++;
          } catch {
            // ignore
          }
        }
        return json({ ok: true, closed, sockets: sockets.length });
      }
      if ((payload as { reason?: string } | null)?.reason === "task" && sockets.length === 1) {
        const pushed = await this.state.blockConcurrencyWhile(() => this.pushTask(sockets[0]!));
        if (pushed) return json({ ok: true, sent: 1, sockets: 1 });
      }
      const text = JSON.stringify(payload);
      let sent = 0;
      for (const ws of sockets) {
        try {
          ws.send(text);
          sent++;
        } catch {
          // 忽略已断开的连接
        }
      }
      return json({ ok: true, sent, sockets: sockets.length });
    }

    if (url.pathname === "/presence") {
      const sockets = this.state.getWebSockets();
      const last = await this.state.storage.get<number>("lastPingAt");
      return json({ connected: sockets.length > 0, sockets: sockets.length, last_ping_at: last ?? null });
    }

    return json({ error: { code: "NOT_FOUND" } }, 404);
  }

  // Only a socket advertising a fresh device-generated claim ID may receive SMS content.
  // The HTTPS fallback uses that same ID, including when delivery and polling race.
  private async pushTask(ws: WebSocket, retry = false): Promise<boolean> {
    try {
      return await this.sendOffer(ws, retry);
    } catch (error) {
      // A dropped socket or a transient D1 failure must not reset the whole DO.
      console.error("task offer failed", error);
      return false;
    }
  }

  private async sendOffer(ws: WebSocket, retry: boolean): Promise<boolean> {
    const info = ws.deserializeAttachment() as SessionInfo | null;
    if (!info?.readyKey || !info.tokenHash) return false;
    if (info.offer && !retry) return true;
    const device = await this.env.DB.prepare(
      `SELECT d.* FROM devices d JOIN device_credentials c ON c.device_id=d.id
       WHERE d.id=?1 AND d.active=1 AND c.token_hash=?2 AND c.revoked_at IS NULL`,
    ).bind(info.deviceId, info.tokenHash).first<DeviceRow>();
    if (!device) return false;
    let task;
    if (info.offer) {
      const row = await this.env.DB.prepare(
        `SELECT * FROM sms_tasks WHERE id=?1 AND device_id=?2 AND lease_id=?3 AND claim_request_id=?4
         AND status='leased' AND lease_until>?5`,
      ).bind(info.offer.id, device.id, info.offer.lease, info.readyKey, nowSec()).first<SmsTaskRow>();
      if (!row) return false;
      task = leasePayload(row);
    } else {
      [task] = await claimTask(this.env, device, info.readyKey);
      if (!task) return false;
    }
    const retries = retry ? (info.offer?.retries ?? 0) + 1 : 0;
    info.offer = { id: task.id, lease: task.lease_id, retries };
    ws.serializeAttachment(info);
    // Arm before sending. The attachment and alarm survive DO hibernation.
    const retryDelays = [2000, 3000, 5000]; // Retry at 2s and 5s, then wake HTTPS polling.
    await this.state.storage.setAlarm(Date.now() + retryDelays[retries]!);
    ws.send(JSON.stringify({ type: "task.offer", claim_id: info.readyKey, task }));
    return true;
  }

  async alarm(): Promise<void> {
    await this.state.blockConcurrencyWhile(async () => {
      const sockets = this.state.getWebSockets();
      for (const ws of sockets) {
        const info = ws.deserializeAttachment() as SessionInfo | null;
        if (!info?.offer) continue;
        if (sockets.length === 1 && info.offer.retries < 2 && await this.pushTask(ws, true)) continue;
        delete info.offer;
        delete info.readyKey;
        ws.serializeAttachment(info);
        try { ws.send(JSON.stringify({ type: "hint", reason: "offer_unconfirmed" })); }
        catch { /* The device can still retrieve the lease over HTTPS. */ }
      }
    });
  }

  private async handleWebSocket(request: Request): Promise<Response> {
    const deviceId = request.headers.get("X-Device-Id") || "";
    if (!deviceId) return json({ error: { code: "AUTH_REQUIRED" } }, 401);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.serializeAttachment({ deviceId, tokenHash: request.headers.get("X-Session-Token-Hash"), connectedAt: nowSec() });
    this.state.acceptWebSocket(server);
    try {
      server.send(JSON.stringify({ type: "hello", device_id: deviceId, server_ts: nowSec(), protocol_version: 2 }));
    } catch {
      // 连接可能已立即断开
    }
    await this.markConnected(deviceId, true);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = ws.deserializeAttachment() as { deviceId?: string } | null;
    const deviceId = attachment?.deviceId || "";
    if (!deviceId) return;
    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    let msg: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) msg = parsed as Record<string, unknown>;
    } catch {
      // 非 JSON 消息只作为存活信号
    }
    const now = nowSec();
    if (msg?.type === "task.ready" && validClaimId(msg.claim_id)) {
      const key = msg.claim_id;
      await this.state.blockConcurrencyWhile(async () => {
        const info = ws.deserializeAttachment() as SessionInfo;
        if (!info.tokenHash || info.readyKey === key) return;
        info.readyKey = key;
        delete info.offer;
        ws.serializeAttachment(info);
        if (this.state.getWebSockets().length === 1) await this.pushTask(ws);
      });
      return;
    }
    if (msg?.type === "task.ack") {
      await this.state.blockConcurrencyWhile(async () => {
        const info = ws.deserializeAttachment() as SessionInfo;
        if (!info.offer || info.offer.id !== msg.task_id || info.offer.lease !== msg.lease_id || info.readyKey !== msg.claim_id) return;
        delete info.offer;
        delete info.readyKey;
        ws.serializeAttachment(info);
        if (this.state.getWebSockets().length === 1) await this.state.storage.deleteAlarm();
      });
      return;
    }
    if (msg?.type === "ping") {
      await this.state.storage.put("lastPingAt", now);
      try {
        ws.send(JSON.stringify({ type: "pong", ts: msg.ts ?? null, server_ts: now }));
      } catch {
        // ignore
      }
    } else if (msg?.type === "hello") {
      try {
        ws.send(JSON.stringify({ type: "hello", device_id: deviceId, server_ts: now, protocol_version: 2 }));
      } catch {
        // ignore
      }
    }
    await this.env.DB.prepare("UPDATE devices SET last_seen = ?2, realtime_connected = 1 WHERE id = ?1")
      .bind(deviceId, now)
      .run()
      .catch((err) => console.error("ws last_seen", err));
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const attachment = ws.deserializeAttachment() as { deviceId?: string } | null;
    const deviceId = attachment?.deviceId || "";
    try {
      ws.close(code, reason);
    } catch {
      // ignore
    }
    if (deviceId) {
      const remaining = this.state.getWebSockets().filter((socket) => socket !== ws);
      if (remaining.length === 0) await this.markConnected(deviceId, false);
    }
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    console.error("ws error", error);
    const attachment = ws.deserializeAttachment() as { deviceId?: string } | null;
    const deviceId = attachment?.deviceId || "";
    if (deviceId) {
      const remaining = this.state.getWebSockets().filter((socket) => socket !== ws);
      if (remaining.length === 0) await this.markConnected(deviceId, false);
    }
  }

  private async markConnected(deviceId: string, connected: boolean): Promise<void> {
    await this.env.DB.prepare(
      "UPDATE devices SET realtime_connected = ?2, last_seen = ?3 WHERE id = ?1",
    ).bind(deviceId, connected ? 1 : 0, nowSec()).run().catch((err) => console.error("ws mark", err));
  }
}

export async function notifyDevice(env: Env, deviceId: string, payload: Record<string, unknown>): Promise<{ sent: number }> {
  try {
    const stub = env.DEVICE_SESSIONS.get(env.DEVICE_SESSIONS.idFromName(deviceId));
    const res = await stub.fetch("https://device-session/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return { sent: 0 };
    const data = await res.json() as { sent?: number };
    return { sent: data.sent || 0 };
  } catch (err) {
    console.error("notify device failed", deviceId, err);
    return { sent: 0 };
  }
}

export async function devicePresence(env: Env, deviceId: string): Promise<{ connected: boolean; sockets: number }> {
  try {
    const stub = env.DEVICE_SESSIONS.get(env.DEVICE_SESSIONS.idFromName(deviceId));
    const res = await stub.fetch("https://device-session/presence");
    if (!res.ok) return { connected: false, sockets: 0 };
    const data = await res.json() as { connected?: boolean; sockets?: number };
    return { connected: !!data.connected, sockets: data.sockets || 0 };
  } catch {
    return { connected: false, sockets: 0 };
  }
}
