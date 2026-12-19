PROJECT = "air780e-sms-gateway"
VERSION = "0.1.5"

sys = require("sys")
require "sysplus"

local util = require("util")
local store = require("queue")
local settings = require("settings")
local net = require("net_mgr")
local telemetry = require("telemetry")
local sms_mgr = require("sms_mgr")
local task_mgr = require("task_mgr")
local realtime = require("realtime")
local api = require("api_client")
local link = require("link")

local state = {
    etag = nil,
    last_inv = 0,
    last_snap = 0,
    last_cfg = 0,
    config_requested = false,
    snapshot_requested = false,
    alive = util.mono_s(),
}

local function touch()
    state.alive = util.mono_s()
end

local function config_poll()
    local code, data, _, headers = api.get_config(state.etag)
    if code == 304 then
        state.last_cfg = util.mono_s()
        return true
    end
    if code ~= 200 or type(data) ~= "table" then
        util.log("warn", "config", "fetch failed", code)
        return false
    end
    local etag = nil
    if type(headers) == "table" then
        etag = headers["etag"] or headers["ETag"]
    end
    local revision = tonumber(data.revision) or 0
    if revision > settings.revision() or not settings.has_cloud_config() then
        local ok, errors = settings.apply(data.config, revision)
        if ok then
            if etag then state.etag = etag end
            local ack_code = api.config_ack(revision, "applied", nil, revision)
            util.log("info", "config", "applied", revision, "ack", ack_code)
            sys.publish("WS_RESTART")
            sys.publish("TASK_HINT", "config_applied")
            state.last_cfg = util.mono_s()
        else
            -- 应用失败时不要缓存 ETag，否则下次会收到 304 而永远不再重试。
            state.etag = nil
            local message = type(errors) == "table" and table.concat(errors, ",") or "invalid_config"
            api.config_ack(revision, "rejected", message, settings.revision())
            util.log("error", "config", "rejected", revision, message, util.json_encode(data.config))
        end
    else
        if etag then state.etag = etag end
        -- 云端可能丢失了回执；重复确认是幂等的。
        api.config_ack(settings.revision(), "applied", nil, settings.revision())
    end
    state.last_cfg = util.mono_s()
    return true
end

local function send_snapshot()
    local envelope = telemetry.snapshot()
    local code = api.ingest(envelope)
    local now = util.mono_s()
    if code == 200 then
        state.last_snap = now
        telemetry.mark_sync()
        util.log("info", "status", "snapshot ok", envelope.report_id)
        return true
    end
    local interval = tonumber(settings.current().report_interval_s) or 600
    state.last_snap = now - interval + 30
    util.log("warn", "status", "snapshot failed", code)
    return false
end

local function send_inventory()
    local code = api.ingest({
        device_id = settings.device_id(),
        type = "inventory",
        ts = util.now(),
        data = telemetry.inventory(),
    })
    local now = util.mono_s()
    if code == 200 then
        state.last_inv = now
        util.log("info", "status", "inventory ok")
        return true
    end
    state.last_inv = now - (tonumber(settings.current().inventory_interval_s) or 86400) + 60
    util.log("warn", "status", "inventory failed", code)
    return false
end

local function telemetry_loop()
    sys.taskInit(function()
        if not net.online() then sys.waitUntil("NET_READY", 300000) end
        while true do
            touch()
            if not net.online() then
                sys.waitUntil("NET_READY", 15000)
            else
                local now = util.mono_s()
                local cfg = settings.current()
                if state.config_requested or state.last_cfg == 0 or now - state.last_cfg >= 600 then
                    state.config_requested = false
                    local ok = config_poll()
                    if not ok then state.last_cfg = now - 600 + 30 end
                end
                if state.snapshot_requested or state.last_snap == 0 or now - state.last_snap >= (tonumber(cfg.report_interval_s) or 600) then
                    state.snapshot_requested = false
                    send_snapshot()
                end
                if state.last_inv == 0 or now - state.last_inv >= (tonumber(cfg.inventory_interval_s) or 86400) then
                    send_inventory()
                end
            end
            sys.wait(2000)
        end
    end)
end

local function task_loop()
    local hinted = false
    sys.subscribe("TASK_HINT", function() hinted = true end)
    sys.subscribe("NET_READY", function() sys.publish("TASK_HINT", "net_ready") end)
    sys.taskInit(function()
        local retry_s = 1
        if not net.online() then sys.waitUntil("NET_READY", 300000) end
        while true do
            touch()
            if not net.online() then
                sys.waitUntil("NET_READY", 15000)
            else
                hinted = false
                local result = task_mgr.poll_once()
                if result == "retry" then
                    -- 云端传输失败与队列为空分别调度，避免错误后等待整个补查周期。
                    sys.waitUntil("TASK_HINT", retry_s * 1000)
                    retry_s = math.min(10, retry_s * 2)
                else
                    retry_s = 1
                    if result == "idle" and not hinted then
                        local cfg = settings.current()
                        local base = realtime.connected() and (tonumber(cfg.online_check_s) or 60)
                            or (tonumber(cfg.fallback_poll_s) or 15)
                        sys.waitUntil("TASK_HINT", math.floor(base * 1000 * (0.9 + math.random() * 0.2)))
                    end
                    -- 任务完成或领取期间收到推送，立即继续领取；只有一个执行协程。
                end
            end
        end
    end)
end

local function upload_loop()
    sys.taskInit(function()
        if not net.online() then sys.waitUntil("NET_READY", 300000) end
        while true do
            touch()
            if not net.online() then
                sys.waitUntil("NET_READY", 15000)
            else
                local uploaded = sms_mgr.upload_pending(10)
                if uploaded > 0 then
                    sys.wait(500)
                else
                    local woke = sys.waitUntil("SMS_RECEIVED", 30000)
                    if woke then sys.wait(300) end
                end
            end
        end
    end)
end

local function net_loop()
    sys.taskInit(function()
        while true do
            local ok = net.wait_ready(120000)
            if ok then
                sys.publish("NET_READY")
                while net.online() do
                    touch()
                    sys.wait(15000)
                end
                sys.publish("NET_LOST")
            else
                util.log("warn", "net", "still waiting for network")
                sys.wait(10000)
            end
        end
    end)
end

local function watchdog_loop()
    sys.timerLoopStart(function()
        if wdt and wdt.feed then pcall(wdt.feed) end
        if util.mono_s() - state.alive > 900 then
            util.log("error", "main", "task heartbeat lost, reboot")
            if rtos and rtos.reboot then rtos.reboot() end
        end
    end, 15000)
end

local function led_loop()
    -- Air780E 核心板 NET LED = GPIO27（NET_STATUS 复用脚）
    if not gpio or not gpio.setup then return end
    local led = gpio.setup(27, 0)
    if not led then return end
    while true do
        if net.online() then
            -- 在线心跳：每 1 秒短闪一次
            led(1)
            sys.wait(80)
            led(0)
            sys.wait(920)
        else
            -- 离线慢闪，便于区分
            led(1)
            sys.wait(500)
            led(0)
            sys.wait(500)
        end
    end
end

local function init()
    math.randomseed((os.time() or 1) + (mcu and mcu.ticks and mcu.ticks() or 1))
    store.init()
    settings.load()
    net.prepare()
    net.start()
    if wdt and wdt.init then pcall(wdt.init, 180000) end
    task_mgr.init()
    sms_mgr.init()
    link.init()
    sys.subscribe("COLLECT_NOW", function()
        state.snapshot_requested = true
    end)
    sys.subscribe("CONFIG_CHANGED", function()
        state.config_requested = true
    end)
    sys.subscribe("WS_CONNECTED", function()
        state.snapshot_requested = true
    end)
    sys.subscribe("SMS_RECEIVED", function()
        state.alive = util.mono_s()
    end)
    util.log("info", "main", PROJECT, VERSION, "boot", store.boot_id())
    net_loop()
    task_loop()
    telemetry_loop()
    sys.taskInit(led_loop)
    upload_loop()
    realtime.run()
    watchdog_loop()
end

init()
sys.run()
