import { describe, expect, it } from "vitest";
import { parseEntry } from "./ledger";
import {
  DELETED,
  emptyWhileLoading,
  groupDone,
  groupKeyOf,
  groupLabel,
  haystackOf,
  highlight,
  NO_DATE,
  normalize,
  pendingLabel,
  search,
  type SearchEntry,
} from "./search";

const ent = (id: string, d: Record<string, unknown>, deleted = false): SearchEntry => ({
  ...parseEntry(id, { supplierId: "s1", ...d }),
  deleted,
});
const SUP = [
  { id: "s1", name: "المورد (أ)" },
  { id: "s2", name: "مؤسسة الإسمنت" },
];
const ENT = [
  ent("a", {
    kind: "inv",
    date: "2026-10-02",
    mainRef: "10002",
    refNo: "P10002",
    details: "فاتورة مشتريات",
    credit: 250050,
  }),
  ent("b", {
    kind: "inv",
    date: "2026-09-15",
    mainRef: "20001",
    refNo: "P20001",
    details: "إسمنت مقاوم",
    credit: 400000,
    supplierId: "s2",
  }),
  ent("c", {
    kind: "misc",
    date: "2026-10-05",
    mainRef: "0501",
    refNo: "MISC/2026/10/0501",
    voucher: "305",
    details: "سداد",
    debit: 250000,
  }),
  ent("d", { kind: "note", date: "2026-10-03", note: "اتصال لتأكيد التوريد" }),
  ent(
    "e",
    {
      kind: "inv",
      date: "2026-10-09",
      mainRef: "10009",
      refNo: "P10009",
      details: "فاتورة مشتريات",
      credit: 1000,
    },
    true,
  ),
];
const nameOf = (id: string) => SUP.find((s) => s.id === id)?.name ?? "";
const run = (q: string) => search(q, ENT, SUP, (e) => haystackOf(e, nameOf(e.supplierId)));

describe("البحث العام", () => {
  it("التطبيع: الهمزات والتاء المربوطة والياء والأرقام العربية والتشكيل", () => {
    expect(normalize("إسمنتٌ مؤسسة على ٢٠٢٦")).toBe("اسمنت مؤسسه علي 2026");
  });

  it("كل الكلمات يجب أن تطابق، والأحدث أولاً والمحذوف آخراً", () => {
    expect(run("مشتريات").entries.map((x) => x.id)).toEqual(["a", "e"]);
    expect(run("اسمنت").suppliers.map((x) => x.id)).toEqual(["s2"]);
    expect(run("اسمنت").entries.map((x) => x.id)).toEqual(["b"]);
    expect(run("مشتريات 10002").entries.map((x) => x.id)).toEqual(["a"]);
    expect(run("   ").total).toBe(0);
  });

  it("المبلغ بلا فواصل وبها، والسند والرقم المرجعي والملاحظة", () => {
    expect(
      run("2500")
        .entries.map((x) => x.id)
        .sort(),
    ).toEqual(["a", "c"]);
    expect(run("2,500.50").entries.map((x) => x.id)).toEqual(["a"]);
    expect(run("٣٠٥").entries.map((x) => x.id)).toEqual(["c"]);
    expect(run("MISC/2026/10").entries.map((x) => x.id)).toEqual(["c"]);
    expect(run("التوريد").entries.map((x) => x.id)).toEqual(["d"]);
  });

  it("الإبراز على النص الأصلي ولو اختلفت الهمزة", () => {
    expect(highlight("إسمنت مقاوم", "اسمنت")).toEqual([
      { text: "إسمنت", hit: true },
      { text: " مقاوم", hit: false },
    ]);
    expect(highlight("P10002", "x")).toEqual([{ text: "P10002", hit: false }]);
  });
});

describe("مجموعات السنوات (البحث على أجزاء)", () => {
  const mk = (id: string, date: string, deleted = false) => ({ id, date, deleted }) as SearchEntry;

  it("المفتاح: السنة، و«بلا تاريخ»، والمحذوف في مجموعة واحدة", () => {
    expect(groupKeyOf(mk("a", "2026-03-01"))).toBe("2026");
    expect(groupKeyOf(mk("b", ""))).toBe(NO_DATE);
    expect(groupKeyOf(mk("c", "2026-03-01", true))).toBe(DELETED);
    expect([groupLabel("2025"), groupLabel(NO_DATE), groupLabel(DELETED)]).toEqual([
      "2025",
      "بلا تاريخ",
      "المحذوفة",
    ]);
  });

  it("الاكتمال أثناء التحميل من الأحدث: الأحدث من سنة أقدم حركة وصلت فقط", () => {
    expect(groupDone("2026", "2025-11-30")).toBe(true);
    expect(groupDone("2025", "2025-11-30")).toBe(false);
    expect(groupDone(NO_DATE, "2020-01-01")).toBe(false);
    expect(groupDone(DELETED, "2020-01-01")).toBe(false);
    expect(groupDone("2020", "")).toBe(false);
    for (const k of ["2026", NO_DATE, DELETED]) expect(groupDone(k, null)).toBe(true);
  });

  it("نصوص الانتظار و«لا نتائج» أثناء التحميل", () => {
    expect(pendingLabel("2025-11-30")).toBe("بقية 2025 وما قبلها");
    expect(pendingLabel("")).toBe("الحركات بلا تاريخ");
    expect(emptyWhileLoading("2025-11-30", "2026-10-27")).toBe(
      "لا نتائج في 2026، والبحث مستمر في بقية 2025 وما قبلها.",
    );
    expect(emptyWhileLoading("2023-05-01", "2026-10-27")).toBe(
      "لا نتائج في 2024–2026، والبحث مستمر في بقية 2023 وما قبلها.",
    );
    expect(emptyWhileLoading("2026-05-01", "2026-10-27")).toBe(
      "لا نتائج حتى الآن، والبحث مستمر في بقية 2026 وما قبلها.",
    );
  });

  it("عدد المطابق في كل مجموعة قبل القص", () => {
    const es = [mk("1", "2026-01-01"), mk("2", "2025-01-01"), mk("3", "2026-02-01", true), mk("4", "")];
    const r = search("x", es, [], () => "x");
    expect(Object.fromEntries(r.groups)).toEqual({ "2026": 1, "2025": 1, [DELETED]: 1, [NO_DATE]: 1 });
    expect(r.entries.map(groupKeyOf)).toEqual(["2026", "2025", NO_DATE, DELETED]);
  });
});
