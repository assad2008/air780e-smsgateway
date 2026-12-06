import WebSocket from "ws";

const base = process.env.BASE || "https://airsms.pubapp.dev";
const wsBase = process.env.WS_BASE || "wss://airsms.pubapp.dev/device/ws";
const deviceToken = process.env.DEVICE_TOKEN || "";
const smsToken = process.env.SMS_API_TOKEN || "";
const deviceId = process.env.DEVICE_ID || "air780e-001";
if (!deviceToken || !smsToken) {
  console.error("Set DEVICE_TOKEN and SMS_API_TOKEN environment variables.");
  process.exitCode = 1;
}

const ws = new WebSocket(wsBase, { headers: { "X-Device-Token": deviceToken, "X-Device-Id": deviceId } });
let hint = null;
const timeout = setTimeout(() => {
  console.error(JSON.stringify({ ok: false, reason: "timeout", hint }));
  ws.close();
  process.exitCode = 1;
}, 20000);

ws.on("message", async (data) => {
  const msg = JSON.parse(data.toString());
  console.log("ws", msg);
  if (msg.type === "hello" && !hint) {
    const idem = `hint-${Date.now()}`;
    const res = await fetch(`${base}/api/v1/sms`, {
      method: "POST",
      headers: { Authorization: `Bearer ${smsToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: deviceId, to: "+8613800000000", content: "wss hint test", idempotency_key: idem }),
    });
    console.log("send", res.status, await res.text());
  }
  if (msg.type === "hint") {
    hint = msg;
    clearTimeout(timeout);
    ws.close();
    console.log(JSON.stringify({ ok: true, hint }));
  }
});

ws.on("error", (err) => {
  console.error("ws error", err.message);
  clearTimeout(timeout);
  process.exitCode = 1;
});
