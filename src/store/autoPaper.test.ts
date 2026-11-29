// Auto-Paper Lab pe reducer: registru separat, aceeași frână, ieșiri automate, propuneri cu Aplică / Anulează, nimic în LIVE.

import { describe, expect, it } from "vitest";
import { createState, durableOf, reducer, selectBuy, type Action, type State } from "./cockpit";
import { checkInvariants } from "../domain/invariants";
import { edgeReport } from "../domain/validation";
import { LAB, DEFAULT_LAB, labDecide, labProposals, labReport, labStep, type LabState } from "../domain/autoPaper";
import { trapCheck } from "../domain/trap";
import { NOW, closedTrade } from "../domain/fixtures";
import { parseImport, exportDurable } from "../domain/schema";
import type { Trade } from "../domain/types";

const run = (s: State, ...as: Action[]) => as.reduce(reducer, s);
const ok = (s: State) => expect(checkInvariants(durableOf(s))).toEqual([]);
const ticks = (s: State, n: number, dt = 5) => {
  for (let i = 0; i < n; i++) s = reducer(s, { type: "tick", now: s.now + dt * 1000, dtSec: dt });
  return s;
};
const labOn = () => run(createState(NOW), { type: "labToggle", on: true });

describe("Auto-Paper: izolare de Validarea ta", () => {
  it("intră și iese singur pe registrul lui; numerarul, trade-urile și cele 50 de cazuri ale tale nu se ating", () => {
    const s0 = labOn();
    const s = ticks(s0, 1500);
    expect(s.lab.trades.length).toBeGreaterThan(0);
    expect(s.lab.trades.every((t) => t.source === "auto-paper" && t.labSnap)).toBe(true);
    expect(s.trades).toHaveLength(0);
    expect(s.cashUsd).toBe(s0.cashUsd);
    expect(edgeReport(s.trades).stats.n).toBe(0);
    expect(labReport(s.lab).stats.n + labReport(s.lab).open).toBe(s.lab.trades.length);
    expect(JSON.stringify(s.lab)).not.toMatch(/NaN|Infinity/);
    ok(s);
  });

  it("e determinist: aceleași acțiuni dau același laborator", () => {
    expect(ticks(labOn(), 400).lab).toEqual(ticks(labOn(), 400).lab);
  });

  it("oprit implicit: fără comutator nu face nimic", () => {
    const s = ticks(createState(NOW), 200);
    expect(s.lab).toEqual(DEFAULT_LAB);
  });

  it("laboratorul se salvează și se reimportă; un export vechi fără el primește valoarea implicită", () => {
    const s = ticks(labOn(), 300);
    const r = parseImport(exportDurable(durableOf(s), 0));
    expect(r.ok && r.data.lab).toEqual(s.lab);
    const d = JSON.parse(exportDurable(durableOf(s), 0));
    delete d.data.lab;
    const old = parseImport(JSON.stringify(d));
    expect(old.ok && old.data.lab).toEqual(DEFAULT_LAB);
  });
});

describe("Auto-Paper: respectă frâna, Trap Check și planul de ieșire", () => {
  it("nu intră niciodată pe blocaj sau pe Trap roșu; clona și ZAPZ sunt refuzate cu motiv", () => {
    const s = ticks(labOn(), 1500);
    for (const e of s.lab.log.filter((x) => x.kind === "intrat")) {
      expect(e.snap!.trapRed).toBe(0);
      expect(e.snap!.severity).not.toBe("block");
    }
    const clone = s.tokens.find((t) => t.trap?.clone)!;
    const zapz = s.tokens.find((t) => t.symbol === "ZAPZ")!;
    expect(s.lab.trades.some((t) => t.tokenId === clone.id || t.tokenId === zapz.id)).toBe(false);
    const ctx = { rules: s.rules, settings: s.settings, now: s.now, day: "2026-11-27", exec: () => ({ platformFeeBps: 0, slippageBps: 100, priorityFeeUsd: 0.1 }) };
    const d = labDecide(clone, ctx, LAB.bankrollUsd);
    expect(d.enter).toBe(false);
    expect(trapCheck(clone).some((x) => x.level === "red")).toBe(true);
    expect(s.lab.log.some((e) => e.tokenId === clone.id && e.kind === "refuzat")).toBe(true);
  });

  it("2x Auto-Breakeven și stopul închid pozițiile laboratorului", () => {
    let s = ticks(run(labOn(), { type: "settings", patch: { liveTick: false } }), 1);
    const t = s.lab.trades[0];
    expect(t).toBeDefined();
    const setPrice = (st: State, f: number) => ({ ...st, tokens: st.tokens.map((x) => (x.id === t.tokenId ? { ...x, priceUsd: t.entryPrice * f, updatedAt: st.now } : x)) });
    s = ticks(setPrice(s, 2.05), 1);
    const after2x = s.lab.trades.find((x) => x.id === t.id)!;
    expect(after2x.recovered).toBeDefined();
    s = ticks(setPrice(s, 0.5), 1);
    const closed = s.lab.trades.find((x) => x.id === t.id)!;
    expect(closed.closedAt).toBeDefined();
    expect(s.lab.log.some((e) => e.kind === "închis" && e.tokenId === t.tokenId)).toBe(true);
    expect(s.trades).toHaveLength(0);
    ok(s);
  });

  it("nu depășește pozițiile deschise maxime și nu reintră imediat pe același token", () => {
    const s = ticks(labOn(), 1500);
    const byTime = new Map<string, number[]>();
    for (const t of s.lab.trades) byTime.set(t.tokenId, [...(byTime.get(t.tokenId) ?? []), t.openedAt]);
    for (const xs of byTime.values()) for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(LAB.reentryMs);
    expect(s.lab.trades.filter((t) => t.closedAt === undefined).length).toBeLessThanOrEqual(LAB.maxOpen);
  });
});

// ---------- propuneri ----------

const labCase = (i: number, pnl: number, snap: Partial<NonNullable<Trade["labSnap"]>>): Trade =>
  closedTrade(NOW + i, pnl, { id: `L${i}`, source: "auto-paper", entryMove: snap.move ?? "normal", labSnap: { move: "normal", trapRed: 0, trapNa: 0, severity: "none", liqUsd: 60_000, ...snap } });
const withCases = (s: State, trades: Trade[]): State => ({ ...s, lab: { ...s.lab, trades } as LabState });

describe("Auto-Paper: propuneri de reguli (cu acordul tău)", () => {
  it("sub prag: Eșantion insuficient, nicio propunere, Aplică nu schimbă nimic", () => {
    const s = withCases(createState(NOW), Array.from({ length: LAB.minCases - 1 }, (_, i) => labCase(i, i % 2 ? 5 : -5, {})));
    const adv = labProposals(s.lab, s.rules, s.settings);
    expect(adv).toMatchObject({ status: "insuficient", n: LAB.minCases - 1, need: LAB.minCases });
    const after = run(s, { type: "labApply", id: "spike" });
    expect(after.rules).toBe(s.rules);
    expect(after.settings).toBe(s.settings);
  });

  it("spike-ul pierde: propunerea arată media înainte/după; Aplică blochează spike-ul, Anulează îl readuce", () => {
    const cases = [
      ...Array.from({ length: 16 }, (_, i) => labCase(i, 4, {})),
      ...Array.from({ length: 6 }, (_, i) => labCase(100 + i, -12, { move: "spike" })),
    ];
    let s = withCases(createState(NOW), cases);
    const adv = labProposals(s.lab, s.rules, s.settings);
    expect(adv.status).toBe("gata");
    const p = adv.status === "gata" ? adv.proposals.find((x) => x.id === "spike")! : undefined;
    expect(p).toBeDefined();
    expect(p!.affected).toBe(6);
    expect(p!.before.meanUsd!).toBeLessThan(p!.after.meanUsd!);
    expect(p!.after.meanUsd).toBeCloseTo(4);

    s = run(s, { type: "labApply", id: "spike" });
    expect(s.settings.spikeBlock).toBe(true);
    expect(s.lab.undo?.label).toMatch(/spike/);
    // frâna ta folosește regula nouă: un spike e blocat, nu doar confirmat
    const t = s.tokens.find((x) => x.symbol === "PUFF")!;
    const spiky = { ...s, selectedId: t.id, tokens: s.tokens.map((x) => (x.id === t.id ? { ...x, change5mPct: 120 } : x)), draft: { ...s.draft, thesis: "lichiditatea crește constant și dev-ul nu vinde", amount: "0.1" } };
    expect(selectBuy(spiky).decision.severity).toBe("block");
    // o propunere aplicată dispare din listă
    const again = labProposals(s.lab, s.rules, s.settings);
    expect(again.status === "gata" && again.proposals.some((x) => x.id === "spike")).toBe(false);

    s = run(s, { type: "labUndo" });
    expect(s.settings.spikeBlock).toBeUndefined();
    expect(s.lab.undo).toBeUndefined();
    ok(s);
  });

  it("lichiditate și N/A: propune pragul cel mai bun și regula pe date lipsă; pe date care nu ajută, nu propune nimic", () => {
    const cases = [
      ...Array.from({ length: 14 }, (_, i) => labCase(i, 6, { liqUsd: 200_000 })),
      ...Array.from({ length: 6 }, (_, i) => labCase(100 + i, -9, { liqUsd: 60_000, trapNa: 4 })),
    ];
    let s = withCases(createState(NOW), cases);
    const adv = labProposals(s.lab, s.rules, s.settings);
    const ids = adv.status === "gata" ? adv.proposals.map((x) => x.id) : [];
    expect(ids).toContain("trap-na");
    expect(ids.filter((x) => x.startsWith("liq-"))).toHaveLength(1);
    const liqId = ids.find((x) => x.startsWith("liq-"))!;
    s = run(s, { type: "labApply", id: liqId });
    expect(s.rules.find((r) => r.id === "m-liq")).toMatchObject({ value: Number(liqId.slice(4)) });
    s = run(s, { type: "labUndo" });
    expect(s.rules).toEqual(createState(NOW).rules);

    const flat = withCases(createState(NOW), Array.from({ length: 25 }, (_, i) => labCase(i, 3, {})));
    const none = labProposals(flat.lab, flat.rules, flat.settings);
    expect(none).toMatchObject({ status: "gata", proposals: [] });
  });
});

describe("Auto-Paper în LIVE: blocat complet", () => {
  it("trecerea în LIVE îl oprește; nu poate porni, nu mișcă nimic, nu trimite niciun ordin", () => {
    let s = ticks(labOn(), 100);
    const frozen = s.lab.trades;
    s = run(s, { type: "mode", mode: "live" });
    expect(s.lab.on).toBe(false);
    s = run(s, { type: "labToggle", on: true });
    expect(s.lab.on).toBe(false);
    s = ticks(s, 300);
    expect(s.lab.trades).toEqual(frozen);
    expect(s.liveTxs).toHaveLength(0);
    expect(s.trades).toHaveLength(0);
    // chiar forțat pornit, pasul pur refuză în LIVE
    const forced: LabState = { ...s.lab, on: true };
    expect(labStep(forced, { tokens: s.tokens, rules: s.rules, settings: s.settings, mode: "live", now: s.now + 1e6, day: "x", exec: () => ({ platformFeeBps: 0, slippageBps: 100, priorityFeeUsd: 0 }), makeId: (p) => p })).toBe(forced);
    expect(run(s, { type: "labApply", id: "spike" })).toBe(s);
  });
});

// ---------- progres, ipoteze și zero poluare ----------

import { DROP_TOP, EDGE_MIN_CASES } from "../domain/validation";
import { labHypotheses, labProgress } from "../domain/autoPaper";

const THESIS = "lichiditatea crește constant și dev-ul nu vinde";
/** o sesiune cu un trade manual al tău; laboratorul pornit sau nu, aceleași acțiuni */
function session(withLab: boolean): State {
  let s = createState(NOW);
  s = { ...s, rules: s.rules.map((r) => (r.kind === "session" && r.type !== "minThesisWords" ? { ...r, enabled: false } : r)) };
  if (withLab) s = run(s, { type: "labToggle", on: true });
  const puff = s.tokens.find((t) => t.symbol === "PUFF" && !t.trap?.clone)!;
  s = run(s, { type: "select", id: puff.id }, { type: "draft", patch: { thesis: THESIS, amount: "0.1" } });
  s = reducer(s, { type: "buy", nonce: "u1", tokenId: puff.id, snapshotPrice: puff.priceUsd });
  if (s.eph.confirm) s = reducer(s, { type: "confirmBuy", id: s.eph.confirm.id });
  return ticks(s, 1200);
}

describe("Auto-Paper: progres spre propuneri și ipotezele evaluate", () => {
  it("numără cazurile închise din 20 și spune când se deblochează propunerile", () => {
    const s7 = withCases(createState(NOW), Array.from({ length: 7 }, (_, i) => labCase(i, 1, {})));
    expect(labProgress(s7.lab)).toMatchObject({ n: 7, need: LAB.minCases, ready: false });
    expect(labProgress(s7.lab).pct).toBeCloseTo(35);
    // o poziție deschisă nu e caz închis
    const open = { ...labCase(99, 0, {}), closedAt: undefined, pnlUsd: undefined, remainingQty: 1 };
    expect(labProgress({ ...s7.lab, trades: [...s7.lab.trades, open] }).n).toBe(7);
    const s20 = withCases(createState(NOW), Array.from({ length: 20 }, (_, i) => labCase(i, 1, {})));
    expect(labProgress(s20.lab)).toMatchObject({ n: 20, ready: true, pct: 100 });
  });

  it("arată cele trei ipoteze; după Aplică, ipoteza apare „aplicată”, după Anulează din nou „evaluată”", () => {
    const base = createState(NOW);
    expect(labHypotheses(base.rules, base.settings).map((h) => [h.id, h.state])).toEqual([["spike", "evaluată"], ["liq", "evaluată"], ["trap-na", "evaluată"]]);
    const cases = [...Array.from({ length: 16 }, (_, i) => labCase(i, 4, {})), ...Array.from({ length: 6 }, (_, i) => labCase(100 + i, -12, { move: "spike" }))];
    let s = run(withCases(base, cases), { type: "labApply", id: "spike" });
    expect(labHypotheses(s.rules, s.settings).find((h) => h.id === "spike")!.state).toBe("aplicată");
    s = run(s, { type: "labUndo" });
    expect(labHypotheses(s.rules, s.settings).find((h) => h.id === "spike")!.state).toBe("evaluată");
  });
});

describe("Auto-Paper: zero poluare a validării tale", () => {
  it("cu laboratorul pornit, registrul tău, numerarul și Validarea sunt identice cu o sesiune fără laborator", () => {
    const withLab = session(true);
    const noLab = session(false);
    expect(withLab.lab.trades.length).toBeGreaterThan(0);
    // id-urile depind de contorul de acțiuni (comutatorul e o acțiune în plus); conținutul trebuie să fie identic
    const noId = (ts: Trade[]) => ts.map(({ id: _id, ...t }) => t);
    expect(noId(withLab.trades)).toEqual(noId(noLab.trades));
    expect(withLab.trades).toHaveLength(1);
    expect(withLab.cashUsd).toBe(noLab.cashUsd);
    expect(withLab.trades.some((t) => t.source === "auto-paper")).toBe(false);
    expect(edgeReport(withLab.trades).stats).toEqual(edgeReport(noLab.trades).stats);
    ok(withLab);
  });

  it("regula celor 50 de cazuri fără top 3 nu se schimbă; Aplică / Anulează nu ating registrul tău", () => {
    expect(EDGE_MIN_CASES).toBe(50);
    expect(DROP_TOP).toBe(3);
    const s0 = session(true);
    const cases = [...Array.from({ length: 16 }, (_, i) => labCase(i, 4, {})), ...Array.from({ length: 6 }, (_, i) => labCase(100 + i, -12, { move: "spike" }))];
    const s1 = run({ ...s0, lab: { ...s0.lab, trades: [...s0.lab.trades, ...cases] } }, { type: "labApply", id: "spike" });
    expect(s1.settings.spikeBlock).toBe(true);
    const s2 = run(s1, { type: "labUndo" });
    for (const s of [s1, s2]) {
      expect(s.trades).toBe(s0.trades);
      expect(s.cashUsd).toBe(s0.cashUsd);
      expect(edgeReport(s.trades).left).toBe(EDGE_MIN_CASES - edgeReport(s0.trades).stats.n);
    }
  });

  it("oprit la trecerea în LIVE și rămâne oprit la revenirea în DEMO; nimic nu pleacă spre provider", () => {
    let s = run(labOn(), { type: "mode", mode: "live" });
    expect(s.lab.on).toBe(false);
    s = run(ticks(s, 50), { type: "mode", mode: "demo" });
    expect(s.lab.on).toBe(false);
    const before = s.lab;
    expect(ticks(s, 50).lab).toBe(before);
    expect(s.liveTxs).toHaveLength(0);
  });
});
