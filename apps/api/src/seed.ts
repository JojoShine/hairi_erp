import { hashPassword } from "./auth";
import { env } from "./config";
import { pool, rows, transaction } from "./db";
import { permissions } from "./schema";
async function seed() {
  if (env.DEMO_SEED !== "true")
    throw new Error("演示种子需明确设置 DEMO_SEED=true");
  await transaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('hairi_seed'))");
    const initialRoles = [
      { name: "系统管理员", permissions },
      {
        name: "仓库",
        permissions: [
          "warehouse:view",
          "warehouse:create",
          "warehouse:edit",
          "warehouse:post",
          "raw:view",
          "raw:create",
          "raw:post",
          "tubes:view",
          "tubes:post",
          "attachments:view",
          "attachments:create",
        ],
      },
      {
        name: "财务",
        permissions: [
          "finance:view",
          "finance:create",
          "finance:post",
          "finance:reverse",
          "warehouse:view",
          "raw:view",
          "price:view",
          "price:edit",
          "attachments:view",
          "attachments:create",
        ],
      },
      {
        name: "管理只读",
        permissions: permissions.filter((p) => p.endsWith(":view")),
      },
    ];
    for (const role of initialRoles)
      await c.query(
        "INSERT INTO roles(name,permissions) VALUES($1,$2) ON CONFLICT(name) DO NOTHING",
        [role.name, role.permissions],
      );
    const [adminRole] = await rows<{ id: string }>(
      "SELECT id FROM roles WHERE name='系统管理员'",
      [],
      c,
    );
    await c.query(
      "INSERT INTO users(username,name,password_hash,role_ids,customer_ids,warehouse_ids,workshop_ids) VALUES($1,$2,$3,$4,null,null,null) ON CONFLICT(username) DO NOTHING",
      [
        "admin",
        "演示管理员",
        hashPassword(env.SEED_ADMIN_PASSWORD),
        [adminRole!.id],
      ],
    );
    const masters = [
      [
        "customer",
        "C001",
        "演示·海日客户",
        { contact: "张经理", phone: "13800000000", address: "演示地址" },
      ],
      [
        "supplier",
        "S001",
        "演示·原料供应商",
        { contact: "李经理", phone: "13900000000" },
      ],
      ["warehouse", "W001", "成品与原料一号仓", {}],
      ["workshop", "WS001", "纺丝一车间", { manager: "王工" }],
      [
        "logistics",
        "L001",
        "演示·顺达物流",
        { contact: "赵师傅", phone: "13700000000" },
      ],
      ["salesperson", "SP001", "演示销售员", {}],
      [
        "raw",
        "R001",
        "聚酯切片",
        { spec: "有光级", unit: "kg", threshold: "100", grade: "A" },
      ],
      [
        "product",
        "P001",
        "涤纶长丝 A",
        { spec: "150D/48F", unit: "箱", grade: "优等品" },
      ],
      [
        "product",
        "P002",
        "涤纶长丝 B",
        { spec: "100D/36F", unit: "箱", grade: "优等品" },
      ],
      ["tube", "T001", "纸筒 150 mm", { spec: "150 mm", unit: "个" }],
      [
        "office",
        "O001",
        "签字笔",
        { spec: "0.5 mm", unit: "支", threshold: "5" },
      ],
      ["method", "M001", "银行转账", {}],
      ["receiver", "RC001", "海日化工", { contact: "仓库值班员" }],
    ];
    for (const [kind, code, name, data] of masters)
      await c.query(
        "INSERT INTO masters(kind,code,name,data) VALUES($1,$2,$3,$4) ON CONFLICT(kind,code) DO NOTHING",
        [kind, code, name, data],
      );
  });
  console.log(
    "演示档案已初始化（未伪造业务流水），管理员 admin，密码见项目 .env。",
  );
}
seed()
  .finally(() => pool.end())
  .catch(() => {
    console.error("种子初始化失败，检查迁移和 DEMO_SEED 设置。");
    process.exitCode = 1;
  });
