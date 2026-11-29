import { useEffect, useRef, useState } from "react";
import { RotateCw } from "lucide-react";
import type { IChartApi, IPriceLine, ISeriesApi, SeriesMarker, UTCTimestamp } from "lightweight-charts";
import type { Candle, LimitOrder, Token, Trade } from "../domain/types";
import { marketData, type Timeframe } from "../data/market";
import { avgEntry, stopPrice, tpPrice } from "../execution/executor";
import { fmtPrice } from "./TokenStrip";
import { compactPrice } from "../domain/format";
import { chartView, geometry, type Fetch, type Mark, type Pt } from "./chartModel";

const TFS: Timeframe[] = ["1m", "5m", "15m", "1h"];
const TF_SEC: Record<Timeframe, number> = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600 };
const MAX_CANDLES = 300;
const MAX_TICKS = 300;

const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

function precision(p: number) {
  if (!(p > 0) || p >= 1) return 4;
  return Math.min(16, Math.max(4, -Math.floor(Math.log10(p)) + 3));
}

type Lib = typeof import("lightweight-charts");

/** Fallback nativ: seria de preț, markerele C / V / 2x și reperele (Avg Entry, prețul curent), în SVG. */
function LocalChart({ points, marks, refs }: { points: Pt[]; marks: Mark[]; refs: { label: string; p: number }[] }) {
  const g = geometry(points, refs, marks);
  if (!g.line) return null;
  return (
    <svg className="chart-local" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Grafic local al prețului">
      <polyline points={g.line} fill="none" stroke="var(--text-2)" strokeWidth="1.25" vectorEffect="non-scaling-stroke" />
      {g.refs.map((r) => (
        <line key={r.label} x1="0" x2="100" y1={r.y} y2={r.y} stroke={r.label === "Avg Entry" ? "var(--focus)" : "var(--line-2)"} strokeDasharray="3 3" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      ))}
      {g.marks.map((m, i) => (
        <line key={i} x1={m.x} x2={m.x} y1={m.y - 3} y2={m.y + 3} stroke={m.kind === "buy" ? "var(--pass)" : m.kind === "sell" ? "var(--fail)" : "var(--focus)"} strokeWidth="3" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

/** Grafic cu lumânări. Avg Entry, TP, stopul și ordinele vin din pozițiile tale; markerele C / V / 2x din istoric.
 *  La rate-limit sau dacă biblioteca lipsește, seria nu dispare: rămâne un fallback local, cu Reîncearcă. */
export function Chart({ token, trades, orders, outageUntil = 0 }: { token: Token; trades: Trade[]; orders: LimitOrder[]; outageUntil?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const series = useRef<ISeriesApi<"Candlestick">>();
  const lines = useRef<IPriceLine[]>([]);
  const last = useRef<Candle | null>(null);
  const ticks = useRef<Pt[]>([]);
  const [lib, setLib] = useState<Lib | null | false>(null);
  const [tf, setTf] = useState<Timeframe>("5m");
  const [fetch, setFetch] = useState<Fetch>("loading");
  const [data, setData] = useState<Candle[]>([]);
  const [retry, setRetry] = useState(0);
  const avg = avgEntry(trades, token.id);

  // biblioteca se încarcă separat; dacă nu vine, desenăm local
  useEffect(() => {
    if (lib) return;
    let stop = false;
    import("lightweight-charts").then((m) => !stop && setLib(m)).catch(() => !stop && setLib(false));
    return () => { stop = true; };
  }, [retry]);

  // prețurile primite pe token, în buffer limitat: baza fallback-ului local
  useEffect(() => { ticks.current = []; }, [token.id]);
  useEffect(() => {
    if (!(token.priceUsd > 0)) return;
    ticks.current = [...ticks.current, { t: Date.now(), p: token.priceUsd }].slice(-MAX_TICKS);
  }, [token.priceUsd, token.id]);

  const view = chartView(lib === null ? null : !!lib, fetch, data.length, data.length + ticks.current.length);

  useEffect(() => {
    if (!lib || !box.current) return;
    const c: IChartApi = lib.createChart(box.current, {
      autoSize: true,
      layout: { background: { color: "transparent" }, textColor: css("--text-3"), fontFamily: "JetBrains Mono, monospace", fontSize: 11 },
      grid: { vertLines: { visible: false }, horzLines: { color: css("--line") } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
      crosshair: { mode: lib.CrosshairMode.Normal, vertLine: { color: css("--line-2"), labelBackgroundColor: css("--panel-2") }, horzLine: { color: css("--line-2"), labelBackgroundColor: css("--panel-2") } },
      localization: { locale: "ro-RO" },
    });
    series.current = c.addCandlestickSeries({
      upColor: css("--pass"), downColor: css("--fail"), borderVisible: false, wickUpColor: css("--pass"), wickDownColor: css("--fail"),
      // prețul nu coboară sub zero: axa nu arată valori negative
      autoscaleInfoProvider: (original: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
        const r = original();
        if (r?.priceRange) r.priceRange.minValue = Math.max(0, r.priceRange.minValue);
        return r;
      },
    });
    return () => { c.remove(); series.current = undefined; lines.current = []; };
  }, [lib]);

  // istoric: la schimbarea tokenului, a intervalului sau la Reîncearcă, apoi la 60 s
  useEffect(() => {
    let stop = false;
    setFetch("loading");
    setData([]);
    const load = async () => {
      try {
        const d = (await marketData.candles(token, tf, Date.now())).filter((c) => [c.open, c.high, c.low, c.close].every((v) => Number.isFinite(v) && v > 0)).slice(-MAX_CANDLES);
        if (stop) return;
        if (!d.length) { setFetch("empty"); return; }
        setData(d);
        last.current = { ...d[d.length - 1] };
        setFetch("ok");
      } catch {
        if (!stop) setFetch("error");
      }
    };
    load();
    const id = window.setInterval(load, 60_000);
    return () => { stop = true; window.clearInterval(id); };
  }, [token.id, tf, retry, outageUntil]);

  useEffect(() => {
    const s = series.current;
    if (!s || !data.length) return;
    const p = precision(data[data.length - 1].close);
    // prețul nu poate fi negativ: axa nu afișează niciodată „-0.000”
    s.applyOptions({ priceFormat: { type: "custom", minMove: 10 ** -p, formatter: (v: number) => (v > 0 ? compactPrice(v) : "0") } });
    s.setData(data.map((d) => ({ ...d, time: d.time as UTCTimestamp })));
  }, [data, lib]);

  // ultima lumânare urmărește prețul curent
  useEffect(() => {
    const s = series.current;
    const l = last.current;
    const p = token.priceUsd;
    if (!s || !l || !data.length || !(p > 0)) return;
    const bucket = Math.floor(Date.now() / 1000 / TF_SEC[tf]) * TF_SEC[tf];
    const next = bucket > l.time
      ? { time: bucket, open: l.close, high: Math.max(l.close, p), low: Math.min(l.close, p), close: p, volume: 0 }
      : { ...l, high: Math.max(l.high, p), low: Math.min(l.low, p), close: p };
    last.current = next;
    s.update({ ...next, time: next.time as UTCTimestamp });
  }, [token.priceUsd, data, tf]);

  // linii: Avg Entry, TP, 2x, stop, ordine limită
  useEffect(() => {
    const s = series.current;
    if (!s || !lib) return;
    lines.current.forEach((l) => s.removePriceLine(l));
    lines.current = [];
    const add = (price: number, title: string, color: string, style = lib.LineStyle.Dashed, width: 1 | 2 = 1) => {
      if (price > 0 && Number.isFinite(price)) lines.current.push(s.createPriceLine({ price, title, color, lineWidth: width, lineStyle: style, axisLabelVisible: true }));
    };
    if (avg !== null) add(avg, "Avg Entry", css("--focus"), lib.LineStyle.Solid, 2);
    for (const t of trades) {
      if (t.tokenId !== token.id || t.closedAt !== undefined) continue;
      if (!t.tpHit && t.tpPct < 1e6) add(tpPrice(t), "TP", css("--pass"));
      if (t.auto2x && !t.recovered) add(t.entryPrice * 2, "2x", css("--pass"), lib.LineStyle.Dotted);
      add(stopPrice(t), t.tpHit || t.recovered ? "stop" : "SL", css("--fail"));
    }
    for (const o of orders) if (o.tokenId === token.id && o.status === "open") add(o.triggerPrice, "limită", css("--warn"), lib.LineStyle.Dotted);
  }, [trades, orders, token.id, lib, avg, data]);

  // markere de cumpărare, vânzare și 2x pe lumânări
  const mine = trades.filter((t) => t.tokenId === token.id);
  useEffect(() => {
    const s = series.current;
    if (!s || !data.length) return;
    const step = TF_SEC[tf];
    const at = (ms: number) => (Math.floor(ms / 1000 / step) * step) as UTCTimestamp;
    const marks: SeriesMarker<UTCTimestamp>[] = [];
    for (const t of mine) {
      marks.push({ time: at(t.openedAt), position: "belowBar", shape: "arrowUp", color: css("--pass"), text: "C" });
      if (t.recovered) marks.push({ time: at(t.recovered.at), position: "aboveBar", shape: "circle", color: css("--focus"), text: "2x · inițial recuperat" });
      if (t.closedAt !== undefined) marks.push({ time: at(t.closedAt), position: "aboveBar", shape: "arrowDown", color: css("--fail"), text: "V" });
    }
    s.setMarkers(marks.sort((a, b) => a.time - b.time));
  }, [trades, token.id, tf, lib, data]);

  const localPoints: Pt[] = view.mode === "fallback" ? [...data.map((c) => ({ t: c.time * 1000, p: c.close })), ...ticks.current] : [];
  const localMarks: Mark[] = view.mode === "fallback" ? mine.flatMap((t) => [
    { t: t.openedAt, p: t.entryPrice, kind: "buy" as const },
    ...(t.recovered ? [{ t: t.recovered.at, p: t.recovered.price, kind: "2x" as const }] : []),
    ...(t.closedAt !== undefined && t.exitPrice ? [{ t: t.closedAt, p: t.exitPrice, kind: "sell" as const }] : []),
  ]) : [];

  return (
    <section className="chart" aria-label={`Grafic ${token.symbol}`}>
      <div className="chart-bar">
        <div className="seg" role="radiogroup" aria-label="Interval">
          {TFS.map((t) => <button key={t} role="radio" aria-checked={tf === t} onClick={() => setTf(t)}>{t}</button>)}
        </div>
        {avg !== null && <span className="avg-tag num" title="Prețul mediu de intrare pe ce ai deschis">Avg Entry {fmtPrice(avg)}</span>}
        {view.badge && <span className="chart-badge" title="Sursa de lumânări nu răspunde; seria e desenată din prețurile deja primite.">{view.badge}</span>}
        {view.retry && <button className="link-btn" onClick={() => { if (lib === false) setLib(null); setRetry((x) => x + 1); }}><RotateCw size={11} strokeWidth={2} aria-hidden /> Reîncearcă</button>}
        <span className="chart-src">{token.source === "live" ? "GeckoTerminal" : "istoric simulat"}</span>
      </div>
      <div className="chart-box" ref={box} data-mode={view.mode}>
        {view.mode === "fallback" && <LocalChart points={localPoints} marks={localMarks} refs={[...(avg !== null ? [{ label: "Avg Entry", p: avg }] : []), { label: "preț", p: token.priceUsd }]} />}
        {view.message && <p className="chart-msg">{view.message}</p>}
      </div>
    </section>
  );
}
