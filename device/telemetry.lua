local util = require("util")
local store = require("queue")
local settings = require("settings")
local net = require("net_mgr")

local telemetry = {}

local last_sync_at = nil
local last_ws_mode = "fallback"

local function read_adc(channel)
    if not adc or channel == nil then return nil end
    if adc.setRange and adc.ADC_RANGE_3_8 then pcall(adc.setRange, adc.ADC_RANGE_3_8) end
    local ok = pcall(adc.open, channel)
    if not ok then return nil end
    local ok2, value = pcall(adc.get, channel)
    pcall(adc.close, channel)
    if ok2 and type(value) == "number" and value >= 0 then return value end
    return nil
end

local function cell_info()
    if not mobile or not mobile.scell then return nil end
    local ok, cell = pcall(mobile.scell)
    if ok and type(cell) == "table" then
        local out = {}
        for _, key in ipairs({ "mcc", "mnc", "rssi", "pci", "rsrp", "tac", "eci", "cid", "rsrq", "snr", "earfcn" }) do
            if cell[key] ~= nil then out[key] = cell[key] end
        end
        if next(out) then return out end
    end
    return nil
end

local function sim_state()
    if not mobile or not mobile.simPin then return "unknown" end
    local ok, ready = pcall(mobile.simPin)
    if not ok then return "unknown" end
    return ready and "ready" or "absent_or_locked"
end

local function sim_reg_status()
    if not mobile or not mobile.status then return nil end
    local ok, value = pcall(mobile.status)
    if ok and type(value) == "number" then return value end
    return nil
end

local function is_roaming(status)
    -- 3GPP TS 27.007: 5 = 漫游已注册, 7 = 漫游且仅短信可用
    return status == 5 or status == 7
end

local CARRIER_NAMES = {
    ["46000"] = "中国移动",
    ["46002"] = "中国移动",
    ["46004"] = "中国移动",
    ["46007"] = "中国移动",
    ["46008"] = "中国移动",
    ["46020"] = "中国移动",
    ["46001"] = "中国联通",
    ["46006"] = "中国联通",
    ["46009"] = "中国联通",
    ["46003"] = "中国电信",
    ["46005"] = "中国电信",
    ["46011"] = "中国电信",
    ["46015"] = "中国广电",
}

local function imsi_home(imsi)
    if type(imsi) ~= "string" or #imsi < 5 or not imsi:match("^%d+$") then return nil end
    local mcc = string.sub(imsi, 1, 3)
    -- 国内 MNC 固定 2 位，可以安全地从 IMSI 取归属 PLMN；国外只上报 MCC。
    if mcc ~= "460" then return { mcc = mcc } end
    local mnc = string.sub(imsi, 4, 5)
    local plmn = mcc .. mnc
    return { mcc = mcc, mnc = mnc, plmn = plmn, operator = CARRIER_NAMES[plmn] }
end

function telemetry.inventory()
    local cfg = settings.current()
    local inv = {
        model = "Air780E",
        board = "EVB-Air780X V1.5",
        hardware = (rtos and rtos.bsp and rtos.bsp()) or "Air780E",
        firmware = (rtos and rtos.firmware and rtos.firmware()) or nil,
        luatos_version = (rtos and rtos.version and rtos.version()) or nil,
        script_version = _G.VERSION or "0.1.0",
        protocol_version = 2,
        boot_id = store.boot_id(),
        reported_at = util.now(),
        sim_state = sim_state(),
        capabilities = {
            "sms", "sms_long", "http", "https", "fskv", "wss", "crypto",
            "adc_vbat", "adc_cpu", "mobile_scell", "data_traffic",
        },
        fields = {
            "csq", "rssi_dbm", "rsrp_dbm", "rsrq_db", "snr_db", "cereg",
            "operator", "ip", "voltage_mv", "cpu_temp_c", "uptime_s",
            "sim_state", "sim_ready", "sim_reg_status", "sim_roaming",
            "queue_depth", "queue_bytes", "storage_used", "storage_total",
            "lua_mem_used", "lua_mem_total", "traffic_up_bytes", "traffic_down_bytes",
            "ws_mode", "ws_reconnects", "http_fail_count", "last_sync_at",
            "task_phase", "task_id", "tx_count", "send_fail_count", "last_store_error",
        },
    }
    if mobile then
        if mobile.imei then
            local ok, v = pcall(mobile.imei)
            if ok then inv.imei_last4 = util.mask_last4(v) end
        end
        if mobile.imsi then
            local ok, v = pcall(mobile.imsi)
            if ok then
                inv.imsi_last4 = util.mask_last4(v)
                local home = imsi_home(v)
                if home then
                    inv.sim_home_mcc = home.mcc
                    inv.sim_home_mnc = home.mnc
                    inv.sim_home_plmn = home.plmn
                    inv.sim_operator = home.operator
                end
            end
        end
        if mobile.iccid then
            local ok, v = pcall(mobile.iccid)
            if ok then inv.iccid_last4 = util.mask_last4(v) end
        end
        if mobile.number then
            local ok, v = pcall(mobile.number)
            if ok then inv.number_last4 = util.mask_last4(v) end
        end
        if mobile.simid then
            local ok, v = pcall(mobile.simid)
            if ok and type(v) == "number" and v >= 0 then inv.sim_slot = v end
        end
    end
    local cell = cell_info()
    if cell then
        if cell.mcc then inv.mcc = tostring(cell.mcc) end
        if cell.mnc then inv.mnc = string.format("%02d", tonumber(cell.mnc) or 0) end
        if cell.mcc and cell.mnc then inv.operator = tostring(cell.mcc) .. string.format("%02d", tonumber(cell.mnc) or 0) end
    end
    inv.config_revision = settings.revision()
    return inv
end

function telemetry.mark_sync()
    last_sync_at = util.now()
end

function telemetry.set_ws_mode(mode)
    last_ws_mode = mode or "fallback"
end

function telemetry.snapshot()
    local cfg = settings.current()
    local quality = {}
    local data = {}
    local function put(key, value, reason)
        if value ~= nil then
            data[key] = value
        elseif reason then
            quality[key] = reason
        end
    end

    local csq = nil
    if mobile and mobile.csq then
        local ok, v = pcall(mobile.csq)
        if ok and type(v) == "number" and v >= 0 and v <= 31 then csq = v end
    end
    put("csq", csq, "read_error")

    local rssi = nil
    if mobile and mobile.rssi then
        local ok, v = pcall(mobile.rssi)
        if ok and type(v) == "number" and v < 0 and v > -140 then rssi = v end
    end
    put("rssi_dbm", rssi, "read_error")

    local rsrp = nil
    if mobile and mobile.rsrp then
        local ok, v = pcall(mobile.rsrp)
        if ok and type(v) == "number" and v < 0 and v > -160 then rsrp = v end
    end
    put("rsrp_dbm", rsrp, "read_error")

    local rsrq = nil
    if mobile and mobile.rsrq then
        local ok, v = pcall(mobile.rsrq)
        if ok and type(v) == "number" and v < 0 then rsrq = v end
    end
    put("rsrq_db", rsrq, "read_error")

    local snr = nil
    if mobile and mobile.snr then
        local ok, v = pcall(mobile.snr)
        if ok and type(v) == "number" and v >= 0 then snr = v end
    end
    put("snr_db", snr, "read_error")

    local status = net.status()
    put("cereg", status.cereg, "read_error")
    put("operator", status.mccmnc, "unknown")
    put("ip", status.ip, "network_down")
    put("sim_ready", status.sim_ready, "read_error")
    put("sim_state", sim_state(), "read_error")
    local reg = sim_reg_status()
    put("sim_reg_status", reg, "read_error")
    if reg ~= nil then
        put("sim_roaming", is_roaming(reg), nil)
    else
        quality.sim_roaming = "read_error"
    end

    local cell = cell_info()
    if cell then data.cell = cell else quality.cell = "read_error" end

    local vbat = read_adc(adc and adc.CH_VBAT or nil)
    put("voltage_mv", vbat, "read_error")
    local temp = read_adc(adc and adc.CH_CPU or nil)
    if temp then temp = math.floor(temp / 1000) end
    put("cpu_temp_c", temp, "read_error")

    put("uptime_s", store.uptime_s(), nil)

    local ok, queue_count = pcall(store.queue_count)
    put("queue_depth", ok and queue_count or nil, "read_error")
    local ok2, queue_bytes = pcall(store.queue_bytes)
    put("queue_bytes", ok2 and queue_bytes or nil, "read_error")

    local stat = store.stat()
    put("overflow_count", stat.overflow or 0, nil)
    put("write_fail_count", stat.write_fail or 0, nil)
    put("upload_ok_count", stat.upload_ok or 0, nil)
    put("tx_count", stat.tx or 0, nil)
    put("send_fail_count", stat.send_fail or 0, nil)
    if stat.last_error then put("last_store_error", tostring(stat.last_error), nil) end
    put("http_fail_count", tonumber(_G.HTTP_FAILS) or 0, nil)
    local out = store.out_get()
    if out and out.phase ~= "waiting" then
        put("task_phase", tostring(out.phase or "unknown"), nil)
        put("task_id", tostring(out.task_id or ""), nil)
    else
        put("task_phase", "idle", nil)
    end

    local free, used, total = store.free_bytes()
    if total then
        put("storage_free", free, nil)
        put("storage_used", used, nil)
        put("storage_total", total, nil)
    end
    if fskv and fskv.status then
        local ok6, _, _, kv_count = pcall(fskv.status)
        if ok6 then put("storage_kv_count", kv_count, nil) end
    end

    if rtos and rtos.meminfo then
        local ok3, lua_total, lua_used = pcall(rtos.meminfo, "lua")
        if ok3 then
            put("lua_mem_total", lua_total, nil)
            put("lua_mem_used", lua_used, nil)
        end
        local ok4, sys_total, sys_used = pcall(rtos.meminfo, "sys")
        if ok4 then
            put("sys_mem_total", sys_total, nil)
            put("sys_mem_used", sys_used, nil)
        end
    end

    if mobile and mobile.dataTraffic then
        local ok5, ug, ub, dg, db = pcall(mobile.dataTraffic)
        if ok5 then
            data.traffic_up_bytes = (tonumber(ug) or 0) * 1073741824 + (tonumber(ub) or 0)
            data.traffic_down_bytes = (tonumber(dg) or 0) * 1073741824 + (tonumber(db) or 0)
        end
    end

    data.ws_mode = last_ws_mode
    data.ws_reconnects = _G.WS_RECONNECTS or 0
    if last_sync_at then data.last_sync_at = last_sync_at end
    data.applied_config_revision = settings.revision()

    local seq = store.next_seq()
    local boot_id = store.boot_id()
    return {
        device_id = cfg.device_id,
        type = "status",
        report_id = string.format("%s-%05d", boot_id, seq),
        boot_id = boot_id,
        seq = seq,
        schema_version = 2,
        ts = util.now(),
        clock_synced = util.time_trusted(),
        replay = false,
        applied_config_revision = settings.revision(),
        quality = quality,
        data = data,
    }
end

return telemetry
