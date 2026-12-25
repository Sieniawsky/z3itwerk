import { poolFor } from "./pool.server";

const migrations = import.meta.glob("../migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const lockId = 814201;

export async function prepareDatabase(databaseUrl: string): Promise<void> {
  const pool = poolFor(databaseUrl);
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [lockId]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const applied = await client.query<{ id: string }>("SELECT id FROM schema_migrations");
    const seen = new Set(applied.rows.map((row) => row.id));
    for (const [id, sql] of migrationFiles()) {
      if (seen.has(id)) continue;
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (id) VALUES ($1)", [id]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    const ready = await client.query<{ schema_version: string }>(
      "SELECT schema_version FROM app_meta WHERE id = 1",
    );
    if (ready.rows[0]?.schema_version !== "1") {
      throw new Error("Database schema is not ready");
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [lockId]).catch(() => undefined);
    client.release();
  }
}

function migrationFiles(): Array<[string, string]> {
  return Object.entries(migrations)
    .map(([file, sql]) => [file.split("/").pop() ?? file, sql] as [string, string])
    .sort(([left], [right]) => left.localeCompare(right));
}
