import { Pool, PoolClient, QueryResultRow, types } from "pg";
import { AsyncLocalStorage } from "node:async_hooks";
import type { LunarYear } from "./schema";
import { env } from "./config";
types.setTypeParser(1082, (value) => value);
export const pool = new Pool({ connectionString: env.DATABASE_URL, max: 15 });
const annualClient = new AsyncLocalStorage<PoolClient>();

export async function annualRead<T>(year: LunarYear, read: () => Promise<T>) {
  return readSnapshot(async (client) => {
    await client.query("SET LOCAL search_path TO annual, public");
    await client.query(
      "SELECT set_config('hairi.year_start',$1,true),set_config('hairi.year_end',$2,true)",
      [year.start, year.end],
    );
    return annualClient.run(client, read);
  });
}

export async function readSnapshot<T>(read: (client: PoolClient) => Promise<T>) {
  const current = annualClient.getStore();
  if (current) return read(current);
  return transaction(async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    return read(client);
  });
}
export async function rows<T extends QueryResultRow>(
  sql: string,
  values: unknown[] = [],
  client: Pool | PoolClient = pool,
): Promise<T[]> {
  const connection = client === pool ? annualClient.getStore() ?? pool : client;
  return (await connection.query<T>(sql, values)).rows;
}
export async function transaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      if (
        error instanceof Error &&
        "code" in error &&
        ["40001", "40P01"].includes(String(error.code)) &&
        attempt < 2
      )
        continue;
      throw error;
    } finally {
      client.release();
    }
  }
}
export async function audit(
  client: Pool | PoolClient,
  userId: string,
  action: string,
  entityId: string,
  details: object = {},
) {
  await client.query(
    "INSERT INTO audit(user_id,action,entity_id,details) VALUES($1,$2,$3,$4)",
    [userId, action, entityId, details],
  );
}
