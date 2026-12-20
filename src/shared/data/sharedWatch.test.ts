import { describe, expect, it, vi } from "vitest";
import { createSharedWatch, type StartWatch } from "./sharedWatch";

function fakeStart() {
  const calls: { onData: (d: number) => void; onError: (e: unknown) => void; stop: () => void }[] = [];
  const start: StartWatch<number> = (onData, onError) => {
    const stop = vi.fn();
    calls.push({ onData, onError, stop });
    return stop;
  };
  return { start, calls };
}

describe("createSharedWatch", () => {
  it("مستهلكان للمفتاح نفسه: مستمع واحد وبيانات واحدة", () => {
    const w = createSharedWatch<number>();
    const { start, calls } = fakeStart();
    const a = vi.fn();
    const b = vi.fn();
    w.subscribe("k", start, a);
    w.subscribe("k", start, b);
    expect(calls).toHaveLength(1);
    expect(w.get("k")).toEqual({ status: "loading" });
    calls[0]!.onData(7);
    expect(w.get("k")).toEqual({ status: "ready", data: 7 });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("إلغاء الاشتراك لا يوقف المستمع: اشتراك لاحق يجد البيانات بلا قراءة جديدة", () => {
    const w = createSharedWatch<number>();
    const { start, calls } = fakeStart();
    const un = w.subscribe("k", start, () => {});
    calls[0]!.onData(1);
    un();
    w.subscribe("k", start, () => {});
    expect(calls).toHaveLength(1);
    expect(calls[0]!.stop).not.toHaveBeenCalled();
    expect(w.get("k")).toEqual({ status: "ready", data: 1 });
  });

  it("مفتاحان مختلفان: مستمعان منفصلان", () => {
    const w = createSharedWatch<number>();
    const { start, calls } = fakeStart();
    w.subscribe("a", start, () => {});
    w.subscribe("b", start, () => {});
    expect(calls).toHaveLength(2);
  });

  it("الخطأ يوقف المستمع ويبقى ظاهراً، ثم يُعاد التشغيل عند اشتراك جديد بعد خروج الجميع", () => {
    const w = createSharedWatch<number>();
    const { start, calls } = fakeStart();
    const un = w.subscribe("k", start, () => {});
    const err = new Error("x");
    calls[0]!.onError(err);
    expect(calls[0]!.stop).toHaveBeenCalled();
    expect(w.get("k")).toEqual({ status: "error", error: err });
    un();
    w.subscribe("k", start, () => {});
    expect(calls).toHaveLength(2);
    expect(w.get("k")).toEqual({ status: "loading" });
  });

  it("retry يعيد التشغيل ويُبلغ المشتركين، وبيانات المستمع القديم تُهمل", () => {
    const w = createSharedWatch<number>();
    const { start, calls } = fakeStart();
    const fan = vi.fn();
    w.subscribe("k", start, fan);
    calls[0]!.onError(new Error("x"));
    w.retry("k");
    expect(calls).toHaveLength(2);
    calls[0]!.onData(99);
    expect(w.get("k")).toEqual({ status: "loading" });
    calls[1]!.onData(3);
    expect(w.get("k")).toEqual({ status: "ready", data: 3 });
  });

  it("reset يوقف كل المستمعات ويمسح البيانات", () => {
    const w = createSharedWatch<number>();
    const { start, calls } = fakeStart();
    w.subscribe("a", start, () => {});
    calls[0]!.onData(5);
    w.reset();
    expect(calls[0]!.stop).toHaveBeenCalled();
    expect(w.get("a")).toEqual({ status: "loading" });
    calls[0]!.onData(6);
    expect(w.get("a")).toEqual({ status: "loading" });
  });
});
