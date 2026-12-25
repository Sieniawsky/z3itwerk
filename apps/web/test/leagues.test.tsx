import { LoginRequired, type SyncedLeague } from "@z3itwerk/scraper";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepareDatabase } from "../app/db.server";
import type { AppDeps } from "../app/deps.server";
import { hashPassword } from "../app/password.server";
import { poolFor } from "../app/pool.server";
import { runSync } from "../app/sync.server";
import { action as startSync, loader as dashboard } from "../app/routes/league";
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

describe("syncing a league", () => {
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
