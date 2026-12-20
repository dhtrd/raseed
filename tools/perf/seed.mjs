// بيانات وهمية بحجم الإنتاج (19 مورداً، 2,603 حركة) على المحاكي فقط.
import { createRequire } from "node:module";
const req = createRequire(new URL("../../package.json", import.meta.url));
const { initializeApp } = req("firebase-admin/app");
const { getAuth } = req("firebase-admin/auth");
const { getFirestore } = req("firebase-admin/firestore");
// المحاكي فقط: يرفض العمل بلا متغيرات المحاكي، فلا يلمس مشروع الإنتاج أبداً
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST)
  throw new Error("أداة القياس تعمل على المحاكي فقط: npm run perf");
initializeApp({ projectId: "demo-raseed" });
const auth = getAuth(),
  db = getFirestore();
const OWNER = { email: "owner@example.com", password: "Tq7#mLx9!pR2vZ" };
const u = await auth.createUser({ email: OWNER.email, password: OWNER.password, displayName: "المالك" });
await db.doc(`users/${u.uid}`).set({
  displayName: "المالك",
  login: OWNER.email,
  role: "owner",
  assigned: [],
  active: true,
  mustChangePassword: false,
  auditId: "seed",
  createdAt: new Date(),
  updatedAt: new Date(),
});
const letters = "أبجدهوزحطيكلمنسعفصق".split("");
let rnd = 7;
const r = () => (rnd = (rnd * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const W = 400;
let batch = db.batch(),
  n = 0,
  total = 0;
const flush = async () => {
  if (n) {
    await batch.commit();
    batch = db.batch();
    n = 0;
  }
};
const counts = { inv: 0, misc: 0, untyped: 0 };
for (let s = 1; s <= 19; s++) {
  const sid = `s${String(s).padStart(2, "0")}`;
  await db
    .doc(`suppliers/${sid}`)
    .set({ name: `المورد (${letters[s - 1]})`, status: "active", auditId: "seed" });
  const per = s === 1 ? 600 : Math.round(2003 / 18) + (s === 19 ? 2003 - 111 * 18 : 0);
  for (let i = 0; i < per && total < 2603; i++, total++) {
    const kind = total < 20 ? "untyped" : total % 100 < 58 ? "inv" : "misc";
    counts[kind]++;
    const day = new Date(Date.UTC(2025, 0, 1) + Math.floor((i / per) * 715) * 864e5)
      .toISOString()
      .slice(0, 10);
    const amt = Math.round(r() * 5e6);
    const ref = kind === "inv" ? String(10000 + i) : String(1000 + i).slice(-4);
    batch.set(db.doc(`entries/m-${sid}-r${i + 2}`), {
      supplierId: sid,
      kind,
      date: day,
      mainRef: ref,
      refNo:
        kind === "inv"
          ? `P${ref}`
          : kind === "misc"
            ? `MISC/${day.slice(0, 4)}/${day.slice(5, 7)}/${ref}`
            : "",
      voucher: String(300 + i),
      details: kind === "inv" ? "فاتورة مشتريات وهمية" : "سداد وهمي",
      note: "",
      debit: kind === "misc" ? amt : 0,
      credit: kind === "misc" ? 0 : amt,
      reversed: false,
      needsManualFix: kind === "untyped",
      deleted: false,
      ...(kind === "inv" ? { odoo: { entered: r() > 0.5, by: "migration" } } : {}),
      auditId: "seed",
      createdBy: "migration",
      createdAt: new Date(),
      updatedAt: new Date(Date.UTC(2026, 9, 10) + total * 1000),
    });
    if (kind === "untyped")
      batch.set(db.doc(`migrationIssues/m-${sid}-r${i + 2}`), {
        entryId: `m-${sid}-r${i + 2}`,
        supplierId: sid,
        supplierName: `المورد`,
        sheet: sid,
        row: i + 2,
        issues: [{ code: "untyped", text: "بلا نوع" }],
        resolved: false,
        createdAt: new Date(),
      });
    if (++n >= W) await flush();
  }
}
await flush();
await db.doc("settings/lock").set({ lockedThrough: "2025-12-31", auditId: "seed" });
console.log("seeded", total, counts);
