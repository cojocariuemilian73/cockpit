// Stratul HTTP comun pentru sursele de date: timeout, cache cu TTL și mărime limitată,
// deduplicarea cererilor identice aflate în zbor și cozi cu pauză după un 429.
// Ceasul, fetch-ul și așteptarea se pot injecta, ca testele să nu depindă de rețea sau de timp.

export class RateLimited extends Error {}
export class TimedOut extends Error {}

export interface HttpDeps {
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export const browserDeps = (): HttpDeps => ({
  fetchFn: (url, init) => fetch(url, init),
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});

export const TIMEOUT_MS = 12_000;

/** O cerere JSON cu timeout. 429 → RateLimited; alt cod de eroare → Error. */
export async function getJson(url: string, deps: HttpDeps, timeoutMs = TIMEOUT_MS, init?: RequestInit): Promise<unknown> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { ctl.abort(); reject(new TimedOut(`fără răspuns în ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
  });
  try {
    const res = await Promise.race([deps.fetchFn(url, { ...init, headers: { accept: "application/json", ...init?.headers }, signal: ctl.signal }), timeout]);
    if (res.status === 429) throw new RateLimited("limită de cereri");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Cache cu TTL pe intrare; cea mai veche intrare iese când se umple. */
export function createCache(max: number, now: () => number) {
  const m = new Map<string, { at: number; data: unknown }>();
  return {
    get<T>(key: string, ttlMs: number): T | undefined {
      const c = m.get(key);
      return c && now() - c.at < ttlMs ? (c.data as T) : undefined;
    },
    set(key: string, data: unknown) {
      m.delete(key);
      if (m.size >= max) m.delete(m.keys().next().value as string);
      m.set(key, { at: now(), data });
    },
    get size() { return m.size; },
  };
}

export interface SourceOptions {
  /** pauza minimă între două cereri spre aceeași sursă */
  gapMs: number;
  /** cât stă sursa în pauză după un 429 */
  pauseMs: number;
  timeoutMs?: number;
  cacheMax?: number;
}

/** O sursă de date: cache → aceeași cerere deja în zbor → coadă cu pauză → rețea. */
export function createSource(opts: SourceOptions, deps: HttpDeps = browserDeps()) {
  const cache = createCache(opts.cacheMax ?? 300, deps.now);
  const inflight = new Map<string, Promise<unknown>>();
  let chain: Promise<unknown> = Promise.resolve();
  let nextAt = 0;
  let pausedUntil = 0;

  function get<T>(url: string, ttlMs: number): Promise<T> {
    const hit = cache.get<T>(url, ttlMs);
    if (hit !== undefined) return Promise.resolve(hit);
    const flying = inflight.get(url);
    if (flying) return flying as Promise<T>;
    const run = async () => {
      const wait = Math.max(nextAt, pausedUntil) - deps.now();
      if (wait > 0) await deps.sleep(wait);
      nextAt = deps.now() + opts.gapMs;
      try {
        const data = await getJson(url, deps, opts.timeoutMs);
        cache.set(url, data);
        return data as T;
      } catch (e) {
        if (e instanceof RateLimited) pausedUntil = deps.now() + opts.pauseMs;
        throw e;
      }
    };
    const p = chain.then(run, run);
    chain = p.catch(() => undefined);
    inflight.set(url, p);
    const clear = () => { inflight.delete(url); };
    p.then(clear, clear);
    return p;
  }

  return { get, /** doar pentru teste și diagnoză */ stats: () => ({ cached: cache.size, inflight: inflight.size, pausedUntil }) };
}
