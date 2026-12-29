import type { SyncedGame, SyncedLeague } from "@z3itwerk/scraper";
import { readFileSync } from "node:fs";
import { LoginRequired, sync } from "@z3itwerk/scraper";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepareDatabase } from "../app/db.server";
import { addLeague, findLeague, markPast } from "../app/leagues.server";
import type { SolveProblem, SolveResult } from "@z3itwerk/schema";
import { type Email, checkLeagues, notifyBatches, pipelineStatus, rerunPipeline } from "../app/pipeline.server";
import { poolFor } from "../app/pool.server";
import { createRun, executeRun, findRun, latestSnapshot, selectSchedule } from "../app/runs.server";
import { beginSync, runSync } from "../app/sync.server";

const databaseUrl = "postgres://postgres:password@127.0.0.1:5432/z3itwerk";
const leagueUrl = "https://www.tuc.org/zuluru/leagues/view?league=932";
const appUrl = "https://scheduler.example";
const dates = ["2026-11-23", "2026-11-30", "2026-12-07"];

/** A 30-team league with `weeks` Weeks in TUC, of which the first `scored` have every score entered. */
function tucLeague(scored: number, edit: (game: SyncedGame) => SyncedGame = (game) => game, weeks = 3): SyncedLeague {
  const timeslots = ["19:00", "20:00", "21:00", "22:00", "23:00"];
  return {
    name: "2026 Fall Indoor Monday West",
    teams: Array.from({ length: 30 }, (_, index) => ({ tucId: 10700 + index, name: `Team ${index + 1}`, rating: 1500 })),
    fields: [{ tucId: 235, name: "LAM A" }],
    games: Array.from({ length: weeks }, (_, index) => index + 1).flatMap((week) =>
      Array.from({ length: 15 }, (_, index) =>
        edit({
          tucId: 55000 + week * 100 + index,
          week,
          date: dates[week - 1]!,
          timeslot: timeslots[Math.floor(index / 3)]!,
          field: "LAM A",
          homeTeamId: 10700 + index * 2,
          awayTeamId: 10701 + index * 2,
          label: null,
          result: week <= scored ? { homeScore: 15, awayScore: 12, isDefault: false, homeRatingPoints: 9 } : null,
          cancelled: false,
        }),
      ),
    ),
  };
}

const cancel = (game: SyncedGame): SyncedGame => ({ ...game, result: null, cancelled: true });

let leagueId = "";

async function manualSync(league: SyncedLeague) {
  const syncId = (await beginSync(databaseUrl, leagueId))!;
  await runSync(databaseUrl, syncId, async () => league);
}
let emails: Email[] = [];
let fetched = 0;
let started: string[] = [];

/** Runs one scheduled check at a Toronto time, with TUC answering `league` (or throwing it). */
async function check(at: string, league: SyncedLeague | Error, only?: string) {
  await checkLeagues(
    {
      databaseUrl,
      appUrl,
      now: new Date(at),
      sendEmail: async (email) => void emails.push(email),
      startRun: async (runId) => void started.push(runId),
      fetchLeague: async () => {
        fetched += 1;
        if (league instanceof Error) throw league;
        return league;
      },
    },
    only,
  );
}

beforeAll(async () => {
  await prepareDatabase(databaseUrl);
});

beforeEach(async () => {
  await poolFor(databaseUrl).query("TRUNCATE leagues CASCADE");
  // Each test's syncs cross id 99 to 100, so a newest-sync lookup that sorts ids as text fails here.
  await poolFor(databaseUrl).query("SELECT setval('syncs_id_seq', 98)");
  emails = [];
  fetched = 0;
  started = [];
  leagueId = (await addLeague(databaseUrl, {
    tucUrl: leagueUrl,
    teamCount: 30,
    fieldCount: 3,
    timeslots: ["19:00", "20:00", "21:00", "22:00", "23:00"],
    seasonLength: 10,
    blowoutThreshold: 7,
    ratingWindow: 150,
    past: false,
  }))!;
  // The scheduler's first, manual Sync: before week 1 is played.
  await manualSync(tucLeague(0));
});

describe("watching for a finalized week", () => {
  it("does not check before the morning after game night", async () => {
    await check("2026-11-23T23:30:00-05:00", tucLeague(1));

    expect(fetched).toBe(0);
    expect(await pipelineStatus(databaseUrl, leagueId)).toBeNull();
  });

  it("syncs the morning after game night and finalizes the week once every game is scored", async () => {
    await check("2026-11-24T06:00:00-05:00", tucLeague(1));

    expect(fetched).toBe(1);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 1, status: "finalized", reason: null });
    expect(emails).toEqual([]);
  });

  it("finalizes a week whose unscored games are cancelled, even when the whole night is", async () => {
    await check("2026-11-24T06:00:00-05:00", tucLeague(1, (game) => (game.tucId === 55103 ? cancel(game) : game)));
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 1, status: "finalized" });

    const lostNight = tucLeague(1, (game) => (game.tucId === 55103 || game.week === 2 ? cancel(game) : game));
    await check("2026-12-01T06:00:00-05:00", lostNight);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 2, status: "finalized" });
    expect(emails).toEqual([]);
  });

  it("keeps checking while scores are missing, without an email inside 48 hours", async () => {
    await check("2026-11-24T06:00:00-05:00", tucLeague(0));
    await check("2026-11-25T21:00:00-05:00", tucLeague(0));

    expect(fetched).toBe(2);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 1, status: "watching" });
    expect(emails).toEqual([]);
  });

  it("stops checking once the week is finalized, and resumes after the next game night", async () => {
    await check("2026-11-24T06:00:00-05:00", tucLeague(1));
    await check("2026-11-24T09:00:00-05:00", tucLeague(1));
    await check("2026-11-30T21:00:00-05:00", tucLeague(1));
    expect(fetched).toBe(1);

    await check("2026-12-01T06:00:00-05:00", tucLeague(2));

    expect(fetched).toBe(2);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 2, status: "finalized" });
  });

  it("finds a week entered in TUC after the last sync, once its expected game night has passed", async () => {
    await manualSync(tucLeague(0, undefined, 1));
    await check("2026-11-24T06:00:00-05:00", tucLeague(1, undefined, 1));
    await check("2026-11-30T21:00:00-05:00", tucLeague(1, undefined, 2));
    expect(fetched).toBe(1);

    await check("2026-12-01T06:00:00-05:00", tucLeague(2, undefined, 2));

    expect(fetched).toBe(2);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 2, status: "finalized" });
  });

  it("keeps syncing, but watches nothing new, while TUC has no next week", async () => {
    await manualSync(tucLeague(0, undefined, 1));
    await check("2026-11-24T06:00:00-05:00", tucLeague(1, undefined, 1));

    await check("2026-12-01T06:00:00-05:00", tucLeague(1, undefined, 1));
    await check("2026-12-01T09:00:00-05:00", tucLeague(1, undefined, 1));

    expect(fetched).toBe(3);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 1, status: "finalized" });
    expect(emails).toEqual([]);
  });

  it("skips past leagues", async () => {
    await markPast(databaseUrl, leagueId);

    await check("2026-11-24T06:00:00-05:00", tucLeague(1));

    expect(fetched).toBe(0);
  });
});

describe("issues", () => {
  it("sends one reminder for games still not entered 48 hours after game night, and stops", async () => {
    const missing = tucLeague(1, (game) => (game.tucId === 55103 ? { ...game, result: null } : game));
    await check("2026-11-24T06:00:00-05:00", missing);

    await check("2026-11-26T00:30:00-05:00", missing);
    await check("2026-11-26T03:30:00-05:00", missing);

    expect(fetched).toBe(2);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.subject).toBe("2026 Fall Indoor Monday West: week 1 stopped");
    expect(emails[0]!.text).toContain("1 game in week 1 is still not entered, 48 hours after game night");
    expect(emails[0]!.text).toContain(`${appUrl}/leagues/${leagueId}`);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 1, status: "stopped" });
  });

  it("sends one email naming a score changed in an earlier week, and stops", async () => {
    await check("2026-11-24T06:00:00-05:00", tucLeague(1));
    const corrected = tucLeague(2, (game) =>
      game.tucId === 55104 && game.result ? { ...game, result: { ...game.result, homeScore: 11 } } : game,
    );

    await check("2026-12-01T06:00:00-05:00", corrected);
    await check("2026-12-01T09:00:00-05:00", corrected);

    expect(emails).toHaveLength(1);
    expect(emails[0]!.text).toContain("A score changed in an earlier week: Team 9 v Team 10 in week 1");
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 2, status: "stopped" });
  });

  it("treats a game in an earlier week changing to or from cancelled as a correction", async () => {
    await check("2026-11-24T06:00:00-05:00", tucLeague(1, (game) => (game.tucId === 55104 ? cancel(game) : game)));
    await check("2026-12-01T06:00:00-05:00", tucLeague(2));

    expect(emails).toHaveLength(1);
    expect(emails[0]!.text).toContain("A score changed in an earlier week: Team 9 v Team 10 in week 1");

    expect(await rerunPipeline(databaseUrl, leagueId)).toBe(true);
    await check("2026-12-01T09:00:00-05:00", tucLeague(2, (game) => (game.tucId === 55105 ? cancel(game) : game)));

    expect(emails).toHaveLength(2);
    expect(emails[1]!.text).toContain("A score changed in an earlier week: Team 11 v Team 12 in week 1");
  });

  it("still sees a corrected score that a manual sync captured between checks", async () => {
    await check("2026-11-24T06:00:00-05:00", tucLeague(1));
    const corrected = tucLeague(1, (game) =>
      game.tucId === 55104 && game.result ? { ...game, result: { ...game.result, homeScore: 11 } } : game,
    );
    await manualSync(corrected);

    await check("2026-12-01T06:00:00-05:00", corrected);

    expect(emails).toHaveLength(1);
    expect(emails[0]!.text).toContain("Team 9 v Team 10 in week 1");
  });

  it("sends one email when TUC's data doesn't match the league, and stops", async () => {
    const short = tucLeague(1);
    short.games = short.games.filter((game) => game.tucId !== 55114);

    await check("2026-11-24T06:00:00-05:00", short);
    await check("2026-11-24T09:00:00-05:00", short);

    expect(emails).toHaveLength(1);
    expect(emails[0]!.text).toContain("TUC's data doesn't match what is expected: week 1 has 14 games, not 15");
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ status: "stopped" });
  });
});

describe("failures", () => {
  it("sends one email naming the league and step when the sync fails, however often it is checked", async () => {
    const failure = new Error("TUC's league page has no league name; its layout may have changed");

    await check("2026-11-24T06:00:00-05:00", failure);
    await check("2026-11-24T09:00:00-05:00", failure);

    expect(fetched).toBe(1);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.subject).toBe("2026 Fall Indoor Monday West: week 1 stopped");
    expect(emails[0]!.text).toContain("The sync failed: TUC's league page has no league name");
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ status: "stopped" });
  });

  it("treats a rejected TUC login as a failed sync", async () => {
    await check("2026-11-24T06:00:00-05:00", new LoginRequired());

    expect(emails).toHaveLength(1);
    expect(emails[0]!.text).toContain("The sync failed: TUC rejected the login");
  });
});

describe("sending email", () => {
  it("keeps watching when the email can't be sent, and emails at the next check", async () => {
    const failure = new Error("TUC answered 503");
    await checkLeagues({
      databaseUrl,
      appUrl,
      now: new Date("2026-11-24T06:00:00-05:00"),
      fetchLeague: async () => {
        throw failure;
      },
      sendEmail: async () => {
        throw new Error("SES is unavailable");
      },
      startRun: async () => undefined,
    });
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 1, status: "watching" });

    await check("2026-11-24T09:00:00-05:00", failure);

    expect(emails).toHaveLength(1);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ status: "stopped" });
  });
});

describe("re-running a stopped pipeline", () => {
  it("checks the week again, sending a new email only if it stops again", async () => {
    await check("2026-11-24T06:00:00-05:00", new Error("TUC answered 503"));

    expect(await rerunPipeline(databaseUrl, leagueId)).toBe(true);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 1, status: "watching", reason: null });
    await check("2026-11-24T07:00:00-05:00", tucLeague(1), leagueId);

    expect(fetched).toBe(2);
    expect(emails).toHaveLength(1);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 1, status: "finalized" });
  });

  it("refuses a pipeline that isn't stopped", async () => {
    await check("2026-11-24T06:00:00-05:00", tucLeague(1));

    expect(await rerunPipeline(databaseUrl, leagueId)).toBe(false);
  });
});

describe("run batches", () => {
  it("launches one batch for the next week once a week is finalized: the defaults, a tighter and a wider window, and other seeds", async () => {
    await manualSync(tucLeague(0, undefined, 1));
    await check("2026-11-24T06:00:00-05:00", tucLeague(1, undefined, 1));
    await check("2026-11-24T09:00:00-05:00", tucLeague(1, undefined, 1));

    const runs = await Promise.all(started.map((runId) => findRun(databaseUrl, leagueId, runId)));
    expect(runs.map((run) => [run!.status, run!.targetWeek, run!.problem.ratingWindow, run!.problem.settings.seed])).toEqual([
      ["running", 2, 150, 1],
      ["running", 2, 120, 1],
      ["running", 2, 180, 1],
      ["running", 2, 150, 2],
      ["running", 2, 150, 3],
    ]);
    expect(runs[0]!.problem.history).toHaveLength(15);
  });

  it("launches none when the target week already exists in TUC", async () => {
    await check("2026-11-24T06:00:00-05:00", tucLeague(1));

    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 1, status: "finalized" });
    expect(started).toEqual([]);
  });
});

/** A schedule pairing teams in order across the slots, with the given Schedule score. */
function scheduled(problem: SolveProblem, score: number): SolveResult {
  const slots = problem.timeslots.flatMap((timeslot) => problem.fields.map((field) => ({ field, timeslot })));
  const games = slots.map((slot, index) => ({
    ...slot,
    teams: [problem.teams[2 * index]!.name, problem.teams[2 * index + 1]!.name] as [string, string],
  }));
  return {
    schemaVersion: "3",
    games: games as [(typeof games)[number], ...typeof games],
    objective: {
      value: 0,
      terms: { lateBalance: 0, timeslotBalance: 0, ratingDifference: 0, rematches: 0, consecutiveLateOrEarly: 0, fieldBalance: 0, manualConstraints: 0 },
    },
    score: { value: score, subScores: { lateBalance: 100, timeslotBalance: 100, ratingCloseness: 100, rematches: 100, fieldBalance: 100 } },
    diagnostics: { ratingGaps: { mean: 0, max: 0, min: 0 }, timeslotCounts: [], rematches: 0, expectedBlowouts: 0, explanation: [] },
  };
}

/** Finalizes week 1 with week 2 not yet in TUC, which launches week 2's batch. */
async function launchBatch() {
  await manualSync(tucLeague(0, undefined, 1));
  await check("2026-11-24T06:00:00-05:00", tucLeague(1, undefined, 1));
  expect(started).toHaveLength(5);
}

/** Finishes the batch's runs in order: a number is a schedule with that score, a list an infeasibility report's rules. */
async function finish(outcomes: Array<number | string[] | Error>) {
  for (const [index, outcome] of outcomes.entries()) {
    await executeRun(databaseUrl, started[index]!, async (problem) => {
      if (outcome instanceof Error) throw outcome;
      return typeof outcome === "number" ? scheduled(problem, outcome) : { schemaVersion: "3", rules: outcome as [string, ...string[]] };
    });
  }
}

async function notify() {
  await notifyBatches({
    databaseUrl,
    appUrl,
    sendEmail: async (email) => void emails.push(email),
    startRun: async () => undefined,
    fetchLeague: async () => {
      throw new Error("not expected");
    },
  });
}

describe("the batch email", () => {
  it("waits for every run, then emails the best score, the spread and a link to review it, once", async () => {
    await launchBatch();
    await finish([70, 82.5, 64, ["11pm balance", "Rating window of 120"]]);
    await notify();
    expect(emails).toEqual([]);

    await finish([70, 82.5, 64, ["11pm balance", "Rating window of 120"], 75]);
    await notify();
    await notify();

    expect(emails).toHaveLength(1);
    expect(emails[0]!.subject).toBe("2026 Fall Indoor Monday West: week 2 schedules ready");
    expect(emails[0]!.text).toBe(
      `The best schedule score is 82.5, from run ${started[1]}:\n${appUrl}/leagues/${leagueId}/runs/${started[1]}\n\n` +
        "Across the batch, scores range from 64 to 82.5 (4 schedules). 1 run found no schedule.\n",
    );
  });

  it("flags a best score below the league's threshold", async () => {
    await poolFor(databaseUrl).query("UPDATE leagues SET score_threshold = 85 WHERE id = $1", [leagueId]);
    await launchBatch();
    await finish([70, 80, 64, 75, 75]);
    await notify();

    expect(emails[0]!.text).toContain("The best score is below the league's threshold of 85.");
  });

  it("sends the infeasibility reports when no run found a schedule", async () => {
    await launchBatch();
    await finish([["11pm balance"], ["11pm balance", "Rating window of 120"], ["11pm balance"], ["11pm balance"], new Error("Engine timed out")]);
    await notify();

    expect(emails).toHaveLength(1);
    expect(emails[0]!.subject).toBe("2026 Fall Indoor Monday West: week 2 has no schedule");
    expect(emails[0]!.text).toContain("No run in the batch found a valid schedule.");
    expect(emails[0]!.text).toContain(`Run ${started[1]}: these rules conflict: 11pm balance; Rating window of 120\n`);
    expect(emails[0]!.text).toContain(`Run ${started[4]}: failed: Engine timed out\n`);
    expect(emails[0]!.text).toContain(`${appUrl}/leagues/${leagueId}/runs/${started[0]}`);
  });

  it("retries an email that could not be sent at the next scheduled check", async () => {
    await launchBatch();
    await finish([70, 80, 64, 75, 75]);
    await notifyBatches({
      databaseUrl,
      appUrl,
      sendEmail: async () => {
        throw new Error("SES is unavailable");
      },
      startRun: async () => undefined,
      fetchLeague: async () => tucLeague(1, undefined, 1),
    });

    await check("2026-11-24T09:00:00-05:00", tucLeague(1, undefined, 1));

    expect(emails.map((email) => email.subject)).toEqual(["2026 Fall Indoor Monday West: week 2 schedules ready"]);
  });
});

describe("a selected schedule", () => {
  it("stops the email of its week's batch", async () => {
    await launchBatch();
    await finish([70]);
    expect(await selectSchedule(databaseUrl, leagueId, started[0]!)).toBe(true);

    await finish([70, 80, 64, 75, 75]);
    await notify();

    expect(emails).toEqual([]);
  });

  it("selected before its week's batch launches, launches none", async () => {
    await manualSync(tucLeague(0, undefined, 1));
    const league = (await findLeague(databaseUrl, leagueId))!;
    const snapshot = (await latestSnapshot(databaseUrl, leagueId))!;
    const runId = await createRun(databaseUrl, league, snapshot.id, {
      targetWeek: 2,
      ratingWindow: 150,
      timeLimitSeconds: 60,
      singleThread: false,
      weights: league.weights,
    });
    await executeRun(databaseUrl, runId, async (problem) => scheduled(problem, 90));
    await selectSchedule(databaseUrl, leagueId, runId);

    await check("2026-11-24T06:00:00-05:00", tucLeague(1, undefined, 1));

    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 1, status: "finalized" });
    expect(started).toEqual([]);
  });
});

// Relative to apps/web, where the tests run: jsdom gives import.meta.url no file path.
const page = (name: string) => readFileSync(`../../services/scraper/test/fixtures/zuluru/${name}`, "utf8");

/**
 * League 863 as the scraper reads the playoff spike's saved Zuluru pages: 11 Weeks, of which 9 to 11 are Playoff weeks
 * with populated brackets.
 */
async function playoffFixture(): Promise<SyncedLeague> {
  const tuc = "https://www.tuc.org/zuluru";
  const pages: Record<string, string> = {
    [`${tuc}/leagues/view?league=863`]: page("playoffs/populated/league-view.html"),
    [`${tuc}/leagues/schedule?league=863`]: page("playoffs/populated/league-schedule.html"),
  };
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://www.tuc.org/user/login") {
      return init?.method === "POST"
        ? new Response(null, { status: 302, headers: { "set-cookie": "SSESSabc=token; path=/" } })
        : new Response(page("login/failed.html"));
    }
    // Only one game page is saved, so every game shares it.
    return new Response(url.includes("games/view") ? page("playoffs/populated/game-playoff.html") : pages[url]);
  };
  return sync(`${tuc}/leagues/view?league=863`, { username: "scheduler", password: "secret" }, fetch as typeof globalThis.fetch);
}

/** A Playoff run's schedule: TUC's playoff week with the given score change and Swaps, by game index. */
function playoffSchedule(problem: SolveProblem, scoreChange: number, swaps: Array<[number, number]> = []): SolveResult {
  const games = problem.fixedMatchups!.map(({ field, timeslot, teams }) => ({ field, timeslot, teams }));
  return {
    ...scheduled(problem, 80),
    games: games as [(typeof games)[number], ...typeof games],
    swaps: swaps.map(([a, b]) => ({ games: [games[a]!, games[b]!] })),
    scoreChange,
  };
}

describe("playoff weeks", () => {
  let fixture: SyncedLeague;
  /** TUC as it looks with every week up to `week` entered, and that week's bracket populated but unplayed. */
  const upTo = (week: number): SyncedLeague => ({
    ...fixture,
    games: fixture.games
      .filter((game) => game.week <= week)
      .map((game) => (game.week === week && week > 8 ? { ...game, result: null, cancelled: false } : game)),
  });

  beforeEach(async () => {
    fixture ??= await playoffFixture();
    leagueId = (await addLeague(databaseUrl, {
      tucUrl: "https://www.tuc.org/zuluru/leagues/view?league=863",
      teamCount: 30,
      fieldCount: 3,
      timeslots: ["19:00", "20:00", "21:00", "22:00", "23:00"],
      seasonLength: 11,
      blowoutThreshold: 7,
      ratingWindow: 150,
      past: false,
    }))!;
    // Before week 8 is played, with its unpopulated brackets showing no games yet.
    await manualSync(upTo(8));
  });

  it("after the last regular-season week, syncs every 3 hours waiting for the bracket, launching no batch", async () => {
    await check("2026-01-06T06:00:00-05:00", upTo(8));
    await check("2026-01-06T09:00:00-05:00", upTo(8));
    // Partly populated: the scraper skips the games whose teams TUC doesn't know yet.
    const partial = upTo(9);
    partial.games = partial.games.filter((game) => game.week < 9 || game.label?.startsWith("A"));
    await check("2026-01-06T12:00:00-05:00", partial);

    expect(fetched).toBe(3);
    expect(started).toEqual([]);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 9, status: "bracket", reason: null });
  });

  it("stops waiting with one email when a sync fails, and waits again once re-run", async () => {
    await check("2026-01-06T06:00:00-05:00", upTo(8));
    await check("2026-01-06T09:00:00-05:00", new Error("TUC answered 503"));
    await check("2026-01-06T12:00:00-05:00", upTo(9));

    expect(fetched).toBe(2);
    expect(started).toEqual([]);
    expect(emails.map((email) => email.subject)).toEqual([`${fixture.name}: week 9 stopped`]);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 9, status: "stopped" });

    expect(await rerunPipeline(databaseUrl, leagueId)).toBe(true);
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 9, status: "bracket", reason: null });
    await check("2026-01-06T15:00:00-05:00", upTo(9));

    expect(started).toHaveLength(1);
  });

  it("makes exactly one playoff run once the bracket is populated, keeping TUC's matchups, then stops syncing", async () => {
    await check("2026-01-06T06:00:00-05:00", upTo(8));
    await check("2026-01-06T09:00:00-05:00", upTo(9));
    await check("2026-01-06T12:00:00-05:00", upTo(9));

    expect(fetched).toBe(2);
    expect(started).toHaveLength(1);
    const run = (await findRun(databaseUrl, leagueId, started[0]!))!;
    expect(run.targetWeek).toBe(9);
    expect(run.problem.fixedMatchups).toHaveLength(15);
    expect(run.problem.fixedMatchups![0]).toMatchObject({ teams: [expect.any(String), expect.any(String)] });
    expect(await pipelineStatus(databaseUrl, leagueId)).toMatchObject({ week: 8, status: "finalized" });
  });

  it("makes the playoff run at once when the bracket is already populated as the week finalizes", async () => {
    await check("2026-01-06T06:00:00-05:00", upTo(9));

    expect(started).toHaveLength(1);
  });

  it("emails the playoff run's swaps and score change, once", async () => {
    await check("2026-01-06T06:00:00-05:00", upTo(9));
    await executeRun(databaseUrl, started[0]!, async (problem) => playoffSchedule(problem, 2.5, [[0, 14]]));
    await notify();
    await notify();

    expect(emails).toHaveLength(1);
    const run = (await findRun(databaseUrl, leagueId, started[0]!))!;
    const [a, b] = [run.problem.fixedMatchups![0]!, run.problem.fixedMatchups![14]!];
    expect(emails[0]!.subject).toBe(`${fixture.name}: week 9 playoff swaps ready`);
    expect(emails[0]!.text).toBe(
      `Swap ${a.teams[0]} vs ${a.teams[1]} (${a.timeslot}, ${a.field}) with ${b.teams[0]} vs ${b.teams[1]} (${b.timeslot}, ${b.field})\n\n` +
        `Schedule score +2.5 against TUC's week.\n\nReview it from:\n${appUrl}/leagues/${leagueId}/runs/${started[0]}\n`,
    );
  });

  it("emails \"no swaps needed\" when TUC's week already holds", async () => {
    await check("2026-01-06T06:00:00-05:00", upTo(9));
    await executeRun(databaseUrl, started[0]!, async (problem) => playoffSchedule(problem, 0));
    await notify();

    expect(emails[0]!.subject).toBe(`${fixture.name}: week 9 no swaps needed`);
    expect(emails[0]!.text).toContain("No swaps needed.\n\nSchedule score +0 against TUC's week.");
  });

  it("waits for nothing once the scheduler selected a schedule for the playoff week", async () => {
    await manualSync(upTo(9));
    const league = (await findLeague(databaseUrl, leagueId))!;
    const runId = await createRun(databaseUrl, league, (await latestSnapshot(databaseUrl, leagueId))!.id, {
      targetWeek: 9,
      ratingWindow: 150,
      timeLimitSeconds: 60,
      singleThread: false,
      weights: league.weights,
    });
    await executeRun(databaseUrl, runId, async (problem) => playoffSchedule(problem, 0));
    await selectSchedule(databaseUrl, leagueId, runId);

    await check("2026-01-06T06:00:00-05:00", upTo(8));
    await check("2026-01-06T09:00:00-05:00", upTo(9));

    expect(fetched).toBe(1);
    expect(started).toEqual([]);
  });
});
