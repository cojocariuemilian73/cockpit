// Scenariile de stres DEMO pe reducerul pur: deterministe, doar în DEMO, fără să strice registrul.

import { describe, expect, it } from "vitest";
import { createState, dayKey, durableOf, reducer, selectBuy, OUTAGE_MS, type Action, type State } from "./cockpit";
import { checkInvariants } from "../domain/invariants";
import { consecutiveLosses } from "../domain/tilt";
import { evaluateSession as session } from "../domain/rules";
import { edgeReport } from "../domain/validation";
import { guardOutage, setOutage } from "../data/faults";
import { RateLimited } from "../data/http";
import { NOW } from "../domain/fixtures";

const THESIS = "lichiditatea crește constant și dev-ul nu vinde";
const run = (s: State, ...as: Action[]) => as.reduce(reducer, s);
const ok = (s: State) => expect(checkInvariants(durableOf(s))).toEqual([]);
const evaluateSession = (s: State) => session(s.rules, s.trades, s.bankrollUsd, dayKey(s.now), s.now);
const stress = (s: State, scenario: Extract<Action, { type: "stress" }>["scenario"]) => run(s, { type: "stress", scenario });

function start(): State {
  const s = createState(NOW);
  const puff = s.tokens.find((t) => t.symbol === "PUFF")!;
  return run({ ...s, rules: s.rules.map((r) => (r.kind === "session" && r.type !== "minThesisWords" ? { ...r, enabled: false } : r)) },
    { type: "settings", patch: { liveTick: false } }, { type: "select", id: puff.id }, { type: "draft", patch: { thesis: THESIS, amount: "0.1" } });
}
function buy(s: State): State {
  const t = s.tokens.find((x) => x.id === s.selectedId)!;
  return reducer(s, { type: "buy", nonce: `s${s.seq}`, tokenId: t.id, snapshotPrice: t.priceUsd });
}

describe("stres DEMO", () => {
  it("seria de pierderi pornește Anti-Tilt; revenirea resetează seria; validarea nu le numără", () => {
    let s = stress(start(), "lossStreak");
    expect(consecutiveLosses(s.trades)).toBe(s.settings.tiltLosses);
    expect(selectBuy(s).decision.reasons.join(" ")).toMatch(/pierderi la rând/);
    expect(s.trades.every((t) => t.stress)).toBe(true);
    ok(s);
    s = stress(s, "recovery");
    expect(consecutiveLosses(s.trades)).toBe(0);
    expect(edgeReport(s.trades).stats.n).toBe(0);
    ok(s);
  });

  it("cu regulile de sesiune pornite, seria de pierderi pornește cooldown-ul; vânzarea rămâne liberă", () => {
    const base = createState(NOW);
    let s = run(base, { type: "settings", patch: { liveTick: false } }, { type: "draft", patch: { thesis: THESIS, amount: "0.1" } });
    s = buy(s);
    expect(s.trades).toHaveLength(1);
    s = stress(s, "lossStreak");
    expect(evaluateSession(s).state).not.toBe("active");
    expect(selectBuy(s).decision.severity).toBe("block");
    const open = s.trades.find((t) => !t.stress)!;
    s = run(s, { type: "sell", tradeId: open.id, pct: 50 });
    expect(s.trades.find((t) => t.id === open.id)!.remainingQty).toBeLessThan(open.qty);
    ok(s);
  });

  it("pump pe o poziție activă: 2x Auto-Breakeven vinde singur; dump: stopul închide", () => {
    let s = buy(start());
    s = stress(s, "pump");
    const t = s.trades[0];
    expect(t.recovered).toBeDefined();
    ok(s);
    let d = buy(start());
    d = stress(d, "dump");
    expect(d.trades[0]).toMatchObject({ remainingQty: 0, exitReason: "sl" });
    ok(d);
  });

  it("fără poziție, scenariile de preț nu mișcă nimic și spun de ce", () => {
    const s0 = start();
    const s = stress(s0, "pump");
    expect(s.tokens).toBe(s0.tokens);
    expect(s.toasts.at(-1)!.text).toMatch(/deschide întâi o poziție/);
  });

  it("date lipsă: frâna cere confirmare pe N/A, sursele dau 429, restabilirea readuce totul", () => {
    let s = stress(start(), "missingData");
    const d = selectBuy(s).decision;
    expect(d.requiresConfirmation || d.severity === "block").toBe(true);
    expect(d.facts.join(" ")).toMatch(/N\/A/);
    expect(s.eph.outageUntil).toBe(s.now + OUTAGE_MS);
    setOutage(s.eph.outageUntil);
    expect(() => guardOutage(s.now)).toThrow(RateLimited);
    expect(() => guardOutage(s.now + OUTAGE_MS + 1)).not.toThrow();
    const before = start().tokens.find((t) => t.symbol === "PUFF")!;
    s = stress(s, "restoreData");
    expect(s.tokens.find((t) => t.id === before.id)!.metrics).toEqual(before.metrics);
    expect(s.eph.outageUntil).toBe(0);
    setOutage(0);
  });

  it("în LIVE scenariile nu fac nimic; LIVE rămâne blocat fără wallet și provider", () => {
    const live = run(start(), { type: "mode", mode: "live" });
    for (const k of ["lossStreak", "recovery", "pump", "dump", "missingData", "restoreData"] as const) expect(stress(live, k)).toBe(live);
    expect(selectBuy(live).decision.severity).toBe("block");
    const after = buy(live);
    expect(after.trades).toHaveLength(0);
    expect(after.liveTxs).toHaveLength(0);
  });
});

