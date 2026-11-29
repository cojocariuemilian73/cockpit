// Trap Check pe reducer: clona DEMO e frânată la BUY, dar SELL și 2x rămân libere; stresul „Date lipsă” pune N/A.

import { describe, expect, it } from "vitest";
import { createState, durableOf, reducer, selectBuy, type Action, type State } from "./cockpit";
import { checkInvariants } from "../domain/invariants";
import { trapCheck } from "../domain/trap";
import { NOW } from "../domain/fixtures";

const THESIS = "lichiditatea crește constant și dev-ul nu vinde";
const run = (s: State, ...as: Action[]) => as.reduce(reducer, s);
const ok = (s: State) => expect(checkInvariants(durableOf(s))).toEqual([]);

function start(pick: (s: State) => string): State {
  const s = createState(NOW);
  return run({ ...s, rules: s.rules.map((r) => (r.kind === "session" && r.type !== "minThesisWords" ? { ...r, enabled: false } : r)) },
    { type: "settings", patch: { liveTick: false } }, { type: "select", id: pick(s) }, { type: "draft", patch: { thesis: THESIS, amount: "0.1" } });
}
const clone = (s: State) => s.tokens.find((t) => t.trap?.clone)!.id;
const sym = (x: string) => (s: State) => s.tokens.find((t) => t.symbol === x && !t.trap?.clone)!.id;
const sel = (s: State) => s.tokens.find((t) => t.id === s.selectedId)!;
/** cumpără peste frână: previzualizare, apoi confirmare (și reconfirmare la un salt) */
function forceBuy(s: State): State {
  const t = sel(s);
  s = reducer(s, { type: "buy", nonce: `t${s.seq}`, tokenId: t.id, snapshotPrice: t.priceUsd });
  for (let i = 0; i < 2 && s.eph.confirm; i++) s = reducer(s, { type: "confirmBuy", id: s.eph.confirm.id });
  return s;
}
const priceX = (s: State, f: number) => {
  const t = sel(s);
  return reducer({ ...s, tokens: s.tokens.map((x) => (x.id === t.id ? { ...x, priceUsd: t.priceUsd * f, updatedAt: s.now + 1000 } : x)) }, { type: "tick", now: s.now + 1000, dtSec: 1 });
};

describe("Trap Check în DEMO", () => {
  it("clona PUFF: frâna cere confirmare, arată OG-ul și propune „Deschide OG”; OG-ul există în listă", () => {
    const s = start(clone);
    const t = sel(s);
    expect(t.trap?.og?.symbol).toBe("PUFF");
    expect(s.tokens.some((x) => x.ca === t.trap!.og!.ca && !x.trap?.clone)).toBe(true);
    const d = selectBuy(s).decision;
    expect(d.requiresConfirmation || d.severity === "block").toBe(true);
    expect(d.facts.join(" ")).toMatch(/Clonă — există OG PUFF/);
    expect(d.facts.length).toBeLessThanOrEqual(3);
  });

  it("ZAPZ: snipe, bundle și dev mort apar ca roșii; OTTO fără date = numai N/A", () => {
    const z = sel(start(sym("ZAPZ")));
    expect(trapCheck(z).filter((i) => i.level === "red").map((i) => i.key).sort()).toEqual(expect.arrayContaining(["snipe", "bundle"]));
    const o = sel(start(sym("OTTO")));
    expect(trapCheck(o).filter((i) => i.key !== "bundle" && i.key !== "dev").every((i) => i.level === "na")).toBe(true);
    expect(trapCheck(o).some((i) => i.level === "ok" && ["og", "snipe", "devAge", "xReuse"].includes(i.key))).toBe(false);
  });

  it("clona e blocată la BUY de reguli; dar pe o poziție cu Trap Check roșu, SELL 25 / 50 / 100% și 2x merg direct", () => {
    expect(forceBuy(start(clone)).trades).toHaveLength(0); // BUY: lichiditate mică + bundle → blocat
    let s = forceBuy(start(sym("PUFF")));
    expect(s.trades).toHaveLength(1);
    // după intrare, Trap Check devine roșu (clonă + snipe): ieșirile nu au voie să fie frânate
    const bad = s.tokens.find((t) => t.trap?.clone)!.trap;
    s = { ...s, tokens: s.tokens.map((t) => (t.id === s.selectedId ? { ...t, trap: bad } : t)) };
    expect(trapCheck(sel(s)).some((i) => i.level === "red")).toBe(true);
    const id = s.trades[0].id;
    const qty = s.trades[0].qty;
    s = run(s, { type: "sell", tradeId: id, pct: 25 });
    expect(s.trades[0].remainingQty).toBeCloseTo(qty * 0.75);
    expect(s.eph.sellConfirm).toBeNull();
    s = run(s, { type: "sell", tradeId: id, pct: 50 });
    expect(s.trades[0].remainingQty).toBeCloseTo(qty * 0.375);
    s = priceX(s, 2.1);
    expect(s.trades[0].recovered).toBeDefined(); // 2x Auto-Breakeven a rulat
    s = run(s, { type: "sell", tradeId: id, pct: 100 });
    expect(s.trades[0].closedAt).toBeDefined();
    ok(s);
  });

  it("stres „Date lipsă / 429”: Trap Check devine N/A; „Restabilește” îl readuce exact", () => {
    const s0 = start(sym("ZAPZ"));
    const before = sel(s0).trap;
    expect(before).toBeDefined();
    let s = run(s0, { type: "stress", scenario: "missingData" });
    expect(sel(s).trap).toBeUndefined();
    expect(trapCheck(sel(s)).every((i) => i.level === "na")).toBe(true);
    expect(selectBuy(s).decision.requiresConfirmation || selectBuy(s).decision.severity === "block").toBe(true);
    s = run(s, { type: "stress", scenario: "restoreData" });
    expect(sel(s).trap).toEqual(before);
    ok(s);
  });
});
