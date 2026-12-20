/**
 * البحث العام (الخيار أ المعتمد في proposals/2026-10-11-global-search.html، DECISIONS 2026-10-11):
 * تطبيع العربية، والمطابقة بكل الكلمات، وإبراز المطابق. منطق نقي بلا واجهة ولا Firestore.
 */
import { formatDate } from "../../../shared/fields/core/date";
import { formatMoney, kindLabel, type LedgerEntry } from "./ledger";

export interface SearchEntry extends LedgerEntry {
  deleted: boolean;
}

export interface SupplierLite {
  id: string;
  name: string;
}

/**
 * تطبيع حرف بحرف مع خريطة إلى موضعه في الأصل (لإبراز المطابقة على النص الأصلي):
 * أ/إ/آ/ٱ ← ا، ة ← ه، ى ← ي، الأرقام العربية والفارسية ← لاتينية، حذف التشكيل والتطويل والأقواس والفواصل، وأحرف صغيرة.
 */
export function normalizeWithMap(s: string): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] ?? "";
    if (/[ً-ٰٟـ()،,]/.test(ch)) continue;
    let out = ch;
    if (/[أإآٱ]/.test(ch)) out = "ا";
    else if (ch === "ة") out = "ه";
    else if (ch === "ى") out = "ي";
    else if (/[٠-٩]/.test(ch)) out = String(ch.charCodeAt(0) - 0x0660);
    else if (/[۰-۹]/.test(ch)) out = String(ch.charCodeAt(0) - 0x06f0);
    else out = ch.toLowerCase();
    text += out;
    map.push(i);
  }
  return { text, map };
}

export const normalize = (s: string) => normalizeWithMap(s).text;

export function termsOf(query: string): string[] {
  return normalize(query)
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** كل ما يُبحث فيه للحركة: المورد، الأرقام، البيان أو الملاحظة، النوع، التاريخ، والمبلغ بصيغه */
export function haystackOf(e: SearchEntry, supplierName: string): string {
  const amount = e.credit || e.debit;
  const plain = (amount / 100).toFixed(2);
  return normalize(
    [
      supplierName,
      e.refNo,
      e.mainRef,
      e.voucher,
      e.details,
      e.note,
      kindLabel(e).label,
      kindLabel(e).tag ?? "",
      e.date ? formatDate(e.date) : "",
      amount ? `${plain} ${plain.replace(/\.00$/, "")} ${formatMoney(amount)}` : "",
    ].join(" "),
  );
}

export interface SearchResult {
  suppliers: SupplierLite[];
  entries: SearchEntry[];
  /** عدد الحركات المطابقة قبل القص */
  total: number;
  /** عدد المطابق في كل مجموعة عرض (groupKeyOf) قبل القص */
  groups: Map<string, number>;
}

export const MAX_ENTRY_RESULTS = 50;
export const MAX_SUPPLIER_RESULTS = 6;

/** كل كلمات البحث يجب أن تطابق؛ الحركات الأحدث أولاً، والمحذوفة بعد غيرها. */
export function search(
  query: string,
  entries: SearchEntry[],
  suppliers: SupplierLite[],
  hay: (e: SearchEntry) => string,
): SearchResult {
  const ts = termsOf(query);
  if (!ts.length) return { suppliers: [], entries: [], total: 0, groups: new Map() };
  const sups = suppliers.filter((x) => ts.every((t) => normalize(x.name).includes(t)));
  const hits = entries.filter((e) => {
    const h = hay(e);
    return ts.every((t) => h.includes(t));
  });
  hits.sort(
    (a, b) =>
      Number(a.deleted) - Number(b.deleted) || b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
  );
  const groups = new Map<string, number>();
  for (const e of hits) groups.set(groupKeyOf(e), (groups.get(groupKeyOf(e)) ?? 0) + 1);
  return {
    suppliers: sups.slice(0, MAX_SUPPLIER_RESULTS),
    entries: hits.slice(0, MAX_ENTRY_RESULTS),
    total: hits.length,
    groups,
  };
}

/**
 * مجموعات العرض بالسنوات (الخيار ب في proposals/2026-12-20-search-chunked.html) بترتيب النتائج نفسه:
 * غير المحذوف بسنته («بلا تاريخ» بعد السنوات)، ثم المحذوف كله في مجموعة واحدة آخراً.
 */
export const NO_DATE = "none";
export const DELETED = "deleted";

export function groupKeyOf(e: SearchEntry): string {
  if (e.deleted) return DELETED;
  return e.date ? e.date.slice(0, 4) : NO_DATE;
}

export function groupLabel(key: string): string {
  if (key === DELETED) return "المحذوفة";
  if (key === NO_DATE) return "بلا تاريخ";
  return key;
}

/**
 * هل اكتملت المجموعة أثناء التحميل من الأحدث إلى الأقدم؟ oldest = تاريخ أقدم حركة وصلت (null = اكتمل التحميل).
 * السنة مكتملة إن كانت أحدث من سنة oldest؛ و«بلا تاريخ» والمحذوفة لا تكتمل إلا بانتهاء التحميل.
 */
export function groupDone(key: string, oldest: string | null): boolean {
  if (oldest === null) return true;
  if (key === DELETED || key === NO_DATE) return false;
  return oldest !== "" && key > oldest.slice(0, 4);
}

/** ما بقي تحميله، لسطر الانتظار تحت النتائج. */
export function pendingLabel(oldest: string): string {
  return oldest ? `بقية ${oldest.slice(0, 4)} وما قبلها` : "الحركات بلا تاريخ";
}

/** نص «لا نتائج» أثناء التحميل: يذكر السنوات المكتملة وما بقي. */
export function emptyWhileLoading(oldest: string, newest: string | null): string {
  const rest = pendingLabel(oldest);
  const y = oldest.slice(0, 4);
  const top = newest?.slice(0, 4) ?? "";
  if (!oldest || !top || top <= y) return `لا نتائج حتى الآن، والبحث مستمر في ${rest}.`;
  const last = String(Number(y) + 1);
  const done = top === last ? top : `${last}–${top}`;
  return `لا نتائج في ${done}، والبحث مستمر في ${rest}.`;
}

export interface Segment {
  text: string;
  hit: boolean;
}

/** يقسم النص الأصلي إلى أجزاء مطابقة وغير مطابقة لإبرازها (كلمات من حرفين فأكثر). */
export function highlight(text: string, query: string): Segment[] {
  if (!text) return [];
  const { text: n, map } = normalizeWithMap(text);
  const marks = new Array<boolean>(text.length).fill(false);
  for (const t of termsOf(query).filter((x) => x.length > 1)) {
    let i = n.indexOf(t);
    while (i >= 0) {
      const from = map[i] ?? 0;
      const to = map[i + t.length - 1] ?? from;
      for (let k = from; k <= to; k++) marks[k] = true;
      i = n.indexOf(t, i + 1);
    }
  }
  const out: Segment[] = [];
  for (let i = 0; i < text.length; i++) {
    const hit = marks[i] ?? false;
    const last = out[out.length - 1];
    if (last && last.hit === hit) last.text += text[i];
    else out.push({ text: text[i] ?? "", hit });
  }
  return out;
}
