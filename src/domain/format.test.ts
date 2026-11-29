// Prețuri foarte mici lizibile, copierea CA-ului, pașii BUY pe trei stări, mișcarea bruscă și motivele „ascunse de reguli”.

import { describe, expect, it } from "vitest";
import { compactPrice, copyText, exactPrice, fmtPrice } from "./format";
import { assessBuy, type BuyInput } from "./brake";
import { evaluateSession } from "./rules";
import { DEFAULT_RULES, DEFAULT_SETTINGS } from "./defaults";
import { DAY, NOW, goodToken } from "./fixtures";
import { guideSteps } from "./guide";
import { filterTokens, suddenMove } from "./signals";

describe("prețuri foarte mici", () => {
  it("sub 0,0001 $, zerourile devin indice cu 4 cifre semnificative; nimic nu se trunchiază la zero", () => {
    expect(fmtPrice(1.234e-13)).toBe("$0.0₁₂1234");
    expect(fmtPrice(0.00000004123)).toBe("$0.0₇4123");
    expect(fmtPrice(0.000012)).toBe("$0.0₄12");
    expect(fmtPrice(1.2e-13)).not.toMatch(/^\$0\.0+$/);
  });

  it("prețurile obișnuite rămân ca înainte; valorile invalide sunt N/A, nu NaN", () => {
    expect(fmtPrice(0.0013216)).toBe("$0.001322");
    expect(fmtPrice(0.02689)).toBe("$0.02689");
    expect(fmtPrice(1.5)).toBe("$1.5");
    for (const v of [0, -1, NaN, Infinity]) expect(fmtPrice(v)).toBe("N/A");
    expect(compactPrice(9.99996e-6)).toBe("0.0₄1"); // rotunjirea urcă un ordin, fără „10000”
  });

  it("tooltip-ul dă valoarea exactă", () => {
    expect(exactPrice(1.234e-13)).toBe("$0.0000000000001234");
  });
});

describe("copierea CA-ului", () => {
  it("scrie exact CA-ul; fără clipboard sau la eroare raportează false, fără să arunce", async () => {
    let got = "";
    expect(await copyText("CA123", { writeText: async (t) => { got = t; } })).toBe(true);
    expect(got).toBe("CA123");
    expect(await copyText("CA123", undefined)).toBe(false);
    expect(await copyText("CA123", { writeText: async () => { throw new Error("blocat"); } })).toBe(false);
    expect(await copyText("", { writeText: async () => {} })).toBe(false);
  });
});

const input = (p: Partial<BuyInput> = {}): BuyInput => ({
  token: goodToken, rules: DEFAULT_RULES, session: evaluateSession(DEFAULT_RULES, [], 2000, DAY, NOW), bankrollUsd: 2000, cashUsd: 2000,
  sizeUsd: 50, thesisText: "a supraviețuit migrării și lichiditatea crește", exec: { platformFeeBps: 0, slippageBps: 100, priorityFeeUsd: 0.15 },
  settings: DEFAULT_SETTINGS, mode: "demo", now: NOW, consecutiveLosses: 0, entriesInWindow: 0, ...p,
});
const stateOf = (v: ReturnType<typeof guideSteps>, k: string) => v.find((s) => s.key === k)!;

describe("pașii BUY: îndeplinit / atenție / blochează", () => {
  it("token curat, teză scrisă: toți pașii îndepliniți", () => {
    expect(guideSteps(assessBuy(input()), 7, 5).map((s) => s.state)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
  });

  it("mărime peste plafon și teză incompletă blochează, cu ce lipsește", () => {
    const v = guideSteps(assessBuy(input({ sizeUsd: 5000, thesisText: "doar trei cuvinte" })), 3, 5);
    expect(stateOf(v, "marime")).toMatchObject({ state: "block", ok: false });
    expect(stateOf(v, "marime").hint).toMatch(/peste plafon/);
    expect(stateOf(v, "teza")).toMatchObject({ state: "block", hint: "lipsesc 2 cuv." });
  });

  it("LP neblocat cere atenție la lichiditate; lichiditatea N/A la fel", () => {
    const lp = guideSteps(assessBuy(input({ token: { ...goodToken, flags: { ...goodToken.flags, lpBurned: false } } })), 7, 5);
    expect(stateOf(lp, "lichiditate")).toMatchObject({ state: "warn", hint: "LP nears / neblocat" });
    const na = guideSteps(assessBuy(input({ token: { ...goodToken, metrics: { ...goodToken.metrics, liquidityUsd: undefined } } })), 7, 5);
    expect(stateOf(na, "lichiditate").state).toBe("warn");
  });

  it("o regulă critică încălcată blochează contractul și frâna", () => {
    const v = guideSteps(assessBuy(input({ token: { ...goodToken, flags: { ...goodToken.flags, mintRenounced: false } } })), 7, 5);
    expect(stateOf(v, "contract").state).toBe("block");
    expect(stateOf(v, "frana").state).toBe("block");
  });
});

describe("mișcare bruscă și motivele filtrării", () => {
  it("o cădere de ≥ 10% în 5 min apare lângă tracțiune; contradicția cu „cumpărătorii domină” e marcată", () => {
    expect(suddenMove({ ...goodToken, change5mPct: 3 })).toBeNull();
    expect(suddenMove({ ...goodToken, change5mPct: -18, txns5m: { buys: 80, sells: 20 } })).toEqual({ dir: "down", pct: -18, conflict: true });
    expect(suddenMove({ ...goodToken, change5mPct: 25, txns5m: { buys: 80, sells: 20 } })).toEqual({ dir: "up", pct: 25, conflict: false });
    expect(suddenMove({ ...goodToken, change5mPct: NaN })).toBeNull();
  });

  it("tokenii ascunși de reguli vin cu motivele, cele mai dese primele", () => {
    const list = [
      goodToken,
      { ...goodToken, id: "b", metrics: { ...goodToken.metrics, liquidityUsd: 10_000 } },
      { ...goodToken, id: "c", metrics: { ...goodToken.metrics, liquidityUsd: 9_000 }, flags: { ...goodToken.flags, mintRenounced: false } },
    ];
    const r = filterTokens(list, [], DEFAULT_RULES, true);
    expect(r.hiddenByRules).toBe(2);
    expect(r.hiddenReasons[0]).toMatchObject({ n: 2 });
    expect(r.hiddenReasons[0].label).toMatch(/Lichiditate/);
    expect(r.hiddenReasons.reduce((s, x) => s + x.n, 0)).toBe(3);
  });
});
