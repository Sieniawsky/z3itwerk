// cheerio/slim: the full entry bundles undici, whose node:sqlite import breaks the Lambda.
import { load } from "cheerio/slim";

const tuc = "https://www.tuc.org/zuluru";
const login = "https://www.tuc.org/user/login";

export type TucCredentials = { username: string; password: string };

export type SyncedTeam = { tucId: number; name: string; rating: number };

/** A Field as TUC names it, e.g. LAM B. */
export type SyncedField = { tucId: number; name: string };

export type SyncedResult = {
  homeScore: number;
  awayScore: number;
  isDefault: boolean;
  /** Rating points the home team gained (negative when it lost them); null when none were awarded. */
  homeRatingPoints: number | null;
};

export type SyncedGame = {
  tucId: number;
  week: number;
  date: string;
  timeslot: string;
  field: string;
  homeTeamId: number;
  awayTeamId: number;
  /** A playoff game's bracket position (e.g. "A-1") or, in the final Playoff week, its placement ("1st"); null in the Regular season. */
  label: string | null;
  /** Null for a game whose score is not entered yet, or that is cancelled. */
  result: SyncedResult | null;
  /** A Cancelled game: TUC marked it cancelled, so it is settled with no result. */
  cancelled: boolean;
};

export type SyncedLeague = {
  name: string;
  teams: SyncedTeam[];
  /** Every field the league's schedule uses, in name order. */
  fields: SyncedField[];
  games: SyncedGame[];
};

export class LoginRequired extends Error {
  constructor() {
    super("TUC rejected the login. Update the TUC credentials, then sync again.");
    this.name = "LoginRequired";
  }
}

export class UnknownLeague extends Error {
  constructor(leagueUrl: string) {
    super(`TUC has no league at ${leagueUrl}`);
    this.name = "UnknownLeague";
  }
}

/** The TUC league id in a pasted league URL, or null when it isn't one. */
export function leagueIdFromUrl(leagueUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(leagueUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !["www.tuc.org", "tuc.org"].includes(url.hostname)) return null;
  if (url.pathname !== "/zuluru/leagues/view") return null;
  const id = url.searchParams.get("league");
  return id && /^\d+$/.test(id) ? id : null;
}

/** A Finalized week: the week has games, and every one has a score, a default or a cancellation (none shows "not entered"). */
export function isFinalized(games: SyncedGame[], week: number): boolean {
  const played = games.filter((game) => game.week === week);
  return played.length > 0 && played.every((game) => game.result !== null || game.cancelled);
}

type Get = (url: string) => Promise<string>;

export async function sync(
  leagueUrl: string,
  credentials: TucCredentials,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): Promise<SyncedLeague> {
  const id = leagueIdFromUrl(leagueUrl);
  if (!id) throw new UnknownLeague(leagueUrl);
  const get = await logIn(fetch, credentials, leagueUrl);
  const view = load(await get(`${tuc}/leagues/view?league=${id}`));
  const teams = view("tr")
    .toArray()
    .flatMap((row) => {
      const link = view(row).find('a[id^="teams_team_"]').first();
      if (!link.length) return [];
      const rating = Number(link.closest("td").next("td").text().trim());
      return [{ tucId: teamId(link.attr("id")), name: link.text().trim(), rating }];
    });
  const schedule = load(await get(`${tuc}/leagues/schedule?league=${id}`));
  const games: SyncedGame[] = [];
  const fields = new Map<number, string>();
  const dates: string[] = [];
  for (const row of schedule("tr").toArray()) {
    const cells = schedule(row).children();
    const date = cells.find("a[name]").attr("name");
    if (date && cells.first().is("th")) {
      dates.push(date);
      continue;
    }
    const slot = cells.eq(1).find('a[href*="games/view?game="]');
    if (!slot.length || !dates.length) continue;
    // An unpopulated playoff game names its teams in plain text ("Winner of game A-1"), so it waits for both team links.
    const home = cells.eq(3).find('a[id^="teams_team_"]');
    const away = cells.eq(4).find('a[id^="teams_team_"]');
    if (!home.length || !away.length) continue;
    const homeTeamId = teamId(home.attr("id"));
    const tucId = Number(new URL(slot.attr("href") ?? "", tuc).searchParams.get("game"));
    const field = cells.eq(2).text().trim();
    const fieldId = Number(cells.eq(2).find('a[id^="fields_field_"]').attr("id")?.replace("fields_field_", ""));
    if (fieldId) fields.set(fieldId, field);
    const score = cells.eq(5).text();
    // A cancelled game has no game page result to fetch.
    const cancelled = score.trim().startsWith("cancelled");
    games.push({
      tucId,
      week: dates.length,
      date: dates.at(-1)!,
      timeslot: startTime(slot.text()),
      field,
      homeTeamId,
      awayTeamId: teamId(away.attr("id")),
      label: cells.first().text().trim() || null,
      result: cancelled ? null : await result(score, () => ratingPoints(get, tucId, homeTeamId)),
      cancelled,
    });
  }
  const name = view(".leagues.view > h2").first().text().trim();
  if (!name) throw new Error("TUC's league page has no league name; its layout may have changed");
  return {
    name,
    teams,
    fields: [...fields].map(([tucId, name]) => ({ tucId, name })).sort((a, b) => a.name.localeCompare(b.name)),
    games,
  };
}

async function result(
  cell: string,
  points: () => Promise<number | null>,
): Promise<SyncedResult | null> {
  const score = cell.match(/(\d+)\s*-\s*(\d+)/);
  if (!score) return null;
  const isDefault = cell.includes("(default)");
  return {
    homeScore: Number(score[1]),
    awayScore: Number(score[2]),
    isDefault,
    // Rating points live only on the game page, and a default transfers none.
    homeRatingPoints: isDefault ? null : await points(),
  };
}

async function ratingPoints(get: Get, game: number, homeTeamId: number): Promise<number | null> {
  const $ = load(await get(`${tuc}/games/view?game=${game}`));
  const dd = $("dt")
    .filter((_, dt) => $(dt).text().trim() === "Rating Points")
    .next("dd");
  if (!dd.length) return null; // e.g. a score that is not finalized yet
  const points = dd.text().trim().match(/^(\d+)/);
  if (!points) return 0; // "No points were transferred between teams"
  const gainer = teamId(dd.find('a[id^="teams_team_"]').first().attr("id"));
  return gainer === homeTeamId ? Number(points[1]) : -Number(points[1]);
}

/** "7:00PM-7:55PM" -> "19:00" */
function startTime(text: string): string {
  const match = text.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (!match) throw new Error(`Unrecognised timeslot "${text}"`);
  const hour = (Number(match[1]) % 12) + (match[3]!.toUpperCase() === "PM" ? 12 : 0);
  return `${String(hour).padStart(2, "0")}:${match[2]}`;
}

/**
 * Logs in through TUC's Drupal form and returns a reader that sends the session cookie.
 * A rejected login throws LoginRequired once: Drupal rate-limits failed logins, so never retry.
 */
async function logIn(fetch: typeof globalThis.fetch, credentials: TucCredentials, leagueUrl: string): Promise<Get> {
  const jar = new Map<string, string>();
  const keep = (response: Response) => {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ""] = cookie.split(";");
      const at = pair.indexOf("=");
      if (at > 0) jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
  };
  const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

  const form = await fetch(login);
  keep(form);
  if (!form.ok) throw new Error(`TUC answered ${form.status} for ${login}`);
  const formBuildId = load(await form.text())('#user-login input[name="form_build_id"]').attr("value");
  if (!formBuildId) throw new Error("TUC's login page has no login form");

  // Manual redirect: the session cookie arrives on the 302, which fetch would otherwise drop.
  const answer = await fetch(login, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookie() },
    body: new URLSearchParams({
      name: credentials.username,
      pass: credentials.password,
      form_build_id: formBuildId,
      form_id: "user_login",
      op: "Log in",
    }).toString(),
  });
  keep(answer);
  // A failed login answers 200 with the login form again; a successful one redirects with a session cookie.
  const redirected = answer.status >= 300 && answer.status < 400;
  if (!redirected || ![...jar.keys()].some((name) => name.startsWith("SSESS"))) throw new LoginRequired();

  return async (url) => {
    const response = await fetch(url, { headers: { cookie: cookie() } });
    keep(response);
    if (!response.ok) throw new Error(`TUC answered ${response.status} for ${url}`);
    // Zuluru redirects an unknown league to the league index with status 200.
    if (new URL(response.url || url).pathname === "/zuluru/leagues/index") throw new UnknownLeague(leagueUrl);
    return response.text();
  };
}

function teamId(id: string | undefined): number {
  return Number(id?.replace("teams_team_", ""));
}
