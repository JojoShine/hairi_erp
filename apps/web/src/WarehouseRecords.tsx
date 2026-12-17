import { CustomerStatementExport } from "./CustomerStatementExport";
import { useState } from "react";
import type { ReactNode } from "react";
import { Alert, App, Button, Descriptions, Drawer, Flex, Form, Grid, Input, Segmented, Select, Space } from "antd";
import { DeleteOutlined, EditOutlined, ExportOutlined, EyeOutlined, RollbackOutlined, SendOutlined } from "@ant-design/icons";
import type { TableColumnsType } from "antd";
import type { InventorySummary, ProductMovementRecord } from "../../api/src/schema";
import { api, can, freightLabel, Document, DocumentInput, labels, Lot, Master, num, Page, query, send, useStore, yuan } from "./api";
import { DateFilter, ErrorState, MasterSelect, PageHeading, RefreshButton, useMutation, useResource } from "./common";
import { ConfigurableTable } from "./ConfigurableTable";
import { DocumentEditor, FreightFields } from "./DocumentEditor";
import { DocumentFields, productionColumns, RawRecordDrawer } from "./Stock";
import { productionItemName } from "./ProductionFields";

export function fulfillmentLabel(record: Document) {
  if (record.status !== "posted") return record.status === "draft" ? "历史未完成" : "已撤销";
  const state = record.payload.fulfillment?.state;
  if (state === "verified") return "已核验发货";
  if (state === "needs_review") return "更正后待复核";
  if (state === "pending") return "待发货";
  return record.payload.logisticsId || record.payload.vehicle || record.payload.waybill
    ? "旧记录 · 已有物流" : "旧记录 · 物流状态不明";
}
function canVerify(record: Document) {
  return record.kind === "shipment" && record.status === "posted" &&
    record.payload.fulfillment?.state !== "verified" &&
    (record.payload.fulfillment !== undefined ||
      !(record.payload.logisticsId || record.payload.vehicle || record.payload.waybill));
}
const time = (value?: string) => value ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "—";

export function WarehouseRecordActions({ record, busy, onView, onEdit, onDelete, onShip }: {
  record: Document; busy: boolean; onView: (record: Document) => void; onEdit: (record: Document) => void;
  onDelete: (record: Document, subject: string) => void; onShip: (record: Document) => void;
}) {
  const inbound = record.kind === "production" || record.kind === "opening" || record.kind === "return_in";
  const subject = record.kind === "return_in" ? "退货入库" : inbound ? "入库" : record.kind === "shipment_return" ? "客户退货" : "此次出库";
  const valid = record.status === "posted" || record.status === "draft";
  return <Space size={0} wrap>
    <Button type="text" size="small" icon={<EyeOutlined />} aria-label={`查看${subject}`} onClick={() => onView(record)}>查看</Button>
    {valid && can("warehouse:edit") && can("warehouse:post") && (record.kind !== "shipment_return" || record.status === "draft") &&
      <Button type="text" size="small" icon={<EditOutlined />} aria-label={`修改${subject}`} loading={busy} onClick={() => onEdit(record)}>修改</Button>}
    {canVerify(record) && can("warehouse:edit") && can("warehouse:post") &&
      <Button type="text" size="small" icon={<SendOutlined />} aria-label="发货核验" onClick={() => onShip(record)}>发货</Button>}
    {valid && can("warehouse:edit") && can("warehouse:post") && can("warehouse:reverse") &&
      <Button type="text" size="small" icon={<DeleteOutlined />} aria-label={`删除${subject}`} danger loading={busy}
        onClick={() => onDelete(record, subject)}>删除</Button>}
  </Space>;
}

type WarehousePage = "inbound" | "outbound";
interface Editor { kind: DocumentInput["kind"]; existing?: Document; initialLot?: Lot; combination?: boolean }
const inboundKinds = ["production", "return_in"] as const;
const outboundKinds = ["shipment", "shipment_return"] as const;
export function warehouseRecordKind(page: WarehousePage, value: string | null) {
  if (page === "inbound" && value === "opening") return value;
  const kinds = page === "inbound" ? inboundKinds : outboundKinds;
  return kinds.find((kind) => kind === value) ?? kinds[0];
}
export function warehouseRecordsQuery(page: WarehousePage, params: URLSearchParams, start: string, end: string) {
  const requestedPage = Number(params.get("page") ?? 1);
  const pageNo = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const status = ["draft", "posted", "reversed", "void"].find((value) => value === params.get("status"));
  return `/documents?${query({ kind: warehouseRecordKind(page, params.get("kind")), start, end, status,
    warehouseId: params.get("warehouseId") ?? undefined, workshopId: params.get("workshopId") ?? undefined,
    q: params.get("q") ?? undefined, page: pageNo, pageSize: 15 })}`;
}
const lines = (record: Document, field: (line: Document["payload"]["lines"][number], index: number) => ReactNode) => <>
  {record.payload.lines.slice(0, 3).map((line, index) => <div key={index}>
    {record.payload.lines.length > 1 ? `${index + 1}. ` : ""}{field(line, index) || "—"}
  </div>)}
  {record.payload.lines.length > 3 && <div>另 {record.payload.lines.length - 3} 条，查看明细</div>}
</>;
export function warehouseRecordColumns(page: WarehousePage, actions: (record: Document) => ReactNode, compactActions = false): TableColumnsType<Document> {
  const actionWidth = compactActions ? 180 : 300;
  if (page === "inbound") {
    const fields = productionColumns(() => {}, () => null).filter((column) => column.key !== "actions");
    const order = ["item", "spec", "batch", "variety", "lotNumber", "grade", "workshop", "warehouse", "gross", "tare", "quantity", "weight", "operator", "notes", "actualTime", "business_date"];
    return [...order.flatMap((key) => fields.filter((column) => column.key === key)),
      { key: "actions", title: "操作", fixed: "right", width: actionWidth, render: (_, r) => actions(r) }];
  }
  return [
    { key: "item", title: "货品名称", width: 180, render: (_, r) => lines(r, (_, index) => productionItemName(r, index)) },
    { key: "spec", title: "规格", width: 150, render: (_, r) => lines(r, (line) => line.spec) },
    { key: "batch", title: "本次批次", width: 180, render: (_, r) => lines(r, (line) => line.batch) },
    { key: "quantity", title: "本次件数", width: 130, render: (_, r) => lines(r, (line) => num(line.quantity)) },
    { key: "weight", title: "本次净重 kg", width: 150, render: (_, r) => lines(r, (line) => num(line.weight)) },
    { key: "party", title: "采购客户", width: 160, render: (_, r) => r.payload.snapshots?.party?.name || "—" },
    { key: "salesperson", title: "销售员", width: 130, render: (_, r) => r.payload.snapshots?.salesperson?.name || "未登记" },
    { key: "warehouse", title: "仓库", width: 150, render: (_, r) => r.payload.snapshots?.warehouse?.name || "—" },
    { key: "kind", title: "业务类型", width: 130, render: (_, r) => r.kind === "shipment" ? r.payload.lines.length > 1 ? "组合出库" : "普通出库" : "客户退货" },
    { key: "fulfillment", title: "物流核验状态", width: 180, render: (_, r) => r.kind === "shipment" ? fulfillmentLabel(r) : "—" },
    { key: "logistics", title: "承运商", width: 150, render: (_, r) => r.payload.snapshots?.logistics?.name || "—" },
    { key: "waybill", title: "运单 / 运输车牌", width: 190, render: (_, r) => [r.payload.waybill, r.payload.vehicle].filter(Boolean).join(" / ") || "—" },
    { key: "freightMethod", title: "运输方式", width: 120, render: (_, r) => freightLabel(r.payload.freightMethod) },
    { key: "freightAmount", title: "物流费用", width: 140, hidden: !can("price:view"),
      render: (_, r) => r.payload.freightAmount == null ? "未登记" : yuan(r.payload.freightAmount) },
    { key: "unitPrice", title: "单价", width: 150, hidden: !can("price:view"),
      render: (_, r) => lines(r, line => line.unitPrice == null ? "—" : `${line.unitPrice} 元/${line.priceUnit === "piece" ? "件" : "kg"}`) },
    { key: "total", title: "本次货款", width: 140, hidden: !can("price:view"), render: (_, r) => yuan(r.payload.total) },
    { key: "deposit", title: "筒管押金", width: 140, hidden: !can("price:view"), render: (_, r) => yuan(r.payload.deposit) },
    { key: "operator", title: "操作人员", width: 140, render: (_, r) => r.payload.operator },
    { key: "notes", title: "备注", width: 220, ellipsis: true, render: (_, r) => r.payload.notes || "—" },
    { key: "actualTime", title: "实际业务时间", width: 190, render: (_, r) => time(r.payload.actualTime) },
    { key: "business_date", title: "业务日期", width: 120, dataIndex: "business_date" },
    { key: "actions", title: "操作", width: actionWidth, fixed: "right", render: (_, r) => actions(r) },
  ];
}
export function WarehouseRecords({ page }: { page: WarehousePage }) {
  const { start, end, href, navigate } = useStore();
  const screens = Grid.useBreakpoint();
  const params = new URLSearchParams(href.split("?")[1]?.split("#")[0]);
  const kind = warehouseRecordKind(page, params.get("kind"));
  const recordId = params.get("record") ?? undefined;
  const path = warehouseRecordsQuery(page, params, start, end);
  const pageNo = Number(new URLSearchParams(path.split("?")[1]).get("page"));
  const result = useResource<Page<Document>>(path);
  const [editor, setEditor] = useState<Editor>();
  const [shipping, setShipping] = useState<Document>();
  const { busy, run, error } = useMutation();
  const { modal } = App.useApp();
  const update = (values: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) { if (value) next.set(key, value); else next.delete(key); }
    navigate(`/${page}${next.size ? `?${next}` : ""}`);
  };
  const actions = (record: Document) => <WarehouseRecordActions record={record} busy={busy}
    onView={(record) => update({ record: record.id })}
    onEdit={(record) => run(async () => {
      const existing = await api<Document>(`/documents/${record.id}`);
      setEditor({ kind: existing.payload.kind, existing, combination: existing.payload.lines.length > 1 });
    })}
    onDelete={(record, subject) => {
      modal.confirm({
        centered: true,
        title: `删除${subject}登记？`,
        content: "删除会撤销这笔登记，并保留历史记录。",
        okText: "删除",
        cancelText: "取消",
        okButtonProps: { danger: true },
        autoFocusButton: "cancel",
        onOk: () => run(() => send(`/documents/${record.id}/warehouse/delete`, {
          expectedRevision: record.payload.warehouseRevision ?? 0, reason: "仓储登记删除（保留撤销审计）",
        }), result.refresh),
      });
    }}
    onShip={(record) => run(async () => setShipping(await api<Document>(`/documents/${record.id}`)))} />;
  return <>
    <PageHeading title={page === "inbound" ? "入库登记" : "出库登记"}
      description="逐笔记录本次业务量 · 按业务日期筛选 · 原记录与更正可追溯"
      actions={<>
        {page === "outbound" && kind === "shipment" && <CustomerStatementExport />}
        <RefreshButton onClick={result.refresh} />
        {can("warehouse:create") && can("warehouse:post") && (page === "inbound" ? <>
          <Button type="primary" onClick={() => setEditor({ kind: "production" })}>新增生产入库</Button>
          <Button icon={<RollbackOutlined />} onClick={() => setEditor({ kind: "return_in" })}>退货入库</Button>
        </> : <>
          <Button type="primary" icon={<ExportOutlined />} onClick={() => setEditor({ kind: "shipment", combination: true })}>出库</Button>
          <Button icon={<RollbackOutlined />} onClick={() => setEditor({ kind: "shipment_return" })}>客户退货</Button>
        </>)}
      </>} />
    <Space wrap style={{ marginBottom: 20 }}>
      <Select value={kind} placeholder="请选择单据类型" style={{ width: 160 }} onChange={(value) => update({ kind: value, page: undefined, record: undefined })}
        options={(page === "inbound" ? kind === "opening" ? [...inboundKinds, kind] : inboundKinds : outboundKinds).map((value) => ({ value,
          label: value === "shipment" ? "普通 / 组合出库" : labels[value] }))} />
      <DateFilter />
      <MasterSelect kind="warehouse" value={params.get("warehouseId") ?? undefined} style={{ width: 180 }} onChange={(value) => update({ warehouseId: value, page: undefined })} />
      {page === "inbound" && <MasterSelect kind="workshop" value={params.get("workshopId") ?? undefined} style={{ width: 180 }} onChange={(value) => update({ workshopId: value, page: undefined })} />}
      <Select value={params.get("status") ?? undefined} allowClear placeholder="全部记录" style={{ width: 170 }} onChange={(value) => update({ status: value, page: undefined })}
        options={[{ value: "posted", label: "有效记录" }, { value: "draft", label: "历史未完成" }, { value: "reversed", label: "已撤销" }, { value: "void", label: "未完成记录已作废" }]} />
      <Input.Search key={params.get("q") ?? ""} defaultValue={params.get("q") ?? ""} allowClear placeholder={page === "inbound" ? "货品、规格、批次或备注" : "批次、订单或备注"}
        onSearch={(value) => update({ q: value || undefined, page: undefined })} />
    </Space>
    <ErrorState error={error || result.error} />
    <ConfigurableTable<Document> key={kind} listKey={`warehouse:records:${kind}`} fallbackListKeys={[`documents:${kind}`, `warehouse:history:${kind}`]}
      className="raw-in-list" rowKey="id" dataSource={result.data?.data.filter((record) => record.kind === kind)} loading={result.loading} columns={warehouseRecordColumns(page, actions, screens.md === false)}
      scroll={{ x: page === "inbound" ? 2800 : 3570 }} pagination={{ current: pageNo, pageSize: 15, total: result.data?.total, onChange: (page) => update({ page: String(page) }) }} />
    {editor && <DocumentEditor {...editor} onClose={() => setEditor(undefined)} onSaved={() => {
      setEditor(undefined);
      if (editor.kind === "return_in" && kind !== editor.kind)
        update({ kind: editor.kind, page: undefined, record: undefined });
      else result.refresh();
    }} />}
    {shipping && <ShipmentVerification record={shipping} onClose={() => setShipping(undefined)} onSaved={() => { setShipping(undefined); result.refresh(); }} />}
    {recordId && <RawRecordDrawer key={recordId} rootId={recordId} rawContext={false} onClose={() => update({ record: undefined })} />}
  </>;
}

export function productInventoryColumns(onHistory: (lot: Lot, direction: WarehousePage) => void, onOutbound: (lot: Lot) => void, warehouses: Master[] = []): TableColumnsType<Lot> {
  return [
    { key: "name", title: "成品名称", width: 180, render: (_, r) => r.snapshot.name },
    { key: "spec", title: "规格型号", width: 160, render: (_, r) => r.snapshot.spec },
    { key: "batch", title: "内部批次", width: 180, dataIndex: "batch" },
    { key: "warehouse", title: "仓库", width: 150, render: (_, r) => warehouses.find((warehouse) => warehouse.id === r.warehouse_id)?.name || "—" },
    { key: "quantity", title: "结存件数", width: 130, dataIndex: "quantity", render: num },
    { key: "weight", title: "结存净重 kg", width: 150, dataIndex: "weight", render: num },
    { key: "actions", title: "操作", width: 240, fixed: "right", render: (_, lot) => <Space wrap>
      <Button size="small" onClick={() => onHistory(lot, "inbound")}>入库记录</Button>
      <Button size="small" onClick={() => onHistory(lot, "outbound")}>出库记录</Button>
      {can("warehouse:create") && can("warehouse:post") && <Button size="small" onClick={() => onOutbound(lot)}>出库</Button>}
    </Space> },
  ];
}
function ProductHistory({ lot, direction, warehouseId, onClose }: {
  lot: Lot; direction: WarehousePage; warehouseId?: string; onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const inbound = direction === "inbound";
  const action = inbound ? "入库" : "出库";
  const result = useResource<Page<ProductMovementRecord>>(
    `/inventory/lot/${lot.id}/movements/${direction}?${query({ warehouseId, page, pageSize: 15 })}`,
  );
  const title = [`${action}记录`, lot.snapshot.name, lot.snapshot.spec].filter(Boolean).join(" · ");
  return <RawRecordDrawer rawContext={false} onClose={onClose} history={{ title, render: (onView) => <>
    <ErrorState error={result.error} />
    <ConfigurableTable<ProductMovementRecord> listKey={`inventory:product:${direction}`} rowKey="document_id"
      dataSource={result.data?.data} loading={result.loading} scroll={{ x: 850 }}
      pagination={{ current: page, pageSize: 15, total: result.data?.total, onChange: setPage }} columns={[
        { key: "date", title: "业务日期", dataIndex: "business_date", width: 120 },
        { key: "kind", title: "业务类型", dataIndex: "kind", width: 130,
          render: (kind: ProductMovementRecord["kind"]) => kind === "reversal" ? (inbound ? "撤销出库" : "撤销入库") : labels[kind] },
        { key: "warehouse", title: "仓库", dataIndex: "warehouse", width: 140 },
        { key: "batches", title: "内部批次", dataIndex: "batches" },
        { key: "quantity", title: `${action}件数`, dataIndex: "quantity", render: num, align: "right", width: 100 },
        { key: "weight", title: `${action}净重 kg`, dataIndex: "weight", render: num, align: "right", width: 120 },
        { key: "operator", title: "操作人员", dataIndex: "operator", width: 120, render: (operator: string | null) => operator || "—" },
        { key: "actions", title: "操作", width: 80, render: (_, row) => <Button size="small" onClick={() => onView(row.document_id)}>查看</Button> },
      ]} />
  </> }} />;
}
export async function currentOutboundLot(id: string) {
  const { lot } = await api<{ lot: Lot }>(`/inventory/lot/${id}/records`);
  if (lot.category !== "product" || Number(lot.quantity) <= 0 || Number(lot.weight) <= 0)
    throw new Error("该批次当前库存件数或净重不足，不能根据历史余额出库，请刷新库存后核对");
  return lot;
}
export function ProductInventory() {
  const { end } = useStore();
  const [summary, setSummary] = useState(false);
  const [summaryForm] = Form.useForm<{ name: string; spec: string }>();
  const [terms, setTerms] = useState({ name: "", spec: "" });
  const [warehouseId, setWarehouse] = useState<string>();
  const [itemId, setItem] = useState<string>();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<{ lot: Lot; direction: WarehousePage }>();
  const [editor, setEditor] = useState<Editor>();
  const result = useResource<Page<Lot>>(summary ? null : `/inventory/product?${query({ end, warehouseId, itemId, q: search, page, pageSize: 15 })}`);
  const totals = useResource<InventorySummary>(summary ? `/inventory/product/summary?${query({ end, warehouseId, ...terms })}` : null);
  const active = summary ? totals : result;
  const warehouses = useResource<Page<Master>>("/dictionary?kind=warehouse&pageSize=500");
  const { busy, run, error } = useMutation();
  return <>
    <PageHeading title="库存查看" description={summary ? `截至 ${end}，按成品名称和规格型号汇总有结存的批次` : "成品批次与仓库结存汇总 · 截止日余额由流水计算 · 出库按当前真实库存校验"}
      actions={<>
        <DateFilter />
        <RefreshButton onClick={active.refresh} />
        {can("warehouse:create") && can("warehouse:post") && <Button disabled={busy}
          onClick={() => setEditor({ kind: "shipment", combination: true })}>出库登记</Button>}
      </>} />
    <Space wrap style={{ marginBottom: 20 }}>
      <Segmented options={["批次明细", "汇总查看"]} value={summary ? "汇总查看" : "批次明细"}
        onChange={value => { setSummary(value === "汇总查看"); setPage(1); }} />
      <Select allowClear showSearch optionFilterProp="label" value={warehouseId} placeholder="选择仓库" style={{ width: 220 }} loading={warehouses.loading}
        options={warehouses.data?.data.map((warehouse) => ({ value: warehouse.id, label: warehouse.name + (warehouse.active ? "" : "（已停用）") }))}
        onChange={(value) => { setWarehouse(value); setPage(1); }} />
      {summary ? <Form form={summaryForm} layout="inline" initialValues={{ name: "", spec: "" }} onFinish={values => { setTerms(values); setPage(1); }}>
        <Form.Item name="name"><Input allowClear maxLength={300} placeholder="请输入成品名称" /></Form.Item>
        <Form.Item name="spec"><Input allowClear maxLength={300} placeholder="请输入规格型号" /></Form.Item>
        <Form.Item><Button htmlType="submit" type="primary">查询</Button></Form.Item>
        <Form.Item><Button onClick={() => { summaryForm.resetFields(); setWarehouse(undefined); setTerms({ name: "", spec: "" }); setPage(1); }}>重置</Button></Form.Item>
      </Form> : <>
        <MasterSelect kind="product" value={itemId} style={{ width: 220 }} onChange={(value) => { setItem(value); setPage(1); }} />
        <Input.Search allowClear defaultValue={search} placeholder="批次、名称、规格" onSearch={(value) => { setSearch(value); setPage(1); }} />
      </>}
    </Space>
    <ErrorState error={error || active.error || warehouses.error} />
    {summary ? <ConfigurableTable<InventorySummary["data"][number]> key="summary" listKey="inventory:product:summary"
      rowKey={row => JSON.stringify([row.name, row.spec])} loading={totals.loading} scroll={{ x: 900 }}
      dataSource={totals.error ? [] : totals.data?.data}
      columns={[
        { key: "name", title: "成品名称", dataIndex: "name" },
        { key: "spec", title: "规格型号", dataIndex: "spec", render: value => value || "—" },
        { key: "warehouse", title: "仓库", dataIndex: "warehouses" },
        { key: "batches", title: "结存批次数", dataIndex: "batches", align: "right", render: num },
        { key: "quantity", title: "结存件数", dataIndex: "quantity", align: "right", render: num },
        { key: "weight", title: "结存净重 kg", dataIndex: "weight", align: "right", render: num },
      ]}
      footer={() => totals.data && !totals.error && <Flex justify="end" gap="large" wrap>
        <strong>合计 {num(totals.data.data.length)} 种成品</strong>
        <strong>{num(totals.data.quantity)} 件</strong>
        <strong>{num(totals.data.weight)} kg</strong>
      </Flex>}
      pagination={{ current: page, pageSize: 15, onChange: setPage, showSizeChanger: false }} />
    : <ConfigurableTable<Lot> key="batches" listKey="inventory:product" rowKey="id" loading={result.loading || busy} dataSource={result.data?.data} scroll={{ x: 1200 }}
      columns={productInventoryColumns((lot, direction) => setHistory({ lot, direction }), (lot) => run(async () => {
        const initialLot = await currentOutboundLot(lot.id);
        setEditor({ kind: "shipment", initialLot, combination: false });
      }), warehouses.data?.data)}
      pagination={{ current: page, pageSize: 15, total: result.data?.total, onChange: setPage }} />}
    {history && <ProductHistory key={`${history.lot.id}:${history.direction}`} {...history}
      warehouseId={warehouseId} onClose={() => setHistory(undefined)} />}
    {editor && <DocumentEditor {...editor} onClose={() => setEditor(undefined)} onSaved={() => {
      setEditor(undefined);
      active.refresh();
    }} />}
  </>;
}

export function ShipmentVerification({ record, onClose, onSaved }: { record: Document; onClose: () => void; onSaved: () => void }) {
  const [form] = Form.useForm<Pick<DocumentInput, "logisticsId" | "waybill" | "vehicle" | "freightAmount" | "freightMethod">>();
  const { busy, run, error } = useMutation("物流与发货核验已保存");
  return <Drawer open width={1020} title="发货 · 二次核验此出库记录" onClose={onClose} extra={<Button type="primary" loading={busy}
    onClick={() => run(async () => {
      const values = await form.validateFields();
      await send(`/documents/${record.id}/warehouse/ship`, { ...values,
        freightAmount: can("price:edit") ? values.freightAmount : undefined, expectedRevision: record.payload.warehouseRevision ?? 0 });
    }, onSaved)}>保存</Button>}>
    <Flex vertical gap="middle">
      <Alert type="info" showIcon title="请复核客户、销售员及原批次实际量。保存仅补充物流和核验信息，不再次扣库存、登记货款或筒管押金。" />
      <ErrorState error={error} />
      <Descriptions bordered column={2} size="small" items={[
        { key: "party", label: "采购客户", children: record.payload.snapshots?.party?.name || "—" },
        { key: "salesperson", label: "销售员", children: record.payload.snapshots?.salesperson?.name || "未登记" },
        { key: "state", label: "发货状态", children: fulfillmentLabel(record) },
        { key: "verified", label: "此前核验人员 / 时间", children: `${record.payload.fulfillment?.verifiedName || "—"} / ${time(record.payload.fulfillment?.verifiedAt)}` },
      ]} />
      <div><DocumentFields document={record} /></div>
      <Form className="shipment-verification-form" form={form} layout="vertical"
        initialValues={{ freightAmount: record.payload.freightAmount, freightMethod: record.payload.freightMethod,
          logisticsId: record.payload.logisticsId, waybill: record.payload.waybill, vehicle: record.payload.vehicle }}>
        <Form.Item name="logisticsId" label="承运商 / 物流单位" rules={[{ required: true, message: "请选择承运商" }]}><MasterSelect kind="logistics" /></Form.Item>
        <FreightFields required />
        <Form.Item name="waybill" label="运单号" dependencies={["vehicle"]} rules={[({ getFieldValue }) => ({
          validator: (_, value: string | undefined) => value?.trim() || String(getFieldValue("vehicle") ?? "").trim() ? Promise.resolve() : Promise.reject(new Error("运单号或运输车牌至少填写一项")),
        })]}><Input maxLength={300} placeholder="请输入运单号" /></Form.Item>
        <Form.Item name="vehicle" label="运输车牌"><Input maxLength={300} placeholder="请输入运输车牌" /></Form.Item>
      </Form>
    </Flex>
  </Drawer>;
}
