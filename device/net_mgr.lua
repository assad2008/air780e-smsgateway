local util = require("util")
local settings = require("settings")

local net = {}

local ready = false
local ntp_done = false
local last_ntp = 0
local last_net = 0

function net.prepare()
    local cfg = settings.current()
    if type(cfg.apn) == "string" and #cfg.apn > 0 and mobile and mobile.apn then
        pcall(mobile.apn, 0, 1, cfg.apn, "", "", nil, 0)
        util.log("info", "net", "apn configured")
    end
    if mobile and mobile.syncTime then
        pcall(mobile.syncTime, true)
    end
end

function net.online()
    if not socket or not socket.localIP then return false end
    local ip = socket.localIP()
    return type(ip) == "string" and #ip > 0
end

function net.ip()
    if not socket or not socket.localIP then return nil end
    local ip = socket.localIP()
    if type(ip) == "string" and #ip > 0 then return ip end
    return nil
end

function net.ntp_sync(timeout_ms)
    if ntp_done and util.time_trusted() then return true end
    local now = util.mono_s()
    if last_ntp > 0 and now - last_ntp < 300 then return util.time_trusted() end
    last_ntp = now
    if not socket or not socket.sntp then return false end
    util.log("info", "net", "sntp start")
    pcall(socket.sntp)
    local ok = sys.waitUntil("NTP_UPDATE", timeout_ms or 20000)
    if ok and util.time_trusted() then
        ntp_done = true
        util.log("info", "net", "sntp ok", os.date("%Y-%m-%d %H:%M:%S"))
        return true
    end
    util.log("warn", "net", "sntp failed")
    return false
end

function net.wait_ready(timeout_ms)
    local deadline = util.mono_s() + math.floor((timeout_ms or 120000) / 1000)
    while util.mono_s() < deadline do
        if net.online() then
            if not ready then
                ready = true
                last_net = util.mono_s()
                util.log("info", "net", "ip ready", net.ip())
            end
            net.ntp_sync(20000)
            return true
        end
        local sim_ok = true
        if mobile and mobile.simPin then
            local ok, value = pcall(mobile.simPin)
            sim_ok = ok and value == true
        end
        if not sim_ok then
            util.log("warn", "net", "sim not ready")
        end
        sys.waitUntil("IP_READY", 15000)
    end
    return net.online()
end

function net.status()
    local status = {
        online = net.online(),
        ip = net.ip(),
        cereg = nil,
        sim_ready = nil,
        mccmnc = nil,
    }
    if mobile then
        if mobile.status then
            local ok, value = pcall(mobile.status)
            if ok then status.cereg = value end
        end
        if mobile.simPin then
            local ok, value = pcall(mobile.simPin)
            if ok then status.sim_ready = value end
        end
        if mobile.scell then
            local ok, cell = pcall(mobile.scell)
            if ok and type(cell) == "table" and cell.mcc and cell.mnc then
                status.mccmnc = tostring(cell.mcc) .. string.format("%02d", tonumber(cell.mnc) or 0)
            end
        end
    end
    return status
end

function net.watchdog()
    sys.taskInit(function()
        local lost_since = nil
        local reset_at = nil
        while true do
            sys.wait(30000)
            if net.online() then
                lost_since = nil
                reset_at = nil
                if not ready then
                    ready = true
                    sys.publish("NET_READY")
                end
            else
                ready = false
                if not lost_since then
                    lost_since = util.mono_s()
                    sys.publish("NET_LOST")
                    util.log("warn", "net", "ip lost")
                end
                -- 长时间无网时重启协议栈，避免一直停在搜网状态
                if not reset_at and lost_since and util.mono_s() - lost_since > 600 then
                    reset_at = util.mono_s()
                    util.log("warn", "net", "reset protocol stack")
                    if mobile and mobile.reset then pcall(mobile.reset) end
                end
            end
        end
    end)
end

function net.start()
    sys.subscribe("IP_READY", function(ip, adapter)
        util.log("info", "net", "IP_READY", ip, adapter)
        ready = true
        sys.publish("NET_READY")
    end)
    sys.subscribe("IP_LOSE", function()
        util.log("warn", "net", "IP_LOSE")
        ready = false
        sys.publish("NET_LOST")
    end)
    sys.subscribe("NTP_ERROR", function()
        util.log("warn", "net", "NTP_ERROR")
    end)
    net.watchdog()
end

return net
