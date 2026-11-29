// Complet / Companion: comutarea schimbă doar ce se vede. Frâna, J7, laboratorul, registrul și izolarea LIVE rămân aceleași.

import { describe, expect, it } from "vitest";
import { createState, durableOf, reducer, selectBuy, type Action, type State } from "./cockpit";
import { checkInvariants } from "../domain/invariants";
import { COMPANION_HIDDEN_TABS, layoutOf } from "../domain/guide";
import { exportDurable, parseImport } from "../domain/schema";
import { parseJ7Paste } from "../data/j7Bridge";
import { NOW } from "../domain/fixtures";

const THESIS = "lichiditatea crește constant și dev-ul nu vinde";
const run = (s: State, ...as: Action[]) => as.reduce(reducer, s);
const companion = (s: State) => run(s, { type: "settings", patch: { layout: "companion" } });
const complet = (s: State) => run(s, { type: "settings", patch: { layout: "complet" } });

function start(): State {
  const s = createState(NOW);
  const puff = s.tokens.find((t) => t.symbol === "PUFF" && !t.trap?.clone)!;
  return run(s, { type: "settings", patch: { liveTick: false } }, { type: "select", id: puff.id }, { type: "draft", patch: { thesis: THESIS, amount: "0.1" } });
}

describe("Complet / Companion", () => {
  it("Complet e implicit; comutarea dus-întors nu atinge banii, pozițiile, jurnalul, regulile sau laboratorul", () => {
    const s0 = start();
    expect(layoutOf(s0.settings)).toBe("complet");
    const c = companion(s0);
    expect(layoutOf(c.settings)).toBe("companion");
    const back = complet(c);
    for (const k of ["cashUsd", "bankrollUsd", "trades", "orders", "rules", "lab", "j7", "brakeLog"] as const) {
      expect(durableOf(c)[k]).toEqual(durableOf(s0)[k]);
      expect(durableOf(back)[k]).toEqual(durableOf(s0)[k]);
    }
    expect(checkInvariants(durableOf(c))).toEqual([]);
  });

  it("frâna dă exact aceeași decizie în ambele vizualizări (inclusiv blocajul pe o regulă critică)", () => {
    const s0 = start();
    expect(selectBuy(companion(s0)).decision).toEqual(selectBuy(s0).decision);
    const zapz = s0.tokens.find((t) => t.symbol === "ZAPZ")!;
    const z = run(s0, { type: "select", id: zapz.id }, { type: "draft", patch: { thesis: THESIS, amount: "0.1" } });
    expect(selectBuy(companion(z)).decision.severity).toBe("block");
    expect(selectBuy(companion(z)).decision).toEqual(selectBuy(z).decision);
  });

  it("în Companion, BUY prin frână și SELL / 2x direct merg la fel", () => {
    let s = companion(start());
    const t = s.tokens.find((x) => x.id === s.selectedId)!;
    s = reducer(s, { type: "buy", nonce: "c1", tokenId: t.id, snapshotPrice: t.priceUsd });
    if (s.eph.confirm) s = reducer(s, { type: "confirmBuy", id: s.eph.confirm.id });
    expect(s.trades).toHaveLength(1);
    s = run(s, { type: "sell", tradeId: s.trades[0].id, pct: 50 });
    expect(s.trades[0].remainingQty).toBeCloseTo(s.trades[0].qty * 0.5);
    expect(checkInvariants(durableOf(s))).toEqual([]);
  });

  it("J7 și X refolosit merg la fel în Companion", () => {
    const CA1 = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr";
    const CA2 = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
    const s = run(companion(start()), { type: "j7Ingest", events: [parseJ7Paste(`${CA1} https://x.com/puff`, NOW)!, parseJ7Paste(`${CA2} https://x.com/puff`, NOW + 1)!] });
    expect(s.j7.events).toHaveLength(2);
    expect(s.j7.seen["url:https://x.com/puff"]).toEqual([CA1, CA2]);
  });

  it("LIVE rămâne blocat în Companion: fără wallet nu pleacă nimic, laboratorul nu pornește", () => {
    let s = run(companion(start()), { type: "labToggle", on: true }, { type: "mode", mode: "live" });
    expect(selectBuy(s).decision.severity).toBe("block");
    const t = s.tokens.find((x) => x.id === s.selectedId)!;
    s = reducer(s, { type: "buy", nonce: "l1", tokenId: t.id, snapshotPrice: t.priceUsd });
    expect(s.trades).toHaveLength(0);
    expect(s.liveTxs).toHaveLength(0);
    expect(s.lab.on).toBe(false);
  });

  it("vizualizarea se salvează; un export vechi fără ea pornește în Complet", () => {
    const s = companion(start());
    const r = parseImport(exportDurable(durableOf(s), 0));
    expect(r.ok && layoutOf(r.data.settings)).toBe("companion");
    const d = JSON.parse(exportDurable(durableOf(s), 0));
    delete d.data.settings.layout;
    const old = parseImport(JSON.stringify(d));
    expect(old.ok && layoutOf(old.data.settings)).toBe("complet");
  });

  it("Companion lasă terminalului de alături doar tab-urile de piață", () => {
    expect([...COMPANION_HIDDEN_TABS]).toEqual(["tranzactii", "holderi"]);
  });
});
