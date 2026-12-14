import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "dotenv";
import { Pool } from "pg";
import type { Document, DocumentInput, Master } from "../apps/api/src/schema";

const env = parse(readFileSync(".env.test"));
assert.equal(env.COMPOSE_PROJECT_NAME, "hairi_erp_test");
assert.equal(env.API_PORT, "3198");
assert.notEqual(env.DATABASE_URL, parse(readFileSync(".env")).DATABASE_URL);
const pool = new Pool({ connectionString: env.DATABASE_URL });
const prefix = `PN-${Date.now().toString(36)}`;
const checks: string[] = [];
let token = "";
async function req<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
  status = method === "POST" ? 201 : 200,
  auth = token,
): Promise<T> {
  const res = await fetch(`http://127.0.0.1:3198/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${auth}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data: unknown = await res.json();
  assert.equal(
    res.status,
    status,
    `${method} ${path}: ${path.startsWith("/auth/") ? "[authentication response]" : JSON.stringify(data)}`,
  );
  return data as T;
}
function editable(doc: Document): DocumentInput {
  const {
    snapshots: _,
    total: __,
    deposit: ___,
    reason: ____,
    ...p
  } = doc.payload;
  return {
    ...p,
    lines: p.lines.map(({ normalizedUnitPrice: _, ...line }) => line),
  };
}
async function main() {
  token = (
    await req<{ token: string }>("/auth/login", {
      username: "admin",
      password: env.SEED_ADMIN_PASSWORD,
    })
  ).token;
  const create = async (
    kind: Master["kind"],
    suffix: string,
    name = `${prefix}-${suffix}`,
    spec = "档案规格",
    active = true,
  ) => {
    const p: Omit<Master, "id"> = {
      kind,
      code: `${prefix}-${suffix}`,
      name,
      active,
      data: { spec },
    };
    return { ...p, ...(await req<{ id: string }>("/dictionary", p)) };
  };
  const [warehouse, workshop, raw] = await Promise.all([
    create("warehouse", "warehouse"),
    create("workshop", "workshop"),
    create("raw", "raw"),
  ]);
  const role = await req<{ id: string }>("/system/roles", {
    name: `${prefix}-库管`,
    permissions: [
      "warehouse:view",
      "warehouse:create",
      "warehouse:edit",
      "warehouse:post",
      "raw:view",
    ],
  });
  const password = randomBytes(18).toString("base64url"),
    username = `pn_${prefix.slice(3)}`;
  await req("/system/users", {
    username,
    password,
    name: "手填货品验收",
    roleIds: [role.id],
    warehouseIds: [warehouse.id],
    workshopIds: [workshop.id],
    customerIds: [],
  });
  const operator = (
    await req<{ token: string }>("/auth/login", { username, password })
  ).token;
  let batch = 0;
  const input = (
    name = `${prefix}-全新货品`,
    spec = "录入规格",
  ): DocumentInput => ({
    kind: "production",
    businessDate: "2026-12-11",
    actualTime: "2026-12-11T08:30:00+08:00",
    warehouseId: warehouse.id,
    workshopId: workshop.id,
    operator: "手填验收",
    notes: prefix,
    priceFlag: "unconfirmed",
    requestKey: randomUUID(),
    materials: [],
    tubes: [],
    rawMaterialIds: [raw.id],
    lines: [
      {
        itemName: name,
        spec,
        batch: `${prefix}-${++batch}`,
        variety: "独立品种",
        grade: "独立等级",
        quantity: "2",
        weight: "20",
        priceUnit: "kg",
      },
    ],
  });
  const atomic = (body: DocumentInput, status = 201, auth = operator) =>
    req<Document>("/documents/production/save", body, "POST", status, auth);
  const save = (body: DocumentInput) =>
    req<Document>("/documents", body, "POST", 201, operator);
  const get = (id: string) =>
    req<Document>(`/documents/${id}`, undefined, "GET", 200, operator);
  const state = async () =>
    (
      await pool.query(
        `SELECT (SELECT count(*)::int FROM masters WHERE name LIKE $2) masters,
      (SELECT md5(COALESCE(jsonb_agg(to_jsonb(m) ORDER BY id)::text,'[]')) FROM masters m WHERE name LIKE $2) master_data,
      (SELECT count(*)::int FROM documents WHERE warehouse_id=$1) documents,
      (SELECT md5(COALESCE(jsonb_agg(payload ORDER BY id)::text,'[]')) FROM documents WHERE warehouse_id=$1) document_data,
      (SELECT count(*)::int FROM movements m JOIN documents d ON d.id=m.document_id WHERE d.warehouse_id=$1) movements,
      (SELECT count(*)::int FROM charges c JOIN documents d ON d.id=c.document_id WHERE d.warehouse_id=$1) charges,
      (SELECT count(*)::int FROM lots WHERE warehouse_id=$1) lots,
      (SELECT count(*)::int FROM audit WHERE entity_id IN (SELECT id::text FROM documents WHERE warehouse_id=$1 UNION ALL SELECT id::text FROM masters WHERE name LIKE $2)) audit`,
        [warehouse.id, `${prefix}%`],
      )
    ).rows[0];
  const noResidue = async (fn: () => Promise<unknown>) => {
    const before = await state();
    await fn();
    assert.deepEqual(await state(), before);
  };

  const body = input();
  const created = await atomic(body);
  const itemId = created.payload.lines[0]?.itemId;
  assert.ok(itemId);
  assert.equal(created.status, "posted");
  const master = (
    await pool.query<Master>("SELECT * FROM masters WHERE id=$1", [itemId])
  ).rows[0]!;
  assert.equal(master.kind, "product");
  assert.equal(master.name, body.lines[0]?.itemName);
  assert.deepEqual(master.data, { spec: "录入规格" });
  assert.match(master.code, /^AUTO-P-/);
  assert.equal(created.customer_id, null);
  assert.deepEqual(created.payload.rawMaterialIds, [raw.id]);
  assert.equal(created.payload.lines[0]?.variety, "独立品种");
  assert.equal(created.payload.lines[0]?.grade, "独立等级");
  await req(
    "/dictionary",
    { kind: "product", code: `${prefix}-forbidden`, name: "不能借此维护字典" },
    "POST",
    403,
    operator,
  );
  const once = await state();
  const replays = await Promise.all(
    Array.from({ length: 8 }, () => atomic(body)),
  );
  assert.ok(replays.every((doc) => doc.id === created.id));
  assert.deepEqual(await state(), once);
  const initialInventory = await req<{ data: { id: string; origin_id: string; weight: string; quantity: string; snapshot: { name: string } }[] }>(
    `/inventory/product?warehouseId=${warehouse.id}&pageSize=500`, undefined, "GET", 200, operator,
  );
  const initialLot = initialInventory.data.find((lot) => lot.origin_id === created.id);
  assert.ok(initialLot);
  assert.equal(Number(initialLot.weight), 20);
  assert.equal(Number(initialLot.quantity), 2);
  assert.equal(initialLot.snapshot.name, body.lines[0]?.itemName);
  const initialTrace = await req<{ origin: Document }>(`/inventory/lot/${initialLot.id}`, undefined, "GET", 200, operator);
  assert.equal(initialTrace.origin.payload.lines[0]?.itemName, body.lines[0]?.itemName);
  const repeat = await atomic(input());
  assert.equal(repeat.payload.lines[0]?.itemId, itemId);
  checks.push(
    "A scoped warehouse operator without dictionary or price rights enters a new name/spec; an internal product is created atomically, repeated batches reuse its stable ID and eight same-key retries post once",
  );

  const exact = await create(
    "product",
    "existing",
    `${prefix}-已有名称`,
    "同名规格一",
  );
  const reused = await atomic(input(exact.name, exact.data.spec));
  assert.equal(reused.payload.lines[0]?.itemId, exact.id);
  const differentSpec = await atomic(input(exact.name, "同名规格二"));
  assert.notEqual(differentSpec.payload.lines[0]?.itemId, exact.id);
  assert.equal(
    (await atomic(input(exact.name, "同名规格二"))).payload.lines[0]?.itemId,
    differentSpec.payload.lines[0]?.itemId,
  );
  const rawOnly = await create(
    "raw",
    "same-name-raw",
    `${prefix}-跨类名称`,
    "跨类规格",
  );
  const productOnly = await atomic(input(rawOnly.name, rawOnly.data.spec));
  assert.notEqual(productOnly.payload.lines[0]?.itemId, rawOnly.id);
  const [ambiguousA] = await Promise.all([
    create("product", "ambiguous-a", `${prefix}-歧义名称`, "歧义规格"),
    create("product", "ambiguous-b", `${prefix}-歧义名称`, "歧义规格"),
  ]);
  await noResidue(async () => {
    const error = await req<{ message: string }>(
      "/documents/production/save",
      input(ambiguousA.name, ambiguousA.data.spec),
      "POST",
      400,
      operator,
    );
    assert.match(error.message, /多个|歧义/);
  });
  const inactive = await create(
    "product",
    "inactive",
    `${prefix}-停用名称`,
    "停用规格",
    false,
  );
  await noResidue(async () => {
    const error = await req<{ message: string }>(
      "/documents/production/save",
      input(inactive.name, inactive.data.spec),
      "POST",
      400,
      operator,
    );
    assert.match(error.message, /停用/);
  });
  const boundDraft = await save(input(`${prefix}-绑定后停用`, "绑定规格"));
  const boundMaster = (await pool.query<Master>("SELECT * FROM masters WHERE id=$1", [boundDraft.payload.lines[0]?.itemId])).rows[0]!;
  const { id: boundId, ...boundInput } = boundMaster;
  await req(`/dictionary/${boundId}`, { ...boundInput, active: false }, "PATCH");
  assert.equal((await get(boundDraft.id)).payload.lines[0]?.itemName, `${prefix}-绑定后停用`);
  await noResidue(async () => {
    const error = await req<{ message: string }>(`/documents/${boundDraft.id}/production/save`, editable(boundDraft), "PATCH", 400, operator);
    assert.match(error.message, /停用/);
  });
  await create(
    "product",
    "inactive-duplicate",
    ambiguousA.name,
    "歧义规格",
    false,
  );
  await noResidue(() => atomic(input(ambiguousA.name, "歧义规格"), 400));
  checks.push(
    "Exact active name/spec matches reuse one product; distinct specs get distinct identities; raw-category names never merge; ambiguous or disabled matches return clear errors without writes",
  );

  const legacyBody = input();
  legacyBody.lines = [
    {
      ...legacyBody.lines[0]!,
      itemName: undefined,
      itemId: exact.id,
      spec: "旧行独立规格",
    },
  ];
  const legacy = await save(legacyBody);
  const legacyRead = await get(legacy.id);
  assert.equal(legacyRead.payload.snapshots?.item0?.name, exact.name);
  const legacyEdit = editable(legacyRead);
  legacyEdit.lines[0]!.itemName = exact.name;
  const kept = await req<Document>(
    `/documents/${legacy.id}`,
    legacyEdit,
    "PATCH",
    200,
    operator,
  );
  assert.equal(kept.payload.lines[0]?.itemId, exact.id);
  assert.equal(kept.payload.lines[0]?.spec, "旧行独立规格");
  const renamed = await req<Document>(
    `/documents/${legacy.id}/production/save`,
    {
      ...editable(kept),
      lines: [{ ...kept.payload.lines[0], itemName: `${prefix}-草稿修改名称` }],
    },
    "PATCH",
    200,
    operator,
  );
  assert.notEqual(renamed.payload.lines[0]?.itemId, exact.id);
  assert.equal(
    (await pool.query<Master>("SELECT * FROM masters WHERE id=$1", [exact.id]))
      .rows[0]?.name,
    exact.name,
  );
  await noResidue(() =>
    req(
      `/documents/${renamed.id}`,
      {
        ...editable(renamed),
        lines: [
          { ...renamed.payload.lines[0], itemName: `${prefix}-禁止修改已入库` },
        ],
      },
      "PATCH",
      409,
      operator,
    ),
  );
  await noResidue(() =>
    req(
      `/documents/${renamed.id}/production/save`,
      {
        ...editable(renamed),
        lines: [
          { ...renamed.payload.lines[0], itemName: `${prefix}-禁止修改已入库` },
        ],
      },
      "PATCH",
      409,
      operator,
    ),
  );
  const explicitLegacy = input();
  explicitLegacy.lines = [
    { ...explicitLegacy.lines[0]!, itemName: undefined, itemId: ambiguousA.id },
  ];
  assert.equal(
    (await atomic(explicitLegacy)).payload.lines[0]?.itemId,
    ambiguousA.id,
  );
  checks.push(
    "Legacy itemId requests remain valid even with independently entered specs and explicitly bound ambiguous names; reopening and editing preserve IDs until the draft name changes, never rename the master or a posted stock identity",
  );

  const frozenName = `${prefix}-原录入名称`;
  const draft = await save(input(frozenName, "原录入规格"));
  const draftId = draft.payload.lines[0]!.itemId!;
  const oldClient = editable(draft);
  delete oldClient.lines[0]!.itemName;
  const preserved = await req<Document>(
    `/documents/${draft.id}`,
    oldClient,
    "PATCH",
    200,
    operator,
  );
  assert.equal(preserved.payload.lines[0]?.itemName, frozenName);
  const mutableMaster = (
    await pool.query<Master>("SELECT * FROM masters WHERE id=$1", [draftId])
  ).rows[0]!;
  const { id: _, ...masterInput } = mutableMaster;
  await req(
    `/dictionary/${draftId}`,
    {
      ...masterInput,
      name: `${prefix}-主档已改名`,
      data: { spec: "主档已改规格" },
    },
    "PATCH",
  );
  const reopened = await get(draft.id);
  assert.equal(reopened.payload.lines[0]?.itemName, frozenName);
  const frozen = await req<Document>(
    `/documents/${draft.id}/production/save`,
    editable(reopened),
    "PATCH",
    200,
    operator,
  );
  assert.equal(frozen.payload.lines[0]?.itemId, draftId);
  assert.equal(frozen.payload.snapshots?.item0?.name, frozenName);
  const lot = (
    await pool.query<{
      id: string;
      snapshot: { name: string };
      quantity: string;
      weight: string;
    }>("SELECT * FROM lots WHERE origin_id=$1", [draft.id])
  ).rows[0]!;
  assert.equal(lot.snapshot.name, frozenName);
  assert.equal(Number(lot.weight), 20);
  assert.equal(Number(lot.quantity), 2);
  const traced = await req<{
    origin: Document;
    lot: { snapshot: { name: string } };
  }>(`/inventory/lot/${lot.id}`, undefined, "GET", 200, operator);
  assert.equal(traced.origin.payload.lines[0]?.itemName, frozenName);
  assert.equal(traced.lot.snapshot.name, frozenName);
  const listed = await req<{ data: Document[] }>(
    `/documents?kind=production&warehouseId=${warehouse.id}&pageSize=500`,
    undefined,
    "GET",
    200,
    operator,
  );
  assert.equal(
    listed.data.find((doc) => doc.id === draft.id)?.payload.lines[0]?.itemName,
    frozenName,
  );
  // Historical documents may lack item-name snapshots; the actual lot snapshot remains authoritative.
  await pool.query(
    "UPDATE documents SET payload=(payload #- '{snapshots,item0}') || jsonb_build_object('lines',(payload->'lines') #- '{0,itemName}') WHERE id=$1",
    [draft.id],
  );
  const historical = await get(draft.id);
  assert.equal(historical.production_item_names?.[0], frozenName);
  assert.notEqual(historical.payload.snapshots?.item0?.name, frozenName);
  checks.push(
    "Entered names survive master renames/spec changes and stay visible in document/list/inventory/trace snapshots; historical missing document snapshots resolve original names from the actual product lot rather than a system ID",
  );

  for (const kind of ["opening", "raw_in", "shipment"] as const)
    await noResidue(() =>
      atomic({ ...input(`${prefix}-不应创建-${kind}`), kind }, 400),
    );
  const zero = input(`${prefix}-失败不能留档案`);
  zero.lines[0]!.quantity = "0";
  await noResidue(() => atomic(zero, 400));
  const rollbackDraft = await save(input(`${prefix}-修改前草稿`));
  await noResidue(() =>
    req(
      `/documents/${rollbackDraft.id}/production/save`,
      {
        ...editable(rollbackDraft),
        lines: [
          {
            ...rollbackDraft.payload.lines[0],
            itemName: `${prefix}-修改失败不能留档案`,
            quantity: "0",
          },
        ],
      },
      "PATCH",
      400,
      operator,
    ),
  );
  assert.equal(
    (await get(rollbackDraft.id)).payload.lines[0]?.itemName,
    `${prefix}-修改前草稿`,
  );
  const missingWarehouse = {
    ...input(`${prefix}-错误仓库`),
    warehouseId: randomUUID(),
  };
  await noResidue(() => atomic(missingWarehouse, 403));
  await noResidue(() =>
    atomic({ ...input(`${prefix}-错误车间`), workshopId: randomUUID() }, 403),
  );
  const forged = input(`${prefix}-伪造绑定`);
  forged.lines[0]!.itemId = randomUUID();
  await noResidue(() => atomic(forged, 400));
  const wrongKind = input(`${prefix}-非成品绑定`);
  wrongKind.lines[0]!.itemId = raw.id;
  await noResidue(() => atomic(wrongKind, 400));
  await noResidue(() =>
    atomic(
      { ...input(`${prefix}-坏原料`), rawMaterialIds: [randomUUID()] },
      400,
    ),
  );
  const blank = input("  ");
  await noResidue(() => atomic(blank, 400));
  const absent = input();
  delete absent.lines[0]!.itemName;
  await noResidue(() => atomic(absent, 400));
  const noSpec = input(`${prefix}-无规格`, "");
  await noResidue(() => atomic(noSpec, 400));
  await noResidue(() => atomic({ ...body, requestKey: randomUUID() }, 409));
  const missingFk = input(`${prefix}-事务回滚`);
  missingFk.workshopId = randomUUID();
  await noResidue(() => atomic(missingFk, 409, token));
  checks.push(
    "Invalid posting, missing foreign keys, batch conflicts, scope violations, forged/cross-category IDs, invalid raw references, blank names and missing specs roll back internal products, documents, audit and stock together",
  );

  const concurrentName = `${prefix}-并发新名称`;
  const concurrent = await Promise.all(
    Array.from({ length: 8 }, () => atomic(input(concurrentName, "并发规格"))),
  );
  assert.equal(
    new Set(concurrent.map((doc) => doc.payload.lines[0]?.itemId)).size,
    1,
  );
  assert.equal(new Set(concurrent.map((doc) => doc.id)).size, 8);
  assert.equal(
    (
      await pool.query<{ n: number }>(
        "SELECT count(*)::int n FROM masters WHERE kind='product' AND name=$1 AND data->>'spec'=$2",
        [concurrentName, "并发规格"],
      )
    ).rows[0]?.n,
    1,
  );
  const before = await state();
  assert.equal(before.charges, 0);
  assert.equal(
    (
      await pool.query<{ n: number }>(
        "SELECT count(*)::int n FROM lots WHERE warehouse_id=$1 AND category='raw'",
        [warehouse.id],
      )
    ).rows[0]?.n,
    0,
  );
  assert.equal(
    (
      await pool.query<{ n: number }>(
        "SELECT count(*)::int n FROM material_links m JOIN documents d ON d.id=m.production_id WHERE d.warehouse_id=$1",
        [warehouse.id],
      )
    ).rows[0]?.n,
    0,
  );
  assert.deepEqual((await get(concurrent[0]!.id)).payload.rawMaterialIds, [
    raw.id,
  ]);
  checks.push(
    "Eight concurrent independent receipts create one product master and one product movement per receipt; direct raw selections persist without raw stock, old issue allocations or sales charges",
  );
  writeFileSync(
    "var/acceptance/production-name-regression.json",
    JSON.stringify({ prefix, checks }, null, 2),
  );
  console.log(
    `${checks.length} production manual-name regression groups passed`,
  );
}
main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
