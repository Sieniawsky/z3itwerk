import { Button, Callout, DataList, Flex, Grid, Heading, Table, Text } from "@radix-ui/themes";
import { Form, Link, data, redirect, useActionData, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { backtestWeek } from "../backtests.server";
import { findLeague } from "../leagues.server";
import { usePollWhile } from "../poll";
import type { Diagnostics, Game } from "@z3itwerk/schema";
import {
  createEdit,
  findRun,
  listWeekRuns,
  selectSchedule,
  selection,
  tucWeek,
  type Run,
  type RunSummary,
} from "../runs.server";
import { readAuthenticated } from "../session.server";
import { Field, Panel } from "../shell";
import { softGoals, subScores } from "../soft-goals";

type Args = { request: Request; params: { leagueId?: string; runId?: string; backtestId?: string; seed?: string; week?: string } };

export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const backtestId = args.params.backtestId ?? null;
  if (backtestId) {
    // A Backtest week stands alone: no other Runs or TUC week compare with simulated history.
    const seed = args.params.seed ?? "";
    const run = await backtestWeek(resolved.databaseUrl, league.id, backtestId, seed, args.params.week ?? "");
    if (!run) throw data("Backtest week not found", { status: 404 });
    const score = run.result && "score" in run.result ? run.result.score : null;
    const weekRuns = [{ ...run, score, brokenRules: null }];
    return { league, run, backtestId, seed, weekRuns, tucWeek: null, selection: { runId: null, locked: true } };
  }
  const run = await findRun(resolved.databaseUrl, league.id, args.params.runId ?? "");
  if (!run) throw data("Run not found", { status: 404 });
  return {
    league,
    run,
    backtestId,
    seed: null,
    weekRuns: await listWeekRuns(resolved.databaseUrl, league.id, run.targetWeek),
    tucWeek: await tucWeek(resolved.databaseUrl, league, run.targetWeek, resolved.score),
    selection: await selection(resolved.databaseUrl, league.id, run.targetWeek),
  };
}

/**
 * Marks this schedule as its week's Selected schedule, or saves a swap of two games' slots, or of two teams' places,
 * as a new schedule made from this one.
 */
export async function action(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const run = await findRun(resolved.databaseUrl, league.id, args.params.runId ?? "");
  if (!run) throw data("Run not found", { status: 404 });
  if (league.past) return data({ error: "Past leagues are read-only." }, { status: 403 });
  const form = await args.request.formData();
  if (form.get("intent") === "select") {
    if (!run.result || !("games" in run.result)) {
      return data({ error: "Only a schedule can be selected." }, { status: 409 });
    }
    if (!(await selectSchedule(resolved.databaseUrl, league.id, run.id))) {
      const error = `Week ${run.targetWeek} is finalized, so its selected schedule can no longer change.`;
      return data({ error }, { status: 409 });
    }
    return redirect(`/leagues/${league.id}/runs/${run.id}`);
  }
  if (!editable(run)) return data({ error: "Only a schedule of schema version 3 or later can be edited." }, { status: 409 });
  const games = run.result.games;
  let edited: typeof games;
  if (form.get("intent") === "swapGames") {
    const [a, b] = form.getAll("game").map(Number);
    if (a === undefined || b === undefined || a === b || !games[a] || !games[b]) {
      return data({ error: "Choose two different games to swap." }, { status: 400 });
    }
    edited = games.map((game, index) => ({ ...game, teams: (index === a ? games[b] : index === b ? games[a] : game)!.teams }));
  } else {
    const [a, b] = form.getAll("team").map(String);
    const playing = new Set(games.flatMap((game) => game.teams));
    if (!a || !b || a === b || !playing.has(a) || !playing.has(b)) {
      return data({ error: "Choose two different teams to swap." }, { status: 400 });
    }
    const swap = (name: string) => (name === a ? b : name === b ? a : name);
    edited = games.map((game) => ({ ...game, teams: [swap(game.teams[0]), swap(game.teams[1])] }));
  }
  let editId: string;
  try {
    editId = await createEdit(resolved.databaseUrl, run, edited, resolved.score);
  } catch (error) {
    return data({ error: `The engine could not score the edit. ${(error as Error).message}` }, { status: 502 });
  }
  return redirect(`/leagues/${league.id}/runs/${editId}`);
}

const statusText = { running: "Running", succeeded: "Schedule", infeasible: "Infeasible", failed: "Failed" } as const;

/** The engine scores only schema version 3 problems, so older Runs' schedules cannot be edited. */
const editable = (run: Run): run is Run & { result: { games: Game[] } } =>
  run.schemaVersion === "3" && !!run.result && "games" in run.result;

/** A hand edit's status is whether it keeps the Hard rules; a Run's is how its solve ended. */
const statusOf = (schedule: RunSummary & { brokenRules: string[] | null }) =>
  schedule.parentId ? (schedule.brokenRules?.length ? "Breaks hard rules" : "Hand edit") : statusText[schedule.status];

/** "Run 4" for a Run's own schedule, "Edit 7" for a hand edit. */
const scheduleName = (schedule: RunSummary) => `${schedule.parentId ? "Edit" : "Run"} ${schedule.id}`;

function Explanation({ diagnostics }: { diagnostics: Diagnostics }) {
  return (
    <ul className="explanation">
      {diagnostics.explanation.map((statement) => (
        <li key={statement}>{statement}</li>
      ))}
    </ul>
  );
}

function DiagnosticsTable({ diagnostics, caption = "Diagnostics" }: { diagnostics: Diagnostics; caption?: string }) {
  return (
    <Table.Root size="1" mt="3">
      <caption>{caption}</caption>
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
  );
}

/** A week's games as a field by timeslot grid. */
function ScheduleGrid({ problem, games, caption }: { problem: Run["problem"]; games: Game[]; caption: string }) {
  return (
    <Table.Root size="1" className="grid-table">
      <caption>{caption}</caption>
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
  );
}

export default function ReviewPage() {
  const { league, run, backtestId, seed, weekRuns, tucWeek, selection } = useLoaderData<typeof loader>();
  const matched = weekRuns.find((other) => other.id === tucWeek?.matchedRunId);
  const actionData = useActionData<typeof action>();
  usePollWhile(run.status === "running");
  const { problem, result } = run;
  const games = result && "games" in result ? result.games : null;
  // Schedules stored before schema version 3 have no score or diagnostics.
  const diagnostics = result && "diagnostics" in result ? result.diagnostics : null;
  const brokenRules = result && "brokenRules" in result ? result.brokenRules : null;
  // A hand edit's ancestors are Schedules for the same week, so weekRuns holds them all.
  const lineage = [run as RunSummary];
  for (let parent = run.parentId; parent; parent = lineage[0]!.parentId) {
    const found = weekRuns.find((other) => other.id === parent);
    if (!found) break;
    lineage.unshift(found);
  }
  return (
    <>
      <Flex align="center" gap="4" mb="4" wrap="wrap">
        <Heading as="h1" size="8">
          Week {run.targetWeek}
        </Heading>
        <span className={`stamp stamp-${brokenRules?.length ? "failed" : run.status}`}>
          {statusOf({ ...run, brokenRules })}
        </span>
        {backtestId ? (
          <Link to={`/leagues/${league.id}/backtests/${backtestId}`}>← Backtest {backtestId}, seed {seed}</Link>
        ) : (
          <Link to={`/leagues/${league.id}/generate`}>← Generate</Link>
        )}
      </Flex>
      {run.parentId ? (
        <nav aria-label="Lineage" className="panel-spaced">
          {lineage.map((schedule, index) => (
            <span key={schedule.id}>
              {index > 0 ? " → " : ""}
              {schedule.id === run.id ? (
                scheduleName(schedule)
              ) : (
                <Link to={`/leagues/${league.id}/runs/${schedule.id}`}>{scheduleName(schedule)}</Link>
              )}
            </span>
          ))}
        </nav>
      ) : null}
      <DataList.Root orientation={{ initial: "vertical", sm: "horizontal" }} mb="4" size="1">
        {(
          [
            ["Rating window", problem.ratingWindow],
            ["Timeout", `${problem.settings.timeLimitSeconds}s`],
            ["Seed", `${problem.settings.seed}${problem.settings.singleThread ? ", single thread" : ""}`],
            [
              "Built from",
              `${backtestId ? `Backtest ${backtestId}, seed ${seed}: simulated history, from ` : ""}Sync snapshot ${run.snapshotId}, schema version ${run.schemaVersion}`,
            ],
          ] as const
        ).map(([label, value]) => (
          <DataList.Item key={label}>
            <DataList.Label>{label}</DataList.Label>
            <DataList.Value>{value}</DataList.Value>
          </DataList.Item>
        ))}
      </DataList.Root>
      {games && !backtestId ? (
        selection.runId === run.id ? (
          <Text as="p" mb="4">{`The selected schedule for week ${run.targetWeek}.`}</Text>
        ) : selection.locked ? (
          <Text as="p" color="gray" mb="4">
            {`Week ${run.targetWeek} is finalized, so its selected schedule can no longer change.`}
          </Text>
        ) : !league.past ? (
          <Form method="post" className="panel-spaced">
            <input type="hidden" name="intent" value="select" />
            <Button type="submit">Mark as selected schedule</Button>
          </Form>
        ) : null
      ) : null}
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

      {brokenRules?.length ? (
        <Callout.Root color="red" role="alert" mb="4">
          <Callout.Text>This schedule breaks hard rules:</Callout.Text>
          <ul>
            {brokenRules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </Callout.Root>
      ) : null}
      {brokenRules?.length === 0 ? (
        <Text as="p" mb="4">
          This edit breaks no hard rules.
        </Text>
      ) : null}

      {games ? (
        <Panel title="Schedule" className="panel-spaced">
          <ScheduleGrid problem={problem} games={games} caption="Field by timeslot" />
        </Panel>
      ) : null}

      {result && "swaps" in result && result.swaps ? (
        <Panel title="Swaps" className="panel-spaced">
          {problem.fixedMatchups ? (
            <ScheduleGrid problem={problem} games={problem.fixedMatchups} caption="TUC's week, before the swaps" />
          ) : null}
          {result.swaps.length ? (
            <ol aria-label="Swaps">
              {result.swaps.map((swap, index) => {
                const [a, b] = swap.games.map((game) => `${game.teams[0]} vs ${game.teams[1]} (${game.timeslot}, ${game.field})`);
                return <li key={index}>{`Swap ${a} with ${b}`}</li>;
              })}
            </ol>
          ) : (
            <Text as="p">No swaps needed.</Text>
          )}
          <Text as="p" mt="3">
            {`Schedule score ${(result.scoreChange ?? 0) >= 0 ? "+" : ""}${result.scoreChange ?? 0} against TUC's week.`}
          </Text>
        </Panel>
      ) : null}

      {games && editable(run) && !league.past && !backtestId ? (
        <Panel title="Edit" className="panel-spaced">
          <Text as="p" size="2" color="gray" mb="3">
            Each swap saves a new schedule made from this one, scored by the engine. This schedule stays as it is.
          </Text>
          {actionData?.error ? (
            <Callout.Root color="red" role="alert" mb="3">
              <Callout.Text>{actionData.error}</Callout.Text>
            </Callout.Root>
          ) : null}
          <Grid columns={{ initial: "1", md: "2" }} gap="5">
            <Form method="post">
              <input type="hidden" name="intent" value="swapGames" />
              <Grid columns="2" gap="3">
                {["First game", "Second game"].map((label) => (
                  <Field label={label} key={label}>
                    <select className="select" name="game" defaultValue="">
                      <option value="">—</option>
                      {games.map((game, index) => (
                        <option key={index} value={index}>
                          {game.timeslot} {game.field}: {game.teams[0]} vs {game.teams[1]}
                        </option>
                      ))}
                    </select>
                  </Field>
                ))}
              </Grid>
              <Button type="submit" mt="3">
                Swap games
              </Button>
            </Form>
            <Form method="post">
              <input type="hidden" name="intent" value="swapTeams" />
              <Grid columns="2" gap="3">
                {["First team", "Second team"].map((label) => (
                  <Field label={label} key={label}>
                    <select className="select" name="team" defaultValue="">
                      <option value="">—</option>
                      {problem.teams.map((team) => (
                        <option key={team.name} value={team.name}>
                          {team.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                ))}
              </Grid>
              <Button type="submit" mt="3">
                Swap teams
              </Button>
            </Form>
          </Grid>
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
                    backtestId ? (
                      `Backtest ${backtestId}, seed ${seed}`
                    ) : (
                      `This ${other.parentId ? "edit" : "run"} (${other.id}${other.parentId ? ` of ${other.parentId}` : ""})`
                    )
                  ) : (
                    <>
                      <Link to={`/leagues/${league.id}/runs/${other.id}`}>{scheduleName(other)}</Link>
                      {other.parentId ? ` of ${other.parentId}` : ""}
                    </>
                  )}
                </Table.RowHeaderCell>
                <Table.Cell>{`${statusOf(other)}${other.id === selection.runId ? ", selected" : ""}`}</Table.Cell>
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
            {tucWeek?.result ? (
              <Table.Row>
                <Table.RowHeaderCell>
                  TUC{matched ? ` (matches ${scheduleName(matched)})` : tucWeek.diverged ? " (diverged)" : ""}
                </Table.RowHeaderCell>
                <Table.Cell />
                <Table.Cell className="meter">{tucWeek.result.score.value}</Table.Cell>
                {subScores.map(([key]) => (
                  <Table.Cell key={key}>{tucWeek.result!.score.subScores[key]}</Table.Cell>
                ))}
              </Table.Row>
            ) : null}
          </Table.Body>
        </Table.Root>
      </Panel>

      {tucWeek ? (
        <Panel title="TUC week" className="panel-spaced">
          <Text as="p" mb="3">
            {matched ? (
              <>
                TUC's week {tucWeek.week} matches{" "}
                {matched.id === run.id ? (
                  "this schedule"
                ) : (
                  <Link to={`/leagues/${league.id}/runs/${matched.id}`}>{scheduleName(matched)}</Link>
                )}
                .
              </>
            ) : tucWeek.diverged ? (
              <>Diverged: TUC's week {tucWeek.week} differs from every stored schedule.</>
            ) : (
              <>No schedule for week {tucWeek.week} is stored yet to compare with TUC's.</>
            )}
          </Text>
          {tucWeek.cancelled.length ? (
            <Text as="p" mb="3">
              Cancelled in TUC:{" "}
              {tucWeek.cancelled.map((game) => `${game.teams.join(" v ")} (${game.timeslot}, ${game.field})`).join(", ")}.
            </Text>
          ) : null}
          {tucWeek.result ? (
            <>
              <Explanation diagnostics={tucWeek.result.diagnostics} />
              <DiagnosticsTable diagnostics={tucWeek.result.diagnostics} caption="TUC week diagnostics" />
              {tucWeek.result.brokenRules.length ? (
                <Text as="p" mt="3">
                  It breaks hard rules: {tucWeek.result.brokenRules.join(", ")}.
                </Text>
              ) : null}
            </>
          ) : (
            <Text as="p" color="gray">
              The engine could not score it. {tucWeek.scoreError}
            </Text>
          )}
        </Panel>
      ) : null}

      {diagnostics ? (
        <Grid columns={{ initial: "1", md: "2" }} gap="5" className="panel-spaced">
          <Panel title="Explanation">
            <Explanation diagnostics={diagnostics} />
            <DiagnosticsTable diagnostics={diagnostics} />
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
