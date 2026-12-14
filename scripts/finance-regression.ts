import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "dotenv";
import { Pool } from "pg";
import type { Document, DocumentInput, Lot, Master } from "../apps/api/src/schema";

const env = parse(readFileSync(".env.test"));
assert.equal(env.COMPOSE_PROJECT_NAME, "hairi_erp_test");
assert.equal(env.API_PORT, "3198");
assert.notEqual(env.DATABASE_URL, parse(readFileSync(".env")).DATABASE_URL);
const pool = new Pool({ connectionString: env.DATABASE_URL });
const base = "http://127.0.0.1:3198/api";
const stamp = `FIN-${Date.now().toString(36)}`;
const checks: string[] = [];
let token = "";
type Sale = { id: string; document_id: string; amount: string; sales_amount: string; returned: string; allocated: string; outstanding: string; confirmed: boolean; version: string; item_name: string; latest_receipt_id: string | null; latest_receipt_amount: string };
type ReceiptDetail = { current: Sale; receipts: { id: string; amount: string; business_date: string; method: string }[]; changes: { id: string; before_amount: string; after_amount: string; difference: string }[] };
type Report = { data: Sale[]; payables: Sale[]; total: number; summary: Record<string, string>; notes: string; payments: { id: string; amount: string; original_amount: string; correction: string; unallocated: string }[]; allocations: { id: string; document_id: string; revoked_at: string | null }[]; corrections: { id: string; document_id: string; before_amount: string; after_amount: string }[] };
async function response(path: string, body?: unknown, auth = token, method = body === undefined ? "GET" : "POST") {
  const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json() as unknown };
}
async function req<T>(path: string, body?: unknown, expected = body === undefined ? 200 : 201, auth = token, method?: string) {
  const r = await response(path, body, auth, method);
  assert.equal(r.status, expected, `${path}: ${JSON.stringify(r.data)}`);
  return r.data as T;
}
function pass(name: string) { checks.push(name); console.log(`通过 ${name}`); }
async function main() {
  token = (await req<{ token: string }>("/auth/login", { username: "admin", password: env.SEED_ADMIN_PASSWORD })).token;
  const me = await req<{ id: string }>("/auth/me");
  const master = (kind: Master["kind"], suffix = kind) => req<Master>("/dictionary", { kind, code: `${stamp}-${suffix}`, name: `${stamp}-${suffix}` });
  const [customer, otherCustomer, warehouse, otherWarehouse, a, b, method, tube, supplier, raw] = await Promise.all([
    master("customer"), master("customer", "other"), master("warehouse"), master("warehouse", "other"),
    master("product"), master("product", "second"), master("method"), master("tube"), master("supplier"), master("raw"),
  ]);
  const methodName = `${stamp}-method`;
  const make = (kind: DocumentInput["kind"], lines: DocumentInput["lines"], extra: Partial<DocumentInput> = {}): DocumentInput => ({
    kind, businessDate: "2026-12-11", actualTime: "2026-12-11T09:00:00+08:00", operator: "财务隔离回归", warehouseId: warehouse.id,
    requestKey: randomUUID(), priceFlag: "unconfirmed", notes: stamp, tubes: [], materials: [], lines, ...extra,
  });
  const save = (input: DocumentInput) => req<Document>("/documents/warehouse/save", input);
  const inputA = make("opening", [{ itemId: a.id, batch: `${stamp}-A`, spec: "规格甲", quantity: "100", weight: "1000", priceUnit: "kg" }]);
  const inboundA = await save(inputA);
  const inboundB = await save(make("opening", [{ itemId: b.id, batch: `${stamp}-B`, spec: "规格乙", quantity: "100", weight: "1000", priceUnit: "kg" }]));
  const lots = (await req<{ data: Lot[] }>(`/inventory/product?warehouseId=${warehouse.id}&pageSize=500`)).data;
  const lotA = lots.find((l) => l.origin_id === inboundA.id)!;
  const lotB = lots.find((l) => l.origin_id === inboundB.id)!;
  const line = (lot: Lot, qty: string, price: string) => ({ lotId: lot.id, quantity: qty, weight: String(Number(qty) * 10), unitPrice: price, priceUnit: "piece" as const });
  const normal = await save(make("shipment", [line(lotA, "5", "20")], { customerId: customer.id, tubes: [{ specId: tube.id, quantity: 2, unitPrice: "5" }] }));
  const combo = await save(make("shipment", [line(lotA, "3", "20"), line(lotB, "2", "30")], { customerId: customer.id }));
  const canceled = await save(make("shipment", [line(lotA, "1", "20")], { customerId: customer.id }));
  await req(`/documents/${canceled.id}/warehouse/delete`, { expectedRevision: canceled.payload.warehouseRevision ?? 0, reason: "隔离验收已撤销排除" });
  const draft = await req<Document>("/documents", make("shipment", [line(lotA, "1", "20")], { customerId: customer.id }));
  const purchase = await req<Document>("/documents", make("raw_in", [{ itemId: raw.id, batch: stamp, spec: "采购规格", quantity: "0", gross: "10", tare: "0", weight: "10", unitPrice: "2", priceUnit: "kg" }], { customerId: supplier.id }));
  await req(`/documents/${purchase.id}/post`, {});
  const path = `/finance/shipments?customerId=${customer.id}&start=2026-12-11&end=2026-12-11&pageSize=500`;
  const report = (auth = token) => req<Report>(path, undefined, 200, auth);
  const row = async (id: string) => { const found = (await report()).data.find((r) => r.id === id); assert.ok(found); return found; };
  let result = await report();
  assert.equal(result.total, 2); assert.ok(!result.data.some((r) => [purchase.id, canceled.id, draft.id].includes(r.id)));
  assert.equal((await row(normal.id)).amount, "100.00"); assert.equal((await row(combo.id)).amount, "120.00");
  assert.match((await row(combo.id)).item_name, new RegExp(stamp));
  assert.equal(result.summary.pending, "0.00"); assert.equal(result.summary.receivable, "220.00");
  assert.equal(result.summary.shipmentWeight, "100.000");
  const firstPage = await req<Report>(path.replace("pageSize=500", "pageSize=1"));
  assert.equal(firstPage.data.length, 1);
  assert.equal(firstPage.summary.shipmentWeight, result.summary.shipmentWeight);
  const rawPayable = (await req<Report>("/finance/shipments?pageSize=500")).payables.find((p) => p.document_id === purchase.id)!;
  assert.ok(rawPayable); assert.equal(rawPayable.amount, "20.00");
  await req(`/finance/charges/${rawPayable.id}/confirm`, {});
  const actualPayment = await req<{ id: string }>("/finance/payments", { partyId: supplier.id, direction: "payment", amount: "20", businessDate: "2026-12-11", method: methodName, requestKey: randomUUID() });
  await req("/finance/allocations", { paymentId: actualPayment.id, chargeId: rawPayable.id, amount: "20", requestKey: randomUUID() });
  const body = (record: Sale, target: string) => ({ target, version: record.version, businessDate: "2026-12-11", method: methodName, reason: "隔离真实到款登记", requestKey: randomUUID() });
  const change = async (id: string, target: string, expected = 201, auth = token) => req<{ id: string; allocated: string }>(`/finance/shipments/${id}/receipt`, body(await row(id), target), expected, auth);
  await change(normal.id, "1"); await change(normal.id, "0");
  for (const sale of [normal, combo]) await req(`/finance/shipments/${sale.id}/confirm`, {});
  pass("每笔普通/组合出库一行，排除采购/撤销/草稿/筒管押金，有效未确认货款直接计入并可登记");
  const stockState = async () => (await pool.query(`SELECT
    (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM lots l WHERE l.warehouse_id=$1) lots,
    (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM movements m JOIN documents d ON d.id=m.document_id WHERE d.warehouse_id=$1) movements,
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM tube_issues t JOIN documents d ON d.id=t.document_id WHERE d.warehouse_id=$1) tubes,
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM charges c JOIN documents d ON d.id=c.document_id WHERE d.warehouse_id=$1) charges,
    (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM documents d WHERE d.warehouse_id=$1) documents`, [warehouse.id])).rows[0];
  const protectedStock = await stockState();
  const receiptPath = (id: string) => `/finance/shipments/${id}/receipt`;
  const firstBody = body(await row(normal.id), "30");
  const [first, retry] = await Promise.all([req<{ id: string }>(receiptPath(normal.id), firstBody), req<{ id: string }>(receiptPath(normal.id), firstBody)]);
  assert.equal(first.id, retry.id); assert.equal((await row(normal.id)).allocated, "30.00");
  await req(receiptPath(normal.id), { ...firstBody, target: "31" }, 400);
  await req(receiptPath(normal.id), { ...firstBody, requestKey: randomUUID() }, 409);
  const originals = (await pool.query("SELECT * FROM payments WHERE party_id=$1 ORDER BY id", [customer.id])).rows;
  await change(normal.id, "100"); await change(normal.id, "40"); await change(normal.id, "0");
  assert.equal((await row(normal.id)).outstanding, "100.00");
  for (const original of originals) assert.deepEqual((await pool.query("SELECT * FROM payments WHERE id=$1", [original.id])).rows[0], original);
  assert.deepEqual(await stockState(), protectedStock);
  for (const invalid of ["-1", "1.001", "100.01"]) await change(normal.id, invalid, 400);
  await req(receiptPath(normal.id), { ...body(await row(normal.id), "1"), method: undefined }, 400);
  await req(receiptPath(normal.id), { ...body(await row(normal.id), "1"), method: "不存在的方式" }, 400);
  await req(receiptPath(normal.id), { ...body(await row(normal.id), "1"), reason: " " }, 400);
  const existingReceipt = await req<{ id: string }>("/finance/payments", { partyId: customer.id, direction: "receipt", amount: "30", businessDate: "2026-12-11", method: methodName, reference: "先登记的真实到款", requestKey: randomUUID() });
  const receiptCount = async () => Number((await pool.query("SELECT count(*) FROM payments WHERE party_id=$1", [customer.id])).rows[0].count);
  const beforeReuseCount = await receiptCount();
  const reuse = { ...body(await row(normal.id), "20"), method: undefined, paymentId: existingReceipt.id };
  const reused = await req<{ id: string }>(receiptPath(normal.id), reuse);
  assert.equal((await req<{ id: string }>(receiptPath(normal.id), reuse)).id, reused.id);
  assert.equal(await receiptCount(), beforeReuseCount); assert.equal((await row(normal.id)).allocated, "20.00");
  const existingReceiptCheckpoint = (await report()).payments.find((p) => p.id === existingReceipt.id)!;
  assert.equal(existingReceiptCheckpoint.unallocated, "10.00");
  await req(receiptPath(normal.id), { ...body(await row(normal.id), "40"), method: undefined, paymentId: existingReceipt.id }, 400);
  await req(receiptPath(normal.id), { ...body(await row(normal.id), "25"), businessDate: "2026-12-12", method: undefined, paymentId: existingReceipt.id }, 400);
  await req(receiptPath(normal.id), { ...body(await row(normal.id), "25"), method: undefined, paymentId: actualPayment.id }, 400);
  const otherReceipt = await req<{ id: string }>("/finance/payments", { partyId: otherCustomer.id, direction: "receipt", amount: "5", businessDate: "2026-12-11", method: methodName, requestKey: randomUUID() });
  await req(receiptPath(normal.id), { ...body(await row(normal.id), "25"), method: undefined, paymentId: otherReceipt.id }, 400);
  await change(normal.id, "0");
  pass("实际增减回款、0与全额、重复请求/旧版本保护，原始收款和库存/货款/押金不被覆写");

  await change(combo.id, "120");
  const returned = await save(make("shipment_return", [{ ...line(lotA, "1", "20"), sourceLine: 0 }], { sourceId: combo.id, customerId: customer.id }));
  let comboRow = await row(combo.id);
  assert.equal(comboRow.amount, "100.00"); assert.equal(comboRow.allocated, "120.00"); assert.equal(comboRow.outstanding, "-20.00");
  await change(combo.id, "121", 400); await change(combo.id, "110"); await change(combo.id, "100");
  result = await req<Report>(`${path}&itemId=${b.id}`);
  assert.equal(result.total, 1); assert.equal(result.data[0]!.id, combo.id); assert.equal(result.summary.receivable, "100.00");
  assert.equal(result.summary.shipmentWeight, "50.000");
  assert.equal(result.summary.received, "100.00"); assert.match(result.data[0]!.item_name, /A/); assert.match(result.notes, /全单金额/);
  const sharedPayment = await req<{ id: string }>("/finance/payments", { partyId: customer.id, direction: "receipt", amount: "150", businessDate: "2026-12-11", method: methodName, reference: stamp, requestKey: randomUUID() });
  const charges = (await pool.query<{ id: string; document_id: string; item_id: string }>("SELECT * FROM charges WHERE document_id=ANY($1::uuid[]) ORDER BY line_index", [[normal.id, combo.id]])).rows;
  const normalCharge = charges.find((c) => c.document_id === normal.id)!;
  const comboCharge = charges.find((c) => c.document_id === combo.id && c.item_id === b.id)!;
  await req("/finance/allocations", { paymentId: sharedPayment.id, chargeId: comboCharge.id, amount: "1", requestKey: randomUUID() }, 400);
  await req(`/documents/${returned.id}/warehouse/delete`, { expectedRevision: returned.payload.warehouseRevision ?? 0, reason: "退货撤销只冲回一次" });
  assert.equal((await row(combo.id)).amount, "120.00"); assert.equal((await row(combo.id)).returned, "0.00");
  await change(combo.id, "0");
  const allocate = (chargeId: string, amount: string, expected = 201) => req<{ id: string }>("/finance/allocations", { paymentId: sharedPayment.id, chargeId, amount, requestKey: randomUUID() }, expected);
  await allocate(normalCharge.id, "60"); const sharedComboAllocation = await allocate(comboCharge.id, "50");
  const oldShared = (await pool.query("SELECT * FROM payments WHERE id=$1", [sharedPayment.id])).rows[0];
  await change(normal.id, "20");
  assert.equal((await row(combo.id)).allocated, "50.00"); assert.equal((await row(normal.id)).allocated, "20.00");
  assert.equal((await pool.query("SELECT revoked_at FROM allocations WHERE id=$1", [sharedComboAllocation.id])).rows[0].revoked_at, null);
  assert.deepEqual((await pool.query("SELECT * FROM payments WHERE id=$1", [sharedPayment.id])).rows[0], oldShared);
  const sharedRow = (await report()).payments.find((p) => p.id === sharedPayment.id)!;
  assert.equal(sharedRow.original_amount, "150.00"); assert.equal(sharedRow.amount, "110.00"); assert.equal(sharedRow.correction, "-40.00"); assert.equal(sharedRow.unallocated, "40.00");
  await allocate(normalCharge.id, "41", 400); await allocate(normalCharge.id, "40");
  const reduceBody = { ...body(await row(normal.id), "50"), reason: "实际回款登记更正重试" };
  const [reduced, reducedRetry] = await Promise.all([
    req<{ id: string }>(receiptPath(normal.id), reduceBody), req<{ id: string }>(receiptPath(normal.id), reduceBody),
  ]);
  assert.equal(reduced.id, reducedRetry.id); assert.equal((await row(normal.id)).allocated, "50.00");
  pass("退货净额/历史超收如实展示及安全减额，退货撤销不二扣，单品筛选整单不分摊，共享旧收款只改本笔且旧接口不能超净应收/更正后资金");

  const stable = await stockState();
  const beforeRace = await row(normal.id);
  const races = await Promise.all([response(receiptPath(normal.id), body(beforeRace, "70")), response(receiptPath(normal.id), body(beforeRace, "80"))]);
  assert.deepEqual(races.map((r) => r.status).sort(), [201, 409]);
  const afterRace = await row(normal.id);
  assert.ok(["70.00", "80.00"].includes(afterRace.allocated));
  const competingPayment = await req<{ id: string }>("/finance/payments", { partyId: customer.id, direction: "receipt", amount: "30", businessDate: "2026-12-11", method: methodName, requestKey: randomUUID() });
  const legacyRace = await Promise.all([
    response(receiptPath(normal.id), body(afterRace, "100")),
    response("/finance/allocations", { paymentId: competingPayment.id, chargeId: normalCharge.id, amount: "30", requestKey: randomUUID() }),
  ]);
  assert.equal(legacyRace.filter((r) => r.status === 201).length, 1);
  assert.ok(legacyRace.every((r) => [201, 400, 409].includes(r.status)));
  assert.equal((await row(normal.id)).allocated, "100.00");
  await change(normal.id, "80");
  const cashState = async (partyId = customer.id) => (await pool.query(`SELECT
    (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM payments p WHERE party_id=$1) payments,
    (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM allocations a JOIN charges ch ON ch.id=a.charge_id WHERE ch.party_id=$1) allocations,
    (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM shipment_receipt_changes s JOIN documents d ON d.id=s.document_id WHERE d.customer_id=$1) changes,
    (SELECT jsonb_agg(to_jsonb(pc) ORDER BY pc.id) FROM payment_corrections pc JOIN payments p ON p.id=pc.payment_id WHERE p.party_id=$1) corrections,
    (SELECT count(*)::int FROM audit WHERE created_at>=$2 AND user_id=$3) audits`, [partyId, normal.created_at, me.id])).rows[0];
  const trigger = `finance_failure_${Date.now()}`;
  try {
    await pool.query(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.charge_id=''${normalCharge.id}''::uuid THEN RAISE EXCEPTION ''isolated allocation failure''; END IF; RETURN NEW; END'; CREATE TRIGGER ${trigger} BEFORE INSERT ON allocations FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
    const before = await cashState(); await change(normal.id, "90", 500); assert.deepEqual(await cashState(), before);
  } finally { await pool.query(`DROP TRIGGER IF EXISTS ${trigger} ON allocations; DROP FUNCTION IF EXISTS ${trigger}()`); }
  try {
    await pool.query(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.payment_id IN (SELECT payment_id FROM allocations WHERE charge_id=''${normalCharge.id}''::uuid) THEN RAISE EXCEPTION ''isolated correction failure''; END IF; RETURN NEW; END'; CREATE TRIGGER ${trigger} BEFORE INSERT ON payment_corrections FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
    const before = await cashState(); await change(normal.id, "0", 500); assert.deepEqual(await cashState(), before);
  } finally { await pool.query(`DROP TRIGGER IF EXISTS ${trigger} ON payment_corrections; DROP FUNCTION IF EXISTS ${trigger}()`); }
  assert.deepEqual(await stockState(), stable);
  const patch = { ...normal.payload, lines: [{ ...normal.payload.lines[0]!, quantity: "6" }], expectedRevision: normal.payload.warehouseRevision ?? 0 };
  const { snapshots: _s, total: _t, deposit: _d, warehouseRevision: _r, fulfillment: _f, ...editable } = patch;
  await req(`/documents/${normal.id}/warehouse/save`, editable, 400, token, "PATCH");
  await req(`/documents/${normal.id}/warehouse/delete`, { expectedRevision: normal.payload.warehouseRevision ?? 0, reason: "不能绕开财务保护" }, 400);
  pass("同行并发版本竞争只成功一次，新增/减额中途数据库错误整体回滚，既有财务下游库存保护保持");

  const historicalInbound = await save(make("opening", [{ itemId: a.id, batch: `${stamp}-HIST`, spec: "历史规格", quantity: "10", weight: "100", priceUnit: "kg" }], { businessDate: "2026-12-09" }));
  const historicalLot = (await req<{ data: Lot[] }>(`/inventory/product?warehouseId=${warehouse.id}&pageSize=500`)).data.find((l) => l.origin_id === historicalInbound.id)!;
  const historical = await save(make("shipment", [line(historicalLot, "5", "20")], { businessDate: "2026-12-10", customerId: customer.id }));
  await req(`/finance/shipments/${historical.id}/confirm`, {});
  const historicalCharge = (await pool.query<{ id: string }>("SELECT id FROM charges WHERE document_id=$1", [historical.id])).rows[0]!;
  const historicalPayment = await req<{ id: string }>("/finance/payments", { partyId: customer.id, direction: "receipt", amount: "100", businessDate: "2026-12-10", method: methodName, requestKey: randomUUID() });
  await req("/finance/allocations", { paymentId: historicalPayment.id, chargeId: historicalCharge.id, amount: "100", requestKey: randomUUID() });
  const historicalPath = `/finance/shipments?customerId=${customer.id}&start=2026-12-10&end=2026-12-10`;
  const historyBefore = (await req<Report>(historicalPath)).data[0]!;
  await req(receiptPath(historical.id), { ...body(historyBefore, "40"), reason: "历史收款登记更正" });
  const legacyHistory = await req<Report>(`/finance?customerId=${customer.id}&end=2026-12-10`);
  assert.equal(legacyHistory.data.find((r) => r.document_id === historical.id)!.allocated, "100.00");
  const oldCash = legacyHistory.payments.find((p) => p.id === historicalPayment.id)!;
  assert.equal(oldCash.amount, "100.00"); assert.equal(oldCash.unallocated, "0.00");
  assert.equal((await req<Report>(historicalPath)).data[0]!.allocated, "40.00");
  pass("历史截止日保留原收款/分配，部分替换不重复计款；出库日期筛选展示当前累计回款");

  const entryCustomer = await master("customer", "per-receipt");
  const entrySale = await save(make("shipment", [line(lotA, "2", "20"), line(lotB, "2", "30")], { customerId: entryCustomer.id }));
  await req(`/finance/shipments/${entrySale.id}/confirm`, {});
  const entriesPath = (id: string) => `/finance/shipments/${id}/receipts`;
  const entries = (id = entrySale.id) => req<ReceiptDetail>(entriesPath(id));
  const entryAmountPath = (id: string, paymentId: string) => `${entriesPath(id)}/${paymentId}/amount`;
  const editEntry = async (id: string, paymentId: string, amount: string, expected = 201, auth = token) => {
    const current = (await entries(id)).current;
    return req<{ id: string; allocated: string }>(entryAmountPath(id, paymentId), { amount, version: current.version, requestKey: randomUUID() }, expected, auth);
  };
  assert.equal((await entries()).receipts.length, 0); assert.equal((await entries()).current.latest_receipt_id, null);
  const entryStock = await stockState();
  const firstEntryBody = { amount: "30", version: (await entries()).current.version, businessDate: "2026-12-11", method: methodName, reason: "第一笔实际回款", requestKey: randomUUID() };
  const firstEntry = await req<{ id: string }>(entriesPath(entrySale.id), firstEntryBody);
  assert.equal((await req<{ id: string }>(entriesPath(entrySale.id), firstEntryBody)).id, firstEntry.id);
  const firstReceiptId = (await entries()).receipts[0]!.id;
  const secondEntryBody = { ...firstEntryBody, amount: "40", version: (await entries()).current.version, reason: "第二笔实际回款", requestKey: randomUUID() };
  const [secondEntry, secondEntryRetry] = await Promise.all([
    req<{ id: string }>(entriesPath(entrySale.id), secondEntryBody), req<{ id: string }>(entriesPath(entrySale.id), secondEntryBody),
  ]);
  assert.equal(secondEntry.id, secondEntryRetry.id);
  let entryDetail = await entries();
  assert.equal(entryDetail.receipts.length, 2); assert.equal(entryDetail.current.allocated, "70.00"); assert.equal(entryDetail.current.outstanding, "30.00");
  assert.equal(entryDetail.current.latest_receipt_amount, "40.00");
  const secondReceiptId = entryDetail.current.latest_receipt_id!;
  const originalSecondPayment = (await pool.query("SELECT * FROM payments WHERE id=$1", [secondReceiptId])).rows[0];
  await editEntry(entrySale.id, firstReceiptId, "20");
  entryDetail = await entries();
  assert.equal(entryDetail.current.allocated, "60.00"); assert.equal(entryDetail.current.latest_receipt_id, secondReceiptId);
  assert.equal(entryDetail.receipts.find((r) => r.id === secondReceiptId)!.amount, "40.00");
  const correctionBody = { amount: "50", version: entryDetail.current.version, requestKey: randomUUID() };
  const correction = await req<{ id: string }>(entryAmountPath(entrySale.id, secondReceiptId), correctionBody);
  assert.equal((await req<{ id: string }>(entryAmountPath(entrySale.id, secondReceiptId), correctionBody)).id, correction.id);
  assert.equal((await entries()).current.allocated, "70.00");
  assert.deepEqual((await pool.query("SELECT * FROM payments WHERE id=$1", [secondReceiptId])).rows[0], originalSecondPayment);
  await req(entryAmountPath(entrySale.id, secondReceiptId), { ...correctionBody, requestKey: randomUUID() }, 409);
  await editEntry(entrySale.id, secondReceiptId, "80");
  assert.equal((await entries()).current.allocated, "100.00"); assert.equal((await entries()).current.outstanding, "0.00");
  await editEntry(entrySale.id, secondReceiptId, "81", 400);
  for (const invalid of ["-1", "1.001"]) await editEntry(entrySale.id, secondReceiptId, invalid, 400);
  await req(entryAmountPath(entrySale.id, secondReceiptId), { amount: "70", version: (await entries()).current.version, requestKey: randomUUID(), method: "不可改渠道" }, 400);
  await req(entriesPath(entrySale.id), { ...firstEntryBody, amount: "0", version: (await entries()).current.version, requestKey: randomUUID() }, 400);
  await editEntry(entrySale.id, secondReceiptId, "0");
  entryDetail = await entries();
  assert.equal(entryDetail.current.allocated, "20.00"); assert.equal(entryDetail.current.latest_receipt_amount, "0.00");
  assert.equal(entryDetail.receipts.find((r) => r.id === firstReceiptId)!.amount, "20.00");
  const entryRaceVersion = entryDetail.current.version;
  const entryRace = await Promise.all(["30", "40"].map((amount) => response(entryAmountPath(entrySale.id, secondReceiptId), { amount, version: entryRaceVersion, requestKey: randomUUID() })));
  assert.deepEqual(entryRace.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await entries()).receipts.length, 2);
  assert.deepEqual(await stockState(), entryStock);
  pass("逐次新增30+40=70，单笔金额更正不动其他回款，最近一笔/累计/待回一致，满额/零/重试/并发及渠道保护");

  const sharedEntryA = await save(make("shipment", [line(lotA, "2", "20")], { customerId: entryCustomer.id }));
  const sharedEntryB = await save(make("shipment", [line(lotA, "2", "20")], { customerId: entryCustomer.id }));
  for (const sale of [sharedEntryA, sharedEntryB]) await req(`/finance/shipments/${sale.id}/confirm`, {});
  const sharedEntryPayment = await req<{ id: string }>("/finance/payments", { partyId: entryCustomer.id, direction: "receipt", amount: "100", businessDate: "2026-12-11", method: methodName, requestKey: randomUUID() });
  const sharedEntryCharges = (await pool.query<{ id: string; document_id: string }>("SELECT id,document_id FROM charges WHERE document_id=ANY($1::uuid[])", [[sharedEntryA.id, sharedEntryB.id]])).rows;
  for (const [sale, amount] of [[sharedEntryA, "20"], [sharedEntryB, "30"]] as const) await req("/finance/allocations", {
    paymentId: sharedEntryPayment.id, chargeId: sharedEntryCharges.find((ch) => ch.document_id === sale.id)!.id, amount, requestKey: randomUUID(),
  });
  const sharedOriginal = (await pool.query("SELECT * FROM payments WHERE id=$1", [sharedEntryPayment.id])).rows[0];
  await editEntry(sharedEntryA.id, sharedEntryPayment.id, "10");
  await editEntry(sharedEntryA.id, sharedEntryPayment.id, "25");
  assert.equal((await entries(sharedEntryA.id)).current.allocated, "25.00");
  assert.equal((await entries(sharedEntryB.id)).current.allocated, "30.00");
  assert.deepEqual((await pool.query("SELECT * FROM payments WHERE id=$1", [sharedEntryPayment.id])).rows[0], sharedOriginal);
  const sharedEffective = (await pool.query("SELECT (p.amount+COALESCE(sum(pc.amount),0))::text amount FROM payments p LEFT JOIN payment_corrections pc ON pc.payment_id=p.id WHERE p.id=$1 GROUP BY p.id", [sharedEntryPayment.id])).rows[0];
  assert.equal(sharedEffective.amount, "105.00");
  await editEntry(entrySale.id, sharedEntryPayment.id, "1", 404);
  try {
    const chargeA = sharedEntryCharges.find((ch) => ch.document_id === sharedEntryA.id)!;
    await pool.query(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.charge_id=''${chargeA.id}''::uuid THEN RAISE EXCEPTION ''isolated receipt correction failure''; END IF; RETURN NEW; END'; CREATE TRIGGER ${trigger} BEFORE INSERT ON allocations FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
    const before = await cashState(entryCustomer.id);
    await editEntry(sharedEntryA.id, sharedEntryPayment.id, "26", 500);
    assert.deepEqual(await cashState(entryCustomer.id), before);
  } finally { await pool.query(`DROP TRIGGER IF EXISTS ${trigger} ON allocations; DROP FUNCTION IF EXISTS ${trigger}()`); }
  await editEntry(historical.id, historicalPayment.id, "50");
  const positiveCorrectionCutoff = await req<Report>(`/finance?customerId=${customer.id}&end=2026-12-10`);
  assert.equal(positiveCorrectionCutoff.data.find((r) => r.document_id === historical.id)!.allocated, "100.00");
  assert.equal(positiveCorrectionCutoff.payments.find((p) => p.id === historicalPayment.id)!.amount, "100.00");
  pass("共享旧流水单笔增减只影响当前出库，原款不覆写，正向更正中途失败全回滚且历史截止日不重算");

  const additiveSale = await save(make("shipment", [line(lotA, "5", "20")], { customerId: entryCustomer.id }));
  await req(`/finance/shipments/${additiveSale.id}/confirm`, {});
  const additivePath = entriesPath(additiveSale.id);
  const additiveBody = (amount: string) => ({ amount, businessDate: "2026-12-11", method: methodName, reason: "本次正向回款", requestKey: randomUUID() });
  const additiveStock = await stockState();
  await req(additivePath, additiveBody("30"));
  const twentyBody = additiveBody("20");
  const twenty = await req<{ id: string; allocated: string }>(additivePath, twentyBody);
  assert.equal(twenty.allocated, "50.00");
  assert.equal((await req<{ allocated: string }>(additivePath, additiveBody("10"))).allocated, "60.00");
  const commonVersion = (await entries(additiveSale.id)).current.version;
  const concurrent = await Promise.all(["7", "8"].map((amount) => req<{ id: string }>(additivePath, { ...additiveBody(amount), version: commonVersion })));
  assert.notEqual(concurrent[0]!.id, concurrent[1]!.id);
  assert.equal((await entries(additiveSale.id)).current.allocated, "75.00");
  assert.deepEqual(await req(additivePath, twentyBody), twenty);
  await req(additivePath, { ...twentyBody, amount: "21" }, 400);
  for (const amount of ["0", "-1", "1.001", "26"]) {
    const before = await cashState(entryCustomer.id);
    await req(additivePath, additiveBody(amount), 400);
    assert.deepEqual(await cashState(entryCustomer.id), before);
  }
  await req(entriesPath(canceled.id), additiveBody("1"), 400);
  await req(entriesPath(draft.id), additiveBody("1"), 400);
  await req(additivePath, { ...additiveBody("1"), target: "76" }, 400);
  await req(additivePath, { ...additiveBody("1"), paymentId: sharedPayment.id, method: undefined }, 400);
  const beforeReusePayments = (await pool.query("SELECT count(*)::int n FROM payments WHERE party_id=$1", [entryCustomer.id])).rows[0].n;
  await req(additivePath, { ...additiveBody("5"), paymentId: sharedEntryPayment.id, method: undefined });
  assert.equal((await entries(additiveSale.id)).current.allocated, "80.00");
  assert.equal((await pool.query("SELECT count(*)::int n FROM payments WHERE party_id=$1", [entryCustomer.id])).rows[0].n, beforeReusePayments);
  assert.equal((await entries(sharedEntryA.id)).current.allocated, "25.00");
  assert.equal((await entries(sharedEntryB.id)).current.allocated, "30.00");
  const smallReceipt = await req<{ id: string }>("/finance/payments", { partyId: entryCustomer.id, direction: "receipt", amount: "4", businessDate: "2026-12-11", method: methodName, requestKey: randomUUID() });
  const beforeInsufficient = await cashState(entryCustomer.id);
  await req(additivePath, { ...additiveBody("5"), paymentId: smallReceipt.id, method: undefined }, 400);
  assert.deepEqual(await cashState(entryCustomer.id), beforeInsufficient);
  const overCapacity = await Promise.all([response(additivePath, additiveBody("12")), response(additivePath, additiveBody("12"))]);
  assert.deepEqual(overCapacity.map((r) => r.status).sort(), [201, 400]);
  const additiveDetail = await entries(additiveSale.id);
  assert.equal(additiveDetail.current.allocated, "92.00"); assert.equal(additiveDetail.current.outstanding, "8.00");
  assert.deepEqual(await stockState(), additiveStock);
  const additions = (await pool.query<{ before_amount: string; after_amount: string; input: { operation: string; amount: string } }>(
    "SELECT before_amount::text,after_amount::text,input FROM shipment_receipt_changes WHERE document_id=$1 ORDER BY created_at,id", [additiveSale.id])).rows;
  assert.equal(additions.length, 7);
  for (const addition of additions) {
    assert.equal(addition.input.operation, "add");
    assert.equal((Number(addition.after_amount) - Number(addition.before_amount)).toFixed(2), Number(addition.input.amount).toFixed(2));
  }
  pass("普通登记在服务器原子累加30+20+10=60，两个独立并发各成功一次，同键重试固定结果，超收/余额/无效单/错客户整体拒绝");

  const unconfirmedPurchase = await req<Document>("/documents", make("raw_in", [{ itemId: raw.id, batch: `${stamp}-payment`, spec: "逐笔付款规格", quantity: "0", gross: "10", tare: "0", weight: "10", unitPrice: "10", priceUnit: "kg" }], { customerId: supplier.id }));
  await req(`/documents/${unconfirmedPurchase.id}/post`, {});
  const [unconfirmedPayable] = (await pool.query<{ id: string; confirmed: boolean }>("SELECT id,confirmed FROM charges WHERE document_id=$1", [unconfirmedPurchase.id])).rows;
  assert.ok(unconfirmedPayable); assert.equal(unconfirmedPayable.confirmed, false);
  const beforePaymentStock = await stockState();
  const scopedPaymentBody = { amount: "20", businessDate: "2026-12-11", method: methodName, reason: "未确认采购逐笔付款", requestKey: randomUUID() };
  const procurementPayment = await req<{ id: string; allocated: string }>(`/finance/charges/${unconfirmedPayable.id}/payments`, scopedPaymentBody);
  assert.deepEqual(await req(`/finance/charges/${unconfirmedPayable.id}/payments`, scopedPaymentBody), procurementPayment);
  const supplierReport = await req<Report>(`/finance/shipments?customerId=${supplier.id}`);
  assert.equal(supplierReport.summary.payable, "120.00"); assert.equal(supplierReport.summary.paid, "40.00"); assert.equal(supplierReport.summary.outstandingPayable, "80.00");
  assert.equal((await pool.query("SELECT confirmed FROM charges WHERE id=$1", [unconfirmedPayable.id])).rows[0].confirmed, false);
  assert.deepEqual(await stockState(), beforePaymentStock);
  try {
    await pool.query(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.charge_id=''${unconfirmedPayable.id}''::uuid THEN RAISE EXCEPTION ''isolated procurement allocation failure''; END IF; RETURN NEW; END'; CREATE TRIGGER ${trigger} BEFORE INSERT ON allocations FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
    const before = await cashState(supplier.id);
    await req(`/finance/charges/${unconfirmedPayable.id}/payments`, { ...scopedPaymentBody, amount: "1", requestKey: randomUUID() }, 500);
    assert.deepEqual(await cashState(supplier.id), before);
  } finally { await pool.query(`DROP TRIGGER IF EXISTS ${trigger} ON allocations; DROP FUNCTION IF EXISTS ${trigger}()`); }
  assert.equal((await pool.query("SELECT count(*)::int n FROM audit WHERE action IN ('finance.confirm','finance.shipment.confirm') AND entity_id=ANY($1::text[])", [[unconfirmedPurchase.id, unconfirmedPayable.id]])).rows[0].n, 0);
  pass("未确认采购可原子逐笔付款并汇总，原确认值/库存保持，重试单次生效，创建付款后分配失败无漏账或确认事件");

  const permissions = ["finance:view", "finance:create", "finance:post", "finance:reverse", "price:view", "price:edit", "warehouse:view", "system:view"];
  const actor = async (name: string, allowed = permissions, customerIds: string[] | null = null, warehouseIds: string[] | null = null, workshopIds: string[] | null = null) => {
    const role = (await pool.query<{ id: string }>("INSERT INTO roles(name,permissions) VALUES($1,$2) RETURNING id", [`${stamp}-${name}`, allowed])).rows[0]!;
    const user = (await pool.query<{ id: string }>("INSERT INTO users(username,name,password_hash,role_ids,customer_ids,warehouse_ids,workshop_ids) VALUES($1,$1,'test-no-login',$2,$3,$4,$5) RETURNING id", [`${stamp}-${name}`, [role.id], customerIds, warehouseIds, workshopIds])).rows[0]!;
    const auth = randomBytes(32).toString("base64url");
    await pool.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [createHash("sha256").update(auth).digest("hex"), user.id]);
    return auth;
  };
  const noPrice = await actor("no-price", permissions.filter((p) => p !== "price:view"));
  const purchaseBody = { amount: "1", businessDate: "2026-12-11", method: methodName, reason: "采购范围权限验收", requestKey: randomUUID() };
  await req(`/finance/charges/${rawPayable.id}/payments`, purchaseBody, 403, noPrice);
  await req(additivePath, additiveBody("1"), 403, noPrice);
  await req(entriesPath(entrySale.id), undefined, 403, noPrice);
  await editEntry(entrySale.id, secondReceiptId, "1", 403, noPrice);
  await req(path, undefined, 403, noPrice); await change(normal.id, "90", 403, noPrice);
  for (const forbidden of ["price:edit", "finance:create", "finance:post", "finance:view"]) {
    const auth = await actor(forbidden.replace(":", "-"), permissions.filter((p) => p !== forbidden));
    await change(normal.id, "90", 403, auth);
    await req(additivePath, additiveBody("1"), 403, auth);
    await req(`/finance/charges/${rawPayable.id}/payments`, { ...purchaseBody, requestKey: randomUUID() }, 403, auth);
  }
  const noReverse = await actor("no-reverse", permissions.filter((p) => p !== "finance:reverse"));
  await editEntry(entrySale.id, secondReceiptId, "0", 403, noReverse);
  await change(normal.id, "0", 403, noReverse);
  const wrongCustomer = await actor("other-customer", permissions, [otherCustomer.id]);
  await req(`/finance/charges/${rawPayable.id}/payments`, { ...purchaseBody, requestKey: randomUUID() }, 403, wrongCustomer);
  await req(additivePath, additiveBody("1"), 403, wrongCustomer);
  assert.equal((await report(wrongCustomer)).total, 0); await change(normal.id, "90", 403, wrongCustomer);
  const wrongWarehouse = await actor("other-warehouse", permissions, null, [otherWarehouse.id]);
  await req(`/finance/charges/${rawPayable.id}/payments`, { ...purchaseBody, requestKey: randomUUID() }, 403, wrongWarehouse);
  await req(additivePath, additiveBody("1"), 403, wrongWarehouse);
  await req(entriesPath(entrySale.id), undefined, 403, wrongWarehouse); await editEntry(entrySale.id, secondReceiptId, "1", 403, wrongWarehouse);
  const wrongWarehouseReport = await report(wrongWarehouse);
  assert.equal(wrongWarehouseReport.total, 0);
  assert.equal(wrongWarehouseReport.summary.shipmentWeight, "0.000");
  await change(normal.id, "90", 403, wrongWarehouse);
  const scoped = await actor("scoped", permissions, [customer.id], [warehouse.id]);
  assert.equal((await report(scoped)).total, 2); assert.equal((await report(scoped)).payments.length, 0);
  const scopedNoWorkshop = await actor("workshop-empty", permissions, null, null, []);
  assert.equal((await report(scopedNoWorkshop)).payments.length, 0);
  const auditNoPrice = await req<{ data: { action: string; details: unknown }[] }>("/system/audit?pageSize=500", undefined, 200, noPrice);
  const auditWrongScope = await req<{ data: { action: string; details: unknown }[] }>("/system/audit?pageSize=500", undefined, 200, wrongWarehouse);
  for (const log of [...auditNoPrice.data, ...auditWrongScope.data].filter((a) => a.action === "finance.receipt.change")) assert.deepEqual(log.details, { redacted: true });
  const auditAdmin = await req<{ data: { action: string; entity_id: string; details: unknown }[] }>("/system/audit?pageSize=500");
  assert.ok(auditAdmin.data.some((a) => a.action === "finance.receipt.change" && a.entity_id === normal.id && JSON.stringify(a.details).includes("before")));
  pass("API金额读写/减额权限、客户仓库车间范围、跨范围共享现金隔离及财务审计脱敏");

  result = await report();
  assert.equal(result.summary.received, result.data.reduce((s, r) => s + Number(r.allocated), 0).toFixed(2));
  assert.equal(result.summary.outstandingReceivable, result.data.reduce((s, r) => s + Number(r.outstanding), 0).toFixed(2));
  const evidence = (await pool.query(`SELECT s.id,s.document_id,s.before_amount::text,s.after_amount::text,s.business_date::text,s.reason,s.created_at::text,u.name operator,
    (SELECT COALESCE(sum(amount),0)::text FROM payment_corrections pc WHERE pc.change_id=s.id) correction
    FROM shipment_receipt_changes s JOIN documents d ON d.id=s.document_id JOIN users u ON u.id=s.created_by WHERE d.customer_id=$1 ORDER BY s.created_at`, [customer.id])).rows;
  writeFileSync("var/acceptance/finance-row-payments-regression.json", JSON.stringify({ at: new Date().toISOString(), isolated: true, stamp, checks,
    ids: { normal: normal.id, combo: combo.id, returned: returned.id, sharedPayment: sharedPayment.id },
    checkpoints: { existingReceiptReuse: existingReceiptCheckpoint, overpaid: comboRow, sharedReduction: sharedRow, historicalBefore: historyBefore, historicalCutoffPayment: oldCash },
    perReceipt: { detail: await entries(), sharedA: await entries(sharedEntryA.id), sharedB: await entries(sharedEntryB.id), sharedEffective, positiveCorrectionCutoff },
    additive: { detail: additiveDetail, additions, twentyResult: twenty, independentConcurrency: concurrent, overCapacity: overCapacity.map((r) => r.status) },
    procurement: { documentId: unconfirmedPurchase.id, chargeId: unconfirmedPayable.id, payment: procurementPayment, summary: supplierReport.summary, confirmed: false, confirmationEvents: 0 },
    report: result, evidence }, null, 2));
  console.log(`财务隔离回归通过 ${checks.length} 组，证据 var/acceptance/finance-row-payments-regression.json`);
  assert.ok(method.id);
}
main().catch((error: unknown) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
