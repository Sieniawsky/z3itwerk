import type { SyncedGame, SyncedLeague } from "@z3itwerk/scraper";
import { LoginRequired } from "@z3itwerk/scraper";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepareDatabase } from "../app/db.server";
import { addLeague, markPast } from "../app/leagues.server";
import { type Email, checkLeagues, pipelineStatus, rerunPipeline } from "../app/pipeline.server";
import { poolFor } from "../app/pool.server";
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
        }),
      ),
    ),
  };
}

let leagueId = "";

async function manualSync(league: SyncedLeague) {
  const syncId = (await beginSync(databaseUrl, leagueId))!;
  await runSync(databaseUrl, syncId, async () => league);
}
let emails: Email[] = [];
let fetched = 0;

/** Runs one scheduled check at a Toronto time, with TUC answering `league` (or throwing it). */
async function check(at: string, league: SyncedLeague | Error, only?: string) {
  await checkLeagues(
    {
      databaseUrl,
      appUrl,
      now: new Date(at),
      sendEmail: async (email) => void emails.push(email),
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
  emails = [];
  fetched = 0;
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
