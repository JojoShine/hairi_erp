import { useEffect, useState } from "react";
import { Button, Card, Col, DatePicker, Form, Modal, Row, Space, Statistic, Switch, Spin, Tabs, Tag, Typography } from "antd";
import dayjs from "dayjs";
import type { TubeShipmentDetail } from "../../api/src/schema";
import { can, num, query, send, useStore, yuan, yuanForQuantity } from "./api";
import { DateFilter, DetailFields, ErrorState, MasterSelect, PageHeading, RefreshButton, useMutation, useResource, businessToday, yearLimits } from "./common";
import { ConfigurableTable } from "./ConfigurableTable";
import { FinancePaymentPopover, type FinancePaymentRecord } from "./Finance";
import { PrecisionInputNumber } from "./PrecisionInputNumber";
import { RawRecordDrawer } from "./Stock";

interface TubeRow {
  id: string;
  document_id: string;
  customer_id: string;
  customer_name: string;
  item_name: string;
  business_date: string;
  spec_name: string;
  spec_detail?: string | null;
  quantity: number;
  unit_price?: string;
  returned: string;
  balance: string;
  current_balance: string;
  waived: boolean;
  active: boolean;
  amount?: string;
  shipmentFinancials?: Pick<FinancePaymentRecord, "amount" | "allocated" | "outstanding"> & {
    totalDeposit?: string;
    returnCredit?: string;
    settled?: string;
  };
}
interface TubeReturn {
  id: string;
  document_id: string;
  shipment_date: string;
  customer_name: string;
  spec_name: string;
  quantity: number;
  business_date: string;
  refund?: string;
}
interface TubeReport {
  data: TubeRow[];
  total: number;
  summary: { sent: number; returned: number; balance: number; deposit?: string };
  returns: TubeReturn[];
}
const tubeUnitPrice = (value: string) => `${value.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "")} 元/个`;
function TubeSpec({ name, spec }: { name: string; spec?: string | null }) {
  return <Space orientation="vertical" size={0}>
    <Typography.Text strong>{name}</Typography.Text>
    {spec && spec !== name && <Typography.Text type="secondary">{spec}</Typography.Text>}
  </Space>;
}

function TubeDetails({ id }: { id: string }) {
  const result = useResource<TubeShipmentDetail>(`/tubes/shipments/${id}`);
  return <Space orientation="vertical" style={{ width: "100%", marginBottom: "var(--ant-margin)" }}>
    <ErrorState error={result.error} />
    {result.loading && <Spin />}
    {result.data && <TubeDetailContent detail={result.data} />}
  </Space>;
}

export function TubeDetailContent({ detail }: { detail: TubeShipmentDetail }) {
  const priced = can("price:view");
  return <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
    <DetailFields title="筒管信息" items={[
      { key: "waived", label: "押金方式", children: <Tag color={detail.waived ? "green" : undefined}>{detail.waived ? "免押金" : "收押金"}</Tag> },
    ]} />
    {detail.issues.length ? detail.issues.map((issue, index) => <DetailFields key={issue.id}
      title={`筒管明细${detail.issues.length > 1 ? ` ${index + 1}` : ""}`}
      items={[
        { key: "name", label: "筒管规格", children: <TubeSpec name={issue.name} spec={issue.spec} /> },
        { key: "quantity", label: "发出数量（个）", children: num(issue.quantity) },
        { key: "returned", label: "已归还（个）", children: num(issue.returned) },
        { key: "balance", label: "在客数量（个）", children: num(issue.balance) },
        ...(priced ? [
          { key: "unitPrice", label: "押金单价", children: issue.unit_price === undefined ? "—" : tubeUnitPrice(issue.unit_price) },
          { key: "subtotal", label: "押金小计", children: issue.unit_price === undefined ? "—" : yuanForQuantity(issue.quantity, issue.unit_price) },
        ] : []),
      ]} />) : <Typography.Text type="secondary">暂无筒管明细</Typography.Text>}
    {priced && detail.issues.length > 0 && detail.deposit !== undefined && <DetailFields title="合计" items={[
      { key: "deposit", label: "押金总价", children: yuan(detail.deposit) },
      ...(detail.remainingDeposit !== undefined ? [{ key: "remaining", label: "剩余押金（在客）", children: yuan(detail.remainingDeposit) }] : []),
    ]} />}
  </Space>;
}

function TubeShipmentEditor({ row, onClose, onSaved }: {
  row: TubeRow; onClose: () => void; onSaved: () => void;
}) {
  const result = useResource<TubeShipmentDetail>(`/tubes/shipments/${row.document_id}`);
  const detail = result.data;
  const [form] = Form.useForm<{ waived: boolean; issues: { quantity: number; unitPrice: string }[] }>();
  const waived = Form.useWatch("waived", form) ?? row.waived;
  const { busy, run, error } = useMutation("筒管明细已保存");
  useEffect(() => {
    if (detail) form.setFieldsValue({ waived: detail.waived,
      issues: detail.issues.map((issue) => ({ quantity: issue.quantity, unitPrice: issue.unit_price })),
    });
  }, [detail, form]);
  const issues = detail?.issues.map((issue, index) => ({ ...issue, index })) ?? [];
  const orderedIssues = [...issues.filter((issue) => issue.id === row.id), ...issues.filter((issue) => issue.id !== row.id)];
  return <Modal open title={`修改筒管明细 · ${row.customer_name}`} onCancel={onClose} confirmLoading={busy}
    loading={result.loading} okButtonProps={{ disabled: !detail || !issues.some((issue) => issue.id === row.id) }}
    onOk={() => run(async () => {
      if (!detail) return;
      const values = await form.validateFields();
      await send(`/tubes/shipments/${row.document_id}`, {
        expectedRevision: detail.revision,
        waived: values.waived,
        issues: issues.map(({ id, index }) => ({
          ...values.issues[index], id, unitPrice: values.waived ? "0" : values.issues[index]!.unitPrice,
        })),
      }, "PATCH");
    }, onSaved)}>
    <ErrorState error={result.error} />
    <Form form={form} layout="vertical">
      <Form.Item name="waived" label="整笔发货免押金" valuePropName="checked">
        <Switch disabled={issues.some((issue) => issue.returned > 0)} />
      </Form.Item>
      {orderedIssues.map(({ id, index, name, returned }) => <Card key={id} size="small" title={name} style={{ marginBottom: 12 }}>
        <Row gutter={16}>
          <Col xs={24} sm={12}>
            <Form.Item name={["issues", index, "quantity"]} label="发出数量" rules={[{ required: true }]}>
              <PrecisionInputNumber min={Math.max(1, returned)}
                max={1000000} precision={0} placeholder="请输入发出数量" />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name={["issues", index, "unitPrice"]} label="押金单价 元/个" rules={[{ required: !waived }]}
              getValueProps={waived ? () => ({ value: "0" }) : undefined}>
              <PrecisionInputNumber<string> min="0" precision={4} stringMode placeholder="请输入押金单价"
                disabled={waived || returned > 0} />
            </Form.Item>
          </Col>
        </Row>
      </Card>)}
      <ErrorState error={error} />
    </Form>
  </Modal>;
}

function TubeReturnModal({ row, date, onClose, onSaved }: {
  row: TubeRow; date: string; onClose: () => void; onSaved: () => void;
}) {
  const [quantity, setQuantity] = useState<number | null>(1);
  const [businessDate, setDate] = useState(date);
  const [requestKey] = useState(() => crypto.randomUUID());
  const { busy, run, error } = useMutation("筒管归还已登记");
  const max = Number(row.current_balance);
  const validQuantity = quantity !== null && Number.isInteger(quantity) && quantity > 0 && quantity <= max;
  const unitPrice = can("price:view") ? row.waived ? "0" : row.unit_price : undefined;
  return <Modal open title={`筒管归还 · ${row.customer_name}`} onCancel={onClose} confirmLoading={busy}
    okButtonProps={{ disabled: !validQuantity }}
    onOk={() => run(async () => {
      if (!businessDate) throw new Error("请选择归还日期");
      if (!validQuantity) throw new Error("请填写有效归还数量");
      await send("/tubes/returns", { issueId: row.id, quantity, businessDate, requestKey });
    }, onSaved)}>
    <Form layout="vertical">
      <Form.Item label="筒管规格">
        <Space orientation="vertical" size={4}>
          <TubeSpec name={row.spec_name} spec={row.spec_detail} />
          <Typography.Text type="secondary">可归还 {num(max)} 个</Typography.Text>
        </Space>
      </Form.Item>
      <Form.Item label="归还日期">
        <DatePicker {...yearLimits()} format="YYYY-MM-DD" placeholder="请选择归还日期" value={businessDate ? dayjs(businessDate) : null} allowClear={false}
          onChange={(value) => { if (value) setDate(value.format("YYYY-MM-DD")); }} />
      </Form.Item>
      <Form.Item label="归还数量">
        <PrecisionInputNumber min={1} max={max}
          precision={0} placeholder="请输入归还数量" value={quantity} onChange={setQuantity} />
      </Form.Item>
      {unitPrice !== undefined && <div aria-live="polite">
        <Statistic title={`本次应退押金 · 单价 ${tubeUnitPrice(unitPrice)}`}
          value={validQuantity ? yuanForQuantity(quantity, unitPrice) : "—"} />
      </div>}
      <ErrorState error={error} />
    </Form>
  </Modal>;
}

export function Tubes() {
  const { start, end } = useStore();
  const [customerId, setCustomer] = useState<string>();
  const [itemId, setItem] = useState<string>();
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<TubeRow>();
  const [returning, setReturning] = useState<TubeRow>();
  const [detail, setDetail] = useState<string>();
  useEffect(() => { setPage(1); }, [start, end]);
  const result = useResource<TubeReport>(`/tubes?${query({ start, end, customerId, itemId, page, pageSize: 15 })}`);
  const priced = can("price:view");
  const rows = result.data?.data ?? [];
  const rowCounts = new Map<string, number>();
  for (const row of rows) rowCounts.set(row.document_id, (rowCounts.get(row.document_id) ?? 0) + 1);
  const shipmentCell = (row: TubeRow, index = 0) => ({
    rowSpan: rows[index - 1]?.document_id === row.document_id ? 0 : rowCounts.get(row.document_id) ?? 1,
  });
  return <>
    <PageHeading title="客户筒管台账" description="按筒管规格查看发出、归还与押金回款"
      actions={<RefreshButton onClick={result.refresh} />} />
    <Space wrap style={{ marginBottom: 20 }}>
      <DateFilter />
      <MasterSelect kind="customer" style={{ width: 240 }} value={customerId}
        onChange={(value) => { setCustomer(value); setPage(1); }} />
      <MasterSelect kind="product" placeholder="选择发货货品" style={{ width: 240 }} value={itemId}
        onChange={(value) => { setItem(value); setPage(1); }} />
    </Space>
    <ErrorState error={result.error} />
    <Row gutter={[16, 16]} style={{ marginBottom: 20 }}>
      {([["sent", "期间发出"], ["returned", "期间归还"], ["balance", "截止日在客"]] as const).map(([key, title]) =>
        <Col xs={12} md={6} key={key}><Card><Statistic title={title} value={num(result.data?.summary[key] ?? 0)} /></Card></Col>)}
      {priced && <Col xs={12} md={6}><Card>
        <Statistic title="截止日在客应收押金" value={yuan(result.data?.summary.deposit)} />
      </Card></Col>}
    </Row>
    <Tabs items={[
      { key: "issues", label: "筒管押金回款情况", children: <>
        {priced && <Typography.Paragraph type="secondary">累计已收含实际回款和归还抵扣，按整笔发货显示。</Typography.Paragraph>}
        <ConfigurableTable<TubeRow> listKey="tubes:issues" rowKey="id" loading={result.loading}
          dataSource={rows}
          pagination={{ current: page, pageSize: 15, total: result.data?.total, onChange: setPage }}
          scroll={{ x: priced ? 1830 : 1120 }}
          columns={[
            { key: "business_date", title: "发货日期", dataIndex: "business_date", width: 120 },
            { key: "customer_name", title: "客户", dataIndex: "customer_name", width: 140, onCell: shipmentCell },
            { key: "item_name", title: "发货货品 / 批次", dataIndex: "item_name", width: 210, onCell: shipmentCell },
            { key: "spec_name", title: "筒管规格", width: 150, render: (_, row) => <TubeSpec name={row.spec_name} spec={row.spec_detail} /> },
            { key: "quantity", title: "发出（个）", dataIndex: "quantity", width: 90, align: "right", render: num },
            { key: "returned", title: "已归还（个）", dataIndex: "returned", width: 105, align: "right", render: num },
            { key: "balance", title: "在客（个）", dataIndex: "balance", width: 90, align: "right", render: num },
            { key: "unit_price", title: "押金单价", hidden: !priced, width: 125, align: "right",
              render: (_, row) => row.unit_price === undefined ? "—" : tubeUnitPrice(row.unit_price) },
            { key: "waived", title: "免押金", width: 90, render: (_, row) => row.waived ? <Tag color="green">是</Tag> : "否" },
            { key: "totalDeposit", title: "总押金", hidden: !priced, width: 120, align: "right", onCell: shipmentCell,
              render: (_, row) => row.shipmentFinancials?.totalDeposit === undefined ? "—" : yuan(row.shipmentFinancials.totalDeposit) },
            { key: "deposit", title: "在客应收押金", hidden: !priced, width: 130, align: "right", render: (_, row) => yuan(row.amount) },
            { key: "allocated", title: "累计已收押金", hidden: !priced, width: 180, onCell: shipmentCell, render: (_, row) => {
              const account = row.shipmentFinancials;
              return <Space orientation="vertical" size={0}>
                <Space wrap>
                  {yuan(account?.settled ?? account?.allocated)}
                  {row.active && account && Number(account.outstanding) > 0 &&
                    <FinancePaymentPopover deposit record={{
                      id: row.document_id, document_id: row.document_id, party_id: row.customer_id, party_name: row.customer_name,
                      item_name: row.item_name, business_date: row.business_date, ...account,
                    }} onSaved={result.refresh} />}
                </Space>
                {Number(account?.returnCredit) > 0 && <Typography.Text type="secondary">
                  归还抵扣 {yuan(account?.returnCredit)}
                </Typography.Text>}
              </Space>;
            } },
            { key: "outstanding", title: "待回押金", hidden: !priced, width: 120, onCell: shipmentCell,
              render: (_, row) => yuan(row.shipmentFinancials?.outstanding) },
            { key: "actions", title: "操作", width: 175, render: (_, row) => <Space wrap>
              {can("warehouse:view") && <Button size="small" onClick={() => setDetail(row.document_id)}>查看</Button>}
              {row.active && can("warehouse:view") && can("tubes:post") && Number(row.current_balance) > 0 &&
                <Button size="small" onClick={() => setReturning(row)}>归还</Button>}
              {row.active && priced && can("tubes:edit") && can("price:edit") &&
                <Button size="small" onClick={() => setEditing(row)}>修改</Button>}
            </Space> },
          ]}
        />
      </> },
      { key: "returns", label: "归还流水", children: (
        <ConfigurableTable<TubeReturn> listKey="tubes:returns" rowKey="id" dataSource={result.data?.returns}
          loading={result.loading} scroll={{ x: 760 }} columns={[
            { key: "business_date", title: "归还日期", dataIndex: "business_date" },
            { key: "shipment_date", title: "发货日期", dataIndex: "shipment_date" },
            { key: "customer_name", title: "客户", dataIndex: "customer_name" },
            { key: "spec_name", title: "筒管规格", dataIndex: "spec_name" },
            { key: "quantity", title: "归还数量", dataIndex: "quantity" },
            { key: "refund", title: "应退押金参考", dataIndex: "refund", hidden: !priced, render: yuan },
            { key: "actions", title: "操作", render: (_, row) => can("warehouse:view") &&
              <Button size="small" onClick={() => setDetail(row.document_id)}>查看发货</Button> },
          ]} />
      ) },
    ]} />
    {editing && <TubeShipmentEditor key={editing.id} row={editing}
      onClose={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); result.refresh(); }} />}
    {returning && <TubeReturnModal key={returning.id} row={returning} date={businessToday()?.format("YYYY-MM-DD") ?? ""}
      onClose={() => setReturning(undefined)} onSaved={() => { setReturning(undefined); result.refresh(); }} />}
    {detail && <RawRecordDrawer key={detail} rootId={detail} rootSummary={<TubeDetails id={detail} />}
      rawContext={false} onClose={() => setDetail(undefined)} />}
  </>;
}
