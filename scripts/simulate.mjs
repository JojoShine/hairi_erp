// Explicit, repeatable training dataset. Always go through the business API.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

assert.equal(process.env.DEMO_SEED, "true", "请明确设置 DEMO_SEED=true");
const port = Number(process.env.API_PORT || 3188);
const marker = "仿真·纺丝业务2026";
let token;
async function api(path, body) {
  const response = await fetch(`http://127.0.0.1:${port}/api${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
    body: body && JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`${path} ${response.status}: ${result.message}`);
  return result;
}
function key(id) {
  const h = createHash("sha256").update(marker + ":" + id).digest("hex");
  return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
async function master(kind, name, data = {}) {
  const existing = (await api(`/dictionary?kind=${kind}&q=${encodeURIComponent(name)}`)).data
    .find(row => row.name === name && row.data.notes === marker);
  return existing?.id ?? (await api("/dictionary", { kind, name, data: { ...data, notes: marker } })).id;
}
async function lot(category, warehouseId, batch, origin) {
  const page = await api(`/inventory/${category}?warehouseId=${warehouseId}&q=${batch}`);
  const row = page.data.find(r => r.origin_id === origin.id);
  assert.ok(row, "入库后未找到对应批次 " + batch);
  return row.id;
}
async function generate() {
  const warehouses = await Promise.all(["切片原料库", "一号成品库", "二号成品库", "综合物资库"].map(name => master("warehouse", name)));
  const shops = await Promise.all(["熔纺甲班", "熔纺乙班", "差别化纤维车间"].map(name => master("workshop", name)));
  const suppliers = await Promise.all(["滨澜聚合材料", "青岚新材", "东泓化纤原料"].map(name => master("supplier", name)));
  const customers = await Promise.all(["云梭经编厂", "南汀织造", "锦棠家纺", "鹭洲针织", "澄湾面料", "晴川纺织"].map(name => master("customer", name)));
  const sales = await Promise.all(["许清", "林晓芸", "沈泽"].map(name => master("salesperson", name)));
  const logisticsId = await master("logistics", "澜桥物流");
  const specs = ["75D/36F", "100D/48F", "150D/96F", "200D/72F", "300D/96F"];
  const products = await Promise.all(specs.map(spec => master("product", "涤纶长丝 FDY " + spec, { spec, unit: "箱", grade: "优等品" })));
  const rawTypes = ["半消光", "大有光", "全消光"];
  const raws = await Promise.all(rawTypes.map(spec => master("raw", spec + "聚酯切片", { spec, unit: "kg", grade: "AA" })));
  const tubes = await Promise.all(["170 mm", "230 mm"].map(spec => master("tube", "加厚纸管 " + spec, { spec, unit: "个" })));
  const method = "银行转账";
  assert.ok((await api("/dictionary?kind=method")).data.some(m => m.active && m.name === method), "请先执行基础档案初始化");
  const operators = ["顾明", "陈晓宁", "陆远", "秦禾"];
  for (let i = 0; i < 20; i++) {
    const date = offset => new Date(Date.UTC(2026, 2, 3 + 14 * i + offset)).toISOString().slice(0, 10);
    const ref = "SIM" + date(0).replaceAll("-", "");
    const requestKey = name => key(ref + "-" + name);
    const doc = (kind, day, warehouseId, lines, extra = {}) => ({
      kind, warehouseId, lines, businessDate: date(day), actualTime: date(day) + "T09:30:00+08:00",
      requestKey: requestKey(kind), operator: operators[i % 4], notes: marker, ...extra,
    });
    const workshopId = shops[i % 3], warehouseId = warehouses[1 + i % 2];
    const rawBatch = ref + "-R", spec = rawTypes[i % 3];
    const net = 2400 + 100 * (i % 7);
    const incoming = await api("/documents", doc("raw_in", 0, warehouses[0], [{
      itemId: raws[i % 3], batch: rawBatch, spec, variety: "纤维级", grade: "AA", lotNumber: "PET-" + ref,
      gross: String(net + 12), tare: "12", weight: String(net), quantity: "0", unitPrice: String(6800 + (i % 6) * 85), priceUnit: "ton",
    }], { customerId: suppliers[i % 3], orderNumber: "CG-" + ref, logisticsId, unloader: "郑平" }));
    await api("/documents/" + incoming.id + "/post", {});
    const lotId = await lot("raw", warehouses[0], rawBatch, incoming);
    const issue = await api("/documents/raw-out/save", doc("raw_out", 1, warehouses[0],
      [{ lotId, weight: String(net - 200) }],
      { workshopId, recipient: operators[(i + 1) % 4], department: "生产部", purpose: "长丝纺丝" }));
    if (i % 3 === 0) await api("/documents/raw-return/save", doc("raw_return", 2, warehouses[0],
      [{ lotId, weight: "50", sourceLine: 0 }], { workshopId, sourceId: issue.id }));
    const lines = [], issuedTubes = [];
    const combo = i % 3 === 1;
    const customerId = customers[(i * 5 + Math.floor(i / 5)) % 6];
    for (let j = 0; j < (combo ? 2 : 1); j++) {
      const n = (i + j) % products.length;
      const quantity = Math.floor((net - 300) / (combo ? 50 : 25));
      const batch = ref + "-F" + (j + 1);
      const product = { itemId: products[n], spec: specs[n], grade: "优等品", quantity: String(quantity), weight: String(quantity * 25), batch };
      const production = await api("/documents/warehouse/save", doc("production", 3, warehouseId, [product],
        { workshopId, requestKey: requestKey(batch), materials: [{ issueId: issue.id, lineIndex: 0, weight: product.weight }] }));
      await api("/dictionary/plans", { businessDate: date(3), workshopId, itemId: products[n], weight: combo ? 1200 : 2400 });
      const shipped = Math.floor(quantity * (64 + i % 6 * 6) / 100);
      lines.push({ lotId: await lot("product", warehouseId, batch, production), quantity: String(shipped),
        weight: String(shipped * 25), priceUnit: "piece", unitPrice: String(217 + n * 6 + i % 4) });
      issuedTubes.push({ specId: tubes[j], quantity: shipped * 2, unitPrice: j ? "8" : "6" });
    }
    const waived = i % 5 === 2;
    const shipment = await api("/documents/warehouse/save", doc("shipment", 4, warehouseId, lines,
      { customerId, salespersonId: sales[i % 3], tubes: issuedTubes, tubeDepositWaived: waived }));
    if (i < 18 && shipment.payload.fulfillment?.state === "pending") {
      await api(`/documents/${shipment.id}/warehouse/ship`, { logisticsId, waybill: "LQ-" + ref, expectedRevision: shipment.payload.warehouseRevision });
    }
    if (i % 6 === 3) await api("/documents/warehouse/save", doc("return_in", 6, warehouseId,
      [{ itemId: products[i % 5], batch: ref + "-TH", spec: specs[i % 5], quantity: "2", weight: "50" }],
      { customerId, returnShipmentId: shipment.id }));
    const total = lines.reduce((sum, line) => sum + Number(line.quantity) * Number(line.unitPrice), 0);
    const payments = [[total], [Math.floor(total * 0.6)], [], [5000, total - 5000]][i % 4];
    for (const [j, amount] of payments.entries()) {
      await api(`/finance/shipments/${shipment.id}/receipts`, { businessDate: date(6 + j * 3), method,
        amount: String(amount), reason: marker, requestKey: requestKey("receipt" + j) });
    }
    const detail = await api(`/tubes/shipments/${shipment.id}`);
    for (const tube of detail.issues) {
      const quantity = i % 4 === 2 ? 0 : Math.floor(tube.quantity * (i % 4 === 0 ? 1 : 0.5));
      if (quantity) await api("/tubes/returns", { issueId: tube.id, quantity, businessDate: date(7), requestKey: requestKey(tube.id) });
    }
    if (!waived && i % 4 === 1) await api(`/tubes/shipments/${shipment.id}/receipts`, {
      issueId: detail.issues[0].id, amount: "120", method, businessDate: date(8), reason: marker, requestKey: requestKey("deposit") });
  }
  for (const [index, name] of ["A4 复印纸", "热敏标签纸", "仓库记号笔", "封箱胶带"].entries()) {
    const itemId = await master("office", name, { unit: ["包", "卷", "支", "卷"][index] });
    const office = (action, quantity, day, extra = {}) => api("/office/movements", {
      itemId, warehouseId: warehouses[3], action, quantity, businessDate: "2026-11-" + day, notes: marker,
      requestKey: key(name + action), ...extra,
    });
    await office("restock", 40 + index * 10, 10);
    const issued = await office("issue", 12 + index, 14, { recipient: operators[index], department: "仓储部", purpose: "日常领用" });
    if (index % 2 === 0) await office("return", 2, 18, { issueId: issued.id });
  }
  console.log("仿真业务已登记，20 批原料、27 批成品、20 笔发货、4 种办公物料。");
}
try {
  ({ token } = await api("/auth/login", { username: "admin", password: process.env.SEED_ADMIN_PASSWORD, lunarYear: 2026 }));
  await generate();
} finally {
  if (token) await api("/auth/logout", {});
}
