import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parse } from "dotenv";
import type { Document, DocumentInput, Lot } from "../apps/api/src/schema";
import type { Charge, FinancePaymentRecord } from "../apps/web/src/Finance";

const env = parse(readFileSync(".env.test"));
assert.equal(env.COMPOSE_PROJECT_NAME, "hairi_erp_test");
assert.equal(env.API_PORT, "3198");
assert.notEqual(env.DATABASE_URL, parse(readFileSync(".env")).DATABASE_URL);
const base = "http://127.0.0.1:3198/api";
const stamp = `FINUI-${Date.now().toString(36)}`;
const storage = new Map<string, string>();
const browserStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
Object.defineProperty(globalThis, "sessionStorage", { value: browserStorage, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: browserStorage, configurable: true });
Object.defineProperty(globalThis, "window", { value: { location: new URL("http://127.0.0.1:5178/finance"), history: { pushState() {}, replaceState() {} } }, configurable: true });

interface Values { amount: string; businessDate: string; method?: string; reason?: string; paymentId?: string }
function registrationProps(value: unknown): value is { onFinish: (values: Values) => Promise<void> } {
  return typeof value === "object" && value !== null && "onFinish" in value && typeof value.onFinish === "function";
}
async function main() {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { App, Form } = await import("antd");
  const originalUseApp = App.useApp;
  let errorToasts = 0;
  App.useApp = () => {
    const context = originalUseApp();
    const message: typeof context.message = { ...context.message, error: (...args) => { errorToasts++; return context.message.error(...args); } };
    return { ...context, message };
  };
  const require = createRequire(`${process.cwd()}/package.json`);
  const runtime: typeof import("react/jsx-runtime") = require("react/jsx-runtime");
  const originalJsx = runtime.jsx, originalJsxs = runtime.jsxs;
  let onFinish: ((values: Values) => Promise<void>) | undefined;
  let fields: Record<string, { required: boolean }> = {};
  const inspectField = (type: unknown, props: unknown) => {
    if (type !== Form.Item || typeof props !== "object" || props === null || !("name" in props) || typeof props.name !== "string") return;
    const rules: unknown[] = "rules" in props && Array.isArray(props.rules) ? props.rules : [];
    fields[props.name] = { required: rules.some((rule) => typeof rule === "object" && rule !== null && "required" in rule && rule.required === true) };
  };
  runtime.jsx = (type, props, key) => {
    inspectField(type, props);
    if (type === Form && registrationProps(props)) onFinish = props.onFinish;
    return originalJsx(type, props, key);
  };
  runtime.jsxs = (type, props, key) => {
    inspectField(type, props);
    if (type === Form && registrationProps(props)) onFinish = props.onFinish;
    return originalJsxs(type, props, key);
  };
  const { FinancePaymentPopover, receiptRegistrationError } = await import("../apps/web/src/Finance");
  const { useStore } = await import("../apps/web/src/api");
  const fetchOriginal = globalThis.fetch;
  const requests: { path: string; body: Record<string, unknown>; status: number; response: unknown }[] = [];
  globalThis.fetch = async (input, init) => {
    const relative = typeof input === "string" && input.startsWith("/api/");
    const response = await fetchOriginal(relative ? base + input.slice(4) : input, init);
    if (relative && init?.method === "POST") {
      const body: Record<string, unknown> = JSON.parse(String(init.body));
      requests.push({ path: input, body, status: response.status, response: await response.clone().json() });
    }
    return response;
  };
  let token = "";
  const request = async <T>(path: string, body?: unknown, expected = body === undefined ? 200 : 201, method = body === undefined ? "GET" : "POST"): Promise<T> => {
    const res = await fetchOriginal(base + path, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json: unknown = await res.json();
    assert.equal(res.status, expected, `${path}: ${JSON.stringify(json)}`);
    return json as T;
  };
  try {
    token = (await request<{ token: string }>("/auth/login", { username: "admin", password: env.SEED_ADMIN_PASSWORD })).token;
    const user = await request<NonNullable<ReturnType<typeof useStore.getState>["user"]>>("/auth/me");
    useStore.setState({ token, user }); useStore.getInitialState().user = user;
    const master = (kind: string) => request<{ id: string }>("/dictionary", { kind, code: `${stamp}-${kind}`, name: `${stamp}-${kind}` });
    const [customer, warehouse, product, , supplier, raw] = await Promise.all([master("customer"), master("warehouse"), master("product"), master("method"), master("supplier"), master("raw")]);
    const input = (kind: DocumentInput["kind"], lines: DocumentInput["lines"], extra: Partial<DocumentInput> = {}): DocumentInput => ({
      kind, businessDate: "2026-12-11", actualTime: "2026-12-11T09:00:00+08:00", warehouseId: warehouse!.id, operator: "真实回款组件隔离验收", requestKey: randomUUID(), priceFlag: "unconfirmed", lines, tubes: [], materials: [], ...extra,
    });
    const opening = await request<Document>("/documents/warehouse/save", input("opening", [{ itemId: product!.id, batch: stamp, spec: "验收规格", quantity: "20", weight: "200", priceUnit: "kg" }]));
    const lot = (await request<{ data: Lot[] }>(`/inventory/product?warehouseId=${warehouse!.id}&pageSize=500`)).data.find((r) => r.origin_id === opening.id)!;
    const sale = await request<Document>("/documents/warehouse/save", input("shipment", [{ lotId: lot.id, quantity: "10", weight: "100", unitPrice: "30", priceUnit: "piece" }], { customerId: customer!.id }));
    const detail = () => request<{ current: Charge; receipts: { amount: string }[] }>(`/finance/shipments/${sale.id}/receipts`);
    const captureActualForm = (current: FinancePaymentRecord, direction: "receipt" | "payment" = "receipt") => {
      onFinish = undefined;
      fields = {};
      renderToStaticMarkup(React.createElement(App, null, React.createElement(FinancePaymentPopover, { record: current, direction, payments: [], onSaved: () => {} })));
      assert.ok(onFinish, "capture the actual FinancePaymentPopover Form.onFinish");
      assert.equal("paymentId" in fields, direction === "payment");
      assert.equal(fields.reason?.required, direction === "payment");
      return onFinish;
    };
    const values: Values = { amount: "100.00", businessDate: "2026-12-11", method: `${stamp}-method`, reason: "123" };
    assert.equal((await detail()).current.confirmed, false);
    const firstSubmit = captureActualForm((await detail()).current);
    await firstSubmit({ ...values, reason: undefined });
    assert.equal(requests.at(-1)?.status, 201);
    assert.equal(requests.at(-1)?.path, `/api/finance/shipments/${sale.id}/receipts`);
    assert.equal("version" in requests.at(-1)!.body, false); assert.equal("target" in requests.at(-1)!.body, false);
    assert.equal("paymentId" in requests.at(-1)!.body, false); assert.equal(requests.at(-1)!.body.reason, "");
    assert.equal((await detail()).current.allocated, "100.00");
    const originalRequest = requests[0]!;
    await captureActualForm((await detail()).current)({ ...values, amount: "20.00", reason: "   " });
    assert.equal(requests.at(-1)?.status, 201);
    assert.equal((await detail()).current.allocated, "120.00");
    const replay = await request<{ allocated: string }>(originalRequest.path.slice(4), originalRequest.body);
    assert.equal(replay.allocated, "100.00");
    assert.equal((await detail()).current.allocated, "120.00"); assert.equal((await detail()).receipts.length, 2);
    assert.equal((await detail()).current.confirmed, false);
    await firstSubmit({ ...values, amount: "99.00" });
    assert.equal(requests.at(-1)?.status, 400);
    assert.equal(errorToasts, 0, "registration errors stay inline rather than also opening a toast");
    assert.equal((await detail()).current.allocated, "120.00");
    const recovery = receiptRegistrationError(new Error("version: Invalid input: expected string, received undefined"));
    assert.match(recovery, /刷新页面/); assert.doesNotMatch(recovery, /expected string/);
    assert.equal(receiptRegistrationError("version: Invalid input: expected string, received undefined"), recovery);
    assert.equal(receiptRegistrationError(""), "");
    const oldCorrection = await request<{ message: string }>(`/finance/shipments/${sale.id}/receipt`, { target: "120", businessDate: "2026-12-11", reason: "缺少更正版本", requestKey: randomUUID() }, 400);
    assert.match(oldCorrection.message, /版本.*刷新/);
    const { snapshots: _s, total: _t, deposit: _d, warehouseRevision: _r, fulfillment: _f, ...editable } = sale.payload;
    await request(`/documents/${sale.id}/warehouse/save`, { ...editable, lines: [{ ...sale.payload.lines[0]!, quantity: "11", weight: "110" }], expectedRevision: sale.payload.warehouseRevision ?? 0 }, 400, "PATCH");

    const purchase = await request<Document>("/documents", input("raw_in", [{ itemId: raw!.id, batch: `${stamp}-raw`, spec: "采购规格", quantity: "0", gross: "10", tare: "0", weight: "10", unitPrice: "50", priceUnit: "kg" }], { customerId: supplier!.id }));
    await request(`/documents/${purchase.id}/post`, {});
    type PayableData = { payables: (FinancePaymentRecord & { confirmed: boolean })[]; summary: Record<string, string>; payments: { id: string; unallocated: string }[] };
    const payableData = () => request<PayableData>(`/finance/shipments?customerId=${supplier!.id}`);
    const payable = async () => { const record = (await payableData()).payables.find((r) => r.document_id === purchase.id); assert.ok(record); return record; };
    assert.equal((await payable()).confirmed, false); assert.equal((await payableData()).summary.payable, "500.00");
    const firstPaymentSubmit = captureActualForm(await payable(), "payment");
    await firstPaymentSubmit({ ...values, amount: "80.00", reason: "采购首笔付款" });
    assert.equal(requests.at(-1)?.status, 201); assert.equal(requests.at(-1)?.path, `/api/finance/charges/${(await payable()).id}/payments`);
    const purchaseRequest = requests.at(-1)!;
    await captureActualForm(await payable(), "payment")({ ...values, amount: "20.00", reason: "采购第二笔付款" });
    assert.equal(requests.at(-1)?.status, 201);
    const purchaseReplay = await request<{ allocated: string }>(purchaseRequest.path.slice(4), purchaseRequest.body);
    assert.equal(purchaseReplay.allocated, "80.00"); assert.equal((await payable()).allocated, "100.00"); assert.equal((await payable()).outstanding, "400.00");
    assert.equal((await payable()).confirmed, false);
    const concurrentPayments = await Promise.all(["5", "6"].map((amount) => request(`/finance/charges/${(purchaseRequest.path.split("/")[4])}/payments`, { ...values, amount, requestKey: randomUUID() })));
    assert.equal(concurrentPayments.length, 2); assert.equal((await payable()).allocated, "111.00");
    const oldUnusedPayment = await request<{ id: string }>("/finance/payments", { partyId: supplier!.id, direction: "payment", amount: "50", businessDate: values.businessDate, method: values.method, reference: "既有未分配付款兼容", requestKey: randomUUID() });
    const paymentCount = (await payableData()).payments.length;
    await captureActualForm(await payable(), "payment")({ ...values, amount: "35.00", reason: "使用既有付款", paymentId: oldUnusedPayment.id, method: undefined });
    assert.equal(requests.at(-1)?.status, 201);
    assert.equal((await payableData()).payments.length, paymentCount); assert.equal((await payable()).allocated, "146.00");
    assert.equal((await payableData()).summary.paid, "146.00"); assert.equal((await payableData()).summary.outstandingPayable, "354.00");
    const payablePath = `/finance/charges/${(await payable()).id}/payments`;
    for (const amount of ["0", "-1", "1.001", "355"]) await request(payablePath, { ...values, amount, requestKey: randomUUID() }, 400);
    const receiptPaymentId = ((await request<{ payments: { id: string }[] }>(`/finance?customerId=${customer!.id}`)).payments[0]!).id;
    await request(payablePath, { ...values, amount: "1", paymentId: receiptPaymentId, requestKey: randomUUID() }, 400);
    const stock = (await request<{ data: Lot[] }>(`/inventory/product?warehouseId=${warehouse!.id}&pageSize=500`)).data.find((r) => r.id === lot.id)!;
    assert.equal(Number(stock.quantity), 10); assert.equal(Number(stock.weight), 100);
    const audit = await request<{ data: { action: string; entity_id: string }[] }>("/system/audit?pageSize=500");
    assert.equal(audit.data.filter((r) => [sale.id, purchase.id, (purchaseRequest.path.split("/")[4])!].includes(r.entity_id) && /finance\..*confirm/.test(r.action)).length, 0);
    assert.equal(errorToasts, 0);
    writeFileSync("var/acceptance/finance-row-payments-ui-regression.json", JSON.stringify({ at: new Date().toISOString(), isolated: true, stamp, actualComponent: "FinancePaymentPopover Form.onFinish", requests, current: (await detail()).current, receipts: (await detail()).receipts, replay, recovery, oldCorrection, errorToasts,
      purchase: { record: await payable(), summary: (await payableData()).summary, purchaseReplay, concurrentPayments }, confirmationEvents: 0 }, null, 2));
    console.log("真实 Popover.onFinish：未确认出库100+20=120、未确认采购逐笔付款146、无确认事件及原库存保护通过");
  } finally {
    runtime.jsx = originalJsx; runtime.jsxs = originalJsxs; App.useApp = originalUseApp; globalThis.fetch = fetchOriginal;
  }
}
// Invoking captured SSR callbacks can leave React/AntD schedulers alive without a DOM to unmount.
main().catch((error: unknown) => { console.error(error); process.exitCode = 1; })
  .finally(() => process.exit(process.exitCode ? Number(process.exitCode) : 0));
