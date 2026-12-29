import { Heading, Table, Text } from "@radix-ui/themes";
import { Link, data, redirect, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { backtestFairness, fairness } from "../fairness.server";
import { findLeague } from "../leagues.server";
import { tucWeeks } from "../runs.server";
import { readAuthenticated } from "../session.server";
import { Panel } from "../shell";

type Args = { request: Request; params: { leagueId?: string; backtestId?: string; seed?: string } };

export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const backtestId = args.params.backtestId ?? null;
  const report = backtestId
    ? await backtestFairness(resolved.databaseUrl, league.id, backtestId, args.params.seed ?? "", league.blowoutThreshold)
    : await fairness(resolved.databaseUrl, league.id, league.blowoutThreshold);
  if (backtestId && !report) throw data("Backtest not found", { status: 404 });
  return {
    league,
    backtestId,
    seed: args.params.seed ?? null,
    leagueName: report?.leagueName ?? null,
    teams: report?.teams ?? [],
    weeks: backtestId ? [] : await tucWeeks(resolved.databaseUrl, league.id),
  };
}

export default function FairnessPage() {
  const { league, backtestId, seed, teams, weeks } = useLoaderData<typeof loader>();
  const fields = [...new Set(teams.flatMap((team) => Object.keys(team.fields)))].sort();
  const ratings = teams.flatMap((team) => team.history.map((point) => point.rating));
  const range = { min: Math.min(...ratings), max: Math.max(...ratings) };
  return (
    <>
      <Heading as="h1" size="8" mb="4">
        Fairness{backtestId ? ` · Backtest ${backtestId}, seed ${seed}` : ""}
      </Heading>
      {weeks.length ? (
        <nav aria-label="TUC weeks" className="panel-spaced">
          <Text size="2">Score a TUC week: </Text>
          {weeks.map((week, index) => (
            <span key={week}>
              {index ? " · " : ""}
              <Link to={`/leagues/${league.id}/weeks/${week}`}>Week {week}</Link>
            </span>
          ))}
        </nav>
      ) : null}
      {teams.length ? (
        <Panel title="Per team" className="panel-spaced">
          <Text as="p" size="2" color="gray" mb="3">
            Blowouts are games won by {league.blowoutThreshold} or more.{" "}
            {backtestId
              ? "Games, results and ratings are the backtest's simulated season, not TUC's."
              : "Rating history is rebuilt from each game's rating points; a team marked * has a scored game without rating points, so its history is the ratings captured at each sync."}
          </Text>
          <Table.Root size="1" className="dense sticky">
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Team</Table.ColumnHeaderCell>
                {league.timeslots.map((timeslot) => (
                  <Table.ColumnHeaderCell key={timeslot}>{timeslot}</Table.ColumnHeaderCell>
                ))}
                {fields.map((field) => (
                  <Table.ColumnHeaderCell key={field}>{field}</Table.ColumnHeaderCell>
                ))}
                <Table.ColumnHeaderCell>Rematches</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Blowouts</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Rating history</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {teams.map((team) => (
                <Table.Row key={team.tucId}>
                  <Table.Cell>
                    {team.name}
                    {team.historySource === "sync snapshots" ? " *" : null}
                  </Table.Cell>
                  {league.timeslots.map((timeslot) => (
                    <Table.Cell key={timeslot} data-zero={!team.timeslots[timeslot] || undefined}>
                      {team.timeslots[timeslot] ?? 0}
                    </Table.Cell>
                  ))}
                  {fields.map((field) => (
                    <Table.Cell key={field} data-zero={!team.fields[field] || undefined}>
                      {team.fields[field] ?? 0}
                    </Table.Cell>
                  ))}
                  <Table.Cell>
                    {team.rematches.map((rematch) => `${rematch.opponent} ×${rematch.games}`).join(", ") || "None"}
                  </Table.Cell>
                  <Table.Cell>
                    {team.blowouts} of {team.scoredGames}
                    {team.scoredGames ? ` (${Math.round((100 * team.blowouts) / team.scoredGames)}%)` : null}
                  </Table.Cell>
                  <Table.Cell>
                    <Sparkline history={team.history} range={range} />
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Panel>
      ) : (
        <Text as="p" color="gray">
          {backtestId ? "The backtest has no simulated weeks yet." : "Sync the league to see its fairness."}
        </Text>
      )}
    </>
  );
}

/** A team's ratings week by week, on the league-wide scale so lines compare across rows; the numbers are its label. */
function Sparkline(props: { history: Array<{ week: number; rating: number }>; range: { min: number; max: number } }) {
  const { history, range } = props;
  const label = history.map((point) => `${point.week === 0 ? "Start" : `W${point.week}`} ${point.rating}`).join(" → ");
  const [width, height] = [96, 22];
  const x = (index: number) => (history.length > 1 ? (index / (history.length - 1)) * (width - 4) + 2 : width / 2);
  const y = (rating: number) =>
    range.max > range.min ? height - 2 - ((rating - range.min) / (range.max - range.min)) * (height - 4) : height / 2;
  const points = history.map((point, index) => `${x(index)},${y(point.rating)}`).join(" ");
  const last = history.at(-1);
  return (
    <span className="spark" title={label}>
      <svg width={width} height={height} role="img" aria-label={label}>
        <polyline points={points} />
        {last ? <circle cx={x(history.length - 1)} cy={y(last.rating)} r={2} /> : null}
      </svg>
      <span className="meter">{last?.rating}</span>
    </span>
  );
}
