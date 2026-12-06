import { describe, expect, it } from "vitest";
import { normalizePhone, maskPhone, isSecureUrl, base64UrlEncode, base64UrlDecode } from "../src/util";
import { checkSmsContent, sanitizeInventory } from "../src/validate";
import { mergeOverrides, validateOverrides } from "../src/settings";

describe("normalizePhone", () => {
  it("normalizes Chinese mobile numbers", () => {
    expect(normalizePhone("13800000000")).toBe("+8613800000000");
    expect(normalizePhone("+86 138-0000-0000")).toBe("+8613800000000");
    expect(normalizePhone("008613800000000")).toBe("+8613800000000");
  });
  it("keeps international numbers", () => {
    expect(normalizePhone("+1 (415) 555-0100")).toBe("+14155550100");
  });
  it("rejects invalid values", () => {
    expect(normalizePhone("")).toBeNull();
    expect(normalizePhone("abc")).toBeNull();
    expect(normalizePhone("123")).toBeNull();
    expect(normalizePhone("+123456789012345678901")).toBeNull();
  });
});

describe("maskPhone", () => {
  it("masks all but the first four and last four", () => {
    expect(maskPhone("+8613800001234")).toBe("+861****1234");
    expect(maskPhone("123")).toBe("123");
  });
});

describe("checkSmsContent", () => {
  const limits = { maxAsciiBytes: 160, maxUcs2Units: 70, allowUnicode: true };
  it("accepts a single ASCII segment", () => {
    expect(checkSmsContent("a".repeat(160), limits)).toMatchObject({ ok: true, unicode: false, bytes: 160, parts: 1 });
    expect(checkSmsContent("a".repeat(161), limits)).toMatchObject({ ok: false, code: "CONTENT_TOO_LONG" });
  });
  it("counts Chinese as UCS2 units", () => {
    expect(checkSmsContent("中".repeat(70), limits)).toMatchObject({ ok: true, unicode: true, units: 70 });
    expect(checkSmsContent("中".repeat(71), limits)).toMatchObject({ ok: false, code: "CONTENT_TOO_LONG" });
  });
  it("counts emoji as two UTF-16 units", () => {
    expect(checkSmsContent("😀".repeat(35), limits)).toMatchObject({ ok: true, units: 70 });
    expect(checkSmsContent("😀".repeat(36), limits)).toMatchObject({ ok: false, code: "CONTENT_TOO_LONG" });
  });
  it("respects unicode disabled", () => {
    expect(checkSmsContent("中文", { ...limits, allowUnicode: false })).toMatchObject({ ok: false, code: "CONTENT_UNICODE_DISABLED" });
  });
  it("rejects control characters", () => {
    expect(checkSmsContent("abc\u0000def", limits).ok).toBe(false);
    expect(checkSmsContent("line1\nline2", limits).ok).toBe(true);
  });
});

describe("sanitizeInventory", () => {
  it("keeps SIM identity hints and carrier fields", () => {
    const out = sanitizeInventory({
      model: "Air780E",
      sim_state: "ready",
      sim_slot: 0,
      iccid_last4: "1234",
      imsi: "460001234567890",
      number_last4: "0000",
      sim_home_mcc: "460",
      sim_home_mnc: "00",
      sim_home_plmn: "46000",
      sim_operator: "中国移动",
      rogue: "x".repeat(200),
    });
    expect(out).toMatchObject({
      sim_state: "ready",
      sim_slot: 0,
      iccid_last4: "1234",
      imsi_last4: "7890",
      number_last4: "0000",
      sim_home_mcc: "460",
      sim_home_mnc: "00",
      sim_home_plmn: "46000",
      sim_operator: "中国移动",
    });
    expect(out.rogue).toBeUndefined();
  });
});

describe("settings validation", () => {
  it("rejects unknown keys and out-of-range values", () => {
    const { issues } = validateOverrides({ nope: 1, report_interval_s: 5 });
    expect(issues.map((i) => i.key)).toContain("nope");
    expect(issues.map((i) => i.key)).toContain("report_interval_s");
  });
  it("merges scopes in order", () => {
    const merged = mergeOverrides([
      { report_interval_s: 600 },
      { report_interval_s: 120 },
      { sms_max_per_minute: 2 },
    ]);
    expect(merged.report_interval_s).toBe(120);
    expect(merged.sms_max_per_minute).toBe(2);
    expect(merged.sample_interval_s).toBe(30);
  });
  it("normalizes string lists", () => {
    const { overrides, issues } = validateOverrides({ sms_allowlist: [" +8613800000000 ", "+8613800000000", ""] });
    expect(issues).toEqual([]);
    expect(overrides.sms_allowlist).toEqual(["+8613800000000"]);
  });
});

describe("secure URL and cursor helpers", () => {
  it("rejects private and insecure callback URLs", () => {
    expect(isSecureUrl("https://example.com/sms/callback")).toBe(true);
    expect(isSecureUrl("http://example.com/callback")).toBe(false);
    expect(isSecureUrl("https://127.0.0.1/callback")).toBe(false);
    expect(isSecureUrl("https://10.0.0.8/callback")).toBe(false);
    expect(isSecureUrl("https://user:pass@example.com/callback")).toBe(false);
  });
  it("round-trips cursor values", () => {
    const encoded = base64UrlEncode(JSON.stringify({ id: "task_001", ts: 1765000000 }));
    expect(base64UrlDecode(encoded)).toBe('{"id":"task_001","ts":1765000000}');
  });
});
