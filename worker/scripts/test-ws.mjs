import WebSocket from "ws";

const base = process.env.WS_BASE || "wss://airsms.pubapp.dev/device/ws";
const token = process.env.DEVICE_TOKEN || "";
const deviceId = process.env.DEVICE_ID || "air780e-001";
if (!token) {
  console.error("Set DEVICE_TOKEN (and optionally DEVICE_ID / WS_BASE).");
  process.exitCode = 1;
}
const ws = new WebSocket(base, {
  headers: {
    "X-Device-Token": token,
    "X-Device-Id": deviceId,
  },
});

const timer = setTimeout(() => {
  console.error("timeout waiting for hello/pong");
  ws.close();
  process.exitCode = 1;
}, 15000);

ws.on("open", () => {
  console.log("open");
  ws.send(JSON.stringify({ type: "ping", ts: Math.floor(Date.now() / 1000) }));
});

ws.on("message", (data) => {
  const text = data.toString();
  console.log("message", text);
  const msg = JSON.parse(text);
  if (msg.type === "pong") {
    clearTimeout(timer);
    ws.close();
  }
});

ws.on("error", (err) => {
  console.error("ws error", err.message);
  clearTimeout(timer);
  process.exitCode = 1;
});

ws.on("close", (code, reason) => {
  console.log("close", code, reason.toString());
});
