import { Pool } from "pg";

const pools = new Map<string, Pool>();

// Kept apart from db.server.ts so the sync worker can bundle it without Vite's import.meta.glob.
export function poolFor(databaseUrl: string): Pool {
  const existing = pools.get(databaseUrl);
  if (existing) return existing;
  const host = new URL(databaseUrl).hostname;
  const local = host === "localhost" || host === "127.0.0.1";
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: local ? undefined : { rejectUnauthorized: false },
    allowExitOnIdle: true,
  });
  pools.set(databaseUrl, pool);
  return pool;
}

export function postgresUrl(database: {
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
}): string {
  const user = encodeURIComponent(database.username);
  const password = encodeURIComponent(database.password);
  return `postgres://${user}:${password}@${database.host}:${database.port}/${database.database}`;
}
