local util = {}

function util.hex(s)
    if not s then return nil end
    local out = {}
    for i = 1, #s do
        out[#out + 1] = string.format("%02x", string.byte(s, i))
    end
    return table.concat(out)
end

function util.uuid()
    if crypto and crypto.trng then
        return util.hex(crypto.trng(16))
    end
    return string.format("%08x%08x%08x%08x",
        math.random(0, 0x7fffffff), math.random(0, 0x7fffffff),
        math.random(0, 0x7fffffff), math.random(0, 0x7fffffff))
end

function util.time_trusted()
    local t = os.time()
    return type(t) == "number" and t > 1600000000 and t < 4102444800
end

function util.now()
    if util.time_trusted() then return os.time() end
    return nil
end

function util.mono_ms()
    if mcu and mcu.ticks then
        local ok, ticks = pcall(mcu.ticks)
        if ok and type(ticks) == "number" then return ticks end
    end
    return math.floor((os.clock() or 0) * 1000)
end

function util.mono_s()
    return math.floor(util.mono_ms() / 1000)
end

function util.utc_iso(ts)
    if not ts then return nil end
    local ok, s = pcall(os.date, "!%Y-%m-%dT%H:%M:%SZ", ts)
    if ok then return s end
    return nil
end

function util.mask_last4(value)
    if type(value) ~= "string" or #value == 0 then return nil end
    if #value <= 4 then return value end
    return string.sub(value, -4)
end

function util.str(value)
    if value == nil then return nil end
    return tostring(value)
end

function util.num(value)
    if type(value) == "number" then return value end
    if type(value) == "string" then return tonumber(value) end
    return nil
end

function util.safe_call(fn, ...)
    if type(fn) ~= "function" then return false, nil end
    local ok, value = pcall(fn, ...)
    if ok then return true, value end
    return false, nil
end

function util.json_encode(value)
    local ok, text = pcall(json.encode, value)
    if ok then return text end
    log.error("util", "json.encode failed", text)
    return nil
end

function util.json_decode(text)
    if type(text) ~= "string" or #text == 0 then return nil end
    local ok, value = pcall(json.decode, text)
    if ok then return value end
    return nil
end

function util.trim(s)
    if type(s) ~= "string" then return s end
    return (s:gsub("^%s+", ""):gsub("%s+$", ""))
end

function util.split_lines(s)
    local out = {}
    if type(s) ~= "string" then return out end
    for line in s:gmatch("[^\r\n]+") do
        line = util.trim(line)
        if #line > 0 then out[#out + 1] = line end
    end
    return out
end

function util.table_count(t)
    local n = 0
    if type(t) == "table" then
        for _ in pairs(t) do n = n + 1 end
    end
    return n
end

function util.log(level, tag, ...)
    if log then
        local fn = log[level] or log.info
        fn(tag, ...)
    end
end

return util
