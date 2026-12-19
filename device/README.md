# Air780E 短信网关设备端（LuatOS）

本目录是 `Air780E-LuatOS-Cloudflare-短信网关方案.md` 的板端实现。目标固件：官方 Air780E LuatOS，建议 `core_V1124` 或更新稳定版。

> 当前代码已通过 Lua 5.3 语法检查，并已在实板 + 中国联通 SIM + LuatOS V1124 上跑通在线、收件和发送。送达回执、长短信/跨段、通知渠道和 FOTA 等边界仍需按第 6 节继续验证。

---

## 1. 文件

| 文件 | 说明 |
|---|---|
| `config.lua` | 生产配置：设备 ID、Worker 地址、设备令牌、默认周期。**不要提交到公开仓库** |
| `config.example.lua` | 配置模板 |
| `main.lua` | 启动、任务调度、看门狗 |
| `link.lua` | S3/外部 MCU 的 UART1 行 JSON 接口（`ping`/`status`） |
| `net_mgr.lua` | 4G 注册等待、NTP、断线监测、协议栈恢复 |
| `telemetry.lua` | 身份清单、信号、供电、内存、队列采集 |
| `sms_mgr.lua` | 新短信回调、本地持久化、补传 |
| `queue.lua` | fskv 队列、容量预留、发送日志、统计 |
| `task_mgr.lua` | 领取任务、发送许可、调用标记、结果回报 |
| `api_client.lua` | HTTPS 请求、设备令牌、可选 HMAC |
| `realtime.lua` | WSS 连接、心跳、任务/采集/配置提示 |
| `settings.lua` | 从 Worker 拉取的有效配置、校验、持久化 |
| `util.lua` | 通用工具：时间、UUID、掩码、JSON、日志和字符串处理 |

## 2. 刷机前

1. 确认是 **移动或联通卡**，已实名、支持点对点短信。**电信卡不支持短信**（Air780E 限制）。
2. 确认卡有短信业务；物联网卡可能只有流量或只能收平台短信。
3. 当前板子已刷 LuatOS；重刷优先用根目录 `README.md` 第 10.1 节的一键脚本，恢复 AT 用第 10.3 节。
4. 确认板子 5V/2A 供电稳定，天线连接可靠。

## 3. 配置

编辑 `config.lua`：

```lua
device_id = "air780e-001",
api_base = "https://airsms.pubapp.dev",
device_token = "在后台创建设备时显示的令牌",
device_secret = nil,  -- 启用 HMAC 时填写后台显示的秘密
```

当前生产设备 `air780e-001` 的令牌已经写入本目录的 `config.lua`。如果轮换令牌，必须同步修改这里并重新下载脚本。

首次启动的周期默认值可以保持不变；设备联网后会从 `/device/config` 拉取后台有效配置，并持久化到 fskv。后台发布新版本后，设备收到 WSS `config.changed` 或下次轮询时拉取、校验、应用并回执。

## 4. 烧录

> 推荐在项目根目录运行 `flash-air780e.cmd`（全量）或 `flash-air780e.cmd -ScriptOnly`（只更新脚本）。下面是手动 Luatools 流程。

1. 打开 Luatools，新建项目，加入本目录全部 `.lua` 文件。
2. 选择 Air780E LuatOS 底层 `.soc`。
3. USB-C 连接板子：
   - 关机状态：按住 BOOT，再长按 POW 开机。
   - 运行状态：按住 BOOT，短按 RST；若变成关机，保持 BOOT 并用 POW 开机。
4. 选择“下载底层和脚本”，等待成功。
5. 正常重启，打开 USB 串口日志，确认串口参数 **115200 8N1 无流控**。

## 5. 首次启动预期

日志中应依次出现：

```text
[main] air780e-sms-gateway 0.1.0 boot boot_xxxxxxxx
[net] IP_READY ...
[net] sntp ok ...
[status] inventory ok
[status] snapshot ok
[ws] connected
```

云端后台「设备概览」应出现设备，SIM 状态为 ready，CSQ/RSRP/VBAT 有值。设备详情会显示 SIM 参数：卡槽、ICCID/IMSI/本机号码后四位、SIM 归属运营商与 PLMN、当前注册网络、漫游状态；完整 ICCID/IMSI 默认不上报。若没有：

- `401`：设备令牌错误或已轮换。
- `403`：`X-Device-Id` 与令牌所属设备不一致，或设备被禁用。
- `404`：后台没有该 `device_id`。
- 一直 `waiting for network`：检查 `AT+CPIN?`、`AT+CEREG?`、APN 和天线。
- WSS 连接失败但 HTTPS 正常：设备会自动回退到 `fallback_poll_s` 轮询，不影响收发。

## 6. 功能验证

### 6.1 收短信

1. 用手机向板卡号码发送一条带编号的英文短信。
2. 串口应出现 `[sms] received ...`，随后 `uploaded`。
3. 后台「收件箱」应出现该短信；重复补传不会重复入库。

### 6.2 发短信

1. 后台「设备概览」的快速发送，或调用 `POST /api/v1/sms`。
2. WSS 推送唤醒领取任务。队列有积压时连续领取，每次只向模组提交一条。空队列的默认补查间隔为 WSS 在线 60 秒、HTTPS 回退 15 秒，已有后台配置按实际设置执行。
3. 按任务 ID 对照串口的 `claimed`、`modem ... confirmed`、`reported ... sent`，可区分领取、模组确认和云端回报。手机收件时间需在接收端核对。
4. 许可请求或回报遇到网络错误时按 1、2、4、8、10 秒退避。模组明确拒绝启动时，单条最多尝试启动 3 次。模组返回发送失败时记录 RP 和 SDK 错误码。
5. 模组调用后等待确认最多 90 秒。超时会记录 `unknown` 并重启模组，避免迟到的全局回执被计入下一条短信。重启后只补报已调用任务的结果。

在项目根目录运行 `lua worker/test/device-send.lua` 可复现模拟连发、断网、断电和超时场景。

0.1.3 板端会在领取请求中携带 `claim_id`。领取响应丢失时，同一运行周期内重试可取回原租约。升级服务端时先应用 `0003_sms_claim_request.sql`，再发布 Worker。旧设备可继续使用原领取接口。

#### 0.1.4 发送加速与升级

当前生产 D1 已应用 `0003`、`0004` 迁移，Worker 和设备脚本均为 0.1.4；以下保留升级顺序，便于新环境部署或回滚。

先对云端 D1 应用 `0004_sms_send_timing.sql`（以及所有尚未应用的前序迁移），发布配套 Worker，再更新设备 Lua 脚本。设备空闲时向 WSS 提供持久化的领取编号。云端可直接推送已分配的短信，设备落盘后确认，再经 HTTPS 获取发送许可。确认丢失时云端约在第 2、5 秒重推同一租约；HTTPS 补查和重启恢复沿用同一编号。旧设备继续使用提示和领取接口。

连续发送时，设备在现有 `/result` 请求中携带下一条的领取编号。云端可一并返回下一条；旧 Worker 返回普通结果时设备继续单独领取。短信一条一条提交。管理后台「发送记录 → 发送任务详情」可查看云端入队到租约分配、设备接收时间、设备收到任务至调用模组，以及模组回执耗时。设备更换启动周期、历史任务或缺失的样本以空值表示；手机实收时间需在接收端核对。

### 6.3 中文和长短信

当前 Worker 默认只接受**单段**：

- 纯 ASCII：≤160 字节
- 含中文/Unicode：≤70 个 UTF-16 码元

先用边界前、边界值、边界后各测一条，记录输入 UTF-8 字节数、实际分段和手机实收全文。确认 `sms.send` 的分段能力后，再在后台「系统配置 → 短信与队列」上调两个上限。

### 6.4 断网/重启

- 断开数据链路 10 分钟，期间收件应留在 fskv；恢复后补传。
- 发送中重启：若已写“即将调用”标记，重启后应回报 `unknown`，**不得自动重发**。
- 只持有租约、未写调用标记：重启后放弃旧执行，由云端租约过期后重新派发。

## 7. HMAC（可选）

在后台创建设备时勾选 HMAC，保存返回的 `hmac_secret`，填入 `config.lua`：

```lua
device_secret = "后台只显示一次的 HMAC 密钥",
```

之后所有 HTTPS 请求会带：

```text
X-Timestamp
X-Nonce
X-Signature = HMAC-SHA256(secret, method + "\n" + path + "\n" + timestamp + "\n" + nonce + "\n" + sha256(body))
```

0.1.4 的 WSS 握手使用设备令牌；配置 HMAC 时，同时签署 `GET /device/ws`，重新建立连接时使用新签名。

## 8. 存储容量

- `fskv` 单键最长 63 字节，单值最长约 4095 字节。
- 收件正文超过 3500 字节会截断并标记 `truncated`；正常单条/多条合并短信远小于该值。
- 队列写入前会检查 fskv 剩余空间，并给发送日志、配置和告警预留 `storage_reserve_bytes`（默认 8 KB）。
- 空间不足时不会覆盖已有待传记录；会增加 `overflow` 计数并在状态中上报。

## 9. 现场维护

- 通过 USB 串口查看日志；不需要 RNDIS/httpsrv 页面。
- 设备只主动出站，4G 私网 IP 不能从公网直接访问。
- 若板子无法启动，按根目录 `README.md` 的 BOOT 下载方式重刷已知固件。
- 恢复 AT 固件后，重新确认 COM 口和 `AT+CPIN?`、`AT+CEREG?`。

## 10. 已知限制

- 电信卡不能收发短信。
- 物联网卡可能无短信能力。
- 当前默认不允许跨段发送；需实卡验证后调整。
- `metas` 字段在不同固件版本可能不同；脚本会把原始 `metas` 截断后随收件保存，便于排查。
- WSS 不可用时自动回退 HTTPS 轮询；回退期间任务延迟取决于 `fallback_poll_s`。

## 11. S3 / 外部 MCU UART1 JSON 接口

`link.lua` 在开机时初始化 Air780E 主串口 UART1（`M_RX`/`M_TX`，115200、8N1、无流控），提供轻量行 JSON 入口。它不修改原有短信队列、云端连接和 SIM/网络管理，也不接受任意 AT 命令；当前只支持 `ping` 和 `status`。

- 帧格式：每帧一行 UTF-8 JSON，以 `\n` 结束，单帧最多 512 字节；超过 512 字节的行整行丢弃，半帧保留到下一次接收。
- 请求示例：

```json
{"v":1,"id":"q1","op":"ping"}
{"v":1,"id":"q2","op":"status"}
```

- 应答示例：

```json
{"v":1,"id":"q1","op":"ping","state":"pong"}
{"v":1,"id":"q2","op":"status","sim":"ready","data":"online","sms":"available","reg":1,"csq":20}
```

`status` 字段：`sim` 为 `ready` / `absent_or_locked` / `unknown`；`data` 为 `online` / `offline`；`sms` 在 SIM 就绪且已注册（含漫游和仅短信注册）时为 `available`，否则为 `unavailable`；`reg` 和 `csq` 在可读时附带。未知 `op` 返回 `{"v":1,"id":"...","error":"unsupported_op"}`，版本不是 1 返回 `unsupported_version`。串口回调只负责拆帧、校验和入队，实际发送由 `link.lua` 的发送任务完成。

硬件连接和电平注意事项见根目录 `README.md` 第 8 节；ESP32-S3 侧为 GPIO17(TX) → `M_RX`、GPIO16(RX) ← `M_TX`、GND 共地。
