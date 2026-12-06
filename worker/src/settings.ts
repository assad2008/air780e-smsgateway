export type SettingGroup =
  | "device"
  | "comm"
  | "sms"
  | "callback"
  | "monitor"
  | "archive"
  | "identity";

export type SettingType = "int" | "bool" | "string" | "string_list" | "enum";

export interface SettingDef {
  key: string;
  label: string;
  group: SettingGroup;
  type: SettingType;
  default: number | boolean | string | string[];
  min?: number;
  max?: number;
  unit?: string;
  description: string;
  device: boolean;
  options?: string[];
  advanced?: boolean;
}

export const SETTING_GROUPS: Record<SettingGroup, string> = {
  device: "设备与采集",
  comm: "通信与任务",
  sms: "短信与队列",
  callback: "回调与通知",
  monitor: "监控与界面",
  archive: "归档与升级",
  identity: "身份与运维",
};

export const SETTINGS_DEFS: SettingDef[] = [
  {
    key: "sample_interval_s",
    label: "本机运行指标采样",
    group: "device",
    type: "int",
    default: 30,
    min: 10,
    max: 300,
    unit: "秒",
    description: "读取信号、供电、内存和队列到内存；不应长于完整快照周期。",
    device: true,
  },
  {
    key: "heartbeat_interval_s",
    label: "WSS 在线心跳",
    group: "device",
    type: "int",
    default: 120,
    min: 30,
    max: 300,
    unit: "秒",
    description: "长连接存活心跳。断线后使用 HTTPS 轮询刷新在线时间。",
    device: true,
  },
  {
    key: "report_interval_s",
    label: "完整运行快照",
    group: "device",
    type: "int",
    default: 600,
    min: 60,
    max: 3600,
    unit: "秒",
    description: "完整状态快照周期。首次上线和重连成功会立即刷新一次。",
    device: true,
  },
  {
    key: "inventory_interval_s",
    label: "设备身份与能力清单",
    group: "device",
    type: "int",
    default: 86400,
    min: 3600,
    max: 604800,
    unit: "秒",
    description: "静态身份、固件版本、SIM 掩码和字段能力清单的刷新周期。",
    device: true,
  },
  {
    key: "online_check_s",
    label: "WSS 在线任务补查",
    group: "device",
    type: "int",
    default: 60,
    min: 60,
    max: 3600,
    unit: "秒",
    description: "长连接正常时，除推送外定期补查任务的间隔。",
    device: true,
  },
  {
    key: "fallback_poll_s",
    label: "HTTPS 回退轮询",
    group: "device",
    type: "int",
    default: 15,
    min: 15,
    max: 300,
    unit: "秒",
    description: "WSS 不可用且队列为空时的补查间隔。积压任务会连续领取。",
    device: true,
  },
  {
    key: "event_merge_window_s",
    label: "普通状态合并窗",
    group: "device",
    type: "int",
    default: 5,
    min: 1,
    max: 30,
    unit: "秒",
    description: "普通状态变化合并后上报；短信和发送结果立即发送。",
    device: true,
  },
  {
    key: "http_timeout_ms",
    label: "设备 HTTP 超时",
    group: "device",
    type: "int",
    default: 30000,
    min: 3000,
    max: 60000,
    unit: "毫秒",
    description: "板端单次 HTTPS 请求超时。",
    device: true,
  },
  {
    key: "realtime_enabled",
    label: "启用 WSS 实时通道",
    group: "comm",
    type: "bool",
    default: true,
    description: "关闭后设备只使用 HTTPS 配置拉取和回退轮询。",
    device: true,
  },
  {
    key: "task_lease_s",
    label: "发送任务租约",
    group: "comm",
    type: "int",
    default: 300,
    min: 60,
    max: 900,
    unit: "秒",
    description: "领取任务后的有效执行窗口。修改只影响之后新领取的任务。",
    device: true,
  },
  {
    key: "sms_max_per_minute",
    label: "每设备每分钟限额",
    group: "sms",
    type: "int",
    default: 5,
    min: 1,
    max: 60,
    unit: "条",
    description: "防止误操作和死循环的最低限流。",
    device: false,
  },
  {
    key: "sms_max_per_day",
    label: "每设备每日限额",
    group: "sms",
    type: "int",
    default: 0,
    min: 0,
    max: 10000,
    unit: "条",
    description: "0 表示不限制。按 UTC 自然日统计。",
    device: false,
  },
  {
    key: "sms_max_backlog",
    label: "发送积压上限",
    group: "sms",
    type: "int",
    default: 100,
    min: 1,
    max: 1000,
    unit: "条",
    description: "待领取与已领取任务超过该值时，入队接口返回 503。",
    device: false,
  },
  {
    key: "sms_max_ascii_bytes",
    label: "纯 ASCII 正文上限",
    group: "sms",
    type: "int",
    default: 160,
    min: 1,
    max: 1600,
    unit: "字节",
    description: "已按单段 GSM-7 保守取值 160。完成跨段实测后可上调并允许分段。",
    device: true,
  },
  {
    key: "sms_max_ucs2_units",
    label: "Unicode 正文上限",
    group: "sms",
    type: "int",
    default: 70,
    min: 1,
    max: 700,
    unit: "UTF-16 码元",
    description: "已按单段 UCS2 保守取值 70。跨段发送需实卡验证后再上调。",
    device: true,
  },
  {
    key: "sms_allow_unicode",
    label: "允许中文/Unicode",
    group: "sms",
    type: "bool",
    default: true,
    description: "关闭后仅允许纯 ASCII 正文。",
    device: true,
  },
  {
    key: "sms_allowlist_enabled",
    label: "启用号码白名单",
    group: "sms",
    type: "bool",
    default: false,
    description: "启用后，白名单为空将拒绝所有发送。",
    device: true,
  },
  {
    key: "sms_allowlist",
    label: "号码白名单",
    group: "sms",
    type: "string_list",
    default: [],
    description: "规范化号码，每行一个。仅在白名单启用时生效。",
    device: true,
  },
  {
    key: "queue_warn_depth",
    label: "收件队列告警水位",
    group: "sms",
    type: "int",
    default: 20,
    min: 1,
    max: 1000,
    unit: "条",
    description: "待上传收件达到该条数时在状态中告警。",
    device: true,
  },
  {
    key: "storage_reserve_bytes",
    label: "存储预留",
    group: "sms",
    type: "int",
    default: 8192,
    min: 1024,
    max: 65536,
    unit: "字节",
    description: "fskv 中给发送日志、配置和告警预留的空间，不用于收件。",
    device: true,
  },
  {
    key: "callback_timeout_ms",
    label: "回调超时",
    group: "callback",
    type: "int",
    default: 5000,
    min: 1000,
    max: 30000,
    unit: "毫秒",
    description: "业务回调单次 HTTP 请求超时。",
    device: false,
  },
  {
    key: "callback_max_attempts",
    label: "回调重试次数",
    group: "callback",
    type: "int",
    default: 6,
    min: 1,
    max: 12,
    unit: "次",
    description: "超过后进入待人工补投；重试只投递事件，绝不重发短信。",
    device: false,
  },
  {
    key: "collect_timeout_s",
    label: "立即采集超时",
    group: "comm",
    type: "int",
    default: 120,
    min: 30,
    max: 600,
    unit: "秒",
    description: "后台请求设备立即生成快照的最长等待时间。",
    device: true,
  },
  {
    key: "stale_after_s",
    label: "数据过期阈值",
    group: "monitor",
    type: "int",
    default: 0,
    min: 0,
    max: 7200,
    unit: "秒",
    description: "0 表示按设备当前快照周期的两倍自动计算。",
    device: false,
  },
  {
    key: "offline_grace_s",
    label: "离线告警延迟",
    group: "monitor",
    type: "int",
    default: 120,
    min: 0,
    max: 3600,
    unit: "秒",
    description: "超过心跳阈值后再等待该时长才标记离线并通知。",
    device: false,
  },
  {
    key: "page_size",
    label: "列表默认条数",
    group: "monitor",
    type: "int",
    default: 20,
    min: 10,
    max: 100,
    unit: "条",
    description: "后台列表默认分页大小。",
    device: false,
  },
  {
    key: "timezone",
    label: "展示时区",
    group: "monitor",
    type: "enum",
    default: "Asia/Shanghai",
    options: ["Asia/Shanghai", "UTC", "Asia/Tokyo", "Europe/London", "America/Los_Angeles"],
    description: "后台时间展示时区。存储始终使用 UTC。",
    device: true,
  },
  {
    key: "log_level",
    label: "设备日志级别",
    group: "identity",
    type: "enum",
    default: "info",
    options: ["debug", "info", "warn", "error"],
    description: "板端 USB 串口日志级别。",
    device: true,
  },
  {
    key: "archive_batch_size",
    label: "归档批量大小",
    group: "archive",
    type: "int",
    default: 5000,
    min: 100,
    max: 20000,
    unit: "行",
    description: "单次写入 R2 的最大行数。",
    device: false,
  },
  {
    key: "fota_enabled",
    label: "启用 FOTA 分发",
    group: "archive",
    type: "bool",
    default: false,
    description: "首版默认关闭；完成升级包签名和回退演练后再开启。",
    device: false,
  },
];

export const SETTINGS_BY_KEY = new Map(SETTINGS_DEFS.map((def) => [def.key, def]));

export const DEFAULTS: Record<string, unknown> = Object.fromEntries(SETTINGS_DEFS.map((def) => [def.key, def.default]));

export const DEVICE_KEYS = SETTINGS_DEFS.filter((def) => def.device).map((def) => def.key);

export type Overrides = Record<string, unknown>;

export interface ValidationIssue {
  key: string;
  message: string;
}

export function validateOverrides(input: unknown): { overrides: Overrides; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  if (!isRecord(input)) {
    return { overrides: {}, issues: [{ key: "*", message: "配置必须是对象" }] };
  }
  const out: Overrides = {};
  for (const [key, value] of Object.entries(input)) {
    const def = SETTINGS_BY_KEY.get(key);
    if (!def) {
      issues.push({ key, message: "未知配置项" });
      continue;
    }
    const normalized = validateValue(def, value, issues);
    if (normalized !== undefined) out[key] = normalized;
  }

  const merged = mergeOverrides([out]);
  if (num(merged.report_interval_s) < num(merged.sample_interval_s)) {
    issues.push({ key: "report_interval_s", message: "完整快照周期不能小于采样周期" });
  }
  if (num(merged.heartbeat_interval_s) < 30) {
    issues.push({ key: "heartbeat_interval_s", message: "心跳周期过短" });
  }
  if (merged.sms_allowlist_enabled === true && Array.isArray(merged.sms_allowlist) && merged.sms_allowlist.length === 0) {
    // 允许保存空名单；运行时拒绝所有发送，并在后台显示明确原因。
  }
  return { overrides: out, issues };
}

function validateValue(def: SettingDef, value: unknown, issues: ValidationIssue[]): unknown {
  if (def.type === "int") {
    const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    if (!Number.isInteger(n)) {
      issues.push({ key: def.key, message: "必须是整数" });
      return undefined;
    }
    if (def.min !== undefined && n < def.min) {
      issues.push({ key: def.key, message: `不能小于 ${def.min}` });
      return undefined;
    }
    if (def.max !== undefined && n > def.max) {
      issues.push({ key: def.key, message: `不能大于 ${def.max}` });
      return undefined;
    }
    return n;
  }
  if (def.type === "bool") {
    if (typeof value !== "boolean") {
      issues.push({ key: def.key, message: "必须是布尔值" });
      return undefined;
    }
    return value;
  }
  if (def.type === "enum") {
    if (typeof value !== "string" || !def.options?.includes(value)) {
      issues.push({ key: def.key, message: `必须是 ${def.options?.join(" / ")} 之一` });
      return undefined;
    }
    return value;
  }
  if (def.type === "string") {
    if (typeof value !== "string" || value.length > 500) {
      issues.push({ key: def.key, message: "必须是不超过 500 字符的字符串" });
      return undefined;
    }
    return value;
  }
  if (def.type === "string_list") {
    if (!Array.isArray(value) || value.length > 200) {
      issues.push({ key: def.key, message: "必须是最多 200 项的数组" });
      return undefined;
    }
    const list: string[] = [];
    for (const item of value) {
      if (typeof item !== "string" || item.length > 64) {
        issues.push({ key: def.key, message: "每个号码必须是不超过 64 字符的字符串" });
        return undefined;
      }
      const trimmed = item.trim();
      if (trimmed && !list.includes(trimmed)) list.push(trimmed);
    }
    return list;
  }
  issues.push({ key: def.key, message: "不支持的配置类型" });
  return undefined;
}

export function mergeOverrides(scopes: Array<Overrides | null | undefined>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...DEFAULTS };
  for (const scope of scopes) {
    if (!scope) continue;
    for (const [key, value] of Object.entries(scope)) {
      if (SETTINGS_BY_KEY.has(key) && value !== undefined) merged[key] = value;
    }
  }
  return merged;
}

export function pickDeviceConfig(effective: Record<string, unknown>, realtimeUrl: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of DEVICE_KEYS) out[key] = effective[key];
  out.realtime_url = realtimeUrl;
  out.protocol_version = 2;
  return out;
}

export function diffOverrides(before: Overrides, after: Overrides): Array<{ key: string; before: unknown; after: unknown }> {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const out: Array<{ key: string; before: unknown; after: unknown }> = [];
  for (const key of keys) {
    const a = before[key];
    const b = after[key];
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ key, before: a, after: b });
  }
  return out;
}

export function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
