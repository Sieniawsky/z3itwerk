import type { ManualConstraint } from "@z3itwerk/schema";
import { AlertDialog, Badge, Button, Callout, Checkbox, Dialog, Flex, Grid, Heading, Text, TextField } from "@radix-ui/themes";
import { useState } from "react";
import { Form, Link, data, redirect, useActionData, useLoaderData, useNavigate } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import {
  listConstraints,
  parseConstraintForm,
  removeConstraint,
  saveConstraint,
  snapshotTeamNames,
} from "../constraints.server";
import { findLeague } from "../leagues.server";
import { bracketPopulated, createRun, failRun, latestSnapshot, listRuns, parseRunForm, playoffWeeks } from "../runs.server";
import { readAuthenticated } from "../session.server";
import { Field, Panel } from "../shell";
import { maxWeight, softGoals, weightHint } from "../soft-goals";

type Args = { request: Request; params: { leagueId?: string } };

const pastLeague = "Past leagues are read-only: Generate is unavailable.";
const notSynced = "Sync the league before generating a schedule.";

export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const snapshot = await latestSnapshot(resolved.databaseUrl, league.id);
  const constraints = await listConstraints(resolved.databaseUrl, league.id);
  const edit = new URL(args.request.url).searchParams.get("edit");
  return {
    league,
    defaultTargetWeek: snapshot?.defaultTargetWeek ?? null,
    runs: await listRuns(resolved.databaseUrl, league.id),
    teams: snapshot ? await snapshotTeamNames(resolved.databaseUrl, snapshot.id) : [],
    constraints,
    editing: constraints.find((constraint) => constraint.id === edit) ?? null,
  };
}

/** Starts a Run in the background from the league's latest Sync snapshot, then shows its Review page. */
export async function action(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  if (league.past) return data({ error: pastLeague }, { status: 403 });
  const snapshot = await latestSnapshot(resolved.databaseUrl, league.id);
  if (!snapshot) return data({ error: notSynced }, { status: 400 });
  const form = await args.request.formData();
  const intent = form.get("intent");
  if (intent === "saveConstraint" || intent === "removeConstraint") {
    const id = String(form.get("id") ?? "");
    if ((id !== "" || intent === "removeConstraint") && !/^\d+$/.test(id)) {
      return data({ error: "No such constraint." }, { status: 400 });
    }
    if (intent === "removeConstraint") {
      await removeConstraint(resolved.databaseUrl, league.id, id);
    } else {
      const teams = await snapshotTeamNames(resolved.databaseUrl, snapshot.id);
      const lastWeek = league.seasonLength - playoffWeeks;
      const parsed = parseConstraintForm(form, teams, league.timeslots, snapshot.defaultTargetWeek, lastWeek);
      if ("error" in parsed) return data(parsed, { status: 400 });
      await saveConstraint(resolved.databaseUrl, league.id, id || null, parsed.week, parsed.rule);
    }
    return redirect(`/leagues/${league.id}/generate`);
  }
  const settings = parseRunForm(form, league, snapshot.defaultTargetWeek);
  if ("error" in settings) return data(settings, { status: 400 });
  if (
    settings.targetWeek > league.seasonLength - playoffWeeks &&
    !(await bracketPopulated(resolved.databaseUrl, league, snapshot.id, settings.targetWeek))
  ) {
    return data({ error: `Week ${settings.targetWeek}: bracket not populated.` }, { status: 400 });
  }
  const runId = await createRun(resolved.databaseUrl, league, snapshot.id, settings);
  try {
    await resolved.startRun(runId);
  } catch (error) {
    await failRun(resolved.databaseUrl, runId, "The run could not be started.");
    throw error;
  }
  return redirect(`/leagues/${league.id}/runs/${runId}`);
}

const statusText = { running: "Running", succeeded: "Schedule", infeasible: "Infeasible", failed: "Failed" } as const;

export default function GeneratePage() {
  const { league, defaultTargetWeek, runs, teams, constraints, editing } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const [weights, setWeights] = useState(league.weights);
  const error = result && "error" in result ? result.error : null;
  const ready = !league.past && defaultTargetWeek !== null;
  return (
    <>
      <Heading as="h1" size="8" mb="4">
        Generate
      </Heading>
      {league.past ? (
        <Callout.Root color="gray" mb="4">
          <Callout.Text>{pastLeague}</Callout.Text>
        </Callout.Root>
      ) : defaultTargetWeek === null ? (
        <Callout.Root color="amber" mb="4">
          <Callout.Text>{notSynced}</Callout.Text>
        </Callout.Root>
      ) : null}
      {error ? (
        <Callout.Root color="red" role="alert" mb="4">
          <Callout.Text>{error}</Callout.Text>
        </Callout.Root>
      ) : null}

      <Grid columns={{ initial: "1", md: "3fr 2fr" }} gap="5">
        {ready ? (
          <Panel title="Run settings">
            <Form method="post">
              <Grid columns={{ initial: "1", xs: "3" }} gap="3">
                <Field label="Target week">
                  <TextField.Root type="number" name="targetWeek" min={1} max={league.seasonLength} defaultValue={defaultTargetWeek} />
                </Field>
                <Field label="Rating window">
                  <TextField.Root type="number" name="ratingWindow" min={1} defaultValue={league.ratingWindow} />
                </Field>
                <Field label="Timeout (seconds)">
                  <TextField.Root type="number" name="timeLimitSeconds" min={1} max={600} defaultValue={60} />
                </Field>
              </Grid>
              <fieldset className="weights">
                <legend>
                  <Text size="2" color="gray">
                    Soft goal emphasis. {weightHint}
                  </Text>
                </legend>
                {softGoals.map(([goal, label]) => (
                  <label key={goal} className="weight">
                    <Text size="2">{label}</Text>
                    <input
                      type="range"
                      name={`weight.${goal}`}
                      min={0}
                      max={maxWeight}
                      value={weights[goal]}
                      onChange={(event) => setWeights({ ...weights, [goal]: Number(event.target.value) })}
                    />
                    <output className="meter">{weights[goal]}</output>
                  </label>
                ))}
                <Button type="button" variant="ghost" size="1" mt="2" onClick={() => setWeights(league.weights)}>
                  Reset weights
                </Button>
              </fieldset>
              <Text as="label" size="2" className="check">
                <Checkbox name="singleThread" />
                Single thread (slower, but the same settings give the same schedule)
              </Text>
              <Button type="submit" size="3" mt="4" className="go">
                Generate
              </Button>
            </Form>
          </Panel>
        ) : null}

        <Flex direction="column" gap="5">
          {ready ? (
            <Panel title="Manual constraints">
              {constraints.length ? (
                <ul aria-label="Manual constraints" className="constraints">
                  {constraints.map((constraint) => (
                    <li key={constraint.id}>
                      <Text size="2">
                        <Badge variant="outline" mr="2">
                          W{constraint.week}
                        </Badge>
                        {constraint.description}
                      </Text>
                      <Flex gap="3" align="center">
                        <Link to={`/leagues/${league.id}/generate?edit=${constraint.id}`}>Edit</Link>
                        <AlertDialog.Root>
                          <AlertDialog.Trigger>
                            <Button variant="ghost" color="red" size="1">
                              Remove
                            </Button>
                          </AlertDialog.Trigger>
                          <AlertDialog.Content maxWidth="28rem">
                            <AlertDialog.Title>Remove constraint?</AlertDialog.Title>
                            <AlertDialog.Description>
                              Week {constraint.week}: {constraint.description}
                            </AlertDialog.Description>
                            <Flex gap="3" mt="4" justify="end">
                              <AlertDialog.Cancel>
                                <Button variant="soft" color="gray">
                                  Cancel
                                </Button>
                              </AlertDialog.Cancel>
                              <Form method="post">
                                <input type="hidden" name="intent" value="removeConstraint" />
                                <input type="hidden" name="id" value={constraint.id} />
                                <Button type="submit" color="red">
                                  Remove constraint
                                </Button>
                              </Form>
                            </Flex>
                          </AlertDialog.Content>
                        </AlertDialog.Root>
                      </Flex>
                    </li>
                  ))}
                </ul>
              ) : (
                <Text as="p" size="2" color="gray">
                  No manual constraints.
                </Text>
              )}
              <ConstraintDialog
                // A saved or removed constraint changes the key, which closes the dialog; an error keeps it open.
                key={`${editing?.id ?? "new"}:${constraints.map((constraint) => constraint.id + constraint.description).join()}`}
                leagueId={league.id}
                editing={editing}
                error={error}
                teams={teams}
                timeslots={league.timeslots}
                defaultWeek={defaultTargetWeek}
              />
            </Panel>
          ) : null}

          <Panel title="Runs">
            {runs.length ? (
              <ul className="runs">
                {runs.map((run) => (
                  <li key={run.id}>
                    <Link to={`/leagues/${league.id}/runs/${run.id}`}>
                      Week {run.targetWeek}: {statusText[run.status]}, {new Date(run.startedAt).toLocaleString()}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <Text as="p" size="2" color="gray">
                No runs yet.
              </Text>
            )}
          </Panel>
        </Flex>
      </Grid>
    </>
  );
}

/** Opens the constraint form in a dialog: on its own for a new constraint, or already open when `?edit=` names one. */
function ConstraintDialog(props: Parameters<typeof ConstraintForm>[0] & { leagueId: string; error: string | null }) {
  const [open, setOpen] = useState(props.editing !== null);
  const navigate = useNavigate();
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next && props.editing) navigate(`/leagues/${props.leagueId}/generate`);
      }}
    >
      <Dialog.Trigger>
        <Button variant="soft" mt="3">
          + Add constraint
        </Button>
      </Dialog.Trigger>
      <Dialog.Content maxWidth="32rem" aria-describedby={undefined}>
        <Dialog.Title>{props.editing ? "Edit constraint" : "Add constraint"}</Dialog.Title>
        {props.error ? (
          <Callout.Root color="red" mb="3">
            <Callout.Text>{props.error}</Callout.Text>
          </Callout.Root>
        ) : null}
        <ConstraintForm {...props} />
      </Dialog.Content>
    </Dialog.Root>
  );
}
const kindLabels = [
  ["unavailable", "Team unavailable at timeslots"],
  ["required", "Team required at a timeslot"],
  ["forbiddenMatchup", "Forbidden matchup"],
  ["lockedMatchup", "Locked matchup"],
  ["rematchBan", "Rematch ban within N weeks"],
  ["backToBack", "Back-to-back pair"],
] as const;

/** Adds a Manual constraint, or edits the one given. Each kind uses only the fields it needs. */
function ConstraintForm(props: {
  editing: { id: string; week: number; rule: ManualConstraint } | null;
  teams: string[];
  timeslots: string[];
  defaultWeek: number;
}) {
  const rule = props.editing?.rule;
  const team = rule && "team" in rule ? rule.team : rule && "teams" in rule ? rule.teams[0] : "";
  const other = rule && "teams" in rule ? rule.teams[1] : "";
  const chosen = rule?.type === "unavailable" ? rule.timeslots : rule?.type === "required" ? [rule.timeslot] : [];
  const teamOptions = props.teams.map((name) => (
    <option key={name} value={name}>
      {name}
    </option>
  ));
  const [kind, setKind] = useState<string>(rule?.type ?? "unavailable");
  const pair = kind === "forbiddenMatchup" || kind === "lockedMatchup" || kind === "backToBack";
  return (
    <Form method="post">
      <input type="hidden" name="intent" value="saveConstraint" />
      {props.editing ? <input type="hidden" name="id" value={props.editing.id} /> : null}
      <Grid columns="2" gap="3">
        <Field label="Kind" wide>
          <select className="select" name="type" value={kind} onChange={(event) => setKind(event.target.value)}>
            {kindLabels.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Week">
          <TextField.Root type="number" name="week" min={1} defaultValue={props.editing?.week ?? props.defaultWeek} />
        </Field>
        {kind === "rematchBan" ? (
          <Field label="Weeks (rematch ban)">
            <TextField.Root type="number" name="weeks" min={1} defaultValue={rule?.type === "rematchBan" ? rule.weeks : ""} />
          </Field>
        ) : (
          <div />
        )}
        {kind === "rematchBan" ? null : (
          <Field label="Team">
            <select className="select" name="teamA" defaultValue={team}>
              <option value="">—</option>
              {teamOptions}
            </select>
          </Field>
        )}
        {pair ? (
          <Field label="Second team">
            <select className="select" name="teamB" defaultValue={other}>
              <option value="">—</option>
              {teamOptions}
            </select>
          </Field>
        ) : null}
      </Grid>
      {kind === "unavailable" || kind === "required" ? (
        <fieldset className="slots">
          <legend>
            <Text size="2" color="gray">
              Timeslots {kind === "required" ? "(pick one)" : "(any)"}
            </Text>
          </legend>
          <Flex gap="3" wrap="wrap">
            {props.timeslots.map((slot) => (
              <Text as="label" size="2" key={slot} className="check">
                <Checkbox name="timeslot" value={slot} defaultChecked={chosen.includes(slot)} />
                {slot}
              </Text>
            ))}
          </Flex>
        </fieldset>
      ) : null}
      <Flex direction="column" gap="2" mt="3">
        <Text as="label" size="2" className="check">
          <Checkbox name="restOfSeason" defaultChecked={rule?.restOfSeason ?? false} />
          Rest of season
        </Text>
        <Text as="label" size="2" className="check">
          <Checkbox name="soft" defaultChecked={rule ? !rule.hard : false} />
          Soft (a Soft goal, weighted by the soft manual constraints slider)
        </Text>
      </Flex>
      <Flex justify="end" mt="4">
        <Button type="submit">{props.editing ? "Save constraint" : "Add constraint"}</Button>
      </Flex>
    </Form>
  );
}
