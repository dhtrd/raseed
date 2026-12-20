import { beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateLedgerCache, loadLedgerCached, peekLedgerCache } from "./sessionCache";
import { clearSessionData } from "../../../shared/firebase/sessionData";

beforeEach(() => invalidateLedgerCache());

describe("ذاكرة الأرصدة للجلسة", () => {
  it("الطلب الثاني بالمفتاح نفسه لا يصل للخادم ويعيد النتيجة نفسها", async () => {
    const load = vi.fn(async () => ({ n: 1 }));
    const a = await loadLedgerCached("k", () => true, load);
    const b = await loadLedgerCached("k", () => true, load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(b).toBe(a);
    expect(peekLedgerCache("k")).toBe(a);
  });

  it("مفتاح آخر (إصدار دفتر أحدث أو فترة أخرى) يطلب من جديد", async () => {
    const load = vi.fn(async () => 1);
    await loadLedgerCached("v1", () => true, load);
    await loadLedgerCached("v2", () => true, load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("المستمع غير سليم: لا قراءة من الذاكرة ولا حفظ", async () => {
    const load = vi.fn(async () => 1);
    await loadLedgerCached("k", () => false, load);
    await loadLedgerCached("k", () => false, load);
    expect(load).toHaveBeenCalledTimes(2);
    expect(peekLedgerCache("k")).toBeUndefined();
  });

  it("تغيّر وصل أثناء الطلب: النتيجة تُعرض ولا تُحفظ", async () => {
    let release!: (v: number) => void;
    const p = loadLedgerCached("k", () => true, () => new Promise<number>((r) => (release = r)));
    invalidateLedgerCache();
    release(5);
    expect(await p).toBe(5);
    expect(peekLedgerCache("k")).toBeUndefined();
  });

  it("الخطأ يصل للمستدعي ولا يُحفظ", async () => {
    await expect(loadLedgerCached("k", () => true, async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(peekLedgerCache("k")).toBeUndefined();
  });

  it("انتهاء الجلسة يمسح الذاكرة", async () => {
    await loadLedgerCached("k", () => true, async () => 1);
    clearSessionData();
    expect(peekLedgerCache("k")).toBeUndefined();
  });
});
