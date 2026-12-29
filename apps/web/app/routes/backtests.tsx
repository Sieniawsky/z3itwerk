import { Button, Callout, DataList, Flex, Heading, Table, Text, TextField } from "@radix-ui/themes";
import { Form, Link, data, redirect, useActionData, useLoaderData } from "react-router";
import { defaultKFactor } from "../backtest-fit";
import { backtestFit, createBacktest, defaultSeeds, failBacktest, listBacktests, parseBacktestForm } from "../backtests.server";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { findLeague } from "../leagues.server";
import { usePollWhile } from "../poll";
import { playoffWeeks } from "../runs.server";
import { readAuthenticated } from "../session.server";
import { Field, Panel } from "../shell";

type Args = { request: Request; params: { leagueId?: string } };

const activeLeague = "Only a past league can be backtested.";
const notSynced = "Sync the league before backtesting it.";

export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const fit = await backtestFit(resolved.databaseUrl, league.id);
  return {
    league,
    fit: fit ? { kFactor: fit.kFactor, marginModel: fit.marginModel } : null,
    backtests: await listBacktests(resolved.databaseUrl, league.id),
  };
}

/** Starts a Backtest of the Past league's Regular season in the background, its Seeds in parallel. */
export async function action(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  if (!league.past) return data({ error: activeLeague }, { status: 403 });
  const fit = await backtestFit(resolved.databaseUrl, league.id);
  if (!fit) return data({ error: notSynced }, { status: 400 });
  const settings = parseBacktestForm(await args.request.formData(), fit.kFactor);
  if ("error" in settings) return data(settings, { status: 400 });
  const backtestId = (await createBacktest(resolved.databaseUrl, league, settings.kFactor, settings.seeds))!;
  const seeds = Array.from({ length: settings.seeds }, (_, index) => index + 1);
  try {
    // Playoff weeks are skipped: their matchups come from brackets built by hand in TUC.
    await resolved.startBacktest(backtestId, seeds, league.seasonLength - playoffWeeks);
  } catch (error) {
    await failBacktest(resolved.databaseUrl, backtestId, "The backtest could not be started.");
    throw error;
  }
  return { started: backtestId };
}

const statusText = { running: "Running", succeeded: "Done", failed: "Failed" } as const;

export default function BacktestsPage() {
  const { league, fit, backtests } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  usePollWhile(backtests.some((backtest) => backtest.status === "running"));
  return (
    <>
      <Heading as="h1" size="8" mb="4">
        Backtest
      </Heading>
      {actionData && "error" in actionData ? (
        <Callout.Root color="red" role="alert" mb="4">
          <Callout.Text>{actionData.error}</Callout.Text>
        </Callout.Root>
      ) : null}
      {!league.past ? (
        <Callout.Root color="gray" mb="4">
          <Callout.Text>{activeLeague}</Callout.Text>
        </Callout.Root>
      ) : !fit ? (
        <Callout.Root color="amber" mb="4">
          <Callout.Text>{notSynced}</Callout.Text>
        </Callout.Root>
      ) : (
        <Panel title="New backtest" className="panel-spaced">
          <Text as="p" size="2" color="gray" mb="3">
            Replays the regular season from week-1 ratings, once per seed in parallel: the solver schedules each week from
            the seed's own simulated history, and results are drawn from Elo win probability with margins from the fitted
            model. Solves are single-threaded, so the same seeds and inputs repeat the same results unless a solve hits its time
            limit.
          </Text>
          <DataList.Root mb="3" size="1">
            <DataList.Item>
              <DataList.Label>Fitted K-factor</DataList.Label>
              <DataList.Value>
                {fit.kFactor ?? `Could not be fitted from rating points; the default is ${defaultKFactor}`}
              </DataList.Value>
            </DataList.Item>
            <DataList.Item>
              <DataList.Label>Margin model</DataList.Label>
              <DataList.Value>{describeModel(fit.marginModel)}</DataList.Value>
            </DataList.Item>
          </DataList.Root>
          <Form method="post">
            <Flex gap="3" align="end">
              <Field label="K-factor">
                <TextField.Root name="kFactor" inputMode="decimal" defaultValue={fit.kFactor ?? defaultKFactor} />
              </Field>
              <Field label="Seeds">
                <TextField.Root name="seeds" inputMode="numeric" defaultValue={defaultSeeds} />
              </Field>
              <Button type="submit">Start backtest</Button>
            </Flex>
          </Form>
        </Panel>
      )}
      {backtests.length ? (
        <Panel title="Backtests" className="panel-spaced">
          <Table.Root size="1">
            <caption>Backtests of this league</caption>
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Backtest</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>K-factor</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Seeds</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Weeks</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {backtests.map((backtest) => {
                const failed = backtest.seeds.filter((seed) => seed.status === "failed").length;
                return (
                  <Table.Row key={backtest.id}>
                    <Table.RowHeaderCell>
                      <Link to={`/leagues/${league.id}/backtests/${backtest.id}`}>Backtest {backtest.id}</Link>
                    </Table.RowHeaderCell>
                    <Table.Cell>
                      {statusText[backtest.status]}
                      {failed ? ` (${failed} of ${backtest.seeds.length} seeds failed)` : null}
                    </Table.Cell>
                    <Table.Cell>{backtest.kFactor}</Table.Cell>
                    <Table.Cell>{backtest.seeds.length}</Table.Cell>
                    <Table.Cell>
                      {backtest.seeds.reduce((sum, seed) => sum + seed.weeks, 0)} of{" "}
                      {backtest.seeds.length * backtest.regularSeasonWeeks}
                    </Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table.Root>
        </Panel>
      ) : null}
    </>
  );
}

function describeModel(model: { intercept: number; slope: number; sd: number }): string {
  const round = (value: number, digits: number) => Number(value.toFixed(digits));
  return `winning margin ${round(model.intercept, 1)} + ${round(model.slope, 3)} × rating lead, ± ${round(model.sd, 1)}`;
}
