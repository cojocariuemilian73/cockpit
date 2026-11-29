import { describe, expect, it } from "vitest";
import { PCT_PRESETS, amountPresets, guideSteps, holdMs, plainWhy, uiModeOf, visiblePresets } from "./guide";
import { assessBuy, type BuyInput } from "./brake";
import { evaluateSession } from "./rules";
import { DEFAULT_RULES, DEFAULT_SETTINGS } from "./defaults";
import { DAY, NOW, goodToken } from "./fixtures";

const input = (p: Partial<BuyInput> = {}): BuyInput => ({
  token: goodToken, rules: DEFAULT_RULES, session: evaluateSession(DEFAULT_RULES, [], 2000, DAY, NOW), bankrollUsd: 2000, cashUsd: 2000,
  sizeUsd: 50, thesisText: "a supraviețuit migrării și lichiditatea crește", exec: { platformFeeBps: 0, slippageBps: 100, priorityFeeUsd: 0.15 },
  settings: DEFAULT_SETTINGS, mode: "demo", now: NOW, consecutiveLosses: 0, entriesInWindow: 0, ...p,
});

describe("Ghidat vs Pro", () => {
  it("implicit e Ghidat; Ghidat arată doar presetările prudente și cere o apăsare mai lungă", () => {
    expect(uiModeOf(DEFAULT_SETTINGS)).toBe("ghidat");
    expect(visiblePresets("ghidat", ["turbo", "normal", "safe", "advanced"])).toEqual(["normal", "safe"]);
    expect(visiblePresets("pro", ["turbo", "normal", "safe", "advanced"])).toHaveLength(4);
    expect(holdMs("ghidat")).toBeGreaterThan(holdMs("pro"));
  });

  it("presetele în % din capital se convertesc în moneda nativă, rotunjit în jos, fără NaN", () => {
    const a = amountPresets("pct", [0.1, 0.5, 1, 5], 1500, 150);
    expect(a.map((x) => x.label)).toEqual(PCT_PRESETS.map((p) => `${p}%`));
    expect(a[1]).toMatchObject({ amount: "0.1", usd: 15 }); // 1% din 1500 $ = 15 $ = 0,1 SOL
    for (const x of a) expect(x.usd).toBeLessThanOrEqual((1500 * Number(x.label.slice(0, -1))) / 100 + 1e-9);
    // fără preț nativ sau capital, presetele revin la sumele fixe: niciun NaN
    for (const x of amountPresets("pct", [0.1, 0.5], 0, NaN)) expect(Number.isFinite(x.usd)).toBe(true);
  });

  it("pașii Ghidat: un token curat cu teză are toate bifele; fără teză, pasul „Teză” rămâne deschis", () => {
    const words = 6;
    expect(guideSteps(assessBuy(input()), words, 5).every((s) => s.ok)).toBe(true);
    const noThesis = guideSteps(assessBuy(input({ thesisText: "" })), 0, 5);
    expect(noThesis.find((s) => s.key === "teza")!.ok).toBe(false);
    expect(noThesis.find((s) => s.key === "frana")!.ok).toBe(false);
  });

  it("lichiditatea necunoscută nu bifează pasul de lichiditate", () => {
    const v = assessBuy(input({ token: { ...goodToken, metrics: { ...goodToken.metrics, liquidityUsd: undefined } } }));
    expect(guideSteps(v, 6, 5).find((s) => s.key === "lichiditate")!.ok).toBe(false);
  });

  it("explicația simplă urmează cauza; nimic de explicat când frâna nu intervine", () => {
    expect(plainWhy(assessBuy(input()).decision)).toBeNull();
    expect(plainWhy(assessBuy(input({ token: { ...goodToken, change5mPct: 90 } })).decision)).toMatch(/Spike/);
    expect(plainWhy(assessBuy(input({ thesisText: "" })).decision)).toMatch(/Teza/);
    expect(plainWhy(assessBuy(input({ mode: "live" })).decision)).toMatch(/LIVE/);
    expect(plainWhy(assessBuy(input({ consecutiveLosses: 4 })).decision)).toMatch(/Anti-Tilt/);
  });

  it("modul nu schimbă frâna: aceeași decizie în Ghidat și în Pro", () => {
    const g = assessBuy(input({ settings: { ...DEFAULT_SETTINGS, uiMode: "ghidat" }, token: { ...goodToken, change5mPct: 90 } })).decision;
    const p = assessBuy(input({ settings: { ...DEFAULT_SETTINGS, uiMode: "pro" }, token: { ...goodToken, change5mPct: 90 } })).decision;
    expect(p).toEqual(g);
  });
});
