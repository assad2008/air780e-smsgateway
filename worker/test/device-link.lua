-- From the project root: lua worker/test/device-link.lua
package.path = "./device/?.lua;" .. package.path

local function eq(actual, expected, label)
    assert(actual == expected, ("%s: expected %s, got %s"):format(label or "eq", tostring(expected), tostring(actual)))
end

-- minimal flat JSON codec for the UART link protocol tests
local util = require("util")
function util.json_encode(t)
    local keys = {}
    for k in pairs(t) do keys[#keys + 1] = k end
    table.sort(keys)
    local parts = {}
    for _, k in ipairs(keys) do
        local v = t[k]
        if type(v) == "string" then
            parts[#parts + 1] = string.format('"%s":"%s"', k, v)
        elseif type(v) == "number" or type(v) == "boolean" then
            parts[#parts + 1] = string.format('"%s":%s', k, tostring(v))
        end
    end
    return "{" .. table.concat(parts, ",") .. "}"
end
local function parse_json(s)
    if type(s) ~= "string" or s:sub(1, 1) ~= "{" or s:sub(-1) ~= "}" then error("bad json") end
    local t = {}
    local body = s:sub(2, -2)
    if body == "" then return t end
    for part in body:gmatch("[^,]+") do
        local k, raw = part:match('^%s*"([^"]+)"%s*:%s*(.-)%s*$')
        if not k then error("bad json field") end
        local first = raw:sub(1, 1)
        local val
        if first == '"' and raw:sub(-1) == '"' then
            val = raw:sub(2, -2)
        elseif raw == "true" then val = true
        elseif raw == "false" then val = false
        elseif raw == "null" then val = nil
        else
            val = tonumber(raw)
            if val == nil then error("bad json value") end
        end
        t[k] = val
    end
    return t
end
function util.json_decode(s)
    local ok, value = pcall(parse_json, s)
    if ok then return value end
    return nil
end

log = { info = function() end, warn = function() end, error = function() end, debug = function() end }

local st = { writes = {}, setups = {}, cb = nil, pending = "", waiters = {}, task = nil }
uart = { NONE = 0 }
function uart.exist(id) return id == 1 end
function uart.setup(id, baud, databits, stopbits, parity)
    st.setups[#st.setups + 1] = { id = id, baud = baud, databits = databits, stopbits = stopbits, parity = parity }
    return 0
end
function uart.rxClear(id) end
function uart.on(id, event, cb) st.cb = cb end
function uart.read(id, len)
    local d = st.pending
    st.pending = ""
    return d
end
function uart.write(id, data)
    st.writes[#st.writes + 1] = data
    return #data
end

sys = {}
function sys.taskInit(fn)
    st.task = coroutine.create(fn)
    local ok, err = coroutine.resume(st.task)
    assert(ok, err)
end
function sys.waitUntil(ev, ms)
    st.waiters[ev] = coroutine.running()
    coroutine.yield()
end
function sys.publish(ev)
    local co = st.waiters[ev]
    st.waiters[ev] = nil
    if co then
        local ok, err = coroutine.resume(co)
        assert(ok, err)
    end
end

local net_online = true
package.loaded.net_mgr = { online = function() return net_online end }

local modem = { sim_ready = true, reg = 1, csq = 20 }
mobile = {
    simPin = function() return modem.sim_ready end,
    status = function() return modem.reg end,
    csq = function() return modem.csq end,
}

local function feed(chunk)
    if #chunk == 0 then return end
    st.pending = st.pending .. chunk
    st.cb(1, #chunk)
end
local function pop()
    local raw = table.remove(st.writes, 1)
    assert(raw, "expected a reply")
    eq(raw:sub(-1), "\n", "reply newline")
    return util.json_decode(raw:sub(1, -2))
end

local link = require("link")
eq(link.init(), true, "link.init")
eq(#st.setups, 1, "uart setup count")
local setup = st.setups[1]
eq(setup.id, 1, "uart id"); eq(setup.baud, 115200, "uart baud")
eq(setup.databits, 8, "uart databits"); eq(setup.stopbits, 1, "uart stopbits"); eq(setup.parity, 0, "uart parity")
eq(type(st.cb), "function", "receive callback")
eq(link.init(), true, "second init")
eq(#st.setups, 1, "second init no setup")

feed('{"v":1,"id":"q1","op":"pi')
eq(#st.writes, 0, "partial frame no reply")
feed('ng"}\n')
local r = pop()
eq(r.v, 1, "ping v"); eq(r.id, "q1", "ping id"); eq(r.op, "ping", "ping op"); eq(r.state, "pong", "ping state")

feed('{"v":1,"id":"q2","op":"status"}\r\n')
r = pop()
eq(r.id, "q2", "status id"); eq(r.sim, "ready", "status sim"); eq(r.data, "online", "status data")
eq(r.sms, "available", "status sms"); eq(r.reg, 1, "status reg"); eq(r.csq, 20, "status csq")

feed('{"v":1,"id":"a","op":"ping"}\n{"v":1,"id":"b","op":"status"}\n')
eq(pop().id, "a", "multi first"); eq(pop().id, "b", "multi second")

feed('not json\n{"v":1,"op":"ping"}\n')
eq(#st.writes, 0, "invalid frames ignored")

feed('{"v":2,"id":"v2","op":"ping"}\n')
r = pop(); eq(r.id, "v2", "version id"); eq(r.error, "unsupported_version", "version error")

feed('{"v":1,"id":"u1","op":"reboot"}\n')
r = pop(); eq(r.id, "u1", "unknown op id"); eq(r.error, "unsupported_op", "unknown op error")

feed('{"v":1,"id":"m1"}\n')
r = pop(); eq(r.id, "m1", "missing op id"); eq(r.error, "bad_request", "missing op error")

feed(string.rep("x", 600) .. "\n")
eq(#st.writes, 0, "overlong frame dropped")
feed('{"v":1,"id":"after-long","op":"ping"}\n')
eq(pop().id, "after-long", "frame after overlong")

modem.reg = 2; modem.sim_ready = true; modem.csq = 99; net_online = false
feed('{"v":1,"id":"offline","op":"status"}\n')
r = pop()
eq(r.data, "offline", "offline data"); eq(r.sms, "unavailable", "offline sms")
eq(r.sim, "ready", "offline sim"); eq(r.reg, 2, "offline reg"); eq(r.csq, nil, "offline csq omitted")

print("Passed device link protocol cases")
