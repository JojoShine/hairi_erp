import { config } from "dotenv";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import type {
  Document,
  DocumentInput,
  Lot,
  Master,
} from "../apps/api/src/schema";
config({ path: process.env.ERP_TEST_ENV ?? ".env.test", quiet: true });
const base = `http://127.0.0.1:${process.env.API_PORT ?? 3198}/api`;
let token = "";
const checks: string[] = [];
const stamp = Date.now().toString(36);
const today = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date());
async function request<T>(
  path: string,
  body?: unknown,
  expected?: number,
  method = body === undefined ? "GET" : "POST",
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
  const data = await res.json();
  if (expected) {
    assert.equal(
      res.status,
      expected,
      `${method} ${path}: ${JSON.stringify(data)}`,
    );
  } else
    assert.ok(
      res.ok,
      `${method} ${path}: ${res.status} ${JSON.stringify(data)}`,
    );
  return data as T;
}
function pass(name: string) {
  checks.push(name);
  console.log(`通过 ${name}`);
}
async function main() {
  await request("/health");
  token = (
    await request<{ token: string }>(
      "/auth/login",
      { username: "admin", password: process.env.SEED_ADMIN_PASSWORD },
      undefined,
      "POST",
      "",
    )
  ).token;
  const me = await request<{ id: string }>("/auth/me");
  await request(
    "/auth/login",
    { username: "admin", password: "wrong-password" },
    401,
    "POST",
    "",
  );
  pass("登录、错误密码与会话");
  const dictionary = async (kind: string) =>
    (await request<{ data: Master[] }>(`/dictionary?kind=${kind}&pageSize=500`))
      .data;
  const [
    customers,
    suppliers,
    warehouses,
    workshops,
    raws,
    products,
    tubeSpecs,
    offices,
  ] = await Promise.all(
    [
      "customer",
      "supplier",
      "warehouse",
      "workshop",
      "raw",
      "product",
      "tube",
      "office",
    ].map(dictionary),
  );
  const customer = customers![0]!,
    supplier = suppliers![0]!,
    warehouse = warehouses![0]!,
    workshop = workshops![0]!,
    raw = raws![0]!,
    productA = products![0]!,
    productB = products![1]!,
    tube = tubeSpecs![0]!,
    office = offices![0]!;
  assert.ok(
    customer &&
      supplier &&
      warehouse &&
      workshop &&
      raw &&
      productA &&
      productB &&
      tube &&
      office,
  );
  pass("演示档案真实查询");
  customer.id = (
    await request<{ id: string }>("/dictionary", {
      kind: "customer",
      code: `TESTC-${stamp}`,
      name: `演示验收客户 ${stamp}`,
      data: customer.data,
    })
  ).id;
  workshop.id = (
    await request<{ id: string }>("/dictionary", {
      kind: "workshop",
      code: `TESTW-${stamp}`,
      name: `演示验收车间 ${stamp}`,
    })
  ).id;
  const make = (
    kind: DocumentInput["kind"],
    lines: DocumentInput["lines"],
    extra: Partial<DocumentInput> = {},
  ): DocumentInput => ({
    kind,
    businessDate: today,
    warehouseId: warehouse.id,
    operator: "自动回归",
    actualTime: new Date().toISOString(),
    notes: `演示回归 ${stamp}`,
    priceFlag: "unconfirmed",
    requestKey: randomUUID(),
    lines,
    tubes: [],
    materials: [],
    ...extra,
  });
  const save = (p: DocumentInput) => request<Document>("/documents", p);
  const post = (id: string) => request<Document>(`/documents/${id}/post`, {});
  const inventory = async (cat: string) =>
    (await request<{ data: Lot[] }>(`/inventory/${cat}?pageSize=500`)).data;
  const lotFor = async (doc: Document, cat: string) =>
    (await inventory(cat)).find((l) => l.origin_id === doc.id)!;
  const r = await save(
    make(
      "raw_in",
      [
        {
          itemId: raw.id,
          batch: `RAW-${stamp}`,
          spec: "有光级",
          gross: "1230",
          tare: "230",
          weight: "1000",
          quantity: "0",
          unitPrice: "2000",
          priceUnit: "ton",
        },
      ],
      { customerId: supplier.id, orderNumber: `PO-${stamp}` },
    ),
  );
  const rp = await post(r.id);
  assert.equal(rp.payload.total, "2000.00");
  assert.equal(rp.payload.lines[0]?.normalizedUnitPrice, "2.0000000");
  assert.equal(rp.payload.lines[0]?.priceUnit, "ton");
  const rawLot = await lotFor(r, "raw");
  assert.equal(Number(rawLot.weight), 1000);
  pass("A01 原料 1230−230=1000 kg，2000 元/吨折算采购参考 2000 元");
  const issue = await save(
    make(
      "raw_out",
      [{ lotId: rawLot.id, weight: "300", quantity: "0", priceUnit: "piece" }],
      { workshopId: workshop.id, recipient: "演示领料员" },
    ),
  );
  await post(issue.id);
  await post(issue.id);
  assert.equal(
    Number((await inventory("raw")).find((l) => l.id === rawLot.id)?.weight),
    700,
  );
  const pa = await save(
    make(
      "production",
      [
        {
          itemId: productA.id,
          batch: `A-${stamp}`,
          spec: "150D/48F",
          weight: "300",
          quantity: "30",
          priceUnit: "kg",
        },
      ],
      {
        workshopId: workshop.id,
        materials: [{ issueId: issue.id, lineIndex: 0, weight: "300" }],
      },
    ),
  );
  await post(pa.id);
  const pb = await save(
    make(
      "production",
      [
        {
          itemId: productB.id,
          batch: `B-${stamp}`,
          spec: "100D/36F",
          weight: "200",
          quantity: "20",
          priceUnit: "kg",
        },
      ],
      { workshopId: workshop.id },
    ),
  );
  await post(pb.id);
  const lotA = await lotFor(pa, "product"),
    lotB = await lotFor(pb, "product");
  const trace = await request<{ materials: { issue_id: string }[] }>(
    `/inventory/lot/${lotA.id}`,
  );
  assert.equal(trace.materials[0]?.issue_id, issue.id);
  pass("A02 领料只扣一次，生产批次关联已过账原料来源");
  const payload = make(
    "shipment",
    [
      {
        lotId: lotA.id,
        quantity: "12",
        weight: "120",
        unitPrice: "80",
        priceUnit: "piece",
      },
      {
        lotId: lotB.id,
        quantity: "8",
        weight: "80",
        unitPrice: "95",
        priceUnit: "piece",
      },
    ],
    {
      customerId: customer.id,
      tubes: [{ specId: tube.id, quantity: 5, unitPrice: "20" }],
    },
  );
  const shipment = await save(payload);
  const again = await save(payload);
  assert.equal(again.id, shipment.id);
  assert.equal(
    Number(
      (await inventory("product")).find((l) => l.id === lotA.id)?.quantity,
    ),
    30,
  );
  const posted = await post(shipment.id);
  assert.equal(posted.payload.total, "1720.00");
  assert.equal(posted.payload.deposit, "100.00");
  await Promise.all([post(shipment.id), post(shipment.id)]);
  assert.equal(
    Number(
      (await inventory("product")).find((l) => l.id === lotA.id)?.quantity,
    ),
    18,
  );
  assert.equal(
    Number(
      (await inventory("product")).find((l) => l.id === lotB.id)?.quantity,
    ),
    12,
  );
  assert.equal(
    Number((await inventory("product")).find((l) => l.id === lotA.id)?.weight),
    180,
  );
  await request(`/documents/${shipment.id}`, payload, 409, "PATCH");
  pass("A03/A04 草稿无影响，组合货款 1720、押金 100 单列，重复创建/过账幂等");
  const over = await save(
    make(
      "shipment",
      [
        {
          lotId: lotA.id,
          quantity: "10",
          weight: "100",
          unitPrice: "80",
          priceUnit: "piece",
        },
        {
          lotId: lotA.id,
          quantity: "10",
          weight: "100",
          unitPrice: "80",
          priceUnit: "piece",
        },
      ],
      { customerId: customer.id },
    ),
  );
  await request(`/documents/${over.id}/post`, {}, 409);
  assert.equal(
    Number(
      (await inventory("product")).find((l) => l.id === lotA.id)?.quantity,
    ),
    18,
  );
  const weightOver = await save(
    make(
      "shipment",
      [
        {
          lotId: lotB.id,
          quantity: "1",
          weight: "121",
          unitPrice: "1",
          priceUnit: "piece",
        },
      ],
      { customerId: customer.id },
    ),
  );
  await request(`/documents/${weightOver.id}/post`, {}, 409);
  pass("重复批次合计校验、重量单独超量拦截、失败整单回滚");
  interface Fin {
    data: {
      id: string;
      document_id: string;
      item_id: string;
      confirmed: boolean;
      amount: string;
      allocated: string;
    }[];
    summary: {
      outstandingReceivable: string;
      receivable: string;
      received: string;
    };
    payments: { id: string; unallocated: string }[];
  }
  let finance = await request<Fin>(`/finance?customerId=${customer.id}`);
  const charges = finance.data.filter((c) => c.document_id === shipment.id);
  assert.equal(charges.length, 2);
  assert.ok(charges.every((c) => !c.confirmed));
  for (const charge of charges)
    await request(`/finance/charges/${charge.id}/confirm`, {});
  const paymentBody = {
    partyId: customer.id,
    direction: "receipt",
    amount: "700",
    businessDate: today,
    method: "银行转账",
    reference: `PAY-${stamp}`,
    requestKey: randomUUID(),
  };
  const payment = await request<{ id: string }>(
    "/finance/payments",
    paymentBody,
  );
  assert.equal(
    (await request<{ id: string }>("/finance/payments", paymentBody)).id,
    payment.id,
  );
  for (const [item, amount] of [
    [productA, "500"],
    [productB, "200"],
  ] as const) {
    const charge = charges.find((c) => c.item_id === item.id)!;
    const input = {
      paymentId: payment.id,
      chargeId: charge.id,
      amount,
      requestKey: randomUUID(),
    };
    const a = await request<{ id: string }>("/finance/allocations", input);
    assert.equal(
      (await request<{ id: string }>("/finance/allocations", input)).id,
      a.id,
    );
  }
  finance = await request<Fin>(`/finance?customerId=${customer.id}`);
  const current = finance.data.filter((c) => c.document_id === shipment.id);
  assert.equal(
    current.reduce((s, c) => s + Number(c.amount) - Number(c.allocated), 0),
    1020,
  );
  const itemFin = await request<Fin>(
    `/finance?customerId=${customer.id}&itemId=${productA.id}`,
  );
  assert.ok(itemFin.data.every((c) => c.item_id === productA.id));
  assert.equal(
    itemFin.data
      .filter((c) => c.document_id === shipment.id)
      .reduce((s, c) => s + Number(c.allocated), 0),
    500,
  );
  pass("A07 财务确认、700 元实际收款和逐行核销，剩余 1020；客户+货品筛选");
  const dashboard = await request<{
    shipping: { sales: string };
    inventory: unknown[];
    capacity: { actual: string; plan: string | null }[];
  }>(`/dashboard?start=${today}&end=${today}&workshopId=${workshop.id}`);
  assert.equal(
    dashboard.capacity.reduce((s, c) => s + Number(c.actual), 0),
    500,
  );
  assert.ok(dashboard.capacity.every((c) => c.plan === null));
  const empty = await request<{
    inventory: unknown[];
    shipping: { sales: string };
  }>("/dashboard?start=2000-01-01&end=2000-01-02");
  assert.equal(empty.inventory.length, 0);
  assert.equal(Number(empty.shipping.sales), 0);
  pass("A09 真实看板按日期/车间过滤，实际生产 500 kg，无计划明确缺失");
  const concurrentIn = await save(
    make(
      "production",
      [
        {
          itemId: productA.id,
          batch: `CONCURRENT-${stamp}`,
          spec: "150D/48F",
          weight: "100",
          quantity: "10",
          priceUnit: "kg",
        },
      ],
      { workshopId: workshop.id },
    ),
  );
  await post(concurrentIn.id);
  const concurrentLot = await lotFor(concurrentIn, "product");
  const competing = await Promise.all(
    [1, 2].map(() =>
      save(
        make(
          "shipment",
          [
            {
              lotId: concurrentLot.id,
              quantity: "8",
              weight: "80",
              unitPrice: "10",
              priceUnit: "piece",
            },
          ],
          {
            customerId: customer.id,
            tubes: [{ specId: tube.id, quantity: 1, unitPrice: "0" }],
          },
        ),
      ),
    ),
  );
  const outcomes = await Promise.all(
    competing.map((d) =>
      fetch(`${base}/documents/${d.id}/post`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
    ),
  );
  assert.deepEqual(outcomes.map((x) => x.status).sort(), [201, 409]);
  assert.equal(
    Number(
      (await inventory("product")).find((l) => l.id === concurrentLot.id)
        ?.quantity,
    ),
    2,
  );
  const failed = competing[outcomes.findIndex((x) => x.status === 409)]!;
  finance = await request<Fin>(
    `/finance?customerId=${customer.id}&pageSize=500`,
  );
  assert.ok(!finance.data.some((c) => c.document_id === failed.id));
  pass("A05 并发 8+8 争用 10 件：仅一单成功、余 2，失败单无财务流水");
  interface Tubes {
    data: {
      id: string;
      document_id: string;
      balance: string;
      deposit: string;
    }[];
    returns: unknown[];
  }
  let tubeReport = await request<Tubes>(
    `/tubes?customerId=${customer.id}&pageSize=500`,
  );
  const tubeIssue = tubeReport.data.find((t) => t.document_id === shipment.id)!;
  for (const quantity of [2, 1]) {
    const input = {
      issueId: tubeIssue.id,
      quantity,
      businessDate: today,
      requestKey: randomUUID(),
    };
    const tr = await request<{ id: string }>("/tubes/returns", input);
    assert.equal(
      (await request<{ id: string }>("/tubes/returns", input)).id,
      tr.id,
    );
  }
  tubeReport = await request<Tubes>(
    `/tubes?customerId=${customer.id}&pageSize=500`,
  );
  assert.equal(
    Number(tubeReport.data.find((t) => t.id === tubeIssue.id)?.balance),
    2,
  );
  assert.equal(
    Number(tubeReport.data.find((t) => t.id === tubeIssue.id)?.deposit),
    40,
  );
  await request(
    "/tubes/returns",
    {
      issueId: tubeIssue.id,
      quantity: 3,
      businessDate: today,
      requestKey: randomUUID(),
    },
    400,
  );
  pass("A08 筒管分次归还 2+1，余 2 个、应退后余额 40，超还拦截");
  const officeIn = await save(
    make("office_in", [
      {
        itemId: office.id,
        batch: `OFF-${stamp}`,
        spec: "0.5 mm",
        weight: "0",
        quantity: "20",
        priceUnit: "piece",
      },
    ]),
  );
  await post(officeIn.id);
  const officeLot = await lotFor(officeIn, "office");
  const officeOut = await save(
    make(
      "office_out",
      [{ lotId: officeLot.id, weight: "0", quantity: "7", priceUnit: "piece" }],
      { recipient: "陈同事", department: "行政部", purpose: "演示领用" },
    ),
  );
  await post(officeOut.id);
  const officeReturn = await save(
    make(
      "office_return",
      [
        {
          lotId: officeLot.id,
          weight: "0",
          quantity: "2",
          priceUnit: "piece",
          sourceLine: 0,
        },
      ],
      { sourceId: officeOut.id },
    ),
  );
  await post(officeReturn.id);
  assert.equal(
    Number(
      (await inventory("office")).find((l) => l.id === officeLot.id)?.quantity,
    ),
    15,
  );
  pass("A10 办公物料 20−7+2=15，独立流水");
  const simple = await save(
    make(
      "shipment",
      [
        {
          lotId: lotB.id,
          quantity: "2",
          weight: "20",
          unitPrice: "95",
          priceUnit: "piece",
        },
      ],
      { customerId: customer.id },
    ),
  );
  await post(simple.id);
  const reverse = await request<Document>(`/documents/${simple.id}/reverse`, {
    businessDate: today,
    reason: "自动回归更正",
  });
  assert.equal(
    (
      await request<Document>(`/documents/${simple.id}/reverse`, {
        businessDate: today,
        reason: "重试更正",
      })
    ).id,
    reverse.id,
  );
  assert.equal(
    Number(
      (await inventory("product")).find((l) => l.id === lotB.id)?.quantity,
    ),
    12,
  );
  await request(
    `/documents/${issue.id}/reverse`,
    { businessDate: today, reason: "应拒绝原料已用于生产" },
    400,
  );
  const returned = await save(
    make(
      "shipment_return",
      [
        {
          lotId: lotA.id,
          sourceLine: 0,
          quantity: "2",
          weight: "20",
          priceUnit: "piece",
        },
      ],
      { sourceId: shipment.id, customerId: customer.id },
    ),
  );
  const ret = await post(returned.id);
  assert.equal(ret.payload.total, "-160.00");
  assert.equal(
    Number(
      (await inventory("product")).find((l) => l.id === lotA.id)?.quantity,
    ),
    20,
  );
  pass("A06 部分客户退货关联原行、反向货款、冲销与重试、下游保护");
  const roles = await request<{ data: { id: string; name: string }[] }>(
    "/system/roles",
  );
  const warehouseRole = roles.data.find((r) => r.name === "仓库")!;
  const dashboardRole = await request<{ id: string }>("/system/roles", {
    name: `看板验证 ${stamp}`,
    permissions: ["dashboard:view"],
  });
  const password = randomBytes(18).toString("base64url");
  const restricted = await request<{ id: string }>("/system/users", {
    username: `limited_${stamp}`,
    name: "权限回归用户",
    password,
    roleIds: [warehouseRole.id],
    customerIds: [],
    warehouseIds: [warehouse.id],
    workshopIds: [workshop.id],
  });
  const restrictedToken = (
    await request<{ token: string }>(
      "/auth/login",
      { username: `limited_${stamp}`, password },
      undefined,
      "POST",
      "",
    )
  ).token;
  await request(
    `/documents/${shipment.id}`,
    undefined,
    403,
    "GET",
    restrictedToken,
  );
  const restrictedInventory = await request<{ data: Lot[] }>(
    `/inventory/product?pageSize=500`,
    undefined,
    undefined,
    "GET",
    restrictedToken,
  );
  assert.ok(
    restrictedInventory.data.every((l) => l.snapshot.unitPrice === undefined),
  );
  await request(
    `/system/users/${restricted.id}`,
    {
      username: `limited_${stamp}`,
      name: "权限回归用户",
      active: true,
      roleIds: [warehouseRole.id, dashboardRole.id],
      customerIds: [customer.id],
      warehouseIds: [warehouse.id],
      workshopIds: [workshop.id],
    },
    undefined,
    "PATCH",
  );
  const scopedToken = (
    await request<{ token: string }>(
      "/auth/login",
      { username: `limited_${stamp}`, password },
      undefined,
      "POST",
      "",
    )
  ).token;
  const scopedTubes = await request<Tubes>(
    `/tubes?customerId=${customer.id}`,
    undefined,
    undefined,
    "GET",
    scopedToken,
  );
  assert.equal(
    Number(
      scopedTubes.data.find((t) => t.document_id === shipment.id)?.balance,
    ),
    2,
  );
  assert.equal(
    scopedTubes.data.find((t) => t.document_id === shipment.id)?.deposit,
    undefined,
  );
  const scopedDashboard = await request<{
    inventory: { category: string; ending_quantity: string }[];
  }>("/dashboard", undefined, undefined, "GET", scopedToken);
  assert.equal(
    Number(
      scopedDashboard.inventory.find((i) => i.category === "product")
        ?.ending_quantity,
    ),
    restrictedInventory.data.reduce((sum, l) => sum + Number(l.quantity), 0),
  );
  await request("/finance", undefined, 403, "GET", scopedToken);
  await request(
    `/system/users/${restricted.id}`,
    {
      username: `limited_${stamp}`,
      name: "权限回归用户",
      active: false,
      roleIds: [warehouseRole.id],
      customerIds: [],
      warehouseIds: [warehouse.id],
      workshopIds: [workshop.id],
    },
    undefined,
    "PATCH",
  );
  await request("/auth/me", undefined, 401, "GET", scopedToken);
  pass("A11 未授权客户 API 拒绝、价格字段脱敏、财务拒绝、停用立即撤销会话");
  const content = Buffer.from(`海日 ERP 私有附件回归 ${stamp}`);
  const upload = await request<{ id: string; url: string }>(
    "/attachments/authorize",
    {
      documentId: shipment.id,
      filename: "回归磅单.txt",
      contentType: "text/plain",
      size: content.length,
    },
  );
  const put = await fetch(upload.url, {
    method: "PUT",
    headers: { "Content-Type": "text/plain" },
    body: content,
  });
  assert.ok(put.ok, `RustFS PUT ${put.status} ${await put.text()}`);
  await request(`/attachments/${upload.id}/complete`, {});
  const download = await request<{ url: string }>(
    `/attachments/${upload.id}/download`,
  );
  const got = await fetch(download.url);
  assert.ok(got.ok);
  assert.equal(await got.text(), content.toString());
  const unsigned = new URL(download.url);
  unsigned.search = "";
  assert.ok([401, 403].includes((await fetch(unsigned)).status));
  await request(
    `/attachments/${upload.id}/download`,
    undefined,
    401,
    "GET",
    "",
  );
  await request(
    `/attachments/${upload.id}/download`,
    undefined,
    401,
    "GET",
    restrictedToken,
  );
  await request(
    `/system/users/${restricted.id}`,
    {
      username: `limited_${stamp}`,
      name: "权限回归用户",
      active: true,
      roleIds: [warehouseRole.id],
      customerIds: [],
      warehouseIds: [warehouse.id],
      workshopIds: [workshop.id],
    },
    undefined,
    "PATCH",
  );
  const unscopedToken = (
    await request<{ token: string }>(
      "/auth/login",
      { username: `limited_${stamp}`, password },
      undefined,
      "POST",
      "",
    )
  ).token;
  await request(
    `/attachments/${upload.id}/download`,
    undefined,
    403,
    "GET",
    unscopedToken,
  );
  await request(
    `/system/users/${restricted.id}`,
    {
      username: `limited_${stamp}`,
      name: "权限回归用户",
      active: false,
      roleIds: [warehouseRole.id],
      customerIds: [],
      warehouseIds: [warehouse.id],
      workshopIds: [workshop.id],
    },
    undefined,
    "PATCH",
  );
  pass(
    "RustFS 私有桶真实签名上传/确认/下载内容一致，匿名对象与未登录 API 拒绝",
  );
  // Keep a reviewable fixture index, never credentials or signed URLs.
  mkdirSync("var", { recursive: true });
  writeFileSync(
    "var/regression-report.json",
    JSON.stringify(
      {
        time: new Date().toISOString(),
        api: base,
        checks,
        fixtures: {
          shipment: shipment.id,
          raw: r.id,
          productionA: pa.id,
          productionB: pb.id,
        },
        adminId: me.id,
      },
      null,
      2,
    ),
  );
  console.log(
    `${checks.length} 组业务回归全部通过，报告 var/regression-report.json`,
  );
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : "回归失败");
  process.exitCode = 1;
});
