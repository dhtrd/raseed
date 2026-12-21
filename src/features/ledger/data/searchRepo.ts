/**
 * بيانات البحث العام (الاتجاه ب المعتمد، DECISIONS 2026-10-11): كل الحركات المرئية تُحمَّل مرة واحدة
 * عند أول بحث في الجلسة وتبقى في الذاكرة، ثم تُجلب الحركات المعدّلة بعد آخر تحميل فقط.
 * - المالك والإدارة: كل الحركات (والمحذوفة ناعماً بوسم «محذوف»)، والتحديث بـ updatedAt > آخر وقت.
 * - مدخل البيانات: حركات موردِيه غير المحذوفة فقط (القواعد تفرض ذلك)، وتُعاد قراءتها كاملة (قليلة).
 */
import {
  collection,
  getCountFromServer,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  Timestamp,
  where,
  type DocumentData,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from "firebase/firestore";
import { firebase } from "../../../shared/firebase/client";
import { onSessionEnd } from "../../../shared/firebase/sessionData";
import { isManager } from "../../users/core/users";
import type { UserProfile } from "../../users/core/users";
import { parseEntry } from "../core/ledger";
import type { SearchEntry } from "../core/search";

const IN_LIMIT = 30;
/** حجم الجزء في أول تحميل للمالك والإدارة (docs/PERF_AUDIT.md القسم 10) */
export const CHUNK = 500;

/** تقدّم أول تحميل: الحركات حتى الآن، وأقدم تاريخ وصل (null بعد الاكتمال). */
export interface SearchProgress {
  entries: SearchEntry[];
  loaded: number;
  total: number;
  oldest: string | null;
}

export interface ChunkDoc<C> {
  id: string;
  data: DocumentData;
  cursor: C;
}

/**
 * التحميل على أجزاء من الأحدث إلى الأقدم مع فحص اكتمال بعدد الخادم. منطق بلا Firestore (يُحقن) كي يُختبر.
 * إن لم يطابق عدد الحركات المختلفة عددَ الخادم (حركة تغيّر تاريخها أو أُضيفت أثناء التحميل)، يُعاد التحميل
 * كاملاً مرة واحدة بالطريقة السابقة، ويُسجَّل تحذير ظاهر في وحدة التحكم. أي خطأ يُرمى كما هو.
 */
export async function loadInChunks<C>(o: {
  size: number;
  count: () => Promise<number>;
  page: (after: C | null) => Promise<ChunkDoc<C>[]>;
  full: () => Promise<ChunkDoc<C>[]>;
  onChunk: (docs: Map<string, DocumentData>, total: number, oldest: string) => void;
}): Promise<{ docs: Map<string, DocumentData>; reads: number; reloaded: boolean }> {
  const docs = new Map<string, DocumentData>();
  const [total, first] = await Promise.all([o.count(), o.page(null)]);
  let page = first;
  let reads = 0;
  for (;;) {
    reads += page.length;
    for (const d of page) docs.set(d.id, d.data);
    const last = page[page.length - 1];
    if (last) o.onChunk(docs, total, String(last.data.date ?? ""));
    if (!last || page.length < o.size) break;
    page = await o.page(last.cursor);
  }
  if (docs.size === total) return { docs, reads, reloaded: false };
  console.warn(`رصيد: البحث حمّل ${docs.size} من ${total} حركة على أجزاء؛ إعادة القراءة كاملة.`);
  const all = await o.full();
  return { docs: new Map(all.map((d) => [d.id, d.data])), reads: reads + all.length, reloaded: true };
}

interface Cache {
  key: string;
  entries: Map<string, SearchEntry>;
  /** أحدث updatedAt رأيناه (للتحديث التدريجي) */
  since: Timestamp | null;
}
let cache: Cache | null = null;

function toEntry(id: string, d: DocumentData): SearchEntry {
  return { ...parseEntry(id, d), deleted: d.deleted === true };
}

function newest(a: Timestamp | null, d: DocumentData): Timestamp | null {
  const t = d.updatedAt instanceof Timestamp ? d.updatedAt : null;
  if (!t) return a;
  return !a || t.toMillis() > a.toMillis() ? t : a;
}

/**
 * يعيد حركات البحث للمستخدم، من الذاكرة مع جلب المعدّل فقط إن أمكن. أول تحميل للمالك والإدارة على أجزاء،
 * ويُبلَّغ تقدّمه إلى onProgress بعد كل جزء.
 */
export async function loadSearchEntries(
  profile: UserProfile,
  onProgress?: (p: SearchProgress) => void,
): Promise<{ entries: SearchEntry[]; reads: number }> {
  const { db } = firebase();
  const manager = isManager(profile.role);
  const key = `${profile.uid}|${profile.role}|${profile.assigned.join(",")}`;
  if (cache?.key !== key) cache = { key, entries: new Map(), since: null };
  const c = cache;
  let reads = 0;

  if (manager && !c.since) {
    // أول تحميل في الجلسة: على أجزاء، ولا يُحفظ في الذاكرة إلا كاملاً (فشلٌ في المنتصف لا يترك ذاكرة ناقصة)
    const all = collection(db, "entries");
    const asDocs = (snap: QuerySnapshot): ChunkDoc<QueryDocumentSnapshot>[] =>
      snap.docs.map((d) => ({ id: d.id, data: d.data(), cursor: d }));
    const r = await loadInChunks<QueryDocumentSnapshot>({
      size: CHUNK,
      count: async () => (await getCountFromServer(all)).data().count,
      page: async (after) =>
        asDocs(
          await getDocs(
            after
              ? query(all, orderBy("date", "desc"), startAfter(after), limit(CHUNK))
              : query(all, orderBy("date", "desc"), limit(CHUNK)),
          ),
        ),
      full: async () => asDocs(await getDocs(all)),
      onChunk: (docs, total, oldest) =>
        onProgress?.({
          entries: [...docs].map(([id, d]) => toEntry(id, d)),
          loaded: docs.size,
          total,
          oldest,
        }),
    });
    reads = r.reads;
    let since: Timestamp | null = null;
    const entries = new Map<string, SearchEntry>();
    for (const [id, d] of r.docs) {
      entries.set(id, toEntry(id, d));
      since = newest(since, d);
    }
    if (cache !== c) return { entries: [...entries.values()], reads };
    c.entries = entries;
    c.since = since;
  } else if (manager) {
    const snap = await getDocs(query(collection(db, "entries"), where("updatedAt", ">", c.since)));
    reads = snap.size;
    for (const d of snap.docs) {
      c.entries.set(d.id, toEntry(d.id, d.data()));
      c.since = newest(c.since, d.data());
    }
  } else {
    const fresh = new Map<string, SearchEntry>();
    for (let i = 0; i < profile.assigned.length; i += IN_LIMIT) {
      const ids = profile.assigned.slice(i, i + IN_LIMIT);
      const snap = await getDocs(
        query(collection(db, "entries"), where("supplierId", "in", ids), where("deleted", "==", false)),
      );
      reads += snap.size;
      for (const d of snap.docs) fresh.set(d.id, toEntry(d.id, d.data()));
    }
    c.entries = fresh;
  }
  return { entries: [...c.entries.values()], reads };
}

/** يُستدعى عند الخروج كي لا تبقى بيانات مستخدم في ذاكرة الصفحة لغيره. */
export function clearSearchCache() {
  cache = null;
}

onSessionEnd(clearSearchCache);
