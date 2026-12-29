import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LoginRequired, UnknownLeague, isFinalized, sync } from "../src/index";

const fixtures = new URL("./fixtures/zuluru/", import.meta.url);

function page(name: string): string {
  return readFileSync(new URL(name, fixtures), "utf8");
}

type Pages = Record<string, string>;

const credentials = { username: "scheduler", password: "right-password" };
const session = "SSESSabc123=session-token";

// HTTP is replaced by saved Zuluru pages; any other URL fails the test. TUC pages answer only
// with the session cookie that a successful Drupal login sets.
function fakeTuc(pages: Pages, redirects: Record<string, string> = {}) {
  const requested: string[] = [];
  const loginBodies: string[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://www.tuc.org/user/login") {
      if (init?.method !== "POST") return new Response(page("login/failed.html"));
      const form = new URLSearchParams(String(init.body));
      loginBodies.push(String(init.body));
      if (form.get("name") !== credentials.username || form.get("pass") !== credentials.password) {
        return new Response(page("login/failed.html"));
      }
      return new Response(null, {
        status: 302,
        headers: { location: "https://www.tuc.org/users/scheduler", "set-cookie": `${session}; path=/; HttpOnly` },
      });
    }
    if (new Headers(init?.headers).get("cookie") !== session) throw new Error(`Request without session to ${url}`);
    requested.push(url);
    const finalUrl = redirects[url] ?? url;
    const body = pages[finalUrl];
    if (body === undefined) throw new Error(`Unexpected request to ${url}`);
    const response = new Response(body, { status: 200 });
    Object.defineProperty(response, "url", { value: finalUrl });
    return response;
  };
  return { fetch: fetch as typeof globalThis.fetch, requested, loginBodies };
}

const tuc = "https://www.tuc.org/zuluru";

function activeLeague(): Pages {
  return {
    [`${tuc}/leagues/view?league=932`]: page("active/league-view.html"),
    [`${tuc}/leagues/schedule?league=932`]: page("active/league-schedule.html"),
  };
}

// Only two game pages are saved per league, so every other game page reuses one of them.
function withGamePages(pages: Pages, league: string, game: (id: number) => string): Pages {
  const ids = [...pages[`${tuc}/leagues/schedule?league=${league}`]!.matchAll(/games\/view\?game=(\d+)/g)];
  return Object.fromEntries([
    ...Object.entries(pages),
    ...ids.map(([, id]) => [`${tuc}/games/view?game=${id}`, game(Number(id))]),
  ]);
}

describe("sync", () => {
  it("reports login required, without retrying, when TUC rejects the credentials", async () => {
    const { fetch, requested, loginBodies } = fakeTuc(activeLeague());

    const failure = sync(`${tuc}/leagues/view?league=932`, { ...credentials, password: "wrong" }, fetch);

    await expect(failure).rejects.toBeInstanceOf(LoginRequired);
    await expect(failure).rejects.not.toThrow(/wrong|scheduler/);
    expect(loginBodies).toHaveLength(1);
    expect(loginBodies[0]).toContain("form_build_id=form-REDACTED");
    expect(requested).toEqual([]);
  });

  it("imports every team with its current rating", async () => {
    const { fetch } = fakeTuc(withGamePages(activeLeague(), "932", () => page("active/game-tie.html")));

    const league = await sync(`${tuc}/leagues/view?league=932`, credentials, fetch);

    expect(league.name).toBe("2026 Fall Indoor Monday West - Mixed League @ LAMPORT");
    expect(league.teams).toHaveLength(30);
    expect(league.teams).toContainEqual({ tucId: 10738, name: "Wildcard", rating: 1603 });
    expect(league.teams).toContainEqual({ tucId: 10730, name: "Lucky Huckers", rating: 1571 });
  });

  it("imports every field with its TUC id and name, in name order", async () => {
    const { fetch } = fakeTuc(withGamePages(activeLeague(), "932", () => page("active/game-tie.html")));

    const league = await sync(`${tuc}/leagues/view?league=932`, credentials, fetch);

    expect(league.fields).toEqual([
      { tucId: 235, name: "LAM A" },
      { tucId: 236, name: "LAM B" },
      { tucId: 192, name: "LAM C" },
    ]);
  });

  it("takes the league name from the league page, not a logged-in account prompt", async () => {
    const view = `${tuc}/leagues/view?league=932`;
    const pages = withGamePages(activeLeague(), "932", () => page("active/game-tie.html"));
    // Logged in, TUC shows a Drupal prompt with its own <h2> above the page content.
    pages[view] = pages[view]!.replace("<body", "<h2>Double-check your details</h2><body");

    const league = await sync(view, credentials, fakeTuc(pages).fetch);

    expect(league.name).toBe("2026 Fall Indoor Monday West - Mixed League @ LAMPORT");
  });

  it("imports every game with its week, slot, teams, score and rating points", async () => {
    const pages = withGamePages(completedLeague(), "885", () => page("completed/game-normal.html"));
    const { fetch, requested } = fakeTuc(pages);

    const league = await sync(`${tuc}/leagues/view?league=885`, credentials, fetch);

    expect(league.games).toHaveLength(165);
    expect(new Set(league.games.map((game) => game.week))).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]));
    expect(league.games).toContainEqual({
      tucId: 54397,
      week: 1,
      date: "2026-02-02",
      timeslot: "19:00",
      field: "LAM C",
      homeTeamId: 10428,
      awayTeamId: 10448,
      label: null,
      result: { homeScore: 17, awayScore: 18, isDefault: false, homeRatingPoints: -6 },
      cancelled: false,
    });
    // Defaults and unentered scores carry no rating points, so their game pages are never fetched.
    expect(league.games.find((game) => game.tucId === 54851)).toMatchObject({
      week: 11,
      timeslot: "23:00",
      result: { homeScore: 6, awayScore: 0, isDefault: true, homeRatingPoints: null },
    });
    expect(league.games.find((game) => game.tucId === 54827)?.result).toBeNull();
    expect(requested).not.toContain(`${tuc}/games/view?game=54851`);
    expect(requested).not.toContain(`${tuc}/games/view?game=54827`);
  });

  it("records a tie as no rating points and a home win as points gained", async () => {
    const pages = withGamePages(activeLeague(), "932", (id) =>
      page(id === 56086 ? "active/game-tie.html" : "active/game-normal.html"),
    );

    const league = await sync(`${tuc}/leagues/view?league=932`, credentials, fakeTuc(pages).fetch);

    expect(league.games.find((game) => game.tucId === 56086)?.result).toEqual({
      homeScore: 20,
      awayScore: 20,
      isDefault: false,
      homeRatingPoints: 0,
    });
    expect(league.games.find((game) => game.tucId === 55910)?.result?.homeRatingPoints).toBe(18);
  });

  it("imports an unpublished week but skips playoff games whose teams are not yet known", async () => {
    // Logged in, TUC also shows unpublished weeks: a regular week with teams, and an unpopulated bracket.
    const pages = withGamePages(
      {
        [`${tuc}/leagues/view?league=932`]: page("playoffs/unpopulated/league-view.html"),
        [`${tuc}/leagues/schedule?league=932`]: page("playoffs/unpopulated/league-schedule.html"),
      },
      "932",
      () => page("active/game-tie.html"),
    );

    const league = await sync(`${tuc}/leagues/view?league=932`, credentials, fakeTuc(pages).fetch);

    expect(league.teams).toHaveLength(30);
    expect(league.games).toHaveLength(90);
    expect(league.games.find((game) => game.tucId === 56193)).toEqual({
      tucId: 56193,
      week: 6,
      date: "2027-01-04",
      timeslot: "19:00",
      field: "LAM C",
      homeTeamId: 10722,
      awayTeamId: 10721,
      label: null,
      result: null,
      cancelled: false,
    });
    // "A1 [1st seed]", "Winner of game A-5": no team links, so weeks 7 to 9 have no games yet.
    expect(league.games.filter((game) => game.week > 6)).toEqual([]);
  });

  it("labels each playoff game with its bracket position or placement once its teams are known", async () => {
    const pages = withGamePages(
      {
        [`${tuc}/leagues/view?league=863`]: page("playoffs/populated/league-view.html"),
        [`${tuc}/leagues/schedule?league=863`]: page("playoffs/populated/league-schedule.html"),
      },
      "863",
      () => page("playoffs/populated/game-playoff.html"),
    );

    const league = await sync(`${tuc}/leagues/view?league=863`, credentials, fakeTuc(pages).fetch);

    expect(league.games).toHaveLength(165);
    expect(league.games.find((game) => game.tucId === 54115)).toMatchObject({ week: 9, label: "A-1" });
    expect(league.games.find((game) => game.tucId === 54123)).toMatchObject({
      week: 11,
      date: "2026-01-26",
      timeslot: "20:00",
      field: "LAM B",
      label: "1st",
    });
    expect(league.games.filter((game) => game.week < 9).every((game) => game.label === null)).toBe(true);
  });

  it("marks a game TUC cancelled as settled with no result, without fetching its game page", async () => {
    const pages = withGamePages(
      {
        [`${tuc}/leagues/view?league=863`]: page("playoffs/populated/league-view.html"),
        [`${tuc}/leagues/schedule?league=863`]: page("playoffs/populated/league-schedule.html"),
      },
      "863",
      () => page("playoffs/populated/game-playoff.html"),
    );
    const { fetch, requested } = fakeTuc(pages);

    const league = await sync(`${tuc}/leagues/view?league=863`, credentials, fetch);

    const night = league.games.filter((game) => game.date === "2026-01-26");
    // The fixture's night has 11 cancelled games and 4 not entered.
    expect(night.filter((game) => game.cancelled)).toHaveLength(11);
    expect(night.filter((game) => !game.cancelled && game.result === null)).toHaveLength(4);
    expect(night.filter((game) => game.cancelled).every((game) => game.result === null)).toBe(true);
    expect(league.games.find((game) => game.tucId === 54123)).toMatchObject({ cancelled: true, result: null });
    expect(requested).not.toContain(`${tuc}/games/view?game=54123`);
    expect(league.games.filter((game) => game.date !== "2026-01-26").some((game) => game.cancelled)).toBe(false);
  });

  it("refuses a URL that is not a TUC league", async () => {
    const { fetch, requested } = fakeTuc({});
    await expect(sync("https://example.com/zuluru/leagues/view?league=932", credentials, fetch)).rejects.toBeInstanceOf(
      UnknownLeague,
    );
    expect(requested).toEqual([]);
  });

  it("reports an unknown league id, which Zuluru redirects to its league index", async () => {
    const { fetch } = fakeTuc(
      { [`${tuc}/leagues/index`]: "<html></html>" },
      { [`${tuc}/leagues/view?league=1`]: `${tuc}/leagues/index` },
    );
    await expect(sync(`${tuc}/leagues/view?league=1`, credentials, fetch)).rejects.toBeInstanceOf(UnknownLeague);
  });
});

function completedLeague(): Pages {
  return {
    [`${tuc}/leagues/view?league=885`]: page("completed/league-view.html"),
    [`${tuc}/leagues/schedule?league=885`]: page("completed/league-schedule.html"),
  };
}

describe("finalized weeks", () => {
  async function completed(schedule = page("completed/league-schedule.html")) {
    const pages = withGamePages(
      { ...completedLeague(), [`${tuc}/leagues/schedule?league=885`]: schedule },
      "885",
      () => page("completed/game-normal.html"),
    );
    return (await sync(`${tuc}/leagues/view?league=885`, credentials, fakeTuc(pages).fetch)).games;
  }

  it("finalizes a week whose every game has a score", async () => {
    expect(isFinalized(await completed(), 1)).toBe(true);
  });

  it("does not finalize a week with a game whose score is not entered", async () => {
    expect(isFinalized(await completed(), 11)).toBe(false);
  });

  it("counts a default as a result, once the week's other scores are entered", async () => {
    const entered = page("completed/league-schedule.html").replaceAll("not entered", "5 - 3");
    expect(isFinalized(await completed(entered), 11)).toBe(true);
  });

  it("counts a cancelled game as settled, but still waits for a game not entered", async () => {
    const games = await completed();
    const cancelled = (game: (typeof games)[number]) => ({ ...game, result: null, cancelled: true });
    // Week 11 has two games not entered: cancelling one leaves the other to wait for.
    const pending = games.find((game) => game.week === 11 && game.result === null)!;
    expect(isFinalized(games.map((game) => (game === pending ? cancelled(game) : game)), 11)).toBe(false);
    expect(isFinalized(games.map((game) => (game.week === 11 && game.result === null ? cancelled(game) : game)), 11)).toBe(true);
    expect(isFinalized(games.map((game) => (game.week === 11 ? cancelled(game) : game)), 11)).toBe(true);
  });

  it("does not finalize a week with no games", async () => {
    expect(isFinalized(await completed(), 12)).toBe(false);
  });
});
