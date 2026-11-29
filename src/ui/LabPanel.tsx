// Laborator Auto-Paper: comutatorul (doar DEMO), statisticile pe registrul lui, propunerile de reguli și ultimele decizii.
// Nimic de aici nu atinge cele 50 de cazuri ale utilizatorului.

import { Bot, Undo2 } from "lucide-react";
import type { Rule, Settings } from "../domain/types";
import { fmtPct, fmtUsd } from "../domain/rules";
import { DROP_TOP, type EdgeStats } from "../domain/validation";
import { LAB, labProposals, labReport, type LabState } from "../domain/autoPaper";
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
  return (
    <div className="lab">
      <div className="lab-head">
        <span className="lab-title"><Bot size={13} strokeWidth={2} aria-hidden /> Laborator Auto-Paper</span>
        <button className={`lab-toggle ${lab.on ? "on" : ""}`} role="switch" aria-checked={lab.on} onClick={() => onToggle(!lab.on)}>
          Auto-Paper: {lab.on ? "ON" : "OFF"}
        </button>
        <span className="dim small">${LAB.sizeUsd}/intrare din ${LAB.bankrollUsd} notional · max {LAB.maxOpen} deschise · nu intră pe blocaj sau Trap roșu</span>
      </div>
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
          ? <p className="dim small">Eșantion insuficient: <span className="num">{adv.n} / {adv.need}</span> cazuri închise. Sub prag, orice „tipar” e zgomot.</p>
          : adv.proposals.length === 0
            ? <p className="dim small">Pe <span className="num">{adv.n}</span> cazuri, nicio ipoteză nu crește media cu cel puțin {LAB.minAffected} cazuri afectate și {LAB.minKept} păstrate.</p>
            : adv.proposals.map((p) => (
              <div key={p.id} className="lab-prop">
                <div>
                  <b>{p.title}</b>
                  <span className="dim small"> {p.change}</span>
                  <div className="num small">
                    medie <span className={tone(p.before.meanUsd)}>{usd(p.before.meanUsd)}</span> → <span className={tone(p.after.meanUsd)}>{usd(p.after.meanUsd)}</span>
                    <span className="dim"> · fără top {DROP_TOP} {usd(p.before.meanExTopUsd)} → {usd(p.after.meanExTopUsd)} · {p.affected} cazuri refuzate, {p.after.n} păstrate</span>
                  </div>
                </div>
                <button className="btn-ghost small" onClick={() => onApply(p.id)} title="Schimbă regulile tale. Se poate anula.">Aplică regula</button>
              </div>
            ))}
        <p className="dim small">Testul e pe aceleași cazuri pe care s-a găsit tiparul: confirmă-l pe cazuri noi înainte să-l crezi.</p>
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
