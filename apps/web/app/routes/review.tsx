import { Callout, DataList, Flex, Grid, Heading, Table, Text } from "@radix-ui/themes";
import { Link, data, redirect, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { findLeague } from "../leagues.server";
import { usePollWhile } from "../poll";
import { findRun, listWeekRuns } from "../runs.server";
import { readAuthenticated } from "../session.server";
import { Panel } from "../shell";
import { softGoals } from "../soft-goals";

type Args = { request: Request; params: { leagueId?: string; runId?: string } };

export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const run = await findRun(resolved.databaseUrl, league.id, args.params.runId ?? "");
  if (!run) throw data("Run not found", { status: 404 });
  return { league, run, weekRuns: await listWeekRuns(resolved.databaseUrl, league.id, run.targetWeek) };
}

const statusText = { running: "Running", succeeded: "Schedule", infeasible: "Infeasible", failed: "Failed" } as const;

/** The Schedule score's sub-scores, in the order the score weighs them. */
const subScores = [
  ["lateBalance", "10pm + 11pm balance"],
  ["timeslotBalance", "7, 8 and 9pm balance"],
  ["ratingCloseness", "Rating closeness"],
  ["rematches", "Rematches"],
  ["fieldBalance", "Field balance"],
] as const;

export default function ReviewPage() {
  const { league, run, weekRuns } = useLoaderData<typeof loader>();
  usePollWhile(run.status === "running");
  const { problem, result } = run;
  const games = result && "games" in result ? result.games : null;
  // Schedules stored before schema version 3 have no score or diagnostics.
  const diagnostics = result && "diagnostics" in result ? result.diagnostics : null;
  return (
    <>
      <Flex align="center" gap="4" mb="4" wrap="wrap">
        <Heading as="h1" size="8">
          Week {run.targetWeek}
        </Heading>
        <span className={`stamp stamp-${run.status}`}>{statusText[run.status]}</span>
        <Link to={`/leagues/${league.id}/generate`}>← Generate</Link>
      </Flex>
      <DataList.Root orientation={{ initial: "vertical", sm: "horizontal" }} mb="4" size="1">
        {(
          [
            ["Rating window", problem.ratingWindow],
            ["Timeout", `${problem.settings.timeLimitSeconds}s`],
            ["Seed", `${problem.settings.seed}${problem.settings.singleThread ? ", single thread" : ""}`],
            ["Built from", `Sync snapshot ${run.snapshotId}, schema version ${run.schemaVersion}`],
          ] as const
        ).map(([label, value]) => (
          <DataList.Item key={label}>
            <DataList.Label>{label}</DataList.Label>
            <DataList.Value>{value}</DataList.Value>
          </DataList.Item>
        ))}
      </DataList.Root>
      {run.status === "running" ? (
        <Text as="p" role="status" className="blink" mb="4">
          Solving… this page refreshes itself.
        </Text>
      ) : null}
      {run.status === "failed" ? (
        <Callout.Root color="red" role="alert" mb="4">
          <Callout.Text>The run failed. {run.error}</Callout.Text>
        </Callout.Root>
      ) : null}
      {result && "rules" in result ? (
        <Callout.Root color="red" role="alert" mb="4">
          <Callout.Text>No valid schedule. These rules conflict:</Callout.Text>
          <ul>
            {result.rules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </Callout.Root>
      ) : null}

      {games ? (
        <Panel title="Schedule" className="panel-spaced">
          <Table.Root size="1" className="grid-table">
            <caption>Field by timeslot</caption>
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Time</Table.ColumnHeaderCell>
                {problem.fields.map((field) => (
                  <Table.ColumnHeaderCell key={field}>{field}</Table.ColumnHeaderCell>
                ))}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {problem.timeslots.map((timeslot) => (
                <Table.Row key={timeslot}>
                  <Table.RowHeaderCell>{timeslot}</Table.RowHeaderCell>
                  {problem.fields.map((field) => {
                    const game = games.find((game) => game.field === field && game.timeslot === timeslot);
                    return <Table.Cell key={field}>{game ? `${game.teams[0]} vs ${game.teams[1]}` : ""}</Table.Cell>;
                  })}
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Panel>
      ) : null}

      <Panel title="Compare" className="panel-spaced">
        <Table.Root size="1">
          <caption>Runs for week {run.targetWeek}</caption>
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Run</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Score</Table.ColumnHeaderCell>
              {subScores.map(([key, label]) => (
                <Table.ColumnHeaderCell key={key}>{label}</Table.ColumnHeaderCell>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {weekRuns.map((other) => (
              <Table.Row key={other.id} className={other.id === run.id ? "current-row" : undefined}>
                <Table.RowHeaderCell>
                  {other.id === run.id ? (
                    `This run (${other.id})`
                  ) : (
                    <Link to={`/leagues/${league.id}/runs/${other.id}`}>Run {other.id}</Link>
                  )}
                </Table.RowHeaderCell>
                <Table.Cell>{statusText[other.status]}</Table.Cell>
                {other.score ? (
                  <>
                    <Table.Cell className="meter">{other.score.value}</Table.Cell>
                    {subScores.map(([key]) => (
                      <Table.Cell key={key}>{other.score!.subScores[key]}</Table.Cell>
                    ))}
                  </>
                ) : (
                  <Table.Cell colSpan={1 + subScores.length} />
                )}
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Panel>

      {diagnostics ? (
        <Grid columns={{ initial: "1", md: "2" }} gap="5" className="panel-spaced">
          <Panel title="Explanation">
            <ul className="explanation">
              {diagnostics.explanation.map((statement) => (
                <li key={statement}>{statement}</li>
              ))}
            </ul>
            <Table.Root size="1" mt="3">
              <caption>Diagnostics</caption>
              <Table.Body>
                <Table.Row>
                  <Table.RowHeaderCell>Rating gap (mean, min, max)</Table.RowHeaderCell>
                  <Table.Cell>
                    {diagnostics.ratingGaps.mean}, {diagnostics.ratingGaps.min}, {diagnostics.ratingGaps.max}
                  </Table.Cell>
                </Table.Row>
                <Table.Row>
                  <Table.RowHeaderCell>Rematches</Table.RowHeaderCell>
                  <Table.Cell>{diagnostics.rematches}</Table.Cell>
                </Table.Row>
                <Table.Row>
                  <Table.RowHeaderCell>Expected blowouts</Table.RowHeaderCell>
                  <Table.Cell>{diagnostics.expectedBlowouts}</Table.Cell>
                </Table.Row>
              </Table.Body>
            </Table.Root>
          </Panel>
          <Panel title="Timeslots">
            <Table.Root size="1" className="dense">
              <caption>Timeslot distribution</caption>
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Team</Table.ColumnHeaderCell>
                  {problem.timeslots.map((timeslot) => (
                    <Table.ColumnHeaderCell key={timeslot}>{timeslot}</Table.ColumnHeaderCell>
                  ))}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {diagnostics.timeslotCounts.map(({ team, counts }) => (
                  <Table.Row key={team}>
                    <Table.RowHeaderCell>{team}</Table.RowHeaderCell>
                    {counts.map((count, index) => (
                      <Table.Cell key={problem.timeslots[index]} data-zero={count === 0 || undefined}>
                        {count}
                      </Table.Cell>
                    ))}
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Root>
          </Panel>
        </Grid>
      ) : null}

      {result && "objective" in result && result.objective ? (
        <Panel title="Objective" className="panel-spaced">
          <Table.Root size="1">
            <caption>Objective value {result.objective.value}</caption>
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Soft goal</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Weight</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Contribution</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {softGoals.map(([goal, label]) => (
                <Table.Row key={goal}>
                  <Table.RowHeaderCell>{label}</Table.RowHeaderCell>
                  <Table.Cell>{problem.weights?.[goal]}</Table.Cell>
                  <Table.Cell>{result.objective.terms[goal]}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Panel>
      ) : null}
    </>
  );
}
