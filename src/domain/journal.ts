// Jurnalul pe tip de setup: unde câștigi și unde pierzi, după mișcarea la intrare (spike / normal),
// mărimea față de capital și dacă frâna a intervenit. Include și deciziile oprite de frână, nu doar trade-urile.

import type { BrakeEvent, Trade } from "./types";

export type SizeBucket = "mică" | "medie" | "mare";
export type BrakeTag = "cu frână" | "fără frână";

/** mică < 1% din capital, medie < 3%, mare ≥ 3% */
export function sizeBucket(sizeUsd: number, bankrollUsd: number): SizeBucket {
  const p = bankrollUsd > 0 ? (sizeUsd / bankrollUsd) * 100 : 0;
  return p < 1 ? "mică" : p < 3 ? "medie" : "mare";
}

export interface SetupRow {
  key: string;
  move: "spike" | "normal";
  size: SizeBucket;
  brake: BrakeTag;
  /** trade-uri deschise sau închise pe acest setup */
  trades: number;
  closed: number;
  wins: number;
  pnlUsd: number;
  /** media rezultatului pe trade-urile închise, în % din mărime; null fără trade-uri închise */
  avgPnlPct: number | null;
  /** decizii la care frâna a blocat sau la care ai renunțat după avertisment */
  stopped: number;
}

export const MAX_BRAKE_LOG = 200;

export function setupJournal(trades: Trade[], log: BrakeEvent[], bankrollUsd: number): SetupRow[] {
  const rows = new Map<string, SetupRow & { pctSum: number }>();
  const row = (move: SetupRow["move"], size: SizeBucket, brake: BrakeTag) => {
    const key = `${move}·${size}·${brake}`;
    let r = rows.get(key);
    if (!r) rows.set(key, (r = { key, move, size, brake, trades: 0, closed: 0, wins: 0, pnlUsd: 0, avgPnlPct: null, stopped: 0, pctSum: 0 }));
    return r;
  };
  for (const t of trades) {
    if (t.stress) continue;
    const r = row(t.entryMove, sizeBucket(t.sizeUsd, bankrollUsd), t.acceptedWarnings || t.brakeReasons.length > 0 ? "cu frână" : "fără frână");
    r.trades++;
    if (t.closedAt === undefined || t.pnlUsd === undefined || !Number.isFinite(t.pnlUsd)) continue;
    r.closed++;
    r.pnlUsd += t.pnlUsd;
    if (t.pnlUsd > 0) r.wins++;
    if (t.sizeUsd > 0) r.pctSum += (t.pnlUsd / t.sizeUsd) * 100;
  }
  for (const e of log) if (e.outcome === "blocat" || e.outcome === "renunțat") row(e.move, sizeBucket(e.sizeUsd, bankrollUsd), "cu frână").stopped++;
  return [...rows.values()]
    .map(({ pctSum, ...r }) => ({ ...r, avgPnlPct: r.closed ? pctSum / r.closed : null }))
    .sort((a, b) => b.closed - a.closed || b.trades - a.trades || a.key.localeCompare(b.key));
}

/** Rezultatul trade-urilor închise la care ai trecut peste frână, față de cele fără frână. */
export function brakeImpact(trades: Trade[]): { overridden: { n: number; pnlUsd: number }; clean: { n: number; pnlUsd: number } } {
  const out = { overridden: { n: 0, pnlUsd: 0 }, clean: { n: 0, pnlUsd: 0 } };
  for (const t of trades) {
    if (t.stress || t.closedAt === undefined || t.pnlUsd === undefined || !Number.isFinite(t.pnlUsd)) continue;
    const g = t.acceptedWarnings ? out.overridden : out.clean;
    g.n++;
    g.pnlUsd += t.pnlUsd;
  }
  return out;
}
