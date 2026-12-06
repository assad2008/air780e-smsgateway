import crypto from "node:crypto";

const base = process.env.BASE || "http://127.0.0.1:8787";
const password = process.env.ADMIN_PASSWORD || "AirSms-Dev-2026!";

async function request(path, { method = "GET", body, cookie, headers = {} } = {}) {
  const h = { ...headers };
  if (cookie) h.Cookie = cookie;
  if (body !== undefined) h["Content-Type"] = "application/json";
  const res = await fetch(base + path, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

const login = await request("/api/admin/login", { method: "POST", body: { username: "admin", password } });
const cookie = login.headers.get("set-cookie").split(";")[0];
const deviceId = process.env.DEVICE_ID || `air780e-hmac-${Date.now().toString(36)}`;
const created = await request("/api/admin/devices", {
  method: "POST",
  cookie,
  body: { id: deviceId, name: "HMAC 测试板", group_id: "default", hmac_required: true },
});
if (created.status !== 201) {
  console.log("create failed", created.status, created.data);
  process.exitCode = 1;
} else {
  const token = created.data.token;
  const secret = created.data.hmac_secret;

  const path = "/device/config";
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(8).toString("hex");
  const body = "";
  const bodyHash = crypto.createHash("sha256").update(body).digest("hex");
  const canonical = `GET\n${path}\n${ts}\n${nonce}\n${bodyHash}`;
  const signature = crypto.createHmac("sha256", secret).update(canonical).digest("hex");

  const unsigned = await request(path, { headers: { "X-Device-Token": token } });
  const signed = await request(path, {
    headers: {
      "X-Device-Token": token,
      "X-Device-Id": deviceId,
      "X-Timestamp": ts,
      "X-Nonce": nonce,
      "X-Signature": signature,
    },
  });
  const replay = await request(path, {
    headers: {
      "X-Device-Token": token,
      "X-Device-Id": deviceId,
      "X-Timestamp": ts,
      "X-Nonce": nonce,
      "X-Signature": signature,
    },
  });
  console.log(JSON.stringify({
    deviceId,
    unsigned: { status: unsigned.status, data: unsigned.data },
    signed: { status: signed.status, revision: signed.data.revision },
    replay: { status: replay.status, data: replay.data },
  }, null, 2));
}
