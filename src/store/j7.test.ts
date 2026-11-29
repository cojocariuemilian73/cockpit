// J7 în reducer: ingest, X refolosit în Trap Check, tokenii J7 evaluați de Auto-Paper în DEMO, izolare de Validarea ta și de LIVE.

import { describe, expect, it } from "vitest";
import { createState, durableOf, reducer, selectBuy, type Action, type State } from "./cockpit";
import { checkInvariants } from "../domain/invariants";
import { edgeReport } from "../domain/validation";
import { trapCheck } from "../domain/trap";
import { DEFAULT_J7, parseJ7Paste, type J7Event } from "../data/j7Bridge";
import { exportDurable, parseImport } from "../domain/schema";
import { NOW } from "../domain/fixtures";
import type { Token } from "../domain/types";

const CA1 = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr";
const CA2 = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const run = (s: State, ...as: Action[]) => as.reduce(reducer, s);
const ok = (s: State) => expect(checkInvariants(durableOf(s))).toEqual([]);
const ticks = (s: State, n: number, dt = 5) => {
  for (let i = 0; i < n; i++) s = reducer(s, { type: "tick", now: s.now + dt * 1000, dtSec: dt });
  return s;
};
const ev = (ca: string, xUrl: string, ts: number): J7Event => parseJ7Paste(`${ca}\n${xUrl}`, ts)!;
/** un token adus de J7: copia curată a lui PUFF, cu alt CA */
function j7Token(s: State, ca: string, symbol: string): Token {
  const puff = s.tokens.find((t) => t.symbol === "PUFF" && !t.trap?.clone)!;
  const { xReused: _x, ...trap } = puff.trap ?? {};
  return { ...puff, id: `j7-${symbol}`, ca, symbol, name: symbol, trap };
}

describe("J7: X refolosit ajunge în Trap Check și în frână", () => {
  it("link-ul X al lui CA1 apare pe CA2: CA2 primește „X refolosit”, CA1 nu; frâna cere confirmare", () => {
    let s = createState(NOW);
    s = run(s, { type: "addTokens", tokens: [j7Token(s, CA1, "OGJ7"), j7Token(s, CA2, "NEWJ7")] });
    expect(s.selectedId).toBe(createState(NOW).selectedId); // addTokens nu schimbă selecția
    s = run(s, { type: "j7Ingest", events: [ev(CA1, "https://x.com/puffcoin", NOW)] });
    s = run(s, { type: "j7Ingest", events: [ev(CA2, "https://twitter.com/PuffCoin/", NOW + 60_000)] });
    const t2 = s.tokens.find((t) => t.ca === CA2)!;
    const t1 = s.tokens.find((t) => t.ca === CA1)!;
    expect(t2.trap?.xReused).toBe(1);
    expect(trapCheck(t2).find((i) => i.key === "xReuse")).toMatchObject({ level: "warn", fact: "X refolosit (1 coin vechi)" });
    expect(t1.trap?.xReused).toBeUndefined();
    expect(s.toasts.at(-1)!.text).toMatch(/X refolosit/);
    const sel = run(s, { type: "select", id: t2.id }, { type: "draft", patch: { thesis: "lichiditatea crește constant și dev-ul nu vinde", amount: "0.1" } });
    expect(selectBuy(sel).decision.requiresConfirmation).toBe(true);
    ok(s);
  });

  it("un token încărcat după ce refolosirea a fost văzută primește semnalul la încărcare", () => {
    let s = run(createState(NOW), { type: "j7Ingest", events: [ev(CA1, "https://x.com/puffcoin", NOW), ev(CA2, "https://x.com/puffcoin", NOW + 1)] });
    s = run(s, { type: "addToken", token: j7Token(s, CA2, "LATE") });
    expect(s.tokens.find((t) => t.ca === CA2)!.trap?.xReused).toBe(1);
  });

  it("același eveniment de două ori nu dublează nimic", () => {
    const e = ev(CA1, "https://x.com/a", NOW);
    const s1 = run(createState(NOW), { type: "j7Ingest", events: [e] });
    expect(run(s1, { type: "j7Ingest", events: [e] })).toBe(s1);
  });
});

describe("J7: endpoint în stare, fallback, persistență", () => {
  it("endpoint cu credențiale refuzat; endpoint care nu răspunde = down (fallback), oprit = off", () => {
    let s = run(createState(NOW), { type: "j7Endpoint", url: "https://u:p@x.example/events" });
    expect(s.j7.endpoint).toBeUndefined();
    s = run(s, { type: "j7Endpoint", url: "http://127.0.0.1:8787/events" });
    expect(s.j7.endpoint).toBe("http://127.0.0.1:8787/events");
    s = run(s, { type: "j7Status", ok: false, error: "Failed to fetch" });
    expect(s.j7Status).toMatchObject({ state: "down", error: "Failed to fetch" });
    s = run(s, { type: "j7Status", ok: true });
    expect(s.j7Status.state).toBe("ok");
    s = run(s, { type: "j7Endpoint", url: null });
    expect(s.j7Status.state).toBe("off");
    expect(s.j7.endpoint).toBeUndefined();
  });

  it("evenimentele și istoricul se salvează; starea conexiunii nu; un export vechi primește J7 gol", () => {
    const s = run(createState(NOW), { type: "j7Endpoint", url: "http://127.0.0.1:8787/events" }, { type: "j7Ingest", events: [ev(CA1, "https://x.com/a", NOW)] });
    const r = parseImport(exportDurable(durableOf(s), 0));
    expect(r.ok && r.data.j7).toEqual(s.j7);
    expect(JSON.stringify(durableOf(s))).not.toMatch(/j7Status/);
    const d = JSON.parse(exportDurable(durableOf(s), 0));
    delete d.data.j7;
    const old = parseImport(JSON.stringify(d));
    expect(old.ok && old.data.j7).toEqual(DEFAULT_J7);
  });
});

describe("J7: izolare de Validarea ta și de LIVE", () => {
  it("Auto-Paper (DEMO) evaluează tokenii aduși de J7; registrul și numerarul tău rămân neatinse", () => {
    let s = createState(NOW);
    const t = j7Token(s, CA1, "J7TOK");
    s = run(s, { type: "labToggle", on: true }, { type: "addTokens", tokens: [t] }, { type: "j7Ingest", events: [ev(CA1, "https://x.com/j7tok", NOW)] });
    const cash = s.cashUsd;
    s = ticks(s, 30);
    expect(s.lab.log.some((e) => e.tokenId === t.id)).toBe(true);
    expect(s.trades).toHaveLength(0);
    expect(s.cashUsd).toBe(cash);
    expect(edgeReport(s.trades).stats.n).toBe(0);
    ok(s);
  });

  it("în LIVE: J7 doar informează; laboratorul e oprit și nu pleacă nicio tranzacție", () => {
    let s = run(createState(NOW), { type: "labToggle", on: true }, { type: "mode", mode: "live" });
    const t = j7Token(s, CA1, "J7LIVE");
    s = run(s, { type: "addTokens", tokens: [t] }, { type: "j7Ingest", events: [ev(CA1, "https://x.com/j7live", NOW)] });
    s = ticks(s, 30);
    expect(s.lab.on).toBe(false);
    expect(s.lab.trades).toHaveLength(0);
    expect(s.liveTxs).toHaveLength(0);
    expect(s.trades).toHaveLength(0);
    expect(run(s, { type: "labToggle", on: true }).lab.on).toBe(false);
  });
});
