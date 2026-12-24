import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "dotenv";
import { Pool } from "pg";
import { Workbook } from "exceljs-community";
import type { FreightRecord, InventorySummary, ProductStockTotals } from "../apps/api/src/schema";
import type { ShipmentSummary } from "../apps/api/src/dictionaryShipments";
import type { Document, DocumentInput, Lot, Master, ProductBatch, ProductMovementRecord, TubeShipmentDetail } from "../apps/api/src/schema";

const env = parse(readFileSync(".env.test"));
assert.equal(env.COMPOSE_PROJECT_NAME, "hairi_erp_test");
assert.equal(env.API_PORT, "3198");
assert.notEqual(env.DATABASE_URL, parse(readFileSync(".env")).DATABASE_URL);
const pool = new Pool({ connectionString: env.DATABASE_URL });
const base = "http://127.0.0.1:3198/api";
const stamp = `WH-${Date.now().toString(36)}`;
const checks: string[] = [];
let token = "";
function pass(name: string) { checks.push(name); console.log(`通过 ${name}`); }
async function response(path: string, body?: unknown, method = body === undefined ? "GET" : "POST", auth = token) {
  const res = await fetch(base + path, { method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth}` },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json() as unknown };
}
async function req<T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST", expected = method === "POST" ? 201 : 200, auth = token) {
  const res = await response(path, body, method, auth);
  assert.equal(res.status, expected, `${method} ${path}: ${JSON.stringify(res.data)}`);
  return res.data as T;
}
async function main() {
  token = (await req<{ token: string }>("/auth/login", { username: "admin", password: env.SEED_ADMIN_PASSWORD })).token;
  const me = await req<{ id: string; name: string }>("/auth/me");
  const create = async (kind: Master["kind"], suffix: string = kind) => {
    const body = { kind, code: `${stamp}-${suffix}`, name: `${stamp}-${suffix}`, data: {} };
    return { ...body, ...(await req<{ id: string }>("/dictionary", body)) };
  };
  const [warehouse, workshop, product, productB, customer, logistics, salesperson, tube] = await Promise.all([
    create("warehouse"), create("workshop"), create("product"), create("product", "second"),
    create("customer"), create("logistics"), create("salesperson"), create("tube"),
  ]);
  let serial = 0;
  const make = (kind: DocumentInput["kind"] = "production", lines?: DocumentInput["lines"], extra: Partial<DocumentInput> = {}): DocumentInput => ({
    kind, businessDate: "2026-12-11", actualTime: "2026-12-11T08:02:03+08:00", operator: "仓储隔离回归",
    warehouseId: warehouse.id, workshopId: kind === "production" ? workshop.id : undefined,
    notes: stamp, requestKey: randomUUID(), priceFlag: "unconfirmed", tubes: [], materials: [],
    lines: lines ?? [{ itemId: product.id, batch: `${stamp}-${++serial}`, spec: "规格甲", quantity: "10", weight: "100", priceUnit: "kg" }], ...extra,
  });
  const save = (body: DocumentInput, expected = 201) => req<Document>("/documents/warehouse/save", body, "POST", expected);
  const get = (id: string) => req<Document>(`/documents/${id}`);
  const patchBody = (doc: Document, patch: Partial<DocumentInput> = {}): DocumentInput => {
    const { snapshots: _s, total: _t, deposit: _d, reason: _r, warehouseRevision: _v, fulfillment: _f, ...body } = doc.payload;
    return { ...body, ...patch, expectedRevision: doc.payload.warehouseRevision ?? 0 };
  };
  const edit = (doc: Document, patch: Partial<DocumentInput> = {}, expected = 200) =>
    req<Document>(`/documents/${doc.id}/warehouse/save`, patchBody(doc, patch), "PATCH", expected);
  const remove = (doc: Document, expected = 201) => req(`/documents/${doc.id}/warehouse/delete`, {
    expectedRevision: doc.payload.warehouseRevision ?? 0, reason: "隔离回归验证撤销",
  }, "POST", expected);
  const lotFor = async (origin: Document) => (await req<{ data: Lot[] }>(`/inventory/product?warehouseId=${warehouse.id}&pageSize=500`)).data.find((lot) => lot.origin_id === origin.id)!;
  const balance = async (lot: Lot, qty: string, weight: string) => {
    const row = (await pool.query<{ quantity: string; weight: string }>("SELECT quantity::text,weight::text FROM lots WHERE id=$1", [lot.id])).rows[0]!;
    assert.equal(Number(row.quantity), Number(qty)); assert.equal(Number(row.weight), Number(weight));
    const sum = (await pool.query<{ quantity: string; weight: string }>("SELECT sum(quantity)::text quantity,sum(weight)::text weight FROM movements WHERE lot_id=$1", [lot.id])).rows[0]!;
    assert.equal(Number(sum.quantity), Number(qty)); assert.equal(Number(sum.weight), Number(weight));
  };
  const state = async () => (await pool.query(
    `SELECT (SELECT count(*)::int FROM documents WHERE warehouse_id=$1) documents,
      (SELECT count(*)::int FROM movements m JOIN documents d ON d.id=m.document_id WHERE d.warehouse_id=$1) movements,
      (SELECT count(*)::int FROM charges c JOIN documents d ON d.id=c.document_id WHERE d.warehouse_id=$1) charges,
      (SELECT count(*)::int FROM tube_issues t JOIN documents d ON d.id=t.document_id WHERE d.warehouse_id=$1) tubes,
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM lots l WHERE warehouse_id=$1) lots,
      (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM documents d WHERE d.warehouse_id=$1) document_rows,
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM charges c JOIN documents d ON d.id=c.document_id WHERE d.warehouse_id=$1) charge_rows,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM tube_issues t JOIN documents d ON d.id=t.document_id WHERE d.warehouse_id=$1) tube_rows,
      (SELECT count(*)::int FROM audit a JOIN documents d ON d.id::text=a.entity_id WHERE d.warehouse_id=$1) audit`, [warehouse.id],
  )).rows[0];
  const unchanged = async (fn: () => Promise<unknown>) => { const before = await state(); await fn(); assert.deepEqual(await state(), before); };
  const inboundBody = make();
  const [inbound, same] = await Promise.all([save(inboundBody), save(inboundBody)]);
  assert.equal(inbound.id, same.id); assert.equal(inbound.status, "posted");
  const lot = await lotFor(inbound); await balance(lot, "10", "100");
  const second = await save(make("opening", [{ itemId: productB.id, batch: inboundBody.lines[0]!.batch, spec: "规格乙", quantity: "20", weight: "200", priceUnit: "kg" }]));
  const lotB = await lotFor(second);
  assert.notEqual(lot.id, lotB.id);
  await save(make("production", undefined, { businessDate: "2026-12-10", actualTime: "2026-12-10T16:05:00Z" }));
  const listPath = `/inventory/product/batches?warehouseId=${warehouse.id}&start=2026-12-11&end=2026-12-11`;
  const [entryA, entryB] = await Promise.all([req<{ data: ProductBatch[]; total: number }>(listPath), req<{ data: ProductBatch[]; total: number }>(listPath)]);
  assert.deepEqual(entryA, entryB); assert.equal(entryA.total, 3);
  assert.equal((await req<{ total: number }>(listPath.replace("start=2026-12-11&end=2026-12-11", "start=2026-12-10&end=2026-12-10"))).total, 0);
  pass("入库原子保存、重复请求单次入库、既有批次查询兼容、同名批号保留 lot 身份和真实时间筛选");

  const saleLine = (stock: Lot, quantity: string, weight: string, unitPrice = "12") => ({ lotId: stock.id, quantity, weight, unitPrice, priceUnit: "piece" as const });
  let recordSale = await save(make("shipment", [saleLine(lot, "2", "15")], { customerId: customer.id, salespersonId: salesperson.id }));
  const recordCombo = await save(make("shipment", [saleLine(lot, "3", "22"), saleLine(lotB, "1", "8", "20")], { customerId: customer.id, salespersonId: salesperson.id }));
  const recordsPath = (kind: string) => `/documents?kind=${kind}&warehouseId=${warehouse.id}&q=${encodeURIComponent(lot.batch)}&start=2026-12-11&end=2026-12-11&pageSize=15`;
  const receipts = await req<{ data: Document[]; total: number }>(recordsPath("production"));
  const issues = await req<{ data: Document[]; total: number }>(recordsPath("shipment"));
  assert.equal(receipts.total, 1); assert.equal(receipts.data[0]!.id, inbound.id);
  assert.equal(receipts.data[0]!.payload.lines[0]!.quantity, "10"); assert.equal(receipts.data[0]!.payload.lines[0]!.weight, "100");
  const previousBusinessDay = await req<{ data: Document[]; total: number }>(`/documents?kind=production&warehouseId=${warehouse.id}&start=2026-12-10&end=2026-12-10`);
  assert.equal(previousBusinessDay.total, 1); assert.equal(previousBusinessDay.data[0]!.business_date, "2026-12-10");
  assert.equal(previousBusinessDay.data[0]!.payload.actualTime, "2026-12-10T16:05:00Z");
  assert.equal(issues.total, 2); assert.equal(issues.data.find((doc) => doc.id === recordSale.id)!.payload.lines[0]!.quantity, "2");
  assert.equal(issues.data.find((doc) => doc.id === recordCombo.id)!.payload.lines.length, 2);
  assert.equal(issues.data.find((doc) => doc.id === recordCombo.id)!.payload.lines[0]!.quantity, "3");
  await balance(lot, "5", "63"); await balance(lotB, "19", "192");
  const stockRows = (await req<{ data: Lot[] }>(`/inventory/product?warehouseId=${warehouse.id}&end=2026-12-11&pageSize=500`)).data;
  assert.equal(Number(stockRows.find((row) => row.id === lot.id)!.quantity), 5);
  assert.equal(Number(stockRows.find((row) => row.id === lot.id)!.weight), 63);
  const stockBeforeVerification = await state();
  recordSale = await req<Document>(`/documents/${recordSale.id}/warehouse/ship`, { logisticsId: logistics.id, waybill: "记录职责分离核验", expectedRevision: recordSale.payload.warehouseRevision });
  assert.deepEqual((await state()).lots, stockBeforeVerification.lots);
  assert.equal((await get(recordCombo.id)).payload.fulfillment?.state, "pending");
  recordSale = await edit(recordSale, { lines: [{ ...recordSale.payload.lines[0]!, quantity: "1", weight: "10" }] });
  await balance(lot, "6", "68"); assert.equal((await get(recordCombo.id)).payload.lines[0]!.quantity, "3");
  assert.equal((await req<{ data: Document[] }>(recordsPath("production"))).data[0]!.payload.lines[0]!.quantity, "10");
  await remove(recordCombo); await balance(lot, "9", "90"); await balance(lotB, "20", "200");
  const removedIssue = (await req<{ data: Document[] }>(recordsPath("shipment"))).data.find((doc) => doc.id === recordCombo.id)!;
  assert.equal(removedIssue.status, "reversed"); assert.equal(removedIssue.payload.lines[0]!.quantity, "3");
  assert.equal((await get(recordSale.id)).payload.lines[0]!.quantity, "1");
  await remove(recordSale); await balance(lot, "10", "100");
  pass("一笔入库与同批两笔普通/组合出库按交易记录独立显示、库存唯一汇总5件63kg、局部更正撤销及物流核验职责分离");
  const saleBody = make("shipment", [saleLine(lot, "2", "15")], { customerId: customer.id, salespersonId: salesperson.id,
    tubes: [{ specId: tube.id, quantity: 2, unitPrice: "5" }] });
  let [sale, sameSale] = await Promise.all([save(saleBody), save(saleBody)]);
  assert.equal(sale.id, sameSale.id); assert.equal(sale.payload.total, "24.00"); assert.equal(sale.payload.deposit, "10.00");
  assert.equal(sale.payload.snapshots?.salesperson?.id, salesperson.id); assert.equal(sale.payload.snapshots?.salesperson?.name, salesperson.name);
  assert.equal(sale.payload.fulfillment?.state, "pending"); await balance(lot, "8", "85");
  pass("普通出库重复只扣一次、销售员真实 ID/名称、货款按件与筒管押金分别登记");
  const beforeShip = await state();
  await req(`/documents/${sale.id}/warehouse/ship`, { logisticsId: logistics.id, expectedRevision: sale.payload.warehouseRevision }, "POST", 400);
  const shipBody = { logisticsId: logistics.id, waybill: `${stamp}-WAYBILL`, vehicle: "测试车牌", expectedRevision: sale.payload.warehouseRevision! };
  const [verified, repeatVerified] = await Promise.all([
    req<Document>(`/documents/${sale.id}/warehouse/ship`, shipBody), req<Document>(`/documents/${sale.id}/warehouse/ship`, shipBody),
  ]);
  assert.equal(verified.payload.warehouseRevision, repeatVerified.payload.warehouseRevision);
  assert.equal(verified.payload.fulfillment?.verifiedBy, me.id); assert.equal(verified.payload.fulfillment?.verifiedName, me.name);
  assert.ok(verified.payload.fulfillment?.verifiedAt); assert.equal(verified.payload.fulfillment?.state, "verified");
  const afterShip = await state();
  for (const key of ["documents", "movements", "charges", "tubes", "lots"]) assert.deepEqual(afterShip[key], beforeShip[key]);
  await balance(lot, "8", "85");
  pass("发货承运商与运输标识校验、核验人员时间留存、并发重复核验不扣库存不增货款筒管");

  sale = await edit(verified, { lines: [{ ...verified.payload.lines[0]!, quantity: "3", weight: "20", unitPrice: "13" }],
    tubes: [{ specId: tube.id, quantity: 3, unitPrice: "6" }] });
  assert.equal(sale.payload.total, "39.00"); assert.equal(sale.payload.deposit, "18.00");
  assert.equal(sale.payload.fulfillment?.state, "needs_review"); assert.equal(sale.payload.fulfillment?.verifiedAt, verified.payload.fulfillment?.verifiedAt);
  await balance(lot, "7", "80");
  sale = await edit(sale, { lines: [{ ...sale.payload.lines[0]!, quantity: "2", weight: "17" }] });
  await balance(lot, "8", "83");
  const concurrentBodies = ["3", "4"].map((quantity) => patchBody(sale, { lines: [{ ...sale.payload.lines[0]!, quantity, weight: "20" }] }));
  const concurrent = await Promise.all(concurrentBodies.map((body) => response(`/documents/${sale.id}/warehouse/save`, body, "PATCH")));
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409]);
  sale = await get(sale.id);
  const duplicateEditBody = patchBody(sale, { notes: `${stamp}-metadata` });
  const duplicateEdits = await Promise.all([0, 1].map(() => req<Document>(`/documents/${sale.id}/warehouse/save`, duplicateEditBody, "PATCH")));
  assert.equal(duplicateEdits[0]!.payload.warehouseRevision, duplicateEdits[1]!.payload.warehouseRevision);
  sale = duplicateEdits[0]!;
  sale = await edit(sale, { salespersonId: undefined, logisticsId: undefined, waybill: undefined, vehicle: undefined });
  assert.equal(sale.payload.salespersonId, undefined); assert.equal(sale.payload.snapshots?.salesperson, undefined);
  assert.equal(sale.payload.logisticsId, undefined); assert.equal(sale.payload.waybill, undefined);
  assert.equal(sale.payload.fulfillment?.verifiedAt, verified.payload.fulfillment?.verifiedAt);
  await Promise.all([remove(sale), remove(sale)]); await balance(lot, "10", "100");
  assert.equal((await pool.query("SELECT count(*)::int n FROM documents WHERE reverse_of=$1", [sale.id])).rows[0].n, 1);
  assert.equal(Number((await pool.query("SELECT sum(c.amount)::text n FROM charges c JOIN documents d ON d.id=c.document_id WHERE d.id=$1 OR d.reverse_of=$1", [sale.id])).rows[0].n), 0);
  const tubes = await req<{ data: { document_id: string; balance: string }[] }>(`/tubes?customerId=${customer.id}`);
  assert.equal(Number(tubes.data.find((t) => t.document_id === sale.id)?.balance), 0);
  pass("出库按实际量增减更正、货款押金同步、核验失效保留历史、并发版本冲突、重复修改与重复删除幂等");

  let combo = await save(make("shipment", [saleLine(lot, "2", "11", "10"), saleLine(lotB, "3", "22", "20")], {
    customerId: customer.id, salespersonId: salesperson.id,
  }));
  assert.equal(combo.payload.total, "80.00"); await balance(lot, "8", "89"); await balance(lotB, "17", "178");
  const listAfter = await req<{ data: ProductBatch[] }>(listPath);
  assert.equal(listAfter.data.find((stock) => stock.id === lot.id)?.pendingCount, 1);
  assert.equal(listAfter.data.find((stock) => stock.id === lotB.id)?.pendingCount, 1);
  for (const stock of [lot, lotB]) {
    const records = await req<{ outbound: Document[] }>(`/inventory/lot/${stock.id}/records`);
    assert.equal(records.outbound.filter((record) => record.id === combo.id).length, 1);
  }
  await unchanged(() => edit(combo, { lines: [{ ...combo.payload.lines[0]!, quantity: "3", weight: "15" }, { ...combo.payload.lines[1]!, quantity: "50" }] }, 409));
  combo = await edit(combo, { lines: [{ ...combo.payload.lines[0]!, quantity: "1", weight: "9" }, { ...combo.payload.lines[1]!, quantity: "4", weight: "25" }] });
  await balance(lot, "9", "91"); await balance(lotB, "16", "175");
  combo = await req<Document>(`/documents/${combo.id}/warehouse/ship`, { logisticsId: logistics.id, vehicle: "组合运输", expectedRevision: combo.payload.warehouseRevision });
  await balance(lot, "9", "91"); await balance(lotB, "16", "175");
  await remove(combo); await balance(lot, "10", "100"); await balance(lotB, "20", "200");
  pass("组合出库跨批次独立数量重量价格、两批次关联同一真实出库、全单更正回滚、发货与删除全单一致");

  await unchanged(() => save(make("shipment", [saleLine(lot, "11", "1")], { customerId: customer.id }), 409));
  await unchanged(() => save(make("shipment", [saleLine(lot, "1", "101")], { customerId: customer.id }), 409));
  await unchanged(() => save(make("shipment", [saleLine(lot, "0", "10")], { customerId: customer.id }), 400));
  await unchanged(() => save(make("shipment", [saleLine(lot, "1", "10")], { customerId: customer.id, salespersonId: logistics.id }), 400));
  const raceBody = () => make("shipment", [saleLine(lot, "7", "70")], { customerId: customer.id });
  const race = await Promise.all([raceBody(), raceBody()].map((body) => response("/documents/warehouse/save", body)));
  assert.deepEqual(race.map((res) => res.status).sort(), [201, 409]);
  await balance(lot, "3", "30");
  await remove(race.find((res) => res.status === 201)!.data as Document); await balance(lot, "10", "100");
  pass("件数重量分别拒绝超库、零数量及伪造销售员拒绝、并发抢库防负数、失败不残留草稿");

  let actualInbound = await get(inbound.id);
  actualInbound = await edit(actualInbound, { lines: [{ ...actualInbound.payload.lines[0]!, quantity: "12", weight: "125" }] });
  await balance(lot, "12", "125");
  actualInbound = await edit(actualInbound, { lines: [{ ...actualInbound.payload.lines[0]!, quantity: "9", weight: "95" }] });
  await balance(lot, "9", "95");
  const dependentSale = await save(make("shipment", [saleLine(lot, "4", "40")], { customerId: customer.id }));
  await unchanged(() => edit(actualInbound, { lines: [{ ...actualInbound.payload.lines[0]!, quantity: "3", weight: "95" }] }, 409));
  await unchanged(() => edit(actualInbound, { lines: [{ ...actualInbound.payload.lines[0]!, quantity: "9", weight: "30" }] }, 409));
  await unchanged(() => remove(actualInbound, 400));
  await unchanged(() => edit(actualInbound, { lines: [{ ...actualInbound.payload.lines[0]!, batch: "改动已用批次" }] }, 400));
  pass("入库实际件数重量增减差量、已消耗量分别保护、存在后续出库时删除或身份更正整体回滚");
  const historicalInbound = await save(make()); const historicalLot = await lotFor(historicalInbound);
  const historicalSale = await save(make("shipment", [saleLine(historicalLot, "8", "80")], { customerId: customer.id }));
  await save(make("shipment_return", [{ ...saleLine(historicalLot, "2", "20"), sourceLine: 0 }], {
    businessDate: "2026-12-12", customerId: customer.id, sourceId: historicalSale.id,
  }));
  await balance(historicalLot, "4", "40");
  await unchanged(() => edit(historicalInbound, { lines: [{ ...historicalInbound.payload.lines[0]!, quantity: "7", weight: "70" }] }, 400));
  await balance(historicalLot, "4", "40");
  pass("当前余量足够但较早业务日会负库存的更正仍整单拒绝");

  const returned = await save(make("shipment_return", [{ ...saleLine(lot, "1", "7"), sourceLine: 0 }], {
    customerId: customer.id, sourceId: dependentSale.id,
  }));
  await balance(lot, "6", "62");
  assert.equal(returned.payload.total, "-12.00");
  await unchanged(() => edit(dependentSale, { lines: [{ ...dependentSale.payload.lines[0]!, quantity: "5" }] }, 400));
  await unchanged(() => remove(dependentSale, 400));
  pass("客户退货回原 lot 与负货款兼容、有退货出库不允许半成功修改或删除");
  const financeSale = await save(make("shipment", [saleLine(lotB, "2", "12")], { customerId: customer.id }));
  const chargeId = (await pool.query<{ id: string }>("SELECT id FROM charges WHERE document_id=$1", [financeSale.id])).rows[0]!.id;
  await req(`/finance/charges/${chargeId}/confirm`, {});
  await unchanged(() => edit(financeSale, { lines: [{ ...financeSale.payload.lines[0]!, quantity: "3" }] }, 400));
  await unchanged(() => remove(financeSale, 400));
  const tubeSale = await save(make("shipment", [saleLine(lotB, "1", "9")], { customerId: customer.id,
    tubes: [{ specId: tube.id, quantity: 2, unitPrice: "3" }] }));
  const tubeId = (await pool.query<{ id: string }>("SELECT id FROM tube_issues WHERE document_id=$1", [tubeSale.id])).rows[0]!.id;
  await req("/tubes/returns", { issueId: tubeId, quantity: 1, businessDate: "2026-12-11", requestKey: randomUUID() });
  await unchanged(() => edit(tubeSale, { tubes: [{ specId: tube.id, quantity: 3, unitPrice: "3" }] }, 400));
  await unchanged(() => remove(tubeSale, 400));
  pass("财务确认与筒管归还依赖阻止库存/货款/押金更正和删除，事务完整回滚");

  const allocatedSale = await save(make("shipment", [saleLine(lotB, "1", "4")], { customerId: customer.id, salespersonId: salesperson.id }));
  const allocatedCharge = (await pool.query<{ id: string }>("SELECT id FROM charges WHERE document_id=$1", [allocatedSale.id])).rows[0]!.id;
  await req(`/finance/charges/${allocatedCharge}/confirm`, {});
  const payment = await req<{ id: string }>("/finance/payments", { partyId: customer.id, direction: "receipt", amount: "12",
    businessDate: "2026-12-11", method: "隔离测试", reference: stamp, requestKey: randomUUID() });
  const allocation = await req<{ id: string }>("/finance/allocations", { paymentId: payment.id, chargeId: allocatedCharge, amount: "12", requestKey: randomUUID() });
  await unchanged(() => edit(allocatedSale, { lines: [{ ...allocatedSale.payload.lines[0]!, quantity: "2" }] }, 400));
  await unchanged(() => remove(allocatedSale, 400));
  assert.ok(allocation.id);
  const linkedInbound = await save(make());
  const linkedLot = await lotFor(linkedInbound);
  const externalDraft = await req<Document>("/documents", make("shipment", [saleLine(linkedLot, "1", "3")], { customerId: customer.id }));
  await unchanged(() => remove(linkedInbound, 400));
  await unchanged(() => edit(linkedInbound, { lines: [{ ...linkedInbound.payload.lines[0]!, batch: `${stamp}-external-change` }] }, 400));
  await remove(externalDraft);
  pass("真实财务核销与外链草稿存在时整单回滚，记录内容、货款、筒管和库存均保持原值");

  const pendingA = await save(make("shipment", [saleLine(lotB, "1", "2")], { customerId: customer.id }));
  const pendingB = await save(make("shipment", [saleLine(lotB, "1", "3")], { customerId: customer.id }));
  const pendingRecords = await req<{ outbound: Document[] }>(`/inventory/lot/${lotB.id}/records`);
  assert.ok(pendingRecords.outbound.some((doc) => doc.id === pendingA.id));
  assert.ok(pendingRecords.outbound.some((doc) => doc.id === pendingB.id));
  const pendingBefore = await state();
  await req(`/documents/${pendingA.id}/warehouse/ship`, { logisticsId: logistics.id, waybill: "仅核验第一笔", expectedRevision: pendingA.payload.warehouseRevision });
  assert.equal((await get(pendingB.id)).payload.fulfillment?.state, "pending");
  assert.deepEqual((await state()).lots, pendingBefore.lots);
  await remove(await get(pendingA.id)); await remove(pendingB);
  const editDeleteSale = await save(make("shipment", [saleLine(lotB, "1", "3")], { customerId: customer.id }));
  const editDelete = await Promise.all([
    response(`/documents/${editDeleteSale.id}/warehouse/save`, patchBody(editDeleteSale, { lines: [{ ...editDeleteSale.payload.lines[0]!, quantity: "2", weight: "6" }] }), "PATCH"),
    response(`/documents/${editDeleteSale.id}/warehouse/delete`, { expectedRevision: editDeleteSale.payload.warehouseRevision, reason: "并发改删验证" }),
  ]);
  assert.equal(editDelete.filter((res) => [200, 201].includes(res.status)).length, 1);
  assert.ok(editDelete.some((res) => res.status === 409));
  const editDeleteFinal = await get(editDeleteSale.id);
  if (editDeleteFinal.status === "posted") await remove(editDeleteFinal);
  pass("同批次多笔待发货明确保留记录身份、只核验选中一笔、并发改删单一生效");

  const legacyDraftBody = make("shipment", [saleLine(lotB, "1", "5")], { customerId: customer.id });
  const legacyDraft = await req<Document>("/documents", legacyDraftBody);
  assert.equal(legacyDraft.status, "draft");
  const legacySaved = await edit(legacyDraft); assert.equal(legacySaved.status, "posted");
  const legacy = await req<Document>("/documents", make("shipment", [saleLine(lotB, "1", "5")], { customerId: customer.id, waybill: "旧单物流" }));
  const postedLegacy = await req<Document>(`/documents/${legacy.id}/post`, {});
  assert.equal(postedLegacy.payload.fulfillment, undefined); assert.equal(postedLegacy.payload.waybill, "旧单物流");
  const missingStock = await req<Document>("/documents", make("shipment", [saleLine(lotB, "1", "2")], { customerId: customer.id }));
  await pool.query("UPDATE documents SET status='posted' WHERE id=$1", [missingStock.id]);
  await unchanged(() => req(`/documents/${missingStock.id}/warehouse/ship`, { logisticsId: logistics.id, waybill: "不完整历史不可核验", expectedRevision: 0 }, "POST", 400));
  await unchanged(() => remove(missingStock, 400));
  const legacyList = await req<{ data: ProductBatch[] }>(listPath);
  assert.equal(legacyList.data.find((l) => l.id === lotB.id)?.pendingCount, 4); // financeSale, tubeSale, allocatedSale, completed legacy draft
  const drafts = (await pool.query("SELECT count(*)::int n FROM documents WHERE warehouse_id=$1 AND status='draft'", [warehouse.id])).rows[0].n;
  assert.equal(drafts, 0);
  pass("历史 API 草稿不自动执行、按权限继续完成、旧物流记录不误标待发货、新仓储失败无空草稿");

  const unconsumed = await save(make()); const unconsumedLot = await lotFor(unconsumed);
  await remove(unconsumed); await balance(unconsumedLot, "0", "0");
  assert.equal((await get(unconsumed.id)).status, "reversed");
  assert.equal((await pool.query("SELECT count(*)::int n FROM lots WHERE id=$1", [unconsumedLot.id])).rows[0].n, 1);
  pass("入库删除反向清零且保留原单、lot、流水和审计");

  const password = `Wh-${randomUUID()}!`;
  const role = await req<{ id: string }>("/system/roles", { name: `${stamp}-weak`, permissions: ["warehouse:view", "warehouse:edit"] });
  const weak = await req<{ id: string }>("/system/users", { username: `wh_${stamp.slice(3)}_weak`, name: "仓储弱权限", password, roleIds: [role.id], customerIds: null, warehouseIds: null, workshopIds: null });
  assert.ok(weak.id);
  const weakToken = (await req<{ token: string }>("/auth/login", { username: `wh_${stamp.slice(3)}_weak`, password })).token;
  await req("/documents/warehouse/save", make(), "POST", 403, weakToken);
  await req(`/documents/${financeSale.id}/warehouse/delete`, { expectedRevision: financeSale.payload.warehouseRevision, reason: "拒绝弱权限" }, "POST", 403, weakToken);
  await req(`/documents/${financeSale.id}/warehouse/ship`, { logisticsId: logistics.id, waybill: "不应核验", expectedRevision: financeSale.payload.warehouseRevision }, "POST", 403, weakToken);
  const noPriceRole = await req<{ id: string }>("/system/roles", { name: `${stamp}-no-price`, permissions: ["warehouse:view", "warehouse:create", "warehouse:edit", "warehouse:post", "warehouse:reverse"] });
  await req("/system/users", { username: `wh_${stamp.slice(3)}_np`, name: "仓储无价格权限", password, roleIds: [noPriceRole.id], customerIds: null, warehouseIds: null, workshopIds: null });
  const noPriceToken = (await req<{ token: string }>("/auth/login", { username: `wh_${stamp.slice(3)}_np`, password })).token;
  const pricedSale = await save(make("shipment", [saleLine(lotB, "1", "3")], { customerId: customer.id, tubes: [{ specId: tube.id, quantity: 2, unitPrice: "3" }] }));
  const maskedSale = await req<Document>(`/documents/${pricedSale.id}`, undefined, "GET", 200, noPriceToken);
  assert.equal(maskedSale.payload.lines[0]!.unitPrice, undefined); assert.equal(maskedSale.payload.total, undefined);
  const maskedPatch = patchBody(maskedSale, { lines: [{ ...maskedSale.payload.lines[0]!, quantity: "2", weight: "6" }],
    tubes: [{ specId: tube.id, quantity: 3, unitPrice: "0" }] });
  await req(`/documents/${pricedSale.id}/warehouse/save`, maskedPatch, "PATCH", 200, noPriceToken);
  const preservedPrices = await get(pricedSale.id);
  assert.equal(preservedPrices.payload.lines[0]!.unitPrice, "12"); assert.equal(preservedPrices.payload.total, "24.00");
  assert.equal(preservedPrices.payload.tubes[0]!.unitPrice, "3"); assert.equal(preservedPrices.payload.deposit, "9.00");
  await remove(preservedPrices);
  const secondTube = await create("tube", "second-tube");
  await req(`/dictionary/${secondTube.id}`, { kind: "tube", name: secondTube.name, data: { spec: "外径 75 mm" } }, "PATCH");
  const waiverOrigin = await save(make("production", [{ itemId: product.id, batch: `${stamp}-waiver-stock`, spec: "免押金验收规格", quantity: "100", weight: "1000", priceUnit: "kg" }]));
  const waiverLot = await lotFor(waiverOrigin);
  const tubeLines = [{ specId: tube.id, quantity: 3, unitPrice: "2.5" }, { specId: secondTube.id, quantity: 2, unitPrice: "4" }];
  let regularTubes = await save(make("shipment", [saleLine(waiverLot, "1", "2")], { customerId: customer.id, tubes: tubeLines }));
  assert.equal(regularTubes.payload.tubeDepositWaived, undefined); assert.equal(regularTubes.payload.deposit, "15.50");
  const waivedBody = make("shipment", [saleLine(waiverLot, "1", "2")], { customerId: customer.id, tubeDepositWaived: true,
    tubes: tubeLines.map((tube) => ({ ...tube, unitPrice: "99" })) });
  const [waived, waivedReplay] = await Promise.all([save(waivedBody), save(waivedBody)]);
  assert.equal(waived.id, waivedReplay.id); assert.equal(waived.payload.tubeDepositWaived, true);
  assert.equal(waived.payload.deposit, "0.00"); assert.equal(waived.payload.total, "12.00");
  assert.deepEqual(waived.payload.tubes.map((tube) => [tube.specId, tube.quantity, tube.unitPrice]), [[tube.id, 3, "0"], [secondTube.id, 2, "0"]]);
  const actualTubeRows = (await pool.query<{ id: string; spec_id: string; quantity: number; unit_price: string }>(
    "SELECT id,spec_id,quantity,unit_price FROM tube_issues WHERE document_id=$1 ORDER BY line_index", [waived.id],
  )).rows;
  assert.equal(actualTubeRows.length, 2); assert.deepEqual(actualTubeRows.map((tube) => [tube.quantity, Number(tube.unit_price)]), [[3, 0], [2, 0]]);
  await balance(waiverLot, "98", "996");
  const waivedEmpty = await save(make("shipment", [saleLine(waiverLot, "1", "2")], { customerId: customer.id, tubes: [], tubeDepositWaived: true }));
  assert.equal(waivedEmpty.payload.deposit, "0.00"); assert.equal(waivedEmpty.payload.tubes.length, 0);
  assert.equal((await pool.query("SELECT count(*)::int n FROM tube_issues WHERE document_id=$1", [waivedEmpty.id])).rows[0].n, 0);
  pass("免押金服务端规范零单价与零合计、单多规格数量保留、重复保存单次入账、无筒管仍可保存且货款库存独立");

  const beforeWaiverEdit = await state();
  regularTubes = await edit(regularTubes, { tubeDepositWaived: true });
  assert.equal(regularTubes.payload.deposit, "0.00"); assert.ok(regularTubes.payload.tubes.every((tube) => tube.unitPrice === "0"));
  assert.deepEqual((await state()).lots, beforeWaiverEdit.lots); assert.equal(regularTubes.payload.total, "12.00");
  assert.equal((await get(regularTubes.id)).payload.tubeDepositWaived, true);
  regularTubes = await edit(regularTubes, { tubeDepositWaived: false, tubes: tubeLines });
  assert.equal(regularTubes.payload.deposit, "15.50"); assert.equal(regularTubes.payload.tubeDepositWaived, false);
  assert.equal(Number((await pool.query("SELECT sum(quantity*unit_price)::text amount FROM tube_issues WHERE document_id=$1", [regularTubes.id])).rows[0].amount), 15.5);
  const replayWaiver = patchBody(regularTubes, { tubeDepositWaived: true });
  const repeatedWaivers = await Promise.all([0, 1].map(() => req<Document>(`/documents/${regularTubes.id}/warehouse/save`, replayWaiver, "PATCH")));
  assert.equal(repeatedWaivers[0]!.payload.warehouseRevision, repeatedWaivers[1]!.payload.warehouseRevision);
  assert.equal(repeatedWaivers[0]!.payload.deposit, "0.00");
  const oldTubeDraft = await req<Document>("/documents", make("shipment", [saleLine(waiverLot, "1", "2")], {
    customerId: customer.id, tubes: [{ specId: tube.id, quantity: 2, unitPrice: "7" }],
  }));
  let completedTubeDraft = await edit(oldTubeDraft, { tubeDepositWaived: true });
  assert.equal(completedTubeDraft.status, "posted"); assert.equal(completedTubeDraft.payload.deposit, "0.00");
  assert.equal(completedTubeDraft.payload.tubes[0]!.unitPrice, "0");
  const explicitWaiverDraft = await req<Document>("/documents", make("shipment", [saleLine(waiverLot, "1", "2")], {
    customerId: customer.id, tubeDepositWaived: true, tubes: [{ specId: tube.id, quantity: 1, unitPrice: "123" }],
  }));
  assert.equal(explicitWaiverDraft.payload.tubes[0]!.unitPrice, "0");
  const postedWaiverDraft = await req<Document>(`/documents/${explicitWaiverDraft.id}/post`, {});
  assert.equal(postedWaiverDraft.payload.deposit, "0.00");
  pass("免押金更正与取消按既有行同步、重开回显、并发幂等、旧草稿完成及原保存过账API兼容");

  await req("/tubes/returns", { issueId: actualTubeRows[0]!.id, quantity: 1, businessDate: "2026-12-11", requestKey: randomUUID() });
  const waiverReport = await req<{ data: { document_id: string; spec_id: string; balance: string; deposit: string }[]; returns: { issue_id: string; refund: string }[] }>(`/tubes?customerId=${customer.id}&pageSize=500`);
  assert.equal(Number(waiverReport.data.find((row) => row.document_id === waived.id && row.spec_id === tube.id)!.balance), 2);
  assert.equal(Number(waiverReport.data.find((row) => row.document_id === waived.id && row.spec_id === tube.id)!.deposit), 0);
  assert.equal(Number(waiverReport.returns.find((row) => row.issue_id === actualTubeRows[0]!.id)!.refund), 0);
  await unchanged(() => edit(waived, { tubeDepositWaived: false, tubes: tubeLines }, 400));
  await unchanged(() => edit(tubeSale, { tubeDepositWaived: true }, 400));
  await unchanged(() => edit(financeSale, { tubeDepositWaived: true }, 400));
  await unchanged(() => edit(allocatedSale, { tubeDepositWaived: true }, 400));
  pass("免押金筒管归还数量与零退款保持，已有归还、财务确认和核销时改价格意图整单拒绝");

  const unpricedLine = { lotId: waiverLot.id, quantity: "1", weight: "2", priceUnit: "piece" as const };
  await unchanged(() => req("/documents/warehouse/save", make("shipment", [unpricedLine], {
    customerId: customer.id, tubeDepositWaived: true, tubes: [{ specId: tube.id, quantity: 1, unitPrice: "0" }],
  }), "POST", 403, noPriceToken));
  const hiddenWaiver = await req<Document>(`/documents/${completedTubeDraft.id}`, undefined, "GET", 200, noPriceToken);
  await unchanged(() => req(`/documents/${completedTubeDraft.id}/warehouse/save`, patchBody(hiddenWaiver, { tubeDepositWaived: false,
    tubes: [{ specId: tube.id, quantity: 2, unitPrice: "0" }],
  }), "PATCH", 403, noPriceToken));
  completedTubeDraft = await req<Document>(`/documents/${completedTubeDraft.id}/warehouse/save`, patchBody(hiddenWaiver, {
    tubes: [{ specId: tube.id, quantity: 3, unitPrice: "0" }],
  }), "PATCH", 200, noPriceToken);
  const preservedWaiver = await get(completedTubeDraft.id);
  assert.equal(preservedWaiver.payload.tubeDepositWaived, true); assert.equal(preservedWaiver.payload.deposit, "0.00");
  assert.equal(preservedWaiver.payload.tubes[0]!.quantity, 3);
  await unchanged(() => save(make("production", undefined, { tubeDepositWaived: true }), 400));
  const beforeFreeShipment = await state();
  const freeShipment = await req<Document>(`/documents/${regularTubes.id}/warehouse/ship`, {
    logisticsId: logistics.id, waybill: "免押金物流核验", expectedRevision: repeatedWaivers[0]!.payload.warehouseRevision,
  });
  assert.deepEqual((await state()).lots, beforeFreeShipment.lots); assert.equal(freeShipment.payload.deposit, "0.00");
  assert.equal(freeShipment.payload.total, "12.00");
  await remove(freeShipment); await balance(waiverLot, "96", "992");
  const freeReversal = (await pool.query<{ deposit: string }>("SELECT payload->>'deposit' deposit FROM documents WHERE reverse_of=$1", [freeShipment.id])).rows[0]!;
  assert.equal(Number(freeReversal.deposit), 0);
  assert.equal(Number((await pool.query("SELECT sum(c.amount)::text n FROM charges c JOIN documents d ON d.id=c.document_id WHERE d.id=$1 OR d.reverse_of=$1", [freeShipment.id])).rows[0].n), 0);
  pass("免押金价格授权与非销售类型保护、原免押金调整数量、发货不重复入账及撤销库存货款正确");
  const scopedRole = await req<{ id: string }>("/system/roles", { name: `${stamp}-scoped`, permissions: ["warehouse:view"] });
  await req("/system/users", { username: `wh_${stamp.slice(3)}_scoped`, name: "空范围用户", password, roleIds: [scopedRole.id], customerIds: [], warehouseIds: [], workshopIds: [] });
  const scopedToken = (await req<{ token: string }>("/auth/login", { username: `wh_${stamp.slice(3)}_scoped`, password })).token;
  assert.equal((await req<{ total: number }>(listPath, undefined, "GET", 200, scopedToken)).total, 0);
  await req(`/inventory/lot/${lot.id}/records`, undefined, "GET", 403, scopedToken);
  pass("新增、修改、发货与删除权限拒绝、无价格权限按原价格调整实物、共享列表和批次关联记录范围隔离");

  const dashboard = await req<{ shipping: { quantity: string; sales: string } }>(`/dashboard?warehouseId=${warehouse.id}&start=2026-12-11&end=2026-12-11`);
  const ledger = (await pool.query<{ quantity: string; sales: string }>(
    `SELECT (SELECT -sum(m.quantity) FROM movements m JOIN documents d ON d.id=m.document_id WHERE d.warehouse_id=$1 AND m.business_date='2026-12-11' AND (d.kind IN ('shipment','shipment_return') OR d.kind='reversal' AND d.payload->>'kind' IN ('shipment','shipment_return')))::text quantity,
      (SELECT sum(c.amount) FROM charges c JOIN documents d ON d.id=c.document_id WHERE d.warehouse_id=$1 AND d.business_date='2026-12-11')::text sales`, [warehouse.id],
  )).rows[0]!;
  assert.equal(Number(dashboard.shipping.quantity), Number(ledger.quantity)); assert.equal(Number(dashboard.shipping.sales), Number(ledger.sales));
  pass("历史发货统计继续按出库登记发生点累计，物流核验不改变库存和销售统计");
  const returnWarehouse = await create("warehouse", "return-receiving");
  const sourceForReturn = await save(make("shipment", [saleLine(lotB, "1", "5")], { customerId: customer.id }));
  const afterDispatch = await state();
  const returnBody = make("return_in", [{
    itemName: `独立退回货品 ${stamp}`, batch: `${stamp}-退回`, spec: "退回规格",
    quantity: "8", weight: "77.125", priceUnit: "kg",
  }], { warehouseId: returnWarehouse.id, returnShipmentId: sourceForReturn.id });
  let returnReceipt = await save(returnBody);
  const retryReceipt = await save(returnBody);
  assert.equal(retryReceipt.id, returnReceipt.id);
  assert.equal(returnReceipt.status, "posted");
  assert.equal(returnReceipt.payload.returnShipmentId, sourceForReturn.id);
  assert.equal(returnReceipt.payload.total, "0.00");
  assert.deepEqual((await state()).charge_rows, afterDispatch.charge_rows);
  assert.deepEqual((await state()).lots, afterDispatch.lots);
  const returnLot = (await req<{ data: Lot[] }>(`/inventory/product?warehouseId=${returnWarehouse.id}`))
    .data.find((item) => item.origin_id === returnReceipt.id);
  assert.ok(returnLot);
  await balance(returnLot, "8", "77.125");
  const returnList = await req<{ data: Document[] }>(`/documents?kind=return_in&warehouseId=${returnWarehouse.id}`);
  assert.equal(returnList.data[0]?.id, returnReceipt.id);
  await remove(sourceForReturn);
  returnReceipt = await edit(returnReceipt, {
    lines: [{ ...returnReceipt.payload.lines[0]!, quantity: "10", weight: "90", spec: "更正后退回规格" }],
  });
  assert.equal(returnReceipt.payload.returnShipmentId, sourceForReturn.id);
  await balance(returnLot, "10", "90");
  returnReceipt = await edit(returnReceipt, { returnShipmentId: recordCombo.id });
  assert.equal(returnReceipt.payload.returnShipmentId, recordCombo.id);
  returnReceipt = await edit(returnReceipt, { returnShipmentId: undefined });
  assert.equal(returnReceipt.payload.returnShipmentId, undefined);
  await remove(returnReceipt);
  await balance(returnLot, "0", "0");
  const unlinkedReceipt = await save(make("return_in", undefined, { warehouseId: returnWarehouse.id }));
  assert.equal(unlinkedReceipt.payload.returnShipmentId, undefined);
  await save(make("return_in", undefined, { warehouseId: returnWarehouse.id, returnShipmentId: unlinkedReceipt.id }), 400);
  pass("退货入库独立加库存，来源可选和修改，原货款及批次不受影响，原发货可独立撤销");

  const method = await create("method", "tube-deposit-method");
  const tubeDispatch = await save(make("shipment", [saleLine(waiverLot, "1", "2"), saleLine(lotB, "1", "5")], {
    customerId: customer.id, tubes: [{ specId: tube.id, quantity: 3, unitPrice: "4.50" },
      { specId: secondTube.id, quantity: 2, unitPrice: "1.25" }],
  }));
  type DepositAccount = { amount: string; allocated: string; outstanding: string };
  type TubeSettlement = DepositAccount & { totalDeposit: string; returnCredit: string; settled: string };
  type ShipmentTubes = { document_id: string; revision: number; waived: boolean; item_name: string; financials: TubeSettlement;
    issues: { id: string; quantity: number; unit_price: string; current_balance: string }[] };
  const tubePath = `/tubes/shipments/${tubeDispatch.id}`;
  const receiptPath = `${tubePath}/receipts`;
  const reportPath = `/tubes?customerId=${customer.id}&pageSize=500`;
  const shipmentTubes = async (auth = token) => (await req<{ shipments: { data: ShipmentTubes[] } }>(
    reportPath, undefined, "GET", 200, auth,
  )).shipments.data.filter((row) => row.document_id === tubeDispatch.id);
  const [tubeDetails, ...duplicates] = await shipmentTubes();
  assert.ok(tubeDetails?.item_name); assert.equal(duplicates.length, 0);
  assert.equal(tubeDetails.waived, false);
  assert.deepEqual(tubeDetails.issues.map((issue) => [issue.quantity, Number(issue.unit_price)]), [[3, 4.5], [2, 1.25]]);
  assert.deepEqual(tubeDetails.financials, {
    totalDeposit: "16.00", amount: "16.00", allocated: "0.00", outstanding: "16.00", returnCredit: "0.00", settled: "0.00",
  });
  const physicalEdit = { expectedRevision: tubeDetails.revision, waived: true, issues: tubeDetails.issues.map((issue) => ({
    id: issue.id, quantity: issue.quantity + 1, unitPrice: issue.unit_price,
  })) };
  const beforeTubeEdit = await state();
  await req(tubePath, physicalEdit, "PATCH");
  await req(tubePath, physicalEdit, "PATCH", 409);
  const [freeTubes] = await shipmentTubes();
  assert.ok(freeTubes?.waived); assert.equal(freeTubes.financials.amount, "0.00");
  assert.equal((await get(tubeDispatch.id)).payload.deposit, "0.00");
  await req(tubePath, { ...physicalEdit, expectedRevision: freeTubes.revision, waived: false }, "PATCH");
  const liveDispatch = await get(tubeDispatch.id);
  assert.equal(liveDispatch.payload.deposit, "21.75");
  assert.deepEqual((await state()).lots, beforeTubeEdit.lots);
  assert.deepEqual((await state()).charge_rows, beforeTubeEdit.charge_rows);
  const depositPayment = { issueId: tubeDetails.issues[0]!.id, amount: "7.00", businessDate: "2026-12-11", method: method.name, requestKey: randomUUID() };
  await req(receiptPath, { ...depositPayment, issueId: undefined }, "POST", 400);
  await req(receiptPath, { ...depositPayment, issueId: randomUUID() }, "POST", 400);
  await req(receiptPath, { ...depositPayment, issueId: tubeDetails.issues[1]!.id }, "POST", 400);
  const [registered, repeated] = await Promise.all([
    req<{ id: string }>(receiptPath, depositPayment), req<{ id: string }>(receiptPath, depositPayment),
  ]);
  assert.equal(registered.id, repeated.id);
  await req(`/dictionary/${method.id}`, undefined, "DELETE", 409);
  await req(receiptPath, { ...depositPayment, issueId: tubeDetails.issues[1]!.id }, "POST", 400);
  await req(receiptPath, { ...depositPayment, amount: "14.76", requestKey: randomUUID() }, "POST", 400);
  await req(receiptPath, { ...depositPayment, amount: "0.125", requestKey: randomUUID() }, "POST", 400);
  const account = () => req<{ current: DepositAccount; receipts: { id: string; amount: string; version: string; business_date: string }[];
    changes: { before_amount: string; after_amount: string }[] }>(receiptPath);
  const received = await account();
  assert.equal(received.receipts.length, 1);
  assert.deepEqual(received.current, { amount: "21.75", allocated: "7.00", outstanding: "14.75" });
  const correctionPath = `${receiptPath}/${registered.id}/amount`;
  const correction = { amount: "5.25", version: received.receipts[0]!.version, requestKey: randomUUID() };
  await req(correctionPath, { ...correction, amount: "18.01", requestKey: randomUUID() }, "POST", 400);
  assert.deepEqual(await req(correctionPath, correction), await req(correctionPath, correction));
  await req(correctionPath, { ...correction, requestKey: randomUUID() }, "POST", 409);
  const corrected = await account();
  assert.equal(corrected.receipts[0]!.amount, "5.25");
  assert.equal(corrected.receipts[0]!.business_date, depositPayment.businessDate);
  assert.deepEqual(corrected.changes.map((change) => [change.before_amount, change.after_amount]), [["7.00", "5.25"]]);
  await edit(liveDispatch, { tubeDepositWaived: true }, 400);
  await remove(liveDispatch, 400);
  await req(receiptPath, { ...depositPayment, amount: "2.00", requestKey: randomUUID() });
  await req("/tubes/returns", { issueId: tubeDetails.issues[0]!.id, quantity: 1, businessDate: "2026-12-11", requestKey: randomUUID() });
  const [afterTubeReturn] = await shipmentTubes();
  assert.ok(afterTubeReturn);
  assert.equal(Number(afterTubeReturn.issues[0]!.current_balance), 3);
  assert.deepEqual(afterTubeReturn.financials, {
    totalDeposit: "21.75", amount: "17.25", allocated: "7.25", outstanding: "10.00", returnCredit: "4.50", settled: "11.75",
  });
  const tubeViewerRole = await req<{ id: string }>("/system/roles", { name: `${stamp}-tube-reader`, permissions: ["tubes:view"] });
  await req("/system/users", { username: `wh_${stamp.slice(3)}_tube`, name: "筒管只读", password,
    roleIds: [tubeViewerRole.id], customerIds: [customer.id], warehouseIds: [warehouse.id], workshopIds: [] });
  const tubeViewer = (await req<{ token: string }>("/auth/login", { username: `wh_${stamp.slice(3)}_tube`, password })).token;
  const [visibleTubes] = await shipmentTubes(tubeViewer);
  assert.ok(visibleTubes); assert.equal(visibleTubes.financials, undefined);
  assert.equal(visibleTubes.issues[0]!.unit_price, undefined);
  const tubeDetail = await req<TubeShipmentDetail>(tubePath);
  assert.equal(tubeDetail.waived, false);
  assert.equal(tubeDetail.deposit, "21.75");
  assert.equal(tubeDetail.remainingDeposit, "17.25");
  const waivedDetail = await req<TubeShipmentDetail>(`/tubes/shipments/${waived.id}`);
  assert.equal(waivedDetail.deposit, "0.00");
  assert.equal(waivedDetail.remainingDeposit, "0.00");
  assert.deepEqual(tubeDetail.issues.map((issue) => [issue.name, issue.spec, issue.quantity, issue.returned, issue.balance, Number(issue.unit_price)]), [
    [tube.name, undefined, 4, 1, 3, 4.5], [secondTube.name, "外径 75 mm", 3, 0, 3, 1.25],
  ]);
  const sameDetailWithoutPrice = await req<TubeShipmentDetail>(tubePath, undefined, "GET", 200, tubeViewer);
  assert.equal(sameDetailWithoutPrice.deposit, undefined);
  assert.equal(sameDetailWithoutPrice.remainingDeposit, undefined);
  assert.deepEqual(sameDetailWithoutPrice.issues, tubeDetail.issues.map(({ unit_price: _price, ...issue }) => issue));
  await req(tubePath, undefined, "GET", 403, noPriceToken);
  const issuePage = (page: number, auth = token) => req<{ total: number; data: {
    id: string; document_id: string; spec_detail: string | null; quantity: number; amount?: string; shipmentFinancials?: TubeSettlement; issueFinancials?: TubeSettlement;
  }[] }>(`/tubes?customerId=${customer.id}&pageSize=1&page=${page}`, undefined, "GET", 200, auth);
  const [firstIssuePage, secondIssuePage, unpricedIssuePage] = await Promise.all([issuePage(1), issuePage(2), issuePage(2, tubeViewer)]);
  assert.equal(firstIssuePage.data.length, 1);
  assert.equal(secondIssuePage.data.length, 1);
  const [firstIssue, secondIssue] = [firstIssuePage.data[0]!, secondIssuePage.data[0]!];
  assert.deepEqual([firstIssue.id, secondIssue.id], tubeDetail.issues.map((issue) => issue.id));
  assert.equal(firstIssue.document_id, tubeDispatch.id);
  assert.equal(secondIssue.document_id, tubeDispatch.id);
  assert.equal(secondIssue.spec_detail, "外径 75 mm");
  assert.deepEqual([firstIssue.amount, secondIssue.amount], ["13.50", "3.75"]);
  assert.deepEqual(firstIssue.shipmentFinancials, afterTubeReturn.financials);
  assert.deepEqual(secondIssue.shipmentFinancials, afterTubeReturn.financials);
  assert.equal(firstIssuePage.total, secondIssuePage.total);
  assert.ok(unpricedIssuePage.total > 1);
  assert.equal(unpricedIssuePage.data[0]?.id, secondIssue.id);
  assert.equal(unpricedIssuePage.data[0]?.amount, undefined);
  assert.equal(unpricedIssuePage.data[0]?.shipmentFinancials, undefined);
  assert.equal(unpricedIssuePage.data[0]?.issueFinancials, undefined);
  assert.deepEqual(firstIssue.issueFinancials, {
    totalDeposit: "18.00", amount: "13.50", allocated: "7.25", outstanding: "6.25", returnCredit: "4.50", settled: "11.75",
  });
  assert.deepEqual(secondIssue.issueFinancials, {
    totalDeposit: "3.75", amount: "3.75", allocated: "0.00", outstanding: "3.75", returnCredit: "0.00", settled: "0.00",
  });
  const lineHistory = (issueId: string) => req<Awaited<ReturnType<typeof account>>>(receiptPath + "?issueId=" + issueId);
  assert.equal((await lineHistory(firstIssue.id)).changes.length, 1);
  assert.deepEqual((await lineHistory(secondIssue.id)).receipts, []);
  assert.deepEqual((await lineHistory(secondIssue.id)).changes, []);
  await req(receiptPath + "?issueId=" + randomUUID(), undefined, "GET", 400);
  await req(receiptPath, { ...depositPayment, amount: "6.26", requestKey: randomUUID() }, "POST", 400);
  await req(tubePath, { expectedRevision: tubeDetail.revision, waived: false, issues: [
    { id: firstIssue.id, quantity: 2, unitPrice: "4.50" }, { id: secondIssue.id, quantity: 20, unitPrice: "1.25" },
  ] }, "PATCH", 400);
  const visiblePage = await req<{ shipments: { data: ShipmentTubes[]; total: number } }>(
    `/tubes?customerId=${customer.id}&pageSize=1&page=2`, undefined, "GET", 200, tubeViewer,
  );
  assert.equal(visiblePage.shipments.data.length, 1);
  assert.ok(visiblePage.shipments.total > 1);
  await req(receiptPath, undefined, "GET", 403, tubeViewer);
  assert.deepEqual((await state()).charge_rows, beforeTubeEdit.charge_rows);
  pass("按发货合并筒管规格、列表调整免押金及数量、回款分次登记和更正幂等、归还同步余额、货款与价格权限隔离");
  pass("组合发货按筒管规格行分页，分别展示在客金额，整笔回款跨页保持一致且隐藏无权限金额");

  const forProduct = (id: string) => req<{ shipments: { data: ShipmentTubes[]; total: number };
    returns: { document_id: string }[]; summary: { sent: number; returned: number; balance: number; deposit: string } }>(
    `${reportPath}&itemId=${id}&start=2026-12-11&end=2026-12-11`,
  );
  const filtered = await forProduct(productB.id);
  const filteredDispatch = filtered.shipments.data.find((row) => row.document_id === tubeDispatch.id);
  assert.deepEqual(filteredDispatch, afterTubeReturn);
  assert.ok(!filtered.shipments.data.some((row) => row.document_id === waived.id));
  assert.ok(filtered.returns.some((row) => row.document_id === tubeDispatch.id));
  assert.ok(!filtered.returns.some((row) => row.document_id === waived.id));
  assert.ok(filtered.summary.returned > 0);
  const emptyFilter = await forProduct(randomUUID());
  assert.deepEqual(emptyFilter.shipments, { data: [], total: 0 });
  assert.deepEqual(emptyFilter.returns, []);
  assert.deepEqual(emptyFilter.summary, { sent: 0, returned: 0, balance: 0, deposit: "0.00" });
  pass("筒管货品筛选匹配组合发货任一行，整笔展示，归还流水和汇总同步过滤");

  await req(receiptPath, { ...depositPayment, amount: "6.25", requestKey: randomUUID() });
  const simultaneous = await Promise.all([1, 2].map(() => response(receiptPath, {
    ...depositPayment, issueId: secondIssue.id, amount: "3.75", requestKey: randomUUID(),
  })));
  assert.deepEqual(simultaneous.map((r) => r.status).sort(), [201, 400]);
  assert.equal((await lineHistory(secondIssue.id)).current.allocated, "3.75");
  pass("多种筒管按明细隔离回款、限额、更正和归还抵扣，并发不超收");
  await req("/tubes/returns", { issueId: secondIssue.id, quantity: 3, businessDate: "2026-12-11", requestKey: randomUUID() });
  const [cashAndReturn] = await shipmentTubes();
  assert.deepEqual(cashAndReturn?.financials, {
    totalDeposit: "21.75", amount: "13.50", allocated: "17.25", outstanding: "0.00", returnCredit: "4.50", settled: "21.75",
  });
  assert.equal((await account()).current.allocated, "17.25");

  const returnedForCredit = await save(make("shipment", [saleLine(waiverLot, "1", "2")], {
    customerId: customer.id, tubes: [{ specId: tube.id, quantity: 5, unitPrice: "20" }],
  }));
  const settlementRow = async () => (await issuePage(1)).data.find((issue) => issue.document_id === returnedForCredit.id)!;
  const sentForCredit = await settlementRow();
  assert.equal(sentForCredit.shipmentFinancials?.totalDeposit, "100.00");
  await req("/tubes/returns", { issueId: sentForCredit.id, quantity: 5, businessDate: "2026-12-11", requestKey: randomUUID() });
  const returnedRow = await settlementRow();
  assert.deepEqual(returnedRow.shipmentFinancials, {
    totalDeposit: "100.00", amount: "0.00", allocated: "0.00", outstanding: "0.00", returnCredit: "100.00", settled: "100.00",
  });
  const fullyReturnedDetail = await req<TubeShipmentDetail>(`/tubes/shipments/${returnedForCredit.id}`);
  assert.equal(fullyReturnedDetail.deposit, "100.00");
  assert.equal(fullyReturnedDetail.remainingDeposit, "0.00");
  const unchangedPayment = await req<{ current: DepositAccount; receipts: unknown[] }>(`/tubes/shipments/${returnedForCredit.id}/receipts`);
  assert.equal(unchangedPayment.current.allocated, "0.00");
  assert.deepEqual(unchangedPayment.receipts, []);
  pass("五个筒管按每个20元归还抵扣100元，实收流水独立，回款和归还不会重复入账");

  // Pre-migration cash on a mixed shipment has no reliable spec until an operator assigns it.
  const legacyDoc = await save(make("shipment", [saleLine(waiverLot, "1", "2")], {
    customerId: customer.id, tubes: [{ specId: tube.id, quantity: 72, unitPrice: "6" }, { specId: secondTube.id, quantity: 72, unitPrice: "8" }],
  }));
  const legacyPath = `/tubes/shipments/${legacyDoc.id}/receipts`;
  const legacyRows = async () => (await req<{data: {id: string; document_id: string; issueFinancials: TubeSettlement}[]}>(reportPath))
    .data.filter((r) => r.document_id === legacyDoc.id);
  const pair = await legacyRows();
  for (const line of pair) await req("/tubes/returns", { issueId: line.id, quantity: 36, businessDate: "2026-12-11", requestKey: randomUUID() });
  assert.deepEqual((await legacyRows()).map((r) => r.issueFinancials.outstanding), ["216.00", "288.00"]);
  const legacyReceipt = (await pool.query<{id: string; version: string}>(
    `INSERT INTO tube_deposit_receipts(document_id,original_amount,amount,business_date,method,created_by,request_key)
     VALUES($1,120,120,'2026-12-11',$2,$3,$4) RETURNING id,version`, [legacyDoc.id, method.name, me.id, randomUUID()])).rows[0]!;
  const statementPath = `/finance/customer-statement?customerId=${customer.id}&start=2026-12-11&end=2026-12-11`;
  const downloadWorkbook = async (path: string, auth = token) => {
    const exported = await fetch(base + path, { headers: { Authorization: `Bearer ${auth}` } });
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get("content-type")!, /spreadsheetml.sheet/);
    assert.match(exported.headers.get("cache-control")!, /no-store/);
    const workbook = new Workbook();
    await workbook.xlsx.load(Buffer.from(await exported.arrayBuffer()));
    return workbook;
  };
  const downloadStatement = async () => {
    const workbook = await downloadWorkbook(statementPath);
    const sheet = workbook.getWorksheet("客户对账单")!;
    assert.equal(sheet.getCell("A1").value, `2026年海日-${customer.name}对账单`);
    return sheet;
  };
  const pendingStatement = await downloadStatement();
  const pendingRow = pendingStatement.getRows(4, pendingStatement.rowCount - 6)!
    .find(row => row.getCell("G").value === "历史押金回款（待确认规格）")!;
  assert.equal(pendingRow.getCell("N").value, 120);
  assert.equal(pendingRow.getCell("R").result, -120);
  assert.equal(pendingRow.getCell("I").value, null);
  const assignPath = `${legacyPath}/${legacyReceipt.id}/issue`;
  const assignment = { version: legacyReceipt.version, issueId: pair[1]!.id };
  const pending = await req<{ pendingReceipts: { id: string; options: { id: string }[] }[] }>(reportPath);
  assert.deepEqual(pending.pendingReceipts.find((r) => r.id === legacyReceipt.id)?.options.map((o) => o.id), pair.map((r) => r.id));
  assert.equal((await req<{ pendingReceipts?: unknown }>(reportPath, undefined, "GET", 200, tubeViewer)).pendingReceipts, undefined);
  await req(legacyPath, { ...depositPayment, issueId: pair[0]!.id, requestKey: randomUUID() }, "POST", 400);
  await req(assignPath, { ...assignment, issueId: firstIssue.id }, "POST", 400);
  await req(assignPath, assignment, "POST", 403, tubeViewer);
  await req(assignPath, assignment);
  await req(assignPath, assignment);
  await req(assignPath, { ...assignment, issueId: pair[0]!.id }, "POST", 409);
  assert.deepEqual((await legacyRows()).map((r) => r.issueFinancials.outstanding), ["216.00", "168.00"]);
  assert.equal((await req<Awaited<ReturnType<typeof account>>>(legacyPath)).receipts.length, 1);
  await req("/tubes/returns", { issueId: pair[1]!.id, quantity: 36, businessDate: "2026-12-11", requestKey: randomUUID() });
  const legacyAccount = (await req<Awaited<ReturnType<typeof account>>>(legacyPath)).current;
  assert.deepEqual(legacyAccount, { amount: "216.00", allocated: "120.00", outstanding: "216.00" });
  pass("历史整单回款确认不重复入账，已回款的筒管归还后不抵扣另一行");

  await req(statementPath, undefined, "GET", 403, noPriceToken);
  await req(statementPath, undefined, "GET", 403, tubeViewer);
  await req(statementPath.replace("start=2026", "start=2025"), undefined, "GET", 400);
  await req(statementPath.replace("end=2026-12-11", "end=2026-12-10"), undefined, "GET", 400);
  await req(statementPath.replace(customer.id, randomUUID()), undefined, "GET", 400);
  const carrier = await create("logistics", "freight");
  const agent = await create("salesperson", "kg-sale");
  const kgLot = await lotFor(await save(make()));
  const kgOther = await lotFor(await save(make()));
  const kgLines = [kgLot, kgOther].map(stock => ({
    lotId: stock.id, quantity: "2", weight: "2.01", priceUnit: "kg" as const, unitPrice: "1.50",
  }));
  const saleInfo = { customerId: customer.id, salespersonId: agent.id };
  let kgSale = await save(make("shipment", kgLines, saleInfo));
  assert.equal(kgSale.payload.total, "6.04");
  kgSale = await edit(kgSale, { lines: kgSale.payload.lines.map((line,i) => i ? line : { ...line, weight: "4.01" }) });
  assert.equal(kgSale.payload.total, "9.04");
  const freight = { logisticsId: carrier.id, freightAmount: "12.34", freightMethod: "prepaid" as const, waybill: stamp };
  const verify = { ...freight, expectedRevision: kgSale.payload.warehouseRevision };
  const ship = `/documents/${kgSale.id}/warehouse/ship`;
  await req(ship, { ...verify, freightAmount: "0.001" }, "POST", 400);
  await req(ship, verify, "POST", 403, noPriceToken);
  kgSale = await req<Document>(ship, verify);
  assert.equal(kgSale.payload.total, "9.04");
  assert.equal(kgSale.payload.freightAmount, "12.34");
  assert.equal((await req<Document>(`/documents/${kgSale.id}`, undefined, "GET", 200, noPriceToken)).payload.freightAmount, undefined);
  const kgReturn = await save(make("shipment_return", [{ ...saleLine(kgLot, "1", "1.01"), sourceLine: 0 }], {
    customerId: customer.id, sourceId: kgSale.id,
  }));
  assert.equal(kgReturn.payload.total, "-1.52");
  assert.equal(kgReturn.payload.lines[0]!.priceUnit, "kg");
  const secondFreight = await save(make("shipment", [kgLines[1]!], { ...saleInfo, ...freight, freightAmount: "8", freightMethod: "collect" }));
  const freightPath = `/dictionary/${carrier.id}/shipments?kind=logistics&pageSize=1`;
  type Report = { total: number; summary: { amount: string; prepaid: string; collect: string }; data: { id: string; amount: string; items: string }[] };
  await req(freightPath, undefined, "GET", 403, weakToken);
  const costs = await req<Report>(freightPath);
  assert.equal(costs.total, 2);
  assert.equal(costs.data.length, 1);
  assert.equal(Number(costs.summary.amount), 20.34);
  assert.equal(Number(costs.summary.prepaid), 12.34);
  assert.equal(Number(costs.summary.collect), 8);
  const reportPathFor = (kind: string, id: string) => `/documents/shipment-report?kind=${kind}&ownerId=${id}&pageSize=1`;
  const freightReport = reportPathFor("logistics", carrier.id);
  await req(freightReport, undefined, "GET", 403, weakToken);
  await req("/documents/shipment-report?kind=customer", undefined, "GET", 400);
  assert.deepEqual(await req(freightReport), costs);
  const excluded = await req<Report>(freightReport + "&end=2026-12-10");
  assert.equal(excluded.total, 0);
  assert.deepEqual(excluded.data, []);
  const allCarriers = await req<Report>("/documents/shipment-report?kind=logistics&pageSize=1");
  assert.ok(allCarriers.total > costs.total);
  assert.equal(allCarriers.data.length, 1);
  const exportPath = (kind: string, id: string) =>
    `/documents/shipment-report/export?kind=${kind}&ownerId=${id}&start=2026-12-11&end=2026-12-11`;
  const freightExport = exportPath("logistics", carrier.id);
  const freightSheet = (await downloadWorkbook(freightExport)).getWorksheet("物流明细")!;
  assert.equal(freightSheet.rowCount, costs.total + 4);
  assert.match(freightSheet.getCell("A2").text, /现结 12.34.*到付 8.00/);
  assert.deepEqual([4, 5].map(n => freightSheet.getCell("A" + n).value), [carrier.name, carrier.name]);
  assert.deepEqual([4, 5].map(n => freightSheet.getCell("H" + n).value).sort((a, b) => Number(a) - Number(b)), [8, 12.34]);
  assert.equal(freightSheet.getCell("H6").result, 20.34);
  assert.equal(freightSheet.getCell("B6").result, 2);
  await req(freightExport.replaceAll("2026-12-11", "2026-12-10"), undefined, "GET", 400);
  await req(freightExport.replace("start=2026-12-11", "start=2026-01-01"), undefined, "GET", 400);
  const groupedPath = freightReport + "&grouped=1";
  const grouped = () => req<{ summary: ShipmentSummary; owners: ShipmentSummary[] }>(groupedPath);
  const carriers = await grouped();
  assert.equal(carriers.owners.length, 1);
  assert.equal(carriers.owners[0]!.owner_name, carrier.name);
  assert.equal(carriers.owners[0]!.count, 2);
  assert.equal(carriers.owners[0]!.quantity, carriers.summary.quantity);
  assert.ok(Number(carriers.owners[0]!.quantity) > 0);
  assert.equal(Number(carriers.owners[0]!.outstanding), 12.34);
  const payPath = `/finance/freight/${carrier.id}/payments`;
  const recordPath = payPath + "?start=2026-12-11&end=2026-12-11";
  const pay = { start: "2026-12-11", end: "2026-12-11", businessDate: "2026-12-12", method: method.name,
    amount: "5.01", reason: stamp, requestKey: randomUUID() };
  await req(payPath, { ...pay, shipmentId: secondFreight.id }, "POST", 400);
  await req(payPath, pay, "POST", 403, noPriceToken);
  await req(recordPath, undefined, "GET", 403, noPriceToken);
  await req(payPath, { ...pay, amount: "12.35" }, "POST", 400);
  await req(payPath, { ...pay, amount: "1.234" }, "POST", 400);
  await req(payPath, { ...pay, businessDate: "2025-12-11" }, "POST", 400);
  const [p1, p2] = await Promise.all([req<{ id: string }>(payPath, pay), req<{ id: string }>(payPath, pay)]);
  assert.equal(p1.id, p2.id);
  await req(payPath, { ...pay, amount: "1" }, "POST", 409);
  assert.equal(Number((await grouped()).summary.outstanding), 7.33);
  const freightAttempts = await Promise.all([1, 2].map(() => response(payPath, { ...pay, requestKey: randomUUID(), amount: "7.33" })));
  assert.deepEqual(freightAttempts.map(r => r.status).sort(), [201, 400]);
  const settled = await grouped();
  assert.equal(Number(settled.owners[0]!.paid), 12.34);
  assert.equal(Number(settled.summary.outstanding), 0);
  const payments = await req<FreightRecord[]>(recordPath);
  assert.equal(payments.length, 2);
  assert.equal(payments[0]!.business_date, pay.businessDate);
  assert.ok(payments.every(p => p.shipments.includes(stamp) && p.complete));
  await edit(kgSale, { freightMethod: "collect" }, 400);
  for (const p of payments) await req(`/finance/freight/payments/${p.id}/void`, {});
  assert.ok((await req<FreightRecord[]>(recordPath)).every(p => p.voided_at));
  assert.equal(Number((await grouped()).summary.outstanding), 12.34);
  pass("物流单位汇总只计现结应付，分次付款、权限、并发防超付、重复请求、撤销与付款记录");
  await remove(secondFreight);
  const costsAfter = await req<Report>(freightPath);
  assert.equal(costsAfter.total, 1);
  assert.ok(costsAfter.data[0]!.items.includes(kgOther.batch));
  assert.equal(Number(costsAfter.summary.amount), 12.34);
  const salesReport = await req<Report>(`/dictionary/${agent.id}/shipments?kind=salesperson`);
  assert.equal(salesReport.total, 1);
  assert.equal(Number(salesReport.summary.amount), 7.52);
  type SalesPage = { summary: { gross: string; returned: string; received: string; outstanding: string; weight: string };
    data: { owner_name: string; id: string; quantity: string; amount: string }[] };
  const salesPage = await req<SalesPage>(reportPathFor("salesperson", agent.id));
  assert.equal(salesPage.data[0]?.owner_name, agent.name);
  assert.equal(salesPage.data[0]?.id, kgSale.id);
  assert.equal(Number(salesPage.data[0]?.quantity), 4);
  assert.equal(Number(salesPage.summary.weight), 6.02);
  assert.equal(Number(salesPage.summary.gross), 9.04);
  assert.equal(Number(salesPage.summary.returned), -1.52);
  assert.equal(Number(salesPage.summary.outstanding), 7.52);
  const paid = await req<SalesPage>(reportPathFor("salesperson", salesperson.id));
  assert.equal(Number(paid.summary.received), 12);
  const reportRole = await req<{ id: string }>("/system/roles", {
    name: `${stamp}-reports`, permissions: ["warehouse:view", "finance:view", "price:view"],
  });
  const reportUser = `wh_${stamp.slice(3)}_reports`;
  await req("/system/users", { username: reportUser, name: "财务报表", password, roleIds: [reportRole.id],
    customerIds: [customer.id], warehouseIds: [warehouse.id], workshopIds: null });
  const reportToken = (await req<{ token: string }>("/auth/login", { username: reportUser, password })).token;
  assert.deepEqual(await req(reportPathFor("salesperson", agent.id), undefined, "GET", 200, reportToken), salesPage);
  await req(freightPath, undefined, "GET", 403, reportToken);
  const salesExport = exportPath("salesperson", agent.id);
  await req(salesExport, undefined, "GET", 403, reportToken);
  await req(freightExport, undefined, "GET", 403, reportToken);
  const salesSheet = (await downloadWorkbook(salesExport)).getWorksheet("销售明细")!;
  assert.equal(salesSheet.rowCount, 5);
  assert.equal(salesSheet.getCell("A4").value, agent.name);
  assert.ok(salesSheet.getCell("C4").text.includes(kgOther.batch));
  assert.deepEqual(["D", "E", "F", "G", "H", "I", "J"].map(c => salesSheet.getCell(c + "4").value), [4, 6.02, 9.04, -1.52, 7.52, 0, 7.52]);
  assert.equal(salesSheet.getCell("J5").result, 7.52);
  const exportRole = await req<{ id: string }>("/system/roles", {
    name: `${stamp}-export`, permissions: ["warehouse:view", "warehouse:export", "finance:view", "price:view"],
  });
  const exportUser = reportUser + "_export";
  await req("/system/users", { username: exportUser, name: "仓库导出", password, roleIds: [exportRole.id],
    customerIds: [customer.id], warehouseIds: [warehouse.id], workshopIds: null });
  const exportToken = (await req<{ token: string }>("/auth/login", { username: exportUser, password })).token;
  const limited = (await downloadWorkbook(salesExport, exportToken)).getWorksheet("销售明细")!;
  assert.equal(limited.getCell("H3").value, "销售净额");
  assert.equal(limited.getCell("I3").value, "出库日期");
  assert.equal(limited.columnCount, 9);
  pass("物流、销售导出按筛选统计全部发货，组合单运费只计一次，回款列受财务导出权限控制");
  pass("物流和销售管理按单位、销售员与日期过滤，整单汇总不受分页影响，退货与实收分开核算");
  const byAgent = await req<{ data: { shipments: Report["summary"] }[] }>(`/dictionary?kind=salesperson&withShipments=1&q=${agent.name}`);
  assert.equal(Number(byAgent.data[0]!.shipments.amount), 7.52);
  pass("按净重逐行舍入、改价与原单退货、组合出库运费不重复、分结算方式合计与权限");
  const sheet = await downloadStatement();
  const totalRow = sheet.getRow(sheet.rowCount - 2);
  const statementRows = sheet.getRows(4, totalRow.number - 4)!;
  assert.ok(statementRows.every(row => !row.getCell("G").isMerged && !row.getCell("R").isMerged));
  const shipmentRows = (doc: Document) => statementRows.filter(row => row.getCell("A").note === "出库单号 " + doc.number);
  assert.equal(shipmentRows(financeSale)[0]!.getCell("G").value, "无筒管");
  const kgRow = shipmentRows(kgSale)[0]!;
  assert.equal(kgRow.getCell("F").formula, `ROUND(D${kgRow.number}*E${kgRow.number},2)`);
  assert.equal(kgRow.getCell("F").result, 6.02);
  assert.match(kgRow.getCell("E").numFmt, /元\/kg/);
  const waivedRows = shipmentRows(waived);
  assert.deepEqual(waivedRows.map(row => row.getCell("I").value), [3, 2]);
  assert.ok(waivedRows.every(row => row.getCell("G").text.includes("免押金")));
  assert.equal(waivedRows[0]!.getCell("E").value, 12);
  assert.equal(waivedRows[1]!.getCell("B").value, null);
  assert.equal(waivedRows[1]!.getCell("F").value, null);
  const [single] = shipmentRows(returnedForCredit);
  assert.equal(single!.getCell("J").result, 100);
  assert.equal(single!.getCell("L").value, 100);
  assert.equal(single!.getCell("M").value, 0);
  assert.equal(single!.getCell("P").result, 0);
  const mixed = shipmentRows(legacyDoc);
  assert.deepEqual(mixed.map(row => ["G", "H", "K", "L", "N"].map(col => row.getCell(col).value)), [
    [tube.name, 6, 36, 216, 0], [secondTube.name + " 外径 75 mm", 8, 72, 456, 120],
  ]);
  assert.deepEqual(mixed.map(row => ["J", "P", "R"].map(col => row.getCell(col).result)), [
    [432, 36, 216], [576, 0, 0],
  ]);
  assert.equal(mixed[1]!.getCell("S").result, 228);
  const comboRows = shipmentRows(tubeDispatch);
  assert.deepEqual(comboRows.map(row => [row.getCell("I").value, row.getCell("L").value, row.getCell("N").value, row.getCell("R").result]),
    [[4, 4.5, 13.5, 0], [3, 0, 3.75, 0]]);
  assert.deepEqual(comboRows.map(row => row.getCell("E").value), [12, 12]);
  assert.equal(totalRow.getCell("H").value, null);
  const totalValue = (col: string) => Number(totalRow.getCell(col).result);
  const financeRows = await req<{data: {outstanding: string}[]}>(`/finance/shipments?customerId=${customer.id}&pageSize=500`);
  assert.equal(totalValue("Q"), financeRows.data.reduce((sum, r) => sum + Number(r.outstanding), 0));
  assert.equal(totalValue("P"), totalValue("I") - totalValue("K"));
  assert.equal(totalValue("S"), totalValue("Q") + totalValue("R"));
  assert.equal(totalValue("S"), totalValue("F") + totalValue("J") - totalValue("M") - totalValue("L"));
  pass("客户对账单按年度和权限导出，组合出库、还管抵扣和欠款合计与台账一致");

  const officePath = "/office/movements";
  const officeName = `${stamp}-办公标签`;
  const officeAdd = { action: "add", name: officeName, spec: "A6", unit: "包", warehouseId: warehouse.id,
    businessDate: "2026-12-11", quantity: 20, requestKey: randomUUID() };
  await req(officePath, { ...officeAdd, warehouseId: customer.id, requestKey: randomUUID() }, "POST", 400);
  assert.equal((await pool.query("SELECT 1 FROM masters WHERE kind='office' AND name=$1", [officeName])).rowCount, 0);
  const [addedOffice, repeatedOffice] = await Promise.all([
    req<{ id: string }>(officePath, officeAdd), req<{ id: string }>(officePath, officeAdd),
  ]);
  assert.equal(addedOffice.id, repeatedOffice.id);
  await req(officePath, { ...officeAdd, quantity: 21 }, "POST", 409);
  const officeReceipt = await get(addedOffice.id);
  const officeItem = officeReceipt.payload.snapshots!.item0!;
  assert.match(officeItem.code, /^O\d{3,}$/);
  assert.equal(officeItem.data.unit, "包");
  const officeItemFilter = `itemId=${officeItem.id}&warehouseId=${warehouse.id}`;
  const officeStock = () => req<{ total: number; data: { quantity: string; name: string; unit: string }[] }>(`/office?${officeItemFilter}`);
  const officeArgs = { itemId: officeItem.id, warehouseId: warehouse.id, businessDate: "2026-12-11" };
  await req(officePath, { action: "restock", ...officeArgs, quantity: 5, requestKey: randomUUID() });
  const stockedOffice = await officeStock();
  assert.equal(stockedOffice.total, 1); assert.equal(Number(stockedOffice.data[0]!.quantity), 25);
  assert.equal(stockedOffice.data[0]!.name, officeName);
  const officeIssue = { action: "issue", ...officeArgs, quantity: 22, recipient: "王同事", department: "行政部", requestKey: randomUUID() };
  await req(officePath, { ...officeIssue, quantity: 26, requestKey: randomUUID() }, "POST", 409);
  const [issuedOffice, repeatedIssue] = await Promise.all([
    req<{ id: string }>(officePath, officeIssue), req<{ id: string }>(officePath, officeIssue),
  ]);
  assert.equal(issuedOffice.id, repeatedIssue.id);
  assert.equal((await get(issuedOffice.id)).payload.lines.length, 2);
  assert.equal(Number((await officeStock()).data[0]!.quantity), 3);
  const officeReturns = () => req<{ id: string; quantity: string; recipient: string }[]>(`/office/returns?${officeItemFilter}`);
  assert.deepEqual((await officeReturns()).map((row) => [row.id, row.recipient, Number(row.quantity)]), [[issuedOffice.id, "王同事", 22]]);
  const officeReturn = { action: "return", ...officeArgs, issueId: issuedOffice.id, quantity: 2, requestKey: randomUUID() };
  await req(officePath, { ...officeReturn, quantity: 23, requestKey: randomUUID() }, "POST", 409);
  await req(officePath, officeReturn);
  assert.equal(Number((await officeReturns())[0]!.quantity), 20);
  const competingReturns = await Promise.all([
    response(officePath, { ...officeReturn, quantity: 12, requestKey: randomUUID() }),
    response(officePath, { ...officeReturn, quantity: 12, requestKey: randomUUID() }),
  ]);
  assert.deepEqual(competingReturns.map((result) => result.status).sort(), [201, 409]);
  assert.equal(Number((await officeStock()).data[0]!.quantity), 17);
  assert.equal(Number((await officeReturns())[0]!.quantity), 8);
  const officeHistory = await req<{ total: number; data: { kind: string; quantity: string; recipient: string }[] }>(
    `/office/history?${officeItemFilter}&start=2026-12-11&end=2026-12-11`,
  );
  assert.equal(officeHistory.total, 3);
  assert.deepEqual(officeHistory.data.map((row) => [row.kind, Number(row.quantity), row.recipient]), [
    ["office_return", 12, "王同事"], ["office_return", 2, "王同事"], ["office_out", 22, "王同事"],
  ]);
  await req(`/office?${officeItemFilter}`, undefined, "GET", 403, noPriceToken);
  await req(officePath, { ...officeIssue, requestKey: randomUUID() }, "POST", 403, noPriceToken);
  pass("办公物料建档入库原子化、同物料同仓合并、跨批次领用、分次与并发退回，以及领用退回统一流水");

  const sharedName = `${stamp}-同名历史成品`;
  const legacyProduct = (suffix: string) => req<{ id: string }>("/dictionary", {
    kind: "product", name: sharedName, code: `${stamp}-history-${suffix}`, data: {},
  });
  const [legacyA, legacyB] = await Promise.all([legacyProduct("a"), legacyProduct("b")]);
  const historyInbound = (itemId: string, suffix: string, spec: string, warehouseId = warehouse.id) => save(make("production", [
    { itemId, batch: `${stamp}-history-${suffix}`, spec, quantity: "10", weight: "100", priceUnit: "kg" },
  ], { warehouseId }));
  const [originA, originB, otherSpec, otherWarehouse] = await Promise.all([
    historyInbound(legacyA.id, "a", "150D/48F"), historyInbound(legacyB.id, "b", "150D/48F"),
    historyInbound(legacyA.id, "other-spec", "100D/36F"), historyInbound(legacyA.id, "other-warehouse", "150D/48F", returnWarehouse.id),
  ]);
  const [historyA, historyB, historyOther] = await Promise.all([lotFor(originA), lotFor(originB), lotFor(otherSpec)]);
  const groupedOut = await save(make("shipment", [saleLine(historyA, "2", "18"), saleLine(historyB, "3", "25"), saleLine(historyOther, "4", "36")], {
    customerId: customer.id,
  }));
  const addedBack = await save(make("shipment_return", [{ ...saleLine(historyB, "1", "7"), sourceLine: 1 }], {
    customerId: customer.id, sourceId: groupedOut.id,
  }));
  const reversedIssue = await save(make("shipment", [saleLine(historyB, "1", "8")], { customerId: customer.id }));
  await remove(reversedIssue);
  const reversalId = (await pool.query<{ id: string }>("SELECT id FROM documents WHERE reverse_of=$1", [reversedIssue.id])).rows[0]!.id;
  const historyPath = `/inventory/lot/${historyA.id}/movements`;
  const productHistory = (direction: "inbound" | "outbound", params = "", auth = token) => req<{
    data: ProductMovementRecord[]; total: number;
  }>(`${historyPath}/${direction}${params}`, undefined, "GET", 200, auth);
  const added = await productHistory("inbound");
  assert.equal(added.total, 5);
  assert.deepEqual(added.data.map((row) => row.document_id).sort(), [originA.id, originB.id, otherWarehouse.id, addedBack.id, reversalId].sort());
  assert.equal(Number(added.data.find((row) => row.document_id === addedBack.id)!.weight), 7);
  const taken = await productHistory("outbound");
  assert.equal(taken.total, 2);
  const matchingShipment = taken.data.find((row) => row.document_id === groupedOut.id)!;
  assert.equal(Number(matchingShipment.quantity), 5);
  assert.equal(Number(matchingShipment.weight), 43);
  assert.deepEqual(matchingShipment.batches.split("、"), [historyA.batch, historyB.batch].sort());
  assert.equal((await productHistory("inbound", `?warehouseId=${warehouse.id}`)).total, 4);
  assert.equal((await productHistory("outbound", "?page=2&pageSize=1")).data[0]?.document_id, groupedOut.id);
  await req(`${historyPath}/inbound`, undefined, "GET", 403, scopedToken);
  await req("/system/users", { username: `wh_${stamp.slice(3)}_history`, name: "记录只读", password,
    roleIds: [scopedRole.id], customerIds: [customer.id], warehouseIds: [warehouse.id], workshopIds: [workshop.id] });
  const historyToken = (await req<{ token: string }>("/auth/login", { username: `wh_${stamp.slice(3)}_history`, password })).token;
  assert.equal((await productHistory("inbound", "", historyToken)).total, 4);
  const summaryUrl = `/inventory/product/summary?end=2026-12-11&name=${encodeURIComponent(sharedName)}`;
  const allStock = await req<InventorySummary>(summaryUrl);
  assert.equal(allStock.data.length, 2);
  assert.equal(Number(allStock.quantity), 32);
  assert.equal(Number(allStock.weight), 328);
  const specUrl = summaryUrl + "&spec=150D";
  const oneStock = await req<InventorySummary>(specUrl + "&warehouseId=" + warehouse.id);
  assert.equal(oneStock.data.length, 1);
  assert.equal(oneStock.data[0]!.batches, 2);
  assert.equal(Number(oneStock.quantity), 16);
  assert.equal(Number(oneStock.weight), 164);
  assert.deepEqual(await req(specUrl, undefined, "GET", 200, historyToken), oneStock);
  const stockPath = `/inventory/product?withSummary=1&end=2026-12-11&pageSize=1&q=${encodeURIComponent(sharedName)}&spec=150D`;
  type StockPage = { data: Lot[]; total: number; summary: ProductStockTotals };
  const stockPage = await req<StockPage>(stockPath);
  assert.equal(stockPage.data.length, 1);
  assert.equal(stockPage.total, 3);
  assert.equal(stockPage.summary.products, 1);
  assert.equal(stockPage.summary.batches, 3);
  assert.equal(Number(stockPage.summary.weight), 264);
  assert.deepEqual((await req<StockPage>(stockPath + "&page=2")).summary, stockPage.summary);
  const filteredStock = await req<StockPage>(stockPath + "&warehouseId=" + warehouse.id);
  assert.equal(Number(filteredStock.summary.quantity), 16);
  assert.equal(Number(filteredStock.summary.weight), 164);
  assert.equal(filteredStock.summary.batches, 2);
  assert.deepEqual((await req<StockPage>(stockPath, undefined, "GET", 200, historyToken)).summary, filteredStock.summary);
  assert.equal((await req<StockPage>(stockPath + "&itemId=" + legacyB.id)).summary.batches, 1);
  assert.equal((await req<StockPage>(stockPath.replace("150D", "999D"))).summary.products, 0);
  assert.equal((await req<InventorySummary>(summaryUrl.replace("2026-12-11", "2026-12-10"))).data.length, 0);
  pass("成品库存按名称规格跨批次汇总，仓库、名称、规格、截止日及数据权限筛选生效");
  const later = await save(make("shipment", [saleLine(historyA, "1", "8")], {
    customerId: customer.id, ...freight, freightAmount: "20", waybill: stamp + "-later", businessDate: "2026-12-12",
  }));
  const singleBill = { ...pay, end: "2026-12-12", shipmentId: later.id, requestKey: randomUUID() };
  const paidBill = await req<{ id: string }>(payPath, singleBill);
  assert.deepEqual(await req(payPath, singleBill), paidBill);
  await req(payPath, { ...singleBill, shipmentId: kgSale.id }, "POST", 409);
  await req(payPath, { ...singleBill, requestKey: randomUUID(), amount: "15" }, "POST", 400);
  const bills = await req<{ data: { id: string; owner: string; paid: string; outstanding: string }[] }>(
    freightReport.replace("pageSize=1", "pageSize=15"));
  const target = bills.data.find(row => row.id === later.id)!;
  assert.equal(target.owner, carrier.id);
  assert.equal(Number(target.paid), 5.01);
  assert.equal(Number(target.outstanding), 14.99);
  assert.equal(Number(bills.data.find(row => row.id === kgSale.id)!.paid), 0);
  assert.equal(Number((await grouped()).summary.paid), 5.01);
  await req(`/finance/freight/payments/${paidBill.id}/void`, {});
  pass("物流明细付款仅抵扣指定发货，拒绝到付和单笔超付，累计已付款同步单位汇总");
  const both = await req<{ id: string }>(payPath, { ...pay, end: "2026-12-12", amount: "20", requestKey: randomUUID() });
  const billHistory = await req<FreightRecord[]>(recordPath.replace("end=2026-12-11", "end=2026-12-12") + "&shipmentId=" + later.id);
  const share = billHistory.find(p => p.id === both.id)!;
  assert.equal(share.amount, "7.66");
  assert.equal(share.complete, false);
  assert.ok(billHistory.every(p => p.shipments.includes(stamp + "-later")));
  const early = (await req<FreightRecord[]>(recordPath)).find(p => p.id === both.id)!;
  assert.equal(early.amount, "12.34");
  assert.equal(early.complete, false);
  assert.equal((await req<FreightRecord[]>(recordPath.replaceAll("2026-12-11", "2026-12-12")))[0]!.amount, "7.66");
  await remove(later, 400);
  await req(`/finance/freight/payments/${both.id}/void`, {});
  await remove(later);
  pass("跨单物流付款按出库时间抵扣，分日查询不重复，已付款发货受保护");
  pass("同名同规格跨批次和历史档案汇总，出入库按实际库存变动分开，混合发货只算命中货品并遵循仓库权限");
  writeFileSync("var/warehouse-regression-report.json", JSON.stringify({ at: new Date().toISOString(), checks, warehouseId: warehouse.id }, null, 2));
}
main().finally(() => pool.end()).catch((error: unknown) => { console.error(error); process.exitCode = 1; });
