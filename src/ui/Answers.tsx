import { ShieldCheck, ShieldAlert, ShieldX, Activity, MessageCircle } from "lucide-react";
import type { Check, Token, Tweet } from "../domain/types";
import type { RiskView } from "../domain/risk";
import { contractVerdict, suddenMove, traction, xSignal } from "../domain/signals";
import { DEMO, NA } from "../domain/labels";

/** Trei răspunsuri care se citesc în sub 2 secunde: e sigur contractul, cine apasă acum, vorbește cineva despre el. */
export function Answers({ token, checks, risk, tweets, now, j7 = false }: { token: Token; checks: Check[]; risk: RiskView | null; tweets: Tweet[] | null; now: number; j7?: boolean }) {
  const v = risk ? contractVerdict(token, checks, risk) : null;
  const tr = traction(token);
  const jump = suddenMove(token);
  const x = tweets ? xSignal(tweets, token, now) : null;
  const ShieldIcon = v?.level === "curat" ? ShieldCheck : v?.level === "pericol" ? ShieldX : ShieldAlert;
  const share = tr.buyShare === null ? null : Math.round(tr.buyShare * 100);

  return (
    <div className="answers" role="group" aria-label="Rezumatul tokenului">
      <div className={`ans ans-${v?.level ?? "atentie"}`} title={v?.reason}>
        <ShieldIcon size={15} strokeWidth={2} aria-hidden />
        <div className="ans-txt">
          <span className="ans-q">Contract</span>
          <b>{v?.label ?? NA}</b>
          {/* explicația lungă stă în tooltip; la vedere rămâne doar verdictul */}
          {!v && <span className="ans-why">se evaluează</span>}
        </div>
      </div>

      <div className={`ans ans-tr-${tr.tone}`}>
        <Activity size={15} strokeWidth={2} aria-hidden />
        <div className="ans-txt">
          <span className="ans-q">Tracțiune 5m</span>
          <b>{tr.label}</b>
          {jump && (
            <span className={`jump jump-${jump.dir} ${jump.conflict ? "jump-conflict" : ""}`}
              title={`${jump.dir === "down" ? "Cădere" : "Salt"} brusc: ${jump.pct > 0 ? "+" : "−"}${Math.abs(jump.pct).toLocaleString("ro-RO", { maximumFractionDigits: 1 })}% în 5 min${jump.conflict ? `, deși ${tr.label.toLowerCase()}` : ""}`}>
              {jump.dir === "down" ? "▼" : "▲"} <span className="num">{jump.pct > 0 ? "+" : "−"}{Math.abs(jump.pct).toLocaleString("ro-RO", { maximumFractionDigits: 0 })}%</span>
            </span>
          )}
          <span className="ans-why num">
            {tr.buyShare === null && !tr.buys ? NA : <><span className="pos">{tr.buys} C</span> · <span className="neg">{tr.sells} V</span></>}
          </span>
        </div>
        {share !== null && (
          <span className="tr-bar" role="img" aria-label={`${share}% cumpărători`}><i style={{ width: `${share}%` }} /></span>
        )}
      </div>

      <div className={`ans ans-x-${x?.label ?? "Liniște"}`}>
        <MessageCircle size={15} strokeWidth={2} aria-hidden />
        <div className="ans-txt">
          <span className="ans-q">Semnal X{j7 ? " · J7" : x?.demo ? ` · ${DEMO}` : ""}</span>
          <b>{x?.label ?? "…"}</b>
          <span className="ans-why num">{x ? `${x.mentions} mențiuni / 60 min · ${x.kols} KOL` : "se încarcă"}</span>
        </div>
      </div>
    </div>
  );
}
