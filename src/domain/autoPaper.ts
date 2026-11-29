// Auto-Paper Lab: paper trading automat, doar în DEMO, pe un registru separat de al utilizatorului.
// Folosește aceeași frână (assessBuy, fără regulile de sesiune care țin de comportamentul omului) și
// același plan de ieșire (2x Auto-Breakeven, TP, SL, timp). Nu cumpără niciodată peste un blocaj sau
// peste un semnal roșu din Trap Check. Pur și determinist: ora vine din afară, id-urile din `makeId`.
// Din cazurile închise propune reguli, cu dovezi; nu modifică nimic singur.

import type { Chain, ExecConfig, MetricRule, Rule, Settings, Token, Trade } from "./types";
import { assessBuy, type BrakeSeverity } from "./brake";
import { evaluateSession, evaluateToken, DEFAULT_EXIT } from "./rules";
import { trapCheck } from "./trap";
import { quoteBuy, applyExitPlan } from "../execution/executor";
import { edgeReport, edgeStats, exitKind, validationCases, type EdgeReport, type EdgeStats } from "./validation";

export const LAB = {
  /** capitalul notional al laboratorului, separat de numerarul DEMO */
  bankrollUsd: 1000,
  sizeUsd: 20,
  maxOpen: 5,
  /** cât de des caută intrări noi */
  scanMs: 20_000,
  /** după o intrare pe un token, nu reintră pe el atâta timp */
  reentryMs: 30 * 60_000,
  /** cazuri închise sub care analizorul nu propune nimic */
  minCases: 20,
  /** o propunere trebuie să atingă cel puțin atâtea cazuri și să păstreze cel puțin atâtea */
  minAffected: 3,
  minKept: 10,
  logMax: 200,
  tradesMax: 500,
} as const;

/** Teza fixă a laboratorului: intră doar pe regulile active, fără opinie. */
export const LAB_THESIS = "Auto-Paper intră doar dacă regulile active și Trap Check permit intrarea";

/** Ce a văzut laboratorul la decizie. N/A rămâne N/A (undefined). */
export interface LabSnap {
  move: "spike" | "normal";
  liqUsd?: number;
  trapRed: number;
  trapNa: number;
  risk?: number;
  severity: BrakeSeverity;
}

export interface LabEvent {
  id: string;
  at: number;
  tokenId: string;
  symbol: string;
  kind: "intrat" | "refuzat" | "închis";
  reason: string;
  snap?: LabSnap;
  pnlUsd?: number;
  /** decizie luată imediat la o alertă J7, nu la scanarea periodică */
  via?: "j7";
}

export interface LabUndo {
  label: string;
  rules: Rule[];
  settings: Settings;
}

export interface LabState {
  on: boolean;
  trades: Trade[];
  log: LabEvent[];
  lastScanAt: number;
  entered: number;
  refused: number;
  /** ultima propunere aplicată, pentru Anulează; lipsă = nimic de anulat */
  undo?: LabUndo;
  /** alertele J7 deja evaluate (id-uri), ca una să nu fie procesată de două ori */
  j7Done?: string[];
}

export { DEFAULT_LAB } from "./labDefaults";

export interface LabContext {
  tokens: Token[];
  rules: Rule[];
  settings: Settings;
  mode: "demo" | "live";
  now: number;
  day: string;
  exec: (chain: Chain) => ExecConfig;
  makeId: (p: string) => string;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const push = (log: LabEvent[], e: LabEvent) => [...log, e].slice(-LAB.logMax);

/** Ce ar face laboratorul cu un token acum: intră sau refuză, cu motivul și instantaneul semnalelor. */
export function labDecide(t: Token, c: Pick<LabContext, "rules" | "settings" | "now" | "day" | "exec">, cashUsd: number): { enter: boolean; reason: string; snap: LabSnap } {
  const rules = c.rules.filter((r) => r.kind !== "session");
  const view = assessBuy({
    token: t, rules, session: evaluateSession([], [], LAB.bankrollUsd, c.day, c.now), bankrollUsd: LAB.bankrollUsd, cashUsd,
    sizeUsd: LAB.sizeUsd, thesisText: LAB_THESIS, exec: c.exec(t.chain), settings: c.settings, mode: "demo", now: c.now,
    consecutiveLosses: 0, entriesInWindow: 0,
  });
  const d = view.decision;
  const trap = trapCheck(t);
  const red = trap.filter((x) => x.level === "red");
  const snap: LabSnap = {
    move: d.move, trapRed: red.length, trapNa: trap.filter((x) => x.level === "na").length, severity: d.severity,
    ...(finite(t.metrics.liquidityUsd) ? { liqUsd: t.metrics.liquidityUsd } : {}),
    ...(view.risk ? { risk: view.risk.score } : {}),
  };
  if (red.length) return { enter: false, reason: `Trap Check: ${red[0].fact}`, snap };
  if (d.severity === "block") return { enter: false, reason: d.facts[0] ?? d.reasons[0] ?? "blocat de frână", snap };
  if (!(t.priceUsd > 0)) return { enter: false, reason: "preț N/A", snap };
  return { enter: true, reason: d.severity === "none" ? "fără frână" : `peste frână: ${d.facts[0] ?? d.severity}`, snap };
}

function labTrade(t: Token, c: LabContext, id: string, snap: LabSnap, reasons: string[]): Trade {
  const exit = (c.rules.find((r) => r.kind === "exit") ?? DEFAULT_EXIT) as typeof DEFAULT_EXIT;
  const exec = c.exec(t.chain);
  const q = quoteBuy(t.priceUsd, LAB.sizeUsd, exec, t.metrics.liquidityUsd);
  return {
    id, day: c.day, tokenId: t.id, symbol: t.symbol, ca: t.ca,
    sizeUsd: q.sizeUsd, feeUsd: q.feeUsd + q.commissionUsd, entryPrice: q.fillPrice, qty: q.qty, remainingQty: q.qty,
    realizedUsd: 0, tpPct: exit.tpPct, slPct: exit.slPct, partialPct: exit.partialPct, maxHoldMin: exit.maxHoldMin,
    tpHit: false, trailPct: exit.trailPct, peakPrice: q.fillPrice, exec,
    openedAt: c.now, thesis: { text: LAB_THESIS, tag: "altceva" }, checksAtEntry: evaluateToken(t, c.rules),
    acceptedWarnings: snap.severity !== "none", mode: "paper", auto2x: true, entryMove: snap.move, brakeReasons: reasons.slice(0, 3),
    source: "auto-paper", labSnap: snap,
  };
}

const EXIT_TEXT: Record<string, string> = { "2x": "2x Auto-Breakeven", tp: "Take profit", sl: "Stop loss", protejat: "stop la intrare / trailing", timp: "timp expirat", manual: "manual" };

/**
 * Un pas al laboratorului: ieșirile pozițiilor deschise la prețurile de acum, apoi (la fiecare scanMs) intrări noi.
 * În LIVE sau oprit nu face nimic: întoarce exact aceeași stare.
 */
export function labStep(lab: LabState, c: LabContext): LabState {
  if (c.mode !== "demo" || !lab.on) return lab;
  const price = new Map(c.tokens.map((t) => [t.id, t.priceUsd]));
  let log = lab.log;
  let changed = false;
  const trades = lab.trades.map((t) => {
    if (t.closedAt !== undefined) return t;
    const p = price.get(t.tokenId);
    if (!(p !== undefined && p > 0)) return t;
    const n = applyExitPlan(t, p, c.now);
    if (n === t) return t;
    changed = true;
    if (n.closedAt !== undefined) log = push(log, { id: c.makeId("L"), at: c.now, tokenId: t.tokenId, symbol: t.symbol, kind: "închis", reason: EXIT_TEXT[exitKind(n)], pnlUsd: n.pnlUsd });
    return n;
  });
  let next: LabState = changed ? { ...lab, trades, log } : lab;
  if (c.now - lab.lastScanAt < LAB.scanMs) return next;

  // scanare: ordinea e după id, ca rezultatul să nu depindă de ordinea din radar
  let open = next.trades.filter((t) => t.closedAt === undefined);
  let cash = LAB.bankrollUsd + next.trades.reduce((s, t) => s + t.realizedUsd - t.sizeUsd, 0);
  let { entered, refused } = next;
  let all = next.trades;
  for (const t of [...c.tokens].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (open.length >= LAB.maxOpen) break;
    if (open.some((x) => x.tokenId === t.id)) continue;
    const last = all.filter((x) => x.tokenId === t.id).reduce((m, x) => Math.max(m, x.openedAt), -Infinity);
    if (c.now - last < LAB.reentryMs) continue;
    const d = labDecide(t, c, cash);
    if (!d.enter) {
      const prev = [...log].reverse().find((e) => e.tokenId === t.id);
      // un refuz se notează o dată, până se schimbă motivul sau tokenul intră între timp
      if (!(prev?.kind === "refuzat" && prev.reason === d.reason)) {
        log = push(log, { id: c.makeId("L"), at: c.now, tokenId: t.id, symbol: t.symbol, kind: "refuzat", reason: d.reason, snap: d.snap });
        refused++;
      }
      continue;
    }
    if (cash < LAB.sizeUsd) break;
    const tr = labTrade(t, c, c.makeId("A"), d.snap, [d.reason]);
    if (!(tr.qty > 0)) continue;
    all = [...all, tr];
    open = [...open, tr];
    cash -= tr.sizeUsd;
    entered++;
    log = push(log, { id: c.makeId("L"), at: c.now, tokenId: t.id, symbol: t.symbol, kind: "intrat", reason: d.reason, snap: d.snap });
  }
  // registrul rămâne mărginit: cele mai vechi cazuri închise ies primele
  const closed = all.filter((t) => t.closedAt !== undefined);
  if (closed.length > LAB.tradesMax) {
    const drop = new Set(closed.slice(0, closed.length - LAB.tradesMax).map((t) => t.id));
    all = all.filter((t) => !drop.has(t.id));
  }
  return { ...next, trades: all, log, entered, refused, lastScanAt: c.now };
}

// ---------- alertele J7: evaluare imediată ----------

export const LAB_J7_DONE_MAX = 300;

export interface LabAlert {
  eventId: string;
  author?: string;
}

/**
 * O alertă J7 nouă pentru un token deja încărcat: laboratorul (doar DEMO, doar ON) decide pe loc, fără să aștepte scanarea.
 * Intră doar dacă trece tot ce trece scanarea (frână fără blocaj, fără Trap roșu, reguli active, plafoane) și, în plus,
 * link-ul X nu e refolosit. Fiecare decizie se notează cu motivul exact; o alertă se evaluează o singură dată.
 */
export function labOnAlert(lab: LabState, t: Token, c: LabContext, a: LabAlert): LabState {
  if (c.mode !== "demo" || !lab.on || lab.j7Done?.includes(a.eventId)) return lab;
  const who = a.author ? `@${a.author}` : "autor N/A";
  const j7Done = [...(lab.j7Done ?? []), a.eventId].slice(-LAB_J7_DONE_MAX);
  const open = lab.trades.filter((x) => x.closedAt === undefined);
  const cash = LAB.bankrollUsd + lab.trades.reduce((s, x) => s + x.realizedUsd - x.sizeUsd, 0);
  const last = lab.trades.filter((x) => x.tokenId === t.id).reduce((m, x) => Math.max(m, x.openedAt), -Infinity);
  const d = labDecide(t, c, cash);
  const reused = t.trap?.xReused;
  const why =
    open.some((x) => x.tokenId === t.id) ? "poziție deja deschisă pe token"
    : typeof reused === "number" && reused > 0 ? `X refolosit (${reused} ${reused === 1 ? "coin vechi" : "coinuri vechi"})`
    // date critice: fără lichiditate știută, o alertă nu se poate evalua (impactul și pragul ar fi ghicite)
    : !(typeof t.metrics.liquidityUsd === "number" && Number.isFinite(t.metrics.liquidityUsd) && t.metrics.liquidityUsd > 0) ? "date critice lipsă: lichiditate N/A"
    : !d.enter ? d.reason
    : c.now - last < LAB.reentryMs ? "reintrare prea devreme pe același token"
    : open.length >= LAB.maxOpen ? `deja ${LAB.maxOpen} poziții deschise`
    : cash < LAB.sizeUsd ? "capitalul laboratorului e epuizat"
    : null;
  const ev = (kind: LabEvent["kind"], reason: string): LabEvent => ({ id: c.makeId("L"), at: c.now, tokenId: t.id, symbol: t.symbol, kind, reason, snap: d.snap, via: "j7" });
  if (why) return { ...lab, j7Done, refused: lab.refused + 1, log: push(lab.log, ev("refuzat", `Respins alertă J7 · ${who} · ${why}`)) };
  const tr = labTrade(t, c, c.makeId("A"), d.snap, [`alertă J7 ${who}`, d.reason]);
  if (!(tr.qty > 0)) return { ...lab, j7Done, refused: lab.refused + 1, log: push(lab.log, ev("refuzat", `Respins alertă J7 · ${who} · preț N/A`)) };
  const rules = d.snap.severity === "none" ? "reguli trecute" : `reguli trecute, ${d.reason}`;
  return { ...lab, j7Done, trades: [...lab.trades, tr], entered: lab.entered + 1, log: push(lab.log, ev("intrat", `Intrare auto pe alertă J7 · ${who} · ${rules}`)) };
}

// ---------- raportul și propunerile ----------

export interface LabReport extends EdgeReport {
  open: number;
  /** refuzuri / decizii; null fără nicio decizie */
  refusalPct: number | null;
}

export function labReport(lab: LabState): LabReport {
  const dec = lab.entered + lab.refused;
  return { ...edgeReport(lab.trades), open: lab.trades.filter((t) => t.closedAt === undefined).length, refusalPct: dec ? (lab.refused / dec) * 100 : null };
}

export type LabPatch =
  | { kind: "settings"; patch: Partial<Settings> }
  | { kind: "rule"; ruleId: string; value: number };

export interface LabProposal {
  id: string;
  title: string;
  /** ce schimbă, în cuvinte simple */
  change: string;
  before: EdgeStats;
  after: EdgeStats;
  /** cazuri care ar fi fost refuzate de regula nouă */
  affected: number;
  patch: LabPatch;
}

export type LabAdvice = { status: "insuficient"; n: number; need: number } | { status: "gata"; n: number; proposals: LabProposal[] };

/** Ipoteze deterministe pe cazurile închise ale laboratorului. Se arată doar cele care cresc media pe caz. */
export function labProposals(lab: LabState, rules: Rule[], settings: Settings): LabAdvice {
  const cases = validationCases(lab.trades).filter((t) => t.labSnap);
  if (cases.length < LAB.minCases) return { status: "insuficient", n: cases.length, need: LAB.minCases };
  const before = edgeStats(cases);
  const out: LabProposal[] = [];
  const consider = (id: string, title: string, change: string, keep: (t: Trade) => boolean, patch: LabPatch) => {
    const kept = cases.filter(keep);
    const affected = cases.length - kept.length;
    if (affected < LAB.minAffected || kept.length < LAB.minKept) return;
    const after = edgeStats(kept);
    if (after.meanUsd === null || before.meanUsd === null || after.meanUsd <= before.meanUsd + 0.01) return;
    out.push({ id, title, change, before, after, affected, patch });
  };

  if (!settings.spikeBlock) {
    consider("spike", "Fără intrări pe spike", `Blochează intrarea când tokenul a crescut ≥ ${settings.spikePct}% în 5 min.`,
      (t) => t.labSnap!.move !== "spike", { kind: "settings", patch: { spikeBlock: true } });
  }

  const liq = rules.find((r): r is MetricRule => r.kind === "metric" && r.metric === "liquidityUsd" && r.op === "min");
  if (liq) {
    const cur = liq.enabled ? liq.value : 0;
    let best: LabProposal | undefined;
    for (const v of [75_000, 100_000, 150_000, 250_000, 500_000]) {
      if (v <= cur) continue;
      const n0 = out.length;
      consider(`liq-${v}`, `Lichiditate minimă ${v / 1000} k$`, `Ridică pragul de lichiditate de la ${cur / 1000} k$ la ${v / 1000} k$.`,
        (t) => finite(t.labSnap!.liqUsd) && t.labSnap!.liqUsd >= v, { kind: "rule", ruleId: liq.id, value: v });
      if (out.length > n0) {
        const p = out.pop()!;
        if (!best || (p.after.meanUsd ?? -Infinity) > (best.after.meanUsd ?? -Infinity)) best = p;
      }
    }
    if (best) out.push(best);
  }

  if (settings.trapNaMax === undefined) {
    const k = 3;
    consider("trap-na", `Cel mult ${k - 1} câmpuri N/A în Trap Check`, `Blochează intrarea când ${k} sau mai multe verificări Trap Check sunt N/A.`,
      (t) => t.labSnap!.trapNa < k, { kind: "settings", patch: { trapNaMax: k } });
  }

  out.sort((a, b) => (b.after.meanUsd! - b.before.meanUsd!) - (a.after.meanUsd! - a.before.meanUsd!));
  return { status: "gata", n: cases.length, proposals: out };
}

/** Cât mai trebuie până la propuneri: cazuri închise ale laboratorului din LAB.minCases. */
export function labProgress(lab: LabState): { n: number; need: number; pct: number; ready: boolean } {
  const n = validationCases(lab.trades).filter((t) => t.labSnap).length;
  return { n, need: LAB.minCases, pct: Math.min(100, (n / LAB.minCases) * 100), ready: n >= LAB.minCases };
}

export type HypothesisState = "evaluată" | "aplicată" | "fără regulă";

/** Ipotezele pe care analizorul le testează și starea fiecăreia față de regulile tale de acum. */
export function labHypotheses(rules: Rule[], settings: Settings): { id: string; label: string; state: HypothesisState }[] {
  const liq = rules.find((r): r is MetricRule => r.kind === "metric" && r.metric === "liquidityUsd" && r.op === "min");
  return [
    { id: "spike", label: "Fără intrări pe spike", state: settings.spikeBlock ? "aplicată" : "evaluată" },
    { id: "liq", label: liq ? `Lichiditate minimă mai mare (acum ${liq.enabled ? liq.value / 1000 : 0} k$)` : "Lichiditate minimă mai mare", state: liq ? "evaluată" : "fără regulă" },
    { id: "trap-na", label: "Blocare la ≥ 3 verificări Trap Check lipsă", state: settings.trapNaMax !== undefined ? "aplicată" : "evaluată" },
  ];
}

/** Aplică o propunere peste reguli și setări; întoarce null dacă ținta nu mai există. */
export function applyPatch(rules: Rule[], settings: Settings, p: LabPatch): { rules: Rule[]; settings: Settings } | null {
  if (p.kind === "settings") return { rules, settings: { ...settings, ...p.patch } };
  if (!rules.some((r) => r.id === p.ruleId && r.kind === "metric")) return null;
  return { rules: rules.map((r) => (r.id === p.ruleId && r.kind === "metric" ? { ...r, value: p.value, enabled: true } : r)), settings };
}
