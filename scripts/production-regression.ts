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
const base = "http://127.0.0.1:3198/api";
const stamp = Date.now().toString(36),
  checks: string[] = [];
let token = "";
async function req<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
  status = method === "POST" ? 201 : 200,
  auth = token,
): Promise<T> {
  const res = await fetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${auth}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result: unknown = await res.json();
  assert.equal(
    res.status,
    status,
    `${method} ${path}: ${path.startsWith("/auth/") ? "[authentication response]" : JSON.stringify(result)}`,
  );
  return result as T;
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
    suffix: string = kind,
    active = true,
  ) => {
    const p: Omit<Master, "id"> = {
      kind,
      code: `PROD-${stamp}-${suffix}`,
      name: `生产验收 ${suffix}`,
      active,
      data: { spec: `${suffix} 规格`, variety: "验收品种", grade: "A" },
    };
    const result = await req<{ id: string }>("/dictionary", p);
    return { ...p, id: result.id };
  };
  const [warehouse, workshop, rawA, rawB, archived, product, supplier] =
    await Promise.all([
      create("warehouse"),
      create("workshop"),
      create("raw", "rawA"),
      create("raw", "rawB"),
      create("raw", "archived", false),
      create("product"),
      create("supplier"),
    ]);
  let n = 0;
  const input = (extra: Partial<DocumentInput> = {}): DocumentInput => ({
    kind: "production",
    businessDate: "2026-12-11",
    actualTime: "2026-12-11T09:02:03+08:00",
    warehouseId: warehouse.id,
    workshopId: workshop.id,
    operator: "生产验收操作员",
    notes: stamp,
    requestKey: randomUUID(),
    tubes: [],
    materials: [],
    priceFlag: "unconfirmed",
    lines: [
      {
        itemId: product.id,
        batch: `PROD-${stamp}-${++n}`,
        spec: "录入成品规格",
        variety: "录入品种",
        grade: "A",
        gross: "105",
        tare: "5",
        weight: "100",
        quantity: "10",
        priceUnit: "kg",
      },
    ],
    ...extra,
  });
  const save = (p: DocumentInput, status = 201, auth = token) =>
    req<Document>("/documents", p, "POST", status, auth);
  const post = (id: string, status = 201, auth = token) =>
    req<Document>(`/documents/${id}/post`, {}, "POST", status, auth);
  const get = (id: string, auth = token) =>
    req<Document>(`/documents/${id}`, undefined, "GET", 200, auth);
  const edit = (
    doc: Document,
    patch: Partial<DocumentInput> = {},
    status = 200,
  ) => {
    const {
      snapshots: _,
      total: __,
      deposit: ___,
      reason: ____,
      ...p
    } = doc.payload;
    return req<Document>(
      `/documents/${doc.id}`,
      { ...p, ...patch },
      "PATCH",
      status,
    );
  };
  const state = async () =>
    (
      await pool.query(
        `SELECT (SELECT count(*)::int FROM documents WHERE warehouse_id=$1) documents,
     (SELECT count(*)::int FROM lots WHERE warehouse_id=$1) lots,
     (SELECT count(*)::int FROM movements m JOIN documents d ON d.id=m.document_id WHERE d.warehouse_id=$1) movements,
     (SELECT count(*)::int FROM charges c JOIN documents d ON d.id=c.document_id WHERE d.warehouse_id=$1) charges,
     (SELECT count(*)::int FROM material_links m JOIN documents d ON d.id=m.production_id WHERE d.warehouse_id=$1) links,
     (SELECT count(*)::int FROM audit a JOIN documents d ON d.id::text=a.entity_id WHERE d.warehouse_id=$1) audit`,
        [warehouse.id],
      )
    ).rows[0];
  const noResidue = async (fn: () => Promise<unknown>) => {
    const before = await state();
    await fn();
    assert.deepEqual(await state(), before);
  };
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM documents WHERE warehouse_id=$1 AND kind='raw_out'",
        [warehouse.id],
      )
    ).rows[0].n,
    0,
  );
  const body = input({ rawMaterialIds: [rawA.id, rawB.id] });
  const draft = await save(body);
  assert.equal(draft.status, "draft");
  assert.equal(draft.customer_id, null);
  assert.equal(draft.payload.salespersonId, undefined);
  assert.deepEqual(draft.payload.tubes, []);
  assert.deepEqual(draft.payload.rawMaterialIds, [rawA.id, rawB.id]);
  assert.deepEqual(
    draft.raw_materials?.map((m) => m?.id),
    [rawA.id, rawB.id],
  );
  assert.deepEqual(draft.payload.materials, []);
  assert.equal(draft.payload.snapshots?.item0?.name, product.name);
  assert.deepEqual(
    (await get(draft.id)).raw_materials?.map((m) => m?.name),
    [rawA.name, rawB.name],
  );
  const edited = await edit(draft, {
    rawMaterialIds: [rawB.id, rawA.id],
    notes: "重开后修改",
  });
  assert.deepEqual((await get(edited.id)).payload.rawMaterialIds, [
    rawB.id,
    rawA.id,
  ]);
  await noResidue(() => edit(edited, { rawMaterialIds: [product.id] }, 400));
  assert.deepEqual((await get(edited.id)).payload.rawMaterialIds, [rawB.id, rawA.id]);
  const listed = await req<{ data: Document[] }>(
    `/documents?kind=production&warehouseId=${warehouse.id}&pageSize=500`,
  );
  assert.deepEqual(
    listed.data
      .find((d) => d.id === draft.id)
      ?.raw_materials?.map((m) => m?.name),
    [rawB.name, rawA.name],
  );
  checks.push(
    "No raw issue exists: create, view, list and reopened edit preserve real raw master IDs and names in selection order",
  );

  await Promise.all([post(draft.id), post(draft.id), post(draft.id)]);
  const [lot] = (
    await pool.query<{ id: string; weight: string; quantity: string }>(
      "SELECT id,weight::text,quantity::text FROM lots WHERE origin_id=$1",
      [draft.id],
    )
  ).rows;
  assert.ok(lot);
  assert.equal(Number(lot.weight), 100);
  assert.equal(Number(lot.quantity), 10);
  const trace = await req<{ origin: Document; materials: unknown[] }>(
    `/inventory/lot/${lot.id}`,
  );
  assert.deepEqual(
    trace.origin.raw_materials?.map((m) => m?.id),
    [rawB.id, rawA.id],
  );
  assert.equal(trace.materials.length, 0);
  assert.equal((await state()).movements, 1);
  assert.equal((await state()).links, 0);
  assert.equal((await state()).charges, 0);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM lots WHERE warehouse_id=$1 AND category='raw'",
        [warehouse.id],
      )
    ).rows[0].n,
    0,
  );
  const noMaterialsBody = input();
  const noMaterials = await save(noMaterialsBody);
  assert.equal((await save(noMaterialsBody)).id, noMaterials.id);
  await post(noMaterials.id);
  checks.push(
    "Concurrent posting adds product stock once, creates no charges, raw lots, raw movements or issue allocations; optional raw association remains optional",
  );

  const normal = await save(input());
  await noResidue(() =>
    edit(
      normal,
      {
        lines: [
          ...normal.payload.lines,
          { ...normal.payload.lines[0]!, batch: "extra" },
        ],
      },
      400,
    ),
  );
  await noResidue(() =>
    save(
      input({ lines: [...body.lines, { ...body.lines[0]!, batch: "extra" }] }),
      400,
    ),
  );
  for (const ids of [
    [rawA.id, rawA.id],
    [randomUUID()],
    [product.id],
    [archived.id],
  ])
    await noResidue(() => save(input({ rawMaterialIds: ids }), 400));
  await noResidue(() =>
    req(
      "/documents",
      { ...input(), rawMaterialIds: ["not-a-uuid"] },
      "POST",
      400,
    ),
  );
  await noResidue(() =>
    save(input({ kind: "opening", rawMaterialIds: [rawA.id] }), 400),
  );
  await noResidue(() =>
    save(
      input({
        rawMaterialIds: [rawA.id],
        materials: [{ issueId: randomUUID(), lineIndex: 0, weight: "1" }],
      }),
      400,
    ),
  );
  const duplicate = await save(input({ lines: body.lines }));
  await noResidue(() => post(duplicate.id, 409));
  const invalid = await save(
    input({
      lines: [{ ...input().lines[0]!, quantity: "0" }],
      rawMaterialIds: [rawA.id],
    }),
  );
  await noResidue(() => post(invalid.id, 400));
  const missingTime = await save(input({ actualTime: undefined }));
  await noResidue(() => post(missingTime.id, 400));
  const missingWorkshop = await save(input({ workshopId: undefined }));
  await noResidue(() => post(missingWorkshop.id, 400));
  checks.push(
    "Single-batch create/edit, product batch uniqueness, positive quantity and required workshop remain enforced; duplicate, forged, non-raw, inactive, malformed, mixed legacy inputs leave no partial writes",
  );

  async function account(
    suffix: string,
    permissions: string[],
    warehouseIds: string[] = [warehouse.id],
    workshopIds: string[] = [workshop.id],
  ) {
    const role = await req<{ id: string }>("/system/roles", {
      name: `生产-${stamp}-${suffix}`,
      permissions,
    });
    const password = randomBytes(18).toString("base64url"),
      username = `prod_${stamp}_${suffix}`;
    await req("/system/users", {
      username,
      password,
      name: "生产权限验收",
      roleIds: [role.id],
      warehouseIds,
      workshopIds,
      customerIds: [],
    });
    return (await req<{ token: string }>("/auth/login", { username, password }))
      .token;
  }
  const perms = [
    "warehouse:view",
    "warehouse:create",
    "warehouse:edit",
    "warehouse:post",
    "raw:view",
  ];
  const noRaw = await account(
    "noraw",
    perms.filter((p) => p !== "raw:view"),
  );
  const outsideWarehouse = await account("warehouse", perms, []);
  const outsideWorkshop = await account("workshop", perms, [warehouse.id], []);
  const operator = await account("operator", perms);
  for (const auth of [noRaw, outsideWarehouse, outsideWorkshop])
    await noResidue(() =>
      save(input({ rawMaterialIds: [rawA.id] }), 403, auth),
    );
  assert.equal((await get(draft.id, noRaw)).raw_materials, undefined);
  const needsRawPermission = await save(input({ rawMaterialIds: [rawA.id] }));
  await noResidue(() => post(needsRawPermission.id, 403, noRaw));
  const operatorDoc = await save(
    input({ rawMaterialIds: [rawA.id] }),
    201,
    operator,
  );
  await post(operatorDoc.id, 201, operator);
  await req(`/documents/${draft.id}`, undefined, "GET", 403, outsideWarehouse);
  checks.push(
    "Raw view permission and document warehouse/workshop scopes reject unauthorized links; a scoped operator with no price or customer permissions can post",
  );

  const archivedDraft = await save(input({ rawMaterialIds: [rawA.id] }));
  await req(
    `/dictionary/${rawA.id}`,
    { ...rawA, id: undefined, active: false },
    "PATCH",
  );
  assert.equal((await get(archivedDraft.id)).raw_materials?.[0]?.active, false);
  await noResidue(() => post(archivedDraft.id, 400));
  await req(`/dictionary/${rawA.id}`, { ...rawA, id: undefined }, "PATCH");
  const orphan = await create("raw", "orphan");
  const orphanDraft = await save(input({ rawMaterialIds: [orphan.id] }));
  // Only the isolated test database gets a deliberately missing historical reference.
  await pool.query("DELETE FROM masters WHERE id=$1", [orphan.id]);
  assert.deepEqual((await get(orphanDraft.id)).raw_materials, [null]);
  await noResidue(() => post(orphanDraft.id, 400));
  checks.push(
    "Archived selection is visible on reopen but cannot be posted; missing raw references resolve to null and fail posting without partial changes",
  );

  // Simulate an existing multi-line draft without weakening new-document validation.
  const historical = await save(input());
  const historicalLines = [
    { ...historical.payload.lines[0]!, unitPrice: "2.5000" },
    { ...input().lines[0]!, batch: `HISTORY-${stamp}` },
  ];
  await pool.query(
    "UPDATE documents SET payload=jsonb_set(payload,'{lines}',$2::jsonb) WHERE id=$1",
    [historical.id, JSON.stringify(historicalLines)],
  );
  const old = await get(historical.id);
  assert.equal(old.payload.lines.length, 2);
  await noResidue(() => edit(old, { lines: [old.payload.lines[0]!] }, 400));
  await edit(old, {
    notes: "历史两批完整保留",
    lines: old.payload.lines.map(({ unitPrice: _, ...line }) => line),
  });
  assert.equal((await get(old.id)).payload.lines[0]?.unitPrice, "2.5000");
  await post(old.id);
  assert.equal((await get(old.id)).payload.lines.length, 2);
  assert.equal(
    (
      await pool.query("SELECT count(*)::int n FROM lots WHERE origin_id=$1", [
        old.id,
      ])
    ).rows[0].n,
    2,
  );
  const opening = await save(
    input({
      kind: "opening",
      workshopId: undefined,
      lines: [input().lines[0]!, input().lines[0]!],
    }),
  );
  await post(opening.id);
  assert.equal((await get(opening.id)).payload.lines.length, 2);
  checks.push(
    "Historical multiple product lines remain readable, editable and postable without losing rows; independent opening entries retain multiple batches",
  );

  const rawReceipt = await save(
    input({
      kind: "raw_in",
      customerId: supplier.id,
      lines: [
        {
          itemId: rawA.id,
          batch: `RAW-${stamp}`,
          spec: "原料规格",
          weight: "100",
          quantity: "0",
          priceUnit: "kg",
        },
      ],
    }),
  );
  await post(rawReceipt.id);
  const rawLot = (
    await pool.query<{ id: string }>("SELECT id FROM lots WHERE origin_id=$1", [
      rawReceipt.id,
    ])
  ).rows[0]!;
  const issue = await req<Document>(
    "/documents/raw-out/save",
    input({
      kind: "raw_out",
      recipient: "领料人",
      lines: [
        { lotId: rawLot.id, weight: "80", quantity: "0", priceUnit: "kg" },
      ],
    }),
  );
  const balance = () =>
    req<{ lines: { remainingWeight: string }[] }>(
      `/documents/${issue.id}/raw-return-lines`,
    );
  const rawState = () =>
    pool.query("SELECT weight::text,quantity::text FROM lots WHERE id=$1", [
      rawLot.id,
    ]);
  const before = { raw: (await rawState()).rows, balance: await balance() };
  const direct = await save(input({ rawMaterialIds: [rawA.id, rawB.id] }));
  await post(direct.id);
  assert.deepEqual((await rawState()).rows, before.raw);
  assert.deepEqual(await balance(), before.balance);
  // The legacy API representation is retained for compatibility with old callers and drafts.
  const legacy = await save(
    input({ materials: [{ issueId: issue.id, lineIndex: 0, weight: "30" }] }),
  );
  await post(legacy.id);
  assert.equal(Number((await balance()).lines[0]?.remainingWeight), 50);
  const legacyDoc = await get(legacy.id);
  assert.equal(legacyDoc.material_sources?.[0]?.id, issue.id);
  assert.equal(
    legacyDoc.material_sources?.[0]?.payload.snapshots?.item0?.name,
    rawA.name,
  );
  const legacyLot = (
    await pool.query<{ id: string }>("SELECT id FROM lots WHERE origin_id=$1", [
      legacy.id,
    ])
  ).rows[0]!;
  assert.equal(
    (
      await req<{ materials: { issue_id: string }[] }>(
        `/inventory/lot/${legacyLot.id}`,
      )
    ).materials[0]?.issue_id,
    issue.id,
  );
  const returnBody = input({
    kind: "raw_return",
    sourceId: issue.id,
    lines: [
      {
        lotId: rawLot.id,
        sourceLine: 0,
        weight: "50",
        quantity: "0",
        priceUnit: "kg",
      },
    ],
  });
  await req(
    "/documents/raw-return/save",
    { ...returnBody, lines: [{ ...returnBody.lines[0], weight: "51" }] },
    "POST",
    400,
  );
  await req("/documents/raw-return/save", returnBody);
  assert.equal(Number((await balance()).lines[0]?.remainingWeight), 0);
  assert.equal(Number((await rawState()).rows[0].weight), 70);
  await req(
    `/documents/${issue.id}/reverse`,
    { businessDate: "2026-12-11", reason: "有历史来源不能撤销" },
    "POST",
    400,
  );
  await req(`/documents/${legacy.id}/reverse`, {
    businessDate: "2026-12-11",
    reason: "历史来源释放额度",
  });
  assert.equal(Number((await balance()).lines[0]?.remainingWeight), 30);
  assert.equal(Number((await rawState()).rows[0].weight), 70);
  checks.push(
    "Direct links leave raw stock and issue return allowance untouched; legacy issue links retain real trace, 30 kg allocation, return ceiling and reversal protection/release",
  );

  writeFileSync(
    "var/acceptance/production-regression.json",
    JSON.stringify({ stamp, checks }, null, 2),
  );
  console.log(`${checks.length} production regression groups passed`);
}
main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
