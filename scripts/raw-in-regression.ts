import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "dotenv";
import { Pool } from "pg";
import type { Document, DocumentInput, Master } from "../apps/api/src/schema";
const env = parse(readFileSync(".env.test"));
assert.equal(env.COMPOSE_PROJECT_NAME, "hairi_erp_test");
assert.equal(env.API_PORT, "3198");
assert.notEqual(env.DATABASE_URL, parse(readFileSync(".env")).DATABASE_URL);
const pool = new Pool({ connectionString: env.DATABASE_URL });
const base = "http://127.0.0.1:3198/api",
  stamp = Date.now().toString(36),
  checks: string[] = [];
let token = "";
async function response(
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
  auth = token,
) {
  const res = await fetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data: unknown = await res.json();
  return { status: res.status, data };
}
async function req<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
  status = method === "POST" ? 201 : 200,
  auth = token,
): Promise<T> {
  const r = await response(path, body, method, auth);
  assert.equal(
    r.status,
    status,
    `${method} ${path}: ${JSON.stringify(r.data)}`,
  );
  return r.data as T;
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
async function snapshot(id: string) {
  const doc = await pool.query(
    "SELECT id,number,status,business_date::text,payload,posted_at::text FROM documents WHERE id=$1",
    [id],
  );
  const lots = await pool.query<{
    id: string;
    weight: string;
    quantity: string;
  }>(
    "SELECT id,weight::text,quantity::text FROM lots WHERE origin_id=$1 ORDER BY id",
    [id],
  );
  const charges = await pool.query<{
    id: string;
    amount: string;
    confirmed: boolean;
  }>(
    "SELECT id,amount::text,confirmed FROM charges WHERE document_id=$1 ORDER BY id",
    [id],
  );
  const movements = await pool.query(
    "SELECT id,lot_id,weight::text,quantity::text FROM movements WHERE document_id=$1 ORDER BY line_index",
    [id],
  );
  return {
    doc: doc.rows[0],
    lots: lots.rows,
    charges: charges.rows,
    movements: movements.rows,
  };
}
async function main() {
  token = (
    await req<{ token: string }>("/auth/login", {
      username: "admin",
      password: env.SEED_ADMIN_PASSWORD,
    })
  ).token;
  const create = (kind: Master["kind"], suffix: string) =>
    req<{ id: string }>("/dictionary", {
      kind,
      code: `RAWEDIT-${stamp}-${suffix}`,
      name: `原料更正验收 ${suffix} ${stamp}`,
    });
  const [warehouse, supplier, raw, workshop, logistics, receiver] =
    await Promise.all([
      create("warehouse", "warehouse"),
      create("supplier", "supplier"),
      create("raw", "raw"),
      create("workshop", "workshop"),
      create("logistics", "logistics"),
      create("receiver", "receiver"),
    ]);
  let index = 0;
  const input = (
    suffix: string,
    weight = "100",
    unitPrice = "5",
    priceUnit: "kg" | "ton" = "kg",
  ): DocumentInput => ({
    kind: "raw_in",
    businessDate: "2026-12-10",
    warehouseId: warehouse.id,
    customerId: supplier.id,
    operator: "独立更正操作员",
    actualTime: "2026-12-10T09:15:30+08:00",
    requestKey: randomUUID(),
    notes: `独立更正 ${stamp}`,
    orderNumber: `PO-${stamp}-${suffix}`,
    unloader: "验收卸货人",
    receiverId: receiver.id,
    logisticsId: logistics.id,
    vehicle: "测试车牌",
    waybill: `WAY-${suffix}`,
    priceFlag: "unconfirmed",
    lines: [
      {
        itemId: raw.id,
        batch: `RAWEDIT-${stamp}-${suffix}-${index++}`,
        spec: "测试规格",
        variety: "测试品种",
        lotNumber: `LOT-${suffix}`,
        grade: "AA",
        gross: weight,
        tare: "0",
        weight,
        quantity: "0",
        unitPrice,
        priceUnit,
      },
    ],
    tubes: [],
    materials: [],
  });
  const save = (body: DocumentInput) => req<Document>("/documents", body);
  const post = (doc: Document) =>
    req<Document>(`/documents/${doc.id}/post`, {});
  async function historicalDraft(body: DocumentInput) {
    // Explicit pre-rule fixture in the isolated test DB, never a bypass in the API.
    const result = await pool.query<{ id: string }>(
      "INSERT INTO documents(kind,business_date,customer_id,warehouse_id,payload,created_by,request_key,fingerprint) VALUES($1,$2,$3,$4,$5,(SELECT id FROM users WHERE username='admin'),$6,$7) RETURNING id",
      [
        body.kind,
        body.businessDate,
        body.customerId,
        body.warehouseId,
        body,
        body.requestKey,
        createHash("sha256").update(JSON.stringify(body)).digest("hex"),
      ],
    );
    return req<Document>(`/documents/${result.rows[0]!.id}`);
  }
  const fresh = async (suffix: string) => post(await save(input(suffix)));
  let draft = await save(input("draft", "1000", "2000", "ton"));
  let p = editable(draft);
  p.notes = "草稿实际修改";
  draft = await req<Document>(`/documents/${draft.id}`, p, "PATCH");
  assert.equal((await snapshot(draft.id)).lots.length, 0);
  const draftView = await req<Document>(`/documents/${draft.id}`);
  assert.ok(
    draftView.created_by_name &&
      draftView.payload.snapshots?.party?.name &&
      draftView.payload.snapshots?.item0?.name,
  );
  checks.push(
    "Draft save has no stock effects; read-only display resolves creator and current master names",
  );
  const original = await post(draft);
  p = editable(original);
  p.lines[0] = {
    ...p.lines[0]!,
    gross: "1100",
    tare: "200",
    weight: "900",
    unitPrice: "1800",
  };
  const changed = await req<Document>(`/documents/${original.id}`, p, "PATCH");
  let s = await snapshot(changed.id);
  assert.equal(changed.id, original.id);
  assert.equal(changed.number, original.number);
  assert.equal(changed.posted_at, original.posted_at);
  assert.equal(s.lots.length, 1);
  assert.equal(s.lots[0]?.weight, "900.000");
  assert.equal(s.movements.length, 1);
  assert.equal(s.charges.length, 1);
  assert.equal(s.charges[0]?.amount, "1620.00");
  assert.equal(changed.payload.total, "1620.00");
  await Promise.all([
    req(`/documents/${changed.id}`, p, "PATCH"),
    req(`/documents/${changed.id}`, p, "PATCH"),
  ]);
  assert.deepEqual(await snapshot(changed.id), s);
  checks.push(
    "Posted receipt corrects weight and ton-based price atomically under the same document; retries/concurrent identical saves do not duplicate stock or charges",
  );
  const duplicate = await fresh("duplicate");
  const sameBatch = input("later-arrival");
  sameBatch.lines[0] = {
    ...sameBatch.lines[0]!,
    batch: duplicate.payload.lines[0]!.batch,
  };
  const laterArrival = await post(await save(sameBatch));
  assert.notEqual(laterArrival.id, duplicate.id);
  assert.notEqual(
    (await snapshot(laterArrival.id)).lots[0]!.id,
    (await snapshot(duplicate.id)).lots[0]!.id,
  );
  assert.deepEqual(await snapshot(changed.id), s);
  const invalidGross = editable(changed);
  invalidGross.lines[0] = { ...invalidGross.lines[0]!, gross: "1" };
  await req(`/documents/${changed.id}`, invalidGross, "PATCH", 400);
  assert.deepEqual(await snapshot(changed.id), s);
  checks.push(
    "Separate raw arrivals may share a batch label with distinct lots; invalid gross/tare rolls back without altering inventory or charges",
  );
  const issueInput = (lotId: string): DocumentInput => ({
    kind: "raw_out",
    businessDate: "2026-12-10",
    warehouseId: warehouse.id,
    workshopId: workshop.id,
    operator: "独立领料",
    recipient: "验收领料人",
    requestKey: randomUUID(),
    priceFlag: "unconfirmed",
    notes: "独立更正引用保护",
    lines: [{ lotId, quantity: "0", weight: "10", priceUnit: "piece" }],
    tubes: [],
    materials: [],
  });
  const issue = await save(issueInput(s.lots[0]!.id));
  await post(issue);
  const usedBefore = await snapshot(changed.id);
  const usedInput = editable(changed);
  usedInput.lines[0] = { ...usedInput.lines[0]!, gross: "1150", weight: "950" };
  const usedError = await response(
    `/documents/${changed.id}`,
    usedInput,
    "PATCH",
  );
  assert.equal(usedError.status, 400);
  assert.match(JSON.stringify(usedError.data), /已有领用/);
  assert.deepEqual(await snapshot(changed.id), usedBefore);
  const meta = editable(changed);
  meta.notes = "有后续领用仍可修改作业信息";
  meta.vehicle = "更新的测试车牌";
  const metadata = await req<Document>(
    `/documents/${changed.id}`,
    meta,
    "PATCH",
  );
  const usedAfter = await snapshot(changed.id);
  assert.deepEqual(usedAfter.lots, usedBefore.lots);
  assert.deepEqual(usedAfter.charges, usedBefore.charges);
  assert.equal(metadata.payload.notes, meta.notes);
  checks.push(
    "Subsequent stock movements reject ledger corrections with a specific reason while metadata changes preserve inventory and money",
  );
  const referenced = await fresh("draft-reference");
  const refBefore = await snapshot(referenced.id);
  await save(issueInput(refBefore.lots[0]!.id));
  const refInput = editable(referenced);
  refInput.lines[0] = { ...refInput.lines[0]!, gross: "110", weight: "110" };
  const refError = await response(
    `/documents/${referenced.id}`,
    refInput,
    "PATCH",
  );
  assert.equal(refError.status, 400);
  assert.match(JSON.stringify(refError.data), /含草稿/);
  assert.deepEqual(await snapshot(referenced.id), refBefore);
  checks.push(
    "JSON references from unposted downstream drafts also protect lot identity",
  );
  const financial = await fresh("finance");
  let fin = await snapshot(financial.id);
  const chargeId = fin.charges[0]!.id;
  await req(`/finance/charges/${chargeId}/confirm`, {});
  const finInput = editable(financial);
  finInput.lines[0] = { ...finInput.lines[0]!, gross: "110", weight: "110" };
  const confirmedError = await response(
    `/documents/${financial.id}`,
    finInput,
    "PATCH",
  );
  assert.equal(confirmedError.status, 400);
  assert.match(JSON.stringify(confirmedError.data), /财务确认/);
  const payment = await req<{ id: string }>("/finance/payments", {
    partyId: supplier.id,
    direction: "payment",
    amount: "100",
    businessDate: "2026-12-10",
    method: "测试银行",
    reference: "独立更正核销",
    requestKey: randomUUID(),
  });
  const allocation = await req<{ id: string }>("/finance/allocations", {
    paymentId: payment.id,
    chargeId,
    amount: "100",
    requestKey: randomUUID(),
  });
  const allocatedError = await response(
    `/documents/${financial.id}`,
    finInput,
    "PATCH",
  );
  assert.equal(allocatedError.status, 400);
  assert.match(JSON.stringify(allocatedError.data), /核销记录/);
  await req(`/finance/allocations/${allocation.id}/revoke`, {
    reason: "独立回归撤销核销",
  });
  await req(`/documents/${financial.id}`, finInput, "PATCH", 400);
  const financialMeta = editable(financial);
  financialMeta.unloader = "财务确认后只更正卸货人";
  await req(`/documents/${financial.id}`, financialMeta, "PATCH");
  fin = await snapshot(financial.id);
  assert.equal(fin.charges[0]?.id, chargeId);
  assert.equal(fin.charges[0]?.amount, "500.00");
  assert.equal(fin.lots[0]?.weight, "100.000");
  checks.push(
    "Financial confirmation and allocation history prevent ledger changes; descriptive edits keep the same confirmed charge and balance",
  );
  const reversed = await fresh("reversed");
  await req(`/documents/${reversed.id}/reverse`, {
    businessDate: "2026-12-10",
    reason: "独立已冲销状态验收",
  });
  const reversedError = await response(
    `/documents/${reversed.id}`,
    editable(reversed),
    "PATCH",
  );
  assert.equal(reversedError.status, 409);
  assert.match(JSON.stringify(reversedError.data), /已冲销/);
  checks.push("Reversed receipts remain historical and cannot be modified");
  async function account(
    suffix: string,
    permissions: string[],
    warehouses: string[] | null = [warehouse.id],
  ) {
    const role = await req<{ id: string }>("/system/roles", {
      name: `更正权限 ${suffix} ${stamp}`,
      permissions,
    });
    const password = randomBytes(18).toString("base64url"),
      username = `raw_${suffix}_${stamp}`;
    await req("/system/users", {
      username,
      password,
      name: "独立更正权限",
      roleIds: [role.id],
      customerIds: null,
      warehouseIds: warehouses,
      workshopIds: null,
    });
    return (await req<{ token: string }>("/auth/login", { username, password }))
      .token;
  }
  const readonly = await account("view", ["raw:view"]);
  await req(
    `/documents/${duplicate.id}`,
    editable(duplicate),
    "PATCH",
    403,
    readonly,
  );
  const denied = await account("scope", ["raw:view", "raw:edit"], []);
  await req(
    `/documents/${duplicate.id}`,
    editable(duplicate),
    "PATCH",
    403,
    denied,
  );
  const isolatedWarehouse = await create("warehouse", "foreign-draft");
  const foreignDraftUser = await account(
    "foreign",
    ["raw:view", "raw:create", "raw:post"],
    [isolatedWarehouse.id],
  );
  await req(
    "/documents",
    { ...issueInput(usedAfter.lots[0]!.id), warehouseId: isolatedWarehouse.id },
    "POST",
    403,
    foreignDraftUser,
  );
  const editor = await account("edit", ["raw:view", "raw:edit", "system:view"]);
  const hidden = await req<Document>(
    `/documents/${duplicate.id}`,
    undefined,
    "GET",
    200,
    editor,
  );
  const hiddenInput = editable(hidden);
  hiddenInput.notes = "无价格权限更正备注";
  await req(`/documents/${duplicate.id}`, hiddenInput, "PATCH", 200, editor);
  const noPost = editable(hidden);
  noPost.lines[0] = { ...noPost.lines[0]!, gross: "101", weight: "101" };
  await req(`/documents/${duplicate.id}`, noPost, "PATCH", 403, editor);
  const withPrice = editable(hidden);
  withPrice.lines[0] = { ...withPrice.lines[0]!, unitPrice: "999" };
  await req(`/documents/${duplicate.id}`, withPrice, "PATCH", 400, editor);
  const logs = await req<{
    data: { action: string; details: unknown }[];
    total: number;
  }>("/system/audit?pageSize=500", undefined, "GET", 200, editor);
  assert.ok(logs.total > 0);
  assert.ok(logs.data.some((row) => row.action === "raw_in.correct"));
  assert.ok(
    !JSON.stringify(
      logs.data.filter((row) => row.action === "raw_in.correct"),
    ).includes('"unitPrice"'),
  );
  const systemOnly = await account("audit", ["system:view", "price:view"]);
  const systemLogs = await req<{
    data: {
      action: string;
      details: { before?: unknown; redacted?: boolean };
    }[];
  }>("/system/audit?pageSize=500", undefined, "GET", 200, systemOnly);
  assert.ok(
    systemLogs.data
      .filter((row) => row.action === "raw_in.correct")
      .every((row) => row.details.redacted && !row.details.before),
  );
  checks.push(
    "Edit/post/price/scope permissions remain distinct; metadata-only users preserve hidden prices and audit responses redact financial fields",
  );
  const blind = await account("blind", [
    "raw:view",
    "raw:edit",
    "raw:post",
    "price:edit",
  ]);
  const blindDoc = await req<Document>(
    `/documents/${duplicate.id}`,
    undefined,
    "GET",
    200,
    blind,
  );
  const blindInput = editable(blindDoc);
  blindInput.notes = "不可见单价时更正作业信息";
  await req(`/documents/${duplicate.id}`, blindInput, "PATCH", 200, blind);
  assert.equal((await snapshot(duplicate.id)).charges[0]?.amount, "500.00");
  const blindUnit = editable(blindDoc);
  blindUnit.lines[0] = { ...blindUnit.lines[0]!, priceUnit: "ton" };
  await req(`/documents/${duplicate.id}`, blindUnit, "PATCH", 400, blind);
  checks.push(
    "Price-edit without price-view preserves omitted hidden quotes and rejects unit changes without an explicit new quote",
  );
  for (let i = 0; i < 3; i++) {
    const race = await fresh(`confirm-race-${i}`);
    const before = await snapshot(race.id);
    const edit = editable(race);
    edit.lines[0] = { ...edit.lines[0]!, gross: "101", weight: "101" };
    const outcomes = await Promise.all([
      response(`/documents/${race.id}`, edit, "PATCH"),
      response(`/finance/charges/${before.charges[0]!.id}/confirm`, {}),
    ]);
    assert.ok(!(outcomes[0]!.status === 200 && outcomes[1]!.status === 201));
    const after = await snapshot(race.id);
    assert.equal(after.lots.length, 1);
    assert.equal(after.charges.length, 1);
    assert.equal(
      Number(after.charges[0]!.amount),
      Number(after.lots[0]!.weight) * 5,
    );
  }
  checks.push(
    "Three concurrent correction/financial-confirmation races never both succeed or leave mismatched stock and amounts",
  );
  for (let i = 0; i < 3; i++) {
    const race = await fresh(`draft-race-${i}`);
    const before = await snapshot(race.id);
    const edit = editable(race);
    edit.lines[0] = { ...edit.lines[0]!, gross: "101", weight: "101" };
    const outcomes = await Promise.all([
      response(`/documents/${race.id}`, edit, "PATCH"),
      response("/documents", issueInput(before.lots[0]!.id)),
    ]);
    assert.ok(!(outcomes[0]!.status === 200 && outcomes[1]!.status === 201));
    const after = await snapshot(race.id);
    assert.equal(after.lots.length, 1);
    if (outcomes[1]!.status === 201)
      assert.equal(after.lots[0]!.id, before.lots[0]!.id);
  }
  checks.push(
    "Three concurrent new-draft/correction races leave no dangling JSON lot references",
  );
  const browserBody = input("browser", "450", "1200", "ton");
  const secondaryRaw = await create("raw", "raw-secondary");
  browserBody.lines[0] = { ...browserBody.lines[0]!, gross: "500", tare: "50" };
  browserBody.lines.push({
    ...input("browser-2", "300", "3.25", "kg").lines[0]!,
    itemId: secondaryRaw.id,
    gross: "350",
    tare: "50",
  });
  await req("/documents", browserBody, "POST", 400);
  await req("/documents", { ...browserBody, lines: [] }, "POST", 400);
  const historical = await historicalDraft(browserBody);
  assert.deepEqual(historical.payload.lines, browserBody.lines);
  for (const lines of [
    browserBody.lines.slice(0, 1),
    [...browserBody.lines, { ...browserBody.lines[0]!, batch: "extra" }],
    [...browserBody.lines].reverse(),
  ]) {
    await req(
      `/documents/${historical.id}`,
      { ...editable(historical), lines },
      "PATCH",
      400,
    );
    assert.deepEqual(
      (await req<Document>(`/documents/${historical.id}`)).payload.lines,
      browserBody.lines,
    );
  }
  const historicalEdit = editable(historical);
  historicalEdit.notes = "历史草稿按旧行修改，不拆分";
  await req(`/documents/${historical.id}`, historicalEdit, "PATCH");
  let browserPosted = await post(historical);
  assert.equal(browserPosted.payload.total, "1515.00");
  const historicalBefore = await snapshot(historical.id);
  for (const lines of [
    browserBody.lines.slice(0, 1),
    [...browserBody.lines, { ...browserBody.lines[0]!, batch: "extra" }],
    [...browserBody.lines].reverse(),
  ]) {
    await req(
      `/documents/${historical.id}`,
      { ...editable(browserPosted), lines },
      "PATCH",
      400,
    );
    assert.deepEqual(await snapshot(historical.id), historicalBefore);
  }
  const oldRows = editable(browserPosted);
  oldRows.lines[0] = { ...oldRows.lines[0]!, gross: "510", weight: "460" };
  oldRows.lines[1] = { ...oldRows.lines[1]!, unitPrice: "3.5" };
  browserPosted = await req<Document>(
    `/documents/${historical.id}`,
    oldRows,
    "PATCH",
  );
  assert.equal(browserPosted.payload.total, "1602.00");
  const correctedRows = await pool.query<{
    line_index: number;
    item_id: string;
    weight: string;
    amount: string;
  }>(
    "SELECT m.line_index,l.item_id,m.weight::text,c.amount::text FROM movements m JOIN lots l ON l.id=m.lot_id JOIN charges c ON c.document_id=m.document_id AND c.line_index=m.line_index WHERE m.document_id=$1 ORDER BY m.line_index",
    [historical.id],
  );
  assert.deepEqual(correctedRows.rows, [
    { line_index: 0, item_id: raw.id, weight: "460.000", amount: "552.00" },
    {
      line_index: 1,
      item_id: secondaryRaw.id,
      weight: "300.000",
      amount: "1050.00",
    },
  ]);
  checks.push(
    "New raw receipts reject zero/multiple rows; explicit historical multi-row fixtures retain every row through viewing, draft posting and corrections, rejecting add/delete/reorder atomically",
  );
  for (const existingDoc of [draft, duplicate]) {
    const addRows = editable(existingDoc);
    addRows.lines.push({ ...addRows.lines[0]!, batch: "extra" });
    await req(`/documents/${existingDoc.id}`, addRows, "PATCH", 400);
  }
  const hiddenHistory = await req<Document>(
    `/documents/${historical.id}`,
    undefined,
    "GET",
    200,
    editor,
  );
  const hiddenHistoryEdit = editable(hiddenHistory);
  const beforeHiddenEdit = await snapshot(historical.id);
  hiddenHistoryEdit.notes = "历史多行无价格权限按原行更正备注";
  await req(
    `/documents/${historical.id}`,
    hiddenHistoryEdit,
    "PATCH",
    200,
    editor,
  );
  const afterHiddenEdit = await snapshot(historical.id);
  assert.deepEqual(afterHiddenEdit.charges, beforeHiddenEdit.charges);
  assert.deepEqual(afterHiddenEdit.lots, beforeHiddenEdit.lots);
  assert.deepEqual(afterHiddenEdit.movements, beforeHiddenEdit.movements);
  const hiddenRowsSwapped = {
    ...hiddenHistoryEdit,
    lines: [...hiddenHistoryEdit.lines].reverse(),
  };
  await req(
    `/documents/${historical.id}`,
    hiddenRowsSwapped,
    "PATCH",
    400,
    editor,
  );
  assert.equal(
    (await req<Document>(`/documents/${historical.id}`)).payload.total,
    "1602.00",
  );
  const historyLots = await pool.query<{ id: string }>(
    "SELECT lot_id id FROM movements WHERE document_id=$1 ORDER BY line_index",
    [historical.id],
  );
  const multiIssue = issueInput(historyLots.rows[0]!.id);
  multiIssue.lines = historyLots.rows.map((lot) => ({
    lotId: lot.id,
    quantity: "0",
    weight: "10",
    priceUnit: "piece",
  }));
  const multiIssued = await post(await save(multiIssue));
  assert.equal((await snapshot(multiIssued.id)).movements.length, 2);
  const product = await create("product", "product");
  const office = await create("office", "office");
  for (const kind of ["production", "opening", "office_in"] as const) {
    const other = input(kind);
    other.kind = kind;
    other.workshopId = kind === "production" ? workshop.id : undefined;
    other.customerId = undefined;
    other.lines = [0, 1].map((i) => ({
      itemId: kind === "office_in" ? office.id : product.id,
      batch: `OTHER-${stamp}-${kind}-${i}`,
      spec: "规格",
      quantity: "2",
      weight: kind === "office_in" ? "0" : "20",
      priceUnit: kind === "office_in" ? "piece" : "kg",
    }));
    if (kind === "production") {
      await req("/documents", other, "POST", 400);
      other.lines = [other.lines[0]!];
    }
    const otherPosted = await post(await save(other));
    assert.equal((await snapshot(otherPosted.id)).movements.length, kind === "production" ? 1 : 2);
    const repeated = { ...other, requestKey: randomUUID() };
    const repeatedDraft = await save(repeated);
    await req(`/documents/${repeatedDraft.id}/post`, {}, "POST", 409);
  }
  checks.push(
    "New production receipts require one row; raw issues, opening and office receipts retain multiple rows and non-raw batch uniqueness remains enforced",
  );
  const listed = await req<{ data: Document[]; total: number }>(
    `/documents?kind=raw_in&q=${stamp}&pageSize=500`,
  );
  const summary = listed.data.find(
    (row) => row.id === browserPosted.id,
  )?.raw_summary;
  assert.equal(summary?.netWeight, "760.000");
  assert.equal(summary?.itemNames.length, 2);
  assert.equal(summary?.batches.length, 2);
  const maskedList = await req<{ data: Document[]; total: number }>(
    `/documents?kind=raw_in&q=${stamp}&pageSize=500`,
    undefined,
    "GET",
    200,
    readonly,
  );
  assert.ok(
    maskedList.total > 0 &&
      maskedList.data.every((row) => row.payload.total === undefined),
  );
  checks.push(
    "Raw-in lists summarize every line with exact decimal net weight and batched draft labels; price-hidden users retain pagination counts",
  );
  const browserDraft = await save(input("browser-draft", "123", "0", "kg"));
  const audits = await pool.query(
    "SELECT details FROM audit WHERE entity_id=$1 AND action='raw_in.correct'",
    [changed.id],
  );
  assert.ok(
    audits.rows.some(
      (row) =>
        row.details.mode === "ledger" &&
        row.details.before &&
        row.details.after,
    ),
  );
  writeFileSync(
    "var/ui-feedback/raw-in-regression.json",
    JSON.stringify(
      {
        checks,
        fixtures: {
          stamp,
          warehouseId: warehouse.id,
          postedId: browserPosted.id,
          draftId: browserDraft.id,
          usedId: changed.id,
          reversedId: reversed.id,
        },
        posted: browserPosted,
      },
      null,
      2,
    ),
  );
  console.log(
    `${checks.length} isolated raw-in correction groups passed; no demo business data changed`,
  );
}
main()
  .catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "Raw-in regression failed",
    );
    process.exitCode = 1;
  })
  .finally(() => pool.end());
