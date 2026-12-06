local util = require("util")
local settings = require("settings")
local telemetry = require("telemetry")

local tasks = require("task_mgr")
local api = require("api_client")
local realtime = {}

local ws = nil
local connected = false
local reconnects = 0
local signed_connection = false

local function send(payload)
    if not ws or not connected then return false end
    local text = util.json_encode(payload)
    if not text then return false end
    local ok = pcall(function() return ws:send(text) end)
    return ok
end

local function announce_ready(key)
    if key then send({ type = "task.ready", claim_id = key }) end
end

local function on_event(client, event, data)
    if event == "conack" then
        connected = true
        reconnects = reconnects + 1
        _G.WS_RECONNECTS = reconnects
        telemetry.set_ws_mode("wss")
        util.log("info", "ws", "connected")
        send({ type = "hello", device_id = settings.device_id(), script_version = _G.VERSION or "0.1.0", protocol_version = 3 })
        announce_ready(tasks.ready_key())
        sys.publish("WS_CONNECTED")
        sys.publish("TASK_HINT", "ws_connected")
        sys.publish("SMS_RECONNECTED")
    elseif event == "recv" then
        local msg = util.json_decode(data)
        if type(msg) == "table" then
            if msg.type == "task.offer" then
                if tasks.accept_offer(msg.claim_id, msg.task) then
                    send({ type = "task.ack", claim_id = msg.claim_id, task_id = msg.task.id, lease_id = msg.task.lease_id })
                end
            elseif msg.type == "hint" then
                sys.publish("TASK_HINT", msg.reason or "hint")
            elseif msg.type == "collect" then
                sys.publish("COLLECT_NOW", msg.request_id or "")
            elseif msg.type == "config.changed" then
                sys.publish("CONFIG_CHANGED", msg.revision)
            elseif msg.type == "pong" then
                -- 心跳应答
            elseif msg.type == "hello" then
                sys.publish("WS_HELLO", msg)
            end
        end
    elseif event == "disconnect" then
        connected = false
        telemetry.set_ws_mode("fallback")
        util.log("warn", "ws", "disconnected")
        sys.publish("WS_DISCONNECTED")
        if signed_connection then
            -- Give a disconnected signed session a new nonce and a short reconnect delay.
            sys.timerStart(function()
                if ws == client and not connected then sys.publish("WS_RESTART") end
            end, 3000)
        end
        sys.publish("TASK_HINT", "ws_disconnected")
    end
end

function realtime.start()
    if not websocket then return false end
    local url = settings.realtime_url()
    if type(url) ~= "string" or #url < 8 then return false end
    ws = websocket.create(nil, url, 60)
    if not ws then return false end
    local configured, signed = pcall(function()
        local headers = api.ws_headers()
        ws:headers(headers)
        return headers["X-Signature"] ~= nil
    end)
    if not configured then
        pcall(function() ws:close() end)
        ws = nil
        return false
    end
    signed_connection = signed
    if ws.autoreconn then ws:autoreconn(not signed, 5000) end
    local current = ws
    ws:on(function(client, event, data)
        if ws == current then on_event(client, event, data) end
    end)
    local ok = ws:connect()
    if not ok then
        pcall(function() ws:close() end)
        ws = nil
        return false
    end
    return true
end

function realtime.stop()
    connected = false
    if ws then
        local old = ws
        ws = nil
        pcall(function() old:close() end)
    end
end

function realtime.connected()
    if not ws or not connected then return false end
    local ok, ready = pcall(function() return ws:ready() end)
    return ok and ready == true
end

function realtime.reconnects()
    return reconnects
end

function realtime.run()
    sys.subscribe("TASK_READY_KEY", announce_ready)
    sys.taskInit(function()
        local ip = socket and socket.localIP and socket.localIP()
        if type(ip) ~= "string" or #ip == 0 then
            sys.waitUntil("NET_READY", 300000)
        end
        sys.wait(2000)
        while true do
            local cfg = settings.current()
            if cfg.realtime_enabled == false or not websocket then
                realtime.stop()
                telemetry.set_ws_mode("fallback")
                sys.waitUntil("WS_RESTART", 60000)
            else
                realtime.stop()
                local ok = realtime.start()
                telemetry.set_ws_mode(ok and "wss" or "fallback")
                if not ok then
                    util.log("warn", "ws", "start failed, retry in 15s")
                    sys.waitUntil("WS_RESTART", 15000)
                else
                    local hb = math.max(30, tonumber(cfg.heartbeat_interval_s) or 120)
                    local idle = 0
                    while true do
                        local woke = sys.waitUntil("WS_RESTART", hb * 1000)
                        if woke then break end
                        if realtime.connected() then
                            idle = 0
                            send({ type = "ping", ts = util.now() })
                        else
                            idle = idle + 1
                            if idle >= 2 then
                                util.log("warn", "ws", "connection lost, restart")
                                break
                            end
                        end
                    end
                end
            end
        end
    end)
end

return realtime
