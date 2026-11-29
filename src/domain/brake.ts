// Frâna asimetrică. O singură funcție pură evaluează cumpărarea și întoarce BrakeDecision; UI-ul doar o afișează,
// reducerul o reevaluează la execuție. Vânzarea nu trece pe aici: ieșirea nu se blochează niciodată.

import type { Check, ExecConfig, Mode, Rule, SessionView, Settings, Token } from "./types";
import { countWords, evaluateToken, fmtDuration, fmtUsd, sizeCeilingUsd } from "./rules";
import { HIGH_RISK_SCORE, riskScore, type RiskView } from "./risk";
import { quoteBuy, type Quote } from "../execution/executor";
import { NA, UNAVAILABLE } from "./labels";
import { liveBuyIssues, type LiveContext } from "./live";
import { trapCheck, type TrapItem, type TrapKey } from "./trap";
import type { Metric } from "./types";

/** Metricile pe care Trap Check le formulează el: regula rămâne, faptul vine din Trap Check, o singură dată. */
const TRAP_OWNED: Partial<Record<Metric, TrapKey>> = { bundlePct: "bundle", devDead: "dev" };

export type BrakeSeverity = "none" | "caution" | "high" | "block";
export type BrakeAction = "proceed" | "confirm" | "reduce" | "wait";

/** O singură linie de rezolvare: ce poate face utilizatorul ca să meargă mai departe. */
export interface BrakeFix {
  kind: "demo" | "reduce" | "thesis" | "amount" | "token" | "wait" | "confirm" | "connect" | "slippage" | "og";
  text: string;
}

export interface BrakeDecision {
  triggered: boolean;
  severity: BrakeSeverity;
  /** toate faptele observabile, cele mai grave primele (pentru blocul de detalii) */
  reasons: string[];
  /** cel mult 3 fapte cheie, scurte și verificabile (pentru panoul de execuție) */
  facts: string[];
  /** rezolvarea pentru cel mai grav fapt; null când nimic nu oprește */
  fix: BrakeFix | null;
  recommendedAction: BrakeAction;
  requiresConfirmation: boolean;
  /** prețul la care s-a luat decizia; reconfirmarea se compară cu el */
  snapshotPrice: number;
  /** prețul s-a mișcat peste prag față de previzualizare */
  requote: boolean;
  move: "spike" | "normal";
}

export interface BuyView {
  decision: BrakeDecision;
  checks: Check[];
  risk: RiskView | null;
  quote: Quote;
  /** cea mai mare mărime permisă acum, în $ */
  capUsd: number;
}

export interface BuyInput {
  token: Token | null;
  rules: Rule[];
  session: SessionView;
  bankrollUsd: number;
  cashUsd: number;
  sizeUsd: number;
  thesisText: string;
  exec: ExecConfig;
  settings: Settings;
  mode: Mode;
  now: number;
  consecutiveLosses: number;
  /** câte intrări au fost în fereastra Burst Cadence */
  entriesInWindow: number;
  /** prețul văzut la previzualizare, dacă e o execuție */
  snapshotPrice?: number;
  /** doar în LIVE: wallet, provider, plafoane; lipsă = LIVE neconfigurat */
  live?: LiveContext;
}

const RANK: Record<BrakeSeverity, number> = { none: 0, caution: 1, high: 2, block: 3 };
const IMPACT_HIGH_PCT = 3;
const IMPACT_CAUTION_PCT = 1;

export const MAX_FACTS = 3;

interface Found { level: Exclude<BrakeSeverity, "none">; text: string; fact: string; fix: BrakeFix; wait: boolean }

const num = (v: number) => v.toLocaleString("ro-RO", { maximumFractionDigits: 1 });
const pct = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toLocaleString("ro-RO", { maximumFractionDigits: 1 })}%`;

export function assessBuy(i: BuyInput): BuyView {
  const found: Found[] = [];
  const add = (level: Found["level"], text: string, fact: string, fix: BrakeFix, wait = false) => found.push({ level, text, fact, fix, wait });
  const t = i.token;
  const checks = t ? evaluateToken(t, i.rules) : [];
  const risk = t ? riskScore(t, checks) : null;
  const quote = quoteBuy(t?.priceUsd ?? 0, i.sizeUsd, i.exec, t?.metrics.liquidityUsd);
  const isLive = i.mode === "live";
  // în DEMO plătești din numerarul simulat; în LIVE din wallet, cel mult cât plafonul LIVE
  const balance = isLive ? i.live?.walletUsd ?? 0 : i.cashUsd;
  const capUsd = Math.max(0, Math.min(sizeCeilingUsd(i.session, i.bankrollUsd), balance, isLive ? i.live?.cfg.maxBuyUsd ?? 0 : Infinity));
  const m5 = t?.change5mPct ?? 0;
  const move = m5 >= i.settings.spikePct ? "spike" : "normal";
  const reduce: BrakeFix = { kind: "reduce", text: `Redu mărimea la cel mult ${fmtUsd(capUsd)}.` };
  const confirm = (why: string): BrakeFix => ({ kind: "confirm", text: `Confirmă riscul: ${why}.` });
  const otherToken: BrakeFix = { kind: "token", text: "Alege alt token: o regulă critică e încălcată." };
  const trap: TrapItem[] = t ? trapCheck(t) : [];
  const trapOf = (c: Check): TrapItem | undefined => {
    const r = i.rules.find((x) => x.id === c.ruleId);
    const k = r?.kind === "metric" ? TRAP_OWNED[r.metric] : undefined;
    return k ? trap.find((x) => x.key === k) : undefined;
  };
  const shown = new Set<string>();
  let requote = false;

  // ---- blocaje: butonul nu poate executa
  if (!t) add("block", "Niciun token ales.", "Niciun token", { kind: "token", text: "Alege un token din radar sau caută-l cu /." });
  else if (!(t.priceUsd > 0)) add("block", "Prețul lipsește: nu există cotație.", `Preț ${NA}`, { kind: "token", text: "Alege alt token: lipsește cotația." });
  if (isLive) for (const x of liveBuyIssues(i.live, i.sizeUsd, i.exec.slippageBps)) add("block", x.text, x.fact, x.fix);
  if (!(i.sizeUsd > 0)) add("block", "Alege o sumă.", "Sumă 0", { kind: "amount", text: "Alege o sumă (tastele 1–4)." });
  else if (!isLive && i.sizeUsd > i.cashUsd + 1e-9) add("block", `Balanța DEMO are ${fmtUsd(i.cashUsd)}; ordinul cere ${fmtUsd(i.sizeUsd)}.`, `Balanță ${fmtUsd(i.cashUsd)} < ${fmtUsd(i.sizeUsd)}`, reduce);
  const s = i.session;
  if (s.state === "cooldown" && s.cooldownUntil) {
    const left = fmtDuration(s.cooldownUntil - i.now);
    add("block", `Cooldown încă ${left} după ${s.reason}.`, `Cooldown ${left}`, { kind: "wait", text: `Așteaptă ${left}: cooldown după ${s.reason}.` }, true);
  }
  if (s.state === "limit") add("block", `Sesiune închisă: ${s.reason}.`, "Sesiune închisă", { kind: "wait", text: "Sesiunea de azi s-a închis: reia mâine." }, true);
  const sessionCap = sizeCeilingUsd(s, i.bankrollUsd);
  if (i.sizeUsd > sessionCap + 0.005 && i.sizeUsd <= balance + 1e-9) add("block", `Mărimea depășește plafonul de acum (${fmtUsd(sessionCap)}).`, `Peste plafon ${fmtUsd(sessionCap)}`, reduce);
  const missing = s.minThesisWords - countWords(i.thesisText);
  if (missing > 0) add("block", `Scrie de ce intri: încă ${missing} ${missing === 1 ? "cuvânt" : "cuvinte"}.`, `Teză: lipsesc ${missing} cuv.`, { kind: "thesis", text: `Scrie teza: încă ${missing} ${missing === 1 ? "cuvânt" : "cuvinte"}.` });
  for (const c of checks) {
    if (c.status !== "fail") continue;
    const tr = trapOf(c);
    const fact = tr && tr.level !== "na" ? tr.fact : `${c.label}: ${c.actual}`;
    shown.add(fact);
    add("block", `${c.label} — are ${c.actual}.`, fact, otherToken);
  }
  if (quote.impactPct !== null && quote.impactPct > i.exec.slippageBps / 100) {
    const slip = (i.exec.slippageBps / 100).toLocaleString("ro-RO");
    add("block", `Impactul estimat ${pct(quote.impactPct)} depășește alunecarea maximă ${slip}%: tranzacția reală ar eșua.`, `Impact ${num(quote.impactPct)}% > alunecare ${slip}%`, { kind: "reduce", text: "Redu mărimea: impactul depășește alunecarea." });
  }

  // ---- frâna propriu-zisă: cer confirmare explicită
  const unavailable = checks.filter((c) => c.status === "unknown" && !trapOf(c)).map((c) => c.label.split(/ [≥≤]/)[0]);
  // Trap Check: roșu = confirmare cu recomandarea „așteaptă”; avertisment = confirmare; N/A = la datele indisponibile
  const og = t?.trap?.og;
  const trapNa = trap.filter((x) => x.level === "na").length;
  if (t && i.settings.trapNaMax !== undefined && trapNa >= i.settings.trapNaMax)
    add("block", `Trap Check: ${trapNa} din 6 verificări sunt N/A (regula ta: cel mult ${i.settings.trapNaMax - 1}).`, `Trap N/A: ${trapNa}/6`, { kind: "token", text: "Alege un token cu date: prea multe verificări lipsesc." });
  for (const x of trap) {
    if (x.level === "na") { unavailable.push(x.label); continue; }
    if (x.level === "ok" || shown.has(x.fact)) continue;
    if (x.level === "red") {
      const fix: BrakeFix = x.key === "og"
        ? { kind: "og", text: og ? `Deschide OG-ul ${og.symbol}: clona e de obicei capcana.` : "Caută OG-ul: clona e de obicei capcana." }
        : { kind: "token", text: "Alege alt token: lansarea arată ca o capcană." };
      add("high", `Trap Check: ${x.fact}.`, x.fact, fix, true);
    } else add("caution", `Trap Check: ${x.fact}.`, x.fact, confirm(x.fact.toLowerCase()));
  }
  if (t) {
    if (move === "spike" && i.settings.spikeBlock) add("block", `${pct(m5)} în 5 min: regula ta nu intră pe spike.`, `Spike ${pct(m5)} / 5m`, { kind: "wait", text: "Așteaptă consolidarea: intrarea pe spike e blocată." });
    else if (move === "spike") add("high", `${pct(m5)} în 5 min (pragul de spike e ${i.settings.spikePct}%). De obicei aici intră ultimii.`, `Spike ${pct(m5)} / 5m`, { kind: "wait", text: "Așteaptă consolidarea sau confirmă riscul." }, true);
    if (risk && risk.score >= HIGH_RISK_SCORE) add("high", `Scor de risc ${risk.score}/10: ${risk.reasons.slice(0, 2).join(", ")}.`, `Risc ${risk.score}/10`, confirm(`risc ${risk.score}/10`));
    if (quote.impactPct !== null && quote.impactPct >= IMPACT_HIGH_PCT) add("high", `Ordinul mută prețul cu ~${num(quote.impactPct)}% față de lichiditate.`, `Impact ${num(quote.impactPct)}%`, { kind: "reduce", text: "Redu mărimea: impactul pe lichiditate e mare." });
    else if (quote.impactPct !== null && quote.impactPct >= IMPACT_CAUTION_PCT) add("caution", `Impact ~${num(quote.impactPct)}% față de lichiditate.`, `Impact ${num(quote.impactPct)}%`, confirm(`impact ${num(quote.impactPct)}%`));
    if (quote.impactPct === null && !unavailable.includes("Lichiditate")) unavailable.unshift("Lichiditate");
    const ageSec = Math.max(0, (i.now - t.updatedAt) / 1000);
    if (ageSec > i.settings.staleSec) add("caution", `Datele au ${Math.round(ageSec)} s (prag ${i.settings.staleSec} s).`, `Date de ${Math.round(ageSec)} s`, confirm("prețul nu e proaspăt"));
    if (i.snapshotPrice !== undefined && i.snapshotPrice > 0) {
      const moved = (t.priceUsd / i.snapshotPrice - 1) * 100;
      if (Math.abs(moved) >= i.settings.requotePct) {
        requote = true;
        add("high", `Prețul s-a mișcat ${pct(moved)} de la previzualizare.`, `Preț ${pct(moved)} de la previzualizare`, { kind: "confirm", text: "Reconfirmă la prețul nou." }, true);
      }
    }
  }
  if (i.consecutiveLosses >= i.settings.tiltLosses) add("high", `${i.consecutiveLosses} pierderi la rând.`, `${i.consecutiveLosses} pierderi la rând`, { kind: "reduce", text: "Redu miza la minim sau fă o pauză." });
  if (i.entriesInWindow >= i.settings.burstMax) add("high", `${i.entriesInWindow} intrări în ultimele ${i.settings.burstWindowMin} min.`, `${i.entriesInWindow} intrări / ${i.settings.burstWindowMin} min`, { kind: "wait", text: "Fă o pauză: ritmul intrărilor e prea rapid." }, true);
  for (const c of checks) if (c.status === "warn" && !trapOf(c)) add("caution", `${c.label} — are ${c.actual}.`, `${c.label}: ${c.actual}`, confirm(c.label.toLowerCase()));
  // datele lipsă nu sunt nici trecute, nici „în atenție”: un singur fapt, separat; tot cer confirmare
  if (t && unavailable.length) add("caution", `${UNAVAILABLE}: ${unavailable.join(", ")}.`, `${NA}: ${unavailable.length === 1 ? unavailable[0] : `${unavailable.length} date`}`, confirm("date indisponibile"));

  found.sort((a, b) => RANK[b.level] - RANK[a.level]);
  const severity = (found[0]?.level ?? "none") as BrakeSeverity;
  const recommendedAction: BrakeAction =
    severity === "block" || (severity === "high" && found.some((f) => f.level === "high" && f.wait)) ? "wait"
      : severity === "high" ? "reduce"
        : severity === "caution" ? "confirm" : "proceed";

  return {
    decision: {
      triggered: severity !== "none",
      severity,
      reasons: found.map((f) => f.text),
      facts: found.slice(0, MAX_FACTS).map((f) => f.fact),
      fix: found[0]?.fix ?? null,
      recommendedAction,
      requiresConfirmation: severity === "caution" || severity === "high",
      snapshotPrice: t?.priceUsd ?? 0,
      requote,
      move,
    },
    checks, risk, quote, capUsd,
  };
}

/** Sell 100% pe o poziție mare cere o confirmare vizibilă; orice altă vânzare trece direct. */
export function needsSellConfirm(pct: number, valueUsd: number, bankrollUsd: number, bigPositionPct: number): boolean {
  return pct >= 100 && bankrollUsd > 0 && valueUsd >= (bankrollUsd * bigPositionPct) / 100;
}
