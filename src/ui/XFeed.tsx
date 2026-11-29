import { useEffect, useState } from "react";
import { BadgeCheck, ClipboardPaste, Eye, Heart, Search, Zap } from "lucide-react";
import { j7ToTweet, xReusedFor, type J7Event, type J7Seen } from "../data/j7Bridge";
import type { Token, Tweet } from "../domain/types";
import { filterTweets, xSignal } from "../domain/signals";
import { socialFeed } from "../data/x";
import { DEMO, UNAVAILABLE } from "../domain/labels";
import type { XMode } from "../data/adapters";
import { age } from "./RadarColumn";

export interface FeedState { rows: Tweet[] | null; err: boolean }

/** Încarcă feed-ul X pentru un token, la 45 s. Folosit de feed și de semnalul X din centru. */
export function useSocialFeed(token: Token | null, mode: XMode, others: Token[]): FeedState {
  const [state, setState] = useState<FeedState>({ rows: null, err: false });
  useEffect(() => {
    if (!token) return;
    let stop = false;
    setState({ rows: null, err: false });
    const load = () => socialFeed.feed(token, mode, others, Date.now())
      .then((rows) => !stop && setState({ rows, err: false }))
      .catch(() => !stop && setState((s) => ({ ...s, err: true })));
    load();
    const id = window.setInterval(load, 45_000);
    return () => { stop = true; window.clearInterval(id); };
  }, [token?.id, mode, others.length]);
  return state;
}

function compact(n: number) {
  return n >= 1000 ? `${(n / 1000).toLocaleString("ro-RO", { maximumFractionDigits: 1 })}k` : String(n);
}

function Avatar({ seed }: { seed: string }) {
  const hue = [...seed].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 11);
  return <span className="avatar" style={{ background: `hsl(${hue} 25% 26%)` }} aria-hidden>{seed.replace("demo_", "").slice(0, 1).toUpperCase()}</span>;
}

/** Feed X pentru tokenul curent. Quick Buy doar încarcă tokenul și precompletează suma: cumpărarea trece tot prin frână. */
/** OG / Clonă / N/A pentru contractul dintr-o postare, din Trap Check-ul tokenului cunoscut. */
function ogTag(tok: Token | undefined) {
  if (!tok || tok.trap?.clone === undefined) return { cls: "na", text: "OG/clonă N/A" };
  return tok.trap.clone ? { cls: "clone", text: "Clonă" } : { cls: "og", text: "OG" };
}

/** Câte minute după lansarea tokenului a apărut postarea; null fără vârstă. */
function sinceLaunch(tok: Token | undefined, ts: number, now: number): string | null {
  const a = tok?.metrics.ageMin;
  if (typeof a !== "number" || !Number.isFinite(a)) return null;
  const m = Math.round((ts - (now - a * 60_000)) / 60_000);
  return m < 0 ? "înainte de lansare" : `+${age(m)} de la lansare`;
}

/** Quick-Ingest: lipești alerta din J7, parser-ul scoate CA-ul, @autorul și link-ul X. */
function J7Ingest({ onIngest }: { onIngest: (text: string) => string | null }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const submit = (t = text) => {
    const e = onIngest(t);
    setErr(e);
    if (!e) { setText(""); setOpen(false); }
  };
  if (!open) return <button className="j7-open" onClick={() => setOpen(true)} title="Lipește o alertă din J7: CA, @autor, link x.com"><ClipboardPaste size={12} strokeWidth={2} aria-hidden /> Lipește din J7</button>;
  return (
    <div className="j7-ingest">
      <textarea value={text} rows={3} autoFocus placeholder="Lipește alerta J7 (text, @autor, link x.com, CA)" aria-label="Alertă J7"
        onChange={(e) => { setText(e.target.value); setErr(null); }}
        onPaste={(e) => { const t = e.clipboardData.getData("text"); if (t) { e.preventDefault(); setText(t); submit(t); } }}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit(); if (e.key === "Escape") setOpen(false); }} />
      <div className="j7-actions">
        {err ? <span className="j7-err">{err}</span> : <span className="dim">Ctrl+Enter adaugă · nu cumpără nimic</span>}
        <button className="btn-ghost small" onClick={() => setOpen(false)}>Închide</button>
        <button className="btn-ghost small" onClick={() => submit()} disabled={!text.trim()}>Adaugă</button>
      </div>
    </div>
  );
}

export function XFeed({ token, others, caFeed, query, now, onQuery, onQuickBuy, onOpenToken, j7Events = [], j7Seen = {}, j7State = "off", onIngest }: {
  token: Token; others: Token[]; caFeed: FeedState; query: string; now: number;
  onQuery: (q: string) => void; onQuickBuy: (ca: string, chain: Tweet["chain"]) => void;
  /** doar selectează OG-ul, nu cumpără */
  onOpenToken: (ca: string, chain?: Tweet["chain"]) => void;
  j7Events?: J7Event[]; j7Seen?: J7Seen; j7State?: "off" | "ok" | "down";
  /** textul lipit → null dacă a mers, altfel motivul */
  onIngest: (text: string) => string | null;
}) {
  const byCa = (ca?: string) => (ca ? (token.ca === ca ? token : others.find((o) => o.ca === ca)) : undefined);
  const [mode, setMode] = useState<XMode>("ca");
  const own = useSocialFeed(mode === "ca" ? null : token, mode, others);
  const { rows: base, err } = mode === "ca" ? caFeed : own;
  // evenimentele J7 stau deasupra, în toate modurile: sunt alertele tale, nu feed-ul demo
  const j7Rows = j7Events.map(j7ToTweet);
  const rows = base || j7Rows.length ? [...j7Rows, ...(base ?? [])] : null;
  const shown = rows ? filterTweets(rows, query) : null;
  const sig = rows ? xSignal(rows, token, now) : null;

  return (
    <section className="xfeed" aria-label="Feed X">
      <div className="col-head">
        <div className="tabs" role="tablist">
          {([["ca", "CA Mentions"], ["ticker", `$${token.symbol}`], ["kol", "KOLs / Alpha"]] as [XMode, string][]).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={mode === k} onClick={() => setMode(k)}>{l}</button>
          ))}
        </div>
        {j7Events.length > 0 && <span className="tag-j7" title={`${j7Events.length} alerte J7${j7State === "down" ? " · endpoint-ul nu răspunde" : ""}`}>J7</span>}
        {socialFeed.demo && <span className="tag-demo" title="Conturi inventate. Postările reale cer un proxy X (VITE_X_PROXY).">{DEMO}</span>}
        {sig && <span className={`xsig xsig-${sig.label}`} title={`${sig.mentions} mențiuni în 60 min, ${sig.kols} de la KOL`}>{sig.label}</span>}
      </div>
      <label className="xsearch">
        <Search size={12} strokeWidth={2} aria-hidden />
        <input value={query} onChange={(e) => onQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && onQuery("")} placeholder="Filtrează postările" aria-label="Filtrează postările X" spellCheck={false} />
        {shown && rows && query && <span className="num dim">{shown.length}/{rows.length}</span>}
      </label>
      <J7Ingest onIngest={onIngest} />
      <div className="xlist">
        {err && !rows && <p className="empty">{UNAVAILABLE}. Reîncerc la 45 s.</p>}
        {!rows && !err && <p className="empty">Se încarcă…</p>}
        {rows?.length === 0 && <p className="empty">Nimeni nu vorbește încă despre {token.symbol}.</p>}
        {rows && rows.length > 0 && shown?.length === 0 && <p className="empty">Nicio postare cu „{query}”. <button className="link-btn" onClick={() => onQuery("")}>Șterge filtrul</button></p>}
        {shown?.map((t) => {
          const tok = byCa(t.ca);
          const tag = t.ca ? ogTag(tok) : null;
          const when = t.ca ? sinceLaunch(tok, t.ts, now) : null;
          const og = tok?.trap?.clone ? tok.trap.og : undefined;
          const reused = t.j7 && t.ca ? xReusedFor(j7Seen, t.ca) : null;
          return (
          <article key={t.id} className={`tweet ${t.j7 ? "tweet-j7" : ""}`}>
            <Avatar seed={t.author.avatarSeed} />
            <div className="tweet-body">
              <div className="tweet-head">
                <b className="ell">{t.author.name}</b>
                {t.author.verified && <BadgeCheck size={12} strokeWidth={2.25} className="verified" aria-label="verificat" />}
                <span className="dim ell">@{t.author.handle}</span>
                <span className="dim num">· {age((now - t.ts) / 60_000)}</span>
                {t.j7 && <span className="tag-j7">J7</span>}
                {reused && reused.count > 0 && <span className="xtrap xtrap-clone" title={`Același link X a mai apărut pe ${reused.firstCa}`}>X refolosit</span>}
                {tag && <span className={`xtrap xtrap-${tag.cls}`} title={og ? `Există un token mai vechi cu același nume: ${og.symbol}` : undefined}>{tag.text}</span>}
              </div>
              <p className="tweet-text">{t.text}</p>
              <div className="tweet-foot">
                {!t.j7 && <span className="dim num"><Eye size={11} strokeWidth={2} aria-hidden /> {compact(t.views)}</span>}
                {!t.j7 && <span className="dim num"><Heart size={11} strokeWidth={2} aria-hidden /> {compact(t.likes)}</span>}
                {t.xUrl && <a className="link-btn" href={t.xUrl} target="_blank" rel="noopener noreferrer" title={t.xUrl}>x.com</a>}
                {t.j7 && t.ca && <button className="link-btn" onClick={() => onOpenToken(t.ca!, t.chain)} title="Încarcă tokenul în Cockpit. Nu cumpără.">Încarcă</button>}
                {when && <span className="dim num">{when}</span>}
                {og && <button className="link-btn" onClick={() => onOpenToken(og.ca, og.chain)} title="Selectează OG-ul. Nu cumpără nimic.">Vezi OG</button>}
                {t.ca && (
                  <button className="qbuy" onClick={() => onQuickBuy(t.ca!, t.chain)} title="Încarcă tokenul și precompletează suma. Cumpărarea trece prin frână.">
                    <Zap size={11} strokeWidth={2.25} aria-hidden /> Quick Buy
                  </button>
                )}
              </div>
            </div>
          </article>
          );
        })}
      </div>
    </section>
  );
}
