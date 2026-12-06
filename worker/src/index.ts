import type { Env } from "./types";
import { DeviceSession } from "./session";
import { ApiError, errorResponse, json, jsonParse, nowSec, parseJsonBytes, readRawBody, safeEqualSecret } from "./util";
import { authenticateAdmin, authenticateDevice, createSessionToken, verifyAdminPassword, SESSION_COOKIE } from "./auth";
import { handleIngest } from "./ingest";
import { handleSendSms, handleDeviceConfig, handleDeviceConfigAck, handleCallbackSink, handleHealth, handleDeviceFota, handleDeviceFotaPackage } from "./public";
import { beginTask, claimTask, resultAndClaim } from "./tasks";
import { runCron } from "./cron";
import { touchDevice } from "./db";
import {
  adminArchiveCreate,
  adminArchiveDelete,
  adminArchiveDownload,
  adminArchivePreview,
  adminArchives,
  adminAudit,
  adminCallbackEndpointCreate,
  adminCallbackEndpointDelete,
  adminCallbackEndpoints,
  adminCallbackRedeliver,
  adminCallbacksList,
  adminDeviceCollect,
  adminDeviceCollectList,
  adminDeviceCreate,
  adminDeviceDetail,
  adminDevicePatch,
  adminDeviceRotate,
  adminDeviceSession,
  adminDevicesList,
  adminFotaCreate,
  adminFotaList,
  adminFotaPatch,
  adminFotaUpload,
  adminGroupCreate,
  adminGroupGrantPut,
  adminGroupGrants,
  adminGroups,
  adminMe,
  adminMeta,
  adminMetrics,
  adminNotificationCreate,
  adminNotificationDelete,
  adminNotificationPatch,
  adminNotificationTest,
  adminNotifications,
  adminOverview,
  adminSendSms,
  adminSettingsGet,
  adminSettingsPut,
  adminSinkList,
  adminSmsDetail,
  adminSmsList,
  adminStatusApi,
  adminTaskCancel,
  adminTasksList,
} from "./admin";
import { renderCss, renderFavicon, renderHtml, renderJs } from "./ui";

export { DeviceSession };

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const response = await route(request, env, ctx);
      // WebSocket Upgrade 响应不能重新构造，否则 101 会被运行时拒绝。
      if (response.status === 101 || (response as Response & { webSocket?: unknown }).webSocket) return response;
      return withSecurityHeaders(response);
    } catch (err) {
      return withSecurityHeaders(errorResponse(err));
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runCron(env, ctx, controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === "GET" && path === "/health") return handleHealth(env);
  if (method === "POST" && path === "/api/v1/sms") return handleSendSms(request, env, ctx);
  if (method === "POST" && path === "/api/v1/callback-sink") return handleCallbackSink(request, env);
  if (method === "POST" && path === "/api/v1/cron-tick") {
    const auth = request.headers.get("Authorization") || "";
    const token = request.headers.get("X-Cron-Token") || (auth.startsWith("Bearer ") ? auth.slice(7) : "");
    if (!safeEqualSecret(token, env.SMS_API_TOKEN)) throw new ApiError(401, "AUTH_REQUIRED");
    await runCron(env, ctx, Date.now());
    return json({ ok: true, server_ts: nowSec() });
  }

  if (method === "POST" && path === "/ingest") {
    const { raw, identity } = await deviceAuthAndBody(request, env);
    return handleIngest(request, env, ctx, identity, parseJsonBytes(raw));
  }
  if (method === "GET" && path === "/device/config") {
    const identity = await authenticateDevice(request, env, new Uint8Array());
    return handleDeviceConfig(request, env, identity);
  }
  if (method === "POST" && path === "/device/config/ack") {
    const { raw, identity } = await deviceAuthAndBody(request, env);
    return handleDeviceConfigAck(request, env, identity, parseJsonBytes(raw));
  }
  if (method === "POST" && path === "/api/tasks/claim") {
    const { identity, raw } = await deviceAuthAndBody(request, env);
    // 旧脚本可能发送空 body 或 []，继续按无领取编号处理。
    const body = raw.length
      ? jsonParse<{ claim_id?: unknown } | null | undefined>(new TextDecoder().decode(raw), undefined)
      : null;
    if (body === undefined) throw new ApiError(400, "INVALID_JSON");
    const device = await import("./db").then(({ getDevice }) => getDevice(env, identity.deviceId));
    if (!device) throw new ApiError(404, "DEVICE_NOT_FOUND");
    await touchDevice(env, identity.deviceId);
    const tasks = await claimTask(env, device, body?.claim_id ?? null);
    return json({ tasks, server_ts: nowSec() });
  }
  const beginMatch = /^\/api\/tasks\/([^/]+)\/begin$/.exec(path);
  if (method === "POST" && beginMatch) {
    const { raw, identity } = await deviceAuthAndBody(request, env);
    const body = parseJsonBytes(raw);
    const leaseId = typeof body.lease_id === "string" ? body.lease_id : "";
    if (!leaseId) throw new ApiError(400, "INVALID_REQUEST", "lease_id 必填");
    const device = await import("./db").then(({ getDevice }) => getDevice(env, identity.deviceId));
    if (!device) throw new ApiError(404, "DEVICE_NOT_FOUND");
    await touchDevice(env, identity.deviceId);
    const result = await beginTask(env, ctx, device, decodeURIComponent(beginMatch[1]!), leaseId);
    return json(result);
  }
  const resultMatch = /^\/api\/tasks\/([^/]+)\/result$/.exec(path);
  if (method === "POST" && resultMatch) {
    const { raw, identity } = await deviceAuthAndBody(request, env);
    const body = parseJsonBytes(raw);
    const device = await import("./db").then(({ getDevice }) => getDevice(env, identity.deviceId));
    if (!device) throw new ApiError(404, "DEVICE_NOT_FOUND");
    await touchDevice(env, identity.deviceId);
    const result = await resultAndClaim(env, ctx, device, decodeURIComponent(resultMatch[1]!), body);
    return json(result);
  }
  if (method === "GET" && path === "/device/ws") {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") throw new ApiError(426, "METHOD_NOT_ALLOWED", "需要 WebSocket Upgrade");
    const identity = await authenticateDevice(request, env, new Uint8Array());
    const headers = new Headers(request.headers);
    headers.set("X-Device-Id", identity.deviceId);
    headers.set("X-Session-Token-Hash", identity.tokenHash);
    const stub = env.DEVICE_SESSIONS.get(env.DEVICE_SESSIONS.idFromName(identity.deviceId));
    return stub.fetch(new Request(request, { headers }));
  }
  if (method === "GET" && path === "/device/fota") {
    const identity = await authenticateDevice(request, env, new Uint8Array());
    return handleDeviceFota(request, env, identity);
  }
  const fotaPkg = /^\/device\/fota\/([^/]+)\/package$/.exec(path);
  if (method === "GET" && fotaPkg) {
    const identity = await authenticateDevice(request, env, new Uint8Array());
    return handleDeviceFotaPackage(request, env, identity, decodeURIComponent(fotaPkg[1]!));
  }

  if (path === "/api/admin/auth-info" && method === "GET") {
    return json({
      password: !!env.ADMIN_PASSWORD_HASH,
      access: !!(env.ACCESS_AUD && env.ACCESS_TEAM_DOMAIN),
      token_fallback: !env.ADMIN_PASSWORD_HASH && !env.ACCESS_AUD && !!env.ADMIN_TOKEN,
    });
  }
  if (path === "/api/admin/login" && method === "POST") return handleAdminLogin(request, env);
  if (path === "/api/admin/logout" && method === "POST") return handleAdminLogout(request);

  if (path === "/api/status" && method === "GET") {
    const identity = await authenticateAdmin(request, env);
    return adminStatusApi(env, identity, url);
  }
  if (path === "/api/sms" && method === "GET") {
    const identity = await authenticateAdmin(request, env);
    return adminSmsList(env, identity, url);
  }

  if (path.startsWith("/api/admin/")) {
    return handleAdmin(request, env, ctx, url);
  }

  if (method === "GET" && path === "/") return htmlResponse(renderHtml());
  if (method === "GET" && path === "/app.css") return cssResponse(renderCss());
  if (method === "GET" && path === "/app.js") return jsResponse(renderJs());
  if (method === "GET" && path === "/favicon.svg") return svgResponse(renderFavicon());

  if (path.startsWith("/api/")) {
    throw new ApiError(404, "NOT_FOUND");
  }
  if (method === "GET") return htmlResponse(renderHtml());
  throw new ApiError(404, "NOT_FOUND");
}

async function handleAdmin(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const identity = await authenticateAdmin(request, env);
  const path = url.pathname.slice("/api/admin".length) || "/";
  const method = request.method.toUpperCase();
  if (method === "GET" && path === "/me") return adminMe(env, identity);
  if (method === "GET" && path === "/meta") return adminMeta(env, identity);
  if (method === "GET" && path === "/overview") return adminOverview(env, identity);
  if (method === "POST" && path === "/send") return adminSendSms(env, ctx, request, identity, await parseJson(request));

  if (method === "GET" && path === "/devices") return adminDevicesList(env, identity);
  if (method === "POST" && path === "/devices") {
    const body = await parseJson(request);
    return adminDeviceCreate(env, ctx, identity, body);
  }
  const deviceMatch = /^\/devices\/([^/]+)$/.exec(path);
  if (deviceMatch) {
    const id = decodeURIComponent(deviceMatch[1]!);
    if (method === "GET") return adminDeviceDetail(env, identity, id);
    if (method === "PATCH") return adminDevicePatch(env, ctx, identity, id, await parseJson(request));
  }
  const rotateMatch = /^\/devices\/([^/]+)\/rotate-token$/.exec(path);
  if (method === "POST" && rotateMatch) return adminDeviceRotate(env, ctx, identity, decodeURIComponent(rotateMatch[1]!));
  const collectMatch = /^\/devices\/([^/]+)\/collect$/.exec(path);
  if (method === "POST" && collectMatch) return adminDeviceCollect(env, ctx, identity, decodeURIComponent(collectMatch[1]!));
  const sessionMatch = /^\/devices\/([^/]+)\/session$/.exec(path);
  if (method === "GET" && sessionMatch) return adminDeviceSession(env, identity, decodeURIComponent(sessionMatch[1]!));
  const collectListMatch = /^\/devices\/([^/]+)\/collect-requests$/.exec(path);
  if (method === "GET" && collectListMatch) return adminDeviceCollectList(env, identity, decodeURIComponent(collectListMatch[1]!));

  if (method === "GET" && path === "/groups") return adminGroups(env, identity);
  if (method === "POST" && path === "/groups") return adminGroupCreate(env, identity, await parseJson(request));
  const grantsMatch = /^\/groups\/([^/]+)\/grants$/.exec(path);
  if (grantsMatch) {
    const groupId = decodeURIComponent(grantsMatch[1]!);
    if (method === "GET") return adminGroupGrants(env, identity, groupId);
    if (method === "PUT") return adminGroupGrantPut(env, identity, groupId, await parseJson(request));
  }

  if (method === "GET" && path === "/sms") return adminSmsList(env, identity, url);
  const smsMatch = /^\/sms\/([^/]+)$/.exec(path);
  if (method === "GET" && smsMatch) return adminSmsDetail(env, identity, decodeURIComponent(smsMatch[1]!));
  if (method === "GET" && path === "/tasks") return adminTasksList(env, identity, url);
  const cancelMatch = /^\/tasks\/([^/]+)\/cancel$/.exec(path);
  if (method === "POST" && cancelMatch) return adminTaskCancel(env, ctx, identity, decodeURIComponent(cancelMatch[1]!));

  if (method === "GET" && path === "/callbacks") return adminCallbacksList(env, identity, url);
  const redeliverMatch = /^\/callbacks\/([^/]+)\/redeliver$/.exec(path);
  if (method === "POST" && redeliverMatch) return adminCallbackRedeliver(env, ctx, identity, decodeURIComponent(redeliverMatch[1]!));
  if (method === "GET" && path === "/callback-sink") return adminSinkList(env, identity);
  if (method === "GET" && path === "/callback-endpoints") return adminCallbackEndpoints(env, identity);
  if (method === "POST" && path === "/callback-endpoints") return adminCallbackEndpointCreate(env, identity, await parseJson(request));
  const callbackEndpointMatch = /^\/callback-endpoints\/([^/]+)$/.exec(path);
  if (method === "DELETE" && callbackEndpointMatch) return adminCallbackEndpointDelete(env, identity, decodeURIComponent(callbackEndpointMatch[1]!));

  const settingsMatch = /^\/settings\/([^/]+)\/([^/]+)$/.exec(path);
  if (settingsMatch) {
    const scope = decodeURIComponent(settingsMatch[1]!);
    const id = decodeURIComponent(settingsMatch[2]!);
    if (method === "GET") return adminSettingsGet(env, identity, scope, id);
    if (method === "PUT") return adminSettingsPut(env, ctx, identity, scope, id, await parseJson(request));
    if (method === "DELETE") {
      return adminSettingsPut(env, ctx, identity, scope, id, { overrides: {}, expected_revision: url.searchParams.has("expected_revision") ? Number(url.searchParams.get("expected_revision")) : undefined });
    }
  }

  if (method === "GET" && path === "/notifications") return adminNotifications(env, identity, url);
  if (method === "POST" && path === "/notifications") return adminNotificationCreate(env, identity, await parseJson(request));
  const notifMatch = /^\/notifications\/([^/]+)$/.exec(path);
  if (notifMatch) {
    const id = decodeURIComponent(notifMatch[1]!);
    if (method === "PATCH") return adminNotificationPatch(env, identity, id, await parseJson(request));
    if (method === "DELETE") return adminNotificationDelete(env, identity, id);
  }
  const notifTest = /^\/notifications\/([^/]+)\/test$/.exec(path);
  if (method === "POST" && notifTest) return adminNotificationTest(env, identity, decodeURIComponent(notifTest[1]!));

  if (method === "GET" && path === "/metrics") return adminMetrics(env, identity, url);
  if (method === "GET" && path === "/audit") return adminAudit(env, identity, url);

  if (method === "GET" && path === "/archives") return adminArchives(env, identity, url);
  if (method === "POST" && path === "/archives/preview") return adminArchivePreview(env, identity, await parseJson(request));
  if (method === "POST" && path === "/archives") return adminArchiveCreate(env, identity, await parseJson(request));
  const archiveDownload = /^\/archives\/([^/]+)\/download$/.exec(path);
  if (method === "GET" && archiveDownload) return adminArchiveDownload(env, identity, decodeURIComponent(archiveDownload[1]!));
  const archiveMatch = /^\/archives\/([^/]+)$/.exec(path);
  if (method === "DELETE" && archiveMatch) return adminArchiveDelete(env, identity, decodeURIComponent(archiveMatch[1]!));

  if (method === "GET" && path === "/fota") return adminFotaList(env, identity);
  if (method === "POST" && path === "/fota") return adminFotaCreate(env, identity, await parseJson(request));
  const fotaMatch = /^\/fota\/([^/]+)$/.exec(path);
  if (method === "PATCH" && fotaMatch) return adminFotaPatch(env, identity, decodeURIComponent(fotaMatch[1]!), await parseJson(request));
  const fotaUpload = /^\/fota\/([^/]+)\/package$/.exec(path);
  if (method === "PUT" && fotaUpload) return adminFotaUpload(env, identity, request, decodeURIComponent(fotaUpload[1]!));

  throw new ApiError(404, "NOT_FOUND");
}

async function handleAdminLogin(request: Request, env: Env): Promise<Response> {
  const body = await parseJson(request);
  const username = typeof body.username === "string" ? body.username.trim().slice(0, 128) : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!username || !password || password.length > 512) throw new ApiError(401, "LOGIN_FAILED");
  const ok = await verifyAdminPassword(env, username, password);
  if (!ok) throw new ApiError(401, "LOGIN_FAILED");
  const token = await createSessionToken(env, username);
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return json({ ok: true, username }, 200, {
    "Set-Cookie": `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${secure}`,
    "Cache-Control": "no-store",
  });
}

async function handleAdminLogout(request: Request): Promise<Response> {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return json({ ok: true }, 200, {
    "Set-Cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    "Cache-Control": "no-store",
  });
}

async function deviceAuthAndBody(request: Request, env: Env): Promise<{ raw: Uint8Array; identity: Awaited<ReturnType<typeof authenticateDevice>> }> {
  const raw = await readRawBody(request, 262144);
  const identity = await authenticateDevice(request, env, raw);
  return { raw, identity };
}

async function parseJson(request: Request): Promise<Record<string, unknown>> {
  return parseJsonBytes(await readRawBody(request, 262144));
}

function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function htmlResponse(html: string): Response {
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

function cssResponse(css: string): Response {
  return new Response(css, {
    headers: { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-cache" },
  });
}

function jsResponse(js: string): Response {
  return new Response(js, {
    headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-cache" },
  });
}

function svgResponse(svg: string): Response {
  return new Response(svg, {
    headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" },
  });
}
