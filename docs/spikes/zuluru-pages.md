# Spike: how a Sync reads TUC (Zuluru)

Issue #3. Checked on 2026-12-24 against Zuluru 3.5.0 at `https://www.tuc.org/zuluru`, with plain `curl` and a cookie jar. No page needed JavaScript.

- **Active league**: 2026 Fall Indoor Monday West, `league=932` (5 weeks played, 75 games).
- **Past league**: 2026 Winter Indoor Monday West, `league=885` (status "Closed", 11 weeks, 165 games).

## Headline: league data is public, so no login is needed

Every page a **Sync** needs (**Teams**, **Ratings**, every **Game**, scores and per-game **Rating points**) is served to anonymous visitors. Logging in adds only coordinator/admin links and personal data, which we don't want. **Recommendation:** the scraper fetches anonymously, and the "login required" path is dropped or kept dormant. This changes the PRD and ADR-0003, which assume a credentialed scrape, so it needs a decision before #5.

**Decision (#5): keep the login.** Playoff weeks can be previewed in Zuluru before they are published, but only by a logged-in user, and playoff runs need them. Every **Sync** logs in first, as described below, and a rejected login gives "login required" with no retry. Parsing the playoff preview pages is left to #21 and #23.

## Login (if we keep it)

- The Zuluru form at `/zuluru/users/login` **does not accept TUC credentials**: it answers "Username or password is incorrect". TUC authenticates through its Drupal site, and Zuluru's own "Login" link points there.
- **Working login:** `GET https://www.tuc.org/user/login`, then `POST` the same URL as form-urlencoded `name`, `pass`, `form_build_id` (a hidden field from the GET), `form_id=user_login` and `op=Log in`. On success it redirects to `/users/<slug>` and sets an `SSESS<hash>` cookie. Zuluru pages then show the user as logged in.
- **Failed login** (fixture `login/failed.html`): status 200, the final URL is still `/user/login`, the page still contains `<form id="user-login">`, and an error message reads "Sorry, unrecognized username or password." Treat "the login form is still present after the POST" as **login required**. Drupal 7 also rate-limits failed logins per user and per IP, which is another reason not to retry.

## URL patterns

A league URL is `https://www.tuc.org/zuluru/leagues/view?league=<id>`. The other pages reuse the same `league` query parameter:

| Need | URL | Selectors |
|---|---|---|
| League metadata (name, season, status Open/Closed, first/last game, schedule type, rating calculator) | `/zuluru/leagues/view?league=<id>` | `<h2>`, then `dt`/`dd` pairs |
| **Teams** + current **Ratings** | `/zuluru/leagues/view?league=<id>` or `/zuluru/leagues/standings?league=<id>` | Rows with `a[href*="teams/view?team="]`. Rating is the next `<td>`. Standings also give W/L/T, GF/GA. |
| Every **Game**: week, **Timeslot**, **Field**, teams, score | `/zuluru/leagues/schedule?league=<id>` | See below |
| Per-game **Rating points** | `/zuluru/games/view?game=<id>` | `dt` "Rating Points" → `dd` |
| **Past leagues** | `/zuluru/leagues/index?year=<yyyy>` | Grouped by season, e.g. "2026 Winter Indoor" |

An unknown league id redirects to `/zuluru/leagues/index` (status 200). Detect this from the final URL.

### Schedule page

One `<table>`. Each week starts with a header row whose first `<th>` holds `<a name="YYYY-MM-DD">`: select `th > a[name]`. Each game row has these cells:

1. empty
2. `<a href="/zuluru/games/view?game=<gameId>">7:00PM-7:55PM</a>`: the **Timeslot**, and the game id
3. `<a … id="fields_field_<fieldId>">LAM C</a>`: the **Field**. Use the field id or its text, not the facility link, which is shared across fields.
4. Home team: `a#teams_team_<teamId>`. **Display names are truncated** ("Monkeys &amp; D..."). The full name is in the `title` attribute when truncated, otherwise in the text. Key teams by id.
5. Away team: same as home.
6. `<td class="actions">`: either `29 - 16` (home − away), `0 - 6` followed by a newline and `(default)`, or `not entered`. A trailing `<span class="actions">` follows, so trim the text and allow for whitespace.

Date headers map to **Weeks** in date order. Each week has 15 games: 5 timeslots × 3 fields.

### Game page and Rating points

**Per-game Rating points are exposed**, so **Rating snapshots** can be reconstructed from them (#1, user story 23) rather than captured only at **Sync** time. The league uses the "Ratings Ladder" schedule type with the "Wager System" calculator: the points move from loser to winner.

| Case | Fixture | "Game Status" | Rating Points `dd` |
|---|---|---|---|
| Normal | `*/game-normal.html` | Normal | `18 (<a team=A>…</a> gain 18 points and <a team=B>…</a> lose 18 points)`: the first team link is the gainer |
| Tie | `active/game-tie.html` | Normal | "No points were transferred between teams" → 0 |
| Default | `completed/game-default.html` | Away Default | row absent → no points |
| Not entered | `completed/game-not-entered.html` | Normal | Scoring says "The score of this game has not yet been finalized." → no result, no points |

Rating points live only on game pages, so a full **Sync** costs about 1 request per game (75–165 per league). Game ids are stable, so a re-**Sync** only needs game pages that are new or whose schedule-page score changed. Nothing exposes a team's season-start **Rating snapshot** directly. It can be computed as current rating − Σ **Rating points**.

## Edge cases seen

- A **Past league** can still contain games with "not entered" scores and defaults (week 11 of 885). These count as history without a result.
- Team names contain emoji, `&amp;`, `&#039;`, superscripts and trailing ` /` or ` +`. The trailing marks come from shirt-colour images next to the name, not from the name itself.
- Neither league had games entered but not yet played. Such a game would presumably look like "not entered" on a future date, but this is unverified.

## Playoff weeks (#21)

Checked on 2026-12-29, logged in, against league 932 (division 1267). A coordinator had created, but not published, the last regular-season week (2027-01-04) and all three playoff weeks (2027-01-25, 02-01, 02-08). The 2026-12-28 and 2027-01-11/18 nights have no games, so date headers skip them. `/leagues/schedule?league=932` and `/divisions/schedule?division=1267` list the same rows.

- Unpublished games are visible only when logged in. Anonymously, the schedule stops at the last published week (2026-12-21). Logged in, every unpublished row is `<tr class="unpublished">` (yellow in the browser). Published rows have no class. Unpublished is not the same as playoff: the 2027-01-04 week is unpublished but is an ordinary regular-season week with real teams.
- An unpopulated playoff game: the home and away cells hold plain text with **no `a#teams_team_*` link**. Week 1 of the playoffs names seeds (`A1 [1st seed]`, `B4 [12th seed]`). Weeks 2 and 3 name earlier games (`Winner of game A-1`, `Loser of game D-2`). The game page (`/games/view?game=<id>`) shows the same text under "Home Team"/"Away Team". The scraper skips any row without both team links, so a bracket's games arrive only once Zuluru fills in its teams.
- The game label: the first cell (empty in regular weeks) holds the game's label. In playoff weeks 1 and 2 it is a bracket position (`A-1` … `D-6`: pools A–C of 8 teams, pool D of 6). In the final playoff week it is the **Placement game** label (`1st`, `3rd`, … `29th`, one per odd place, 15 games). Read it with `td:first-child` in the same row as the `games/view?game=<id>` link. The game page does **not** show it.
- Populated detection (unverified until a populated bracket is captured): a playoff week is populated when every one of its rows has a team link in both team cells. A **Playoff week** is one of a league's last three weeks by date header, whether or not its games are populated.
- Timeslots in an unpopulated bracket are a draft. Placement labels are not yet in the PRD's default pinned slots (1st place is on LAM C at 7pm, 9th on LAM B at 8pm), which is what a **Playoff run** fixes.
- Not yet captured: a populated bracket. The bracket fills after the 2027-01-04 week is played. Capture `playoffs/populated/` then, to confirm that Zuluru keeps the game ids and labels and replaces the placeholder text with team links.

## Fixtures

`services/scraper/test/fixtures/zuluru/`, fetched anonymously:

- `active/` (league 932): `league-view`, `league-standings`, `league-schedule`, `game-normal`, `game-tie`
- `completed/` (league 885): `league-view`, `league-standings`, `league-schedule`, `game-normal`, `game-not-entered`, `game-default`
- `login/failed.html`: the Drupal failed-login response, with `form_build_id` redacted
- `playoffs/unpopulated/` (league 932, **fetched logged in** on 2026-12-29): `league-view`, `league-standings`, `league-schedule` (one unpublished regular week and three unpublished, unpopulated playoff weeks), `game-seeded` (playoff week 1, with the "Double-check your details" notice), `game-placement` (the 1st place game). The notice's name and address, coordinator names and person ids, the account menu's own franchises and teams, `theme_token`, `_Token` values and form names were replaced with placeholders.

The coordinator names and person ids in `league-view.html` were replaced with placeholders. The fixtures contain no credentials or session cookies.
