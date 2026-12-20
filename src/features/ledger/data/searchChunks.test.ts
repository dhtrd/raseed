import { describe, expect, it, vi } from "vitest";

vi.mock("../../../shared/firebase/client", () => ({ firebase: () => ({ db: {} }) }));
const { loadInChunks } = await import("./searchRepo");

/** حركات وهمية مرتبة من الأحدث، والمؤشر هو الموضع */
const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `e${i}`,
    data: { date: `2026-${String(12 - Math.floor(i / 3)).padStart(2, "0")}-01` },
    cursor: i,
  }));

function source(list: ReturnType<typeof rows>, size: number) {
  return {
    size,
    page: vi.fn(async (after: number | null) => list.slice(after === null ? 0 : after + 1).slice(0, size)),
    full: vi.fn(async () => list),
  };
}

describe("التحميل على أجزاء", () => {
  it("يجلب كل الأجزاء ويبلّغ بعد كل جزء بعدد المحمّل وأقدم تاريخ، بلا إعادة قراءة", async () => {
    const list = rows(11);
    const src = source(list, 4);
    const seen: [number, number, string][] = [];
    const r = await loadInChunks({
      ...src,
      count: async () => 11,
      onChunk: (docs, total, oldest) => seen.push([docs.size, total, oldest]),
    });
    expect(seen).toEqual([
      [4, 11, "2026-11-01"],
      [8, 11, "2026-10-01"],
      [11, 11, "2026-09-01"],
    ]);
    expect([...r.docs.keys()]).toEqual(list.map((d) => d.id));
    expect(r).toMatchObject({ reads: 11, reloaded: false });
    expect(src.page).toHaveBeenCalledTimes(3);
    expect(src.full).not.toHaveBeenCalled();
  });

  it("جزء أخير ممتلئ تماماً: طلب فارغ ينهي الحلقة", async () => {
    const src = source(rows(8), 4);
    const r = await loadInChunks({ ...src, count: async () => 8, onChunk: () => {} });
    expect(src.page).toHaveBeenCalledTimes(3);
    expect(r.docs.size).toBe(8);
  });

  it("عدد مختلف عن الخادم (حركة تكررت أو فاتت أثناء التحميل): تحذير ظاهر ثم قراءة كاملة", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const list = rows(6);
    const src = source(list, 4);
    // حركة غيّر أحد تاريخها فظهرت في الجزأين وفاتت أخرى
    src.page.mockImplementation(async (after) =>
      after === null ? list.slice(0, 4) : [list[3]!, list[5]!].map((d) => ({ ...d })),
    );
    const r = await loadInChunks({ ...src, count: async () => 6, onChunk: () => {} });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(src.full).toHaveBeenCalledTimes(1);
    expect(r.reloaded).toBe(true);
    expect([...r.docs.keys()].sort()).toEqual(list.map((d) => d.id).sort());
    warn.mockRestore();
  });

  it("الخطأ يُرمى ولا يُبتلع", async () => {
    const src = source(rows(6), 4);
    src.page.mockRejectedValueOnce(new Error("offline"));
    await expect(loadInChunks({ ...src, count: async () => 6, onChunk: () => {} })).rejects.toThrow("offline");
  });
});
