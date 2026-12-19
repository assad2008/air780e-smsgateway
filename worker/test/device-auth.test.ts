/// <reference types="node" />
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authenticateDevice } from "../src/auth";
import worker from "../src/index";
import { sha256Hex } from "../src/util";
import type { Env } from "../src/types";

let sqlite: DatabaseSync;
let env: Env;
const token = "test-device-token";
const deviceId = "air780e-001";

beforeEach(async () => {
  sqlite = new DatabaseSync(":memory:");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const name of readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(new URL(name, migrations), "utf8"));
  }
  sqlite.exec(`INSERT INTO devices(id,name,created_at,updated_at) VALUES('${deviceId}','Device',1,1)`);
  const tokenHash = await sha256Hex(token);
  sqlite.prepare(
    "INSERT INTO device_credentials(token_hash,device_id,token_hint,created_at) VALUES(?1,?2,'hint',1)",
  ).run(tokenHash, deviceId);
  env = {
    DB: {
      prepare(sql: string) {
        const statement = sqlite.prepare(sql);
        let values: SQLInputValue[] = [];
        return {
          bind(...args: SQLInputValue[]) {
            values = args;
            return this;
          },
          async run() {
            return { meta: { changes: Number(statement.run(...values).changes) } };
          },
          async first() {
            return statement.get(...values) ?? null;
          },
          async all() {
            return { results: statement.all(...values) };
          },
        };
      },
    },
    DEVICE_SESSIONS: {
      idFromName: (id: string) => id,
      get: () => ({
        fetch: async (request: Request) => {
          expect(request.headers.get("X-Device-Id")).toBe(deviceId);
          return new Response(null, { status: 204 });
        },
      }),
    },
  } as unknown as Env;
});

afterEach(() => sqlite.close());

describe("device identity header", () => {
  it("accepts matching and LuatOS percent-encoded device IDs", async () => {
    for (const claimed of [deviceId, "air780e%2D001"]) {
      const identity = await authenticateDevice(new Request("https://test.local/device/ws", {
        headers: { "X-Device-Token": token, "X-Device-Id": claimed },
      }), env);
      expect(identity.deviceId).toBe(deviceId);
    }
  });

  it("rejects another device ID even when percent-encoded", async () => {
    for (const claimed of ["air780e-002", "air780e%2D002", "air780e-001%00"]) {
      await expect(authenticateDevice(new Request("https://test.local/device/ws", {
        headers: { "X-Device-Token": token, "X-Device-Id": claimed },
      }), env)).rejects.toMatchObject({ status: 403 });
    }
  });

  it("upgrades the WebSocket with a LuatOS-encoded device ID", async () => {
    const response = await worker.fetch(new Request("https://test.local/device/ws", {
      headers: {
        Upgrade: "websocket",
        "X-Device-Token": token,
        "X-Device-Id": "air780e%2D001",
      },
    }), env, { waitUntil() {} } as unknown as ExecutionContext);
    expect(response.status).toBe(204);
  });
});
