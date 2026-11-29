import { describe, expect, it } from "vitest";
import { DROP_TOP, EDGE_MIN_CASES, edgeReport, edgeStats, validationCases } from "./validation";
import { NOW, closedTrade, openTrade } from "./fixtures";
import type { Trade } from "./types";

/** n cazuri închise cu rezultatele date (mărime 50 $ în fixturi) */
const cases = (pnls: number[], p: Partial<Trade> = {}) => pnls.map((v, i) => closedTrade(NOW + i, v, { id: `c${i}-${v}`, ...p }));

describe("validarea pe hârtie: ≥ 50 de cazuri, media fără cele mai bune 3", () => {
  it("scoate exact cele mai bune 3 câștiguri, nu primele 3 cazuri", () => {
    const s = edgeStats(cases([100, -5, 80, -5, 60, -5, 2]));
    expect(s.dropped).toBe(3);
    expect(s.meanUsd).toBeCloseTo((100 + 80 + 60 + 2 - 15) / 7);
    expect(s.meanExTopUsd).toBeCloseTo((2 - 15) / 4);
    expect(s.meanExTopPct).toBeCloseTo(((2 - 15) / 4 / 50) * 100);
  });

  it("cu mai puțin de 3 câștiguri, scoate doar câștigurile existente; pierderile rămân", () => {
    const s = edgeStats(cases([10, -4, -4, -4, -4]));
    expect(s.dropped).toBe(1);
    expect(s.meanExTopUsd).toBe(-4);
  });

  it("eșantion prea mic: media fără vârfuri e N/A, nu 0 și nu NaN", () => {
    expect(edgeStats([])).toMatchObject({ n: 0, meanUsd: null, meanExTopUsd: null, meanExTopPct: null });
    expect(edgeStats(cases([5, 6, 7])).meanExTopUsd).toBeNull();
    expect(edgeStats(cases([5, 6, 7, -1])).meanExTopUsd).toBe(-1);
  });

  it("sub 50 de cazuri verdictul e „insuficient”, chiar cu o medie excelentă", () => {
    const r = edgeReport(cases(Array.from({ length: 49 }, () => 20)));
    expect(r.status).toBe("insuficient");
    expect(r.left).toBe(1);
  });

  it("50 de cazuri: trece doar dacă media rămâne pozitivă fără cele mai bune 3", () => {
    // 3 câștiguri uriașe ascund 47 de pierderi mici: media totală e pozitivă, dar regula nu trece
    const lucky = edgeReport(cases([500, 400, 300, ...Array.from({ length: 47 }, () => -2)]));
    expect(lucky.stats.meanUsd!).toBeGreaterThan(0);
    expect(lucky.status).toBe("nu trece");
    const steady = edgeReport(cases([...Array.from({ length: 30 }, () => 4), ...Array.from({ length: 20 }, () => -3)]));
    expect(steady.stats.n).toBe(EDGE_MIN_CASES);
    expect(steady.status).toBe("trece");
  });

  it("nu numără pozițiile deschise, LIVE, injectate de stres sau cu valori stricate", () => {
    const good = cases([1, 2]);
    const noise: Trade[] = [
      openTrade({ id: "open" }),
      closedTrade(NOW, 9, { id: "live", mode: "live" }),
      closedTrade(NOW, -9, { id: "stres", stress: true }),
      closedTrade(NOW, NaN, { id: "nan" }),
      closedTrade(NOW, 3, { id: "zero", sizeUsd: 0 }),
    ];
    expect(validationCases([...good, ...noise]).map((t) => t.id)).toEqual(good.map((t) => t.id));
  });

  it("defalcarea pe setup și pe frână acoperă toate cazurile, fără NaN", () => {
    const r = edgeReport([...cases([5, -2], { entryMove: "spike", acceptedWarnings: true }), ...cases([3, 3, -1], { entryMove: "normal" })]);
    expect(r.bySetup.map((g) => g.stats.n)).toEqual([2, 3]);
    expect(r.byBrake.map((g) => g.stats.n)).toEqual([3, 2]);
    for (const g of [...r.bySetup, ...r.byBrake]) for (const v of Object.values(g.stats)) expect(v === null || Number.isFinite(v)).toBe(true);
    expect(DROP_TOP).toBe(3);
  });
});
