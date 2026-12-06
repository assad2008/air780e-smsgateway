-- Air780E 短信网关设备配置模板
-- 复制本文件后填写真实值。不要把真实令牌提交到公开仓库。
return {
    -- 设备身份：必须与后台登记的设备 ID 一致
    device_id = "air780e-001",

    -- Worker 地址，不要以斜杠结尾
    api_base = "https://airsms.pubapp.dev",

    -- 后台创建/轮换设备时显示的令牌
    device_token = "REPLACE_WITH_DEVICE_TOKEN",

    -- 可选：启用 HMAC 时填写后台显示的 device_secret。
    -- 留空或删除此行表示只使用设备令牌。
    device_secret = nil,

    -- 出厂默认值；设备启动后会从 Worker 拉取有效配置并持久化。
    -- 首次联网前使用以下值。
    sample_interval_s = 30,
    heartbeat_interval_s = 120,
    report_interval_s = 600,
    inventory_interval_s = 86400,
    online_check_s = 60,
    fallback_poll_s = 15,
    event_merge_window_s = 5,
    http_timeout_ms = 30000,
    task_lease_s = 300,
    realtime_enabled = true,
    realtime_url = "wss://airsms.pubapp.dev/device/ws",

    sms_max_ascii_bytes = 160,
    sms_max_ucs2_units = 70,
    sms_allow_unicode = true,
    sms_allowlist_enabled = false,
    sms_allowlist = {},
    queue_warn_depth = 20,
    storage_reserve_bytes = 8192,
    collect_timeout_s = 120,
    log_level = "info",

    -- 可选：专网卡 APN。普通公网卡留空。
    apn = nil,
}
