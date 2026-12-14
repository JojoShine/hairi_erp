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
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result: unknown = await res.json();
  assert.equal(res.status, status, `${method} ${path}: ${JSON.stringify(result)}`);
  return result as T;
}
async function main() {
  token = (await req<{ token: string }>("/auth/login", {
    username: "admin", password: env.SEED_ADMIN_PASSWORD,
  })).token;
  const create = (kind: Master["kind"]) => req<Master>("/dictionary", {
    kind, code: `ISSUE-${stamp}-${kind}`, name: `领料隔离验收 ${stamp} ${kind}`,
  });
  const [warehouse, workshop, supplier, raw] = await Promise.all(
    (["warehouse", "workshop", "supplier", "raw"] as const).map(create),
  );
  assert.ok(warehouse && workshop && supplier && raw);
  const receipt: DocumentInput = {
    kind: "raw_in", businessDate: "2026-12-10", warehouseId: warehouse.id,
    customerId: supplier.id, operator: "隔离验收", notes: "", priceFlag: "unconfirmed",
    requestKey: randomUUID(), tubes: [], materials: [],
    lines: [{ itemId: raw.id, batch: `ISSUE-${stamp}`, spec: "测试规格", quantity: "100", weight: "100", priceUnit: "kg" }],
  };
  const draft = await req<Document>("/documents", receipt);
  assert.equal(draft.status, "draft");
  await req(`/documents/${draft.id}/post`, {});
  const lot = (await pool.query<{ id: string }>("SELECT id FROM lots WHERE origin_id=$1", [draft.id])).rows[0]!;
  const input = (weight = "10"): DocumentInput => ({
    kind: "raw_out", businessDate: "2026-12-10", warehouseId: warehouse.id,
    workshopId: workshop.id, operator: "隔离验收", recipient: "领料人员", purpose: "生产用料",
    notes: "原子保存验收", priceFlag: "unconfirmed", requestKey: randomUUID(), tubes: [], materials: [],
    lines: [{ lotId: lot.id, quantity: weight, weight, priceUnit: "kg" }],
  });
  const stock = async () => (await pool.query<{ quantity: string; weight: string }>(
    "SELECT quantity::text,weight::text FROM lots WHERE id=$1", [lot.id],
  )).rows[0]!;
  const counts = async () => (await pool.query(
    `SELECT (SELECT count(*) FROM documents WHERE warehouse_id=$1)::int documents,
    (SELECT count(*) FROM movements m JOIN documents d ON d.id=m.document_id WHERE d.warehouse_id=$1)::int movements,
    (SELECT count(*) FROM audit a JOIN documents d ON d.id::text=a.entity_id WHERE d.warehouse_id=$1)::int audit`, [warehouse.id],
  )).rows[0];
  const noResidue = async (fn: () => Promise<unknown>) => {
    const before = { stock: await stock(), counts: await counts() };
    await fn();
    assert.deepEqual({ stock: await stock(), counts: await counts() }, before);
  };
  const save = (body: DocumentInput, auth = token, status = 201) =>
    req<Document>("/documents/raw-out/save", body, "POST", status, auth);
  const body = input();
  const saved = await save(body);
  assert.equal(saved.status, "posted");
  assert.equal(saved.payload.recipient, "领料人员");
  assert.equal(saved.payload.snapshots?.workshop?.id, workshop.id);
  assert.equal(saved.payload.snapshots?.item0?.id, raw.id);
  assert.equal(Number((await stock()).weight), 90);
  const once = await counts();
  const replay = await Promise.all(Array.from({ length: 8 }, () => save(body)));
  assert.ok(replay.every((doc) => doc.id === saved.id));
  await req(`/documents/${saved.id}/post`, {});
  assert.deepEqual(await counts(), once);
  assert.equal(Number((await stock()).weight), 90);
  await noResidue(() => save({ ...body, notes: "同一键不同内容" }, token, 409));
  checks.push("Atomic save deducts stock once; sequential/concurrent retries and legacy post are idempotent");

  // The first line can be applied before the second fails: both must roll back.
  const insufficient = input("1");
  insufficient.lines.push({ ...insufficient.lines[0]!, weight: "1000", quantity: "1000" });
  await noResidue(() => save(insufficient, token, 409));
  assert.equal((await pool.query("SELECT id FROM documents WHERE request_key=$1", [insufficient.requestKey])).rowCount, 0);
  await noResidue(() => save({ ...input(), recipient: "" }, token, 400));
  await noResidue(() => save({ ...input(), businessDate: "2026-12-09" }, token, 400));
  await noResidue(() => save({ ...input(), kind: "raw_return" }, token, 400));
  checks.push("Insufficient stock after a partial line, invalid dates/recipient/kind leave no document, movement or audit residue");

  async function account(suffix: string, permissions: string[], warehouses: string[] | null = [warehouse.id], workshops: string[] | null = [workshop.id], customers: string[] | null = null) {
    const role = await req<{ id: string }>("/system/roles", { name: `领料-${stamp}-${suffix}`, permissions });
    const password = randomBytes(18).toString("base64url"), username = `issue_${stamp}_${suffix}`;
    await req("/system/users", { username, password, name: "隔离领料权限", roleIds: [role.id], warehouseIds: warehouses, workshopIds: workshops, customerIds: customers });
    return (await req<{ token: string }>("/auth/login", { username, password })).token;
  }
  const draftOnly = await account("draft", ["raw:view", "raw:create", "raw:edit"]);
  const postOnly = await account("post", ["raw:view", "raw:post"]);
  const createNoEdit = await account("noedit", ["raw:view", "raw:create", "raw:post"]);
  const outsideWarehouse = await account("warehouse", ["raw:view", "raw:create", "raw:edit", "raw:post"], []);
  const outsideWorkshop = await account("workshop", ["raw:view", "raw:create", "raw:edit", "raw:post"], [warehouse.id], []);
  const outsideOrigin = await account("origin", ["raw:view", "raw:create", "raw:edit", "raw:post"], [warehouse.id], [workshop.id], []);
  for (const auth of [draftOnly, postOnly, outsideWarehouse, outsideWorkshop, outsideOrigin])
    await noResidue(() => save(input(), auth, 403));
  checks.push("Create/edit/post permissions and warehouse/workshop/origin-party scopes remain enforced without residue");

  const historicalBody = input("5");
  const historical = await req<Document>("/documents", historicalBody, "POST", 201, draftOnly);
  assert.equal(historical.status, "draft");
  const historyBefore = await req<Document>(`/documents/${historical.id}`);
  assert.equal(Number((await stock()).weight), 90);
  await noResidue(() => req(`/documents/${historical.id}/raw-out/save`, historicalBody, "PATCH", 403, draftOnly));
  await noResidue(() => req(`/documents/${historical.id}/raw-out/save`, historicalBody, "PATCH", 403, createNoEdit));
  await noResidue(() => req(`/documents/${historical.id}/raw-out/save`, { ...historicalBody, lines: [{ ...historicalBody.lines[0]!, weight: "1000", quantity: "1000" }] }, "PATCH", 409));
  assert.deepEqual(await req(`/documents/${historical.id}`), historyBefore);
  const completed = await Promise.all(Array.from({ length: 6 }, () =>
    req<Document>(`/documents/${historical.id}/raw-out/save`, historicalBody, "PATCH"),
  ));
  assert.ok(completed.every((doc) => doc.id === historical.id && doc.status === "posted"));
  assert.equal(Number((await stock()).weight), 85);
  await noResidue(() => req(`/documents/${historical.id}/raw-out/save`, { ...historicalBody, notes: "不支持已登记全字段修改" }, "PATCH", 409));
  checks.push("Historical drafts stay unchanged until atomic save; failure rolls back edits and concurrent completion deducts only once");

  const cancelledBody = input("1"), cancelled = await save(cancelledBody);
  const reversal = await req<Document>(`/documents/${cancelled.id}/reverse`, { businessDate: "2026-12-10", reason: "历史撤销追溯验收" });
  assert.equal(reversal.reverse_of, cancelled.id);
  assert.equal((await req<Document>(`/documents/${cancelled.id}`)).status, "reversed");
  await noResidue(() => save(cancelledBody, token, 409));
  await noResidue(() => req(`/documents/${cancelled.id}/raw-out/save`, cancelledBody, "PATCH", 409));
  const voidBody = input("1"), voided = await req<Document>("/documents", voidBody);
  await req(`/documents/${voided.id}/void`, {});
  await noResidue(() => req(`/documents/${voided.id}/raw-out/save`, voidBody, "PATCH", 409));
  checks.push("Reversed/void history remains identifiable, linked and cannot be registered again");

  const returning: DocumentInput = { ...input("2"), kind: "raw_return", sourceId: saved.id, lines: [{ lotId: lot.id, weight: "2", quantity: "2", priceUnit: "kg", sourceLine: 0 }] };
  const returnDraft = await req<Document>("/documents", returning);
  assert.equal(returnDraft.status, "draft");
  assert.equal(Number((await stock()).weight), 85);
  await req(`/documents/${returnDraft.id}/post`, {});
  assert.equal(Number((await stock()).weight), 87);
  const legacyIssue = await req<Document>("/documents", input("1"));
  assert.equal(legacyIssue.status, "draft");
  await req(`/documents/${legacyIssue.id}/post`, {});
  assert.equal(Number((await stock()).weight), 86);
  checks.push("Existing raw-in, raw-out draft/post, raw-return and reversal endpoints retain their contracts");

  const raceBefore = await counts();
  const race = await Promise.allSettled([save(input("60")), save(input("60"))]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  const failure = race.find((r) => r.status === "rejected");
  assert.ok(failure?.status === "rejected" && failure.reason instanceof Error);
  assert.match(failure.reason.message, /库存不足/);
  assert.match(failure.reason.message, /409 !== 201/);
  const raceAfter = await counts();
  assert.equal(raceAfter.documents, raceBefore.documents + 1);
  assert.equal(raceAfter.movements, raceBefore.movements + 1);
  assert.equal(Number((await stock()).weight), 26);
  const inFlight = input("3");
  const races = await Promise.all(Array.from({ length: 12 }, () => save(inFlight)));
  assert.equal(new Set(races.map((doc) => doc.id)).size, 1);
  assert.equal(Number((await stock()).weight), 23);
  const movements = await pool.query<{ n: number }>("SELECT count(*)::int n FROM movements WHERE document_id=$1", [races[0]!.id]);
  assert.equal(movements.rows[0]?.n, 1);
  checks.push("Competing issues cannot oversell; twelve concurrent first saves with one request key create one movement");
  const masked = await save(input("1"), createNoEdit);
  assert.equal(masked.status, "posted");
  assert.equal(masked.payload.total, undefined);
  assert.equal(Number((await stock()).weight), 22);
  checks.push("Authorized operators without price permissions can save issues while financial fields stay masked");
  writeFileSync("var/acceptance/raw-out-regression.json", JSON.stringify({ stamp, checks }, null, 2));
  console.log(`${checks.length} raw-out regression groups passed`);
}
main().catch((error: unknown) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
