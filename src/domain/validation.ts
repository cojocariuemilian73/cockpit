// Validarea pe hârtie, fără auto-iluzie: regula din Decizii cere ≥ 50 de cazuri închise și o medie pozitivă
// pe caz DUPĂ ce scoți cele mai bune 3 câștiguri. Doar trade-urile DEMO reale contează: nu cele LIVE
// și nu cele injectate de scenariile de stres.

import type { Trade } from "./types";

export const EDGE_MIN_CASES = 50;
export const DROP_TOP = 3;

export interface EdgeStats {
  /** cazuri închise, cu rezultat finit */
  n: number;
  wins: number;
  meanUsd: number | null;
  /** media pe caz fără cele mai bune DROP_TOP câștiguri; null când nu rămâne nimic de mediat */
  meanExTopUsd: number | null;
  /** aceeași medie, în % din mărimea fiecărui caz */
  meanExTopPct: number | null;
  /** câte câștiguri au fost scoase (cel mult DROP_TOP; mai puține dacă nu sunt atâtea câștiguri) */
  dropped: number;
}

export type EdgeStatus = "insuficient" | "trece" | "nu trece";

export interface EdgeGroup { key: string; label: string; stats: EdgeStats }

export interface EdgeReport {
  stats: EdgeStats;
  status: EdgeStatus;
  /** câte cazuri mai lipsesc până la prag */
  left: number;
  bySetup: EdgeGroup[];
  byBrake: EdgeGroup[];
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

/** Cazurile care contează pentru validare: DEMO, închise, nu din stres, cu rezultat și mărime finite. */
export function validationCases(trades: Trade[]): Trade[] {
  return trades.filter((t) => t.mode !== "live" && !t.stress && t.closedAt !== undefined && finite(t.pnlUsd) && finite(t.sizeUsd) && t.sizeUsd > 0);
}

export function edgeStats(cases: Trade[]): EdgeStats {
  const sorted = [...cases].sort((a, b) => (b.pnlUsd as number) - (a.pnlUsd as number));
  const dropped = Math.min(DROP_TOP, sorted.filter((t) => (t.pnlUsd as number) > 0).length);
  const rest = sorted.slice(dropped);
  // cu prea puține cazuri, media fără vârfuri nu spune nimic: N/A
  const enough = cases.length > DROP_TOP;
  return {
    n: cases.length,
    wins: cases.filter((t) => (t.pnlUsd as number) > 0).length,
    meanUsd: mean(cases.map((t) => t.pnlUsd as number)),
    meanExTopUsd: enough ? mean(rest.map((t) => t.pnlUsd as number)) : null,
    meanExTopPct: enough ? mean(rest.map((t) => ((t.pnlUsd as number) / t.sizeUsd) * 100)) : null,
    dropped,
  };
}

export function edgeReport(trades: Trade[]): EdgeReport {
  const cases = validationCases(trades);
  const stats = edgeStats(cases);
  const status: EdgeStatus = stats.n < EDGE_MIN_CASES ? "insuficient" : stats.meanExTopUsd !== null && stats.meanExTopUsd > 0 ? "trece" : "nu trece";
  const group = (key: string, label: string, f: (t: Trade) => boolean): EdgeGroup => ({ key, label, stats: edgeStats(cases.filter(f)) });
  return {
    stats, status, left: Math.max(0, EDGE_MIN_CASES - stats.n),
    bySetup: [group("spike", "Spike", (t) => t.entryMove === "spike"), group("normal", "Tracțiune normală", (t) => t.entryMove === "normal")],
    byBrake: [group("clean", "Execuție normală", (t) => !t.acceptedWarnings), group("brake", "Confirmat peste frână", (t) => t.acceptedWarnings)],
  };
}
