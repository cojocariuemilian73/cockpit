// J7 Social Bridge & Quick-Ingest: alertele sociale din J7 intră în Cockpit pe două căi sigure pentru GitHub Pages:
//   a) un endpoint local / propriu (ex. http://127.0.0.1:8787/events), citit periodic, fără chei sau credențiale;
//   b) textul lipit direct în feed-ul X (Quick-Ingest).
// Tot ce e aici e pur, în afară de `fetchJ7`, care primește fetch-ul din afară (testabil). Nicio credențială J7 nu se cere
// și nu se salvează: un URL cu utilizator/parolă sau cu parametri de tip cheie e refuzat.

import type { Chain, Tweet } from "../domain/types";

export type J7Source = "j7-bridge" | "j7-paste" | "demo";

export interface J7Event {
  id: string;
  authorHandle?: string;
  authorDisplayName?: string;
  text: string;
  timestamp: number;
  /** link-ul x.com normalizat, dacă există */
  xUrl?: string;
  /** contractul Solana găsit în text (base58), dacă există */
  extractedCa?: string;
  chain?: Chain;
  source: J7Source;
}

/** Istoricul local: cheie (link X / cont X) → CA-urile văzute pe ea, în ordinea apariției. */
export type J7Seen = Record<string, string[]>;

export interface J7State {
  endpoint?: string;
  events: J7Event[];
  seen: J7Seen;
}

export const J7_MAX_EVENTS = 100;
export const J7_MAX_KEYS = 500;
export const J7_TIMEOUT_MS = 4000;
export const J7_POLL_MS = 10_000;
export const DEFAULT_J7: J7State = { events: [], seen: {} };

const BASE58 = "[1-9A-HJ-NP-Za-km-z]";
const CA_RE = new RegExp(`(?<![1-9A-HJ-NP-Za-km-z])${BASE58}{32,44}(?![1-9A-HJ-NP-Za-km-z])`, "g");
const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
const X_RE = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([^\s?#]+)/i;
const HANDLE_RE = /(?:^|[^\w@])@([A-Za-z0-9_]{1,15})\b/;
/** căi x.com care nu sunt conturi */
const NOT_ACCOUNT = new Set(["i", "home", "search", "intent", "hashtag", "explore", "share", "settings"]);

/** Base58 de 32–44 caractere, cu litere și cifre: un șir doar din cifre (id de postare, telefon) nu e contract. */
export const isSolanaCa = (v: string): boolean => new RegExp(`^${BASE58}{32,44}$`).test(v) && /\d/.test(v) && /[A-Za-z]/.test(v);

/** Link-ul X normalizat: https://x.com/<cale>, fără query, fără „/” final, contul cu litere mici. */
export function normalizeXUrl(raw: string): string | undefined {
  const m = X_RE.exec(raw.trim());
  if (!m) return undefined;
  const parts = m[1].replace(/\/+$/, "").split("/").filter(Boolean);
  if (!parts.length) return undefined;
  if (!NOT_ACCOUNT.has(parts[0].toLowerCase())) parts[0] = parts[0].toLowerCase();
  return `https://x.com/${parts.join("/")}`;
}

/** Contul din link-ul X (x.com/<cont>/...), dacă link-ul e al unui cont. */
export function accountOf(xUrl: string): string | undefined {
  const first = xUrl.replace(/^https:\/\/x\.com\//, "").split("/")[0];
  return first && !NOT_ACCOUNT.has(first.toLowerCase()) && /^[A-Za-z0-9_]{1,15}$/.test(first) ? first.toLowerCase() : undefined;
}

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
};

/**
 * Textul lipit din J7 → eveniment. Extrage primul CA Solana din afara link-urilor, primul link x.com / twitter.com
 * și @autorul (din text sau, altfel, din link). Fără CA și fără link X, nu e o alertă utilizabilă: null.
 */
export function parseJ7Paste(text: string, now: number, source: J7Source = "j7-paste"): J7Event | null {
  const clean = text.replace(/​/g, "").trim();
  if (!clean) return null;
  const urls = clean.match(URL_RE) ?? [];
  const xUrl = urls.map(normalizeXUrl).find((u): u is string => !!u);
  // CA-ul se caută în textul fără link-uri, ca un id din URL să nu fie luat drept contract
  const bare = clean.replace(URL_RE, " ");
  const extractedCa = (bare.match(CA_RE) ?? []).find(isSolanaCa);
  if (!extractedCa && !xUrl) return null;
  const handle = HANDLE_RE.exec(bare)?.[1] ?? (xUrl ? accountOf(xUrl) : undefined);
  const firstLine = clean.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("http") && !l.startsWith("@") && l !== extractedCa);
  return {
    id: `${source}-${hash(`${clean}|${now}`)}`,
    ...(handle ? { authorHandle: handle.toLowerCase() } : {}),
    ...(firstLine && firstLine.length <= 40 && !isSolanaCa(firstLine) ? { authorDisplayName: firstLine } : {}),
    text: clean.slice(0, 600), timestamp: now,
    ...(xUrl ? { xUrl } : {}), ...(extractedCa ? { extractedCa, chain: "solana" as const } : {}),
    source,
  };
}

/** Cheile pe care se urmărește refolosirea: link-ul X exact și, pentru link-ul unui cont (nu al unei postări), contul. */
export function reuseKeys(ev: Pick<J7Event, "xUrl">): string[] {
  if (!ev.xUrl) return [];
  const keys = [`url:${ev.xUrl}`];
  const acct = accountOf(ev.xUrl);
  if (acct && !/\/status\//.test(ev.xUrl)) keys.push(`acct:${acct}`);
  return keys;
}

/** Notează perechea (link X / cont → CA). Întoarce istoricul nou și CA-ul inițial, dacă acesta e altul (refolosire). */
export function recordJ7(seen: J7Seen, ev: J7Event): { seen: J7Seen; reusedFrom?: string } {
  const ca = ev.extractedCa;
  if (!ca) return { seen };
  let next = seen;
  let reusedFrom: string | undefined;
  for (const k of reuseKeys(ev)) {
    const list = next[k] ?? [];
    if (list.length && list[0] !== ca && !reusedFrom) reusedFrom = list[0];
    if (!list.includes(ca)) next = { ...next, [k]: [...list, ca] };
  }
  const keys = Object.keys(next);
  if (keys.length > J7_MAX_KEYS) next = Object.fromEntries(keys.slice(keys.length - J7_MAX_KEYS).map((k) => [k, next[k]]));
  return { seen: next, ...(reusedFrom ? { reusedFrom } : {}) };
}

/** Pe câte CA-uri mai vechi au apărut link-urile X / conturile acestui CA. 0 = nicio refolosire văzută (nu „sigur”). */
export function xReusedFor(seen: J7Seen, ca: string): { count: number; firstCa?: string } {
  const earlier = new Set<string>();
  let firstCa: string | undefined;
  for (const list of Object.values(seen)) {
    const i = list.indexOf(ca);
    if (i <= 0) continue;
    firstCa ??= list[0];
    for (const x of list.slice(0, i)) earlier.add(x);
  }
  return { count: earlier.size, ...(firstCa ? { firstCa } : {}) };
}

/** Adaugă evenimente noi (după id), cele mai noi primele, mărginit. */
export function mergeEvents(prev: J7Event[], incoming: J7Event[]): { events: J7Event[]; added: J7Event[] } {
  const have = new Set(prev.map((e) => e.id));
  const added = incoming.filter((e, i) => !have.has(e.id) && incoming.findIndex((x) => x.id === e.id) === i);
  const events = [...added, ...prev].sort((a, b) => b.timestamp - a.timestamp).slice(0, J7_MAX_EVENTS);
  return { events, added };
}

// ---------- endpoint-ul local / propriu ----------

/** Motivul pentru care un URL de endpoint e refuzat, sau null dacă e acceptat. */
export function endpointProblem(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return "Nu e un URL valid."; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "Doar http:// sau https://.";
  if (u.username || u.password) return "Fără utilizator sau parolă în URL: J7 nu cere credențiale aici.";
  for (const k of u.searchParams.keys()) if (/key|token|secret|pass|auth|sig/i.test(k)) return "Fără chei sau tokenuri în URL.";
  return null;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** Răspunsul endpoint-ului (listă sau { events }) → evenimente validate. Ce nu se potrivește se ignoră. */
export function parseJ7Payload(json: unknown, now: number): J7Event[] {
  const list = Array.isArray(json) ? json : json && typeof json === "object" && Array.isArray((json as { events?: unknown }).events) ? (json as { events: unknown[] }).events : [];
  const out: J7Event[] = [];
  for (const raw of list.slice(0, J7_MAX_EVENTS)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const text = str(r.text) ?? "";
    const ts = typeof r.timestamp === "number" ? r.timestamp : typeof r.timestamp === "string" ? Date.parse(r.timestamp) : NaN;
    const parsed = parseJ7Paste([text, str(r.xUrl) ?? "", str(r.extractedCa) ?? ""].join("\n"), Number.isFinite(ts) ? ts : now, "j7-bridge");
    if (!parsed) continue;
    const ca = str(r.extractedCa);
    const handle = str(r.authorHandle)?.replace(/^@/, "").toLowerCase();
    out.push({
      ...parsed,
      id: `j7-${str(r.id) ?? parsed.id}`,
      text: text.slice(0, 600) || parsed.text,
      ...(ca && isSolanaCa(ca) ? { extractedCa: ca, chain: "solana" as const } : {}),
      ...(handle && /^[a-z0-9_]{1,15}$/.test(handle) ? { authorHandle: handle } : {}),
      ...(str(r.authorDisplayName) ? { authorDisplayName: str(r.authorDisplayName)!.slice(0, 40) } : {}),
    });
  }
  return out;
}

export type Fetcher = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/** Citește endpoint-ul J7, cu timeout. Aruncă la orice eroare: apelantul trece pe Demo / N/A. */
export async function fetchJ7(url: string, now: number, fetcher: Fetcher = fetch as unknown as Fetcher, timeoutMs = J7_TIMEOUT_MS): Promise<J7Event[]> {
  const bad = endpointProblem(url);
  if (bad) throw new Error(bad);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetcher(url, { signal: ctl.signal, headers: { accept: "application/json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return parseJ7Payload(await r.json(), now);
  } catch (e) {
    throw new Error(ctl.signal.aborted ? `fără răspuns în ${timeoutMs / 1000} s` : e instanceof Error ? e.message : "eroare");
  } finally {
    clearTimeout(timer);
  }
}

/** Testul de conexiune din Setări: întâi /health (bridge-ul local), apoi evenimentele. Niciodată nu aruncă. */
export async function testJ7(url: string, now: number, fetcher: Fetcher = fetch as unknown as Fetcher): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  try {
    const health = url.trim().replace(/\/events\/?$/, "/health");
    if (health !== url.trim()) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), J7_TIMEOUT_MS);
      try {
        const r = await fetcher(health, { signal: ctl.signal, headers: { accept: "application/json" } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
      } catch (e) {
        throw new Error(ctl.signal.aborted ? `fără răspuns în ${J7_TIMEOUT_MS / 1000} s` : e instanceof Error ? e.message : "eroare");
      } finally {
        clearTimeout(timer);
      }
    }
    const ev = await fetchJ7(url, now, fetcher);
    return { ok: true, count: ev.length };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "eroare" };
  }
}

/** Un eveniment J7 în forma unei postări din feed (fără vizualizări sau like-uri: nu le știm). */
export function j7ToTweet(e: J7Event): Tweet {
  const handle = e.authorHandle ?? "j7";
  return {
    id: e.id, author: { name: e.authorDisplayName ?? handle, handle, verified: false, avatarSeed: handle, kol: false },
    text: e.text, ts: e.timestamp, views: 0, likes: 0, ca: e.extractedCa, chain: e.chain, demo: e.source === "demo", j7: e.source, xUrl: e.xUrl,
  };
}
