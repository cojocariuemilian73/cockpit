// Modul LIVE, partea pură: ce e conectat, ce oprește o cumpărare LIVE și cum se reconciliază o tranzacție
// după răspunsul providerului. Nu semnează și nu trimite nimic: asta face portul de execuție (execution/port.ts).

import type { BrakeFix } from "./brake";
import type { Chain, ExitReason, LiveConfig, LiveTx, Settlement, Trade, WalletInfo } from "./types";
import { fmtUsd } from "./rules";
import { DUST } from "../execution/executor";

export const DEFAULT_LIVE: LiveConfig = { maxBuyUsd: 25, maxSlippageBps: 300, maxPriorityFeeSol: 0.005, killSwitch: false, mevProtect: true };
/** o tranzacție trimisă fără răspuns atâta timp devine „necunoscută”: se verifică în wallet, nu se retrimite */
export const TX_TIMEOUT_MS = 90_000;
export const MAX_LIVE_TXS = 50;
/** rețelele pe care wallet-ul poate fi citit acum */
export const LIVE_CHAINS: Chain[] = ["solana"];

export interface Provider { configured: boolean; name: string }

export interface CapabilityItem { key: "kill" | "wallet" | "network" | "provider"; ok: boolean; text: string }
export interface Capability { ready: boolean; items: CapabilityItem[] }

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

function walletText(w: WalletInfo): string {
  switch (w.status) {
    case "absent": return "Wallet: extensie negăsită";
    case "disconnected": return "Wallet: neconectat";
    case "connecting": return "Wallet: se conectează…";
    case "error": return `Wallet: ${w.error ?? "eroare"}`;
    case "connected": return `Wallet: ${w.address ? short(w.address) : "conectat"}`;
  }
}

/** Starea explicită a modului LIVE: ce e activ, ce lipsește. Pregătit = toate patru sunt bifate. */
export function liveCapability(w: WalletInfo, p: Provider, cfg: LiveConfig, chain: Chain): Capability {
  const connected = w.status === "connected";
  const items: CapabilityItem[] = [
    { key: "kill", ok: !cfg.killSwitch, text: cfg.killSwitch ? "Kill-Switch activ: cumpărările LIVE sunt oprite" : "Kill-Switch armat" },
    { key: "wallet", ok: connected, text: walletText(w) },
    {
      key: "network", ok: connected && w.chain === chain && LIVE_CHAINS.includes(chain),
      text: !LIVE_CHAINS.includes(chain) ? `Rețea: ${chain} nu e suportată în LIVE` : connected && w.chain !== chain ? `Rețea: wallet pe ${w.chain}, token pe ${chain}` : `Rețea: ${chain}`,
    },
    { key: "provider", ok: p.configured, text: p.configured ? `Execuție: ${p.name}` : "Execuție: neconfigurată (fără RPC/agregator)" },
  ];
  return { ready: items.every((x) => x.ok), items };
}

export interface LiveContext {
  cap: Capability;
  cfg: LiveConfig;
  /** balanța wallet-ului în $; lipsă = necunoscută */
  walletUsd?: number;
  priorityFeeSol: number;
}

export interface LiveIssue { text: string; fact: string; fix: BrakeFix }

const toDemo = (why: string): BrakeFix => ({ kind: "demo", text: `Treci în DEMO: ${why}.` });

/** Gardienii unei cumpărări LIVE, în ordinea gravității. Oricare dintre ei blochează. */
export function liveBuyIssues(ctx: LiveContext | undefined, sizeUsd: number, slippageBps: number): LiveIssue[] {
  if (!ctx) return [{ text: "Execuția LIVE nu e configurată: nu există provider de execuție.", fact: "LIVE: execuție neconfigurată", fix: toDemo("execuția LIVE nu e configurată") }];
  const out: LiveIssue[] = [];
  const has = (k: CapabilityItem["key"]) => ctx.cap.items.find((x) => x.key === k)?.ok ?? false;
  if (ctx.cfg.killSwitch) out.push({ text: "Kill-Switch activ: nicio cumpărare LIVE până îl rearmezi.", fact: "Kill-Switch activ", fix: toDemo("Kill-Switch-ul oprește cumpărările LIVE") });
  if (!has("wallet")) out.push({ text: "Wallet-ul nu e conectat.", fact: "Wallet neconectat", fix: { kind: "connect", text: "Conectează wallet-ul sau treci în DEMO." } });
  else if (!has("network")) out.push({ text: "Wallet-ul și tokenul sunt pe rețele diferite (sau rețeaua nu e suportată).", fact: "Rețea nepotrivită", fix: toDemo("rețeaua nu se potrivește") });
  if (!has("provider")) out.push({ text: "Nu există provider de execuție (RPC + agregator): nimic nu s-ar putea trimite.", fact: "Execuție neconfigurată", fix: toDemo("execuția LIVE nu e configurată") });
  if (sizeUsd > ctx.cfg.maxBuyUsd + 0.005) out.push({ text: `Suma depășește plafonul LIVE pe tranzacție (${fmtUsd(ctx.cfg.maxBuyUsd)}).`, fact: `Peste plafonul LIVE ${fmtUsd(ctx.cfg.maxBuyUsd)}`, fix: { kind: "reduce", text: `Redu mărimea la cel mult ${fmtUsd(ctx.cfg.maxBuyUsd)}.` } });
  if (has("wallet")) {
    if (ctx.walletUsd === undefined) out.push({ text: "Balanța wallet-ului nu se poate citi: suma nu se poate verifica.", fact: "Balanță wallet N/A", fix: { kind: "wait", text: "Așteaptă citirea balanței sau treci în DEMO." } });
    else if (sizeUsd > ctx.walletUsd + 1e-9) out.push({ text: `Wallet-ul are ${fmtUsd(ctx.walletUsd)}; ordinul cere ${fmtUsd(sizeUsd)}.`, fact: `Wallet ${fmtUsd(ctx.walletUsd)} < ${fmtUsd(sizeUsd)}`, fix: { kind: "reduce", text: `Redu mărimea la cel mult ${fmtUsd(ctx.walletUsd)}.` } });
  }
  if (slippageBps > ctx.cfg.maxSlippageBps) {
    const max = (ctx.cfg.maxSlippageBps / 100).toLocaleString("ro-RO");
    out.push({ text: `Alunecarea ${(slippageBps / 100).toLocaleString("ro-RO")}% depășește maximul LIVE ${max}%.`, fact: `Alunecare > ${max}%`, fix: { kind: "slippage", text: `Scade alunecarea la cel mult ${max}% (Normal sau Safe).` } });
  }
  if (ctx.priorityFeeSol > ctx.cfg.maxPriorityFeeSol) out.push({ text: `Taxa de prioritate ${ctx.priorityFeeSol} SOL depășește maximul LIVE ${ctx.cfg.maxPriorityFeeSol} SOL.`, fact: "Prioritate peste maxim", fix: { kind: "slippage", text: "Alege Normal sau Safe: taxa de prioritate e peste maxim." } });
  return out;
}

// ---------- reconciliere ----------

const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export interface Reconciled { trades: Trade[]; txs: LiveTx[]; note: string; tone: "good" | "bad" | "warn" }

/** Aplică răspunsul providerului. Un id necunoscut (dublură, răspuns întârziat după ștergere) nu schimbă nimic → null.
 *  Eșecul nu atinge pozițiile; succesul deschide trade-ul (cumpărare) sau scade cantitatea (vânzare). */
export function reconcile(trades: Trade[], txs: LiveTx[], id: string, r: Settlement, now: number): Reconciled | null {
  const tx = txs.find((x) => x.id === id);
  if (!tx) return null;
  const rest = txs.filter((x) => x.id !== id);
  const failed = (why: string): Reconciled => ({ trades, txs: rest, note: `${tx.symbol}: tranzacția LIVE a eșuat (${why}). Pozițiile și balanța nu s-au schimbat.`, tone: "bad" });
  if (!r.ok) return failed(r.error);

  if (tx.side === "buy") {
    if (!tx.proto || !fin(r.qty) || r.qty <= 0 || !fin(r.avgPrice) || r.avgPrice <= 0) return failed("răspuns incomplet de la provider");
    const fee = fin(r.feeUsd) && r.feeUsd >= 0 ? r.feeUsd : 0;
    const t: Trade = { ...tx.proto, mode: "live", qty: r.qty, remainingQty: r.qty, entryPrice: r.avgPrice, peakPrice: r.avgPrice, feeUsd: fee, openedAt: now, realizedUsd: 0 };
    return { trades: [...trades, t], txs: rest, note: `${tx.symbol}: cumpărare LIVE confirmată, ${fmtUsd(t.sizeUsd)}.`, tone: "good" };
  }

  const t = trades.find((x) => x.id === tx.tradeId);
  if (!t || t.closedAt !== undefined) return { trades, txs: rest, note: `${tx.symbol}: vânzarea a venit după ce poziția era deja închisă.`, tone: "warn" };
  if (!fin(r.qty) || r.qty <= 0 || !fin(r.avgPrice) || r.avgPrice <= 0) return failed("răspuns incomplet de la provider");
  const q = Math.min(t.remainingQty, r.qty);
  const proceeds = fin(r.proceedsUsd) && r.proceedsUsd >= 0 ? r.proceedsUsd : q * r.avgPrice;
  const reason: ExitReason = tx.reason ?? "manual";
  let next: Trade = { ...t, remainingQty: t.remainingQty - q, realizedUsd: t.realizedUsd + proceeds, feeUsd: t.feeUsd + (fin(r.feeUsd) && r.feeUsd >= 0 ? r.feeUsd : 0) };
  if (reason === "2x" && !t.recovered) next = { ...next, recovered: { at: now, price: r.avgPrice, usd: proceeds } };
  if (reason === "tp") next = { ...next, tpHit: true };
  if (next.remainingQty <= t.qty * DUST) {
    next = { ...next, remainingQty: 0, closedAt: now, exitPrice: r.avgPrice, exitReason: reason, pnlUsd: next.realizedUsd - next.sizeUsd };
  }
  return { trades: trades.map((x) => (x.id === t.id ? next : x)), txs: rest, note: `${tx.symbol}: vânzare LIVE confirmată, ${fmtUsd(proceeds)}.`, tone: "good" };
}

/** Tranzacțiile trimise fără răspuns în TX_TIMEOUT_MS devin „necunoscute”: nu se retrimit, se verifică în wallet. */
export function expireTxs(txs: LiveTx[], now: number): { txs: LiveTx[]; expired: LiveTx[] } {
  const expired = txs.filter((x) => x.status === "sent" && x.sentAt !== undefined && now - x.sentAt > TX_TIMEOUT_MS);
  if (!expired.length) return { txs, expired };
  const ids = new Set(expired.map((x) => x.id));
  return { txs: txs.map((x) => (ids.has(x.id) ? { ...x, status: "unknown" as const } : x)), expired };
}
