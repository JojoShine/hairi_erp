import { config } from "dotenv";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
config({ path: process.env.ERP_ENV_FILE ?? ".env", quiet: true });
const envFile = process.env.ERP_ENV_FILE ?? ".env";
const compose = ["compose", "--env-file", envFile, "exec", "-T", "postgres"];
const user = process.env.POSTGRES_USER,
  db = process.env.POSTGRES_DB;
if (!user || !db) throw new Error("缺少项目 PostgreSQL 环境变量");
function docker(args, input) {
  const result = spawnSync("docker", [...compose, ...args], {
    input,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0)
    throw new Error(
      `数据库备份/恢复命令失败：${result.stderr.toString().slice(0, 500)}`,
    );
  return result.stdout;
}
mkdirSync("var/backups", { recursive: true });
const archive = docker(["pg_dump", "-U", user, "-d", db, "-Fc"]);
const path = `var/backups/${Date.now()}.dump`;
writeFileSync(path, archive, { mode: 0o600 });
console.log(`备份完成 ${path}`);
if (process.argv.includes("--verify")) {
  const target = `hairi_restore_${Date.now()}`;
  docker([
    "psql",
    "-U",
    user,
    "-d",
    db,
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `CREATE DATABASE ${target}`,
  ]);
  try {
    docker(
      ["pg_restore", "-U", user, "-d", target, "--exit-on-error"],
      archive,
    );
    const sql =
      "SELECT json_build_object('documents',(SELECT count(*) FROM documents),'movements',(SELECT count(*) FROM movements),'charges',(SELECT count(*) FROM charges),'attachments',(SELECT count(*) FROM attachments))::text";
    const original = docker(["psql", "-U", user, "-d", db, "-At", "-c", sql])
      .toString()
      .trim();
    const restored = docker([
      "psql",
      "-U",
      user,
      "-d",
      target,
      "-At",
      "-c",
      sql,
    ])
      .toString()
      .trim();
    if (original !== restored) throw new Error("恢复后的业务记录数不一致");
    writeFileSync(
      "var/backup-verification.json",
      JSON.stringify(
        {
          time: new Date().toISOString(),
          path,
          counts: JSON.parse(restored),
          scope:
            "PostgreSQL only; RustFS object data is not included in pg_dump",
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    console.log(`恢复校验通过：${restored}`);
  } finally {
    docker([
      "psql",
      "-U",
      user,
      "-d",
      db,
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `DROP DATABASE ${target}`,
    ]);
  }
}
