import type { LabSnap, LabState } from "./autoPaper";
import type { J7Source, J7State } from "../data/j7Bridge";

// Schema de date. Tot ce e aici e serializabil (localStorage acum, Postgres/Supabase mai târziu).

export type Metric =
  | "liquidityUsd"
  | "mcapUsd"
  | "ageMin"
  | "holders"
  | "top10Pct"
  | "devHoldPct"
  | "bundlePct"
  | "insiderPct"
  | "devDead"
  | "buyRatioPct";

export type Flag = "mintRenounced" | "freezeRenounced" | "lpBurned";

/** Un token așa cum îl vede cockpitul, indiferent de sursă (mock, GMGN, Birdeye, botul propriu). */
export type Chain = "solana" | "base" | "bsc";

export interface Token {
  id: string;
  ca: string;
  chain: Chain;
  symbol: string;
  name: string;
  priceUsd: number;
  change1hPct: number;
  /** Lipsa unei valori = necunoscut. Un câmp absent nu trece niciodată o verificare. */
  metrics: Partial<Record<Metric, number>>;
  flags: Partial<Record<Flag, boolean>>;
  source: "mock" | "live";
  updatedAt: number;
  pairAddress?: string;
  dex?: string;
  imageUrl?: string;
  volume1hUsd?: number;
  /** distribuția deținătorilor, în procente din supply */
  holdersDist?: { top10: number; r11_20: number; r21_40: number; rest: number };
  change5mPct?: number;
  /** cumpărări și vânzări în ultimele 5 minute (tracțiunea) */
  txns5m?: { buys: number; sells: number };
  socials?: { x?: string; telegram?: string; web?: string };
  /** raportul RugCheck (doar Solana) */
  rug?: { score: number; lpLockedPct?: number; risks: { name: string; level: string }[]; top10High: boolean };
  /** Trap Check: proveniența dev-ului, OG / clonă, X refolosit, snipe și bundle la lansare. Lipsă = N/A. */
  trap?: TrapData;
  /** insiderii după RugCheck (doar Solana): creatorul, rețelele de portofele legate între ele, celelalte monede ale dev-ului */
  insiders?: { creator?: string; wallets: number; networks: { size: number; type: string; pct: number }[]; devTokens?: { mint: string; mcapUsd: number; createdAt: number }[] };
}

export interface TrapData {
  /** câte monede a lansat dev-ul înainte (fără aceasta) */
  devCoins?: number;
  /** vârsta wallet-ului dev-ului, în ore */
  devAgeH?: number;
  /** true = clonă a unui token mai vechi cu același nume/simbol */
  clone?: boolean;
  og?: { symbol: string; ca: string; chain?: Chain };
  /** pe câte monede vechi a mai apărut același link de X */
  xReused?: number;
  /** % din supply cumpărat în primele 30 s și de câte wallet-uri */
  sniped30sPct?: number;
  sniped30sWallets?: number;
  /** câte wallet-uri au cumpărat în același bloc (bundle); procentul e în metrics.bundlePct */
  bundleWallets?: number;
  /** de unde vin datele: demo (generate) sau live (surse gratuite, parțiale) */
  source?: "demo" | "live";
}

export interface Tweet {
  id: string;
  author: { name: string; handle: string; verified: boolean; avatarSeed: string; kol: boolean };
  text: string;
  ts: number;
  views: number;
  likes: number;
  /** contractul menționat în text, dacă există */
  ca?: string;
  chain?: Chain;
  demo: boolean;
  /** venit din J7 (endpoint sau lipit), nu din feed-ul demo */
  j7?: J7Source;
  xUrl?: string;
}

export interface TrackedWallet { address: string; label: string; addedAt: number }

export interface WalletActivity { id: string; wallet: string; label: string; side: "buy" | "sell"; token: Token; usd: number; ts: number; demo: boolean }

export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }

export interface TapeTrade { id: string; ts: number; side: "buy" | "sell"; usd: number; priceUsd: number; wallet: string }

// ---------- Reguli ----------

/** block = buton blocat; warn = cere confirmare explicită, care rămâne scrisă pe trade. */
export type Severity = "block" | "warn";

interface RuleBase {
  id: string;
  enabled: boolean;
}

export interface MetricRule extends RuleBase {
  kind: "metric";
  metric: Metric;
  op: "min" | "max";
  value: number;
  severity: Severity;
}

export interface FlagRule extends RuleBase {
  kind: "flag";
  flag: Flag;
  severity: Severity;
}

export type SessionRuleType =
  | "maxTradesPerDay"
  | "maxDailyRiskPct"
  | "cooldownAfterLosses"
  | "maxPositionPct"
  | "noSizeUpAfterLoss"
  | "minThesisWords";

export interface SessionRule extends RuleBase {
  kind: "session";
  type: SessionRuleType;
  value: number;
  /** doar pentru cooldownAfterLosses: durata în minute */
  minutes?: number;
}

export interface ExitRule extends RuleBase {
  kind: "exit";
  tpPct: number;
  slPct: number;
  /** cât se vinde la TP; restul rămâne cu stop mutat la intrare */
  partialPct: number;
  maxHoldMin: number;
  /** după TP, restul iese la o scădere de atâtea procente din vârf; 0 = stop la intrare */
  trailPct: number;
}

export type Rule = MetricRule | FlagRule | SessionRule | ExitRule;

export interface Idea {
  id: string;
  text: string;
  createdAt: number;
}

// ---------- Trade + teză ----------

export type ThesisTag = "narativă" | "momentum" | "smart money" | "revenire" | "altceva";

export interface Thesis {
  text: string;
  tag: ThesisTag;
}

export type ExitReason = "tp" | "sl" | "breakeven" | "trailing" | "timp" | "manual" | "2x";

export interface ExecConfig {
  /** comisionul platformei, transparent (monetizare); 0 în MVP */
  platformFeeBps: number;
  slippageBps: number;
  /** taxa de prioritate pe tranzacție, în $ (convertită din SOL la intrare) */
  priorityFeeUsd: number;
}

export type Preset = "turbo" | "normal" | "safe" | "advanced";

export interface Settings {
  preset: Preset;
  slippageBps: number;
  priorityFeeSol: number;
  /** de la ce creștere pe 5 minute mișcarea e „spike” */
  spikePct: number;
  /** propunere aplicată din Auto-Paper: spike-ul blochează intrarea, nu doar cere confirmare */
  spikeBlock?: boolean;
  /** propunere aplicată din Auto-Paper: atâtea verificări Trap Check N/A blochează intrarea */
  trapNaMax?: number;
  /** Burst Cadence: atâtea intrări în fereastra de minute de mai jos pornesc frâna */
  burstMax: number;
  burstWindowMin: number;
  /** Anti-Tilt: atâtea pierderi la rând */
  tiltLosses: number;
  /** datele mai vechi de atâtea secunde cer confirmare */
  staleSec: number;
  /** prețul mutat cu atâtea procente între previzualizare și execuție cere reconfirmare */
  requotePct: number;
  /** pozițiile peste acest procent din capital cer confirmare la Sell 100% */
  bigPositionPct: number;
  liveTick: boolean;
  notifications: boolean;
  /** ordinele limită expiră după atâtea minute */
  orderTtlMin: number;
  /** Ghidat (implicit) sau Pro: schimbă prezentarea și viteza, nu regulile */
  uiMode?: "ghidat" | "pro";
  /** Complet (trei coloane, grafic) sau Companion (o coloană îngustă lângă alt terminal: frână, J7, validare) */
  layout?: "complet" | "companion";
  /** presete de sumă fixe în moneda nativă (implicit) sau în % din capital */
  sizeMode?: "fix" | "pct";
}

export type Mode = "demo" | "live";

// ---------- LIVE ----------

/** Plafoanele LIVE și Kill-Switch-ul. Se salvează; se aplică doar în modul LIVE. */
export interface LiveConfig {
  /** plafonul pe o cumpărare, în $ */
  maxBuyUsd: number;
  /** alunecarea maximă acceptată în LIVE, în bps */
  maxSlippageBps: number;
  /** taxa de prioritate maximă, în SOL */
  maxPriorityFeeSol: number;
  /** oprit = nicio cumpărare LIVE; vânzările rămân posibile */
  killSwitch: boolean;
  /** cere providerului trimiterea protejată (bundle Jito / RPC privat) împotriva sandwich-ului */
  mevProtect: boolean;
}

/** Starea wallet-ului, citită din extensie (doar adresa publică) și din RPC (balanța). Nu se salvează. */
export interface WalletInfo {
  status: "absent" | "disconnected" | "connecting" | "connected" | "error";
  address?: string;
  chain?: Chain;
  /** balanța în moneda nativă; lipsă = necunoscută */
  balanceNative?: number;
  error?: string;
}

/** O tranzacție LIVE trimisă spre provider, până la confirmare sau eșec. */
export interface LiveTx {
  id: string;
  side: "buy" | "sell";
  tokenId: string;
  symbol: string;
  createdAt: number;
  /** queued: încă netrimisă · sent: la provider · unknown: fără răspuns în timp util, de verificat în wallet */
  status: "queued" | "sent" | "unknown";
  sentAt?: number;
  /** cumpărare: suma și trade-ul care se deschide la confirmare */
  sizeUsd?: number;
  proto?: Trade;
  /** vânzare: din ce trade, cât la sută, din ce motiv */
  tradeId?: string;
  pct?: number;
  reason?: ExitReason;
}

/** Ce întoarce providerul pentru o tranzacție. */
export type Settlement =
  | { ok: true; signature: string; qty: number; avgPrice: number; feeUsd: number; proceedsUsd?: number }
  | { ok: false; error: string };

/** O decizie de cumpărare oprită sau ajustată de frână: baza jurnalului pe tip de setup. */
export interface BrakeEvent {
  at: number;
  symbol: string;
  move: "spike" | "normal";
  sizeUsd: number;
  outcome: "blocat" | "oprit" | "renunțat" | "confirmat";
  fact: string;
}

export interface LimitOrder {
  id: string;
  tokenId: string;
  symbol: string;
  triggerPrice: number;
  sizeUsd: number;
  thesis: Thesis;
  acceptedWarnings: boolean;
  createdAt: number;
  expiresAt: number;
  status: "open" | "filled" | "cancelled" | "expired";
  note?: string;
}

export interface PriceAlert {
  id: string;
  tokenId: string;
  symbol: string;
  op: "above" | "below";
  price: number;
  createdAt: number;
  firedAt?: number;
}

export interface Trade {
  id: string;
  day: string; // AAAA-LL-ZZ, ziua sesiunii
  tokenId: string;
  symbol: string;
  ca: string;
  sizeUsd: number;
  feeUsd: number;
  entryPrice: number;
  qty: number;
  remainingQty: number;
  realizedUsd: number;
  tpPct: number;
  slPct: number;
  partialPct: number;
  maxHoldMin: number;
  tpHit: boolean;
  trailPct: number;
  peakPrice: number;
  exec: ExecConfig;
  openedAt: number;
  closedAt?: number;
  exitPrice?: number;
  exitReason?: ExitReason;
  pnlUsd?: number;
  thesis: Thesis;
  /** instantaneul verificărilor la intrare: baza statisticilor Pro (ce reguli încalci, ce teze câștigă) */
  checksAtEntry: Check[];
  acceptedWarnings: boolean;
  mode: "paper" | "live";
  /** 2x Auto-Breakeven: la ≥ 2× intrarea vinde 50% și păstrează restul ca moonbag */
  auto2x: boolean;
  recovered?: { at: number; price: number; usd: number };
  /** cum arăta mișcarea la intrare: baza lecțiilor „spike vs. tracțiune normală” */
  entryMove: "spike" | "normal";
  /** ce a semnalat frâna la intrare (fapte), dacă a semnalat ceva */
  brakeReasons: string[];
  note?: string;
  /** injectat de un scenariu de stres DEMO: contează pentru Anti-Tilt și sesiune, nu și pentru validare sau lecții */
  stress?: boolean;
  /** deschis de Auto-Paper Lab: registru separat, nu intră în validarea utilizatorului */
  source?: "auto-paper";
  /** ce a văzut laboratorul la intrare */
  labSnap?: LabSnap;
}

// ---------- Rezultatul evaluării ----------

export type Status = "pass" | "warn" | "fail" | "unknown";

export interface Check {
  ruleId: string;
  label: string;
  status: Status;
  actual: string;
  severity: Severity;
}

export type SessionState = "active" | "cooldown" | "limit";

export interface SessionView {
  state: SessionState;
  reason?: string;
  tradesUsed: number;
  tradesMax: number | null;
  riskUsedPct: number;
  riskMaxPct: number | null;
  cooldownUntil?: number;
  lossStreak: number;
  maxPositionUsd: number | null;
  /** plafonul impus de „nu mări miza după pierdere” */
  sizeCapAfterLossUsd: number | null;
  minThesisWords: number;
  exit: ExitRule;
}


// ---------- Starea durabilă ----------

/** Tot ce se salvează, se exportă și se importă. Restul stării (confirmări, filtre, toasturi) e efemer. */
export interface Durable {
  mode: Mode;
  chain: Chain;
  /** numerarul DEMO liber, în $; nu coboară niciodată sub 0 */
  cashUsd: number;
  /** capitalul de pornire, în $: baza pentru riscul zilnic și plafoane */
  bankrollUsd: number;
  rules: Rule[];
  ideas: Idea[];
  trades: Trade[];
  orders: LimitOrder[];
  alerts: PriceAlert[];
  settings: Settings;
  tokens: Token[];
  selectedId: string | null;
  watchlist: string[];
  tracked: TrackedWallet[];
  /** de câte ori a intervenit frâna la o cumpărare */
  brakeHits: number;
  /** ziua în care bannerul Anti-Tilt a fost ascuns */
  tiltHiddenDay: string | null;
  live: LiveConfig;
  liveTxs: LiveTx[];
  /** ultimele decizii oprite sau ajustate de frână (limitat) */
  brakeLog: BrakeEvent[];
  /** Auto-Paper Lab: doar DEMO, registru separat */
  lab: LabState;
  /** J7 Social Bridge: endpoint-ul opțional, evenimentele și istoricul (link X / cont → CA). Fără credențiale. */
  j7: J7State;
}
