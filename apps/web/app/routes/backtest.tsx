import { Callout, Heading, Table, Text } from "@radix-ui/themes";
import { Link, data, redirect, useLoaderData } from "react-router";
import { backtestReport, type BacktestReport } from "../backtests.server";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { findLeague } from "../leagues.server";
import { usePollWhile } from "../poll";
import { readAuthenticated } from "../session.server";
import { Panel } from "../shell";

type Args = { request: Request; params: { leagueId?: string; backtestId?: string } };

export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const report = await backtestReport(resolved.databaseUrl, league, args.params.backtestId ?? "", resolved.score);
  if (!report) throw data("Backtest not found", { status: 404 });
  return { league, ...report };
}

const statusText = { running: "Running", succeeded: "Done", failed: "Failed" } as const;

/** Rates as percentages, everything else to one decimal. */
function format(metric: BacktestReport["rows"][number]["metric"], value: number | null): string {
  if (value === null) return "·";
  return metric === "blowoutRate" ? `${(value * 100).toFixed(1)}%` : value.toFixed(1);
}

export default function BacktestPage() {
  const { league, backtest, seedsCounted, rows, suggestedThreshold } = useLoaderData<typeof loader>();
  usePollWhile(backtest.status === "running");
  return (
    <>
      <Text as="p" size="2" mb="2">
        <Link to={`/leagues/${league.id}/backtests`}>← Backtests</Link>
      </Text>
      <Heading as="h1" size="8" mb="4">
        Backtest {backtest.id}
      </Heading>
      <Panel title="Seeds" className="panel-spaced">
        <Table.Root size="1">
          <caption>Seeds of backtest {backtest.id}</caption>
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Seed</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Weeks</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Fairness</Table.ColumnHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {backtest.seeds.map((seed) => {
              const base = `/leagues/${league.id}/backtests/${backtest.id}/seeds/${seed.seed}`;
              return (
                <Table.Row key={seed.seed}>
                  <Table.RowHeaderCell>Seed {seed.seed}</Table.RowHeaderCell>
                  <Table.Cell>
                    {statusText[seed.status]}
                    {seed.error ? `: ${seed.error}` : null}
                  </Table.Cell>
                  <Table.Cell>
                    {Array.from({ length: seed.weeks }, (_, index) => (
                      <span key={index}>
                        {index ? " " : ""}
                        <Link to={`${base}/weeks/${index + 1}`} aria-label={`Seed ${seed.seed} week ${index + 1}`}>
                          W{index + 1}
                        </Link>
                      </span>
                    ))}
                    {` (${seed.weeks} of ${backtest.regularSeasonWeeks})`}
                  </Table.Cell>
                  <Table.Cell>
                    <Link to={`${base}/fairness`} aria-label={`Seed ${seed.seed} fairness`}>
                      Fairness
                    </Link>
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table.Root>
      </Panel>
      <Panel title="Report" className="panel-spaced">
        {seedsCounted ? (
          <>
            <Text as="p" size="2" color="gray" mb="3">
              Across the {seedsCounted} of {backtest.seeds.length} seeds that finished, next to the real TUC regular season
              scored the same way. Spread is the standard deviation and range across seeds; the weekly schedule score
              spreads every week of every seed.
            </Text>
            <Table.Root size="1">
              <caption>Backtest {backtest.id} compared with the real season</caption>
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Metric</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Mean</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Spread</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Real season</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {rows.map((row) => (
                  <Table.Row key={row.metric}>
                    <Table.RowHeaderCell>{row.label}</Table.RowHeaderCell>
                    <Table.Cell>{format(row.metric, row.seeds?.mean ?? null)}</Table.Cell>
                    <Table.Cell>
                      {row.seeds
                        ? `± ${format(row.metric, row.seeds.sd)} (${format(row.metric, row.seeds.min)}–${format(row.metric, row.seeds.max)})`
                        : "·"}
                    </Table.Cell>
                    <Table.Cell>{format(row.metric, row.real)}</Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Root>
            {suggestedThreshold === null ? null : (
              <Text as="p" size="2" mt="3">
                Suggested score threshold: {suggestedThreshold.toFixed(1)}, the 25th percentile of the weekly schedule
                scores. Accept it in an active league's settings at the same night and venue.
              </Text>
            )}
          </>
        ) : (
          <Callout.Root color="gray">
            <Callout.Text>
              {backtest.status === "running" ? "The report appears once a seed finishes." : "No seed finished, so there is no report."}
            </Callout.Text>
          </Callout.Root>
        )}
      </Panel>
    </>
  );
}
