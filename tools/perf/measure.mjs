/* global document -- داخل دوال waitForFunction التي تعمل في المتصفح */
// قياس الشاشات الرئيسية بجوال وشبكة 4G ضعيفة (docs/PERF_AUDIT.md). يعمل على المحاكي ببيانات seed.mjs الوهمية.
// المخرج: JSON بالوسيط لكل خطوة (الزمن، وطلبات Firestore بلا preflight، وطلبات التجميع، والبيانات المنزّلة).
import { createRequire } from "node:module";
const req = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = req("playwright");

const BASE = process.env.BASE ?? "http://127.0.0.1:4180/raseed";
const RUNS = Number(process.env.RUNS ?? 3);
/** 4G ضعيف: تأخير 150ms، تنزيل 1.6 ميغابت/ث، رفع 750 كيلوبت/ث؛ والمعالج أبطأ 4 مرات */
const NET = { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 };
const CPU = 4;
const median = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];

async function run() {
  const browser = await chromium.launch(
    process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {},
  );
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "ar-SA",
    timezoneId: "Asia/Riyadh",
  });
  // خطوط Google خارج القياس (لا تصل إليها بيئة الاختبار): أثرها غير محسوب، ويُذكر ذلك في التقرير
  const FONT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);
  await ctx.route(
    (url) => FONT_HOSTS.has(url.hostname),
    (r) => r.abort(),
  );
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", NET);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });

  const urls = new Map();
  const n = { fsReq: 0, agg: 0, fsBytes: 0, jsBytes: 0 };
  cdp.on("Network.requestWillBeSent", (e) => {
    urls.set(e.requestId, e.request.url);
    if (!e.request.url.includes(":8080/") || e.request.method === "OPTIONS") return;
    n.fsReq++;
    if (e.request.url.includes("runAggregationQuery")) n.agg++;
  });
  cdp.on("Network.dataReceived", (e) => {
    if ((urls.get(e.requestId) ?? "").includes(":8080/")) n.fsBytes += e.dataLength;
  });
  cdp.on("Network.loadingFinished", (e) => {
    if ((urls.get(e.requestId) ?? "").endsWith(".js")) n.jsBytes += e.encodedDataLength;
  });
  const out = {};
  let s0 = { ...n };
  let t = 0;
  const begin = () => {
    s0 = { ...n };
    t = Date.now();
  };
  const end = (name, extra = {}) => {
    out[name] = {
      ms: Date.now() - t,
      fsReq: n.fsReq - s0.fsReq,
      agg: n.agg - s0.agg,
      fsKB: Math.round((n.fsBytes - s0.fsBytes) / 1024),
      jsKB: Math.round((n.jsBytes - s0.jsBytes) / 1024),
      ...extra,
    };
  };
  const rows = (sel) => page.locator(sel).count();
  const settle = () => page.waitForTimeout(1500);
  const T = { timeout: 120000 };

  begin();
  await page.goto(`${BASE}/login`);
  await page.getByLabel("البريد الإلكتروني").waitFor(T);
  end("login");
  await page.getByLabel("البريد الإلكتروني").fill("owner@example.com");
  await page.getByRole("textbox", { name: "كلمة المرور مطلوب" }).fill("Tq7#mLx9!pR2vZ");

  begin();
  await page.getByRole("button", { name: "دخول" }).click();
  await page.getByRole("heading", { name: "أرصدة الموردين", exact: true }).waitFor(T);
  await page.locator("main tfoot td").first().waitFor(T);
  end("dashboard");
  await settle();

  begin();
  await page.locator("main a", { hasText: "المورد (أ)" }).first().click();
  await page.locator("main tbody tr[data-entry]").first().waitFor(T);
  end("statement", { rows: await rows("main tbody tr[data-entry]") });
  await settle();

  begin();
  await page.getByRole("radio", { name: "كل الحركات" }).first().click();
  await page.waitForFunction(
    () => document.querySelectorAll("main tbody tr[data-entry]").length >= 600,
    null,
    T,
  );
  end("statementAll", { rows: await rows("main tbody tr[data-entry]") });
  await settle();

  begin();
  await page.getByRole("link", { name: "الأرصدة" }).first().click();
  await page.getByRole("heading", { name: "أرصدة الموردين", exact: true }).waitFor(T);
  await page.locator("main tfoot td").first().waitFor(T);
  end("dashboardAgain");
  await settle();

  begin();
  await page.goto(`${BASE}/invoices`);
  await page.locator("main tbody tr").nth(5).waitFor(T);
  end("invoicesReload", { rows: await rows("main tbody tr") });
  await settle();

  begin();
  await page.getByRole("radio", { name: "سنة" }).first().click();
  await page.waitForFunction(() => document.querySelectorAll("main tbody tr").length > 400, null, T);
  end("invoicesYear", { rows: await rows("main tbody tr") });
  await settle();

  begin();
  const download = page.waitForEvent("download", T);
  await page.getByRole("button", { name: "تصدير Excel" }).first().click();
  await download;
  end("exportYear");
  await settle();

  begin();
  await page.getByRole("button", { name: "بحث في كل شيء" }).click();
  const dlg = page.getByRole("dialog", { name: "البحث العام" });
  const box = dlg.getByRole("combobox");
  // أول نتيجة لكلمة تطابق حركات حديثة، ثم اكتمال التحميل (يختفي عدّاد «بُحث في … من …»)
  await box.fill("MISC/2026");
  await dlg.getByRole("option").first().waitFor(T);
  end("searchFirstResult");
  await page.waitForFunction(
    () => !document.querySelector('[role="dialog"] [role="status"]')?.textContent?.includes("بُحث في"),
    null,
    T,
  );
  await box.fill("P10005");
  await dlg.getByRole("option").first().waitFor(T);
  end("searchFirst");

  await box.fill("");
  begin();
  await box.pressSequentially("MISC/2026", { delay: 0 });
  // زمن الكتابة نفسها (استجابة الحقل)، ثم زمن ظهور النتائج
  end("typing9Input");
  await dlg.getByRole("option").first().waitFor(T);
  await page.waitForFunction(
    () => document.querySelector('[role="dialog"] input')?.value === "MISC/2026",
    null,
    T,
  );
  end("typing9");

  await browser.close();
  return out;
}

const runs = [];
for (let i = 0; i < RUNS; i++) {
  const r = await run();
  runs.push(r);
  console.error(JSON.stringify(r));
}
const result = {};
for (const step of Object.keys(runs[0])) {
  result[step] = {};
  for (const f of Object.keys(runs[0][step])) result[step][f] = median(runs.map((r) => r[step][f]));
}
console.log(JSON.stringify(result, null, 1));
