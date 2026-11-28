// Ce desenează graficul, ca funcții pure: biblioteca de lumânări, fallback-ul local (SVG) sau un mesaj.
// Regula: dacă există o serie de preț, un mesaj nu o acoperă niciodată.

import { FALLBACK, UNAVAILABLE } from "../domain/labels";

export type Fetch = "loading" | "ok" | "error" | "empty";

export interface ChartView {
  mode: "chart" | "fallback" | "message";
  /** eticheta mică din colț, lângă butonul Reîncearcă */
  badge: string | null;
  /** text pe grafic: doar când nu există nicio serie */
  message: string | null;
  retry: boolean;
}

/** lib: null = se încarcă, false = n-a putut fi încărcată. points = puncte de preț locale (lumânări + prețuri primite). */
export function chartView(lib: boolean | null, fetch: Fetch, candles: number, points: number): ChartView {
  const series = points >= 2;
  if (lib === false) return series ? { mode: "fallback", badge: FALLBACK, message: null, retry: true } : { mode: "message", badge: null, message: UNAVAILABLE, retry: true };
  if (fetch === "ok") return { mode: "chart", badge: null, message: null, retry: false };
  if (fetch === "error") {
    if (candles > 0 && lib) return { mode: "chart", badge: FALLBACK, message: null, retry: true };
    return series ? { mode: "fallback", badge: FALLBACK, message: null, retry: true } : { mode: "message", badge: null, message: `${UNAVAILABLE}: sursa nu răspunde (limită de cereri).`, retry: true };
  }
  if (fetch === "empty") return series ? { mode: "fallback", badge: FALLBACK, message: null, retry: true } : { mode: "message", badge: null, message: "Pool prea nou: încă nu există lumânări.", retry: true };
  return series && lib !== null ? { mode: "fallback", badge: null, message: null, retry: false } : { mode: "message", badge: null, message: "Se încarcă lumânările…", retry: false };
}

export interface Pt { t: number; p: number }
export interface Mark { t: number; p: number; kind: "buy" | "sell" | "2x" }

export interface Geometry {
  line: string;
  /** y (0–100) pentru reperele de preț: Avg Entry, prețul curent */
  refs: { label: string; y: number }[];
  marks: { x: number; y: number; kind: Mark["kind"] }[];
}

/** Proiectează seria în viewBox 0–100. Valorile invalide se ignoră; nimic nu iese din cadru. */
export function geometry(points: Pt[], refs: { label: string; p: number }[], marks: Mark[]): Geometry {
  const pts = points.filter((x) => Number.isFinite(x.t) && x.p > 0 && Number.isFinite(x.p)).sort((a, b) => a.t - b.t);
  if (pts.length < 2) return { line: "", refs: [], marks: [] };
  const okRefs = refs.filter((r) => r.p > 0 && Number.isFinite(r.p));
  const vals = pts.map((x) => x.p).concat(okRefs.map((r) => r.p));
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  const y = (v: number) => (hi === lo ? 50 : 96 - ((v - lo) / (hi - lo)) * 92);
  const x = (t: number) => (t1 === t0 ? 100 : ((t - t0) / (t1 - t0)) * 100);
  const r1 = (v: number) => Math.round(v * 100) / 100;
  return {
    line: pts.map((q) => `${r1(x(q.t))},${r1(y(q.p))}`).join(" "),
    refs: okRefs.map((r) => ({ label: r.label, y: r1(y(r.p)) })),
    marks: marks.filter((m) => m.t >= t0 && m.t <= t1 && m.p > 0).map((m) => ({ x: r1(x(m.t)), y: r1(Math.min(100, Math.max(0, y(m.p)))), kind: m.kind })),
  };
}
