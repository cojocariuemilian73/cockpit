import { describe, expect, it } from "vitest";
import { RateLimited, TimedOut, createCache, createSource, getJson, type HttpDeps } from "./http";

/** Rețea falsă: ceas manual, răspunsuri pe URL, numărătoare de cereri. */
function fakeNet(reply: (url: string, n: number) => Response | Promise<Response>) {
  let t = 1_000;
  const calls: string[] = [];
  const deps: HttpDeps = {
    now: () => t,
    sleep: async (ms) => { t += ms; },
    fetchFn: async (url) => { calls.push(url); return reply(url, calls.length); },
  };
  return { deps, calls, advance: (ms: number) => { t += ms; } };
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

describe("stratul HTTP: cache, deduplicare, rate-limit, timeout", () => {
  it("două cereri identice simultane ajung o singură dată în rețea", async () => {
    const net = fakeNet(() => json({ ok: 1 }));
    const src = createSource({ gapMs: 0, pauseMs: 30_000 }, net.deps);
    const [a, b] = await Promise.all([src.get("u", 5000), src.get("u", 5000)]);
    expect(a).toEqual({ ok: 1 });
    expect(b).toEqual({ ok: 1 });
    expect(net.calls).toHaveLength(1);
    expect(src.stats().inflight).toBe(0);
  });

  it("cache-ul răspunde în TTL, apoi se cere din nou", async () => {
    const net = fakeNet((_, n) => json({ n }));
    const src = createSource({ gapMs: 0, pauseMs: 30_000 }, net.deps);
    expect(await src.get("u", 5000)).toEqual({ n: 1 });
    net.advance(4000);
    expect(await src.get("u", 5000)).toEqual({ n: 1 });
    net.advance(2000);
    expect(await src.get("u", 5000)).toEqual({ n: 2 });
  });

  it("un 429 dă RateLimited și pune sursa în pauză; cache-ul vechi nu se pierde", async () => {
    const net = fakeNet((url, n) => (url === "b" && n === 2 ? json({}, 429) : json({ url })));
    const src = createSource({ gapMs: 0, pauseMs: 30_000 }, net.deps);
    await src.get("a", 60_000);
    await expect(src.get("b", 60_000)).rejects.toBeInstanceOf(RateLimited);
    expect(src.stats().pausedUntil).toBeGreaterThan(net.deps.now());
    expect(await src.get("a", 60_000)).toEqual({ url: "a" }); // din cache, fără rețea
    expect(net.calls).toHaveLength(2);
    expect(await src.get("b", 60_000)).toEqual({ url: "b" }); // după pauză
  });

  it("un răspuns incomplet sau o eroare HTTP nu rămân în cache", async () => {
    const net = fakeNet((_, n) => (n === 1 ? json({}, 500) : json({ ok: true })));
    const src = createSource({ gapMs: 0, pauseMs: 30_000 }, net.deps);
    await expect(src.get("u", 60_000)).rejects.toThrow("HTTP 500");
    expect(await src.get("u", 60_000)).toEqual({ ok: true });
  });

  it("o sursă care nu răspunde expiră cu TimedOut", async () => {
    const deps: HttpDeps = { now: () => 0, sleep: async () => undefined, fetchFn: () => new Promise<Response>(() => undefined) };
    await expect(getJson("u", deps, 20)).rejects.toBeInstanceOf(TimedOut);
  });

  it("cache-ul are mărime limitată", () => {
    const c = createCache(3, () => 0);
    for (const k of ["a", "b", "c", "d"]) c.set(k, k);
    expect(c.size).toBe(3);
    expect(c.get("a", 1e9)).toBeUndefined();
    expect(c.get("d", 1e9)).toBe("d");
  });
});
