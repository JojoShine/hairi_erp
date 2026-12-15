import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "dotenv";
import type {
  Document,
  DocumentInput,
  Lot,
  Master,
} from "../apps/api/src/schema";

const env = parse(readFileSync(".env.test"));
assert.equal(env.COMPOSE_PROJECT_NAME, "hairi_erp_test");
assert.equal(env.API_PORT, "3198");
const base = "http://127.0.0.1:3198/api";
const stamp = Date.now().toString(36);
const checks: string[] = [];
let token = "";
async function request<T>(
  path: string,
  body?: unknown,
  auth = token,
  status?: number,
): Promise<T> {
  const response = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(
    response.status,
    status ?? (body === undefined ? 200 : 201),
    `Unexpected status for ${path}`,
  );
  return (await response.json()) as T;
}
interface Report {
  inventory: {
    category: string;
    incoming_weight: string;
    outgoing_weight: string;
    ending_weight: string;
    ending_quantity: string;
    details: { name: string; spec: string; weight: string; quantity: string }[];
  }[];
  shipping: { quantity: string; sales?: string; pending: number; review: number; canceled: number; combined: number };
  returns: { quantity: string; weight: string; linked_weight: string };
  products?: { name: string; spec: string; weight: string; orders: number }[];
  customers?: { id: string; weight: string }[];
  finance?: { receivable: string; received: string; outstanding: string };
  tubes?: { sent: string; returned: string; balance: string; deposit?: string };
  capacity: { workshopId: string; actual: string; plan: string | null }[];
  trends: {
    date: string;
    category: string;
    incoming: string;
    outgoing: string;
  }[];
  shippingTrends: { date: string; quantity: string }[];
  planNote: string;
  priceNote: string;
}
async function main() {
  const login = async (lunarYear: number) => (
    await request<{ token: string }>(
      "/auth/login",
      { username: "admin", password: env.SEED_ADMIN_PASSWORD, lunarYear },
      "",
    )
  ).token;
  token = await login(2026);
  const master = (kind: Master["kind"], suffix: string) =>
    request<{ id: string }>("/dictionary", {
      kind,
      code: `CHART-${stamp}-${suffix}`,
      name: `图表独立验收 ${suffix} ${stamp}`,
    });
  const [
    warehouse,
    customer,
    supplier,
    product,
    raw,
    workshop,
    unplanned,
    planOnly,
    tube,
  ] = await Promise.all([
    master("warehouse", "warehouse"),
    master("customer", "customer"),
    master("supplier", "supplier"),
    master("product", "product"),
    master("raw", "raw"),
    master("workshop", "planned"),
    master("workshop", "unplanned"),
    master("workshop", "plan-only"),
    master("tube", "tube"),
  ]);
  const make = (
    kind: DocumentInput["kind"],
    date: string,
    lines: DocumentInput["lines"],
    extra: Partial<DocumentInput> = {},
  ): DocumentInput => ({
    kind,
    businessDate: date,
    warehouseId: warehouse.id,
    operator: "独立图表回归",
    actualTime: `${date}T00:30:00+08:00`,
    notes: `CHART-${stamp}`,
    priceFlag: "unconfirmed",
    lines,
    tubes: [],
    materials: [],
    requestKey: randomUUID(),
    ...extra,
  });
  const save = (input: DocumentInput) => request<Document>("/documents", input);
  const post = (doc: Document) =>
    request<Document>(`/documents/${doc.id}/post`, {}, token, 201);
  const incoming = (
    itemId: string,
    suffix: string,
    quantity: string,
    weight: string,
  ) => ({
    itemId,
    batch: `CHART-${stamp}-${suffix}`,
    spec: "测试规格",
    quantity,
    weight,
    priceUnit: "kg" as const,
  });
  const production = await save(
    make(
      "production",
      "2026-12-05",
      [incoming(product.id, "production", "10", "100")],
      { workshopId: workshop.id },
    ),
  );
  await post(production);
  await post(
    await save(
      make(
        "production",
        "2026-12-05",
        [incoming(product.id, "unplanned", "5", "50")],
        { workshopId: unplanned.id },
      ),
    ),
  );
  await post(
    await save(
      make("opening", "2026-12-05", [
        incoming(product.id, "opening", "5", "50"),
      ]),
    ),
  );
  await post(
    await save(
      make("raw_in", "2026-12-05", [incoming(raw.id, "raw", "0", "1000")], {
        customerId: supplier.id,
      }),
    ),
  );
  const lots = await request<{ data: Lot[] }>(
    `/inventory/product?warehouseId=${warehouse.id}&pageSize=500`,
  );
  const lot = lots.data.find((row) => row.origin_id === production.id);
  assert.ok(lot);
  const shipment = await request<Document>("/documents/warehouse/save",
    make(
      "shipment",
      "2026-12-06",
      [
        {
          lotId: lot.id,
          quantity: "4",
          weight: "40",
          unitPrice: "10",
          priceUnit: "piece",
        },
      ],
      { customerId: customer.id, tubes: [{ specId: tube.id, quantity: 5, unitPrice: "20" }] },
    ),
  );
  const issues = await request<{ data: { id: string }[] }>(`/tubes?customerId=${customer.id}`);
  await request("/tubes/returns", {
    issueId: issues.data[0]!.id, quantity: 2, businessDate: "2026-12-07", requestKey: randomUUID(),
  });
  await save(
    make(
      "shipment",
      "2026-12-06",
      [
        {
          lotId: lot.id,
          quantity: "1",
          weight: "10",
          unitPrice: "10",
          priceUnit: "piece",
        },
      ],
      { customerId: customer.id },
    ),
  );
  const returned = await save(
    make(
      "shipment_return",
      "2026-12-07",
      [
        {
          lotId: lot.id,
          sourceLine: 0,
          quantity: "1",
          weight: "10",
          unitPrice: "10",
          priceUnit: "piece",
        },
      ],
      { customerId: customer.id, sourceId: shipment.id },
    ),
  );
  await post(returned);
  await request("/documents/warehouse/save", make("return_in", "2026-12-07", [
    incoming(product.id, "return", "2", "15"),
  ]));
  await request("/dictionary/plans", {
    businessDate: "2026-12-05",
    workshopId: workshop.id,
    itemId: product.id,
    weight: "200",
  });
  await request("/dictionary/plans", {
    businessDate: "2026-12-05",
    workshopId: planOnly.id,
    itemId: product.id,
    weight: "30",
  });
  const path = (end = "2026-12-07", extra = "") =>
    `/dashboard?start=2026-12-05&end=${end}&warehouseId=${warehouse.id}${extra}`;
  const report = await request<Report>(path());
  assert.deepEqual(report.shippingTrends, [
    { date: "2026-12-06", quantity: "4.000" },
    { date: "2026-12-07", quantity: "-1.000" },
  ]);
  const stock = (data: Report, category: string) => data.inventory.find(row => row.category === category)?.details ?? [];
  assert.equal(stock(report, "product").length, 1);
  assert.equal(Number(stock(report, "product")[0]?.weight), 185);
  assert.equal(Number(stock(report, "product")[0]?.quantity), 19);
  assert.equal(Number(stock(report, "raw")[0]?.weight), 1000);
  assert.equal(Number(report.shipping.quantity), 3);
  assert.equal(report.shipping.pending, 1);
  assert.equal(report.shipping.review, 0);
  assert.equal(Number(report.returns.weight), 15);
  assert.equal(Number(report.returns.linked_weight), 10);
  assert.equal(Number(report.products?.[0]?.weight), 30);
  assert.equal(report.products?.[0]?.spec, "测试规格");
  assert.equal(report.customers?.[0]?.id, customer.id);
  assert.equal(Number(report.customers?.[0]?.weight), 30);
  assert.equal(Number(report.finance?.receivable), 30);
  assert.equal(Number(report.finance?.outstanding), 30);
  assert.equal(Number(report.tubes?.sent), 5);
  assert.equal(Number(report.tubes?.returned), 2);
  assert.equal(Number(report.tubes?.balance), 3);
  assert.equal(Number(report.tubes?.deposit), 60);
  assert.equal(
    report.shippingTrends.reduce((sum, row) => sum + Number(row.quantity), 0),
    Number(report.shipping.quantity),
  );
  assert.ok(
    report.inventory && report.trends && report.planNote && report.priceNote,
  );
  checks.push(
    "Daily shipping retains metric-compatible net quantities, excludes drafts and uses business DATE across UTC midnight",
  );
  assert.equal(
    Number(
      report.capacity.find((row) => row.workshopId === workshop.id)?.actual,
    ),
    100,
  );
  assert.equal(
    Number(report.capacity.find((row) => row.workshopId === workshop.id)?.plan),
    200,
  );
  assert.equal(
    report.capacity.find((row) => row.workshopId === unplanned.id)?.plan,
    null,
  );
  assert.equal(
    Number(
      report.capacity.find((row) => row.workshopId === planOnly.id)?.actual,
    ),
    0,
  );
  assert.equal(
    Number(
      report.trends.find(
        (row) => row.date === "2026-12-05" && row.category === "product",
      )?.incoming,
    ),
    200,
  );
  assert.equal(
    Number(report.trends.find((row) => row.category === "raw")?.incoming),
    1000,
  );
  checks.push(
    "Production actual excludes opening and shipping returns; planned, unplanned and plan-only workshops stay distinct",
  );
  const selected = await request<Report>(
    path("2026-12-07", `&workshopId=${workshop.id}`),
  );
  assert.equal(selected.capacity.length, 1);
  assert.equal(Number(stock(selected, "product")[0]?.weight), 70);
  assert.deepEqual(stock(selected, "raw"), []);
  assert.equal(
    Number(selected.trends.find((row) => row.date === "2026-12-05")?.incoming),
    100,
  );
  const single = await request<Report>(
    `/dashboard?start=2026-12-06&end=2026-12-06&warehouseId=${warehouse.id}`,
  );
  assert.equal(Number(stock(single, "product")[0]?.weight), 160);
  assert.equal(Number(single.shipping.quantity), 4);
  assert.equal(Number(single.tubes?.balance), 5);
  assert.equal(Number(single.finance?.receivable), 30);
  assert.equal(single.shippingTrends.length, 1);
  const empty = await request<Report>(
    `/dashboard?start=2000-01-01&end=2000-01-02&warehouseId=${warehouse.id}`,
  );
  assert.deepEqual(empty.trends, []);
  assert.deepEqual(empty.shippingTrends, []);
  assert.deepEqual(empty.capacity, []);
  assert.equal(Number(empty.shipping.quantity), 0);
  checks.push(
    "Date, warehouse and workshop filters apply to authorized aggregates; empty periods return no chart series and zero metrics",
  );
  const role = await request<{ id: string }>("/system/roles", {
    name: `图表只读 ${stamp}`,
    permissions: ["dashboard:view"],
  });
  const password = randomBytes(18).toString("base64url");
  const username = `chart_${stamp}`;
  await request("/system/users", {
    username,
    name: "独立图表权限回归",
    password,
    roleIds: [role.id],
    customerIds: [customer.id],
    warehouseIds: [warehouse.id],
    workshopIds: [workshop.id],
  });
  const scoped = (
    await request<{ token: string }>("/auth/login", { username, password, lunarYear: 2026 }, "")
  ).token;
  const protectedReport = await request<Report>(path(), undefined, scoped);
  assert.equal(protectedReport.capacity.length, 1);
  assert.equal(protectedReport.capacity[0]?.workshopId, workshop.id);
  assert.equal(protectedReport.shipping.sales, undefined);
  assert.equal(protectedReport.finance, undefined);
  assert.equal(protectedReport.tubes, undefined);
  assert.ok(protectedReport.inventory.every(row => row.details.length === 0));
  assert.equal(protectedReport.products, undefined);
  assert.equal(protectedReport.customers, undefined);
  assert.deepEqual(protectedReport.shippingTrends, report.shippingTrends);
  const denied = await request<Report>(
    path("2026-12-07", `&workshopId=${unplanned.id}`),
    undefined,
    scoped,
  );
  assert.deepEqual(denied.shippingTrends, []);
  assert.deepEqual(denied.capacity, []);
  await request("/dashboard", undefined, "", 401);
  await request(
    "/dashboard?start=2026-12-07&end=2026-12-05",
    undefined,
    token,
    400,
  );
  checks.push(
    "Scoped user sees only authorized warehouse/workshop/customer aggregates; price masking and authentication remain intact",
  );
  await request(`/documents/${returned.id}/reverse`, {
    reason: "独立回归退货冲销",
    businessDate: "2026-12-08",
  });
  const returnReversed = await request<Report>(path("2026-12-08"));
  assert.equal(Number(returnReversed.finance?.receivable), 40);
  assert.equal(Number(returnReversed.returns.linked_weight), 0);
  assert.equal(
    Number(
      returnReversed.shippingTrends.find((row) => row.date === "2026-12-08")
        ?.quantity,
    ),
    1,
  );
  await request(
    `/documents/${shipment.id}/reverse`,
    {
      reason: "保留既有下游引用保护",
      businessDate: "2026-12-09",
    },
    token,
    400,
  );
  const independentShipment = await save(
    make(
      "shipment",
      "2026-12-08",
      [
        {
          lotId: lot.id,
          quantity: "2",
          weight: "20",
          unitPrice: "10",
          priceUnit: "piece",
        },
      ],
      { customerId: customer.id },
    ),
  );
  await post(independentShipment);
  await request(`/documents/${independentShipment.id}/reverse`, {
    reason: "独立回归发货冲销",
    businessDate: "2026-12-09",
  });
  const shipmentReversed = await request<Report>(path("2026-12-09"));
  assert.equal(
    Number(
      shipmentReversed.shippingTrends.find((row) => row.date === "2026-12-09")
        ?.quantity,
    ),
    -2,
  );
  assert.equal(Number(shipmentReversed.shipping.quantity), 4);
  assert.equal(Number(shipmentReversed.finance?.receivable), 40);
  assert.equal(Number(shipmentReversed.products?.[0]?.weight), 40);
  assert.equal(shipmentReversed.shipping.canceled, 1);
  const independentProduction = await save(
    make(
      "production",
      "2026-12-08",
      [{ ...incoming(product.id, "reversal", "5", "50"), spec: "已冲销规格" }],
      { workshopId: workshop.id },
    ),
  );
  await post(independentProduction);
  await request(`/documents/${independentProduction.id}/reverse`, {
    reason: "独立回归生产冲销",
    businessDate: "2026-12-10",
  });
  const reversed = await request<Report>(path("2026-12-10"));
  assert.equal(
    Number(
      reversed.capacity.find((row) => row.workshopId === workshop.id)?.actual,
    ),
    100,
  );
  checks.push(
    "Return, shipping and production reversals retain their own business-date signs and agree with totals",
  );
  const secondLot = lots.data.find((row) => row.id !== lot.id);
  assert.ok(secondLot);
  const combo = await request<Document>("/documents/warehouse/save", make(
    "shipment", "2026-12-11",
    [lot, secondLot].map(({ id }) => ({
      lotId: id, quantity: "1", weight: "10", unitPrice: "15", priceUnit: "piece",
    })),
    { customerId: customer.id, tubes: [{ specId: tube.id, quantity: 2, unitPrice: "20" }] },
  ));
  await master("method", "payment");
  await request(`/finance/shipments/${combo.id}/receipts`, {
    amount: "10", businessDate: "2026-12-11", method: `图表独立验收 payment ${stamp}`, requestKey: randomUUID(),
  });
  const combined = await request<Report>(path("2026-12-11"));
  assert.equal(combined.shipping.combined, 1);
  assert.equal(combined.products?.length, 1);
  assert.equal(Number(combined.products[0]?.weight), 60);
  assert.equal(Number(combined.finance?.received), 10);
  assert.equal(Number(combined.finance?.outstanding), 60);
  assert.equal(Number(combined.tubes?.balance), 5);
  checks.push("Combined shipments count once for receipts and tubes and group matching product specifications");
  for (const line of [
    incoming(raw.id, "raw2", "1", "50.125"),
    { ...incoming(raw.id, "raw3", "2", "12"), spec: "另一规格" },
  ]) {
    await post(await save(make("raw_in", "2026-12-12", [line], { customerId: supplier.id })));
  }
  await post(await save(make("production", "2026-12-12", [
    { ...incoming(product.id, "different", "3", "35.6"), spec: "不同规格" },
  ], { workshopId: workshop.id })));
  const bySpec = await request<Report>(path("2026-12-12"));
  assert.deepEqual(stock(bySpec, "raw").map(row => [row.spec, Number(row.weight)]),
    [["测试规格", 1050.125], ["另一规格", 12]]);
  assert.deepEqual(stock(bySpec, "product").map(row => [row.spec, Number(row.weight)]),
    [["测试规格", 155], ["不同规格", 35.6]]);
  for (const group of bySpec.inventory) {
    assert.equal(new Set(group.details.map(row => row.name)).size, 1);
    assert.equal(group.details.reduce((sum,row) => sum + Number(row.weight), 0), Number(group.ending_weight));
    assert.equal(group.details.reduce((sum,row) => sum + Number(row.quantity), 0), Number(group.ending_quantity));
  }
  checks.push("Stock groups combine matching batches, split specifications and reconcile with period-end inventory");
  const previous = await login(2025);
  const next = await login(2027);
  const boundary = (date: string) => make("production", date,
    [incoming(product.id, date, "1", "10")], { workshopId: workshop.id });
  const dates = ["2026-02-16", "2026-02-17", "2027-02-05", "2027-02-06"];
  const entries = await Promise.all(dates.map((date, index) =>
    request<Document>("/documents/warehouse/save", boundary(date), [previous, token, token, next][index])));
  const filter = `warehouseId=${warehouse.id}&start=2000-01-01&end=2100-01-01`;
  await Promise.all([previous, token, next].map(async (auth, index) => {
    const list = await request<{ data: Document[] }>(`/documents?kind=production&${filter}`, undefined, auth);
    const visible = new Set(list.data.map((row) => row.id));
    assert.deepEqual(entries.map((entry) => visible.has(entry.id)), [0, 1, 1, 2].map((year) => year === index));
    const report = await request<Report>(`/dashboard?${filter}`, undefined, auth);
    assert.equal(Number(report.finance?.received), index === 1 ? 10 : 0);
    assert.equal(Number(report.tubes?.balance), index === 1 ? 5 : 0);
    if (index !== 1) {
      assert.equal(Number(report.shipping.quantity), 0);
      assert.equal(Number(report.inventory[0]?.incoming_weight), 10);
      assert.equal(Number(stock(report, "product")[0]?.weight), 10);
      assert.deepEqual(stock(report, "raw"), []);
    }
  }));
  for (const path of [`/documents/${combo.id}`, `/inventory/lot/${lot.id}`,
    `/finance/shipments/${combo.id}/receipts`, `/tubes/shipments/${combo.id}`]) {
    await request(path, undefined, previous, 404);
  }
  await request("/documents/warehouse/save", boundary("2027-02-06"), token, 400);
  await request("/auth/login", { username: "admin", password: env.SEED_ADMIN_PASSWORD, lunarYear: 2101 }, "", 400);
  checks.push("Parallel lunar-year sessions isolate both Spring Festival boundaries, aggregates, details and writes");
  writeFileSync(
    "var/ui-feedback/dashboard-regression.json",
    JSON.stringify(
      {
        checks,
        fixtures: {
          warehouseId: warehouse.id,
          workshopId: workshop.id,
          unplannedId: unplanned.id,
          planOnlyId: planOnly.id,
          stamp,
        },
        firstReport: report,
        reversedReport: reversed,
      },
      null,
      2,
    ),
  );
  console.log(
    `${checks.length} isolated dashboard integration groups passed; no demo data changed`,
  );
}
main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "Dashboard regression failed",
  );
  process.exitCode = 1;
});
