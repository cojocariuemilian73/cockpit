import { describe, expect, it } from "vitest";
import { chartView, geometry } from "./chartModel";

describe("grafic rezilient", () => {
  it("la rate-limit cu o serie existentă: fallback local, fără mesaj peste serie", () => {
    const v = chartView(true, "error", 0, 30);
    expect(v).toEqual({ mode: "fallback", badge: "Fallback local", message: null, retry: true });
  });
  it("la eroare după ce lumânările s-au încărcat: graficul rămâne, cu eticheta și Reîncearcă", () => {
    expect(chartView(true, "error", 120, 30)).toMatchObject({ mode: "chart", badge: "Fallback local", message: null, retry: true });
  });
  it("biblioteca nu s-a încărcat: fallback nativ dacă există serie", () => {
    expect(chartView(false, "ok", 120, 120).mode).toBe("fallback");
    expect(chartView(false, "loading", 0, 0)).toMatchObject({ mode: "message", message: "Date indisponibile", retry: true });
  });
  it("mesajul apare doar fără nicio serie", () => {
    for (const lib of [true, false, null] as const) for (const f of ["loading", "ok", "error", "empty"] as const) {
      const v = chartView(lib, f, 0, 10);
      if (lib !== null || f !== "loading") expect(v.message).toBeNull();
    }
  });
  it("geometria: seria, reperele și markerele stau în cadru; valorile invalide se ignoră", () => {
    const g = geometry(
      [{ t: 0, p: 1 }, { t: 10, p: 2 }, { t: 20, p: NaN }, { t: 30, p: 1.5 }],
      [{ label: "Avg Entry", p: 1.2 }, { label: "rău", p: NaN }],
      [{ t: 10, p: 2, kind: "buy" }, { t: 99, p: 1, kind: "sell" }],
    );
    expect(g.line.split(" ")).toHaveLength(3);
    expect(g.refs).toHaveLength(1);
    expect(g.refs[0].y).toBeGreaterThan(0);
    expect(g.refs[0].y).toBeLessThan(100);
    expect(g.marks).toEqual([{ x: expect.any(Number), y: 4, kind: "buy" }]);
    expect(geometry([{ t: 0, p: 1 }], [], []).line).toBe("");
  });
});
