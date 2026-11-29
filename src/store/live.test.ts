// Modul LIVE pe reducerul pur: gardieni, Kill-Switch, coada de tranzacții, reconcilierea și cursele.
// Providerul e simulat prin acțiunile txSent / txSettled, exact cum le trimite hook-ul.

import { describe, expect, it } from "vitest";
import { createState, durableOf, reducer, selectBuy, type Action, type State } from "./cockpit";
import { checkInvariants } from "../domain/invariants";
import { exportDurable, parseImport } from "../domain/schema";
import { TX_TIMEOUT_MS } from "../domain/live";
import { brakeImpact, setupJournal } from "../domain/journal";
import { exitLegs } from "../execution/executor";
import { NOW, closedTrade } from "../domain/fixtures";
import type { Settlement } from "../domain/types";

const THESIS = "lichiditatea crește constant și dev-ul nu vinde";
const run = (s: State, ...as: Action[]) => as.reduce(reducer, s);
const ok = (s: State) => expect(checkInvariants(durableOf(s))).toEqual([]);

/** DEMO pregătit de test: prețuri manuale, limitele de sesiune oprite, PUFF ales, 0,1 SOL (≈ 15 $). */
function start(): State {
  const s = createState(NOW);
  const puff = s.tokens.find((t) => t.symbol === "PUFF")!;
  return run({ ...s, rules: s.rules.map((r) => (r.kind === "session" && r.type !== "minThesisWords" ? { ...r, enabled: false } : r)) },
    { type: "settings", patch: { liveTick: false } }, { type: "select", id: puff.id }, { type: "draft", patch: { thesis: THESIS, amount: "0.1" } });
}
/** LIVE cu wallet conectat pe Solana și un provider configurat (simulat). */
const ready = (s: State, sol = 10) => run(s,
  { type: "mode", mode: "live" },
  { type: "wallet", info: { status: "connected", address: "Wa11etAddre55xxxxxxxxxxxxxxxxxxxxxxxxxxxxx", chain: "solana", balanceNative: sol } },
  { type: "provider", provider: { configured: true, name: "test" } });

let n = 0;
function buy(s: State): State {
  const t = s.tokens.find((x) => x.id === s.selectedId)!;
  return reducer(run(s, { type: "draft", patch: { thesis: THESIS } }), { type: "buy", nonce: `l${n++}`, tokenId: t.id, snapshotPrice: t.priceUsd });
}
function price(s: State, factor: number, dtMs = 1000): State {
  const t = s.tokens.find((x) => x.id === s.selectedId)!;
  const now = s.now + dtMs;
  return reducer({ ...s, tokens: s.tokens.map((x) => (x.id === t.id ? { ...x, priceUsd: t.priceUsd * factor, updatedAt: now } : x)) }, { type: "tick", now, dtSec: dtMs / 1000 });
}
const filled = (qty: number, avgPrice: number, proceedsUsd?: number): Settlement => ({ ok: true, signature: "sig", qty, avgPrice, feeUsd: 0.1, proceedsUsd });

describe("LIVE: gardienii cumpărării", () => {
  it("fără wallet și fără provider: blocat, cu 2–3 fapte și o singură rezolvare; nimic în coadă", () => {
    const s0 = run(start(), { type: "mode", mode: "live" });
    const d = selectBuy(s0).decision;
    expect(d.severity).toBe("block");
    expect(d.facts.length).toBeLessThanOrEqual(3);
    expect(d.facts[0]).toBe("Wallet neconectat");
    expect(d.fix?.kind).toBe("connect");
    const s = buy(s0);
    expect(s.liveTxs).toHaveLength(0);
    expect(s.trades).toHaveLength(0);
    expect(s.brakeLog.at(-1)).toMatchObject({ outcome: "blocat", fact: "Wallet neconectat" });
  });

  it("plafonul LIVE, balanța wallet-ului și alunecarea maximă blochează fiecare", () => {
    const big = run(ready(start()), { type: "draft", patch: { amount: "0.5" } }); // ≈ 75 $ > plafon 25 $
    expect(selectBuy(big).decision.facts[0]).toMatch(/plafonul LIVE/);
    expect(selectBuy(big).decision.fix?.kind).toBe("reduce");
    const poor = ready(start(), 0.01); // ≈ 1,5 $ în wallet
    expect(selectBuy(poor).decision.facts.join(" ")).toMatch(/Wallet .* < /);
    const slip = run(ready(start()), { type: "preset", preset: "turbo" }, { type: "settings", patch: { slippageBps: 800 } });
    expect(selectBuy(slip).decision.facts.join(" ")).toMatch(/Alunecare > 3%/);
  });

  it("balanța necunoscută nu trece niciodată drept suficientă", () => {
    const s = run(ready(start()), { type: "wallet", info: { status: "connected", address: "x".repeat(40), chain: "solana" } });
    expect(selectBuy(s).decision.facts).toContain("Balanță wallet N/A");
  });
});

describe("LIVE: coada și reconcilierea", () => {
  it("cumpărarea pleacă în coadă; poziția apare doar la confirmare; numerarul DEMO nu se atinge", () => {
    let s = buy(ready(start()));
    expect(s.trades).toHaveLength(0);
    expect(s.liveTxs).toMatchObject([{ side: "buy", status: "queued" }]);
    const cash = s.cashUsd;
    const id = s.liveTxs[0].id;
    s = run(s, { type: "txSent", id });
    expect(s.liveTxs[0].status).toBe("sent");
    s = run(s, { type: "txSettled", id, result: filled(12_000, 0.00125) });
    expect(s.liveTxs).toHaveLength(0);
    expect(s.trades).toMatchObject([{ mode: "live", qty: 12_000, entryPrice: 0.00125 }]);
    expect(s.cashUsd).toBe(cash);
    ok(s);
  });

  it("un eșec nu schimbă nimic; un răspuns dublu sau întârziat e ignorat", () => {
    let s = buy(ready(start()));
    const id = s.liveTxs[0].id;
    s = run(s, { type: "txSent", id }, { type: "txSettled", id, result: { ok: false, error: "slippage depășit" } });
    expect(s.trades).toHaveLength(0);
    expect(s.liveTxs).toHaveLength(0);
    expect(s.toasts.at(-1)!.text).toMatch(/eșuat/);
    const after = s;
    expect(run(s, { type: "txSettled", id, result: filled(1, 1) })).toBe(after);
    expect(run(s, { type: "txSent", id })).toBe(after);
  });

  it("un răspuns incomplet de la provider e tratat ca eșec, fără NaN", () => {
    let s = buy(ready(start()));
    const id = s.liveTxs[0].id;
    s = run(s, { type: "txSettled", id, result: filled(NaN, 0.001) });
    expect(s.trades).toHaveLength(0);
    ok(s);
  });

  it("fără răspuns în timp util: necunoscută, nu se retrimite; se șterge doar după verificare", () => {
    let s = buy(ready(start()));
    const id = s.liveTxs[0].id;
    s = run(s, { type: "txSent", id });
    s = price(s, 1, TX_TIMEOUT_MS + 1000);
    expect(s.liveTxs[0].status).toBe("unknown");
    expect(s.toasts.at(-1)!.text).toMatch(/Verifică în wallet/);
    s = run(s, { type: "txDismiss", id });
    expect(s.liveTxs).toHaveLength(0);
  });
});

describe("LIVE: asimetria — ieșirea nu trece prin frână", () => {
  /** o poziție LIVE deschisă la 0,00125 */
  function withPosition(): State {
    let s = buy(ready(start()));
    const id = s.liveTxs[0].id;
    s = run(s, { type: "txSent", id }, { type: "txSettled", id, result: filled(12_000, 0.00125) });
    const t = s.tokens.find((x) => x.id === s.selectedId)!;
    return { ...s, tokens: s.tokens.map((x) => (x.id === t.id ? { ...x, priceUsd: 0.00125 } : x)) };
  }

  it("Kill-Switch: DEMO, cumpărările oprite, dar vânzarea pozițiilor LIVE pleacă", () => {
    let s = withPosition();
    s = buy(s);
    expect(s.liveTxs).toHaveLength(1);
    s = run(s, { type: "killSwitch", on: true });
    expect(s.mode).toBe("demo");
    expect(s.liveTxs).toHaveLength(0); // cumpărarea netrimisă e anulată
    expect(selectBuy(run(s, { type: "mode", mode: "live" })).decision.facts[0]).toBe("Kill-Switch activ");
    s = run(s, { type: "wallet", info: { status: "disconnected" } }, { type: "sell", tradeId: s.trades[0].id, pct: 50 });
    expect(s.liveTxs).toMatchObject([{ side: "sell", pct: 50, reason: "manual" }]);
  });

  it("2x Auto-Breakeven în LIVE: o singură vânzare de 50% în coadă; la confirmare, inițialul e marcat recuperat", () => {
    let s = price(withPosition(), 2.1);
    expect(s.liveTxs).toMatchObject([{ side: "sell", pct: 50, reason: "2x" }]);
    s = price(s, 1.01);
    expect(s.liveTxs).toHaveLength(1); // fără dublură cât timp prima e în zbor
    const id = s.liveTxs[0].id;
    s = run(s, { type: "txSent", id }, { type: "txSettled", id, result: filled(6000, 0.0026, 15.6) });
    const t = s.trades[0];
    expect(t.remainingQty).toBe(6000);
    expect(t.recovered).toBeDefined();
    expect(exitLegs(t).find((l) => l.key === "2x")!.state).toBe("executat");
    ok(s);
  });

  it("stop-loss în LIVE închide poziția la confirmare, cu PnL finit", () => {
    let s = price(withPosition(), 0.5);
    const tx = s.liveTxs[0];
    expect(tx).toMatchObject({ side: "sell", pct: 100, reason: "sl" });
    s = run(s, { type: "txSent", id: tx.id }, { type: "txSettled", id: tx.id, result: filled(12_000, 0.0006, 7.2) });
    expect(s.trades[0]).toMatchObject({ remainingQty: 0, exitReason: "sl" });
    expect(Number.isFinite(s.trades[0].pnlUsd)).toBe(true);
    ok(s);
  });

  it("Reset Demo păstrează pozițiile LIVE; exportul cu tranzacții în zbor trece validarea", () => {
    let s = price(withPosition(), 2.1);
    s = run(s, { type: "resetDemo" });
    expect(s.trades.filter((t) => t.mode === "live")).toHaveLength(1);
    const r = parseImport(exportDurable(durableOf(s), 0));
    expect(r.ok).toBe(true);
    ok(s);
  });
});

describe("compatibilitate și jurnal", () => {
  it("un export vechi, fără câmpurile LIVE, rămâne valid și primește valori implicite", () => {
    const d = durableOf(createState(NOW)) as unknown as Record<string, unknown>;
    delete d.live; delete d.liveTxs; delete d.brakeLog;
    const r = parseImport(JSON.stringify({ schema: "cockpit.demo", version: 4, exportedAt: 0, data: d }));
    expect(r.ok && r.data.live.killSwitch).toBe(false);
    expect(r.ok && r.data.liveTxs).toEqual([]);
  });

  it("jurnalul pe setup separă spike / normal, mărimea și frâna; include deciziile oprite", () => {
    const win = { ...closedTrade(NOW, 10), entryMove: "normal" as const, sizeUsd: 10, acceptedWarnings: false, brakeReasons: [] };
    const loss = { ...closedTrade(NOW, -8), entryMove: "spike" as const, sizeUsd: 10, acceptedWarnings: true, brakeReasons: ["spike"] };
    const rows = setupJournal([win, loss], [{ at: NOW, symbol: "X", move: "spike", sizeUsd: 10, outcome: "blocat", fact: "Spike" }], 2000);
    const spike = rows.find((r) => r.key === "spike·mică·cu frână")!;
    expect(spike).toMatchObject({ trades: 1, closed: 1, wins: 0, stopped: 1 });
    expect(rows.find((r) => r.key === "normal·mică·fără frână")).toMatchObject({ wins: 1, avgPnlPct: 100 });
    expect(brakeImpact([win, loss])).toEqual({ overridden: { n: 1, pnlUsd: -8 }, clean: { n: 1, pnlUsd: 10 } });
  });
});
