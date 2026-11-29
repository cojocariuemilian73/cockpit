// Laborator Auto-Paper: comutatorul (doar DEMO), statisticile pe registrul lui, propunerile de reguli și ultimele decizii.
// Nimic de aici nu atinge cele 50 de cazuri ale utilizatorului.

import { Bot, Undo2 } from "lucide-react";
import type { Rule, Settings } from "../domain/types";
import { fmtPct, fmtUsd } from "../domain/rules";
import { DROP_TOP, EDGE_MIN_CASES, type EdgeStats } from "../domain/validation";
import { LAB, labHypotheses, labProgress, labProposals, labReport, type LabState } from "../domain/autoPaper";
import { NA } from "../domain/labels";

const usd = (v: number | null) => (v === null || !Number.isFinite(v) ? NA : `${v >= 0 ? "+" : "−"}${fmtUsd(Math.abs(v))}`);
const tone = (v: number | null) => (v === null ? "dim" : v > 0.005 ? "pos" : v < -0.005 ? "neg" : "");
const hhmm = (t: number) => new Date(t).toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit" });

function Stat({ label, s }: { label: string; s: EdgeStats }) {
  return (
    <tr>
      <td>{label}</td>
      <td className="num r">{s.n}</td>
      <td className="num r">{s.n ? `${s.wins}/${s.n}` : "—"}</td>
      <td className={`num r ${tone(s.meanUsd)}`}>{usd(s.meanUsd)}</td>
      <td className={`num r ${tone(s.meanExTopUsd)}`}>{usd(s.meanExTopUsd)}</td>
    </tr>
  );
}

export function LabPanel({ lab, rules, settings, onToggle, onApply, onUndo }: {
  lab: LabState; rules: Rule[]; settings: Settings;
  onToggle: (on: boolean) => void; onApply: (id: string) => void; onUndo: () => void;
}) {
  const r = labReport(lab);
  const adv = labProposals(lab, rules, settings);
  const recent = [...lab.log].reverse().slice(0, 6);
  const prog = labProgress(lab);
  const hyp = labHypotheses(rules, settings);
  return (
    <div className="lab">
      <div className="lab-head">
        <span className="lab-title"><Bot size={13} strokeWidth={2} aria-hidden /> Laborator Auto-Paper</span>
        <button className={`lab-toggle ${lab.on ? "on" : ""}`} role="switch" aria-checked={lab.on} onClick={() => onToggle(!lab.on)}>
          Auto-Paper: {lab.on ? "ON" : "OFF"}
        </button>
        <span className="dim small">${LAB.sizeUsd}/intrare din ${LAB.bankrollUsd} notional · max {LAB.maxOpen} deschise · nu intră pe blocaj sau Trap roșu</span>
      </div>
      <div className={`lab-progress ${prog.ready ? "ready" : ""}`}>
        <span className="num"><span className="dim">Spre propuneri: </span><b>{Math.min(prog.n, prog.need)} / {prog.need}</b> cazuri închise{prog.n > prog.need && <span className="dim"> ({prog.n} în total)</span>}</span>
        <span className="dim small">{prog.ready ? "propunerile sunt deblocate" : `încă ${prog.need - prog.n} până la propuneri`}</span>
        <div className="edge-bar" role="progressbar" aria-valuemin={0} aria-valuemax={prog.need} aria-valuenow={Math.min(prog.n, prog.need)} aria-label="Cazuri închise până la propuneri"><i style={{ width: `${prog.pct}%` }} /></div>
      </div>
      <ul className="lab-hyp" aria-label="Ipoteze evaluate">
        {hyp.map((h) => <li key={h.id}><span className={`hyp-st hyp-${h.state === "aplicată" ? "on" : h.state === "evaluată" ? "eval" : "off"}`}>{h.state}</span> {h.label}</li>)}
      </ul>
      <p className="lab-honest">
        Hârtie pe date gratuite: fără sandwich, fără alunecarea extremă din congestie. Snipe 30 s și bundle real sunt adesea N/A. Rezultatul de aici e un optimist maxim, nu o promisiune.
      </p>
      <dl className="edge-stats lab-stats">
        <div><dt>Cazuri închise</dt><dd className="num">{r.stats.n}</dd></div>
        <div><dt>Deschise</dt><dd className="num">{r.open}</dd></div>
        <div><dt>Medie / caz</dt><dd className={`num ${tone(r.stats.meanUsd)}`}>{usd(r.stats.meanUsd)}</dd></div>
        <div title={`Fără cele mai bune ${DROP_TOP} câștiguri. N/A sub ${DROP_TOP + 1} cazuri.`}><dt>Fără top {DROP_TOP}</dt><dd className={`num ${tone(r.stats.meanExTopUsd)}`}>{usd(r.stats.meanExTopUsd)}</dd></div>
        <div title={`${lab.refused} refuzuri din ${lab.entered + lab.refused} decizii`}><dt>Refuz frână</dt><dd className="num">{r.refusalPct === null ? NA : fmtPct(r.refusalPct).replace("+", "")}</dd></div>
      </dl>
      <table className="grid edge-split">
        <thead><tr><th>defalcare</th><th className="r">cazuri</th><th className="r">câștigate</th><th className="r">medie</th><th className="r">fără top {DROP_TOP}</th></tr></thead>
        <tbody>{r.bySetup.map((g) => <Stat key={g.key} label={g.label} s={g.stats} />)}</tbody>
      </table>

      <section className="lab-props" aria-label="Propuneri de reguli">
        <h4>Propuneri de reguli</h4>
        {lab.undo && (
          <p className="lab-undo">Aplicat: <b>{lab.undo.label}</b> <button className="btn-ghost small" onClick={onUndo}><Undo2 size={12} strokeWidth={2} aria-hidden /> Anulează</button></p>
        )}
        {adv.status === "insuficient"
          ? <p className="dim small">Eșantion insuficient: sub {adv.need} cazuri închise, orice „tipar” e zgomot. Nicio propunere încă.</p>
          : adv.proposals.length === 0
            ? <p className="dim small">Pe <span className="num">{adv.n}</span> cazuri, nicio ipoteză nu crește media cu cel puțin {LAB.minAffected} cazuri afectate și {LAB.minKept} păstrate.</p>
            : adv.proposals.map((p) => (
              <div key={p.id} className="lab-prop">
                <div>
                  <b>{p.title}</b>
                  <span className="dim small"> {p.change}</span>
                  <dl className="lab-evidence">
                    <div><dt>media înainte</dt><dd className={`num ${tone(p.before.meanUsd)}`}>{usd(p.before.meanUsd)}</dd></div>
                    <div><dt>media după</dt><dd className={`num ${tone(p.after.meanUsd)}`}>{usd(p.after.meanUsd)}</dd></div>
                    <div><dt>fără top {DROP_TOP}</dt><dd className="num">{usd(p.before.meanExTopUsd)} → {usd(p.after.meanExTopUsd)}</dd></div>
                    <div><dt>cazuri afectate</dt><dd className="num">{p.affected} din {p.before.n}</dd></div>
                  </dl>
                  <p className="lab-insample">Testată pe aceleași {p.before.n} cazuri din care a ieșit: poate fi potrivire pe trecut.</p>
                </div>
                <button className="btn-ghost small" onClick={() => onApply(p.id)} title="Schimbă regulile tale. Se poate anula.">Aplică regula</button>
              </div>
            ))}
        <p className="dim small">Nimic nu se aplică singur: „Aplică regula” schimbă regulile tale doar la clic, iar „Anulează” le readuce exact. Cele {EDGE_MIN_CASES} de cazuri ale tale nu se ating.</p>
      </section>

      {recent.length > 0 && (
        <ul className="lab-log" aria-label="Ultimele decizii Auto-Paper">
          {recent.map((e) => (
            <li key={e.id} className={`lab-ev lab-${e.kind === "închis" ? "closed" : e.kind === "intrat" ? "in" : "no"}`}>
              <span className="num dim">{hhmm(e.at)}</span> <b>{e.symbol}</b> {e.kind}
              <span className="dim"> · {e.reason}</span>
              {e.pnlUsd !== undefined && <span className={`num ${tone(e.pnlUsd)}`}> {usd(e.pnlUsd)}</span>}
              {e.snap && <span className="dim num"> · {e.snap.move} · Trap N/A {e.snap.trapNa}/6</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
