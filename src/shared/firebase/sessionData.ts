/**
 * بيانات الجلسة المحفوظة في ذاكرة الصفحة (مستمعات مشتركة، ذاكرة الأرصدة، بيانات البحث).
 * كل مخزن يسجّل دالة مسح، وتُستدعى كلها قبل الخروج وعند انتهاء الجلسة لأي سبب،
 * كي لا تبقى بيانات مستخدم لغيره ولا مستمع يعمل بلا صلاحية.
 */
const clearers = new Set<() => void>();

export function onSessionEnd(clear: () => void): void {
  clearers.add(clear);
}

export function clearSessionData(): void {
  for (const c of clearers) {
    try {
      c();
    } catch (e) {
      // لا ابتلاع صامت: يُسجَّل، ويكمل مسح البقية
      console.error("تعذّر مسح بيانات الجلسة", e);
    }
  }
}
