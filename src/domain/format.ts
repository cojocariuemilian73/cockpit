// Formatarea prețurilor pentru memecoins: prețurile foarte mici nu se mai trunchiază la „$0.000000000000”.
// Sub 0,0001 $ zerourile de după virgulă se scriu ca indice: 0.0₇4123 = 0,00000004123. Cifrele rămân monospace.

import { NA } from "./labels";

const SUB = "₀₁₂₃₄₅₆₇₈₉";
const sub = (n: number) => String(n).split("").map((d) => SUB[Number(d)]).join("");

/** Prețul fără „$”: 4 cifre semnificative; sub 0,0001 cu zerourile numărate în indice. */
export function compactPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return NA;
  if (p >= 1) return p.toLocaleString("en-US", { maximumFractionDigits: 4 });
  const zeros = Math.max(0, -Math.floor(Math.log10(p)) - 1);
  if (zeros < 4) return p.toFixed(zeros + 4);
  // 4 cifre semnificative, fără zerourile de la coadă; rotunjirea poate urca un ordin (9,9996 → 10)
  let digits = Math.round(p * 10 ** (zeros + 4));
  let z = zeros;
  if (digits >= 10_000) { digits = Math.round(digits / 10); z -= 1; }
  const sig = String(digits).replace(/0+$/, "") || "0";
  return z < 4 ? p.toFixed(z + 4) : `0.0${sub(z)}${sig}`;
}

/** Prețul cu „$”, pentru bandă, plan de ieșire, avg entry. */
export function fmtPrice(p: number): string {
  const c = compactPrice(p);
  return c === NA ? NA : `$${c}`;
}

/** Valoarea exactă, pentru tooltip (fără indice): până la 18 zecimale, fără zerourile de la coadă. */
export function exactPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return NA;
  return `$${p.toFixed(18).replace(/0+$/, "").replace(/\.$/, "")}`;
}

/** Scrie textul în clipboard; întoarce true dacă a mers. Primește clipboard-ul din afară (testabil). */
export async function copyText(text: string, clipboard: { writeText: (t: string) => Promise<void> } | undefined): Promise<boolean> {
  if (!text || !clipboard) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
