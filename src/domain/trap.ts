// Trap Check: semnalele de lansare care arată o capcană, nu doar un token slab.
// Dev Provenance (istoricul și vârsta wallet-ului dev-ului), OG vs. clonă, X refolosit, snipe în 30 s, bundle.
// O valoare lipsă e N/A: nu e „ok” și nu e „roșu”. Pragurile sunt aici, într-un singur loc.

import type { Token } from "./types";
import { NA } from "./labels";

export const TRAP = {
  /** % din supply cumpărat în primele 30 s peste care lansarea e „snipată” */
  snipeRed: 30,
  snipeWarn: 15,
  bundleRed: 25,
  bundleWarn: 15,
  /** dev-ul are monede moarte în proporția asta, din cel puțin devMinCoins lansări */
  devDeadRatioRed: 0.8,
  devMinCoins: 3,
  /** wallet-ul dev-ului mai tânăr de atâtea ore e „proaspăt” */
  freshDevH: 24,
};

export type TrapLevel = "red" | "warn" | "ok" | "na";
export type TrapKey = "og" | "snipe" | "dev" | "bundle" | "devAge" | "xReuse";

export interface TrapItem {
  key: TrapKey;
  /** numele verificării, pentru N/A și pentru panou */
  label: string;
  level: TrapLevel;
  /** fapt scurt, verificabil (≤ 40 de caractere): intră în frână */
  fact: string;
}

const RANK: Record<TrapLevel, number> = { red: 0, warn: 1, na: 2, ok: 3 };
const n1 = (v: number) => v.toLocaleString("ro-RO", { maximumFractionDigits: 0 });
const wal = (n: number) => (n === 1 ? "1 wallet" : `${n1(n)} wallet-uri`);
const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** Verificările Trap Check pentru un token, cele mai grave primele. */
export function trapCheck(t: Token): TrapItem[] {
  const d = t.trap ?? {};
  const items: TrapItem[] = [];

  // OG vs. clonă
  if (d.clone === undefined) items.push({ key: "og", label: "OG / clonă", level: "na", fact: `OG/clonă: ${NA}` });
  else if (d.clone) items.push({ key: "og", label: "OG / clonă", level: "red", fact: d.og ? `Clonă — există OG ${d.og.symbol}` : "Clonă — există OG" });
  else items.push({ key: "og", label: "OG / clonă", level: "ok", fact: "OG" });

  // snipe în primele 30 s
  const sp = d.sniped30sPct;
  if (!ok(sp)) items.push({ key: "snipe", label: "Snipe 30 s", level: "na", fact: `Snipe 30s: ${NA}` });
  else {
    const w = ok(d.sniped30sWallets) ? ` (${wal(d.sniped30sWallets)})` : "";
    const level: TrapLevel = sp > TRAP.snipeRed ? "red" : sp > TRAP.snipeWarn ? "warn" : "ok";
    items.push({ key: "snipe", label: "Snipe 30 s", level, fact: level === "ok" ? `Snipe 30s: ${n1(sp)}%` : `${n1(sp)}% sniped în 30s${w}` });
  }

  // istoricul dev-ului
  const dead = t.metrics.devDead;
  const coins = ok(d.devCoins) ? d.devCoins : t.insiders?.devTokens?.length;
  if (!ok(dead)) items.push({ key: "dev", label: "Istoric dev", level: "na", fact: `Dev: ${NA}` });
  else if (!ok(coins) || coins === 0) items.push({ key: "dev", label: "Istoric dev", level: dead > 0 ? "warn" : "ok", fact: dead > 0 ? `Dev: ${n1(dead)} dead` : "Dev: primul coin" });
  else {
    const level: TrapLevel = coins >= TRAP.devMinCoins && dead / coins >= TRAP.devDeadRatioRed ? "red" : dead > 0 ? "warn" : "ok";
    items.push({ key: "dev", label: "Istoric dev", level, fact: `Dev: ${n1(Math.min(dead, coins))}/${n1(coins)} dead` });
  }

  // bundle în același bloc
  const bp = t.metrics.bundlePct;
  if (!ok(bp)) items.push({ key: "bundle", label: "Bundle", level: "na", fact: `Bundle: ${NA}` });
  else {
    const w = ok(d.bundleWallets) ? ` (${wal(d.bundleWallets)})` : "";
    items.push({ key: "bundle", label: "Bundle", level: bp > TRAP.bundleRed ? "red" : bp > TRAP.bundleWarn ? "warn" : "ok", fact: `Bundle ~${n1(bp)}%${w}` });
  }

  // vârsta wallet-ului dev-ului
  if (!ok(d.devAgeH)) items.push({ key: "devAge", label: "Wallet dev", level: "na", fact: `Wallet dev: ${NA}` });
  else items.push({ key: "devAge", label: "Wallet dev", level: d.devAgeH < TRAP.freshDevH ? "warn" : "ok", fact: d.devAgeH < TRAP.freshDevH ? "Wallet dev < 24h" : `Wallet dev ${n1(d.devAgeH / 24)} zile` });

  // link-ul de X refolosit pe monede vechi
  if (!ok(d.xReused)) items.push({ key: "xReuse", label: "X refolosit", level: "na", fact: `X refolosit: ${NA}` });
  else items.push({ key: "xReuse", label: "X refolosit", level: d.xReused > 0 ? "warn" : "ok", fact: d.xReused > 0 ? `X refolosit (${n1(d.xReused)} ${d.xReused === 1 ? "coin vechi" : "coinuri vechi"})` : "X nou" });

  return items.sort((a, b) => RANK[a.level] - RANK[b.level]);
}

/** Rezumatul pentru insignă: câte roșii, câte avertismente, câte N/A. */
export function trapSummary(items: TrapItem[]): { red: number; warn: number; na: number } {
  return { red: items.filter((i) => i.level === "red").length, warn: items.filter((i) => i.level === "warn").length, na: items.filter((i) => i.level === "na").length };
}
