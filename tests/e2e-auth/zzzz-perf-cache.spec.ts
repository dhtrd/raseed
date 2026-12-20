import { expect, test, type Page } from "@playwright/test";
import { adminDb } from "./cleanup";
import { OWNER } from "./seed";

/**
 * بندا «أ» و«ب» في docs/PERF_AUDIT.md: ذاكرة الأرصدة للجلسة ومستمع الموردين المشترك.
 * - العودة إلى الأرصدة بلا تغيير: الأرقام نفسها ولا طلب تجميع واحد.
 * - تغيير من مستخدم آخر (هنا Admin SDK): الأرقام تتحدث وتطابق حساباً جديداً، والذاكرة لا تُظهر القديم.
 * - مورد يُضاف من مكان آخر يظهر بلا إعادة تحميل.
 */
test.describe.configure({ mode: "serial" });

const EXT_ENTRY = "perf-ext-1";
const EXT_SUP = "perf-sup-1";

test.afterAll(async () => {
  const db = adminDb();
  await db.doc(`entries/${EXT_ENTRY}`).delete();
  await db.doc(`suppliers/${EXT_SUP}`).delete();
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("البريد الإلكتروني").fill(OWNER.email);
  await page.getByRole("textbox", { name: "كلمة المرور مطلوب" }).fill(OWNER.password);
  await page.getByRole("button", { name: "دخول" }).click();
  await expect(page.getByRole("heading", { name: "أرصدة الموردين" })).toBeVisible();
}

const rowOf = (page: Page, name: RegExp) =>
  page.locator("tr", { has: page.getByRole("rowheader", { name }) });
const cellsOf = async (page: Page) =>
  (
    await rowOf(page, /المورد \(أ\)/)
      .locator("td")
      .allInnerTexts()
  ).join("|");
const toNum = (t: string) => Number(t.replace(/[^\d.-]/g, ""));

function riyadhToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh" }).format(new Date());
}

test("العودة إلى الأرصدة من الذاكرة بلا طلبات، وتغيير خارجي يُحدّث الأرقام بدقة", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let aggregations = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("runAggregationQuery")) aggregations++;
  });
  await login(page);
  const footer = page.locator("main tfoot td");
  await expect(footer.first()).toBeVisible();
  // الحساب الأول اكتمل (لا تحديث جارٍ)
  await page.waitForTimeout(2500);
  const before = await cellsOf(page);
  const totals = await footer.allInnerTexts();

  // كشف المورد ثم العودة: الأرقام نفسها من الذاكرة، بلا أي طلب تجميع للأرصدة
  await page.locator("main a", { hasText: "المورد (أ)" }).first().click();
  await expect(page.locator("main tbody tr[data-entry]").first()).toBeVisible();
  await page.waitForTimeout(1000);
  aggregations = 0;
  await page.getByRole("link", { name: "الأرصدة" }).first().click();
  await expect(page.getByRole("heading", { name: "أرصدة الموردين" })).toBeVisible();
  await expect.poll(() => cellsOf(page)).toBe(before);
  expect(await footer.allInnerTexts()).toEqual(totals);
  await page.waitForTimeout(2000);
  expect(aggregations).toBe(0);

  // تغيير خارجي أثناء غياب اللوحة: فاتورة 123.45 للمورد (أ) بتاريخ اليوم
  await page.locator("main a", { hasText: "المورد (أ)" }).first().click();
  await expect(page.locator("main tbody tr[data-entry]").first()).toBeVisible();
  await adminDb()
    .doc(`entries/${EXT_ENTRY}`)
    .set({
      supplierId: "s1",
      kind: "inv",
      date: riyadhToday(),
      mainRef: "19876",
      refNo: "P19876",
      voucher: "",
      details: "اختبار الذاكرة",
      note: "",
      debit: 0,
      credit: 12345,
      reversed: false,
      needsManualFix: false,
      deleted: false,
      odoo: { entered: false },
      auditId: "seed",
      createdBy: "seed",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  await page.getByRole("link", { name: "الأرصدة" }).first().click();
  const finalCell = rowOf(page, /المورد \(أ\)/)
    .locator("td")
    .last();
  const oldFinal = toNum(before.split("|").at(-1) ?? "");
  await expect
    .poll(async () => toNum(await finalCell.innerText()), { timeout: 15000 })
    .toBeCloseTo(oldFinal - 123.45, 2);

  // المطابقة مع حساب جديد كامل: إعادة تحميل الصفحة (بلا ذاكرة) تعطي الأرقام نفسها
  await page.waitForTimeout(2500);
  const afterCached = await cellsOf(page);
  const afterTotals = await footer.allInnerTexts();
  await page.reload();
  await expect(page.getByRole("heading", { name: "أرصدة الموردين" })).toBeVisible();
  await expect(footer.first()).toBeVisible();
  await page.waitForTimeout(2500);
  expect(await cellsOf(page)).toBe(afterCached);
  expect(await footer.allInnerTexts()).toEqual(afterTotals);
});

test("مورد يُضاف من مكان آخر يظهر في الأرصدة بلا إعادة تحميل", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await expect(page.locator("main tfoot td").first()).toBeVisible();
  await adminDb()
    .doc(`suppliers/${EXT_SUP}`)
    .set({ name: "المورد (اختبار الأداء)", status: "active", auditId: "seed" });
  await expect(page.getByRole("rowheader", { name: /المورد \(اختبار الأداء\)/ })).toBeVisible({
    timeout: 15000,
  });
});
