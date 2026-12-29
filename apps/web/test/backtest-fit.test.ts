import { describe, expect, it } from "vitest";
import { defaultKFactor, defaultMarginModel, fitBacktest, type FitGame } from "../app/backtest-fit";

function game(week: number, home: string, away: string, homeScore: number, awayScore: number, homeRatingPoints: number | null): FitGame {
  return { week, homeTeamId: home, awayTeamId: away, homeScore, awayScore, isDefault: false, homeRatingPoints };
}

describe("fitting a backtest from a past league", () => {
  it("fits the K-factor from rating points against simple Elo's expected score", () => {
    // A and B start level at 1500: A's win was worth 0.5 of K and earned 20 points, so K = 40.
    // Week 2 starts A at 1520 and B at 1480 (expected 0.5573 for A); B's win earned 22.3 points, again K = 40.
    const teams = [
      { tucId: "A", rating: 1498 },
      { tucId: "B", rating: 1502 },
    ];
    const fit = fitBacktest(teams, [game(1, "A", "B", 15, 10, 20), game(2, "A", "B", 9, 13, -22)]);
    expect(fit.startRatings).toEqual(new Map([["A", 1500], ["B", 1500]]));
    expect(fit.kFactor).toBeCloseTo(39.7, 1);
  });

  it("falls back to no fitted K-factor when no game has rating points", () => {
    const teams = [
      { tucId: "A", rating: 1500 },
      { tucId: "B", rating: 1500 },
    ];
    const fit = fitBacktest(teams, [game(1, "A", "B", 15, 10, null)]);
    expect(fit.kFactor).toBeNull();
    expect(defaultKFactor).toBe(32);
  });

  it("fits the winner's margin as a line in the rating gap, with the spread of what's left", () => {
    // Winners 0, 100 and 200 above their opponents won by 4, 6 and 8: 4 + 0.02 × gap, exactly.
    const teams = [
      { tucId: "H0", rating: 1500 },
      { tucId: "A0", rating: 1500 },
      { tucId: "H1", rating: 1600 },
      { tucId: "A1", rating: 1500 },
      { tucId: "H2", rating: 1500 },
      { tucId: "A2", rating: 1700 },
    ];
    const fit = fitBacktest(teams, [
      game(1, "H0", "A0", 10, 6, 0),
      game(1, "H1", "A1", 12, 6, 0),
      game(1, "H2", "A2", 5, 13, 0),
    ]);
    expect(fit.marginModel.intercept).toBeCloseTo(4);
    expect(fit.marginModel.slope).toBeCloseTo(0.02);
    expect(fit.marginModel.sd).toBeCloseTo(0);
  });

  it("uses the default margin model when there are too few decisive games, ignoring defaults and ties", () => {
    const teams = [
      { tucId: "A", rating: 1500 },
      { tucId: "B", rating: 1500 },
    ];
    const fit = fitBacktest(teams, [
      game(1, "A", "B", 10, 10, 0),
      { ...game(2, "A", "B", 6, 0, null), isDefault: true },
      game(3, "A", "B", 13, 9, 0),
    ]);
    expect(fit.marginModel).toEqual(defaultMarginModel);
  });
});
