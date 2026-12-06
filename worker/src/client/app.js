(function () {
  "use strict";

  const $ = (sel, root) => (root || document).querySelector(sel);
  const state = {
    me: null,
    meta: null,
    route: "overview",
    tz: localStorage.getItem("airsms_tz") || "Asia/Shanghai",
    loginShown: false,
    renderSeq: 0,
    overview: null,
    modalStack: [],
  };

  const ICONS = {
    overview: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>',
    inbox: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
    outbox: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
    devices: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    notifications: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
    monitor: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>',
    archive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>',
    fota: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
    audit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
    search: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    plus: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    copy: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    history: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/></svg>',
  };

  const NAV = [
    {
      label: "日常运营",
      items: [
        { id: "overview", label: "设备概览" },
        { id: "inbox", label: "收件箱" },
        { id: "outbox", label: "发送记录" },
      ],
    },
    {
      label: "网关管理",
      items: [
        { id: "devices", label: "设备管理" },
        { id: "settings", label: "系统配置" },
        { id: "notifications", label: "通知与回调" },
        { id: "monitor", label: "监控大盘" },
        { id: "archive", label: "归档与清除" },
        { id: "fota", label: "固件升级" },
        { id: "audit", label: "审计日志" },
      ],
    },
  ];

  const STATUS_LABELS = {
    pending: ["待领取", "badge-muted"],
    leased: ["已领取", "badge-info"],
    sending: ["发送中", "badge-warn"],
    sent: ["模组已提交", "badge-info"],
    delivered: ["已送达", "badge-ok"],
    unknown: ["结果未知", "badge-unknown"],
    failed: ["失败", "badge-bad"],
    canceled: ["已取消", "badge-muted"],
    received: ["已接收", "badge-ok"],
  };

  const EVENT_LABELS = {
    sms_in: "收到短信",
    task_sent: "模组已提交",
    task_delivered: "已送达",
    task_failed: "发送失败",
    task_unknown: "结果未知",
    device_offline: "设备离线",
    device_online: "设备恢复",
  };

  const CHANNEL_LABELS = {
    telegram: "Telegram",
    wecom: "企业微信",
    dingtalk: "钉钉",
    email: "邮件",
  };

  const SETTING_GROUP_LABELS = {
    device: "设备与采集",
    comm: "通信与任务",
    sms: "短信与队列",
    callback: "回调与通知",
    monitor: "监控与界面",
    archive: "归档与升级",
    identity: "身份与运维",
  };

  const TASK_STATUSES = ["pending", "leased", "sending", "sent", "delivered", "unknown", "failed", "canceled"];

  function el(tag, attrs) {
    const node = document.createElement(tag);
    const a = attrs || {};
    Object.keys(a).forEach((key) => {
      const value = a[key];
      if (value === null || value === undefined || value === false) return;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = String(value);
      else if (key === "html") node.innerHTML = value;
      else if (key === "dataset") Object.assign(node.dataset, value);
      else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
      else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
      else if (key === "checked" || key === "disabled" || key === "selected" || key === "value" || key === "readOnly") node[key] = value;
      else node.setAttribute(key, String(value));
    });
    for (let i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }

  function append(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach((item) => append(node, item));
      return;
    }
    if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }

  function frag() {
    const f = document.createDocumentFragment();
    for (let i = 0; i < arguments.length; i++) append(f, arguments[i]);
    return f;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
    return node;
  }

  function icon(name, cls) {
    return el("span", { class: cls || "ico", html: ICONS[name] || "", "aria-hidden": "true" });
  }

  function toast(message, bad) {
    const box = $("#toast");
    box.textContent = message;
    box.classList.toggle("bad", !!bad);
    box.classList.add("show");
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => box.classList.remove("show"), 3200);
  }

  function errorText(err) {
    if (!err) return "未知错误";
    if (err.data && err.data.error) {
      const d = err.data.error;
      if (d.detail) {
        if (Array.isArray(d.detail)) return d.detail.map((x) => `${x.key || ""} ${x.message || ""}`).join("；");
        if (typeof d.detail === "object") return `${d.message || d.code}（${JSON.stringify(d.detail)}）`;
      }
      return d.message || d.code || err.message;
    }
    return err.message || String(err);
  }

  async function api(path, options) {
    const opts = options || {};
    const headers = Object.assign({ Accept: "application/json" }, opts.headers || {});
    let body;
    if (opts.rawBody !== undefined) body = opts.rawBody;
    else if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, {
      method: opts.method || "GET",
      headers,
      body,
      signal: AbortSignal.timeout ? AbortSignal.timeout(opts.timeout || 30000) : undefined,
      cache: "no-store",
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
    }
    if (res.status === 401) {
      showLogin();
      const e = new Error("需要登录");
      e.status = 401;
      e.data = data;
      throw e;
    }
    if (!res.ok) {
      const e = new Error((data && data.error && (data.error.message || data.error.code)) || `HTTP ${res.status}`);
      e.status = res.status;
      e.data = data;
      throw e;
    }
    return data;
  }

  function fmtTime(ts, withYear) {
    if (!ts) return "—";
    try {
      const opts = {
        timeZone: state.tz,
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      };
      if (withYear !== false) opts.year = "numeric";
      return new Intl.DateTimeFormat("zh-CN", opts).format(new Date(Number(ts) * 1000));
    } catch {
      return new Date(Number(ts) * 1000).toISOString();
    }
  }

  function fmtDay(ts) {
    if (!ts) return "—";
    try {
      return new Intl.DateTimeFormat("zh-CN", { timeZone: state.tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Number(ts) * 1000));
    } catch {
      return new Date(Number(ts) * 1000).toISOString().slice(0, 10);
    }
  }

  function ago(ts) {
    if (!ts) return "从未";
    const diff = Math.max(0, Math.floor(Date.now() / 1000) - Number(ts));
    if (diff < 10) return "刚刚";
    if (diff < 60) return `${diff} 秒前`;
    if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
    return `${Math.floor(diff / 86400)} 天前`;
  }

  function number(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
  }

  function fmtNumber(value) {
    return new Intl.NumberFormat("zh-CN").format(number(value));
  }

  function fmtBytes(value) {
    const n = number(value);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  function fmtUptime(seconds) {
    if (seconds === undefined || seconds === null) return "—";
    const s = number(seconds);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}天 ${h}小时`;
    if (h > 0) return `${h}小时 ${m}分`;
    return `${m}分钟`;
  }

  const CARRIER_NAMES = {
    "46000": ["中国移动", "移动"],
    "46002": ["中国移动", "移动"],
    "46004": ["中国移动", "移动"],
    "46007": ["中国移动", "移动"],
    "46008": ["中国移动", "移动"],
    "46020": ["中国移动", "移动"],
    "46001": ["中国联通", "联通"],
    "46006": ["中国联通", "联通"],
    "46009": ["中国联通", "联通"],
    "46003": ["中国电信", "电信"],
    "46005": ["中国电信", "电信"],
    "46011": ["中国电信", "电信"],
    "46015": ["中国广电", "广电"],
  };

  function carrierInfo(plmn) {
    const digits = String(plmn === null || plmn === undefined ? "" : plmn).replace(/\D/g, "");
    if (digits.length < 5) return null;
    const key = digits.slice(0, 5);
    const hit = CARRIER_NAMES[key];
    return hit ? { name: hit[0], short: hit[1], plmn: key } : null;
  }

  function simStateLabel(value) {
    const map = { ready: "就绪", absent_or_locked: "缺卡或锁卡", unknown: "未知" };
    return map[value] || value || "—";
  }

  function badge(label, kind) {
    return el("span", { class: `badge ${kind || "badge-muted"}`, text: label });
  }

  function statusBadge(status) {
    const item = STATUS_LABELS[status] || [status || "未知", "badge-muted"];
    return badge(item[0], item[1]);
  }

  function callbackBadge(status) {
    if (!status) return el("span", { class: "muted small", text: "—" });
    const map = {
      pending: ["待投递", "badge-warn"],
      in_flight: ["投递中", "badge-info"],
      delivered: ["已送达", "badge-ok"],
      exhausted: ["待补投", "badge-bad"],
    };
    const item = map[status] || [status, "badge-muted"];
    return badge(item[0], item[1]);
  }

  function dot(online) {
    return el("span", { class: `dot ${online ? "dot-online" : "dot-offline"}`, title: online ? "在线" : "离线" });
  }

  function statCard(label, value, foot, options) {
    const opts = typeof options === "boolean" ? { accent: options } : (options || {});
    const cls = ["stat-card"];
    if (opts.accent) cls.push("accent");
    if (opts.tone) cls.push(opts.tone);
    if (opts.onClick) cls.push("clickable");
    return el("div", { class: cls.join(" "), onclick: opts.onClick },
      el("div", { class: "stat-label", text: label }),
      el("div", { class: "stat-value", text: value }),
      foot ? el("div", { class: "stat-foot", text: foot }) : null,
    );
  }

  function card(title, body, actions, subtitle) {
    const head = el("div", { class: "card-head" },
      el("div", { class: "inline" },
        el("h2", { text: title }),
        subtitle ? el("span", { class: "card-head-sub", text: subtitle }) : null,
      ),
      actions ? el("div", { class: "actions" }, actions) : null,
    );
    return el("div", { class: "card" }, head, body);
  }

  function kvGrid(pairs) {
    const box = el("div", { class: "kv-2" });
    pairs.forEach((pair) => {
      if (!pair) return;
      const [label, value] = pair;
      box.appendChild(el("div", { class: "kv-item" },
        el("div", { class: "kv-label", text: label }),
        el("div", { class: "kv-val" }, value === null || value === undefined || value === "" ? "—" : value),
      ));
    });
    return box;
  }

  function kvList(pairs) {
    const dl = el("dl", { class: "kv" });
    pairs.forEach((pair) => {
      if (!pair) return;
      const [key, value] = pair;
      append(dl, frag(el("dt", { text: key }), el("dd", {}, value === null || value === undefined || value === "" ? "—" : value)));
    });
    return dl;
  }

  function jsonBlock(value) {
    const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
    return el("pre", { class: "code-block", text });
  }

  function foldSection(title, content, open) {
    return el("details", { class: "fold", ...(open ? { open: true } : {}) },
      el("summary", { text: title }),
      content,
    );
  }

  function switchInput(checked, label, onChange, disabled) {
    const input = el("input", { type: "checkbox", checked: !!checked, disabled: !!disabled });
    if (onChange) input.addEventListener("change", () => onChange(input.checked, input));
    const wrap = el("label", { class: "switch" },
      input,
      el("span", { class: "switch-track" }),
      label ? el("span", { text: label }) : null,
    );
    return { wrap, input };
  }

  function searchInput(placeholder, value, onSubmit, onInput) {
    const input = el("input", { type: "text", placeholder, value: value || "", autocomplete: "off" });
    const clearBtn = el("button", {
      class: `search-clear${value ? "" : " hidden"}`,
      type: "button",
      title: "清空",
      text: "✕",
      onclick: () => {
        input.value = "";
        clearBtn.classList.add("hidden");
        if (onInput) onInput("");
        if (onSubmit) onSubmit("");
        input.focus();
      },
    });
    input.addEventListener("input", () => {
      clearBtn.classList.toggle("hidden", !input.value);
      if (onInput) onInput(input.value);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && onSubmit) {
        event.preventDefault();
        onSubmit(input.value.trim());
      }
    });
    const wrap = el("div", { class: "search-box" },
      el("span", { class: "search-ico", html: ICONS.search, "aria-hidden": "true" }),
      input,
      clearBtn,
    );
    return { wrap, input };
  }

  function loadingNode(message) {
    return el("div", { class: "loading" }, el("span", { class: "spinner" }), message || "正在加载…");
  }

  function emptyNode(message) {
    return el("div", { class: "empty", text: message || "暂无记录" });
  }

  function errorNode(err, retry) {
    return el("div", { class: "card" },
      el("div", { class: "card-body" },
        el("div", { class: "notice notice-bad", text: `读取失败：${errorText(err)}` }),
        retry ? el("button", { class: "btn", type: "button", onclick: retry, text: "重试" }) : null,
      ),
    );
  }

  function setTitle(title, subtitle) {
    $("#pageTitle").textContent = title;
    $("#pageSubtitle").textContent = subtitle || "";
    document.title = `${title} · AirSMS`;
  }

  function renderNav(active) {
    const nav = clear($("#nav"));
    NAV.forEach((group) => {
      nav.appendChild(el("div", { class: "nav-group-label", text: group.label }));
      group.items.forEach((item) => {
        nav.appendChild(el("a", {
          href: `#/${item.id}`,
          class: active === item.id ? "active" : "",
          onclick: () => closeNav(),
        }, icon(item.id), el("span", { text: item.label })));
      });
    });
    const logoutBtn = $("#logoutBtn");
    if (logoutBtn) logoutBtn.classList.toggle("hidden", !state.me);
  }

  function parseHash() {
    const raw = location.hash.replace(/^#\/?/, "");
    const [path, qs] = raw.split("?");
    return { id: path || "overview", params: new URLSearchParams(qs || "") };
  }

  function go(id, params) {
    const qs = params ? params.toString() : "";
    location.hash = `#/${id}${qs ? `?${qs}` : ""}`;
  }

  function closeNav() {
    document.body.classList.remove("nav-open");
    $("#scrim").hidden = true;
    $("#menuBtn").setAttribute("aria-expanded", "false");
  }

  function toggleNav() {
    const open = !document.body.classList.contains("nav-open");
    document.body.classList.toggle("nav-open", open);
    $("#scrim").hidden = !open;
    $("#menuBtn").setAttribute("aria-expanded", String(open));
  }

  /* Stacked Modal Engine */
  function modal(options) {
    const root = $("#modalRoot");
    let closed = false;
    const zIndex = 80 + state.modalStack.length * 2;
    const sizeClass = options.wide || options.size === "wide" ? " wide" : (options.size === "sm" ? " sm" : "");

    const wrap = el("div", { class: "modal", style: { zIndex: String(zIndex) } });
    const backdrop = el("div", { class: "modal-backdrop" });
    const panel = el("div", { class: `modal-panel${sizeClass}`, role: "dialog", "aria-modal": "true" });

    const entry = {
      sticky: !!options.sticky,
      close: () => {
        if (closed) return;
        closed = true;
        wrap.remove();
        const idx = state.modalStack.indexOf(entry);
        if (idx >= 0) state.modalStack.splice(idx, 1);
        if (!state.modalStack.length) document.body.style.overflow = "";
        if (options.onClose) options.onClose();
      },
    };

    backdrop.addEventListener("click", () => { if (!options.sticky) entry.close(); });

    const titleEl = el("h2", { text: options.title || "" });
    const subEl = el("div", { class: `muted small${options.subtitle ? "" : " hidden"}`, text: options.subtitle || "" });
    const head = el("div", { class: "modal-head" },
      el("div", { style: { minWidth: "0" } }, titleEl, subEl),
      el("button", { class: "icon-btn close", type: "button", "aria-label": "关闭", onclick: entry.close, html: ICONS.close }),
    );
    const bodyEl = el("div", { class: "modal-body" });
    append(bodyEl, options.body);
    const footEl = el("div", { class: "modal-foot hidden" });

    function setActions(list) {
      clear(footEl);
      const items = (list || []).filter(Boolean);
      if (!items.length) {
        footEl.classList.add("hidden");
        return;
      }
      footEl.classList.remove("hidden");
      items.forEach((action) => {
        if (action instanceof Node) {
          footEl.appendChild(action);
          return;
        }
        if (action.spacer) {
          footEl.appendChild(el("div", { class: "grow" }));
          return;
        }
        const btn = el("button", {
          class: `btn ${action.kind || ""}`,
          type: "button",
          disabled: action.disabled,
          onclick: async () => {
            if (action.onClick) {
              btn.disabled = true;
              try {
                const result = await action.onClick(entry.close, panel);
                if (result === false) return;
              } finally {
                if (!closed) btn.disabled = !!action.disabled;
              }
            }
            if (action.close !== false) entry.close();
          },
          text: action.label,
        });
        footEl.appendChild(btn);
      });
    }

    setActions(options.actions);
    panel.appendChild(head);
    panel.appendChild(bodyEl);
    panel.appendChild(footEl);
    wrap.appendChild(backdrop);
    wrap.appendChild(panel);
    root.appendChild(wrap);
    state.modalStack.push(entry);
    document.body.style.overflow = "hidden";

    return {
      close: entry.close,
      panel,
      body: bodyEl,
      foot: footEl,
      root: wrap,
      setTitle: (t, s) => {
        titleEl.textContent = t;
        subEl.textContent = s || "";
        subEl.classList.toggle("hidden", !s);
      },
      setActions,
    };
  }

  function confirmDialog(title, message, options) {
    const opts = options || {};
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        resolve(value);
      };
      modal({
        title,
        size: "sm",
        body: typeof message === "string"
          ? el("div", { class: opts.danger ? "notice notice-bad" : "notice", text: message })
          : message,
        actions: [
          { label: opts.cancelLabel || "取消", onClick: () => finish(false) },
          { label: opts.confirmLabel || "确认", kind: opts.danger ? "btn-danger" : "btn-primary", onClick: () => finish(true) },
        ],
        onClose: () => finish(false),
      });
    });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("已复制到剪贴板");
    } catch {
      const ta = el("textarea", { value: text, style: { position: "fixed", opacity: "0" } });
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      toast("已复制到剪贴板");
    }
  }

  function showTokenModal(title, token, extra) {
    modal({
      title,
      subtitle: "只显示一次，请立即保存到安全位置",
      body: el("div", {},
        el("div", { class: "notice notice-warn", text: "关闭此窗口后将无法再次查看完整令牌。" }),
        el("div", { class: "field" },
          el("label", { text: "设备令牌" }),
          el("div", { class: "inline" },
            el("input", { type: "text", value: token, readOnly: true, class: "mono", style: { flex: "1" } }),
            el("button", { class: "btn", type: "button", onclick: () => copyText(token), text: "复制" }),
          ),
        ),
        extra || null,
      ),
      actions: [{ label: "我已保存", kind: "btn-primary" }],
    });
  }

  async function showLogin() {
    if (state.loginShown) return;
    state.loginShown = true;
    let info = { password: true, access: false, token_fallback: false };
    try { info = await fetch("/api/admin/auth-info", { cache: "no-store" }).then((r) => r.json()); } catch { /* ignore */ }

    if (!info.password) {
      return modal({
        title: "需要 Cloudflare Access 登录",
        subtitle: "管理后台由 Cloudflare Access 保护",
        size: "sm",
        body: el("div", {},
          el("div", { class: "notice", text: "请先在 Cloudflare Access 完成登录，然后刷新本页。设备和业务 API 不经过 Access。" }),
          info.access ? null : el("div", { class: "notice notice-warn", text: "当前 Worker 尚未配置 ACCESS_AUD / ACCESS_TEAM_DOMAIN，请检查部署变量。" }),
        ),
        actions: [
          { label: "关闭", onClick: () => { state.loginShown = false; } },
          { label: "刷新", kind: "btn-primary", onClick: () => location.reload() },
        ],
        sticky: true,
        onClose: () => { state.loginShown = false; },
      });
    }

    const username = el("input", { type: "text", autocomplete: "username", value: "admin" });
    const password = el("input", { type: "password", autocomplete: "current-password", placeholder: "输入管理员密码" });
    const error = el("div", { class: "notice notice-bad hidden" });
    const submit = async (close) => {
      error.classList.add("hidden");
      if (!username.value.trim() || !password.value) {
        error.textContent = "请输入用户名和密码";
        error.classList.remove("hidden");
        return false;
      }
      try {
        await api("/api/admin/login", { method: "POST", body: { username: username.value.trim(), password: password.value } });
        state.loginShown = false;
        close();
        toast("登录成功");
        bootstrap();
        return false;
      } catch (err) {
        error.textContent = `登录失败：${errorText(err)}`;
        error.classList.remove("hidden");
        password.focus();
        password.select();
        return false;
      }
    };
    const m = modal({
      title: "管理员登录",
      subtitle: info.access ? "边缘已通过 Cloudflare Access；请输入后台账号密码" : "请输入管理后台账号密码",
      size: "sm",
      body: el("form", {
        onsubmit: (event) => { event.preventDefault(); submit(m.close); },
      },
        el("div", { class: "field" }, el("label", { text: "用户名" }), username),
        el("div", { class: "field" }, el("label", { text: "密码" }), password),
        error,
      ),
      actions: [
        { label: "取消", onClick: () => { state.loginShown = false; } },
        { label: "登录", kind: "btn-primary", onClick: (close) => submit(close) },
      ],
      sticky: true,
      onClose: () => { state.loginShown = false; },
    });
    setTimeout(() => password.focus(), 50);
  }

  async function bootstrap() {
    try {
      const [me, meta] = await Promise.all([api("/api/admin/me"), api("/api/admin/meta")]);
      state.me = me;
      state.meta = meta;
      const version = $("#sideVersion");
      if (version) version.textContent = `v0.1.0 · ${me.principal}`;
      renderNav(state.route);
      await renderRoute();
    } catch (err) {
      if (err.status === 401) return;
      const content = $("#content");
      clear(content).appendChild(errorNode(err, bootstrap));
    }
  }

  async function renderRoute() {
    const { id, params } = parseHash();
    state.route = id;
    renderNav(id);
    const seq = ++state.renderSeq;
    const content = $("#content");
    const refreshBtn = $("#refreshBtn");
    if (refreshBtn) refreshBtn.classList.add("spinning");
    // Cleanup any sticky savebar from settings view
    const oldBar = $("#stickySaveBar");
    if (oldBar) oldBar.remove();

    const routes = {
      overview: renderOverview,
      inbox: renderInbox,
      outbox: renderOutbox,
      devices: renderDevices,
      settings: renderSettings,
      notifications: renderNotifications,
      monitor: renderMonitor,
      archive: renderArchive,
      fota: renderFota,
      audit: renderAudit,
    };
    const fn = routes[id] || renderOverview;
    clear(content).appendChild(loadingNode());
    try {
      const node = await fn(params);
      if (seq !== state.renderSeq) return;
      clear(content);
      append(content, node);
      content.focus({ preventScroll: true });
    } catch (err) {
      if (seq !== state.renderSeq) return;
      clear(content).appendChild(errorNode(err, renderRoute));
    } finally {
      if (refreshBtn) refreshBtn.classList.remove("spinning");
    }
  }

  async function ensureMeta(force) {
    if (!state.meta || force) state.meta = await api("/api/admin/meta");
    return state.meta;
  }

  function deviceOptions(selected, includeAll, allLabel, onChange) {
    const select = el("select", { style: { width: "auto", minWidth: "150px", maxWidth: "240px" } });
    if (includeAll) select.appendChild(el("option", { value: "", text: allLabel || "全部设备" }));
    const devices = state.meta ? state.meta.devices : [];
    devices.forEach((d) => select.appendChild(el("option", { value: d.id, text: d.name, selected: selected === d.id })));
    if (onChange) select.addEventListener("change", () => onChange(select.value));
    return select;
  }

  function groupOptions(selected, includeAll, allLabel) {
    const select = el("select", {});
    if (includeAll) select.appendChild(el("option", { value: "", text: allLabel || "全部分组" }));
    (state.meta ? state.meta.groups : []).forEach((g) => select.appendChild(el("option", { value: g.id, text: g.name, selected: selected === g.id })));
    return select;
  }

  function tableWrap(headers, rows, options) {
    const opts = options || {};
    const table = el("table");
    const thead = el("thead");
    const tr = el("tr");
    headers.forEach((h) => tr.appendChild(el("th", { text: h })));
    thead.appendChild(tr);
    table.appendChild(thead);
    const tbody = el("tbody");
    if (!rows.length) {
      tbody.appendChild(el("tr", {}, el("td", { colspan: headers.length }, emptyNode(opts.empty || "暂无记录"))));
    } else {
      rows.forEach((row, index) => {
        const rowEl = el("tr", { class: opts.onRowClick ? "clickable" : "" });
        row.forEach((cell) => rowEl.appendChild(el("td", {}, cell)));
        if (opts.onRowClick) {
          rowEl.addEventListener("click", () => opts.onRowClick(row, index));
        }
        tbody.appendChild(rowEl);
      });
    }
    table.appendChild(tbody);
    return el("div", { class: "table-wrap" }, table);
  }

  /* ==================== GLOBAL SEND SMS MODAL ==================== */
  async function openSendSmsModal(prefill) {
    const opts = prefill || {};
    await ensureMeta();
    let devices = (state.overview && state.overview.devices) || [];
    if (!devices.length && state.meta && state.meta.devices) {
      devices = state.meta.devices.map((d) => ({ id: d.id, name: d.name, active: !!d.active, online: null }));
    }
    const active = devices.filter((d) => d.active !== false);
    if (!active.length) {
      modal({
        title: "发送短信",
        size: "sm",
        body: el("div", { class: "notice notice-warn", text: "当前没有启用中的设备。请先到「设备管理」登记设备。" }),
        actions: [
          { label: "取消" },
          { label: "去设备管理", kind: "btn-primary", onClick: () => go("devices") },
        ],
      });
      return;
    }

    const deviceSelect = el("select", {});
    active.forEach((d) => {
      const suffix = d.online === true ? "（在线）" : d.online === false ? "（离线）" : "";
      deviceSelect.appendChild(el("option", { value: d.id, text: `${d.name}${suffix}`, selected: opts.deviceId === d.id }));
    });
    const to = el("input", { type: "text", value: opts.to || "", placeholder: "+8613800000000", autocomplete: "off" });
    const content = el("textarea", { rows: 4, value: opts.content || "", placeholder: "输入短信正文（单段 ASCII 160 字节或 Unicode 70 字符）" });
    const key = el("input", { type: "text", value: `ui-${Date.now().toString(36)}` });
    const callback = el("input", { type: "text", placeholder: "留空使用默认回调地址" });
    const counter = el("div", { class: "muted small num" });
    const errBox = el("div", { class: "notice notice-bad hidden" });

    // Load registered callback endpoints silently for quick selection
    const cbQuick = el("select", { style: { marginBottom: "6px" } }, el("option", { value: "", text: "使用默认回调 / 手动输入" }));
    api("/api/admin/callback-endpoints").then((res) => {
      (res.items || []).forEach((ep) => {
        cbQuick.appendChild(el("option", { value: ep.url, text: ep.label ? `${ep.label} (${ep.url})` : ep.url }));
      });
    }).catch(() => {});
    cbQuick.addEventListener("change", () => { if (cbQuick.value) callback.value = cbQuick.value; });

    const updateCounter = () => {
      const value = content.value;
      const bytes = new TextEncoder().encode(value).length;
      const unicode = /[^\x00-\x7F]/.test(value);
      const segs = value.length ? (unicode ? Math.ceil(value.length / 70) : Math.ceil(bytes / 160)) : 0;
      counter.textContent = `${value.length} 字 · UTF-8 ${bytes} 字节 · ${unicode ? "Unicode" : "ASCII"} · 预计 ${segs} 段`;
    };
    content.addEventListener("input", updateCounter);
    updateCounter();

    const doSend = async (close) => {
      errBox.classList.add("hidden");
      if (!to.value.trim()) {
        errBox.textContent = "请输入接收号码";
        errBox.classList.remove("hidden");
        to.focus();
        return false;
      }
      if (!content.value) {
        errBox.textContent = "请输入短信正文";
        errBox.classList.remove("hidden");
        content.focus();
        return false;
      }
      try {
        const payload = {
          device_id: deviceSelect.value,
          to: to.value.trim(),
          content: content.value,
          idempotency_key: key.value.trim() || `ui-${Date.now().toString(36)}`,
        };
        if (callback.value.trim()) payload.callback_url = callback.value.trim();
        const data = await api("/api/admin/send", { method: "POST", body: payload });
        toast(`短信已入队（${data.task_id}）`);
        close();
        if (state.route === "overview" || state.route === "outbox") renderRoute();
        return false;
      } catch (err) {
        errBox.textContent = errorText(err);
        errBox.classList.remove("hidden");
        return false;
      }
    };

    const m = modal({
      title: opts.title || "发送短信",
      subtitle: "任务入队后，设备在线时将自动领取发送",
      body: el("form", { onsubmit: (e) => { e.preventDefault(); doSend(m.close); } },
        el("div", { class: "form-row" },
          el("div", { class: "field" }, el("label", { text: "发送设备" }), deviceSelect),
          el("div", { class: "field" }, el("label", { text: "接收号码" }), to),
        ),
        el("div", { class: "field" },
          el("label", { text: "短信正文" }),
          content,
          counter,
        ),
        foldSection("高级选项（幂等键 / 回调地址）", el("div", {},
          el("div", { class: "field" },
            el("label", { text: "幂等键" }),
            key,
            el("div", { class: "help", text: "业务重试复用原键可避免重复发送；内容变化将返回 409。" }),
          ),
          el("div", { class: "field" },
            el("label", { text: "回调地址（可选）" }),
            cbQuick,
            callback,
          ),
        )),
        el("div", { style: { marginTop: "10px" } }, errBox),
      ),
      actions: [
        { label: "取消" },
        { label: "立即发送", kind: "btn-primary", onClick: (close) => doSend(close) },
      ],
    });
    setTimeout(() => (opts.to ? content : to).focus(), 50);
  }

  /* ==================== OVERVIEW ==================== */
  async function renderOverview() {
    setTitle("设备概览", "实时在线状态、设备信号与近期收发动态");
    const data = await api("/api/admin/overview");
    state.overview = data;
    const totals = data.totals || {};
    const anomalies = number(totals.failed_today) + number(totals.unknown_today);
    const cbTotal = number(totals.callback_pending) + number(totals.callback_exhausted);

    const statGrid = el("div", { class: "stat-grid" },
      statCard("在线设备", `${fmtNumber(totals.online)} / ${fmtNumber(totals.devices)}`, "点击管理全部设备", { accent: true, onClick: () => go("devices") }),
      statCard("待发任务", fmtNumber(totals.pending_tasks), "pending / leased / sending", { onClick: () => go("outbox", new URLSearchParams({ status: "pending" })) }),
      statCard("今日收件", fmtNumber(totals.received_today), "UTC 自然日入站", { onClick: () => go("inbox") }),
      statCard("今日发送", fmtNumber(totals.sent_today), "入队任务总数", { onClick: () => go("outbox") }),
      statCard("今日异常", fmtNumber(anomalies), `失败 ${fmtNumber(totals.failed_today)} · 未知 ${fmtNumber(totals.unknown_today)}`, { tone: anomalies > 0 ? "bad" : "", onClick: () => go("outbox", new URLSearchParams({ status: "failed" })) }),
      statCard("回调积压", fmtNumber(cbTotal), `待投 ${fmtNumber(totals.callback_pending)} · 待补投 ${fmtNumber(totals.callback_exhausted)}`, { tone: cbTotal > 0 ? "warn" : "", onClick: () => go("notifications", new URLSearchParams({ tab: "callbacks" })) }),
    );

    const deviceGrid = el("div", { class: "device-grid" });
    if (!data.devices.length) {
      deviceGrid.appendChild(emptyNode("还没有设备。点击右上角「添加设备」登记第一台 Air780E。"));
    } else {
      data.devices.forEach((device) => deviceGrid.appendChild(deviceCard(device)));
    }

    const devicesCard = card(
      "设备状态",
      el("div", { class: "card-body" }, deviceGrid),
      frag(
        el("button", { class: "btn btn-sm", type: "button", onclick: addDeviceModal, text: "添加设备" }),
        el("a", { href: "#/devices", class: "btn btn-sm btn-ghost", text: "管理全部" }),
      ),
      data.devices.length ? "点击卡片查看完整详情" : "",
    );

    const recentTasks = card(
      "最近发送",
      data.recent_tasks.length ? tableWrap(
        ["时间", "接收号码", "内容", "状态"],
        data.recent_tasks.map((t) => [
          el("span", { class: "nowrap num small muted", text: fmtTime(t.created_at, false) }),
          el("div", {},
            el("div", { class: "mono small primary", text: t.recipient }),
            el("div", { class: "cell-sub", text: t.device_name || t.device_id }),
          ),
          el("div", { class: "msg-preview", text: t.content }),
          statusBadge(t.status),
        ]),
        { onRowClick: (_, idx) => openMessageModal({ ...data.recent_tasks[idx], direction: "out" }) },
      ) : emptyNode("暂无发送记录"),
      el("a", { href: "#/outbox", class: "btn btn-sm btn-ghost", text: "查看全部" }),
    );

    const recentMessages = card(
      "最近收件",
      data.recent_messages.length ? tableWrap(
        ["时间", "发送号码", "内容"],
        data.recent_messages.map((m) => [
          el("span", { class: "nowrap num small muted", text: fmtTime(m.created_at, false) }),
          el("div", {},
            el("div", { class: "mono small primary", text: m.sender }),
            el("div", { class: "cell-sub", text: m.device_name || m.device_id }),
          ),
          el("div", { class: "msg-preview-wide", text: m.content }),
        ]),
        { onRowClick: (_, idx) => openMessageModal({ ...data.recent_messages[idx], direction: "in" }) },
      ) : emptyNode("暂无收件记录"),
      el("a", { href: "#/inbox", class: "btn btn-sm btn-ghost", text: "查看全部" }),
    );

    return frag(
      statGrid,
      devicesCard,
      el("div", { class: "grid grid-2" }, recentTasks, recentMessages),
    );
  }

  function deviceCard(device) {
    const status = device.status || {};
    const inv = device.inventory || {};
    const applied = device.config ? device.config.applied_revision : 0;
    const desired = device.config ? device.config.desired_revision : 0;
    const synced = applied === desired;
    const simHome = carrierInfo(inv.sim_home_plmn || `${inv.sim_home_mcc || ""}${inv.sim_home_mnc || ""}`);

    return el("div", { class: "device-card", onclick: () => openDeviceModal(device.id) },
      el("div", { class: "device-card-head" },
        dot(device.online),
        el("div", { class: "grow" },
          el("div", { class: "device-card-name", text: device.name }),
          el("div", { class: "device-card-id mono", text: `${device.id} · ${device.group_name || device.group_id}` }),
        ),
        device.online ? badge("在线", "badge-ok") : badge("离线", "badge-muted"),
      ),
      el("div", { class: "device-metrics" },
        metric("CSQ", status.csq === null || status.csq === undefined ? "—" : status.csq),
        metric("RSRP", status.rsrp_dbm === null || status.rsrp_dbm === undefined ? "—" : `${status.rsrp_dbm} dBm`),
        metric("VBAT", status.voltage_mv ? `${status.voltage_mv} mV` : "—"),
        metric("待发", String(device.pending_tasks || 0)),
        metric("队列", String(status.queue_depth || 0)),
        metric("SIM", [simStateLabel(inv.sim_state), simHome ? simHome.short : ""].filter(Boolean).join(" ")),
      ),
      el("div", { class: "device-card-foot" },
        el("span", { text: `最近联系 ${ago(device.last_seen)}` }),
        el("span", { class: synced ? "" : "muted", text: `配置 r${applied}/${desired}` }),
      ),
      el("div", { class: "device-card-actions" },
        el("button", {
          class: "btn btn-xs btn-primary",
          type: "button",
          onclick: (e) => { e.stopPropagation(); openSendSmsModal({ deviceId: device.id }); },
          text: "发短信",
        }),
        el("button", {
          class: "btn btn-xs",
          type: "button",
          onclick: (e) => { e.stopPropagation(); collectDevice(device.id); },
          text: "立即采集",
        }),
        el("button", {
          class: "btn btn-xs btn-ghost",
          type: "button",
          style: { marginLeft: "auto" },
          onclick: (e) => { e.stopPropagation(); openDeviceModal(device.id); },
          text: "详情 →",
        }),
      ),
    );
  }

  function metric(label, value) {
    return el("div", {}, el("div", { class: "metric-label", text: label }), el("div", { class: "metric-value", text: value }));
  }

  async function collectDevice(deviceId) {
    try {
      await api(`/api/admin/devices/${encodeURIComponent(deviceId)}/collect`, { method: "POST" });
      toast("已请求设备立即采集快照");
      return true;
    } catch (err) {
      toast(errorText(err), true);
      return false;
    }
  }

  /* ==================== DEVICE DETAIL MODAL ==================== */
  async function openDeviceModal(deviceId) {
    const m = modal({
      title: "设备详情",
      subtitle: deviceId,
      size: "wide",
      body: loadingNode("正在加载设备详情…"),
      actions: [{ label: "关闭" }],
    });
    try {
      const data = await api(`/api/admin/devices/${encodeURIComponent(deviceId)}`);
      const device = data.device;
      const inv = data.inventory || {};
      const status = (data.latest_status && data.latest_status.values) || {};
      const cfg = data.config || {};

      const simHome = carrierInfo(inv.sim_home_plmn || `${inv.sim_home_mcc || ""}${inv.sim_home_mnc || ""}`);
      const serving = carrierInfo(status.operator || inv.operator);
      const simSlot = inv.sim_slot === 0 || inv.sim_slot === 1 ? `SIM ${inv.sim_slot + 1}` : "—";
      const simState = status.sim_state || inv.sim_state;
      const simRoaming = status.sim_roaming !== undefined && status.sim_roaming !== null ? status.sim_roaming : inv.sim_roaming;
      const roamingText = simRoaming === true ? "是" : simRoaming === false ? "否" : "—";
      const servingPlmn = status.operator || inv.operator || "";
      const servingDigits = String(servingPlmn).replace(/\D/g, "");
      const mccMncText = inv.mcc || inv.mnc
        ? `${inv.mcc || "—"} / ${inv.mnc || "—"}`
        : (servingDigits.length >= 5 ? `${servingDigits.slice(0, 3)} / ${servingDigits.slice(3, 5)}` : "—");
      const simHomeText = simHome ? `${simHome.name}（${simHome.plmn}）` : (inv.sim_operator || "—");
      const servingText = serving ? `${serving.name}（${serving.plmn}）` : (servingPlmn || "—");

      m.setTitle(device.name, `${device.id} · ${device.group_name || device.group_id}`);

      let activeTab = "status";
      const tabBody = el("div", {});
      const tabsBar = el("div", { class: "tabs" });
      const tabs = [
        { id: "status", label: "状态与硬件" },
        { id: "records", label: `收发记录 (${(data.tasks || []).length + (data.messages || []).length})` },
        { id: "config", label: "配置与采集" },
      ];

      function renderTab() {
        clear(tabsBar);
        tabs.forEach((t) => {
          tabsBar.appendChild(el("button", {
            type: "button",
            class: `tab${activeTab === t.id ? " active" : ""}`,
            text: t.label,
            onclick: () => { activeTab = t.id; renderTab(); },
          }));
        });
        clear(tabBody);

        if (activeTab === "status") {
          const heroMetrics = el("div", { class: "mini-metrics" },
            el("div", { class: "mini-metric" },
              el("div", { class: "mini-metric-label", text: "在线状态" }),
              el("div", { class: "mini-metric-val", style: { marginTop: "4px" } },
                device.online ? badge("在线", "badge-ok") : badge("离线", "badge-muted"),
                " ",
                device.active ? null : badge("已禁用", "badge-bad"),
              ),
            ),
            el("div", { class: "mini-metric" },
              el("div", { class: "mini-metric-label", text: "SIM 卡" }),
              el("div", { class: "mini-metric-val", text: [simStateLabel(simState), simHome ? simHome.short : ""].filter(Boolean).join(" · ") }),
            ),
            el("div", { class: "mini-metric" },
              el("div", { class: "mini-metric-label", text: "信号 CSQ / RSRP" }),
              el("div", { class: "mini-metric-val", text: `${status.csq ?? "—"} / ${status.rsrp_dbm !== undefined ? status.rsrp_dbm + " dBm" : "—"}` }),
            ),
            el("div", { class: "mini-metric" },
              el("div", { class: "mini-metric-label", text: "供电 VBAT" }),
              el("div", { class: "mini-metric-val", text: status.voltage_mv ? `${status.voltage_mv} mV` : "—" }),
            ),
            el("div", { class: "mini-metric" },
              el("div", { class: "mini-metric-label", text: "运行时长" }),
              el("div", { class: "mini-metric-val", text: fmtUptime(status.uptime_s) }),
            ),
          );

          tabBody.appendChild(frag(
            heroMetrics,
            el("div", { class: "detail-section" },
              el("h4", { text: "身份与版本" }),
              kvGrid([
                ["设备 ID", el("span", { class: "mono", text: device.id })],
                ["最近联系", `${fmtTime(device.last_seen)}（${ago(device.last_seen)}）`],
                ["WSS 连接", device.ws_connected ? badge(`已连接 (${device.ws_sockets})`, "badge-ok") : badge("未连接", "badge-muted")],
                ["模组型号", inv.model || "—"],
                ["固件版本", inv.firmware || inv.luatos_version || "—"],
                ["脚本版本", inv.script_version || "—"],
                ["PCB 版本", inv.pcb_version || "—"],
                ["Boot ID", el("span", { class: "mono small", text: device.current_boot_id || "—" })],
              ]),
            ),
            el("div", { class: "detail-section" },
              el("h4", { text: "SIM 与网络" }),
              kvGrid([
                ["SIM 状态", simStateLabel(simState)],
                ["SIM 卡槽", simSlot],
                ["ICCID 后四位", el("span", { class: "mono", text: inv.iccid_last4 || "—" })],
                ["IMSI 后四位", el("span", { class: "mono", text: inv.imsi_last4 || "—" })],
                ["本机号码后四位", el("span", { class: "mono", text: inv.number_last4 || "—" })],
                ["SIM 归属", simHomeText],
                ["当前网络", servingText],
                ["漫游", roamingText],
                ["MCC / MNC", el("span", { class: "mono", text: mccMncText })],
                ["IMEI 后四位", el("span", { class: "mono", text: inv.imei_last4 || "—" })],
                ["RSSI / RSRQ / SNR", `${status.rssi_dbm ?? "—"} dBm · ${status.rsrq_db ?? "—"} dB · ${status.snr_db ?? "—"} dB`],
                ["CEREG", status.cereg === undefined ? "—" : String(status.cereg)],
                ["IP 地址", el("span", { class: "mono", text: status.ip || "—" })],
                ["小区信息", el("span", { class: "mono small", text: status.cell ? JSON.stringify(status.cell) : (status.cell_id || "—") })],
              ]),
            ),
            el("div", { class: "detail-section" },
              el("h4", { text: "供电与本地队列" }),
              kvGrid([
                ["CPU 温度", status.cpu_temp_c === undefined ? "—" : `${status.cpu_temp_c} ℃`],
                ["收件队列", status.queue_depth === undefined ? "—" : `${status.queue_depth} 条 / ${fmtBytes(status.queue_bytes || 0)}`],
                ["溢出 / 写失败", `${status.overflow_count || 0} / ${status.write_fail_count || 0}`],
                ["最后同步", status.last_sync_at ? fmtTime(status.last_sync_at) : "—"],
              ]),
            ),
            device.notes ? el("div", { class: "detail-section" },
              el("h4", { text: "备注" }),
              el("div", { class: "small muted", text: device.notes }),
            ) : null,
          ));
        } else if (activeTab === "records") {
          const outSection = el("div", { class: "detail-section" },
            el("div", { class: "inline", style: { justifyContent: "space-between", marginBottom: "8px" } },
              el("h4", { style: { margin: "0" }, text: "最近发送" }),
              el("button", { class: "btn btn-xs btn-ghost", type: "button", text: "全部发送记录 →", onclick: () => { m.close(); go("outbox", new URLSearchParams({ device_id: device.id })); } }),
            ),
            data.tasks && data.tasks.length ? tableWrap(["时间", "号码", "状态", "回调", "内容"], data.tasks.slice(0, 8).map((t) => [
              el("span", { class: "nowrap num small muted", text: fmtTime(t.created_at, false) }),
              el("span", { class: "mono small", text: t.recipient }),
              statusBadge(t.status),
              callbackBadge(t.callback_state),
              el("div", { class: "truncate-sm", text: t.content }),
            ]), { onRowClick: (_, i) => openMessageModal({ ...data.tasks[i], direction: "out" }) }) : emptyNode("暂无发送记录"),
          );

          const inSection = el("div", { class: "detail-section" },
            el("div", { class: "inline", style: { justifyContent: "space-between", marginBottom: "8px" } },
              el("h4", { style: { margin: "0" }, text: "最近收件" }),
              el("button", { class: "btn btn-xs btn-ghost", type: "button", text: "全部收件 →", onclick: () => { m.close(); go("inbox", new URLSearchParams({ device_id: device.id })); } }),
            ),
            data.messages && data.messages.length ? tableWrap(["时间", "号码", "内容"], data.messages.slice(0, 8).map((msg) => [
              el("span", { class: "nowrap num small muted", text: fmtTime(msg.created_at, false) }),
              el("span", { class: "mono small", text: msg.sender }),
              el("div", { class: "truncate-sm", text: msg.content }),
            ]), { onRowClick: (_, i) => openMessageModal({ ...data.messages[i], direction: "in" }) }) : emptyNode("暂无收件记录"),
          );
          tabBody.appendChild(frag(outSection, inSection));
        } else {
          tabBody.appendChild(frag(
            el("div", { class: "detail-section" },
              el("div", { class: "inline", style: { justifyContent: "space-between", marginBottom: "10px" } },
                el("h4", { style: { margin: "0" }, text: "配置生效状态" }),
                el("button", { class: "btn btn-xs", type: "button", text: "配置此设备", onclick: () => { m.close(); go("settings", new URLSearchParams({ scope: "device", id: device.id })); } }),
              ),
              kvGrid([
                ["期望版本", badge(`r${cfg.desired_revision || 0}`, "badge-info")],
                ["已应用版本", badge(`r${cfg.applied_revision || 0}`, (cfg.applied_revision || 0) === (cfg.desired_revision || 0) ? "badge-ok" : "badge-warn")],
                ["最后确认", cfg.last_ack_at ? fmtTime(cfg.last_ack_at) : "—"],
                ["最近错误", cfg.last_error || "无"],
              ]),
              el("div", { style: { marginTop: "12px" } },
                foldSection("查看当前生效配置 JSON", jsonBlock(cfg.effective || {})),
              ),
            ),
            el("div", { class: "detail-section" },
              el("h4", { text: "最近采集请求" }),
              data.collect_requests && data.collect_requests.length ? tableWrap(["请求 ID", "状态", "请求时间", "完成时间"], data.collect_requests.map((c) => [
                el("span", { class: "mono small", text: c.id }),
                badge(c.state === "completed" ? "已完成" : c.state === "pending" ? "等待中" : c.state, c.state === "completed" ? "badge-ok" : c.state === "pending" ? "badge-warn" : "badge-muted"),
                el("span", { class: "num small", text: fmtTime(c.requested_at) }),
                el("span", { class: "num small", text: c.completed_at ? fmtTime(c.completed_at) : "—" }),
              ])) : emptyNode("暂无采集请求"),
            ),
          ));
        }
      }

      renderTab();
      clear(m.body).appendChild(frag(tabsBar, tabBody));

      m.setActions([
        {
          label: "轮换令牌",
          kind: "btn-ghost",
          close: false,
          onClick: async () => {
            if (!(await confirmDialog("轮换设备令牌", "旧令牌将立即失效，设备需要更新配置后才能继续连接。确定继续？", { danger: true, confirmLabel: "确认轮换" }))) return false;
            try {
              const res = await api(`/api/admin/devices/${encodeURIComponent(device.id)}/rotate-token`, { method: "POST" });
              showTokenModal("新设备令牌", res.token);
            } catch (err) { toast(errorText(err), true); }
            return false;
          },
        },
        {
          label: "编辑设备",
          close: false,
          onClick: () => { editDeviceModal(device, () => { m.close(); openDeviceModal(device.id); }); return false; },
        },
        { spacer: true },
        {
          label: "立即采集",
          close: false,
          onClick: async () => {
            if (await collectDevice(device.id)) {
              m.close();
              openDeviceModal(device.id);
            }
            return false;
          },
        },
        {
          label: "发送短信",
          kind: "btn-primary",
          onClick: () => openSendSmsModal({ deviceId: device.id }),
        },
      ]);
    } catch (err) {
      clear(m.body).appendChild(errorNode(err));
    }
  }

  async function editDeviceModal(device, onSaved) {
    await ensureMeta();
    const name = el("input", { type: "text", value: device.name });
    const group = groupOptions(device.group_id);
    const activeSw = switchInput(!!device.active, "启用设备（禁用后将拒绝新会话与新任务）");
    const notes = el("textarea", { rows: 3, value: device.notes || "", placeholder: "可选：位置、卡号备注等" });
    modal({
      title: "编辑设备",
      subtitle: device.id,
      body: el("form", {},
        el("div", { class: "form-row" },
          el("div", { class: "field" }, el("label", { text: "设备别名" }), name),
          el("div", { class: "field" }, el("label", { text: "所属分组" }), group),
        ),
        el("div", { class: "field" }, el("label", { text: "设备状态" }), activeSw.wrap),
        el("div", { class: "field" }, el("label", { text: "备注" }), notes),
      ),
      actions: [
        { label: "取消" },
        {
          label: "保存更改",
          kind: "btn-primary",
          onClick: async () => {
            try {
              await api(`/api/admin/devices/${encodeURIComponent(device.id)}`, {
                method: "PATCH",
                body: { name: name.value.trim(), group_id: group.value, active: activeSw.input.checked, notes: notes.value },
              });
              toast("设备信息已更新");
              await ensureMeta(true);
              renderRoute();
              if (onSaved) onSaved();
              return true;
            } catch (err) { toast(errorText(err), true); return false; }
          },
        },
      ],
    });
  }

  /* ==================== MESSAGE / TASK DETAIL MODAL ==================== */
  async function openMessageModal(item) {
    if (!item || !item.id) return;
    const isOut = item.direction === "out" || (!item.direction && !String(item.id).startsWith("msg_"));
    const m = modal({
      title: isOut ? "发送任务详情" : "入站短信详情",
      subtitle: item.id,
      body: loadingNode("正在加载短信详情…"),
      actions: [{ label: "关闭" }],
    });

    try {
      const data = await api(`/api/admin/sms/${encodeURIComponent(item.id)}`);
      const msg = data.message;
      const out = msg.direction === "out";
      const peer = out ? msg.recipient : msg.sender;

      const hero = el("div", { class: "msg-hero" },
        el("div", {},
          el("div", { class: "xs muted", text: out ? "接收号码" : "发送号码" }),
          el("div", { class: "inline", style: { marginTop: "2px" } },
            el("span", { class: "msg-peer mono", text: peer || "—" }),
            peer ? el("button", { class: "btn btn-xs btn-ghost", type: "button", title: "复制号码", onclick: () => copyText(peer), html: ICONS.copy }) : null,
          ),
        ),
        el("div", { class: "inline" },
          badge(msg.device_name || msg.device_id, "badge-muted"),
          statusBadge(msg.status),
        ),
      );

      const contentSection = el("div", {},
        el("div", { class: "inline", style: { justifyContent: "space-between", marginBottom: "6px" } },
          el("span", { class: "xs muted", style: { fontWeight: "600" }, text: "短信正文" }),
          el("button", { class: "btn btn-xs btn-ghost", type: "button", onclick: () => copyText(msg.content || ""), text: "复制正文" }),
        ),
        el("div", { class: "msg-content-box", text: msg.content || "（空）" }),
      );

      const metaPairs = out
        ? [
          ["任务 ID", el("span", { class: "mono small", text: msg.id })],
          ["设备", `${msg.device_name || msg.device_id} (${msg.device_id})`],
          ["创建时间", `${fmtTime(msg.created_at)}（${ago(msg.created_at)}）`],
          ["云端入队至分配", msg.claimed_at != null ? `${msg.claimed_at - msg.created_at} 秒` : "—"],
          ["设备收到任务", msg.device_received_at != null ? fmtTime(msg.device_received_at) : "—"],
          ["入队至设备收到（约）", msg.device_received_at != null && msg.device_received_at >= msg.created_at
            ? `${msg.device_received_at - msg.created_at} 秒` : "—"],
          ["设备收到任务至调用模组", msg.before_modem_ms != null ? `${msg.before_modem_ms} 毫秒` : "—"],
          ["等待模组发送回执", msg.modem_wait_ms != null ? `${msg.modem_wait_ms} 毫秒` : "—"],
          ["更新时间", fmtTime(msg.updated_at)],
          ["尝试次数", String(msg.attempts || 0)],
          ["幂等键", el("span", { class: "mono small", text: msg.idempotency_key || "—" })],
          ["回调地址", el("span", { class: "mono small", text: msg.callback_url || "—" })],
          ["最近错误", msg.last_error ? el("span", { style: { color: "var(--bad)" }, text: msg.last_error }) : "无"],
        ]
        : [
          ["消息 ID", el("span", { class: "mono small", text: msg.id })],
          ["设备", `${msg.device_name || msg.device_id} (${msg.device_id})`],
          ["接收时间", `${fmtTime(msg.created_at)}（${ago(msg.created_at)}）`],
          ["编码 / 分段", `${msg.encoding || "—"} · ${msg.parts || 1} 段`],
          ["外部 ID", el("span", { class: "mono small", text: msg.external_id || "—" })],
        ];

      const cbSection = out && msg.callbacks && msg.callbacks.length
        ? el("div", { class: "detail-section" },
          el("h4", { text: "业务回调记录" }),
          tableWrap(["状态", "投递", "尝试", "HTTP", "错误", "时间", "操作"], msg.callbacks.map((e) => [
            statusBadge(e.sms_status),
            callbackBadge(e.delivery_state),
            String(e.attempts || 0),
            e.last_http_status || "—",
            el("div", { class: "truncate-sm small", text: e.last_error || "—" }),
            el("span", { class: "nowrap num small", text: fmtTime(e.event_ts, false) }),
            e.delivery_state === "exhausted" || e.last_error
              ? el("button", {
                class: "btn btn-xs",
                type: "button",
                text: "补投",
                onclick: async () => {
                  try {
                    await api(`/api/admin/callbacks/${encodeURIComponent(e.event_id)}/redeliver`, { method: "POST" });
                    toast("已触发回调补投");
                    m.close();
                    openMessageModal(item);
                  } catch (err) { toast(errorText(err), true); }
                },
              })
              : el("span", { class: "muted small", text: "—" }),
          ])),
        )
        : null;

      clear(m.body).appendChild(frag(
        hero,
        contentSection,
        el("div", { class: "detail-section" }, el("h4", { text: "详细信息" }), kvGrid(metaPairs)),
        cbSection,
        el("div", { class: "detail-section" }, foldSection("查看原始记录 (JSON)", jsonBlock(msg))),
      ));

      const actions = [];
      if (out && ["pending", "leased"].includes(msg.status)) {
        actions.push({
          label: "取消任务",
          kind: "btn-danger-soft",
          close: false,
          onClick: async () => {
            if (!(await confirmDialog("取消发送任务", "取消后不会再发送。已获得发送许可的任务不能取消。", { danger: true, confirmLabel: "确认取消" }))) return false;
            try {
              await api(`/api/admin/tasks/${encodeURIComponent(msg.id)}/cancel`, { method: "POST" });
              toast("任务已取消");
              m.close();
              renderRoute();
            } catch (err) { toast(errorText(err), true); }
            return false;
          },
        });
      }
      actions.push({ spacer: true });
      actions.push({ label: "复制正文", close: false, onClick: () => { copyText(msg.content || ""); return false; } });
      if (!out) {
        actions.push({
          label: "快速回复",
          kind: "btn-primary",
          onClick: () => openSendSmsModal({ title: `回复 ${msg.sender}`, deviceId: msg.device_id, to: msg.sender }),
        });
      } else {
        actions.push({
          label: "再次发送",
          kind: "btn-primary",
          onClick: () => openSendSmsModal({ title: "再次发送短信", deviceId: msg.device_id, to: msg.recipient, content: msg.content }),
        });
      }
      m.setActions(actions);
    } catch (err) {
      clear(m.body).appendChild(errorNode(err));
    }
  }

  /* ==================== INBOX ==================== */
  async function renderInbox(params) {
    setTitle("收件箱", "设备上报的入站短信，点击任意行查看全文与快速回复");
    await ensureMeta();
    const q = params.get("q") || "";
    const deviceId = params.get("device_id") || "";
    const cursor = params.get("cursor") || "";

    const applyFilter = (nextQ, nextDev) => {
      const next = new URLSearchParams();
      if (nextQ) next.set("q", nextQ);
      if (nextDev) next.set("device_id", nextDev);
      go("inbox", next);
    };

    const query = new URLSearchParams({ direction: "in", limit: "25" });
    if (q) query.set("q", q);
    if (deviceId) query.set("device_id", deviceId);
    if (cursor) query.set("cursor", cursor);
    const data = await api(`/api/admin/sms?${query.toString()}`);

    const search = searchInput("搜索发送号码或正文…", q, (val) => applyFilter(val, device.value));
    const device = deviceOptions(deviceId, true, "全部设备", (val) => applyFilter(search.input.value.trim(), val));

    const toolbar = el("div", { class: "toolbar" },
      search.wrap,
      device,
      el("button", { class: "btn", type: "button", onclick: () => applyFilter(search.input.value.trim(), device.value), text: "搜索" }),
      (q || deviceId) ? el("button", { class: "btn btn-ghost", type: "button", onclick: () => go("inbox"), text: "重置" }) : null,
      el("div", { class: "grow" }),
      el("span", { class: "muted small num", text: `当前页 ${data.items.length} 条` }),
    );

    const table = tableWrap(["时间", "设备", "发送号码", "短信内容", "状态", "操作"], data.items.map((m) => [
      el("span", { class: "nowrap num small", text: fmtTime(m.created_at) }),
      el("div", {}, el("div", { text: m.device_name || m.device_id }), el("div", { class: "cell-sub mono", text: m.device_id })),
      el("span", { class: "mono", text: m.sender }),
      el("div", { class: "truncate", text: m.content }),
      statusBadge(m.status),
      el("div", { class: "inline-tight" },
        el("button", { class: "btn btn-xs", type: "button", onclick: (e) => { e.stopPropagation(); openMessageModal({ ...m, direction: "in" }); }, text: "查看" }),
        el("button", { class: "btn btn-xs btn-ghost", type: "button", onclick: (e) => { e.stopPropagation(); openSendSmsModal({ title: `回复 ${m.sender}`, deviceId: m.device_id, to: m.sender }); }, text: "回复" }),
      ),
    ]), { onRowClick: (_, index) => openMessageModal({ ...data.items[index], direction: "in" }), empty: "暂无入站短信" });

    const pager = (cursor || data.next_cursor) ? el("div", { class: "pagination" },
      cursor ? el("button", { class: "btn btn-sm", type: "button", onclick: () => applyFilter(q, deviceId), text: "回到第一页" }) : null,
      data.next_cursor ? el("button", { class: "btn btn-sm btn-primary", type: "button", onclick: () => go("inbox", new URLSearchParams({ ...(q ? { q } : {}), ...(deviceId ? { device_id: deviceId } : {}), cursor: data.next_cursor })), text: "下一页 →" }) : null,
    ) : null;

    return card("入站短信", frag(toolbar, table, pager));
  }

  /* ==================== OUTBOX ==================== */
  async function renderOutbox(params) {
    setTitle("发送记录", "任务状态、模组提交与业务回调，点击行查看详情");
    await ensureMeta();
    const status = params.get("status") || "";
    const deviceId = params.get("device_id") || "";
    const cursor = params.get("cursor") || "";

    const applyFilter = (nextStatus, nextDev) => {
      const next = new URLSearchParams();
      if (nextStatus) next.set("status", nextStatus);
      if (nextDev) next.set("device_id", nextDev);
      go("outbox", next);
    };

    const query = new URLSearchParams({ limit: "25" });
    if (status) query.set("status", status);
    if (deviceId) query.set("device_id", deviceId);
    if (cursor) query.set("cursor", cursor);
    const data = await api(`/api/admin/tasks?${query.toString()}`);

    const quickStatuses = [
      ["", "全部"],
      ["pending", "待领取"],
      ["sending", "发送中"],
      ["sent", "已提交"],
      ["delivered", "已送达"],
      ["failed", "失败"],
      ["unknown", "结果未知"],
      ["canceled", "已取消"],
    ];
    const pills = el("div", { class: "pills" },
      quickStatuses.map(([val, label]) => el("button", {
        type: "button",
        class: `pill${status === val ? " active" : ""}`,
        text: label,
        onclick: () => applyFilter(val, deviceId),
      })),
    );
    const device = deviceOptions(deviceId, true, "全部设备", (val) => applyFilter(status, val));

    const toolbar = el("div", { class: "toolbar" },
      pills,
      el("div", { class: "grow" }),
      device,
      el("span", { class: "muted small num", text: `${data.items.length} 条` }),
    );

    const table = tableWrap(["时间", "设备", "接收号码", "正文", "状态", "回调", "操作"], data.items.map((t) => [
      el("span", { class: "nowrap num small", text: fmtTime(t.created_at) }),
      el("div", {}, el("div", { text: t.device_name || t.device_id }), el("div", { class: "cell-sub", text: `尝试 ${t.attempts || 0} 次` })),
      el("span", { class: "mono", text: t.recipient }),
      el("div", { class: "truncate", text: t.content }),
      statusBadge(t.status),
      callbackBadge(t.callback_state),
      el("div", { class: "inline-tight" },
        el("button", { class: "btn btn-xs", type: "button", onclick: (e) => { e.stopPropagation(); openMessageModal({ ...t, direction: "out" }); }, text: "详情" }),
        ["pending", "leased"].includes(t.status) ? el("button", {
          class: "btn btn-xs btn-danger-soft",
          type: "button",
          onclick: async (e) => {
            e.stopPropagation();
            if (!(await confirmDialog("取消发送任务", "取消后不会再发送。确定继续？", { danger: true, confirmLabel: "确认取消" }))) return;
            try { await api(`/api/admin/tasks/${encodeURIComponent(t.id)}/cancel`, { method: "POST" }); toast("任务已取消"); renderRoute(); } catch (err) { toast(errorText(err), true); }
          },
          text: "取消",
        }) : null,
      ),
    ]), { onRowClick: (_, index) => openMessageModal({ ...data.items[index], direction: "out" }), empty: "暂无发送任务" });

    const pager = (cursor || data.next_cursor) ? el("div", { class: "pagination" },
      cursor ? el("button", { class: "btn btn-sm", type: "button", onclick: () => applyFilter(status, deviceId), text: "回到第一页" }) : null,
      data.next_cursor ? el("button", { class: "btn btn-sm btn-primary", type: "button", onclick: () => go("outbox", new URLSearchParams({ ...(status ? { status } : {}), ...(deviceId ? { device_id: deviceId } : {}), cursor: data.next_cursor })), text: "下一页 →" }) : null,
    ) : null;

    return card("发送任务", frag(toolbar, table, pager));
  }

  /* ==================== DEVICES ==================== */
  async function renderDevices() {
    setTitle("设备管理", "登记设备、分组管理、状态监控与令牌轮换");
    await ensureMeta();
    const data = await api("/api/admin/devices");
    const items = data.items || [];

    let filterText = "";
    let filterOnline = "all";
    const tableHost = el("div", {});
    const countLabel = el("span", { class: "muted small num" });

    const renderList = () => {
      const q = filterText.trim().toLowerCase();
      const filtered = items.filter((d) => {
        if (filterOnline === "online" && !d.online) return false;
        if (filterOnline === "offline" && d.online) return false;
        if (!q) return true;
        return `${d.name} ${d.id} ${d.group_name || d.group_id}`.toLowerCase().includes(q);
      });
      countLabel.textContent = `${filtered.length} / ${items.length} 台`;
      clear(tableHost).appendChild(tableWrap(
        ["设备", "分组", "在线", "SIM", "信号", "待发", "最近联系", "配置", "操作"],
        filtered.map((d) => {
          const inv = d.inventory || {};
          const st = d.status || {};
          const simHome = carrierInfo(inv.sim_home_plmn || `${inv.sim_home_mcc || ""}${inv.sim_home_mnc || ""}`);
          const simBits = [simStateLabel(inv.sim_state)];
          if (simHome) simBits.push(simHome.short);
          else if (inv.iccid_last4) simBits.push(`…${inv.iccid_last4}`);
          return [
            el("div", { class: "inline-tight" },
              dot(d.online),
              el("div", {}, el("div", { class: "primary", text: d.name }), el("div", { class: "cell-sub mono", text: d.id })),
            ),
            d.group_name || d.group_id,
            d.online ? badge("在线", "badge-ok") : badge("离线", "badge-muted"),
            el("span", { class: "small", title: inv.iccid_last4 ? `ICCID 后四位 ${inv.iccid_last4}` : "", text: simBits.join(" · ") }),
            el("span", { class: "num small", text: st.csq === undefined ? "—" : `CSQ ${st.csq}${st.rsrp_dbm !== undefined ? " / " + st.rsrp_dbm + "dBm" : ""}` }),
            el("span", { class: "num", text: String(d.pending_tasks || 0) }),
            el("span", { class: "small muted", text: ago(d.last_seen) }),
            el("span", { class: "num small", text: `r${d.config ? d.config.applied_revision : 0}/${d.config ? d.config.desired_revision : 0}` }),
            el("div", { class: "inline-tight" },
              el("button", { class: "btn btn-xs btn-primary", type: "button", onclick: (e) => { e.stopPropagation(); openSendSmsModal({ deviceId: d.id }); }, text: "发短信" }),
              el("button", { class: "btn btn-xs", type: "button", onclick: (e) => { e.stopPropagation(); collectDevice(d.id); }, text: "采集" }),
              el("button", { class: "btn btn-xs btn-ghost", type: "button", onclick: (e) => { e.stopPropagation(); editDeviceModal(d); }, text: "编辑" }),
            ),
          ];
        }),
        { onRowClick: (_, idx) => openDeviceModal(filtered[idx].id), empty: "没有匹配的设备" },
      ));
    };

    const search = searchInput("搜索设备名称、ID 或分组…", "", null, (v) => { filterText = v; renderList(); });
    const statusPills = el("div", { class: "pills" });
    [["all", "全部"], ["online", "在线"], ["offline", "离线"]].forEach(([val, label]) => {
      const btn = el("button", {
        type: "button",
        class: `pill${filterOnline === val ? " active" : ""}`,
        text: label,
        onclick: () => {
          filterOnline = val;
          statusPills.querySelectorAll(".pill").forEach((p) => p.classList.toggle("active", p === btn));
          renderList();
        },
      });
      statusPills.appendChild(btn);
    });

    const toolbar = el("div", { class: "toolbar" },
      search.wrap,
      statusPills,
      el("div", { class: "grow" }),
      countLabel,
      el("button", { class: "btn btn-sm", type: "button", onclick: openGroupsModal, text: "分组管理" }),
      el("button", { class: "btn btn-sm btn-primary", type: "button", onclick: addDeviceModal, text: "+ 添加设备" }),
    );

    renderList();
    return card("设备列表", frag(toolbar, tableHost), null, "点击任意行查看设备完整详情");
  }

  async function openGroupsModal() {
    const m = modal({
      title: "设备分组管理",
      subtitle: "按分组继承配置、订阅通知和隔离权限",
      body: loadingNode(),
      actions: [{ label: "关闭" }],
    });

    const load = async () => {
      try {
        const data = await api("/api/admin/groups");
        const nameInput = el("input", { type: "text", placeholder: "新分组名称，例如：上海机房" });
        const idInput = el("input", { type: "text", placeholder: "可选 ID（小写字母/数字）" });
        const createBtn = el("button", {
          class: "btn btn-primary",
          type: "button",
          text: "创建分组",
          onclick: async () => {
            if (!nameInput.value.trim()) { toast("请输入分组名称", true); return; }
            try {
              await api("/api/admin/groups", { method: "POST", body: { name: nameInput.value.trim(), id: idInput.value.trim() || undefined } });
              toast("分组已创建");
              await ensureMeta(true);
              load();
            } catch (err) { toast(errorText(err), true); }
          },
        });

        clear(m.body).appendChild(frag(
          el("div", { class: "detail-section" },
            el("h4", { text: "新建分组" }),
            el("div", { class: "form-row" },
              el("div", { class: "field" }, el("label", { text: "分组名称" }), nameInput),
              el("div", { class: "field" }, el("label", { text: "分组 ID（可选）" }), idInput),
            ),
            el("div", { class: "form-actions" }, createBtn),
          ),
          el("div", { class: "detail-section" },
            el("h4", { text: "现有分组" }),
            tableWrap(["分组名称", "ID", "设备数", "操作"], (data.items || []).map((g) => [
              el("span", { class: "primary", text: g.name }),
              el("span", { class: "mono small", text: g.id }),
              el("span", { class: "num", text: `${g.device_count || 0} 台` }),
              el("button", { class: "btn btn-xs", type: "button", text: "分组配置", onclick: () => { m.close(); go("settings", new URLSearchParams({ scope: "group", id: g.id })); } }),
            ])),
          ),
        ));
      } catch (err) {
        clear(m.body).appendChild(errorNode(err, load));
      }
    };
    load();
  }

  async function addDeviceModal() {
    await ensureMeta();
    const id = el("input", { type: "text", placeholder: "留空自动生成，例如 air780e-001" });
    const name = el("input", { type: "text", value: "Air780E 短信网关" });
    const group = groupOptions("default");
    const hmacSw = switchInput(false, "启用 HMAC 请求签名（需在板端配置 device_secret）");
    const notes = el("textarea", { rows: 2, placeholder: "可选备注" });
    modal({
      title: "添加设备",
      subtitle: "创建独立的设备 ID 与访问令牌（令牌仅展示一次）",
      body: el("form", {},
        el("div", { class: "form-row" },
          el("div", { class: "field" }, el("label", { text: "设备 ID" }), id, el("div", { class: "help", text: "支持字母、数字、点、下划线、连字符。" })),
          el("div", { class: "field" }, el("label", { text: "设备别名" }), name),
        ),
        el("div", { class: "field" }, el("label", { text: "所属分组" }), group),
        el("div", { class: "field" }, el("label", { text: "安全选项" }), hmacSw.wrap),
        el("div", { class: "field" }, el("label", { text: "备注" }), notes),
      ),
      actions: [
        { label: "取消" },
        {
          label: "创建设备",
          kind: "btn-primary",
          onClick: async (close) => {
            try {
              const data = await api("/api/admin/devices", {
                method: "POST",
                body: { id: id.value.trim() || undefined, name: name.value.trim() || "Air780E 短信网关", group_id: group.value, hmac_required: hmacSw.input.checked, notes: notes.value },
              });
              await ensureMeta(true);
              close();
              renderRoute();
              const extra = data.hmac_secret
                ? el("div", { class: "field", style: { marginTop: "12px" } },
                  el("label", { text: "HMAC 密钥" }),
                  el("div", { class: "inline" },
                    el("input", { type: "text", readOnly: true, value: data.hmac_secret, class: "mono", style: { flex: "1" } }),
                    el("button", { class: "btn", type: "button", onclick: () => copyText(data.hmac_secret), text: "复制" }),
                  ),
                )
                : null;
              showTokenModal("设备创建成功", data.token, extra);
              return false;
            } catch (err) { toast(errorText(err), true); return false; }
          },
        },
      ],
    });
  }

  /* ==================== SETTINGS ==================== */
  async function renderSettings(params) {
    setTitle("系统配置", "全局 / 分组 / 单设备继承覆盖；修改后底部浮条一键发布");
    await ensureMeta();
    let scope = params.get("scope") || "global";
    let scopeId = params.get("id") || (scope === "global" ? "global" : (scope === "group" ? (state.meta.groups[0] && state.meta.groups[0].id) : (state.meta.devices[0] && state.meta.devices[0].id)));
    if (!scopeId) { scope = "global"; scopeId = "global"; }
    const data = await api(`/api/admin/settings/${encodeURIComponent(scope)}/${encodeURIComponent(scopeId)}`);

    const scopeSeg = el("div", { class: "seg" },
      [["global", "全局"], ["group", "分组"], ["device", "单设备"]].map(([s, label]) => el("button", {
        type: "button",
        class: scope === s ? "active" : "",
        text: label,
        onclick: () => {
          const nextId = s === "global" ? "global" : (s === "group" ? (state.meta.groups[0] && state.meta.groups[0].id) : (state.meta.devices[0] && state.meta.devices[0].id));
          if (!nextId) { toast("当前没有可选的分组或设备", true); return; }
          go("settings", new URLSearchParams({ scope: s, id: nextId }));
        },
      })),
    );

    const targetSelect = el("select", { style: { width: "auto", minWidth: "170px", maxWidth: "260px" } });
    if (scope === "global") {
      targetSelect.appendChild(el("option", { value: "global", text: "全部设备" }));
      targetSelect.disabled = true;
    } else if (scope === "group") {
      state.meta.groups.forEach((g) => targetSelect.appendChild(el("option", { value: g.id, text: g.name, selected: g.id === scopeId })));
    } else {
      state.meta.devices.forEach((d) => targetSelect.appendChild(el("option", { value: d.id, text: `${d.name} (${d.id})`, selected: d.id === scopeId })));
    }
    targetSelect.addEventListener("change", () => go("settings", new URLSearchParams({ scope, id: targetSelect.value })));

    const openHistoryModal = () => {
      modal({
        title: "配置发布历史",
        subtitle: `${scope === "global" ? "全局" : scope === "group" ? "分组" : "单设备"} · ${scopeId}`,
        size: "wide",
        body: data.history && data.history.length
          ? tableWrap(["版本", "操作者", "时间", "覆盖项"], data.history.map((h) => [
            badge(`r${h.revision}`, "badge-info"),
            h.changed_by || "—",
            el("span", { class: "num small nowrap", text: fmtTime(h.created_at) }),
            Object.keys(h.overrides || {}).map((k) => {
              const def = (data.definitions || []).find((d) => d.key === k);
              return `${def ? def.label : k}: ${formatSettingValue(def || {}, h.overrides[k])}`;
            }).join("；") || "（清空覆盖）",
          ]))
          : emptyNode("暂无发布历史"),
        actions: [{ label: "关闭" }],
      });
    };

    const headBar = el("div", { class: "toolbar-plain" },
      scopeSeg,
      scope !== "global" ? targetSelect : null,
      badge(`当前 r${data.revision || 0}`, "badge-info"),
      scope === "device" && data.applied_revision !== undefined
        ? badge(`设备已应用 r${data.applied_revision}`, data.applied_revision === data.revision ? "badge-ok" : "badge-warn")
        : null,
      el("div", { class: "grow" }),
      Object.keys(data.overrides || {}).length ? el("button", {
        class: "btn btn-sm btn-danger-soft",
        type: "button",
        text: "清除本级覆盖",
        onclick: async () => {
          if (!(await confirmDialog("清除本级覆盖", "将清空当前作用域的所有覆盖项并恢复继承，同时生成新版本。确定继续？", { danger: true, confirmLabel: "确认清除" }))) return;
          try {
            await api(`/api/admin/settings/${encodeURIComponent(scope)}/${encodeURIComponent(scopeId)}?expected_revision=${data.revision || 0}`, { method: "DELETE" });
            toast("已清除本级覆盖");
            go("settings", new URLSearchParams({ scope, id: scopeId }));
          } catch (err) { toast(errorText(err), true); }
        },
      }) : null,
      el("button", { class: "btn btn-sm", type: "button", onclick: openHistoryModal }, icon("history", ""), el("span", { text: `发布历史 (${(data.history || []).length})` })),
    );

    // Filter state
    const defs = data.definitions || [];
    const groupsMap = {};
    defs.forEach((def) => { (groupsMap[def.group] = groupsMap[def.group] || []).push(def); });
    const groupKeys = Object.keys(groupsMap);

    let activeGroup = "all";
    let searchText = "";
    let onlyOverridden = false;

    const itemRefs = [];
    const formContainer = el("div", { class: "card-body" });

    // Sticky save bar for dirty changes
    const saveBar = el("div", { id: "stickySaveBar", class: "sticky-savebar hidden" });
    const saveBarText = el("div", { class: "grow" });
    saveBar.appendChild(saveBarText);

    const computeChanges = () => {
      const overrides = {};
      const changes = [];
      itemRefs.forEach(({ def, checkbox, getVal, itemEl }) => {
        const beforeHas = Object.prototype.hasOwnProperty.call(data.overrides || {}, def.key);
        const before = beforeHas ? data.overrides[def.key] : undefined;
        const after = checkbox.checked ? getVal() : undefined;
        if (checkbox.checked) overrides[def.key] = after;
        const dirty = JSON.stringify(before) !== JSON.stringify(after);
        itemEl.classList.toggle("dirty", dirty);
        if (dirty) {
          changes.push(`${def.label}：${before === undefined ? "继承" : formatSettingValue(def, before)} → ${after === undefined ? "继承" : formatSettingValue(def, after)}`);
        }
      });
      return { overrides, changes };
    };

    const updateDirtyBar = () => {
      const { changes } = computeChanges();
      if (changes.length) {
        saveBarText.textContent = `有 ${changes.length} 项配置更改尚未发布`;
        saveBar.classList.remove("hidden");
      } else {
        saveBar.classList.add("hidden");
      }
    };

    saveBar.appendChild(el("button", { class: "btn btn-sm", type: "button", text: "放弃更改", onclick: () => go("settings", new URLSearchParams({ scope, id: scopeId })) }));
    saveBar.appendChild(el("button", {
      class: "btn btn-sm btn-primary",
      type: "button",
      text: "发布配置",
      onclick: async () => {
        const { overrides, changes } = computeChanges();
        if (!changes.length) { toast("没有修改"); return; }
        const scopeText = scope === "global" ? "全部设备" : scope === "group" ? "该分组设备" : "当前设备";
        const ok = await confirmDialog("确认发布配置", el("div", {},
          el("p", { style: { marginBottom: "8px" }, text: `即将发布新版本并通知 ${scopeText} 拉取，变更明细：` }),
          el("ul", { style: { margin: "0", paddingLeft: "18px", fontSize: "12.5px" } }, changes.map((c) => el("li", { text: c }))),
        ), { confirmLabel: "确认发布" });
        if (!ok) return;
        try {
          const res = await api(`/api/admin/settings/${encodeURIComponent(scope)}/${encodeURIComponent(scopeId)}`, {
            method: "PUT",
            body: { overrides, expected_revision: data.revision || 0 },
          });
          toast(`已发布 r${res.revision}，影响 ${res.affected} 台设备`);
          go("settings", new URLSearchParams({ scope, id: scopeId }));
        } catch (err) { toast(errorText(err), true); }
      },
    }));

    // Build all setting items once so edits persist when switching tabs/filters!
    const sectionNodes = {};
    groupKeys.forEach((groupKey) => {
      const grid = el("div", { class: "settings-grid" });
      groupsMap[groupKey].forEach((def) => {
        const overridden = Object.prototype.hasOwnProperty.call(data.overrides || {}, def.key);
        const source = (data.sources && data.sources[def.key]) || (overridden ? scope : "default");
        const itemEl = el("div", { class: `setting-item${overridden ? " overridden" : ""}` });
        const ctrl = settingControl(def, (data.effective || {})[def.key], !overridden, updateDirtyBar);
        const ovSw = switchInput(overridden, "覆盖", (checked) => {
          ctrl.setDisabled(!checked);
          itemEl.classList.toggle("overridden", checked);
          updateDirtyBar();
          applyFilters();
        });

        itemEl.appendChild(el("div", { class: "setting-head" },
          el("div", { class: "grow" },
            el("div", { class: "setting-name", text: def.label }),
            el("div", { class: "setting-desc", text: def.description }),
          ),
          ovSw.wrap,
        ));
        itemEl.appendChild(el("div", { class: "setting-value" }, ctrl.node, def.unit ? el("span", { class: "muted small", text: def.unit }) : null));
        itemEl.appendChild(el("div", { class: "setting-meta" },
          el("span", { text: `默认 ${formatSettingValue(def, def.default)}` }),
          def.min !== undefined ? el("span", { text: `范围 ${def.min}~${def.max}` }) : null,
          el("span", { text: `来源：${source === "default" ? "出厂" : source === "global" ? "全局" : source === "group" ? "分组" : "单设备"}` }),
        ));
        grid.appendChild(itemEl);
        itemRefs.push({ def, groupKey, checkbox: ovSw.input, getVal: ctrl.getVal, itemEl });
      });
      const section = el("div", { class: "settings-group" },
        el("div", { class: "settings-group-head" },
          el("h3", { text: SETTING_GROUP_LABELS[groupKey] || groupKey }),
          badge(`${groupsMap[groupKey].length} 项`, "badge-muted"),
        ),
        grid,
      );
      sectionNodes[groupKey] = section;
      formContainer.appendChild(section);
    });

    const emptyFilter = el("div", { class: "empty hidden", text: "没有符合筛选条件的配置项" });
    formContainer.appendChild(emptyFilter);

    const applyFilters = () => {
      const q = searchText.trim().toLowerCase();
      let totalVisible = 0;
      const groupVisible = {};
      itemRefs.forEach((ref) => {
        const matchGroup = activeGroup === "all" || ref.groupKey === activeGroup;
        const matchOv = !onlyOverridden || ref.checkbox.checked;
        const matchQ = !q || `${ref.def.label} ${ref.def.key} ${ref.def.description}`.toLowerCase().includes(q);
        const vis = matchGroup && matchOv && matchQ;
        ref.itemEl.classList.toggle("hidden", !vis);
        if (vis) {
          totalVisible++;
          groupVisible[ref.groupKey] = (groupVisible[ref.groupKey] || 0) + 1;
        }
      });
      groupKeys.forEach((k) => sectionNodes[k].classList.toggle("hidden", !groupVisible[k]));
      emptyFilter.classList.toggle("hidden", totalVisible > 0);
    };

    const groupPills = el("div", { class: "pills" });
    [["all", `全部 (${defs.length})`], ...groupKeys.map((k) => [k, SETTING_GROUP_LABELS[k] || k])].forEach(([val, label]) => {
      const btn = el("button", {
        type: "button",
        class: `pill${activeGroup === val ? " active" : ""}`,
        text: label,
        onclick: () => {
          activeGroup = val;
          groupPills.querySelectorAll(".pill").forEach((p) => p.classList.toggle("active", p === btn));
          applyFilters();
        },
      });
      groupPills.appendChild(btn);
    });

    const search = searchInput("筛选配置项名称或说明…", "", null, (v) => { searchText = v; applyFilters(); });
    const onlyOvSw = switchInput(false, "仅看已覆盖", (checked) => { onlyOverridden = checked; applyFilters(); });

    const filterBar = el("div", { class: "toolbar" },
      search.wrap,
      onlyOvSw.wrap,
      el("div", { class: "grow" }),
      groupPills,
    );

    document.body.appendChild(saveBar);
    return frag(headBar, card("配置项", frag(filterBar, formContainer)));
  }

  function settingControl(def, value, disabled, onChange) {
    if (def.type === "bool") {
      const sw = switchInput(value === true, value === true ? "已启用" : "已关闭", (checked) => {
        sw.wrap.lastChild.textContent = checked ? "已启用" : "已关闭";
        onChange();
      }, disabled);
      return {
        node: sw.wrap,
        getVal: () => sw.input.checked,
        setDisabled: (d) => { sw.input.disabled = d; },
      };
    }
    let input;
    if (def.type === "enum") {
      input = el("select", { disabled });
      (def.options || []).forEach((option) => input.appendChild(el("option", { value: option, text: option, selected: value === option })));
    } else if (def.type === "string_list") {
      input = el("textarea", { rows: 3, disabled, value: Array.isArray(value) ? value.join("\n") : "" });
    } else if (def.type === "int") {
      input = el("input", { type: "number", disabled, value: value === undefined ? "" : value, min: def.min, max: def.max });
    } else {
      input = el("input", { type: "text", disabled, value: value === undefined ? "" : value });
    }
    input.addEventListener("input", onChange);
    input.addEventListener("change", onChange);
    return {
      node: input,
      getVal: () => {
        if (def.type === "int") return Number(input.value);
        if (def.type === "string_list") return input.value.split(/\r?\n/).map((v) => v.trim()).filter(Boolean);
        return input.value;
      },
      setDisabled: (d) => { input.disabled = d; },
    };
  }

  function formatSettingValue(def, value) {
    if (def.type === "bool") return value ? "启用" : "关闭";
    if (Array.isArray(value)) return value.length ? value.join("、") : "空";
    if (value === undefined || value === null || value === "") return "—";
    return `${value}${def.unit ? ` ${def.unit}` : ""}`;
  }

  /* ==================== NOTIFICATIONS & CALLBACKS ==================== */
  async function renderNotifications(params) {
    setTitle("通知与回调", "消息提醒渠道、业务回调白名单及投递记录");
    await ensureMeta();
    const tab = params.get("tab") || "channels";
    const [data, endpoints] = await Promise.all([
      api("/api/admin/notifications"),
      api("/api/admin/callback-endpoints"),
    ]);

    const tabsBar = el("div", { class: "tabs" },
      [
        ["channels", `通知渠道 (${(data.items || []).length})`],
        ["callbacks", `业务回调地址 (${(endpoints.items || []).length})`],
        ["deliveries", `通知投递记录 (${(data.deliveries || []).length})`],
      ].map(([id, label]) => el("button", {
        type: "button",
        class: `tab${tab === id ? " active" : ""}`,
        text: label,
        onclick: () => go("notifications", new URLSearchParams({ tab: id })),
      })),
    );

    let bodyNode;
    if (tab === "channels") {
      const grid = el("div", { class: "channel-grid" });
      if (!data.items.length) {
        grid.appendChild(el("div", { class: "card", style: { gridColumn: "1 / -1" } }, el("div", { class: "card-body" }, emptyNode("还没有通知渠道。点击「添加渠道」配置 Telegram、企微、钉钉或邮件提醒。"))));
      }
      data.items.forEach((channel) => {
        const events = (channel.events || []).map((e) => EVENT_LABELS[e] || e);
        grid.appendChild(el("div", { class: "card" },
          el("div", { class: "card-head" },
            el("h3", { text: channel.name }),
            el("div", { class: "actions" }, badge(CHANNEL_LABELS[channel.type] || channel.type, "badge-info"), channel.enabled ? badge("启用", "badge-ok") : badge("停用", "badge-muted")),
          ),
          el("div", { class: "card-body" },
            kvList([
              ["适用分组", channel.group_id === "*" ? "全部设备" : channel.group_id],
              ["订阅事件", events.length ? el("div", { class: "inline-tight" }, events.map((ev) => badge(ev, "badge-muted"))) : "—"],
              ["最近错误", channel.last_error ? el("span", { style: { color: "var(--bad)" }, text: channel.last_error }) : "无"],
            ]),
            el("div", { class: "inline", style: { marginTop: "12px", paddingTop: "10px", borderTop: "1px solid var(--line)" } },
              el("button", {
                class: "btn btn-sm",
                type: "button",
                onclick: async () => {
                  try {
                    const res = await api(`/api/admin/notifications/${encodeURIComponent(channel.id)}/test`, { method: "POST" });
                    toast(res.ok ? "测试消息已发送" : `测试失败：${res.error || ""}`, !res.ok);
                  } catch (err) { toast(errorText(err), true); }
                },
                text: "发送测试",
              }),
              el("button", { class: "btn btn-sm", type: "button", onclick: () => notificationModal(channel), text: "编辑" }),
              el("button", {
                class: "btn btn-sm btn-danger-soft",
                type: "button",
                style: { marginLeft: "auto" },
                onclick: async () => {
                  if (!(await confirmDialog("删除通知渠道", "有历史投递记录的渠道会被停用而不是删除。确定继续？", { danger: true }))) return;
                  try { await api(`/api/admin/notifications/${encodeURIComponent(channel.id)}`, { method: "DELETE" }); toast("已处理"); renderRoute(); } catch (err) { toast(errorText(err), true); }
                },
                text: "删除",
              }),
            ),
          ),
        ));
      });
      bodyNode = frag(
        el("div", { class: "toolbar-plain" },
          el("button", { class: "btn btn-primary", type: "button", onclick: () => notificationModal(null), text: "+ 添加通知渠道" }),
          el("div", { class: "grow" }),
          el("span", { class: "muted small", text: "支持 Telegram / 企业微信 / 钉钉 / Resend 邮件" }),
        ),
        grid,
      );
    } else if (tab === "callbacks") {
      bodyNode = card(
        "已登记业务回调地址",
        endpoints.items && endpoints.items.length
          ? tableWrap(["HTTPS 地址", "备注", "登记时间", "操作"], endpoints.items.map((e) => [
            el("span", { class: "mono small", text: e.url }),
            e.label || "—",
            el("span", { class: "num small", text: fmtTime(e.created_at) }),
            el("button", {
              class: "btn btn-xs btn-danger-soft",
              type: "button",
              text: "删除",
              onclick: async () => {
                if (!(await confirmDialog("删除回调地址", "删除后新任务不能再使用该地址；已入队任务不受影响。", { danger: true }))) return;
                try { await api(`/api/admin/callback-endpoints/${encodeURIComponent(e.id)}`, { method: "DELETE" }); toast("已删除"); renderRoute(); } catch (err) { toast(errorText(err), true); }
              },
            }),
          ]))
          : emptyNode("尚未登记自定义业务回调地址；发送任务默认投递至内置回调测试接收器。"),
        frag(
          el("button", { class: "btn btn-sm", type: "button", onclick: openCallbackSinkModal, text: "查看测试接收器" }),
          el("button", { class: "btn btn-sm btn-primary", type: "button", onclick: addCallbackEndpointModal, text: "+ 登记回调地址" }),
        ),
      );
    } else {
      const deliveries = data.deliveries || [];
      bodyNode = card(
        "最近通知投递",
        deliveries.length
          ? tableWrap(["时间", "渠道", "事件", "状态", "尝试", "HTTP", "错误"], deliveries.map((d) => [
            el("span", { class: "nowrap num small", text: fmtTime(d.created_at) }),
            d.channel_name,
            EVENT_LABELS[d.event_type] || d.event_type,
            callbackBadge(d.state),
            String(d.attempts || 0),
            d.last_http_status || "—",
            el("div", { class: "truncate-sm small", text: d.last_error || "—" }),
          ]), {
            onRowClick: (_, idx) => {
              const d = deliveries[idx];
              modal({
                title: "投递记录详情",
                subtitle: `${d.channel_name} · ${EVENT_LABELS[d.event_type] || d.event_type}`,
                body: frag(
                  kvGrid([
                    ["渠道", `${d.channel_name} (${CHANNEL_LABELS[d.channel_type] || d.channel_type || "—"})`],
                    ["事件类型", EVENT_LABELS[d.event_type] || d.event_type],
                    ["投递状态", callbackBadge(d.state)],
                    ["尝试次数", String(d.attempts || 0)],
                    ["HTTP 状态码", d.last_http_status || "—"],
                    ["创建时间", fmtTime(d.created_at)],
                  ]),
                  d.last_error ? el("div", { class: "detail-section" }, el("h4", { text: "错误信息" }), el("div", { class: "notice notice-bad", text: d.last_error })) : null,
                  el("div", { class: "detail-section" }, foldSection("原始数据 (JSON)", jsonBlock(d))),
                ),
                actions: [{ label: "关闭" }],
              });
            },
          })
          : emptyNode("暂无通知投递记录"),
        null,
        deliveries.length ? "点击行查看完整错误信息" : "",
      );
    }

    return frag(tabsBar, bodyNode);
  }

  function addCallbackEndpointModal() {
    const url = el("input", { type: "url", placeholder: "https://your-app.example.com/sms/callback" });
    const label = el("input", { type: "text", placeholder: "例如：生产业务回调" });
    modal({
      title: "登记业务回调地址",
      subtitle: "发送 API 仅允许投递至此处白名单中的 HTTPS 地址",
      body: el("form", {},
        el("div", { class: "field" }, el("label", { text: "HTTPS 回调地址" }), url),
        el("div", { class: "field" }, el("label", { text: "备注名称" }), label),
      ),
      actions: [
        { label: "取消" },
        {
          label: "登记",
          kind: "btn-primary",
          onClick: async () => {
            if (!url.value.trim()) { toast("请输入 HTTPS 回调地址", true); return false; }
            try {
              await api("/api/admin/callback-endpoints", { method: "POST", body: { url: url.value.trim(), label: label.value.trim() } });
              toast("回调地址已登记");
              renderRoute();
              return true;
            } catch (err) { toast(errorText(err), true); return false; }
          },
        },
      ],
    });
    setTimeout(() => url.focus(), 50);
  }

  async function openCallbackSinkModal() {
    const m = modal({
      title: "内置回调测试接收器",
      subtitle: "/api/v1/callback-sink 最近收到的回调记录",
      size: "wide",
      body: loadingNode(),
      actions: [{ label: "关闭" }],
    });
    try {
      const data = await api("/api/admin/callback-sink");
      const items = data.items || [];
      clear(m.body).appendChild(
        items.length
          ? tableWrap(["接收时间", "事件 ID", "签名", "来源 IP", "内容"], items.map((r) => [
            el("span", { class: "nowrap num small", text: fmtTime(r.received_at) }),
            el("span", { class: "mono small", text: r.event_id || "—" }),
            r.signature_ok ? badge("有效", "badge-ok") : badge("无效", "badge-bad"),
            el("span", { class: "mono small", text: r.remote_ip || "—" }),
            el("div", { class: "truncate-sm mono small", text: typeof r.payload === "string" ? r.payload : JSON.stringify(r.payload) }),
          ]), {
            onRowClick: (_, idx) => {
              const row = items[idx];
              modal({
                title: "回调 Payload 详情",
                subtitle: row.event_id || `#${row.id}`,
                body: jsonBlock(row.payload),
                actions: [
                  { label: "复制 JSON", close: false, onClick: () => { copyText(JSON.stringify(row.payload, null, 2)); return false; } },
                  { label: "关闭", kind: "btn-primary" },
                ],
              });
            },
          })
          : emptyNode("内置测试接收器尚未收到任何回调"),
      );
    } catch (err) {
      clear(m.body).appendChild(errorNode(err));
    }
  }

  async function notificationModal(channel) {
    await ensureMeta();
    const isEdit = !!channel;
    const name = el("input", { type: "text", value: channel ? channel.name : "", placeholder: "例如：运维告警群" });
    const type = el("select", {}, ...Object.keys(CHANNEL_LABELS).map((t) => el("option", { value: t, text: CHANNEL_LABELS[t], selected: channel && channel.type === t })));
    if (isEdit) type.disabled = true;
    const group = el("select", {}, el("option", { value: "*", text: "全部设备", selected: !channel || channel.group_id === "*" }), ...state.meta.groups.map((g) => el("option", { value: g.id, text: g.name, selected: channel && channel.group_id === g.id })));
    const eventsBox = el("div", { class: "inline", style: { gap: "12px", flexWrap: "wrap" } });
    const events = channel ? channel.events : ["sms_in", "task_failed", "device_offline"];
    (state.meta.notification_events || Object.keys(EVENT_LABELS)).forEach((e) => {
      eventsBox.appendChild(el("label", { class: "checkline" }, el("input", { type: "checkbox", value: e, checked: events.includes(e) }), el("span", { text: EVENT_LABELS[e] || e })));
    });
    const configBox = el("div", {});
    const renderConfig = () => {
      clear(configBox);
      const t = type.value;
      if (t === "telegram") {
        configBox.appendChild(el("div", { class: "form-row" },
          el("div", { class: "field" }, el("label", { text: "Bot Token" }), el("input", { type: "password", class: "cfg-bot-token", placeholder: isEdit ? "留空表示不修改" : "123456:ABC..." })),
          el("div", { class: "field" }, el("label", { text: "Chat ID" }), el("input", { type: "text", class: "cfg-chat-id", value: channel && channel.config ? (channel.config.chat_id || "") : "" })),
        ));
      } else if (t === "wecom") {
        configBox.appendChild(el("div", { class: "field" }, el("label", { text: "群机器人 Webhook" }), el("input", { type: "password", class: "cfg-webhook", placeholder: isEdit ? "留空表示不修改" : "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." })));
      } else if (t === "dingtalk") {
        configBox.appendChild(el("div", { class: "form-row" },
          el("div", { class: "field" }, el("label", { text: "群机器人 Webhook" }), el("input", { type: "password", class: "cfg-webhook", placeholder: isEdit ? "留空表示不修改" : "https://oapi.dingtalk.com/robot/send?access_token=..." })),
          el("div", { class: "field" }, el("label", { text: "加签密钥（可选）" }), el("input", { type: "password", class: "cfg-secret", placeholder: isEdit ? "留空表示不修改" : "" })),
        ));
      } else if (t === "email") {
        configBox.appendChild(el("div", { class: "form-row" },
          el("div", { class: "field" }, el("label", { text: "接收地址" }), el("input", { type: "text", class: "cfg-to", value: channel && channel.config ? (channel.config.to || "") : "" })),
          el("div", { class: "field" }, el("label", { text: "发件地址（可选）" }), el("input", { type: "text", class: "cfg-from", value: channel && channel.config ? (channel.config.from || "") : "" })),
        ));
        configBox.appendChild(el("div", { class: "notice", text: "邮件通过 Resend API 发送，需配置 Worker Secret RESEND_API_KEY 及发件域名。" }));
      }
    };
    type.addEventListener("change", renderConfig);
    renderConfig();
    const enabledSw = switchInput(channel ? !!channel.enabled : true, "启用此渠道");
    modal({
      title: isEdit ? "编辑通知渠道" : "添加通知渠道",
      size: "wide",
      body: el("form", {},
        el("div", { class: "form-row" },
          el("div", { class: "field" }, el("label", { text: "渠道名称" }), name),
          el("div", { class: "field" }, el("label", { text: "渠道类型" }), type),
        ),
        el("div", { class: "form-row" },
          el("div", { class: "field" }, el("label", { text: "适用分组" }), group),
          el("div", { class: "field" }, el("label", { text: "状态" }), enabledSw.wrap),
        ),
        el("div", { class: "field" }, el("label", { text: "订阅事件" }), eventsBox),
        configBox,
      ),
      actions: [
        { label: "取消" },
        {
          label: isEdit ? "保存修改" : "创建渠道",
          kind: "btn-primary",
          onClick: async () => {
            const selected = Array.from(eventsBox.querySelectorAll("input[type=checkbox]:checked")).map((i) => i.value);
            const body = { name: name.value.trim(), type: type.value, group_id: group.value, events: selected, enabled: enabledSw.input.checked };
            const config = {};
            const read = (sel) => { const input = configBox.querySelector(sel); return input ? input.value.trim() : ""; };
            if (type.value === "telegram") { if (read(".cfg-bot-token")) config.bot_token = read(".cfg-bot-token"); if (read(".cfg-chat-id")) config.chat_id = read(".cfg-chat-id"); }
            if (type.value === "wecom") { if (read(".cfg-webhook")) config.webhook = read(".cfg-webhook"); }
            if (type.value === "dingtalk") { if (read(".cfg-webhook")) config.webhook = read(".cfg-webhook"); if (read(".cfg-secret")) config.secret = read(".cfg-secret"); }
            if (type.value === "email") { if (read(".cfg-to")) config.to = read(".cfg-to"); if (read(".cfg-from")) config.from = read(".cfg-from"); }
            if (Object.keys(config).length) body.config = config;
            if (!body.name) { toast("渠道名称必填", true); return false; }
            if (!body.events.length) { toast("至少选择一个订阅事件", true); return false; }
            try {
              if (isEdit) await api(`/api/admin/notifications/${encodeURIComponent(channel.id)}`, { method: "PATCH", body });
              else await api("/api/admin/notifications", { method: "POST", body });
              toast("通知渠道已保存");
              renderRoute();
              return true;
            } catch (err) { toast(errorText(err), true); return false; }
          },
        },
      ],
    });
  }

  /* ==================== MONITOR ==================== */
  async function renderMonitor(params) {
    setTitle("监控大盘", "短信收发趋势、送达率与设备分布统计");
    await ensureMeta();
    const deviceId = params.get("device_id") || "";
    const days = params.get("days") || "7";
    const applyFilter = (nextDev, nextDays) => {
      const next = new URLSearchParams({ days: nextDays });
      if (nextDev) next.set("device_id", nextDev);
      go("monitor", next);
    };

    const query = new URLSearchParams({ days, ...(deviceId ? { device_id: deviceId } : {}) });
    const data = await api(`/api/admin/metrics?${query.toString()}`);
    const totals = data.series.reduce((acc, d) => { acc.received += d.received; acc.sent += d.sent; return acc; }, { received: 0, sent: 0 });
    const statusCounts = data.status_counts || {};
    const known = Object.values(statusCounts).reduce((a, b) => a + number(b), 0);
    const failed = number(statusCounts.failed);
    const unknown = number(statusCounts.unknown);
    const delivered = number(statusCounts.delivered);

    const statGrid = el("div", { class: "stat-grid" },
      statCard("在线设备", `${data.online} / ${data.devices}`, "当前在线数", { accent: true }),
      statCard("区间收件", fmtNumber(totals.received), `近 ${days} 天`),
      statCard("区间发送", fmtNumber(totals.sent), `近 ${days} 天`),
      statCard("明确失败率", known ? `${((failed / known) * 100).toFixed(1)}%` : "0.0%", `${failed} 条失败`, { tone: failed > 0 ? "bad" : "" }),
      statCard("结果未知", fmtNumber(unknown), "需人工核实", { tone: unknown > 0 ? "warn" : "" }),
      statCard("确认送达", fmtNumber(delivered), "已收到回执"),
    );

    const deviceSelect = deviceOptions(deviceId, true, "全部设备", (v) => applyFilter(v, days));
    const daysSeg = el("div", { class: "seg" },
      [["1", "24小时"], ["7", "7天"], ["30", "30天"], ["90", "90天"]].map(([val, label]) => el("button", {
        type: "button",
        class: days === val ? "active" : "",
        text: label,
        onclick: () => applyFilter(deviceId, val),
      })),
    );

    const toolbar = el("div", { class: "toolbar" },
      deviceSelect,
      daysSeg,
      el("div", { class: "grow" }),
      el("div", { class: "legend" },
        el("span", {}, el("i", { style: { background: "#93c5fd" } }), "收件"),
        el("span", {}, el("i", { style: { background: "var(--brand)" } }), "发送"),
      ),
    );

    const series = data.series || [];
    const max = Math.max(1, ...series.map((d) => Math.max(d.received, d.sent)));
    const labelStep = series.length > 35 ? 7 : series.length > 14 ? 3 : 1;
    const chart = el("div", { class: "chart" });
    const dayRow = el("div", { class: "chart-days" });

    series.forEach((d, idx) => {
      chart.appendChild(el("div", { class: "chart-col", title: `${d.day}\n收件：${d.received} 条\n发送：${d.sent} 条` },
        el("div", { class: "chart-bars" },
          el("div", { class: "chart-bar", style: { height: `${d.received ? Math.max(4, (d.received / max) * 100) : 1}%`, opacity: d.received ? "1" : "0.25" } }),
          el("div", { class: "chart-bar tx", style: { height: `${d.sent ? Math.max(4, (d.sent / max) * 100) : 1}%`, opacity: d.sent ? "1" : "0.25" } }),
        ),
      ));
      const showLabel = idx % labelStep === 0 || idx === series.length - 1;
      dayRow.appendChild(el("div", { class: "chart-day", text: showLabel ? String(d.day || "").slice(5) : "" }));
    });

    const statusRows = Object.entries(statusCounts).sort((a, b) => number(b[1]) - number(a[1])).map(([st, count]) => [statusBadge(st), el("span", { class: "num", text: fmtNumber(count) })]);
    const byDevice = tableWrap(["设备", "收件", "发送"], (data.by_device || []).map((d) => [
      el("div", {}, el("div", { text: d.name }), el("div", { class: "cell-sub mono", text: d.device_id })),
      el("span", { class: "num", text: fmtNumber(d.rx) }),
      el("span", { class: "num", text: fmtNumber(d.tx) }),
    ]), { onRowClick: (_, idx) => openDeviceModal(data.by_device[idx].device_id) });

    return frag(
      statGrid,
      card("收发趋势", frag(toolbar, el("div", { class: "card-body" }, series.length ? el("div", { class: "chart-wrap" }, chart, dayRow) : emptyNode("暂无趋势数据")))),
      el("div", { class: "grid grid-2" },
        card("任务状态分布", statusRows.length ? tableWrap(["状态", "数量"], statusRows) : emptyNode("暂无任务数据")),
        card("按设备统计", byDevice),
      ),
    );
  }

  /* ==================== ARCHIVE ==================== */
  async function renderArchive() {
    setTitle("归档与清除", "将 D1 历史明细导出至私有 R2；支持校验后删除热数据");
    await ensureMeta();
    const data = await api("/api/admin/archives?limit=50");

    const table = tableWrap(["创建时间", "数据类型", "设备范围", "日期区间", "条数", "文件大小", "状态", "操作"], (data.items || []).map((a) => [
      el("span", { class: "nowrap num small", text: fmtTime(a.created_at) }),
      kindLabel(a.kind),
      a.device_name || a.device_id || "全部设备",
      el("span", { class: "num small", text: `${fmtDay(a.from_ts)} ~ ${fmtDay(a.to_ts)}` }),
      el("span", { class: "num", text: fmtNumber(a.row_count) }),
      el("span", { class: "num small", text: fmtBytes(a.bytes) }),
      a.hot_deleted_at ? badge("热数据已删", "badge-warn") : badge("仅归档", "badge-ok"),
      el("div", { class: "inline-tight" },
        el("button", { class: "btn btn-xs", type: "button", onclick: () => downloadArchive(a), text: "下载" }),
        el("button", {
          class: "btn btn-xs btn-danger-soft",
          type: "button",
          onclick: async () => {
            if (!(await confirmDialog("删除归档文件", "仅删除 R2 归档对象和记录，不影响 D1 数据库。确定继续？", { danger: true }))) return;
            try { await api(`/api/admin/archives/${encodeURIComponent(a.id)}`, { method: "DELETE" }); toast("归档已删除"); renderRoute(); } catch (err) { toast(errorText(err), true); }
          },
          text: "删除",
        }),
      ),
    ]), { empty: "暂无归档记录，点击右上角「新建归档」导出历史数据" });

    return card(
      "归档记录",
      table,
      el("button", { class: "btn btn-sm btn-primary", type: "button", onclick: openCreateArchiveModal, text: "+ 新建归档" }),
      "归档仅作用于云端 D1/R2，不影响设备端本地队列",
    );
  }

  async function openCreateArchiveModal() {
    await ensureMeta();
    const kind = el("select", {},
      el("option", { value: "sms_messages", text: "短信记录 (sms_messages)" }),
      el("option", { value: "status_samples", text: "状态采样 (status_samples)" }),
      el("option", { value: "audit_logs", text: "审计日志 (audit_logs)" }),
    );
    const device = deviceOptions("", true, "全部授权设备");
    device.style.maxWidth = "none";
    device.style.width = "100%";
    const now = new Date();
    const from = el("input", { type: "date", value: new Date(now.getTime() - 7 * 86400000).toISOString().slice(0, 10) });
    const to = el("input", { type: "date", value: now.toISOString().slice(0, 10) });
    const deleteHotSw = switchInput(false, "归档校验成功后删除 D1 原文（不可撤销）");
    const previewBox = el("div", { class: "notice hidden" });

    modal({
      title: "新建数据归档",
      subtitle: "导出为 .ndjson.gz 存入私有 R2 存储桶",
      body: el("form", {},
        el("div", { class: "form-row" },
          el("div", { class: "field" }, el("label", { text: "数据类型" }), kind),
          el("div", { class: "field" }, el("label", { text: "设备范围" }), device),
        ),
        el("div", { class: "form-row" },
          el("div", { class: "field" }, el("label", { text: "开始日期（UTC）" }), from),
          el("div", { class: "field" }, el("label", { text: "结束日期（UTC）" }), to),
        ),
        el("div", { class: "field" }, el("label", { text: "热数据处理" }), deleteHotSw.wrap),
        previewBox,
      ),
      actions: [
        {
          label: "预览条数",
          close: false,
          onClick: async () => {
            try {
              const res = await api("/api/admin/archives/preview", { method: "POST", body: archiveBody(kind.value, device.value, from.value, to.value) });
              previewBox.textContent = `所选范围内约有 ${fmtNumber(res.count)} 条记录可归档。`;
              previewBox.classList.remove("hidden");
            } catch (err) { toast(errorText(err), true); }
            return false;
          },
        },
        { spacer: true },
        { label: "取消" },
        {
          label: "开始归档",
          kind: "btn-primary",
          onClick: async () => {
            const body = archiveBody(kind.value, device.value, from.value, to.value);
            body.delete_hot = deleteHotSw.input.checked;
            const ok = await confirmDialog(
              "确认执行归档",
              body.delete_hot ? "将导出至 R2 并在校验对象存在后删除对应 D1 热数据，此操作不可撤销！" : "将仅导出副本至 R2，保留 D1 原文。",
              { danger: body.delete_hot, confirmLabel: "确认执行" },
            );
            if (!ok) return false;
            try {
              const res = await api("/api/admin/archives", { method: "POST", body });
              toast(`归档完成：共 ${fmtNumber(res.row_count)} 条`);
              renderRoute();
              return true;
            } catch (err) { toast(errorText(err), true); return false; }
          },
        },
      ],
    });
  }

  function archiveBody(kind, deviceId, from, to) {
    const fromTs = Math.floor(new Date(`${from}T00:00:00Z`).getTime() / 1000);
    const toTs = Math.floor(new Date(`${to}T00:00:00Z`).getTime() / 1000) + 86400;
    return { kind, device_id: deviceId || undefined, from_ts: fromTs, to_ts: toTs };
  }

  function kindLabel(kind) {
    return { sms_messages: "短信记录", status_samples: "状态采样", audit_logs: "审计日志" }[kind] || kind;
  }

  async function downloadArchive(row) {
    try {
      const res = await fetch(`/api/admin/archives/${encodeURIComponent(row.id)}/download`, { credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = el("a", { href: url, download: `${row.id}.ndjson.gz` });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) { toast(`下载失败：${err.message}`, true); }
  }

  /* ==================== FOTA ==================== */
  async function renderFota() {
    setTitle("固件升级", "FOTA 版本发布、灰度控制与私有 R2 固件包管理");
    const data = await api("/api/admin/fota");
    const items = data.items || [];

    const fotaStatus = (s) => {
      if (s === "published") return badge("已发布", "badge-ok");
      if (s === "paused") return badge("已暂停", "badge-warn");
      if (s === "archived") return badge("已归档", "badge-muted");
      return badge("草稿", "badge-info");
    };

    const table = tableWrap(["目标版本", "硬件", "源版本", "渠道", "灰度", "状态", "升级包", "创建时间", "操作"], items.map((r) => [
      el("span", { class: "mono primary", text: r.version }),
      r.hardware,
      el("span", { class: "mono small", text: r.source_version || "全部" }),
      badge(r.channel === "stable" ? "稳定" : r.channel === "gray" ? "灰度" : "测试", "badge-muted"),
      el("span", { class: "num", text: `${r.rollout_percent}%` }),
      fotaStatus(r.status),
      r.size ? el("span", { class: "num small", text: fmtBytes(r.size) }) : badge("未上传", "badge-warn"),
      el("span", { class: "nowrap num small", text: fmtTime(r.created_at) }),
      el("div", { class: "inline-tight" },
        fotaUploadButton(r),
        el("button", { class: "btn btn-xs", type: "button", text: "管理", onclick: (e) => { e.stopPropagation(); openFotaDetailModal(r); } }),
      ),
    ]), { onRowClick: (_, idx) => openFotaDetailModal(items[idx]), empty: "暂无固件版本记录" });

    return frag(
      el("div", { class: "toolbar-plain" },
        badge(data.enabled ? "全局 FOTA 已启用" : "全局 FOTA 未启用", data.enabled ? "badge-ok" : "badge-warn"),
        !data.enabled ? el("a", { href: "#/settings", class: "small", text: "前往系统配置开启 fota_enabled →" }) : null,
        el("div", { class: "grow" }),
        el("button", { class: "btn btn-primary", type: "button", onclick: fotaCreateModal, text: "+ 登记升级包" }),
      ),
      card("版本发布列表", table, null, "点击行可调整灰度比例、查看校验哈希或变更发布状态"),
    );
  }

  function openFotaDetailModal(row) {
    const statusSel = el("select", {},
      el("option", { value: "draft", text: "草稿 (draft)", selected: row.status === "draft" }),
      el("option", { value: "published", text: "已发布 (published)", selected: row.status === "published" }),
      el("option", { value: "paused", text: "已暂停 (paused)", selected: row.status === "paused" }),
      el("option", { value: "archived", text: "已归档 (archived)", selected: row.status === "archived" }),
    );
    const rolloutInput = el("input", { type: "number", min: "0", max: "100", value: String(row.rollout_percent ?? 0) });

    modal({
      title: `固件版本 ${row.version}`,
      subtitle: `${row.hardware} · 渠道 ${row.channel}`,
      body: frag(
        kvGrid([
          ["发布 ID", el("span", { class: "mono small", text: row.id })],
          ["源版本限制", row.source_version || "不限"],
          ["升级包大小", row.size ? fmtBytes(row.size) : "未上传"],
          ["创建时间", fmtTime(row.created_at)],
          ["SHA-256", el("span", { class: "mono small", text: row.sha256 || "—" })],
          ["对象路径", el("span", { class: "mono small", text: row.object_key || "—" })],
        ]),
        row.notes ? el("div", { class: "detail-section" }, el("h4", { text: "版本说明" }), el("div", { class: "small", text: row.notes })) : null,
        el("div", { class: "detail-section" },
          el("h4", { text: "发布控制" }),
          el("div", { class: "form-row" },
            el("div", { class: "field" }, el("label", { text: "发布状态" }), statusSel),
            el("div", { class: "field" }, el("label", { text: "灰度比例 (%)" }), rolloutInput),
          ),
        ),
      ),
      actions: [
        { label: "取消" },
        {
          label: "保存发布设置",
          kind: "btn-primary",
          onClick: async () => {
            try {
              await api(`/api/admin/fota/${encodeURIComponent(row.id)}`, {
                method: "PATCH",
                body: { status: statusSel.value, rollout_percent: Number(rolloutInput.value) },
              });
              toast("发布设置已更新");
              renderRoute();
              return true;
            } catch (err) { toast(errorText(err), true); return false; }
          },
        },
      ],
    });
  }

  function fotaUploadButton(row) {
    const input = el("input", {
      type: "file",
      style: { display: "none" },
      onchange: async () => {
        const file = input.files && input.files[0];
        if (!file) return;
        if (!(await confirmDialog("上传升级包", `将 ${file.name}（${fmtBytes(file.size)}）上传到私有 R2？`))) return;
        try {
          const bytes = await file.arrayBuffer();
          await api(`/api/admin/fota/${encodeURIComponent(row.id)}/package`, {
            method: "PUT",
            rawBody: bytes,
            headers: { "Content-Type": "application/octet-stream" },
            timeout: 120000,
          });
          toast("升级包已上传");
          renderRoute();
        } catch (err) { toast(errorText(err), true); }
      },
    });
    return frag(input, el("button", { class: "btn btn-xs", type: "button", onclick: (e) => { e.stopPropagation(); input.click(); }, text: "上传包" }));
  }

  async function fotaCreateModal() {
    const version = el("input", { type: "text", placeholder: "例如 0.2.0" });
    const source = el("input", { type: "text", placeholder: "可选，例如 0.1.0" });
    const channel = el("select", {}, el("option", { value: "test", text: "测试" }), el("option", { value: "gray", text: "灰度" }), el("option", { value: "stable", text: "稳定" }));
    const rollout = el("input", { type: "number", value: "0", min: "0", max: "100" });
    const notes = el("textarea", { rows: 3, placeholder: "变更日志与注意事项" });
    modal({
      title: "登记升级包",
      subtitle: "先登记版本元数据，再上传 .bin 固件包",
      body: el("form", {},
        el("div", { class: "form-row" },
          el("div", { class: "field" }, el("label", { text: "目标版本" }), version),
          el("div", { class: "field" }, el("label", { text: "源版本（可选）" }), source),
        ),
        el("div", { class: "form-row" },
          el("div", { class: "field" }, el("label", { text: "发布渠道" }), channel),
          el("div", { class: "field" }, el("label", { text: "灰度比例（%）" }), rollout),
        ),
        el("div", { class: "field" }, el("label", { text: "版本说明" }), notes),
      ),
      actions: [
        { label: "取消" },
        {
          label: "登记版本",
          kind: "btn-primary",
          onClick: async () => {
            if (!version.value.trim()) { toast("目标版本必填", true); return false; }
            try {
              await api("/api/admin/fota", {
                method: "POST",
                body: { version: version.value.trim(), source_version: source.value.trim() || undefined, channel: channel.value, rollout_percent: Number(rollout.value), notes: notes.value },
              });
              toast("已登记，接下来可点击「上传包」");
              renderRoute();
              return true;
            } catch (err) { toast(errorText(err), true); return false; }
          },
        },
      ],
    });
    setTimeout(() => version.focus(), 50);
  }

  /* ==================== AUDIT LOGS ==================== */
  async function renderAudit(params) {
    setTitle("审计日志", "关键管理操作追踪，点击任意记录查看完整详情");
    await ensureMeta();
    const deviceId = params.get("device_id") || "";
    const query = new URLSearchParams({ limit: "100" });
    if (deviceId) query.set("device_id", deviceId);
    const data = await api(`/api/admin/audit?${query.toString()}`);
    const items = data.items || [];

    let keyword = "";
    const tableHost = el("div", {});
    const countLabel = el("span", { class: "muted small num" });

    const renderList = () => {
      const q = keyword.trim().toLowerCase();
      const filtered = !q ? items : items.filter((a) => `${a.actor || ""} ${a.action || ""} ${a.device_name || ""} ${a.device_id || ""} ${a.detail || ""}`.toLowerCase().includes(q));
      countLabel.textContent = `显示 ${filtered.length} 条`;
      clear(tableHost).appendChild(tableWrap(["时间", "操作者", "动作", "关联设备", "详情摘要"], filtered.map((a) => [
        el("span", { class: "nowrap num small", text: fmtTime(a.ts) }),
        a.actor || "—",
        badge(a.action || "—", "badge-muted"),
        a.device_name || a.device_id || "—",
        el("div", { class: "truncate mono small muted", text: a.detail || "—" }),
      ]), {
        onRowClick: (_, idx) => {
          const row = filtered[idx];
          let parsed = row.detail;
          try { if (typeof row.detail === "string") parsed = JSON.parse(row.detail); } catch { /* keep raw */ }
          modal({
            title: "审计记录详情",
            subtitle: `${row.action} · ${fmtTime(row.ts)}`,
            body: frag(
              kvGrid([
                ["时间", fmtTime(row.ts)],
                ["操作者", row.actor || "—"],
                ["动作", badge(row.action || "—", "badge-info")],
                ["关联设备", row.device_name ? `${row.device_name} (${row.device_id})` : (row.device_id || "—")],
                ["来源 IP", el("span", { class: "mono small", text: row.ip || "—" })],
              ]),
              el("div", { class: "detail-section" },
                el("h4", { text: "详细数据" }),
                jsonBlock(parsed || {}),
              ),
            ),
            actions: [
              { label: "复制详情", close: false, onClick: () => { copyText(typeof parsed === "string" ? parsed : JSON.stringify(parsed, null, 2)); return false; } },
              { label: "关闭", kind: "btn-primary" },
            ],
          });
        },
        empty: "暂无审计记录",
      }));
    };

    const search = searchInput("筛选操作者、动作或关键字…", "", null, (v) => { keyword = v; renderList(); });
    const device = deviceOptions(deviceId, true, "全部设备", (val) => go("audit", val ? new URLSearchParams({ device_id: val }) : null));
    const toolbar = el("div", { class: "toolbar" }, search.wrap, device, el("div", { class: "grow" }), countLabel);

    renderList();
    return card("最近审计记录", frag(toolbar, tableHost));
  }

  /* ==================== CHROME BINDING ==================== */
  function bindChrome() {
    $("#menuBtn").addEventListener("click", toggleNav);
    $("#scrim").addEventListener("click", closeNav);
    $("#refreshBtn").addEventListener("click", () => renderRoute());
    $("#globalSendBtn").addEventListener("click", () => openSendSmsModal());
    $("#logoutBtn").addEventListener("click", async () => {
      if (!(await confirmDialog("退出登录", "确定退出当前管理员会话？"))) return;
      try { await api("/api/admin/logout", { method: "POST" }); } catch { /* ignore */ }
      location.reload();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && state.modalStack.length) {
        const top = state.modalStack[state.modalStack.length - 1];
        if (top && !top.sticky) top.close();
      }
    });
    window.addEventListener("hashchange", () => { closeNav(); renderRoute(); });
    window.addEventListener("online", () => { $("#connText").textContent = "在线"; $("#connDot").style.background = "#10b981"; });
    window.addEventListener("offline", () => { $("#connText").textContent = "离线"; $("#connDot").style.background = "var(--bad)"; });
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindChrome();
    bootstrap();
  });
})();
