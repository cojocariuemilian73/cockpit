// Auto-Paper Lab la alertele J7: decizie imediată (fără să aștepte scanarea de 20 s), intrare pe caz curat,
// respingere cu motiv clar (X refolosit, lichiditate mică), o singură evaluare pe alertă, nimic în LIVE sau cu laboratorul oprit.

import { describe, expect, it } from "vitest";
import { createState, durableOf, reducer, type Action, type State } from "./cockpit";
import { checkInvariants } from "../domain/invariants";
import { edgeReport } from "../domain/validation";
import { parseJ7Paste, type J7Event } from "../data/j7Bridge";
import { exportDurable, parseImport } from "../domain/schema";
import { NOW } from "../domain/fixtures";
import type { Token } from "../domain/types";

const CA1 = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr";
const CA2 = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const CA3 = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const run = (s: State, ...as: Action[]) => as.reduce(reducer, s);
const ok = (s: State) => expect(checkInvariants(durableOf(s))).toEqual([]);
const alert = (ca: string, extra = "", ts = NOW): J7Event => parseJ7Paste(`New CA from @MoonDev ${ca} ${extra}`, ts)!;
/** un token adus de J7: copia lui PUFF (curat), cu alt CA; `metrics` suprascrie */
function j7Token(s: State, ca: string, symbol: string, metrics: Partial<Token["metrics"]> = {}): Token {
  const puff = s.tokens.find((t) => t.symbol === "PUFF" && !t.trap?.clone)!;
  return { ...puff, id: `j7-${symbol}`, ca, symbol, name: symbol, metrics: { ...puff.metrics, ...metrics }, trap: { ...puff.trap, xReused: undefined } };
}
const labOn = () => run(createState(NOW), { type: "labToggle", on: true });
const lastLog = (s: State) => s.lab.log.at(-1)!;

describe("Auto-Paper: alerta J7 se evaluează imediat", () => {
  it("token curat deja încărcat + alertă nouă → intră pe loc, cu motivul exact, fără niciun tick", () => {
    let s = labOn();
    const t = j7Token(s, CA1, "GOOD");
    s = run(s, { type: "addTokens", tokens: [t] });
    expect(s.lab.trades).toHaveLength(0); // scanarea n-a rulat: fără tick
    s = run(s, { type: "j7Ingest", events: [alert(CA1)] });
    const tr = s.lab.trades.find((x) => x.tokenId === t.id);
    expect(tr).toBeDefined();
    expect(tr!.openedAt).toBe(s.now);
    expect(tr!.source).toBe("auto-paper");
    expect(lastLog(s)).toMatchObject({ kind: "intrat", via: "j7", tokenId: t.id });
    expect(lastLog(s).reason).toMatch(/^Intrare auto pe alertă J7 · @moondev · reguli trecute/);
    expect(s.lab.lastScanAt).toBe(0);
    ok(s);
  });

  it("„Lipește din J7”: alerta vine înaintea tokenului; decizia se ia când tokenul se încarcă", () => {
    let s = run(labOn(), { type: "j7Ingest", events: [alert(CA1)] });
    expect(s.lab.log).toHaveLength(0);
    s = run(s, { type: "addToken", token: j7Token(s, CA1, "LATE") });
    expect(lastLog(s)).toMatchObject({ kind: "intrat", via: "j7" });
    expect(s.lab.trades).toHaveLength(1);
  });

  it("X refolosit: același link X apare pe alt CA → respins, cu motivul în jurnal, fără poziție", () => {
    let s = labOn();
    // CA3 e originalul de pe link (nu e încărcat); CA2 vine apoi pe același link
    s = run(s, { type: "j7Ingest", events: [alert(CA3, "https://x.com/puffcoin", NOW - 60_000)] });
    s = run(s, { type: "addTokens", tokens: [j7Token(s, CA2, "COPY")] }, { type: "j7Ingest", events: [alert(CA2, "https://twitter.com/PuffCoin/", NOW)] });
    expect(s.tokens.find((t) => t.ca === CA2)!.trap?.xReused).toBe(1);
    expect(lastLog(s)).toMatchObject({ kind: "refuzat", via: "j7", reason: "Respins alertă J7 · @moondev · X refolosit (1 coin vechi)" });
    expect(s.lab.trades.some((t) => t.tokenId === "j7-COPY")).toBe(false);
    ok(s);
  });

  it("lichiditate sub pragul activ → respins, cu regula încălcată în motiv", () => {
    let s = labOn();
    s = run(s, { type: "addTokens", tokens: [j7Token(s, CA1, "THIN", { liquidityUsd: 20_000 })] }, { type: "j7Ingest", events: [alert(CA1)] });
    expect(lastLog(s).kind).toBe("refuzat");
    expect(lastLog(s).reason).toMatch(/^Respins alertă J7 · @moondev · Lichiditate/);
    expect(s.lab.trades).toHaveLength(0);
  });

  it("date critice lipsă (lichiditate N/A) → respins, chiar dacă frâna doar ar cere confirmare", () => {
    let s = labOn();
    s = run(s, { type: "addTokens", tokens: [j7Token(s, CA1, "NOLIQ", { liquidityUsd: undefined })] }, { type: "j7Ingest", events: [alert(CA1)] });
    expect(lastLog(s)).toMatchObject({ kind: "refuzat", reason: "Respins alertă J7 · @moondev · date critice lipsă: lichiditate N/A" });
    expect(s.lab.trades).toHaveLength(0);
  });

  it("o alertă se evaluează o singură dată; a doua alertă pe același token deschis e respinsă clar", () => {
    let s = labOn();
    s = run(s, { type: "addTokens", tokens: [j7Token(s, CA1, "ONCE")] });
    const a = alert(CA1);
    s = run(s, { type: "j7Ingest", events: [a] });
    const after = s;
    expect(run(s, { type: "j7Ingest", events: [a] })).toBe(after);
    s = run(s, { type: "j7Ingest", events: [alert(CA1, "again", NOW + 1000)] });
    expect(lastLog(s).reason).toBe("Respins alertă J7 · @moondev · poziție deja deschisă pe token");
    expect(s.lab.trades).toHaveLength(1);
  });

  it("jurnalul J7 se salvează și se reimportă", () => {
    let s = labOn();
    s = run(s, { type: "addTokens", tokens: [j7Token(s, CA1, "SAVE")] }, { type: "j7Ingest", events: [alert(CA1)] });
    const r = parseImport(exportDurable(durableOf(s), 0));
    expect(r.ok && r.data.lab).toEqual(s.lab);
  });
});

describe("Alertele J7 nu ating Validarea ta și nu fac nimic în LIVE", () => {
  it("laborator oprit: alerta intră doar în feed, nicio decizie", () => {
    let s = createState(NOW);
    s = run(s, { type: "addTokens", tokens: [j7Token(s, CA1, "OFF")] }, { type: "j7Ingest", events: [alert(CA1)] });
    expect(s.lab.log).toHaveLength(0);
    expect(s.lab.trades).toHaveLength(0);
    expect(s.j7.events).toHaveLength(1);
  });

  it("LIVE: laboratorul e oprit, nu se deschide nimic, niciun ordin real", () => {
    let s = run(labOn(), { type: "mode", mode: "live" });
    s = run(s, { type: "addTokens", tokens: [j7Token(s, CA1, "LIVE")] }, { type: "j7Ingest", events: [alert(CA1)] });
    expect(s.lab.on).toBe(false);
    expect(s.lab.trades).toHaveLength(0);
    expect(s.lab.log).toHaveLength(0);
    expect(s.liveTxs).toHaveLength(0);
    expect(s.trades).toHaveLength(0);
  });

  it("în DEMO, intrarea auto pe J7 nu scrie în registrul tău și nu atinge numerarul", () => {
    let s = labOn();
    const cash = s.cashUsd;
    s = run(s, { type: "addTokens", tokens: [j7Token(s, CA1, "ISO")] }, { type: "j7Ingest", events: [alert(CA1)] });
    expect(s.lab.trades).toHaveLength(1);
    expect(s.trades).toHaveLength(0);
    expect(s.cashUsd).toBe(cash);
    expect(edgeReport(s.trades).stats.n).toBe(0);
    ok(s);
  });
});
