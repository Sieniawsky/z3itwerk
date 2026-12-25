import { render, screen } from "@testing-library/react";
import { LoginRequired, type SyncedLeague } from "@z3itwerk/scraper";
import { createRoutesStub } from "react-router";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepareDatabase } from "../app/db.server";
import type { AppDeps } from "../app/deps.server";
import { hashPassword } from "../app/password.server";
import { poolFor } from "../app/pool.server";
import { runSync } from "../app/sync.server";
import { loader as fairnessLoader } from "../app/routes/fairness";
import LeaguePage, { action as startSync, loader as dashboard } from "../app/routes/league";
import { action as login } from "../app/routes/login";
import { action as addLeague, loader as leagues } from "../app/routes/leagues";

const databaseUrl = "postgres://postgres:password@127.0.0.1:5432/z3itwerk";
const sessionSecret = "test-session-secret-not-for-production";
const password = "open-sesame";
const leagueUrl = "https://www.tuc.org/zuluru/leagues/view?league=932";

let passwordHash = "";
let cookie = "";

function deps(overrides: Partial<AppDeps> = {}): AppDeps {
  return {
    databaseUrl,
    passwordHash,
    sessionSecret,
    solve: async () => {
      throw new Error("not used");
    },
    startSync: async () => undefined,
    ...overrides,
  };
}

function form(url: string, fields: Record<string, string>): Request {
  return new Request(url, {
    method: "POST",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
}

function get(url: string): Request {
  return new Request(url, { headers: { cookie } });
}

beforeAll(async () => {
  passwordHash = await hashPassword(password);
  const signedIn = await login(
    { request: form("http://localhost/login", { password }) },
    deps(),
  );
  if (!(signedIn instanceof Response)) throw new Error("expected a session");
  cookie = signedIn.headers.get("Set-Cookie")?.split(";")[0] ?? "";
  await prepareDatabase(databaseUrl);
});

beforeEach(async () => {
  // TRUNCATE skips the triggers that keep sync snapshots unchangeable.
  await poolFor(databaseUrl).query("TRUNCATE leagues CASCADE");
});

describe("adding a league", () => {
  it("stores a league with the default configuration", async () => {
    const response = await addLeague(
      { request: form("http://localhost/leagues", { tucUrl: leagueUrl, seasonLength: "10" }) },
      deps(),
    );
    if (!(response instanceof Response)) throw new Error("expected a redirect");
    expect(response.headers.get("Location")).toMatch(/^\/leagues\/\d+$/);

    const listed = await leagues({ request: get("http://localhost/leagues") }, deps());
    if (listed instanceof Response) throw new Error("expected leagues");
    expect(listed.leagues).toEqual([
      expect.objectContaining({
        tucUrl: leagueUrl,
        teamCount: 30,
        fieldCount: 3,
        timeslots: ["19:00", "20:00", "21:00", "22:00", "23:00"],
        seasonLength: 10,
        blowoutThreshold: 7,
        ratingWindow: 150,
      }),
    ]);
  });

  it("rejects a team count that does not fill every slot", async () => {
    const response = await addLeague(
      { request: form("http://localhost/leagues", { tucUrl: leagueUrl, seasonLength: "10", teamCount: "28" }) },
      deps(),
    );
    if (response instanceof Response) throw new Error("expected an error");
    expect(response.init?.status).toBe(400);
    expect(response.data).toEqual({
      error: "28 teams cannot fill 3 fields × 5 timeslots: a league needs exactly 30 teams.",
    });
    const listed = await leagues({ request: get("http://localhost/leagues") }, deps());
    expect(listed).toEqual({ leagues: [] });
  });

  it("requires a season length", async () => {
    const response = await addLeague(
      { request: form("http://localhost/leagues", { tucUrl: leagueUrl }) },
      deps(),
    );
    if (response instanceof Response) throw new Error("expected an error");
    expect(response.data).toEqual({ error: "Season length must be a whole number of weeks." });
  });

  it("rejects a URL that is not a TUC league page", async () => {
    const response = await addLeague(
      { request: form("http://localhost/leagues", { tucUrl: "https://example.com/league", seasonLength: "10" }) },
      deps(),
    );
    if (response instanceof Response) throw new Error("expected an error");
    expect(response.data).toEqual({
      error: "Paste a TUC league URL like https://www.tuc.org/zuluru/leagues/view?league=932.",
    });
  });

  it("refuses an anonymous visitor", async () => {
    const response = await addLeague(
      {
        request: new Request("http://localhost/leagues", {
          method: "POST",
          body: new URLSearchParams({ tucUrl: leagueUrl, seasonLength: "10" }),
        }),
      },
      deps(),
    );
    if (!(response instanceof Response)) throw new Error("expected a redirect");
    expect(response.headers.get("Location")).toBe("/login");
  });
});

// Contract-shaped stand-in for what the scraper returns from TUC.
function tucLeague(ratingShift = 0): SyncedLeague {
  const teams = Array.from({ length: 30 }, (_, index) => ({
    tucId: 10700 + index,
    name: `Team ${index + 1}`,
    rating: 1500 + index * 5 + ratingShift,
  }));
  const timeslots = ["19:00", "20:00", "21:00", "22:00", "23:00"];
  const fields = ["LAM A", "LAM B", "LAM C"];
  const games = [1, 2].flatMap((week) =>
    Array.from({ length: 15 }, (_, index) => ({
      tucId: 55000 + week * 100 + index,
      week,
      date: week === 1 ? "2026-11-23" : "2026-11-30",
      timeslot: timeslots[Math.floor(index / 3)]!,
      field: fields[index % 3]!,
      homeTeamId: 10700 + index * 2,
      awayTeamId: 10701 + index * 2,
      // Week 2 is entered in TUC but not played yet.
      result: week === 1 ? { homeScore: 15, awayScore: 12, isDefault: false, homeRatingPoints: 9 } : null,
    })),
  );
  return { name: "2026 Fall Indoor Monday West", teams, games };
}

async function newLeague(): Promise<string> {
  const response = await addLeague(
    { request: form("http://localhost/leagues", { tucUrl: leagueUrl, seasonLength: "10" }) },
    deps(),
  );
  if (!(response instanceof Response)) throw new Error("expected a redirect");
  return response.headers.get("Location")!.split("/").pop()!;
}

function show(leagueId: string, started: string[] = []) {
  return dashboard(
    { request: get(`http://localhost/leagues/${leagueId}`), params: { leagueId } },
    deps({ startSync: async (id) => void started.push(id) }),
  );
}

async function requestSync(leagueId: string, started: string[]) {
  return startSync(
    { request: form(`http://localhost/leagues/${leagueId}`, {}), params: { leagueId } },
    deps({ startSync: async (id) => void started.push(id) }),
  );
}

describe("syncing a league", () => {
  it("runs in the background and reports progress, then the new snapshot", async () => {
    const leagueId = await newLeague();
    const started: string[] = [];

    await requestSync(leagueId, started);

    expect(started).toHaveLength(1);
    expect(await show(leagueId)).toMatchObject({ latestSync: { status: "running" }, snapshots: [] });

    await runSync(databaseUrl, started[0]!, async (url) => {
      expect(url).toBe(leagueUrl);
      return tucLeague();
    });

    expect(await show(leagueId)).toMatchObject({
      latestSync: { status: "succeeded", error: null },
      snapshots: [{ leagueName: "2026 Fall Indoor Monday West", teamCount: 30, gameCount: 30, playedCount: 15 }],
    });
  });

  it("refuses a second sync while one is running", async () => {
    const leagueId = await newLeague();
    const started: string[] = [];
    await requestSync(leagueId, started);

    const second = await requestSync(leagueId, started);

    if (second instanceof Response || !("init" in second)) throw new Error("expected a refusal");
    expect(second.init?.status).toBe(409);
    expect(second.data).toEqual({ error: "A sync is already running for this league." });
    expect(started).toHaveLength(1);
  });

  it("creates a new snapshot each time and never changes an earlier one", async () => {
    const leagueId = await newLeague();
    const started: string[] = [];
    await requestSync(leagueId, started);
    await runSync(databaseUrl, started[0]!, async () => tucLeague());
    await requestSync(leagueId, started);
    await runSync(databaseUrl, started[1]!, async () => tucLeague(40));

    const shown = await show(leagueId);
    if (shown instanceof Response) throw new Error("expected a dashboard");
    expect(shown.snapshots).toHaveLength(2);
    const [latest, earlier] = shown.snapshots;
    expect(latest!.previousSnapshotId).toBe(earlier!.id);

    await expect(
      poolFor(databaseUrl).query("UPDATE snapshot_teams SET rating = rating + 1 WHERE snapshot_id = $1", [
        earlier!.id,
      ]),
    ).rejects.toThrow(/unchangeable/);
    await expect(
      poolFor(databaseUrl).query("DELETE FROM snapshot_games WHERE snapshot_id = $1", [earlier!.id]),
    ).rejects.toThrow(/unchangeable/);
  });

  it("reports a failed sync and lets the next one start", async () => {
    const leagueId = await newLeague();
    const started: string[] = [];
    await requestSync(leagueId, started);

    await runSync(databaseUrl, started[0]!, async () => {
      throw new Error("TUC answered 503 for https://www.tuc.org/zuluru/leagues/schedule?league=932");
    });

    expect(await show(leagueId)).toMatchObject({
      latestSync: { status: "failed", error: "TUC answered 503 for https://www.tuc.org/zuluru/leagues/schedule?league=932" },
      snapshots: [],
    });
    await requestSync(leagueId, started);
    expect(started).toHaveLength(2);
  });

  it("reports login required when TUC rejects the credentials", async () => {
    const leagueId = await newLeague();
    const started: string[] = [];
    await requestSync(leagueId, started);
    let attempts = 0;

    await runSync(databaseUrl, started[0]!, async () => {
      attempts += 1;
      throw new LoginRequired();
    });

    expect(attempts).toBe(1);
    expect(await show(leagueId)).toMatchObject({
      latestSync: { status: "login_required" },
      snapshots: [],
    });
  });
});

async function syncWith(leagueId: string, league: SyncedLeague) {
  const started: string[] = [];
  await requestSync(leagueId, started);
  await runSync(databaseUrl, started[0]!, async () => league);
}

async function dashboardOf(leagueId: string) {
  const shown = await show(leagueId);
  if (shown instanceof Response) throw new Error("expected a dashboard");
  return shown;
}

describe("re-sync diffs", () => {
  it("summarizes what changed since the previous snapshot", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const next = tucLeague();
    // Three week-2 games get scores, a week-1 score is corrected, two teams' ratings move,
    // one week-2 game is dropped and a week-3 game added.
    for (const game of next.games.filter((game) => game.week === 2).slice(0, 3)) {
      game.result = { homeScore: 13, awayScore: 6, isDefault: false, homeRatingPoints: 4 };
    }
    next.games[5]!.result = { homeScore: 15, awayScore: 13, isDefault: false, homeRatingPoints: 7 };
    next.teams[0]!.rating += 4;
    next.teams[1]!.rating -= 4;
    next.games = next.games.filter((game) => game.tucId !== 55214);
    next.games.push({ ...next.games[0]!, tucId: 55300, week: 3, date: "2026-12-07", result: null });
    await syncWith(leagueId, next);

    const shown = await dashboardOf(leagueId);
    expect(shown.snapshots[0]!.diff).toEqual({
      gamesScored: 3,
      scoresCorrected: 1,
      ratingsChanged: 2,
      gamesAdded: 1,
      gamesRemoved: 1,
    });
    expect(shown.snapshots[1]!.diff).toBeNull();

    const Stub = createRoutesStub([{ path: "/leagues/:leagueId", Component: LeaguePage, loader: () => shown }]);
    render(<Stub initialEntries={[`/leagues/${leagueId}`]} />);
    expect(
      await screen.findByRole("cell", {
        name: "3 games scored, 1 score corrected, 2 ratings changed, 1 game added, 1 game removed",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "First snapshot" })).toBeInTheDocument();
  });
});

describe("the Fairness page", () => {
  async function fairnessOf(leagueId: string) {
    const shown = await fairnessLoader(
      { request: get(`http://localhost/leagues/${leagueId}/fairness`), params: { leagueId } },
      deps(),
    );
    if (shown instanceof Response) throw new Error("expected the fairness page");
    return shown;
  }

  function team<T extends { name: string }>(teams: T[], name: string): T {
    return teams.find((team) => team.name === name)!;
  }

  it("counts each team's timeslots, fields, rematches and blowouts", async () => {
    const leagueId = await newLeague();
    const league = tucLeague();
    // Team 1 beats Team 2 by 10 in week 1: a blowout at the default threshold of 7. 15–12 elsewhere is not.
    league.games[0]!.result = { homeScore: 15, awayScore: 5, isDefault: false, homeRatingPoints: 20 };
    await syncWith(leagueId, league);

    const { teams } = await fairnessOf(leagueId);
    // Week 2 repeats week 1's matchups and slots in the stand-in data.
    expect(team(teams, "Team 1")).toMatchObject({
      timeslots: { "19:00": 2 },
      fields: { "LAM A": 2 },
      rematches: [{ opponent: "Team 2", games: 2 }],
      blowouts: 1,
      scoredGames: 1,
    });
    expect(team(teams, "Team 2")).toMatchObject({ blowouts: 1, scoredGames: 1 });
    expect(team(teams, "Team 30")).toMatchObject({
      timeslots: { "23:00": 2 },
      fields: { "LAM C": 2 },
      rematches: [{ opponent: "Team 29", games: 2 }],
      blowouts: 0,
      scoredGames: 1,
    });
  });

  it("rebuilds weekly rating history from rating points", async () => {
    const leagueId = await newLeague();
    const league = tucLeague();
    for (const game of league.games.filter((game) => game.week === 2)) {
      game.result = { homeScore: 10, awayScore: 15, isDefault: false, homeRatingPoints: -6 };
    }
    // Team 30's week 2 game is a default, which carries no rating points.
    league.games.at(-1)!.result = { homeScore: 0, awayScore: 6, isDefault: true, homeRatingPoints: null };
    await syncWith(leagueId, league);

    const { teams } = await fairnessOf(leagueId);
    expect(team(teams, "Team 1").historySource).toBe("rating points");
    expect(team(teams, "Team 30").historySource).toBe("rating points");
    // Team 1 (home) is rated 1500 now after +9 then −6, so it started at 1497.
    expect(team(teams, "Team 1").history).toEqual([
      { week: 0, rating: 1497 },
      { week: 1, rating: 1506 },
      { week: 2, rating: 1500 },
    ]);
    // Team 2 (away, rated 1505) took the opposite: −9 then +6.
    expect(team(teams, "Team 2").history).toEqual([
      { week: 0, rating: 1508 },
      { week: 1, rating: 1499 },
      { week: 2, rating: 1505 },
    ]);
    // Team 30 (rated 1645) lost 9 in week 1 and nothing for the default.
    expect(team(teams, "Team 30").history).toEqual([
      { week: 0, rating: 1654 },
      { week: 1, rating: 1645 },
      { week: 2, rating: 1645 },
    ]);
    expect(team(teams, "Team 30").scoredGames).toBe(1);
  });

  it("falls back to the ratings captured at each sync for teams whose games lack rating points", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const later = tucLeague(40);
    for (const game of later.games.filter((game) => game.week === 2)) {
      game.result = { homeScore: 15, awayScore: 14, isDefault: false, homeRatingPoints: 2 };
    }
    // Only Team 29 v Team 30 is missing its rating points.
    later.games.at(-1)!.result!.homeRatingPoints = null;
    await syncWith(leagueId, later);

    const { teams } = await fairnessOf(leagueId);
    expect(team(teams, "Team 30")).toMatchObject({
      historySource: "sync snapshots",
      history: [
        { week: 1, rating: 1645 },
        { week: 2, rating: 1685 },
      ],
    });
    expect(team(teams, "Team 29").historySource).toBe("sync snapshots");
    // Team 1 (rated 1540 now) still has every game's points: +9, then +2.
    expect(team(teams, "Team 1")).toMatchObject({
      historySource: "rating points",
      history: [
        { week: 0, rating: 1529 },
        { week: 1, rating: 1538 },
        { week: 2, rating: 1540 },
      ],
    });
  });
});
