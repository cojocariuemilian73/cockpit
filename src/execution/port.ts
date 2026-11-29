// Portul de execuție LIVE. Motorul și UI-ul vorbesc doar cu acest contract; un provider real
// (RPC + agregator de swap, semnătură în wallet-ul utilizatorului, cheia nu ajunge la noi) îl implementează.
// Azi e configurat doar portul care refuză explicit: în LIVE nimic nu pleacă on-chain.

import type { Chain, LiveTx, Settlement, Trade } from "../domain/types";

export interface SwapRequest {
  id: string;
  side: "buy" | "sell";
  chain: Chain;
  ca: string;
  /** cumpărare: suma în $ */
  sizeUsd?: number;
  /** vânzare: cantitatea de token */
  qty?: number;
  slippageBps: number;
  priorityFeeSol: number;
  /** trimitere protejată împotriva sandwich-ului (bundle Jito / RPC privat), dacă providerul o suportă */
  mevProtect: boolean;
}

export interface ExecutionPort {
  name: string;
  configured: boolean;
  submit(req: SwapRequest): Promise<Settlement>;
}

/** Fără RPC și agregator: nu trimite nimic, întoarce un eșec explicit. */
export const unconfiguredPort: ExecutionPort = {
  name: "neconfigurat",
  configured: false,
  submit: async () => ({ ok: false, error: "execuția LIVE nu e configurată" }),
};

/** Providerul activ. Se schimbă aici când există un provider real, testat separat pe sume mici. */
export const executionPort: ExecutionPort = unconfiguredPort;

/** Cererea de swap pentru o tranzacție din coadă; null dacă lipsește ce trebuie (poziția închisă între timp). */
export function swapRequest(tx: LiveTx, trades: Trade[], chain: Chain, slippageBps: number, priorityFeeSol: number, mevProtect = true): SwapRequest | null {
  if (tx.side === "buy") return tx.proto && tx.sizeUsd ? { id: tx.id, side: "buy", chain, ca: tx.proto.ca, sizeUsd: tx.sizeUsd, slippageBps, priorityFeeSol, mevProtect } : null;
  const t = trades.find((x) => x.id === tx.tradeId && x.closedAt === undefined);
  if (!t || !tx.pct) return null;
  return { id: tx.id, side: "sell", chain, ca: t.ca, qty: (t.remainingQty * Math.min(100, tx.pct)) / 100, slippageBps, priorityFeeSol, mevProtect };
}
