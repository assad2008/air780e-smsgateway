# Air780E 独立短信网关 + Cloudflare 公网访问方案

> 版本：v0.3（方案稿，补充设备采集、配置下发与 4K 后台布局）  
> 日期：2026-12-05  
> 适用硬件：合宙 EVB-Air780X V1.5 核心板（Air780E 模组）  
> 目标：板子独立运行，不依赖电脑；短信收发；通过 Cloudflare Worker 提供公网 HTTP API 和状态页。

---

## 1. 背景与目标

### 1.1 背景

当前手头是一块 **EVB-Air780X V1.5** 核心板，模组为 **Air780E**（移芯 EC618，LTE Cat.1）。板子当前跑的是 AT 固件：

- 固件：`AirM2M_780E_V1021_LTE_AT`
- USB：`VID_19D1&PID_0001`
- AT 口：**COM4**（COM5 也能响应 AT，COM3 是日志口）
- RNDIS 地址：板子 **192.168.10.1**，电脑 192.168.10.2
- 首次板卡识别时未插 SIM；现已确认拟用 SIM 支持短信。运营商和资费尚未提供，双向实测见 §5.1。

板子没有 WiFi、没有以太网；4G 一般是运营商私网 IP，公网不能直接入站。

### 1.2 目标

1. 板子**独立运行**：只需要 5V 电源 + SIM 卡，不依赖电脑。
2. **短信网关**：接收短信、转发到云端；从云端下发发送任务。
3. **公网 HTTP 访问**：通过 Cloudflare Worker 提供 API/状态页，手机或电脑随时查看。
4. **自用短信发送 API**：只开放一个 `POST /api/v1/sms`，自己/自己的系统调用，发自由正文。
5. **稳定可靠**：断网、重启、短信存储满、任务失败都能恢复。
6. **简单够用**：不做计费、风控、法务、模板/签名报备等对外运营模块。
7. **长期部署在 Cloudflare**。多台设备分别注册和授权，每次发送都产生结果回调；短信及业务日志永久保留，由管理员按需清除。

### 1.3 非目标

- 不做公网直接访问板子（4G NAT，做不到）。
- 不做 WiFi 通信（硬件不支持）。
- 不做 VoLTE/TTS/语音通话（Air780E 不支持）。
- 不做高并发短信平台（单板吞吐有限）。
- **不做对外公共服务**：不开放注册、不做多租户、不做计费/风控/法务系统。
- **不做短信模板/签名强制校验**：API 直接收自由正文；运营商侧的内容过滤仍然存在。

---

## 2. 结论与选型

### 2.1 技术路线

**采用 LuatOS + Cloudflare Worker + D1。设备通过 HTTPS 收发业务数据，WebSocket + Durable Objects 负责在线通知，R2 保存归档。**

不采用纯 C CSDK 的原因：

- Air780E 官方不支持 C-SDK，官方推荐 LuatOS。
- 社区 EC618 CSDK 可用，但属于自维护固件，工具链、协议栈、FOTA、认证都要自己扛。
- 本项目核心是短信网关和状态查询，LuatOS 的 `sms`、`http`、`crypto`、`fskv` 足够。
- LuatOS 改脚本即可迭代，不需要每次重编固件，上线速度快一个量级。
- 自用短信 API 只做一个 `POST /api/v1/sms`：自由正文，不做模板/短信签名/计费/风控/法务。

### 2.2 公网访问方式

**采用：板子主动出站 → Cloudflare Worker 中转 → 用户访问 Worker。**

不采用：

- ❌ 直接访问 `http://4G IP`：私网 IP + NAT，通常不可行。
- ❌ Cloudflare Tunnel：`cloudflared` 跑在 PC/服务器上，跑不到 Air780E。
- ❌ 板子上直接开公网 HTTP：没有公网入站条件。

### 2.3 设备通信方式

先用 HTTPS 跑通设备联调。正式运行采用以下通信规则，切换通道沿用同一任务与租约协议。

- 启动及关键信息变化时上报，完整运行快照默认每 10 分钟一次。轻量心跳、状态采样和身份信息分别调度，可在后台配置，见 §6.3、§7.9。
- 设备主动建立 WSS 长连接。收到新任务提示或重连成功时立即领取任务。连接中断时默认每 60 秒通过 HTTPS 领取一次；连接正常时默认每 10 分钟补查一次，覆盖漏推。
- 短信事件：收到后立即上报

### 2.4 自用最小实现（建议先做这个）

如果只想要“一个 API 发短信”，最小闭环可以非常小：

```text
你的系统
  │ POST /api/v1/sms（Bearer Token）
  ▼
Cloudflare Worker + D1（设备、发送任务、回调事件）
  ▲
  │ POST /api/tasks/claim → /:id/begin → /:id/result（后两项同属 /api/tasks）
  │
Air780E（LuatOS，每台设备串行领取自己的任务）
  └─ sms.send()
```

最小版本只需要：

- Worker：`POST /api/v1/sms`、`POST /api/tasks/claim`、`POST /api/tasks/:id/begin`、`POST /api/tasks/:id/result`
- D1：建立设备、任务、回调投递记录，详见 §8.1。
- 板端：单条领取、取得发送许可、本地记录提交结果、回报结果。
- 鉴权：业务系统使用 `SMS_API_TOKEN`，每台设备使用独立凭证。

最初可用一台设备验证全流程，入队时即固化实际 `device_id`，多台上线沿用同一套接口。

本步骤验收一次发送从入队到业务系统确认回调。

随后联调收件、离线补传、云端状态页和分组权限。

实时连接、渠道通知、监控和归档的交付与验证见 §17。

---

## 3. 需求与约束

### 3.1 硬件约束

| 项目 | 约束 |
|---|---|
| 模组 | Air780E，EC618，LTE Cat.1 |
| Flash / RAM | 4 MB NOR + >1 MB PSRAM；LuatOS 用户脚本空间 >1.6 MB |
| 网络 | 仅 4G LTE；无 WiFi、无以太网 |
| SIM | Micro SIM（3FF），自弹卡座 |
| 短信 | 官方支持移动/联通；**电信卡不支持短信** |
| 供电 | USB-C 5V；板载 DCDC 约 4.0V；建议 5V/2A 稳定电源 |
| 天线 | 板载弹簧天线，适合调试；量产建议 IPEX/外置天线 |
| USB 调试 | AT 固件曾枚举 RNDIS，记录的网关为 192.168.10.1；业务后台设在云端 |

### 3.2 软件约束

- 板端使用 **LuatOS**，需要刷官方 `.soc` 固件。
- 当前 AT 固件不能跑 HTTP 服务，必须先刷 LuatOS。
- LuatOS 可用内存约 256~300 KB，脚本空间有限，不能塞超大 JSON 或大量短信正文。
- 收件使用 `sms.setNewSmsCb`，在目标固件上验证长短信合并；发件的编码、长度和分段能力按 §6.5 单独验证。
- 板端仅主动连接云端，现场调试通过 USB 串口完成。
- `crypto.hmac_sha256` 可用，适合做设备签名。

### 3.3 业务约束

- 短信内容可能包含中文、长短信、特殊字符。
- 物联网卡可能只有流量、没有短信；必须提前确认卡能力。
- 发件实行幂等、限速和审计，号码白名单按设备或分组启用，见 §17。
- 云端需要保存短信记录、状态历史、发送任务和结果。

---

## 4. 总体架构

```text
┌──────────────────────────────┐
│ 手机 / 电脑 / 企业微信 / 邮件  │
└──────────────┬───────────────┘
               │ HTTPS
               ▼
┌──────────────────────────────┐
│      Cloudflare Worker        │
│  /ingest  /api/status        │
│  /api/sms /api/tasks         │
│  鉴权 / 限流 / 路由           │
└──────────────┬───────────────┘
               │
       ┌───────┴────────┐
       ▼                ▼
┌────────────┐   ┌────────────┐
│ D1 数据库   │   │ KV / 缓存   │
│ 短信/任务   │   │ 短期缓存    │
└────────────┘   └────────────┘
               ▲
               │ HTTPS / WSS（板子主动出站）
               │
┌──────────────┴───────────────┐
│   Air780E（LuatOS，独立运行）  │
│   ├─ sms 回调 → 本地队列      │
│   ├─ 分级采集与状态上报       │
│   ├─ 在线推送、断线轮询        │
│   ├─ sms.send 发送            │
│   └─ USB 串口维护             │
└──────────────────────────────┘
        │ USB
        ▼
   电脑 Luatools / 串口日志
```

### 4.1 职责划分

| 组件 | 职责 |
|---|---|
| Air780E / LuatOS | 4G 附着、短信收发、本地队列、状态采集、HTTPS 上报、断网重试 |
| Cloudflare Worker | 公网 API、设备鉴权、用户鉴权、限流、任务分发 |
| D1 | 短信、状态、任务、审计日志 |
| KV（可选） | 短期配置缓存 |
| Durable Objects | 以 `device_id` 路由 WSS 会话、推送任务提示和在线事件 |
| R2（私有桶） | 长短信正文、归档日志、关联文件和固件发布包 |
| 用户端 | 浏览器/企业微信/Telegram/自有后台 |

### 4.2 关键原则

1. **板子只主动出站**，不接受公网入站。
2. **云端是公网入口**，板子是数据源。
3. **收件先落盘**，云端确认入库后回收空间。断网保护范围按 §6.6 实测容量确定。
4. **收发分别去重**。收件补传沿用 `message_id`，发件请求重试沿用 `idempotency_key`，板端按 `task_id` 和本次 `lease_id` 执行。
5. **所有接口默认鉴权**，不裸奔。

---

## 5. 硬件与固件准备

### 5.1 硬件检查

- 板子：EVB-Air780X V1.5，Air780E，4MB Flash。
- 天线：先使用板载弹簧天线调试；量产换成 IPEX/外置天线。
- SIM：Micro SIM，建议先用一张确认支持短信的移动/联通卡。
- 电源：5V/2A USB 电源；避免电脑 USB 口供电不足。
- 外壳：调试阶段可裸板；长期运行建议加外壳和固定。

**刷机前的实板验证（目前待测）**

1. 用独立 5V 电源完全断电后恢复供电，全程不按 POW。记录是否自动启动、能否注册到网络；LED 只作辅助观察。若须按键，按本目录 `README.md` 核对 V1.5 实板 R6 配置，记录本板的自启条件。
2. 在现有 V1021 AT 固件插入目标移动/联通卡。检查 `AT+CPIN?` 和 `AT+CEREG?`，用测试手机向板子发一条带编号的短信，再由板子回复另一条。两端各自核对完整正文，记录固件、运营商、时间和结果。
3. 刷入目标 LuatOS 后用同一张卡复测。独立供电、断电恢复后首次成功上报 Worker，才算通过无人值守启动验收；换固件或换卡后重新记录发送能力。

### 5.2 固件选择

- 当前 AT 固件：`AirM2M_780E_V1021_LTE_AT`（先备份/记录）。
- 目标 LuatOS：官方 Air780E 固件，建议最新稳定版 `core_V1124`（以官方发布为准）。
- 早期 2022 批次模块如果升级最新固件后异常，可按官方历史版本回退（如 V1118/V1113），以能正常启动、联网、收发短信为准。
- 刷机工具：Luatools。
- 刷机方式：按住 BOOT，再长按 POW 开机；或运行中按住 BOOT 短按 RST。
- 刷机有风险，先在一台备用板或确认可恢复的前提下操作。

### 5.3 刷 LuatOS 的步骤

1. 下载 Air780E LuatOS `.soc` 固件和配套 demo。
2. 打开 Luatools，选择“项目管理测试”或底层烧录入口。
3. USB-C 连接板子，保持供电。
4. 按住 BOOT，再长按 POW 开机，进入下载模式。
5. 选择 `.soc`，开始下载，等待成功。
6. 正常重启，确认设备枚举、日志输出。
7. 记录新的 COM 口和 RNDIS 网段（刷 LuatOS 后可能变化）。

> 恢复 AT：用 Luatools 的 AT 固件烧录入口，选择 `Air780E` 对应 AT 版本，同样用 BOOT 下载。刷之前记录当前版本，避免找不到匹配包。

### 5.4 现场维护入口

- AT 固件曾枚举 RNDIS 网卡（板子 `192.168.10.1`、电脑 `192.168.10.2`）。网关使用 USB 串口查看启动和联网日志，手机或电脑通过 Cloudflare 管理后台查看业务数据。

---

## 6. 板端 LuatOS 设计

### 6.1 模块划分

```text
/main.lua              入口、任务启动、看门狗
/config.lua            设备 ID、API 地址、密钥、频率
/net_mgr.lua           4G 等待、NTP 对时、断线重连
/status.lua            CSQ、CEREG、COPS、IP、电压、运行时间
/sms_mgr.lua           新短信回调、解析、去重、发送
/queue.lua             fskv 离线队列、重试、容量控制
/api_client.lua        HTTPS POST/GET、Token/可选 HMAC、超时
/realtime.lua          WSS 连接、任务提示、断线退避
```

### 6.2 任务模型

建议三个常驻任务：

```text
任务 A：网络与状态
  - 等待 4G 就绪
  - NTP 对时
  - 按已生效配置分别调度心跳、状态快照、身份信息与变更事件（§6.3）
  - 失败进入退避重试

任务 B：短信事件
  - 注册 sms.setNewSmsCb
  - 收到短信 → 解析 → 本地持久化 → 上报
  - 上报失败保留队列

任务 C：发送任务
  - 连接恢复或收到提示时立即领取任务，按有效配置执行断线轮询和在线补查
  - 本地校验 → 确认发送许可 → 持久化调用标记 → sms.send()
  - 持久化结果、回报；回报失败只重传结果
```

### 6.3 设备信息采集与上报频率

#### 6.3.1 采集哪些字段

板端按目标 Air780E 固件探测可用接口；Worker 从通过鉴权的连接确定设备身份。设备详情展示设备实测值、后台登记值及云端统计值，并为每组数据标注来源和更新时间。

| 信息组 | 采集或登记内容 | 来源与精度要求 |
|---|---|---|
| 设备与版本 | 设备 ID、模组型号、模组 SN、IMEI、板卡型号与 PCB 版本、LuatOS 核心版本、脚本版本、协议版本、已应用配置版本 | 模组标识取自固件（如 `mobile.imei()`、`mobile.sn()`）；SN 可缺失。设备别名、分组、安装位置、无法软件识别的 PCB 版本标为「人工登记」。 |
| SIM 与短信能力 | 卡槽、卡状态（缺卡、需 PIN、就绪等）、ICCID、运营商、MCC/MNC、漫游、短信收发通道状态；本机号码可读时采集 | 来自 SIM/注册事件及 `mobile` 库。号码或运营商名称可空，区分卡归属与当前注册网络。默认上报标识掩码/后四位；完整 IMEI、ICCID 和 IMSI 诊断采集需单独开启、加密存储并限制可见角色。SIM PIN、APN 密码不进入遥测。 |
| LTE 与数据连接 | 注册状态、网络制式、APN 名称、本地 IP、CSQ、RSSI/RSRP（dBm）、RSRQ/SNR（dB）；支持时采集服务小区 ID、TAC、PCI、频段或 EARFCN | 使用 `mobile`、活动网络接口和已有小区事件。保存原始值，按目标固件约定换算单位；CSQ=99 记为未知。只在验证枚举映射后填写 `cereg`，信号指标分别显示。 |
| 供电与系统资源 | VBAT（mV）、芯片内部温度（℃）、运行时长、启动标识、复位原因、Lua/系统内存、持久化分区的总量与占用 | VBAT 取自 `adc.CH_VBAT`，表示模组供电脚；`adc.CH_CPU` 示例按千分之一摄氏度换算。内存用 `rtos.meminfo()` 等可用接口。复位原因和分区容量须核实当前构建支持情况。 |
| 网关运行 | SMS 通道状态、收件待传条数与字节、溢出与写入失败数、当前发送阶段、最后一次成功同步时间、分类错误码；WSS/回退模式、重连次数、请求往返耗时 | 来自板端队列、网络和短信模块。计数注明「本次启动」或「持久累计」。上行/下行流量（字节）注明统计区间和来源，应用负载估算与运营商计费流量分别展示。 |
| 云端状态 | 在线状态、最后联系时间、最近有效快照时间、待发积压、收发及回调统计、期望/已应用配置版本 | 最后联系用 Worker 接收有效实时心跳或当前设备请求的服务器时间；业务量按 D1 唯一任务/消息统计，接收历史补报不把旧采样时间当作当前状态。 |

协议约定见 §9.1。字段值可以是零；读取失败、硬件不支持、未授权采集、未校时分别记录质量标记。当前读数无法获取时显示原因，详情可单列「上次有效值」及时间。同一字段超过所属信息组的两个正常上报周期未更新时显示「数据已过期」。信号与电源应使用目标卡、串口样本及实测供电对照校验；实板验证前，示例数字仅供说明。[Air780E 网络信息示例](https://docs.openluat.com/air780e/luatos/app/common/mobile/) · [Air780E ADC 示例](https://docs.openluat.com/air780e/luatos/app/driver/adc/)

#### 6.3.2 采样、传输与在线判定

以下为首次部署的建议值及后台允许范围。频率配置在 API 中统一使用秒，页面可显示分钟或小时。采样只读取内存或外设；多个字段合为一次上报。

| 类型 | 建议默认 | 可配范围 | 触发与传输 |
|---|---:|---:|---|
| 本机运行指标采样 | 30 秒 | 10～300 秒 | 在内存更新信号、供电、资源和队列，避免周期性写 Flash。 |
| WSS 在线心跳 | 120 秒 | 30～300 秒 | 只携带设备会话、配置版本和存活信息。断线后利用成功的 HTTPS 轮询更新在线时间，避免额外心跳请求。 |
| 完整运行快照 | 600 秒 | 60～3600 秒 | 首次上线、重连成功立即全量刷新；随后上报最新运行值和质量。默认每台设备每天约 144 次周期快照。 |
| 设备身份与能力清单 | 24 小时 | 1～168 小时 | 首次上线、固件或 SIM 变更时立即刷新，日常心跳省略静态字段。 |
| 变化事件 | 业务事件立即；普通状态合并 5 秒 | 普通合并窗 1～30 秒 | 短信、发送结果和配置回执立即发送；信号波动配置阈值与滞回，防止抖动连续上报。 |
| 任务补查 | 在线 600 秒；回退 60 秒 | 在线 60～3600 秒；回退 15～300 秒 | WSS 提示优先。积压且允许发送时继续串行领取，离线退避加随机抖动。 |
| 临时诊断 | 默认关闭；启用后 30 秒/次，持续 10 分钟 | 周期 15～60 秒，持续 1～30 分钟 | 指定设备临时提高采样与上报频率，明确截止时间，到期或重启恢复普通策略。 |

采样间隔不得长于对应快照间隔；临时诊断自动取更短的采样周期。默认节奏下每台每天约 720 次 WSS 心跳、144 次完整快照；调到 120 秒后会产生约 720 次完整快照。各设备周期发送加入最多 ±10% 抖动，上线事件及短信结果立即处理。云端基于**已确认生效**的心跳或回退轮询间隔，连续三个周期加 15 秒宽限未联系时标离线；阈值按最近使用的通道计算。离线告警可另外配置延迟（默认再等 2 分钟），恢复只发一次通知。断线期间保留最新运行快照、身份变更和需可靠补传的业务事件，恢复时先上报当前状态，再补历史。

### 6.4 短信接收

LuatOS `sms` 库提供：

```lua
sms.setNewSmsCb(function(num, txt, metas)
    -- num: 发送号码
    -- txt: 短信正文（长短信自动合并）
    -- metas: 时间、长短信编号等元数据
end)
```

处理流程：

1. 启动时先注册收件回调，数据联网和对时在独立任务中进行。
2. 每次独立回调分配一个 `message_id`（例如 128 位随机数的 32 位十六进制表示）。同一号码、时间和正文可以对应两条真实短信。
3. 将 ID、号码、完整正文与可用时间元数据作为一条记录持久化，检查写入结果；未取得可信时间时允许接收时间为空。
4. 重启和补传都从该记录读取原 ID。Worker 以 `(device_id, external_id)` 唯一入库，其中 `external_id = message_id`；同 ID 同内容返回成功，同 ID 内容冲突报错并保留现场记录。
5. 尝试立即上报；成功标记 `uploaded`；失败保留。
6. 按固件/库的存储策略处理模组侧短信，确保本地持久化后再释放存储；如果库不暴露删除接口，就依赖其自动管理，并监控存储占用。
7. 空间不足时执行 §6.6 的处理规则，保留尚未收到云端确认的记录。

注意：

- 电信卡不支持短信，必须用移动/联通卡。
- 实名制卡才能发短信；物联网卡可能只能收平台短信。
- 中文短信由库处理编码；仍建议先跑通英文和中文各一条。
- 长短信自动合并；如果库版本不支持，需要按 `metas` 自行拼接。

### 6.5 短信发送

```lua
local ok = sms.send(phone, text, true)
```

发送流程：

1. `POST /api/tasks/claim` 领取一条任务，保存云端分配的 `task_id`、`lease_id` 和租约截止时间。
2. 单个发送任务串行校验号码、正文和频率，确认本地发送日志有可用空间。
3. 调用 `POST /api/tasks/:id/begin` 确认发送许可。收到本次租约的有效确认后，先持久化“即将调用”标记并检查写入成功，再调用一次 `sms.send()`。
4. 立即持久化调用结果，再向 `POST /api/tasks/:id/result` 回报。回报超时沿用原租约重传同一结果。
5. 可以确认未提交的调用失败记为 `failed`。已进入调用窗口但无法判断提交结果时记为 `unknown`，停止自动发送。重启处理见 §10.4。

注意：

- `sms.send()` 返回 `true` 记作 `sent`（模组已提交）。V1124 增加了短信回执功能，取得与本次发送可关联的成功回执后再记为 `delivered`。回执缺失时保留 `sent`，多段短信须覆盖全部分段才标记送达。
- **正文边界待实测。** 合宙 Air780E 教程的 V1112 示例写明最长 160 字节。用选定固件和目标 SIM 分别测试英文、中文、混合文本及跨段正文，在边界前、边界值、边界后各测一次。记录输入 UTF-8 字节数、实际分段及手机实收全文。
- 将通过的字符范围和各类正文的保守字节上限同时配置在 Worker 和板端。Worker 在入队前按 UTF-8 字节数和已验证字符范围检查正文。尚未验证的跨段或字符类型返回 `400`；尚未配置任何可用范围时返回 `503`。

### 6.6 本地队列

使用 `fskv` 保存待上传短信与当前发送日志。键示例为：

```text
in_<message_id>       -> 一次收件的完整记录，直至云端确认
out_active            -> 当前 task_id、lease_id、调用标记和待回报结果
status:last           -> 最近状态、写入失败和溢出计数
```

容量建议：

- `fskv` 单键最长 63 字节，单值最长 4096 字节。按序列化后的实际字节计量，并在目标分区上用短短信、中文和长短信测到容量边界。
- 从实测可写容量中预留发送日志、告警计数及更新所需空间，余量才用于收件。记录队列占用字节、写入失败数、溢出数和最后错误。
- 满载时先回收云端已确认的记录。仍然写不下或单值超限时，保留原有待传记录，记下本次写入失败并在恢复联网后告警。只对成功落盘的短信承诺补传。

### 6.7 网络与重连

- 启动后等待 4G 注册成功，再启动上报任务。
- 使用 `sys` 定时任务，不要在回调里做长时间阻塞。
- 失败退避：5s → 30s → 2min → 5min，最大 10min。
- 每次成功请求后重置退避。
- 监听网络状态变化，断网时暂停上报，恢复后补传。

### 6.8 看门狗

- 启用 `wdt`，主循环定期喂狗。
- 关键任务卡死时触发重启。
- 重启后从 `fskv` 恢复未完成任务。

### 6.9 现场诊断

USB 串口输出固件版本、注册状态和最近一次云端连接错误。设备固件不启动 `httpsrv`，现场无需连接 RNDIS 网页。

---

## 7. Cloudflare Worker 设计

### 7.1 组件

- **Worker**：API、鉴权、路由、限流。
- **D1**：短信、状态、任务、审计日志。
- **KV（可选）**：低频、可缓存的非敏感配置。
- **可选 Queues**：高吞吐时异步处理；首版可不接。
- **Durable Objects**：管理 WSS 连接；**R2**：保存长期归档与 FOTA 发布包。绑定见 §7.7。

### 7.2 接口列表

**只开放一个自用 API：`POST /api/v1/sms`（发送短信）。** 不对外注册、不对外售卖；其余接口都是设备内部/管理接口。

| 类型 | 方法 | 路径 | 用途 | 鉴权 |
|---|---|---|---|---|
| **自用** | **POST** | **`/api/v1/sms`** | **唯一 API：发送短信（自由正文）** | **Bearer Token** |
| 设备 | POST | `/ingest` | 板子上报状态/短信 | 设备 Token（可选 HMAC） |
| 设备 | GET / POST | `/device/config`、`/device/config/ack` | 拉取本机有效配置、确认应用结果 | 本机凭证 |
| 管理 | GET / PUT | `/admin/settings/:scope/:id` | 读取或发布全局、分组、设备设置 | 按范围授权的管理员 |
| 管理 | POST | `/admin/devices/:id/collect` | 请求目标设备生成一份新快照，返回请求 ID | 对该设备有管理权限 |
| 设备 | POST | `/api/tasks/claim` | 单次领取一条并取得租约 | 设备 Token（可选 HMAC） |
| 设备 | POST | `/api/tasks/:id/begin` | 按本次租约确认发送许可 | 设备 Token（可选 HMAC） |
| 设备 | POST | `/api/tasks/:id/result` | 板子回报发送结果 | 设备 Token（可选 HMAC） |
| 内部 | GET | `/api/status` | 查询最新状态 | 管理身份与设备分组权限 |
| 内部 | GET | `/api/sms` | 短信列表（分页） | 管理身份与设备分组权限 |
| 内部 | GET | `/health` | 健康检查 | 无/内部 |
| 内部 | GET | `/` | 云端管理后台 | 管理身份 |
| 设备 | GET（Upgrade） | `/device/ws` | WSS 建连，Worker 验证凭证后按设备路由到 DO | 本机设备凭证 |

设备侧领取、发送许可、结果回报及自用发送 API 见上表；业务方通过 §9.7 接收结果。收件和状态上报继续使用 `/ingest`。

### 7.3 设备鉴权（HMAC 可选）

每台设备使用独立 `X-Device-Token`，Worker 根据凭证取得设备身份，再核对请求所属设备。下列 HMAC 协议供需要额外签名的设备启用。

请求头：

```text
X-Device-Id: air780e-001
X-Timestamp: 1765000000
X-Nonce: 8f3c2a...
X-Signature: <hex hmac_sha256>
```

签名串：

```text
method + "\n" +
path + "\n" +
timestamp + "\n" +
nonce + "\n" +
sha256(body)
```

签名：

```text
signature = HMAC-SHA256(device_secret, canonical_string)
```

> 普通设备令牌只在配置设备时展示一次，D1 存其摘要。若启用 HMAC，服务端另行保存可用于验签的独立密钥，以 Worker Secret 保护加密材料。
>
> Worker 计算 `sha256(body)` 时必须使用**原始请求体字节**，不要先 `JSON.parse` 再 `JSON.stringify`，否则签名会对不上。

板端：

```lua
local body = json.encode(payload)
local canonical = method .. "\n" .. path .. "\n" .. ts .. "\n" .. nonce .. "\n" .. crypto.sha256(body)
local sig = crypto.hmac_sha256(canonical, DEVICE_SECRET)
```

Worker 校验：

1. `X-Device-Id` 存在且设备启用。
2. 时间戳与服务器时间差 ≤ 300 秒。
3. 用该设备密钥校验 HMAC 签名。
4. 验签通过后用 D1 唯一键 `(device_id, nonce)` 原子登记，重复值拒绝，600 秒后可清理。
5. 失败返回 401，不泄露具体原因。

### 7.4 自用 API 鉴权

只做最简单的 Token 鉴权：

- 请求头：`Authorization: Bearer <SMS_API_TOKEN>`
- 自用业务身份通过 `group_grants` 授权到相应设备组；新旧业务 Token 在手动切换期间具有相同授权。
- Token 存在 Worker Secret，不写进代码仓库
- 生成方式示例：`openssl rand -hex 32`，然后 `wrangler secret put SMS_API_TOKEN`
- 可选：Cloudflare WAF 只允许自己的出口 IP
- 不需要 OAuth、不需要请求签名、不需要多租户

**手动轮换业务 Token**。管理员在密码管理器生成并保管新值，写入 Worker Secret `SMS_API_TOKEN_NEXT`，与当前值同时生效。更新调用方并验证新值后，将新值设为 `SMS_API_TOKEN`、移除过渡值，验证旧值返回 `401`。轮换前后映射到同一业务身份，重试沿用原幂等键。

管理后台验证 Cloudflare Access 身份和设备分组权限，见 §17。

### 7.5 限流与防误发（可选，最小化）

自用不需要风控系统，只保留防止误操作/死循环的最低限制：

- 发送短信：默认每分钟最多 5 条（可配置）
- 单条正文按 §6.5 已验证的字符范围与字节上限检查。
- 可选：只允许发送到自己的号码/白名单
- 业务调用方为每次独立发送提供 `idempotency_key`，网络重试复用原值。

不做：计费、客户配额、内容审核、黑名单运营、法务流程。

### 7.6 定时任务

Worker Cron Triggers 负责扫描待回调事件、到期重试和归档作业。

- 每分钟处理超时任务：只将租约到期的 `leased` 退回 `pending` 并清除旧租约。已获发送许可的 `sending` 超时转为 `unknown` 并保留 `lease_id`，供迟到结果核对。关闭 Cron 时在领取前执行相同条件更新。可选 HMAC 的 nonce 按原有效期清理。
- 扫描待投递回调与失败重试，规则见 §9.7。按日聚合设备统计，明细按 §8.3 保存。

### 7.7 Worker 配置

```text
# Secret
SMS_API_TOKEN       你调用 /api/v1/sms 用的 Token
SMS_API_TOKEN_NEXT  手动轮换期间的下一把业务令牌
CALLBACK_SECRET     业务系统回调验签密钥，独立于发送和设备凭证

# 环境变量
DEFAULT_CALLBACK_URL=https://your-app.example.com/sms/callback
```

绑定：

- D1：`DB`
- KV：`KV`（短期缓存，可选）；Durable Object：`DEVICE_SESSIONS`；私有 R2：`ARCHIVE`。
- `CALLBACK_TIMEOUT_MS` 建议初值 5000；允许的回调地址在后台按业务身份配置。

### 7.8 管理后台 UI 约束

- **页面布局**。桌面端采用左侧菜单、右侧内容的双栏布局。左栏建议宽 200～220 px，当前菜单高亮；右栏随窗口宽度伸展，页首左侧放标题，右侧放刷新等页面操作。
- **菜单与内容**。默认打开「设备概览」，显示在线状态、最近上报时间和待发送任务数。「收件箱」查看来信，「发送记录」查看发送任务、处理状态及失败原因。
- **多设备视图**。内容区顶部可按授权分组和设备筛选，「发送记录」分别显示短信处理状态及回调投递状态。管理员可进入设备管理、通知渠道、监控、升级和归档清除；普通用户仅显示授权入口。
- **列表展示**。记录按时间倒序排列，默认每页 20 条。列表显示时间、对方号码、正文摘要和状态，点击「详情」查看可换行的完整正文。发送状态沿用 §8.2 的含义，以中文区分「模组已提交」「已送达」「结果未知」。
- **视觉与反馈**。使用浅灰背景、白色内容区和统一主色。刷新时显示加载状态，无记录时提示「暂无记录」，读取失败时保留已显示的数据并提供重试。状态标签同时显示文字和颜色。
- **窄屏适配**。手机端顶部提供菜单按钮，点开后显示抽屉菜单，选择后收起。小屏优先保留号码、时间和状态，其他字段可在详情查看，避免整页横向滚动。

#### 7.8.1 大屏、4K 与设备详情

布局按浏览器的 **CSS 可用宽度**切换。4K 屏在 Windows 150% 和 200% 缩放下，全屏可用宽度通常约为 2560 和 1920 CSS px，实施时以实际内容区为准。

| 浏览器宽度（CSS px） | 设备概览与详情 | 列表与表单 |
|---|---|---|
| 小于 768 | 菜单抽屉、单列卡片，设备详情单独打开 | 列表优先状态/号码/时间，设置表单单列。 |
| 768～1439 | 左栏可收起，指标 2～3 列，图表依次排列 | 宽表在表格容器内滚动；筛选项可折行。 |
| 1440～1919 | 常驻左栏，概览指标 4 列；趋势与队列可并排 | 主要字段优先，详情按分区展开。 |
| 1920～2559 | 4～6 个指标横排；设备列表与选中设备的摘要并排 | 详情侧栏建议 360～480 px，空间不足时用抽屉；设置内容按功能分组。 |
| 2560 及以上（含原生 4K） | 在 12 栅格内容区内并排展示设备列表、信号/队列趋势、最近事件，详情面板按需展开 | 表格使用主要剩余宽度。阅读正文建议 60～85 个字符行宽，表单组建议 560～760 px；高分辨率优先展示更多有效字段，字号与按钮大小沿用桌面标准。 |

「设备管理」列表默认显示别名/ID、分组、在线状态、SIM 就绪状态、主要信号值、待传队列、最近联系、采样时间；详情依次展示「身份与版本」「SIM 与网络」「供电与资源」「短信与队列」「配置与最近错误」。表头和导航保持可定位。切换设备时同步更新所有区域，查询失败时标注上一次成功数据的所属设备与时间。打开概览只读云端快照；管理员点击「立即采集」才请求目标设备，每设备同时只允许一个待处理请求，面板反馈完成、超时或离线。

### 7.9 系统配置页面

左侧增加独立菜单「系统配置」。页首选择作用范围，正文按下表分组。每项显示说明、单位、出厂默认、继承来源、当前生效值和允许范围；保存前列出差异、影响设备数及生效方式。

| 配置组 | 后台可配置内容 |
|---|---|
| 设备与采集 | §6.3 各周期、启用的可选字段组、信号变化阈值/滞回、临时诊断、事件合并窗、告警延迟。显示预计每台每日快照/心跳数与全组选中设备的预计增量。 |
| 通信与任务 | WSS 开关、在线补查、回退轮询、HTTP 超时、重连退避上下限及抖动、发送租约。调整租约仅作用于新领取任务；禁用实时通道后保留 HTTPS 配置拉取与回退。 |
| 短信与队列 | 每设备分钟/日限额、任务积压阈值、已验证的正文类型与字节上限、联系人/白名单策略、队列告警水位、存储预留。上限受当前固件实测能力和分区容量约束。 |
| 回调与通知 | 默认/允许的 HTTPS 回调目标、超时、重试间隔/次数；四类通知渠道的启停、订阅事件、接收目标、静默时段、测试投递。队列中的任务沿用入队时的回调地址。 |
| 监控与界面 | 弱信号、低电压、积压及失败告警阈值/恢复条件，监控统计窗口、展示时区、页面刷新和默认分页。浏览器刷新只访问云端。 |
| 归档与升级 | R2 归档触发水位、批量大小与执行时窗；FOTA 发布组、灰度比例、升级时窗、健康检查和暂停条件。历史数据长期保留，删除走 §8.3 的手动清除流程。 |
| 身份与运维 | 默认设备组、角色授权、敏感字段查看/采集开关、日志级别与脱敏策略。令牌与渠道密钥仅显示配置状态、轮换时间和更新入口；Worker Secrets、Access 信任配置与 D1/R2 绑定属于部署配置，界面显示检查结果和维护指引。 |

**继承与权限。** 配置定义逐项声明类型、单位、默认值、上下限、适用固件与允许作用范围。允许继承的项目按「出厂默认 → 全局 → 分组 → 单设备」合并，支持删除本级覆盖后恢复继承。全局策略由部署时指定的系统管理员身份管理，组管理员仅管理授权组及设备。设备迁组后重新合并并生成有效配置。密钥、权限边界、永久保留策略与硬件能力保护不能由下级覆盖放宽。普通业务配置写入 D1，SQLite/设备日志与历史版本均不保存密钥明文。

**发布与生效。** Worker 对表单和合并后的值做服务端校验（如退避下限 ≤ 上限、队列预留不挤占发送日志），用编辑时版本防止并发覆盖；冲突返回 `409`。发布生成不可变版本并记录操作者、范围、脱敏差异及时间。服务端参数按所属组件生效；板端参数按设备生成单调递增的有效版本并下发。页面分别显示「期望版本、已应用版本、最后确认、失败原因」，支持撤销覆盖、重试和回滚。回滚生成新版本，历史保留。

**设备同步。** 发布后 WSS 只发送 `config.changed` 提示，设备从 `GET /device/config` 读取鉴权后的本机有效配置和版本；启动、重连及兜底轮询同时比对版本。Worker 可用 ETag/304 省流。设备先校验能力和范围，持久化并切换成功后向 `POST /device/config/ack` 提交版本、结果和错误码；重复回执幂等，迟到回执不得回退应用版本。失败沿用上一可用配置，离线显示「待同步」。设备回执前，后台不把已发布值当作实机参数。

例如将某设备完整快照调为 120 秒，仅保存该设备的覆盖项 `{"report_interval_s":120}`。对设备返回包含所有适用参数的有效配置和 `revision`；设备确认示例为 `{"revision":13,"result":"applied"}`。固件拒绝时回报 `{"revision":13,"result":"rejected","error":"unsupported_value","applied_revision":12}`。云端保留失败原因，待修正后再发新版本。

---

## 8. 数据模型（D1）

### 8.1 表结构

```sql
-- 设备
CREATE TABLE IF NOT EXISTS device_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);
INSERT OR IGNORE INTO device_groups (id, name) VALUES ('default', '默认分组');

CREATE TABLE IF NOT EXISTS group_grants (
  principal TEXT NOT NULL,
  group_id TEXT NOT NULL REFERENCES device_groups(id),
  role TEXT NOT NULL CHECK (role IN ('viewer','operator','admin')),
  PRIMARY KEY (principal, group_id)
);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  group_id TEXT NOT NULL DEFAULT 'default' REFERENCES device_groups(id),
  active INTEGER NOT NULL DEFAULT 1,
  last_seen INTEGER,
  inventory_json TEXT,              -- 身份与能力清单（脱敏）
  latest_status_json TEXT,           -- 当前快照及逐字段质量与时间
  last_snapshot_received_at INTEGER, -- Worker 收到当前会话有效快照的时刻
  current_boot_id TEXT,
  created_at INTEGER NOT NULL
);

-- 状态采样
CREATE TABLE status_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  ts INTEGER NOT NULL,              -- 查询时间轴：可信采样时间，未校时用 received_at 并标记
  report_id TEXT,
  boot_id TEXT,
  seq INTEGER,
  sampled_at INTEGER,
  received_at INTEGER,
  quality_json TEXT,
  csq INTEGER,
  rssi_dbm INTEGER,
  cereg INTEGER,
  operator TEXT,
  ip TEXT,
  voltage_mv INTEGER,
  uptime_s INTEGER,
  queue_depth INTEGER,
  raw_json TEXT,
  FOREIGN KEY (device_id) REFERENCES devices(id)
);
CREATE INDEX idx_status_device_ts ON status_samples(device_id, ts DESC);

-- 短信
CREATE TABLE sms_messages (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  sender TEXT,
  recipient TEXT,
  content TEXT NOT NULL,
  encoding TEXT DEFAULT 'text',
  parts INTEGER DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'received',
  external_id TEXT CHECK (direction <> 'in' OR external_id IS NOT NULL),
  created_at INTEGER NOT NULL,
  raw_json TEXT,
  FOREIGN KEY (device_id) REFERENCES devices(id)
);
CREATE INDEX idx_sms_device_created ON sms_messages(device_id, created_at DESC);
CREATE UNIQUE INDEX idx_sms_external ON sms_messages(device_id, external_id);

-- 发送任务
CREATE TABLE sms_tasks (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  recipient TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','leased','sending','sent','delivered','unknown','failed','canceled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  idempotency_key TEXT NOT NULL,
  callback_url TEXT NOT NULL,
  lease_id TEXT,
  lease_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (device_id) REFERENCES devices(id)
);
CREATE INDEX idx_tasks_device_status ON sms_tasks(device_id, status, created_at);
CREATE UNIQUE INDEX idx_tasks_idem ON sms_tasks(idempotency_key);

-- 审计日志
CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT,
  actor TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX idx_audit_ts ON audit_logs(ts DESC);

-- 凭证与可选签名防重放
CREATE TABLE IF NOT EXISTS device_credentials (
  token_hash TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS request_nonces (
  device_id TEXT NOT NULL REFERENCES devices(id),
  nonce TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, nonce)
);

-- 发送状态变化和回调事件在同一事务提交
CREATE TABLE IF NOT EXISTS callback_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL REFERENCES sms_tasks(id),
  sms_status TEXT NOT NULL CHECK (sms_status IN ('sent','delivered','failed','unknown','canceled')),
  event_ts INTEGER NOT NULL,
  payload TEXT NOT NULL,
  delivery_state TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_state IN ('pending','in_flight','delivered','exhausted')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  last_http_status INTEGER,
  last_error TEXT,
  UNIQUE (task_id, sms_status)
);
CREATE INDEX IF NOT EXISTS idx_callback_due
  ON callback_events(delivery_state, next_attempt_at);

-- 热记录迁移到 R2 后，按设备与时间读取归档
CREATE TABLE IF NOT EXISTS archive_index (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  kind TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  from_ts INTEGER NOT NULL,
  to_ts INTEGER NOT NULL,
  row_count INTEGER NOT NULL,
  sha256 TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_archive_device_time
  ON archive_index(device_id, kind, from_ts, to_ts);

CREATE UNIQUE INDEX IF NOT EXISTS idx_status_report ON status_samples(device_id, report_id);

-- 配置修订只存本作用域的非敏感覆盖；每次发布/回滚留一版
CREATE TABLE IF NOT EXISTS settings_revisions (
  scope TEXT NOT NULL CHECK (scope IN ('global','group','device')),
  scope_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  overrides_json TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (scope, scope_id, revision)
);
CREATE TABLE IF NOT EXISTS device_config_state (
  device_id TEXT PRIMARY KEY REFERENCES devices(id),
  desired_revision INTEGER NOT NULL DEFAULT 0,
  effective_json TEXT NOT NULL DEFAULT '{}',
  applied_revision INTEGER NOT NULL DEFAULT 0,
  last_ack_at INTEGER,
  last_error TEXT,
  CHECK (applied_revision BETWEEN 0 AND desired_revision)
);
```

### 8.2 状态码约定

| 状态 | 含义 |
|---|---|
| `pending` | 待板子拉取 |
| `leased` | 板子已领取，尚未获发送许可，租约到期可重新派发 |
| `sending` | 云端已授予发送许可，模组提交结果待确认 |
| `sent` | 模组已提交，尚无可关联的成功送达回执 |
| `delivered` | 已取得与该任务对应的成功送达回执 |
| `unknown` | 可能已提交。保留本次租约以核对迟到结果，禁止自动重发 |
| `failed` | 有确切依据表明提交失败，记录原因 |
| `canceled` | 发送许可发放前取消，失效租约无法启动发送 |

### 8.3 数据保留与手动清除

- 短信收发记录、发送任务历史、回调投递、状态采样以及设备/操作日志均在 Cloudflare 永久保留，直至管理员手动清除。D1 负责在线查询与索引，R2 用于较大的正文、关联文件和历史明细。业务归档前缀不配置按时间删除的生命周期规则。
- 归档迁移先写 R2，再回读核对记录数和 SHA-256，最后提交 D1 索引并释放已归档的热副本。索引保留设备、时间、记录 ID 和对象键，后台按原权限读取历史。D1 接近容量阈值时先告警、分批归档或分库。临时租约和防重放 nonce 独立过期。
- 管理员选择设备/分组、类型及时间范围，预览条数与归档对象后再次确认。清除作业按批执行并显示进度；同步清理 D1 正文、任务/回调副本和 R2 对象，归档包混有其他记录时先重写保留部分。未完成的任务或回调暂缓清除。
- 记录清除范围、条数、操作者与结果，不复制已清除的正文。保留最小去重标记，避免设备离线补传恢复已清除内容；备份恢复前重放清除记录，自管导出副本纳入清除清单，Cloudflare 平台恢复窗口单独管理。

---

## 9. 接口协议

### 9.1 上报状态/短信：`POST /ingest`

> 设备凭证绑定到本机 ID。`type` 支持 `inventory`（身份/能力）、`status`（运行快照）、`status_event`（变化）及 `sms_in`（短信）。轻量心跳走 WSS，断网恢复后用 HTTPS 补传。

运行快照请求示例（节选；身份和各可选组按 §6.3.1 采集）：

```json
{
  "device_id": "air780e-001",
  "type": "status",
  "report_id": "boot42-0073",
  "boot_id": "boot42",
  "seq": 73,
  "schema_version": 2,
  "ts": 1765000000,
  "clock_synced": true,
  "replay": false,
  "applied_config_revision": 12,
  "quality": {"cpu_temp_c":"read_error"},
  "data": {
    "csq": 20,
    "rssi_dbm": -73,
    "cereg": 1,
    "operator": "CHINA MOBILE",
    "ip": "10.1.2.3",
    "voltage_mv": 4050,
    "cpu_temp_c": null,
    "rsrp_dbm": -96,
    "uptime_s": 12345,
    "queue_depth": 0
  }
}
```

每次启动生成唯一 `boot_id`，采集时分配本次启动单调递增的 `seq` 并固定 `report_id`；重传沿用原 ID。时间戳 `ts` 表示设备采样 Unix 秒，以 UTC 存储；时钟未同步则为 null，Worker 总是另记可信 `received_at`。扩展字段进入去敏后的 `raw_json`，常用字段建列。按报告类型合并：事件仅更新出现的字段，显式 null 搭配质量原因；未出现的字段保留原采样时间。重复报告只写一次。新启动通过鉴权的当前会话与首次快照登记；旧启动、较小序号或标记 `replay=true` 的历史包只补历史，不覆盖当前值。同版本的旧固件缺少报告标识时标为「旧协议」，缺失指标不补零。

`inventory` 使用相同信封，`data` 包含模组/板卡型号、固件和脚本版本、脱敏后的 SIM 标识及当前构建支持的字段列表。服务器把设备清单与运行快照分开维护；定时快照不重复携带静态标识。

短信事件：

```json
{
  "device_id": "air780e-001",
  "type": "sms_in",
  "ts": 1765000000,
  "data": {
    "message_id": "9f74d3c8b10246a5a0d7ec1d94502e3f",
    "sender": "+8613800000000",
    "content": "测试短信",
    "encoding": "ucs2",
    "parts": 1,
    "received_at": 1765000000
  }
}
```

对 `sms_in`，Worker 在 D1 提交成功后应答。同一 ID 的相同事件重复上传时同样返回成功，板端收到确认后才回收该记录。

响应：

```json
{"ok": true, "server_ts": 1765000001}
```

### 9.2 查询状态：`GET /api/status?device_id=air780e-001`

响应：

```json
{
  "device_id": "air780e-001",
  "online": true,
  "last_seen": 1765000001,
  "sampled_at": 1765000000,
  "received_at": 1765000001,
  "stale": false,
  "inventory": {"model":"Air780E","firmware":"V1124","sim_state":"ready","iccid_last4":"1234"},
  "config": {"desired_revision":12,"applied_revision":12},
  "quality": {"cpu_temp_c":"read_error"},
  "status": {
    "csq": 20,
    "rssi_dbm": -73,
    "cereg": 1,
    "operator": "CHINA MOBILE",
    "ip": "10.1.2.3",
    "voltage_mv": 4050,
    "cpu_temp_c": null,
    "uptime_s": 12345,
    "queue_depth": 0
  },
  "sms": {
    "received_today": 12,
    "sent_today": 8,
    "pending_tasks": 0
  }
}
```

### 9.3 短信列表：`GET /api/sms?device_id=...&limit=20&cursor=...`

响应：

```json
{
  "items": [
    {
      "id": "sms_001",
      "direction": "in",
      "sender": "+8613800000000",
      "content": "测试短信",
      "status": "received",
      "created_at": 1765000000
    }
  ],
  "next_cursor": null
}
```

### 9.4 自用短信发送 API（唯一 API）：`POST /api/v1/sms`

这是唯一开放的自用 API。**不对外注册、不做模板、不做短信签名、不做计费/风控/法务**；直接收自由正文。

**端点**

```text
POST https://airsms.pubapp.dev/api/v1/sms
Authorization: Bearer <SMS_API_TOKEN>
Content-Type: application/json
```

**请求**

```json
{
  "device_id": "air780e-001",
  "to": "+8613800000000",
  "content": "服务器 CPU 温度过高，请检查。",
  "idempotency_key": "alert-20261205-001",
  "callback_url": "https://your-app.example.com/sms/callback"
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `device_id` | 条件必填 | 可发送设备仅一台时可省略，多台时必须指定。服务端核验权限与启用状态 |
| `to` | 是 | 接收号码，建议 E.164（如 `+8613800000000`） |
| `content` | 是 | 自由正文，字符范围与 UTF-8 字节上限见 §6.5 |
| `idempotency_key` | 是 | 一次业务发送一个键。重试复用原键，重复请求返回原 `task_id` |
| `callback_url` | 否 | 从该业务身份已登记的 HTTPS 地址中选择；省略时使用默认地址，每次发送均需有效回调目标 |

> 入队时固定目标设备与回调地址。无权限返回 `403`；目标不明确或地址未登记返回 `400`；未配置默认地址且请求未指定时返回 `400`。设备离线恢复后仅领取自己的任务。

**响应 `202 Accepted`**

```json
{
  "task_id": "task_001",
  "device_id": "air780e-001",
  "status": "queued",
  "accepted_at": 1765000000
}
```

| 状态码 | 含义 |
|---|---|
| `202` | 已入队，不代表已发送 |
| `400` | 参数错误（含缺少幂等键、正文为空、超出已验证的范围） |
| `403` | 业务身份无权使用目标设备 |
| `409` | 同一幂等键对应不同的设备、号码、正文或显式回调目标 |
| `401` | Token 错误 |
| `429` | 触发可选限流 |
| `503` | 队列满、板子长时间离线或尚未配置经验证的发送范围 |

**说明**

- `202` 表示任务已写入 D1。在线设备收到提示后立即领取；断线设备按 §2.3 轮询。
  同一自用业务身份内幂等键唯一。重试先查已有任务，以原设备和回调快照核对；省略字段沿用首次解析值，显式改变目标返回 `409`。Token 轮换或默认回调变更均不会创建第二个任务。
- 不做同步发送；接口不会等短信发完再返回。
- 业务系统通过 §9.7 的已签名回调获取结果，后台可查看投递尝试、最近错误及人工补投。
- 没有模板/签名限制，正文原样交给模组；运营商侧仍可能做内容过滤，这是外部限制。
- 记录入队到领取的实际延迟，以评估实时通道和弱网回退表现。

### 9.5 拉取任务：`POST /api/tasks/claim`

按设备凭证确定 `device_id`，单次用带状态条件的 D1 更新领取一条 `pending` 任务，同时写入新 `lease_id`、`lease_until`（5 分钟）并置为 `leased`。从该次更新返回领取结果；无任务返回 `{"tasks":[]}`。

设备提交 `POST /api/tasks/:id/begin`，正文为 `{"lease_id":"lease_A"}`。Worker 仅在设备、任务、租约匹配且租约未到期时，将 `leased` 原子更新为 `sending`，返回 `200`。旧租约、已取消或已超时返回 `409`。同一许可请求在有效期内可重复确认；设备仅在当前执行中、本地尚无调用标记时使用该确认。未取得明确许可就停止执行。

响应：

```json
{
  "tasks": [
    {
      "id": "task_001",
      "lease_id": "lease_A",
      "lease_until": 1765000300,
      "recipient": "+8613900000000",
      "content": "hello from cloud",
      "created_at": 1765000000
    }
  ]
}
```

### 9.6 回报结果：`POST /api/tasks/task_001/result`

请求：

```json
{
  "device_id": "air780e-001",
  "lease_id": "lease_A",
  "status": "sent",
  "error": null,
  "ts": 1765000005
}
```

Worker 按设备、任务和 `lease_id` 条件更新。相同结果重复上报返回 `200`，不重复触发通知。`unknown` 可接收同一租约迟到的明确结果；`sent` 可凭匹配回执更新为 `delivered`。已确认状态不被迟到的较早事件覆盖；若原先的 `sent` 已确认而应答丢失，后续即使已进到 `delivered`，重报原 `sent` 仍幂等返回 `200`。过期的旧租约或矛盾结果返回 `409`。发送前发现确定的校验错误时，允许有效的 `leased` 直接回报 `failed`。

响应：

```json
{"ok": true}
```

### 9.7 发送结果回调（必需）

Worker 将状态变更与对应的 `callback_events` 事件在同一个 D1 事务中提交，只为实际发生的 `sent`、`delivered`、`failed`、`unknown`、`canceled` 变化生成事件。相同设备结果重复上报沿用原事件；计时器触发的未知状态、管理员取消也走同一流程。每个事件固定业务载荷，地址在任务入队时保存。

```json
{"event_id":"evt_001","sequence":42,"task_id":"task_001","device_id":"air780e-001","status":"sent","error":null,"ts":1765000005}
```

- 投递器按租约独占领取事件，以 HTTPS POST 发送，禁止自动跟随重定向。请求头 `X-Callback-Timestamp` 为本次投递时间，`X-Callback-Signature` 为使用独立回调密钥对「时间戳 + 换行符 + 原始正文字节」计算的 HMAC-SHA256 小写十六进制值。每次重试重新签名，`event_id` 和业务载荷固定。
- 接收方验签、校验时间窗（建议 5 分钟），持久化事件后响应 2xx。按 `event_id` 去重，按同一任务的 `sequence` 更新展示，可处理重复或乱序通知。
- 建议超时 5 秒，首次失败后按 1 分、5 分、30 分、2 小时、12 小时重试。超过上限进入待人工补投，后台展示次数、HTTP 状态、错误和下次时间。重试仅投递该事件，绝不重新下发短信。

---

## 10. 关键流程

### 10.1 收短信

```text
短信到达
  → sms.setNewSmsCb 回调
  → 解析号码/正文/时间
  → 分配独立 message_id，连同原文写入 fskv（pending）
  → 补传时读取同一记录、使用同一 ID
  → POST /ingest（type=sms_in）
  → 成功：标记 uploaded；按库的存储策略释放模组侧存储
  → 失败：保留队列，退避重试
```

### 10.2 发短信

```text
用户/自己的系统 POST /api/v1/sms（Bearer Token）
  → Worker 校验 Token、号码、长度
  → 按 idempotency_key 去重，写入 sms_tasks（pending）
  → 返回 202 + task_id
  → 板子收到在线提示、重连或轮询到期时 POST /api/tasks/claim
  → POST /api/tasks/:id/begin，Worker 确认本次发送许可
  → 板端写入调用标记后执行一次 sms.send()
  → 持久化结果（sent / failed / unknown）
  → POST /api/tasks/:id/result
  → Worker 原子更新状态并写入回调事件
  → 按任务固定的目标投递结果，接收方确认 2xx
  → 回报可重试；仅尚未获发送许可的过期租约可重新派发
```

### 10.3 状态上报

```text
启动/重连、状态变化或按当前已应用版本的周期到达
  → 采集 CSQ/CEREG/COPS/IP/电压/队列
  → 设备 Token / 可选 HMAC 签名
  → POST /ingest（type=status）
  → 成功：登记服务器接收时间，按会话/序号合并当前状态
  → 失败：保留最近状态，退避重试
```

### 10.4 断网/重启恢复

- 启动时扫描 `fskv`：
  - 未上传的入站短信 → 用已保存的 `message_id` 补传。
  - 只持有租约、无调用标记 → 放弃旧执行，交由云端按 §7.6 处理。
  - 有调用标记、无持久化结果 → 回报 `unknown`；已有结果 → 按原 `task_id`、`lease_id` 补报，收到确认后清除发送日志。
- 无法确认时保留原任务供人工核对。决定再发应显式创建新任务并使用新的幂等键。
- 存储满时按 §6.6 回收已确认的记录，并将溢出数上报。

### 10.5 现场访问

维护人员通过 Luatools 查看 USB 串口日志。管理操作统一从 §10.6 的云端入口完成。

### 10.6 公网访问

```text
手机/电脑 → https://sms-gw.example.workers.dev/
  → Cloudflare Access / Token
  → Worker 查询 D1
  → 返回状态/短信/任务
```

板子不参与这次请求；数据是最近一次上报的。

---

## 11. 安全设计

### 11.1 传输安全

- 设备业务接口使用 HTTPS，实时连接使用 WSS。
- 板端启动后先 NTP 对时，再做 TLS 校验。
- 不在代码/日志中输出设备 Secret。
- Worker 强制 HTTPS，HTTP 自动跳转。

### 11.2 设备鉴权（可选 HMAC）

- 每台设备单独配置令牌，禁用设备后撤销其 REST 权限并关闭该设备的实时会话。
- 如果要更稳：每台设备一个 `device_secret`，HMAC-SHA256 + 时间戳 + nonce。
- 可选签名接受 ±300 秒的请求时间窗，D1 原子登记的 nonce 保留 600 秒。
- 业务 `SMS_API_TOKEN` 由管理员按 §7.4 手动轮换；设备凭证另行独立轮换或撤销。

### 11.3 API/管理鉴权

- 自用短信 API 用 `Authorization: Bearer <SMS_API_TOKEN>`。
- 管理端验证 Access 身份与后台角色，各读写操作在 Worker 端核验分组范围。 Worker 校验 Access JWT 的签名、签发方、受众和有效期后再使用其身份；设备和业务接口使用独立机器凭证。
- 不需要 OAuth、不需要请求签名、不需要多租户。
- 不在前端暴露设备 Secret。

### 11.4 短信防误发（自用，最小化）

- 不做计费、风控、法务、内容审核系统。
- 只保留最低限度：Bearer Token、可选限流、正文长度上限、可选号码白名单、`idempotency_key` 去重。
- 运营商侧仍可能做内容过滤或限流；不要用这张卡群发/营销。
- 自用场景下，最大的风险是“死循环误发”，限流和幂等主要是防这个。

### 11.5 数据安全

- D1 不存明文 Secret。
- 日志脱敏：IMEI、ICCID、手机号、短信正文按需遮盖。
- 备份 D1 时加密。
- 设备丢失时，远程禁用 `device_id`。

---

## 12. 可靠性与运维

### 12.1 板端

- 看门狗 `wdt`。
- 4G 断线重连，指数退避。
- 本地队列持久化，重启恢复。
- 短信存储监控，满了告警。
- 关键操作日志通过 DBG UART/USB 输出，必要时上报云端。
- 电源稳定：5V/2A，建议加 UPS 或大电容。

### 12.2 云端

- Worker 健康检查 `/health`。
- D1 每日备份/导出。
- 设备离线按 §6.3.2 的心跳/回退阈值判定，单独配置通知延迟，面板同时显示最近联系与最近采样。 首次注册但从未联系的设备标记为「尚未上线」。
- 任务积压告警：`pending` 超过阈值。
- 错误率/延迟监控：Cloudflare Analytics。
- 限流和 WAF 规则。

### 12.3 固件/脚本升级

- LuatOS 支持 FOTA；首版可先手动升级，稳定后再上自动 FOTA。
- 灰度从测试机到指定设备组，确认健康后扩大范围；自动构建、签名与发布要求见 §17。
- 暂停异常批次，按验证过的版本组合执行回退；无法远程恢复时使用保留的 USB 刷机包。
- 脚本版本号写入状态上报，便于确认。

### 12.4 日志与排查

- 设备侧日志：Luatools USB 打印。
- 将业务运行、回调与管理审计事件写 D1/R2。Worker `console.log` 用于平台排障。
- 关键事件：短信收/发、任务重试、鉴权失败、离线。
- 长期保存和手动清除统一执行 §8.3，告警中默认只展示设备名、时间与脱敏摘要。

---

## 13. 流量与成本

### 13.1 流量估算

日发送量浮动，按每台设备的空闲、正常与突发三个时段采样。套餐估算按实测的连接方式计算。

| 场景 | 估算方式（30 天） |
|---|---|
| WSS 在线 | 心跳、任务提示、完整状态上报、10 分钟补查以及断线重连的实测字节相加 |
| 全月 HTTPS 断线回退 | 每 60 秒空轮询一次为 43,200 次。按附录 D 的每次新建 TLS 3～5 KB 估算，仅轮询约 130～216 MB；连接复用时另算 |
| 业务增量 | 每条收件上报、每条发件领取/确认/回报、FOTA 下载分别乘实际业务量。云端发送业务回调和渠道通知不计入板卡 SIM 流量 |

建议：

- 先用目标卡分别测量 WSS 在线和 HTTPS 回退的 24～72 小时流量，据实选套餐。
- 多台设备分别记录样本，再汇总设备侧流量与云侧存储成本，保留弱网重传余量。
- 用长连接/连接复用，避免每次新建 TLS；不要 5 秒轮询。
- 可用 `AT^DATAINFO`（AT 固件）或运营商后台核对实际流量。

### 13.2 Cloudflare 成本（仅估算）

- Workers 免费额度：小规模足够（以当前套餐为准）。
- D1/KV 免费额度有限，注意读写次数。
- 自定义域名/Worker 套餐按需选择。
- 预算按设备在线时长、重连次数、短信量、D1 读写和 R2 存储增长滚动估算。

### 13.3 短信资费（仅估算，不做计费系统）

- 短信费用由运营商/套餐决定。
- 物联网卡短信能力需单独确认。
- 发送频率高时，注意运营商限流和资费。

---

## 14. 实施计划

### 14.1 阶段划分

| 阶段 | 内容 | 预估 |
|---|---|---|
| P0 | AT 实卡双向短信与冷启动基线；刷 LuatOS 后复核 4G、自启、正文边界和回执 | 0.5~1 天 |
| P1 | Worker、D1、多设备注册、凭证与分组授权、`/ingest` | 1~2 天（原骨架估算） |
| P2 | 云端后台、4K 布局、设备详情、分级采集及系统配置发布/回执 | 原骨架 1~2 天；新增项按设备验证另估 |
| P3 | 短信接收、本地队列、转发 | 2~3 天 |
| P4 | 自用 `/api/v1/sms`、任务队列、结果回调 | 2~3 天 |
| P5 | Bearer Token、幂等、基本限流、离线恢复 | 2~3 天 |
| P6 | 72 小时长稳、修问题、文档 | 3~5 天 |
| P7 | 分组联调 WSS/DO、四个通知渠道、可选白名单、监控大盘与 R2 归档/清除 | 按集成实测排期 |
| P8 | FOTA 自动构建、单机与灰度验证、回退演练、全量发布 | 按目标固件实测排期 |

原估算为基础收发 MVP 约 2～3 周、加固约 4～6 周。新增的多设备权限、可靠回调及 P7/P8 分别估时，须在实卡、回调接收端和升级包验证后排定完整交付日期。

### 14.2 里程碑

- M1：独立供电恢复后无需按键，设备重新注册 4G，首次上报成功，此后按已确认的设备配置周期上报。
- M2：Worker 能查到状态，网页可见。
- M3：手机发短信，Worker 能收到记录。
- M4：调用 `POST /api/v1/sms`，板子发出短信。
- M5：断网 10 分钟及重启后，已落盘收件可补传；发送结果未知时无自动重发。
- M6：72 小时稳定运行，流量符合预期。
- M7：两台设备隔离、业务回调、四渠道、实时断线回退、归档清除与固件灰度按 §17 完成验收。

### 14.3 依赖

- 每台投入运行的设备配备已开通短信业务的兼容 SIM；目标卡已确认支持短信。
- 长期使用 Cloudflare 账号、Workers、D1、Durable Objects、R2 和 Access。
- 一个可用的域名/Workers 子域。
- Luatools 和 Air780E LuatOS 固件。
- 测试手机号（收发验证）。

---

## 15. 测试与验收

### 15.1 功能测试

| 项目 | 通过标准 |
|---|---|
| 4G 附着 | `cereg=1/5`，能访问 Worker |
| 状态上报 | 启动立即提交首份快照，之后按已应用周期与抖动窗口产生快照；心跳仅刷新最近联系 |
| 收短信 | 手机发送后 30 秒内出现在 `/api/sms` |
| 发短信 | 分别记录入队、领取、模组提交和手机实收时间；比较 WSS 在线即时领取与 HTTPS 回退延迟，用实收正文或匹配回执验证送达 |
| 中文短信 | UCS2 编码正确，无乱码 |
| 长短信 | 收件核对合并全文；发件按 §6.5 验证边界前、边界值、边界后，超限在入队前返回 `400` |
| 去重 | 同号、同秒、同正文的两条实收事件入库两条；重复补传其中一条后总数仍为两条 |
| 离线队列 | 断开数据链路 10 分钟并保留短信业务，恢复后核对已落盘条数与云端新增数 |
| 重启恢复 | 发出后、结果落盘前断电时标记 `unknown`；结果已落盘或云端应答丢失时只补报，核对手机实收次数 |
| 管理入口 | 手机/电脑访问云端后台；现场通过 USB 串口查看设备日志 |
| 4K 与响应式 | Windows 3840×2160 下分别用 100%、150%、200% 系统缩放；另测 2560×1440、1920×1080 与 390 CSS px 窄屏。用长设备名、长号码及长正文验证无整页横向溢出、按钮可见、键盘可达，设备切换后各区域一致 |
| 设备数据质量 | 实机对照串口核对版本、SIM、注册/信号与队列，VBAT 对照同一供电点的仪表值并记录偏差。模拟无卡、未校时、单项读取失败、旧包补传和设备重启；后台显示相应原因及时间，当前快照无倒退 |
| 配置与频率 | 两台设备分别继承与覆盖组策略，把一台完整快照从 600 秒改为 120 秒，另一台保持原周期；观察至少三个周期并核对时间与版本。覆盖离线重连、重复/晚到回执、并发编辑、拒绝越界、无权发布和回滚 |
| 临时诊断 | 选择单台设备开启限时诊断，其他设备流量不变；到期、重启均恢复普通策略 |

### 15.2 接口测试

- 无 Token → 401。
- 错误 Token → 401。
- 并发提交同键同内容返回同一个 `task_id`；同键不同正文或号码返回 `409`。
- 已领取未获许可时断电，租约到期可重新领取，旧 `lease_id` 调用 `begin` 或回报结果返回 `409`。丢失 `begin` 应答时设备不调用模组，超时进入核对流程。
- 空号码/空正文/超长正文 → 400。
- 触发可选限流 → 429。
- 回调目标返回 `500` 或超时后恢复，后台可见失败原因及重试，接收方按相同 `event_id` 去重，手机仅收到原短信。
- 设备 Token 错误返回 `401`；用 A 的凭证操作 B 的任务返回拒绝且状态不变。

### 15.3 稳定性测试

- 72 小时连续运行。
- 分别覆盖空闲、日常和突发收发；100 条/日仅作为一组压力样本。
- 断网/恢复 5 次。
- 使用独立电源断电/恢复 5 次，每次全程不按 POW，记录恢复注册和首次成功上报的时间。
- 将收件区填至不能再写，再投递一条。核对待传记录未被覆盖、溢出告警可见、发送日志仍可写，恢复后核对原记录数。
- 观察内存、队列、流量。

### 15.4 验收清单

- [ ] 板子独立运行，不接电脑
- [ ] 4G 注册正常，状态可查
- [ ] 收短信转发正常
- [ ] `POST /api/v1/sms` 发短信正常
- [ ] 已记录当前固件和 SIM 的中文、跨段发送边界及回执表现
- [ ] 断网/重启后已落盘收件完整，结果未知的任务没有自动重发
- [ ] Token/幂等/可选限流生效
- [ ] 72 小时稳定
- [ ] 流量在预算内
- [ ] 文档/恢复步骤齐全
- [ ] 两个分组通过多设备路由与权限隔离测试，业务 Token 手动轮换成功，旧值失效
- [ ] 回调超时、重试、乱序及人工补投通过；四种通知渠道各有投递记录
- [ ] WSS 中断后补领通过，可选白名单开关生效，大盘指标可与明细核对
- [ ] R2 归档可读取，管理员手动清除及中断恢复通过；灰度暂停和恢复步骤已在测试机验证

---

## 16. 风险与限制

| 风险 | 影响 | 应对 |
|---|---|---|
| 4G 私网 IP/NAT | 不能直接访问板子 | 只用 Worker 中转/板子主动出站 |
| 电信卡不支持短信 | 短信功能不可用 | 用移动/联通卡；提前确认 |
| 物联网卡无短信 | 收发失败 | 换卡/加短信包；测试 `CPIN`/短信 |
| LuatOS 内存有限 | 大 JSON/大量短信可能失败 | 分页、按字节限制队列、回收已确认记录 |
| Cloudflare 套餐限制 | 请求/存储超限 | 监控用量、升级套餐、降频 |
| TLS 证书/时间 | HTTPS 失败 | NTP 对时、正确 CA、超时重试 |
| 刷机失败 | 板子变砖/无法启动 | 备份 AT、BOOT 恢复、备用板 |
| 运营商内容过滤/封卡 | 短信发不出/卡被停 | 控制频率、不要群发、先小量测试 |
| 电源不稳 | 4G 发射时重启 | 5V/2A、UPS、去耦 |
| 天线性能 | 信号差/掉线 | 外置天线/IPEX、位置优化 |

---

## 17. 扩展能力与交付范围

以下是目标交付范围，阶段与验收对应 §14～15。USB 只承担刷机和现场诊断。七项功能纳入建设，联系人和号码白名单由管理员按需开启。

| 能力 | 实现与管理要求 | 验收证据 |
|---|---|---|
| WebSocket + Durable Objects | 设备通过 WSS 主动连接，每台设备按 ID 路由到独立 DO。任务先写 D1，推送仅提示设备按 §9.5 领取；在线状态变化发布给有分组权限的后台会话。使用支持休眠的 WebSocket 服务端，重连采用退避和抖动。 | 在线时即时唤醒；切断 WSS、丢弃提示、重启 DO 后，设备仍能补领，短信仅提交一次。分别记录在线与回退流量。 |
| 通知渠道 | 支持 Telegram Bot、企业微信群机器人、钉钉群机器人和邮件投递服务。按设备组选择订阅事件（收信、设备离线/恢复、发送失败等）与渠道，在后台测试、启停、查看投递结果。Bot Token、机器人签名密钥、邮件凭证保存在服务端。 | 四个渠道各完成一次测试投递；单渠道故障可独立退避重试，其他渠道和必需的业务回调继续运行。 |
| 多设备管理 | 管理员登记设备、分组、签发独立凭证并支持禁用/轮换。浏览者可查本组设备；操作员可发送和补投回调；管理员可配组、授权、升级、清除。Access 用户及业务身份分别映射到授权组；REST、WSS 和归档下载均在服务端校验。 | 用 A、B 两台设备和两个分组实测。A 无法领取或回报 B 的任务；越权用户无法列出、订阅或下载另一组的数据。禁用后拒绝新会话和新任务。 |
| 联系人/号码白名单（可选） | 联系人存姓名、规范化号码、所属组；添加联系人不自动加入白名单。白名单按组或设备启用，两级同时启用时取交集。Worker 在入队、授予发送许可时校验，启用后空名单拒发。 | 开关、名单内外号码及排队期间撤销权限分别测试；拒绝原因在发送记录可查。 |
| FOTA 流水线 | CI 按硬件型号和已知源版本构建脚本或差分包，记录目标版本、校验摘要和经签名的发布清单；发布包存私有 R2。按测试机→灰度组→全量发布，核对分组、源版本、签名和空间后升级，确认重连与收发健康才继续。 | 注入下载失败、包损坏和健康检查失败，验证停止扩批及保留配置/收件队列。已验证可逆的版本组合用回退包恢复；设备无法联网或缺少可逆包时按 §5 用 USB 恢复。 |
| 监控大盘 | 可按日、分组和设备筛选。WSS 使用连接与心跳超时判断在线，回退模式以最近成功轮询判断在线。当前在线率为在线启用设备数/启用设备数；收件按唯一消息数，发件按任务数；提交失败率为明确失败数/已知提交结果数，未知、已提交和确认送达分别显示。蜂窝流量用可用的设备计数校准运营商账单；仅能估算时标明来源。 | 从大盘下钻到同一时段的任务/收件记录，核对分子与分母；无样本显示「暂无数据」，无计数来源显示「未知」。 |
| R2 归档 | 按设备、数据类型和日期组织长短信、关联文件及日志，D1 保存归档清单与校验值。附件指业务另行上传/关联的文件；SMS 收发范围为文本。归档及手动清除见 §8.3。 | 从历史列表打开已归档记录；中断归档可安全重试。手动清除目标记录后核对 D1、R2 和同包保留记录。 |

渠道通知与业务回调分别记录投递状态，渠道按「事件 ID + 渠道目标」去重。通知默认使用脱敏摘要，发送结果回调按 §9.7 的机器协议交付。

**现场长期运行**沿用原计划，可按部署条件增加电池、UPS 或外壳。

---

## 18. 已确认的部署要求

| 项目 | 已确认要求 |
|---|---|
| SIM 卡 | 用户确认支持短信。具体运营商、套餐名称和单价尚未提供；用目标卡做双向实测。 |
| 每日短信量 | 不固定。频率与防误发阈值可配置，容量按实测峰值与积压估算。 |
| 业务令牌 | 存入 Worker Secret 和调用系统密钥配置，由管理员手动轮换，步骤见 §7.4。 |
| 现场页面 | 不需要 RNDIS/httpsrv 管理页，使用云端后台；USB 串口用于维护。 |
| 发送结果 | 每次发送均需回调，投递、重试及人工补投规则见 §9.7。 |
| 设备数量 | 支持多设备注册、分组、授权和指定设备发送。 |
| 数据保留 | 短信与日志在 Cloudflare 永久保留，可由授权管理员手动清除，包括归档副本。 |
| 云平台 | 长期使用 Cloudflare，Worker、D1、Durable Objects 和 R2 纳入维护与成本监控。 |
| 后台与设备运维 | 支持 4K 及缩放布局、完整设备详情、分级上报与独立系统配置页，可按全局/分组/设备设定适用参数并查看实际生效结果。 |

---

## 19. 参考资料

- 本目录 `README.md`：硬件参数、实测状态、AT 指令、排障
- 本目录 `Air780E-V1.5-硬件识别与访问开发指南.md`：更长的开发指南
- [Air780E 产品页](https://docs.openluat.com/air780e/product/)
- [Air780E LuatOS 文档](https://docs.openluat.com/air780e/luatos/)
- [Air780E LuatOS 固件下载](https://docs.openluat.com/air780e/luatos/firmware/)
- [LuatOS sms 库](https://wiki-zh.luatos.org/api/sms.html)
- [Air780E 短消息示例与正文长度说明](https://docs.openluat.com/air780e/luatos/app/common/sms/)
- [Air780E fskv 键值存储限制](https://docs.openluat.com/air780e/luatos/app/common/fskv/)
- [Air780E 模块网络信息与内存示例](https://docs.openluat.com/air780e/luatos/app/common/mobile/)
- [Air780E ADC 与特殊通道说明](https://docs.openluat.com/air780e/luatos/app/driver/adc/)
- [Air780E 官方 FOTA 示例](https://docs.openluat.com/air780e/luatos/app/base/fota/)
- [LuatOS crypto 库](https://wiki-zh.luatos.org/api/crypto.html)
- [LuatOS http 库](https://wiki-zh.luatos.org/api/http.html)
- [Cloudflare Workers 文档](https://developers.cloudflare.com/workers/)
- [Cloudflare D1 文档](https://developers.cloudflare.com/d1/)
- [Cloudflare KV 文档](https://developers.cloudflare.com/kv/)
- [Durable Objects WebSocket 连接](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [D1 数据库容量限制](https://developers.cloudflare.com/d1/platform/limits/)
- [R2 对象生命周期](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)
- [Cloudflare Access 身份验证](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)

---

## 附录 A：D1 初始化 SQL

```sql
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS device_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);
INSERT OR IGNORE INTO device_groups (id, name) VALUES ('default', '默认分组');

CREATE TABLE IF NOT EXISTS group_grants (
  principal TEXT NOT NULL,
  group_id TEXT NOT NULL REFERENCES device_groups(id),
  role TEXT NOT NULL CHECK (role IN ('viewer','operator','admin')),
  PRIMARY KEY (principal, group_id)
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  group_id TEXT NOT NULL DEFAULT 'default' REFERENCES device_groups(id),
  active INTEGER NOT NULL DEFAULT 1,
  last_seen INTEGER,
  inventory_json TEXT,              -- 身份与能力清单（脱敏）
  latest_status_json TEXT,           -- 当前快照及逐字段质量与时间
  last_snapshot_received_at INTEGER, -- Worker 收到当前会话有效快照的时刻
  current_boot_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS status_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  ts INTEGER NOT NULL,              -- 查询时间轴：可信采样时间，未校时用 received_at 并标记
  report_id TEXT,
  boot_id TEXT,
  seq INTEGER,
  sampled_at INTEGER,
  received_at INTEGER,
  quality_json TEXT,
  csq INTEGER,
  rssi_dbm INTEGER,
  cereg INTEGER,
  operator TEXT,
  ip TEXT,
  voltage_mv INTEGER,
  uptime_s INTEGER,
  queue_depth INTEGER,
  raw_json TEXT,
  FOREIGN KEY (device_id) REFERENCES devices(id)
);
CREATE INDEX IF NOT EXISTS idx_status_device_ts
  ON status_samples(device_id, ts DESC);

CREATE TABLE IF NOT EXISTS sms_messages (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  sender TEXT,
  recipient TEXT,
  content TEXT NOT NULL,
  encoding TEXT DEFAULT 'text',
  parts INTEGER DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'received',
  external_id TEXT CHECK (direction <> 'in' OR external_id IS NOT NULL),
  created_at INTEGER NOT NULL,
  raw_json TEXT,
  FOREIGN KEY (device_id) REFERENCES devices(id)
);
CREATE INDEX IF NOT EXISTS idx_sms_device_created
  ON sms_messages(device_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_external
  ON sms_messages(device_id, external_id);

CREATE TABLE IF NOT EXISTS sms_tasks (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  recipient TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','leased','sending','sent','delivered','unknown','failed','canceled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  idempotency_key TEXT NOT NULL,
  callback_url TEXT NOT NULL,
  lease_id TEXT,
  lease_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (device_id) REFERENCES devices(id)
);
CREATE INDEX IF NOT EXISTS idx_tasks_device_status
  ON sms_tasks(device_id, status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_idem
  ON sms_tasks(idempotency_key);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT,
  actor TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(ts DESC);

-- 凭证与可选签名防重放
CREATE TABLE IF NOT EXISTS device_credentials (
  token_hash TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS request_nonces (
  device_id TEXT NOT NULL REFERENCES devices(id),
  nonce TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, nonce)
);

-- 发送状态变化和回调事件在同一事务提交
CREATE TABLE IF NOT EXISTS callback_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL REFERENCES sms_tasks(id),
  sms_status TEXT NOT NULL CHECK (sms_status IN ('sent','delivered','failed','unknown','canceled')),
  event_ts INTEGER NOT NULL,
  payload TEXT NOT NULL,
  delivery_state TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_state IN ('pending','in_flight','delivered','exhausted')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  last_http_status INTEGER,
  last_error TEXT,
  UNIQUE (task_id, sms_status)
);
CREATE INDEX IF NOT EXISTS idx_callback_due
  ON callback_events(delivery_state, next_attempt_at);

-- 热记录迁移到 R2 后，按设备与时间读取归档
CREATE TABLE IF NOT EXISTS archive_index (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  kind TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  from_ts INTEGER NOT NULL,
  to_ts INTEGER NOT NULL,
  row_count INTEGER NOT NULL,
  sha256 TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_archive_device_time
  ON archive_index(device_id, kind, from_ts, to_ts);

CREATE UNIQUE INDEX IF NOT EXISTS idx_status_report ON status_samples(device_id, report_id);

-- 配置修订只存本作用域的非敏感覆盖；每次发布/回滚留一版
CREATE TABLE IF NOT EXISTS settings_revisions (
  scope TEXT NOT NULL CHECK (scope IN ('global','group','device')),
  scope_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  overrides_json TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (scope, scope_id, revision)
);
CREATE TABLE IF NOT EXISTS device_config_state (
  device_id TEXT PRIMARY KEY REFERENCES devices(id),
  desired_revision INTEGER NOT NULL DEFAULT 0,
  effective_json TEXT NOT NULL DEFAULT '{}',
  applied_revision INTEGER NOT NULL DEFAULT 0,
  last_ack_at INTEGER,
  last_error TEXT,
  CHECK (applied_revision BETWEEN 0 AND desired_revision)
);
```

---

## 附录 B：设备配置模板（Lua）

> 不要提交真实 Secret 到公开仓库。生产环境建议构建时注入，或使用单独的私有配置文件。

```lua
return {
    device_id = "air780e-001",
    api_base = "https://sms-gw.example.workers.dev",
    device_token = "REPLACE_WITH_UNIQUE_DEVICE_TOKEN",
    -- device_secret 仅在启用 HMAC 时单独注入。

    -- 首次启动的默认值；后续使用设备已验证并持久化的有效配置（接口单位为秒）
    sample_interval_s    = 30,
    heartbeat_interval_s = 120,
    report_interval_s    = 600,
    inventory_interval_s = 86400,
    online_check_s       = 600,
    fallback_poll_s      = 60,
    http_timeout_ms    = 15000,

    sms_allowlist_enabled = false,
    sms_allowlist = {
        -- "+8613800000000",
    },
    sms_max_per_minute = 5,
    sms_max_per_day = nil,  -- 日量未固定；可按每张卡的实际套餐配置保护阈值

    -- 收件字节预算按 §6.6 的实测值配置，给发送日志和告警预留空间。
    -- 同一设备一次只处理一个发送任务。

    realtime_url = "wss://sms-gw.example.workers.dev/device/ws",
}
```

---

## 附录 C：LuatOS 主流程骨架

> 伪代码，具体 API 以所用 LuatOS 固件版本为准。

```lua
PROJECT = "air780e-sms-gateway"
VERSION = "0.1.0"

sys = require("sys")
local cfg = require("config")
local realtime = require("realtime")    -- 项目封装
local settings = require("settings")    -- 从最近应用版本或出厂值初始化
local telemetry = require("telemetry")  -- 按能力采集并生成 §9.1 信封
local function report_status()
    local event = telemetry.snapshot(settings.current())
    -- 采集失败保留 null 与原因，上传失败按 §6.3.2 补传
    telemetry.enqueue(event)
end

local function poll_tasks()
    -- 先按 §10.4 恢复日志。存在待回报结果时先补报。
    -- POST /api/tasks/claim 领取一条，校验正文、存储余量和租约。
    -- POST /api/tasks/:id/begin 确认本次 lease_id 的许可。
    -- 确认成功且调用标记写入成功后，才调用一次 sms.send()。
    -- 持久化 sent / failed / unknown，再向 /result 回报。
    -- end
end

sms.setNewSmsCb(function(num, txt, metas)
    -- 为本次回调分配独立 ID，将 ID 与完整短信一起写入 fskv。
    -- 写入成功后通知上传任务；失败时计数并告警。
end)

sys.taskInit(function()
    -- 启动/重连发清单和快照；配置变更时唤醒定时器，按新周期重算并加抖动。
    telemetry.schedule(settings, report_status)
end)

sys.taskInit(function()
    -- 首次启动及重连立即查一次。realtime 为板端封装：任务提示和超时均唤醒同一串行执行器。
    while true do
        poll_tasks()
        local active = settings.current()
        realtime.waitHintOrTimeout(1000 * (realtime.connected() and active.online_check_s or active.fallback_poll_s))
    end
end)

sys.run()
```

---

## 附录 D：流量估算公式

```text
月流量 ≈ 每天次数 × (上行包 + 下行响应 + 协议开销) × 30 × (1 + 重传余量)
```

经验值：

| 方式 | 每次开销 |
|---|---|
| HTTPS 复用连接 | 0.5~1 KB |
| 每次新建 TLS | 3~5 KB |
| WebSocket | 0.1~0.3 KB/条 + 心跳 |
| HTTP 轮询 | 每次都要算，即使没任务 |

估算时分别统计在线 WSS、HTTPS 回退和业务传输的时长与次数。全月持续 60 秒回退的边界算例见 §13.1；把每台卡的实测值代入公式，再合计全部设备。

---

## 附录 E：部署检查清单

- [ ] SIM 卡支持短信、已实名、余额充足
- [ ] 天线连接可靠，信号 CSQ ≥ 15
- [ ] 已按 §5.1 实测独立电源冷启动，无人按键可恢复联网
- [ ] LuatOS 固件版本确认
- [ ] 设备 ID/Secret 已生成并写入
- [ ] Worker 域名可访问
- [ ] D1 表已创建
- [ ] 每台设备校验独立凭证；回调接收方已验签并确认测试事件
- [ ] 状态上报成功
- [ ] 收短信转发成功
- [ ] 发短信任务成功
- [ ] 断网/重启恢复成功
- [ ] 72 小时长稳通过
- [ ] 流量在预算内
- [ ] 日志/告警可用
- [ ] 恢复 AT 固件的步骤已记录
