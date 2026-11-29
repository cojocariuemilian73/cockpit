// Date reale, gratuite, doar citire:
// - DexScreener: preț, lichiditate, tranzacții, social, căutare (~300 cereri/min), toate rețelele
// - GeckoTerminal: lumânări, tranzacții individuale, holderi, autorități, pool-uri noi/trend (limită strictă)
// - RugCheck: autorități, LP blocat/ars, riscuri (doar Solana)
// Cererile la GeckoTerminal și RugCheck trec prin cozi cu pauză, cache și așteptare la 429.

import type { Candle, Chain, TapeTrade, Token } from "../domain/types";
import { createSource } from "./http";

const DS = "https://api.dexscreener.com";
const GT = "https://api.geckoterminal.com/api/v2/networks";
const RC = "https://api.rugcheck.xyz/v1";

export const NATIVE: Record<Chain, { symbol: string; wrapped: string; label: string }> = {
  solana: { symbol: "SOL", wrapped: "So11111111111111111111111111111111111111112", label: "Solana" },
  base: { symbol: "ETH", wrapped: "0x4200000000000000000000000000000000000006", label: "Base" },
  bsc: { symbol: "BNB", wrapped: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", label: "BNB" },
};

// ---------- surse: cache, deduplicare, timeout, pauză la 429 (vezi http.ts) ----------

export { RateLimited } from "./http";

/** DexScreener: ~300 cereri/min, fără coadă, dar cu deduplicare și timeout. */
const dsSrc = createSource({ gapMs: 0, pauseMs: 30_000 });
const gtSrc = createSource({ gapMs: 2600, pauseMs: 30_000 });
const rcSrc = createSource({ gapMs: 900, pauseMs: 30_000 });

const ds = <T,>(path: string, ttlMs = 4000) => dsSrc.get<T>(DS + path, ttlMs);
const gtQ = gtSrc.get;
const rcQ = rcSrc.get;
const gt = <T,>(chain: Chain, path: string, ttlMs: number) => gtQ<T>(`${GT}/${chain}${path}`, ttlMs);

// ---------- DexScreener ----------

export interface DsPair {
  chainId: string;
  dexId: string;
  pairAddress: string;
  baseToken: { address: string; name: string; symbol: string };
  quoteToken: { symbol: string };
  priceUsd?: string;
  liquidity?: { usd?: number };
  marketCap?: number;
  fdv?: number;
  pairCreatedAt?: number;
  txns?: { m5?: { buys: number; sells: number }; h1?: { buys: number; sells: number } };
  volume?: { h1?: number };
  priceChange?: { m5?: number; h1?: number };
  info?: { imageUrl?: string; socials?: { type: string; url: string }[]; websites?: { url: string }[] };
}

/** Vârsta pool-ului în minute; o dată absurdă (înainte de 2020 sau din viitor) devine necunoscută. */
const ageOf = (createdMs?: number) => (createdMs && createdMs > Date.UTC(2020, 0, 1) && createdMs <= Date.now() ? (Date.now() - createdMs) / 60_000 : undefined);

const isChain = (c: string): c is Chain => c === "solana" || c === "base" || c === "bsc";

function socials(p: DsPair): Token["socials"] {
  const s = p.info?.socials ?? [];
  const x = s.find((x) => x.type === "twitter")?.url;
  const telegram = s.find((x) => x.type === "telegram")?.url;
  const web = p.info?.websites?.[0]?.url;
  return { x, telegram, web };
}

function fromPair(p: DsPair): Token {
  const tx = p.txns?.h1;
  const n = tx ? tx.buys + tx.sells : 0;
  return {
    id: `${p.chainId}:${p.baseToken.address}`,
    ca: p.baseToken.address,
    chain: p.chainId as Chain,
    symbol: p.baseToken.symbol,
    name: p.baseToken.name,
    priceUsd: Number(p.priceUsd ?? 0) || 0,
    change1hPct: p.priceChange?.h1 ?? 0,
    change5mPct: p.priceChange?.m5,
    txns5m: p.txns?.m5,
    metrics: {
      liquidityUsd: p.liquidity?.usd,
      mcapUsd: p.marketCap ?? p.fdv,
      ageMin: ageOf(p.pairCreatedAt),
      buyRatioPct: n > 0 ? (tx!.buys / n) * 100 : undefined,
    },
    flags: {},
    source: "live",
    updatedAt: Date.now(),
    pairAddress: p.pairAddress,
    dex: p.dexId,
    imageUrl: p.info?.imageUrl,
    volume1hUsd: p.volume?.h1,
    socials: socials(p),
  };
}

const bestPair = (pairs: DsPair[], chain?: Chain) =>
  pairs.filter((p) => (chain ? p.chainId === chain : isChain(p.chainId))).sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];

/** Caută după contract, pe rețeaua dată. Null dacă nu există niciun pool. */
export async function lookupLive(chain: Chain, ca: string): Promise<Token | null> {
  const pairs = await ds<DsPair[]>(`/tokens/v1/${chain}/${ca}`);
  const p = Array.isArray(pairs) ? bestPair(pairs, chain) : undefined;
  if (!p) return null;
  return fromPair(p);
}

/** Caută după nume sau $TICKER, pe rețeaua dată. Un rezultat pe token (cel mai lichid pool). */
export async function searchLive(chain: Chain, q: string): Promise<Token[]> {
  const r = await ds<{ pairs: DsPair[] }>(`/latest/dex/search?q=${encodeURIComponent(q.replace(/^\$/, ""))}`, 20_000);
  const byToken = new Map<string, DsPair>();
  for (const p of r.pairs ?? []) {
    if (p.chainId !== chain) continue;
    const prev = byToken.get(p.baseToken.address);
    if (!prev || (p.liquidity?.usd ?? 0) > (prev.liquidity?.usd ?? 0)) byToken.set(p.baseToken.address, p);
  }
  return [...byToken.values()].sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0)).slice(0, 8).map(fromPair);
}

export interface LivePatch {
  priceUsd: number; change1hPct: number; change5mPct?: number; volume1hUsd?: number; pairAddress?: string; txns5m?: Token["txns5m"];
  metrics: Token["metrics"]; socials?: Token["socials"]; imageUrl?: string;
}

/** Prețuri, metrici și social pentru până la 30 de tokenuri pe cerere, grupate pe rețea. Cheia e id-ul tokenului. */
export async function refreshLive(tokens: { chain: Chain; ca: string; id: string }[]): Promise<Record<string, LivePatch>> {
  const out: Record<string, LivePatch> = {};
  const byChain = new Map<Chain, typeof tokens>();
  for (const t of tokens) byChain.set(t.chain, [...(byChain.get(t.chain) ?? []), t]);
  for (const [chain, list] of byChain) {
    for (let i = 0; i < list.length; i += 30) {
      const chunk = list.slice(i, i + 30);
      const pairs = await ds<DsPair[]>(`/tokens/v1/${chain}/${chunk.map((t) => t.ca).join(",")}`, 3000);
      for (const t of chunk) {
        const p = bestPair((pairs ?? []).filter((x) => x.baseToken.address.toLowerCase() === t.ca.toLowerCase()), chain);
        if (!p) continue;
        const f = fromPair(p);
        out[t.id] = {
          priceUsd: f.priceUsd, change1hPct: f.change1hPct, change5mPct: f.change5mPct, volume1hUsd: f.volume1hUsd, txns5m: f.txns5m,
          pairAddress: f.pairAddress, metrics: f.metrics, socials: f.socials, imageUrl: f.imageUrl,
        };
      }
    }
  }
  return out;
}

const nativeUsd: Record<Chain, number> = { solana: 150, base: 3000, bsc: 600 };
export async function nativePrices(): Promise<Record<Chain, number>> {
  await Promise.all((Object.keys(NATIVE) as Chain[]).map(async (c) => {
    try {
      const pairs = await ds<DsPair[]>(`/tokens/v1/${c}/${NATIVE[c].wrapped}`, 300_000);
      const stable = (pairs ?? []).filter((p) => /^(USDC|USDT|USD₮|BUSD)$/i.test(p.quoteToken.symbol)).sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
      if (stable?.priceUsd) nativeUsd[c] = Number(stable.priceUsd);
    } catch { /* păstrăm ultima valoare */ }
  }));
  return { ...nativeUsd };
}

// ---------- GeckoTerminal + RugCheck ----------

interface GtInfo {
  data: { attributes: {
    holders?: { count?: number; distribution_percentage?: Record<string, string> };
    mint_authority?: string | null;
    freeze_authority?: string | null;
    image_url?: string | null;
  } };
}

interface RcSummary { score_normalised?: number; lpLockedPct?: number; risks?: { name: string; level: string }[] }

interface RcReport {
  creator?: string | null;
  creatorBalance?: number | null;
  token?: { supply?: number } | null;
  graphInsidersDetected?: number | null;
  insiderNetworks?: { size?: number; type?: string; currentHolding?: number }[] | null;
  creatorTokens?: { mint?: string; marketCap?: number; createdAt?: string }[] | null;
}

/** Sub atâta market cap, o monedă a dev-ului e socotită moartă. */
export const DEAD_MCAP = 10_000;

/** Raportul complet RugCheck → cât deține dev-ul, cât dețin rețelele de insideri, câte monede moarte are dev-ul.
 *  O valoare pe care raportul nu o dă rămâne necunoscută (N/A), nu zero. */
export function parseInsiders(r: RcReport): Pick<Token, "insiders"> & { metrics: Token["metrics"] } {
  const supply = r.token?.supply;
  const ok = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
  const metrics: Token["metrics"] = {};
  if (!ok(supply) || supply <= 0) return { metrics };
  const pct = (x: unknown) => (ok(x) ? Math.min(100, Math.max(0, (x / supply) * 100)) : undefined);
  const round = (x: number) => Math.round(x * 10) / 10;
  const networks = (r.insiderNetworks ?? []).map((n) => ({ size: ok(n.size) ? n.size : 0, type: n.type ?? "", pct: pct(n.currentHolding) ?? 0 }));
  metrics.insiderPct = round(Math.min(100, networks.reduce((s, n) => s + n.pct, 0)));
  if (r.creator) {
    const dev = pct(r.creatorBalance ?? 0);
    if (dev !== undefined) metrics.devHoldPct = round(dev);
  }
  const devTokens = Array.isArray(r.creatorTokens)
    ? r.creatorTokens.filter((t) => t.mint).map((t) => ({ mint: t.mint as string, mcapUsd: ok(t.marketCap) ? t.marketCap : 0, createdAt: Date.parse(t.createdAt ?? "") || 0 }))
    : undefined;
  if (devTokens) metrics.devDead = devTokens.filter((t) => t.mcapUsd < DEAD_MCAP).length;
  return { metrics, insiders: { creator: r.creator ?? undefined, wallets: ok(r.graphInsidersDetected) ? r.graphInsidersDetected : 0, networks, devTokens } };
}

/**
 * OG vs. clonă din căutarea DexScreener: alt token cu același simbol, pe aceeași rețea, cu pool mai vechi
 * (și cu cel puțin 1.000 $ lichiditate, ca să nu numărăm praful). Fără perechi comparabile = N/A (undefined).
 */
export function findOg(pairs: DsPair[], t: Pick<Token, "chain" | "ca" | "symbol" | "metrics">, now: number): Token["trap"] | undefined {
  const sym = t.symbol.replace(/^\$/, "").toLowerCase();
  const same = pairs.filter((p) => p.chainId === t.chain && p.baseToken.symbol.toLowerCase() === sym && typeof p.pairCreatedAt === "number");
  const own = same.filter((p) => p.baseToken.address === t.ca).map((p) => p.pairCreatedAt!);
  const born = own.length ? Math.min(...own) : typeof t.metrics.ageMin === "number" ? now - t.metrics.ageMin * 60_000 : undefined;
  if (born === undefined) return undefined;
  const older = same
    .filter((p) => p.baseToken.address !== t.ca && p.pairCreatedAt! < born - 60_000 && (p.liquidity?.usd ?? 0) >= 1000)
    .sort((x, y) => x.pairCreatedAt! - y.pairCreatedAt!)[0];
  if (older) return { clone: true, og: { symbol: older.baseToken.symbol, ca: older.baseToken.address, chain: t.chain }, source: "live" };
  return same.length ? { clone: false, source: "live" } : undefined;
}

async function ogCheck(t: Token): Promise<Token["trap"] | undefined> {
  const r = await ds<{ pairs: DsPair[] }>(`/latest/dex/search?q=${encodeURIComponent(t.symbol.replace(/^\$/, ""))}`, 10 * 60_000);
  return findOg(r.pairs ?? [], t, Date.now());
}

/** Holderi și distribuție (GeckoTerminal) + autorități, LP și insideri (RugCheck, doar Solana). */
export async function enrich(t: Token): Promise<Partial<Token>> {
  const metrics: Token["metrics"] = {};
  const flags: Token["flags"] = {};
  const out: Partial<Token> = {};
  const solana = t.chain === "solana";
  const [info, rug, ins, og] = await Promise.allSettled([
    gt<GtInfo>(t.chain, `/tokens/${t.ca}/info`, 10 * 60_000),
    solana ? rugcheck(t.ca) : Promise.reject(new Error("doar Solana")),
    solana ? rcQ<RcReport>(`${RC}/tokens/${t.ca}/report`, 10 * 60_000).then(parseInsiders) : Promise.reject(new Error("doar Solana")),
    ogCheck(t),
  ]);
  if (info.status === "fulfilled") {
    const a = info.value.data.attributes;
    const d = a.holders?.distribution_percentage;
    if (a.holders?.count) metrics.holders = a.holders.count;
    if (d?.top_10) metrics.top10Pct = Number(d.top_10);
    if (a.mint_authority != null) flags.mintRenounced = a.mint_authority === "no";
    if (a.freeze_authority != null) flags.freezeRenounced = a.freeze_authority === "no";
    if (a.image_url && !a.image_url.includes("missing")) out.imageUrl = a.image_url;
    if (d?.top_10) out.holdersDist = { top10: Number(d.top_10), r11_20: Number(d["11_20"] ?? 0), r21_40: Number(d["21_40"] ?? 0), rest: Number(d.rest ?? 0) };
  }
  if (rug.status === "fulfilled") {
    Object.assign(flags, rug.value.flags);
    out.rug = rug.value.rug;
  }
  if (ins.status === "fulfilled") {
    Object.assign(metrics, ins.value.metrics);
    if (ins.value.insiders) out.insiders = ins.value.insiders;
  }
  // Trap Check live: doar OG/clonă și numărul de monede ale dev-ului; snipe, bundle, vârsta wallet-ului și X refolosit rămân N/A
  const devCoins = ins.status === "fulfilled" ? ins.value.insiders?.devTokens?.length : undefined;
  if ((og.status === "fulfilled" && og.value) || devCoins !== undefined)
    out.trap = { ...(og.status === "fulfilled" ? og.value : {}), ...(devCoins !== undefined ? { devCoins } : {}), source: "live" };
  if (info.status === "rejected" && rug.status === "rejected" && ins.status === "rejected") throw info.reason;
  return { ...out, metrics, flags };
}

/** Doar RugCheck: rapid, folosit și pentru filtrele din radar. */
export async function rugcheck(ca: string): Promise<Pick<Token, "flags" | "rug">> {
  const r = await rcQ<RcSummary>(`${RC}/tokens/${ca}/report/summary`, 10 * 60_000);
  const risks = (r.risks ?? []).map((x) => ({ name: x.name, level: x.level }));
  const has = (re: RegExp) => risks.some((x) => re.test(x.name));
  return {
    flags: {
      mintRenounced: !has(/mint authority/i),
      freezeRenounced: !has(/freeze authority/i),
      ...(r.lpLockedPct !== undefined ? { lpBurned: r.lpLockedPct >= 95 } : {}),
    },
    rug: { score: r.score_normalised ?? 0, lpLockedPct: r.lpLockedPct, risks, top10High: has(/top 10 holders|single holder/i) },
  };
}

export type Timeframe = "1m" | "5m" | "15m" | "1h";
const TF: Record<Timeframe, string> = { "1m": "minute?aggregate=1", "5m": "minute?aggregate=5", "15m": "minute?aggregate=15", "1h": "hour?aggregate=1" };

export async function candlesLive(chain: Chain, pool: string, tf: Timeframe): Promise<Candle[]> {
  const r = await gt<{ data: { attributes: { ohlcv_list: number[][] } } }>(chain, `/pools/${pool}/ohlcv/${TF[tf]}&limit=200&currency=usd`, 45_000);
  return r.data.attributes.ohlcv_list
    .map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }))
    .sort((a, b) => a.time - b.time);
}

interface GtTrade { id: string; attributes: { block_timestamp: string; kind: "buy" | "sell"; volume_in_usd: string; price_to_in_usd: string; price_from_in_usd: string; tx_from_address: string } }

export async function tapeLive(chain: Chain, pool: string): Promise<TapeTrade[]> {
  const r = await gt<{ data: GtTrade[] }>(chain, `/pools/${pool}/trades`, 15_000);
  return r.data.filter((x) => Number(x.attributes.volume_in_usd) >= 1).slice(0, 25).map((x) => ({
    id: x.id,
    ts: Date.parse(x.attributes.block_timestamp),
    side: x.attributes.kind,
    usd: Number(x.attributes.volume_in_usd),
    priceUsd: Number(x.attributes.kind === "buy" ? x.attributes.price_to_in_usd : x.attributes.price_from_in_usd),
    wallet: x.attributes.tx_from_address,
  }));
}

interface GtPool {
  attributes: {
    address: string; name: string; pool_created_at: string; base_token_price_usd: string;
    fdv_usd: string | null; market_cap_usd: string | null; reserve_in_usd: string;
    price_change_percentage: { m5: string; h1: string }; transactions: { m5?: { buys: number; sells: number }; h1: { buys: number; sells: number } }; volume_usd: { h1: string };
  };
  relationships: { base_token: { data: { id: string } }; dex: { data: { id: string } } };
}
interface GtIncluded { id: string; attributes: { address: string; name: string; symbol: string; image_url?: string | null } }

export type RadarKind = "noi" | "trend";

/** Pool-uri noi sau în trend, ca tokenuri. Social și m5 vin dintr-o cerere DexScreener grupată. */
export async function radarLive(chain: Chain, kind: RadarKind): Promise<Token[]> {
  const path = kind === "noi" ? "/new_pools?include=base_token&page=1" : "/trending_pools?include=base_token&duration=1h&page=1";
  const r = await gt<{ data: GtPool[]; included?: GtIncluded[] }>(chain, path, 50_000);
  const inc = new Map((r.included ?? []).map((i) => [i.id, i.attributes]));
  const seen = new Set<string>();
  const tokens = r.data.flatMap((p) => {
    const b = inc.get(p.relationships.base_token.data.id);
    if (!b || seen.has(b.address)) return [];
    seen.add(b.address);
    const a = p.attributes;
    const tx = a.transactions.h1;
    const n = tx.buys + tx.sells;
    const t: Token = {
      id: `${chain}:${b.address}`, ca: b.address, chain, symbol: b.symbol, name: b.name,
      priceUsd: Number(a.base_token_price_usd) || 0, change1hPct: Number(a.price_change_percentage.h1) || 0, change5mPct: Number(a.price_change_percentage.m5) || 0,
      txns5m: a.transactions.m5,
      metrics: {
        liquidityUsd: Number(a.reserve_in_usd) || undefined,
        mcapUsd: Number(a.market_cap_usd ?? a.fdv_usd ?? 0) || undefined,
        ageMin: ageOf(Date.parse(a.pool_created_at)),
        buyRatioPct: n ? (tx.buys / n) * 100 : undefined,
      },
      flags: {}, source: "live", updatedAt: Date.now(),
      pairAddress: a.address, dex: p.relationships.dex.data.id,
      imageUrl: b.image_url && !b.image_url.includes("missing") ? b.image_url : undefined,
      volume1hUsd: Number(a.volume_usd.h1) || 0,
    };
    return [t];
  });
  try {
    const patches = await refreshLive(tokens);
    for (const t of tokens) {
      const p = patches[t.id];
      if (p) { t.socials = p.socials; t.imageUrl = t.imageUrl ?? p.imageUrl; }
    }
  } catch { /* social rămâne necunoscut */ }
  return tokens;
}
