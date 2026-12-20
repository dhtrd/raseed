/**
 * ذاكرة الجلسة لنتائج الأرصدة وعدّادات الدفتر (بند «أ» في docs/PERF_AUDIT.md).
 * المفتاح يحمل رقم إصدار الدفتر (يزيد مع كل إضافة أو تعديل أو حذف أو تغيير Odoo، لأن القواعد
 * تفرض updatedAt على كل كتابة). وفوق ذلك:
 * - أي تغيّر يصل للمستمع يمسح الذاكرة فوراً (قبل مهلة التجميع)، فلا يُعرض رقم قديم في الأثناء.
 * - خطأ المستمع يمسحها، والحفظ لا يتم إلا والمستمع سليم عند بدء الطلب وبعده بلا مسح بينهما.
 * - تُمسح عند انتهاء الجلسة.
 */
import { onSessionEnd } from "../../../shared/firebase/sessionData";

const MAX = 40;
const store = new Map<string, unknown>();
let generation = 0;

export function invalidateLedgerCache(): void {
  generation++;
  store.clear();
}

export function peekLedgerCache<T>(key: string): T | undefined {
  return store.get(key) as T | undefined;
}

/** يعيد المحفوظ إن وُجد والمستمع سليم، وإلا يطلب ويحفظ النتيجة إن بقيت صالحة. الخطأ لا يُحفظ. */
export async function loadLedgerCached<T>(key: string, healthy: () => boolean, load: () => Promise<T>): Promise<T> {
  if (healthy() && store.has(key)) return store.get(key) as T;
  const gen = generation;
  const okAtStart = healthy();
  const value = await load();
  if (okAtStart && healthy() && gen === generation) {
    store.delete(key);
    store.set(key, value);
    while (store.size > MAX) store.delete(store.keys().next().value as string);
  }
  return value;
}

onSessionEnd(invalidateLedgerCache);
