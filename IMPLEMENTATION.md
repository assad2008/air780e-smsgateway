# AirSMS 独立短信网关：实施说明

> 对应方案：`Air780E-LuatOS-Cloudflare-短信网关方案.md`
> 实施日期：2026-12-06
> 状态：云端核心链路、管理后台、设备端脚本已完成；短信正文边界、真实遥测和 FOTA 仍需实机验证。

---

## 1. 交付内容

新建了完全独立的 Cloudflare Worker，没有修改或覆盖原有的 `wifi4g-inbox` Worker。

| 组件 | 名称 / 地址 | 说明 |
|---|---|---|
| Worker | `airsms-gateway` | 独立 Worker，已部署可用 |
| 管理后台 | <https://airsms.pubapp.dev/> | Cloudflare Access + 后台账密双重登录 |
| 健康检查 | <https://airsms.pubapp.dev/health> | 公开，不经过 Access |
| 业务 API | `POST https://airsms.pubapp.dev/api/v1/sms` | Bearer Token，不经过 Access |
| D1 | `airsms` | `e1138f2e-a48c-43f0-a9b0-56315e2f6fbb` |
| R2 | `airsms-archive` | 归档、FOTA 包 |
| KV | `airsms-config` | 已绑定，首版未使用 |
| Durable Object | `DeviceSession` | WSS 会话与任务提示 |
| Access 应用 | `AirSMS 管理后台` | 域 `airsms.pubapp.dev`，AUD `7f4a006e...a01a68` |
| Cron | `*/1 * * * *` | 租约、回调、通知、离线检测 |

凭据文件：`worker/.deploy-secrets.json`（已加入 `.gitignore`，不要提交）。
设备生产配置：`device/config.lua`（已加入 `device/.gitignore`）。

---

## 2. 访问与鉴权边界

### 2.1 管理后台

访问 `https://airsms.pubapp.dev/` 时：

1. 先经过 **Cloudflare Access**，当前只允许 `rlk002@gmail.com`，登录方式为 Access 的一次性邮箱验证码（账户里目前只配置了 One-time PIN IdP）。
2. 通过 Access 后，再输入后台账号密码：
   - 用户名：`admin`
   - 密码：见 `worker/.deploy-secrets.json` 的 `admin_password`
3. 后台会话是 HttpOnly、SameSite=Strict 的 Cookie，有效期 12 小时。

> 如果希望 Access 层也改成用户名/密码，需要在 Cloudflare Zero Trust 里配置一个支持账密的 IdP（例如 Azure AD、Google Workspace 或自建 OIDC/SAML），当前账户没有这类 IdP。

### 2.2 不需要 Access 的路径

Access 应用为以下路径配置了 `public` override：

- `/api/v1/*`：短信发送、回调接收、`cron-tick`
- `/ingest`：设备状态 / 收件上报
- `/api/tasks/*`：设备领取、发送许可、结果回报
- `/device/*`：设备配置、WSS、FOTA
- `/health`

其余路径（`/`、`/app.css`、`/app.js`、`/api/admin/*`、`/api/status`、`/api/sms`）都经过 Access。

### 2.3 业务 API

```http
Authorization: Bearer <SMS_API_TOKEN>
```

`SMS_API_TOKEN` 存在 Worker Secret，不经过 Access。轮换时：

1. 把新值写入 `SMS_API_TOKEN_NEXT`，调用方先切到新值验证。
2. 验证后把新值设为 `SMS_API_TOKEN`，移除 `SMS_API_TOKEN_NEXT`。
3. 旧值返回 `401`。

### 2.4 设备鉴权

- 每台设备独立令牌，请求头 `X-Device-Token`。
- 可选 HMAC：`X-Timestamp`、`X-Nonce`、`X-Signature`，签名串为
  `method + "\n" + path + "\n" + timestamp + "\n" + nonce + "\n" + sha256(body)`。
- HMAC 密钥只在创建设备时显示一次，服务端用 `CONFIG_ENC_KEY` 加密保存。
- 生产设备 `air780e-001` 当前未启用 HMAC。

---

## 3. 已实现功能

### 3.1 设备侧协议

- `POST /ingest`
  - `inventory`：身份、固件、SIM 掩码、能力清单
  - `status` / `status_event`：运行快照、逐字段质量标记、旧启动只补历史
  - `sms_in`：收件，按 `(device_id, external_id)` 去重；同 ID 不同内容返回 409
- `GET /device/config`：按全局 → 分组 → 设备合并有效配置，ETag/304
- `POST /device/config/ack`：应用/拒绝回执，迟到回执不回退版本
- `POST /api/tasks/claim`：单任务领取，租约默认 300 秒
- `POST /api/tasks/:id/begin`：发送许可，`leased → sending`
- `POST /api/tasks/:id/result`：`sent / delivered / failed / unknown` 状态机
- `GET /device/ws`：WSS，Durable Object 按设备路由，任务到达推送 `hint`
- `GET /device/fota`、`GET /device/fota/:id/package`：FOTA 元数据与包分发（默认关闭）

### 3.2 发送任务与回调

- 入队时固定设备、正文、回调地址、幂等键。
- 同一业务身份 `(principal, idempotency_key)` 唯一；重复请求返回原 `task_id`，内容不同返回 409。
- 限流：每设备每分钟 5 条（可配）、每日限额（0 为不限）、积压上限 100。
- 正文默认只允许单段：ASCII 160 字节 / Unicode 70 码元。完成跨段实卡验证后可在系统配置中上调。
- 发送状态变化写入 `callback_events`，按 `event_id` 去重。
- 回调签名：`X-Callback-Signature = HMAC-SHA256(CALLBACK_SECRET, timestamp + "\n" + rawBody)`。
- 重试：1 分、5 分、30 分、2 小时、12 小时；超过上限进入待人工补投。
- 默认回调地址是内置测试接收器 `/api/v1/callback-sink`，在后台「通知渠道」页登记真实 HTTPS 回调后才能外发。

### 3.3 管理后台

页面：设备概览、收件箱、发送记录、设备管理、系统配置、通知渠道、监控大盘、归档与清除、固件升级、审计日志。

- 桌面端左侧菜单 + 右侧内容；窄屏抽屉菜单。
- 设备详情：身份、SIM/网络、供电/资源、配置版本、最近任务/收件、采集请求。
- 系统配置：全局 / 分组 / 设备三级继承与覆盖，发布前差异确认，设备回执状态。
- 通知渠道：Telegram、企业微信、钉钉、邮件；按分组订阅事件；测试投递和投递记录。
- 归档：D1 → R2（NDJSON + gzip + SHA-256），可选删除热数据；下载和删除。
- 监控：7/30/90 天趋势、任务状态分布、按设备统计。

### 3.4 可靠性与运维

- Cron 每分钟：
  - `leased` 过期退回 `pending`
  - `sending` 过期转 `unknown` 并生成回调
  - 回调 / 通知租约恢复与重试
  - nonce 清理、采集超时、设备离线/恢复检测
- 手动触发（需要 `SMS_API_TOKEN`）：

```bash
curl -X POST https://airsms.pubapp.dev/api/v1/cron-tick \
  -H "Authorization: Bearer $SMS_API_TOKEN"
```

---

## 4. API 示例

### 4.1 发送短信

```bash
curl -X POST https://airsms.pubapp.dev/api/v1/sms \
  -H "Authorization: Bearer $SMS_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "device_id": "air780e-001",
    "to": "+8613800000000",
    "content": "服务器 CPU 温度过高，请检查。",
    "idempotency_key": "alert-20261206-001",
    "callback_url": "https://your-app.example.com/sms/callback"
  }'
```

`202` 只代表入队；发送结果通过回调送达。

### 4.2 回调载荷

```json
{
  "event_id": "evt_001",
  "sequence": 42,
  "task_id": "task_001",
  "device_id": "air780e-001",
  "status": "sent",
  "error": null,
  "ts": 1765000005
}
```

接收方应验签、校验 5 分钟时间窗、按 `event_id` 去重、按 `sequence` 处理乱序。

### 4.3 设备领取流程

```text
POST /api/tasks/claim
→ POST /api/tasks/:id/begin  {"lease_id":"lease_A"}
→ 本地持久化“即将调用”
→ sms.send()
→ POST /api/tasks/:id/result {"lease_id":"lease_A","status":"sent"}
```

设备在 `begin` 未取得明确许可时绝不调用 `sms.send()`。

---

## 5. 设备端

目录：`device/`

| 文件 | 作用 |
|---|---|
| `config.lua` | 生产配置（设备 ID、API 地址、令牌、默认周期） |
| `config.example.lua` | 可提交的模板 |
| `main.lua` | 任务启动、调度、看门狗 |
| `net_mgr.lua` | 4G 等待、NTP、断线监测、协议栈恢复 |
| `telemetry.lua` | 身份清单、信号/供电/内存/队列采集 |
| `sms_mgr.lua` | 收件回调、fskv 队列、补传 |
| `queue.lua` | fskv 持久化、容量预留、发送日志 |
| `task_mgr.lua` | 领取、许可、调用标记、结果回报 |
| `api_client.lua` | HTTPS + 可选 HMAC |
| `realtime.lua` | WSS 连接、心跳、提示处理 |
| `settings.lua` | 有效配置加载、校验、确认 |

刷机与首次运行见 `device/README.md`。

---

## 6. 已验证

本地 `wrangler dev` 和生产 `https://airsms.pubapp.dev` 均已验证：

- `/health` 公开可访问
- 设备令牌读取 `/device/config` 成功；ETag 304
- 配置发布、设备回执、版本递增
- `/ingest` inventory/status/sms_in；同 ID 同内容幂等、不同内容 409
- 业务 API 入队、幂等重复返回原任务、WSS 即时 `hint`
- `claim → begin → result` 全链路；`sent → delivered` 升级
- 回调事件签名参数写入内置接收器；外部回调重试状态可见
- WSS 连接、hello、ping/pong、断线重连
- HMAC 设备：无签名 401，正确签名 200，重放 nonce 401
- 归档：预览、创建、R2 下载、SHA-256 校验
- 后台账密登录（本地）；Access 边缘登录页（生产）
- Cron 手动触发与定时回调重试

## 7. 尚未完成 / 需实机验证

1. **短信正文边界**：当前默认单段 160 ASCII 字节 / 70 UCS2 码元。必须用目标 SIM 分别测试英文、中文、混合、跨段；确认 `sms.send` 是否支持分段及实际字符上限，再调整 Worker 和板端配置。
2. **真实遥测值**：CSQ/RSRP/VBAT/CPU 温度/内存/流量字段来自 LuatOS 接口，需对照串口和万用表核验单位和精度。
3. **收件长短信合并**：依赖目标固件 `sms.autoLong`；需实测多段合并和 `metas` 字段。
4. **FOTA**：只完成元数据、R2 包和分发接口，默认关闭；未做签名、灰度、健康检查和回退演练，不要在生产开启。
5. **通知渠道**：Telegram/企业微信/钉钉需要真实 webhook/Bot Token；邮件需要 Resend API Key 和已验证发件域名。当前未配置生产渠道。
6. **归档清除**：已实现导出和可选删除热数据；未实现跨 R2 归档包拆分、备份恢复重放和定时归档作业，按方案 §8.3 后续补齐。
7. **4K 视觉验收**：CSS 已按 768/1440/1920/2560 断点实现，但未在 3840×2160 的 100/150/200% 缩放下做人工截图验收。
8. **Cloudflare Access 账密**：当前 Access 使用邮箱一次性验证码；后台自身是账密。若要在 Access 层使用账密，需要接入支持账密的 IdP。
9. **免费版 CPU 限制**：Workers Free 每次请求 10ms CPU。后台密码已改为加盐 SHA-256 以适配；大批量归档压缩或高并发回调重试可能触及限制，建议先小批量验证，必要时升级 Workers Paid 或缩小归档批量。

---

## 8. 常用运维命令

```powershell
# 本地开发
cd worker
npm install
npm run build:ui
npx wrangler d1 migrations apply airsms --local
npx wrangler dev --port 8787

# 远程迁移（需要已登录 wrangler）
npx wrangler d1 migrations apply airsms --remote

# 类型检查 / Lua 语法检查 / 单元测试
npm run check
npm run check:lua
npm test

# 生成后台密码哈希（默认加盐 SHA-256，适配 Workers 免费版 10ms CPU）
node scripts/hash-password.mjs "新密码"

# 付费版可用 PBKDF2（迭代次数可选）
node scripts/hash-password.mjs "新密码" --pbkdf2 210000
```

生产密码/令牌修改后，需要在 Cloudflare 控制台或通过部署 API 更新对应 Secret：

- `ADMIN_PASSWORD_HASH`
- `SESSION_SECRET`（修改后所有后台会话失效）
- `SMS_API_TOKEN` / `SMS_API_TOKEN_NEXT`
- `CALLBACK_SECRET`
- `CONFIG_ENC_KEY`（修改后已加密的 HMAC 密钥和通知配置无法解密）

---

## 9. 备份与恢复

- D1：Cloudflare 控制台 Time Travel / `wrangler d1 export`。
- R2：`airsms-archive` 为私有桶；归档对象和 FOTA 包按前缀导出。
- 设备配置：`device/config.lua` 与 `worker/.deploy-secrets.json` 离线加密备份。
- 恢复 AT 固件的步骤仍按根目录 `README.md` 第 10 节执行。
