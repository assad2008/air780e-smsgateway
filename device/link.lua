-- S3/外部 MCU 通过 Air780E UART1（M_RX/M_TX）发来的行 JSON 请求。
-- 协议：每帧一行 UTF-8 JSON，以 LF 结束，单帧最多 512 字节；仅支持 ping / status。
-- 不改动原有短信队列、云端连接和 SIM/网络管理，仅使用空闲的 MAIN_UART。

local util = require("util")
local net = require("net_mgr")

local link = {}

local UART_ID = 1
local UART_BAUD = 115200
local MAX_FRAME = 512
local MAX_ID_LEN = 64
local OUTBOX_MAX = 8
local WARN_INTERVAL_S = 30

local rx_buf = ""
local rx_dropping = false
local outbox = {}
local inited = false
local last_warn_s = -1000

local function warn_throttled(...)
    local now = util.mono_s()
    if now - last_warn_s < WARN_INTERVAL_S then return end
    last_warn_s = now
    util.log("warn", "link", ...)
end

local function sim_state()
    if not mobile or not mobile.simPin then return "unknown" end
    local ok, ready = pcall(mobile.simPin)
    if not ok then return "unknown" end
    return ready and "ready" or "absent_or_locked"
end

local function reg_status()
    if not mobile or not mobile.status then return nil end
    local ok, value = pcall(mobile.status)
    if ok and type(value) == "number" then return value end
    return nil
end

local function is_registered(status)
    -- 1=本地已注册, 5=漫游已注册, 6=仅短信本地注册, 7=仅短信漫游注册
    return status == 1 or status == 5 or status == 6 or status == 7
end

local function signal_csq()
    if not mobile or not mobile.csq then return nil end
    local ok, value = pcall(mobile.csq)
    if ok and type(value) == "number" and value >= 0 and value <= 31 then return value end
    return nil
end

local function build_status()
    local sim = sim_state()
    local reg = reg_status()
    return {
        sim = sim,
        data = net.online() and "online" or "offline",
        sms = (sim == "ready" and is_registered(reg)) and "available" or "unavailable",
        reg = reg,
        csq = signal_csq(),
    }
end

local function enqueue_reply(payload)
    local text = util.json_encode(payload)
    if not text then return end
    if #outbox >= OUTBOX_MAX then table.remove(outbox, 1) end
    outbox[#outbox + 1] = text
    if sys and sys.publish then sys.publish("S3_LINK_TX") end
end

local function handle_line(line)
    local req = util.json_decode(line)
    if type(req) ~= "table" then
        warn_throttled("invalid json frame")
        return
    end
    local id = req.id
    local id_type = type(id)
    if id_type ~= "string" and id_type ~= "number" then
        warn_throttled("missing frame id")
        return
    end
    id = tostring(id)
    if #id == 0 or #id > MAX_ID_LEN then
        warn_throttled("invalid frame id length")
        return
    end
    if req.v ~= nil and req.v ~= 1 then
        enqueue_reply({ v = 1, id = id, error = "unsupported_version" })
        return
    end
    local op = req.op
    if op == "ping" then
        enqueue_reply({ v = 1, id = id, op = "ping", state = "pong" })
    elseif op == "status" then
        local st = build_status()
        local reply = {
            v = 1, id = id, op = "status",
            sim = st.sim, data = st.data, sms = st.sms,
        }
        if st.reg ~= nil then reply.reg = st.reg end
        if st.csq ~= nil then reply.csq = st.csq end
        enqueue_reply(reply)
    elseif type(op) == "string" and #op > 0 and #op <= 32 then
        enqueue_reply({ v = 1, id = id, op = op, error = "unsupported_op" })
    else
        enqueue_reply({ v = 1, id = id, error = "bad_request" })
    end
end

local function feed(chunk)
    if type(chunk) ~= "string" or #chunk == 0 then return end
    rx_buf = rx_buf .. chunk
    while true do
        local pos = rx_buf:find("\n", 1, true)
        if not pos then break end
        local line = rx_buf:sub(1, pos - 1)
        rx_buf = rx_buf:sub(pos + 1)
        if rx_dropping then
            rx_dropping = false
        elseif #line > MAX_FRAME then
            warn_throttled("frame too long", #line)
        else
            if line:sub(-1) == "\r" then line = line:sub(1, -2) end
            if #line > 0 then handle_line(line) end
        end
    end
    if #rx_buf > MAX_FRAME then
        if not rx_dropping then warn_throttled("frame too long, dropping") end
        rx_dropping = true
        rx_buf = ""
    end
end

local function on_receive(id, len)
    local chunk = uart.read(id, len)
    if chunk then feed(chunk) end
end

local function tx_loop()
    while true do
        while #outbox > 0 do
            local text = table.remove(outbox, 1)
            pcall(uart.write, UART_ID, text .. "\n")
        end
        sys.waitUntil("S3_LINK_TX", 500)
    end
end

function link.init()
    if inited then return true end
    if not uart or not uart.setup or not uart.on then
        util.log("warn", "link", "uart unavailable")
        return false
    end
    if uart.exist and not uart.exist(UART_ID) then
        util.log("warn", "link", "uart1 missing")
        return false
    end
    local ok, ret = pcall(uart.setup, UART_ID, UART_BAUD, 8, 1, uart.NONE)
    if not ok or (type(ret) == "number" and ret ~= 0) then
        util.log("error", "link", "uart1 setup failed", ret)
        return false
    end
    if uart.rxClear then pcall(uart.rxClear, UART_ID) end
    uart.on(UART_ID, "receive", on_receive)
    sys.taskInit(tx_loop)
    inited = true
    util.log("info", "link", "uart1 json ready", UART_BAUD)
    return true
end

return link
