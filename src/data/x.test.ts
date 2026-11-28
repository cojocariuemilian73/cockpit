import { describe, expect, it } from "vitest";
import { socialFeed } from "./x";
import { marketData } from "./market";
import { DEMO } from "../domain/labels";
import { NOW } from "../domain/fixtures";

describe("red-team: feed-ul X demo", () => {
  it("fără proxy, feed-ul e marcat Demo și folosește doar conturi inventate", async () => {
    const [t, ...others] = marketData.watchlist(NOW);
    expect(socialFeed.demo).toBe(true);
    expect(DEMO).toBe("Demo");
    for (const mode of ["ca", "ticker", "kol"] as const) {
      const rows = await socialFeed.feed(t, mode, others, NOW);
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        expect(r.demo).toBe(true);
        expect(r.author.handle).toMatch(/^demo_/);
      }
    }
  });
  it("Quick Buy apare doar pe mențiunile cu CA: postările fără CA nu au contract", async () => {
    const [t, ...others] = marketData.watchlist(NOW);
    const ticker = await socialFeed.feed(t, "ticker", others, NOW);
    expect(ticker.every((r) => r.ca === undefined)).toBe(true);
    const kol = await socialFeed.feed(t, "kol", others, NOW);
    expect(kol.some((r) => r.ca && r.ca !== t.ca)).toBe(true);
  });
});
