# 合宙 Air780E V1.5 核心板｜实物识别、访问与开发指南

适用实物为当前目录两张照片中的黑色核心板。模组屏蔽罩标注 **Air780E**，天线旁的 PCB 丝印为 **EVB_Air780X_V1.5**。选择固件看前者，接线看后者。以下使用 Windows 11 和 PowerShell 举例。硬件识别来自照片和合宙手册，命令回显为验收示例。当前固件、实际 COM 号、SIM 状态及运营商服务均需在实机读取。

## 1. 第一次拿到板，先走哪条路

| 想完成的事 | 使用的入口 | 成功标志 |
| --- | --- | --- |
| 看电脑能否访问、查模组和 SIM 状态 | USB-C 数据线 → Windows → Luatools/AT 串口，见第 3 节 | 标准 AT 固件下，发送 `AT` 收到 `OK`，能读出固件版本 |
| 收发短信、验证 4G 数据 | 已确认的 AT 命令口，见第 4 节 | 测试手机实际收到短信，或板端得到 HTTP 状态码和响应体 |
| 用浏览器查看板子状态 | 电脑运行第 5 节的串口服务，浏览器打开本机地址 | 打开 `http://127.0.0.1:8000/status` 能看到串口实时查询结果 |
| 接 ESP32、STM32 或另一台主机 | 主串口 UART1，见第 2、6 节 | 外部主控可经三线串口查询版本，调试时仍可用板上 USB 供电 |
| 去掉外部主控，让板子独立运行程序 | 为 Air780E 烧录 LuatOS 底层和 Lua 脚本，见第 7 节 | 拔掉调试工具、重新开机后，板上的应用仍会启动 |
| 让电脑借板子的蜂窝网络上网 | 支持 RNDIS 的 AT 固件 + USB 网卡，见第 5 节 | 绑定 USB 网卡地址后，电脑能访问外部测试站点 |

**第一次连接只需要 USB-C 数据线。** 插卡用于验证蜂窝业务，查版本和识别 USB 端口可先不插卡。板上没有可从照片确定的默认 Web 管理地址，也没有证据说明已经运行自定义业务；不要沿用其他 ESP32 网关的 COM 号、Wi-Fi 热点、IP 或烧录文件。

## 2. 对照两张照片识别硬件

### 2.1 正面与背面

原图文件名很长，可以按文件名中的 MsgID 区分。下表方位以原照片打开时为准。

| 照片及位置 | 看见的部件 | 实际用途或核验方法 |
| --- | --- | --- |
| 正面，MsgID 以 `682415` 开头，中央 | 标有 Air780E 的金属屏蔽罩 | 合宙面向国内频段的 LTE Cat.1 模组。选 AT 固件、LuatOS 底层及例程时使用完整型号 Air780E |
| 正面，上端 | 弹簧天线、微型同轴座、板号丝印 | 出厂设计使用弹簧 4G 天线。手册说明切换到 IPEX 外接天线涉及射频匹配元件的位置，单纯扣上线缆不能确认已切换 |
| 正面，屏蔽罩下方 | 三个实体键，自左向右为 POW、RST、BOOT | POW 开机，RST 触发复位或随当前固件表现为关机，BOOT 用于进入下载模式。以设备重新枚举和启动日志判断结果 |
| 正面，下端 | USB Type-C，两侧丝印 NET、POW | USB 供电、枚举、日志和下载。POW 指示有电，NET 可辅助观察运行，注册状态用命令确认 |
| 背面，MsgID 以 `573214` 开头，下端 | 金属卡座 | 手册标为自弹式 **Micro SIM（3FF）**。断电后按卡座方向装卡；松动的 Nano SIM 转接套容易卡住触点 |
| 背面，上端 | 白色带锁扣 FPC 座 | 同系列早期核心板手册将这个位置标为 SPI 摄像头接口，列有 24 针、0.5 mm、BF30A2 配件。照片能确认座子已焊接；选配前再核对排线方向、该板修订及固件驱动支持 |
| 背面，两侧及中央 | 双列邮票孔、信号名与若干预留焊盘 | 可读取串口、I²C、ADC、LCD 和音频标记。中央空焊位不能据此认定装有贴片 SIM 或存储芯片 |

Air780E 官方频段为 LTE FDD B1/B3/B5/B8，TDD B34/B38/B39/B40/B41。异地或境外使用时，先核对当地运营商频段及入网政策。看到 SPK 输出只说明有音频输出路径，合宙对该型号列明不支持 VoLTE 语音通话。[模组产品资料](https://docs.openluat.com/air780e/product/) · [核心板说明书，见“天线”](https://cdn.openluat-luatcommunity.openluat.com/attachment/20240419155721583_开发板Core_Air780E使用说明V1.0.5.pdf) · [早期核心板摄像头说明，第 11 页](https://c.vue2.cn/attachment/20221214113943532_开发板Core_Air780E使用说明V1.0.3.pdf#page=11)

### 2.2 V1.5 的 32 个焊盘

**翻到背面，把金属 SIM 卡座放在上方、白色排线座放在下方**，文字正向可读。每行是同一高度的一对焊盘。左上角标着 5V，右上角标着 GND，可用这两处检查是否看反。编号为**核心板焊盘号**。名称综合实物丝印与手册，表内统一用主机可识别的信号名称。

| 背面左列（自上而下） | 功能 | 背面右列（自上而下） | 功能 |
| --- | --- | --- | --- |
| 17 · 5V | 板级 5V 输入，与 USB 5V 同轨 | 1 · GND | 地 |
| 18 · RI | 主串口振铃/状态指示 | 2 · 5V | 板级 5V 输入 |
| 19 · GND | 地 | 3 · ADC0 | 模拟输入 0 |
| 20 · 3V3 | 3.3V 输出 | 4 · ADC1 | 模拟输入 1 |
| 21 · RST_H | 复位控制，初次调试用板载按键 | 5 · A_TX | 辅助串口发送 |
| 22 · SDA | I²C 数据 | 6 · A_RX | 辅助串口接收 |
| 23 · SCL | I²C 时钟 | 7 · 3V3 | 3.3V 输出 |
| 24 · D_RX | 调试串口接收 | 8 · GND | 地 |
| 25 · D_TX | 调试串口发送 | 9 · DTR | 主串口休眠控制 |
| 26 · GND | 地 | 10 · CS | SPI LCD 片选 |
| 27 · NET | 网络状态指示 | 11 · RS | LCD 数据/命令选择 |
| 28 · SPK+ | 音频正端 | 12 · LCD_RST | LCD 复位 |
| 29 · SPK− | 音频负端，接差分负载 | 13 · LCD_DATA | LCD 数据输出 |
| **30 · M_TX** | **主串口发送 → 外部 RX** | 14 · LCD_CLK | LCD 时钟 |
| **31 · M_RX** | **主串口接收 ← 外部 TX** | 15 · 3V3 | 3.3V 输出 |
| **32 · GND** | **外部串口共地** | 16 · GND | 地 |

**供电与电平决定能否直接连线。** 首次使用板载 USB 5V 供电。2、17 脚和 USB 5V 相通，USB 接入时不要再向 5V 焊盘供电。V1.5 的 17 脚为 **5V**，手册中标为 **VBAT** 的图属于 V1.8。核心板 IO 出厂默认 3.3V，可改为 1.8V；接来源不明或改过的板，先核对 IO 配置和空闲 TX 高电平。3V3 是板上 LDO 输出，手册给出的供电能力小于 100 mA，不用于给另一整块无线开发板供电。ADC 量程须查模组 ADC 硬件说明，不能按数字 IO 电平推算。[V1.5 引脚图与管脚功能，第 4–5 页；供电，第 7–9 页](https://cdn.openluat-luatcommunity.openluat.com/attachment/20240419155721583_开发板Core_Air780E使用说明V1.0.5.pdf)

## 3. Windows 首次访问，无需刷机

1. 准备可传数据的 USB-A 转 USB-C 线，优先直连电脑 USB 3.x 口。若要做网络测试，先断电装入已知可用的 Micro SIM。做短信测试的卡需支持对应的收、发业务。
2. 在 Windows 打开设备管理器，展开“端口（COM 和 LPT）”。记下插板前的列表，再连线。电源灯亮后若没有启动迹象，正常模式下不按 BOOT，长按 POW 约 2 秒后放开。Windows 10/11 下，合宙将 780 系列原生 USB 列为免单独安装驱动的型号；另接 USB-TTL 时，转换器驱动由其芯片决定。
3. 打开合宙官网提供的 **Luatools**，选择 4G 模块 USB 打印，开始打印后观察一次正常开机的启动日志。记录工具识别出的模组、底层版本和日志特征。多个 COM 口可属于同一块板，下载口、日志口和 AT 命令口承担不同的功能。具体数量随固件而变。
4. 有标准 AT 固件时，使用 Luatools 的 **AT 指令 → 调试工具 → 内置串口调试工具**，可自动识别 AT 口。也可以用串口助手手选端口。发送方式设为文本、命令末尾追加回车 `CR`（0x0D）；物理主串口先用 **115200、8 数据位、无校验、1 停止位、无流控**。USB 虚拟串口可沿用这个配置。
5. 逐条发送下面三行，每条等最终回显后再发下一条。只有命令回显而没有 `OK` 时，可能只是终端开启了本地回显。日志出现 Lua 项目名和脚本输出时，直接转第 7 节；如果所有端口都沉默，按第 8 节定位。

```text
AT
ATI
AT+CGMR
```

**预期**：第一条独立返回 `OK`，后两条返回型号或版本信息。把实际响应保存下来，后续下载或恢复时据此选版本。USB 枚举和 `AT` 成功均不依赖 SIM 入网。

PowerShell 可分别在插、拔设备时运行以下命令辅助识别。USB 重连或切换下载模式后端口号可能变化。启动其他串口程序前先关掉占用同一端口的调试器。

```powershell
Get-PnpDevice -PresentOnly -Class Ports |
    Select-Object Status, FriendlyName, InstanceId
[System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object
```

资料：[USB 驱动与设备识别](https://docs.openluat.com/common/usb_drv/) · [Luatools 下载及 AT 调试](https://docs.openluat.com/common/Luatools/) · [固件判断与开机](https://docs.openluat.com/air780e/at/common/download/)

## 4. AT 开发：从能够通信到业务跑通

### 4.1 查卡、注册和数据附着

| 顺序 | 命令 | 如何读结果 |
| --- | --- | --- |
| 1 | `AT+CPIN?` | `READY` 表示卡可用。若为 `SIM PIN`，使用持卡人已知 PIN 处理；若为 PUK，联系运营商。不要循环尝试 PIN |
| 2 | `AT+CSQ` | 第一个数为信号指示，通常 0–31，99 表示未知。它不能代替注册状态 |
| 3 | `AT+CEREG?` | 在常见的 `<n>,<stat>` 返回中读第二项。1 为本地注册，5 为漫游注册，2 为搜网中，3 为被拒绝。持续为 2 时检查天线、覆盖和频段，3 时优先查卡权限 |
| 4 | `AT+COPS?` | 记录运营商和接入技术，核对当前 SIM 与网络 |
| 5 | `AT+CGATT?` | 返回 1 表示已附着分组数据网络。验证公网访问仍需要实际的应用层请求 |

### 4.2 短信收发闭环

先用支持点对点短信的测试卡和自己控制的手机，首条仅发 ASCII。分别记录原来的 `AT+CMGF?`、`AT+CSCS?`、`AT+CSMP?`、`AT+CNMI?` 设置，便于联调后恢复。

**接收。** 逐条发送 `AT+CMGF=1`、`AT+CNMI=2,1`、`AT+CPMS?`。用手机给板卡发 `TEST-IN-01`。若终端出现例如 `+CMTI: "SM",7`，这里的 `SM` 是存储区，7 是本条索引。确认当前读取存储区与通知一致，必要时用 `AT+CPMS="SM"` 切换，再发 `AT+CMGR=7`，核对号码、时间和正文。按实际返回替换存储区及索引。收件通知是异步消息（URC），可以在其他命令执行时到达。

**发送。** 文本模式下，查询字符集并选用固件支持的 `IRA`（`AT+CSCS="IRA"`），用 `AT+CSMP?` 确认数据编码 DCS 为 0。发送 `AT+CMGS="<测试手机号>"` 并回车，等到 `>` 提示后输入 `TEST-OUT-01`。用串口工具发送**单个字节 0x1A** 提交；输入可见字符“Ctrl+Z”或“1A”不会提交。只在提交前用 ESC 取消。收到 `+CMGS: <编号>` 和 `OK` 表示提交成功，最终以手机收件为准。

**中文与生产接入。** 英文闭环通过后，再按手册选用 UCS2 或 PDU 编码，验证中文、长短信分段及拼接。主控应串行下发命令，同时独立处理 URC；保存短信后才安排释放对应存储项。发送超时而提交结果不明时保留任务状态，避免自动重复发送。物联网卡可能只有流量或仅能收平台下发短信，测试前向运营商确认能力。[AT 指令索引](https://docs.openluat.com/air780e/at/app/at_command/) · [发送短信及编码示例](https://docs.openluat.com/air780e/at/app/Command_List/SMS/CMGS/) · [来信通知模式](https://docs.openluat.com/air780e/at/app/Command_List/SMS/CNMI/)

### 4.3 用板端 HTTP GET 验证蜂窝数据

先确认已注册、`AT+CGATT?` 为 1。示例按合宙 Air780E 的 HTTP 流程，使用其公开测试文本，服务可用性以现场为准。每行单独发送，最后三条须按下面的等待条件执行。独立联调时使用配置档 1；如果已有业务占用该承载，先协调使用，避免改动运行中的连接。

```text
AT+SAPBR=3,1,"CONTYPE","GPRS"
AT+SAPBR=3,1,"APN",""
AT+SAPBR=1,1
AT+SAPBR=2,1
AT+HTTPINIT
AT+HTTPPARA="CID",1
AT+HTTPPARA="URL","http://airtest.openluat.com:2900/download/hello.txt"
AT+HTTPACTION=0
AT+HTTPREAD
AT+HTTPTERM
```

- 第一行的 `GPRS` 是该 AT 接口规定的承载类型字符串，Air780E 仍可通过 LTE 通信。空 APN 使用网络提供的配置，专网卡要改填运营商分配的 APN。
- `SAPBR=2,1` 应报告配置档已连接及取得的地址。若激活报错，先查它是否已连接，再查 APN 和套餐。
- `HTTPACTION=0` 的即时 `OK` 只代表请求已受理。**等异步上报 `+HTTPACTION: 0,200,<长度>` 后再发 `HTTPREAD`**，检查正文，最后 `HTTPTERM` 释放会话。若返回非 200，记录实际状态和响应。仅在本次独占且需要断开时执行 `AT+SAPBR=0,1`。
- 换成自己的业务接口时使用 HTTPS，并按该固件的 TLS 文档配置证书和校验；HTTP 明文测试地址仅用于无敏感数据的连通性验证。[官方 HTTP 完整流程](https://docs.openluat.com/air780e/at/app/command/http/)

## 5. 用电脑和浏览器访问

### 5.1 在 Windows 上提供一个本地状态页

串口助手能读到版本之后，可以让电脑上的 Python 服务独占同一 AT 口，对浏览器提供查询接口。下例运行在 **电脑** 上；板子保持 AT 固件即可。示例每次查询打开串口、采集几项状态后释放，适用于台架诊断。运行前关闭占用 AT 口的串口助手。

在自己的实验目录下创建虚拟环境。以下使用 Windows Python 启动器 `py`；若机器仅安装了 `python` 命令，把第一行的 `py -3` 换成 `python`。

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install pyserial fastapi uvicorn
.\.venv\Scripts\python.exe -m serial.tools.list_ports -v
```

在同一实验目录将下例保存为 `status_api.py`。它只允许预定义查询，读取完整行，收到最终结果才开始下一条。发生超时即终止本轮，避免误把上一条的迟到回显用作下一条的结果。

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
            return {"port": name, **{k: query(port, v) for k, v in queries.items()}}
    except (serial.SerialException, TimeoutError) as exc:
        raise HTTPException(503, str(exc)) from exc
    finally:
        port_lock.release()
```

在同一个 PowerShell 窗口设置实机端口并启动单进程服务。这里的 `COM7` 仅供演示，必须替换为第 3 节取得的 AT 端口。

```powershell
$env:AIR780E_PORT = "COM7"
.\.venv\Scripts\python.exe -m uvicorn status_api:app --host 127.0.0.1 --port 8000
```

浏览器打开 <http://127.0.0.1:8000/status> 看 JSON，或打开 <http://127.0.0.1:8000/docs> 在交互页面执行查询。看到 `sim.lines` 中的 `+CPIN: READY` 和 `registration.lines` 中的注册状态，表示浏览器 → 本机服务 → 串口 → 模组已经贯通。端口占用、设备拔出或错误端口时会返回 HTTP 503。停止服务按 Ctrl+C。此示例保留查询期间收到的原始行，夹杂的 URC 需结合其前缀解读；它不承担后台收件任务。

**手机或另一台电脑看状态。** 需要局域网调试时，把服务绑定地址改为 Windows 电脑的局域网 IPv4（用 `ipconfig` 查看），浏览器访问 `http://<电脑局域网IPv4>:8000/status`。主机防火墙要允许相应私有网络访问，客户端和电脑之间要能互通。该示例无登录，仅适用于受控测试网络。公网部署应在有鉴权的服务端提供业务接口。

### 5.2 RNDIS、蜂窝 IP 和远程管理是三种不同用途

| 场景 | 实施方法 | 验证 |
| --- | --- | --- |
| 电脑使用开发板流量 | 确认固件为支持 RNDIS 的普通 `_AT` 分支。先查 `AT+RNDISCALL?`，需要开启时发 `AT+RNDISCALL=1`，正常重启后让 Windows 枚举 USB 网卡 | 用 `Get-NetIPConfiguration` 找到新增网卡的 IPv4；用下方绑定源地址的请求确认数据从 USB 网卡发出 |
| 浏览器本地查看 | 运行上一节的 Python 服务，地址属于电脑 | 即使未注册蜂窝网络也应能读取串口版本信息；数据项会反映未注册状态 |
| 从异地管理板卡 | 板端 Lua 应用或经 AT 控制的主机主动通过 HTTPS/MQTT 连到自己的服务；浏览器访问该服务 | 检查设备心跳和最后在线时间，下发带任务号的指令，设备回报执行结果。仅获得蜂窝 IP 不能证明可从公网入站 |

```powershell
Get-NetAdapter | Select-Object Name, InterfaceDescription, Status
Get-NetIPConfiguration
# 将尖括号内的地址替换为 USB 网卡实际分配的 IPv4
curl.exe --noproxy "*" --interface "<USB网卡IPv4>" --connect-timeout 10 --max-time 20 https://example.com/
```

普通 `_AT` 与 `_LSAT`、`_AUAT` 的能力和 USB 枚举数量不同。若 `AT+RNDISCALL=?` 报错，先核对固件分支。完成测试后如需恢复原设置可发 `AT+RNDISCALL=0` 并重启。RNDIS 提供上网通道，本身不会创建 Web 管理页。运营商常分配私网地址或实施 NAT；远程短信管理可让设备主动拉取任务，再回传提交结果。[固件分支对照](https://docs.openluat.com/air780e/at/firmware/) · [RNDIS 指令](https://docs.openluat.com/air780e/at/app/Command_List/Device_control/RNDISCALL/)

## 6. 通过 UART 接 ESP32、STM32 或 USB-TTL

1. 对照第 2 节的背面方向找到左侧靠近白色排线座的三个连续焊盘 30、31、32。先断电接线。确认两端的实际逻辑电平相容；若一侧 1.8V、另一侧 3.3V，用适合 UART 的电平转换器。不要把 RS-232 电平或 5V TTL 直接接到这里。
2. 各板按自己的电源方案供电，共地；USB-TTL 只用 TXD、RXD、GND，其 VCC 留空。串口转换器上“3.3V”跳帽有时只切换供电脚，要核对其 TXD 电平。
3. 主机侧先以 115200 8N1 无流控打开端口。上电、按 POW，等待启动稳定。发字节 `41 54 0D`（即 `AT\r`），接收 `OK`。若只能收到启动日志，核对是否接到了 D_TX 或选错固件。
4. MCU 程序将接收缓冲按行解析，保留跨次读取的半行。每次只挂起一个 AT 命令，另行分发 `+CMTI` 等异步通知；发送短信的 `>` 提示无需等换行。应用层分别处理超时、明确错误和结果未知。UART 恢复后重查注册及短信存储，补读掉线期间的消息。

| Air780E V1.5 | USB-TTL 或外部 MCU | 方向 |
| --- | --- | --- |
| 30 · M_TX | RXD | 板 → 主机 |
| 31 · M_RX | TXD | 主机 → 板 |
| 32 · GND | GND | 公共参考地 |

接入已有 ESP32 短信网关时，可以先保留原有 Wi-Fi、Web 和任务队列，只适配串口驱动层。优先复测 `CPIN`、注册、`CMGS` 提示符、`+CMTI` 与正文编码，再适配 HTTP 承载和恢复逻辑。ESP-IDF 构建产物用于 ESP32；Air780E 端使用合宙对应的固件包。[官方 UART1 三线连接说明](https://docs.openluat.com/air780e/at/common/hwenv/)

## 7. 让 Air780E 独立运行 Lua 应用

**选择这条路线意味着更换模组中的应用。** 如果目的是用 Python 或 MCU 收发 AT，且第 3 节已经能读版本，可直接保留当前固件。准备更换时，先记录原版本、分支、串口参数，保留当前项目的源码、脚本、资源和已知可恢复的固件包。重新刷回通用 AT 包只能恢复相应 AT 能力，无法还原未保存的自定义脚本和现场配置。

### 7.1 准备第一个项目

从 Air780E 产品页的“LuatOS 二次开发 SDK 和 demo”进入对应下载，选 **Air780E / EC618** 底层 `.soc`，以及同一发布所配套的例程。打开一个独立项目目录，在根目录创建 `main.lua`。以下程序每 5 秒输出一次心跳计数，并在获得网络地址时打印事件；没有插卡也能验证脚本在运行。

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

### 7.2 下载、观察日志和恢复

1. 在 Luatools 打开“项目管理测试”，新建项目，选择刚下载的 Air780E 底层文件，再添加 `main.lua`。使用官方业务例程时，同时加入其依赖的 Lua 文件与资源，保持原目录结构。
2. 通过 USB-C 连接，准备在 Luatools 下载底层和脚本。板子在关机状态时，**按住 BOOT，再长按 POW 开机**。板子在运行时，可按住 BOOT 后短按 RST；若当前 AT 固件使 RST 表现为关机，则保持 BOOT 并用 POW 开机。以 Luatools 识别到下载设备、开始传输为准，随后放开 BOOT。
3. 首次选择“下载底层和脚本”，等工具显示成功后正常启动。下载期间保持 USB 供电稳定。打开 4G 模块 USB 打印，查看项目名、版本和 `heartbeat 1、2、3…`。插入可上网的卡后观察 `IP_READY`。只有心跳代表应用已跑起来；网络是否可用还要以实际请求验证。
4. 把 `VERSION` 改为 `1.0.1`，使用相同且已验证的底层，再下载脚本；若工具不提供只下载脚本选项，就重新下载底层和脚本。冷启动后核对新版本和重新从 1 开始的心跳计数。
5. 如需回到 AT 模式，在 Luatools 的 AT 固件烧录入口选择事先记录的 Air780E 分支及版本，使用 USB BOOT 下载。重启后重新确认 COM 口，以 `AT`、`AT+CGMR` 和 `AT+CPIN?` 做回归。下载被中断时，先恢复供电，再从关机状态按住 BOOT 用 POW 开机，通过 USB 重刷已知匹配的包。

后续做独立短信终端，可从同型号官方例程分别验证短信回调和 HTTP/MQTT，再组合入队、持久化、上传和重试。先用无敏感内容的测试消息验证，云端以消息 ID 去重，处理完一条再确认。[Air780E 软件资料入口](https://docs.openluat.com/air780e/product/) · [Lua 运行框架](https://docs.openluat.com/air780e/luatos/app/base/framework/) · [LuatOS 项目下载](https://docs.openluat.com/air780e/luatos/common/download/) · [恢复 AT 固件](https://docs.openluat.com/air780e/at/common/download/)

## 8. 按现象排障

| 现象 | 优先检查 | 下一条可操作的验证 |
| --- | --- | --- |
| 电源灯亮，电脑无新增设备 | 线只充电、板未开机或 USB 接触问题 | 换已验证能传数据的线，直连 USB 口，松开 BOOT，长按 POW 后查看设备管理器 |
| 反复出现、消失几个 COM 口 | 搜网发射时供电跌落、线材或板重启 | 换短线和稳定 USB 口，观察一次冷启动及注册阶段的日志。对照重启时间，勿同时接外部 5V |
| 只能看到下载口，AT 静默 | 仍处于 BOOT 下载模式 | 确认工具没有在写入，松开 BOOT，重新正常开机，看端口重新枚举 |
| 能看到日志，AT 不回 | 日志口、Lua 固件、缺少回车或串口被占 | 读取启动版本，用内置 AT 工具定位端口，单发 `AT\r`；外接串口核对 30/31 方向 |
| `CPIN` 报错或提示 PIN | 卡未到位、卡被锁或卡槽接触问题 | 断电重装，换已验证的 Micro SIM。保留准确错误字符串，按 PIN/PUK 状态处理 |
| 有信号却一直未注册 | 覆盖、频段、卡套餐或运营商拒绝 | 记录 `CEREG?` 第二项、`COPS?` 及使用地点，换同运营商正常卡对照 |
| 已注册，HTTP 仍失败 | APN、承载、域名解析、远端端口或 TLS | 依次查 `CGATT?`、`SAPBR=2,1` 和 HTTP 异步状态码；换自己能查服务日志的测试端点 |
| 手机发来消息却没有提示 | 未打开通知、监听了其他端口、短信存储满或卡无收件能力 | 查 `CNMI?`、`CPMS?`，文本模式用 `AT+CMGL="ALL"` 核对已有消息，再从手机发送新测试内容 |
| 发短信卡在 `>`，或出现 `+CMS ERROR` | 提交字节、编码、短信中心、运营商发送权限 | 检查 0x1A；先试纯英文，记下完整错误码，用 `AT+CSCA?` 读取短信中心，向运营商核实 |
| 浏览器连接被拒绝或返回 503 | 服务未运行、使用了错误 IP、串口占用或 AT 口变化 | 本机先看 `/docs`，再看 `/status` 的 detail；核对服务窗口、AIR780E_PORT 和串口助手占用情况 |
| 外接 UART 无回应，板上 USB 正常 | 主串口与辅助口混淆、没共地、电平或 TX/RX 接反 | 断电核对 30/31/32，确认电平配置后，先观察板端 TX，再接主机 TX |

## 9. 上板验收记录

记录日期、板号、实际固件标识、连接方式和测试卡的运营商。对外分享日志时遮盖 IMEI、ICCID、手机号和短信正文。按项目选择适用项，无须为了验收 AT 功能而切换到 Lua。

| 项目 | 通过依据 | 现场填写 |
| --- | --- | --- |
| 硬件识别 | 模组 Air780E，PCB V1.5，天线、卡座和 USB 完好 | |
| USB / UART 访问 | 写下实际 COM、连接方式、`ATI` 和 `CGMR` 结果；冷启动后可复现 | |
| SIM 和 LTE | CPIN 已就绪；记录 CEREG 状态、运营商和信号 | |
| 双向短信 | 记录一条收件索引和一条出站消息编号，手机端核对内容 | |
| 板端数据 | 记录实际 HTTP 状态码、正文摘要和服务端请求时间 | |
| 浏览器访问 | 本机状态页显示版本和卡状态，拔板后能报告设备错误 | |
| Lua 或恢复 | 记录底层文件名、项目版本及心跳日志，或恢复 AT 后的查询结果 | |
