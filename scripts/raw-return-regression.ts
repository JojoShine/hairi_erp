import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "dotenv";
import { Pool } from "pg";
import type { Document, DocumentInput, Master, RawInventoryLot } from "../apps/api/src/schema";

const env = parse(readFileSync(".env.test"));
assert.equal(env.COMPOSE_PROJECT_NAME, "hairi_erp_test");
assert.equal(env.API_PORT, "3198");
assert.notEqual(env.DATABASE_URL, parse(readFileSync(".env")).DATABASE_URL);
const pool = new Pool({ connectionString: env.DATABASE_URL });
const base = "http://127.0.0.1:3198/api";
const stamp = Date.now().toString(36);
const checks: string[] = [];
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
type Balance = {
  source: Document;
  lines: {
    sourceLine: number;
    remainingWeight: string;
    remainingQuantity: string;
    returnedWeight: string;
  }[];
};
async function main() {
  token = (
    await req<{ token: string }>("/auth/login", {
      username: "admin",
      password: env.SEED_ADMIN_PASSWORD,
    })
  ).token;
  const masterName = (kind: Master["kind"]) => `退回隔离验收 ${stamp} ${kind}`;
  const create = (kind: Master["kind"]) =>
    req<Pick<Master, "id">>("/dictionary", {
      kind,
      code: `RETURN-${stamp}-${kind}`,
      name: masterName(kind),
    });
  const [warehouse, workshop, supplier, raw] = await Promise.all(
    (["warehouse", "workshop", "supplier", "raw"] as const).map(create),
  );
  const core = {
    businessDate: "2026-12-10",
    warehouseId: warehouse.id,
    operator: "隔离验收",
    notes: "",
    priceFlag: "unconfirmed" as const,
    tubes: [],
    materials: [],
  };
  async function receipt(weight = "100", quantity = "0") {
    const input: DocumentInput = {
      ...core,
      kind: "raw_in",
      customerId: supplier.id,
      orderNumber: `PO-${stamp}`,
      requestKey: randomUUID(),
      lines: [
        {
          itemId: raw.id,
          batch: `RETURN-${stamp}-${randomUUID()}`,
          spec: "测试规格",
          lotNumber: `LOT-${stamp}`,
          quantity,
          weight,
          priceUnit: "kg",
        },
      ],
    };
    const draft = await req<Document>("/documents", input);
    await req(`/documents/${draft.id}/post`, {});
    return (
      await pool.query<{ id: string }>(
        "SELECT id FROM lots WHERE origin_id=$1",
        [draft.id],
      )
    ).rows[0]!.id;
  }
  const issueBody = (lines: DocumentInput["lines"]): DocumentInput => ({
    ...core,
    kind: "raw_out",
    requestKey: randomUUID(),
    workshopId: workshop.id,
    recipient: "领料员",
    department: "生产部",
    purpose: "试生产",
    lines,
  });
  const issue = (lines: DocumentInput["lines"]) =>
    req<Document>("/documents/raw-out/save", issueBody(lines));
  const line = (
    lotId: string,
    weight: string,
    quantity = "0",
    sourceLine?: number,
  ): DocumentInput["lines"][number] => ({
    lotId,
    weight,
    quantity,
    sourceLine,
    priceUnit: "kg",
  });
  const returnBody = (
    source: Document,
    lines: DocumentInput["lines"],
  ): DocumentInput => ({
    ...core,
    kind: "raw_return",
    requestKey: randomUUID(),
    sourceId: source.id,
    workshopId: workshop.id,
    lines,
  });
  const save = (body: DocumentInput, status = 201, auth = token) =>
    req<Document>("/documents/raw-return/save", body, "POST", status, auth);
  const balance = (source: Document) =>
    req<Balance>(`/documents/${source.id}/raw-return-lines`);
  const stock = async (lotId: string) =>
    (
      await pool.query<{ quantity: string; weight: string }>(
        "SELECT quantity::text,weight::text FROM lots WHERE id=$1",
        [lotId],
      )
    ).rows[0]!;
  const state = async () =>
    (
      await pool.query(
        `SELECT
    (SELECT jsonb_agg(d ORDER BY d.id) FROM documents d WHERE warehouse_id=$1) documents,
    (SELECT jsonb_agg(m ORDER BY m.id) FROM movements m JOIN documents d ON d.id=m.document_id WHERE d.warehouse_id=$1) movements,
    (SELECT jsonb_agg(a ORDER BY a.id) FROM audit a JOIN documents d ON d.id::text=a.entity_id WHERE d.warehouse_id=$1) audit,
    (SELECT jsonb_agg(l ORDER BY l.id) FROM lots l WHERE warehouse_id=$1) lots`,
        [warehouse.id],
      )
    ).rows[0];
  const noResidue = async (fn: () => Promise<unknown>) => {
    const before = await state();
    await fn();
    assert.deepEqual(await state(), before);
  };

  const lot = await receipt(),
    original = await issue([line(lot, "100")]);
  assert.equal(Number((await stock(lot)).weight), 0);
  assert.equal(
    Number((await balance(original)).lines[0]!.remainingWeight),
    100,
  );
  const sources = await req<{ data: Document[] }>(
    "/documents/raw-return/sources?pageSize=500",
  );
  assert.ok(sources.data.some((source) => source.id === original.id));
  const firstBody = returnBody(original, [line(lot, "25", "0", 0)]);
  const first = await save(firstBody);
  assert.equal(first.status, "posted");
  const second = await save(returnBody(original, [line(lot, "30", "0", 0)]));
  assert.equal(Number((await stock(lot)).weight), 55);
  const inventory = async (q: string) => {
    const result = await req<{ data: RawInventoryLot[] }>(
      `/inventory/raw?warehouseId=${warehouse.id}&q=${encodeURIComponent(q)}&end=${core.businessDate}`,
    );
    assert.equal(result.data.length, 1);
    return result.data[0]!;
  };
  const batch = await inventory(`LOT-${stamp}`);
  assert.equal(batch.id, lot);
  assert.equal(batch.warehouse_name, masterName("warehouse"));
  assert.equal(batch.supplier_name, masterName("supplier"));
  assert.equal(batch.order_number, `PO-${stamp}`);
  assert.equal(batch.business_date, core.businessDate);
  assert.equal(Number(batch.snapshot.weight), 100);
  assert.equal(Number(batch.issued_weight), 100);
  assert.equal(Number(batch.returned_weight), 55);
  assert.equal(Number(batch.weight), 55);
  assert.equal((await inventory(masterName("supplier"))).id, lot);
  const trace = await req<{ movements: { document_id: string; recipient: string; department: string; purpose: string }[] }>(
    `/inventory/lot/${lot}`,
  );
  const movement = trace.movements.find((row) => row.document_id === original.id);
  assert.equal(movement?.recipient, "领料员");
  assert.equal(movement?.department, "生产部");
  assert.equal(movement?.purpose, "试生产");
  assert.equal(Number((await balance(original)).lines[0]!.remainingWeight), 45);
  const once = await state();
  const replay = await Promise.all(
    Array.from({ length: 8 }, () => save(firstBody)),
  );
  assert.ok(replay.every((doc) => doc.id === first.id));
  await req(`/documents/${first.id}/post`, {});
  assert.deepEqual(await state(), once);
  await noResidue(() => save({ ...firstBody, notes: "同键不同内容" }, 409));
  checks.push(
    "100 kg exhausted lot accepts 25 + 30 kg partial returns, stock is 55 kg, remaining is 45 kg; concurrent same-key retry registers once",
  );

  await req(`/documents/${second.id}/reverse`, {
    businessDate: core.businessDate,
    reason: "撤销退回验收",
  });
  assert.equal(Number((await balance(original)).lines[0]!.remainingWeight), 75);
  assert.equal(Number((await stock(lot)).weight), 25);
  assert.equal(Number((await inventory(`PO-${stamp}`)).returned_weight), 25);
  await save(returnBody(original, [line(lot, "75", "0", 0)]));
  assert.equal(Number((await stock(lot)).weight), 100);
  await noResidue(() =>
    save(returnBody(original, [line(lot, "0.001", "0", 0)]), 400),
  );
  await noResidue(() =>
    save({ ...firstBody, requestKey: randomUUID(), lines: [] }, 400),
  );
  checks.push(
    "Reversed returns restore allowance exactly without counting negative reversal movements as additional allowance",
  );

  const multiLot = await receipt("100", "10");
  const multi = await issue([
    line(multiLot, "60", "6"),
    line(multiLot, "40", "4"),
  ]);
  await save(returnBody(multi, [line(multiLot, "7", "2", 1)]));
  let balances = (await balance(multi)).lines;
  assert.equal(Number(balances[0]!.remainingWeight), 60);
  assert.equal(Number(balances[1]!.remainingWeight), 33);
  assert.equal(Number(balances[1]!.remainingQuantity), 2);
  await save(returnBody(multi, [line(multiLot, "3", "0", 1)]));
  assert.equal(Number((await stock(multiLot)).weight), 10);
  assert.equal(Number((await stock(multiLot)).quantity), 2);
  await noResidue(() =>
    save(returnBody(multi, [line(multiLot, "1", "3", 1)]), 400),
  );
  await noResidue(() =>
    save(returnBody(multi, [line(multiLot, "31", "0", 1)]), 400),
  );
  await noResidue(() =>
    save(
      returnBody(multi, [
        line(multiLot, "1", "0", 1),
        line(multiLot, "1", "0", 1),
      ]),
      400,
    ),
  );
  checks.push(
    "Same-lot source lines remain independent, subset selection leaves other lines untouched, and weight and piece limits are independent",
  );

  const valid = returnBody(multi, [line(multiLot, "1", "0", 0)]);
  const mutations: DocumentInput[] = [
    { ...valid, sourceId: first.id },
    { ...valid, workshopId: undefined },
    { ...valid, warehouseId: workshop.id },
    { ...valid, customerId: supplier.id },
    { ...valid, lines: [{ ...valid.lines[0]!, sourceLine: 9 }] },
    { ...valid, lines: [{ ...valid.lines[0]!, sourceLine: undefined }] },
    { ...valid, lines: [{ ...valid.lines[0]!, lotId: lot }] },
    { ...valid, lines: [{ ...valid.lines[0]!, itemId: supplier.id }] },
    { ...valid, lines: [{ ...valid.lines[0]!, batch: "伪造批次" }] },
    { ...valid, lines: [{ ...valid.lines[0]!, spec: "伪造规格" }] },
    { ...valid, lines: [{ ...valid.lines[0]!, weight: "0" }] },
    { ...valid, lines: [{ ...valid.lines[0]!, weight: "-1" }] },
    { ...valid, lines: [{ ...valid.lines[0]!, quantity: "-1" }] },
    { ...valid, lines: [valid.lines[0]!, line(multiLot, "41", "0", 1)] },
    { ...valid, businessDate: "2026-12-09" },
  ];
  for (const mutation of mutations) await noResidue(() => save(mutation, 400));
  const draftIssue = await req<Document>(
    "/documents",
    issueBody([line(multiLot, "1")]),
  );
  await noResidue(() => save({ ...valid, sourceId: draftIssue.id }, 400));
  const sourceList = await req<{ data: Document[] }>(
    "/documents/raw-return/sources?pageSize=500",
  );
  assert.ok(!sourceList.data.some((source) => source.id === draftIssue.id));
  await req(
    `/documents/${draftIssue.id}/raw-return-lines`,
    undefined,
    "GET",
    400,
  );
  // Simulate a historical posted label without any registered deduction.
  await pool.query("UPDATE documents SET status='posted' WHERE id=$1", [
    draftIssue.id,
  ]);
  await noResidue(() => save({ ...valid, sourceId: draftIssue.id }, 400));
  const registeredSources = await req<{ data: Document[] }>(
    "/documents/raw-return/sources?pageSize=500",
  );
  assert.ok(
    !registeredSources.data.some((source) => source.id === draftIssue.id),
  );
  await req(
    `/documents/${draftIssue.id}/raw-return-lines`,
    undefined,
    "GET",
    400,
  );
  const cancelledLot = await receipt("1"),
    cancelledIssue = await issue([line(cancelledLot, "1")]);
  await req(`/documents/${cancelledIssue.id}/reverse`, {
    businessDate: core.businessDate,
    reason: "无效来源验收",
  });
  await noResidue(() =>
    save(returnBody(cancelledIssue, [line(cancelledLot, "1", "0", 0)]), 400),
  );
  checks.push(
    "Wrong source, line, lot, item, batch, spec, workshop, invalid dates, negative/zero weights and later-line failures roll back all document/audit/stock effects",
  );

  async function account(
    suffix: string,
    permissions: string[],
    warehouseIds: string[] | null = [warehouse.id],
    workshopIds: string[] | null = [workshop.id],
    customerIds: string[] | null = null,
  ) {
    const role = await req<{ id: string }>("/system/roles", {
      name: `退回-${stamp}-${suffix}`,
      permissions,
    });
    const password = randomBytes(18).toString("base64url"),
      username = `return_${stamp}_${suffix}`;
    await req("/system/users", {
      username,
      password,
      name: "退回隔离权限",
      roleIds: [role.id],
      warehouseIds,
      workshopIds,
      customerIds,
    });
    return (await req<{ token: string }>("/auth/login", { username, password }))
      .token;
  }
  const perms = ["raw:view", "raw:create", "raw:edit", "raw:post"];
  const draftOnly = await account("draft", [
    "raw:view",
    "raw:create",
    "raw:edit",
  ]);
  const noEdit = await account("noedit", [
    "raw:view",
    "raw:create",
    "raw:post",
  ]);
  const noCreate = await account("nocreate", ["raw:view", "raw:post"]);
  const outsideWarehouse = await account("warehouse", perms, []);
  const outsideWorkshop = await account("workshop", perms, [warehouse.id], []);
  const outsideOrigin = await account(
    "origin",
    perms,
    [warehouse.id],
    [workshop.id],
    [],
  );
  for (const auth of [
    draftOnly,
    noCreate,
    outsideWarehouse,
    outsideWorkshop,
    outsideOrigin,
  ])
    await noResidue(() =>
      save({ ...valid, requestKey: randomUUID() }, 403, auth),
    );
  for (const auth of [outsideWarehouse, outsideWorkshop]) {
    const list = await req<{ data: Document[] }>(
      "/documents/raw-return/sources?pageSize=500",
      undefined,
      "GET",
      200,
      auth,
    );
    assert.ok(!list.data.some((source) => source.id === multi.id));
    await req(
      `/documents/${multi.id}/raw-return-lines`,
      undefined,
      "GET",
      403,
      auth,
    );
  }
  const masked = await save(
    { ...valid, requestKey: randomUUID() },
    201,
    noEdit,
  );
  assert.equal(masked.payload.total, undefined);
  checks.push(
    "Create/edit/post and warehouse/workshop/origin scopes remain enforced; authorized operators can return without price permissions",
  );

  const oldBody = { ...valid, requestKey: randomUUID() };
  const oldDraft = await req<Document>(
    "/documents",
    oldBody,
    "POST",
    201,
    draftOnly,
  );
  const oldState = await req<Document>(`/documents/${oldDraft.id}`);
  await balance(multi);
  assert.deepEqual(await req(`/documents/${oldDraft.id}`), oldState);
  await noResidue(() =>
    req(
      `/documents/${oldDraft.id}/raw-return/save`,
      oldBody,
      "PATCH",
      403,
      draftOnly,
    ),
  );
  await noResidue(() =>
    req(
      `/documents/${oldDraft.id}/raw-return/save`,
      oldBody,
      "PATCH",
      403,
      noEdit,
    ),
  );
  await noResidue(() =>
    req(
      `/documents/${oldDraft.id}/raw-return/save`,
      { ...oldBody, lines: [line(multiLot, "1000", "0", 0)] },
      "PATCH",
      400,
    ),
  );
  const completions = await Promise.all(
    Array.from({ length: 6 }, () =>
      req<Document>(
        `/documents/${oldDraft.id}/raw-return/save`,
        oldBody,
        "PATCH",
      ),
    ),
  );
  assert.ok(
    completions.every(
      (doc) => doc.id === oldDraft.id && doc.status === "posted",
    ),
  );
  const legacyBody = { ...valid, requestKey: randomUUID() },
    legacy = await req<Document>("/documents", legacyBody);
  assert.equal(legacy.status, "draft");
  await req(`/documents/${legacy.id}/post`, {});
  assert.equal(
    (await req<Document>(`/documents/${legacy.id}`)).status,
    "posted",
  );
  checks.push(
    "Historical drafts remain drafts until explicit save/post, failed completion preserves drafts, concurrent edited saves register once, and legacy APIs remain compatible",
  );

  const raceLot = await receipt(),
    raceSource = await issue([line(raceLot, "100")]);
  const race = await Promise.allSettled([
    save(returnBody(raceSource, [line(raceLot, "60", "0", 0)])),
    save(returnBody(raceSource, [line(raceLot, "60", "0", 0)])),
  ]);
  assert.equal(
    race.filter((result) => result.status === "fulfilled").length,
    1,
  );
  assert.equal(Number((await stock(raceLot)).weight), 60);
  assert.equal(
    Number((await balance(raceSource)).lines[0]!.remainingWeight),
    40,
  );
  const requests = returnBody(raceSource, [line(raceLot, "1.123", "0", 0)]);
  await Promise.all(Array.from({ length: 12 }, () => save(requests)));
  assert.equal(Number((await stock(raceLot)).weight), 61.123);
  await noResidue(() =>
    save(returnBody(raceSource, [line(raceLot, "38.878", "0", 0)]), 400),
  );
  checks.push(
    "Competing return requests cannot exceed the original line and twelve first-save retries add precise decimal weight once",
  );

  const [product, customer] = await Promise.all([
    create("product"),
    create("customer"),
  ]);
  const production: DocumentInput = {
    ...core,
    kind: "production",
    requestKey: randomUUID(),
    workshopId: workshop.id,
    actualTime: "2026-12-10T01:00:00Z",
    customerId: customer.id,
    lines: [
      {
        itemId: product.id,
        batch: `RETURN-PRODUCTION-${stamp}`,
        spec: "关联用料",
        weight: "1",
        quantity: "1",
        priceUnit: "piece",
      },
    ],
    materials: [{ issueId: raceSource.id, lineIndex: 0, weight: "10" }],
  };
  const productionDraft = await req<Document>("/documents", production);
  await req(`/documents/${productionDraft.id}/post`, {});
  assert.equal(
    Number((await balance(raceSource)).lines[0]!.remainingWeight),
    28.877,
  );
  await noResidue(() =>
    save(returnBody(raceSource, [line(raceLot, "28.878", "0", 0)]), 400),
  );
  await req(`/documents/${productionDraft.id}/reverse`, {
    businessDate: core.businessDate,
    reason: "释放关联用料",
  });
  assert.equal(
    Number((await balance(raceSource)).lines[0]!.remainingWeight),
    38.877,
  );
  checks.push(
    "Posted production allocations reduce the return allowance and reversed production releases it using existing material-link rules",
  );

  const cancelRaceLot = await receipt(),
    cancelRaceSource = await issue([line(cancelRaceLot, "100")]);
  const cancelRaceReturn = await save(
    returnBody(cancelRaceSource, [line(cancelRaceLot, "60", "0", 0)]),
  );
  const simultaneous = await Promise.allSettled([
    req(`/documents/${cancelRaceReturn.id}/reverse`, {
      businessDate: core.businessDate,
      reason: "并发撤销退回",
    }),
    save(returnBody(cancelRaceSource, [line(cancelRaceLot, "60", "0", 0)])),
  ]);
  assert.equal(simultaneous[0]!.status, "fulfilled");
  const racedWeight = Number((await stock(cancelRaceLot)).weight);
  assert.ok(racedWeight === 0 || racedWeight === 60);
  assert.equal(
    Number((await balance(cancelRaceSource)).lines[0]!.remainingWeight),
    100 - racedWeight,
  );
  checks.push(
    "Return cancellation and new return serialize on the source issue and keep both stock and available allowance consistent",
  );
  writeFileSync(
    "var/acceptance/raw-return-regression.json",
    JSON.stringify({ stamp, checks }, null, 2),
  );
  console.log(`${checks.length} raw-return regression groups passed`);
}
main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
