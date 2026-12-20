/**
 * قراءات الأرصدة والكشف. الأرصدة بتجميعات sum() على الخادم: تُحتسب قراءة واحدة لكل ألف حركة،
 * فتبقى لوحة الأرصدة بعشرات القراءات بدل آلاف (حد Spark: 50 ألف قراءة يومياً).
 * كل استعلام يحمل deleted == false كي تقبله القواعد لمدخل البيانات أيضاً.
 */
import {
  collection,
  doc,
  documentId,
  getAggregateFromServer,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  sum,
  where,
  type QueryConstraint,
  type Unsubscribe,
} from "firebase/firestore";
import { firebase } from "../../../shared/firebase/client";
import type { Period } from "../../../shared/fields/components/PeriodFilter";
import type { UserProfile } from "../../users/core/users";
import { isManager } from "../../users/core/users";
import { sectionOf } from "../core/review";
import { parseEntry, type LedgerEntry, type SupplierBalance } from "../core/ledger";

export interface SupplierRef {
  id: string;
  name: string;
  archived: boolean;
}

/** مستندات موردين ← قائمة مرتبة بالاسم (المستند الغائب يُهمل). */
export function toSupplierRefs(docs: { id: string; data: Record<string, unknown> | undefined }[]): SupplierRef[] {
  return docs
    .filter((d): d is { id: string; data: Record<string, unknown> } => d.data !== undefined)
    .map(({ id, data }) => ({
      id,
      name: typeof data.name === "string" ? data.name : id,
      archived: data.status === "archived",
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "ar"));
}

/** الموردون المرئيون: الكل للمالك والإدارة، والمسنَدون فقط لمدخل البيانات (القواعد تفرض ذلك). */
export async function listVisibleSuppliers(profile: UserProfile): Promise<SupplierRef[]> {
  const { db } = firebase();
  if (isManager(profile.role)) {
    const snap = await getDocs(collection(db, "suppliers"));
    return toSupplierRefs(snap.docs.map((d) => ({ id: d.id, data: d.data() })));
  }
  const docs = await Promise.all(profile.assigned.map((id) => getDoc(doc(db, "suppliers", id))));
  return toSupplierRefs(docs.map((d) => ({ id: d.id, data: d.data() })));
}

/**
 * الموردون المرئيون بمستمع مباشر (بند «ب» في docs/PERF_AUDIT.md): قراءة واحدة للجلسة ثم التغييرات فقط.
 * المالك والإدارة: المجموعة كاملة. مدخل البيانات: مستند لكل مورد مسند، والقائمة تُرسل بعد وصولها كلها.
 */
export function watchVisibleSuppliers(
  profile: UserProfile,
  onData: (list: SupplierRef[]) => void,
  onError: (e: Error) => void,
): Unsubscribe {
  const { db } = firebase();
  if (isManager(profile.role)) {
    return onSnapshot(
      collection(db, "suppliers"),
      (snap) => onData(toSupplierRefs(snap.docs.map((d) => ({ id: d.id, data: d.data() })))),
      onError,
    );
  }
  const ids = [...new Set(profile.assigned)];
  if (!ids.length) {
    onData([]);
    return () => {};
  }
  const parts = new Map<string, Record<string, unknown> | undefined>();
  const unsubs = ids.map((id) =>
    onSnapshot(
      doc(db, "suppliers", id),
      (s) => {
        parts.set(id, s.data());
        if (parts.size === ids.length) onData(toSupplierRefs(ids.map((x) => ({ id: x, data: parts.get(x) }))));
      },
      onError,
    ),
  );
  return () => unsubs.forEach((u) => u());
}

function entriesOf(supplierId: string, ...extra: QueryConstraint[]) {
  const { db } = firebase();
  return query(collection(db, "entries"), where("supplierId", "==", supplierId), where("deleted", "==", false), ...extra);
}

/**
 * المدين والدائن في طلب تجميع واحد، ويخدمه فهرس (supplierId، deleted، date، debit، credit).
 * جمع حقلين في طلب واحد كسر الإنتاج مرة لغياب هذا الفهرس (2026-10-11). لذلك، إن رفض الخادم الطلب
 * لفهرس ناقص (failed-precondition)، يُسجَّل الخطأ ظاهراً في وحدة التحكم ويعود الحساب إلى طلبين منفصلين
 * يطابق كلٌّ منهما فهرسه القديم، فتبقى الأرقام نفسها. أي خطأ آخر يُرمى كما هو.
 */
let combinedOk = true;

async function sumOf(q: ReturnType<typeof entriesOf>, field: "debit" | "credit"): Promise<number> {
  const s = await getAggregateFromServer(q, { v: sum(field) });
  return s.data().v ?? 0;
}

async function separateSums(q: ReturnType<typeof entriesOf>): Promise<{ debit: number; credit: number }> {
  const [debit, credit] = await Promise.all([sumOf(q, "debit"), sumOf(q, "credit")]);
  return { debit, credit };
}

async function sums(q: ReturnType<typeof entriesOf>): Promise<{ debit: number; credit: number }> {
  if (!combinedOk) return separateSums(q);
  try {
    const s = await getAggregateFromServer(q, { debit: sum("debit"), credit: sum("credit") });
    const d = s.data();
    return { debit: d.debit ?? 0, credit: d.credit ?? 0 };
  } catch (e) {
    if ((e as { code?: string }).code !== "failed-precondition") throw e;
    if (combinedOk) {
      combinedOk = false;
      console.error("رصيد: فهرس المدين والدائن غير جاهز؛ رجوع إلى طلبين لكل فترة.", e);
    }
    return separateSums(q);
  }
}

/** للاختبارات فقط: يعيد محاولة الطلب الموحَّد. */
export function resetCombinedSumsForTest(): void {
  combinedOk = true;
}

/** رصيد مورد لفترة: السابق (قبل البداية) ومدين ودائن الفترة والنهائي. */
export async function supplierBalance(s: SupplierRef, period: Period): Promise<SupplierBalance> {
  const [before, inside] = await Promise.all([
    sums(entriesOf(s.id, where("date", "<", period.from))),
    sums(entriesOf(s.id, where("date", ">=", period.from), where("date", "<=", period.to))),
  ]);
  const prev = before.debit - before.credit;
  return { ...s, prev, debit: inside.debit, credit: inside.credit, final: prev + inside.debit - inside.credit };
}

export function balancesFor(suppliers: SupplierRef[], period: Period): Promise<SupplierBalance[]> {
  return Promise.all(suppliers.map((s) => supplierBalance(s, period)));
}

/** الرصيد الافتتاحي لكشف يبدأ من تاريخ (مجموع ما قبله). */
export async function openingBalance(supplierId: string, from: string | null): Promise<number> {
  if (!from) return 0;
  const s = await sums(entriesOf(supplierId, where("date", "<", from)));
  return s.debit - s.credit;
}

/** حركات المورد للفترة (أو كلها) مرتبة من الأقدم، بمستمع مباشر. */
export function watchStatement(
  supplierId: string,
  period: Period | null,
  onData: (entries: LedgerEntry[]) => void,
  onError: (e: Error) => void,
): Unsubscribe {
  const range = period ? [where("date", ">=", period.from), where("date", "<=", period.to)] : [];
  return onSnapshot(
    entriesOf(supplierId, ...range, orderBy("date"), orderBy(documentId())),
    (snap) => onData(snap.docs.map((d) => parseEntry(d.id, d.data()))),
    onError,
  );
}

export interface ReviewCounts {
  total: number;
  dates: number;
  duplicates: number;
  untyped: number;
  other: number;
}

/** عدّادات مركز المراجعة للمالك والإدارة (من أسباب التعديل اليدوي غير المحلولة). */
export async function reviewCounts(): Promise<ReviewCounts> {
  const { db } = firebase();
  const snap = await getDocs(query(collection(db, "migrationIssues"), where("resolved", "==", false)));
  const c: ReviewCounts = { total: snap.size, dates: 0, duplicates: 0, untyped: 0, other: 0 };
  // التصنيف نفسه في مركز المراجعة (core/review.ts)
  const key = { dates: "dates", dups: "duplicates", untyped: "untyped", other: "other" } as const;
  for (const d of snap.docs) {
    const codes = ((d.get("issues") as { code?: string }[] | undefined) ?? []).map((i) => i.code ?? "");
    const secs = new Set(codes.map(sectionOf));
    if (!codes.length) secs.add("other");
    for (const x of secs) c[key[x]]++;
  }
  return c;
}

export interface LedgerStats {
  entries: number;
  inv: number;
  misc: number;
  untyped: number;
}

/** محتوى الدفتر (للمالك والإدارة): أعداد بتجميعات count(). */
export async function ledgerStats(): Promise<LedgerStats> {
  const { db } = firebase();
  const base = collection(db, "entries");
  const count = async (...c: QueryConstraint[]) =>
    (await getCountFromServer(query(base, where("deleted", "==", false), ...c))).data().count;
  const [entries, inv, misc, untyped] = await Promise.all([
    count(),
    count(where("kind", "==", "inv")),
    count(where("kind", "==", "misc")),
    count(where("kind", "==", "untyped")),
  ]);
  return { entries, inv, misc, untyped };
}

/**
 * إشارة تغيّر خفيفة للأرصدة التلقائية: تراقب آخر حركة عُدّلت فقط (قراءة عند الفتح وقراءة لكل تغيير)،
 * بدل الاستماع لكل الحركات. كل إضافة أو تعديل يضع updatedAt = وقت الطلب (تفرضه القواعد).
 * المالك والإدارة: استعلام واحد على كل الحركات. مدخل البيانات (أو كشف مورد واحد): استعلام لكل مورد.
 * onChange يُستدعى مع كل لقطة؛ اللقطة الأولى تمثّل الحالة الحالية.
 */
export function watchLedgerChanges(
  scope: { all: true } | { supplierIds: string[] },
  onChange: (version: string) => void,
  onError: (e: Error) => void,
): Unsubscribe {
  const { db } = firebase();
  const base = collection(db, "entries");
  const sign = (id: string, docs: { id: string; get: (f: string) => unknown }[]) => {
    const d = docs[0];
    const t = d?.get("updatedAt") as { toMillis?: () => number } | undefined;
    return `${id}:${d?.id ?? "-"}:${typeof t?.toMillis === "function" ? t.toMillis() : 0}`;
  };
  if ("all" in scope) {
    return onSnapshot(
      query(base, orderBy("updatedAt", "desc"), limit(1)),
      (snap) => onChange(sign("all", snap.docs)),
      onError,
    );
  }
  const parts = new Map<string, string>();
  const unsubs = scope.supplierIds.map((sid) =>
    onSnapshot(
      query(base, where("supplierId", "==", sid), where("deleted", "==", false), orderBy("updatedAt", "desc"), limit(1)),
      (snap) => {
        parts.set(sid, sign(sid, snap.docs));
        if (parts.size === scope.supplierIds.length) onChange([...parts.values()].join("|"));
      },
      onError,
    ),
  );
  if (!scope.supplierIds.length) onChange("none");
  return () => unsubs.forEach((u) => u());
}
