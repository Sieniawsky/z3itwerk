import { Button, Callout, Checkbox, Flex, Grid, Heading, Text, TextField } from "@radix-ui/themes";
import { Form, data, redirect, useActionData, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { leagueDefaults } from "../league-defaults";
import { addLeague, listLeagues, parseLeagueForm } from "../leagues.server";
import { readAuthenticated } from "../session.server";
import { Field, Panel, Shell } from "../shell";

export async function loader(args: { request: Request }, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  return { leagues: await listLeagues(resolved.databaseUrl) };
}

export async function action(args: { request: Request }, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const config = parseLeagueForm(await args.request.formData());
  if ("error" in config) return data(config, { status: 400 });
  const id = await addLeague(resolved.databaseUrl, config);
  if (!id) return data({ error: "That TUC league has already been added." }, { status: 409 });
  return redirect(`/leagues/${id}`);
}

export default function LeaguesPage() {
  const { leagues } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return (
    <Shell leagues={leagues}>
      <Heading as="h1" size="8" mb="2">
        Leagues
      </Heading>
      <Text as="p" color="gray" mb="5">
        {leagues.length ? "Pick a league from the list, or add another from TUC." : "No leagues yet. Add one from TUC."}
        <span className="cursor" aria-hidden />
      </Text>
      <Panel title="Add a league">
        <Form method="post">
          <Grid columns={{ initial: "1", sm: "2" }} gap="4">
            <Field label="TUC league URL" wide>
              <TextField.Root type="url" name="tucUrl" required />
            </Field>
            <Field label="Season length (weeks)">
              <TextField.Root type="number" name="seasonLength" min={1} required />
            </Field>
            <Field label="Teams">
              <TextField.Root type="number" name="teamCount" min={2} defaultValue={leagueDefaults.teamCount} />
            </Field>
            <Field label="Fields">
              <TextField.Root type="number" name="fieldCount" min={1} defaultValue={leagueDefaults.fieldCount} />
            </Field>
            <Field label="Timeslots">
              <TextField.Root name="timeslots" defaultValue={leagueDefaults.timeslots.join(", ")} />
            </Field>
            <Field label="Blowout threshold (points)">
              <TextField.Root type="number" name="blowoutThreshold" min={1} defaultValue={leagueDefaults.blowoutThreshold} />
            </Field>
            <Field label="Default rating window">
              <TextField.Root type="number" name="ratingWindow" min={1} defaultValue={leagueDefaults.ratingWindow} />
            </Field>
          </Grid>
          <Text as="label" size="2" mt="4" className="check">
            <Checkbox name="past" />
            Past league (completed: view only, never scheduled)
          </Text>
          {result && "error" in result ? (
            <Callout.Root color="red" role="alert" mt="4">
              <Callout.Text>{result.error}</Callout.Text>
            </Callout.Root>
          ) : null}
          <Flex mt="4">
            <Button type="submit">Add league</Button>
          </Flex>
        </Form>
      </Panel>
    </Shell>
  );
}
