import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
const isTest = process.argv.includes("--test");
const target = isTest ? ".env.test" : ".env";
if (existsSync(target)) throw new Error(`${target} 已存在，未覆盖`);
const password = randomBytes(24).toString("hex");
let text = readFileSync(".env.example", "utf8")
  .replaceAll("CHANGE_WITH_ENV_INIT@", `${password}@`)
  .replace(
    "POSTGRES_PASSWORD=CHANGE_WITH_ENV_INIT",
    `POSTGRES_PASSWORD=${password}`,
  )
  .replace(
    "RUSTFS_ACCESS_KEY=CHANGE_WITH_ENV_INIT",
    `RUSTFS_ACCESS_KEY=${randomBytes(12).toString("hex")}`,
  )
  .replace(
    "RUSTFS_SECRET_KEY=CHANGE_WITH_ENV_INIT",
    `RUSTFS_SECRET_KEY=${randomBytes(32).toString("hex")}`,
  )
  .replace(
    "SEED_ADMIN_PASSWORD=CHANGE_WITH_ENV_INIT",
    `SEED_ADMIN_PASSWORD=${randomBytes(18).toString("base64url")}`,
  );
if (isTest)
  text =
    text
      .replace("hairi_erp_local", "hairi_erp_test")
      .replaceAll("55438", "55439")
      .replaceAll("59088", "59188")
      .replace("API_PORT=3188", "API_PORT=3198") +
    "\nPG_PORT=55439\nS3_PORT=59188\nS3_CONSOLE_PORT=59189\n";
writeFileSync(target, text, { mode: 0o600 });
mkdirSync("var", { recursive: true });
console.log(
  `已生成项目独立 ${target}（权限 600），管理员密码仅保存在此文件，未输出。`,
);
