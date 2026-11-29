// J7 Local Bridge: un server mic, fără dependențe (doar node:http), care primește alertele din browserul unde e deschis J7
// și le dă Cockpit-ului. Nu cere și nu salvează nicio credențială J7; ascultă doar pe 127.0.0.1.
//
//   node scripts/j7-local-bridge.mjs            → http://127.0.0.1:8787
//   PORT=8790 node scripts/j7-local-bridge.mjs  → alt port
//   J7_ORIGIN=https://site-ul-j7 node ...        → permite bookmarklet-ul rulat pe pagina J7
//
//   GET  /health   → { ok: true, events: N }       (butonul „Testează” din Setări)
//   GET  /events   → { events: [...] }             (citit de Cockpit la 10 s)
//   POST /ingest   ← text brut sau JSON { text, xUrl?, authorHandle?, authorDisplayName?, extractedCa? }
//                    (userscript, bookmarklet sau webhook); extrage CA-ul, @autorul și link-ul X și pune alerta în coadă.

import http from "node:http";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export const MAX_EVENTS = 200;
export const MAX_BODY = 64 * 1024;

/** Origin-urile care pot citi bridge-ul: Cockpit pe GitHub Pages și orice localhost / 127.0.0.1 (dev). */
export const ALLOWED_ORIGINS = [/^https:\/\/cojocariuemilian73\.github\.io$/, /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/];
/** Origin-uri în plus (ex. site-ul J7, pentru bookmarklet), din J7_ORIGIN="https://site1,https://site2". */
export const parseOrigins = (raw) => String(raw ?? "").split(",").map((x) => x.trim().replace(/\/+$/, "")).filter((x) => /^https?:\/\/[^/\s]+$/.test(x));
export const originAllowed = (o, extra = []) => !!o && (ALLOWED_ORIGINS.some((re) => re.test(o)) || extra.includes(o));

const BASE58 = "[1-9A-HJ-NP-Za-km-z]";
const CA_RE = new RegExp(`(?<![1-9A-HJ-NP-Za-km-z])${BASE58}{32,44}(?![1-9A-HJ-NP-Za-km-z])`, "g");
const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
const X_RE = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([^\s?#]+)/i;
const HANDLE_RE = /(?:^|[^\w@])@([A-Za-z0-9_]{1,15})\b/;
const NOT_ACCOUNT = new Set(["i", "home", "search", "intent", "hashtag", "explore", "share", "settings"]);

/** Base58 de 32–44 caractere, cu litere și cifre (aceeași regulă ca în Cockpit). */
export const isSolanaCa = (v) => typeof v === "string" && new RegExp(`^${BASE58}{32,44}$`).test(v) && /\d/.test(v) && /[A-Za-z]/.test(v);

export function normalizeXUrl(raw) {
  const m = X_RE.exec(String(raw).trim());
  if (!m) return undefined;
  const parts = m[1].replace(/\/+$/, "").split("/").filter(Boolean);
  if (!parts.length) return undefined;
  if (!NOT_ACCOUNT.has(parts[0].toLowerCase())) parts[0] = parts[0].toLowerCase();
  return `https://x.com/${parts.join("/")}`;
}

/** Text sau obiect primit la /ingest → alertă în formatul citit de Cockpit (data/j7Bridge.ts). Null dacă nu e nimic util. */
export function toEvent(input, now = Date.now()) {
  const o = typeof input === "string" ? { text: input } : input && typeof input === "object" ? input : {};
  const text = String(o.text ?? "").replace(/​/g, "").trim().slice(0, 600);
  const extra = [o.xUrl, o.extractedCa].filter((x) => typeof x === "string").join("\n");
  const all = `${text}\n${extra}`;
  const xUrl = (all.match(URL_RE) ?? []).map(normalizeXUrl).find(Boolean);
  const bare = all.replace(URL_RE, " ");
  const ca = isSolanaCa(o.extractedCa) ? o.extractedCa : (bare.match(CA_RE) ?? []).find(isSolanaCa);
  if (!ca && !xUrl) return null;
  const fromUrl = xUrl ? xUrl.replace("https://x.com/", "").split("/")[0] : undefined;
  const rawHandle = typeof o.authorHandle === "string" ? o.authorHandle.replace(/^@/, "") : HANDLE_RE.exec(bare)?.[1] ?? (fromUrl && !NOT_ACCOUNT.has(fromUrl) ? fromUrl : undefined);
  const handle = rawHandle && /^[A-Za-z0-9_]{1,15}$/.test(rawHandle) ? rawHandle.toLowerCase() : undefined;
  const ts = typeof o.timestamp === "number" && Number.isFinite(o.timestamp) ? o.timestamp : now;
  const id = createHash("sha1").update(`${ca ?? ""}|${xUrl ?? ""}|${text}`).digest("hex").slice(0, 16);
  return {
    id, text: text || [ca, xUrl].filter(Boolean).join(" "), timestamp: ts,
    ...(handle ? { authorHandle: handle } : {}),
    ...(typeof o.authorDisplayName === "string" && o.authorDisplayName.trim() ? { authorDisplayName: o.authorDisplayName.trim().slice(0, 40) } : {}),
    ...(xUrl ? { xUrl } : {}), ...(ca ? { extractedCa: ca } : {}),
  };
}

/** Serverul: coada stă în memorie (se golește la repornire). */
export function createBridge({ log = () => {}, extraOrigins = [] } = {}) {
  /** @type {any[]} */
  let events = [];

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
    res.end(body === undefined ? "" : JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    const ok = originAllowed(origin, extraOrigins);
    const cors = ok
      ? { "Access-Control-Allow-Origin": origin, Vary: "Origin", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "content-type, accept", "Access-Control-Allow-Private-Network": "true", "Access-Control-Max-Age": "600" }
      : { Vary: "Origin" };
    // un site străin nu poate nici citi, nici scrie în coadă
    // cererile fără Origin (curl, webhook, userscript prin GM_xmlhttpRequest) trec; un site străin nu poate nici citi, nici scrie
    if (origin && !ok) { log(`refuzat origin ${origin} (adaugă-l în J7_ORIGIN dacă e site-ul J7)`); return send(res, 403, { ok: false, error: "origin nepermis" }, cors); }
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

    if (req.method === "OPTIONS") return send(res, 204, undefined, cors);
    if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true, events: events.length }, cors);
    if (req.method === "GET" && path === "/events") return send(res, 200, { events }, cors);
    if (req.method === "POST" && path === "/ingest") {
      let size = 0;
      const chunks = [];
      let aborted = false;
      // peste limită: restul corpului se ignoră (nu se ține în memorie), iar răspunsul 413 pleacă la final, curat
      req.on("data", (c) => {
        size += c.length;
        if (size > MAX_BODY) aborted = true;
        else chunks.push(c);
      });
      req.on("end", () => {
        if (aborted) return send(res, 413, { ok: false, error: "prea mare (max 64 KB)" }, { ...cors, Connection: "close" });
        const raw = Buffer.concat(chunks).toString("utf8");
        let input = raw;
        if (/^\s*[{[]/.test(raw)) { try { input = JSON.parse(raw); } catch { input = raw; } }
        const list = Array.isArray(input) ? input : [input];
        const added = [];
        for (const item of list.slice(0, 50)) {
          const ev = toEvent(item);
          if (!ev) continue;
          if (events.some((e) => e.id === ev.id)) continue; // aceeași alertă de două ori: o singură dată
          events = [ev, ...events].slice(0, MAX_EVENTS);
          added.push(ev);
          log(`+ ${ev.extractedCa ?? "-"} ${ev.authorHandle ? "@" + ev.authorHandle : ""} ${ev.xUrl ?? ""}`);
        }
        if (!added.length) return send(res, 400, { ok: false, error: "n-am găsit nici CA Solana, nici link x.com" }, cors);
        return send(res, 200, { ok: true, added: added.length, events: added }, cors);
      });
      return;
    }
    return send(res, 404, { ok: false, error: "doar /health, /events, /ingest" }, cors);
  });

  return { server, events: () => events, clear: () => { events = []; } };
}

// pornire directă: node scripts/j7-local-bridge.mjs
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 8787;
  const extraOrigins = parseOrigins(process.env.J7_ORIGIN);
  const { server } = createBridge({ extraOrigins, log: (m) => console.log(new Date().toLocaleTimeString("ro-RO"), m) });
  server.listen(port, "127.0.0.1", () => {
    console.log(`J7 Local Bridge pe http://127.0.0.1:${port}`);
    console.log(`  În Cockpit → Setări → J7 Social Bridge: http://127.0.0.1:${port}/events → Testează → Salvează`);
    console.log(`  Trimite o alertă: POST http://127.0.0.1:${port}/ingest (text sau JSON). Oprire: Ctrl+C`);
    if (extraOrigins.length) console.log(`  Origin-uri în plus: ${extraOrigins.join(", ")}`);
  });
}
