import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ScoreRequest, ScoreResult, SimulateRequest, SimulateResult, SolveProblem, SolveResult } from "@z3itwerk/schema";
import { LoginRequired, type SyncedLeague } from "@z3itwerk/scraper";
import { Theme } from "@radix-ui/themes";
import { createRoutesStub } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepareDatabase } from "../app/db.server";
import type { AppDeps } from "../app/deps.server";
import { hashPassword } from "../app/password.server";
import { poolFor } from "../app/pool.server";
import { runSync } from "../app/sync.server";
import FairnessPage, { loader as fairnessLoader } from "../app/routes/fairness";
import BacktestsPage, { action as startBacktest, loader as backtestsPage } from "../app/routes/backtests";
import BacktestPage, { loader as backtestPage } from "../app/routes/backtest";
import { createBacktest, executeBacktestWeek } from "../app/backtests.server";
import { findLeague } from "../app/leagues.server";
import LeaguePage, { action as startSync, loader as dashboard } from "../app/routes/league";
import { action as login } from "../app/routes/login";
import { action as addLeague, loader as leagues } from "../app/routes/leagues";
import LeagueLayout, { loader as layout } from "../app/routes/league-layout";
import GeneratePage, { action as generate, loader as generatePage } from "../app/routes/generate";
import ReviewPage, { action as editSchedule, loader as review } from "../app/routes/review";
import WeekPage, { loader as weekLoader } from "../app/routes/week";
import { executeRun } from "../app/runs.server";
import { checkLeagues } from "../app/pipeline.server";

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
    startSync: async () => undefined,
    startRun: async () => undefined,
    startBacktest: async () => undefined,
    startCheck: async () => undefined,
    score: async () => scored(),
    ...overrides,
  };
}

/** The engine fake's score for an edited schedule. */
function scored(value = 64.5, brokenRules: string[] = []): ScoreResult {
  return {
    schemaVersion: "3",
    score: {
      value,
      subScores: { lateBalance: 100, timeslotBalance: 80, ratingCloseness: 70, rematches: 100, fieldBalance: 60 },
    },
    diagnostics: {
      ratingGaps: { mean: 30, max: 45, min: 5 },
      timeslotCounts: [],
      rematches: 0,
      expectedBlowouts: 0,
      explanation: ["Team 1 and Team 11 are 45 apart, the largest gap this week."],
    },
    brokenRules,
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

afterEach(cleanup);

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
      label: null,
      // Week 2 is entered in TUC but not played yet.
      result: week === 1 ? { homeScore: 15, awayScore: 12, isDefault: false, homeRatingPoints: 9 } : null,
      cancelled: false,
    })),
  );
  return {
    name: "2026 Fall Indoor Monday West",
    teams,
    fields: [
      { tucId: 235, name: "LAM A" },
      { tucId: 236, name: "LAM B" },
      { tucId: 192, name: "LAM C" },
    ],
    games,
  };
}

/** The league with these games marked cancelled in TUC, by TUC game id. */
function cancelling(league: SyncedLeague, ...tucIds: number[]): SyncedLeague {
  return {
    ...league,
    games: league.games.map((game) => (tucIds.includes(game.tucId) ? { ...game, result: null, cancelled: true } : game)),
  };
}

async function newLeague(fields: Record<string, string> = {}): Promise<string> {
  const response = await addLeague(
    { request: form("http://localhost/leagues", { tucUrl: leagueUrl, seasonLength: "10", ...fields }) },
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

async function editLeague(leagueId: string, intent: string, fields: Record<string, string | string[]>) {
  const body = new URLSearchParams({ intent });
  for (const [name, value] of Object.entries(fields)) {
    for (const item of [value].flat()) body.append(name, item);
  }
  return startSync(
    {
      request: new Request(`http://localhost/leagues/${leagueId}`, {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body,
      }),
      params: { leagueId },
    },
    deps(),
  );
}

function renderDashboard(shown: Awaited<ReturnType<typeof dashboardOf>>, leagueId: string) {
  const Stub = createRoutesStub([{ path: "/leagues/:leagueId", Component: LeaguePage, loader: () => shown }]);
  render(<Stub initialEntries={[`/leagues/${leagueId}`]} />);
}

describe("named fields and playoff pins", () => {
  it("stores each field's TUC id and name with the snapshot and shows them", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());

    const shown = await dashboardOf(leagueId);
    expect(shown.fields).toEqual([
      { tucId: "235", name: "LAM A" },
      { tucId: "236", name: "LAM B" },
      { tucId: "192", name: "LAM C" },
    ]);
    renderDashboard(shown, leagueId);
    expect(await screen.findByText("LAM A, LAM B, LAM C")).toBeInTheDocument();
  });

  it("seeds the playoff pins with the defaults and saves edits", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    expect((await dashboardOf(leagueId)).league.playoffPins).toEqual([
      { placement: 1, field: "LAM B", timeslot: "20:00" },
      { placement: 9, field: "LAM B", timeslot: "21:00" },
    ]);

    // A blank row is the form's spare one, for adding a pin.
    await editLeague(leagueId, "savePins", {
      placement: ["3", "1", ""],
      field: ["LAM C", "LAM A", ""],
      timeslot: ["23:00", "19:00", ""],
    });

    expect((await dashboardOf(leagueId)).league.playoffPins).toEqual([
      { placement: 1, field: "LAM A", timeslot: "19:00" },
      { placement: 3, field: "LAM C", timeslot: "23:00" },
    ]);
  });

  it("refuses a pin naming a field or timeslot the league doesn't have, or a doubled placement or slot", async () => {
    const leagueId = await newLeague();
    const pins = (placement: string[], field: string[], timeslot: string[]) =>
      editLeague(leagueId, "savePins", { placement, field, timeslot });
    expect(refusal(await pins(["1"], ["LAM B"], ["20:00"])).data).toEqual({
      error: "Sync the league first: its field names come from TUC.",
    });
    await syncWith(leagueId, tucLeague());

    expect(refusal(await pins(["1"], ["LAM D"], ["20:00"])).data).toEqual({
      error: "The 1st place pin names LAM D, which is not one of this league's fields (LAM A, LAM B, LAM C).",
    });
    expect(refusal(await pins(["2"], ["LAM B"], ["18:00"])).data).toEqual({
      error: "The 2nd place pin names 18:00, which is not one of this league's timeslots.",
    });
    expect(refusal(await pins(["0"], ["LAM B"], ["20:00"])).data).toEqual({
      error: "A pin's placement must be a whole number from 1 to 30.",
    });
    expect(refusal(await pins(["1", "1"], ["LAM A", "LAM B"], ["20:00", "21:00"])).data).toEqual({
      error: "Only one pin can name the 1st place game.",
    });
    expect(refusal(await pins(["1", "3"], ["LAM B", "LAM B"], ["20:00", "20:00"])).data).toEqual({
      error: "The 1st and 3rd place pins both name LAM B at 20:00.",
    });
    expect((await dashboardOf(leagueId)).league.playoffPins).toHaveLength(2);
  });
});

describe("default Soft goal weights", () => {
  it("starts a new league from the recommended defaults and shows them with the Generate labels", async () => {
    const leagueId = await newLeague();

    const shown = await dashboardOf(leagueId);
    expect(shown.league.weights).toEqual(defaultWeights);
    renderDashboard(shown, leagueId);
    expect(await screen.findByRole("spinbutton", { name: "Rematches" })).toHaveValue(8);
    expect(screen.getByRole("spinbutton", { name: "10pm + 11pm balance" })).toHaveValue(5);
  });

  it("saves edited defaults, which seed Generate's sliders, and leaves stored runs alone", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const runId = await startedRun(leagueId);

    await editLeague(leagueId, "saveWeights", { "weight.rematches": "3", "weight.fieldBalance": "0" });

    const edited = { ...defaultWeights, rematches: 3, fieldBalance: 0 };
    expect((await generatePageOf(leagueId)).league.weights).toEqual(edited);
    expect((await runOf(leagueId, runId)).run.problem.weights).toEqual(defaultWeights);
    expect(refusal(await editLeague(leagueId, "saveWeights", { "weight.rematches": "11" })).data).toEqual({
      error: "Each weight must be a whole number from 0 to 10.",
    });
  });

  it("keeps a past league's defaults and pins read-only", async () => {
    const leagueId = await newLeague({ past: "on" });
    await syncWith(leagueId, tucLeague());

    expect(refusal(await editLeague(leagueId, "saveWeights", { "weight.rematches": "3" })).init?.status).toBe(409);
    expect(refusal(await editLeague(leagueId, "savePins", { placement: "1", field: "LAM A", timeslot: "19:00" })).init?.status).toBe(409);
    expect((await dashboardOf(leagueId)).league.weights).toEqual(defaultWeights);
    renderDashboard(await dashboardOf(leagueId), leagueId);
    expect(await screen.findByRole("spinbutton", { name: "Rematches" })).toBeDisabled();
  });
});

describe("league defaults", () => {
  it("saves an edited default rating window and blowout threshold, which later runs start from", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const runId = await startedRun(leagueId);

    await editLeague(leagueId, "saveDefaults", { ratingWindow: "200", blowoutThreshold: "5" });

    const league = (await dashboardOf(leagueId)).league;
    expect(league).toMatchObject({ ratingWindow: 200, blowoutThreshold: 5 });
    expect((await generatePageOf(leagueId)).league.ratingWindow).toBe(200);
    expect((await runOf(leagueId, await startedRun(leagueId))).run.problem.ratingWindow).toBe(200);
    expect((await runOf(leagueId, runId)).run.problem.ratingWindow).toBe(150);
    expect(refusal(await editLeague(leagueId, "saveDefaults", { ratingWindow: "wide", blowoutThreshold: "5" })).data).toEqual({
      error: "The rating window and blowout threshold must be whole numbers.",
    });
    renderDashboard(await dashboardOf(leagueId), leagueId);
    expect(await screen.findByRole("spinbutton", { name: "Default rating window" })).toHaveValue(200);
    expect(screen.getByRole("spinbutton", { name: "Blowout threshold (points)" })).toHaveValue(5);
  });

  it("keeps a past league's defaults read-only", async () => {
    const leagueId = await newLeague({ past: "on" });
    expect(refusal(await editLeague(leagueId, "saveDefaults", { ratingWindow: "200", blowoutThreshold: "5" })).init?.status).toBe(409);
    expect((await dashboardOf(leagueId)).league).toMatchObject({ ratingWindow: 150, blowoutThreshold: 7 });
  });
});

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
    await syncWith(leagueId, cancelling(next, 55210));

    const shown = await dashboardOf(leagueId);
    expect(shown.snapshots[0]!.diff).toEqual({
      gamesScored: 3,
      scoresCorrected: 1,
      ratingsChanged: 2,
      gamesAdded: 1,
      gamesRemoved: 1,
      gamesCancelled: 1,
    });
    expect(shown.snapshots[1]!.diff).toBeNull();

    const Stub = createRoutesStub([{ path: "/leagues/:leagueId", Component: LeaguePage, loader: () => shown }]);
    render(<Stub initialEntries={[`/leagues/${leagueId}`]} />);
    expect(
      await screen.findByRole("cell", {
        name: "3 games scored, 1 score corrected, 2 ratings changed, 1 game added, 1 game removed, 1 game cancelled",
      }),
    ).toBeInTheDocument();
    const latest = screen.getByRole("cell", { name: /1 game cancelled/ }).closest("tr")!;
    expect(within(latest).getAllByRole("cell").map((cell) => cell.textContent).slice(1, 5)).toEqual(["30", "30", "18", "1"]);
    expect(screen.getByRole("columnheader", { name: "Cancelled" })).toBeInTheDocument();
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

  it("leaves cancelled games out of each team's timeslots, fields and rematches", async () => {
    const leagueId = await newLeague();
    // Team 1 v Team 2 is cancelled in week 2.
    await syncWith(leagueId, cancelling(tucLeague(), 55200));

    const { teams } = await fairnessOf(leagueId);
    expect(team(teams, "Team 1")).toMatchObject({ timeslots: { "19:00": 1 }, fields: { "LAM A": 1 }, rematches: [] });
    expect(team(teams, "Team 3")).toMatchObject({ timeslots: { "19:00": 2 }, rematches: [{ opponent: "Team 4", games: 2 }] });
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

const eastUrl = "https://www.tuc.org/zuluru/leagues/view?league=933";

function eastLeague(): SyncedLeague {
  const league = tucLeague(-200);
  league.name = "2026 Fall Indoor Tuesday East";
  league.teams = league.teams.map((team) => ({ ...team, tucId: team.tucId + 1000, name: `East ${team.name}` }));
  league.games = league.games
    .filter((game) => game.week === 1)
    .map((game) => ({ ...game, tucId: game.tucId + 1000, homeTeamId: game.homeTeamId + 1000, awayTeamId: game.awayTeamId + 1000 }));
  return league;
}

async function layoutOf(leagueId: string) {
  const shown = await layout({ request: get(`http://localhost/leagues/${leagueId}`) }, deps());
  if (shown instanceof Response) throw new Error("expected the league switcher");
  return shown;
}

describe("several leagues", () => {
  it("syncs and shows two active leagues independently", async () => {
    const west = await newLeague();
    const east = await newLeague({ tucUrl: eastUrl });
    await syncWith(west, tucLeague());
    await syncWith(east, eastLeague());

    expect(await dashboardOf(west)).toMatchObject({
      snapshots: [{ leagueName: "2026 Fall Indoor Monday West", gameCount: 30 }],
    });
    expect(await dashboardOf(east)).toMatchObject({
      snapshots: [{ leagueName: "2026 Fall Indoor Tuesday East", gameCount: 15 }],
    });
    const fairness = await fairnessLoader(
      { request: get(`http://localhost/leagues/${east}/fairness`), params: { leagueId: east } },
      deps(),
    );
    if (fairness instanceof Response) throw new Error("expected the fairness page");
    expect(fairness.teams.every((team) => team.name.startsWith("East "))).toBe(true);
  });

  it("lists active and past leagues in the switcher, keeping the current page", async () => {
    const west = await newLeague();
    const east = await newLeague({ tucUrl: eastUrl, past: "on" });
    await syncWith(west, tucLeague());
    await syncWith(east, eastLeague());
    const shown = await layoutOf(west);
    expect(shown.leagues).toEqual([
      expect.objectContaining({ id: west, name: "2026 Fall Indoor Monday West", past: false }),
      expect.objectContaining({ id: east, name: "2026 Fall Indoor Tuesday East", past: true }),
    ]);

    const Stub = createRoutesStub([
      {
        path: "/leagues/:leagueId",
        Component: LeagueLayout,
        loader: () => shown,
        children: [{ path: "fairness", Component: () => <h1>Fairness</h1> }],
      },
    ]);
    render(
      <Theme>
        <Stub initialEntries={[`/leagues/${west}/fairness`]} />
      </Theme>,
    );
    const nav = await screen.findByRole("navigation", { name: "Leagues" });
    expect(within(nav).getByRole("heading", { name: "Active leagues" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "2026 Fall Indoor Monday West" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).getByRole("heading", { name: "Past leagues" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "2026 Fall Indoor Tuesday East" })).toHaveAttribute(
      "href",
      `/leagues/${east}/fairness`,
    );
  });

  it("switches from Generate to a past league's dashboard, since past leagues have no Generate", async () => {
    const west = await newLeague();
    const east = await newLeague({ tucUrl: eastUrl, past: "on" });
    const shown = await layoutOf(west);

    const Stub = createRoutesStub([
      {
        path: "/leagues/:leagueId",
        Component: LeagueLayout,
        loader: () => shown,
        children: [{ path: "generate", Component: () => <h1>Generate</h1> }],
      },
    ]);
    render(
      <Theme>
        <Stub initialEntries={[`/leagues/${west}/generate`]} />
      </Theme>,
    );
    const nav = await screen.findByRole("navigation", { name: "Leagues" });
    expect(within(nav).getByRole("link", { name: eastUrl })).toHaveAttribute("href", `/leagues/${east}`);
    expect(within(nav).getByRole("link", { name: leagueUrl })).toHaveAttribute("href", `/leagues/${west}/generate`);
  });
});

/** A valid-looking schedule: teams paired in order across the problem's slots. */
function pairInOrder(problem: SolveProblem, score = 80): SolveResult {
  const slots = problem.timeslots.flatMap((timeslot) => problem.fields.map((field) => ({ field, timeslot })));
  const games = slots.map((slot, index) => ({
    ...slot,
    teams: [problem.teams[2 * index]!.name, problem.teams[2 * index + 1]!.name] as [string, string],
  }));
  return {
    schemaVersion: "3",
    games: games as [(typeof games)[number], ...typeof games],
    objective: {
      value: 1270,
      terms: {
        lateBalance: 1000,
        timeslotBalance: 0,
        ratingDifference: 250,
        rematches: 0,
        consecutiveLateOrEarly: 0,
        fieldBalance: 20,
        manualConstraints: 0,
      },
    },
    score: {
      value: score,
      subScores: { lateBalance: 100, timeslotBalance: 90, ratingCloseness: 87.5, rematches: 100, fieldBalance: score },
    },
    diagnostics: {
      ratingGaps: { mean: 25, max: 25, min: 25 },
      timeslotCounts: problem.teams.map((team) => ({ team: team.name, counts: [1, 0, 0, 0, 0] })),
      rematches: 0,
      expectedBlowouts: 0,
      explanation: ["Team 1 and Team 2 are 25 apart, the largest gap this week."],
    },
  };
}

async function requestRun(leagueId: string, fields: Record<string, string> = {}, started: string[] = []) {
  return generate(
    { request: form(`http://localhost/leagues/${leagueId}/generate`, fields), params: { leagueId } },
    deps({ startRun: async (id) => void started.push(id) }),
  );
}

async function startedRun(leagueId: string, fields: Record<string, string> = {}): Promise<string> {
  const started: string[] = [];
  const response = await requestRun(leagueId, fields, started);
  if (!(response instanceof Response)) throw new Error(`expected a redirect: ${JSON.stringify(response)}`);
  expect(started).toHaveLength(1);
  expect(response.headers.get("Location")).toBe(`/leagues/${leagueId}/runs/${started[0]}`);
  return started[0]!;
}

async function runOf(leagueId: string, runId: string) {
  const shown = await review(
    { request: get(`http://localhost/leagues/${leagueId}/runs/${runId}`), params: { leagueId, runId } },
    deps(),
  );
  if (shown instanceof Response) throw new Error("expected the review page");
  return shown;
}

function refusal(response: unknown) {
  if (response instanceof Response || !response || typeof response !== "object" || !("init" in response)) {
    throw new Error("expected a refusal");
  }
  return response as { init: { status: number } | null; data: unknown };
}

const defaultWeights = {
  lateBalance: 5,
  timeslotBalance: 5,
  ratingDifference: 5,
  rematches: 8,
  consecutiveLateOrEarly: 5,
  fieldBalance: 5,
  manualConstraints: 5,
};

describe("generating a schedule", () => {
  it("targets the week after the last one in TUC, counting unplayed games as history", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const page = await generatePage(
      { request: get(`http://localhost/leagues/${leagueId}/generate`), params: { leagueId } },
      deps(),
    );
    if (page instanceof Response) throw new Error("expected the generate page");
    expect(page.defaultTargetWeek).toBe(3);

    const runId = await startedRun(leagueId);

    const { run } = await runOf(leagueId, runId);
    expect(run).toMatchObject({ status: "running", targetWeek: 3, schemaVersion: "3" });
    // Week 2 is entered in TUC but not played: it still counts.
    expect(run.problem.history).toHaveLength(30);
    expect(run.problem.history[0]).toEqual({
      week: 1,
      field: "LAM A",
      timeslot: "19:00",
      teams: ["Team 1", "Team 2"],
    });
    expect(run.problem).toMatchObject({
      fields: ["LAM A", "LAM B", "LAM C"],
      timeslots: ["19:00", "20:00", "21:00", "22:00", "23:00"],
      ratingWindow: 150,
      settings: { timeLimitSeconds: 60, seed: 1, singleThread: false },
      targetWeek: 3,
      // A 10-week season ends with 3 Playoff weeks, which the Rolling horizon must not plan.
      regularSeasonWeeks: 7,
      weights: defaultWeights,
      constraints: [],
    });
  });

  it("leaves cancelled games out of history, while a night lost entirely keeps its week number", async () => {
    const leagueId = await newLeague();
    const week2 = Array.from({ length: 15 }, (_, index) => 55200 + index);
    // Team 1 v Team 2 is cancelled in week 1, and all of week 2 is lost.
    await syncWith(leagueId, cancelling(tucLeague(), 55100, ...week2));

    const runId = await startedRun(leagueId);

    const { run } = await runOf(leagueId, runId);
    expect(run.problem).toMatchObject({ targetWeek: 3, regularSeasonWeeks: 7 });
    expect(run.problem.history).toHaveLength(14);
    expect(run.problem.history.map((game) => game.week)).not.toContain(2);
    expect(run.problem.history).not.toContainEqual(expect.objectContaining({ teams: ["Team 1", "Team 2"] }));
  });

  it("stores an overridden target week, rating window, timeout and the single-thread flag", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());

    const runId = await startedRun(leagueId, {
      targetWeek: "2",
      ratingWindow: "200",
      timeLimitSeconds: "600",
      singleThread: "on",
    });

    const { run } = await runOf(leagueId, runId);
    expect(run.targetWeek).toBe(2);
    expect(run.problem.history.map((game) => game.week)).toEqual(Array(15).fill(1));
    expect(run.problem.ratingWindow).toBe(200);
    expect(run.problem.settings).toEqual({ timeLimitSeconds: 600, seed: 1, singleThread: true });
  });

  it("builds the problem from the latest sync snapshot only, never from stored schedules", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const earlier = await startedRun(leagueId);
    await executeRun(databaseUrl, earlier, async (problem) => pairInOrder(problem));
    await syncWith(leagueId, tucLeague(40));

    const runId = await startedRun(leagueId);

    const { run } = await runOf(leagueId, runId);
    const [latest] = (await dashboardOf(leagueId)).snapshots;
    expect(run.snapshotId).toBe(latest!.id);
    expect(run.problem.teams[0]).toEqual({ name: "Team 1", rating: 1540 });
    // The earlier run's week 3 schedule is not history: only TUC's weeks 1 and 2 are.
    expect(new Set(run.problem.history.map((game) => game.week))).toEqual(new Set([1, 2]));
  });

  it("shows the run's 15 games as a field by timeslot grid", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const runId = await startedRun(leagueId);

    await executeRun(databaseUrl, runId, async (problem) => pairInOrder(problem));

    const shown = await runOf(leagueId, runId);
    expect(shown.run.status).toBe("succeeded");
    const Stub = createRoutesStub([{ path: "/leagues/:leagueId/runs/:runId", Component: ReviewPage, loader: () => shown }]);
    render(<Stub initialEntries={[`/leagues/${leagueId}/runs/${runId}`]} />);
    expect(await screen.findByRole("cell", { name: "Team 1 vs Team 10" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "LAM B" })).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "23:00" })).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "Field by timeslot" })).getAllByRole("cell")).toHaveLength(15);
  });

  it("shows the infeasibility report of a run with no valid schedule", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const runId = await startedRun(leagueId, { ratingWindow: "1" });

    await executeRun(databaseUrl, runId, async () => ({
      schemaVersion: "3",
      rules: ["Team 1 plays exactly once", "Rating window of 1"],
    }));

    const shown = await runOf(leagueId, runId);
    expect(shown.run.status).toBe("infeasible");
    const Stub = createRoutesStub([{ path: "/leagues/:leagueId/runs/:runId", Component: ReviewPage, loader: () => shown }]);
    render(<Stub initialEntries={[`/leagues/${leagueId}/runs/${runId}`]} />);
    const report = await screen.findByRole("alert");
    expect(within(report).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Team 1 plays exactly once",
      "Rating window of 1",
    ]);
    expect(screen.queryByRole("table", { name: "Field by timeslot" })).not.toBeInTheDocument();
  });

  it("records a run whose engine fails", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const runId = await startedRun(leagueId);

    await executeRun(databaseUrl, runId, async () => {
      throw new Error("No schedule found within 60 seconds.");
    });

    expect((await runOf(leagueId, runId)).run).toMatchObject({
      status: "failed",
      error: "No schedule found within 60 seconds.",
    });
  });

  it("seeds the weight sliders from the league's defaults and resets them", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const page = await generatePage(
      { request: get(`http://localhost/leagues/${leagueId}/generate`), params: { leagueId } },
      deps(),
    );
    if (page instanceof Response) throw new Error("expected the generate page");
    expect(page.league.weights).toEqual(defaultWeights);
    const Stub = createRoutesStub([{ path: "/leagues/:leagueId/generate", Component: GeneratePage, loader: () => page }]);
    render(<Stub initialEntries={[`/leagues/${leagueId}/generate`]} />);
    const rematches = await screen.findByRole("slider", { name: /Rematches/ });
    expect(screen.getAllByRole("slider").map((slider) => (slider as HTMLInputElement).value)).toEqual(
      ["5", "5", "5", "5", "8", "5", "5"],
    );

    fireEvent.change(rematches, { target: { value: "7" } });
    expect(rematches).toHaveValue("7");
    fireEvent.click(screen.getByRole("button", { name: "Reset weights" }));
    expect(rematches).toHaveValue("8");
  });

  it("stores the chosen weights with the run and shows them with the objective breakdown", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const runId = await startedRun(leagueId, { "weight.rematches": "10", "weight.fieldBalance": "0" });
    await executeRun(databaseUrl, runId, async (problem) => pairInOrder(problem));

    const shown = await runOf(leagueId, runId);
    expect(shown.run.problem.weights).toEqual({ ...defaultWeights, rematches: 10, fieldBalance: 0 });
    const Stub = createRoutesStub([{ path: "/leagues/:leagueId/runs/:runId", Component: ReviewPage, loader: () => shown }]);
    render(<Stub initialEntries={[`/leagues/${leagueId}/runs/${runId}`]} />);
    const breakdown = await screen.findByRole("table", { name: "Objective value 1270" });
    const rows = within(breakdown).getAllByRole("row").map((row) => row.textContent);
    expect(rows).toContain("10pm + 11pm balance51000");
    expect(rows).toContain("Rematches100");
    expect(rows).toContain("Field balance020");
  });

  it("refuses a weight outside 0 to 10", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());

    expect(refusal(await requestRun(leagueId, { "weight.lateBalance": "11" })).data).toEqual({
      error: "Each weight must be a whole number from 0 to 10.",
    });
  });

  it("refuses a league that has not been synced, a week after the season and an over-long timeout", async () => {
    const leagueId = await newLeague();
    expect(refusal(await requestRun(leagueId)).data).toEqual({ error: "Sync the league before generating a schedule." });
    await syncWith(leagueId, tucLeague());

    expect(refusal(await requestRun(leagueId, { targetWeek: "11" })).data).toEqual({
      error: "The target week must be a week of the season, 1 to 10.",
    });
    expect(refusal(await requestRun(leagueId, { timeLimitSeconds: "601" })).data).toEqual({
      error: "The timeout must be 1 to 600 seconds.",
    });
  });
});

describe("playoff runs", () => {
  /** A 4-week season: week 1 is the Regular season, and TUC's week 4, the final Playoff week, is populated with placement games. */
  async function playoffLeague() {
    const leagueId = await newLeague({ seasonLength: "4" });
    const league = tucLeague();
    await syncWith(leagueId, {
      ...league,
      games: league.games.map((game, index) => (game.week === 2 ? { ...game, week: 4, label: `${2 * (index - 15) + 1}${index === 15 ? "st" : index === 16 ? "rd" : "th"}` } : game)),
    });
    return leagueId;
  }

  it("keeps TUC's matchups, with each game's placement and the league's pins, and no matchup constraints", async () => {
    const leagueId = await playoffLeague();
    await saveConstraint(leagueId, { type: "rematchBan", weeks: "2", week: "1", restOfSeason: "on" });
    await saveConstraint(leagueId, { type: "unavailable", teamA: "Team 3", timeslot: ["23:00"], week: "1", restOfSeason: "on" });

    const runId = await startedRun(leagueId, { targetWeek: "4" });

    const { problem } = (await runOf(leagueId, runId)).run;
    expect(problem.fixedMatchups).toHaveLength(15);
    expect(problem.fixedMatchups![0]).toEqual({ field: "LAM A", timeslot: "19:00", teams: ["Team 1", "Team 2"], placement: 1 });
    expect(problem.fixedMatchups![2]!.placement).toBe(5);
    expect(problem.playoffPins).toEqual([
      { placement: 1, field: "LAM B", timeslot: "20:00" },
      { placement: 9, field: "LAM B", timeslot: "21:00" },
    ]);
    // TUC fixes the Matchups, so only the slot constraint carries over.
    expect(problem.constraints.map((constraint) => constraint.type)).toEqual(["unavailable"]);
    expect(problem.history.every((game) => game.week === 1)).toBe(true);
  });

  it("reports bracket not populated instead of solving a playoff week TUC has no games for yet", async () => {
    const leagueId = await playoffLeague();
    const started: string[] = [];

    expect(refusal(await requestRun(leagueId, { targetWeek: "3" }, started)).data).toEqual({
      error: "Week 3: bracket not populated.",
    });
    expect(started).toEqual([]);
  });

  async function reviewedPlayoffRun(swaps: Array<[string, string]>, scoreChange: number) {
    const leagueId = await playoffLeague();
    const runId = await startedRun(leagueId, { targetWeek: "4" });
    await executeRun(databaseUrl, runId, async (problem) => {
      const result = pairInOrder(problem);
      const game = (teams: string) => problem.fixedMatchups!.find((g) => g.teams.join(" vs ") === teams)!;
      const strip = ({ field, timeslot, teams }: { field: string; timeslot: string; teams: string[] }) => ({ field, timeslot, teams: teams as [string, string] });
      return { ...result, swaps: swaps.map(([a, b]) => ({ games: [strip(game(a)), strip(game(b))] as [ReturnType<typeof strip>, ReturnType<typeof strip>] })), scoreChange };
    });
    renderReview(await runOf(leagueId, runId), leagueId, runId);
  }

  it("shows the swaps from TUC's week and the score change on the Review page", async () => {
    await reviewedPlayoffRun([["Team 1 vs Team 2", "Team 29 vs Team 30"]], 4.5);

    const swaps = await screen.findByRole("list", { name: "Swaps" });
    expect(within(swaps).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Swap Team 1 vs Team 2 (19:00, LAM A) with Team 29 vs Team 30 (23:00, LAM C)",
    ]);
    expect(screen.getByText("Schedule score +4.5 against TUC's week.")).toBeInTheDocument();
    const tuc = screen.getByRole("table", { name: "TUC's week, before the swaps" });
    expect(within(tuc).getByRole("cell", { name: "Team 1 vs Team 2" })).toBeInTheDocument();
  });

  it("says no swaps needed when the run keeps TUC's week", async () => {
    await reviewedPlayoffRun([], 0);

    expect(await screen.findByText("No swaps needed.")).toBeInTheDocument();
  });
});

function renderReview(shown: Awaited<ReturnType<typeof runOf>>, leagueId: string, runId: string) {
  const Stub = createRoutesStub([{ path: "/leagues/:leagueId/runs/:runId", Component: ReviewPage, loader: () => shown }]);
  render(<Stub initialEntries={[`/leagues/${leagueId}/runs/${runId}`]} />);
}

describe("scores and diagnostics", () => {
  it("shows the schedule score, its sub-scores, the diagnostics and the explanation report", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const runId = await startedRun(leagueId);
    await executeRun(databaseUrl, runId, async (problem) => pairInOrder(problem, 81.5));

    renderReview(await runOf(leagueId, runId), leagueId, runId);

    const compared = await screen.findByRole("table", { name: "Runs for week 3" });
    expect(within(compared).getByRole("row", { name: /This run/ }).textContent).toContain("81.5");
    expect(screen.getByRole("heading", { name: "Explanation" })).toBeInTheDocument();
    expect(screen.getByText("Team 1 and Team 2 are 25 apart, the largest gap this week.")).toBeInTheDocument();
    const diagnostics = screen.getByRole("table", { name: "Diagnostics" });
    expect(within(diagnostics).getByRole("row", { name: /Rating gap/ }).textContent).toBe("Rating gap (mean, min, max)25, 25, 25");
    expect(within(diagnostics).getByRole("row", { name: /Expected blowouts/ }).textContent).toBe("Expected blowouts0");
    expect(within(screen.getByRole("table", { name: "Timeslot distribution" })).getAllByRole("row")).toHaveLength(31);
  });

  it("compares every run for the same week by score and sub-scores", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const first = await startedRun(leagueId);
    await executeRun(databaseUrl, first, async (problem) => pairInOrder(problem, 72));
    const second = await startedRun(leagueId, { ratingWindow: "200" });
    await executeRun(databaseUrl, second, async (problem) => pairInOrder(problem, 88));
    const failed = await startedRun(leagueId);
    await executeRun(databaseUrl, failed, async () => {
      throw new Error("No schedule found within 60 seconds.");
    });
    await startedRun(leagueId, { targetWeek: "2" });

    const shown = await runOf(leagueId, first);
    expect(shown.weekRuns.map((run) => [run.id, run.score?.value ?? null])).toEqual([
      [first, 72],
      [second, 88],
      [failed, null],
    ]);
    renderReview(shown, leagueId, first);
    const rows = within(await screen.findByRole("table", { name: "Runs for week 3" })).getAllByRole("row");
    expect(rows.map((row) => row.textContent)).toEqual([
      "RunStatusScore10pm + 11pm balance7, 8 and 9pm balanceRating closenessRematchesField balance",
      `This run (${first})Schedule721009087.510072`,
      `Run ${second}Schedule881009087.510088`,
      `Run ${failed}Failed`,
    ]);
    expect(within(rows[2]!).getByRole("link", { name: `Run ${second}` })).toHaveAttribute(
      "href",
      `/leagues/${leagueId}/runs/${second}`,
    );
  });
});

async function saveConstraint(leagueId: string, fields: Record<string, string | string[]>) {
  const body = new URLSearchParams({ intent: "saveConstraint" });
  for (const [name, value] of Object.entries(fields)) {
    for (const item of [value].flat()) body.append(name, item);
  }
  return generate(
    {
      request: new Request(`http://localhost/leagues/${leagueId}/generate`, {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body,
      }),
      params: { leagueId },
    },
    deps(),
  );
}

async function generatePageOf(leagueId: string, query = "") {
  const page = await generatePage(
    { request: get(`http://localhost/leagues/${leagueId}/generate${query}`), params: { leagueId } },
    deps(),
  );
  if (page instanceof Response) throw new Error("expected the generate page");
  return page;
}

describe("manual constraints", () => {
  it("creates each of the six kinds, and a run for their week carries them", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const kinds: Array<Record<string, string | string[]>> = [
      { type: "unavailable", teamA: "Team 1", timeslot: ["19:00", "20:00"] },
      { type: "required", teamA: "Team 2", timeslot: "23:00", soft: "on" },
      { type: "forbiddenMatchup", teamA: "Team 3", teamB: "Team 4" },
      { type: "lockedMatchup", teamA: "Team 5", teamB: "Team 6" },
      { type: "rematchBan", weeks: "2", restOfSeason: "on" },
      { type: "backToBack", teamA: "Team 7", teamB: "Team 8" },
    ];
    for (const kind of kinds) {
      const response = await saveConstraint(leagueId, kind);
      if (!(response instanceof Response)) throw new Error(`expected a redirect: ${JSON.stringify(response)}`);
      expect(response.headers.get("Location")).toBe(`/leagues/${leagueId}/generate`);
    }

    const page = await generatePageOf(leagueId);
    expect(page.teams).toHaveLength(30);
    expect(page.constraints.map((c) => [c.week, c.description])).toEqual([
      [3, "Team 1 unavailable at 19:00, 20:00 (hard)"],
      [3, "Team 2 required at 23:00 (soft)"],
      [3, "Forbidden matchup: Team 3 vs Team 4 (hard)"],
      [3, "Locked matchup: Team 5 vs Team 6 (hard)"],
      [3, "No rematch within 2 weeks (hard, rest of season)"],
      [3, "Back-to-back pair: Team 7 and Team 8 (hard)"],
    ]);

    const { run } = await runOf(leagueId, await startedRun(leagueId));
    const scope = { hard: true, restOfSeason: false };
    expect(run.problem.constraints).toEqual([
      { type: "unavailable", team: "Team 1", timeslots: ["19:00", "20:00"], ...scope },
      { type: "required", team: "Team 2", timeslot: "23:00", hard: false, restOfSeason: false },
      { type: "forbiddenMatchup", teams: ["Team 3", "Team 4"], ...scope },
      { type: "lockedMatchup", teams: ["Team 5", "Team 6"], ...scope },
      { type: "rematchBan", weeks: 2, hard: true, restOfSeason: true },
      { type: "backToBack", teams: ["Team 7", "Team 8"], ...scope },
    ]);
  });

  it("applies rest-of-season constraints to later target weeks, and week-only ones to their week alone", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    await saveConstraint(leagueId, { type: "forbiddenMatchup", teamA: "Team 3", teamB: "Team 4", restOfSeason: "on" });
    await saveConstraint(leagueId, { type: "lockedMatchup", teamA: "Team 5", teamB: "Team 6" });
    await saveConstraint(leagueId, { type: "backToBack", teamA: "Team 7", teamB: "Team 8", week: "5", restOfSeason: "on" });

    const later = await runOf(leagueId, await startedRun(leagueId, { targetWeek: "4" }));
    expect(later.run.problem.constraints.map((c) => c.type)).toEqual(["forbiddenMatchup"]);
    const earlier = await runOf(leagueId, await startedRun(leagueId, { targetWeek: "2" }));
    expect(earlier.run.problem.constraints).toEqual([]);
    const fifth = await runOf(leagueId, await startedRun(leagueId, { targetWeek: "5" }));
    expect(fifth.run.problem.constraints.map((c) => c.type)).toEqual(["forbiddenMatchup", "backToBack"]);
  });

  it("edits and removes a constraint", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    await saveConstraint(leagueId, { type: "lockedMatchup", teamA: "Team 5", teamB: "Team 6" });
    const [saved] = (await generatePageOf(leagueId)).constraints;

    const editing = await generatePageOf(leagueId, `?edit=${saved!.id}`);
    expect(editing.editing).toMatchObject({ id: saved!.id, week: 3 });
    const Stub = createRoutesStub([{ path: "/leagues/:leagueId/generate", Component: GeneratePage, loader: () => editing }]);
    render(<Stub initialEntries={[`/leagues/${leagueId}/generate?edit=${saved!.id}`]} />);
    expect(await screen.findByRole("combobox", { name: "Kind" })).toHaveValue("lockedMatchup");
    expect(screen.getByRole("combobox", { name: "Team" })).toHaveValue("Team 5");
    expect(screen.getByRole("button", { name: "Save constraint" })).toBeInTheDocument();
    // The edit dialog is open, which hides the page behind it from assistive tech.
    const listed = screen.getByRole("list", { name: "Manual constraints", hidden: true });
    expect(within(listed).getByRole("link", { name: "Edit", hidden: true })).toHaveAttribute("href", `/leagues/${leagueId}/generate?edit=${saved!.id}`);
    expect(within(listed).getByRole("button", { name: "Remove", hidden: true })).toBeInTheDocument();

    await saveConstraint(leagueId, { id: saved!.id, type: "backToBack", teamA: "Team 5", teamB: "Team 6", soft: "on", restOfSeason: "on" });
    expect((await generatePageOf(leagueId)).constraints.map((c) => c.description)).toEqual([
      "Back-to-back pair: Team 5 and Team 6 (soft, rest of season)",
    ]);

    await generate(
      { request: form(`http://localhost/leagues/${leagueId}/generate`, { intent: "removeConstraint", id: saved!.id }), params: { leagueId } },
      deps(),
    );
    expect((await generatePageOf(leagueId)).constraints).toEqual([]);
  });

  it("refuses a constraint that names one team twice, an unknown team or no timeslot", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());

    expect(refusal(await saveConstraint(leagueId, { type: "forbiddenMatchup", teamA: "Team 3", teamB: "Team 3" })).data).toEqual({
      error: "Choose two different teams.",
    });
    expect(refusal(await saveConstraint(leagueId, { type: "lockedMatchup", teamA: "Team 3", teamB: "Team 99" })).data).toEqual({
      error: "Choose teams from the league.",
    });
    expect(refusal(await saveConstraint(leagueId, { type: "unavailable", teamA: "Team 3" })).data).toEqual({
      error: "Choose at least one timeslot.",
    });
    expect(refusal(await saveConstraint(leagueId, { type: "required", teamA: "Team 3", timeslot: ["19:00", "20:00"] })).data).toEqual({
      error: "Choose exactly one timeslot.",
    });
    expect((await generatePageOf(leagueId)).constraints).toEqual([]);
  });
});

describe("the automatic pipeline", () => {
  it("shows a stopped pipeline's reason on the overview, and re-runs it once", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    await checkLeagues({
      databaseUrl,
      appUrl: "https://scheduler.example",
      now: new Date("2026-11-24T06:00:00-05:00"),
      fetchLeague: async () => {
        throw new Error("TUC answered 503");
      },
      sendEmail: async () => undefined,
      startRun: async () => undefined,
    });

    const shown = await dashboardOf(leagueId);
    expect(shown.pipeline).toMatchObject({ week: 1, status: "stopped", reason: "The sync failed: TUC answered 503" });
    renderDashboard(shown, leagueId);
    expect(await screen.findByText("Week 1: stopped. The sync failed: TUC answered 503")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Re-run" })).toBeInTheDocument();

    const checked: string[] = [];
    const rerun = (intent = "rerun") =>
      startSync(
        { request: form(`http://localhost/leagues/${leagueId}`, { intent }), params: { leagueId } },
        deps({ startCheck: async (id) => void checked.push(id) }),
      );
    await rerun();
    expect(checked).toEqual([leagueId]);
    expect((await dashboardOf(leagueId)).pipeline).toMatchObject({ week: 1, status: "watching", reason: null });

    const again = refusal(await rerun());
    expect(again.init?.status).toBe(409);
    expect(again.data).toEqual({ error: "Only a stopped pipeline can be re-run." });
    expect(checked).toHaveLength(1);
  });

  it("says when no week has been watched yet", async () => {
    const leagueId = await newLeague();
    renderDashboard(await dashboardOf(leagueId), leagueId);
    expect(await screen.findByText(/No played week watched yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Re-run" })).not.toBeInTheDocument();
  });
});

describe("past leagues", () => {
  it("can be marked as past, after which Generate is hidden and refused", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    await startSync(
      { request: form(`http://localhost/leagues/${leagueId}`, { intent: "markPast" }), params: { leagueId } },
      deps(),
    );
    expect((await dashboardOf(leagueId)).league.past).toBe(true);

    const started: string[] = [];
    const response = refusal(await requestRun(leagueId, {}, started));
    expect(response.init?.status).toBe(403);
    expect(response.data).toEqual({ error: "Past leagues are read-only: Generate is unavailable." });
    expect(started).toEqual([]);

    const page = await generatePage(
      { request: get(`http://localhost/leagues/${leagueId}/generate`), params: { leagueId } },
      deps(),
    );
    const Stub = createRoutesStub([{ path: "/leagues/:leagueId/generate", Component: GeneratePage, loader: () => page }]);
    render(<Stub initialEntries={[`/leagues/${leagueId}/generate`]} />);
    expect(await screen.findByText("Past leagues are read-only: Generate is unavailable.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Generate" })).not.toBeInTheDocument();
  });

  it("can be added as past, then syncs once and is read-only", async () => {
    const leagueId = await newLeague({ past: "on" });
    await syncWith(leagueId, tucLeague());
    const started: string[] = [];
    const again = refusal(await requestSync(leagueId, started));
    expect(again.init?.status).toBe(409);
    expect(again.data).toEqual({ error: "A past league syncs once and is then read-only." });
    expect(started).toEqual([]);

    const shown = await dashboardOf(leagueId);
    expect(shown.league.past).toBe(true);
    expect(shown.snapshots).toHaveLength(1);
    const Stub = createRoutesStub([{ path: "/leagues/:leagueId", Component: LeaguePage, loader: () => shown }]);
    render(<Stub initialEntries={[`/leagues/${leagueId}`]} />);
    expect(await screen.findByText(/^Past league: read-only/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Generate" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark as past" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sync from TUC" })).not.toBeInTheDocument();
  });
});

async function edit(leagueId: string, runId: string, fields: Record<string, string | string[]>, score = async (_: ScoreRequest) => scored()) {
  const body = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) {
    for (const item of [value].flat()) body.append(name, item);
  }
  return editSchedule(
    {
      request: new Request(`http://localhost/leagues/${leagueId}/runs/${runId}`, {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body,
      }),
      params: { leagueId, runId },
    },
    deps({ score }),
  );
}

function editedId(response: unknown, leagueId: string): string {
  if (!(response instanceof Response)) throw new Error(`expected a redirect: ${JSON.stringify(response)}`);
  const location = response.headers.get("Location")!;
  expect(location).toMatch(new RegExp(`^/leagues/${leagueId}/runs/\\d+$`));
  return location.split("/").pop()!;
}

describe("hand-editing a schedule", () => {
  async function solvedRun() {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const runId = await startedRun(leagueId);
    await executeRun(databaseUrl, runId, async (problem) => pairInOrder(problem));
    return { leagueId, runId };
  }

  it("swaps two games' slots into a new, re-scored schedule linked to its parent, leaving the original unchanged", async () => {
    const { leagueId, runId } = await solvedRun();
    const before = await runOf(leagueId, runId);
    const requests: ScoreRequest[] = [];

    const editId = editedId(
      await edit(leagueId, runId, { intent: "swapGames", game: ["0", "14"] }, async (request) => {
        requests.push(request);
        return scored(64.5);
      }),
      leagueId,
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]!.problem).toEqual(before.run.problem);
    expect(requests[0]!.games[0]).toEqual({ field: "LAM A", timeslot: "19:00", teams: ["Team 8", "Team 9"] });
    expect(requests[0]!.games[14]).toEqual({ field: "LAM C", timeslot: "23:00", teams: ["Team 1", "Team 10"] });
    const edited = await runOf(leagueId, editId);
    expect(edited.run).toMatchObject({ parentId: runId, status: "succeeded", targetWeek: 3, problem: before.run.problem });
    expect(edited.run.result).toEqual({ games: requests[0]!.games, ...scored(64.5) });
    expect((await runOf(leagueId, runId)).run).toEqual(before.run);
  });

  it("swaps two teams' places, and an edit of an edit links to the edit it came from", async () => {
    const { leagueId, runId } = await solvedRun();
    const requests: ScoreRequest[] = [];
    const record = async (request: ScoreRequest) => (requests.push(request), scored());
    const first = editedId(await edit(leagueId, runId, { intent: "swapTeams", team: ["Team 10", "Team 11"] }, record), leagueId);

    const second = editedId(await edit(leagueId, first, { intent: "swapGames", game: ["0", "1"] }, record), leagueId);

    expect(requests[0]!.games.slice(0, 2)).toEqual([
      { field: "LAM A", timeslot: "19:00", teams: ["Team 1", "Team 11"] },
      { field: "LAM B", timeslot: "19:00", teams: ["Team 10", "Team 12"] },
    ]);
    expect(requests[1]!.games.slice(0, 2).map((game) => game.teams)).toEqual([
      ["Team 10", "Team 12"],
      ["Team 1", "Team 11"],
    ]);
    const shown = await runOf(leagueId, second);
    expect(shown.run.parentId).toBe(first);
    expect(shown.weekRuns.map((run) => [run.id, run.parentId])).toEqual([
      [runId, null],
      [first, runId],
      [second, first],
    ]);
  });

  it("shows an edit's score, its broken hard rules and its lineage, and labels edits in the comparison", async () => {
    const { leagueId, runId } = await solvedRun();
    const first = editedId(await edit(leagueId, runId, { intent: "swapTeams", team: ["Team 10", "Team 11"] }), leagueId);
    const second = editedId(
      await edit(leagueId, first, { intent: "swapGames", game: ["0", "14"] }, async () =>
        scored(51, ["11pm balance", "Rating window of 150"]),
      ),
      leagueId,
    );

    renderReview(await runOf(leagueId, second), leagueId, second);

    const broken = await screen.findByRole("alert");
    expect(broken).toHaveTextContent("This schedule breaks hard rules:");
    expect(screen.getByRole("heading", { level: 1 }).nextElementSibling).toHaveTextContent("Breaks hard rules");
    expect(within(broken).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "11pm balance",
      "Rating window of 150",
    ]);
    const lineage = screen.getByRole("navigation", { name: "Lineage" });
    expect(lineage.textContent).toBe(`Run ${runId} → Edit ${first} → Edit ${second}`);
    expect(within(lineage).getByRole("link", { name: `Edit ${first}` })).toHaveAttribute(
      "href",
      `/leagues/${leagueId}/runs/${first}`,
    );
    const rows = within(screen.getByRole("table", { name: "Runs for week 3" })).getAllByRole("row");
    expect(rows.slice(1).map((row) => row.textContent)).toEqual([
      `Run ${runId}Schedule801009087.510080`,
      `Edit ${first} of ${runId}Hand edit64.5100807010060`,
      `This edit (${second} of ${first})Breaks hard rules51100807010060`,
    ]);
    expect(screen.queryByRole("table", { name: /Objective value/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Swap games" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Swap teams" })).toBeInTheDocument();
  });

  it("refuses a swap of one game or team with itself, or of a run with no schedule, and saves nothing", async () => {
    const { leagueId, runId } = await solvedRun();
    const failed = await startedRun(leagueId);
    await executeRun(databaseUrl, failed, async () => {
      throw new Error("No schedule found within 60 seconds.");
    });

    expect(refusal(await edit(leagueId, runId, { intent: "swapGames", game: ["3", "3"] })).data).toEqual({
      error: "Choose two different games to swap.",
    });
    expect(refusal(await edit(leagueId, runId, { intent: "swapTeams", team: ["Team 1", "Team 99"] })).data).toEqual({
      error: "Choose two different teams to swap.",
    });
    expect(refusal(await edit(leagueId, failed, { intent: "swapGames", game: ["0", "1"] })).init?.status).toBe(409);
    expect((await runOf(leagueId, runId)).weekRuns).toHaveLength(2);
  });

  it("keeps a past league's schedules read-only", async () => {
    const { leagueId, runId } = await solvedRun();
    await startSync(
      { request: form(`http://localhost/leagues/${leagueId}`, { intent: "markPast" }), params: { leagueId } },
      deps(),
    );

    const refused = refusal(await edit(leagueId, runId, { intent: "swapGames", game: ["0", "1"] }));
    expect(refused.init?.status).toBe(403);
    expect((await runOf(leagueId, runId)).weekRuns).toHaveLength(1);
    renderReview(await runOf(leagueId, runId), leagueId, runId);
    expect(await screen.findByRole("table", { name: "Field by timeslot" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Swap games" })).not.toBeInTheDocument();
  });
});

describe("the selected schedule", () => {
  async function select(leagueId: string, runId: string) {
    return editSchedule(
      { request: form(`http://localhost/leagues/${leagueId}/runs/${runId}`, { intent: "select" }), params: { leagueId, runId } },
      deps(),
    );
  }

  async function solved(leagueId: string, fields: Record<string, string> = {}) {
    const runId = await startedRun(leagueId, fields);
    await executeRun(databaseUrl, runId, async (problem) => pairInOrder(problem));
    return runId;
  }

  it("marks one schedule per league and week, shows it on the Review page, and can move it to another", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const first = await solved(leagueId);
    const second = await solved(leagueId);
    renderReview(await runOf(leagueId, first), leagueId, first);
    expect(await screen.findByRole("button", { name: "Mark as selected schedule" })).toBeInTheDocument();
    cleanup();

    expect(editedId(await select(leagueId, first), leagueId)).toBe(first);
    expect((await runOf(leagueId, second)).selection).toEqual({ runId: first, locked: false });
    expect(editedId(await select(leagueId, second), leagueId)).toBe(second);

    const shown = await runOf(leagueId, second);
    expect(shown.selection).toEqual({ runId: second, locked: false });
    renderReview(shown, leagueId, second);
    expect(await screen.findByText("The selected schedule for week 3.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark as selected schedule" })).not.toBeInTheDocument();
    const rows = within(screen.getByRole("table", { name: "Runs for week 3" })).getAllByRole("row");
    expect(rows.slice(1).map((row) => within(row).getAllByRole("cell")[0]!.textContent)).toEqual(["Schedule", "Schedule, selected"]);
  });

  it("refuses a run with no schedule", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const failed = await startedRun(leagueId);
    await executeRun(databaseUrl, failed, async () => {
      throw new Error("No schedule found within 60 seconds.");
    });

    const refused = refusal(await select(leagueId, failed));
    expect(refused.init?.status).toBe(409);
    expect(refused.data).toEqual({ error: "Only a schedule can be selected." });
    expect((await runOf(leagueId, failed)).selection).toEqual({ runId: null, locked: false });
  });

  it("can be changed until the week is finalized, and not after", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const first = await solved(leagueId, { targetWeek: "2" });
    const second = await solved(leagueId, { targetWeek: "2" });
    await select(leagueId, first);
    const played = tucLeague();
    played.games = played.games.map((game) => ({ ...game, result: { homeScore: 15, awayScore: 12, isDefault: false, homeRatingPoints: 9 } }));
    await checkLeagues({
      databaseUrl,
      appUrl: "https://scheduler.example",
      now: new Date("2026-12-01T06:00:00-05:00"),
      fetchLeague: async () => played,
      sendEmail: async () => undefined,
      startRun: async () => undefined,
    });

    const refused = refusal(await select(leagueId, second));
    expect(refused.init?.status).toBe(409);
    expect(refused.data).toEqual({ error: "Week 2 is finalized, so its selected schedule can no longer change." });
    const shown = await runOf(leagueId, second);
    expect(shown.selection).toEqual({ runId: first, locked: true });
    renderReview(shown, leagueId, second);
    expect(await screen.findByText("Week 2 is finalized, so its selected schedule can no longer change.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark as selected schedule" })).not.toBeInTheDocument();
  });
});

describe("TUC weeks", () => {
  type Games = Extract<SolveResult, { games: unknown }>["games"];
  /** The league as tucLeague() has it, but with week 2 holding these games, by team name. */
  function withWeek2(games: Array<{ field: string; timeslot: string; teams: [string, string] }>): SyncedLeague {
    const league = tucLeague();
    const tucId = (name: string) => 10699 + Number(name.replace("Team ", ""));
    return {
      ...league,
      games: [
        ...league.games.filter((game) => game.week !== 2),
        ...games.map((game, index) => ({
          tucId: 56000 + index,
          week: 2,
          date: "2026-11-30",
          timeslot: game.timeslot,
          field: game.field,
          homeTeamId: tucId(game.teams[0]),
          awayTeamId: tucId(game.teams[1]),
          label: null,
          result: null,
          cancelled: false,
        })),
      ],
    };
  }

  /** Week 2 as TUC has it (the same pairings and slots as week 1), listed backwards with home and away swapped. */
  const tucGames = (problem: SolveProblem) =>
    problem.history
      .map(({ field, timeslot, teams }) => ({ field, timeslot, teams: [teams[1], teams[0]] as [string, string] }))
      .reverse();

  async function solvedWeek2(leagueId: string, solve: (problem: SolveProblem) => SolveResult) {
    const runId = await startedRun(leagueId, { targetWeek: "2" });
    await executeRun(databaseUrl, runId, async (problem) => solve(problem));
    return runId;
  }

  async function reviewWith(leagueId: string, runId: string, score: (request: ScoreRequest) => Promise<ScoreResult>) {
    const shown = await review(
      { request: get(`http://localhost/leagues/${leagueId}/runs/${runId}`), params: { leagueId, runId } },
      deps({ score }),
    );
    if (shown instanceof Response) throw new Error("expected the review page");
    return shown;
  }

  it("labels a TUC week as matching the first stored schedule with the same games, and scores it once per sync", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const matching = await solvedWeek2(leagueId, (problem) => ({
      ...pairInOrder(problem),
      games: tucGames(problem) as Games,
    }));
    const other = await solvedWeek2(leagueId, (problem) => pairInOrder(problem));
    const requests: ScoreRequest[] = [];
    const record = async (request: ScoreRequest) => (requests.push(request), scored(58));

    const shown = await reviewWith(leagueId, other, record);

    expect(shown.tucWeek).toMatchObject({ week: 2, matchedRunId: matching, result: scored(58) });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.problem).toMatchObject({ targetWeek: 2, schemaVersion: "3" });
    expect(requests[0]!.problem.history).toHaveLength(15);
    expect(requests[0]!.games).toHaveLength(15);
    expect(requests[0]!.games[0]).toEqual({ field: "LAM A", timeslot: "19:00", teams: ["Team 1", "Team 2"] });

    await reviewWith(leagueId, matching, record);
    expect(requests).toHaveLength(1);

    renderReview(shown, leagueId, other);
    const tuc = (await screen.findByRole("heading", { name: "TUC week" })).closest("section")!;
    expect(within(tuc).getByRole("link", { name: `Run ${matching}` })).toHaveAttribute(
      "href",
      `/leagues/${leagueId}/runs/${matching}`,
    );
    expect(within(tuc).getByText("Team 1 and Team 11 are 45 apart, the largest gap this week.")).toBeInTheDocument();
    expect(within(tuc).getByRole("row", { name: /Rating gap/ }).textContent).toBe("Rating gap (mean, min, max)30, 5, 45");
    const compared = screen.getByRole("table", { name: "Runs for week 2" });
    expect(within(compared).getByRole("row", { name: /^TUC/ }).textContent).toBe(
      `TUC (matches Run ${matching})58100807010060`,
    );
  });

  it("names the selected schedule as the match when an older one has the same games", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const matchTuc = (problem: SolveProblem) => ({ ...pairInOrder(problem), games: tucGames(problem) as Games });
    const older = await solvedWeek2(leagueId, matchTuc);
    const selected = await solvedWeek2(leagueId, matchTuc);
    expect((await reviewWith(leagueId, selected, async () => scored())).tucWeek?.matchedRunId).toBe(older);

    await editSchedule(
      { request: form(`http://localhost/leagues/${leagueId}/runs/${selected}`, { intent: "select" }), params: { leagueId, runId: selected } },
      deps(),
    );
    expect((await reviewWith(leagueId, older, async () => scored())).tucWeek?.matchedRunId).toBe(selected);
  });

  it("shows and scores any TUC week on its own page, with no run for it, even in a past league", async () => {
    const leagueId = await newLeague({ past: "on" });
    await syncWith(leagueId, tucLeague());
    const weekOf = (week: string) =>
      weekLoader({ request: get(`http://localhost/leagues/${leagueId}/weeks/${week}`), params: { leagueId, week } }, deps({ score: async () => scored(58) }));

    const shown = await weekOf("1");
    if (shown instanceof Response) throw new Error("expected the week page");
    expect(shown.tucWeek).toMatchObject({ week: 1, matchedRunId: null, diverged: false, result: scored(58) });
    expect(shown.tucWeek.games).toHaveLength(15);
    expect(shown.weekRuns).toEqual([]);
    await expect(weekOf("9")).rejects.toMatchObject({ init: { status: 404 } });

    const Stub = createRoutesStub([{ path: "/leagues/:leagueId/weeks/:week", Component: WeekPage, loader: () => shown }]);
    render(<Stub initialEntries={[`/leagues/${leagueId}/weeks/1`]} />);
    const grid = await screen.findByRole("table", { name: "Field by timeslot" });
    expect(within(grid).getByRole("row", { name: /^19:00/ }).textContent).toBe("19:00Team 1 vs Team 2Team 3 vs Team 4Team 5 vs Team 6");
    expect(within(screen.getByRole("table", { name: "Schedule score" })).getAllByRole("row")[1]!.textContent).toBe("58100807010060");
    expect(screen.getByText("Team 1 and Team 11 are 45 apart, the largest gap this week.")).toBeInTheDocument();
    cleanup();

    const fairness = await fairnessLoader({ request: get(`http://localhost/leagues/${leagueId}/fairness`), params: { leagueId } }, deps());
    if (fairness instanceof Response) throw new Error("expected the fairness page");
    expect(fairness.weeks).toEqual([1, 2]);
  });

  it("scores a cancelled game in its own week's slot, shows it cancelled, and leaves an earlier one out of history", async () => {
    const leagueId = await newLeague();
    // Team 1 v Team 2 is cancelled in week 1; Team 7 v Team 8 at 20:00 on LAM A in week 2.
    await syncWith(leagueId, cancelling(tucLeague(), 55100, 55203));
    const runId = await solvedWeek2(leagueId, (problem) => pairInOrder(problem));
    const requests: ScoreRequest[] = [];

    const shown = await reviewWith(leagueId, runId, async (request) => (requests.push(request), scored()));

    expect(requests[0]!.problem.history).toHaveLength(14);
    expect(requests[0]!.games).toHaveLength(15);
    expect(requests[0]!.games).toContainEqual({ field: "LAM A", timeslot: "20:00", teams: ["Team 7", "Team 8"] });
    expect(shown.run.problem.history).toHaveLength(14);
    renderReview(shown, leagueId, runId);
    const tuc = (await screen.findByRole("heading", { name: "TUC week" })).closest("section")!;
    expect(within(tuc).getByText("Cancelled in TUC: Team 7 v Team 8 (20:00, LAM A).")).toBeInTheDocument();
  });

  it("labels the week diverged when it matches no stored schedule, and relabels it after each re-sync", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    let alphabetical: Games | undefined;
    const matching = await solvedWeek2(leagueId, (problem) => ({
      ...pairInOrder(problem),
      games: tucGames(problem) as Games,
    }));
    const other = await solvedWeek2(leagueId, (problem) => {
      const result = pairInOrder(problem);
      alphabetical = (result as { games: Games }).games;
      return result;
    });
    let scorings = 0;
    const score = async () => (scorings++, scored());
    expect((await reviewWith(leagueId, other, score)).tucWeek).toMatchObject({ matchedRunId: matching, diverged: false });

    await syncWith(leagueId, withWeek2(alphabetical!));
    expect((await reviewWith(leagueId, matching, score)).tucWeek?.matchedRunId).toBe(other);

    const [first, second, ...rest] = alphabetical!;
    await syncWith(leagueId, withWeek2([{ ...first, teams: second.teams }, { ...second, teams: first.teams }, ...rest]));
    const diverged = await reviewWith(leagueId, matching, score);
    expect(diverged.tucWeek).toMatchObject({ week: 2, matchedRunId: null, diverged: true });
    // Each re-sync's snapshot is scored afresh.
    expect(scorings).toBe(3);

    renderReview(diverged, leagueId, matching);
    expect(within((await screen.findByRole("heading", { name: "TUC week" })).closest("section")!).getByText(/Diverged/)).toBeInTheDocument();
  });

  it("labels nothing while the week has no stored schedule, and says the engine could not score it", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const failed = await solvedWeek2(leagueId, () => {
      throw new Error("No schedule found within 60 seconds.");
    });
    const shown = await reviewWith(leagueId, failed, async () => {
      throw new Error("Engine timed out.");
    });
    expect(shown.tucWeek).toMatchObject({ matchedRunId: null, diverged: false, result: null, scoreError: "Engine timed out." });
    renderReview(shown, leagueId, failed);
    const tuc = (await screen.findByRole("heading", { name: "TUC week" })).closest("section")!;
    expect(within(tuc).getByText(/No schedule for week 2 is stored yet/)).toBeInTheDocument();
    expect(within(tuc).getByText(/could not score it\. Engine timed out\./)).toBeInTheDocument();
  });

  it("shows no TUC week for a week TUC has no games in", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const runId = await startedRun(leagueId);
    await executeRun(databaseUrl, runId, async (problem) => pairInOrder(problem));
    const shown = await runOf(leagueId, runId);
    expect(shown.tucWeek).toBeNull();
    renderReview(shown, leagueId, runId);
    await screen.findByRole("table", { name: "Runs for week 3" });
    expect(screen.queryByRole("heading", { name: "TUC week" })).not.toBeInTheDocument();
  });
});

describe("backtests", () => {
  /** The engine's simulateWeek, faked: the first team wins every game by 8 and gains 5 points from the second. */
  async function simulate(request: SimulateRequest): Promise<SimulateResult> {
    const winners = new Set(request.games.map((game) => game.teams[0]));
    const losers = new Set(request.games.map((game) => game.teams[1]));
    return {
      schemaVersion: "3",
      results: request.games.map((game) => ({ ...game, margin: 8 })),
      teams: request.teams.map((team) => ({
        name: team.name,
        rating: team.rating + (winners.has(team.name) ? 5 : losers.has(team.name) ? -5 : 0),
      })),
    };
  }

  async function pastLeague(): Promise<string> {
    const leagueId = await newLeague({ past: "on" });
    await syncWith(leagueId, tucLeague());
    return leagueId;
  }

  type Started = Array<[string, number[], number]>;

  async function requestBacktest(leagueId: string, fields: Record<string, string> = {}, started: Started = []) {
    return startBacktest(
      { request: form(`http://localhost/leagues/${leagueId}/backtests`, fields), params: { leagueId } },
      deps({ startBacktest: async (id, seeds, weeks) => void started.push([id, seeds, weeks]) }),
    );
  }

  async function reportOf(leagueId: string, backtestId: string) {
    const shown = await backtestPage(
      { request: get(`http://localhost/leagues/${leagueId}/backtests/${backtestId}`), params: { leagueId, backtestId } },
      deps(),
    );
    if (shown instanceof Response) throw new Error("expected the backtest report");
    return shown;
  }

  async function backtestsOf(leagueId: string) {
    const shown = await backtestsPage({ request: get(`http://localhost/leagues/${leagueId}/backtests`), params: { leagueId } }, deps());
    if (shown instanceof Response) throw new Error("expected the backtest page");
    return shown;
  }

  /** Runs one Seed's weeks as Step Functions would, collecting the engine calls. */
  async function runWeeks(backtestId: string, seed = 1, solve = async (problem: SolveProblem) => pairInOrder(problem)) {
    const problems: SolveProblem[] = [];
    const draws: SimulateRequest[] = [];
    const engine = {
      solve: async (problem: SolveProblem) => (problems.push(problem), solve(problem)),
      simulate: async (request: SimulateRequest) => (draws.push(request), simulate(request)),
    };
    for (let step = 0; step < 20 && !(await executeBacktestWeek(databaseUrl, backtestId, seed, engine)).done; step++);
    return { problems, draws };
  }

  it("fits the K-factor and margin model from the past league, and starts a backtest with an editable K-factor and seed count", async () => {
    const leagueId = await pastLeague();
    const page = await backtestsOf(leagueId);
    // Every week-1 home team started 23 below its opponent (expected 0.467), won, and gained 9: K = 9 / 0.533.
    expect(page.fit?.kFactor).toBe(16.9);
    // All 15 week-1 games were won by 3 at the same rating gap: a flat margin of 3 with no spread.
    expect(page.fit?.marginModel).toEqual({ intercept: 3, slope: 0, sd: 0 });

    const started: Started = [];
    const response = await requestBacktest(leagueId, {}, started);
    expect(response).toEqual({ started: started[0]![0] });
    // Five seeds by default, over a 10-week season less its 3 Playoff weeks.
    expect(started[0]!.slice(1)).toEqual([[1, 2, 3, 4, 5], 7]);
    await requestBacktest(leagueId, { kFactor: "24", seeds: "2" }, started);
    expect(started[1]![1]).toEqual([1, 2]);
    const bad = refusal(await requestBacktest(leagueId, { kFactor: "fast" }, started));
    expect(bad.init?.status).toBe(400);
    expect(bad.data).toEqual({ error: "The K-factor must be a positive number." });
    for (const seeds of ["0", "21", "2.5"]) {
      expect(refusal(await requestBacktest(leagueId, { seeds }, started)).data).toEqual({
        error: "The seed count must be a whole number from 1 to 20.",
      });
    }
    expect(started).toHaveLength(2);

    const { backtests } = await backtestsOf(leagueId);
    expect(backtests.map((backtest) => [backtest.kFactor, backtest.status, backtest.seeds.map((seed) => seed.weeks)])).toEqual([
      [24, "running", [0, 0]],
      [16.9, "running", [0, 0, 0, 0, 0]],
    ]);
  });

  it("refuses an active league or one that has not been synced", async () => {
    const active = await newLeague();
    await syncWith(active, tucLeague());
    const started: Started = [];
    const refused = refusal(await requestBacktest(active, {}, started));
    expect(refused.init?.status).toBe(403);
    expect(refused.data).toEqual({ error: "Only a past league can be backtested." });

    const unsynced = await newLeague({ past: "on", tucUrl: eastUrl });
    expect(refusal(await requestBacktest(unsynced, {}, started)).data).toEqual({
      error: "Sync the league before backtesting it.",
    });
    expect(started).toEqual([]);
  });

  it("runs every regular-season week in order on its own simulated history, recording results and ratings", async () => {
    const leagueId = await pastLeague();
    const started: Started = [];
    await requestBacktest(leagueId, { seeds: "1" }, started);
    const backtestId = started[0]![0];

    const { problems, draws } = await runWeeks(backtestId);

    expect(problems.map((problem) => problem.targetWeek)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    // Week 1 starts from week-1 ratings (Team 1: 1500 now, less week 1's 9 points), with no history or constraints.
    expect(problems[0]!.teams.find((team) => team.name === "Team 1")).toEqual({ name: "Team 1", rating: 1491 });
    expect(problems[0]).toMatchObject({ history: [], constraints: [], regularSeasonWeeks: 7, fields: ["LAM A", "LAM B", "LAM C"] });
    // Week 2 is solved on week 1's simulated games and ratings: Team 1 played Team 10 first and won.
    expect(problems[1]!.history).toHaveLength(15);
    expect(problems[1]!.history[0]).toEqual({ week: 1, field: "LAM A", timeslot: "19:00", teams: ["Team 1", "Team 10"] });
    expect(problems[1]!.teams.find((team) => team.name === "Team 1")!.rating).toBe(1496);
    expect(problems[6]!.history).toHaveLength(90);
    expect(draws.map((draw) => [draw.kFactor, draw.seed])).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((week) => [16.9, 1000 + week]),
    );
    expect(draws[0]!.marginModel).toEqual({ intercept: 3, slope: 0, sd: 0 });

    const [backtest] = (await backtestsOf(leagueId)).backtests;
    expect(backtest).toMatchObject({ status: "succeeded", regularSeasonWeeks: 7, seeds: [{ seed: 1, status: "succeeded", weeks: 7, error: null }] });
    // Once done, further steps do nothing.
    expect((await runWeeks(backtestId)).problems).toEqual([]);
  });

  it("fails only the seed whose week has no valid schedule or whose engine fails, keeping the other seeds' results", async () => {
    const leagueId = await pastLeague();
    const started: Started = [];
    await requestBacktest(leagueId, { seeds: "3" }, started);
    await requestBacktest(leagueId, { seeds: "1" }, started);
    const [mixed, broken] = started.map(([id]) => id) as [string, string];

    await runWeeks(mixed, 1);
    const { problems } = await runWeeks(mixed, 2, async (problem) =>
      problem.targetWeek === 2 ? { schemaVersion: "3", rules: ["11pm balance"] } : pairInOrder(problem),
    );
    expect(problems).toHaveLength(2);
    const engineDown = async () => {
      throw new Error("Engine timed out");
    };
    await runWeeks(mixed, 3, engineDown);
    await runWeeks(broken, 1, engineDown);

    const { backtests } = await backtestsOf(leagueId);
    expect(backtests.map((backtest) => backtest.status)).toEqual(["failed", "succeeded"]);
    expect(backtests[1]!.seeds).toEqual([
      { seed: 1, status: "succeeded", weeks: 7, error: null },
      { seed: 2, status: "failed", weeks: 1, error: "Week 2 has no valid schedule. These rules conflict: 11pm balance." },
      { seed: 3, status: "failed", weeks: 0, error: "Engine timed out" },
    ]);
    // The report covers only the seed that finished.
    expect((await reportOf(leagueId, mixed)).seedsCounted).toBe(1);
    expect((await reportOf(leagueId, broken)).seedsCounted).toBe(0);
  });

  it("leaves cancelled games out of the real season's rematches", async () => {
    const leagueId = await newLeague({ past: "on" });
    // Week 2 repeats week 1's pairs, but Team 1 v Team 2's repeat is cancelled.
    await syncWith(leagueId, cancelling(tucLeague(), 55200));
    const started: Started = [];
    await requestBacktest(leagueId, {}, started);

    const shown = await reportOf(leagueId, started[0]![0]);
    expect(shown.rows.find((row) => row.metric === "rematchGames")).toMatchObject({ real: 14 });
  });

  it("still scores a real week whose night was lost entirely", async () => {
    const leagueId = await newLeague({ past: "on" });
    const week2 = Array.from({ length: 15 }, (_, index) => 55200 + index);
    await syncWith(leagueId, cancelling(tucLeague(), ...week2));
    const started: Started = [];
    await requestBacktest(leagueId, {}, started);
    const scoredWeeks: number[] = [];

    await backtestPage(
      { request: get(`http://localhost/leagues/${leagueId}/backtests/${started[0]![0]}`), params: { leagueId, backtestId: started[0]![0] } },
      deps({ score: async (request) => (scoredWeeks.push(request.problem.targetWeek), scored()) }),
    );

    expect(scoredWeeks.sort()).toEqual([1, 2]);
  });

  it("draws the same simulated results when re-run with the same seeds and inputs, and different ones per seed", async () => {
    const leagueId = await pastLeague();
    const started: Started = [];
    await requestBacktest(leagueId, { seeds: "2" }, started);
    await requestBacktest(leagueId, { seeds: "2" }, started);
    const [first, second] = started.map(([id]) => id) as [string, string];

    const draws = async (backtestId: string, seed: number) => (await runWeeks(backtestId, seed)).draws;
    const firstSeed1 = await draws(first, 1);
    const firstSeed2 = await draws(first, 2);
    expect(await draws(second, 1)).toEqual(firstSeed1);
    expect(await draws(second, 2)).toEqual(firstSeed2);
    expect(firstSeed1.map((draw) => draw.seed)).toEqual([1001, 1002, 1003, 1004, 1005, 1006, 1007]);
    expect(firstSeed2.map((draw) => draw.seed)).toEqual([2001, 2002, 2003, 2004, 2005, 2006, 2007]);
    const fairnessOfSeed = async (backtestId: string, seed: string) =>
      (await fairnessOf(leagueId, backtestId, seed)).teams;
    expect(await fairnessOfSeed(second, "2")).toEqual(await fairnessOfSeed(first, "2"));
  });

  it("reports each metric's mean and spread across seeds next to the real season, and each seed's progress", async () => {
    const leagueId = await pastLeague();
    const started: Started = [];
    await requestBacktest(leagueId, { seeds: "3" }, started);
    const backtestId = started[0]![0];
    await runWeeks(backtestId, 1, async (problem) => pairInOrder(problem, 80));
    await runWeeks(backtestId, 2, async (problem) => pairInOrder(problem, 60));

    const shown = await reportOf(leagueId, backtestId);
    expect(shown.backtest.status).toBe("running");
    expect(shown.seedsCounted).toBe(2);
    const row = (metric: string) => shown.rows.find((candidate) => candidate.metric === metric)!;
    // Seed 1's weeks all score 80 and seed 2's 60; TUC's weeks 1 and 2 are scored 64.5 by the fake engine.
    expect(row("scheduleScore")).toMatchObject({ seeds: { mean: 70, min: 60, max: 80 }, real: 64.5 });
    expect(row("scheduleScore").seeds!.sd).toBeCloseTo(14.142, 3);
    expect(row("fieldBalance")).toMatchObject({ seeds: { mean: 70 }, real: 60 });
    expect(row("weeklyScore")).toMatchObject({ seeds: { mean: 70, min: 60, max: 80 }, real: 64.5 });
    // Every simulated game is won by 8, over the blowout threshold of 7; TUC's week-1 games were won by 3.
    expect(row("blowoutRate")).toMatchObject({ seeds: { mean: 1, sd: 0 }, real: 0 });
    // The same 15 pairs every week: 6 weeks of rematches in the backtest, and TUC's week 2 repeats week 1.
    expect(row("rematchGames")).toMatchObject({ seeds: { mean: 90 }, real: 15 });
    // The last 6 teams play every 11pm game.
    expect(row("elevenPmSpread")).toMatchObject({ seeds: { mean: 7 }, real: 2 });
    // The 25th percentile of the 14 weekly scores: seven 60s, then seven 80s.
    expect(shown.suggestedThreshold).toBe(60);

    const Stub = createRoutesStub([{ path: "/leagues/:leagueId/backtests/:backtestId", Component: BacktestPage, loader: () => shown }]);
    render(<Stub initialEntries={[`/leagues/${leagueId}/backtests/${backtestId}`]} />);
    const report = await screen.findByRole("table", { name: `Backtest ${backtestId} compared with the real season` });
    expect(within(report).getByRole("row", { name: /Blowout rate/ })).toHaveTextContent("100.0%± 0.0% (100.0%–100.0%)0.0%");
    expect(screen.getByText(/Suggested score threshold: 60\.0/)).toBeInTheDocument();
    const seeds = screen.getByRole("table", { name: `Seeds of backtest ${backtestId}` });
    expect(within(seeds).getByRole("row", { name: /Seed 3/ })).toHaveTextContent("Running (0 of 7)");
    expect(within(seeds).getByRole("link", { name: "Seed 2 week 7" })).toHaveAttribute(
      "href",
      `/leagues/${leagueId}/backtests/${backtestId}/seeds/2/weeks/7`,
    );
    expect(within(seeds).getByRole("link", { name: "Seed 1 fairness" })).toHaveAttribute(
      "href",
      `/leagues/${leagueId}/backtests/${backtestId}/seeds/1/fairness`,
    );
  });

  it("never feeds a live problem or the live views", async () => {
    // Bypasses the past-league check, so a live run could pick backtest data up if it were looking.
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    const backtestId = (await createBacktest(databaseUrl, (await findLeague(databaseUrl, leagueId))!))!;
    await runWeeks(backtestId);

    const runId = await startedRun(leagueId);
    const { run, weekRuns, tucWeek } = await runOf(leagueId, runId);
    // Only TUC's weeks 1 and 2 are history, and ratings are TUC's, not simulated.
    expect(run.problem.history).toHaveLength(30);
    expect(run.problem.history[0]!.teams).toEqual(["Team 1", "Team 2"]);
    expect(run.problem.teams.find((team) => team.name === "Team 1")).toEqual({ name: "Team 1", rating: 1500 });
    expect(weekRuns.map((other) => other.id)).toEqual([runId]);
    expect(tucWeek).toBeNull();

    const live = await fairnessOf(leagueId);
    expect(live.teams.find((team) => team.name === "Team 1")).toMatchObject({
      rating: 1500,
      scoredGames: 1,
      historySource: "rating points",
      rematches: [{ opponent: "Team 2", games: 2 }],
    });
  });

  async function fairnessOf(leagueId: string, backtestId?: string, seed?: string) {
    const shown = await fairnessLoader(
      { request: get(`http://localhost/leagues/${leagueId}/fairness`), params: { leagueId, backtestId, seed } },
      deps(),
    );
    if (shown instanceof Response) throw new Error("expected the fairness page");
    return shown;
  }

  it("shows a seed's backtest weeks in the Review and Fairness views", async () => {
    const leagueId = await pastLeague();
    const started: Started = [];
    await requestBacktest(leagueId, {}, started);
    const backtestId = started[0]![0];
    await runWeeks(backtestId);

    const params = { leagueId, backtestId, seed: "1", week: "2" };
    const week = await review({ request: get(`http://localhost/leagues/${leagueId}/backtests/${backtestId}/seeds/1/weeks/2`), params }, deps());
    if (week instanceof Response) throw new Error("expected the review page");
    expect(week.run).toMatchObject({ targetWeek: 2, status: "succeeded" });
    expect(week.tucWeek).toBeNull();
    const Review = createRoutesStub([{ path: "/leagues/:leagueId/backtests/:backtestId/seeds/:seed/weeks/:week", Component: ReviewPage, loader: () => week }]);
    render(<Review initialEntries={[`/leagues/${leagueId}/backtests/${backtestId}/seeds/1/weeks/2`]} />);
    expect(await screen.findByRole("cell", { name: "Team 1 vs Team 10" })).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: `Backtest ${backtestId}, seed 1` })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Swap games" })).not.toBeInTheDocument();
    cleanup();

    await expect(
      review({ request: get("http://localhost/"), params: { ...params, week: "8" } }, deps()),
    ).rejects.toMatchObject({ init: { status: 404 } });
    // Seed 2 has run no weeks.
    await expect(
      review({ request: get("http://localhost/"), params: { ...params, seed: "2" } }, deps()),
    ).rejects.toMatchObject({ init: { status: 404 } });

    const shown = await fairnessOf(leagueId, backtestId, "1");
    // Team 1 met Team 10 in all 7 simulated weeks, won each by 8 (a blowout) and gained 5 a week.
    expect(shown.teams.find((team) => team.name === "Team 1")).toMatchObject({
      rating: 1526,
      timeslots: { "19:00": 7 },
      rematches: [{ opponent: "Team 10", games: 7 }],
      blowouts: 7,
      scoredGames: 7,
      historySource: "simulated",
    });
    expect(shown.teams.find((team) => team.name === "Team 1")!.history.slice(0, 3)).toEqual([
      { week: 0, rating: 1491 },
      { week: 1, rating: 1496 },
      { week: 2, rating: 1501 },
    ]);
    const Fairness = createRoutesStub([{ path: "/leagues/:leagueId/backtests/:backtestId/seeds/:seed/fairness", Component: FairnessPage, loader: () => shown }]);
    render(<Fairness initialEntries={[`/leagues/${leagueId}/backtests/${backtestId}/seeds/1/fairness`]} />);
    expect(await screen.findByRole("heading", { name: `Fairness · Backtest ${backtestId}, seed 1` })).toBeInTheDocument();
  });

  it("lists each backtest with its progress across seeds on a past league's Backtest page", async () => {
    const leagueId = await pastLeague();
    const started: Started = [];
    await requestBacktest(leagueId, { seeds: "2" }, started);
    await runWeeks(started[0]![0]);
    const shown = await backtestsOf(leagueId);
    const Stub = createRoutesStub([{ path: "/leagues/:leagueId/backtests", Component: BacktestsPage, loader: () => shown }]);
    render(<Stub initialEntries={[`/leagues/${leagueId}/backtests`]} />);
    expect(await screen.findByRole("link", { name: `Backtest ${started[0]![0]}` })).toHaveAttribute(
      "href",
      `/leagues/${leagueId}/backtests/${started[0]![0]}`,
    );
    expect(screen.getByRole("row", { name: new RegExp(`Backtest ${started[0]![0]}`) })).toHaveTextContent("7 of 14");
    expect(screen.getByRole("textbox", { name: "K-factor" })).toHaveValue("16.9");
    expect(screen.getByRole("textbox", { name: "Seeds" })).toHaveValue("5");
  });
});

describe("the score threshold", () => {
  /** A finished one-seed backtest of the league whose every week scores the given value. */
  async function backtestScoring(leagueId: string, value: number): Promise<string> {
    const backtestId = (await createBacktest(databaseUrl, (await findLeague(databaseUrl, leagueId))!, undefined, 1))!;
    const engine = {
      solve: async (problem: SolveProblem) => pairInOrder(problem, value),
      simulate: async (request: SimulateRequest): Promise<SimulateResult> => ({
        schemaVersion: "3",
        results: request.games.map((game) => ({ ...game, margin: 3 })),
        teams: request.teams,
      }),
    };
    for (let step = 0; step < 20 && !(await executeBacktestWeek(databaseUrl, backtestId, 1, engine)).done; step++);
    return backtestId;
  }

  /** The league played a day later in the week. */
  function nextNight(league: SyncedLeague): SyncedLeague {
    return { ...league, games: league.games.map((game) => ({ ...game, date: game.date.replace(/-(\d\d)$/, (_, day) => `-${Number(day) + 1}`) })) };
  }

  /** The league at another venue. */
  function elsewhere(league: SyncedLeague): SyncedLeague {
    const rename = (name: string) => name.replace("LAM", "Hangar");
    return {
      ...league,
      fields: league.fields.map((field) => ({ ...field, name: rename(field.name) })),
      games: league.games.map((game) => ({ ...game, field: rename(game.field) })),
    };
  }

  it("suggests it from the latest backtest of a past league at the same night and venue, and stores it only when accepted or edited", async () => {
    const leagueId = await newLeague();
    await syncWith(leagueId, tucLeague());
    expect((await dashboardOf(leagueId)).suggestedThreshold).toBeNull();

    const sameSlot = await newLeague({ past: "on", tucUrl: eastUrl });
    await syncWith(sameSlot, eastLeague());
    await backtestScoring(sameSlot, 60);
    const latest = await backtestScoring(sameSlot, 70);
    const tuesday = await newLeague({ past: "on", tucUrl: "https://www.tuc.org/zuluru/leagues/view?league=934" });
    await syncWith(tuesday, nextNight(tucLeague()));
    await backtestScoring(tuesday, 90);
    const hangar = await newLeague({ past: "on", tucUrl: "https://www.tuc.org/zuluru/leagues/view?league=935" });
    await syncWith(hangar, elsewhere(tucLeague()));
    await backtestScoring(hangar, 95);

    const shown = await dashboardOf(leagueId);
    expect(shown.league.scoreThreshold).toBeNull();
    expect(shown.suggestedThreshold).toEqual({ value: 70, backtestId: latest, leagueId: sameSlot, leagueName: "2026 Fall Indoor Tuesday East" });
    renderDashboard(shown, leagueId);
    expect(await screen.findByText(/Suggested: 70\.0/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: `Backtest ${latest}` })).toHaveAttribute("href", `/leagues/${sameSlot}/backtests/${latest}`);
    expect(screen.getByRole("button", { name: "Accept 70.0" })).toBeInTheDocument();
    cleanup();

    await editLeague(leagueId, "saveThreshold", { scoreThreshold: "70" });
    expect((await dashboardOf(leagueId)).league.scoreThreshold).toBe(70);
    // A newer backtest changes the suggestion but never the stored threshold.
    await backtestScoring(sameSlot, 50);
    expect(await dashboardOf(leagueId)).toMatchObject({ league: { scoreThreshold: 70 }, suggestedThreshold: { value: 50 } });
    // A backtest still running suggests nothing yet.
    await createBacktest(databaseUrl, (await findLeague(databaseUrl, sameSlot))!);
    expect((await dashboardOf(leagueId)).suggestedThreshold).toMatchObject({ value: 50 });

    await editLeague(leagueId, "saveThreshold", { scoreThreshold: "72.5" });
    expect((await dashboardOf(leagueId)).league.scoreThreshold).toBe(72.5);
    expect(refusal(await editLeague(leagueId, "saveThreshold", { scoreThreshold: "high" })).data).toEqual({
      error: "The score threshold must be a number from 0 to 100, or blank for none.",
    });
    await editLeague(leagueId, "saveThreshold", { scoreThreshold: "" });
    expect((await dashboardOf(leagueId)).league.scoreThreshold).toBeNull();
  });
});
