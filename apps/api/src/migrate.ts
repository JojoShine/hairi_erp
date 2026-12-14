import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { pool, transaction } from "./db";
async function run() {
  await transaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('hairi_migrations'))");
    await c.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const dir = resolve(__dirname, "../migrations");
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      const sql = readFileSync(resolve(dir, file), "utf8"),
        hash = createHash("sha256").update(sql).digest("hex");
      const old = await c.query<{ checksum: string }>(
        "SELECT checksum FROM schema_migrations WHERE version=$1",
        [file],
      );
      if (old.rows[0]) {
        if (old.rows[0].checksum !== hash)
          throw new Error(`迁移校验失败: ${file}`);
        continue;
      }
      await c.query(sql);
      await c.query(
        "INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)",
        [file, hash],
      );
      console.log(`迁移完成 ${file}`);
    }
  });
}
run()
  .finally(() => pool.end())
  .catch(() => {
    console.error("迁移失败，请检查 PostgreSQL 连接和迁移文件。");
    process.exitCode = 1;
  });
