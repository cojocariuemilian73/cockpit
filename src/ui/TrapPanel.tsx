// Trap Check: Red Flags / Avertismente / OK / N/A pentru tokenul selectat, într-un singur rând de coloane.
// N/A nu e „ok”: are coloana lui. Butonul „Deschide OG” doar selectează OG-ul, nu cumpără.

import type { Chain, Token } from "../domain/types";
import { trapCheck, trapSummary, type TrapItem, type TrapLevel } from "../domain/trap";

const GROUPS: [TrapLevel, string][] = [["red", "Red flags"], ["warn", "Avertismente"], ["ok", "OK"], ["na", "N/A"]];

/** Textul insignei din bandă: „Trap 2”, „Trap OK” sau „Trap N/A”. */
export function trapBadge(t: Token): { text: string; tone: "bad" | "warn" | "good" | "na" } {
  const s = trapSummary(trapCheck(t));
  if (s.red) return { text: `Trap ${s.red}`, tone: "bad" };
  if (s.warn) return { text: `Trap ${s.warn}`, tone: "warn" };
  // N/A nu e „ok”: dacă lipsește ceva, insigna spune câte lipsesc
  if (s.na) return { text: s.na === 6 ? "Trap N/A" : `Trap ${s.na} N/A`, tone: "na" };
  return { text: "Trap OK", tone: "good" };
}

export function TrapPanel({ token, onOpenToken }: { token: Token; onOpenToken: (ca: string, chain?: Chain) => void }) {
  const items = trapCheck(token);
  const by = (l: TrapLevel) => items.filter((i) => i.level === l);
  const og = token.trap?.clone ? token.trap.og : undefined;
  const src = token.trap?.source === "live" ? "Live parțial (RugCheck + DexScreener)" : token.trap ? "Demo (date generate)" : "Fără date";
  return (
    <div className="trap">
      <div className="trap-head">
        <b>Trap Check · {token.symbol}</b>
        <span className="dim">{src}</span>
        {og && <button className="btn sm" onClick={() => onOpenToken(og.ca, og.chain)}>Deschide OG {og.symbol}</button>}
      </div>
      <div className="trap-grid">
        {GROUPS.map(([l, name]) => (
          <section key={l} className={`trap-col ${l}`} aria-label={name}>
            <h4>{name} <span className="num">{by(l).length}</span></h4>
            <ul>{by(l).map((i: TrapItem) => <li key={i.key} className="num">{l === "na" ? i.label : i.fact}</li>)}</ul>
            {!by(l).length && <p className="dim">—</p>}
          </section>
        ))}
      </div>
    </div>
  );
}
