import { useEffect, useState } from "react";
import { Alert, Button, DatePicker, Drawer, Form, Input, Modal, Segmented, Select, Space, Tag } from "antd";
import type { Dayjs } from "dayjs";
import { can, num, query, send, useStore, type Master, type Page } from "./api";
import { DateFilter, ErrorState, MasterSelect, PageHeading, RefreshButton, useMutation, useResource, businessToday, yearLimits } from "./common";
import { ConfigurableTable } from "./ConfigurableTable";
import { PrecisionInputNumber } from "./PrecisionInputNumber";
import type { OfficeStock, OfficeMovement, OfficeReturnOption } from "../../api/src/schema";

interface EntryFields {
  warehouseId: string;
  mode: "add" | "restock";
  businessDate: Dayjs;
  quantity: number;
  notes?: string;
  name?: string;
  spec?: string;
  unit?: string;
  itemId?: string;
  recipient?: string;
  department?: string;
  purpose?: string;
  issueId?: string;
}
type Entry = { action: "stock" } | { action: "issue" | "return"; row: OfficeStock };

function OfficeEntry({ entry, warehouseId, onClose, onSaved }: {
  entry: Entry; warehouseId?: string; onClose: () => void; onSaved: () => void;
}) {
  const [form] = Form.useForm<EntryFields>();
  const [requestKey] = useState(() => crypto.randomUUID());
  const defaultMode = can("dictionary:create") ? "add" : "restock";
  const mode = Form.useWatch("mode", form) ?? defaultMode;
  const issueId = Form.useWatch("issueId", form);
  const stock = entry.action === "stock";
  const issue = entry.action === "issue";
  const row = stock ? undefined : entry.row;
  const label = stock ? "新增办公物料" : issue ? "领用" : "退回";
  const options = useResource<OfficeReturnOption[]>(entry.action === "return" ?
    `/office/returns?${query({ itemId: entry.row.item_id, warehouseId: entry.row.warehouse_id })}` : null);
  const items = useResource<Page<Master>>(stock && mode === "restock" ? "/dictionary?kind=office&pageSize=500" : null);
  const max = issue ? Number(row?.quantity) : Number(options.data?.find((option) => option.id === issueId)?.quantity);
  const { busy, run, error } = useMutation(stock ? "办公物料已入库" : `${label}已登记`, false);

  const submit = () => run(async () => {
    const v = await form.validateFields();
    const common = { warehouseId: row?.warehouse_id ?? v.warehouseId, businessDate: v.businessDate.format("YYYY-MM-DD"),
      quantity: v.quantity, notes: v.notes, requestKey };
    const body = stock ? mode === "add" ? { action: mode, name: v.name, spec: v.spec, unit: v.unit }
      : { action: mode, itemId: v.itemId }
      : issue ? { action: entry.action, itemId: entry.row.item_id, recipient: v.recipient, department: v.department, purpose: v.purpose }
        : { action: entry.action, itemId: entry.row.item_id, issueId: v.issueId };
    await send("/office/movements", { ...common, ...body });
  }, onSaved);

  return <Modal open title={row ? `${label} · ${row.name}` : label} okText="保存" confirmLoading={busy} onOk={submit}
    okButtonProps={{ disabled: entry.action === "return" && !options.data?.length }} onCancel={onClose}>
    <Form form={form} layout="vertical" initialValues={{ mode: defaultMode, warehouseId, businessDate: businessToday(), unit: "件" }}>
      {stock && can("dictionary:create") && <Form.Item name="mode">
        <Segmented options={[{ label: "新物料", value: "add" }, { label: "已有物料补库存", value: "restock" }]} />
      </Form.Item>}
      {stock && (mode === "add" ? <>
        <Form.Item name="name" label="办公物料名称" rules={[{ required: true, whitespace: true }]}>
          <Input placeholder="请输入办公物料名称" maxLength={100} />
        </Form.Item>
        <Form.Item name="spec" label="规格型号"><Input placeholder="请输入规格型号" maxLength={300} /></Form.Item>
        <Form.Item name="unit" label="计量单位" rules={[{ required: true, whitespace: true }]}>
          <Input placeholder="请输入计量单位，如盒或支" maxLength={100} />
        </Form.Item>
      </> : <Form.Item name="itemId" label="办公物料" rules={[{ required: true }]}>
        <Select showSearch optionFilterProp="label" placeholder="请选择已有办公物料" loading={items.loading}
          notFoundContent={items.error || undefined} options={items.data?.data.filter((item) => item.active).map((item) => ({
            value: item.id, label: [item.name, item.data.spec].filter(Boolean).join(" · "),
          }))} />
      </Form.Item>)}
      {stock ? <Form.Item name="warehouseId" label="仓库" rules={[{ required: true }]}>
        <MasterSelect kind="warehouse" placeholder="请选择仓库" />
      </Form.Item> : <p>{row?.warehouse} · 当前库存 {num(row?.quantity)} {row?.unit}</p>}
      {!stock && !issue && <>
        <Form.Item name="issueId" label="领用记录" rules={[{ required: true }]}>
          <Select showSearch optionFilterProp="label" placeholder="请选择要退回的领用记录" loading={options.loading}
            options={options.data?.map((option) => ({ value: option.id,
              label: [option.businessDate, option.recipient, option.department, `可退 ${num(option.quantity)} ${row?.unit}`].filter(Boolean).join(" · "),
            }))} />
        </Form.Item>
        <ErrorState error={options.error} />
        {!options.loading && !options.error && options.data?.length === 0 && <Alert type="info" title="这项物料暂无可退回的领用记录" />}
      </>}
      <Form.Item name="businessDate" label={`${stock ? "入库" : label}日期`} rules={[{ required: true }]}>
        <DatePicker {...yearLimits()} format="YYYY-MM-DD" placeholder={`请选择${stock ? "入库" : label}日期`} />
      </Form.Item>
      <Form.Item name="quantity" label={`${stock ? "入库" : label}数量`} rules={[{ required: true, type: "integer", min: 1,
        ...(Number.isFinite(max) ? { max } : {}), message: Number.isFinite(max) ? `请输入 1 至 ${max} 的整数` : "请输入正整数",
      }]}>
        <PrecisionInputNumber<number> min={1} max={Number.isFinite(max) ? max : 999999999} precision={0}
          placeholder={`请输入${stock ? "入库" : label}数量`} />
      </Form.Item>
      {issue && <>
        <Form.Item name="recipient" label="领用人" rules={[{ required: true, whitespace: true }]}>
          <Input placeholder="请输入领用人" maxLength={100} />
        </Form.Item>
        <Form.Item name="department" label="部门"><Input placeholder="请输入部门" maxLength={300} /></Form.Item>
        <Form.Item name="purpose" label="用途"><Input placeholder="请输入用途" maxLength={300} /></Form.Item>
      </>}
      <Form.Item name="notes" label="备注"><Input.TextArea placeholder="请输入备注" maxLength={300} rows={2} /></Form.Item>
      <ErrorState error={error} />
    </Form>
  </Modal>;
}

function OfficeHistory({ warehouseId, search, onClose }: { warehouseId?: string; search: string; onClose: () => void }) {
  const { start, end } = useStore();
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [start, end]);
  const result = useResource<Page<OfficeMovement>>(`/office/history?${query({ start, end, warehouseId, q: search, page, pageSize: 15 })}`);
  return <Drawer open title="领用退回流水" size="large" onClose={onClose}>
    <div style={{ marginBottom: "var(--ant-margin-sm)" }}><DateFilter /></div>
    <ErrorState error={result.error} />
    <ConfigurableTable<OfficeMovement> listKey="office:history" rowKey={(r) => `${r.document_id}:${r.item_id}`}
      dataSource={result.data?.data} loading={result.loading} scroll={{ x: 900 }}
      pagination={{ current: page, pageSize: 15, total: result.data?.total, onChange: setPage }} columns={[
        { key: "date", title: "日期", dataIndex: "business_date" },
        { key: "kind", title: "类型", render: (_, r) => <Tag color={r.kind === "office_out" ? "blue" : "green"}>
          {r.kind === "office_out" ? "领用" : "退回"}</Tag> },
        { key: "name", title: "办公物料", dataIndex: "name" },
        { key: "warehouse", title: "仓库", dataIndex: "warehouse" },
        { key: "quantity", title: "数量", render: (_, r) => <>{r.kind === "office_out" ? "−" : "+"}{num(r.quantity)} {r.unit}
          {r.status === "reversed" && <Tag>已撤销</Tag>}</> },
        { key: "recipient", title: "领用人 / 部门", render: (_, r) => [r.recipient, r.department].filter(Boolean).join(" / ") || "—" },
        { key: "notes", title: "用途 / 备注", render: (_, r) => [r.purpose, r.notes].filter(Boolean).join(" / ") || "—" },
      ]} />
  </Drawer>;
}

export function Office() {
  const [warehouseId, setWarehouse] = useState<string>();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [entry, setEntry] = useState<Entry>();
  const [history, setHistory] = useState(false);
  const writable = can("office:create") && can("office:post");
  const result = useResource<Page<OfficeStock>>(`/office?${query({ warehouseId, q: search, page, pageSize: 15 })}`);
  return <>
    <PageHeading title="办公物料" description="管理库存，在物料列表登记领用和退回" actions={<>
      <RefreshButton onClick={result.refresh} />
      <Button onClick={() => setHistory(true)}>领用退回流水</Button>
      {writable && <Button type="primary" onClick={() => setEntry({ action: "stock" })}>新增办公物料</Button>}
    </>} />
    <Space wrap style={{ marginBottom: "var(--ant-margin-lg)" }}>
      <MasterSelect kind="warehouse" placeholder="选择仓库" style={{ width: 220 }} value={warehouseId}
        onChange={(value) => { setWarehouse(value); setPage(1); }} />
      <Input.Search allowClear placeholder="搜索物料名称或规格" maxLength={100}
        onSearch={(value) => { setSearch(value.trim()); setPage(1); }} />
    </Space>
    <ErrorState error={result.error} />
    <ConfigurableTable<OfficeStock> listKey="office:stock" rowKey={(r) => `${r.item_id}:${r.warehouse_id}`} loading={result.loading}
      dataSource={result.data?.data} scroll={{ x: 720 }}
      pagination={{ current: page, pageSize: 15, total: result.data?.total, onChange: setPage }} columns={[
        { key: "name", title: "办公物料", render: (_, r) => <Space>{r.name}{!r.active && <Tag>已停用</Tag>}</Space> },
        { key: "spec", title: "规格型号", dataIndex: "spec" },
        { key: "warehouse", title: "仓库", dataIndex: "warehouse" },
        { key: "quantity", title: "可用库存", render: (_, r) => `${num(r.quantity)} ${r.unit}` },
        { key: "actions", title: "操作", hidden: !writable, render: (_, row) => <Space>
          <Button size="small" disabled={!row.active || Number(row.quantity) <= 0} onClick={() => setEntry({ action: "issue", row })}>领用</Button>
          <Button size="small" disabled={!row.active} onClick={() => setEntry({ action: "return", row })}>退回</Button>
        </Space> },
      ]} />
    {entry && <OfficeEntry entry={entry} warehouseId={warehouseId} onClose={() => setEntry(undefined)}
      onSaved={() => { setEntry(undefined); result.refresh(); }} />}
    {history && <OfficeHistory warehouseId={warehouseId} search={search} onClose={() => setHistory(false)} />}
  </>;
}
