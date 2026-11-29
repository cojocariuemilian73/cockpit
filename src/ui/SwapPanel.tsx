import { useEffect, useRef, useState } from "react";
import { Lock, ShieldAlert, ShieldCheck } from "lucide-react";
import type { Chain, Check, Mode, Preset, Settings, SessionView, ThesisTag, Token, Trade } from "../domain/types";
import { countWords, fmtPct, fmtUsd } from "../domain/rules";
import type { BrakeAction, BrakeFix, BuyView } from "../domain/brake";
import type { RiskView } from "../domain/risk";
import { PRESETS } from "../domain/defaults";
import { markToMarket, positionValue } from "../execution/executor";
import { NATIVE } from "../data/market";
import { NA } from "../domain/labels";
import { NATIVE_PRESETS, type Draft, type PendingBuy } from "../store/cockpit";
import { fmtPrice } from "./TokenStrip";
import { amountPresets, guideSteps, holdMs, plainWhy, sizeModeOf, uiModeOf, visiblePresets, type UiMode } from "../domain/guide";

const TAGS: ThesisTag[] = ["narativă", "momentum", "smart money", "revenire", "altceva"];
const ACTION: Record<BrakeAction, string> = { proceed: "Poți intra", confirm: "Confirmă conștient", reduce: "Redu miza", wait: "Așteaptă" };
const PRESET_ORDER: Preset[] = ["turbo", "normal", "safe", "advanced"];

let nonceSeq = 0;
const nextNonce = () => `${Date.now().toString(36)}-${++nonceSeq}`;

/** Buton „ține apăsat”: fricțiune intenționată. Un singur declanșator per apăsare (nonce nou de fiecare dată). */
function HoldButton({ enabled, holdMs, tone, onConfirm, children }: { enabled: boolean; holdMs: number; tone: "buy" | "brake"; onConfirm: () => void; children: React.ReactNode }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<number>();
  const start = () => {
    if (!enabled || holding) return;
    setHolding(true);
    timer.current = window.setTimeout(() => { setHolding(false); onConfirm(); }, holdMs);
  };
  const cancel = () => { window.clearTimeout(timer.current); setHolding(false); };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => { if (!enabled) cancel(); }, [enabled]);
  return (
    <button
      className={`hold hold-${tone} ${holding ? "holding" : ""}`}
      disabled={!enabled}
      style={{ ["--hold" as string]: `${holdMs}ms` }}
      onPointerDown={start} onPointerUp={cancel} onPointerLeave={cancel}
      onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !e.repeat) { e.preventDefault(); start(); } }}
      onKeyUp={(e) => { if (e.key === "Enter" || e.key === " ") cancel(); }}
      onClick={(e) => e.preventDefault()}
    >
      <span className="hold-fill" aria-hidden />
      <span className="hold-text">{children}</span>
    </button>
  );
}

function RiskMeter({ risk }: { risk: RiskView }) {
  const lvl = risk.score >= 7 ? "hi" : risk.score >= 4 ? "mid" : "lo";
  return (
    <div className="risk" title={risk.reasons.join(" · ") || "Nimic semnalat"}>
      <span className="risk-label">Risc</span>
      <div className={`risk-cells risk-${lvl}`} role="meter" aria-valuemin={1} aria-valuemax={10} aria-valuenow={risk.score} aria-label={`Scor de risc ${risk.score} din 10`}>
        {Array.from({ length: 10 }, (_, i) => <i key={i} className={i < risk.score ? "on" : ""} />)}
      </div>
      <span className={`risk-num num risk-${lvl}`}>{risk.score}/10</span>
    </div>
  );
}

interface Props {
  token: Token;
  /** selectează alt token (OG-ul unei clone), fără cumpărare */
  onOpenToken: (ca: string, chain?: Chain) => void;
  chain: Chain;
  nativeUsd: number;
  draft: Draft;
  session: SessionView;
  mode: Mode;
  settings: Settings;
  buy: BuyView;
  confirm: PendingBuy | null;
  sellConfirm: string | null;
  openTrades: Trade[];
  thesisRef: React.RefObject<HTMLTextAreaElement>;
  onDraft: (p: Partial<Draft>) => void;
  onSettings: (p: Partial<Settings>) => void;
  onPreset: (p: Preset) => void;
  onBuy: (nonce: string, snapshotPrice: number) => void;
  onConfirm: (id: string) => void;
  onCancel: () => void;
  onSell: (pct: number, confirmed?: boolean) => void;
  onCancelSell: () => void;
  onRules: () => void;
  onMode: (m: Mode) => void;
  onConnect: () => void;
  /** starea LIVE (wallet, Kill-Switch, plafoane, tranzacții în zbor); lipsă în DEMO */
  liveBar?: React.ReactNode;
  liveReady: boolean;
  bankrollUsd: number;
  onUiMode: (m: UiMode) => void;
  detailsOpen: boolean;
  onDetails: (open: boolean) => void;
}

function Advanced({ settings, sym, onSettings }: { settings: Settings; sym: string; onSettings: (p: Partial<Settings>) => void }) {
  const num = (v: string, f: (n: number) => void) => { const n = parseFloat(v); if (Number.isFinite(n) && n >= 0) f(n); };
  return (
    <div className="quick">
      <label>Slip <input className="in num xs" type="number" step={0.5} min={0} value={settings.slippageBps / 100} onChange={(e) => num(e.target.value, (n) => onSettings({ slippageBps: Math.round(n * 100) }))} aria-label="Alunecare maximă, procent" />%</label>
      <label>Prio <input className="in num xs wide" type="number" step={0.0005} min={0} value={settings.priorityFeeSol} onChange={(e) => num(e.target.value, (n) => onSettings({ priorityFeeSol: n }))} aria-label={`Taxă de prioritate în ${sym}`} /></label>
      <label>Spike ≥ <input className="in num xs" type="number" step={10} min={5} value={settings.spikePct} onChange={(e) => num(e.target.value, (n) => onSettings({ spikePct: Math.max(5, n) }))} aria-label="Pragul de spike pe 5 minute, procent" />%</label>
    </div>
  );
}

/** Regulile evaluate separat de cele fără date: o valoare lipsă nu e nici „respectată”, nici „în atenție”. */
function Checks({ checks, onRules }: { checks: Check[]; onRules: () => void }) {
  const evaluated = checks.filter((c) => c.status !== "unknown");
  const na = checks.filter((c) => c.status === "unknown");
  const pass = evaluated.filter((c) => c.status === "pass").length;
  return (
    <div className="checks">
      <ul>
        {evaluated.filter((c) => c.status !== "pass").map((c) => (
          <li key={c.ruleId} className={`chk chk-${c.status}`}><span className="ell">{c.label}</span><span className="num">{c.actual}</span></li>
        ))}
      </ul>
      {na.length > 0 && <p className="chk-na"><b>{NA}</b> {na.map((c) => c.label.split(/ [≥≤]/)[0]).join(", ")}</p>}
      <button className="chk-more" onClick={onRules}>{pass} din {evaluated.length} evaluate respectate{na.length ? ` · ${na.length} ${NA}` : ""} · editează regulile</button>
    </div>
  );
}

const FIX_BUTTON: Partial<Record<BrakeFix["kind"], string>> = { demo: "Treci în DEMO", reduce: "Redu mărimea", thesis: "Scrie teza", amount: "Alege suma", connect: "Conectează", slippage: "Safe", og: "Deschide OG" };

/** O singură linie de rezolvare: textul + butonul care face pasul, când există unul. */
function Fix({ fix, onAct }: { fix: BrakeFix; onAct: (k: BrakeFix["kind"]) => void }) {
  const label = FIX_BUTTON[fix.kind];
  return (
    <p className={`fix fix-${fix.kind}`}>
      <span>{fix.text}</span>
      {label && <button className="fix-btn" onClick={() => onAct(fix.kind)}>{label}</button>}
    </p>
  );
}

export function SwapPanel(p: Props) {
  const { draft: d, session, token, buy } = p;
  const dec = buy.decision;
  const sym = NATIVE[p.chain].symbol;
  const limit = d.orderType === "limit";
  const words = countWords(d.thesis);
  const closed = session.state !== "active";
  const q = buy.quote;
  const blocked = dec.severity === "block";

  function fixAction(k: BrakeFix["kind"]) {
    if (k === "demo") p.onMode("demo");
    else if (k === "connect") p.onConnect();
    else if (k === "og") { const og = p.token.trap?.og; if (og) p.onOpenToken(og.ca, og.chain); }
    else if (k === "slippage") p.onPreset("safe");
    else if (k === "amount") p.onDraft({ amount: String(NATIVE_PRESETS[p.chain][0]) });
    else if (k === "reduce") {
      const max = Math.floor((buy.capUsd / p.nativeUsd) * 1000) / 1000;
      p.onDraft({ amount: String(Math.min(NATIVE_PRESETS[p.chain][0], max) || max) });
    } else if (k === "thesis") {
      p.onDetails(true);
      window.setTimeout(() => p.thesisRef.current?.focus(), 30);
    }
  }
  const c = p.confirm && p.confirm.tokenId === token.id ? p.confirm : null;

  const position = p.openTrades.reduce((acc, t) => ({ size: acc.size + t.sizeUsd, pnl: acc.pnl + markToMarket(t, token.priceUsd), value: acc.value + positionValue(t, token.priceUsd) }), { size: 0, pnl: 0, value: 0 });
  const sellConfirming = p.sellConfirm === token.id;
  const preset = p.settings.preset;
  const mode = uiModeOf(p.settings);
  const pro = mode === "pro";
  const sizeMode = pro ? sizeModeOf(p.settings) : "fix";
  const amounts = amountPresets(sizeMode, NATIVE_PRESETS[p.chain], p.bankrollUsd, p.nativeUsd);
  const steps = pro ? [] : guideSteps(buy, words, session.minThesisWords);
  const why = pro ? null : plainWhy(dec);

  return (
    <section className="swap" aria-label="Execuție">
      {p.liveBar}
      <div className="side-switch" role="radiogroup" aria-label="Direcție">
        <button role="radio" aria-checked={d.side === "buy"} className="buy" onClick={() => p.onDraft({ side: "buy" })}>BUY</button>
        <button role="radio" aria-checked={d.side === "sell"} className="sell" onClick={() => p.onDraft({ side: "sell" })}>SELL</button>
        <button role="switch" aria-checked={pro} className="mode-tgl" onClick={() => p.onUiMode(pro ? "ghidat" : "pro")}
          title={pro ? "Mod Pro: presete în %, Turbo/Advanced, ordine limită, date dense. Apasă pentru Ghidat." : "Mod Ghidat: pași și explicații, doar Normal/Safe. Apasă pentru Pro. Pozițiile și jurnalul rămân."}>
          {pro ? "Pro" : "Ghidat"}
        </button>
      </div>

      {d.side === "sell" ? (
        <div className="sell-box">
          {p.openTrades.length ? (
            <>
              <div className="kv-row"><span className="dim">Poziție {token.symbol}</span><span className="num">{fmtUsd(position.value)}</span></div>
              <div className="kv-row"><span className="dim">PnL</span><span className={`num ${position.pnl >= 0 ? "pos" : "neg"}`}>{fmtPct((position.pnl / position.size) * 100)} · {position.pnl >= 0 ? "+" : "−"}{fmtUsd(Math.abs(position.pnl))}</span></div>
              {sellConfirming ? (
                <div className="sell-confirm" role="alertdialog" aria-label="Confirmă Sell 100%">
                  <p>Poziție mare: vinzi tot, ≈ <b className="num">{fmtUsd(position.value)}</b>?</p>
                  <div className="row-gap">
                    <button className="amt sell strong" onClick={() => p.onSell(100, true)} autoFocus>Da, Sell 100%</button>
                    <button className="btn-ghost small" onClick={p.onCancelSell}>Nu</button>
                  </div>
                </div>
              ) : (
                <div className="amts three">
                  {[25, 50, 100].map((pct) => <button key={pct} className="amt sell" onClick={() => p.onSell(pct)}>{pct}%</button>)}
                </div>
              )}
              <p className="note">Vânzarea nu are frână și nu cere teză. Doar Sell 100% pe o poziție mare cere o confirmare.</p>
            </>
          ) : <p className="note">Nu ai o poziție deschisă pe {token.symbol}.</p>}
        </div>
      ) : (
        <>
          <div className="seg presets" role="radiogroup" aria-label="Presetare de execuție">
            {visiblePresets(mode, PRESET_ORDER).map((k) => (
              <button key={k} role="radio" aria-checked={preset === k} onClick={() => p.onPreset(k)} title={k === "advanced" ? "Alunecare, prioritate și pragul de spike, la alegere" : PRESETS[k].hint}>
                {k === "advanced" ? "Advanced" : PRESETS[k].label}
              </button>
            ))}
          </div>
          {pro && preset === "advanced" && <Advanced settings={p.settings} sym={sym} onSettings={p.onSettings} />}

          <div className="row-between">
            {pro ? (
              <div className="seg xs" role="radiogroup" aria-label="Tip ordin">
                <button role="radio" aria-checked={!limit} onClick={() => p.onDraft({ orderType: "market" })}>Piață</button>
                <button role="radio" aria-checked={limit} onClick={() => p.onDraft({ orderType: "limit" })}>Limită</button>
              </div>
            ) : (
              <ol className="steps" aria-label="Pașii intrării">
                {steps.map((st, i) => (
                  <li key={st.key} className={`st-${st.state}`} title={`${st.label}: ${st.hint}`} aria-label={`${st.label}: ${st.state === "ok" ? "îndeplinit" : st.state === "warn" ? "atenție" : "blochează"}, ${st.hint}`}>
                    <span className="num" aria-hidden>{st.state === "ok" ? "✓" : st.state === "warn" ? "!" : "×"}</span>{st.label}
                  </li>
                ))}
              </ol>
            )}
            {limit && (
              <label className="inline">≤ <input className="in num xs wide" inputMode="decimal" value={d.limitPrice} placeholder={(token.priceUsd * 0.85).toPrecision(3)}
                onChange={(e) => p.onDraft({ limitPrice: e.target.value })} aria-label="Preț limită în dolari" /> $</label>
            )}
            <div className="toggles">
              <button role="switch" aria-checked={d.autoTp} className="tgl" onClick={() => p.onDraft({ autoTp: !d.autoTp })} title={`Vinde automat ${session.exit.partialPct}% la +${session.exit.tpPct}%, apoi trailing ${session.exit.trailPct}%.`}><i aria-hidden /> TP</button>
              <button role="switch" aria-checked={d.auto2x} className="tgl" onClick={() => p.onDraft({ auto2x: !d.auto2x })} title="2x Auto-Breakeven: la ≥ 2× intrarea vinde 50% și restul devine moonbag cu stop la intrare"><i aria-hidden /> 2x</button>
            </div>
          </div>

          <div className="amts">
            {amounts.map((a, i) => {
              const over = a.usd > buy.capUsd + 0.005;
              return (
                // în Ghidat, o sumă peste plafon nu se poate alege deloc
                <button key={a.label} className="amt" aria-pressed={d.amount === a.amount} disabled={closed || (!pro && over) || !(parseFloat(a.amount) > 0)}
                  title={over ? `Peste plafonul de acum (${fmtUsd(buy.capUsd)})` : `≈ ${fmtUsd(a.usd)} · tasta ${i + 1}`}
                  onClick={() => p.onDraft({ amount: a.amount })}>
                  {over && <Lock size={10} strokeWidth={2.25} aria-hidden />}{a.label}<kbd className="amt-k" aria-hidden>{i + 1}</kbd>
                </button>
              );
            })}
            {pro && (
              <button className="amt amt-mode" onClick={() => p.onSettings({ sizeMode: sizeMode === "pct" ? "fix" : "pct" })} title={sizeMode === "pct" ? "Presete în % din capital. Apasă pentru sume fixe." : "Presete fixe. Apasă pentru % din capital."}>
                {sizeMode === "pct" ? "%" : sym}
              </button>
            )}
          </div>
          <label className="amount-in">
            <input className="in num" inputMode="decimal" value={d.amount} onChange={(e) => p.onDraft({ amount: e.target.value })} aria-label={`Suma în ${sym}`} disabled={closed} />
            <span className="unit">{sym}</span>
            <span className="num dim">≈ {fmtUsd(q.sizeUsd)}</span>
            <span className="num dim cap">max {fmtUsd(buy.capUsd)}</span>
          </label>

          <p className="preview num" aria-live="polite" title={`Primești ≈ ${q.qty > 0 ? q.qty.toLocaleString("ro-RO", { maximumFractionDigits: q.qty >= 100 ? 0 : 4 }) : "0"} ${token.symbol} · preț de umplere ≈ ${fmtPrice(q.fillPrice)} (cu alunecarea maximă)`}>
            <span className={q.impactPct !== null && q.impactPct >= 1 ? "warn-t" : ""}>impact {q.impactPct === null ? NA : `${q.impactPct.toLocaleString("ro-RO", { maximumFractionDigits: 2 })}%`}</span>
            <span>net {fmtUsd(q.netUsd)}</span>
            <span>taxă {fmtUsd(q.feeUsd)}</span>
            {q.commissionUsd > 0 && <span>comision {fmtUsd(q.commissionUsd)}</span>}
          </p>

          <div className={`brake brake-${dec.severity}`}>
            <div className="brake-head">
              {dec.triggered ? <ShieldAlert size={13} strokeWidth={2} aria-hidden /> : <ShieldCheck size={13} strokeWidth={2} aria-hidden />}
              <b>Frâna</b>
              <span className={`brake-act act-${dec.recommendedAction}`}>{blocked ? "Blocat" : ACTION[dec.recommendedAction]}</span>
              {buy.risk && <RiskMeter risk={buy.risk} />}
            </div>
            {dec.facts.length > 0 && (
              <ul className={`facts ${blocked ? "blocked" : ""}`} aria-live="polite">
                {dec.facts.map((f) => <li key={f} className="num">{f}</li>)}
              </ul>
            )}
            {dec.fix && <Fix fix={dec.fix} onAct={fixAction} />}
            {why && (
              <details className="why-more">
                <summary>De ce?</summary>
                <p className="why">{why}</p>
              </details>
            )}
            <details className="brake-more" open={p.detailsOpen} onToggle={(e) => p.onDetails((e.target as HTMLDetailsElement).open)}>
              <summary>
                Teză și detalii
                {session.minThesisWords > 0 && <span className={`num count ${words >= session.minThesisWords ? "ok" : ""}`}>{Math.min(words, session.minThesisWords)}/{session.minThesisWords}</span>}
                {dec.reasons.length > dec.facts.length && <span className="dim">încă {dec.reasons.length - dec.facts.length}</span>}
              </summary>
              <label className="thesis">
                <span className="thesis-q">De ce intru aici?</span>
                <textarea ref={p.thesisRef} rows={2} value={d.thesis} disabled={closed} onChange={(e) => p.onDraft({ thesis: e.target.value })}
                  placeholder="ex.: a trecut de 30 min după migrare, lichiditatea crește" />
              </label>
              <div className="tags" role="radiogroup" aria-label="Tipul tezei">
                {TAGS.map((t) => <button key={t} role="radio" aria-checked={d.tag === t} className="tag" disabled={closed} onClick={() => p.onDraft({ tag: t })}>{t}</button>)}
              </div>
              {dec.reasons.length > dec.facts.length && <ul className="reasons">{dec.reasons.slice(dec.facts.length).map((r) => <li key={r}>{r}</li>)}</ul>}
              <Checks checks={buy.checks} onRules={p.onRules} />
            </details>
          </div>

          {c ? (
            <div className={`confirm confirm-${c.severity}`} role="alertdialog" aria-label="Confirmarea frânei">
              <p className="confirm-head"><b>Frâna cere confirmare</b> · {ACTION[c.recommendedAction]}</p>
              <ul>{c.reasons.slice(0, 4).map((r) => <li key={r}>{r}</li>)}</ul>
              <p className="dim small num">Confirmi la {fmtPrice(c.snapshotPrice)}. Dacă prețul se mișcă peste {p.settings.requotePct}%, ți se cere din nou.</p>
              <div className="row-gap">
                <button className="btn confirm-go" onClick={() => p.onConfirm(c.id)}>Confirm BUY {d.amount} {sym}</button>
                <button className="btn-ghost" onClick={p.onCancel} autoFocus>Renunț</button>
              </div>
            </div>
          ) : (
            <HoldButton enabled={!blocked} holdMs={holdMs(mode)} tone={dec.triggered ? "brake" : "buy"} onConfirm={() => p.onBuy(nextNonce(), dec.snapshotPrice)}>
              {blocked
                ? <><Lock size={13} strokeWidth={2.25} aria-hidden /> Cumpărare blocată</>
                : <>Ține apăsat: {limit ? "ordin limită" : "BUY"} <span className="num">{d.amount} {sym}</span>{dec.requiresConfirmation && " · cere confirmare"}</>}
            </HoldButton>
          )}
          {/* în LIVE, bara de stare de sus spune deja ce e conectat; aici doar când totul e gata */}
          {/* DEMO se vede deja în antet; aici rămâne doar avertismentul LIVE */}
          {p.mode === "live" && p.liveReady && <p className="paper">LIVE: tranzacțiile pleacă prin providerul configurat, după confirmarea din wallet.</p>}
        </>
      )}
    </section>
  );
}
