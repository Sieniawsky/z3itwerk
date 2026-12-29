import { Callout, Heading, Table, Text } from "@radix-ui/themes";
import { Link, data, redirect, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { findLeague, leagueFields } from "../leagues.server";
import { listWeekRuns, tucWeek } from "../runs.server";
import { DiagnosticsTable, Explanation, ScheduleGrid } from "../schedule-views";
import { readAuthenticated } from "../session.server";
import { Panel } from "../shell";
import { subScores } from "../soft-goals";

type Args = { request: Request; params: { leagueId?: string; week?: string } };

/** A week as TUC has it, scored like any schedule, with or without a Run for it; past leagues included. */
export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const week = /^\d+$/.test(args.params.week ?? "") ? Number(args.params.week) : null;
  const tuc = week === null ? null : await tucWeek(resolved.databaseUrl, league, week, resolved.score);
  if (!tuc) throw data("TUC has no games in that week", { status: 404 });
  return {
    league,
    fields: (await leagueFields(resolved.databaseUrl, league.id)).map((field) => field.name),
    tucWeek: tuc,
    weekRuns: await listWeekRuns(resolved.databaseUrl, league.id, tuc.week),
  };
}

export default function WeekPage() {
  const { league, fields, tucWeek, weekRuns } = useLoaderData<typeof loader>();
  const name = (run: (typeof weekRuns)[number]) => `${run.parentId ? "Edit" : "Run"} ${run.id}`;
  const matched = weekRuns.find((run) => run.id === tucWeek.matchedRunId);
  const { result } = tucWeek;
  return (
    <>
      <Heading as="h1" size="8" mb="4">
        Week {tucWeek.week} in TUC
      </Heading>
      <Text as="p" mb="4">
        {matched ? (
          <>
            Matches <Link to={`/leagues/${league.id}/runs/${matched.id}`}>{name(matched)}</Link>.
          </>
        ) : tucWeek.diverged ? (
          "Diverged: TUC's week differs from every stored schedule."
        ) : (
          "No schedule for this week is stored to compare with TUC's."
        )}
      </Text>
      {tucWeek.cancelled.length ? (
        <Text as="p" mb="4">
          Cancelled in TUC:{" "}
          {tucWeek.cancelled.map((game) => `${game.teams.join(" v ")} (${game.timeslot}, ${game.field})`).join(", ")}.
        </Text>
      ) : null}
      <Panel title="Schedule" className="panel-spaced">
        <ScheduleGrid problem={{ fields, timeslots: league.timeslots }} games={tucWeek.games} caption="Field by timeslot" />
      </Panel>
      {result ? (
        <Panel title="Score" className="panel-spaced">
          {result.brokenRules.length ? (
            <Callout.Root color="red" role="alert" mb="3">
              <Callout.Text>It breaks hard rules: {result.brokenRules.join(", ")}.</Callout.Text>
            </Callout.Root>
          ) : null}
          <Table.Root size="1">
            <caption>Schedule score</caption>
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Score</Table.ColumnHeaderCell>
                {subScores.map(([key, label]) => (
                  <Table.ColumnHeaderCell key={key}>{label}</Table.ColumnHeaderCell>
                ))}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              <Table.Row>
                <Table.Cell className="meter">{result.score.value}</Table.Cell>
                {subScores.map(([key]) => (
                  <Table.Cell key={key}>{result.score.subScores[key]}</Table.Cell>
                ))}
              </Table.Row>
            </Table.Body>
          </Table.Root>
          <Explanation diagnostics={result.diagnostics} />
          <DiagnosticsTable diagnostics={result.diagnostics} />
        </Panel>
      ) : (
        <Text as="p" color="gray" mb="4">
          The engine could not score it. {tucWeek.scoreError}
        </Text>
      )}
      {weekRuns.length ? (
        <Text as="p">
          Stored schedules for week {tucWeek.week}:{" "}
          {weekRuns.map((run, index) => (
            <span key={run.id}>
              {index ? ", " : ""}
              <Link to={`/leagues/${league.id}/runs/${run.id}`}>{name(run)}</Link>
            </span>
          ))}
          .
        </Text>
      ) : null}
    </>
  );
}
