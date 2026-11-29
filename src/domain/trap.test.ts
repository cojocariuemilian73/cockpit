// Trap Check: pragurile, N/A onest și legătura cu frâna BUY. SELL / 2x rămân libere (în store/trap.test.ts).

import { describe, expect, it } from "vitest";
import { assessBuy, type BuyInput } from "./brake";
import { evaluateSession } from "./rules";
import { DEFAULT_RULES, DEFAULT_SETTINGS } from "./defaults";
import { DAY, NOW, goodToken } from "./fixtures";
import { TRAP, trapCheck, trapSummary } from "./trap";
import { findOg, type DsPair } from "../data/live";
import type { Token } from "./types";

const input = (token: Token): BuyInput => ({
  token, rules: DEFAULT_RULES, session: evaluateSession(DEFAULT_RULES, [], 2000, DAY, NOW), bankrollUsd: 2000, cashUsd: 2000,
  sizeUsd: 50, thesisText: "a supraviețuit migrării și lichiditatea crește", exec: { platformFeeBps: 0, slippageBps: 100, priorityFeeUsd: 0.15 },
  settings: DEFAULT_SETTINGS, mode: "demo", now: NOW, consecutiveLosses: 0, entriesInWindow: 0,
});
const withTrap = (trap: Token["trap"], metrics: Token["metrics"] = {}): Token => ({ ...goodToken, trap: { ...goodToken.trap, ...trap }, metrics: { ...goodToken.metrics, ...metrics } });
const level = (t: Token, key: string) => trapCheck(t).find((i) => i.key === key)!.level;
const decide = (t: Token) => assessBuy(input(t)).decision;
const SEV = { none: 0, caution: 1, high: 2, block: 3 } as const;

describe("Trap Check: pragurile", () => {
  it("tokenul curat: totul OK, frâna nu se activează", () => {
    expect(trapSummary(trapCheck(goodToken))).toEqual({ red: 0, warn: 0, na: 0 });
    expect(decide(goodToken).severity).toBe("none");
  });

  it("snipe peste 30% în 30 s = roșu, cu procent și wallet-uri; 15–30% = avertisment", () => {
    const t = withTrap({ sniped30sPct: 61, sniped30sWallets: 8 });
    expect(level(t, "snipe")).toBe("red");
    const d = decide(t);
    expect(SEV[d.severity]).toBeGreaterThanOrEqual(SEV.high);
    expect(d.requiresConfirmation).toBe(true);
    expect(d.facts).toContain("61% sniped în 30s (8 wallet-uri)");
    expect(level(withTrap({ sniped30sPct: TRAP.snipeRed }), "snipe")).toBe("warn"); // pragul e strict
    expect(level(withTrap({ sniped30sPct: 18 }), "snipe")).toBe("warn");
  });

  it("bundle peste 25% = roșu; faptul vine o singură dată, din Trap Check", () => {
    const t = withTrap({ bundleWallets: 6 }, { bundlePct: 27 });
    expect(level(t, "bundle")).toBe("red");
    const d = decide(t);
    expect(SEV[d.severity]).toBeGreaterThanOrEqual(SEV.high);
    expect(d.facts.filter((f) => /Bundle/.test(f))).toEqual(["Bundle ~27% (6 wallet-uri)"]);
  });

  it("dev cu monede moarte: 6/6 = roșu, 1/4 = avertisment, primul coin = OK", () => {
    const red = withTrap({ devCoins: 6 }, { devDead: 6 });
    expect(level(red, "dev")).toBe("red");
    expect(decide(red).facts.join(" ")).toMatch(/Dev: 6\/6 dead/);
    expect(decide(red).requiresConfirmation).toBe(true);
    expect(level(withTrap({ devCoins: 4 }, { devDead: 1 }), "dev")).toBe("warn");
    expect(trapCheck(goodToken).find((i) => i.key === "dev")!.fact).toBe("Dev: primul coin");
  });

  it("clonă: roșu, rezolvarea deschide OG-ul (fără cumpărare)", () => {
    const t = withTrap({ clone: true, og: { symbol: "PUFF", ca: "OGCA", chain: "solana" } });
    expect(level(t, "og")).toBe("red");
    const d = decide(t);
    expect(d.requiresConfirmation).toBe(true);
    expect(d.facts).toContain("Clonă — există OG PUFF");
    expect(d.fix).toMatchObject({ kind: "og" });
    expect(d.fix!.text).toMatch(/PUFF/);
  });

  it("X refolosit și wallet dev proaspăt: avertismente care cer confirmare", () => {
    const t = withTrap({ xReused: 2, devAgeH: 5 });
    expect(level(t, "xReuse")).toBe("warn");
    expect(level(t, "devAge")).toBe("warn");
    const d = decide(t);
    expect(d.requiresConfirmation).toBe(true);
    expect(d.facts.join(" ")).toMatch(/X refolosit \(2 coinuri vechi\)|Wallet dev < 24h/);
  });

  it("frâna arată cel mult 3 fapte scurte și o singură rezolvare, chiar cu toate semnalele roșii", () => {
    const t = withTrap({ clone: true, og: { symbol: "PUFF", ca: "OG" }, sniped30sPct: 61, sniped30sWallets: 8, devCoins: 9, xReused: 2, devAgeH: 3, bundleWallets: 6 }, { bundlePct: 27, devDead: 8 });
    const d = decide(t);
    expect(d.facts.length).toBeLessThanOrEqual(3);
    for (const f of d.facts) expect(f.length).toBeLessThanOrEqual(40);
    expect(d.fix).toBeDefined();
    const all = trapCheck(t).map((i) => i.fact).join(" ");
    expect(all).not.toMatch(/NaN|Infinity|undefined/);
  });
});

describe("Trap Check: N/A nu e sigur", () => {
  it("fără date de trap: șase N/A, nimic OK, frâna le pune la Date indisponibile și cere confirmare", () => {
    const t: Token = { ...goodToken, trap: undefined, metrics: { ...goodToken.metrics, bundlePct: undefined, devDead: undefined } };
    const items = trapCheck(t);
    expect(items.every((i) => i.level === "na")).toBe(true);
    expect(trapSummary(items).na).toBe(6);
    const d = decide(t);
    expect(d.severity).not.toBe("none");
    expect(d.requiresConfirmation).toBe(true);
    expect(d.facts.join(" ")).toMatch(/N\/A|indisponibil/i);
  });

  it("valori stricate (NaN, negative) sunt N/A, nu OK", () => {
    const t = withTrap({ sniped30sPct: Number.NaN, devAgeH: -1, xReused: Infinity });
    expect(level(t, "snipe")).toBe("na");
    expect(level(t, "devAge")).toBe("na");
    expect(level(t, "xReuse")).toBe("na");
  });
});

describe("OG / clonă din DexScreener (live, gratuit)", () => {
  const pair = (address: string, symbol: string, createdAt: number, liq = 50_000): DsPair => ({
    chainId: "solana", dexId: "raydium", pairAddress: `p-${address}`, baseToken: { address, name: symbol, symbol }, quoteToken: { symbol: "SOL" },
    liquidity: { usd: liq }, pairCreatedAt: createdAt,
  });
  const me = { chain: "solana" as const, ca: "NEW", symbol: "PUFF", metrics: { ageMin: 30 } };

  it("găsește OG-ul mai vechi cu același simbol, pe aceeași rețea", () => {
    const r = findOg([pair("NEW", "PUFF", NOW - 30 * 60_000), pair("OLD", "puff", NOW - 90 * 86_400_000)], me, NOW);
    expect(r).toEqual({ clone: true, og: { symbol: "puff", ca: "OLD", chain: "solana" }, source: "live" });
  });

  it("ignoră praful (< 1.000 $) și alte rețele; fără perechi comparabile = N/A", () => {
    expect(findOg([pair("NEW", "PUFF", NOW - 30 * 60_000), pair("DUST", "PUFF", NOW - 86_400_000, 200)], me, NOW)).toEqual({ clone: false, source: "live" });
    expect(findOg([{ ...pair("OLD", "PUFF", NOW - 86_400_000), chainId: "base" }], me, NOW)).toBeUndefined();
  });
});
