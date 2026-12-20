import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { UserProfile } from "../../users/core/users";
import { createSharedWatch, type SharedState } from "../../../shared/data/sharedWatch";
import { onSessionEnd } from "../../../shared/firebase/sessionData";
import { watchLedgerChanges, watchVisibleSuppliers, type SupplierRef } from "../data/ledgerRepo";
import { invalidateLedgerCache } from "../data/sessionCache";

export type Loadable<T> =
  { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: T };

/** رسالة عربية واضحة لخطأ Firestore؛ الأصل يُسجَّل في وحدة التحكم (لا ابتلاع صامت). */
export function readError(e: unknown, what: string): string {
  console.error(`تعذّر ${what}`, e);
  const code = (e as { code?: string } | null)?.code ?? "";
  if (code === "permission-denied") return `لا صلاحية لـ${what}. إن كان هذا خطأً فأبلغ المالك.`;
  if (code === "unavailable") return `تعذّر ${what}: لا اتصال بالخادم. تحقق من الإنترنت ثم أعد المحاولة.`;
  if (code === "failed-precondition")
    return `تعذّر ${what}: فهرس قاعدة البيانات غير جاهز (قيد الإنشاء أو ناقص). أعد المحاولة بعد دقائق، وإن استمر فأبلغ Claude بالنص: فهرس ناقص.`;
  return `تعذّر ${what}. أعد المحاولة، وإن تكرر فأبلغ المالك بالنص: ${code || String(e)}`;
}

type Keyed<T> = { key: string; group: string | null; value: Loadable<T> };
const LOADING = { status: "loading" } as const;

/**
 * نتيجة طلب مرتبطة بمفتاحه: تغيّر المفتاح يعني «جارٍ التحميل» فوراً دون setState داخل الأثر،
 * ونتيجة طلب قديم لا تُعرض لمفتاح أحدث. `key = null` يعني لا طلب.
 * `group`: إن بقيت المجموعة نفسها (مثلاً الفترة نفسها والتغيّر تحديث تلقائي فقط) تبقى الأرقام السابقة
 * ظاهرة حتى تصل الجديدة، فلا تومض الصفحة؛ وتغيّر المجموعة (فترة أخرى) يُظهر «جارٍ التحميل» كي لا تُنسب
 * أرقام فترة إلى أخرى.
 */
export function useKeyedLoad<T>(
  key: string | null,
  load: () => Promise<T>,
  what: string,
  group: string | null = null,
  /** نتيجة محفوظة جاهزة لهذا المفتاح (ذاكرة الجلسة) تُعرض فوراً بلا إطار «جارٍ التحميل» */
  peek?: () => T | undefined,
): Loadable<T> & { stale?: boolean } {
  const [st, setSt] = useState<Keyed<T> | null>(null);
  useEffect(() => {
    if (key === null) return;
    let live = true;
    load()
      .then((data) => live && setSt({ key, group, value: { status: "ready", data } }))
      .catch(
        (e: unknown) =>
          live && setSt({ key, group, value: { status: "error", message: readError(e, what) } }),
      );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- المفتاح يلخّص مدخلات الطلب
  }, [key]);
  if (st && st.key === key) return st.value;
  const hit = key === null ? undefined : peek?.();
  if (hit !== undefined) return { status: "ready", data: hit };
  if (st && group !== null && st.group === group && st.value.status === "ready")
    return { ...st.value, stale: true };
  return LOADING;
}

/** مثل useKeyedLoad لمستمع مباشر (onSnapshot): يعيد الاشتراك عند تغيّر المفتاح. */
export function useKeyedWatch<T>(
  key: string | null,
  watch: (onData: (d: T) => void, onError: (e: Error) => void) => () => void,
  what: string,
): Loadable<T> {
  const [st, setSt] = useState<Keyed<T> | null>(null);
  useEffect(() => {
    if (key === null) return;
    return watch(
      (data) => setSt({ key, group: null, value: { status: "ready", data } }),
      (e) => setSt({ key, group: null, value: { status: "error", message: readError(e, what) } }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- كما أعلاه
  }, [key]);
  return st && st.key === key ? st.value : LOADING;
}

const suppliersWatch = createSharedWatch<SupplierRef[]>();
const versionWatch = createSharedWatch<number>();
onSessionEnd(() => {
  suppliersWatch.reset();
  versionWatch.reset();
});

/** حالة مستمع مشترك كـ Loadable، مع اشتراك يبدأه مرة واحدة للمفتاح. */
function useShared<T>(
  store: ReturnType<typeof createSharedWatch<T>>,
  key: string | null,
  start: Parameters<ReturnType<typeof createSharedWatch<T>>["subscribe"]>[1],
): SharedState<T> {
  const subscribe = useCallback(
    (fan: () => void) => (key === null ? () => {} : store.subscribe(key, start, fan)),
    // start يُشتق من المفتاح نفسه
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, key],
  );
  const get = useCallback(() => (key === null ? LOADING : store.get(key)), [store, key]);
  return useSyncExternalStore(subscribe, get, get);
}

/**
 * الموردون المرئيون للمستخدم (الكل للمالك والإدارة، المسنَدون لمدخل البيانات): مستمع واحد مشترك للجلسة
 * (بند «ب» في docs/PERF_AUDIT.md)، فالتنقّل لا يعيد القراءة والإضافة أو الأرشفة تظهر وحدها.
 * `reloadKey`: زيادته بعد خطأ تعيد تشغيل المستمع.
 */
export function useVisibleSuppliers(profile: UserProfile, reloadKey = 0): Loadable<SupplierRef[]> {
  const key = `${profile.uid}|${profile.role}|${profile.assigned.join(",")}`;
  const st = useShared(suppliersWatch, key, (onData, onError) =>
    watchVisibleSuppliers(profile, onData, onError),
  );
  const last = useRef(reloadKey);
  useEffect(() => {
    if (last.current === reloadKey) return;
    last.current = reloadKey;
    if (suppliersWatch.get(key).status === "error") suppliersWatch.retry(key);
  }, [reloadKey, key]);
  // الرسالة (وتسجيل الأصل في وحدة التحكم) مرة لكل خطأ لا لكل رسم
  return useMemo(
    () => (st.status === "error" ? { status: "error", message: readError(st.error, "قراءة الموردين") } : st),
    [st],
  );
}

/** مهلة تجميع التغييرات: دفعة إدخال سريع (عشرات الحركات) تُعيد الحساب مرة واحدة لا مرة لكل حركة. */
export const AUTO_REFRESH_DELAY_MS = 1200;

/**
 * الأرصدة التلقائية (قرار المستخدم 2026-10-11): رقم إصدار يزيد بعد كل تغيّر في الحركات،
 * يُضاف إلى مفتاح الطلب فتُعاد التجميعات وحدها. `scope`: "all" لكل الحركات، أو معرّفات الموردين؛ null = لا مراقبة.
 * المستمع مشترك ويبقى طوال الجلسة (بند «أ»)، فرقم الإصدار ثابت عبر التنقّل ما لم يتغيّر شيء،
 * وأي تغيّر يمسح ذاكرة الأرصدة فوراً. `synced`: المستمع وصلته حالته الأولى بلا خطأ (شرط استعمال الذاكرة).
 */
export function useLedgerVersion(scope: "all" | string[] | null): {
  version: number;
  error: string | null;
  synced: boolean;
} {
  const scopeKey = scope === null ? null : scope === "all" ? "all" : `ids:${scope.join(",")}`;
  const st = useShared(versionWatch, scopeKey, (onData, onError) => {
    let first = true;
    let version = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = watchLedgerChanges(
      scopeKey === "all"
        ? { all: true }
        : { supplierIds: (scopeKey ?? "").slice(4).split(",").filter(Boolean) },
      () => {
        if (first) {
          first = false;
          onData(0);
          return;
        }
        invalidateLedgerCache();
        clearTimeout(timer);
        timer = setTimeout(() => onData(++version), AUTO_REFRESH_DELAY_MS);
      },
      (e) => {
        invalidateLedgerCache();
        onError(e);
      },
    );
    return () => {
      clearTimeout(timer);
      unsub();
    };
  });
  const error = useMemo(
    () => (st.status === "error" ? readError(st.error, "متابعة التحديثات التلقائية") : null),
    [st],
  );
  if (st.status === "ready") return { version: st.data, error: null, synced: true };
  return { version: 0, error, synced: false };
}

/** هل مستمع الإصدار للنطاق سليم الآن؟ (يُقرأ لحظة الطلب لا لحظة الرسم) */
export function ledgerScopeSynced(scope: "all" | string[]): boolean {
  const key = scope === "all" ? "all" : `ids:${scope.join(",")}`;
  return versionWatch.get(key).status === "ready";
}
