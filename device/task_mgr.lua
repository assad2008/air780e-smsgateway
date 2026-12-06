local util = require("util")
local store = require("queue")
local api = require("api_client")

local task_mgr = {}
local active_send
local pending_result
local boot_marker = util.uuid()
local sms_ready = false
local ready_since = util.mono_s()
local MAX_START_ATTEMPTS = 3

function task_mgr.init()
    sys.subscribe("SMS_READY", function()
        sms_ready = true
        sys.publish("TASK_HINT", "sms_ready")
    end)
    sys.subscribe("SIM_IND", function(status)
        if status == "NORDY" then
            sms_ready = false
            ready_since = util.mono_s()
        end
    end)
    sys.subscribe("SMS_SENT", function(success, cause, description, ref, sdk_error)
        local slot = active_send
        if not slot then return end
        slot.done = true
        slot.success = success == true
        if not slot.success then
            slot.error = string.format("rp=%s %s sdk=%s ref=%s",
                tostring(cause), tostring(description), tostring(sdk_error), tostring(ref))
        end
        sys.publish("MODEM_SMS_DONE")
    end)
end

local function modem_ready()
    if sms_ready then return true end
    -- 脚本启动时可能已错过 SMS_READY。给短信栈初始化时间，再检查驻网状态。
    if util.mono_s() - ready_since < 10 then return false end
    local ok, status = util.safe_call(mobile and mobile.status)
    return ok and (status == 1 or status == 5)
end

local function save_out(out)
    if store.out_set(out) then return true end
    store.stat_bump("write_fail")
    store.last_error("out_write_failed")
    return false
end

local function leased_record(task, key)
    if type(task) ~= "table" or type(task.id) ~= "string" or type(task.lease_id) ~= "string"
        or type(task.content) ~= "string" or type(task.recipient) ~= "string" then return nil end
    return {
        task_id = task.id, lease_id = task.lease_id, lease_until = task.lease_until,
        recipient = task.recipient, content = task.content, created_at = task.created_at,
        phase = "leased", call_started = false, claim_id = key,
        received_at = util.now(), received_ms = util.mono_ms(), received_boot = boot_marker,
    }
end

-- The waiting request and the outbound SMS share a single atomic fskv journal slot.
function task_mgr.ready_key()
    local out = store.out_get()
    if out and out.phase == "waiting" and modem_ready() then return out.claim_id end
end

function task_mgr.accept_offer(key, task)
    if type(key) ~= "string" or type(task) ~= "table" then return false end
    local out = store.out_get()
    if not out or out.claim_id ~= key then return false end
    if out.phase ~= "waiting" then return out.task_id == task.id and out.lease_id == task.lease_id end
    if not modem_ready() or active_send or pending_result then return false end
    local record = leased_record(task, key)
    if not record or not save_out(record) then return false end
    util.log("info", "task", "pushed", record.task_id)
    sys.publish("TASK_HINT", "offer")
    return true
end

local function clear_out()
    if not store.out_del() then return "retry" end
    pending_result = nil
    return "done"
end

local function report_result(out)
    local code, data = api.result(out.task_id, out.lease_id, out.result_status, out.result_error,
        out.result_error_code, out.result_ts, out.next_claim_id, out.received_at, out.before_modem_ms, out.modem_wait_ms)
    if code == 409 or code == 404 then
        util.log("warn", "task", "result rejected", out.task_id, code)
        return clear_out()
    end
    if code ~= 200 or type(data) ~= "table" or data.ok ~= true then
        util.log("warn", "task", "result report failed", out.task_id, code)
        return "retry"
    end
    local idle = false
    if out.next_claim_id and type(data.tasks) == "table" then
        local next_out
        if data.tasks[1] then
            next_out = leased_record(data.tasks[1], out.next_claim_id)
            if not next_out then return "retry" end
        else
            next_out = { phase = "waiting", claim_id = out.next_claim_id }
            idle = true
        end
        -- Replace the old result only after the next lease (or waiting key) is durable.
        if not save_out(next_out) then return "retry" end
        pending_result = nil
        if idle then sys.publish("TASK_READY_KEY", out.next_claim_id) end
    elseif clear_out() ~= "done" then
        return "retry"
    end
    if out.result_status == "sent" then store.stat_bump("tx") end
    if out.result_status == "failed" then store.stat_bump("send_fail") end
    util.log("info", "task", "reported", out.task_id, out.result_status)
    return idle and "idle" or "done"
end

local function finish(out, status, error_code, detail)
    out.phase = "result"
    out.result_status = status
    out.result_error_code = error_code
    out.result_error = detail or error_code
    out.result_ts = util.now()
    if status == "sent" or status == "failed" then out.next_claim_id = util.uuid() end
    -- 写失败时仍保留内存结果用于回报；断电后 Flash 中的 sending 标记阻止重发。
    pending_result = out
    save_out(out)
    return report_result(out)
end

local function send(out)
    -- 同一租约的 begin 可重复调用。掉电或上次响应丢失时也必须重新确认许可。
    local code, data = api.begin(out.task_id, out.lease_id)
    if code == 409 or code == 404 then return clear_out() end
    if code ~= 200 or type(data) ~= "table" or data.ok ~= true or data.task_id ~= out.task_id then
        util.log("warn", "task", "begin failed", out.task_id, code)
        return "retry"
    end

    out.phase = "sending"
    out.call_started = true
    out.start_attempts = (out.start_attempts or 0) + 1
    if not save_out(out) then return "retry" end

    local slot = {}
    active_send = slot
    local start_ms = util.mono_ms()
    out.before_modem_ms = nil
    if out.received_boot == boot_marker and start_ms >= out.received_ms then
        out.before_modem_ms = start_ms - out.received_ms
    end
    local ok, started = pcall(sms.send, out.recipient, out.content, true)
    if ok and started ~= true then
        active_send = nil
        if out.start_attempts >= MAX_START_ATTEMPTS then
            return finish(out, "failed", "sms_start_rejected", "sms.send rejected all start attempts")
        end
        -- 模组明确未启动本次发送，只有这种情况允许再申请许可重试。
        out.phase = "leased"
        out.call_started = false
        save_out(out)
        return "retry"
    end

    if not slot.done then sys.waitUntil("MODEM_SMS_DONE", 90000) end
    local elapsed = util.mono_ms() - start_ms
    if elapsed >= 0 then out.modem_wait_ms = elapsed end
    util.log("info", "task", "modem", out.task_id, slot.done and "confirmed" or "timeout", elapsed, "ms")
    if slot.done then
        active_send = nil
        if slot.success then return finish(out, "sent") end
        return finish(out, "failed", "sms_send_failed", slot.error)
    end

    -- SMS_SENT 不带任务 ID。超过 90 秒仍无回执时先保留 unknown，再重启以隔离旧回执。
    sys.timerStart(function()
        if active_send == slot then
            util.log("error", "task", "modem completion missing, restarting", out.task_id)
            rtos.reboot()
        end
    end, 1000)
    if ok then return finish(out, "unknown", "sms_sent_timeout") end
    return finish(out, "unknown", "sms_call_exception", tostring(started))
end

function task_mgr.poll_once()
    local out = pending_result or store.out_get()
    if out then
        if out.phase == "result" then return report_result(out) end
        if out.call_started or out.phase == "sending" then
            return finish(out, "unknown", "power_loss_during_send")
        end
    end
    if active_send then
        if not active_send.done then return "retry" end
        active_send = nil
    end
    if not modem_ready() then return "retry" end
    if not out then
        out = { phase = "waiting", claim_id = util.uuid() }
        if not save_out(out) then return "retry" end
    end
    if out.phase == "waiting" then
        local key = out.claim_id
        local code, data = api.claim(key)
        -- A pushed lease may have been saved while the HTTPS request was in flight.
        local saved = store.out_get()
        if saved and saved.phase == "leased" and saved.claim_id == key then
            out = saved
        else
            if code ~= 200 or type(data) ~= "table" or type(data.tasks) ~= "table" then
                util.log("warn", "task", "claim failed", code)
                return "retry"
            end
            if not data.tasks[1] then
                sys.publish("TASK_READY_KEY", key)
                return "idle"
            end
            out = leased_record(data.tasks[1], key)
            if not out or not save_out(out) then return "retry" end
            util.log("info", "task", "claimed", out.task_id)
        end
    end
    if out.phase == "leased" or out.phase == "begin_acked" then return send(out) end
    util.log("error", "task", "invalid journal phase", out.task_id, out.phase)
    return finish(out, "unknown", "invalid_journal_phase")
end

function task_mgr.has_pending()
    local out = pending_result or store.out_get()
    return out ~= nil and out.phase ~= "waiting"
end

return task_mgr
