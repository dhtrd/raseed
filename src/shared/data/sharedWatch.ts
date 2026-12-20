/**
 * مستمع مباشر مشترك لكل مفتاح: يبدأ مرة واحدة مهما تعدد المستهلكون، ويبقى حياً طوال الجلسة
 * (التنقّل بين الشاشات لا يعيد القراءة)، ويتوقف بـ reset() عند انتهاء الجلسة.
 * عند الخطأ يتوقف المستمع وتبقى حالة الخطأ ظاهرة، ويُعاد تشغيله عند أول اشتراك جديد أو retry().
 */
export type SharedState<T> =
  { status: "loading" } | { status: "ready"; data: T } | { status: "error"; error: unknown };

export type StartWatch<T> = (onData: (d: T) => void, onError: (e: unknown) => void) => () => void;

interface Slot<T> {
  state: SharedState<T>;
  stop: (() => void) | null;
  fans: Set<() => void>;
}

const LOADING = { status: "loading" } as const;

export interface SharedWatch<T> {
  get(key: string): SharedState<T>;
  subscribe(key: string, start: StartWatch<T>, onChange: () => void): () => void;
  retry(key: string): void;
  reset(): void;
}

export function createSharedWatch<T>(): SharedWatch<T> {
  const slots = new Map<string, Slot<T>>();

  const set = (key: string, s: Slot<T>, state: SharedState<T>) => {
    if (slots.get(key) !== s) return; // مستمع قديم بعد reset أو retry
    s.state = state;
    s.fans.forEach((f) => f());
  };

  const launch = (key: string, start: StartWatch<T>, fans = new Set<() => void>()): Slot<T> => {
    const s: Slot<T> = { state: LOADING, stop: null, fans };
    slots.set(key, s);
    s.stop = start(
      (data) => set(key, s, { status: "ready", data }),
      (error) => {
        s.stop?.();
        s.stop = null;
        set(key, s, { status: "error", error });
      },
    );
    return s;
  };

  const starters = new Map<string, StartWatch<T>>();

  return {
    get: (key) => slots.get(key)?.state ?? LOADING,
    subscribe(key, start, onChange) {
      starters.set(key, start);
      let s = slots.get(key);
      if (!s || (s.state.status === "error" && s.fans.size === 0)) s = launch(key, start, s?.fans);
      s.fans.add(onChange);
      const mine = s;
      return () => {
        mine.fans.delete(onChange);
      };
    },
    retry(key) {
      const s = slots.get(key);
      const start = starters.get(key);
      if (!s || !start) return;
      s.stop?.();
      const next = launch(key, start, s.fans);
      next.fans.forEach((f) => f());
    },
    reset() {
      for (const s of slots.values()) s.stop?.();
      slots.clear();
      starters.clear();
    },
  };
}
