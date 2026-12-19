# Air780E 短信网关（AirSMS）与 EVB-Air780X V1.5 使用说明

> 基于合宙 **Air780E** 4G Cat.1 核心板、LuatOS 和 Cloudflare Workers 的自用短信网关，同时保留这块 **EVB-Air780X V1.5** 的硬件参数、接线、AT 指令、刷机和排障资料。
>
> 适用实物：本目录两张照片中的黑色核心板。模组屏蔽罩印 **Air780E**，PCB 丝印 **EVB_Air780X_V1.5**。
>
> 当前状态：已刷 **LuatOS-SoC V1124**，设备脚本 `0.1.5`，中国联通 SIM 已就绪并在线；云端入口 <https://airsms.pubapp.dev>。原始 AT 固件为 `AirM2M_780E_V1021_LTE_AT`，恢复步骤见第 10.3 节。

---

## 目录

0. [项目现状与快速入口](#0-项目现状与快速入口)
1. [项目简介](#1-项目简介)
2. [硬件参数](#2-硬件参数)
3. [引脚定义](#3-引脚定义)
4. [本机实测状态](#4-本机实测状态)
5. [快速开始](#5-快速开始)
6. [AT 指令速查](#6-at-指令速查)
7. [本机状态页（Python）](#7-本机状态页python)
8. [外接 UART](#8-外接-uart)
9. [开发方式：AT / LuatOS / C](#9-开发方式at--luatos--c)
10. [刷 LuatOS 与恢复 AT](#10-刷-luatos-与恢复-at)
11. [故障排查](#11-故障排查)
12. [验收记录](#12-验收记录)
13. [文件说明](#13-文件说明)
14. [参考资料](#14-参考资料)

---

## 0. 项目现状与快速入口

> 最后更新：2026-12-06。以下状态来自生产环境和设备最近一次上报，硬件细节见后续章节。

### 0.1 当前状态

| 项目 | 现状 |
|---|---|
| 板子 | EVB-Air780X V1.5 / Air780E，已从 AT 固件刷为 LuatOS |
| 设备固件 | LuatOS-SoC V1124（EC618） |
| 设备脚本 | `device/` 0.1.5，设备 ID `air780e-001` |
| SIM / 网络 | 中国联通，SIM ready，LTE 已注册（CEREG 1），设备在线 |
| 实时通道 | 当前 `ws_mode=fallback`，使用 HTTPS 轮询；WSS 恢复后自动切回 |
| 云端 | Worker `airsms-gateway`，<https://airsms.pubapp.dev> |
| 数据 | D1 `airsms`、R2 `airsms-archive`、Durable Object `DeviceSession` |
| 已跑通 | 设备注册与遥测、收件入库、后台/API 发件（含中文）、任务领取与回报、后台登录、Cron |
| 待验证 | 送达回执 `delivered`、长短信/跨段、通知渠道、FOTA、归档定时任务、AT 回刷演练 |

后台访问方式和登录边界见 `IMPLEMENTATION.md` 第 2 节；部署资源、凭据位置和运维命令见同一文件第 1、8 节。

### 0.2 刷设备（一键脚本）

```powershell
# 可选：另开一个窗口，BOOT 下载口出现时蜂鸣提示
.\watch-air780e-port.cmd

# 全量刷机：LuatOS V1124 + device/*.lua，会覆盖当前固件
.\flash-air780e.cmd

# 只更新 Lua 脚本：保留 LuatOS 内核和 fskv 数据
.\flash-air780e.cmd -ScriptOnly

# 已知下载口时可跳过自动探测
.\flash-air780e.cmd -Port COM6
```

说明：

- 首次运行会把 `luatos-cli` 和固件下载到 `%LOCALAPPDATA%\airsms-flash`。
- 全量刷机按提示进入 BOOT 模式：按住 BOOT，短按 RST（或按住 BOOT 重新上电），看到下载口后松开。
- 刷机前确认 `device/config.lua` 存在且设备令牌有效；缺少该文件脚本会直接报错。
- 刷完约 1 分钟设备应重新上线，后台「设备概览」能看到 `air780e-001`。详细步骤见第 10 节。

### 0.3 云端开发与部署

```powershell
cd worker
npm install
npm run build:ui
npx wrangler d1 migrations apply airsms --local
npx wrangler dev --port 8787
```

生产发布：

```powershell
cd worker
npx wrangler d1 migrations apply airsms --remote
npm run deploy
```

生产密码和令牌保存在 `worker/.deploy-secrets.json`（已加入 `.gitignore`，不要提交）；Secret 列表见 `IMPLEMENTATION.md` 第 8 节。

### 0.4 发送一条短信

```bash
curl -X POST https://airsms.pubapp.dev/api/v1/sms \
  -H "Authorization: Bearer $SMS_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "device_id": "air780e-001",
    "to": "+8613800000000",
    "content": "readme test",
    "idempotency_key": "readme-20261206-001"
  }'
```

`202` 只代表任务已入队，实际发送结果通过回调送达。完整字段、回调验签和错误处理见 `IMPLEMENTATION.md` 第 4 节。

> PowerShell 中环境变量写作 `$env:SMS_API_TOKEN`，请求头写成 `"Authorization: Bearer $env:SMS_API_TOKEN"`。

---

## 1. 项目简介

这是一块合宙 **EVB-Air780X V1.5** 核心板，核心模组为 **Air780E**，基于移芯 **EC618** 平台，定位是 4G LTE Cat.1 物联网模组。

主要能力：

- 4G 全网通：移动 / 联通 / 电信
- LTE Cat.1：FDD 下行 10 Mbps、上行 5 Mbps
- **无 WiFi 通信**：不能连路由器、不能开热点；但支持 2.4 GHz WiFi 扫描（辅助定位）
- 原生 USB 2.0 High Speed，支持虚拟串口、RNDIS
- 3 路 UART、SPI、I2C、I2S、2 路 ADC、4 路 PWM、GPIO
- 支持 AT 指令开发、LuatOS（Lua）二次开发
- 支持 TCP/UDP、HTTP/HTTPS、MQTT、FTP、WebSocket、SSL/TLS、NTP、LBS、FOTA
- 不支持 VoLTE 语音通话、TTS、GPS/GNSS
- 官方**不支持 C-SDK** 开发，推荐 LuatOS；外部 MCU 可以用 C 通过 AT 指令控制

适合做：

- 4G 数据透传 / 联网终端
- 短信收发网关
- 远程采集、上报、控制
- 配合 ESP32 / STM32 做 4G 通信模块

本项目已经在硬件之上实现了一套可用的 **AirSMS 短信网关**：

| 部分 | 位置 | 职责 |
|---|---|---|
| 设备端 | `device/` | LuatOS 脚本：4G 注册、NTP、收短信、fskv 持久化、领取任务、调用 `sms.send`、状态与配置上报 |
| 云端 | `worker/` | Cloudflare Worker：设备鉴权、配置分发、任务队列、发送 API、回调、WSS、Cron、归档 |
| 数据 | D1 / R2 / DO | 设备、短信、任务、配置、审计、归档包，以及按设备路由的 WebSocket 会话 |
| 后台 | `/` | 设备概览、收件箱、发送记录、设备管理、系统配置、通知渠道、监控、归档、固件升级、审计 |

数据流大致是：

```text
手机短信 → Air780E → POST /ingest → D1 / 后台
后台或业务 API → D1 任务 → WSS hint 或 HTTPS 轮询 → 设备领取/许可 → sms.send → /result → 回调
```

目录中的两张实物照片：

| 正面 | 背面 |
|---|---|
| ![Air780E 正面：屏蔽罩、弹簧天线、按键和 USB-C](A.jpg) | ![Air780E 背面：Micro SIM 卡座、FPC 座和邮票孔](B.jpg) |
| Air780E 屏蔽罩、弹簧天线、POW/RST/BOOT 按键、USB-C | Micro SIM 卡座、24 pin FPC 座、32 个邮票孔焊盘 |

> 图片为相对路径 `A.jpg`、`B.jpg`，在 GitHub、VS Code 和其他支持相对路径的 Markdown 渲染器中可直接显示。

---

## 2. 硬件参数

### 2.1 核心模组 Air780E

| 项目 | 参数 |
|---|---|
| 平台 / CPU | 移芯 EC618，2× Cortex-M3 @ 204 MHz |
| 制式 | LTE Cat.1（non-CA），仅 4G LTE，无 2G/3G |
| 频段 | FDD：B1/B3/B5/B8；TDD：B34/B38/B39/B40/B41 |
| 下行/上行速率 | FDD：10 Mbps / 5 Mbps；TDD 随上下行配置不同（6/4 或 8/2 Mbps） |
| 射频带宽 | 1.4 ~ 20 MHz |
| 发射功率 | FDD 23 dBm ±2 dB；TDD 23 dBm +1/−3 dB（Class 3） |
| 接收灵敏度 | FDD 约 −99 dBm，TDD 约 −100 dBm（10 MHz） |
| 供电 | VBAT 3.3 ~ 4.3 V，典型 3.8 V |
| 功耗 | 在线约 4.7 mA；低功耗约 0.47 mA；PSM+ 约 3 µA（3.8 V，特定测试条件） |
| 工作温度 | 正常 −35 ~ +75 °C；极限 −40 ~ +85 °C（极限区部分射频指标不保证） |
| 尺寸 / 重量 | 17.7 × 15.8 × 2.3 mm，约 2.6 g |
| 封装 | LGA，109 个焊盘 |
| 存储 | 4 MB NOR Flash + >1 MB PSRAM；LuatOS 资料口径总 Flash 5 MB、用户脚本空间 >1.6 MB（分区会占用部分空间） |
| IO 电平 | 1.8 V / 3.3 V 可配置；模组默认 1.8 V，这块板默认 3.3 V |
| SIM | 双卡单待；SIM1 自适应 1.8 V / 3.0 V |
| USB | USB 2.0 High Speed（480 Mbps，仅从模式），可用于 AT、数据、调试、升级 |
| 串口 | 3 路：MAIN（AT/数据，最高 921600，默认自适应 9600~115200，支持硬件流控）、AUX、DBG |
| 其他外设 | 1×SPI、1×I2C、1×I2S、2×ADC（12 bit，输入 ≤1.1 V）、4×PWM、GPIO、硬件看门狗 |
| 网络协议 | TCP/UDP、PPP、HTTP/HTTPS、MQTT、NTP/NITZ、NDIS/RNDIS、FTP、WebSocket、SSL/TLS、LBS、FOTA |
| 短信 | 支持（官方表中移动/联通；电信卡不支持短信） |
| 语音/定位 | 不支持 VoLTE 通话、TTS；无 GPS/GNSS，只有 LBS 基站定位 |
| WiFi | **无 WiFi 通信**，不能连接/上网；**支持 2.4 GHz WiFi 扫描**（AT V1021 实测 `AT+WIFISCAN?` 可用），仅用于辅助定位 |
| 认证 | CCC、SRRC、入网许可、RoHS |

### 2.2 开发板 EVB-Air780X V1.5

| 项目 | 参数 |
|---|---|
| 板型 | Air780E 核心板，LGA 模组直接焊接在板上 |
| 供电 | USB-C 5 V 输入；板载 DCDC 转约 4.0 V 给模组；另有 5 V 焊盘输入（≤5.5 V）；3.3 V LDO 输出 <100 mA |
| USB | Type-C，USB 2.0；供电 + AT/日志/下载；Win10/11 免驱，枚举为虚拟串口 |
| 按键 | POW（长按约 1.5 s 开关机）、RST（复位/关机）、BOOT（下载模式） |
| 指示灯 | POW 电源灯；NET 网络状态灯（闪烁只代表在运行，不代表已注网） |
| SIM | 自弹式 **Micro SIM（3FF）**，位于背面（不是 TF 卡槽） |
| 天线 | 板载弹簧 4G 天线；另有一代 IPEX 座（选配，切换需把串联 33 pF 电容挪到旁边焊盘，预留 π 型匹配） |
| 音频 | 1 路模拟输出 SPK+/SPK−，内置 codec、无功放，可驱动 32 Ω 受话器 |
| 显示 | **板载无屏幕**；1 路 SPI LCD 接口（CS/RS/RST/DATA/CLK），兼容合宙 LCD 扩展板 |
| 扩展 | 32 个 2.54 mm 邮票孔，兼容排针；1×I2C、2×ADC、3×UART、RI/DTR/NET |
| 背面 FPC | 24 pin、0.5 mm FPC 座；同系列早期手册标为 SPI 摄像头接口（BF30A2），V1.5 手册未列，使用前需核对 |
| 整板功耗 | 休眠底电流约 2~2.5 mA，平均约 5~5.5 mA（含 DCDC/LED，不能代表模组真实功耗） |
| 版本差异 | V1.5 第 17 脚是 **5 V**；V1.8 才改成 VBAT（3.3~4.2 V） |
| 上电自启动 | 默认需要按 POW；如需上电自动开机，在 R6 位置焊 0402 0 Ω 电阻（焊后 POW 键失效） |

### 2.3 关键硬件限制

1. **5 V 焊盘和 USB 5 V 直通**：插着 USB 时不要再从 5 V 焊盘外供电；5 V 输入不要超过 5.5 V。
2. **ADC 最大只到 1.1 V**，不能直接测 3.3 V/5 V，需要分压。
3. **3.3 V 输出 <100 mA**，不能拿它给另一块开发板供电。
4. **弹簧天线只适合调试**，不代表模组真实射频性能；要外接天线或做传导测试，需改 33 pF 电容到 IPEX 座。
5. 背面大卡座是 **Micro SIM**，不是 TF 卡；中央空焊位也不要当成贴片 SIM。
6. 整板功耗包含 DCDC、LED 等，**不能用来评估模组功耗**；测模组功耗要去掉 DCDC 或直接用 VBAT（V1.8 板）。
7. 模组 IO 默认 1.8 V，但这块板通过 IO_Volt_Set 配置为 **3.3 V**；外接 3.3 V MCU 时一般可直接连，接 1.8 V 器件要核对电平。
8. 这块板**没有 WiFi 通信能力**。需要 WiFi 时外挂 ESP32/ESP8266（走 UART），或改用带 WiFi 的模组（Air8000、Air8101、ESP32 等）。它支持 WiFi 扫描（AT V1021 实测可用），但扫描只能辅助定位，不能连接、不能上网。

---

## 3. 引脚定义

背面朝上，**金属 SIM 卡座在上、白色 FPC 座在下**，文字正向可读。左列编号 17~32，右列编号 1~16；左上角是 5V，右上角是 GND，可用这两处检查方向。

| 左列（自上而下） | 功能 | 右列（自上而下） | 功能 |
|---|---|---|---|
| 17 · 5V | 板级 5 V 输入，与 USB 5 V 同轨 | 1 · GND | 地 |
| 18 · RI | 主串口振铃/状态指示 | 2 · 5V | 板级 5 V 输入 |
| 19 · GND | 地 | 3 · ADC0 | 模拟输入 0（≤1.1 V） |
| 20 · 3V3 | 3.3 V 输出（<100 mA） | 4 · ADC1 | 模拟输入 1（≤1.1 V） |
| 21 · RST_H | 复位控制 | 5 · A_TX | 辅助串口发送 |
| 22 · SDA | I²C 数据 | 6 · A_RX | 辅助串口接收 |
| 23 · SCL | I²C 时钟 | 7 · 3V3 | 3.3 V 输出 |
| 24 · D_RX | 调试串口接收 | 8 · GND | 地 |
| 25 · D_TX | 调试串口发送 | 9 · DTR | 主串口休眠控制 |
| 26 · GND | 地 | 10 · CS | SPI LCD 片选 |
| 27 · NET | 网络状态指示 | 11 · RS | LCD 数据/命令选择 |
| 28 · SPK+ | 音频正端 | 12 · LCD_RST | LCD 复位 |
| 29 · SPK− | 音频负端（差分负载） | 13 · LCD_DATA | LCD 数据输出 |
| **30 · M_TX** | **主串口发送 → 外部 RX** | 14 · LCD_CLK | LCD 时钟 |
| **31 · M_RX** | **主串口接收 ← 外部 TX** | 15 · 3V3 | 3.3 V 输出 |
| **32 · GND** | **外部串口共地** | 16 · GND | 地 |

信号分组：

| 功能 | 引脚 |
|---|---|
| 5 V | 2、17 |
| 3.3 V 输出 | 7、15、20 |
| GND | 1、8、16、19、26、32 |
| 主串口 | 30（M_TX）、31（M_RX） |
| 辅助串口 | 5（A_TX）、6（A_RX） |
| 调试串口 | 25（D_TX）、24（D_RX） |
| 休眠/振铃 | 9（DTR）、18（RI） |
| SPI LCD | 10（CS）、11（RS）、12（RST）、13（DATA）、14（CLK） |
| I²C | 22（SDA）、23（SCL） |
| ADC | 3（ADC0）、4（ADC1） |
| 其他 | 21（RST）、27（NET）、28（SPK+）、29（SPK−） |

---

## 4. 本机实测状态

> 原始记录：2026-12-05（AT 固件）。2026-12-06 已刷 LuatOS 并接入 AirSMS。换线、换口或重新枚举后 COM 号可能变化。

### 4.1 当前状态（LuatOS + AirSMS，2026-12-06）

| 项目 | 实测值 |
|---|---|
| 设备固件 | LuatOS-SoC V1124（EC618） |
| 设备脚本 | 0.1.5，设备 ID `air780e-001` |
| USB 设备 | `USB\VID_19D1&PID_0001` 复合设备 |
| 当前串口 | COM3、COM4、COM5、COM7；其中 COM3 有持续数据输出 |
| 串口参数 | 115200、8 数据位、无校验、1 停止位、无流控 |
| SIM | 中国联通，SIM ready |
| LTE | CEREG 1（已注册），CSQ 31，RSRP 约 −59 dBm |
| 供电 / 温度 | VBAT 约 4.1 V，CPU 约 42 °C |
| 云端 | 设备在线，配置版本 6；当前 WSS 未连上，使用 HTTPS 回退轮询 |
| 短信 | 已收到测试短信并入库；已通过后台/API 发出多条中文测试短信，云端状态 `sent` |

当前排查以串口日志和后台为准：

1. 打开 <https://airsms.pubapp.dev/>，进入「设备概览」，确认 `air780e-001` 在线。
2. 设备详情查看 SIM、信号、供电、配置版本、最近任务和收件。
3. 串口日志中关注 `[main]`、`[net]`、`[status]`、`[sms]`、`[task]` 前缀。
4. 端口号不固定，找不到日志口时逐个端口打开观察；不要同时让串口助手和刷机工具占用同一端口。

### 4.2 AT 固件时期记录（2026-12-05，历史）

刷 LuatOS 之前，板子运行 `AirM2M_780E_V1021_LTE_AT`，USB 枚举如下：

| 项目 | 实测值 |
|---|---|
| USB 设备 | `USB\VID_19D1&PID_0001` 复合设备 |
| AT 串口 | **COM4**（MI_02） |
| 第二 AT/Modem 口 | COM5（MI_06），也能响应 `AT` |
| 日志口 | COM3（MI_04），输出二进制日志，**不是 AT 口** |
| 网络设备 | `Remote NDIS based Internet Sharing Device`（MI_00） |

在 COM4 上以 115200 8N1 无流控发送：

```text
AT        → OK
ATI       → AirM2M_780E_V1021_LTE_AT
AT+CGMR   → +CGMR: "AirM2M_780E_V1021_LTE_AT"
AT+CPIN?  → +CME ERROR: 10        （当时 SIM 卡未插入）
AT+CSQ    → +CSQ: 20,99           （信号约 −73 dBm，99 表示误码率未知）
AT+CREG?  → +CREG: 0,0            （未注册）
AT+CEREG? → +CEREG: 0,0           （未注册）
AT+WIFISCAN? → +WIFISCAN: "xx:xx:xx:xx:xx:xx",-41,2 ...  （扫描到 10 个 AP，仅扫描，不能连接）
```

这组记录只用于恢复 AT 固件后的对照。当前 LuatOS 固件下不要再按 COM4 发 AT 来控制设备。

### 4.3 之前遇到过的 USB 枚举问题

调试过程中出现过两种 Code 43：

```text
未知 USB 设备(设定地址失败)
USB\VID_0000&PID_0004 ... 错误代码 43

未知 USB 设备(设备描述符请求失败)
USB\VID_0000&PID_0003 ... 错误代码 43
```

这两种都不是驱动问题，而是 USB 枚举没有完成。后来通过重新插拔/重新上电、检查 POW 开机、尝试 BOOT 下载模式后恢复。若再次出现，按[第 11 节](#11-故障排查)处理。

---

## 5. 快速开始

> 当前板子运行 LuatOS 短信网关。日常使用不需要本节，直接从第 0 节进入后台即可；本节用于硬件检查，以及恢复 AT 固件后的串口和网络验证。LuatOS 固件不会响应 AT 指令。

### 5.1 接线与开机

1. 准备一根**能传数据**的 USB-A 转 USB-C 线（很多充电线没有数据线芯）。
2. 直接插到电脑主板的 USB 口，优先后置 USB 2.0/3.0 口，不要经过扩展坞或显示器 Hub。
3. 插上后**长按 POW 约 1.5~2 秒**再松手。
4. 正常现象：**POW 灯常亮，NET 灯开始闪烁**。
5. Windows 10/11 一般免驱，设备管理器会出现“端口 (COM 和 LPT)”下的 USB 串行设备。

### 5.2 确认串口

```powershell
# 列出当前串口
[System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object

# 查看端口设备及实例 ID
Get-PnpDevice -PresentOnly -Class Ports |
    Select-Object Status, FriendlyName, InstanceId

# 查看 USB 复合设备
Get-PnpDevice -PresentOnly |
    Where-Object InstanceId -like 'USB\VID*' |
    Select-Object Status, Class, FriendlyName, InstanceId
```

当前这块板（LuatOS）：

- 枚举出 COM3、COM4、COM5、COM7，VID 均为 `19D1`
- COM3 当前有持续数据输出；日志口以实际观察为准
- 其他端口用途以设备管理器和实际收发为准，刷机前后 COM 号会变化

AT 固件时期（历史）：

- **COM4** = AT 口
- COM5 = 第二 AT/Modem 口
- COM3 = 日志口（不要拿它发 AT）

### 5.3 用 PowerShell 发一条 AT（仅 AT 固件）

> 当前 LuatOS 固件不响应 AT；需要执行本节时，先按第 10.3 节恢复 AT 固件。

运行前先关闭串口助手、Luatools 等可能占用 COM4 的程序。

```powershell
$sp = New-Object System.IO.Ports.SerialPort(
    'COM4', 115200,
    [System.IO.Ports.Parity]::None,
    8,
    [System.IO.Ports.StopBits]::One
)
$sp.ReadTimeout = 1000
$sp.Open()
$sp.DiscardInBuffer()
$sp.Write("AT`r")
Start-Sleep -Milliseconds 500
$sp.ReadExisting()
$sp.Close()
```

预期返回：

```text
AT
OK
```

> 注意：AT 命令末尾必须是回车 `CR`（0x0D），不是换行 `LF`。很多串口助手要勾选“发送新行/加回车”。

### 5.4 AT 固件首次检查顺序

```text
AT
ATI
AT+CGMR
AT+CPIN?
AT+CSQ
AT+CEREG?
```

### 5.5 在后台确认设备

1. 打开 <https://airsms.pubapp.dev/> 并完成 Access 与后台登录。
2. 进入「设备概览」，确认 `air780e-001` 显示在线。
3. 打开设备详情，核对 SIM 状态、CSQ/RSRP、VBAT、配置版本和最近上报时间。
4. 用手机发一条测试短信，确认「收件箱」出现记录。
5. 在「设备概览」快速发送或调用 `/api/v1/sms`，在「发送记录」查看任务状态和回调。

---

## 6. AT 指令速查

> **仅适用于 AT 固件。** 当前板子运行 LuatOS，以下命令需按第 10.3 节恢复 AT 固件后才能使用；LuatOS 下请用后台、串口日志和设备端脚本排查。

### 6.1 基础状态

| 命令 | 作用 | 结果怎么读 |
|---|---|---|
| `AT` | 测试通信 | 返回 `OK` |
| `ATI` | 模组型号 | AT 固件时期为 `AirM2M_780E_V1021_LTE_AT` |
| `AT+CGMR` | 固件版本 | 与 `ATI` 类似 |
| `AT+CPIN?` | SIM 卡状态 | `+CPIN: READY` 表示卡可用；`+CME ERROR: 10` 表示未插卡 |
| `AT+CSQ` | 信号强度 | 第一个数 0~31，越大越好；99 表示未知 |
| `AT+CREG?` | 2G/3G 注册状态 | 第二项 1=本地注册，5=漫游，2=搜网中，3=被拒绝 |
| `AT+CEREG?` | LTE 注册状态 | 同上 |
| `AT+COPS?` | 当前运营商 | 记录运营商和接入技术 |
| `AT+CGATT?` | 数据附着 | `1` 表示已附着 |
| `ATE0` | 关闭命令回显 | 方便脚本解析 |

### 6.2 短信收发

先设置文本模式：

```text
AT+CMGF=1
AT+CNMI=2,1
AT+CPMS?
```

接收短信：

1. 手机给板卡发一条测试短信。
2. 串口出现类似 `+CMTI: "SM",7` 的通知（`SM` 是存储区，`7` 是索引）。
3. 读取：

```text
AT+CMGR=7
```

发送短信：

```text
AT+CMGS="<测试手机号>"
```

等到 `>` 提示后，输入正文，例如 `TEST-OUT-01`，然后发送**单个字节 0x1A**（Ctrl+Z）提交。不要输入可见字符“1A”或“Ctrl+Z”。

成功时返回：

```text
+CMGS: <编号>
OK
```

注意事项：

- 先查 `AT+CSCS?`、`AT+CSMP?`、`AT+CMGF?` 并记录原值，方便恢复。
- 中文短信需要 UCS2 或 PDU 编码，建议先跑通英文短信。
- 物联网卡可能只有流量或只能收平台短信，测试前向运营商确认。
- 电信卡按官方表不支持短信；移动/联通卡也要确认套餐支持点对点短信。

### 6.3 HTTP GET（验证蜂窝数据）

先确认已注册、`AT+CGATT?` 为 `1`：

```text
AT+SAPBR=3,1,"CONTYPE","GPRS"
AT+SAPBR=3,1,"APN",""
AT+SAPBR=1,1
AT+SAPBR=2,1
AT+HTTPINIT
AT+HTTPPARA="CID",1
AT+HTTPPARA="URL","http://airtest.openluat.com:2900/download/hello.txt"
AT+HTTPACTION=0
```

`AT+HTTPACTION=0` 的 `OK` 只代表请求已受理，要等异步上报：

```text
+HTTPACTION: 0,200,<长度>
```

再发：

```text
AT+HTTPREAD
AT+HTTPTERM
```

说明：

- `CONTYPE` 填 `GPRS` 是该 AT 接口规定的字符串，实际仍走 LTE。
- 空 APN 使用网络默认配置；专网卡要填运营商分配的 APN。
- 非 200 时记录实际状态码和响应。
- 测试 HTTPS 时要按固件文档配置证书和校验，不要用明文 HTTP 传敏感数据。

### 6.4 RNDIS / USB 上网

AT 固件下已经枚举出 RNDIS 网卡。需要开启或确认时：

```text
AT+RNDISCALL?
AT+RNDISCALL=1
```

开启后正常重启，让 Windows 重新枚举 USB 网卡，然后用：

```powershell
Get-NetAdapter | Select-Object Name, InterfaceDescription, Status
Get-NetIPConfiguration
```

找到新增网卡的 IPv4，再绑定源地址测试：

```powershell
curl.exe --noproxy "*" --interface "<USB网卡IPv4>" `
  --connect-timeout 10 --max-time 20 https://example.com/
```

说明：

- RNDIS 提供的是“电脑借用板子流量”的通道，不会创建 Web 管理页。
- 运营商常分配私网地址或做 NAT，不能据此认为可以从公网主动访问板子。
- 普通 `_AT`、`_LSAT`、`_AUAT` 固件的 USB 枚举数量不同，`AT+RNDISCALL=?` 报错时先核对固件分支。
- 测试完可发 `AT+RNDISCALL=0` 并重启恢复。

### 6.5 WiFi 扫描（仅定位，不能上网）

AT V1021 固件实测可用：

```text
AT+WIFISCAN?
```

返回格式：

```text
+WIFISCAN: "<MAC>",<RSSI>,<信道>
```

实测扫描到 10 个 2.4 GHz AP。说明：

- 只扫描，**不能连接 WiFi、不能传数据、不能开热点**。
- `AT+WIFISCAN=?` 可能返回 `+CME ERROR: 4`，用 `AT+WIFISCAN?` 查询即可。
- 扫描结果主要用于 WiFi 辅助定位，可配合 `AT+WIFILOC`（视固件和服务支持）。
- LuatOS 下对应 `wlan` / `wifiscan` 库，同样只支持扫描。

---

## 7. 本机状态页（Python）

> 本节是刷 LuatOS 之前的 AT 固件验证方案。当前 AirSMS 已有云端后台和设备遥测，不需要运行这个本机服务；保留本节供 AT 固件调试参考。

目标：电脑通过串口查询板子状态，浏览器访问本机 HTTP 接口查看 JSON。

### 7.1 安装依赖

在实验目录执行（Windows）：

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install pyserial fastapi uvicorn
.\.venv\Scripts\python.exe -m serial.tools.list_ports -v
```

如果机器没有 `py` 启动器，把 `py -3` 换成 `python`。

### 7.2 保存为 `status_api.py`

```python
import os
from threading import Lock
from time import monotonic

import serial
from fastapi import FastAPI, HTTPException

app = FastAPI(title="Air780E 本机状态")
port_lock = Lock()

queries = {
    "firmware": "AT+CGMR",
    "sim": "AT+CPIN?",
    "signal": "AT+CSQ",
    "registration": "AT+CEREG?",
    "attached": "AT+CGATT?",
}


def query(port, command):
    port.write((command + "\r").encode("ascii"))
    lines = []
    buffer = bytearray()
    deadline = monotonic() + 4

    while monotonic() < deadline:
        buffer.extend(port.read_until(b"\n", size=256))
        while b"\n" in buffer:
            raw, _, remainder = buffer.partition(b"\n")
            buffer = bytearray(remainder)
            line = raw.decode("ascii", errors="replace").strip()

            if not line or line == command:
                continue
            if line == "OK":
                return {"ok": True, "lines": lines}
            if line == "ERROR" or line.startswith(("+CME ERROR", "+CMS ERROR")):
                return {"ok": False, "error": line, "lines": lines}

            lines.append(line)

    raise TimeoutError(f"{command} 等待最终结果超时")


@app.get("/status")
def status():
    name = os.environ.get("AIR780E_PORT")
    if not name:
        raise HTTPException(503, "尚未设置 AIR780E_PORT")

    if not port_lock.acquire(blocking=False):
        raise HTTPException(409, "设备正在执行另一项查询")

    try:
        with serial.Serial(name, 115200, timeout=0.2, write_timeout=2) as port:
            answer = query(port, "AT")
            if not answer["ok"]:
                raise HTTPException(502, answer)

            return {
                "port": name,
                **{key: query(port, cmd) for key, cmd in queries.items()},
            }
    except (serial.SerialException, TimeoutError) as exc:
        raise HTTPException(503, str(exc)) from exc
    finally:
        port_lock.release()
```

### 7.3 启动

```powershell
$env:AIR780E_PORT = "COM4"
.\.venv\Scripts\python.exe -m uvicorn status_api:app --host 127.0.0.1 --port 8000
```

浏览器打开：

- <http://127.0.0.1:8000/status>：查看 JSON
- <http://127.0.0.1:8000/docs>：交互式接口页面

看到 `sim.lines` 里的 `+CPIN: READY` 和 `registration.lines` 里的注册状态，就说明“浏览器 → 本机服务 → 串口 → 模组”已经打通。

说明：

- 运行前关闭串口助手、Luatools 等占用 COM4 的程序。
- 端口占用、设备拔出、端口号变化时返回 HTTP 503。
- 示例每次查询重新打开串口，适合台架诊断，不适合高频轮询。
- 需要局域网访问时，把 `--host` 改成电脑局域网 IPv4，并在防火墙放行；示例没有鉴权，只适合受控测试网络。

---

## 8. 外接 UART

Air780E 的主串口可以接 ESP32、STM32 或 USB-TTL，板上 USB 仍可单独供电和调试。

| Air780E V1.5 | USB-TTL / 外部 MCU | 方向 |
|---|---|---|
| 30 · M_TX | RXD | 板 → 主机 |
| 31 · M_RX | TXD | 主机 → 板 |
| 32 · GND | GND | 公共参考地 |

注意事项：

1. 先断电接线，确认两端逻辑电平相容；一侧 1.8 V、另一侧 3.3 V 时用电平转换器。
2. 不要把 RS-232 电平或 5 V TTL 直接接到 UART。
3. USB-TTL 只用 TXD、RXD、GND，VCC 留空；各板按自己的电源方案供电，共地。
4. AT 固件下，主机侧先用 **115200、8N1、无流控** 打开，发 `AT\r`（字节 `41 54 0D`），应返回 `OK`；LuatOS 下按设备端脚本的串口用途使用。
5. 如果只收到启动日志，检查是否接到了 D_TX（调试口）或选错固件。
6. MCU 程序按行解析，保留跨次读取的半行；一次只挂起一个 AT 命令，`+CMTI` 等异步通知单独分发。
7. 当前 LuatOS 设备脚本（0.1.5 起）由 `device/link.lua` 在 UART1 上提供 115200 8N1 行 JSON 接口，仅支持 `ping` / `status`，不响应 AT 指令；协议见 `device/README.md` 第 11 节。

---

## 9. 开发方式：AT / LuatOS / C

| 方式 | 程序跑在哪 | 是否官方支持 | 适合场景 |
|---|---|---|---|
| **AT 指令** | 外部 MCU / 电脑 | ✅ 官方支持 | 已有 C 主控，模组只负责联网/短信 |
| **LuatOS（Lua）** | 模组内部 | ✅ 官方主推 | 想让板子独立运行，快速做业务 |
| **C-SDK** | 模组内部 | ❌ Air780E 官方不支持 | 不建议在 Air780E 上走这条路 |

### 9.1 AT 开发（C 可以写在外围）

当前板子已刷 LuatOS，不能再用 AT 指令控制；需要走这条路时，先按第 10.3 节恢复 AT 固件。

AT 固件本身是闭源的，不能在模组里写 C；但你可以用 **C 写外部程序**（STM32、ESP32、PC），通过串口发 AT 指令控制它。

这是最稳的方案：

- 模组负责 4G 注册、TCP/UDP、HTTP、MQTT、短信
- 你的 C 代码负责业务逻辑
- 串口参数：115200、8N1、无流控
- 命令结尾用 `\r`，异步通知（`+CMTI`、`+HTTPACTION` 等）单独解析

### 9.2 LuatOS（Lua）

官方主推的二次开发方式。底层固件是 C 写的，但应用层用 Lua，开发快、库全。

一个最小 `main.lua`：

```lua
PROJECT = "air780e_first"
VERSION = "1.0.0"

sys = require("sys")

local count = 0
log.info("app", PROJECT, VERSION)

sys.subscribe("IP_READY", function(ip, adapter)
    log.info("network", "IP_READY", ip, adapter)
end)

sys.timerLoopStart(function()
    count = count + 1
    log.info("app", "heartbeat", count)
end, 5000)

sys.run()
```

本项目的实际设备端不是这个最小示例，而是 `device/` 下的模块化脚本：`main.lua` 负责启动和调度，`net_mgr.lua` 管网络，`sms_mgr.lua` 管收件，`task_mgr.lua` 管发送任务，`api_client.lua` 和 `realtime.lua` 负责云端通信。刷机步骤见下一节；刷完后 USB 枚举数量和 COM 号可能变化，以设备管理器为准。

### 9.3 C-SDK 的结论

合宙 Air780E 产品页明确写了：

> Air780E 不支持 C-SDK 开发，推荐使用 LuatOS 开发方式。

网上能搜到一些 2023 年左右的“EC618 CSDK”教程和第三方工程，那是早期非公开资料，官方现在不提供、不维护，不建议依赖。

如果一定要在模组内部跑 C，只有三条路：

1. **C 写外部 MCU + AT**：最推荐，稳定、资料全。
2. **用 LuatOS**：应用层 Lua；底层 C 源码可自行编译，但属于改固件，门槛高。
3. **换官方支持 CSDK 的型号**：例如部分 Air780Exx / 700E 系列，CSDK 通常需要联系合宙开通权限。

---

## 10. 刷 LuatOS 与恢复 AT

> 当前板子已是 LuatOS V1124 + 设备脚本 0.1.5。全量刷机会覆盖固件和配置；`-ScriptOnly` 只替换 Lua 脚本，保留内核和 fskv。
>
> 刷 LuatOS 前的固件记录：`AirM2M_780E_V1021_LTE_AT`。恢复 AT 需要官方 AT 固件包，本目录不保存该包。

### 10.1 一键刷机（推荐）

`flash-air780e.ps1` 会完成以下工作：

1. 检查并下载 `luatos-cli` 到 `%LOCALAPPDATA%\airsms-flash`。
2. 检查并下载 Air780E LuatOS V1124 FULL `.soc`。
3. 把 `device/*.lua` 复制到临时脚本目录，排除 `config.example.lua`。
4. 自动等待 BOOT 下载口（VID `17D1`）。
5. 执行全量刷机或仅脚本刷机，并输出结果。

命令：

```powershell
# 全量：LuatOS V1124 + device/*.lua
.\flash-air780e.cmd

# 仅更新脚本：保留 LuatOS 内核和 fskv
.\flash-air780e.cmd -ScriptOnly

# 已知下载口，跳过自动探测
.\flash-air780e.cmd -Port COM6

# 无人值守，跳过输入 FLASH 确认
.\flash-air780e.cmd -Yes
```

全量刷机步骤：

1. 关闭 Luatools、串口助手等可能占用串口的程序。
2. 确认 `device/config.lua` 存在且设备令牌有效。
3. 运行 `flash-air780e.cmd`，按提示输入 `FLASH`。
4. 进入 BOOT 模式：
   - 关机状态：按住 BOOT，再长按 POW 开机。
   - 运行状态：按住 BOOT，短按 RST；若 RST 表现为关机，则保持 BOOT 并用 POW 开机。
5. 看到下载口后松开 BOOT，等待工具写入完成。
6. 板子重启后观察串口日志，约 1 分钟后台应显示设备在线。

可选参数：

| 参数 | 作用 |
|---|---|
| `-ScriptOnly` | 只写 Lua 脚本，不动内核和 fskv |
| `-Port COM6` | 直接指定下载口，跳过 VID 17D1 等待 |
| `-Yes` | 跳过输入 `FLASH` 的确认 |
| `-TailLogSecs 20` | 全量刷机后抓取指定秒数的启动日志 |

如果自动探测不到下载口：

1. 另开窗口运行 `.\watch-air780e-port.cmd`，看到 `BOOT PORT FOUND` 后再松开 BOOT。
2. 确认设备管理器中出现 VID `17D1` 的单个串口。
3. 重新执行上面的 BOOT 顺序；或在设备管理器确认端口后加 `-Port` 参数。

### 10.2 手动 Luatools（备用）

1. 从 Air780E 产品页进入“LuatOS 二次开发 SDK 和 demo”，选择 **Air780E / EC618** 底层 `.soc`。
2. 在 Luatools 打开“项目管理测试”，新建项目，选择底层文件，加入 `device/` 下全部 `.lua`（不要加 `config.example.lua`）。
3. USB-C 连接板子，按上面的 BOOT 顺序进入下载模式。
4. 选择“下载底层和脚本”，等工具提示成功。
5. 正常开机，打开 USB 串口日志，确认出现 `[main] air780e-sms-gateway ... boot ...`、`[net] IP_READY`、`[status] inventory ok`、`[ws] connected` 或回退轮询日志。
6. 后台「设备概览」确认设备在线；只有心跳不代表云端链路可用，还要看 inventory/status 是否上报成功。

### 10.3 恢复 AT 固件

1. 从 Air780E 官方 AT 固件下载页取得与硬件匹配的包，记录分支和版本。
2. 在 Luatools 的 AT 固件烧录入口选择该包。
3. 用同样的 BOOT 下载方式烧录。
4. 重启后重新确认 COM 口，依次验证：

```text
AT
AT+CGMR
AT+CPIN?
```

5. 恢复后 AT 口和命令参考第 4.2、6 节；LuatOS 的 fskv 数据和设备脚本会被覆盖，重新刷回 LuatOS 时需重新下发脚本。
6. 如果下载被中断：先恢复供电，再从关机状态按住 BOOT、用 POW 开机，通过 USB 重刷已知匹配的包。

---

## 11. 故障排查

| 现象 | 优先检查 | 处理 |
|---|---|---|
| 插上后电脑没有任何新设备 | 充电线、板未开机、USB 接触 | 换确定能传数据的线，直连主板 USB 口，长按 POW 1.5~2 s，再看设备管理器 |
| 出现 `未知 USB 设备(设定地址失败)` / `(设备描述符请求失败)`，Code 43 | USB 数据线、供电、枚举失败 | 换短线、换 USB 2.0 口、重新插拔/上电；按住 BOOT 再上电进下载模式；换另一台电脑交叉验证。持续 Code 43 基本是线或板子 USB 口问题 |
| COM 口反复出现、消失 | 搜网发射时供电跌落、线材或板重启 | 换短线、稳定 USB 口，观察冷启动和注册阶段日志；不要同时接外部 5 V |
| 只能看到下载口，AT 静默 | 仍处于 BOOT 下载模式 | 确认工具没有在写入，松开 BOOT，重新正常开机，看端口重新枚举 |
| 能看到日志，AT 不回 | 选错日志口、缺回车、串口被占用 | AT 口选 COM4，发送 `AT\r`，关闭串口助手/Luatools 等占用程序 |
| `AT+CPIN?` 报错或提示 PIN | 卡未到位、卡被锁、卡槽接触 | 断电重装 Micro SIM，换已知可用卡；PIN/PUK 按运营商流程处理，不要循环试 PIN |
| 有信号但一直未注册 | 覆盖、频段、套餐、运营商拒绝 | 记录 `AT+CEREG?` 第二项、`AT+COPS?` 和使用地点，换同运营商正常卡对照 |
| 已注册，HTTP 仍失败 | APN、承载、DNS、远端端口、TLS | 依次查 `AT+CGATT?`、`AT+SAPBR=2,1` 和 `+HTTPACTION` 状态码；换自己能看日志的测试端点 |
| 手机发来短信没有提示 | 未开通知、监听错端口、存储满、卡无收件能力 | 查 `AT+CNMI?`、`AT+CPMS?`，文本模式用 `AT+CMGL="ALL"` 核对已有消息 |
| 发短信卡在 `>` 或出现 `+CMS ERROR` | 提交字节、编码、短信中心、发送权限 | 确认发送的是 0x1A；先试纯英文；记完整错误码，查 `AT+CSCA?`，向运营商确认 |
| Python 状态页返回 503 | 服务未运行、IP/端口错、串口占用、AT 口变化 | 先看 `/docs`，再看 `/status` 的 detail；核对 `AIR780E_PORT` 和占用程序 |
| 外接 UART 无回应，板上 USB 正常 | 主串口/辅助口混淆、没共地、电平或 TX/RX 接反 | 断电核对 30/31/32，先观察板端 TX，再接主机 TX |
| 后台设备一直离线 | 供电、SIM、天线、Worker 地址、设备令牌 | 看串口 `[net]` / `[status]`；核对后台 last seen；确认能访问 `https://airsms.pubapp.dev/health` |
| 设备请求返回 401 / 403 / 404 | 令牌轮换、`device_id` 不匹配、设备被禁用或删除 | 同步 `device/config.lua`，在后台重新创建设备或恢复启用 |
| 短信任务一直 pending | 设备离线、WSS/轮询未工作、限流或积压 | 看设备详情和发送记录；确认 `fallback_poll_s`；必要时手动触发 `cron-tick` |
| 任务变成 unknown | 模组回执超时或发送中重启 | 查串口调用标记，核对手机是否收到；系统不会自动重发 |
| WSS 一直 fallback | WSS 被网络拦截、Durable Object 异常 | HTTPS 可用时不影响收发；看 `[ws]` 日志，网络恢复后会自动重连 |
| 刷机后无日志或反复重启 | 脚本缺文件、`config.lua` 无效、供电不足 | 重新执行 `-ScriptOnly`，检查配置，换稳定的 5 V 供电 |

### 11.1 Code 43 的详细处理顺序

1. 换一根**确定能传数据**的短 USB-C 线。
2. 插主板后置 **USB 2.0 黑色口**，不要用前面板、扩展坞、显示器 Hub。
3. 拔掉 USB，重新插上，长按 POW 1.5~2 s，确认 POW 常亮、NET 闪烁。
4. 按住 BOOT 再插 USB（或按住 BOOT 长按 POW），进入下载模式，看是否出现新的 USB 设备。
5. 换另一台电脑试。
6. 如果换线、换口、换电脑都是 Code 43，基本可以判定是板子 USB-C 数据脚或模组 USB 部分的问题。

### 11.2 快速检查命令

```powershell
# 当前串口
[System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object

# 端口设备
Get-PnpDevice -PresentOnly -Class Ports |
    Select-Object Status, FriendlyName, InstanceId

# 所有异常设备
Get-PnpDevice -PresentOnly |
    Where-Object Status -ne 'OK' |
    Select-Object Status, Class, FriendlyName, InstanceId
```

### 11.3 网关专项检查

1. 先确认云端可用：

```powershell
curl.exe https://airsms.pubapp.dev/health
```

2. 后台「设备概览」看设备是否在线、最后上报时间和配置版本。
3. 串口日志按前缀定位：`[net]` 网络、`[status]` 上报、`[sms]` 收件、`[task]` 发送任务、`[ws]` 实时连接。
4. 收件问题看后台「收件箱」和设备 fskv 队列；发送问题看「发送记录」里的任务状态、租约和错误码。
5. 设备端详细排查步骤见 `device/README.md` 第 5、6 节。

---

## 12. 验收记录

记录日期、板号、实际固件标识、连接方式和测试卡运营商。对外分享日志时遮盖 IMEI、ICCID、手机号和短信正文。

通用验收模板：

| 项目 | 通过依据 | 现场填写 |
|---|---|---|
| 硬件识别 | 模组 Air780E，PCB V1.5，天线、卡座和 USB 完好 | |
| USB / UART 访问 | 记录实际 COM、连接方式、`ATI` 和 `CGMR` 结果；冷启动后可复现 | |
| SIM 和 LTE | `CPIN` 已就绪；记录 `CEREG` 状态、运营商和信号 | |
| 双向短信 | 记录一条收件索引和一条出站消息编号，手机端核对内容 | |
| 板端数据 | 记录实际 HTTP 状态码、正文摘要和服务端请求时间 | |
| 浏览器访问 | 本机状态页显示版本和卡状态，拔板后能报告设备错误 | |
| Lua 或恢复 | 记录底层文件名、项目版本及心跳日志，或恢复 AT 后的查询结果 | |

### 12.1 AirSMS 验收结果（2026-12-06）

| 项目 | 结果 | 依据 |
|---|---|---|
| 硬件识别 | 通过 | Air780E / EVB-Air780X V1.5，USB、SIM 卡座和天线正常 |
| USB / 串口 | 通过 | LuatOS 下枚举 COM3/4/5/7，COM3 有持续数据输出 |
| SIM / LTE | 通过 | 中国联通，SIM ready，CEREG 1，CSQ 31，RSRP 约 −59 dBm |
| 设备上线 | 通过 | `air780e-001` 在线，遥测和配置版本 6 已上报 |
| 收件 | 通过 | 测试短信已进入「收件箱」，重复上报按 external_id 去重 |
| 发送 | 部分通过 | 6 条中文任务 `sent`；1 条 `unknown`（发送租约超时）；`delivered` 回执未验证 |
| 云端 API | 通过 | `/health`、`/api/v1/sms`、任务 claim/begin/result、回调事件已走通 |
| 后台 | 通过 | Access + 后台账密登录，设备、发送、收件页面可用 |
| 刷机 | 通过 | 一键脚本刷入 LuatOS V1124 + 0.1.4 脚本，设备重新上线 |
| 恢复 AT | 未演练 | 需官方 AT 包，步骤见 10.3 |
| 长短信 / 跨段 | 未验证 | 当前默认单段，需实卡测试后调整上限 |
| FOTA / 通知 / 定时归档 | 未验证 | 接口已实现，但默认关闭或未配置生产渠道 |

---

## 13. 文件说明

| 文件 | 说明 |
|---|---|
| `README.md` | 本文件：项目现状、快速入口、硬件参数、实测、AT、LuatOS、刷机、排障和验收 |
| `Air780E-LuatOS-Cloudflare-短信网关方案.md` | 短信网关方案：架构、接口、数据模型、实施计划 |
| `IMPLEMENTATION.md` | 云端、后台、鉴权、API、设备端和验证记录；部署资源与凭据位置 |
| `worker/` | Cloudflare Worker、D1 迁移、管理后台、测试和部署脚本 |
| `device/` | Air780E LuatOS 设备端脚本和配置模板 |
| `device/README.md` | 设备端配置、刷机、首次启动、收发验证、HMAC 和维护说明 |
| `flash-air780e.ps1` / `.cmd` | 一键刷机：自动下载工具和固件，支持全量刷机和 `-ScriptOnly` |
| `watch-air780e-port.ps1` / `.cmd` | 监听 BOOT 下载口（VID 17D1），出现时蜂鸣提示 |
| `Air780E-V1.5-硬件识别与访问开发指南.md` | 更长的原始开发指南，包含照片识别、短信/HTTP 细节、Python 服务、UART、LuatOS 和验收表 |
| `A.jpg` | 板子正面照片 |
| `B.jpg` | 板子背面照片 |

固件包、`luatos-cli` 和临时脚本缓存在 `%LOCALAPPDATA%\airsms-flash`，不随项目目录提交；官方资料入口见第 14 节。

---

## 14. 参考资料

- [Air780E 产品页（合宙文档）](https://docs.openluat.com/air780e/product/)
- [Air780E 硬件设计手册 V1.3.2（PDF）](https://cdn.openluat-luatcommunity.openluat.com/attachment/20240710153527125_Air780E_%E7%A1%AC%E4%BB%B6%E8%AE%BE%E8%AE%A1%E6%89%8B%E5%86%8C_V1.3.2.pdf)
- [开发板 Core_Air780E 使用说明 V1.0.5（PDF）](https://cdn.openluat-luatcommunity.openluat.com/attachment/20240419155721583_%E5%BC%80%E5%8F%91%E6%9D%BFCore_Air780E%E4%BD%BF%E7%94%A8%E8%AF%B4%E6%98%8EV1.0.5.pdf)
- [Air780E AT 指令手册](https://docs.openluat.com/air780e/at/app/at_command/)
- [Air780E AT 固件下载](https://docs.openluat.com/air780e/at/firmware/)
- [Air780E LuatOS 文档](https://docs.openluat.com/air780e/luatos/)
- [Air780E LuatOS 固件与 demo](https://docs.openluat.com/air780e/luatos/firmware/)
- [Luatools 下载与 AT 调试](https://docs.openluat.com/common/Luatools/)
- [USB 驱动与设备识别](https://docs.openluat.com/common/usb_drv/)
- [luatos-cli（LuatOS 命令行刷机工具）](https://github.com/wendal/luatos-cli)
- [Cloudflare Workers 文档](https://developers.cloudflare.com/workers/)
- [Cloudflare D1 文档](https://developers.cloudflare.com/d1/)
- [Air780E 产品与选型 FAQ](https://air780e.cn)

---

## 附：常用命令一页纸

```text
# 项目日常
.\watch-air780e-port.cmd
.\flash-air780e.cmd
.\flash-air780e.cmd -ScriptOnly
curl.exe https://airsms.pubapp.dev/health

cd worker
npm run check
npm run check:lua
npm test
npm run deploy

# 以下 AT 命令仅在恢复 AT 固件后使用

# 基础
AT
ATI
AT+CGMR
ATE0

# SIM / 网络
AT+CPIN?
AT+CSQ
AT+CREG?
AT+CEREG?
AT+COPS?
AT+CGATT?

# 短信（文本模式）
AT+CMGF=1
AT+CNMI=2,1
AT+CPMS?
AT+CMGR=<索引>
AT+CMGS="<手机号>"
正文...
0x1A

# HTTP
AT+SAPBR=3,1,"CONTYPE","GPRS"
AT+SAPBR=3,1,"APN",""
AT+SAPBR=1,1
AT+SAPBR=2,1
AT+HTTPINIT
AT+HTTPPARA="CID",1
AT+HTTPPARA="URL","http://<地址>"
AT+HTTPACTION=0
AT+HTTPREAD
AT+HTTPTERM

# RNDIS
AT+RNDISCALL?
AT+RNDISCALL=1

# WiFi 扫描（仅定位，不能连接）
AT+WIFISCAN?
```
