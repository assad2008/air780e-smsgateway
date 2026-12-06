local util = require("util")
local store = require("queue")
local settings = require("settings")
local api = require("api_client")

local sms_mgr = {}

local function metas_time(metas)
    if type(metas) ~= "table" then return nil, "unknown" end
    local t = metas.time
    if type(t) == "number" and t > 1600000000 and t < 4102444800 then
        return t, "modem"
    end
    local y, m, d = metas.year, metas.month, metas.day
    if type(y) == "number" and type(m) == "number" and type(d) == "number" then
        local ok, ts = pcall(os.time, {
            year = y,
            month = m,
            day = d,
            hour = metas.hour or 0,
            min = metas.min or 0,
            sec = metas.sec or 0,
        })
        if ok and type(ts) == "number" and ts > 1600000000 then return ts, "modem" end
    end
    return nil, "unknown"
end

local function detect_encoding(text)
    if type(text) == "string" and text:find("[\128-\255]") then return "ucs2" end
    return "text"
end

local function on_sms(num, txt, metas)
    local message_id = util.uuid()
    local content = txt or ""
    local truncated = false
    if #content > 3500 then
        content = string.sub(content, 1, 3500)
        truncated = true
    end
    local ts, source = metas_time(metas)
    if not ts and util.time_trusted() then
        ts = os.time()
        source = "device"
    end
    local record = {
        sender = num or "",
        content = content,
        encoding = detect_encoding(content),
        parts = 1,
        received_at = ts,
        time_source = source,
        truncated = truncated,
        raw_metas = nil,
    }
    if type(metas) == "table" then
        if type(metas.parts) == "number" then record.parts = metas.parts end
        if type(metas.total) == "number" and metas.total > 0 then record.parts = metas.total end
        local raw = util.json_encode(metas)
        if raw then record.raw_metas = string.sub(raw, 1, 500) end
    end
    local ok, err = store.queue_put(message_id, record, settings)
    if ok then
        store.stat_bump("rx")
        util.log("info", "sms", "received", #content, "bytes", message_id)
        sys.publish("SMS_RECEIVED", message_id)
    else
        util.log("error", "sms", "queue_put failed", err)
    end
end

function sms_mgr.init()
    if sms.autoLong then pcall(sms.autoLong, true) end
    -- 先落盘再让模组回收存储；若固件不提供该接口则使用库默认策略。
    if sms.setAutoDeleteNewSms then pcall(sms.setAutoDeleteNewSms, true) end
    sms.setNewSmsCb(on_sms)
    util.log("info", "sms", "callback registered")
end

function sms_mgr.pending_count()
    return store.queue_count()
end

function sms_mgr.upload_pending(limit)
    limit = limit or 10
    local uploaded = 0
    local items = store.queue_list()
    for _, record in ipairs(items) do
        if uploaded >= limit then break end
        if record.blocked then
            -- 内容冲突等永久错误，保留现场但不再自动重试。
        else
            local payload = {
                device_id = settings.device_id(),
                type = "sms_in",
                ts = record.received_at or util.now(),
                data = {
                    message_id = record.message_id,
                    sender = record.sender,
                    content = record.content,
                    encoding = record.encoding or "text",
                    parts = record.parts or 1,
                    received_at = record.received_at,
                    time_source = record.time_source or "unknown",
                },
            }
            local code, data = api.ingest(payload)
            if code == 200 then
                store.queue_del(record.message_id)
                store.stat_bump("upload_ok")
                uploaded = uploaded + 1
                util.log("info", "sms", "uploaded", record.message_id)
            elseif code == 409 then
                record.blocked = true
                record.last_error = "content_conflict"
                record.attempts = (record.attempts or 0) + 1
                store.set("in:" .. record.message_id, record)
                store.last_error("content_conflict")
                util.log("error", "sms", "content conflict", record.message_id)
            else
                record.attempts = (record.attempts or 0) + 1
                record.last_error = "http_" .. tostring(code)
                if record.attempts < 20 then
                    store.set("in:" .. record.message_id, record)
                end
                util.log("warn", "sms", "upload failed", code)
                break
            end
        end
        sys.wait(50)
    end
    return uploaded
end

return sms_mgr
