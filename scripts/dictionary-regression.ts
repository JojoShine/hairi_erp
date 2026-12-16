import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parse } from "dotenv";
import type { Master, DocumentInput } from "../apps/api/src/schema";

const env = parse(readFileSync(".env.test"));
assert.equal(
  env.COMPOSE_PROJECT_NAME,
  "hairi_erp_test",
  "Only the isolated test environment is allowed",
);
assert.equal(env.API_PORT, "3198");
const base = "http://127.0.0.1:3198/api";
const stamp = Date.now().toString(36);
const checks: string[] = [];
let token = "";
async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  status = 200,
  auth = token,
): Promise<T> {
  const res = await fetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(
    res.status,
    status,
    `${method} ${path}: unexpected HTTP ${res.status}`,
  );
  return (await res.json()) as T;
}
async function create(
  kind: Master["kind"],
  suffix: string,
  data: Master["data"] = {},
) {
  const input = {
    kind,
    code: `UI-${stamp}-${suffix}`,
    name: `独立UI回归 ${kind} ${suffix} ${stamp}`,
    active: true,
    data,
  };
  const { id } = await request<{ id: string }>(
    "/dictionary",
    "POST",
    input,
    201,
  );
  return { ...input, id };
}
async function list(kind: string, q = "") {
  return request<{ data: Master[]; total: number }>(
    `/dictionary?${new URLSearchParams({ kind, q, pageSize: "500" })}`,
  );
}
async function main() {
  token = (
    await request<{ token: string }>(
      "/auth/login",
      "POST",
      { username: "admin", password: env.SEED_ADMIN_PASSWORD },
      201,
      "",
    )
  ).token;
  const automaticName = `自动编码回归 ${stamp}`;
  const origin = (await list("customer")).data.reduce((highest, item) => {
    const match = /^C([0-9]+)$/.exec(item.code);
    const serial = BigInt(match?.[1] ?? 0);
    return serial > highest ? serial : highest;
  }, 0n);
  const automatic = await Promise.all([1, 2].map((index) =>
    request<{ id: string }>("/dictionary", "POST", { kind: "customer", name: `${automaticName} ${index}` }, 201),
  ));
  const created = (await list("customer", automaticName)).data;
  assert.deepEqual(created.map((item) => item.id).sort(), automatic.map((item) => item.id).sort());
  assert.deepEqual(created.map((item) => item.code).sort(), [1n, 2n].map((offset) => `C${(origin + offset).toString().padStart(3, "0")}`).sort());
  const original = created[0]!;
  await request(`/dictionary/${original.id}`, "PATCH", { kind: original.kind, name: `${automaticName} 已修改` });
  assert.equal((await list("customer", original.code)).data.find((item) => item.id === original.id)?.code, original.code);
  for (const item of automatic) await request(`/dictionary/${item.id}`, "DELETE");
  checks.push("Automatic codes continue the category sequence across concurrent creates and persist on edit");
  for (const kind of ["raw", "product", "tube", "supplier", "receiver", "method"] as const) {
    const name = `字典维护 ${kind} ${stamp}`;
    const spec = ["raw", "product", "tube"].includes(kind) ? `规格-${kind}-${stamp}` : undefined;
    const data = spec ? { spec } : {};
    const { id } = await request<{ id: string }>("/dictionary", "POST", { kind, name, data }, 201);
    const query = spec ?? name;
    const item = (await list(kind, query)).data.find(m => m.id === id);
    assert.ok(item?.active);
    assert.match(item.code, /^[A-Z]+\d{3,}$/);
    assert.equal(item.data.spec, spec);
    await request(`/dictionary/${id}`, "PATCH", { kind, name: name + " 已停用", data, active: false });
    const updated = (await list(kind, query)).data.find(m => m.id === id);
    assert.equal(updated?.active, false);
    assert.equal(updated?.code, item.code);
    assert.equal(updated?.name, name + " 已停用");
    await request(`/dictionary/${id}`, "DELETE");
    assert.equal((await list(kind, query)).total, 0);
  }
  checks.push("Six additional dictionary pages support automatic codes, lookup, editing, deactivation and deletion");
  for (const kind of [
    "customer",
    "logistics",
    "workshop",
    "salesperson",
    "warehouse",
  ] as const) {
    const item = await create(kind, "crud");
    assert.equal((await list(kind, item.code)).total, 1);
    const changed = {
      ...item,
      name: `${item.name} 已修改`,
      data: { contact: "测试联系人" },
    };
    const { id: _, ...body } = changed;
    await request(`/dictionary/${item.id}`, "PATCH", body);
    assert.equal((await list(kind, item.code)).data[0]?.name, changed.name);
    await request(`/dictionary/${item.id}`, "DELETE");
    assert.equal((await list(kind, item.code)).total, 0);
    await request(`/dictionary/${item.id}`, "DELETE", undefined, 404);
    checks.push(
      `${kind}: create, query, edit, confirmed deletion and repeat-delete 404`,
    );
  }
  const salesperson = await create("salesperson", "linked");
  const customer = await create("customer", "linked", {
    salespersonId: salesperson.id,
  });
  await request(`/dictionary/${salesperson.id}`, "DELETE", undefined, 409);
  checks.push(
    "A customer-to-salesperson JSON link blocks deletion before any document exists",
  );
  const logistics = await create("logistics", "linked");
  const workshop = await create("workshop", "linked");
  const warehouseName = `独立仓库 ${stamp}`;
  const { id: warehouseId } = await request<{ id: string }>("/dictionary", "POST", {
    kind: "warehouse",
    name: warehouseName,
    data: { address: "测试库区", manager: "测试库管", phone: "13800000000" },
  }, 201);
  const warehouse = (await list("warehouse", warehouseName)).data.find((item) => item.id === warehouseId);
  const product = await create("product", "plan-product");
  assert.ok(warehouse && product);
  assert.match(warehouse.code, /^W\d{3,}$/);
  assert.equal(warehouse.active, true);
  assert.equal(warehouse.data.manager, "测试库管");
  const plannedWorkshop = await create("workshop", "plan-reference");
  await request(
    "/dictionary/plans",
    "POST",
    {
      businessDate: new Date().toLocaleDateString("en-CA", {
        timeZone: "Asia/Shanghai",
      }),
      workshopId: plannedWorkshop.id,
      itemId: product.id,
      weight: 1,
    },
    201,
  );
  await request(`/dictionary/${plannedWorkshop.id}`, "DELETE", undefined, 409);
  await request(`/dictionary/${product.id}`, "DELETE", undefined, 409);
  checks.push("A production-plan reference alone blocks workshop and product deletion");
  const input: DocumentInput = {
    kind: "production",
    actualTime: new Date().toISOString(),
    businessDate: new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Shanghai",
    }),
    warehouseId: warehouse.id,
    workshopId: workshop.id,
    customerId: customer.id,
    logisticsId: logistics.id,
    salespersonId: salesperson.id,
    operator: "独立回归",
    notes: "仅独立测试环境",
    priceFlag: "unconfirmed",
    materials: [],
    tubes: [],
    requestKey: randomUUID(),
    lines: [
      {
        itemId: product.id,
        batch: `UI-${stamp}`,
        spec: "回归",
        weight: "1",
        quantity: "1",
        priceUnit: "piece",
      },
    ],
  };
  const supplier = await create("supplier", "raw-in");
  const receiver = await create("receiver", "raw-in");
  const raw = await create("raw", "raw-in");
  const material = await create("raw", "production");
  const draftProduct = await create("product", "draft");
  const tube = await create("tube", "shipment");
  const method = await create("method", "receipt");
  await request("/documents", "POST", {
    ...input, kind: "raw_in", customerId: supplier.id, receiverId: receiver.id,
    lines: [{ ...input.lines[0], itemId: raw.id }], requestKey: randomUUID(),
  }, 201);
  await request("/documents", "POST", {
    ...input, rawMaterialIds: [material.id], lines: [{ ...input.lines[0], itemId: draftProduct.id }], requestKey: randomUUID(),
  }, 201);
  await request("/documents", "POST", {
    ...input, kind: "shipment", tubes: [{ specId: tube.id, quantity: 1, unitPrice: "2" }], requestKey: randomUUID(),
  }, 201);
  await request("/finance/payments", "POST", {
    partyId: customer.id, direction: "receipt", amount: "1", method: method.name,
    businessDate: input.businessDate, requestKey: randomUUID(),
  }, 201);
  for (const item of [supplier, receiver, raw, material, draftProduct, tube, method]) {
    const blocked = await request<{ message: string }>(`/dictionary/${item.id}`, "DELETE", undefined, 409);
    assert.match(blocked.message, /停用/);
    assert.equal((await list(item.kind, item.code)).data[0]?.id, item.id);
  }
  checks.push("Draft lines, linked raw materials, suppliers, receivers, tube specs and payment methods prevent deletion");
  const document = await request<{ id: string }>(
    "/documents",
    "POST",
    input,
    201,
  );
  await request(`/documents/${document.id}/post`, "POST", {}, 201);
  for (const item of [customer, logistics, workshop, salesperson]) {
    const result = await request<{ message: string }>(
      `/dictionary/${item.id}`,
      "DELETE",
      undefined,
      409,
    );
    assert.match(result.message, /停用/);
    const { id: _, ...body } = item;
    await request(`/dictionary/${item.id}`, "PATCH", {
      ...body,
      active: false,
    });
    assert.equal((await list(item.kind, item.code)).data[0]?.active, false);
  }
  checks.push(
    "All four referenced types reject hard deletion with 409 and retain the option to deactivate",
  );
  const snapshot = await request<{ payload: { snapshots: { party: Master } } }>(
    `/documents/${document.id}`,
  );
  assert.equal(snapshot.payload.snapshots.party.name, customer.name);
  const warehouseDeletion = await request<{ message: string }>(`/dictionary/${warehouse.id}`, "DELETE", undefined, 409);
  assert.match(warehouseDeletion.message, /停用/);
  checks.push("A warehouse created with an automatic code can be used in a document and is then protected from deletion");
  await request(`/dictionary/${product.id}`, "DELETE", undefined, 409);
  const office = await create("office", "office-only");
  await request(`/dictionary/${office.id}`, "DELETE", undefined, 400);
  await request("/dictionary/not-a-uuid", "DELETE", undefined, 400);
  await request(`/dictionary/${customer.id}`, "DELETE", undefined, 401, "");
  checks.push(
    "Historical snapshots, protected master types, input validation and authentication remain protected",
  );
  const credentials: Record<string, { username: string; password: string }> =
    {};
  const scopedCustomer = await create("customer", "user-reference");
  const scopedWarehouse = await create("warehouse", "user-reference");
  for (const [name, permissions] of [
    ["readonly", ["dictionary:view", "system:view"]],
    ["warehouse", ["warehouse:view"]],
    ["scoped", ["dictionary:view", "dictionary:edit"]],
  ] as const) {
    const role = await request<{ id: string }>(
      "/system/roles",
      "POST",
      { name: `UI-${name}-${stamp}`, permissions },
      201,
    );
    const credentialsForUser = {
      username: `ui_${name}_${stamp}`,
      password: randomBytes(20).toString("base64url"),
    };
    await request(
      "/system/users",
      "POST",
      {
        ...credentialsForUser,
        name: `独立回归 ${name}`,
        roleIds: [role.id],
        active: true,
        customerIds: name === "readonly" ? [scopedCustomer.id] : [],
        warehouseIds: name === "readonly" ? [scopedWarehouse.id] : name === "scoped" ? [] : null,
        workshopIds: [],
      },
      201,
    );
    const session = await request<{ token: string }>(
      "/auth/login",
      "POST",
      credentialsForUser,
      201,
      "",
    );
    await request(
      `/dictionary/${customer.id}`,
      "DELETE",
      undefined,
      403,
      session.token,
    );
    await request(`/dictionary/${scopedWarehouse.id}`, "DELETE", undefined, 403, session.token);
    await request(`/dictionary/${supplier.id}`, "DELETE", undefined, 403, session.token);
    credentials[name] = credentialsForUser;
  }
  checks.push(
    "Real read-only, unauthorized and out-of-scope test users receive 403 when deleting",
  );
  await request(`/dictionary/${scopedCustomer.id}`, "DELETE", undefined, 409);
  await request(`/dictionary/${scopedWarehouse.id}`, "DELETE", undefined, 409);
  checks.push(
    "A user authorization-scope reference alone blocks customer and warehouse deletion",
  );
  for (let attempt = 0; attempt < 3; attempt++) {
    const item = await create("logistics", `race-${attempt}`);
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };
    const [save, remove] = await Promise.all([
      fetch(base + "/documents", {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...input,
          logisticsId: item.id,
          requestKey: randomUUID(),
        }),
      }),
      fetch(base + `/dictionary/${item.id}`, { method: "DELETE", headers }),
    ]);
    assert.ok(
      (save.status === 201 && remove.status === 409) ||
        (remove.status === 200 && save.status === 400),
      `Concurrent reference/delete must not both succeed: ${save.status}/${remove.status}`,
    );
  }
  checks.push(
    "Concurrent JSON reference creation and deletion cannot both succeed (3 races)",
  );
  mkdirSync("var/ui-feedback", { recursive: true });
  if (process.argv.includes("--browser-fixtures"))
    writeFileSync(
      "var/ui-feedback/test-credentials.json",
      JSON.stringify(credentials),
      { mode: 0o600 },
    );
  writeFileSync(
    "var/ui-feedback/dictionary-regression.json",
    JSON.stringify(
      { environment: "hairi_erp_test", checks, passed: checks.length },
      null,
      2,
    ),
  );
  console.log(
    `${checks.length} dictionary regression groups passed in hairi_erp_test; credentials were not printed`,
  );
}
main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "Dictionary regression failed",
  );
  process.exitCode = 1;
});
