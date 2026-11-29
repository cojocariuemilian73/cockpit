import { useState } from "react";
import { Copy, Check as CheckIcon, ExternalLink, Star } from "lucide-react";
import type { Token } from "../domain/types";
import { NA, UNAVAILABLE } from "../domain/labels";
import { fmtMetric } from "../domain/rules";
import { trapBadge } from "./TrapPanel";
import { trapCheck } from "../domain/trap";
import { copyText, exactPrice, fmtPrice } from "../domain/format";

/** Prețul lizibil (zerourile lungi în indice: $0.0₇4123); implementarea e în domain/format. */
export { fmtPrice };

/** Logo-ul tokenului sau inițialele, pe un cerc nuanțat din adresă (fără imagini lipsă rupte). */
export function TokenLogo({ token, size = 28 }: { token: Token; size?: number }) {
  const [broken, setBroken] = useState(false);
  const hue = [...token.ca].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  if (token.imageUrl && !broken) {
    return <img className="tlogo" src={token.imageUrl} alt="" width={size} height={size} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
  }
  return (
    <span className="tlogo tlogo-txt" style={{ width: size, height: size, background: `hsl(${hue} 22% 22%)`, fontSize: size * 0.38 }} aria-hidden>
      {token.symbol.slice(0, 2).toUpperCase()}
    </span>
  );
}

function TrapBadge({ token }: { token: Token }) {
  const b = trapBadge(token);
  const cls = b.tone === "bad" ? "bad" : b.tone === "good" ? "ok" : b.tone === "warn" ? "warn" : "unk";
  const facts = trapCheck(token).filter((i) => i.level === "red" || i.level === "warn").map((i) => i.fact).join(" · ");
  return <span className={`sbadge sbadge-${cls}`} title={facts || (b.tone === "na" ? UNAVAILABLE : "Trap Check fără semnale")}>{b.text}</span>;
}

function Badge({ ok, label, title }: { ok: boolean | undefined; label: string | [string, string, string]; title?: string }) {
  const text = typeof label === "string" ? label : label[ok === undefined ? 2 : ok ? 0 : 1];
  const cls = ok === undefined ? "unk" : ok ? "ok" : "bad";
  return <span className={`sbadge sbadge-${cls}`} title={title ?? (ok === undefined ? UNAVAILABLE : undefined)}>{text}</span>;
}

const pctOr = (v?: number) => (v === undefined || !Number.isFinite(v) ? NA : `${v >= 0 ? "+" : "−"}${Math.abs(v).toLocaleString("ro-RO", { maximumFractionDigits: 1 })}%`);
const chg = (v?: number) => (v === undefined || !Number.isFinite(v) ? "dim" : v >= 0 ? "pos" : "neg");

const money = (v?: number) => (v === undefined ? NA : fmtMetric("liquidityUsd", v).replace(" ", ""));

export function TokenStrip({ token, pro = false, starred, onStar }: { token: Token; pro?: boolean; starred: boolean; onStar: () => void }) {
  const [copied, setCopied] = useState(false);
  // doar copiere în clipboard: nicio execuție, nicio legătură cu alte site-uri
  async function copy() {
    if (await copyText(token.ca, navigator.clipboard)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    }
  }
  const top10 = token.metrics.top10Pct;
  const lp = token.rug?.lpLockedPct;
  const ins = token.metrics.insiderPct;
  const badges: { key: string; name: string; ok: boolean | undefined; label: string | [string, string, string]; title?: string }[] = [
    { key: "mint", name: "Mint", ok: token.flags.mintRenounced, label: ["Mint off", "Mint ON", "Mint N/A"] },
    { key: "freeze", name: "Freeze", ok: token.flags.freezeRenounced, label: ["Freeze off", "Freeze ON", "Freeze N/A"] },
    { key: "lp", name: "LP", ok: token.flags.lpBurned, label: lp !== undefined ? `LP ${Math.round(lp)}% blocat` : ["LP burned", "LP neblocat", "LP N/A"], title: lp !== undefined ? `LP blocat/ars: ${lp.toFixed(1)}%` : undefined },
    { key: "top10", name: "Top10", ok: top10 === undefined ? undefined : top10 < 30, label: top10 !== undefined ? `Top10 ${top10.toFixed(0)}%` : "Top10 N/A" },
    { key: "ins", name: "Insideri", ok: ins === undefined ? undefined : ins <= 20, label: ins !== undefined ? `Insideri ${Math.round(ins)}%` : "Insideri N/A", title: ins !== undefined ? "Cât dețin portofelele legate între ele (RugCheck)" : undefined },
  ];
  const known = badges.filter((b) => b.ok !== undefined);
  const missing = badges.filter((b) => b.ok === undefined).map((b) => b.name);
  return (
    <div className="strip">
      <TokenLogo token={token} size={30} />
      <div className="strip-id">
        <div className="strip-name">
          <b>{token.symbol}</b><span className="dim ell">{token.name}</span>
          <button className={`star ${starred ? "on" : ""}`} onClick={onStar} aria-pressed={starred} aria-label={starred ? "Scoate din Watchlist" : "Adaugă în Watchlist"}><Star size={13} strokeWidth={1.9} /></button>
        </div>
        <button className={`ca ${copied ? "copied" : ""}`} onClick={copy} title={`Copiază CA-ul: ${token.ca}`} aria-label={copied ? "CA copiat" : "Copiază CA-ul"}>
          <span className="num">{token.ca.slice(0, 5)}…{token.ca.slice(-4)}</span>
          {copied ? <><CheckIcon size={11} strokeWidth={2.5} /> Copiat</> : <Copy size={11} strokeWidth={2} />}
          <span className="sr-only" aria-live="polite">{copied ? "CA copiat în clipboard" : ""}</span>
        </button>
      </div>
      <div className="strip-price num" title={exactPrice(token.priceUsd)}>{fmtPrice(token.priceUsd)}</div>
      <dl className="strip-stats">
        <div><dt>MC</dt><dd className="num">{money(token.metrics.mcapUsd)}</dd></div>
        <div><dt>Liq</dt><dd className="num">{money(token.metrics.liquidityUsd)}</dd></div>
        <div><dt>Vol 1h</dt><dd className="num">{money(token.volume1hUsd)}</dd></div>
        <div><dt>Holderi</dt><dd className="num">{token.metrics.holders?.toLocaleString("ro-RO") ?? NA}</dd></div>
        {pro && <>
          <div><dt>Δ5m</dt><dd className={`num ${chg(token.change5mPct)}`}>{pctOr(token.change5mPct)}</dd></div>
          <div><dt>Δ1h</dt><dd className={`num ${chg(token.change1hPct)}`}>{pctOr(token.change1hPct)}</dd></div>
          <div title="Cumpărări / vânzări în ultimele 5 minute"><dt>Tx 5m</dt><dd className="num">{token.txns5m ? `${token.txns5m.buys}/${token.txns5m.sells}` : NA}</dd></div>
        </>}
      </dl>
      <div className="strip-badges">
        {/* insignele cu valoare rămân la vedere; cele N/A se strâng într-un singur chip, cu lista în tooltip */}
        {known.map((b) => <Badge key={b.key} ok={b.ok} label={b.label} title={b.title} />)}
        {missing.length > 0 && <span className="sbadge sbadge-unk" title={`${UNAVAILABLE}: ${missing.join(", ")}`}>N/A ×{missing.length}</span>}
        <TrapBadge token={token} />
        {(token.trap?.xReused ?? 0) > 0 && <span className="sbadge sbadge-bad" title="Același link X a mai apărut pe alt token (J7 / Trap Check)">X refolosit</span>}
        {token.rug && <Badge ok={token.rug.score < 5} label={`RC ${token.rug.score}/10`} title={`RugCheck: ${token.rug.risks.map((r) => r.name).join(", ") || "fără riscuri"}`} />}
        {token.socials?.x && <a className="sbadge sbadge-link" href={token.socials.x} target="_blank" rel="noreferrer noopener">X <ExternalLink size={10} strokeWidth={2} /></a>}
        {token.source === "mock" && <span className="sbadge sbadge-unk">Demo</span>}
      </div>
    </div>
  );
}
