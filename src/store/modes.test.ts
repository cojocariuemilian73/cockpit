// Ghidat / Pro pe reducer: comutarea nu atinge banii, pozițiile sau jurnalul; ieșirile rămân libere în ambele moduri.

import { describe, expect, it } from "vitest";
import { createState, durableOf, reducer, selectBuy, type Action, type State } from "./cockpit";
import { checkInvariants } from "../domain/invariants";
import { edgeReport, exitKind } from "../domain/validation";
import { exitLegs } from "../execution/executor";
import { swapRequest } from "../execution/port";
import { DEFAULT_LIVE } from "../domain/live";
import { parseImport, exportDurable } from "../domain/schema";
import { NOW, closedTrade } from "../domain/fixtures";

const THESIS = "lichiditatea crește constant și dev-ul nu vinde";
const run = (s: State, ...as: Action[]) => as.reduce(reducer, s);
const ok = (s: State) => expect(checkInvariants(durableOf(s))).toEqual([]);

function start(): State {
  const s = createState(NOW);
  const puff = s.tokens.find((t) => t.symbol === "PUFF")!;
  return run({ ...s, rules: s.rules.map((r) => (r.kind === "session" && r.type !== "minThesisWords" ? { ...r, enabled: false } : r)) },
    { type: "settings", patch: { liveTick: false } }, { type: "select", id: puff.id }, { type: "draft", patch: { thesis: THESIS, amount: "0.1" } });
}
const buy = (s: State) => {
  const t = s.tokens.find((x) => x.id === s.selectedId)!;
  return reducer(s, { type: "buy", nonce: `m${s.seq}`, tokenId: t.id, snapshotPrice: t.priceUsd });
};
const priceX = (s: State, f: number) => {
  const t = s.tokens.find((x) => x.id === s.selectedId)!;
  return reducer({ ...s, tokens: s.tokens.map((x) => (x.id === t.id ? { ...x, priceUsd: t.priceUsd * f, updatedAt: s.now + 1000 } : x)) }, { type: "tick", now: s.now + 1000, dtSec: 1 });
};

describe("Ghidat / Pro în reducer", () => {
  it("comutarea păstrează balanța, pozițiile, jurnalul și validarea", () => {
    let s = buy(start());
    s = run(s, { type: "stress", scenario: "lossStreak" });
    const before = durableOf(s);
    const pro = run(s, { type: "uiMode", mode: "pro" });
    const back = run(pro, { type: "uiMode", mode: "ghidat" });
    for (const k of ["cashUsd", "bankrollUsd", "trades", "orders", "brakeLog", "liveTxs"] as const) {
      expect(durableOf(pro)[k]).toEqual(before[k]);
      expect(durableOf(back)[k]).toEqual(before[k]);
    }
    expect(edgeReport(back.trades)).toEqual(edgeReport(s.trades));
    ok(back);
  });

  it("întoarcerea în Ghidat readuce o presetare prudentă și ordinul la piață", () => {
    let s = run(start(), { type: "uiMode", mode: "pro" }, { type: "preset", preset: "turbo" }, { type: "draft", patch: { orderType: "limit", limitPrice: "0.0001" } });
    s = run(s, { type: "uiMode", mode: "ghidat" });
    expect(s.settings).toMatchObject({ uiMode: "ghidat", preset: "normal", slippageBps: 100 });
    expect(s.draft.orderType).toBe("market");
  });

  it("aceeași comandă de două ori e un no-op: comutarea nu dublează nimic", () => {
    const s = start();
    expect(run(s, { type: "uiMode", mode: "ghidat" })).toBe(s);
  });

  it("Pro: Sell 25% / 50% / 100% merg direct, fără frână, chiar și în cooldown", () => {
    let s = buy(run(start(), { type: "uiMode", mode: "pro" }));
    const id = s.trades[0].id;
    const qty = s.trades[0].qty;
    s = run(s, { type: "stress", scenario: "lossStreak" });
    expect(selectBuy(s).decision.reasons.join(" ")).toMatch(/pierderi la rând/);
    s = run(s, { type: "sell", tradeId: id, pct: 25 });
    expect(s.trades.find((t) => t.id === id)!.remainingQty).toBeCloseTo(qty * 0.75);
    s = run(s, { type: "sell", tradeId: id, pct: 50 });
    expect(s.trades.find((t) => t.id === id)!.remainingQty).toBeCloseTo(qty * 0.375);
    s = run(s, { type: "sell", tradeId: id, pct: 100 });
    expect(s.trades.find((t) => t.id === id)!.closedAt).toBeDefined();
    const after = s;
    expect(run(s, { type: "sell", tradeId: id, pct: 100 })).toBe(after); // dublu click: nimic
    ok(s);
  });

  it("2x Auto-Breakeven, apoi TP și trailing: planul arată ce s-a executat; validarea le clasează corect", () => {
    let s = buy(start());
    s = priceX(s, 2.1);
    const t = s.trades[0];
    expect(t.recovered).toBeDefined();
    expect(exitLegs(t).map((l) => l.state)).toEqual(["executat", "executat", "activ"]);
    s = priceX(s, 0.5);
    const closed = s.trades[0];
    expect(closed.closedAt).toBeDefined();
    expect(exitKind(closed)).toBe("2x");
    expect(edgeReport(s.trades).byExit.map((g) => g.key)).toEqual(["2x"]);
    ok(s);
  });

  it("LIVE fără wallet și provider rămâne blocat în ambele moduri", () => {
    for (const mode of ["ghidat", "pro"] as const) {
      const s = run(start(), { type: "uiMode", mode }, { type: "mode", mode: "live" });
      expect(selectBuy(s).decision.severity).toBe("block");
      const after = buy(s);
      expect(after.trades).toHaveLength(0);
      expect(after.liveTxs).toHaveLength(0);
    }
  });
});

describe("validarea: calitatea ieșirilor și unde se strică media", () => {
  it("clasează ieșirile și găsește grupul care strică media, fără să numere stop loss-ul ca scurgere", () => {
    const trades = [
      ...[1, 2, 3].map((i) => closedTrade(NOW + i, -6, { id: `m${i}`, exitReason: "manual" })),
      ...[4, 5, 6, 7].map((i) => closedTrade(NOW + i, -10, { id: `s${i}`, exitReason: "sl" })),
      closedTrade(NOW + 8, 40, { id: "tp", exitReason: "tp", tpHit: true }),
      closedTrade(NOW + 9, 30, { id: "2x", exitReason: "breakeven", recovered: { at: NOW, price: 2, usd: 25 } }),
    ];
    const r = edgeReport(trades);
    expect(Object.fromEntries(r.byExit.map((g) => [g.key, g.stats.n]))).toEqual({ "2x": 1, tp: 1, sl: 4, manual: 3 });
    expect(r.leak).toMatchObject({ label: "Vândut manual", n: 3, totalUsd: -18 });
  });

  it("fără un grup negativ cu cel puțin 3 cazuri, nu inventează o scurgere", () => {
    expect(edgeReport([closedTrade(NOW, -5, { exitReason: "manual" })]).leak).toBeNull();
  });
});

describe("protecție MEV și compatibilitate", () => {
  it("cererea de swap poartă protecția MEV; o stare veche fără câmpul nou o primește implicit", () => {
    const s = start();
    const req = swapRequest({ id: "x", side: "buy", tokenId: "t", symbol: "T", createdAt: NOW, status: "queued", sizeUsd: 10, proto: { ...closedTrade(NOW, 0), ca: "CA" } }, [], "solana", 100, 0.001, s.live.mevProtect);
    expect(req?.mevProtect).toBe(true);
    const d = JSON.parse(exportDurable(durableOf(s), 0));
    delete d.data.live.mevProtect;
    delete d.data.settings.uiMode;
    const r = parseImport(JSON.stringify(d));
    expect(r.ok && r.data.live).toEqual(DEFAULT_LIVE);
  });
});
