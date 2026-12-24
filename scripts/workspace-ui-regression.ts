import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import type { Document, Master, TubeShipmentDetail } from "../apps/api/src/schema";
import type { ReactNode } from "react";
import type { TableProps } from "antd";
import type { TraceData } from "../apps/web/src/Stock";
import type { RawReturnLine } from "../apps/web/src/RawReturnLines";
import {
  mergeColumns,
  moveColumn,
  preferenceKey,
  readPreference,
  writePreference,
} from "../apps/web/src/preferences";
import {
  allowedTab,
  closeTab,
  pageTitle,
  restoreTabs,
  visitTab,
} from "../apps/web/src/workspaceTabs";
import { pagePath, resolvePage } from "../apps/web/src/navigation";

const values = new Map<string, string>();
const storage: Storage = {
  get length() {
    return values.size;
  },
  clear: () => values.clear(),
  getItem: (key) => values.get(key) ?? null,
  key: (index) => [...values.keys()][index] ?? null,
  removeItem: (key) => {
    values.delete(key);
  },
  setItem: (key, value) => {
    values.set(key, value);
  },
};
Object.defineProperty(globalThis, "localStorage", {
  value: storage,
  configurable: true,
});
Object.defineProperty(globalThis, "sessionStorage", {
  value: storage,
  configurable: true,
});
let url = new URL("http://local.invalid/stock?warehouse=w1#balance");
const history: string[] = [];
Object.defineProperty(globalThis, "window", {
  value: {
    get location() {
      return url;
    },
    history: {
      pushState: (_: unknown, __: string, href: string) => {
        history.push(href);
        url = new URL(href, url);
      },
      replaceState: (_: unknown, __: string, href: string) => {
        url = new URL(href, url);
      },
    },
  },
  configurable: true,
});

const ids = ["name", "quantity", "price"];
for (const old of [
  null,
  [],
  {},
  { version: 0, order: ids, hidden: [] },
  { version: 1, order: [1], hidden: [] },
])
  assert.deepEqual(mergeColumns(ids, old), {
    version: 1,
    order: ids,
    hidden: [],
  });
const changed = mergeColumns(ids, {
  version: 1,
  order: ["price", "name", "name", "removed"],
  hidden: ["quantity", "removed"],
});
assert.deepEqual(changed, {
  version: 1,
  order: ["price", "name", "quantity"],
  hidden: ["quantity"],
});
assert.deepEqual(moveColumn(changed, "name", -1).order, [
  "name",
  "price",
  "quantity",
]);
assert.deepEqual(moveColumn(changed, "price", -1), changed);
assert.deepEqual(moveColumn(changed, "quantity", 1), changed);
assert.deepEqual(mergeColumns(["name", "quantity"], changed), {
  version: 1,
  order: ["name", "quantity"],
  hidden: ["quantity"],
});
assert.deepEqual(
  mergeColumns(["name", "new"], {
    version: 1,
    order: ["name"],
    hidden: ["name"],
  }).hidden,
  ["name"],
);
assert.equal(
  mergeColumns(ids, { version: 1, order: ids, hidden: ids }).hidden.length,
  2,
);
assert.deepEqual(mergeColumns(ids, null).order, ids);
const accountA = preferenceKey("accountA", "columns", "inventory:raw"),
  accountB = preferenceKey("accountB", "columns", "inventory:raw");
writePreference(accountA, changed);
assert.deepEqual(readPreference(accountA), changed);
assert.equal(readPreference(accountB), null);
assert.equal(
  readPreference(preferenceKey("accountA", "columns", "inventory:product")),
  null,
);
storage.setItem(accountA, "{bad json");
assert.equal(readPreference(accountA), null);
Object.defineProperty(globalThis, "localStorage", {
  get() {
    throw Error("blocked");
  },
  configurable: true,
});
assert.equal(readPreference(accountA), null);
assert.doesNotThrow(() => writePreference(accountA, changed));
Object.defineProperty(globalThis, "localStorage", {
  value: storage,
  configurable: true,
});

const permissions = [
  "warehouse:view",
  "raw:view",
  "dashboard:view",
  "system:view",
];
const stock = allowedTab("/stock?q=abc#balance", permissions)!,
  raw = allowedTab("/raw-in?status=draft", permissions)!;
assert.equal(allowedTab("/finance", permissions), null);
for (const [page, name] of [["logistics", "物流明细"], ["sales", "销售管理"]] as const) {
  assert.equal(pageTitle(page), name);
  assert.equal(allowedTab("/" + page, ["dictionary:view", "warehouse:view"])?.page, page);
  assert.equal(allowedTab("/" + page, ["finance:view", "warehouse:view"])?.page, page);
  assert.equal(allowedTab("/" + page, ["finance:view"]), null);
  assert.equal(allowedTab("/" + page, ["dictionary:view"]), null);
  assert.equal(allowedTab("/" + page, ["warehouse:view"]), null);
}
assert.equal(pageTitle("logistics-payments"), "付款管理");
assert.equal(allowedTab("/logistics-payments", ["warehouse:view", "finance:view", "price:view"])?.page, "logistics-payments");
assert.equal(allowedTab("/logistics-payments", ["warehouse:view", "finance:view"]), null);
assert.equal(allowedTab("/logistics-payments", ["warehouse:view", "dictionary:view", "price:view"]), null);
assert.equal(pageTitle("dictionary/warehouse"), "仓库");
assert.equal(allowedTab("/dictionary/warehouse", ["dictionary:view"])?.page, "dictionary/warehouse");
assert.equal(allowedTab("/dictionary/warehouse", ["warehouse:view"]), null);
for (const href of [
  "//evil.test/stock",
  "https://evil.test/stock",
  "/\\evil.test",
  "/system",
  "/login",
  "/no-page",
  "/stock/../login",
  "/stock\n",
  5,
])
  assert.equal(allowedTab(href, permissions), null);
assert.deepEqual(restoreTabs({ version: 0, tabs: [stock] }, permissions), []);
assert.deepEqual(
  restoreTabs(
    {
      version: 1,
      tabs: [stock, stock, { href: "/finance" }, raw, { href: "//evil.test" }],
    },
    permissions,
  ),
  [stock, raw],
);
assert.deepEqual(
  restoreTabs({ version: 1, tabs: [stock, raw] }, ["raw:view"]),
  [raw],
);
const updated = visitTab(
  [stock, raw],
  allowedTab("/stock?q=changed", permissions)!,
);
assert.equal(updated.length, 2);
assert.equal(updated[0]?.href, "/stock?q=changed");
assert.deepEqual(closeTab([stock, raw], "raw-in", "stock", "/"), {
  tabs: [stock],
  href: null,
});
assert.deepEqual(closeTab([stock, raw], "stock", "stock", "/"), {
  tabs: [raw],
  href: raw.href,
});
assert.deepEqual(closeTab([stock, raw], "raw-in", "raw-in", "/"), {
  tabs: [stock],
  href: stock.href,
});
assert.deepEqual(closeTab([stock], "stock", "stock", "/"), {
  tabs: [],
  href: "/",
});
assert.equal(
  closeTab(
    [raw],
    "raw-in",
    "raw-in",
    pagePath(resolvePage("dashboard", ["raw:view"])!),
  ).href,
  "/raw-stock",
);
assert.equal(resolvePage("system", permissions), "system/users");

async function checkStoreAndRendering() {
  const { useStore, appHref } = await import("../apps/web/src/api");
  assert.equal(appHref(), "/stock?warehouse=w1#balance");
  const user = {
    id: "accountA",
    username: "a",
    name: "A",
    permissions,
    role_ids: [],
    customer_ids: null,
    warehouse_ids: null,
    workshop_ids: null,
  };
  useStore.getState().setSession("test-a", user);
  const key = preferenceKey(user.id, "tabs", "workspace");
  writePreference(key, { version: 1, tabs: [stock, raw] });
  useStore.getState().setPage("raw-in");
  assert.equal(url.pathname + url.search, raw.href);
  useStore.getState().setPage("stock");
  assert.equal(url.pathname + url.search + url.hash, stock.href);
  const count = history.length;
  useStore.getState().setPage("stock");
  assert.equal(history.length, count);
  useStore.getState().navigate("/stock?back=1");
  assert.equal(useStore.getState().href, "/stock?back=1");
  useStore.getState().navigate("/stock?forward=2", true);
  assert.equal(useStore.getState().href, "/stock?forward=2");
  assert.equal(history.length, count + 1);
  useStore.getState().navigate("//evil.test/stock");
  assert.equal(useStore.getState().href, "/stock?forward=2");
  useStore.getState().setSession(null, null);
  useStore.getState().setSession("test-b", { ...user, id: "accountB" });
  assert.equal(useStore.getState().href, "/");
  useStore.getState().setPage("raw-in");
  assert.equal(url.search, "");

  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { PageTabs } = await import("../apps/web/src/PageTabs");
  const tabsUser = { ...user, id: "clear-tabs-account" };
  const tabsKey = preferenceKey(tabsUser.id, "tabs", "workspace");
  const dashboardTab = allowedTab("/", permissions)!;
  writePreference(tabsKey, { version: 1, tabs: [dashboardTab, stock, raw] });
  const originalTabsSsrHref = useStore.getInitialState().href;
  useStore.getInitialState().href = stock.href;
  let clearTabs: (() => void) | undefined;
  function WorkspaceTabBar() {
    const bar = PageTabs({ page: stock.page, user: tabsUser });
    const button = bar.props.tabBarExtraContent.right;
    assert.ok(React.isValidElement<{ onClick: () => void; disabled: boolean }>(button));
    assert.equal(button.props.disabled, false);
    clearTabs = button.props.onClick;
    return bar;
  }
  assert.match(renderToStaticMarkup(React.createElement(WorkspaceTabBar)), /清理页签/);
  assert.ok(clearTabs);
  const beforeClearHref = useStore.getState().href;
  clearTabs();
  assert.deepEqual(readPreference(tabsKey), { version: 1, tabs: [dashboardTab, stock] });
  assert.equal(useStore.getState().href, beforeClearHref);
  useStore.getInitialState().href = originalTabsSsrHref;
  values.delete(tabsKey);
  const { Dashboard } = await import("../apps/web/src/Dashboard");
  const dashboardHtml = renderToStaticMarkup(React.createElement(Dashboard));
  assert.doesNotMatch(dashboardHtml, /货物总计/);
  const { Dictionary, useQuickCreate } = await import("../apps/web/src/Dictionary");
  function QuickMenu({ kind }: { kind: "raw" | "tube" }) {
    return useQuickCreate().popup(kind, () => {})?.(React.createElement("span", null, "已有选项")) ?? null;
  }
  const { Modal: DictionaryModal } = await import("antd");
  function DictionaryFormBody({ kind, createTitle }: Parameters<typeof Dictionary>[0] & { createTitle: string }) {
    const dialog = React.Children.toArray(Dictionary({ kind }).props.children)
      .find((child) => React.isValidElement(child) && child.type === DictionaryModal);
    assert.ok(React.isValidElement<{ title: string; children: ReactNode }>(dialog));
    assert.equal(dialog.props.title, createTitle);
    return dialog.props.children;
  }
  const beforeDictionaryUser = useStore.getState().user;
  useStore.setState({ user: { ...user, permissions: ["dictionary:view", "dictionary:create"] } });
  assert.match(renderToStaticMarkup(React.createElement(QuickMenu, { kind: "raw" })), /已有选项[\s\S]*新增原料/);
  assert.match(renderToStaticMarkup(React.createElement(QuickMenu, { kind: "tube" })), /已有选项[\s\S]*新增筒管规格/);
  for (const [kind, name, createTitle, fields] of [
    ["customer", "客户名称", "新增客户", ["联系人", "联系电话", "客户地址"]],
    ["supplier", "供应单位名称", "新增供应单位", ["联系人", "联系电话", "供应单位地址"]],
    ["receiver", "收货单位名称", "新增收货单位", ["联系人", "联系电话", "收货地址"]],
    ["logistics", "物流公司名称", "新增物流公司", ["联系人", "联系电话", "物流公司地址"]],
    ["workshop", "车间名称", "新增车间", ["车间负责人", "负责人电话"]],
    ["salesperson", "销售员姓名", "新增销售员", ["联系方式"]],
    ["warehouse", "仓库名称", "新增仓库", ["仓库地址", "仓库负责人", "联系电话"]],
    ["raw", "原料名称", "新增原料", ["规格型号", "品种", "等级"]],
    ["product", "货品名称", "新增货品", ["规格型号", "品种", "等级"]],
    ["tube", "筒管名称", "新增筒管规格", ["规格型号"]],
    ["method", "结算方式名称", "新增结算方式", []],
  ] as const) {
    const list = renderToStaticMarkup(React.createElement(Dictionary, { kind }));
    const spec = fields.some(field => field === "规格型号");
    assert.ok(list.includes(`placeholder="搜索${name}${spec ? "或规格型号" : ""}"`));
    assert.ok(list.includes(`>${createTitle}<`));
    assert.doesNotMatch(list, /新增档案|编码|规格 \/ 联系人/);
    assert.doesNotMatch(list, /本年度产能/);
    const form = renderToStaticMarkup(React.createElement(DictionaryFormBody, { kind, createTitle }));
    assert.deepEqual([...form.matchAll(/placeholder="请输入([^"]+)"/g)].map((match) => match[1]),
      [name, ...fields, "备注"]);
    assert.doesNotMatch(form, /编码/);
  }
  useStore.setState({ user: { ...user, permissions: ["dictionary:view", "warehouse:view", "price:view"] } });
  for (const kind of ["raw", "tube"] as const)
    assert.equal(renderToStaticMarkup(React.createElement(QuickMenu, { kind })), "");
  const carriers = renderToStaticMarkup(React.createElement(Dictionary, { kind: "logistics" }));
  assert.doesNotMatch(carriers, /物流明细|物流费用合计/);
  const agents = renderToStaticMarkup(React.createElement(Dictionary, { kind: "salesperson" }));
  assert.doesNotMatch(agents, /销售明细|销售净额合计/);
  const { LogisticsPayments, ShipmentReport } = await import("../apps/web/src/ShipmentReport");
  const report = (kind: "logistics" | "salesperson") => renderToStaticMarkup(React.createElement(ShipmentReport, { kind }));
  assert.match(report("logistics"), /物流明细[\s\S]*全部物流单位[\s\S]*物流费用合计[\s\S]*现结费用[\s\S]*到付费用[\s\S]*发货货品/);
  assert.match(report("salesperson"), /销售管理[\s\S]*全部销售员[\s\S]*销售净重[\s\S]*销售金额[\s\S]*退货冲减[\s\S]*销售净额/);
  assert.doesNotMatch(report("logistics"), /单位汇总|ant-segmented/);
  assert.doesNotMatch(report("logistics"), /已付款|待付款|登记付款|付款记录/);
  assert.doesNotMatch(report("salesperson"), /累计已回款|待回款/);
  assert.doesNotMatch(report("logistics") + report("salesperson"), /导出物流明细|导出销售明细/);
  useStore.setState({ user: { ...user, permissions: ["finance:view", "warehouse:view", "warehouse:export"] } });
  assert.match(report("logistics"), /导出物流明细/);
  assert.match(report("salesperson"), /导出销售明细/);
  useStore.setState({ user: { ...user, permissions: ["dictionary:view", "dictionary:edit", "warehouse:view"] } });
  const workshops = renderToStaticMarkup(React.createElement(Dictionary, { kind: "workshop" }));
  assert.doesNotMatch(workshops, /本年度产能|维护日计划|入库记录|销售明细|物流明细/);
  useStore.setState({ user: { ...user, permissions: ["dictionary:view", "warehouse:view", "price:view", "finance:view"] } });
  assert.match(report("salesperson"), /累计已回款[\s\S]*待回款/);
  assert.doesNotMatch(report("logistics"), /累计已付款|待付款|登记付款|付款记录/);
  const freightPaymentsHtml = renderToStaticMarkup(React.createElement(LogisticsPayments));
  assert.match(freightPaymentsHtml, /付款管理[\s\S]*全部物流公司[\s\S]*总计物流费用[\s\S]*累计已支付物流费用[\s\S]*待支付物流费用/);
  assert.match(freightPaymentsHtml, /公司名称[\s\S]*已发件数[\s\S]*已发净重 kg[\s\S]*总计物流费用[\s\S]*累计已支付物流费用[\s\S]*待支付物流费用/);
  useStore.setState({ user: { ...user, permissions: ["dictionary:view", "warehouse:view"] } });
  assert.doesNotMatch(report("logistics"), /物流费用|现结费用|到付费用/);
  assert.doesNotMatch(report("salesperson"), /销售金额|退货冲减|累计已回款|待回款/);
  useStore.setState({ user: beforeDictionaryUser });
  const { ConfigurableTable } =
    await import("../apps/web/src/ConfigurableTable");
  const { Finance, FinancePaymentPopover, FinanceReceiptModal, ReceiptCell, ReceiptSummary, ReceiptRegistrationPreview, receiptRegistrationTotal, financeShipmentColumns } = await import("../apps/web/src/Finance");
  const { PrecisionInputNumber } = await import("../apps/web/src/PrecisionInputNumber");
  const beforeFinanceUser = useStore.getState().user;
  const beforeFinanceInitialUser = useStore.getInitialState().user;
  const financeUser = { ...user, permissions: ["finance:view", "finance:create", "finance:post", "finance:reverse", "price:view", "price:edit", "warehouse:view"] };
  useStore.setState({ user: financeUser }); useStore.getInitialState().user = financeUser;
  const sale = { id: "internal-sale-uuid", document_id: "internal-sale-uuid", party_id: "internal-customer-uuid", business_date: "2026-12-11", party_name: "财务客户", item_name: "货品甲 / 批次甲；货品乙 / 批次乙",
    sales_amount: "120.00", returned: "-20.00", amount: "100.00", allocated: "120.00", outstanding: "-20.00", confirmed: true, version: "0123456789abcdef0123456789abcdef",
    latest_receipt_id: "internal-payment-uuid", latest_receipt_amount: "40.00" };
  const financeColumns = () => financeShipmentColumns({ onView: () => {}, onReceipt: () => {}, onSaved: () => {}, payments: [] });
  const renderFinanceTable = () => renderToStaticMarkup(React.createElement(AppForFinance, null,
    React.createElement(ConfigurableTable<typeof sale>, { listKey: "finance:charges", rowKey: "id", dataSource: [sale], columns: financeColumns() })));
  const { App: AppForFinance } = await import("antd");
  const financeHtml = renderFinanceTable();
  for (const text of ["财务客户", "批次甲", "批次乙", "累计已回款", "待回款", "全单", "登记回款", "查看"]) assert.ok(financeHtml.includes(text), `Finance SSR missing ${text}`);
  assert.doesNotMatch(financeHtml, /来源单号|收付款 ID|已核销|财务确认|待确认/);
  assert.equal(financeColumns().some((c) => c.key === "status"), false);
  assert.match(financeHtml, /aria-label="回款记录与本次回款"/);
  assert.equal(financeColumns().some((c) => c.key === "latest_receipt_amount"), false);
  assert.doesNotMatch(financeHtml, /专项更正|修改本次回款|目标累计/);
  assert.match(financeHtml, /aria-label="登记本次回款"/);
  assert.equal(receiptRegistrationTotal("30.00", "20"), "50.00");
  assert.equal(receiptRegistrationTotal("50.00", "10"), "60.00");
  assert.equal(receiptRegistrationTotal("999999999999.99", "0.01"), "1000000000000.00");
  for (const amount of [undefined, "", "0", "-1", "1.001"]) assert.equal(receiptRegistrationTotal("30.00", amount), undefined);
  const registrationPreview = renderToStaticMarkup(React.createElement(ReceiptRegistrationPreview, { current: "30.00", amount: "20" }));
  for (const text of ["当前累计已回款", "本次回款", "预计保存后累计", "30.00", "20.00", "50.00"]) assert.ok(registrationPreview.includes(text));
  assert.match(renderToStaticMarkup(React.createElement(ReceiptRegistrationPreview, { current: "30.00" })), /待填写/);
  const receiptSummary = renderToStaticMarkup(React.createElement(ReceiptSummary, { record: sale }));
  for (const text of ["货款（净应收）", "累计已回款", "还差多少回完", "100.00", "120.00", "20.00"]) assert.ok(receiptSummary.includes(text));
  const firstReceipt = renderToStaticMarkup(React.createElement(AppForFinance, null, React.createElement(ReceiptCell, { record: { ...sale, latest_receipt_id: null, latest_receipt_amount: "0.00" }, onSaved: () => {} })));
  assert.doesNotMatch(firstReceipt, /aria-label="修改/);
  const financeAst = ts.createSourceFile("Finance.tsx", readFileSync("apps/web/src/Finance.tsx", "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const receiptCell = financeAst.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "ReceiptCell");
  assert.ok(receiptCell && ts.isFunctionDeclaration(receiptCell));
  const inputNames: string[] = [];
  function inspectReceiptInputs(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) && node.tagName.getText(financeAst) === "Form.Item") {
      for (const prop of node.attributes.properties) if (ts.isJsxAttribute(prop) && prop.name.getText(financeAst) === "name" && prop.initializer && ts.isStringLiteral(prop.initializer)) inputNames.push(prop.initializer.text);
    }
    ts.forEachChild(node, inspectReceiptInputs);
  }
  inspectReceiptInputs(receiptCell);
  assert.deepEqual(inputNames, ["amount"]);
  assert.doesNotMatch(receiptCell.getText(financeAst), /目标累计|结算方式|回款来源/);
  assert.equal(financeColumns().some((c) => c.key === "number" || c.key === "payment_id"), false);
  const financePage = renderToStaticMarkup(React.createElement(AppForFinance, null, React.createElement(Finance)));
  assert.match(financePage, /销售出库回款/);
  assert.match(financePage, /货物总计[\s\S]*ant-statistic-content-value-int">0<\/span>[\s\S]*ant-statistic-content-suffix">kg</);
  assert.match(financePage, /ant-picker-range/);
  assert.doesNotMatch(financePage, /role="tab"|回款修改历史|采购货款|收付款|未分配款|核销记录|期间新增应付|期间已付款|截止日未付|财务确认|待确认/);
  function ReceiptDetailBody() {
    return FinanceReceiptModal({ record: sale, onSaved: () => {}, onClose: () => {} })?.props.children;
  }
  const receiptDetailHtml = renderToStaticMarkup(React.createElement(AppForFinance, null, React.createElement(ReceiptDetailBody)));
  assert.match(receiptDetailHtml, /每次回款记录[\s\S]*回款修改历史[\s\S]*回款 \/ 更正日期/);
  assert.doesNotMatch(receiptDetailHtml, /role="tab"/);
  function ReceiptRegistrationBody() {
    return FinancePaymentPopover({ record: sale, payments: [], onSaved: () => {} })?.props.children.props.content;
  }
  const registrationForm = renderToStaticMarkup(React.createElement(AppForFinance, null, React.createElement(ReceiptRegistrationBody)));
  assert.ok(registrationForm.includes("金额最多两位小数"), "receipt registration shows the amount precision");
  function ReceiptCorrectionBody() {
    return ReceiptCell({ record: sale, onSaved: () => {} })?.props.children[1].props.content;
  }
  const correctionForm = renderToStaticMarkup(React.createElement(AppForFinance, null, React.createElement(ReceiptCorrectionBody)));
  assert.match(correctionForm, /金额最多两位小数/);
  assert.match(registrationForm, /ant-picker[\s\S]*id="businessDate"/);
  assert.doesNotMatch(registrationForm, /type="date"/);
  assert.match(renderToStaticMarkup(React.createElement(AppForFinance, null, React.createElement(ReceiptCell, { record: { ...sale, allocated: "100.00", outstanding: "0.00" }, onSaved: () => {} }))), /专项更正/);
  const registrationModal = financeAst.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "FinanceReceiptModal");
  assert.ok(registrationModal && ts.isFunctionDeclaration(registrationModal));
  assert.doesNotMatch(registrationModal.getText(financeAst), /Form<|Form.Item|登记本次回款|onFinish|FinancePaymentPopover/);
  const registrationPopover = financeAst.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "FinancePaymentPopover");
  assert.ok(registrationPopover && ts.isFunctionDeclaration(registrationPopover));
  const popoverSource = registrationPopover.getText(financeAst);
  assert.match(popoverSource, /<Popover/); assert.match(popoverSource, /onFinish=/);
  assert.doesNotMatch(popoverSource, /<Modal|ConfigurableTable|confirmed|target:|version:/);
  assert.match(popoverSource, /maxHeight: "65vh"/);
  assert.doesNotMatch(registrationForm, /autofocus/i, "the amount field must not focus before popup positioning");
  assert.match(popoverSource, /afterOpenChange=[\s\S]*?amountInput\.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(popoverSource, /\/finance\/charges\/\$\{record.id\}\/payments/);
  assert.match(popoverSource, /useMutation\(`\$\{label\}登记成功`, false\)/);
  assert.doesNotMatch(readFileSync("apps/web/src/Finance.tsx", "utf8"), /登记收付款|登记实际收付款|send\("\/finance\/payments"|\/confirm`/);
  const savedFinance = preferenceKey(financeUser.id, "columns", "finance:charges");
  writePreference(savedFinance, { version: 1, order: ["number", "allocated", "amount", "party_name"], hidden: [] });
  assert.doesNotMatch(renderFinanceTable(), /来源单号|收付款 ID/);
  useStore.setState({ user: { ...financeUser, permissions: ["finance:view", "warehouse:view"] } });
  useStore.getInitialState().user = useStore.getState().user;
  const maskedFinance = renderFinanceTable();
  assert.doesNotMatch(maskedFinance, /已回款|待回款|销售金额|净应收|退货 \/ 调整|>修改</);
  for (const missing of ["finance:create", "finance:post", "price:edit"]) {
    const readOnly = { ...financeUser, permissions: financeUser.permissions.filter((p) => p !== missing) };
    useStore.setState({ user: readOnly }); useStore.getInitialState().user = readOnly;
    assert.doesNotMatch(renderToStaticMarkup(React.createElement(AppForFinance, null, React.createElement(ReceiptCell, { record: sale, onSaved: () => {} }))), /专项更正/);
    assert.doesNotMatch(renderFinanceTable(), /aria-label="登记本次回款"/);
  }
  values.delete(savedFinance);
  useStore.setState({ user: beforeFinanceUser }); useStore.getInitialState().user = beforeFinanceInitialUser;
  const columnKey = preferenceKey("accountB", "columns", "test");
  writePreference(columnKey, {
    version: 1,
    order: ["quantity", "name", "price"],
    hidden: ["name"],
  });
  const columns = [
    { key: "name", title: "Readable name", dataIndex: "name" },
    { key: "quantity", title: "Quantity", dataIndex: "quantity" },
    { key: "price", title: "Secret price", dataIndex: "price", hidden: true },
    {
      key: "actions",
      title: "Actions",
      render: () => "Edit row",
      fixed: "right" as const,
      width: 140,
    },
  ];
  const render = () => {
    // Zustand uses the initial snapshot during server rendering.
    useStore.getInitialState().user = useStore.getState().user;
    return renderToStaticMarkup(
      React.createElement(ConfigurableTable, {
        listKey: "test",
        rowKey: "id",
        pagination: false,
        columns,
        dataSource: [
          { id: "row", name: "Item name", quantity: 3, price: "secret-value" },
        ],
      }),
    );
  };
  const html = render();
  assert.doesNotMatch(html, /ant-table-sticky-holder/);
  assert.match(html, /列配置/);
  assert.match(html, /Quantity/);
  assert.match(html, /Edit row/);
  assert.doesNotMatch(html, /Readable name|Secret price|secret-value/);
  writePreference(columnKey, {
    version: 1,
    order: ["quantity", "name"],
    hidden: ["quantity", "name"],
  });
  assert.match(render(), /Quantity/);
  writePreference(columnKey, {
    version: 1,
    order: ["quantity", "name"],
    hidden: [],
  });
  const reordered = render();
  assert.ok(reordered.indexOf("Quantity") < reordered.indexOf("Readable name"));
  useStore.setState({ user });
  assert.match(render(), /Readable name/);

  const { StockDocuments, DraftDocumentActions, rawOutColumns, rawReturnColumns, productionColumns, shipmentColumns, DocumentFields, TraceContents, documentDetailTitle,
    Trace, DocumentDetail, DocumentDetailBody, RawRecordDrawer, RawRecordDrawerView, openRawRecord, previousRawRecord, rawRecordBackLabel,
  } = await import("../apps/web/src/Stock");
  const { rawIssueDescription } = await import("../apps/web/src/RawMaterialDetail");
  const { App, Select, Drawer, Form, Input, Descriptions, Table, Button, Row, Flex, Space, Typography } = await import("antd");
  const { DetailFields } = await import("../apps/web/src/common");
  const detailGroups = (children: ReactNode) => React.Children.toArray(children).filter((node) =>
    React.isValidElement(node) && node.type === DetailFields,
  );
  const detailItems = (node: ReactNode) => {
    assert.ok(React.isValidElement<{ items: { key?: string; label: ReactNode; children: ReactNode }[] }>(node));
    return node.props.items;
  };
  const renderIssues = (permissions: string[]) => {
    const issueUser = { ...user, permissions };
    useStore.setState({ user: issueUser });
    useStore.getInitialState().user = issueUser;
    return renderToStaticMarkup(
      React.createElement(App, null, React.createElement(StockDocuments, { page: "raw-out" })),
    );
  };
  const issues = renderIssues(["raw:view", "raw:create", "raw:edit", "raw:post"]);
  assert.match(issues, /车间领料记录/);
  assert.match(issues, /新增车间领料/);
  assert.match(issues, /保存后实时扣减库存/);
  assert.doesNotMatch(issues, /全部状态|保存草稿|过账|冲销/);
  assert.match(issues, /原料、规格、批次、领料人或备注/);
  assert.match(issues, /width:2540px/);
  const draftOperator = renderIssues(["raw:view", "raw:create", "raw:edit"]);
  assert.doesNotMatch(draftOperator, /新增车间领料/);
  assert.match(draftOperator, /车间领料记录/);

  const snapshot = (kind: Master["kind"], name: string): Master => ({
    id: name, kind, code: name, name, active: true, data: {},
  });
  const issueRecord: Document = {
    id: "issue-row", number: "987654321", kind: "raw_out", status: "posted",
    business_date: "2026-12-11", warehouse_id: "warehouse", workshop_id: "workshop", customer_id: null,
    created_by: "operator-id", created_at: "2026-12-11T01:00:00Z", posted_at: "2026-12-11T01:00:00Z", reverse_of: null,
    payload: {
      kind: "raw_out", businessDate: "2026-12-11", actualTime: "2026-12-11T01:02:03Z",
      warehouseId: "warehouse", workshopId: "workshop", operator: "操作员甲",
      recipient: "领料人甲", department: "纺丝部门", purpose: "试生产用途", notes: "业务备注甲",
      requestKey: "request-key", priceFlag: "unconfirmed", total: "99999", tubes: [], materials: [],
      snapshots: {
        warehouse: snapshot("warehouse", "原料仓甲"), workshop: snapshot("workshop", "车间甲"),
        item0: snapshot("raw", "原料甲"), item1: snapshot("raw", "原料乙"), item2: snapshot("raw", "原料丙"),
      },
      lines: [
        { itemId: "raw-a", batch: "批次甲", spec: "规格甲", quantity: "0", weight: "1.250", priceUnit: "kg" },
        { itemId: "raw-b", batch: "批次乙", spec: "规格乙", quantity: "2", weight: "2.500", priceUnit: "kg" },
        { itemId: "raw-c", batch: "批次丙", spec: "规格丙", quantity: "3", weight: "3.750", priceUnit: "kg" },
      ],
    },
  };
  const issuePreference = preferenceKey(user.id, "columns", "documents:raw_out");
  const renderRecords = (records: Document[], permissions = ["raw:view"]) => {
    const recordUser = { ...user, permissions };
    useStore.setState({ user: recordUser });
    useStore.getInitialState().user = recordUser;
    return renderToStaticMarkup(React.createElement(ConfigurableTable<Document>, {
      listKey: "documents:raw_out", rowKey: "id", dataSource: records, pagination: false,
      scroll: { x: 2540 }, columns: rawOutColumns(() => {}, () => {}),
    }));
  };
  const issueColumns = rawOutColumns(() => {}, () => {});
  const removedKeys = ["number", "kind", "party", "lineCount", "total", "status"];
  assert.ok(issueColumns.every((column) => !removedKeys.includes(String(column.key))));
  assert.equal(issueColumns.find((column) => column.key === "actions")?.fixed, "right");
  assert.equal(issueColumns.reduce((sum, column) => sum + Number(column.width), 0), 2540);
  const recordHtml = renderRecords([issueRecord]);
  assert.match(recordHtml, /ant-table-sticky-holder/);
  assert.match(recordHtml, />备注<[\s\S]*>业务日期<[\s\S]*>实际领料时间<[\s\S]*>操作</);
  for (const heading of ["业务日期", "实际领料时间", "车间", "仓库", "领取 / 接收人员", "部门", "用途", "操作人员", "原料名称", "规格", "批次", "实发数量 / 件", "实发净重 kg", "备注", "操作"])
    assert.ok(recordHtml.includes(`>${heading}<`), `missing issue heading ${heading}`);
  for (const value of ["2026-12-11", "09:02:03", "车间甲", "原料仓甲", "领料人甲", "纺丝部门", "试生产用途", "操作员甲", "业务备注甲"])
    assert.ok(recordHtml.includes(value), `missing issue value ${value}`);
  for (const value of ["1. 原料甲", "2. 原料乙", "1. 规格甲", "2. 规格乙", "1. 批次甲", "2. 批次乙", "1. 0", "2. 2", "1. 1.250", "2. 2.500", "另 1 条明细"])
    assert.ok(recordHtml.includes(value), `missing aligned line summary ${value}`);
  assert.equal(recordHtml.match(/data-row-key="/g)?.length, 1);
  assert.doesNotMatch(recordHtml, /987654321|99999|>单号<|>类型<|>明细数<|>货款<|>状态<|已保存|编\s*辑/);

  const emptyHtml = renderRecords([{
    ...issueRecord, id: "empty-row", status: "draft",
    payload: { ...issueRecord.payload, actualTime: undefined, snapshots: undefined, recipient: "", department: undefined, purpose: undefined, operator: "", notes: "", lines: [{ quantity: "0", weight: "0", priceUnit: "kg" }] },
  }]);
  assert.ok((emptyHtml.match(/—/g)?.length ?? 0) >= 8);
  assert.ok((emptyHtml.match(/>0</g)?.length ?? 0) >= 2);
  assert.match(emptyHtml, /未完成（未扣库存）/);
  assert.doesNotMatch(emptyHtml, /Invalid Date|undefined|编\s*辑/);
  const invalidTime = renderRecords([{ ...issueRecord, payload: { ...issueRecord.payload, actualTime: "invalid" } }]);
  assert.doesNotMatch(invalidTime, /Invalid Date/);
  const exceptional = (["draft", "reversed", "void"] as const).map((status) => ({ ...issueRecord, id: status, status }));
  const exceptionalHtml = renderRecords(exceptional, ["raw:view", "raw:edit", "raw:post"]);
  for (const marker of ["未完成（未扣库存）", "已撤销", "未完成记录已作废"])
    assert.ok(exceptionalHtml.includes(marker));
  assert.equal(exceptionalHtml.match(/编\s*辑/g)?.length, 1);
  assert.doesNotMatch(renderRecords(exceptional, ["raw:view", "raw:edit"]), /编\s*辑/);
  assert.doesNotMatch(renderRecords(exceptional, ["raw:view", "raw:post"]), /编\s*辑/);

  writePreference(issuePreference, {
    version: 1, order: [...removedKeys, "business_date", "notes"], hidden: ["status", "number", "notes"],
  });
  const migrated = mergeColumns(issueColumns.filter((column) => column.key !== "actions").map((column) => String(column.key)), readPreference(issuePreference));
  assert.ok(migrated.order.every((key) => !removedKeys.includes(key)));
  assert.deepEqual(migrated.hidden, ["notes"]);
  const oldPreferenceHtml = renderRecords([issueRecord]);
  assert.match(oldPreferenceHtml, />实发净重 kg<[\s\S]*>业务日期<[\s\S]*>实际领料时间<[\s\S]*>操作</);
  assert.doesNotMatch(oldPreferenceHtml, /987654321|99999|>单号<|>类型<|>明细数<|>货款<|>状态<|>备注</);
  assert.match(oldPreferenceHtml, />实际领料时间</);
  writePreference(issuePreference, { version: 1, customDateOrder: true, order: ["business_date", "item"], hidden: [] });
  assert.match(renderRecords([issueRecord]), />业务日期<[\s\S]*>原料名称</);
  writePreference(issuePreference, { version: 1, order: ["weight", "batch", "business_date"], hidden: ["department"] });
  const preferredHtml = renderRecords([issueRecord]);
  assert.ok(preferredHtml.indexOf(">实发净重 kg<") < preferredHtml.indexOf(">批次<"));
  assert.ok(preferredHtml.indexOf(">批次<") < preferredHtml.indexOf(">业务日期<"));
  assert.doesNotMatch(preferredHtml, />部门</);
  assert.match(preferredHtml, /ant-table-cell-fix-end/);
  assert.match(preferredHtml, /overflow-x:auto/);

  const renderDetails = (document: Document, permissions = ["raw:view", "price:edit"]) => {
    useStore.setState({ user: { ...user, permissions } });
    return renderToStaticMarkup(React.createElement(DocumentFields, { document, onViewSource: () => {} }));
  };
  const unrelated = {
    total: "432100.12", deposit: "987650.34", priceFlag: "tax_inclusive" as const,
    orderNumber: "UNRELATED-ORDER", vehicle: "UNRELATED-VEHICLE", unloader: "UNRELATED-UNLOADER", waybill: "UNRELATED-WAYBILL",
    snapshots: { ...issueRecord.payload.snapshots, party: snapshot("customer", "UNRELATED-CUSTOMER"), logistics: snapshot("logistics", "UNRELATED-LOGISTICS") },
    tubes: [{ specId: "UNRELATED-TUBE", quantity: 100, unitPrice: "765432.10" }],
  };
  const detailIssue: Document = {
    ...issueRecord, created_by_name: "可信录入姓名",
    payload: { ...issueRecord.payload, ...unrelated, lines: issueRecord.payload.lines.map((line) => ({ ...line, unitPrice: "66666.77" })) },
  };
  const forbiddenRaw = /货款|金额|筒管|押金|含税|税额|实收|往来方|客户|采购订单|运输|运单|卸货|录入人员 ID|UNRELATED-|432[,.]?100\.12|987[,.]?650\.34|765[,.]?432\.10|66[,.]?666\.77|operator-id|987654321/;
  const { ProductionMaterialSelect, ProductionNameField, ProductionDetailContent, productionItemName } = await import("../apps/web/src/ProductionFields");
  const rawMaster: Master = { ...snapshot("raw", "真实关联原料甲"), id: "raw-direct-id", data: { spec: "原料规格甲", variety: "原料品种甲", grade: "A" } };
  const productionRecord: Document = { ...detailIssue, kind: "production", payload: {
    ...detailIssue.payload, kind: "production", rawMaterialIds: [rawMaster.id],
    snapshots: { ...detailIssue.payload.snapshots, item0: snapshot("product", "真实成品甲"), item1: snapshot("product", "真实成品乙"), item2: snapshot("product", "真实成品丙") },
  }, raw_materials: [rawMaster] };
  const forbiddenProduction = /客户|往来方|货款|单价|金额|押金|开票|税额|实收|销售|UNRELATED-|432[,.]?100\.12|987[,.]?650\.34|765[,.]?432\.10|66[,.]?666\.77|raw-direct-id|operator-id|987654321/;
  const productionUser = { ...user, permissions: ["warehouse:view", "warehouse:create", "warehouse:edit", "warehouse:post", "raw:view", "price:view", "price:edit"] };
  useStore.setState({ user: productionUser });
  useStore.getInitialState().user = productionUser;
  const inboundPageHtml = renderToStaticMarkup(React.createElement(App, null, React.createElement(StockDocuments, { page: "inbound" })));
  for (const text of ["新增生产入库", "实际入库时间", "成品名称", "规格", "批次", "车间", "仓库", "毛重 kg", "皮重 kg", "净重 kg", "入库件数"])
    assert.ok(inboundPageHtml.includes(text), `missing production page field ${text}`);
  assert.doesNotMatch(inboundPageHtml, forbiddenProduction);
  assert.doesNotMatch(inboundPageHtml, />单号<|>类型<|>明细数</);
  const namedProduction: Document = { ...productionRecord, payload: { ...productionRecord.payload,
    lines: productionRecord.payload.lines.map((line, index) => ({ ...line, itemName: `手工货品名称${index}` })) } };
  assert.equal(productionItemName(namedProduction, 0), "手工货品名称0");
  assert.equal(productionItemName({ ...productionRecord, production_item_names: ["可信库存原名称"] }, 0), "可信库存原名称");
  assert.equal(productionItemName({ ...productionRecord, payload: { ...productionRecord.payload, snapshots: {} } }, 0), undefined);
  const nameField = ProductionNameField({ index: 0 });
  assert.equal(nameField.props.label, "货品名称");
  assert.ok(nameField.props.rules.some((rule) => rule.required && rule.whitespace));
  assert.equal(nameField.props.children.type, Input);
  assert.equal(nameField.props.children.props.onChange, undefined);
  const manualForm = renderToStaticMarkup(React.createElement(Form, { initialValues: { lines: [{ itemName: "未预建档的手工名称", spec: "独立录入规格" }] } },
    React.createElement(Form.List, { name: "lines", children: () => React.createElement(ProductionNameField, { index: 0 }) })));
  assert.match(manualForm, /货品名称/);
  assert.match(manualForm, /id="lines_0_itemName"[^>]*value="未预建档的手工名称"/);
  assert.doesNotMatch(manualForm, /ant-select|选择货品|product-id/);
  const namedDetailHtml = renderDetails(namedProduction);
  assert.match(namedDetailHtml, /手工货品名称0/);
  assert.doesNotMatch(namedDetailHtml, /真实成品甲|真实成品乙|真实成品丙/);
  const nameColumns = productionColumns(() => {}, () => null);
  const nameColumn = nameColumns.find((column) => column.key === "item");
  assert.ok(nameColumn && "render" in nameColumn && nameColumn.render);
  assert.match(renderToStaticMarkup(nameColumn.render(undefined, namedProduction, 0)), /手工货品名称0/);
  const productionHtml = renderDetails(productionRecord, ["warehouse:view", "raw:view", "price:view"]);
  for (const text of ["真实成品甲", "真实成品乙", "真实成品丙", "真实关联原料甲", "原料规格甲", "原料品种甲", "内部批次", "实际入库时间", "入库件数", "净重 kg", "可信录入姓名"])
    assert.ok(productionHtml.includes(text), `missing production detail ${text}`);
  assert.doesNotMatch(productionHtml, forbiddenProduction);
  assert.match(productionHtml, /ant-descriptions-bordered[\s\S]*单据类型[\s\S]*生产入库/);
  assert.match(productionHtml, /入库明细 1[\s\S]*?真实成品甲/);
  assert.match(productionHtml, /合计/);
  assert.doesNotMatch(productionHtml, /ant-table-wrapper|overflow-x:auto/);
  assert.equal(documentDetailTitle(productionRecord), "生产入库 · 查看");
  const emptyDirect = renderDetails({ ...productionRecord, raw_materials: [null] });
  assert.doesNotMatch(emptyDirect, /raw-direct-id|真实关联原料甲/);
  const archivedDirect = renderDetails({ ...productionRecord, raw_materials: [{ ...rawMaster, active: false }] });
  assert.match(archivedDirect, /真实关联原料甲.*已停用/);
  useStore.setState({ user: { ...user, permissions: ["warehouse:view", "raw:view"] } });
  const selectedRawHtml = renderToStaticMarkup(React.createElement(Form, { initialValues: { rawMaterialIds: [rawMaster.id] } },
    React.createElement(Form.Item, { name: "rawMaterialIds", label: "原料（可多选）" }, React.createElement(ProductionMaterialSelect, { initial: [rawMaster] }))));
  assert.match(selectedRawHtml, /ant-select-multiple/);
  assert.match(selectedRawHtml, /真实关联原料甲/);
  assert.match(selectedRawHtml, /原料规格甲/);
  function NewMaterialSelection() {
    const created = { ...rawMaster, id: "new-raw-id", code: undefined, name: "新原料乙", data: { spec: "新规格乙" } };
    return React.createElement(ProductionMaterialSelect, {
      initial: [rawMaster], value: [rawMaster.id, created.id], quickCreate: { ...useQuickCreate(), created: [created] },
    });
  }
  const newSelection = renderToStaticMarkup(React.createElement(NewMaterialSelection));
  assert.match(newSelection, /真实关联原料甲[\s\S]*新原料乙.*新规格乙/);
  assert.doesNotMatch(newSelection, /new-raw-id|原料档案不可用/);
  assert.doesNotMatch(selectedRawHtml, /raw-direct-id|领料单|来源明细|用量 kg|关联领料来源/);
  const missingRawHtml = renderToStaticMarkup(React.createElement(ProductionMaterialSelect, { value: ["missing-raw-id"] }));
  assert.match(missingRawHtml, /原料档案不可用/);
  assert.doesNotMatch(missingRawHtml, /missing-raw-id/);
  const prodPreference = preferenceKey(user.id, "columns", "documents:production");
  writePreference(prodPreference, { version: 1, order: ["total", "number", "party", "kind", "lineCount", "spec", "weight", "batch"], hidden: ["notes"] });
  useStore.getInitialState().user = useStore.getState().user;
  const productionList = renderToStaticMarkup(React.createElement(ConfigurableTable<Document>, {
    listKey: "documents:production", rowKey: "id", pagination: false, dataSource: [productionRecord],
    columns: productionColumns(() => {}, () => "原有授权操作"), scroll: { x: 2100 },
  }));
  assert.doesNotMatch(productionList, forbiddenProduction);
  assert.doesNotMatch(productionList, />单号<|>类型<|>明细数<|>备注</);
  assert.match(productionList, /成品名称/); assert.match(productionList, /实际入库时间/);
  assert.match(productionList, /原有授权操作/); assert.match(productionList, /ant-table-cell-fix-end/);
  assert.doesNotMatch(productionList, /已过账|冲\s*销/);
  for (const module of ["warehouse", "raw", "office"] as const) {
    for (const granted of [[], ["view"], ["post"], ["reverse"], ["post", "reverse"], ["edit"], ["edit", "post", "reverse"]]) {
      useStore.setState({ user: { ...user, permissions: granted.map((permission) => `${module}:${permission}`) } });
      for (const status of ["draft", "posted", "reversed", "void"] as const) {
        const record = { ...productionRecord, status };
        const actions = React.createElement(DraftDocumentActions, {
          record, module, onEdit: () => {}, onVoid: async () => {},
        });
        const html = renderToStaticMarkup(actions);
        assert.doesNotMatch(html, /保\s*存|过\s*账|冲\s*销/);
        assert.equal(/编\s*辑/.test(html), status === "draft" && granted.includes("edit"));
        assert.equal(/作\s*废/.test(html), status === "draft" && granted.includes("edit"));
      }
    }
  }
  useStore.setState({ user: productionUser });
  let editedDocument: Document | undefined;
  let voidedDocument: Document | undefined;
  const draftRecord = { ...productionRecord, status: "draft" as const };
  const draftActions = DraftDocumentActions({
    record: draftRecord, module: "warehouse",
    onEdit: (record) => { editedDocument = record; },
    onVoid: async (record) => { voidedDocument = record; },
  });
  assert.ok(draftActions);
  const draftButtons = React.Children.toArray(draftActions.props.children);
  assert.ok(React.isValidElement<{ onClick: () => void }>(draftButtons[0]));
  draftButtons[0].props.onClick();
  assert.equal(editedDocument, draftRecord);
  assert.ok(React.isValidElement<{ onConfirm: () => Promise<void> }>(draftButtons[1]));
  await draftButtons[1].props.onConfirm();
  assert.equal(voidedDocument, draftRecord);
  for (const columns of [productionColumns, rawReturnColumns]) {
    for (const status of ["draft", "posted", "reversed", "void"] as const) {
      const record = { ...productionRecord, status };
      let viewedDocument: string | undefined;
      const actionColumn = columns((id) => { viewedDocument = id; }, (record) => React.createElement(DraftDocumentActions, {
        record, module: "warehouse", onEdit: () => {}, onVoid: async () => {},
      })).find((column) => column.key === "actions");
      assert.ok(actionColumn && "render" in actionColumn && actionColumn.render);
      assert.equal(actionColumn.fixed, "right");
      const row = actionColumn.render(undefined, record, 0);
      assert.ok(React.isValidElement<{ children: ReactNode }>(row));
      const html = renderToStaticMarkup(row);
      assert.match(html, /查\s*看/);
      assert.doesNotMatch(html, /已过账|冲\s*销|保\s*存/);
      if (status !== "posted") assert.ok(html.includes({ draft: "未完成（未登记库存）", reversed: "已撤销", void: "未完成记录已作废" }[status]));
      const view = React.Children.toArray(row.props.children).find((child) =>
        React.isValidElement<{ children: ReactNode }>(child) && child.props.children === "查看",
      );
      assert.ok(React.isValidElement<{ onClick: () => void }>(view));
      view.props.onClick();
      assert.equal(viewedDocument, record.id);
    }
  }
  assert.ok(productionList.indexOf(">规格<") < productionList.indexOf(">净重 kg<"));
  const productionTrace: TraceData = { lot: { id: "production-lot", origin_id: productionRecord.id, category: "product", item_id: "product-id", warehouse_id: "warehouse", batch: "批次甲", snapshot: { ...productionRecord.payload.lines[0]!, name: "真实成品甲" }, quantity: "10", weight: "100" }, origin: productionRecord, movements: [], materials: [] };
  const productionTraceHtml = renderToStaticMarkup(React.createElement(TraceContents, { data: productionTrace, raw: false, onView: () => {} }));
  assert.match(productionTraceHtml, /真实关联原料甲/); assert.doesNotMatch(productionTraceHtml, forbiddenProduction);
  const historicalProduction = { ...productionRecord, payload: { ...productionRecord.payload, rawMaterialIds: [], materials: [{ issueId: detailIssue.id, lineIndex: 1, weight: "2.500" }] }, material_sources: [detailIssue] };
  const historicalProductionHtml = renderDetails(historicalProduction);
  assert.match(historicalProductionHtml, /历史领料来源/); assert.match(historicalProductionHtml, /原料乙/);
  assert.match(historicalProductionHtml, /批次乙/); assert.match(historicalProductionHtml, /2\.500/);
  assert.doesNotMatch(historicalProductionHtml, forbiddenProduction);
  const editorSource = readFileSync("apps/web/src/DocumentEditor.tsx", "utf8");
  assert.doesNotMatch(editorSource, /修改须冲销|冲销并重开/);
  assert.match(editorSource, /onClick=\{\(\) => submit\(true\)\}[\s\S]*?>\s*保存\s*<\/Button>/);
  assert.match(editorSource, /onClick=\{\(\) => submit\(false\)\}/);
  assert.match(editorSource, /if \(post && !warehouseWorkflow && !postedRaw && !rawOut && !rawReturn && kind !== "production"\) await send\(`\/documents\/\$\{doc.id\}\/post`\)/);
  const stockSource = readFileSync("apps/web/src/Stock.tsx", "utf8");
  assert.doesNotMatch(stockSource, /setReversing|\/post`|\/reverse`/);
  assert.match(stockSource, /onEdit=\{\(existing\) => setEditor\(\{ kind: existing.payload.kind, existing \}\)\}/);
  assert.doesNotMatch(editorSource, /documents\?kind=raw_out|关联领料来源|name=\"materials\"/);
  assert.match(editorSource, /Form.Item name="rawMaterialIds"/);
  assert.match(editorSource, /namedProductInbound \? <ProductionNameField/);
  assert.match(editorSource, /documents\/production\/save/);
  assert.doesNotMatch(editorSource, /send[^;]*["']\/dictionary/);
  assert.match(editorSource, /!\["raw_in", "production"\]\.includes\(kind\) && \(!returnIn \|\| existing\?\.status !== "posted"\)/);
  assert.match(editorSource, /category !== "office" && !namedProductInbound/);
  const detailIssueHtml = renderDetails(detailIssue);
  assert.doesNotMatch(detailIssueHtml, forbiddenRaw);
  for (const value of ["业务日期", "实际领料时间", "仓库", "车间", "操作人员", "领料人", "部门", "用途", "原料名称", "规格", "批次", "实发数量 / 件", "实发净重 kg", "备注", "可信录入姓名", "原料甲", "原料乙", "原料丙", "批次丙", "3.750"])
    assert.ok(detailIssueHtml.includes(value), `missing raw detail field ${value}`);
  for (const title of ["领料明细 1", "领料明细 2", "领料明细 3"]) assert.ok(detailIssueHtml.includes(title));
  assert.doesNotMatch(detailIssueHtml, /ant-table-wrapper|overflow-x:auto/);
  assert.match(detailIssueHtml, />0</);
  assert.doesNotMatch(detailIssueHtml, /已保存|>状态</);
  const noCreatorHtml = renderDetails({ ...detailIssue, created_by_name: undefined });
  assert.doesNotMatch(noCreatorHtml, /录入人员|operator-id/);
  const emptyDetailHtml = renderDetails({ ...detailIssue, payload: { ...detailIssue.payload, actualTime: undefined, recipient: "", department: undefined, purpose: "", notes: "" } });
  assert.ok((emptyDetailHtml.match(/—/g)?.length ?? 0) >= 5);
  assert.doesNotMatch(emptyDetailHtml, /Invalid Date|undefined/);
  assert.match(renderDetails({ ...detailIssue, status: "draft" }), /未完成（未登记库存）/);
  assert.match(renderDetails({ ...detailIssue, status: "reversed" }), /已撤销/);
  const returnDetail: Document = { ...detailIssue, kind: "raw_return", payload: { ...detailIssue.payload, kind: "raw_return", sourceId: "original-issue-id" } };
  const returnHtml = renderDetails(returnDetail);
  assert.doesNotMatch(returnHtml, forbiddenRaw);
  assert.match(returnHtml, /原领料记录/);
  assert.match(returnHtml, /查看原领料记录/);
  assert.match(returnHtml, /实际退回时间/);
  assert.match(returnHtml, /来源车间/);
  assert.match(returnHtml, /实退数量 \/ 件/);
  assert.match(returnHtml, /实退净重 kg/);
  assert.doesNotMatch(returnHtml, /领料人甲|纺丝部门|试生产用途|original-issue-id/);
  for (const title of ["退回明细 1", "退回明细 2", "退回明细 3"]) assert.ok(returnHtml.includes(title));
  assert.doesNotMatch(returnHtml, /ant-table-wrapper|overflow-x:auto/);
  const { RawReturnLineTable } = await import("../apps/web/src/RawReturnLines");
  const sourceLines: RawReturnLine[] = [
    { lotId: "same-lot", sourceLine: 0, weight: "60", quantity: "6", priceUnit: "kg", batch: "同批次", spec: "原规格", returnedWeight: "0", returnedQuantity: "0", remainingWeight: "60", remainingQuantity: "6" },
    { lotId: "same-lot", sourceLine: 1, weight: "40", quantity: "4", priceUnit: "kg", batch: "同批次", spec: "原规格", returnedWeight: "7", returnedQuantity: "2", remainingWeight: "33", remainingQuantity: "2" },
    { lotId: "weight-only", sourceLine: 2, weight: "100", quantity: "0", priceUnit: "kg", batch: "只记重量", returnedWeight: "0", returnedQuantity: "0", remainingWeight: "100", remainingQuantity: "0" },
  ];
  const renderReturnLines = (selected: string[], lines: object[]) => renderToStaticMarkup(
    React.createElement(Form, { initialValues: { lines } }, React.createElement(RawReturnLineTable, {
      source: detailIssue, lines: sourceLines, selected, loading: false, onChange: () => {},
    })),
  );
  const returnEditHtml = renderReturnLines(["1"], [{ sourceLine: 1, weight: "7", quantity: "2" }]);
  for (const text of ["原料 / 规格", "原领料净重 kg", "已退净重 kg", "剩余可退净重 kg", "剩余可退件数", "实退件数", "实退净重 kg", "只记重量", "原料甲", "原料乙", "原料丙"])
    assert.ok(returnEditHtml.includes(text), `missing return editor field ${text}`);
  assert.doesNotMatch(returnEditHtml, /从可用库存选择|可用数量|实发|987654321|same-lot|weight-only/);
  assert.equal(returnEditHtml.match(/data-row-key="/g)?.length, 3);
  assert.match(returnEditHtml, /id="lines_0_weight"[^>]*value="7\.000"/);
  assert.match(returnEditHtml, /id="lines_0_quantity"[^>]*value="2\.000"/);
  assert.doesNotMatch(renderReturnLines(["1"], [{ sourceLine: 1 }]), /id="lines_0_weight"[^>]*value="(?:33|40)"/);
  const weightOnlyHtml = renderReturnLines(["2"], [{ sourceLine: 2, quantity: 0 }]);
  assert.match(weightOnlyHtml, /id="lines_0_weight"/);
  assert.doesNotMatch(weightOnlyHtml, /id="lines_0_quantity"/);
  const inspectReturnTable = RawReturnLineTable({ source: detailIssue, lines: sourceLines, selected: ["1"], loading: false, onChange: () => {} });
  const returnList = React.Children.toArray(inspectReturnTable.props.children).find((child) => React.isValidElement(child) && child.type === Form.List);
  assert.ok(React.isValidElement<{ children: () => ReactNode }>(returnList));
  const returnTable = returnList.props.children();
  assert.ok(React.isValidElement<TableProps<RawReturnLine>>(returnTable));
  for (const [title, valid, invalid] of [["实退净重 kg", 1.123, 33.001], ["实退件数", 0, 2.001]] as const) {
    const column = returnTable.props.columns?.find((column) => column.title === title);
    assert.ok(column && "render" in column && column.render);
    const field = column.render(undefined, sourceLines[1]!, 1);
    assert.ok(React.isValidElement<{ children: ReactNode; rules: { validator?: (rule: unknown, value: number) => Promise<void> }[] }>(field));
    assert.ok(React.isValidElement(field.props.children));
    assert.equal(field.props.children.type, PrecisionInputNumber);
    const validate = field.props.rules.find((rule) => rule.validator)?.validator;
    assert.ok(validate);
    await validate({}, valid);
    await assert.rejects(validate({}, invalid));
    await assert.rejects(validate({}, -1));
    if (title === "实退净重 kg") await assert.rejects(validate({}, 0));
  }
  const reversedReturnHtml = renderDetails({ ...returnDetail, kind: "reversal", payload: { ...returnDetail.payload, reason: "历史撤销原因" } });
  assert.match(reversedReturnHtml, /撤销记录/);
  assert.match(reversedReturnHtml, /历史撤销原因/);
  assert.doesNotMatch(reversedReturnHtml, forbiddenRaw);
  const receiptDetail: Document = {
    ...detailIssue, kind: "raw_in", payload: {
      ...detailIssue.payload, kind: "raw_in", orderNumber: "采购订单保留-123",
      snapshots: { ...detailIssue.payload.snapshots, party: snapshot("supplier", "供应单位甲") },
      lines: [{ ...issueRecord.payload.lines[0]!, unitPrice: "2000", priceUnit: "ton" }, { ...issueRecord.payload.lines[1]!, unitPrice: "3.5", priceUnit: "kg" }],
    },
  };
  const receiptHtml = renderDetails(receiptDetail);
  assert.match(receiptHtml, /ant-descriptions-bordered/);
  assert.doesNotMatch(receiptHtml, /overflow-x:auto|width:1730|width:1350|ant-card|ant-table-wrapper/);
  const receiptGroups = receiptHtml.match(/<section[^>]*>[\s\S]*?<\/section>/g) ?? [];
  assert.equal(receiptGroups.length, 2);
  const [firstReceiptGroup, secondReceiptGroup] = receiptGroups;
  assert.ok(firstReceiptGroup?.includes("入库明细 1") && firstReceiptGroup.includes("原料甲") && firstReceiptGroup.includes("批次甲") && firstReceiptGroup.includes("2000") && firstReceiptGroup.includes("元/吨"));
  assert.ok(secondReceiptGroup?.includes("入库明细 2") && secondReceiptGroup.includes("原料乙") && secondReceiptGroup.includes("批次乙") && secondReceiptGroup.includes("3.5") && secondReceiptGroup.includes("元/kg"));
  assert.ok(!firstReceiptGroup.includes("原料乙") && !secondReceiptGroup.includes("原料甲"));
  for (const group of receiptGroups) {
    assert.match(group, /ant-descriptions-bordered/);
    assert.doesNotMatch(group, />字段<|>值</);
    assert.equal(group.match(/class="[^"]*ant-descriptions-item-label\b/g)?.length, 13);
    assert.ok((group.match(/class="ant-descriptions-row"/g)?.length ?? 0) >= 5);
  }
  const { RawInDetailContent } = await import("../apps/web/src/RawInDetail");
  const receiptElement = RawInDetailContent({ document: receiptDetail });
  const receiptSections = React.Children.toArray(receiptElement.props.children).filter((node) => React.isValidElement(node) && node.type === "section");
  assert.equal(receiptSections.length, 2);
  for (const section of receiptSections) {
    assert.ok(React.isValidElement<{ children: ReactNode }>(section));
    const detail = React.Children.toArray(section.props.children).find((node) => React.isValidElement(node) && node.type === Descriptions);
    assert.ok(React.isValidElement<{ bordered: boolean; size: string; column: object; items: unknown[] }>(detail));
    assert.equal(detail.props.bordered, true);
    assert.equal(detail.props.size, "small");
    assert.deepEqual(detail.props.column, { xs: 1, md: 2 });
    assert.equal(detail.props.items.length, 13);
  }
  for (const heading of ["原料名称", "内部批次", "规格型号", "品种", "外部批号", "等级", "毛重 kg", "皮重 kg", "净重 kg", "数量", "原料单价", "价格单位", "折合元/kg"])
    assert.ok(receiptHtml.includes(`>${heading}<`), `missing receipt table heading ${heading}`);
  assert.match(receiptHtml, />0</);
  assert.match(receiptHtml, /—/);
  assert.doesNotMatch(receiptHtml, /货款|金额|筒管|押金|含税|税额|实收|432[,.]?100\.12|987[,.]?650\.34/);
  for (const value of ["购买原料订单编号", "采购订单保留-123", "原料单价", "2000", "3.5", "元/吨", "元/kg"])
    assert.ok(receiptHtml.includes(value));
  const maskedReceiptHtml = renderDetails(receiptDetail, ["raw:view"]);
  assert.doesNotMatch(maskedReceiptHtml, /原料单价|2000|3\.5|价格单位|折合元\/kg/);
  for (const group of maskedReceiptHtml.match(/<section[^>]*>[\s\S]*?<\/section>/g) ?? [])
    assert.equal(group.match(/class="[^"]*ant-descriptions-item-label\b/g)?.length, 10);
  const longReceiptSpec = "LONG-SPEC-".repeat(60);
  const longReceiptHtml = renderDetails({ ...receiptDetail, payload: { ...receiptDetail.payload,
    lines: [{ ...receiptDetail.payload.lines[0]!, spec: longReceiptSpec, gross: "0", tare: "0", weight: "0", quantity: "0", unitPrice: "0", grade: undefined }],
  } });
  assert.ok(longReceiptHtml.includes(longReceiptSpec));
  assert.match(longReceiptHtml, /white-space:pre-wrap;overflow-wrap:anywhere/);
  assert.doesNotMatch(longReceiptHtml, /overflow-x:auto|入库明细 2/);
  const longReceiptGroup = longReceiptHtml.match(/<section[^>]*>[\s\S]*?<\/section>/)?.[0];
  assert.ok(longReceiptGroup);
  assert.equal(longReceiptGroup.match(/class="[^"]*ant-descriptions-item-label\b/g)?.length, 13);
  assert.ok((longReceiptHtml.match(/>0</g)?.length ?? 0) >= 6);
  assert.match(longReceiptHtml, /—/);
  const saleDetail: Document = { ...detailIssue, kind: "shipment", payload: { ...detailIssue.payload, kind: "shipment" } };
  const saleHtml = renderDetails(saleDetail, ["warehouse:view", "price:view", "price:edit"]);
  assert.match(saleHtml, /货款|采购参考金额/);
  assert.match(saleHtml, /筒管应收押金/);
  assert.doesNotMatch(saleHtml, /税额 \/ 实收/);
  assert.match(saleHtml, /432,100\.12/);
  assert.match(saleHtml, /987,650\.34/);

  const returnPreference = preferenceKey(user.id, "columns", "documents:raw_return");
  const renderReturns = (records: Document[]) => {
    useStore.setState({ user: { ...user, permissions: ["raw:view"] } });
    useStore.getInitialState().user = useStore.getState().user;
    return renderToStaticMarkup(React.createElement(ConfigurableTable<Document>, {
      listKey: "documents:raw_return", rowKey: "id", dataSource: records, pagination: false, scroll: { x: 2100 },
      columns: rawReturnColumns(() => {}, () => React.createElement("span", null, "原有授权操作")),
    }));
  };
  const returnColumns = rawReturnColumns(() => {}, () => null);
  assert.ok(returnColumns.every((column) => !removedKeys.includes(String(column.key))));
  assert.equal(returnColumns.find((column) => column.key === "actions")?.fixed, "right");
  assert.equal(returnColumns.reduce((sum, column) => sum + Number(column.width), 0), 2100);
  let viewedReturn: string | undefined;
  const clickableActions = rawReturnColumns((id) => { viewedReturn = id; }, () => null).find((column) => column.key === "actions");
  assert.ok(clickableActions && "render" in clickableActions && clickableActions.render);
  const actionNode = clickableActions.render(undefined, returnDetail, 0);
  assert.ok(React.isValidElement<{ children?: ReactNode }>(actionNode));
  const viewButton = React.Children.toArray(actionNode.props.children).find((node) =>
    React.isValidElement<{ children?: ReactNode }>(node) && node.props.children === "查看",
  );
  assert.ok(React.isValidElement<{ onClick: () => void }>(viewButton));
  viewButton.props.onClick();
  assert.equal(viewedReturn, returnDetail.id);
  const returnListHtml = renderReturns([returnDetail]);
  for (const heading of ["业务日期", "实际退回时间", "仓库", "来源车间", "操作人员", "原料名称", "规格", "批次", "实退数量 / 件", "实退净重 kg", "备注", "操作"])
    assert.ok(returnListHtml.includes(`>${heading}<`), `missing return heading ${heading}`);
  for (const value of ["2026-12-11", "09:02:03", "原料仓甲", "车间甲", "操作员甲", "1. 原料甲", "2. 原料乙", "1. 规格甲", "2. 规格乙", "1. 批次甲", "2. 批次乙", "1. 0", "2. 2", "1. 1.250", "2. 2.500", "另 1 条明细", "业务备注甲", "原有授权操作"])
    assert.ok(returnListHtml.includes(value), `missing return data ${value}`);
  assert.equal(returnListHtml.match(/data-row-key="/g)?.length, 1);
  assert.doesNotMatch(returnListHtml, /987654321|99999|>单号<|>类型<|>明细数<|>状态<|已保存|领料人甲|纺丝部门|试生产用途/);
  assert.doesNotMatch(returnListHtml, forbiddenRaw);
  assert.match(returnListHtml, /查\s*看/);
  assert.match(returnListHtml, /ant-table-cell-fix-end/);
  assert.match(returnListHtml, /overflow-x:auto/);
  const emptyReturnHtml = renderReturns([{
    ...returnDetail, status: "draft",
    payload: { ...returnDetail.payload, businessDate: "", actualTime: undefined, operator: "", snapshots: undefined, notes: "", lines: [{ quantity: "0", weight: "0", priceUnit: "kg" }] },
  }]);
  assert.ok((emptyReturnHtml.match(/—/g)?.length ?? 0) >= 8);
  assert.ok((emptyReturnHtml.match(/>0</g)?.length ?? 0) >= 2);
  assert.match(emptyReturnHtml, /未完成（未登记库存）/);
  assert.doesNotMatch(emptyReturnHtml, /Invalid Date|undefined|>状态</);
  assert.match(renderReturns([{ ...returnDetail, status: "reversed" }]), /已撤销/);
  assert.match(renderReturns([{ ...returnDetail, status: "void" }]), /未完成记录已作废/);
  writePreference(returnPreference, { version: 1, order: [...removedKeys, "business_date", "notes"], hidden: ["status", "number", "notes"] });
  const returnMerged = mergeColumns(returnColumns.filter((column) => column.key !== "actions").map((column) => String(column.key)), readPreference(returnPreference));
  assert.ok(returnMerged.order.every((key) => !removedKeys.includes(key)));
  assert.deepEqual(returnMerged.hidden, ["notes"]);
  const oldReturnPreferenceHtml = renderReturns([returnDetail]);
  assert.doesNotMatch(oldReturnPreferenceHtml, /987654321|>单号<|>类型<|>明细数<|>状态<|>备注</);
  assert.match(oldReturnPreferenceHtml, />实际退回时间</);
  writePreference(returnPreference, { version: 1, order: ["weight", "batch", "business_date"], hidden: ["operator"] });
  const sortedReturnHtml = renderReturns([returnDetail]);
  assert.ok(sortedReturnHtml.indexOf(">实退净重 kg<") < sortedReturnHtml.indexOf(">批次<"));
  assert.ok(sortedReturnHtml.indexOf(">批次<") < sortedReturnHtml.indexOf(">业务日期<"));
  assert.doesNotMatch(sortedReturnHtml, />操作人员</);
  assert.match(sortedReturnHtml, /原有授权操作/);

  const description = rawIssueDescription(issueRecord);
  for (const value of ["2026-12-11 09:02:03", "车间甲", "批次甲", "批次乙", "另 1 个批次", "操作员甲"])
    assert.ok(description.includes(value), `missing source description ${value}`);
  assert.doesNotMatch(description, /HR-|987654321|issue-row|operator-id/);
  const sourceChoiceHtml = renderToStaticMarkup(React.createElement(Select, {
    value: issueRecord.id, options: [{ value: issueRecord.id, label: description }],
  }));
  assert.match(sourceChoiceHtml, /车间甲/);
  assert.match(sourceChoiceHtml, /批次甲/);
  assert.doesNotMatch(sourceChoiceHtml, /HR-|987654321|>issue-row</);
  const minimalSource = { ...issueRecord, payload: { ...issueRecord.payload, actualTime: undefined, businessDate: "", snapshots: undefined, operator: "", lines: [] } };
  assert.equal(rawIssueDescription(minimalSource), "查看原领料记录");
  assert.equal(rawIssueDescription({ ...minimalSource, payload: { ...minimalSource.payload, lines: [{ batch: "0", quantity: "0", weight: "0", priceUnit: "kg" }] } }), "0");

  const traceDocuments: Document[] = [receiptDetail, detailIssue, returnDetail,
    ...[receiptDetail, detailIssue, returnDetail].map((document): Document => ({ ...document, kind: "reversal" })),
  ];
  const traceData: TraceData = {
    lot: { id: "lot-internal-id", category: "raw", item_id: "item-internal-id", warehouse_id: "warehouse-internal-id", batch: "追溯原料批次", snapshot: { name: "追溯原料", quantity: "0", weight: "0", priceUnit: "kg" }, quantity: "0", weight: "0", origin_id: receiptDetail.id },
    origin: receiptDetail,
    movements: traceDocuments.map((doc, index) => ({
      id: `movement-internal-id-${index}`, document_id: `document-internal-id-${index}`, number: `SYS-MOV-${index}`,
      kind: doc.kind, business_date: "2026-12-11", quantity: index === 1 ? "-2" : "0", weight: index === 1 ? "-1.25" : "0",
      operator: "追溯操作员", snapshots: doc.payload.snapshots,
    })),
    materials: [{ issue_id: "issue-internal-id", issue_line: 1, weight: "2.500", number: "SYS-SOURCE", lines: issueRecord.payload.lines }],
  };
  const renderTrace = (data: TraceData, raw: boolean, account = user) => {
    useStore.setState({ user: account });
    useStore.getInitialState().user = account;
    return renderToStaticMarkup(React.createElement(TraceContents, { data, raw, onView: () => {} }));
  };
  const traceHtml = renderTrace(traceData, true);
  const visibleTrace = traceHtml.replace(/<[^>]*>/g, "");
  for (const label of ["原料名称", "外部批号", "采购订单编号", "入库净重 kg", "当前可用净重 kg", "领料人", "部门", "用途"])
    assert.ok(visibleTrace.includes(label), `missing batch or usage field ${label}`);
  assert.doesNotMatch(visibleTrace, /单号|HR-|SYS-MOV|SYS-SOURCE|internal-id|货款|押金|税额|实收/);
  for (const value of ["查看原始入库记录", "业务日期", "类型", "原料入库", "车间领料", "领料退回", "原料撤销记录", "原料仓甲", "车间甲", "追溯原料批次", "追溯操作员", "批次乙", "规格乙", "-2", "-1.25", "0", "查看记录", "查看原领料记录"])
    assert.ok(visibleTrace.includes(value), `missing raw trace field ${value}`);
  assert.match(traceHtml, /ant-table-cell-fix-end/);

  const selectedTraceIds: string[] = [];
  const traceTree = TraceContents({ data: traceData, raw: true, onView: (id) => selectedTraceIds.push(id) });
  const traceChildren = React.Children.toArray(traceTree.props.children);
  const traceTables = traceChildren.filter((node) => React.isValidElement(node) && node.type === ConfigurableTable);
  const [movementNode, materialNode] = traceTables;
  assert.ok(React.isValidElement<TableProps<TraceData["movements"][number]>>(movementNode));
  const movementAction = movementNode.props.columns?.find((column) => column.key === "actions");
  assert.ok(movementAction && "render" in movementAction && movementAction.render);
  for (const [index, movement] of traceData.movements.entries()) {
    const button = movementAction.render(undefined, movement, index);
    assert.ok(React.isValidElement<{ onClick: () => void }>(button));
    button.props.onClick();
  }
  assert.equal(movementAction.render(undefined, { ...traceData.movements[0]!, document_id: "" }, 0), "—");
  assert.ok(React.isValidElement<TableProps<TraceData["materials"][number]>>(materialNode));
  const sourceAction = materialNode.props.columns?.find((column) => column.key === "source");
  assert.ok(sourceAction && "render" in sourceAction && sourceAction.render);
  const sourceButton = sourceAction.render(undefined, traceData.materials[0]!, 0);
  assert.ok(React.isValidElement<{ onClick: () => void }>(sourceButton));
  sourceButton.props.onClick();
  assert.equal(sourceAction.render(undefined, { ...traceData.materials[0]!, issue_id: "" }, 0), "—");
  assert.deepEqual(selectedTraceIds, [...traceData.movements.map((movement) => movement.document_id), "issue-internal-id"]);
  const originButton = traceChildren[0];
  assert.ok(React.isValidElement<{ onClick: () => void }>(originButton));
  originButton.props.onClick();
  assert.equal(selectedTraceIds.at(-1), receiptDetail.id);
  const noAssociationHtml = renderTrace({ ...traceData, movements: [{ ...traceData.movements[0]!, document_id: "", operator: undefined, snapshots: undefined }], materials: [{ issue_id: "", issue_line: 0, weight: "0", number: "SYS-MISSING" }] }, true);
  assert.ok((noAssociationHtml.match(/—/g)?.length ?? 0) >= 5);
  assert.doesNotMatch(noAssociationHtml.replace(/<[^>]*>/g, ""), /SYS-MISSING|查看原领料记录|>查看记录</);
  for (const document of traceDocuments) {
    assert.doesNotMatch(documentDetailTitle(document, true), /HR-|987654321|operator-id/);
    const detail = renderToStaticMarkup(React.createElement(DocumentFields, { document, rawContext: true }));
    assert.doesNotMatch(detail, /货款|金额|押金|税额|实收|987654321|operator-id/);
  }
  assert.match(renderToStaticMarkup(React.createElement(DocumentFields, { document: receiptDetail, rawContext: true })), /采购订单保留-123/);
  assert.equal(documentDetailTitle(undefined, true), "原料记录 · 查看");
  const wrongType = renderToStaticMarkup(React.createElement(DocumentFields, { document: saleDetail, rawContext: true }));
  assert.match(wrongType, /此记录不属于原料业务/);
  assert.doesNotMatch(wrongType, /432|987|货款|押金|operator-id/);
  assert.equal(documentDetailTitle(saleDetail), "销售发货 · 查看");
  for (const category of ["product", "office"] as const) {
    const otherTrace = renderTrace({ ...traceData, lot: { ...traceData.lot, category } }, false);
    assert.match(otherTrace, />单号</);
    assert.match(otherTrace, /HR-SYS-MOV-0/);
    assert.match(otherTrace, /HR-SYS-SOURCE/);
  }

  const sharedTraceKey = preferenceKey(user.id, "columns", "trace:movements");
  const rawTraceKey = preferenceKey(user.id, "columns", "trace:movements:raw");
  const sharedSourceKey = preferenceKey(user.id, "columns", "trace:materials");
  const sharedTracePreference = { version: 1, order: ["weight", "number", "business_date", "kind", "quantity"], hidden: ["kind"] };
  const sharedSourcePreference = { version: 1, order: ["weight", "number", "issue_line"], hidden: ["issue_line"] };
  writePreference(sharedTraceKey, sharedTracePreference);
  writePreference(sharedSourceKey, sharedSourcePreference);
  const inheritedTrace = renderTrace(traceData, true);
  assert.ok(inheritedTrace.indexOf(">重量变动 kg<") < inheritedTrace.indexOf(">业务日期<"));
  assert.doesNotMatch(inheritedTrace, />类型<|>单号<|>原单行</);
  assert.equal(readPreference(rawTraceKey), null);
  assert.deepEqual(readPreference(sharedTraceKey), sharedTracePreference);
  assert.deepEqual(readPreference(sharedSourceKey), sharedSourcePreference);
  writePreference(rawTraceKey, { version: 1, order: ["operator", "business_date"], hidden: ["warehouse"] });
  const isolatedTrace = renderTrace(traceData, true);
  assert.ok(isolatedTrace.indexOf(">操作人员<") < isolatedTrace.indexOf(">业务日期<"));
  assert.doesNotMatch(isolatedTrace, />仓库</);
  const unaffectedOtherTrace = renderTrace(traceData, false);
  assert.match(unaffectedOtherTrace, />单号</);
  assert.doesNotMatch(unaffectedOtherTrace, />类型<|>原单行</);
  assert.deepEqual(readPreference(sharedTraceKey), sharedTracePreference);
  const otherAccountTrace = renderTrace(traceData, true, { ...user, id: "trace-other-account", permissions: ["raw:view"] });
  assert.match(otherAccountTrace, />仓库</);
  assert.match(otherAccountTrace, />类型</);
  assert.match(otherAccountTrace, />原单行</);

  assert.equal(Trace({ id: "lot-id", category: "raw", onClose: () => {} }).type, RawRecordDrawer);
  assert.notEqual(Trace({ id: "lot-id", category: "product", onClose: () => {} }).type, RawRecordDrawer);
  assert.notEqual(Trace({ id: "lot-id", category: "office", onClose: () => {} }).type, RawRecordDrawer);
  const directRaw = DocumentDetail({ id: returnDetail.id, rawContext: true, onClose: () => {} });
  assert.equal(directRaw.type, RawRecordDrawer);
  assert.equal(directRaw.props.rootId, returnDetail.id);
  assert.notEqual(DocumentDetail({ id: saleDetail.id, onClose: () => {} }).type, RawRecordDrawer);
  const stateFor = (record?: Document, error = "", loading = false): Parameters<typeof DocumentDetailBody>[0]["state"] => ({
    result: { data: record, error, loading, refresh: () => {} },
    attachments: { data: [{ id: "file-id", filename: "原料附件.txt", size: 1024 }], error: "", loading: false, refresh: () => {} },
    busy: false, error: "", run: async (fn, after) => { await fn(); after?.(); },
  });
  const beforeReceiptUser = useStore.getState().user;
  const receiptViewer = { ...user, permissions: ["raw:view", "price:edit"] };
  useStore.setState({ user: receiptViewer }); useStore.getInitialState().user = receiptViewer;
  let receiptViewPhase = 0;
  let receiptPageClosed = false;
  let receiptDrawer: ReturnType<typeof RawRecordDrawerView> | undefined;
  function ReceiptViewProbe() {
    const route = StockDocuments({ page: "raw-in" });
    assert.equal(typeof route.type, "function");
    const rendered: unknown = Reflect.apply(route.type, undefined, [route.props]);
    assert.ok(React.isValidElement<{ children: ReactNode }>(rendered));
    const children = React.Children.toArray(rendered.props.children);
    if (receiptViewPhase === 0) {
      const table = children.find((node) => React.isValidElement(node) && node.type === ConfigurableTable);
      assert.ok(React.isValidElement<TableProps<Document>>(table));
      const actions = table.props.columns?.find((column) => column.key === "actions");
      assert.ok(actions && "render" in actions && actions.render);
      const buttons = actions.render(undefined, receiptDetail, 0);
      assert.ok(React.isValidElement<{ children: ReactNode }>(buttons));
      const view = React.Children.toArray(buttons.props.children).find((node) =>
        React.isValidElement<{ children: ReactNode }>(node) && node.props.children === "查看",
      );
      assert.ok(React.isValidElement<{ onClick: () => void }>(view));
      receiptViewPhase = 1;
      view.props.onClick();
    } else if (receiptViewPhase === 1) {
      const viewer = children.find((node) => React.isValidElement(node) && node.type === DocumentDetail);
      assert.ok(React.isValidElement<{ id: string; rawContext: boolean; onClose: () => void }>(viewer));
      assert.equal(viewer.props.id, receiptDetail.id);
      assert.equal(viewer.props.rawContext, true);
      const drawer = DocumentDetail(viewer.props);
      assert.equal(drawer.type, RawRecordDrawer);
      assert.equal(drawer.props.rootId, receiptDetail.id);
      receiptDrawer = RawRecordDrawerView({
        title: documentDetailTitle(receiptDetail, true), onBack: () => {}, onClose: drawer.props.onClose,
        children: React.createElement(DocumentDetailBody, { id: receiptDetail.id, state: stateFor(receiptDetail), rawContext: true, onViewSource: () => {} }),
      });
      assert.equal(receiptDrawer.type, Drawer);
      assert.equal(receiptDrawer.props.placement ?? "right", "right");
      assert.equal(receiptDrawer.props.width, 1180);
      receiptViewPhase = 2;
      receiptDrawer.props.onClose();
    } else {
      assert.ok(!children.some((node) => React.isValidElement(node) && node.type === DocumentDetail));
      receiptPageClosed = true;
    }
    return null;
  }
  renderToStaticMarkup(React.createElement(App, null, React.createElement(ReceiptViewProbe)));
  assert.equal(receiptPageClosed, true);
  assert.ok(receiptDrawer);
  assert.equal(receiptDrawer.props.title.props.children[1].props.children, "原料入库 · 查看");
  const receiptDrawerBody = renderToStaticMarkup(receiptDrawer.props.children);
  for (const text of ["购买原料订单编号", "采购订单保留-123", "原料单价", "元/吨", "元/kg", "2000", "3.5", "原料名称", "内部批次"])
    assert.ok(receiptDrawerBody.includes(text), `missing drawer receipt field ${text}`);
  assert.doesNotMatch(receiptDrawerBody, /ant-modal|ant-drawer|role="dialog"|987654321|货款|押金|税额|实收/);
  useStore.setState({ user: { ...user, permissions: ["raw:view"] } });
  const maskedReceiptDrawer = renderToStaticMarkup(React.createElement(DocumentDetailBody, { id: receiptDetail.id, state: stateFor(receiptDetail), rawContext: true, onViewSource: () => {} }));
  assert.doesNotMatch(maskedReceiptDrawer, /原料单价|2000|3\.5|价格单位/);
  const failedReceiptDrawer = renderToStaticMarkup(React.createElement(DocumentDetailBody, { id: receiptDetail.id, state: stateFor(undefined, "原料入库查看加载失败"), rawContext: true, onViewSource: () => {} }));
  assert.match(failedReceiptDrawer, /原料入库查看加载失败/);
  assert.doesNotMatch(failedReceiptDrawer, /原料单价|2000|ant-modal/);
  useStore.setState({ user: beforeReceiptUser }); useStore.getInitialState().user = beforeReceiptUser;
  let drawerPath: readonly string[] = [];
  let drawerClosed = false;
  const frameFor = (children: ReactNode, rootId?: string) => RawRecordDrawerView({
    title: drawerPath.length ? "原料记录 · 查看" : "批次 · 流水与追溯",
    backLabel: rawRecordBackLabel(drawerPath, rootId),
    onBack: () => { drawerPath = previousRawRecord(drawerPath, rootId); },
    onClose: () => { drawerPath = []; drawerClosed = true; }, children,
  });
  const clickBack = (frame: ReturnType<typeof RawRecordDrawerView>) => {
    assert.ok(React.isValidElement<{ title: ReactNode }>(frame));
    const title = frame.props.title;
    assert.ok(React.isValidElement<{ children?: ReactNode }>(title));
    const button = React.Children.toArray(title.props.children).find((node) => React.isValidElement<{ onClick?: () => void }>(node) && node.props.onClick);
    assert.ok(React.isValidElement<{ onClick: () => void }>(button));
    button.props.onClick();
  };
  assert.equal(rawRecordBackLabel(drawerPath), undefined);
  drawerPath = openRawRecord(drawerPath, "detail-a");
  assert.equal(rawRecordBackLabel(drawerPath), "返回追溯");
  drawerPath = openRawRecord(drawerPath, "source-b");
  assert.equal(rawRecordBackLabel(drawerPath), "返回上一层");
  drawerPath = openRawRecord(drawerPath, "source-c");
  const samePath = openRawRecord(drawerPath, "source-c");
  assert.equal(samePath, drawerPath);
  assert.equal(openRawRecord(drawerPath, ""), drawerPath);
  assert.deepEqual(openRawRecord(drawerPath, "detail-a"), ["detail-a"]);
  for (const record of traceDocuments) {
    const body = React.createElement(DocumentDetailBody, { id: record.id, state: stateFor(record), rawContext: true, onViewSource: () => {} });
    const frame = frameFor(body);
    assert.equal(frame.type, Drawer);
    assert.equal(frame.props.open, true);
    const bodyHtml = renderToStaticMarkup(frame.props.children);
    assert.doesNotMatch(bodyHtml, /ant-drawer|ant-modal|role="dialog"|货款|押金|税额|实收/);
    assert.match(bodyHtml, /私有附件|原料附件/);
  }
  const failedFrame = frameFor(React.createElement(DocumentDetailBody, { id: "source-c", state: stateFor(undefined, "无此仓库数据权限"), rawContext: true, onViewSource: () => {} }));
  assert.match(renderToStaticMarkup(failedFrame.props.children), /无此仓库数据权限/);
  clickBack(failedFrame);
  assert.deepEqual(drawerPath, ["detail-a", "source-b"]);
  clickBack(frameFor(null));
  assert.deepEqual(drawerPath, ["detail-a"]);
  clickBack(frameFor(null));
  assert.deepEqual(drawerPath, []);
  assert.equal(rawRecordBackLabel(drawerPath), undefined);
  drawerPath = openRawRecord(drawerPath, "detail-a");
  frameFor(null).props.onClose();
  assert.equal(drawerClosed, true);
  assert.deepEqual(drawerPath, []);
  assert.equal(rawRecordBackLabel([]), undefined);
  drawerPath = ["root-return"];
  assert.equal(rawRecordBackLabel(drawerPath, "root-return"), undefined);
  assert.equal(previousRawRecord(drawerPath, "root-return"), drawerPath);
  drawerPath = openRawRecord(drawerPath, "original-issue");
  assert.equal(rawRecordBackLabel(drawerPath, "root-return"), "返回上一层");
  clickBack(frameFor(null, "root-return"));
  assert.deepEqual(drawerPath, ["root-return"]);

  useStore.setState({ user: { ...user, permissions: ["raw:view", "attachments:view"] } });
  const readOnlyBody = renderToStaticMarkup(React.createElement(DocumentDetailBody, { id: detailIssue.id, state: stateFor(detailIssue), rawContext: true, onViewSource: () => {} }));
  assert.match(readOnlyBody, /原料附件.txt|下载/);
  assert.doesNotMatch(readOnlyBody, /上传附件/);
  useStore.setState({ user: { ...user, permissions: ["raw:view", "attachments:view", "attachments:create"] } });
  assert.match(renderToStaticMarkup(React.createElement(DocumentDetailBody, { id: detailIssue.id, state: stateFor(detailIssue), rawContext: true, onViewSource: () => {} })), /上传附件/);

  const { api } = await import("../apps/web/src/api");
  const originalFetch = globalThis.fetch;
  const originalToken = useStore.getState().token;
  const requests: { path: string; authorization: string | null; signal?: AbortSignal | null }[] = [];
  let finishSlow: ((response: Response) => void) | undefined;
  useStore.setState({ token: "drawer-test-token", user });
  globalThis.fetch = async (input, options) => {
    const requestPath = String(input);
    requests.push({ path: requestPath, authorization: new Headers(options?.headers).get("Authorization"), signal: options?.signal });
    if (requestPath.endsWith("slow-source")) return new Promise<Response>((resolve, reject) => {
      finishSlow = resolve;
      options?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
    if (requestPath.endsWith("denied-source")) return new Response(JSON.stringify({ message: "无此仓库数据权限" }), { status: 403 });
    return new Response(JSON.stringify(requestPath.includes("/inventory/lot/") ? traceData : detailIssue));
  };
  try {
    const retainedTrace = await api<TraceData>("/inventory/lot/lot-id");
    const controller = new AbortController();
    const pending = api<Document>("/documents/slow-source", { signal: controller.signal });
    const rejected = assert.rejects(pending, { name: "AbortError" });
    controller.abort();
    const currentDocument = await api<Document>("/documents/current-source");
    await rejected;
    finishSlow?.(new Response(JSON.stringify(returnDetail)));
    assert.equal(currentDocument.id, detailIssue.id);
    assert.equal(retainedTrace.lot.batch, traceData.lot.batch);
    await assert.rejects(api("/documents/denied-source"), /无此仓库数据权限/);
    assert.equal(requests.filter((request) => request.path.includes("/inventory/lot/")).length, 1);
    assert.equal(requests.find((request) => request.path.endsWith("slow-source"))?.signal?.aborted, true);
    assert.ok(requests.every((request) => request.authorization === "Bearer drawer-test-token"));
  } finally {
    globalThis.fetch = originalFetch;
    useStore.setState({ token: originalToken });
  }
  const { DocumentEditor, shipmentDescription, ShipmentTubeFields, shipmentTubes, hasTubeInput,
    shipmentAvailability, shipmentStockError } = await import("../apps/web/src/DocumentEditor");
  const shipmentUser = { ...user, permissions: ["warehouse:view", "warehouse:create", "warehouse:edit", "price:view"] };
  useStore.setState({ user: shipmentUser });
  useStore.getInitialState().user = shipmentUser;
  const shipmentPage = renderToStaticMarkup(React.createElement(App, null, React.createElement(StockDocuments, { page: "outbound" })));
  assert.match(shipmentPage, /出库登记|新增销售发货|客户退货/);
  assert.match(shipmentPage, /批次、订单或备注/);
  assert.doesNotMatch(shipmentPage, /单号|HR-/);
  const shipmentRecord: Document = {
    ...saleDetail,
    id: "11111111-1111-4111-8111-111111111111", number: "SYS-SHIPMENT-987654321",
    created_by: "22222222-2222-4222-8222-222222222222", created_by_name: "销售录入员",
    payload: {
      ...saleDetail.payload, orderNumber: "客户订单-2026-123", waybill: "物流运单-456", total: "123.45",
      materials: [],
      snapshots: { ...saleDetail.payload.snapshots, party: snapshot("customer", "真实销售客户"), item0: snapshot("product", "销售货品") },
      lines: [{ itemId: "33333333-3333-4333-8333-333333333333", itemName: "销售货品", batch: "业务批次-789", quantity: "2", weight: "3", priceUnit: "piece" }],
    },
  };
  const combinedShipment: Document = {
    ...shipmentRecord,
    payload: {
      ...shipmentRecord.payload,
      total: "1720.00",
      lines: [
        { ...shipmentRecord.payload.lines[0]!, quantity: "12", weight: "120.125", unitPrice: "80" },
        { ...shipmentRecord.payload.lines[0]!, batch: "第二批次", quantity: "8", weight: "80", unitPrice: "95" },
      ],
    },
  };
  const combinedDetail = renderToStaticMarkup(React.createElement(DocumentDetailBody, {
    id: combinedShipment.id, state: stateFor(combinedShipment), onViewSource: () => {},
  }));
  assert.match(combinedDetail, /单价[\s\S]*货款小计/);
  assert.match(combinedDetail, /80 元\/件[\s\S]*货款小计[\s\S]*¥ 960\.00/);
  assert.match(combinedDetail, /95 元\/件[\s\S]*货款小计[\s\S]*¥ 760\.00/);
  const weightedDetail = renderToStaticMarkup(React.createElement(DocumentFields, {
    document: { ...shipmentRecord, payload: { ...shipmentRecord.payload, freightMethod: "collect", freightAmount: "23.45",
      lines: [{ ...shipmentRecord.payload.lines[0]!, weight: "2.01", unitPrice: "1.50", priceUnit: "kg" }] } },
  }));
  assert.match(weightedDetail, /到付[\s\S]*23\.45[\s\S]*1\.50 元\/kg[\s\S]*货款小计[\s\S]*3\.02/);
  const shipmentDetailGroups = detailGroups(DocumentFields({ document: combinedShipment }).props.children);
  const summaryItems = detailItems(shipmentDetailGroups.at(-1));
  assert.deepEqual(summaryItems.map((item) => [item.label, item.children]), [["数量", "20"], ["净重 kg", "200.125"], ["货款合计", "¥ 1,720.00"]]);
  assert.doesNotMatch(combinedDetail, /ant-table-wrapper|overflow-x:auto/);
  for (const outstanding of ["520.00", "0.00"]) {
    const financeDetail = renderToStaticMarkup(React.createElement(DocumentDetailBody, {
      id: combinedShipment.id, state: stateFor(combinedShipment), onViewSource: () => {}, shipmentOutstanding: outstanding,
    }));
    assert.match(financeDetail, /货款合计[\s\S]*1,720\.00/);
    const footer = detailItems(detailGroups(DocumentFields({ document: combinedShipment, shipmentOutstanding: outstanding }).props.children).at(-1));
    assert.equal(footer.find((item) => item.key === "outstanding")?.children, `¥ ${outstanding}`);
  }
  for (const [kind, sourceKind, subtotal] of [
    ["shipment", "shipment", "¥ 3.02"],
    ["shipment_return", "shipment_return", "¥ -3.02"],
    ["reversal", "shipment", "¥ -3.02"],
    ["reversal", "shipment_return", "¥ 3.02"],
  ] as const) {
    const detail = renderToStaticMarkup(React.createElement(DocumentFields, {
      document: { ...shipmentRecord, kind, payload: {
        ...shipmentRecord.payload, kind: sourceKind,
        lines: [{ ...shipmentRecord.payload.lines[0]!, quantity: "3", unitPrice: "1.005" }],
      } },
    }));
    assert.ok(detail.replace(/<[^>]+>/g, "").includes(subtotal), `wrong subtotal for ${kind} of ${sourceKind}`);
  }
  const hiddenShipment = /SYS-SHIPMENT-|11111111-1111-4111-8111-111111111111|22222222-2222-4222-8222-222222222222|33333333-3333-4333-8333-333333333333|HR-|录入人员 ID|>单号</;
  for (const kind of ["shipment", "shipment_return"] as const) {
    const record: Document = { ...shipmentRecord, kind, payload: { ...shipmentRecord.payload, kind, sourceId: kind === "shipment_return" ? shipmentRecord.id : undefined } };
    const listKey = `documents:${kind}`;
    const key = preferenceKey(user.id, "columns", listKey);
    writePreference(key, { version: 1, order: ["number", "total", "business_date", "party", "kind", "lineCount", "status"], hidden: ["number", "lineCount"] });
    let viewed: string | undefined;
    const columns = shipmentColumns((id) => { viewed = id; }, (draft) => React.createElement(DraftDocumentActions, {
      record: draft, module: "warehouse", onEdit: () => {}, onVoid: async () => {},
    }));
    assert.ok(columns.every((column) => column.key !== "number"));
    const merged = mergeColumns(columns.filter((column) => !column.hidden && column.key !== "actions").map((column) => String(column.key)), readPreference(key));
    assert.deepEqual(merged.order, ["total", "business_date", "party", "kind", "lineCount", "status"]);
    assert.deepEqual(merged.hidden, ["lineCount"]);
    const list = renderToStaticMarkup(React.createElement(ConfigurableTable<Document>, {
      listKey, rowKey: "id", dataSource: [record], columns, pagination: false, scroll: { x: 950 },
    }));
    // React's row key is an internal identifier, never a displayed cell or label.
    const visibleList = list.replace(/data-row-key="[^"]*"/g, "");
    assert.doesNotMatch(visibleList, hiddenShipment);
    assert.match(visibleList, /真实销售客户|123\.45/);
    assert.doesNotMatch(visibleList, />明细数</);
    assert.ok(list.indexOf(">货款<") < list.indexOf(">业务日期<"));
    assert.match(list, /ant-table-cell-fix-end/);
    const actions = columns.find((column) => column.key === "actions");
    assert.ok(actions && "render" in actions && actions.render);
    const row = actions.render(undefined, record, 0);
    assert.ok(React.isValidElement<{ children: ReactNode }>(row));
    const view = React.Children.toArray(row.props.children).find((node) => React.isValidElement<{ children: ReactNode }>(node) && node.props.children === "查看");
    assert.ok(React.isValidElement<{ onClick: () => void }>(view));
    view.props.onClick();
    assert.equal(viewed, record.id);
    const detail = renderToStaticMarkup(React.createElement(DocumentDetailBody, {
      id: viewed, state: stateFor(record), onViewSource: () => {},
    }));
    for (const text of ["物流运单-456", "业务批次-789", "真实销售客户", "货款合计", "123.45", "销售录入员", "销售货品"])
      assert.ok(detail.includes(text), `missing shipment detail business field ${text}`);
    assert.doesNotMatch(detail, /客户订单-2026-123/);
    assert.doesNotMatch(detail, hiddenShipment);
    const fields = DocumentFields({ document: record });
    const [baseInformation] = React.Children.toArray(fields.props.children);
    assert.ok(React.isValidElement<{ style?: React.CSSProperties }>(baseInformation) && baseInformation.type === Descriptions);
    assert.equal(baseInformation.props.style?.marginBottom, "var(--ant-margin, 16px)");
    const recordGroups = detailGroups(fields.props.children);
    assert.equal(recordGroups.length, record.payload.lines.length + 1);
    assert.ok(detailItems(recordGroups[0]).some((item) => item.key === "batch" && item.children === record.payload.lines[0]?.batch));
    assert.match(detail, /ant-descriptions[^>]*style="margin-bottom:var\(--ant-margin, 16px\)"/);
    assert.doesNotMatch(detail, /ant-table-wrapper|overflow-x:auto/);
    const missingNames = renderToStaticMarkup(React.createElement(DocumentFields, {
      document: { ...record, created_by_name: undefined, payload: { ...record.payload, snapshots: undefined, lines: record.payload.lines.map((line) => ({ ...line, itemName: undefined })) } },
    }));
    assert.doesNotMatch(missingNames, hiddenShipment);
    assert.equal(documentDetailTitle(record), `${kind === "shipment" ? "销售发货" : "客户退货"} · 查看`);
    assert.equal(documentDetailTitle(undefined, false, kind), `${kind === "shipment" ? "销售发货" : "客户退货"} · 查看`);
    assert.doesNotMatch(renderToStaticMarkup(React.createElement(DocumentDetailBody, {
      id: record.id, state: stateFor(undefined, "", true), onViewSource: () => {},
    })), hiddenShipment);
    if (kind === "shipment_return") {
      const tree = DocumentFields({ document: record, onViewSource: (id) => { viewed = id; } });
      const descriptions = React.Children.toArray(tree.props.children)[0];
      assert.ok(React.isValidElement<{ items: { key: string; children: ReactNode }[] }>(descriptions));
      const source = descriptions.props.items.find((item) => item.key === "source");
      assert.ok(source && React.isValidElement<{ onClick: () => void }>(source.children));
      viewed = undefined;
      source.children.props.onClick();
      assert.equal(viewed, shipmentRecord.id);
      assert.match(detail, /查看原发货记录/);
    }
    for (const editable of [false, true]) {
      useStore.setState({ user: { ...user, permissions: ["warehouse:view", ...(editable ? ["warehouse:edit"] : [])] } });
      for (const status of ["draft", "posted", "reversed", "void"] as const) {
        const html = renderToStaticMarkup(React.createElement(DraftDocumentActions, {
          record: { ...record, status }, module: "warehouse", onEdit: () => {}, onVoid: async () => {},
        }));
        assert.equal(/编\s*辑/.test(html), editable && status === "draft");
        assert.equal(/作\s*废/.test(html), editable && status === "draft");
      }
    }
    useStore.setState({ user: { ...user, permissions: ["warehouse:view"] } });
    const restrictedColumns = shipmentColumns(() => {}, () => null);
    assert.equal(restrictedColumns.find((column) => column.key === "total")?.hidden, true);
    useStore.setState({ user: shipmentUser });
  }
  const sourceDescription = shipmentDescription(shipmentRecord);
  for (const text of ["2026-12-11", "真实销售客户", "业务批次-789"]) assert.ok(sourceDescription.includes(text));
  const sourceSelect = renderToStaticMarkup(React.createElement(Select, {
    value: shipmentRecord.id, options: [{ value: shipmentRecord.id, label: sourceDescription }],
  }));
  assert.doesNotMatch(sourceSelect, hiddenShipment);
  assert.match(sourceSelect, /真实销售客户/);
  function ReturnEditorBody() {
    const modal = DocumentEditor({
      kind: "shipment_return",
      existing: { ...shipmentRecord, kind: "shipment_return", payload: { ...shipmentRecord.payload, kind: "shipment_return", sourceId: shipmentRecord.id } },
      onClose: () => {}, onSaved: () => {},
    });
    // Render the actual form without the portal, which SSR deliberately omits.
    return modal.props.children;
  }
  const unloadedReturnEditor = renderToStaticMarkup(React.createElement(App, null, React.createElement(ReturnEditorBody)));
  assert.match(unloadedReturnEditor, /原发货记录|请选择原发货记录/);
  assert.doesNotMatch(unloadedReturnEditor, hiddenShipment);
  assert.equal(shipmentDescription({ ...shipmentRecord, payload: { ...shipmentRecord.payload, businessDate: "", snapshots: undefined, lines: [] } }), "查看原发货记录");
  assert.match(documentDetailTitle({ ...shipmentRecord, kind: "office_out", payload: { ...shipmentRecord.payload, kind: "office_out" } }), /HR-SYS-SHIPMENT-987654321/);
  const officeFields = DocumentFields({ document: { ...shipmentRecord, kind: "office_out", payload: { ...shipmentRecord.payload, kind: "office_out" } } });
  const officeInformation = React.Children.toArray(officeFields.props.children)[0];
  assert.ok(React.isValidElement<{ style?: React.CSSProperties }>(officeInformation));
  assert.equal(officeInformation.props.style, undefined);
  const removedShipmentFields = /单据类型|>状态<|发货状态|最近核验人员|最近核验时间|销售订单编号|税额 \/ 实收|实收以财务核销为准/;
  for (const fulfillment of [
    { state: "verified" as const, verifiedBy: "reviewer-id", verifiedName: "真实核验人", verifiedAt: "2026-12-11T02:03:04Z" },
    { state: "pending" as const },
    { state: "needs_review" as const, verifiedName: "此前核验人", verifiedAt: "2026-12-10T02:03:04Z" },
    undefined,
  ] as const) {
    const record: Document = { ...shipmentRecord, status: "posted", payload: { ...shipmentRecord.payload, fulfillment } };
    const html = renderToStaticMarkup(React.createElement(DocumentDetailBody, { id: record.id, state: stateFor(record), onViewSource: () => {} }));
    assert.doesNotMatch(html, removedShipmentFields);
    assert.doesNotMatch(html, /真实核验人|此前核验人|待发货|已发货|已过账/);
    assert.match(html, /物流运单-456/);
  }
  for (const logistics of [{}, { logisticsId: "carrier-only" }, { waybill: "—", vehicle: "待定" },
    { logisticsId: "historical-carrier", waybill: "历史运单123", vehicle: "真实车牌" }]) {
    const record: Document = { ...shipmentRecord, status: "posted", payload: { ...shipmentRecord.payload,
      logisticsId: undefined, waybill: undefined, vehicle: undefined, fulfillment: undefined, ...logistics } };
    const html = renderToStaticMarkup(React.createElement(DocumentFields, { document: record }));
    assert.doesNotMatch(html, removedShipmentFields);
    if (logistics.waybill) assert.ok(html.includes(logistics.waybill));
  }
  for (const status of ["draft", "reversed", "void"] as const) {
    const html = renderToStaticMarkup(React.createElement(DocumentFields, { document: { ...shipmentRecord, status,
      payload: { ...shipmentRecord.payload, fulfillment: { state: "verified" } } } }));
    assert.doesNotMatch(html, removedShipmentFields);
    assert.doesNotMatch(html, /待发货|已发货|已过账|历史未完成|已作废|已撤销/);
  }
  const reversedShipment = renderToStaticMarkup(React.createElement(DocumentFields, { document: { ...shipmentRecord, kind: "reversal", status: "posted" } }));
  assert.doesNotMatch(reversedShipment, removedShipmentFields);
  const unchangedReturn = renderToStaticMarkup(React.createElement(DocumentFields, { document: { ...shipmentRecord, kind: "shipment_return",
    payload: { ...shipmentRecord.payload, kind: "shipment_return", fulfillment: { state: "verified" } } } }));
  assert.doesNotMatch(unchangedReturn, removedShipmentFields);
  const { warehouseRecordColumns, productInventoryColumns, WarehouseRecordActions, fulfillmentLabel, ShipmentVerification,
    warehouseRecordsQuery, warehouseRecordKind, WarehouseRecords, ProductInventory, currentOutboundLot } = await import("../apps/web/src/WarehouseRecords");
  const warehouseUser = { ...user, permissions: ["warehouse:view", "warehouse:create", "warehouse:edit", "warehouse:post", "warehouse:reverse", "price:view", "price:edit"] };
  useStore.setState({ user: warehouseUser }); useStore.getInitialState().user = warehouseUser;
  const inboundColumns = warehouseRecordColumns("inbound", () => "入库操作");
  assert.ok(inboundColumns.findIndex((column) => column.key === "grade") < inboundColumns.findIndex((column) => column.key === "lotNumber"));
  assert.equal(inboundColumns.find((column) => column.key === "lotNumber")?.title, "每件筒管数量");
  const outboundColumns = warehouseRecordColumns("outbound", () => "出库操作");
  for (const columns of [inboundColumns, outboundColumns]) {
    assert.ok(columns.findIndex((column) => column.key === "item") < columns.findIndex((column) => column.key === "actualTime"));
    assert.ok(columns.findIndex((column) => column.key === "weight") < columns.findIndex((column) => column.key === "business_date"));
    assert.equal(columns.find((column) => column.key === "actions")?.fixed, "right");
    assert.ok(columns.every((column) => column.key !== "number"));
  }
  const recordKey = preferenceKey(user.id, "columns", "warehouse:records:shipment");
  values.delete(recordKey);
  writePreference(preferenceKey(user.id, "columns", "documents:shipment"), { version: 1, order: ["batch", "quantity", "spec"], hidden: ["spec"] });
  const transactionRecord = { ...shipmentRecord, payload: { ...shipmentRecord.payload,
    lines: [{ ...shipmentRecord.payload.lines[0]!, quantity: "2", weight: "15" }, { ...shipmentRecord.payload.lines[0]!, batch: "另一真实批次", quantity: "3", weight: "22" }],
  } };
  const transactionTable = renderToStaticMarkup(React.createElement(ConfigurableTable<Document>, {
    listKey: "warehouse:records:shipment", fallbackListKey: "documents:shipment", rowKey: "id",
    dataSource: [transactionRecord], columns: outboundColumns, pagination: false, scroll: { x: 3300 },
  }));
  assert.ok(transactionTable.indexOf(">本次批次<") < transactionTable.indexOf(">本次件数<"));
  assert.doesNotMatch(transactionTable, />规格<|HR-|SYS-|库存件数|库存净重|结存/);
  for (const text of ["组合出库", "业务批次-789", "另一真实批次", "1. 2", "2. 3", "1. 15", "2. 22"]) assert.ok(transactionTable.includes(text), text);
  assert.equal(warehouseRecordKind("inbound", "shipment"), "production");
  assert.equal(warehouseRecordKind("inbound", "return_in"), "return_in");
  assert.equal(warehouseRecordKind("inbound", "opening"), "opening");
  assert.equal(warehouseRecordKind("outbound", "shipment_return"), "shipment_return");
  const recordQuery = new URL(warehouseRecordsQuery("outbound", new URLSearchParams("kind=shipment&page=2&status=draft&q=批次&record=some-id"), "2026-12-01", "2026-12-11"), "http://local.invalid");
  assert.equal(recordQuery.pathname, "/documents"); assert.equal(recordQuery.searchParams.get("kind"), "shipment");
  assert.equal(recordQuery.searchParams.get("page"), "2"); assert.equal(recordQuery.searchParams.get("status"), "draft");
  assert.equal(recordQuery.searchParams.get("start"), "2026-12-01"); assert.equal(recordQuery.searchParams.get("end"), "2026-12-11");
  assert.ok(!recordQuery.searchParams.has("record"));
  assert.equal(new URL(warehouseRecordsQuery("inbound", new URLSearchParams("page=-2"), "2026-12-01", "2026-12-11"), "http://local.invalid").searchParams.get("page"), "1");
  for (const page of ["inbound", "outbound"]) {
    const pageHtml = renderToStaticMarkup(React.createElement(App, null, React.createElement(StockDocuments, { page })));
    assert.match(pageHtml, /逐笔记录本次业务量|按业务日期筛选/);
    assert.doesNotMatch(pageHtml, /共享成品批次|当前余额|库存件数|库存净重|结存|新增销售发货|保存草稿|HR-|>单号<|已过账/);
    if (page === "outbound") {
      assert.doesNotMatch(pageHtml, /去库存选择批次出库|新增生产入库/);
      assert.match(pageHtml, /anticon-export|anticon-rollback|客户退货/);
    } else {
      assert.match(pageHtml, /新增生产入库/);
      assert.match(pageHtml, /退货入库/);
      assert.doesNotMatch(pageHtml, /期初入库/);
    }
  }
  function ReturnInboundForm() {
    return DocumentEditor({ kind: "return_in", onClose: () => {}, onSaved: () => {} }).props.children;
  }
  const returnInboundForm = renderToStaticMarkup(React.createElement(App, null, React.createElement(ReturnInboundForm)));
  assert.match(returnInboundForm, /关联发货单（可选）[\s\S]*带入发货明细/);
  assert.match(returnInboundForm, /品种[\s\S]*等级[\s\S]*每件筒管数量/);
  assert.match(returnInboundForm, /ant-form-item-required"[^>]*title="每件筒管数量"/);
  assert.doesNotMatch(returnInboundForm, /外部批号/);
  const returnInbound: Document = { ...combinedShipment, kind: "return_in", payload: {
    ...combinedShipment.payload, kind: "return_in", returnShipmentId: shipmentRecord.id,
  } };
  assert.equal(documentDetailTitle(returnInbound), "退货入库 · 查看");
  const returnInboundDetail = renderToStaticMarkup(React.createElement(DocumentFields, {
    document: returnInbound, onViewSource: () => {},
  }));
  assert.match(returnInboundDetail, /查看关联发货单/);
  assert.match(returnInboundDetail, /ant-descriptions-bordered[\s\S]*单据类型[\s\S]*退货入库/);
  assert.match(returnInboundDetail, /等级[\s\S]*每件筒管数量/);
  assert.doesNotMatch(returnInboundDetail, /外部批号/);
  assert.doesNotMatch(returnInboundDetail, /关联原料|销售货款|采购参考金额/);
  assert.match(returnInboundDetail, /入库明细 1[\s\S]*入库明细 2/);
  assert.doesNotMatch(returnInboundDetail, /ant-table-wrapper|overflow-x:auto/);
  const inboundFooter = detailItems(detailGroups(ProductionDetailContent({ document: returnInbound }).props.children).at(-1));
  assert.deepEqual(inboundFooter.map((item) => [item.label, item.children]), [["入库件数", "20"], ["净重 kg", "200.125"]]);
  const inventoryHtml = renderToStaticMarkup(React.createElement(App, null, React.createElement(ProductInventory)));
  assert.doesNotMatch(inventoryHtml, /批次明细|汇总查看|ant-segmented/);
  assert.match(inventoryHtml, /选择仓库[\s\S]*选择成品名称[\s\S]*请输入规格型号/);
  assert.match(inventoryHtml, /成品种类[\s\S]*结存批次数[\s\S]*结存件数[\s\S]*结存净重 kg[\s\S]*内部批次/);
  assert.match(inventoryHtml, /成品批次与仓库结存汇总|结存件数|结存净重/);
  const currentStock = { ...productionTrace.lot, quantity: "5", weight: "63" };
  const availableLot = { ...currentStock, quantity: "16", weight: "400" };
  assert.equal(shipmentStockError(availableLot, "quantity", 12), undefined);
  assert.match(shipmentStockError(availableLot, "weight", 500) ?? "", /400 kg/);
  assert.match(shipmentStockError(availableLot, "quantity", 17) ?? "", /16 件/);
  assert.equal(shipmentStockError(availableLot, "quantity", "16"), undefined);
  assert.equal(shipmentStockError(availableLot, "weight", "400.000"), undefined);
  assert.ok(shipmentStockError(availableLot, "weight", 400.001));
  assert.ok(shipmentStockError(availableLot, "quantity", 0));
  assert.ok(shipmentStockError(availableLot, "weight", 0));
  const previousShipment: Document = { ...shipmentRecord, status: "posted", payload: { ...shipmentRecord.payload,
    lines: [{ ...shipmentRecord.payload.lines[0]!, lotId: availableLot.id, quantity: "2", weight: "0.2" }] } };
  const restored = shipmentAvailability({ ...availableLot, weight: "0.1" }, previousShipment);
  assert.equal(restored.quantity, "18");
  assert.equal(restored.weight, "0.300");
  assert.equal(shipmentAvailability(availableLot, { ...previousShipment, status: "draft" }), availableLot);
  assert.equal(shipmentAvailability({ ...availableLot, id: "other" }, previousShipment).quantity, "16");
  const openedHistory: string[] = [];
  let selectedLot = "";
  const stockColumns = productInventoryColumns((lot, direction) => { openedHistory.push(`${lot.id}:${direction}`); }, (lot) => { selectedLot = lot.id; });
  const stockTable = renderToStaticMarkup(React.createElement(ConfigurableTable<typeof currentStock>, {
    listKey: "inventory:product", rowKey: "id", dataSource: [currentStock], columns: stockColumns, pagination: false,
  }));
  assert.match(stockTable, /结存件数|结存净重/); assert.match(stockTable, />5</); assert.match(stockTable, />63</);
  assert.doesNotMatch(stockTable, /本次件数|本次净重|已过账|HR-/);
  const stockAction = stockColumns.find((column) => column.key === "actions")!.render!(null, currentStock, 0);
  assert.ok(React.isValidElement<{ children: React.ReactNode[] }>(stockAction));
  const [inboundHistory, outboundHistory, outboundAction] = React.Children.toArray(stockAction.props.children);
  for (const entry of [inboundHistory, outboundHistory]) {
    assert.ok(React.isValidElement<{ onClick: () => void }>(entry));
    entry.props.onClick();
  }
  assert.deepEqual(openedHistory, [`${currentStock.id}:inbound`, `${currentStock.id}:outbound`]);
  assert.ok(React.isValidElement<{ onClick: () => void }>(outboundAction)); outboundAction.props.onClick(); assert.equal(selectedLot, currentStock.id);
  const previousFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: string | URL | Request) => {
      assert.equal(String(input), `/api/inventory/lot/${currentStock.id}/records`);
      return new Response(JSON.stringify({ lot: currentStock }), { status: 200 });
    }) as typeof fetch;
    assert.equal((await currentOutboundLot(currentStock.id)).quantity, "5");
    globalThis.fetch = (async () => new Response(JSON.stringify({ lot: { ...currentStock, quantity: "0" } }), { status: 200 })) as typeof fetch;
    await assert.rejects(() => currentOutboundLot(currentStock.id), /当前库存|历史余额/);
  } finally { globalThis.fetch = previousFetch; }
  const warehouseSource = readFileSync("apps/web/src/WarehouseRecords.tsx", "utf8");
  const warehouseAst = ts.createSourceFile("WarehouseRecords", warehouseSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const functionSource = (name: string) => {
    const node = warehouseAst.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(node && ts.isFunctionDeclaration(node) && node.body);
    return node.body.getText(warehouseAst);
  };
  const recordsComponentSource = functionSource("WarehouseRecords");
  const inventoryComponentSource = functionSource("ProductInventory");
  assert.doesNotMatch(recordsComponentSource, /\/inventory|ProductInventory|productInventoryColumns|ProductBatch|quantity\}/);
  assert.match(recordsComponentSource, /warehouseRecordsQuery\(page, params, start, end\)/);
  assert.match(recordsComponentSource, /useResource<Page<Document>>\(path\)/);
  assert.equal((inventoryComponentSource.match(/\/inventory\/product\?/g) ?? []).length, 1);
  assert.match(inventoryComponentSource, /end, warehouseId, itemId/);
  assert.doesNotMatch(inventoryComponentSource, /navigate\(/);
  assert.match(inventoryComponentSource, /setEditor\(\{ kind: "shipment", combination: true \}\)/);
  assert.doesNotMatch(warehouseSource, /WarehouseBatches|product\/batches|warehouse:product-batches/);
  assert.match(stockSource, /<WarehouseRecords page=\{page\}/);
  assert.match(stockSource, /category === "product" \? <ProductInventory/);
  assert.match(recordsComponentSource, /rawContext=\{false\}/);
  assert.doesNotMatch(recordsComponentSource, /<DocumentDetail|<Drawer/);
  assert.doesNotMatch(recordsComponentSource, /去库存选择批次出库|>组合出库</);
  assert.match(recordsComponentSource, /setEditor\(\{ kind: "shipment", combination: true \}\)/);
  assert.match(recordsComponentSource, /setEditor\(\{ kind: "shipment_return" \}\)/);
  assert.match(recordsComponentSource, /screens.md === false/);
  for (const page of ["inbound", "outbound"] as const) {
    assert.equal(warehouseRecordColumns(page, () => null).find((column) => column.key === "actions")?.width, 300);
    const compact = warehouseRecordColumns(page, () => null, true).find((column) => column.key === "actions");
    assert.equal(compact?.width, 180); assert.equal(compact?.fixed, "right");
  }
  const originalHref = useStore.getState().href;
  useStore.getInitialState().href = "/outbound?kind=shipment_return&page=2&q=退货&record=return-record";
  let recordPage: React.ReactElement<{ children: React.ReactNode[] }> | undefined;
  function RecordPageProbe() {
    recordPage = WarehouseRecords({ page: "outbound" });
    return null;
  }
  renderToStaticMarkup(React.createElement(App, null, React.createElement(RecordPageProbe)));
  assert.ok(recordPage);
  const pageChildren = React.Children.toArray(recordPage.props.children);
  const recordPane = pageChildren.find((node) => React.isValidElement<{ rootId?: string }>(node) && node.type === RawRecordDrawer);
  assert.ok(React.isValidElement<{ rootId: string; rawContext: boolean }>(recordPane));
  assert.equal(recordPane.props.rootId, "return-record"); assert.equal(recordPane.props.rawContext, false);
  const heading = pageChildren[0];
  assert.ok(React.isValidElement<{ actions: ReactNode }>(heading));
  assert.ok(React.isValidElement<{ children: ReactNode }>(heading.props.actions));
  const toolbarButtons = React.Children.toArray(heading.props.actions.props.children).flatMap((node) =>
    React.isValidElement<{ children: ReactNode }>(node) && node.type === React.Fragment ? React.Children.toArray(node.props.children) : [node],
  ).filter((node) => React.isValidElement(node) && node.type === Button);
  assert.equal(toolbarButtons.length, 2);
  for (const [index, label] of ["出库", "客户退货"].entries()) {
    const button = toolbarButtons[index];
    assert.ok(React.isValidElement<{ children: string; icon: ReactNode; onClick: () => void }>(button));
    assert.equal(button.props.children, label); assert.ok(React.isValidElement(button.props.icon));
    assert.equal(typeof button.props.onClick, "function");
  }
  useStore.setState({ user: { ...warehouseUser, permissions: ["warehouse:view", "warehouse:create"] } });
  const deniedToolbar = renderToStaticMarkup(React.createElement(App, null, React.createElement(StockDocuments, { page: "outbound" })));
  assert.doesNotMatch(deniedToolbar, /anticon-export|anticon-rollback/);
  useStore.setState({ user: warehouseUser });
  useStore.getInitialState().href = originalHref;
  assert.equal(fulfillmentLabel(shipmentRecord), "旧记录 · 已有物流");
  const pendingShipment: Document = { ...shipmentRecord, status: "posted", payload: { ...shipmentRecord.payload,
    salespersonId: "salesperson-id", snapshots: { ...shipmentRecord.payload.snapshots, salesperson: snapshot("salesperson", "真实销售员") },
    fulfillment: { state: "pending" },
  } };
  assert.equal(fulfillmentLabel(pendingShipment), "待发货");
  assert.equal(fulfillmentLabel({ ...pendingShipment, payload: { ...pendingShipment.payload, fulfillment: { state: "needs_review" } } }), "更正后待复核");
  const renderWarehouseActions = () => renderToStaticMarkup(React.createElement(WarehouseRecordActions, {
    record: pendingShipment, busy: false, onView: () => {}, onEdit: () => {}, onDelete: async () => {}, onShip: () => {},
  }));
  const permittedActions = renderWarehouseActions();
  assert.match(permittedActions, /修改此次出库|删除此次出库/); assert.match(permittedActions, /发\s*货/);
  for (const kind of ["production", "opening", "return_in", "shipment", "shipment_return"] as const) {
    for (const status of ["draft", "posted", "reversed", "void"] as const) {
      const html = renderToStaticMarkup(React.createElement(WarehouseRecordActions, {
        record: { ...pendingShipment, kind, status }, busy: false,
        onView: () => {}, onEdit: () => {}, onDelete: async () => {}, onShip: () => {},
      }));
      assert.doesNotMatch(html, /ant-tag|历史未完成|已撤销|未完成记录已作废/);
      assert.match(html, /aria-label="查看/);
      const valid = status === "posted" || status === "draft";
      assert.equal(/aria-label="修改/.test(html), valid && (kind !== "shipment_return" || status === "draft"));
      assert.equal(/aria-label="删除/.test(html), valid);
      assert.equal(/aria-label="发货核验"/.test(html), kind === "shipment" && status === "posted");
    }
  }
  const draftReturnActions = renderToStaticMarkup(React.createElement(WarehouseRecordActions, {
    record: { ...pendingShipment, kind: "shipment_return", status: "draft" }, busy: false,
    onView: () => {}, onEdit: () => {}, onDelete: async () => {}, onShip: () => {},
  }));
  assert.match(draftReturnActions, /修改客户退货/);
  for (const record of [pendingShipment, { ...pendingShipment, kind: "shipment_return" as const, status: "draft" as const },
    { ...pendingShipment, kind: "shipment_return" as const, status: "posted" as const },
    { ...productionRecord, status: "posted" as const }]) {
    const called: string[] = [];
    const row = WarehouseRecordActions({ record, busy: false,
      onView: (selected) => { assert.equal(selected, record); called.push("查看"); },
      onEdit: (selected) => { assert.equal(selected, record); called.push("修改"); },
      onShip: (selected) => { assert.equal(selected, record); called.push("发货"); },
      onDelete: async (selected) => { assert.equal(selected, record); called.push("删除"); },
    });
    assert.equal(row.props.size, 0); assert.equal(row.props.wrap, true);
    for (const node of React.Children.toArray(row.props.children)) {
      assert.ok(React.isValidElement<{ type: string; size: string; icon: ReactNode; children: string; danger?: boolean; "aria-label": string; tabIndex?: number; onClick: () => void }>(node) && node.type === Button);
      assert.equal(node.props.type, "text"); assert.equal(node.props.size, "small");
      assert.ok(React.isValidElement(node.props.icon)); assert.ok(["查看", "修改", "发货", "删除"].includes(node.props.children));
      if (node.props.children === "删除") assert.equal(node.props.danger, true);
      assert.ok(node.props["aria-label"]); assert.notEqual(node.props.tabIndex, -1); node.props.onClick();
    }
    assert.deepEqual(called, record.kind === "shipment" ? ["查看", "修改", "发货", "删除"]
      : record.kind === "shipment_return" && record.status === "posted" ? ["查看", "删除"] : ["查看", "修改", "删除"]);
  }
  assert.match(permittedActions, /ant-btn-text/); assert.doesNotMatch(permittedActions, /ant-btn-default/);
  for (const icon of ["eye", "edit", "send", "delete"]) assert.ok(permittedActions.includes(`anticon-${icon}`));
  useStore.setState({ user: { ...warehouseUser, permissions: ["warehouse:view", "warehouse:edit"] } });
  assert.doesNotMatch(renderWarehouseActions(), /修改此次出库|删除此次出库|发\s*货/);
  useStore.setState({ user: warehouseUser });
  assert.equal(hasTubeInput({}), false); assert.equal(hasTubeInput({ quantity: 1 }), true);
  assert.deepEqual(shipmentTubes([{}], false), []); assert.deepEqual(shipmentTubes([{}], true), []);
  assert.throws(() => shipmentTubes([{ quantity: 2 }], false), /完整填写筒管/);
  const sessionTubes = [{ specId: "session-tube", quantity: 3, unitPrice: "7.5" }];
  assert.deepEqual(shipmentTubes(sessionTubes, true), [{ specId: "session-tube", quantity: 3, unitPrice: "0" }]);
  assert.deepEqual(shipmentTubes(sessionTubes, false), sessionTubes);
  let tubeForm: Parameters<typeof ShipmentTubeFields>[0]["form"] | undefined;
  function CaptureTubeSession() {
    const [form] = Form.useForm(); tubeForm = form;
    return React.createElement(Form, { form, initialValues: { tubes: sessionTubes, tubeDepositWaived: false } },
      React.createElement(ShipmentTubeFields, { form, tubes: sessionTubes, waived: false }));
  }
  const normalTubeHtml = renderToStaticMarkup(React.createElement(App, null, React.createElement(CaptureTubeSession)));
  assert.match(normalTubeHtml, /筒管规格|押金单价|免押金|筒管应收押金合计/); assert.match(normalTubeHtml, /22\.50/);
  assert.ok(tubeForm); const sessionForm = tubeForm;
  for (const count of [1, 2]) {
    const writes: { name: unknown; value: unknown }[] = [], added: unknown[] = [], removed: number[] = [];
    const actionForm: typeof sessionForm = { ...sessionForm, setFieldValue: (name, value) => { writes.push({ name, value }); } };
    const tubeRegion = ShipmentTubeFields({ form: actionForm, tubes: sessionTubes, waived: false });
    const tubeList = React.Children.toArray(tubeRegion.props.children).find((node) => React.isValidElement(node) && node.type === Form.List);
    assert.ok(React.isValidElement<{ children: (fields: { key: number; name: number }[], operations: { add: (value: unknown) => void; remove: (index: number) => void }) => React.ReactElement<{ children: ReactNode }> }>(tubeList));
    const content = tubeList.props.children(Array.from({ length: count }, (_, index) => ({ key: index, name: index })), {
      add: (value) => { added.push(value); }, remove: (index) => { removed.push(index); },
    });
    const sections = React.Children.toArray(content.props.children), row = sections[0], footer = sections.at(-1);
    assert.ok(React.isValidElement<{ children: ReactNode }>(row) && row.type === Row);
    const columns = React.Children.toArray(row.props.children);
    for (const [index, width] of [12, 4, 8].entries()) {
      const column = columns[index]; assert.ok(React.isValidElement<{ md: number; xs: number }>(column));
      assert.equal(column.props.md, width); assert.equal(column.props.xs, 24);
    }
    const priceColumn = columns[2]; assert.ok(React.isValidElement<{ children: ReactNode }>(priceColumn));
    const priceItem = priceColumn.props.children; assert.ok(React.isValidElement<{ label: string; children: ReactNode }>(priceItem) && priceItem.type === Form.Item);
    assert.equal(priceItem.props.label, "押金单价 元/个");
    const priceControls = priceItem.props.children; assert.ok(React.isValidElement<{ align: string; children: ReactNode }>(priceControls) && priceControls.type === Flex);
    assert.equal(priceControls.props.align, "flex-start");
    const [priceField, clearButton] = React.Children.toArray(priceControls.props.children);
    assert.ok(React.isValidElement<{ noStyle: boolean; children: ReactNode }>(priceField)); assert.equal(priceField.props.noStyle, true);
    assert.ok(React.isValidElement<{ type: string; children: string; icon: ReactNode; danger: boolean; "aria-label": string; onClick: () => void }>(clearButton));
    assert.equal(clearButton.props.type, "text"); assert.equal(clearButton.props.children, count === 1 ? "清空" : "移除");
    assert.equal(clearButton.props.danger, count > 1); assert.ok(clearButton.props["aria-label"]); assert.ok(React.isValidElement(clearButton.props.icon));
    clearButton.props.onClick();
    if (count === 1) assert.deepEqual(writes, [{ name: ["tubes", 0], value: {} }]); else assert.deepEqual(removed, [0]);
    assert.ok(React.isValidElement<{ justify: string; align: string; wrap: boolean; children: ReactNode }>(footer) && footer.type === Flex);
    assert.equal(footer.props.justify, "space-between"); assert.equal(footer.props.align, "center"); assert.equal(footer.props.wrap, true);
    const [addButton, summary] = React.Children.toArray(footer.props.children);
    assert.ok(React.isValidElement<{ children: string; icon: ReactNode; onClick: () => void }>(addButton));
    assert.equal(addButton.props.children, "添加筒管"); assert.ok(React.isValidElement(addButton.props.icon)); addButton.props.onClick();
    assert.deepEqual(added, [{ quantity: 1, unitPrice: 0 }]);
    assert.ok(React.isValidElement<{ children: ReactNode }>(summary) && summary.type === Space);
    const summaryParts = React.Children.toArray(summary.props.children);
    assert.equal(summaryParts.length, 2);
    for (const part of summaryParts) assert.ok(React.isValidElement(part) && part.type === Typography.Text);
  }
  assert.match(normalTubeHtml, /anticon-plus|anticon-clear|shipment-tubes-footer/);
  assert.doesNotMatch(normalTubeHtml, /<h4/);
  assert.equal(sessionForm.getFieldValue(["tubes", 0, "unitPrice"]), "7.5");
  function RenderTubeSession({ waived }: { waived: boolean }) {
    return React.createElement(Form, { form: sessionForm }, React.createElement(ShipmentTubeFields, {
      form: sessionForm, tubes: sessionForm.getFieldValue("tubes"), waived,
    }));
  }
  const freeTubeHtml = renderToStaticMarkup(React.createElement(App, null, React.createElement(RenderTubeSession, { waived: true })));
  assert.match(freeTubeHtml, /value="0\.0000"/); assert.match(freeTubeHtml, /¥\s*0\.00/); assert.match(freeTubeHtml, /disabled/);
  assert.equal(sessionForm.getFieldValue(["tubes", 0, "unitPrice"]), "7.5");
  const restoredTubeHtml = renderToStaticMarkup(React.createElement(App, null, React.createElement(RenderTubeSession, { waived: false })));
  assert.match(restoredTubeHtml, /7\.5000|22\.50/); assert.equal(sessionForm.getFieldValue(["tubes", 0, "unitPrice"]), "7.5");
  function EmptyTubeEditor() {
    return DocumentEditor({ kind: "shipment", onClose: () => {}, onSaved: () => {} }).props.children;
  }
  const emptyTubeHtml = renderToStaticMarkup(React.createElement(App, null, React.createElement(EmptyTubeEditor)));
  for (const text of ["免押金", "筒管规格", "押金单价", "添加筒管", "筒管应收押金合计"]) assert.ok(emptyTubeHtml.includes(text), text);
  assert.match(emptyTubeHtml, /清\s*空/);
  assert.match(editorSource, /getValueProps=\{waived \? \(\) => \(\{ value: 0 \}\)/);
  assert.match(editorSource, /disabled=\{waived \|\| !can\("price:edit"\)\}/);
  assert.match(editorSource, /fields.length === 1 \? form.setFieldValue/);
  useStore.setState({ user: { ...warehouseUser, permissions: ["warehouse:view", "warehouse:edit", "warehouse:post"] } });
  const deniedTubeHtml = renderToStaticMarkup(React.createElement(App, null, React.createElement(RenderTubeSession, { waived: false })));
  assert.match(deniedTubeHtml, /ant-checkbox-disabled/);
  useStore.setState({ user: warehouseUser });
  function findSelectionTable(node: ReactNode): { rowSelection: { type: string; selectedRowKeys: string[] }; scroll: { x: number } } | undefined {
    for (const child of React.Children.toArray(node)) {
      if (!React.isValidElement<{ children?: ReactNode; rowSelection?: { type: string; selectedRowKeys: string[] }; scroll?: { x: number } }>(child)) continue;
      if (child.type === Table && child.props.rowSelection && child.props.scroll)
        return { rowSelection: child.props.rowSelection, scroll: child.props.scroll };
      const found = typeof child.props.children === "function" ? undefined : findSelectionTable(child.props.children);
      if (found) return found;
    }
  }
  for (const count of [1, 2]) {
    let selection: ReturnType<typeof findSelectionTable>;
    let title = "";
    function OutboundSelector() {
      const modal = DocumentEditor({ kind: "shipment", combination: true,
        existing: { ...shipmentRecord, status: "draft", payload: { ...shipmentRecord.payload,
          lines: Array.from({ length: count }, (_, index) => ({ ...shipmentRecord.payload.lines[0]!, lotId: `selected-lot-${index}` })),
        } }, onClose: () => {}, onSaved: () => {},
      });
      title = modal.props.title; selection = findSelectionTable(modal.props.children); return null;
    }
    renderToStaticMarkup(React.createElement(App, null, React.createElement(OutboundSelector)));
    assert.equal(title, "出库 · 修改"); assert.ok(selection);
    assert.equal(selection.rowSelection.type, "checkbox"); assert.equal(selection.rowSelection.selectedRowKeys.length, count);
    assert.equal(selection.scroll.x, 640);
  }
  for (const combination of [false, true]) {
    let title = "";
    function NewOutboundTitle() {
      title = DocumentEditor({ kind: "shipment", combination, onClose: () => {}, onSaved: () => {} }).props.title;
      return null;
    }
    renderToStaticMarkup(React.createElement(App, null, React.createElement(NewOutboundTitle)));
    assert.equal(title, "出库");
  }
  for (const kind of ["production", "opening", "shipment", "shipment_return"] as const) {
    for (const status of [undefined, "draft", "posted"] as const) {
      function SaveFooter() {
        return DocumentEditor({ kind,
          existing: status ? { ...shipmentRecord, kind, status, payload: { ...shipmentRecord.payload, kind } } : undefined,
          onClose: () => {}, onSaved: () => {},
        }).props.footer;
      }
      const footer = renderToStaticMarkup(React.createElement(App, null, React.createElement(SaveFooter)));
      assert.match(footer, /保\s*存/); assert.doesNotMatch(footer, /草稿|过账|冲销/);
      assert.equal((footer.match(/保\s*存/g) ?? []).length, 1);
    }
  }
  function VerificationBody() {
    return ShipmentVerification({ record: pendingShipment, onClose: () => {}, onSaved: () => {} }).props.children;
  }
  const verificationHtml = renderToStaticMarkup(React.createElement(App, null, React.createElement(VerificationBody)));
  const verificationForm = verificationHtml.match(/<form[^>]*shipment-verification-form[^>]*>[\s\S]*?<\/form>/)?.[0] ?? "";
  assert.match(verificationForm, /<input[^>]*id="freightMethod"/);
  assert.match(verificationForm, /<input[^>]*id="freightAmount"/);
  for (const text of ["真实销售客户", "真实销售员", "业务批次-789", "承运商", "运单号", "运输车牌", "物流费用", "运输方式"])
    assert.ok(verificationHtml.includes(text), `verification missing ${text}`);
  assert.doesNotMatch(verificationHtml, /HR-|SYS-SHIPMENT|salesperson-id|22222222-2222/);
  const standardFields = DetailFields({ title: "统一查看布局", items: [{ key: "zero", label: "数量", children: "0" }] });
  assert.equal(standardFields.type, Descriptions);
  assert.equal(standardFields.props.bordered, true);
  assert.equal(standardFields.props.size, "small");
  assert.deepEqual(standardFields.props.column, { xs: 1, md: 2 });
  assert.equal(standardFields.props.styles.content.overflowWrap, "anywhere");
  for (const record of [detailIssue, returnDetail, receiptDetail, productionRecord, returnInbound, combinedShipment,
    { ...combinedShipment, kind: "shipment_return" as const, payload: { ...combinedShipment.payload, kind: "shipment_return" as const } },
    { ...combinedShipment, kind: "opening" as const, payload: { ...combinedShipment.payload, kind: "opening" as const } },
    { ...combinedShipment, kind: "office_out" as const, payload: { ...combinedShipment.payload, kind: "office_out" as const } },
  ]) {
    const readonlyHtml = renderToStaticMarkup(React.createElement(DocumentDetailBody, {
      id: record.id, state: stateFor(record), rawContext: record.kind.startsWith("raw_"), onViewSource: () => {},
    }));
    assert.match(readonlyHtml, /ant-descriptions-bordered/);
    assert.doesNotMatch(readonlyHtml, /ant-table-wrapper|overflow-x:auto|ant-modal/);
  }
  const { TubeDetailContent } = await import("../apps/web/src/Tubes");
  const tubeDetail: TubeShipmentDetail = { waived: false, revision: 0, deposit: "369", remainingDeposit: "123", issues: [
    { id: "tube-detail-internal-a", name: "筒管甲", spec: "筒管规格甲", quantity: 3, returned: 1, balance: 2, unit_price: "123.0000" },
    { id: "tube-detail-internal-b", name: "筒管乙", spec: "LONG-SPEC-".repeat(50), quantity: 0, returned: 0, balance: 0, unit_price: "0" },
  ] };
  useStore.setState({ user: { ...user, permissions: ["tubes:view", "price:view"] } });
  const tubeHtml = renderToStaticMarkup(React.createElement(TubeDetailContent, { detail: tubeDetail }));
  for (const text of ["筒管明细 1", "筒管明细 2", "筒管甲", "筒管乙", "筒管规格甲", "123 元/个", "369.00", "押金总价", "剩余押金（在客）"])
    assert.ok(tubeHtml.includes(text), `missing tube detail ${text}`);
  assert.match(tubeHtml, />0</);
  assert.doesNotMatch(tubeHtml, /ant-table-wrapper|overflow-x:auto|tube-detail-internal/);
  useStore.setState({ user: { ...user, permissions: ["tubes:view"] } });
  const unpricedTube = renderToStaticMarkup(React.createElement(TubeDetailContent, { detail: tubeDetail }));
  assert.doesNotMatch(unpricedTube, /押金单价|押金小计|押金总价|剩余押金|123|369/);
  assert.match(unpricedTube, /筒管甲|筒管乙/);

  const priorDownloadFetch = globalThis.fetch;
  const priorWindowOpen = window.open;
  let openedAttachment = "";
  globalThis.fetch = async (input) => {
    assert.equal(String(input), "/api/attachments/file-id/download");
    return new Response(JSON.stringify({ url: "https://files.invalid/read-only" }));
  };
  window.open = (url) => { openedAttachment = String(url); return null; };
  try {
    const attachmentBody = DocumentDetailBody({ id: detailIssue.id, state: stateFor(detailIssue), onViewSource: () => {} });
    const bodyParts = React.Children.toArray(attachmentBody.props.children);
    const bodySpace = bodyParts.find((node) => React.isValidElement(node) && node.type === Space);
    assert.ok(React.isValidElement<{ children: ReactNode }>(bodySpace));
    const fileFields = detailGroups(bodySpace.props.children).find((node) => detailItems(node).some((item) => item.key === "filename"));
    const download = detailItems(fileFields).find((item) => item.key === "download")?.children;
    assert.ok(React.isValidElement<{ onClick: () => Promise<void> }>(download));
    await download.props.onClick();
    assert.equal(openedAttachment, "https://files.invalid/read-only");
  } finally {
    globalThis.fetch = priorDownloadFetch;
    if (priorWindowOpen) window.open = priorWindowOpen; else Reflect.deleteProperty(window, "open");
  }
  useStore.setState({ user });
  useStore.getInitialState().user = user;
}

// Inventory of every actual table: shared lists must have explicit stable column keys.
const expected: Record<string, number[]> = {
  Dictionary: [1, 0],
  ShipmentReport: [3, 0],
  System: [3, 0],
  Finance: [3, 0],
  Tubes: [2, 0],
  Office: [2, 0],
  Dashboard: [2, 2], // Fixed summaries for inventory balances and top-five rankings.
  Stock: [4, 0],
  DocumentEditor: [0, 2],
  RawInDetail: [0, 0],
  ProductionFields: [0, 1],
  RawMaterialDetail: [0, 0],
  WarehouseRecords: [3, 0],
};
let total = 0;
for (const [file, counts] of Object.entries(expected)) {
  const source = readFileSync(`apps/web/src/${file}.tsx`, "utf8");
  const ast = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let configured = 0,
    plain = 0;
  function visit(node: ts.Node) {
    if (ts.isJsxSelfClosingElement(node)) {
      if (node.tagName.getText(ast) === "Table") plain++;
      if (node.tagName.getText(ast) === "ConfigurableTable") {
        configured++;
        assert.ok(
          node.attributes.properties.some(
            (p) => ts.isJsxAttribute(p) && p.name.getText(ast) === "listKey",
          ),
        );
        const prop = node.attributes.properties.find(
          (p) => ts.isJsxAttribute(p) && p.name.getText(ast) === "columns",
        );
        function check(n: ts.Node) {
          if (
            ts.isObjectLiteralExpression(n) &&
            n.properties.some((p) => p.name?.getText(ast) === "title")
          )
            assert.ok(
              n.properties.some((p) => p.name?.getText(ast) === "key"),
              `${file}: column missing stable key`,
            );
          ts.forEachChild(n, check);
        }
        if (prop) check(prop);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.deepEqual([configured, plain], counts, `${file} coverage`);
  if (file === "Stock") {
    for (const [name, child] of [
      ["RawRecordDrawerView", "Drawer"],
      ["RawRecordDrawer", "RawRecordDrawerView"],
      ["InlineDocumentDetail", "DocumentDetailBody"],
      ["DocumentDetailBody", "DocumentFields"],
    ]) {
      const component = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
      assert.ok(component && ts.isFunctionDeclaration(component) && component.body);
      const tags: string[] = [];
      function inspect(node: ts.Node) {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
          const tag = node.tagName.getText(ast);
          tags.push(tag);
          if (name === "RawRecordDrawer" && tag === "InlineDocumentDetail") {
            const key = node.attributes.properties.find((property) => ts.isJsxAttribute(property) && property.name.getText(ast) === "key");
            assert.ok(key && ts.isJsxAttribute(key) && key.initializer && ts.isJsxExpression(key.initializer));
            assert.equal(key.initializer.expression?.getText(ast), "id");
          }
        }
        ts.forEachChild(node, inspect);
      }
      inspect(component.body);
      assert.equal(tags.filter((tag) => tag === child).length, 1, `${name} owns exactly one ${child}`);
      assert.ok(!tags.includes("Modal") && !tags.includes("RawInDetail") && !tags.includes("DocumentDetail"));
      assert.equal(tags.filter((tag) => tag === "Drawer").length, name === "RawRecordDrawerView" ? 1 : 0);
    }
  }
  total += configured;
}
const shell = readFileSync("apps/web/src/main.tsx", "utf8");
assert.match(shell, /addEventListener\("popstate", onPopState\)/);
assert.match(shell, /href: appHref\(\)/);
assert.match(
  readFileSync("apps/web/src/PageTabs.tsx", "utf8"),
  /type="editable-card"\s+hideAdd/,
);
checkStoreAndRendering().then(() =>
  console.log(
    `Workspace UI regression passed: preferences, isolation, permissions, route/store sync, tab close/dedup, SSR and ${total} table sites covered`,
  ),
);
