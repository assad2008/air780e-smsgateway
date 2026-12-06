local util = require("util")

local store = {}

local PREFIX = "in:"
local MAX_RECORD_BYTES = 3900

local function default_stat()
    return {
        rx = 0,
        tx = 0,
        send_fail = 0,
        overflow = 0,
        write_fail = 0,
        upload_ok = 0,
        last_error = nil,
    }
end

function store.init()
    local ok = fskv.init()
    if not ok then
        util.log("error", "store", "fskv.init failed")
    end
    return ok
end

function store.get(key)
    local ok, value = pcall(fskv.get, key)
    if ok then return value end
    return nil
end

function store.set(key, value)
    local ok, result = pcall(fskv.set, key, value)
    if not ok or not result then
        util.log("error", "store", "write failed", key)
        return false
    end
    return true
end

function store.del(key)
    pcall(fskv.del, key)
end

function store.stat()
    local s = store.get("stat")
    if type(s) ~= "table" then s = default_stat() end
    for k, v in pairs(default_stat()) do
        if s[k] == nil then s[k] = v end
    end
    return s
end

function store.stat_bump(key, n)
    local s = store.stat()
    s[key] = (s[key] or 0) + (n or 1)
    store.set("stat", s)
    return s
end

function store.last_error(message)
    local s = store.stat()
    s.last_error = message and string.sub(tostring(message), 1, 160) or nil
    store.set("stat", s)
end

function store.free_bytes()
    local ok, used, total = pcall(fskv.status)
    if ok and type(used) == "number" and type(total) == "number" and total > 0 then
        return math.max(0, total - used), used, total
    end
    return nil, nil, nil
end

function store.reserve_bytes(settings)
    local cfg = settings and settings.current and settings.current() or {}
    return tonumber(cfg.storage_reserve_bytes) or 8192
end

function store.queue_put(message_id, record, settings)
    if type(message_id) ~= "string" or #message_id ~= 32 then
        store.stat_bump("write_fail")
        return false, "invalid_id"
    end
    record.created_mono = record.created_mono or util.mono_s()
    record.created_at = record.created_at or util.now()
    record.attempts = record.attempts or 0
    local text = util.json_encode(record)
    if not text then
        store.stat_bump("write_fail")
        return false, "encode_failed"
    end
    if #text > MAX_RECORD_BYTES then
        store.stat_bump("overflow")
        store.last_error("record_too_large")
        return false, "too_large"
    end
    local free = store.free_bytes()
    local reserve = store.reserve_bytes(settings)
    if free and free < reserve + #text + 256 then
        store.stat_bump("overflow")
        store.last_error("no_space")
        return false, "no_space"
    end
    if not store.set(PREFIX .. message_id, record) then
        store.stat_bump("write_fail")
        store.last_error("fskv_write_failed")
        return false, "write_failed"
    end
    return true
end

function store.queue_get(message_id)
    return store.get(PREFIX .. message_id)
end

function store.queue_del(message_id)
    store.del(PREFIX .. message_id)
end

function store.queue_list()
    local items = {}
    local iter = fskv.iter()
    if not iter then return items end
    local count = 0
    while true do
        local key = fskv.next(iter)
        if not key then break end
        if string.sub(key, 1, #PREFIX) == PREFIX then
            count = count + 1
            if count > 500 then break end
            local message_id = string.sub(key, #PREFIX + 1)
            local record = store.get(key)
            if type(record) == "table" then
                record.message_id = message_id
                record._key = key
                items[#items + 1] = record
            end
        end
    end
    table.sort(items, function(a, b)
        local am = tonumber(a.created_mono) or 0
        local bm = tonumber(b.created_mono) or 0
        if am == bm then return tostring(a.message_id) < tostring(b.message_id) end
        return am < bm
    end)
    return items
end

function store.queue_count()
    return #store.queue_list()
end

function store.queue_bytes()
    local bytes = 0
    for _, record in ipairs(store.queue_list()) do
        local text = util.json_encode(record)
        if text then bytes = bytes + #text end
    end
    return bytes
end

function store.out_get()
    local out = store.get("out")
    if type(out) == "table" then return out end
    return nil
end

function store.out_set(out)
    return store.set("out", out)
end

function store.out_del()
    local ok, deleted = pcall(fskv.del, "out")
    return ok and deleted == true
end

function store.cfg_get()
    local cfg = store.get("cfg")
    if type(cfg) == "table" then return cfg end
    return nil
end

function store.cfg_set(cfg)
    return store.set("cfg", cfg)
end

function store.boot_init()
    local boot = store.get("boot")
    if type(boot) ~= "table" or type(boot.id) ~= "string" then
        boot = { id = "boot_" .. util.hex(crypto.trng(4)), seq = 0, started_mono = util.mono_s(), started_at = util.now() }
        store.set("boot", boot)
    else
        boot.seq = boot.seq or 0
        boot.started_mono = boot.started_mono or util.mono_s()
    end
    return boot
end

function store.boot_id()
    local boot = store.boot_init()
    return boot.id
end

function store.next_seq()
    local boot = store.boot_init()
    boot.seq = (boot.seq or 0) + 1
    store.set("boot", boot)
    return boot.seq
end

function store.uptime_s()
    local boot = store.boot_init()
    return math.max(0, util.mono_s() - (boot.started_mono or util.mono_s()))
end

return store
