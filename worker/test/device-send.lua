-- From the project root: lua worker/test/device-send.lua
package.path = "./device/?.lua;" .. package.path
local util = require("util")
local function copy(t)
    if type(t) ~= "table" then return t end
    local result = {}
    for k, v in pairs(t) do result[k] = copy(v) end
    return result
end
local function eq(actual, expected)
    assert(actual == expected, ("expected %s, got %s"):format(tostring(expected), tostring(actual)))
end

local function fixture(count)
    local f = {
        next_id = 1, starts = 0, permits = 0, reports = {}, stats = {}, timers = {},
        handlers = {}, time = 0, reboots = 0, registered = 1, claims = 0,
    }
    util.now = function() return 1800000000 + f.time end
    util.mono_s = function() return f.time end
    util.mono_ms = function() return f.time * 1000 end
    sys = {}
    function sys.subscribe(name, cb)
        f.handlers[name] = f.handlers[name] or {}
        table.insert(f.handlers[name], cb)
    end
    function sys.publish(name, ...)
        for _, cb in ipairs(f.handlers[name] or {}) do cb(...) end
    end
    function sys.timerStart(cb) table.insert(f.timers, cb) end
    function sys.waitUntil(name, ms)
        eq(name, "MODEM_SMS_DONE")
        f.time = f.time + (f.ack_delay or ms / 1000)
        if f.ack_delay then sys.publish("SMS_SENT", true) end
    end
    mobile = { status = function() return f.registered end }
    rtos = { reboot = function() f.reboots = f.reboots + 1 end }
    sms = { send = function()
        f.starts = f.starts + 1
        if f.submit then return f.submit() end
        sys.publish("SMS_SENT", true)
        return true
    end }
    local store = {
        init = function() end, boot_id = function() return "test" end,
        out_get = function() return copy(f.journal) end,
        out_set = function(out)
            if out.phase == f.fail_write then return false end
            f.journal = copy(out)
            return true
        end,
        out_del = function() f.journal = nil return true end,
        stat_bump = function(key) f.stats[key] = (f.stats[key] or 0) + 1 end,
        last_error = function() end,
        cfg_get = function() return copy(f.config) end,
        cfg_set = function(cfg) f.config = copy(cfg) return true end,
    }
    local api = {}
    function api.claim()
        f.claims = f.claims + 1
        if f.next_id > count then return 200, { tasks = {} } end
        local id = tostring(f.next_id)
        f.next_id = f.next_id + 1
        return 200, { tasks = {{ id = id, lease_id = "L" .. id, recipient = "+8613800000000", content = "test" }} }
    end
    function api.begin(id, lease)
        eq(lease, "L" .. id)
        f.permits = f.permits + 1
        return f.begin_code or 200, { ok = true, task_id = id }
    end
    function api.result(id, lease, status, err, code, ts)
        table.insert(f.reports, { id = id, status = status, code = code, detail = err, ts = ts })
        return f.report_code or 200, { ok = true }
    end
    package.loaded.api_client, package.loaded.queue = api, store
    function f.boot()
        package.loaded.task_mgr = nil
        f.handlers = {}
        f.manager = require("task_mgr")
        f.manager.init()
        sys.publish("SMS_READY")
    end
    f.boot()
    function f.poll() return f.manager.poll_once() end
    return f
end

local cases = 0
local function test(name, run)
    run()
    cases = cases + 1
    print("OK", name)
end

test("consecutive tasks and immediate modem completions", function()
    local f = fixture(20)
    for i = 1, 20 do
        eq(f.poll(), "done")
        eq(f.reports[i].id, tostring(i))
        eq(f.reports[i].status, "sent")
    end
    eq(f.poll(), "idle")
    eq(f.starts, 20)
    eq(f.stats.tx, 20)
end)

test("lost begin response and restart reuse the same lease", function()
    local f = fixture(1)
    f.begin_code = -8
    eq(f.poll(), "retry")
    eq(f.starts, 0)
    f.boot()
    f.begin_code = 200
    eq(f.poll(), "done")
    eq(f.claims, 1)
    eq(f.permits, 2)
    eq(f.starts, 1)
end)

test("lost claim response or local write failure retains the request ID", function()
    local f = fixture(0)
    local requests = {}
    package.loaded.api_client.claim = function(id)
        table.insert(requests, id)
        if #requests == 1 then return -8 end
        if #requests > 3 then return 200, { tasks = {} } end
        return 200, { tasks = {{ id = "1", lease_id = "L1", recipient = "test", content = "test" }} }
    end
    eq(f.poll(), "retry")
    f.fail_write = "leased"
    eq(f.poll(), "retry")
    f.fail_write = nil
    eq(f.poll(), "done")
    eq(f.poll(), "idle")
    eq(#requests[1], 32)
    eq(requests[1], requests[2])
    eq(requests[2], requests[3])
    assert(requests[3] ~= requests[4])
    eq(f.starts, 1)
end)

test("lost result response and restart only replay the result", function()
    local f = fixture(1)
    f.report_code = -8
    eq(f.poll(), "retry")
    f.boot()
    f.time, f.report_code = 15, 200
    eq(f.poll(), "done")
    eq(f.reports[1].ts, f.reports[2].ts)
    eq(f.reports[2].status, "sent")
    eq(f.starts, 1)
end)

test("expired legacy begin acknowledgement cannot submit", function()
    local f = fixture(0)
    f.journal = { task_id = "1", lease_id = "L1", phase = "begin_acked" }
    f.begin_code = 409
    eq(f.poll(), "done")
    eq(f.starts, 0)
    eq(f.journal, nil)
end)

test("reset after modem invocation never resends", function()
    local f = fixture(0)
    f.journal = { task_id = "1", lease_id = "L1", call_started = true, phase = "sending" }
    eq(f.poll(), "done")
    eq(f.reports[1].status, "unknown")
    eq(f.starts, 0)
    eq(f.stats.tx, nil)
end)

test("write failure before call blocks modem, after call preserves result", function()
    local f = fixture(1)
    f.fail_write = "sending"
    eq(f.poll(), "retry")
    eq(f.starts, 0)
    f.fail_write, f.report_code = "result", -8
    eq(f.poll(), "retry")
    f.report_code = 200
    eq(f.poll(), "done")
    eq(f.reports[2].status, "sent")
    eq(f.starts, 1)
end)

test("only explicit start rejection retries, with a fixed limit", function()
    local f = fixture(2)
    f.submit = function() return nil end
    eq(f.poll(), "retry")
    eq(f.poll(), "retry")
    eq(f.poll(), "done")
    eq(f.reports[1].code, "sms_start_rejected")
    eq(f.starts, 3)
    f.submit = nil
    eq(f.poll(), "done")
    eq(f.stats.send_fail, 1)
    eq(f.stats.tx, 1)
end)

test("negative modem confirmation records the cause and frees the queue", function()
    local f = fixture(2)
    f.submit = function() sys.publish("SMS_SENT", false, 41, "temporary failure", 7, 332) return true end
    eq(f.poll(), "done")
    eq(f.reports[1].status, "failed")
    assert(f.reports[1].detail:find("sdk=332", 1, true))
    f.submit = nil
    eq(f.poll(), "done")
    eq(f.starts, 2)
end)

test("slow valid confirmation still belongs to its task", function()
    local f = fixture(1)
    f.submit = function() return true end
    f.ack_delay = 45
    eq(f.poll(), "done")
    eq(f.reports[1].status, "sent")
    eq(f.time, 45)
end)

test("missing modem confirmation quarantines the channel until recovery", function()
    local f = fixture(2)
    f.submit = function() return true end
    eq(f.poll(), "done")
    eq(f.reports[1].status, "unknown")
    eq(f.poll(), "retry")
    eq(f.starts, 1)
    f.timers[1]()
    eq(f.reboots, 1)
    f.boot()
    f.submit = nil
    eq(f.poll(), "done")
    eq(f.reports[2].id, "2")
end)

test("SIM unavailable does not consume jobs, registration recovers a missed ready event", function()
    local f = fixture(1)
    sys.publish("SIM_IND", "NORDY")
    f.registered, f.time = 2, 30
    eq(f.poll(), "retry")
    eq(f.claims, 0)
    f.registered = 5
    eq(f.poll(), "done")
end)

test("config migration and boolean false survive reboot", function()
    local f = fixture(0)
    package.loaded.config = dofile("device/config.example.lua")
    package.loaded.settings = nil
    local settings = require("settings")
    f.config = { revision = 7, config = {} }
    settings.load()
    eq(settings.revision(), 0)
    eq(settings.apply({ realtime_enabled = false, fallback_poll_s = 24 }, 7), true)
    settings.load()
    eq(settings.revision(), 7)
    eq(settings.current().realtime_enabled, false)
    eq(settings.current().fallback_poll_s, 24)
    eq(settings.apply({ fallback_poll_s = 0 }, 8), false)
    eq(settings.revision(), 7)
end)

test("main loop retains hints during an empty claim and drains a burst before sleeping", function()
    local f = fixture(3)
    local api = package.loaded.api_client
    local claim = api.claim
    local hint_during_claim = true
    function api.claim()
        if hint_during_claim then
            hint_during_claim = false
            sys.publish("TASK_HINT", "task")
            return 200, { tasks = {} }
        end
        return claim()
    end
    api.get_config = function() return 304 end
    api.ingest = function() return 200 end
    f.time = 20
    sys.wait = coroutine.yield
    local waits = {}
    function sys.waitUntil(name, ms)
        waits[name] = ms
        return coroutine.yield()
    end
    function sys.taskInit(fn)
        local ok, err = coroutine.resume(coroutine.create(fn))
        assert(ok, err)
    end
    sys.timerLoopStart = function() end
    sys.run = function() end
    f.handlers = {}
    package.loaded.config = dofile("device/config.example.lua")
    package.loaded.sys, package.loaded.sysplus = sys, {}
    package.loaded.net_mgr = {
        prepare = function() end, start = function() end, online = function() return true end,
        wait_ready = function() return true end,
    }
    package.loaded.telemetry = { snapshot = function() return {} end, inventory = function() return {} end,
        mark_sync = function() end }
    package.loaded.sms_mgr = { init = function() end, upload_pending = function() return 0 end }
    package.loaded.realtime = { connected = function() return true end, run = function() end }
    package.loaded.settings = nil
    dofile("device/main.lua")
    eq(f.starts, 3)
    eq(f.stats.tx, 3)
    eq(f.claims, 4)
    assert(waits.TASK_HINT >= 54000 and waits.TASK_HINT <= 66000)
end)

local function lease(id)
    return { id = id, lease_id = "L" .. id, recipient = "test", content = "test" }
end

test("push survives restart, a lost ack and stale redelivery without an HTTP claim", function()
    local f = fixture(0)
    eq(f.poll(), "idle")
    local key = f.manager.ready_key()
    f.fail_write = "leased"
    eq(f.manager.accept_offer(key, lease("1")), false)
    f.fail_write = nil
    eq(f.manager.accept_offer(key, lease("1")), true)
    f.boot()
    eq(f.manager.accept_offer(key, lease("1")), true)
    eq(f.manager.accept_offer(key, lease("2")), false)
    eq(f.poll(), "done")
    eq(f.manager.accept_offer(key, lease("1")), false)
    eq(f.starts, 1)
    eq(f.permits, 1)
    eq(f.claims, 1) -- the initial empty poll
end)

test("push winning a race with HTTPS stays durable even when the HTTP response fails", function()
    local f = fixture(0)
    package.loaded.api_client.claim = function(key)
        eq(f.manager.accept_offer(key, lease("1")), true)
        return -8
    end
    eq(f.poll(), "done")
    eq(f.starts, 1)
    eq(f.permits, 1)
end)

test("combined results drain two jobs with one claim and survive lost responses and flash failures", function()
    local f = fixture(1)
    local keys = {}
    local api = package.loaded.api_client
    api.result = function(id, _, _, _, _, _, next_key)
        if id == "2" then return 200, { ok = true, tasks = {} } end
        table.insert(keys, next_key)
        if #keys == 1 then return -8 end
        return 200, { ok = true, tasks = { lease("2") } }
    end
    eq(f.poll(), "retry")
    f.boot()
    f.fail_write = "leased"
    eq(f.poll(), "retry")
    f.fail_write = nil
    eq(f.poll(), "done")
    eq(keys[1], keys[2])
    eq(keys[1], keys[3])
    eq(f.poll(), "idle")
    eq(f.starts, 2)
    eq(f.permits, 2)
    eq(f.claims, 1)
    eq(f.stats.tx, 2)
    f.boot()
    eq(f.manager.ready_key(), f.journal.claim_id)
end)

test("elapsed modem time excludes queueing, permission and reporting", function()
    local f = fixture(1)
    local api = package.loaded.api_client
    local begin = api.begin
    api.begin = function(id, key) f.time = f.time + 3; return begin(id, key) end
    f.submit = function() return true end
    f.ack_delay = 4
    api.result = function(_, _, _, _, _, _, _, received, before, modem)
        eq(received, 1800000000)
        eq(before, 3000)
        eq(modem, 4000)
        return 200, { ok = true }
    end
    eq(f.poll(), "done")
end)

test("WebSocket handlers announce the waiting key and acknowledge only a durable offer", function()
    local f = fixture(0)
    eq(f.poll(), "idle")
    local key = f.manager.ready_key()
    local frames, callback = {}, nil
    package.loaded.settings = { device_id = function() return "local" end, realtime_url = function() return "wss://test/device/ws" end }
    package.loaded.telemetry = { set_ws_mode = function() end }
    package.loaded.api_client.ws_headers = function() return { ["X-Signature"] = "signed" } end
    local client = {
        headers = function(_, h) eq(h["X-Signature"], "signed") end,
        autoreconn = function(_, enabled) eq(enabled, false) end,
        on = function(_, fn) callback = fn end,
        send = function(_, frame) frames[#frames+1] = frame; return true end,
        connect = function() return true end,
    }
    websocket = { create = function() return client end }
    local encode, decode = util.json_encode, util.json_decode
    util.json_encode, util.json_decode = function(t) return t end, function(t) return t end
    local ws = dofile("device/realtime.lua")
    eq(ws.start(), true)
    callback(client, "conack")
    eq(frames[#frames].type, "task.ready")
    eq(frames[#frames].claim_id, key)
    local offer = { type = "task.offer", claim_id = key, task = lease("1") }
    f.fail_write = "leased"
    callback(client, "recv", offer)
    eq(frames[#frames].type, "task.ready")
    f.fail_write = nil
    callback(client, "recv", offer)
    eq(f.journal.phase, "leased")
    eq(frames[#frames].type, "task.ack")
    eq(frames[#frames].lease_id, "L1")
    callback(client, "recv", offer)
    eq(f.poll(), "done")
    eq(f.starts, 1)
    util.json_encode, util.json_decode = encode, decode
end)

print(("Passed %d device send regression cases"):format(cases))
