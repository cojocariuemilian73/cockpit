import { describe, expect, it } from "vitest";
import { DEAD_MCAP, parseInsiders } from "./live";
import { assessBuy } from "../domain/brake";
import { evaluateSession, evaluateToken } from "../domain/rules";
import { riskScore } from "../domain/risk";
import { DEFAULT_RULES, DEFAULT_SETTINGS } from "../domain/defaults";
import { DAY, NOW, goodToken } from "../domain/fixtures";
import { createState, migrateV4 } from "../store/cockpit";

describe("insiderii din raportul RugCheck", () => {
  it("transformă deținerile în procente din supply", () => {
    const r = parseInsiders({
      creator: "dev", creatorBalance: 50, token: { supply: 1000 }, graphInsidersDetected: 12,
      insiderNetworks: [{ size: 8, type: "transfer", currentHolding: 150 }, { size: 4, type: "trade", currentHolding: 100 }],
      creatorTokens: [{ mint: "a", marketCap: 2000 }, { mint: "b", marketCap: DEAD_MCAP + 1 }, { mint: "c" }],
    });
    expect(r.metrics).toEqual({ devHoldPct: 5, insiderPct: 25, devDead: 2 });
    expect(r.insiders).toMatchObject({ creator: "dev", wallets: 12, networks: [{ size: 8, pct: 15 }, { size: 4, pct: 10 }] });
  });

  it("ce lipsește din raport rămâne N/A, nu zero", () => {
    expect(parseInsiders({}).metrics).toEqual({});
    expect(parseInsiders({ token: { supply: 0 }, creator: "dev", creatorBalance: 5 }).metrics).toEqual({});
    const noHistory = parseInsiders({ token: { supply: 100 }, creatorTokens: null });
    expect(noHistory.metrics.devDead).toBeUndefined();
    expect(noHistory.metrics.devHoldPct).toBeUndefined();
    expect(noHistory.metrics.insiderPct).toBe(0);
  });

  it("valorile absurde nu produc NaN și nu trec de 100%", () => {
    const r = parseInsiders({ creator: "d", creatorBalance: Number.NaN, token: { supply: 10 }, insiderNetworks: [{ currentHolding: 500 }, { currentHolding: Infinity }] });
    expect(r.metrics.insiderPct).toBe(100);
    expect(r.metrics.devHoldPct).toBeUndefined();
    for (const v of Object.values(r.metrics)) expect(Number.isFinite(v)).toBe(true);
  });

  it("insiderii mulți și dev-ul cu monede moarte ridică frâna și scorul de risc", () => {
    const t = { ...goodToken, metrics: { ...goodToken.metrics, insiderPct: 35, devDead: 4 } };
    const checks = evaluateToken(t, DEFAULT_RULES);
    expect(checks.filter((c) => c.status === "warn").map((c) => c.label).join(" ")).toMatch(/Insiderii dețin.*Monede moarte/);
    const d = assessBuy({
      token: t, rules: DEFAULT_RULES, session: evaluateSession(DEFAULT_RULES, [], 2000, DAY, NOW), bankrollUsd: 2000, cashUsd: 2000, sizeUsd: 50,
      thesisText: "a supraviețuit migrării și lichiditatea crește", exec: { platformFeeBps: 0, slippageBps: 100, priorityFeeUsd: 0.15 },
      settings: DEFAULT_SETTINGS, mode: "demo", now: NOW, consecutiveLosses: 0, entriesInWindow: 0,
    }).decision;
    expect(d.requiresConfirmation).toBe(true);
    expect(riskScore(t, checks).reasons.join(" ")).toMatch(/insiderii dețin 35%/);
  });

  it("o stare salvată cu versiunea veche primește regulile de insideri o singură dată", () => {
    const s = createState(NOW);
    const old = { ...s, rules: s.rules.filter((r) => r.id !== "m-insider" && r.id !== "m-devdead") };
    const m = migrateV4(old);
    expect(m.rules.filter((r) => r.id === "m-insider" || r.id === "m-devdead")).toHaveLength(2);
    expect(migrateV4(m).rules).toHaveLength(m.rules.length);
  });
});
