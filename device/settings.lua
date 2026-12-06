local util = require("util")
local store = require("queue")

local base = require("config")

local settings = {}
local CONFIG_FORMAT = 2

local RANGES = {
    sample_interval_s = { 10, 300 },
    heartbeat_interval_s = { 30, 300 },
    report_interval_s = { 60, 3600 },
    inventory_interval_s = { 3600, 604800 },
    online_check_s = { 60, 3600 },
    fallback_poll_s = { 15, 300 },
    event_merge_window_s = { 1, 30 },
    http_timeout_ms = { 3000, 60000 },
    task_lease_s = { 60, 900 },
    sms_max_ascii_bytes = { 1, 1600 },
    sms_max_ucs2_units = { 1, 700 },
    queue_warn_depth = { 1, 1000 },
    storage_reserve_bytes = { 1024, 65536 },
    collect_timeout_s = { 30, 600 },
}

local BOOLS = {
    realtime_enabled = true,
    sms_allow_unicode = true,
    sms_allowlist_enabled = true,
}

local state = {
    current = {},
    revision = 0,
    synced = false,
}

local function copy(t)
    local out = {}
    if type(t) == "table" then
        for k, v in pairs(t) do out[k] = v end
    end
    return out
end

local function default_config()
    local cfg = {
        device_id = base.device_id,
        api_base = base.api_base,
        device_token = base.device_token,
        device_secret = base.device_secret,
        realtime_url = base.realtime_url,
        log_level = base.log_level or "info",
        sms_allowlist = {},
    }
    for key, _ in pairs(RANGES) do
        cfg[key] = base[key]
    end
    for key, _ in pairs(BOOLS) do
        if base[key] ~= nil then cfg[key] = base[key] end
    end
    if type(base.sms_allowlist) == "table" then cfg.sms_allowlist = base.sms_allowlist end
    if cfg.realtime_url == nil then
        cfg.realtime_url = string.gsub(cfg.api_base or "", "^https://", "wss://") .. "/device/ws"
    end
    return cfg
end

local function validate_value(key, value)
    local range = RANGES[key]
    if range then
        local n = tonumber(value)
        if not n or n < range[1] or n > range[2] then
            return nil, "range"
        end
        return math.floor(n)
    end
    if BOOLS[key] ~= nil then
        if value == true or value == 1 then return true end
        if value == false or value == 0 then return false end
        return nil, "bool"
    end
    if key == "sms_allowlist" then
        if type(value) ~= "table" then return nil, "table" end
        local list = {}
        for _, item in ipairs(value) do
            if type(item) == "string" and #item > 0 and #item <= 64 then list[#list + 1] = item end
        end
        return list
    end
    if key == "realtime_url" then
        if value == "" then return "" end
        if type(value) ~= "string" or #value > 300 then return nil, "url" end
        return value
    end
    if key == "log_level" then
        if value == "debug" or value == "info" or value == "warn" or value == "error" then return value end
        return nil, "enum"
    end
    return value
end

function settings.load()
    local cfg = default_config()
    local stored = store.cfg_get()
    state.synced = false
    if type(stored) == "table" and type(stored.config) == "table" then
        for key, value in pairs(stored.config) do
            if cfg[key] ~= nil or key == "log_level" or key == "realtime_url" or key == "sms_allowlist" then
                local normalized = validate_value(key, value)
                if normalized ~= nil then cfg[key] = normalized end
            end
        end
        -- 旧版可能只保存了版本号，联网后重新拉取完整的有效配置。
        state.synced = stored.format == CONFIG_FORMAT
        state.revision = state.synced and (tonumber(stored.revision) or 0) or 0
    else
        state.revision = 0
    end
    state.current = cfg
    return cfg
end

function settings.current()
    if not state.current or not state.current.api_base then settings.load() end
    return state.current
end

function settings.revision()
    return state.revision or 0
end

function settings.has_cloud_config()
    return state.synced
end

function settings.device_id()
    return settings.current().device_id
end

function settings.token()
    return base.device_token
end

function settings.secret()
    return base.device_secret
end

function settings.api_base()
    return string.gsub(settings.current().api_base or "", "/+$", "")
end

function settings.realtime_url()
    local cfg = settings.current()
    if cfg.realtime_enabled == false then return nil end
    local url = cfg.realtime_url
    if type(url) ~= "string" or #url < 8 then
        url = string.gsub(settings.api_base(), "^https://", "wss://") .. "/device/ws"
    end
    return url
end

function settings.apply(config, revision)
    if type(config) ~= "table" then return false, { "config_missing" } end
    local current = copy(settings.current())
    local errors = {}
    for key, value in pairs(config) do
        if value ~= nil and (RANGES[key] or BOOLS[key] ~= nil or key == "sms_allowlist" or key == "realtime_url" or key == "log_level") then
            local normalized, reason = validate_value(key, value)
            if normalized ~= nil then
                current[key] = normalized
            else
                errors[#errors + 1] = key .. ":" .. tostring(reason)
            end
        end
    end
    if #errors > 0 then return false, errors end
    if (tonumber(current.report_interval_s) or 600) < (tonumber(current.sample_interval_s) or 30) then
        return false, { "report_interval_s<sample_interval_s" }
    end
    current.device_id = base.device_id
    current.device_token = base.device_token
    current.device_secret = base.device_secret
    current.api_base = base.api_base
    current.revision = revision

    local stored_config = copy(current)
    stored_config.device_token = nil
    stored_config.device_secret = nil
    stored_config.api_base = nil
    stored_config.device_id = nil
    local saved = store.cfg_set({ format = CONFIG_FORMAT, revision = revision, config = stored_config })
    if not saved then
        return false, { "fskv_write_failed" }
    end
    state.current = current
    state.revision = revision
    state.synced = true
    sys.publish("CFG_APPLIED", revision)
    return true, nil
end

return settings
