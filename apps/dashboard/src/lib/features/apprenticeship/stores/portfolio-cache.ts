// Plain helpers behind the shared portfolio stores (kept rune-free so they can be unit tested on their own).

/** The learner-level lists a PortfolioStore can load next to the portfolio payload(s). */
export type PortfolioPart = 'evidence' | 'tasks' | 'reviews' | 'glh' | 'overview';

export const ALL_PARTS: readonly PortfolioPart[] = ['evidence', 'tasks', 'reviews', 'glh', 'overview'];
/** A scoped (qualification / unit) store never loads the learner-level reviews, OTJ logs or overview. */
export const SCOPED_PARTS: readonly PortfolioPart[] = ['evidence', 'tasks'];

/** How long loaded data is reused when another page asks for it (mutations always refetch straight away). */
export const STALE_MS = 30_000;

export type FetchKey = 'portfolio' | PortfolioPart;

/**
 * Which requests a page still needs: the portfolio payload(s) and every asked-for part that was never loaded or was
 * loaded more than `staleMs` ago. Nothing is returned for data that is still fresh.
 */
export function planFetch(
  loadedAt: ReadonlyMap<FetchKey, number>,
  parts: readonly PortfolioPart[],
  now: number,
  staleMs: number = STALE_MS
): { portfolio: boolean; parts: PortfolioPart[] } {
  const stale = (k: FetchKey) => {
    const at = loadedAt.get(k);
    return at === undefined || now - at >= staleMs;
  };
  return { portfolio: stale('portfolio'), parts: parts.filter((p) => stale(p)) };
}

/** A tiny least-recently-used map: get() marks an entry as used, set() evicts the oldest past `max`. */
export function createLru<V>(max: number) {
  const map = new Map<string, V>();
  return {
    get(key: string): V | undefined {
      const v = map.get(key);
      if (v !== undefined) {
        map.delete(key);
        map.set(key, v);
      }
      return v;
    },
    set(key: string, value: V) {
      map.delete(key);
      map.set(key, value);
      while (map.size > max) {
        const oldest = map.keys().next().value as string;
        map.delete(oldest);
      }
    },
    values(): V[] {
      return [...map.values()];
    },
    clear() {
      map.clear();
    },
    get size() {
      return map.size;
    }
  };
}

/**
 * Shares ONE in-flight promise per key and forgets it as soon as it settles (no caching). With `windowMs`, only a
 * request that started less than that long ago is shared, so a call made after a mutation never rides on a request that
 * began before it (callers that mount together, such as a page and its breadcrumbs, still share one).
 */
export function createInflight<T>(
  load: (key: string) => Promise<T>,
  opts: { windowMs?: number; now?: () => number } = {}
) {
  const { windowMs = Infinity, now = Date.now } = opts;
  const inflight = new Map<string, { p: Promise<T>; at: number }>();
  return (key: string): Promise<T> => {
    const hit = inflight.get(key);
    if (hit && now() - hit.at < windowMs) return hit.p;
    const entry = { p: load(key), at: now() };
    inflight.set(key, entry);
    const clear = () => {
      if (inflight.get(key) === entry) inflight.delete(key);
    };
    entry.p.then(clear, clear);
    return entry.p;
  };
}
