import { describe, expect, it } from "vitest";
import { toSupplierRefs } from "./ledgerRepo";

describe("toSupplierRefs", () => {
  it("يطابق قراءة الموردين السابقة: ترتيب عربي، والمؤرشف معلَّم، والغائب مُهمل، والاسم الغائب = المعرّف", () => {
    expect(
      toSupplierRefs([
        { id: "s3", data: { name: "المورد (ج)", status: "active" } },
        { id: "s1", data: { name: "المورد (أ)", status: "archived" } },
        { id: "s9", data: undefined },
        { id: "s2", data: { status: "active" } },
      ]),
    ).toEqual([
      { id: "s1", name: "المورد (أ)", archived: true },
      { id: "s3", name: "المورد (ج)", archived: false },
      { id: "s2", name: "s2", archived: false },
    ]);
  });
});
