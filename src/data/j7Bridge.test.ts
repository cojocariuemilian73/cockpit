// J7 Bridge: parser-ul textului lipit, istoricul link X → CA, endpoint-ul cu fallback curat.

import { describe, expect, it } from "vitest";
import { endpointProblem, fetchJ7, mergeEvents, normalizeXUrl, parseJ7Paste, parseJ7Payload, recordJ7, testJ7, xReusedFor, type Fetcher, type J7Event } from "./j7Bridge";

const NOW = 1_795_000_000_000;
const CA1 = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr";
const CA2 = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const CA3 = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

describe("Quick-Ingest: parser-ul alertei J7", () => {
  it("scoate CA-ul Solana, @autorul și link-ul X (twitter.com → x.com, fără query)", () => {
    const ev = parseJ7Paste(`🚨 New CA from @MoonDev_\nPUFF 2.0 is live\n${CA1}\nhttps://twitter.com/MoonDev_/status/1863012345678901234?s=20`, NOW)!;
    expect(ev).toMatchObject({ extractedCa: CA1, chain: "solana", authorHandle: "moondev_", xUrl: "https://x.com/moondev_/status/1863012345678901234", source: "j7-paste", timestamp: NOW });
  });

  it("un id lung dintr-un URL nu e luat drept contract; fără @ în text, autorul vine din link", () => {
    const ev = parseJ7Paste(`https://x.com/PuffCoin\nCA: ${CA2} (pump)`, NOW)!;
    expect(ev.extractedCa).toBe(CA2);
    expect(ev.authorHandle).toBe("puffcoin");
    expect(ev.xUrl).toBe("https://x.com/puffcoin");
    const onlyUrl = parseJ7Paste(`https://x.com/i/communities/${"9".repeat(40)}`, NOW)!;
    expect(onlyUrl.extractedCa).toBeUndefined();
  });

  it("fără CA și fără link X nu creează nimic; textul gol nici atât", () => {
    expect(parseJ7Paste("gm, cine intră azi?", NOW)).toBeNull();
    expect(parseJ7Paste("   ", NOW)).toBeNull();
    expect(parseJ7Paste("0OIl" + "1".repeat(40), NOW)).toBeNull(); // caractere care nu sunt base58
  });

  it("normalizează link-urile x.com: mobile/www, litere mari, slash final", () => {
    expect(normalizeXUrl("https://mobile.twitter.com/PuffCoin/")).toBe("https://x.com/puffcoin");
    expect(normalizeXUrl("https://www.x.com/PuffCoin/status/12?t=1")).toBe("https://x.com/puffcoin/status/12");
    expect(normalizeXUrl("https://example.com/PuffCoin")).toBeUndefined();
  });
});

describe("X refolosit: istoricul link X / cont → CA", () => {
  const ev = (ca: string, xUrl: string, ts: number): J7Event => ({ id: `${ca}-${ts}`, text: "x", timestamp: ts, xUrl, extractedCa: ca, source: "j7-paste" });

  it("același link X pe alt CA decât cel inițial = refolosit; CA-ul inițial nu e marcat", () => {
    let r = recordJ7({}, ev(CA1, "https://x.com/puffcoin", 1));
    expect(r.reusedFrom).toBeUndefined();
    r = recordJ7(r.seen, ev(CA2, "https://x.com/puffcoin", 2));
    expect(r.reusedFrom).toBe(CA1);
    r = recordJ7(r.seen, ev(CA3, "https://x.com/puffcoin", 3));
    expect(xReusedFor(r.seen, CA1)).toEqual({ count: 0 });
    expect(xReusedFor(r.seen, CA2)).toEqual({ count: 1, firstCa: CA1 });
    expect(xReusedFor(r.seen, CA3)).toEqual({ count: 2, firstCa: CA1 });
  });

  it("același cont, alt link de profil (scris diferit) tot refolosit; aceeași pereche de două ori nu", () => {
    let r = recordJ7({}, ev(CA1, normalizeXUrl("https://twitter.com/PuffCoin/")!, 1));
    r = recordJ7(r.seen, ev(CA1, "https://x.com/puffcoin", 2));
    expect(r.reusedFrom).toBeUndefined();
    r = recordJ7(r.seen, ev(CA2, normalizeXUrl("https://x.com/PUFFCOIN")!, 3));
    expect(r.reusedFrom).toBe(CA1);
  });

  it("un cont care doar postează (link de postare) pe CA-uri diferite nu marchează contul, doar postarea", () => {
    let r = recordJ7({}, ev(CA1, "https://x.com/kol/status/1", 1));
    r = recordJ7(r.seen, ev(CA2, "https://x.com/kol/status/2", 2));
    expect(r.reusedFrom).toBeUndefined();
    expect(xReusedFor(r.seen, CA2).count).toBe(0);
  });

  it("evenimentele se adaugă o singură dată, după id, cele mai noi primele", () => {
    const a = ev(CA1, "https://x.com/a", 1);
    const b = ev(CA2, "https://x.com/b", 2);
    const m1 = mergeEvents([], [a, b, a]);
    expect(m1.events.map((e) => e.id)).toEqual([b.id, a.id]);
    expect(mergeEvents(m1.events, [a]).added).toEqual([]);
  });
});

describe("Endpoint J7: fără credențiale, fallback curat", () => {
  it("refuză credențiale, chei în URL și scheme ciudate", () => {
    expect(endpointProblem("http://127.0.0.1:8787/events")).toBeNull();
    expect(endpointProblem("https://user:pw@example.com/events")).toMatch(/parolă/);
    expect(endpointProblem("https://example.com/events?api_key=abc")).toMatch(/chei/);
    expect(endpointProblem("ftp://example.com")).toMatch(/http/);
    expect(endpointProblem("nu e url")).toMatch(/valid/);
  });

  it("endpoint oprit, eroare HTTP sau fără răspuns: testul raportează, nu aruncă", async () => {
    const down: Fetcher = () => Promise.reject(new TypeError("Failed to fetch"));
    expect(await testJ7("http://127.0.0.1:8787/events", NOW, down)).toEqual({ ok: false, error: "Failed to fetch" });
    const h500: Fetcher = () => Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
    expect(await testJ7("http://127.0.0.1:8787/events", NOW, h500)).toEqual({ ok: false, error: "HTTP 500" });
    const hang: Fetcher = (_u, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted"))));
    await expect(fetchJ7("http://127.0.0.1:8787/events", NOW, hang, 20)).rejects.toThrow(/fără răspuns/);
  });

  it("răspunsul se validează: ce nu e alertă se ignoră, CA-ul greșit nu trece, sursa e j7-bridge", async () => {
    const ok: Fetcher = () => Promise.resolve({
      ok: true, status: 200,
      json: async () => ({ events: [
        { id: "1", authorHandle: "@Dev", text: "new", timestamp: NOW - 1000, xUrl: "https://twitter.com/Dev/status/5", extractedCa: CA1 },
        { id: "2", text: "fără nimic util", timestamp: NOW },
        { id: "3", text: `ca ${CA2}`, timestamp: "2026-11-29T10:00:00Z", extractedCa: "nu-e-ca" },
        "gunoi",
      ] }),
    });
    const evs = await fetchJ7("http://127.0.0.1:8787/events", NOW, ok);
    expect(evs.map((e) => [e.id, e.extractedCa, e.source])).toEqual([["j7-1", CA1, "j7-bridge"], ["j7-3", CA2, "j7-bridge"]]);
    expect(evs[0]).toMatchObject({ authorHandle: "dev", xUrl: "https://x.com/dev/status/5", timestamp: NOW - 1000 });
    expect(parseJ7Payload(null, NOW)).toEqual([]);
  });
});
