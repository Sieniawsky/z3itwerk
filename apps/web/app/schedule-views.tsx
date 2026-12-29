import { Table } from "@radix-ui/themes";
import type { Diagnostics, Game } from "@z3itwerk/schema";

export function Explanation({ diagnostics }: { diagnostics: Diagnostics }) {
  return (
    <ul className="explanation">
      {diagnostics.explanation.map((statement) => (
        <li key={statement}>{statement}</li>
      ))}
    </ul>
  );
}

export function DiagnosticsTable({ diagnostics, caption = "Diagnostics" }: { diagnostics: Diagnostics; caption?: string }) {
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
export function ScheduleGrid({ problem, games, caption }: {
  problem: { fields: string[]; timeslots: string[] };
  games: Game[];
  caption: string;
}) {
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
