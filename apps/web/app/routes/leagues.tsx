import { Form, data, redirect, useActionData, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { leagueDefaults } from "../league-defaults";
import { LeagueSwitcher } from "../league-switcher";
import { addLeague, listLeagues, parseLeagueForm } from "../leagues.server";
import { readAuthenticated } from "../session.server";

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
    <main>
      <h1>Leagues</h1>
      <LeagueSwitcher leagues={leagues} />
      <h2>Add a league</h2>
      <Form method="post">
        <label>
          TUC league URL
          <input type="url" name="tucUrl" required />
        </label>
        <label>
          Season length (weeks)
          <input type="number" name="seasonLength" min={1} required />
        </label>
        <label>
          Teams
          <input type="number" name="teamCount" min={2} defaultValue={leagueDefaults.teamCount} />
        </label>
        <label>
          Fields
          <input type="number" name="fieldCount" min={1} defaultValue={leagueDefaults.fieldCount} />
        </label>
        <label>
          Timeslots
          <input name="timeslots" defaultValue={leagueDefaults.timeslots.join(", ")} />
        </label>
        <label>
          Blowout threshold (points)
          <input type="number" name="blowoutThreshold" min={1} defaultValue={leagueDefaults.blowoutThreshold} />
        </label>
        <label>
          Default rating window
          <input type="number" name="ratingWindow" min={1} defaultValue={leagueDefaults.ratingWindow} />
        </label>
        <label>
          <input type="checkbox" name="past" />
          Past league (completed: view only, never scheduled)
        </label>
        <button type="submit">Add league</button>
      </Form>
      {result && "error" in result ? <p role="alert">{result.error}</p> : null}
    </main>
  );
}
