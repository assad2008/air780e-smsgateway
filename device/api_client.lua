local util = require("util")
local settings = require("settings")

require "sys"
require "sysplus"

local api = {}

local http_busy = false
local task_waiters = 0

local function lock_http(priority)
    if priority then task_waiters = task_waiters + 1 end
    while http_busy or (not priority and task_waiters > 0) do
        sys.wait(25)
    end
    if priority then task_waiters = task_waiters - 1 end
    http_busy = true
end

local function unlock_http()
    http_busy = false
end

local function timeout_ms()
    local cfg = settings.current()
    return tonumber(cfg.http_timeout_ms) or 15000
end

local function make_headers(method, path, body_text, omit_device_id)
    local cfg = settings.current()
    local headers = {
        ["Content-Type"] = "application/json",
        ["Accept"] = "application/json",
        ["X-Device-Token"] = settings.token(),
    }
    if not omit_device_id then
        headers["X-Device-Id"] = cfg.device_id
    end
    local secret = settings.secret()
    if type(secret) == "string" and #secret > 0 then
        local ts = tostring(os.time())
        local nonce = util.hex(crypto.trng(8))
        local body_hash = crypto.sha256(body_text or "")
        local canonical = method .. "\n" .. path .. "\n" .. ts .. "\n" .. nonce .. "\n" .. body_hash
        headers["X-Timestamp"] = ts
        headers["X-Nonce"] = nonce
        headers["X-Signature"] = crypto.hmac_sha256(canonical, secret)
    end
    return headers
end

function api.ws_headers()
    -- LuatOS websocket 会对 Header 值做 URL 编码（air780e-001 -> air780e%2D001）。
    -- 设备身份由 X-Device-Token 确定，WSS 不发送可被编码的 X-Device-Id。
    return make_headers("GET", "/device/ws", "", true)
end

function api.request(method, path, body, opts)
    opts = opts or {}
    local body_text
    if body == nil then
        body_text = ""
    elseif type(body) == "string" then
        body_text = body
    else
        body_text = util.json_encode(body) or ""
    end
    local headers = make_headers(method, path, body_text)
    if type(opts.headers) == "table" then
        for k, v in pairs(opts.headers) do headers[k] = v end
    end
    local url = settings.api_base() .. path

    -- EC618 + mbedTLS 同时发起多个 HTTPS 请求时容易出现 HTTP_ERROR_TIMEOUT(-8)。
    -- 所有 HTTP 请求串行执行，避免几个后台任务互相抢占 TLS 连接。
    lock_http(opts.priority)
    local ok, code, resp_headers, resp_body = pcall(function()
        return http.request(
            method,
            url,
            headers,
            body_text,
            { timeout = opts.timeout or timeout_ms() }
        ).wait()
    end)
    unlock_http()

    if not ok then
        util.log("warn", "api", method, path, "exception", tostring(code))
        _G.HTTP_FAILS = (_G.HTTP_FAILS or 0) + 1
        return -1, nil, nil, nil
    end

    local data = util.json_decode(resp_body)
    if code and code < 0 then
        _G.HTTP_FAILS = (_G.HTTP_FAILS or 0) + 1
        _G.HTTP_LAST_ERROR = code
        util.log("warn", "api", method, path, "transport", code)
    elseif code and code >= 400 then
        _G.HTTP_LAST_ERROR = code
        util.log("warn", "api", method, path, "http", code, resp_body)
    end
    return code, data, resp_body, resp_headers
end

function api.ingest(envelope)
    return api.request("POST", "/ingest", envelope)
end

function api.get_config(etag)
    local headers = {}
    if type(etag) == "string" and #etag > 0 then headers["If-None-Match"] = etag end
    return api.request("GET", "/device/config", nil, { headers = headers })
end

function api.config_ack(revision, result, error, applied_revision)
    local body = {
        revision = revision,
        result = result,
        error = error,
        applied_revision = applied_revision,
    }
    return api.request("POST", "/device/config/ack", body)
end

function api.claim(claim_id)
    return api.request("POST", "/api/tasks/claim", { claim_id = claim_id }, { priority = true })
end

function api.begin(task_id, lease_id)
    return api.request("POST", "/api/tasks/" .. task_id .. "/begin", { lease_id = lease_id }, { priority = true })
end

function api.result(task_id, lease_id, status, error, error_code, result_ts, next_claim_id, received_at, before_modem_ms, modem_wait_ms)
    return api.request("POST", "/api/tasks/" .. task_id .. "/result", {
        lease_id = lease_id,
        status = status,
        error = error,
        error_code = error_code,
        ts = result_ts, next_claim_id = next_claim_id, device_received_at = received_at,
        before_modem_ms = before_modem_ms, modem_wait_ms = modem_wait_ms,
    }, { priority = true })
end

function api.fota_manifest()
    return api.request("GET", "/device/fota")
end

return api
