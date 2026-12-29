import { describe, expect, it } from "vitest";
import { percentile, seasonMetrics, spread } from "../app/backtest-report";

const score = (value: number, lateBalance = 100) => ({
  value,
  subScores: { lateBalance, timeslotBalance: 80, ratingCloseness: 70, rematches: 100, fieldBalance: 60 },
});

describe("seasonMetrics", () => {
  it("averages weekly scores and counts blowouts, rematches and the 11pm spread over the season", () => {
    const metrics = seasonMetrics(
      [
        {
          score: score(60, 90),
          games: [
            { timeslot: "23:00", teams: ["A", "B"], margin: 9 },
            { timeslot: "19:00", teams: ["C", "D"], margin: 2 },
          ],
        },
        {
          score: score(80, 70),
          games: [
            // A rematch, in either order; a default has no margin and doesn't count toward the blowout rate.
            { timeslot: "23:00", teams: ["B", "A"], margin: null },
            { timeslot: "19:00", teams: ["C", "D"], margin: -12 },
          ],
        },
      ],
      8,
    );
    expect(metrics).toEqual({
      scheduleScore: 70,
      lateBalance: 80,
      timeslotBalance: 80,
      ratingCloseness: 70,
      rematches: 100,
      fieldBalance: 60,
      // 2 blowouts (9 and 12) of 3 scored games.
      blowoutRate: 2 / 3,
      rematchGames: 2,
      // A and B played two 11pm games, C and D none.
      elevenPmSpread: 2,
    });
  });

  it("has no values for a season without weeks", () => {
    expect(seasonMetrics([], 8)).toMatchObject({ scheduleScore: null, blowoutRate: null, elevenPmSpread: null });
  });
});

describe("spread", () => {
  it("gives the mean, sample standard deviation and range", () => {
    expect(spread([2, 4, 4, 4, 5, 5, 7, 9])).toEqual({ mean: 5, sd: expect.closeTo(2.138, 3), min: 2, max: 9 });
    expect(spread([3])).toEqual({ mean: 3, sd: 0, min: 3, max: 3 });
    expect(spread([])).toBeNull();
  });
});

describe("percentile", () => {
  it("interpolates between the closest ranks, in any order", () => {
    // Ranks 0..4: the 25th percentile sits at rank 1, the 10th 40% of the way from rank 0 to rank 1.
    expect(percentile([50, 10, 40, 20, 30], 25)).toBe(20);
    expect(percentile([50, 10, 40, 20, 30], 10)).toBeCloseTo(14, 10);
    expect(percentile([60, 80], 25)).toBe(65);
    expect(percentile([7], 25)).toBe(7);
    expect(percentile([], 25)).toBeNull();
  });
});
