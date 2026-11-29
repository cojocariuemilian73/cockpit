import { FlaskConical } from "lucide-react";
import type { BrakeEvent, Mode, Trade } from "../domain/types";
import { fmtPct, fmtUsd } from "../domain/rules";
import { DROP_TOP, EDGE_MIN_CASES, edgeReport, type EdgeGroup, type EdgeStats, type EdgeStatus } from "../domain/validation";
import { brakeImpact, setupJournal } from "../domain/journal";
import { DEMO, NA } from "../domain/labels";
import type { StressScenario } from "../store/cockpit";

const STATUS: Record<EdgeStatus, string> = { insuficient: "Eșantion insuficient", trece: "Trece regula", "nu trece": "Nu trece regula" };

const usd = (v: number | null) => (v === null || !Number.isFinite(v) ? NA : `${v >= 0 ? "+" : "−"}${fmtUsd(Math.abs(v))}`);
const pct = (v: number | null) => (v === null || !Number.isFinite(v) ? NA : fmtPct(v));
const tone = (v: number | null) => (v === null ? "dim" : v > 0.005 ? "pos" : v < -0.005 ? "neg" : "");

const STRESS: { k: StressScenario; label: string; title: string }[] = [
  { k: "lossStreak", label: "Serie de pierderi", title: "Adaugă pierderi la rând (marcate stres): Anti-Tilt și cooldown trebuie să pornească" },
  { k: "recovery", label: "Revenire", title: "Adaugă un câștig: seria de pierderi revine la 0" },
  { k: "pump", label: "Pump ×2,2", title: "Prețul tokenului ales se dublează: 2x Auto-Breakeven și TP vând singure" },
  { k: "dump", label: "Dump −40%", title: "Prețul tokenului ales scade: stopul închide poziția" },
  { k: "missingData", label: "Date lipsă / 429", title: "Tokenul pierde lichiditatea, holderii și autoritățile; lumânările răspund cu 429 timp de 60 s" },
  { k: "restoreData", label: "Restabilește", title: "Readuce datele tokenului și oprește pana simulată" },
];

function Row({ g }: { g: EdgeGroup }) {
  const s = g.stats;
  return (
    <tr>
      <td>{g.label}</td>
      <td className="num r">{s.n}</td>
      <td className="num r">{s.n ? `${s.wins}/${s.n}` : "—"}</td>
      <td className={`num r ${tone(s.meanUsd)}`}>{usd(s.meanUsd)}</td>
      <td className={`num r ${tone(s.meanExTopUsd)}`}>{usd(s.meanExTopUsd)}</td>
    </tr>
  );
}

function Edge({ s, status, left }: { s: EdgeStats; status: EdgeStatus; left: number }) {
  const fill = Math.min(100, (s.n / EDGE_MIN_CASES) * 100);
  return (
    <div className={`edge edge-${status === "trece" ? "ok" : status === "nu trece" ? "bad" : "wait"}`}>
      <div className="edge-cases">
        <span className="dim">Cazuri DEMO închise</span>
        <b className="num">{s.n} / {EDGE_MIN_CASES}</b>
        <div className="edge-bar" role="progressbar" aria-valuemin={0} aria-valuemax={EDGE_MIN_CASES} aria-valuenow={s.n} aria-label="Cazuri până la prag"><i style={{ width: `${fill}%` }} /></div>
      </div>
      <dl className="edge-stats">
        <div><dt>Medie / caz</dt><dd className={`num ${tone(s.meanUsd)}`}>{usd(s.meanUsd)}</dd></div>
        <div title={`Fără cele mai bune ${DROP_TOP} câștiguri (${s.dropped} scoase). N/A sub ${DROP_TOP + 1} cazuri.`}><dt>Fără top {DROP_TOP}</dt><dd className={`num ${tone(s.meanExTopUsd)}`}>{usd(s.meanExTopUsd)}{s.meanExTopPct !== null && <span className="dim"> {pct(s.meanExTopPct)}</span>}</dd></div>
      </dl>
      <p className="edge-verdict"><b>{STATUS[status]}</b>{status === "insuficient" && <span className="dim"> · încă {left} cazuri; până atunci rezultatul nu dovedește nimic</span>}{status === "nu trece" && <span className="dim"> · fără vârfuri, media e ≤ 0: fără bani reali</span>}{status === "trece" && <span className="dim"> · pasul următor: o probă mică, aprobată de tine</span>}</p>
    </div>
  );
}

/** Validarea pe hârtie + jurnalul pe setup + scenariile de stres (doar DEMO). */
export function Validation({ trades, brakeLog, bankrollUsd, mode, pro, onStress }: { trades: Trade[]; brakeLog: BrakeEvent[]; bankrollUsd: number; mode: Mode; pro: boolean; onStress: (k: StressScenario) => void }) {
  const r = edgeReport(trades);
  const rows = setupJournal(trades, brakeLog, bankrollUsd);
  const imp = brakeImpact(trades);
  return (
    <div className="validation">
      <Edge s={r.stats} status={r.status} left={r.left} />
      {!pro && <p className="why">Regula: abia după {EDGE_MIN_CASES} de cazuri pe hârtie știi ceva. Scoatem cele mai bune {DROP_TOP} câștiguri pentru că norocul vine des în câteva trade-uri mari; dacă media rămâne pozitivă și fără ele, ai un avantaj, nu doar noroc.</p>}
      {r.leak && <p className="leak">Unde se strică media: <b>{r.leak.label}</b> · <span className="num neg">{usd(r.leak.totalUsd)}</span> din {r.leak.n} cazuri.</p>}
      <table className="grid edge-split">
        <thead><tr><th>defalcare</th><th className="r">cazuri</th><th className="r">câștigate</th><th className="r">medie</th><th className="r">fără top {DROP_TOP}</th></tr></thead>
        <tbody>
          {r.bySetup.map((g) => <Row key={g.key} g={g} />)}
          {r.byBrake.map((g) => <Row key={g.key} g={g} />)}
          {r.byExit.length > 0 && <tr className="split-head"><td colSpan={5}>după ieșire</td></tr>}
          {r.byExit.map((g) => <Row key={g.key} g={g} />)}
        </tbody>
      </table>
      <div className="stress" aria-label="Scenarii de stres DEMO">
        <span className="stress-head"><FlaskConical size={13} strokeWidth={2} aria-hidden /> Stres <span className="tag-demo">{DEMO}</span></span>
        {mode === "demo"
          ? STRESS.map((x) => <button key={x.k} className="btn-ghost small" title={x.title} onClick={() => onStress(x.k)}>{x.label}</button>)
          : <span className="dim small">Scenariile de stres merg doar în DEMO.</span>}
      </div>
      {rows.length > 0 && (
        <table className="grid journal">
          <thead><tr><th>setup · mărime · frână</th><th className="r">trade-uri</th><th className="r">câștigate</th><th className="r">medie</th><th className="r">rezultat</th><th className="r" title="Blocate de frână sau abandonate după avertisment">oprite</th></tr></thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.key}>
                <td>{x.move === "spike" ? "spike" : "normală"} · {x.size} · <span className={x.brake === "cu frână" ? "warn-t" : "dim"}>{x.brake}</span></td>
                <td className="num r">{x.trades}</td>
                <td className="num r">{x.closed ? `${x.wins}/${x.closed}` : "—"}</td>
                <td className="num r">{pct(x.avgPnlPct)}</td>
                <td className={`num r ${tone(x.closed ? x.pnlUsd : null)}`}>{x.closed ? usd(x.pnlUsd) : "—"}</td>
                <td className="num r dim">{x.stopped || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {imp.overridden.n > 0 && <p className="lesson-note">Peste frână: <span className={`num ${tone(imp.overridden.pnlUsd)}`}>{usd(imp.overridden.pnlUsd)}</span> din {imp.overridden.n} · fără frână: <span className={`num ${tone(imp.clean.pnlUsd)}`}>{usd(imp.clean.pnlUsd)}</span> din {imp.clean.n}.</p>}
      <p className="dim small">Cazurile LIVE și cele din scenariile de stres nu intră în validare.</p>
    </div>
  );
}
