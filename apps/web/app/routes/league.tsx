import { AlertDialog, Button, Callout, DataList, Flex, Grid, Heading, Link as Anchor, Table, Text, TextField } from "@radix-ui/themes";
import { Form, Link, data, redirect, useActionData, useLoaderData } from "react-router";
import { suggestThreshold } from "../backtests.server";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import {
  findLeague,
  leagueFields,
  markPast,
  parseDefaultsForm,
  parsePinsForm,
  parseThresholdForm,
  saveDefaultWeights,
  saveLeagueDefaults,
  savePlayoffPins,
  saveScoreThreshold,
} from "../leagues.server";
import { pipelineStatus, rerunPipeline } from "../pipeline.server";
import { ordinal } from "../ordinal";
import { usePollWhile } from "../poll";
import { latestSnapshot } from "../runs.server";
import { beginSync, finishSync, latestSync, snapshots, type SnapshotDiff } from "../sync.server";
import { readAuthenticated } from "../session.server";
import { Field, Panel } from "../shell";
import { maxWeight, readWeights, softGoals, weightHint } from "../soft-goals";

type Args = { request: Request; params: { leagueId?: string } };

export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  return {
    league,
    fields: await leagueFields(resolved.databaseUrl, league.id),
    latestSync: await latestSync(resolved.databaseUrl, league.id),
    snapshots: await snapshots(resolved.databaseUrl, league.id),
    pipeline: await pipelineStatus(resolved.databaseUrl, league.id),
    suggestedThreshold: league.past ? null : await suggestThreshold(resolved.databaseUrl, league.id),
  };
}

export async function action(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const form = await args.request.formData();
  const intent = form.get("intent");
  if (intent === "markPast") {
    await markPast(resolved.databaseUrl, league.id);
    return { markedPast: true };
  }
  if (intent === "rerun") {
    if (!(await rerunPipeline(resolved.databaseUrl, league.id))) {
      return data({ error: "Only a stopped pipeline can be re-run." }, { status: 409 });
    }
    await resolved.startCheck(league.id);
    return { rerun: true };
  }
  if (intent === "savePins" || intent === "saveWeights" || intent === "saveThreshold" || intent === "saveDefaults") {
    if (league.past) return data({ error: "A past league is read-only." }, { status: 409 });
    if (intent === "saveThreshold") {
      const threshold = parseThresholdForm(form);
      if ("error" in threshold) return data(threshold, { status: 400 });
      await saveScoreThreshold(resolved.databaseUrl, league.id, threshold.scoreThreshold);
    } else if (intent === "saveDefaults") {
      const defaults = parseDefaultsForm(form);
      if ("error" in defaults) return data(defaults, { status: 400 });
      await saveLeagueDefaults(resolved.databaseUrl, league.id, defaults);
    } else if (intent === "savePins") {
      const fields = (await leagueFields(resolved.databaseUrl, league.id)).map((field) => field.name);
      const pins = parsePinsForm(form, league, fields);
      if ("error" in pins) return data(pins, { status: 400 });
      await savePlayoffPins(resolved.databaseUrl, league.id, pins);
    } else {
      const weights = readWeights(form, league.weights);
      if ("error" in weights) return data(weights, { status: 400 });
      await saveDefaultWeights(resolved.databaseUrl, league.id, weights);
    }
    return { saved: intent };
  }
  if (league.past && (await latestSnapshot(resolved.databaseUrl, league.id))) {
    return data({ error: "A past league syncs once and is then read-only." }, { status: 409 });
  }
  const syncId = await beginSync(resolved.databaseUrl, league.id);
  if (!syncId) return data({ error: "A sync is already running for this league." }, { status: 409 });
  try {
    await resolved.startSync(syncId);
  } catch (error) {
    // Otherwise the sync would block the league until it went stale.
    await finishSync(resolved.databaseUrl, syncId, "failed", "The sync could not be started.");
    throw error;
  }
  return { started: syncId };
}

const statusText = {
  running: "Sync in progress…",
  succeeded: "Last sync succeeded.",
  failed: "Last sync failed.",
  login_required: "Login required: TUC rejected the stored credentials. Update them, then sync again.",
} as const;

const pipelineText = {
  watching: "waiting for every score.",
  finalized: "finalized.",
  stopped: "stopped.",
  bracket: "waiting for bracket.",
} as const;

function describeDiff(diff: SnapshotDiff): string {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts = [
    diff.gamesScored && count(diff.gamesScored, "game scored", "games scored"),
    diff.scoresCorrected && count(diff.scoresCorrected, "score corrected", "scores corrected"),
    diff.ratingsChanged && count(diff.ratingsChanged, "rating changed", "ratings changed"),
    diff.gamesAdded && count(diff.gamesAdded, "game added", "games added"),
    diff.gamesRemoved && count(diff.gamesRemoved, "game removed", "games removed"),
    diff.gamesCancelled && count(diff.gamesCancelled, "game cancelled", "games cancelled"),
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "No changes";
}

export default function LeaguePage() {
  const { league, fields, latestSync, snapshots, pipeline, suggestedThreshold } = useLoaderData<typeof loader>();
  const fieldNames = fields.map((field) => field.name);
  const result = useActionData<typeof action>();
  const running = latestSync?.status === "running";
  usePollWhile(running);

  return (
    <>
      <Heading as="h1" size="8" mb="4">
        Overview
      </Heading>
      {league.past ? (
        <Callout.Root color="gray" mb="4">
          <Callout.Text>Past league: read-only. Schedules, fairness and scores can be viewed, but not generated.</Callout.Text>
        </Callout.Root>
      ) : null}
      {result && "error" in result ? (
        <Callout.Root color="red" role="alert" mb="4">
          <Callout.Text>{result.error}</Callout.Text>
        </Callout.Root>
      ) : null}
      <Grid columns={{ initial: "1", md: "2" }} gap="5">
        <Panel title="League">
          <DataList.Root>
            <DataList.Item>
              <DataList.Label>TUC</DataList.Label>
              <DataList.Value>
                <Anchor href={league.tucUrl} className="break">
                  {league.tucUrl}
                </Anchor>
              </DataList.Value>
            </DataList.Item>
            {(
              [
                ["Teams", league.teamCount],
                ["Fields", fieldNames.length ? fieldNames.join(", ") : league.fieldCount],
                ["Timeslots", league.timeslots.join(", ")],
                ["Season length", `${league.seasonLength} weeks`],
                ...(league.past
                  ? ([
                      ["Blowout threshold", `${league.blowoutThreshold} points`],
                      ["Default rating window", league.ratingWindow],
                    ] as const)
                  : []),
              ] as const
            ).map(([label, value]) => (
              <DataList.Item key={label}>
                <DataList.Label>{label}</DataList.Label>
                <DataList.Value>{value}</DataList.Value>
              </DataList.Item>
            ))}
          </DataList.Root>
          {league.past ? null : (
            <Form method="post">
              <input type="hidden" name="intent" value="saveDefaults" />
              {/* key: a save remounts the inputs with the stored values. */}
              <Flex gap="3" align="end" mt="4" wrap="wrap" key={`${league.ratingWindow}-${league.blowoutThreshold}`}>
                <Field label="Default rating window">
                  <TextField.Root type="number" name="ratingWindow" min={1} step={1} required defaultValue={league.ratingWindow} />
                </Field>
                <Field label="Blowout threshold (points)">
                  <TextField.Root
                    type="number"
                    name="blowoutThreshold"
                    min={1}
                    step={1}
                    required
                    defaultValue={league.blowoutThreshold}
                  />
                </Field>
                <Button type="submit">Save defaults</Button>
              </Flex>
            </Form>
          )}
          {league.past ? null : (
            <AlertDialog.Root>
              <AlertDialog.Trigger>
                <Button variant="outline" color="red" mt="4">
                  Mark as past
                </Button>
              </AlertDialog.Trigger>
              <AlertDialog.Content maxWidth="28rem">
                <AlertDialog.Title>Mark as past?</AlertDialog.Title>
                <AlertDialog.Description>
                  A past league is read-only for good: no more Generate, pins or weights.
                </AlertDialog.Description>
                <Flex gap="3" mt="4" justify="end">
                  <AlertDialog.Cancel>
                    <Button variant="soft" color="gray">
                      Cancel
                    </Button>
                  </AlertDialog.Cancel>
                  <Form method="post">
                    <input type="hidden" name="intent" value="markPast" />
                    <Button type="submit" color="red">
                      Yes, mark as past
                    </Button>
                  </Form>
                </Flex>
              </AlertDialog.Content>
            </AlertDialog.Root>
          )}
        </Panel>

        <Panel title="Sync">
          {latestSync ? (
            <Text as="p" role="status" className={running ? "blink" : undefined}>
              {statusText[latestSync.status]}
              {latestSync.finishedAt ? ` Finished ${new Date(latestSync.finishedAt).toLocaleString()}.` : null}
              {latestSync.status === "failed" && latestSync.error ? ` ${latestSync.error}` : null}
            </Text>
          ) : (
            <Text as="p" role="status">
              Not synced yet.
            </Text>
          )}
          {league.past && snapshots.length ? null : (
            <Form method="post">
              <Button type="submit" disabled={running} mt="4">
                Sync from TUC
              </Button>
            </Form>
          )}
        </Panel>

        {league.past ? null : (
          <Panel title="Automatic pipeline">
            <Text as="p" size="2" color="gray">
              Syncs every 3 hours from the morning after game night until the week is finalized, and before a playoff
              week until its bracket is populated, and emails you about any issue.
            </Text>
            <Text as="p" role="status" mt="2">
              {pipeline
                ? `Week ${pipeline.week}: ${pipelineText[pipeline.status]}${pipeline.reason ? ` ${pipeline.reason}` : ""}`
                : "No played week watched yet."}
            </Text>
            {pipeline?.status === "stopped" ? (
              <Form method="post">
                <input type="hidden" name="intent" value="rerun" />
                <Button type="submit" mt="4">
                  Re-run
                </Button>
              </Form>
            ) : null}
          </Panel>
        )}

        {league.past ? null : (
          <Panel title="Score threshold">
            <Text as="p" size="2" color="gray">
              The run batch email flags a best schedule score below it.
            </Text>
            <Form method="post">
              <input type="hidden" name="intent" value="saveThreshold" />
              {/* key: a save remounts the input with the stored value. */}
              <Flex gap="3" align="center" mt="2" key={league.scoreThreshold ?? ""}>
                <TextField.Root
                  type="number"
                  name="scoreThreshold"
                  aria-label="Score threshold"
                  min={0}
                  max={100}
                  step="any"
                  placeholder="None"
                  defaultValue={league.scoreThreshold ?? ""}
                />
                <Button type="submit">Save threshold</Button>
              </Flex>
            </Form>
            {suggestedThreshold ? (
              <Form method="post">
                <input type="hidden" name="intent" value="saveThreshold" />
                <input type="hidden" name="scoreThreshold" value={suggestedThreshold.value} />
                <Flex gap="3" align="center" mt="3">
                  <Text size="2">
                    Suggested: {suggestedThreshold.value.toFixed(1)}, from{" "}
                    <Link to={`/leagues/${suggestedThreshold.leagueId}/backtests/${suggestedThreshold.backtestId}`}>
                      Backtest {suggestedThreshold.backtestId}
                    </Link>{" "}
                    of {suggestedThreshold.leagueName ?? "a past league"}.
                  </Text>
                  <Button type="submit" variant="soft">
                    Accept {suggestedThreshold.value.toFixed(1)}
                  </Button>
                </Flex>
              </Form>
            ) : (
              <Text as="p" size="2" color="gray" mt="3">
                No suggestion yet: backtest a past league at the same night and venue.
              </Text>
            )}
          </Panel>
        )}

        <Panel title="Default Soft goal weights">
          <Form method="post">
            <input type="hidden" name="intent" value="saveWeights" />
            {/* key: a save remounts the inputs with the stored values. */}
            <fieldset disabled={league.past} key={JSON.stringify(league.weights)}>
              <legend>
                <Text size="2" color="gray">
                  Where Generate's sliders start, 0 to {maxWeight}. {weightHint}
                </Text>
              </legend>
              <Grid columns="1fr 5rem" gapX="3" gapY="2" align="center" mt="2">
                {softGoals.map(([goal, label]) => (
                  <div key={goal} className="contents">
                    <label htmlFor={`weight-${goal}`}>
                      <Text size="2">{label}</Text>
                    </label>
                    <TextField.Root
                      id={`weight-${goal}`}
                      type="number"
                      name={`weight.${goal}`}
                      min={0}
                      max={maxWeight}
                      step={1}
                      required
                      defaultValue={league.weights[goal]}
                    />
                  </div>
                ))}
              </Grid>
              <Button type="submit" mt="4">
                Save weights
              </Button>
            </fieldset>
          </Form>
        </Panel>

        <Panel title="Playoff pins">
          <Text as="p" size="2" color="gray">
            Each pin fixes a placement game of the final playoff week to a field and timeslot.
          </Text>
          {fieldNames.length ? null : (
            <Text as="p" size="2" color="amber">
              Sync the league to edit its pins: field names come from TUC.
            </Text>
          )}
          <Form method="post">
            <input type="hidden" name="intent" value="savePins" />
            <fieldset disabled={league.past || !fieldNames.length} key={JSON.stringify(league.playoffPins)}>
              <Table.Root size="1" mt="2">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Placement game</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>Field</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>Timeslot</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {/* The last, blank row adds a pin; blanking a row removes its pin. */}
                  {[...league.playoffPins, { placement: "", field: "", timeslot: "" }].map((pin, index) => (
                    <Table.Row key={index}>
                      <Table.Cell>
                        <TextField.Root
                          type="number"
                          name="placement"
                          min={1}
                          max={league.teamCount}
                          aria-label={
                            typeof pin.placement === "number" ? `${ordinal(pin.placement)} place game` : "New pin's placement"
                          }
                          defaultValue={pin.placement}
                        />
                      </Table.Cell>
                      <Table.Cell>
                        <select className="select" name="field" aria-label="Field" defaultValue={pin.field}>
                          <option value="" />
                          {[...new Set([...fieldNames, ...(pin.field ? [pin.field] : [])])].map((name) => (
                            <option key={name}>{name}</option>
                          ))}
                        </select>
                      </Table.Cell>
                      <Table.Cell>
                        <select className="select" name="timeslot" aria-label="Timeslot" defaultValue={pin.timeslot}>
                          <option value="" />
                          {league.timeslots.map((slot) => (
                            <option key={slot}>{slot}</option>
                          ))}
                        </select>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Root>
              <Button type="submit" mt="4">
                Save pins
              </Button>
            </fieldset>
          </Form>
        </Panel>
      </Grid>

      <Panel title="Sync snapshots" className="panel-spaced">
        {snapshots.length ? (
          <Table.Root size="1">
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Captured</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Teams</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Games</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Played</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Cancelled</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Changes since previous</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {snapshots.map((snapshot) => (
                <Table.Row key={snapshot.id}>
                  <Table.Cell>{new Date(snapshot.capturedAt).toLocaleString()}</Table.Cell>
                  <Table.Cell>{snapshot.teamCount}</Table.Cell>
                  <Table.Cell>{snapshot.gameCount}</Table.Cell>
                  <Table.Cell>{snapshot.playedCount}</Table.Cell>
                  <Table.Cell>{snapshot.cancelledCount}</Table.Cell>
                  <Table.Cell>{snapshot.diff ? describeDiff(snapshot.diff) : "First snapshot"}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        ) : (
          <Text as="p" color="gray">
            No snapshots yet.
          </Text>
        )}
      </Panel>
    </>
  );
}
