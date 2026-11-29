// Starea aplicației: un reducer pur + un hook subțire care leagă marginile (ceas, rețea, localStorage).
// Reducerul nu citește Date.now, Math.random sau localStorage: ora vine în acțiuni, aleatorul din `seed`,
// id-urile din `seq`. Aceeași secvență de acțiuni dă mereu aceeași stare, deci se poate testa.

import { useEffect, useReducer, useRef } from "react";
import type { BrakeEvent, Chain, Durable, ExitReason, LimitOrder, LiveConfig, LiveTx, Mode, Preset, Rule, Settings, Settlement, ThesisTag, Token, Trade, WalletInfo } from "../domain/types";
import { DEFAULT_RULES, DEFAULT_SETTINGS, DEMO_SOL, PRESETS } from "../domain/defaults";
import { evaluateSession, evaluateToken, fmtUsd, fmtPct, DEFAULT_EXIT } from "../domain/rules";
import { assessBuy, needsSellConfirm, type BrakeAction, type BrakeSeverity, type BuyInput, type BuyView } from "../domain/brake";
import { consecutiveLosses, entriesInWindow } from "../domain/tilt";
import type { RadarFilter } from "../domain/signals";
import { exportDurable, parseImport } from "../domain/schema";
import { seeded } from "../domain/rng";
import { applyExitPlan, nextExitLeg, positionValue, quoteBuy, sellPart, withPeak } from "../execution/executor";
import { DEFAULT_LIVE, MAX_LIVE_TXS, TX_TIMEOUT_MS, expireTxs, liveCapability, reconcile, type LiveContext, type Provider } from "../domain/live";
import { MAX_BRAKE_LOG } from "../domain/journal";
import { GUIDED_PRESETS, uiModeOf, type UiMode } from "../domain/guide";
import { marketData, security, stepDemo } from "../data/market";
import type { LivePatch } from "../data/live";
import { executionPort, swapRequest } from "../execution/port";
import { setOutage } from "../data/faults";
import { connectWallet, solBalance } from "../execution/wallet";
import { DEFAULT_LAB, applyPatch, labOnAlert, labProposals, labStep } from "../domain/autoPaper";
import { DEFAULT_J7, J7_POLL_MS, endpointProblem, fetchJ7, mergeEvents, recordJ7, xReusedFor, type J7Event, type J7Seen } from "../data/j7Bridge";

export interface Draft {
  side: "buy" | "sell";
  /** suma în moneda nativă a rețelei (SOL / ETH / BNB), ca text editabil */
  amount: string;
  thesis: string;
  tag: ThesisTag;
  orderType: "market" | "limit";
  limitPrice: string;
  /** TP automat din regula de ieșire; stopul rămâne mereu activ */
  autoTp: boolean;
  /** 2x Auto-Breakeven pe poziția nouă */
  auto2x: boolean;
}

export interface Toast { id: string; text: string; tone: "info" | "good" | "bad" | "warn"; at: number; action?: "undoReset" }

/** O cumpărare oprită de frână, care așteaptă confirmarea explicită. */
export interface PendingBuy {
  id: string;
  tokenId: string;
  sizeUsd: number;
  snapshotPrice: number;
  severity: BrakeSeverity;
  reasons: string[];
  recommendedAction: BrakeAction;
}

/** Starea efemeră: nu se salvează; se curăță la schimbarea tokenului / rețelei, la Reset Demo și la Import. */
export interface Ephemeral {
  confirm: PendingBuy | null;
  /** Sell 100% pe o poziție mare, care așteaptă confirmarea (cheia = trade sau token) */
  sellConfirm: string | null;
  radarFilters: RadarFilter[];
  xQuery: string;
  /** starea dinaintea unui Reset Demo, pentru Undo */
  undo: Durable | null;
  /** ultimul declanșator de cumpărare procesat: un al doilea cu același nonce e ignorat */
  lastNonce: string | null;
  /** stres DEMO: până când sursele de lumânări și tranzacții răspund ca la un rate-limit */
  outageUntil: number;
  /** stres DEMO: datele tokenului dinaintea scenariului „date lipsă”, pentru restabilire */
  naBackup: { id: string; metrics: Token["metrics"]; flags: Token["flags"]; trap?: Token["trap"]; updatedAt: number } | null;
}

export type StressScenario = "lossStreak" | "recovery" | "pump" | "dump" | "missingData" | "restoreData";

/** Pana simulată de date ține atât. */
export const OUTAGE_MS = 60_000;

export interface State extends Durable {
  /** wallet și provider: stare de rulare, nu se salvează */
  wallet: WalletInfo;
  provider: Provider;
  draft: Draft;
  eph: Ephemeral;
  toasts: Toast[];
  now: number;
  seed: number;
  seq: number;
  natives: Record<Chain, number>;
  feed: { okAt: number | null; errAt: number | null };
  /** starea endpoint-ului J7: off (neconfigurat), ok, down (fallback pe Demo / N/A); nu se salvează */
  j7Status: { state: "off" | "ok" | "down"; at: number; error?: string };
}

export type Action =
  | { type: "tick"; now: number; dtSec: number }
  | { type: "livePatch"; patches: Record<string, LivePatch> }
  | { type: "feed"; ok: boolean }
  | { type: "enrich"; id: string; patch: Partial<Token> }
  | { type: "chain"; chain: Chain }
  | { type: "select"; id: string }
  | { type: "addToken"; token: Token; amount?: string }
  | { type: "star"; token: Token }
  | { type: "draft"; patch: Partial<Draft> }
  | { type: "buy"; nonce: string; tokenId: string; snapshotPrice: number }
  | { type: "confirmBuy"; id: string }
  | { type: "cancelBuy" }
  | { type: "cancelOrder"; id: string }
  | { type: "sell"; tradeId: string; pct: number; confirmed?: boolean }
  | { type: "sellToken"; tokenId: string; pct: number; confirmed?: boolean }
  | { type: "cancelSell" }
  | { type: "editExit"; tradeId: string; tpPct?: number; slPct?: number; trailPct?: number }
  | { type: "toggle2x"; tradeId: string }
  | { type: "noteTrade"; tradeId: string; note: string }
  | { type: "rule"; rule: Rule }
  | { type: "removeRule"; id: string }
  | { type: "addIdea"; text: string }
  | { type: "removeIdea"; id: string }
  | { type: "addAlert"; op: "above" | "below"; price: number }
  | { type: "removeAlert"; id: string }
  | { type: "track"; address: string; label: string }
  | { type: "untrack"; address: string }
  | { type: "settings"; patch: Partial<Settings> }
  | { type: "preset"; preset: Preset }
  | { type: "mode"; mode: Mode }
  | { type: "dismiss"; id: string }
  | { type: "natives"; prices: Record<Chain, number> }
  | { type: "radarFilter"; filter: RadarFilter | null }
  | { type: "xQuery"; q: string }
  | { type: "tilt"; act: "minSize" | "hide" }
  | { type: "resetDemo" }
  | { type: "undoReset" }
  | { type: "import"; text: string }
  | { type: "stress"; scenario: StressScenario }
  | { type: "labToggle"; on: boolean }
  | { type: "labApply"; id: string }
  | { type: "labUndo" }
  | { type: "j7Endpoint"; url: string | null }
  | { type: "j7Status"; ok: boolean; error?: string }
  | { type: "j7Ingest"; events: J7Event[] }
  | { type: "addTokens"; tokens: Token[] }
  | { type: "uiMode"; mode: UiMode }
  | { type: "liveMev"; on: boolean }
  | { type: "wallet"; info: WalletInfo }
  | { type: "provider"; provider: Provider }
  | { type: "liveConfig"; patch: Partial<Omit<LiveConfig, "killSwitch">> }
  | { type: "killSwitch"; on: boolean }
  | { type: "txSent"; id: string }
  | { type: "txSettled"; id: string; result: Settlement }
  | { type: "txDismiss"; id: string };

export const dayKey = (ts: number) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const STORAGE_KEY = "cockpit.v5";
/** Versiunea veche: la prima pornire primește regulile adăugate de atunci (insiderii), apoi se salvează ca v5. */
const OLD_KEY = "cockpit.v4";
const ADDED_IN_V5 = ["m-insider", "m-devdead"];

/** Adaugă regulile noi care lipsesc dintr-o stare salvată cu versiunea veche. */
export function migrateV4(s: State): State {
  const have = new Set(s.rules.map((r) => r.id));
  const add = DEFAULT_RULES.filter((r) => ADDED_IN_V5.includes(r.id) && !have.has(r.id));
  return add.length ? { ...s, rules: [...s.rules, ...add] } : s;
}
export const NATIVE_PRESETS: Record<Chain, number[]> = { solana: [0.1, 0.5, 1, 5], base: [0.005, 0.01, 0.05, 0.1], bsc: [0.01, 0.05, 0.1, 0.5] };
export const REASON: Record<string, string> = { tp: "take profit", sl: "stop loss", breakeven: "stop la intrare", trailing: "trailing stop", timp: "timp expirat", manual: "vândut", "2x": "2x: inițial recuperat" };

const DEFAULT_NATIVES: Record<Chain, number> = { solana: 150, base: 3000, bsc: 600 };
const MAX_TOASTS = 4;
const MAX_TOKENS = 60;

const DURABLE_KEYS = ["mode", "chain", "cashUsd", "bankrollUsd", "rules", "ideas", "trades", "orders", "alerts", "settings", "tokens", "selectedId", "watchlist", "tracked", "brakeHits", "tiltHiddenDay", "live", "liveTxs", "brakeLog", "lab", "j7"] as const;

export function durableOf(s: State): Durable {
  const out = {} as Record<string, unknown>;
  for (const k of DURABLE_KEYS) out[k] = s[k];
  return out as unknown as Durable;
}

const freshEph = (undo: Durable | null = null): Ephemeral => ({ confirm: null, sellConfirm: null, radarFilters: [], xQuery: "", undo, lastNonce: null, outageUntil: 0, naBackup: null });
const freshDraft = (d: Draft): Draft => ({ ...d, thesis: "", limitPrice: "" });

/** id-uri deterministe: `seq` crește cu fiecare acțiune care schimbă starea. */
function ids(seq: number) {
  let k = 0;
  return (p: string) => `${p}${seq.toString(36)}-${k++}`;
}

export function createState(now: number, seed = 20261127): State {
  const tokens = marketData.watchlist(now);
  const cash = DEMO_SOL * DEFAULT_NATIVES.solana;
  return {
    mode: "demo", chain: "solana", cashUsd: cash, bankrollUsd: cash,
    rules: DEFAULT_RULES,
    ideas: [
      { id: "i1", text: "Intru doar pe tokenuri care au supraviețuit primelor 30 de minute după migrare.", createdAt: now },
      { id: "i2", text: "Dacă un token a făcut deja ×3 în ultima oră, am întârziat.", createdAt: now },
    ],
    trades: [], orders: [], alerts: [],
    settings: DEFAULT_SETTINGS,
    tokens, selectedId: tokens[0].id, watchlist: tokens.map((t) => t.id), tracked: [],
    brakeHits: 0, tiltHiddenDay: null, live: DEFAULT_LIVE, liveTxs: [], brakeLog: [], lab: DEFAULT_LAB, j7: DEFAULT_J7, j7Status: { state: "off", at: 0 },
    wallet: { status: "disconnected" }, provider: { configured: false, name: "" },
    draft: { side: "buy", amount: "0.5", thesis: "", tag: "narativă", orderType: "market", limitPrice: "", autoTp: true, auto2x: true },
    eph: freshEph(), toasts: [], now, seed, seq: 1, natives: { ...DEFAULT_NATIVES }, feed: { okAt: null, errAt: null },
  };
}

/** Starea salvată trece prin aceeași validare strictă ca un import; orice abatere → pornim curat. */
export function hydrate(raw: string | null, now: number): State {
  const s = createState(now);
  if (!raw) return s;
  const r = parseImport(raw);
  if (!r.ok) return s;
  return { ...s, ...r.data, tokens: r.data.tokens.length ? r.data.tokens : s.tokens };
}

const pushToast = (s: State, id: string, text: string, tone: Toast["tone"] = "info", action?: Toast["action"]): Toast[] =>
  [...s.toasts, { id, text, tone, at: s.now, action }].slice(-MAX_TOASTS);

const parseAmount = (v: string) => {
  const n = parseFloat(v.replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Valoarea în $ a sumei din panoul de swap, la prețul nativ al rețelei tokenului. */
export function draftUsd(s: Pick<State, "draft" | "natives">, chain: Chain): number {
  return parseAmount(s.draft.amount) * s.natives[chain];
}

export const selected = (s: State) => s.tokens.find((t) => t.id === s.selectedId) ?? null;

export type DataStatus = "simulat" | "live" | "pauza" | "fallback";

/** Starea datelor pentru tokenul ales: Simulat (demo), Live, Pauză (Live Tick oprit) sau Fallback (sursa nu răspunde). */
export function dataStatus(s: State): DataStatus {
  if (!s.settings.liveTick) return "pauza";
  if (selected(s)?.source !== "live") return "simulat";
  return s.feed.errAt !== null && (s.feed.okAt === null || s.feed.errAt > s.feed.okAt) ? "fallback" : "live";
}

/** Numerar + valoarea de acum a pozițiilor deschise. */
export function equityUsd(s: State): number {
  return s.cashUsd + s.trades.reduce((sum, t) => sum + positionValue(t, priceOf(s, t.tokenId)), 0);
}

function execCfg(s: State, chain: Chain) {
  return { platformFeeBps: 0, slippageBps: s.settings.slippageBps, priorityFeeUsd: s.settings.priorityFeeSol * s.natives[chain] };
}

/** Contextul LIVE pentru frână: capacitatea, plafoanele, balanța wallet-ului în $ (doar pe aceeași rețea). */
export function liveContext(s: State, chain: Chain): LiveContext {
  const w = s.wallet;
  const walletUsd = w.status === "connected" && w.chain === chain && w.balanceNative !== undefined ? w.balanceNative * s.natives[chain] : undefined;
  return { cap: liveCapability(w, s.provider, s.live, chain), cfg: s.live, walletUsd, priorityFeeSol: s.settings.priorityFeeSol };
}

function buyInput(s: State, token: Token | null, sizeUsd: number, thesisText: string, snapshotPrice?: number): BuyInput {
  return {
    live: s.mode === "live" ? liveContext(s, token?.chain ?? s.chain) : undefined,
    token, rules: s.rules, bankrollUsd: s.bankrollUsd, cashUsd: s.cashUsd, sizeUsd, thesisText,
    session: evaluateSession(s.rules, s.trades, s.bankrollUsd, dayKey(s.now), s.now),
    exec: execCfg(s, token?.chain ?? s.chain), settings: s.settings, mode: s.mode, now: s.now,
    consecutiveLosses: consecutiveLosses(s.trades), entriesInWindow: entriesInWindow(s.trades, s.now, s.settings.burstWindowMin), snapshotPrice,
  };
}

/** Ce vede panoul de swap acum: o singură evaluare, aceeași pe care o refolosește execuția. */
export function selectBuy(s: State): BuyView {
  const t = selected(s);
  return assessBuy(buyInput(s, t, draftUsd(s, t?.chain ?? s.chain), s.draft.thesis));
}

function openTrade(s: State, id: string, token: Token, sizeUsd: number, thesis: Trade["thesis"], view: BuyView, ack: boolean, autoTp: boolean, auto2x: boolean): Trade {
  const exit = (s.rules.find((r) => r.kind === "exit") ?? DEFAULT_EXIT) as typeof DEFAULT_EXIT;
  const exec = execCfg(s, token.chain);
  const q = quoteBuy(token.priceUsd, sizeUsd, exec, token.metrics.liquidityUsd);
  return {
    id, day: dayKey(s.now), tokenId: token.id, symbol: token.symbol, ca: token.ca,
    sizeUsd: q.sizeUsd, feeUsd: q.feeUsd + q.commissionUsd, entryPrice: q.fillPrice, qty: q.qty, remainingQty: q.qty,
    realizedUsd: 0, tpPct: autoTp ? exit.tpPct : 1e9, slPct: exit.slPct, partialPct: exit.partialPct, maxHoldMin: exit.maxHoldMin,
    tpHit: false, trailPct: exit.trailPct, peakPrice: q.fillPrice, exec,
    openedAt: s.now, thesis, checksAtEntry: evaluateToken(token, s.rules), acceptedWarnings: ack, mode: "paper",
    auto2x, entryMove: view.decision.move, brakeReasons: view.decision.reasons.slice(0, 6),
  };
}

/** Alertele J7 încă neevaluate de laborator, pentru tokenii deja încărcați: decizie imediată (doar DEMO, doar ON). */
function labJ7(s: State, id: (p: string) => string, cas?: Set<string>): State {
  if (!s.lab.on || s.mode !== "demo") return s;
  let lab = s.lab;
  // cele mai vechi primele: ordinea în care au sosit alertele
  for (const e of [...s.j7.events].reverse()) {
    if (!e.extractedCa || (cas && !cas.has(e.extractedCa)) || lab.j7Done?.includes(e.id)) continue;
    const t = s.tokens.find((x) => x.ca === e.extractedCa);
    if (!t) continue; // tokenul încă se încarcă: decizia vine la addToken / addTokens
    lab = labOnAlert(lab, t, { tokens: s.tokens, rules: s.rules, settings: s.settings, mode: s.mode, now: s.now, day: dayKey(s.now), exec: (c) => execCfg(s, c), makeId: id }, { eventId: e.id, author: e.authorHandle });
  }
  return lab === s.lab ? s : { ...s, lab };
}

/** Pasul Auto-Paper după fiecare mișcare de preț: doar în DEMO, pe registrul lui. */
function runLab(s: State, id: (p: string) => string): State {
  if (!s.lab.on || s.mode !== "demo") return s;
  const lab = labStep(s.lab, {
    tokens: s.tokens, rules: s.rules, settings: s.settings, mode: s.mode, now: s.now, day: dayKey(s.now),
    exec: (c) => execCfg(s, c), makeId: id,
  });
  return lab === s.lab ? s : { ...s, lab };
}

/** Numerarul urmează registrul: intrările scad costul, vânzările adaugă încasarea. Nu coboară sub 0. */
function syncCash(before: State, after: State): number {
  const prev = new Map(before.trades.map((t) => [t.id, t]));
  let cash = before.cashUsd;
  for (const t of after.trades) {
    if (t.mode === "live") continue; // pozițiile LIVE se plătesc din wallet
    const p = prev.get(t.id);
    cash += p ? t.realizedUsd - p.realizedUsd : t.realizedUsd - t.sizeUsd;
  }
  return Math.max(0, cash);
}

/** Prețuri noi → ieșiri automate (2x, TP, stop), ordine limită, alerte, notificări de cooldown. */
function settle(prev: State, next: State, id: (p: string) => string): State {
  const price = new Map(next.tokens.map((t) => [t.id, t.priceUsd]));
  let s = { ...next, trades: next.trades.map((t) => (t.closedAt !== undefined ? t : t.mode === "live" ? withPeak(t, price.get(t.tokenId) ?? 0) : applyExitPlan(t, price.get(t.tokenId) ?? 0, next.now))) };

  // LIVE: planul de ieșire devine o vânzare trimisă providerului, fără frână; una singură în zbor pe poziție
  for (const t of s.trades) {
    if (t.mode !== "live" || t.closedAt !== undefined || s.liveTxs.some((x) => x.tradeId === t.id)) continue;
    const leg = nextExitLeg(t, price.get(t.tokenId) ?? 0, s.now);
    if (leg) s = queueSell(s, id, t, leg.pct, leg.reason);
  }
  const exp = expireTxs(s.liveTxs, s.now);
  if (exp.expired.length) {
    s = { ...s, liveTxs: exp.txs };
    for (const x of exp.expired) s = { ...s, toasts: pushToast(s, id("n"), `${x.symbol}: fără răspuns de la provider în ${TX_TIMEOUT_MS / 1000} s. Verifică în wallet; nu retrimitem automat.`, "warn") };
  }

  for (const t of s.trades) {
    const before = next.trades.find((x) => x.id === t.id);
    if (!before || before === t) continue;
    if (before.closedAt === undefined && t.closedAt !== undefined) {
      const pnl = t.pnlUsd ?? 0;
      s = { ...s, toasts: pushToast(s, id("n"), `${t.symbol}: ${REASON[t.exitReason!]}, ${pnl >= 0 ? "+" : "−"}${fmtUsd(Math.abs(pnl))}`, pnl >= 0 ? "good" : "bad") };
    } else if (!before.recovered && t.recovered) {
      s = { ...s, toasts: pushToast(s, id("n"), `${t.symbol}: 2x atins. 50% vândut, inițialul e recuperat; restul e moonbag cu stop la intrare.`, "good") };
    } else if (!before.tpHit && t.tpHit) {
      s = { ...s, toasts: pushToast(s, id("n"), `${t.symbol}: TP atins, ${t.partialPct}% vândut. Restul are stop ${t.trailPct ? `trailing ${t.trailPct}%` : "la intrare"}.`, "good") };
    }
  }

  // ordine limită: la declanșare, frâna se reevaluează cu starea de acum
  for (const o of s.orders) {
    if (o.status !== "open") continue;
    const setOrder = (patch: Partial<LimitOrder>) => s.orders.map((x) => (x.id === o.id ? { ...x, ...patch } : x));
    if (s.now >= o.expiresAt) {
      s = { ...s, orders: setOrder({ status: "expired" }), toasts: pushToast(s, id("n"), `Ordinul pe ${o.symbol} a expirat.`) };
      continue;
    }
    const token = s.tokens.find((t) => t.id === o.tokenId);
    if (!token || token.priceUsd > o.triggerPrice) continue;
    const view = assessBuy(buyInput(s, token, o.sizeUsd, o.thesis.text));
    const d = view.decision;
    if (d.severity === "block" || d.severity === "high" || (d.requiresConfirmation && !o.acceptedWarnings)) {
      const note = d.reasons[0] ?? "atenționări noi neconfirmate";
      s = { ...s, orders: setOrder({ status: "cancelled", note }), toasts: pushToast(s, id("n"), `Ordinul pe ${o.symbol} anulat: ${note}`, "warn") };
      continue;
    }
    const trade = openTrade(s, id("t"), token, o.sizeUsd, o.thesis, view, o.acceptedWarnings, true, s.draft.auto2x);
    s = { ...s, trades: [...s.trades, trade], orders: setOrder({ status: "filled" }), toasts: pushToast(s, id("n"), `Ordin executat: ${o.symbol} ${fmtUsd(o.sizeUsd)}`, "good") };
  }

  for (const a of s.alerts) {
    if (a.firedAt) continue;
    const p = price.get(a.tokenId);
    if (p === undefined) continue;
    if ((a.op === "above" && p >= a.price) || (a.op === "below" && p <= a.price)) {
      s = { ...s, alerts: s.alerts.map((x) => (x.id === a.id ? { ...x, firedAt: s.now } : x)), toasts: pushToast(s, id("n"), `Alertă ${a.symbol}: prețul e ${a.op === "above" ? "peste" : "sub"} ${a.price.toPrecision(4)} $`) };
    }
  }

  const was = evaluateSession(prev.rules, prev.trades, prev.bankrollUsd, dayKey(prev.now), prev.now).state;
  const is = evaluateSession(s.rules, s.trades, s.bankrollUsd, dayKey(s.now), s.now).state;
  if (was !== "cooldown" && is === "cooldown") s = { ...s, toasts: pushToast(s, id("n"), "Cooldown pornit. Ia o pauză, regulile de sesiune sunt blocate.", "warn") };
  if (was === "cooldown" && is === "active") s = { ...s, toasts: pushToast(s, id("n"), "Pauza s-a terminat. Poți tranzacționa din nou.") };
  return s;
}

/** Execută cumpărarea care a trecut de frână: trade de piață sau ordin limită. */
function execute(s: State, id: (p: string) => string, token: Token, sizeUsd: number, view: BuyView, ack: boolean): State {
  const thesis = { text: s.draft.thesis.trim(), tag: s.draft.tag };
  const base = { ...s, draft: freshDraft(s.draft), eph: { ...s.eph, confirm: null } };
  if (s.draft.orderType === "limit") {
    const trigger = parseAmount(s.draft.limitPrice);
    if (!(trigger > 0 && trigger < token.priceUsd)) return { ...s, eph: { ...s.eph, confirm: null }, toasts: pushToast(s, id("n"), "Prețul limită trebuie să fie sub prețul curent.", "warn") };
    const o: LimitOrder = {
      id: id("o"), tokenId: token.id, symbol: token.symbol, triggerPrice: trigger, sizeUsd, thesis, acceptedWarnings: ack,
      createdAt: s.now, expiresAt: s.now + s.settings.orderTtlMin * 60_000, status: "open",
    };
    return { ...base, orders: [...s.orders, o], toasts: pushToast(s, id("n"), `Ordin limită pus pe ${token.symbol} la ${trigger.toPrecision(4)} $`) };
  }
  const trade = openTrade(s, id("t"), token, sizeUsd, thesis, view, ack, s.draft.autoTp, s.draft.auto2x);
  if (s.mode === "live") {
    if (s.liveTxs.length >= MAX_LIVE_TXS) return { ...s, eph: { ...s.eph, confirm: null }, toasts: pushToast(s, id("n"), "Prea multe tranzacții LIVE în așteptare. Nimic trimis.", "warn") };
    const tx: LiveTx = { id: id("x"), side: "buy", tokenId: token.id, symbol: token.symbol, createdAt: s.now, status: "queued", sizeUsd, proto: { ...trade, mode: "live" } };
    return { ...base, liveTxs: [...s.liveTxs, tx], toasts: pushToast(s, id("n"), `${token.symbol} ${fmtUsd(sizeUsd)}: trimis spre execuție LIVE. Poziția apare doar după confirmare.`) };
  }
  return { ...base, trades: [...s.trades, trade], toasts: pushToast(s, id("n"), `Cumpărat ${token.symbol} ${fmtUsd(sizeUsd)} (DEMO)`) };
}

/** Pune în coadă o vânzare LIVE (manuală sau din planul de ieșire). Vânzarea nu trece prin frână. */
function queueSell(s: State, id: (p: string) => string, t: Trade, pct: number, reason: ExitReason): State {
  if (s.liveTxs.some((x) => x.tradeId === t.id) || s.liveTxs.length >= MAX_LIVE_TXS) return s;
  const tx: LiveTx = { id: id("x"), side: "sell", tokenId: t.tokenId, symbol: t.symbol, createdAt: s.now, status: "queued", tradeId: t.id, pct: Math.min(100, pct), reason };
  return { ...s, liveTxs: [...s.liveTxs, tx] };
}

/** Un trade închis, injectat de stres: trece prin registrul numerarului ca orice trade, dar e marcat `stress`. */
function stressTrade(s: State, id: string, token: Token, sizeUsd: number, pnlPct: number, closedAt: number): Trade {
  const exec = execCfg(s, token.chain);
  const price = token.priceUsd > 0 ? token.priceUsd : 1;
  const qty = sizeUsd / price;
  const realized = Math.max(0, sizeUsd * (1 + pnlPct / 100));
  return {
    id, day: dayKey(s.now), tokenId: token.id, symbol: token.symbol, ca: token.ca, sizeUsd, feeUsd: 0, entryPrice: price, qty, remainingQty: 0,
    realizedUsd: realized, tpPct: 80, slPct: 20, partialPct: 50, maxHoldMin: 240, tpHit: pnlPct > 0, trailPct: 0, peakPrice: price, exec,
    openedAt: closedAt - 60_000, closedAt, exitPrice: price * (1 + pnlPct / 100), exitReason: pnlPct < 0 ? "sl" : "tp", pnlUsd: realized - sizeUsd,
    thesis: { text: "scenariu de stres DEMO", tag: "altceva" }, checksAtEntry: [], acceptedWarnings: false, mode: "paper",
    auto2x: false, entryMove: "normal", brakeReasons: [], stress: true,
  };
}

/** Scenariile de stres: doar în DEMO, deterministe, cu un toast care spune ce ar trebui să vezi. */
function stress(s: State, scenario: StressScenario, id: (p: string) => string): State {
  if (s.mode !== "demo") return s;
  const token = selected(s);
  const say = (st: State, text: string, tone: Toast["tone"] = "info") => ({ ...st, toasts: pushToast(st, id("n"), `Stres DEMO: ${text}`, tone) });
  if (!token) return say(s, "alege un token întâi.", "warn");
  const size = Math.min(s.cashUsd, Math.max(1, s.bankrollUsd * 0.01));
  switch (scenario) {
    case "lossStreak": {
      const k = s.settings.tiltLosses;
      if (s.cashUsd < size * k) return say(s, "numerar DEMO insuficient pentru scenariu.", "warn");
      const losses = Array.from({ length: k }, (_, i) => stressTrade(s, id("s"), token, size, -25, s.now - (k - i) * 1000));
      return say({ ...s, trades: [...s.trades, ...losses] }, `${k} pierderi la rând. Anti-Tilt și cooldown-ul trebuie să pornească; vânzarea rămâne liberă.`, "warn");
    }
    case "recovery": {
      if (s.cashUsd < size) return say(s, "numerar DEMO insuficient pentru scenariu.", "warn");
      return say({ ...s, trades: [...s.trades, stressTrade(s, id("s"), token, size, 40, s.now)] }, "un câștig după pierderi. Seria de pierderi revine la 0.", "good");
    }
    case "pump":
    case "dump": {
      if (token.source !== "mock") return say(s, "scenariile de preț merg doar pe tokenurile demo (prețul live le-ar suprascrie).", "warn");
      if (!s.trades.some((t) => t.tokenId === token.id && t.closedAt === undefined && t.mode !== "live")) return say(s, `deschide întâi o poziție DEMO pe ${token.symbol}.`, "warn");
      const f = scenario === "pump" ? 2.2 : 0.6;
      const moved = { ...s, tokens: s.tokens.map((t) => (t.id === token.id ? { ...t, priceUsd: t.priceUsd * f, updatedAt: s.now } : t)) };
      return say(settle(s, moved, id), scenario === "pump" ? `${token.symbol} ×2,2. 2x Auto-Breakeven și TP trebuie să vândă singure.` : `${token.symbol} −40%. Stopul trebuie să închidă poziția.`, scenario === "pump" ? "good" : "bad");
    }
    case "missingData": {
      const stale = s.now - (s.settings.staleSec + 30) * 1000;
      const keep = s.eph.naBackup?.id === token.id ? s.eph.naBackup : { id: token.id, metrics: token.metrics, flags: token.flags, trap: token.trap, updatedAt: token.updatedAt };
      return say({
        ...s,
        tokens: s.tokens.map((t) => (t.id === token.id ? { ...t, metrics: { mcapUsd: t.metrics.mcapUsd, ageMin: t.metrics.ageMin }, flags: {}, trap: undefined, updatedAt: stale } : t)),
        feed: { ...s.feed, errAt: s.now },
        eph: { ...s.eph, naBackup: keep, outageUntil: s.now + OUTAGE_MS },
      }, `${token.symbol} fără lichiditate, holderi, autorități și Trap Check; lumânările răspund cu 429 timp de ${OUTAGE_MS / 1000} s. Frâna cere confirmare, graficul rămâne pe fallback local.`, "warn");
    }
    case "restoreData": {
      const b = s.eph.naBackup;
      const restored = b ? s.tokens.map((t) => (t.id === b.id ? { ...t, metrics: b.metrics, flags: b.flags, trap: b.trap, updatedAt: s.now } : t)) : s.tokens;
      return say({ ...s, tokens: restored, feed: { ...s.feed, okAt: s.now }, eph: { ...s.eph, naBackup: null, outageUntil: 0 } }, "datele sunt restabilite.", "good");
    }
  }
}

/** O decizie oprită sau ajustată de frână intră în jurnal (limitat). */
function logBrake(s: State, token: Token, sizeUsd: number, outcome: BrakeEvent["outcome"], fact: string): BrakeEvent[] {
  const move: BrakeEvent["move"] = (token.change5mPct ?? 0) >= s.settings.spikePct ? "spike" : "normal";
  return [...s.brakeLog, { at: s.now, symbol: token.symbol, move, sizeUsd, outcome, fact }].slice(-MAX_BRAKE_LOG);
}

/** Prețul la care s-ar vinde acum un trade (tokenul lipsă → nu se poate cota → 0, deci nimic nu se vinde fals). */
const priceOf = (s: State, tokenId: string) => s.tokens.find((k) => k.id === tokenId)?.priceUsd ?? 0;

/** Tokenurile păstrate: watchlist, cele cu poziții sau ordine, cel ales; restul se taie la MAX_TOKENS. */
/** Trap Check primește „X refolosit” din istoricul J7: doar crește, niciodată nu șterge un semnal deja știut. */
function withJ7Trap(tokens: Token[], seen: J7Seen): Token[] {
  if (!Object.keys(seen).length) return tokens;
  return tokens.map((t) => {
    if (t.chain !== "solana") return t;
    const r = xReusedFor(seen, t.ca);
    if (!r.count || (t.trap?.xReused !== undefined && t.trap.xReused >= r.count)) return t;
    return { ...t, trap: { ...t.trap, xReused: r.count, source: t.trap?.source ?? (t.source === "live" ? "live" : "demo") } };
  });
}

function trimTokens(s: State, tokens: Token[]): Token[] {
  if (tokens.length <= MAX_TOKENS) return tokens;
  const keep = new Set([...s.watchlist, ...s.trades.filter((t) => t.closedAt === undefined).map((t) => t.tokenId), ...s.lab.trades.filter((t) => t.closedAt === undefined).map((t) => t.tokenId), ...s.orders.filter((o) => o.status === "open").map((o) => o.tokenId), s.selectedId]);
  const extra = tokens.filter((t) => !keep.has(t.id));
  const drop = new Set(extra.slice(0, tokens.length - MAX_TOKENS).map((t) => t.id));
  return tokens.filter((t) => !drop.has(t.id));
}

function step(s: State, a: Action): State {
  const id = ids(s.seq);
  switch (a.type) {
    case "tick": {
      const dt = Math.max(0, Math.min(10, a.dtSec));
      if (!s.settings.liveTick) return runLab(settle(s, { ...s, now: a.now }, id), id);
      const r = seeded(s.seed);
      const tokens = stepDemo(s.tokens, dt, r, a.now);
      return runLab(settle(s, { ...s, now: a.now, tokens, seed: Math.floor(r() * 2 ** 32) }, id), id);
    }
    case "livePatch": {
      if (!s.settings.liveTick) return s;
      const tokens = s.tokens.map((t) => {
        const p = a.patches[t.id];
        if (!p || t.source !== "live" || !(p.priceUsd > 0)) return t;
        const metrics = { ...t.metrics };
        for (const [k, v] of Object.entries(p.metrics)) if (v !== undefined && Number.isFinite(v)) (metrics as Record<string, number>)[k] = v;
        return {
          ...t, priceUsd: p.priceUsd, change1hPct: p.change1hPct, change5mPct: p.change5mPct ?? t.change5mPct, volume1hUsd: p.volume1hUsd ?? t.volume1hUsd,
          txns5m: p.txns5m ?? t.txns5m, pairAddress: t.pairAddress ?? p.pairAddress, metrics, socials: p.socials ?? t.socials, imageUrl: t.imageUrl ?? p.imageUrl, updatedAt: s.now,
        };
      });
      return runLab(settle(s, { ...s, tokens }, id), id);
    }
    case "feed":
      return { ...s, feed: a.ok ? { ...s.feed, okAt: s.now } : { ...s.feed, errAt: s.now } };
    case "enrich":
      return { ...s, tokens: s.tokens.map((t) => (t.id === a.id ? { ...t, ...a.patch, metrics: { ...t.metrics, ...a.patch.metrics }, flags: { ...t.flags, ...a.patch.flags } } : t)) };
    case "chain":
      if (a.chain === s.chain) return s;
      return { ...s, chain: a.chain, eph: freshEph(s.eph.undo), draft: { ...freshDraft(s.draft), amount: String(NATIVE_PRESETS[a.chain][1]) } };
    case "select":
      if (a.id === s.selectedId || !s.tokens.some((t) => t.id === a.id)) return s;
      return { ...s, selectedId: a.id, draft: freshDraft(s.draft), eph: { ...s.eph, confirm: null, sellConfirm: null } };
    case "addToken": {
      const exists = s.tokens.some((t) => t.id === a.token.id);
      const tokens = exists
        ? s.tokens.map((t) => (t.id === a.token.id ? { ...t, ...a.token, metrics: { ...t.metrics, ...a.token.metrics }, flags: { ...t.flags, ...a.token.flags }, updatedAt: s.now } : t))
        : [...s.tokens, { ...a.token, updatedAt: s.now }];
      const changed = a.token.id !== s.selectedId;
      return labJ7({
        ...s, tokens: withJ7Trap(trimTokens(s, tokens), s.j7.seen), selectedId: a.token.id, chain: a.token.source === "live" ? a.token.chain : s.chain,
        draft: changed ? { ...freshDraft(s.draft), side: "buy", amount: a.amount ?? s.draft.amount } : { ...s.draft, side: "buy", amount: a.amount ?? s.draft.amount },
        eph: changed ? { ...s.eph, confirm: null, sellConfirm: null } : s.eph,
      }, id, new Set([a.token.ca]));
    }
    case "star": {
      const on = s.watchlist.includes(a.token.id);
      const tokens = s.tokens.some((t) => t.id === a.token.id) ? s.tokens : [...s.tokens, { ...a.token, updatedAt: s.now }];
      return { ...s, tokens: on ? s.tokens : trimTokens(s, tokens), watchlist: on ? s.watchlist.filter((x) => x !== a.token.id) : [...s.watchlist, a.token.id] };
    }
    case "draft": {
      const draft = { ...s.draft, ...a.patch };
      // o confirmare veche nu acoperă o sumă sau o teză nouă
      const touched = a.patch.amount !== undefined || a.patch.thesis !== undefined || a.patch.orderType !== undefined || a.patch.limitPrice !== undefined;
      return { ...s, draft, eph: touched && s.eph.confirm ? { ...s.eph, confirm: null } : s.eph };
    }
    case "buy": {
      if (a.nonce === s.eph.lastNonce) return s; // dublu declanșator
      const s1 = { ...s, eph: { ...s.eph, lastNonce: a.nonce } };
      const token = selected(s1);
      if (!token || token.id !== a.tokenId) {
        return { ...s1, toasts: pushToast(s1, id("n"), "Tokenul s-a schimbat între previzualizare și execuție. Nimic executat.", "warn") };
      }
      const sizeUsd = draftUsd(s1, token.chain);
      const view = assessBuy(buyInput(s1, token, sizeUsd, s1.draft.thesis, a.snapshotPrice));
      const d = view.decision;
      if (d.severity === "block") return { ...s1, brakeHits: s1.brakeHits + 1, brakeLog: logBrake(s1, token, sizeUsd, "blocat", d.facts[0] ?? ""), toasts: pushToast(s1, id("n"), d.reasons[0], "warn") };
      if (d.requiresConfirmation) {
        const confirm: PendingBuy = { id: id("c"), tokenId: token.id, sizeUsd, snapshotPrice: d.snapshotPrice, severity: d.severity, reasons: d.reasons, recommendedAction: d.recommendedAction };
        return { ...s1, brakeHits: s1.brakeHits + 1, brakeLog: logBrake(s1, token, sizeUsd, "oprit", d.facts[0] ?? ""), eph: { ...s1.eph, confirm } };
      }
      return execute(s1, id, token, sizeUsd, view, false);
    }
    case "confirmBuy": {
      const c = s.eph.confirm;
      if (!c || c.id !== a.id) return s; // dublu click sau confirmare expirată
      const token = selected(s);
      if (!token || token.id !== c.tokenId) {
        return { ...s, eph: { ...s.eph, confirm: null }, toasts: pushToast(s, id("n"), "Tokenul s-a schimbat în timpul confirmării. Nimic executat.", "warn") };
      }
      const sizeUsd = draftUsd(s, token.chain);
      const view = assessBuy(buyInput(s, token, sizeUsd, s.draft.thesis, c.snapshotPrice));
      const d = view.decision;
      if (d.severity === "block") return { ...s, eph: { ...s.eph, confirm: null }, toasts: pushToast(s, id("n"), d.reasons[0], "warn") };
      if (d.requote || Math.abs(sizeUsd - c.sizeUsd) > 0.005) {
        const confirm: PendingBuy = { id: id("c"), tokenId: token.id, sizeUsd, snapshotPrice: d.snapshotPrice, severity: d.severity, reasons: d.reasons, recommendedAction: d.recommendedAction };
        const moved = fmtPct((token.priceUsd / c.snapshotPrice - 1) * 100);
        return { ...s, eph: { ...s.eph, confirm }, toasts: pushToast(s, id("n"), `Prețul s-a mișcat ${moved} de la confirmare. Reconfirmă la prețul nou.`, "warn") };
      }
      return execute({ ...s, brakeLog: logBrake(s, token, sizeUsd, "confirmat", d.facts[0] ?? "") }, id, token, sizeUsd, view, true);
    }
    case "cancelBuy": {
      const c = s.eph.confirm;
      if (!c) return s;
      const token = s.tokens.find((t) => t.id === c.tokenId);
      return { ...s, eph: { ...s.eph, confirm: null }, brakeLog: token ? logBrake(s, token, c.sizeUsd, "renunțat", c.reasons[0] ?? "") : s.brakeLog };
    }
    case "cancelOrder":
      return { ...s, orders: s.orders.map((o) => (o.id === a.id && o.status === "open" ? { ...o, status: "cancelled", note: "anulat de tine" } : o)) };
    case "sell":
    case "sellToken": {
      // Ieșirea nu se blochează niciodată. Doar Sell 100% pe o poziție mare cere o confirmare vizibilă.
      if (!Number.isFinite(a.pct) || a.pct <= 0) return s;
      const pct = Math.min(100, a.pct);
      const key = a.type === "sell" ? a.tradeId : a.tokenId;
      const match = (t: Trade) => t.closedAt === undefined && (a.type === "sell" ? t.id === a.tradeId : t.tokenId === a.tokenId);
      const targets = s.trades.filter(match);
      if (!targets.length) return s;
      const value = targets.reduce((sum, t) => sum + positionValue(t, priceOf(s, t.tokenId)), 0);
      if (!a.confirmed && needsSellConfirm(pct, value, s.bankrollUsd, s.settings.bigPositionPct)) return { ...s, eph: { ...s.eph, sellConfirm: key } };
      let next: State = { ...s, eph: { ...s.eph, sellConfirm: null }, trades: s.trades.map((t) => (match(t) && t.mode !== "live" ? sellPart(t, priceOf(s, t.tokenId), s.now, pct) : t)) };
      for (const t of targets) if (t.mode === "live") next = queueSell(next, id, t, pct, "manual");
      return settle(s, next, id);
    }
    case "cancelSell":
      return s.eph.sellConfirm ? { ...s, eph: { ...s.eph, sellConfirm: null } } : s;
    case "editExit":
      return { ...s, trades: s.trades.map((t) => {
        if (t.id !== a.tradeId || t.closedAt !== undefined) return t;
        // stopul se poate doar strânge, niciodată lărgi după intrare
        const slPct = a.slPct !== undefined && Number.isFinite(a.slPct) ? Math.min(t.slPct, Math.max(1, a.slPct)) : t.slPct;
        const tpPct = a.tpPct !== undefined && Number.isFinite(a.tpPct) ? Math.max(1, a.tpPct) : t.tpPct;
        const trailPct = a.trailPct !== undefined && Number.isFinite(a.trailPct) ? Math.min(90, Math.max(0, a.trailPct)) : t.trailPct;
        return { ...t, slPct, tpPct, trailPct };
      }) };
    case "toggle2x":
      return { ...s, trades: s.trades.map((t) => (t.id === a.tradeId && t.closedAt === undefined && !t.recovered ? { ...t, auto2x: !t.auto2x } : t)) };
    case "noteTrade":
      return { ...s, trades: s.trades.map((t) => (t.id === a.tradeId ? { ...t, note: a.note.slice(0, 280) } : t)) };
    case "rule": {
      const has = s.rules.some((r) => r.id === a.rule.id);
      return { ...s, rules: has ? s.rules.map((r) => (r.id === a.rule.id ? a.rule : r)) : [...s.rules, a.rule] };
    }
    case "removeRule":
      return { ...s, rules: s.rules.filter((r) => r.id !== a.id) };
    case "addIdea":
      return { ...s, ideas: [{ id: id("i"), text: a.text, createdAt: s.now }, ...s.ideas] };
    case "removeIdea":
      return { ...s, ideas: s.ideas.filter((i) => i.id !== a.id) };
    case "addAlert": {
      const token = selected(s);
      if (!token || !(a.price > 0)) return s;
      return { ...s, alerts: [...s.alerts, { id: id("a"), tokenId: token.id, symbol: token.symbol, op: a.op, price: a.price, createdAt: s.now }] };
    }
    case "removeAlert":
      return { ...s, alerts: s.alerts.filter((x) => x.id !== a.id) };
    case "track":
      if (s.tracked.some((w) => w.address === a.address)) return s;
      return { ...s, tracked: [...s.tracked, { address: a.address, label: a.label, addedAt: s.now }] };
    case "untrack":
      return { ...s, tracked: s.tracked.filter((w) => w.address !== a.address) };
    case "settings": {
      const patch = Object.fromEntries(Object.entries(a.patch).filter(([, v]) => typeof v !== "number" || (Number.isFinite(v) && v >= 0)));
      const execTouched = "slippageBps" in patch || "priorityFeeSol" in patch;
      return { ...s, settings: { ...s.settings, ...patch, ...(execTouched ? { preset: "advanced" as const } : {}) } };
    }
    case "preset":
      return { ...s, settings: a.preset === "advanced" ? { ...s.settings, preset: "advanced" } : { ...s.settings, preset: a.preset, slippageBps: PRESETS[a.preset].slippageBps, priorityFeeSol: PRESETS[a.preset].priorityFeeSol } };
    case "mode":
      // Auto-Paper nu supraviețuiește trecerii în LIVE: se oprește și rămâne oprit
      return a.mode === s.mode ? s : { ...s, mode: a.mode, eph: { ...s.eph, confirm: null }, lab: a.mode === "live" && s.lab.on ? { ...s.lab, on: false } : s.lab };
    case "labToggle":
      if (s.mode !== "demo" || s.lab.on === a.on) return s;
      return { ...s, lab: { ...s.lab, on: a.on, lastScanAt: 0 }, toasts: pushToast(s, id("n"), a.on ? "Auto-Paper pornit: intră singur pe hârtie, după regulile active." : "Auto-Paper oprit. Pozițiile lui rămân înghețate până îl pornești.", "info") };
    case "labApply": {
      if (s.mode !== "demo") return s;
      const adv = labProposals(s.lab, s.rules, s.settings);
      const p = adv.status === "gata" ? adv.proposals.find((x) => x.id === a.id) : undefined;
      const next = p ? applyPatch(s.rules, s.settings, p.patch) : null;
      if (!p || !next) return { ...s, toasts: pushToast(s, id("n"), "Propunerea nu mai e valabilă pe cazurile de acum. Nimic schimbat.", "warn") };
      return { ...s, ...next, lab: { ...s.lab, undo: { label: p.title, rules: s.rules, settings: s.settings } }, toasts: pushToast(s, id("n"), `Regulă aplicată: ${p.title}. O poți anula din Laborator.`, "good") };
    }
    case "j7Endpoint": {
      const url = a.url?.trim() || undefined;
      if (url && endpointProblem(url)) return { ...s, toasts: pushToast(s, id("n"), `Endpoint J7 refuzat: ${endpointProblem(url)}`, "warn") };
      if (url === s.j7.endpoint) return s;
      const { endpoint: _old, ...rest } = s.j7;
      return { ...s, j7: url ? { ...rest, endpoint: url } : rest, j7Status: { state: url ? "down" : "off", at: s.now } };
    }
    case "j7Status":
      if (!s.j7.endpoint) return s.j7Status.state === "off" ? s : { ...s, j7Status: { state: "off", at: s.now } };
      return { ...s, j7Status: a.ok ? { state: "ok", at: s.now } : { state: "down", at: s.now, error: a.error } };
    case "j7Ingest": {
      const { events, added } = mergeEvents(s.j7.events, a.events);
      if (!added.length) return s;
      let seen = s.j7.seen;
      let toasts = s.toasts;
      // ordinea cronologică contează: primul CA văzut pe un link X e „originalul”
      for (const e of [...added].sort((x, y) => x.timestamp - y.timestamp)) {
        const r = recordJ7(seen, e);
        seen = r.seen;
        if (r.reusedFrom) toasts = pushToast({ ...s, toasts }, id("n"), `X refolosit: ${e.xUrl} a mai apărut pe ${r.reusedFrom.slice(0, 4)}…${r.reusedFrom.slice(-4)}. Trap Check îl marchează.`, "warn");
      }
      return labJ7({ ...s, j7: { ...s.j7, events, seen }, tokens: withJ7Trap(s.tokens, seen), toasts }, id, new Set(added.map((e) => e.extractedCa).filter((x): x is string => !!x)));
    }
    case "addTokens": {
      // tokenii aduși de J7: intră în listă (și pot fi evaluați de Auto-Paper în DEMO), fără să schimbe selecția
      const fresh = a.tokens.filter((t) => !s.tokens.some((x) => x.id === t.id || x.ca === t.ca)).map((t) => ({ ...t, updatedAt: s.now }));
      if (!fresh.length) return s;
      return labJ7({ ...s, tokens: withJ7Trap(trimTokens(s, [...s.tokens, ...fresh]), s.j7.seen) }, id, new Set(fresh.map((t) => t.ca)));
    }
    case "labUndo": {
      const u = s.lab.undo;
      if (!u) return s;
      const { undo: _drop, ...lab } = s.lab;
      return { ...s, rules: u.rules, settings: u.settings, lab, toasts: pushToast(s, id("n"), `Anulat: ${u.label}. Regulile sunt ca înainte.`, "info") };
    }
    case "dismiss":
      return { ...s, toasts: s.toasts.filter((t) => t.id !== a.id) };
    case "natives": {
      const prices = { ...s.natives };
      for (const c of Object.keys(prices) as Chain[]) if (a.prices[c] > 0) prices[c] = a.prices[c];
      // un cont DEMO neatins pornește cu exact 10 SOL la prețul real
      const pristine = s.trades.length === 0 && s.cashUsd === s.bankrollUsd && s.cashUsd === DEMO_SOL * s.natives.solana;
      return pristine ? { ...s, natives: prices, cashUsd: DEMO_SOL * prices.solana, bankrollUsd: DEMO_SOL * prices.solana } : { ...s, natives: prices };
    }
    case "radarFilter": {
      if (a.filter === null) return { ...s, eph: { ...s.eph, radarFilters: [] } };
      const f = a.filter;
      const has = s.eph.radarFilters.includes(f);
      return { ...s, eph: { ...s.eph, radarFilters: has ? s.eph.radarFilters.filter((x) => x !== f) : [...s.eph.radarFilters, f] } };
    }
    case "xQuery":
      return { ...s, eph: { ...s.eph, xQuery: a.q.slice(0, 80) } };
    case "tilt":
      return a.act === "hide"
        ? { ...s, tiltHiddenDay: dayKey(s.now) }
        : { ...s, draft: { ...s.draft, amount: String(NATIVE_PRESETS[selected(s)?.chain ?? s.chain][0]) } };
    case "resetDemo": {
      const cash = DEMO_SOL * s.natives.solana;
      return {
        ...s, cashUsd: cash, bankrollUsd: cash, trades: s.trades.filter((t) => t.mode === "live"), orders: [], alerts: [], brakeHits: 0, tiltHiddenDay: null, brakeLog: [], lab: DEFAULT_LAB,
        draft: freshDraft(s.draft), eph: freshEph(durableOf(s)),
        toasts: pushToast({ ...s, toasts: [] }, id("n"), `Demo resetat: ${DEMO_SOL} SOL, fără poziții.`, "info", "undoReset"),
      };
    }
    case "undoReset": {
      const u = s.eph.undo;
      if (!u) return s;
      return { ...s, ...u, eph: freshEph(), draft: freshDraft(s.draft), toasts: pushToast({ ...s, toasts: [] }, id("n"), "Reset anulat: portofoliul e înapoi.", "good") };
    }
    case "stress":
      return stress(s, a.scenario, id);
    case "uiMode": {
      if (uiModeOf(s.settings) === a.mode) return s;
      // Ghidat păstrează doar presetările prudente și ordinul la piață; pozițiile, jurnalul și validarea rămân neatinse
      const guided = a.mode === "ghidat";
      const unsafe = guided && !GUIDED_PRESETS.includes(s.settings.preset);
      const settings = { ...s.settings, uiMode: a.mode, ...(unsafe ? { preset: "normal" as const, slippageBps: PRESETS.normal.slippageBps, priorityFeeSol: PRESETS.normal.priorityFeeSol } : {}) };
      const draft = guided && s.draft.orderType === "limit" ? { ...s.draft, orderType: "market" as const, limitPrice: "" } : s.draft;
      return { ...s, settings, draft, eph: draft !== s.draft ? { ...s.eph, confirm: null } : s.eph };
    }
    case "liveMev":
      return { ...s, live: { ...s.live, mevProtect: a.on } };
    case "wallet":
      return { ...s, wallet: a.info };
    case "provider":
      return { ...s, provider: a.provider };
    case "liveConfig": {
      const patch = Object.fromEntries(Object.entries(a.patch).filter(([, v]) => typeof v === "number" && Number.isFinite(v) && v >= 0));
      return { ...s, live: { ...s.live, ...patch } };
    }
    case "killSwitch": {
      if (!a.on) return s.live.killSwitch ? { ...s, live: { ...s.live, killSwitch: false }, toasts: pushToast(s, id("n"), "Kill-Switch rearmat. Treci în LIVE doar când vrei.") } : s;
      // oprește tot ce nu a plecat încă spre provider; vânzările deja trimise nu se pot anula
      const dropped = s.liveTxs.filter((x) => x.side === "buy" && x.status === "queued").length;
      return {
        ...s, mode: "demo", live: { ...s.live, killSwitch: true }, eph: { ...s.eph, confirm: null },
        liveTxs: s.liveTxs.filter((x) => !(x.side === "buy" && x.status === "queued")),
        toasts: pushToast(s, id("n"), `Kill-Switch: modul DEMO, cumpărările LIVE oprite${dropped ? `, ${dropped} anulate` : ""}. Vânzările rămân posibile.`, "warn"),
      };
    }
    case "txSent":
      return s.liveTxs.some((x) => x.id === a.id && x.status === "queued") ? { ...s, liveTxs: s.liveTxs.map((x) => (x.id === a.id ? { ...x, status: "sent", sentAt: s.now } : x)) } : s;
    case "txSettled": {
      const r = reconcile(s.trades, s.liveTxs, a.id, a.result, s.now);
      if (!r) return s; // răspuns dublu sau pentru o tranzacție deja ștearsă
      return { ...s, trades: r.trades, liveTxs: r.txs, toasts: pushToast(s, id("n"), r.note, r.tone) };
    }
    case "txDismiss":
      return s.liveTxs.some((x) => x.id === a.id && x.status === "unknown") ? { ...s, liveTxs: s.liveTxs.filter((x) => x.id !== a.id) } : s;
    case "import": {
      const r = parseImport(a.text);
      if (!r.ok) return { ...s, toasts: pushToast(s, id("n"), `Import respins: ${r.error}`, "bad") };
      const tokens = r.data.tokens.length ? r.data.tokens : s.tokens;
      const selectedId = r.data.selectedId && tokens.some((t) => t.id === r.data.selectedId) ? r.data.selectedId : tokens[0]?.id ?? null;
      return { ...s, ...r.data, tokens, selectedId, eph: freshEph(), draft: freshDraft(s.draft), toasts: pushToast(s, id("n"), `Import reușit: ${r.data.trades.length} trade-uri.`, "good") };
    }
  }
}

/** Reducerul public: pur. `seq` crește doar când starea s-a schimbat; numerarul urmează mereu registrul. */
export function reducer(s: State, a: Action): State {
  let r = step(s, a);
  if (r === s) return s;
  if (r.trades !== s.trades && a.type !== "resetDemo" && a.type !== "undoReset" && a.type !== "import") r = { ...r, cashUsd: syncCash(s, r) };
  return { ...r, seq: s.seq + 1 };
}

// ---------- hook: marginile (ceas, rețea, localStorage, notificări) ----------

export function useCockpit() {
  const [state, dispatch] = useReducer(reducer, undefined, () => {
    let raw: string | null = null;
    let old = false;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
      if (raw === null) { raw = localStorage.getItem(OLD_KEY); old = raw !== null; }
    } catch { /* stocare indisponibilă */ }
    const s = hydrate(raw, Date.now());
    return old ? migrateV4(s) : s;
  });
  const ref = useRef(state);
  ref.current = state;
  const liveTick = state.settings.liveTick;

  // ceasul: o bătaie pe secundă, cu ora reală
  useEffect(() => {
    const id = window.setInterval(() => dispatch({ type: "tick", now: Date.now(), dtSec: 1 }), 1000);
    return () => window.clearInterval(id);
  }, []);

  // prețuri reale la 5 s (doar cu Live Tick pornit); prețul monedelor native la 5 min
  useEffect(() => {
    if (!liveTick) return;
    let stop = false;
    const poll = async () => {
      const live = ref.current.tokens.filter((t) => t.source === "live");
      if (!live.length) return;
      try {
        const patches = await marketData.refresh(live);
        if (!stop) { dispatch({ type: "livePatch", patches }); dispatch({ type: "feed", ok: true }); }
      } catch { if (!stop) dispatch({ type: "feed", ok: false }); }
    };
    poll();
    const id = window.setInterval(poll, 5000);
    return () => { stop = true; window.clearInterval(id); };
  }, [liveTick]);

  useEffect(() => {
    let stop = false;
    const load = () => marketData.natives().then((prices) => !stop && dispatch({ type: "natives", prices })).catch(() => undefined);
    load();
    const id = window.setInterval(load, 300_000);
    return () => { stop = true; window.clearInterval(id); };
  }, []);

  // J7 Social Bridge: endpoint-ul opțional, citit la 10 s; la eroare, fallback pe Demo / N/A fără să oprească nimic
  const j7Url = state.j7.endpoint;
  useEffect(() => {
    if (!j7Url) { dispatch({ type: "j7Status", ok: false }); return; }
    let stop = false;
    const poll = async () => {
      try {
        const events = await fetchJ7(j7Url, Date.now());
        if (stop) return;
        dispatch({ type: "j7Status", ok: true });
        if (events.length) dispatch({ type: "j7Ingest", events });
        // tokenii noi din J7 se încarcă (cel mult 3 pe ciclu), fără să schimbe selecția
        const known = new Set(ref.current.tokens.map((t) => t.ca));
        const cas = [...new Set(events.map((e) => e.extractedCa).filter((x): x is string => !!x && !known.has(x)))].slice(0, 3);
        const found = (await Promise.all(cas.map((ca) => marketData.lookup("solana", ca, Date.now()).then((r) => r.token).catch(() => null)))).filter((t): t is Token => !!t);
        if (!stop && found.length) dispatch({ type: "addTokens", tokens: found });
      } catch (e) {
        if (!stop) dispatch({ type: "j7Status", ok: false, error: e instanceof Error ? e.message : "eroare" });
      }
    };
    poll();
    const id = window.setInterval(poll, J7_POLL_MS);
    return () => { stop = true; window.clearInterval(id); };
  }, [j7Url]);

  // holderi, autorități, RugCheck și insideri pentru tokenul selectat
  const sel = selected(state);
  useEffect(() => {
    const t = ref.current.tokens.find((x) => x.id === ref.current.selectedId);
    if (!t || t.source !== "live" || (t.holdersDist && (t.chain !== "solana" || (t.rug && t.insiders)))) return;
    let stop = false;
    security.enrich(t).then((patch) => !stop && dispatch({ type: "enrich", id: t.id, patch })).catch(() => undefined);
    return () => { stop = true; };
  }, [sel?.id]);

  // stres DEMO: pana simulată ajunge la adaptorul de piață înainte de efectele copiilor (graficul cere imediat).
  // Atribuirea e idempotentă, deci e sigură și în render.
  setOutage(state.eph.outageUntil);

  // LIVE: providerul activ și wallet-ul (reconectare tăcută doar dacă site-ul e deja aprobat în wallet)
  useEffect(() => {
    dispatch({ type: "provider", provider: { configured: executionPort.configured, name: executionPort.name } });
    let stop = false;
    connectWallet(true).then((info) => !stop && dispatch({ type: "wallet", info }));
    return () => { stop = true; };
  }, []);

  // balanța wallet-ului din RPC, la 30 s; o citire eșuată o face necunoscută, nu zero
  const address = state.wallet.status === "connected" ? state.wallet.address : undefined;
  useEffect(() => {
    if (!address) return;
    let stop = false;
    const load = () => solBalance(address)
      .then((sol) => !stop && dispatch({ type: "wallet", info: { ...ref.current.wallet, balanceNative: sol } }))
      .catch(() => !stop && dispatch({ type: "wallet", info: { ...ref.current.wallet, balanceNative: undefined } }));
    load();
    const id = window.setInterval(load, 30_000);
    return () => { stop = true; window.clearInterval(id); };
  }, [address]);

  // coada LIVE: fiecare tranzacție pleacă o singură dată spre port; răspunsul revine ca txSettled
  const sent = useRef(new Set<string>());
  useEffect(() => {
    const s = ref.current;
    for (const tx of state.liveTxs) {
      if (tx.status !== "queued" || sent.current.has(tx.id)) continue;
      sent.current.add(tx.id);
      const chain = s.tokens.find((t) => t.id === tx.tokenId)?.chain ?? s.chain;
      const req = swapRequest(tx, s.trades, chain, s.settings.slippageBps, s.settings.priorityFeeSol, s.live.mevProtect);
      if (!executionPort.configured || !req) {
        dispatch({ type: "txSettled", id: tx.id, result: { ok: false, error: req ? "execuția LIVE nu e configurată" : "poziția nu mai există" } });
        continue;
      }
      dispatch({ type: "txSent", id: tx.id });
      executionPort.submit(req)
        .then((result) => dispatch({ type: "txSettled", id: tx.id, result }))
        .catch((e: unknown) => dispatch({ type: "txSettled", id: tx.id, result: { ok: false, error: e instanceof Error ? e.message : "eroare provider" } }));
    }
    if (sent.current.size > 500) sent.current = new Set(state.liveTxs.map((x) => x.id));
  }, [state.liveTxs]);

  // salvarea: aceeași schemă ca exportul, cel mult o dată la 2 s
  const saved = useRef("");
  useEffect(() => {
    const id = window.setInterval(() => {
      const text = exportDurable(durableOf(ref.current), 0);
      if (text === saved.current) return;
      saved.current = text;
      try { localStorage.setItem(STORAGE_KEY, text); } catch { /* plin sau blocat: rămâne în memorie */ }
    }, 2000);
    return () => window.clearInterval(id);
  }, []);

  // toasturile dispar singure; notificări de sistem doar dacă utilizatorul le-a activat
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const t of state.toasts) {
      if (seen.current.has(t.id)) continue;
      seen.current.add(t.id);
      if (state.settings.notifications && document.hidden && "Notification" in window && Notification.permission === "granted") {
        new Notification("Cockpit", { body: t.text });
      }
      window.setTimeout(() => dispatch({ type: "dismiss", id: t.id }), t.action ? 10_000 : 6000);
    }
    if (seen.current.size > 200) seen.current = new Set(state.toasts.map((t) => t.id));
  }, [state.toasts, state.settings.notifications]);

  return [state, dispatch] as const;
}
