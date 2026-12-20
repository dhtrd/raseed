import { beforeEach, describe, expect, it, vi } from "vitest";

const agg = vi.fn();
vi.mock("firebase/firestore", async (orig) => ({
  ...(await orig<typeof import("firebase/firestore")>()),
  collection: vi.fn(() => ({})),
  query: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  sum: vi.fn((f: string) => ({ f })),
  getAggregateFromServer: (...a: unknown[]) => agg(...a),
}));
vi.mock("../../../shared/firebase/client", () => ({ firebase: () => ({ db: {} }) }));

const { openingBalance, resetCombinedSumsForTest } = await import("./ledgerRepo");

const res = (v: Record<string, number | null>) => ({ data: () => v });

describe("مجموعا المدين والدائن", () => {
  beforeEach(() => {
    agg.mockReset();
    resetCombinedSumsForTest();
  });

  it("طلب واحد بمجموعين، والغائب صفر", async () => {
    agg.mockResolvedValue(res({ debit: 500, credit: null }));
    await expect(openingBalance("s1", "2026-01-01")).resolves.toBe(500);
    expect(agg).toHaveBeenCalledTimes(1);
    expect(Object.keys(agg.mock.calls[0]?.[1] as object).sort()).toEqual(["credit", "debit"]);
  });

  it("فهرس ناقص: خطأ ظاهر ثم طلبان منفصلان بالأرقام نفسها، والطلبات التالية منفصلة مباشرة", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    agg.mockImplementation((_q, spec: Record<string, { f: string }>) => {
      const keys = Object.keys(spec);
      if (keys.length > 1) return Promise.reject(Object.assign(new Error("index"), { code: "failed-precondition" }));
      return Promise.resolve(res({ v: spec.v?.f === "debit" ? 900 : 250 }));
    });
    await expect(openingBalance("s1", "2026-01-01")).resolves.toBe(650);
    expect(err).toHaveBeenCalledTimes(1);
    expect(agg).toHaveBeenCalledTimes(3);
    agg.mockClear();
    await expect(openingBalance("s1", "2026-01-01")).resolves.toBe(650);
    expect(agg).toHaveBeenCalledTimes(2);
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });

  it("أي خطأ آخر يُرمى ولا يُبتلع", async () => {
    agg.mockRejectedValue(Object.assign(new Error("denied"), { code: "permission-denied" }));
    await expect(openingBalance("s1", "2026-01-01")).rejects.toThrow("denied");
    expect(agg).toHaveBeenCalledTimes(1);
  });
});
