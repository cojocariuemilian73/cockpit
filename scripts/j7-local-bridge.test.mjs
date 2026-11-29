// Serverul bridge local (scripts/j7-local-bridge.mjs), testat ca JavaScript pur (proiectul nu are tipurile Node): /health, /events, /ingest, CORS și formatul citit de Cockpit.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import { createBridge, parseOrigins, toEvent } from "./j7-local-bridge.mjs";
import { parseJ7Payload } from "../src/data/j7Bridge.ts";

const CA1 = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr";
const COCKPIT = "https://cojocariuemilian73.github.io";
const bridge = createBridge({ extraOrigins: ["https://j7.example"] });
let port = 0;

beforeAll(() => new Promise((ok) => bridge.server.listen(0, "127.0.0.1", () => { port = bridge.server.address().port; ok(); })));
afterAll(() => new Promise((ok) => bridge.server.close(() => ok())));

function call(method, path, body, headers = {}) {
  return new Promise((ok, fail) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let raw = "";
      res.on("data", (c) => (raw += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, json: raw ? JSON.parse(raw) : null }));
    });
    req.on("error", fail);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

describe("J7 Local Bridge", () => {
  it("/health răspunde; preflight-ul de la Cockpit primește CORS complet și Private Network", async () => {
    const h = await call("GET", "/health", undefined, { origin: COCKPIT });
    expect(h.status).toBe(200);
    expect(h.json).toMatchObject({ ok: true });
    expect(h.headers["access-control-allow-origin"]).toBe(COCKPIT);
    const pre = await call("OPTIONS", "/events", undefined, { origin: "http://localhost:5190", "access-control-request-method": "GET", "access-control-request-private-network": "true" });
    expect(pre.status).toBe(204);
    expect(pre.headers).toMatchObject({ "access-control-allow-origin": "http://localhost:5190", "access-control-allow-private-network": "true" });
    expect(pre.headers["access-control-allow-methods"]).toMatch(/POST/);
  });

  it("/ingest primește text brut, extrage CA / @autor / link X; /events îl dă în formatul citit de Cockpit", async () => {
    bridge.clear();
    const r = await call("POST", "/ingest", `New CA from @MoonDev_ ${CA1} https://twitter.com/MoonDev_/status/123?s=20`, { "content-type": "text/plain" });
    expect(r.status).toBe(200);
    expect(r.json.added).toBe(1);
    const ev = await call("GET", "/events", undefined, { origin: COCKPIT });
    expect(ev.json.events[0]).toMatchObject({ extractedCa: CA1, authorHandle: "moondev_", xUrl: "https://x.com/moondev_/status/123" });
    const parsed = parseJ7Payload(ev.json, Date.now());
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ extractedCa: CA1, authorHandle: "moondev_", source: "j7-bridge" });
  });

  it("/ingest primește și JSON (de la un webhook / userscript); aceeași alertă de două ori intră o dată", async () => {
    bridge.clear();
    const body = JSON.stringify({ text: "relaunch", xUrl: "https://x.com/PuffCoin", extractedCa: CA1, authorHandle: "@PuffCoin" });
    expect((await call("POST", "/ingest", body, { "content-type": "application/json" })).status).toBe(200);
    expect((await call("POST", "/ingest", body, { "content-type": "application/json" })).status).toBe(400);
    expect(bridge.events()).toHaveLength(1);
    expect(bridge.events()[0]).toMatchObject({ authorHandle: "puffcoin", xUrl: "https://x.com/puffcoin", extractedCa: CA1 });
  });

  it("refuză: text fără CA și fără link X (400), corp prea mare (413), site străin (403), rută necunoscută (404)", async () => {
    expect((await call("POST", "/ingest", "gm")).status).toBe(400);
    expect((await call("POST", "/ingest", "x".repeat(70 * 1024))).status).toBe(413);
    const evil = await call("GET", "/events", undefined, { origin: "https://rau.example" });
    expect(evil.status).toBe(403);
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
    expect((await call("POST", "/ingest", `ca ${CA1}`, { origin: "https://rau.example" })).status).toBe(403);
    expect((await call("GET", "/nimic")).status).toBe(404);
  });

  it("site-ul J7 adăugat în J7_ORIGIN poate trimite alerte din bookmarklet", async () => {
    bridge.clear();
    const r = await call("POST", "/ingest", `ca ${CA1}`, { origin: "https://j7.example" });
    expect(r.status).toBe(200);
    expect(r.headers["access-control-allow-origin"]).toBe("https://j7.example");
    expect(parseOrigins("https://a.example/, nu-e-url, http://b.example:8080")).toEqual(["https://a.example", "http://b.example:8080"]);
  });

  it("parser-ul scriptului dă aceleași rezultate ca Cockpit pe cazurile de bază", () => {
    expect(toEvent("0OIl" + "1".repeat(40))).toBeNull();
    expect(toEvent(`https://x.com/i/communities/${"9".repeat(40)}`)?.extractedCa).toBeUndefined();
  });
});
