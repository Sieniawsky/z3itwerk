import { thirtyTeamProblem, parseSolveResult, type SolveResult } from "@z3itwerk/schema";
import { Form, redirect, useActionData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { readAuthenticated } from "../session.server";

export async function loader(args: { request: Request }, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  return { ready: true as const };
}

export async function action(args: { request: Request }, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  return parseSolveResult(await resolved.solve(thirtyTeamProblem));
}

export default function SchedulePage() {
  const schedule = useActionData<SolveResult>();
  const fields = unique(schedule?.games.map((game) => game.field) ?? []);
  const timeslots = unique(schedule?.games.map((game) => game.timeslot) ?? []);
  return (
    <main>
      <h1>Schedule</h1>
      <Form method="post">
        <button type="submit">Generate schedule</button>
      </Form>
      {schedule ? (
        <table>
          <caption>Field by timeslot</caption>
          <thead>
            <tr>
              <th>Time</th>
              {fields.map((field) => (
                <th key={field}>{field}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {timeslots.map((timeslot) => (
              <tr key={timeslot}>
                <th scope="row">{timeslot}</th>
                {fields.map((field) => {
                  const game = schedule.games.find(
                    (candidate) => candidate.field === field && candidate.timeslot === timeslot,
                  );
                  return <td key={field}>{game ? `${game.teams[0]} vs ${game.teams[1]}` : ""}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </main>
  );
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
