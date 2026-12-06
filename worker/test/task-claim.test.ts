/// <reference types="node" />
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claimTask, resultAndClaim } from "../src/tasks";
import { DeviceSession } from "../src/session";
import worker from "../src/index";
import { sha256Hex } from "../src/util";
vi.mock("../src/callbacks", async (original) => ({
  ...await original<typeof import("../src/callbacks")>(),
  deliverCallbackEvent: vi.fn().mockResolvedValue(undefined),
}));
import type { DeviceRow, Env } from "../src/types";

let sqlite: DatabaseSync;
let env: Env;
const device = { id: "local", group_id: "default" } as DeviceRow;
const key = "a".repeat(32);

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const name of readdirSync(migrations).filter(name => name.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(new URL(name, migrations), "utf8"));
  }
  sqlite.exec("INSERT INTO devices(id,name,created_at,updated_at) VALUES('local','local',1,1)");
  const insert = sqlite.prepare(`INSERT INTO sms_tasks
    (id,device_id,recipient,content,idempotency_key,request_hash,callback_url,created_at,updated_at)
    VALUES(?1,'local','test','test',?1,'test','test',1,1)`);
  for (const id of ["first", "second"]) insert.run(id);
  env = { DB: {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql);
      let values: SQLInputValue[] = [];
      return {
        bind(...args: SQLInputValue[]) { values = args; return this; },
        async run() { return { meta: { changes: Number(statement.run(...values).changes) } }; },
        async first() { return statement.get(...values) ?? null; },
        async all() { return { results: statement.all(...values) }; },
      };
    },
  } } as unknown as Env;
});
afterEach(() => sqlite.close());

it("returns the same lease to overlapping claim retries and leaves the next SMS pending", async () => {
  const [a, b] = await Promise.all([claimTask(env, device, key), claimTask(env, device, key)]);
  expect(a[0]?.id).toBe("first");
  expect(b).toEqual(a);
  expect(sqlite.prepare("SELECT attempts FROM sms_tasks WHERE id='first'").get()?.attempts).toBe(1);
  sqlite.exec("UPDATE sms_tasks SET status='sent' WHERE id='first'");
  expect(await claimTask(env, device, key)).toEqual([]);
  expect((await claimTask(env, device))[0]?.id).toBe("second");
});

it("issues a fresh permit ID after an expired lease even if the claim request is retried", async () => {
  const [first] = await claimTask(env, device, key);
  sqlite.exec("UPDATE sms_tasks SET lease_until=0 WHERE id='first'");
  const [again] = await claimTask(env, device, key);
  expect(again.id).toBe(first.id);
  expect(again.lease_id).not.toBe(first.lease_id);
});

const ctx = { waitUntil() {} } as unknown as ExecutionContext;
const nextKey = "b".repeat(32);

it("replays a lost combined result with the same next lease and stored modem timings", async () => {
  const [first] = await claimTask(env, device, key);
  sqlite.exec("UPDATE sms_tasks SET status='sending' WHERE id='first'");
  const body = { status: "sent", lease_id: first.lease_id, next_claim_id: nextKey,
    device_received_at: 1800000000, before_modem_ms: 84, modem_wait_ms: 1234 };
  const one = await resultAndClaim(env, ctx, device, first.id, body);
  const two = await resultAndClaim(env, ctx, device, first.id, body);
  expect(one).toMatchObject({ tasks: [{ id: "second" }] });
  expect(two).toMatchObject({ idempotent: true, tasks: ("tasks" in one) && one.tasks });
  expect(sqlite.prepare("SELECT attempts FROM sms_tasks WHERE id='second'").get()?.attempts).toBe(1);
  expect(sqlite.prepare("SELECT before_modem_ms,modem_wait_ms FROM sms_tasks WHERE id='first'").get())
    .toMatchObject({ before_modem_ms: 84, modem_wait_ms: 1234 });
});

it("accepts older result payloads without reserving the next SMS", async () => {
  const [first] = await claimTask(env, device, key);
  sqlite.exec("UPDATE sms_tasks SET status='sending' WHERE id='first'");
  expect(await resultAndClaim(env, ctx, device, first.id, { status: "sent", lease_id: first.lease_id }))
    .toEqual({ ok: true, idempotent: false });
  expect(sqlite.prepare("SELECT status FROM sms_tasks WHERE id='second'").get()?.status).toBe("pending");
});

function connection(tokenHash = "hash") {
  sqlite.prepare("INSERT INTO device_credentials(token_hash,device_id,token_hint,created_at) VALUES(?,'local','hint',1)").run(tokenHash);
  let attachment: unknown = { deviceId: "local", tokenHash };
  const frames: { type: string; task?: { id: string; lease_id: string }; claim_id?: string }[] = [];
  const ws = {
    serializeAttachment: (value: unknown) => { attachment = structuredClone(value); },
    deserializeAttachment: () => structuredClone(attachment),
    send: (value: string) => frames.push(JSON.parse(value)),
  } as unknown as WebSocket;
  const storage = { setAlarm: vi.fn(), deleteAlarm: vi.fn() };
  const state = { storage, getWebSockets: () => [ws], blockConcurrencyWhile: (fn: () => Promise<unknown>) => fn() };
  const session = new DeviceSession(state as unknown as DurableObjectState, env);
  const send = (frame: object) => session.webSocketMessage(ws, JSON.stringify(frame));
  const notify = () => session.fetch(new Request("https://session/notify", {
    method: "POST", body: JSON.stringify({ type: "hint", reason: "task" }),
  }));
  return { ws, state, storage, frames, send, notify, session };
}

it("gives legacy sockets hints only and pushes one recoverable lease to a ready socket", async () => {
  const c = connection();
  await c.notify();
  expect(c.frames).toEqual([{ type: "hint", reason: "task" }]);
  expect(sqlite.prepare("SELECT SUM(attempts) AS n FROM sms_tasks").get()?.n).toBe(0);
  await c.send({ type: "task.ready", claim_id: key });
  const offer = c.frames.at(-1)!;
  expect(offer).toMatchObject({ type: "task.offer", task: { id: "first" }, claim_id: key });
  expect(await claimTask(env, device, key)).toEqual([offer.task]);
  // Rehydrate the DO with the saved socket attachment, as the runtime does.
  const resumed = new DeviceSession(c.state as unknown as DurableObjectState, env);
  await resumed.alarm();
  expect(c.frames.at(-1)).toEqual(offer);
  await c.send({ type: "task.ack", claim_id: key, task_id: "first", lease_id: "stale" });
  expect(c.storage.deleteAlarm).not.toHaveBeenCalled();
  await c.send({ type: "task.ack", claim_id: key, task_id: "first", lease_id: offer.task!.lease_id });
  expect(c.storage.deleteAlarm).toHaveBeenCalledOnce();
  const count = c.frames.length;
  await resumed.alarm();
  expect(c.frames).toHaveLength(count);
});

it("pushes at enqueue when idle, bounds unacknowledged retries and falls back to the same lease", async () => {
  const c = connection();
  sqlite.exec("UPDATE sms_tasks SET status='sent'");
  await c.send({ type: "task.ready", claim_id: key });
  expect(c.frames).toHaveLength(0);
  sqlite.exec("UPDATE sms_tasks SET status='pending' WHERE id='first'");
  await c.notify();
  await c.session.alarm();
  await c.session.alarm();
  await c.session.alarm();
  expect(c.frames.map(frame => frame.type)).toEqual(["task.offer", "task.offer", "task.offer", "hint"]);
  expect((await claimTask(env, device, key))[0]).toEqual(c.frames[0].task);
});

it("never resends SMS content to revoked sockets", async () => {
  const c = connection();
  await c.send({ type: "task.ready", claim_id: key });
  sqlite.exec("UPDATE device_credentials SET revoked_at=1");
  await c.session.alarm();
  expect(c.frames.map(frame => frame.type)).toEqual(["task.offer", "hint"]);
});

it("runs the admin-send, push, begin, result and task-detail routes together", async () => {
  const c = connection(await sha256Hex("test-device"));
  sqlite.exec("UPDATE sms_tasks SET status='sent'");
  const scheduled: Promise<unknown>[] = [];
  const context = { waitUntil(p: Promise<unknown>) { scheduled.push(p); } } as ExecutionContext;
  Object.assign(env, {
    ADMIN_TOKEN: "test-admin", CALLBACK_SECRET: "test-callback",
    DEVICE_SESSIONS: { idFromName: (id: string) => id, get: () => ({
      fetch: (url: string, init: RequestInit) => c.session.fetch(new Request(url, init)),
    }) },
  });
  async function call(path: string, body?: object) {
    const headers: Record<string, string> = path.startsWith("/api/admin/") ? { "X-Admin-Token": "test-admin" } :
      { "X-Device-Token": "test-device", "X-Device-Id": "local" };
    const req = new Request("https://test.local" + path, {
      method: body ? "POST" : "GET", headers: { ...headers, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const res = await worker.fetch(req, env, context);
    const data = await res.json() as Record<string, any>;
    expect(res.ok, JSON.stringify(data)).toBe(true);
    return data;
  }
  await c.send({ type: "task.ready", claim_id: key });
  const submit = (id: string) => call("/api/admin/send", {
    device_id: "local", to: "+8613800000000", content: "test", idempotency_key: id,
  });
  const first = await submit("admin-first");
  await Promise.all(scheduled.splice(0));
  const offer = c.frames[0].task!;
  expect(offer.id).toBe(first.task_id);
  await c.send({ type: "task.ack", claim_id: key, task_id: offer.id, lease_id: offer.lease_id });
  const second = await submit("admin-second");
  await Promise.all(scheduled.splice(0));
  await call("/api/tasks/" + offer.id + "/begin", { lease_id: offer.lease_id });
  const reported = await call("/api/tasks/" + offer.id + "/result", {
    lease_id: offer.lease_id, status: "sent", next_claim_id: nextKey, before_modem_ms: 800, modem_wait_ms: 1300,
  });
  expect(reported.tasks[0].id).toBe(second.task_id);
  const detail = await call("/api/admin/sms/" + offer.id);
  expect(detail.message).toMatchObject({ status: "sent", before_modem_ms: 800, modem_wait_ms: 1300 });
  await Promise.all(scheduled);
});
