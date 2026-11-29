// Cele două moduri de lucru. Ghidat: pași, limbaj simplu, protecții mai strânse la intrare.
// Pro: presete în % din capital, date dense, apăsare mai scurtă. Frâna e aceeași în ambele:
// modul schimbă doar cum se prezintă și cât de repede apeși, nu ce e permis.

import type { BrakeDecision, BuyView } from "./brake";
import type { Preset, Settings } from "./types";

export type UiMode = "ghidat" | "pro";
export type SizeMode = "fix" | "pct";

export const uiModeOf = (s: Pick<Settings, "uiMode">): UiMode => s.uiMode ?? "ghidat";
export const sizeModeOf = (s: Pick<Settings, "sizeMode">): SizeMode => s.sizeMode ?? "fix";

/** În Ghidat sunt doar presetările prudente; Turbo și Advanced sunt în Pro. */
export const GUIDED_PRESETS: Preset[] = ["normal", "safe"];

/** Cât ții apăsat butonul de cumpărare: mai mult în Ghidat (fricțiune), mai puțin în Pro (viteză). */
export const holdMs = (m: UiMode) => (m === "pro" ? 600 : 1200);

/** Presetele de mărime în procente din capital, pentru Pro. */
export const PCT_PRESETS = [0.5, 1, 2, 5];

export interface AmountPreset { label: string; amount: string; usd: number }

/** Presetele de sumă: fixe în moneda nativă sau % din capital (convertite în moneda nativă, rotunjite în jos). */
export function amountPresets(mode: SizeMode, fixed: number[], bankrollUsd: number, nativeUsd: number): AmountPreset[] {
  if (mode === "fix" || !(nativeUsd > 0) || !(bankrollUsd > 0)) {
    return fixed.map((v) => ({ label: String(v), amount: String(v), usd: Number.isFinite(nativeUsd) ? v * nativeUsd : 0 }));
  }
  return PCT_PRESETS.map((p) => {
    const usd = (bankrollUsd * p) / 100;
    const native = Math.floor((usd / nativeUsd) * 1e4) / 1e4;
    return { label: `${p}%`, amount: String(native), usd: native * nativeUsd };
  });
}

export interface GuideStep { key: "contract" | "lichiditate" | "marime" | "teza" | "frana"; label: string; ok: boolean }

/** Pașii unei intrări, în ordine. Ghidat îi arată ca listă bifată; Pro nu. */
export function guideSteps(view: BuyView, words: number, minWords: number): GuideStep[] {
  const fail = view.checks.some((c) => c.status === "fail");
  const risky = (view.risk?.score ?? 10) >= 7;
  const impact = view.quote.impactPct;
  const d = view.decision;
  return [
    { key: "contract", label: "Contract", ok: !fail && !risky },
    { key: "lichiditate", label: "Lichiditate", ok: impact !== null && impact < 1 },
    { key: "marime", label: "Mărime", ok: view.quote.sizeUsd > 0 && view.quote.sizeUsd <= view.capUsd + 0.005 },
    { key: "teza", label: "Teză", ok: words >= minWords },
    { key: "frana", label: "Frână", ok: d.severity !== "block" },
  ];
}

/** O explicație simplă, de o propoziție, pentru ce oprește acum intrarea. null când nimic nu oprește. */
export function plainWhy(d: BrakeDecision): string | null {
  if (!d.triggered || !d.fix) return null;
  const f = (d.facts[0] ?? "").toLowerCase();
  if (/spike/.test(f)) return "Spike = prețul a sărit mult în 5 minute. De obicei cine intră acum cumpără de la cei care ies.";
  if (/impact|alunecare/.test(f)) return "Impactul și alunecarea = cât plătești peste prețul afișat. Într-un pool mic, ordinul tău mută singur prețul.";
  if (/n\/a|date de/.test(f)) return "Date lipsă sau vechi = nu știm. Nu înseamnă „sigur”: tratează-le ca pe un risc.";
  if (/pierderi la rând|intrări/.test(f)) return "Anti-Tilt: după pierderi la rând sau intrări prea dese, deciziile se strică. Miză minimă sau pauză.";
  if (/cooldown|sesiune/.test(f)) return "Pauza e regula ta: protejează contul de intrările de revanșă.";
  switch (d.fix.kind) {
    case "reduce": return "Plafonul te ține sub riscul zilnic pe care l-ai ales: o singură intrare nu are voie să-ți strice ziua.";
    case "thesis": return "Teza te obligă să spui de ce intri. Fără ea, intrarea e impuls, iar jurnalul nu te mai poate învăța nimic.";
    case "token": return "Contractul încalcă o regulă critică (mint, freeze, dev, insideri, lichiditate). Alege alt token.";
    case "demo": case "connect": return "LIVE înseamnă bani reali. Fără wallet, provider și balanță citită, nu se trimite nimic.";
    case "slippage": return "Alunecarea mare te face ținta boților care cumpără înaintea ta și vând în tine.";
    case "confirm": return "Nu e interzis, dar e un risc pe care trebuie să-l accepți conștient.";
    default: return null;
  }
}

/** Presetele de execuție vizibile în fiecare mod. */
export const visiblePresets = (m: UiMode, all: Preset[]): Preset[] => (m === "pro" ? all : all.filter((p) => GUIDED_PRESETS.includes(p)));

