// Wallet-ul Solana din browser (Phantom sau compatibil): doar adresa publică și balanța.
// Nu cerem semnături și nu vedem chei. Conectarea o pornește utilizatorul; reconectarea tăcută merge doar
// dacă wallet-ul a aprobat deja site-ul.

import type { WalletInfo } from "../domain/types";
import { browserDeps, getJson, type HttpDeps } from "../data/http";

interface SolProvider {
  connect(opts?: { onlyIfTrusted?: boolean }): Promise<{ publicKey: { toString(): string } }>;
  disconnect(): Promise<void>;
  on?(ev: "accountChanged" | "disconnect", cb: (...a: unknown[]) => void): void;
}

export function solanaWallet(): SolProvider | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { phantom?: { solana?: SolProvider }; solana?: SolProvider };
  return w.phantom?.solana ?? w.solana ?? null;
}

export async function connectWallet(silent = false): Promise<WalletInfo> {
  const p = solanaWallet();
  if (!p) return { status: "absent" };
  try {
    const r = await p.connect(silent ? { onlyIfTrusted: true } : undefined);
    return { status: "connected", address: r.publicKey.toString(), chain: "solana" };
  } catch {
    return silent ? { status: "disconnected" } : { status: "error", error: "conectare refuzată" };
  }
}

export async function disconnectWallet(): Promise<WalletInfo> {
  const p = solanaWallet();
  try { await p?.disconnect(); } catch { /* deja deconectat */ }
  return { status: p ? "disconnected" : "absent" };
}

export const SOLANA_RPC = "https://api.mainnet-beta.solana.com";

/** Balanța în SOL, din RPC-ul public. Un răspuns incomplet aruncă: balanța rămâne necunoscută, nu zero. */
export async function solBalance(address: string, deps: HttpDeps = browserDeps(), rpc = SOLANA_RPC): Promise<number> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [address] });
  const r = (await getJson(rpc, deps, 10_000, { method: "POST", headers: { "content-type": "application/json" }, body })) as { result?: { value?: unknown } };
  const v = r?.result?.value;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error("răspuns RPC incomplet");
  return v / 1e9;
}
