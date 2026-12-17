import { CustomerStatementExport } from "./CustomerStatementExport";
import { ConfigurableTable } from "./ConfigurableTable";
import { type ComponentRef, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Divider,
  Form,
  Input,
  Modal,
  Popover,
  Row,
  Select,
  Space,
  Statistic,
} from "antd";
import dayjs from "dayjs";
import type { Dayjs } from "dayjs";
import type { TableColumnsType } from "antd";
import { can, Master, num, query, send, useStore, yuan } from "./api";
import { RawRecordDrawer } from "./Stock";
import { PrecisionInputNumber } from "./PrecisionInputNumber";
import {
  DateFilter,
  ErrorState,
  MasterSelect,
  PageHeading,
  RefreshButton,
  useMutation,
  useResource,
  businessToday,
  yearLimits,
} from "./common";
export interface Charge {
  id: string;
  document_id: string;
  party_id: string;
  business_date: string;
  party_name: string;
  item_name: string;
  amount: string;
  allocated: string;
  confirmed: boolean;
  sales_amount: string;
  returned: string;
  outstanding: string;
  version: string;
  latest_receipt_id: string | null;
  latest_receipt_amount: string;
}
interface Payment {
  id: string;
  party_id: string;
  party_name: string;
  amount: string;
  allocated: string;
  unallocated: string;
  direction: string;
  business_date: string;
  original_amount: string;
  correction: string;
  method: string;
  reference: string;
}
interface ReceiptChange {
  id: string;
  before_amount: string;
  after_amount: string;
  difference: string;
  reason: string;
  business_date: string;
  operator: string;
  created_at: string;
}
interface FinanceData {
  summary: Record<string, string>;
  data: Charge[];
  total: number;
  payments: Payment[];
}
interface ReceiptValues {
  amount: string;
  businessDate: string;
  method?: string;
  paymentId?: string;
  reason?: string;
}
interface ReceiptRecord {
  id: string;
  amount: string;
  business_date: string;
  method: string;
  reference: string;
  operator: string;
  created_at: string;
  version?: string;
}
type ReceiptAccount = FinancePaymentRecord & Partial<Pick<Charge, "version" | "latest_receipt_id" | "latest_receipt_amount">>;
interface ReceiptData {
  current: Partial<ReceiptAccount>;
  receipts: ReceiptRecord[];
  changes: ReceiptChange[];
}
export const canMaintainReceipt = () => ["finance:view", "finance:create", "finance:post", "price:view", "price:edit"].every(can);
const receiptsPath = (id: string, deposit: boolean) =>
  deposit ? `/tubes/shipments/${id}/receipts` : `/finance/shipments/${id}/receipts`;
export function receiptRegistrationTotal(current: string, amount?: string) {
  if (amount === undefined || !/^\d+(\.\d{1,2})?$/.test(current) || !/^\d{1,12}(\.\d{1,2})?$/.test(amount)) return undefined;
  const cents = (value: string) => {
    const [whole = "0", fraction = ""] = value.split(".");
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  };
  const increment = cents(amount);
  if (increment <= 0n) return undefined;
  const total = cents(current) + increment;
  return `${total / 100n}.${(total % 100n).toString().padStart(2, "0")}`;
}
export function ReceiptRegistrationPreview({ current, amount, direction = "receipt" }: { current: string; amount?: string; direction?: "receipt" | "payment" }) {
  if (!can("price:view")) return null;
  const total = receiptRegistrationTotal(current, amount);
  const label = direction === "receipt" ? "回款" : "付款";
  return <Space wrap style={{ marginBottom: 16 }}>
    <span>当前累计已{label}：{yuan(current)}</span>
    <span>本次{label}：{total ? yuan(amount) : "待填写"}</span>
    <span>预计保存后累计：{total ? yuan(total) : "—"}</span>
  </Space>;
}
export function receiptRegistrationError(error: unknown) {
  const detail = error instanceof Error ? error.message : typeof error === "string" ? error : "回款登记失败，请核对表单后重试";
  return /version.*(?:invalid input|expected string|received undefined)/i.test(detail)
    ? "回款窗口与服务版本不一致，请刷新页面并重新打开回款记录；重试前先核对记录，避免重复登记"
    : detail;
}
export function ReceiptSummary({ record, deposit = false }: { record: FinancePaymentRecord; deposit?: boolean }) {
  if (!can("price:view")) return null;
  return <Row gutter={[16, 16]} style={{ marginBottom: 20 }}>
    {[[deposit ? "在客应收押金" : "货款（净应收）", record.amount], [deposit ? "实际回款" : "累计已回款", record.allocated], [deposit ? "待回押金" : "还差多少回完", record.outstanding]].map(([title, value]) =>
      <Col xs={24} sm={8} key={title}><Statistic title={title} value={yuan(value)} /></Col>)}
  </Row>;
}
export function ReceiptCell({ record, onSaved, paymentId = record.latest_receipt_id, amount = record.latest_receipt_amount,
  version = record.version, deposit = false, editable = true }: {
  record: ReceiptAccount; onSaved: () => void; paymentId?: string | null; amount?: string;
  version?: string; deposit?: boolean; editable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [requestKey, setKey] = useState(crypto.randomUUID());
  const [form] = Form.useForm<{ amount: string }>();
  const target = Form.useWatch("amount", form);
  const reducing = Number(target ?? amount) < Number(amount);
  const { busy, run, error } = useMutation();
  if (!can("price:view")) return null;
  return <Space>
    {paymentId ? yuan(amount) : "—"}
    {editable && canMaintainReceipt() && paymentId && <Popover trigger="click" open={open} placement="bottomRight"
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        if (next) { form.resetFields(); form.setFieldsValue({ amount }); setKey(crypto.randomUUID()); }
      }}
      title={deposit ? "更正押金回款金额" : "更正原回款金额"}
      content={<Form form={form} layout="vertical" style={{ width: 320 }}>
        <Form.Item name="amount" label="本次回款金额 元" extra="金额最多两位小数" rules={[{ required: true }]}>
          <PrecisionInputNumber<string> stringMode min="0" step="0.01" precision={2} placeholder="请输入更正后的回款金额" />
        </Form.Item>
        <ErrorState error={error} />
        <Space><Button onClick={() => setOpen(false)} disabled={busy}>取消</Button>
          <Button type="primary" loading={busy} disabled={reducing && !can("finance:reverse")}
            onClick={() => run(async () => {
              const values = await form.validateFields();
              await send(`${receiptsPath(record.document_id, deposit)}/${paymentId}/amount`, { ...values, version, requestKey });
            }, () => { setOpen(false); onSaved(); })}>保存</Button></Space>
        {reducing && !can("finance:reverse") && <p>减少回款需要财务撤销权限。</p>}
      </Form>}><Button size="small" type="link" aria-label="专项更正原回款金额">更正</Button></Popover>}
  </Space>;
}
export type FinancePaymentRecord = Pick<Charge, "id" | "document_id" | "party_id" | "business_date" | "party_name" | "item_name" | "amount" | "allocated" | "outstanding">;
type FreightAccount = Pick<FinancePaymentRecord, "party_id" | "party_name" | "item_name" | "allocated" | "outstanding"> & {
  freight: { start: string; end: string; shipmentId?: string };
};
export function FinancePaymentPopover({ record, direction = "receipt", payments, onSaved, deposit = false }: {
  record: FinancePaymentRecord | FreightAccount; direction?: "receipt" | "payment"; payments?: Payment[]; onSaved: () => void; deposit?: boolean;
}) {
  const freight = "freight" in record;
  const byCarrier = freight && !record.freight.shipmentId;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLSpanElement>(null);
  const amountInput = useRef<ComponentRef<typeof PrecisionInputNumber>>(null);
  const methods = useResource<{ data: Master[] }>(open ? "/dictionary?kind=method&pageSize=500" : null);
  const [form] = Form.useForm<ReceiptValues>();
  const amount = Form.useWatch("amount", form);
  const paymentId = Form.useWatch("paymentId", form);
  const existing = direction === "payment" ? payments?.find((p) => p.id === paymentId) : undefined;
  const [requestKey, setKey] = useState(crypto.randomUUID());
  const label = direction === "receipt" ? "回款" : "付款";
  const { busy, run, error, clearError } = useMutation(`${label}登记成功`, false);
  const close = () => { setOpen(false); trigger.current?.querySelector("button")?.focus({ preventScroll: true }); };
  if (!canMaintainReceipt()) return null;
  return <span ref={trigger}><Popover trigger="click" placement="bottomRight" open={open} title={`登记${deposit ? "押金" : ""}${label} · ${record.party_name}`}
    afterOpenChange={(visible) => {
      if (visible && (document.activeElement === document.body || trigger.current?.contains(document.activeElement))) {
        amountInput.current?.focus({ preventScroll: true });
      }
    }}
    onOpenChange={(next) => {
      if (busy) return;
      setOpen(next);
      if (next) { clearError(); form.resetFields(); form.setFieldsValue({ businessDate: businessToday()?.format("YYYY-MM-DD") }); setKey(crypto.randomUUID()); }
    }} content={<div style={{ width: 320, maxWidth: "calc(100vw - 48px)", maxHeight: "65vh", overflowY: "auto", overscrollBehavior: "contain" }}>
      <p>{record.item_name}</p>
      {deposit && <p>本行待回押金 <strong>{yuan(record.outstanding)}</strong></p>}
      {freight && <p>待付现结运费 <strong>{yuan(record.outstanding)}</strong>
        {record.freight.shipmentId ? "，仅抵扣本笔发货。" : "，按出库日期从早到晚抵扣。"}</p>}
      <ReceiptRegistrationPreview current={record.allocated} amount={amount} direction={direction} />
      <Form<ReceiptValues> form={form} layout="vertical" scrollToFirstError={{ focus: true }} initialValues={{ businessDate: businessToday()?.format("YYYY-MM-DD") }}
        onFinish={(values) => run(async () => {
          try {
            if (freight) {
              await send(`/finance/freight/${record.party_id}/payments`, { ...values, ...record.freight, requestKey });
            } else {
              const path = direction === "receipt" ? receiptsPath(record.document_id, deposit) : `/finance/charges/${record.id}/payments`;
              await send(path, { ...values, issueId: deposit ? record.id : undefined, reason: values.reason ?? "", paymentId: direction === "payment" ? values.paymentId : undefined, method: existing ? undefined : values.method, requestKey });
            }
          } catch (error: unknown) { throw new Error(receiptRegistrationError(error)); }
        }, () => { close(); onSaved(); })}>
        <Form.Item name="amount" label={`本次${label}金额 元`} extra="金额最多两位小数" rules={[{ required: true },
          { validator: (_, value) => (deposit || freight) && Number(value) > Number(record.outstanding)
            ? Promise.reject(new Error(`不能超过${freight ? "待付运费" : "本行待回押金"} ${yuan(record.outstanding)}`)) : Promise.resolve() }]}>
          <PrecisionInputNumber<string> ref={amountInput} stringMode min="0.01" step="0.01" precision={2} placeholder={`请输入本次${label}金额`} />
        </Form.Item>
        {direction === "payment" && !freight && <Form.Item name="paymentId" label="付款来源"><Select allowClear placeholder="登记本次实际付款"
          options={payments?.filter((p) => p.party_id === record.party_id && p.direction === direction && Number(p.unallocated) > 0)
            .map((p) => ({ value: p.id, label: `${p.business_date} · ${p.method} · 未分配 ${yuan(p.unallocated)}` }))}
          onChange={(id: string | undefined) => { const p = payments?.find((entry) => entry.id === id); form.setFieldsValue({ businessDate: p?.business_date ?? businessToday()?.format("YYYY-MM-DD"), method: undefined }); }} /></Form.Item>}
        <Form.Item
          name="businessDate"
          label={`本次实际${label}日期`}
          rules={[{ required: true }]}
          getValueProps={(value: string | undefined) => ({ value: value ? dayjs(value) : null })}
          normalize={(value: Dayjs | null) => value?.format("YYYY-MM-DD")}
        >
          <DatePicker {...yearLimits()} format="YYYY-MM-DD" placeholder={`请选择实际${label}日期`} disabled={!!existing} style={{ width: "100%" }} />
        </Form.Item>
        {!existing && <Form.Item name="method" label="结算方式" rules={[{ required: true }]}><Select allowClear showSearch optionFilterProp="label" placeholder="请选择结算方式"
          loading={methods.loading} notFoundContent={methods.error || undefined} options={methods.data?.data.filter((m) => m.active).map((m) => ({ value: m.name, label: m.name }))} /></Form.Item>}
        <Form.Item name="reason" label={`${label}说明 / 凭证`} rules={direction === "payment" ? [{ required: true, whitespace: true }] : []}><Input maxLength={300} placeholder={`请输入${label}说明或凭证号`} /></Form.Item>
        <ErrorState error={receiptRegistrationError(error)} />
        <Space><Button onClick={close} disabled={busy}>取消</Button><Button type="primary" htmlType="submit" loading={busy}>保存</Button></Space>
      </Form>
    </div>}><Button size="small" type="link" aria-label={byCarrier ? "按单位登记付款" : `登记本次${label}`}>{byCarrier ? "按单位登记付款" : `登记${label}`}</Button></Popover></span>;
}
export function FinanceReceiptModal({ record, onSaved, onClose, deposit = false, editable = true }: {
  record: ReceiptAccount; onSaved: () => void; onClose: () => void; deposit?: boolean; editable?: boolean;
}) {
  const result = useResource<ReceiptData>(receiptsPath(record.document_id, deposit) + (deposit ? `?issueId=${record.id}` : ""));
  const current = { ...record, ...result.data?.current };
  const refresh = () => { result.refresh(); onSaved(); };
  if (!can(deposit ? "tubes:view" : "finance:view") || !can("price:view")) return null;
  return <Modal open title={`${deposit ? "筒管押金回款" : "回款"} · ${current.party_name}`} width={900} footer={null} onCancel={onClose}>
    <p>{current.item_name} · 出库日期 {current.business_date}</p>
    <ReceiptSummary record={current} deposit={deposit} />
    <ErrorState error={result.error} />
    <Divider titlePlacement="start">每次回款记录</Divider>
    <ConfigurableTable<ReceiptRecord> listKey={deposit ? "tubes:deposit-receipts" : "finance:shipment-receipts"} rowKey="id"
      loading={result.loading} dataSource={result.data?.receipts} scroll={{ x: 760 }} columns={[
        { key: "business_date", title: "回款日期", dataIndex: "business_date" },
        { key: "amount", title: "本次回款金额", hidden: !can("price:view"), render: (_, r) => <ReceiptCell record={current} paymentId={r.id} amount={r.amount} version={r.version} deposit={deposit} editable={editable} onSaved={refresh} /> },
        { key: "method", title: "结算方式", dataIndex: "method" },
        { key: "reference", title: "说明 / 凭证", dataIndex: "reference" },
        { key: "operator", title: "登记人", dataIndex: "operator" },
        { key: "created_at", title: "登记时间", dataIndex: "created_at", render: (v: string) => dayjs(v).format("YYYY-MM-DD HH:mm:ss") },
      ]} />
    <Divider titlePlacement="start">回款修改历史</Divider>
    <ConfigurableTable<ReceiptChange> listKey={deposit ? "tubes:deposit-receipt-changes" : "finance:shipment-receipt-changes"} rowKey="id"
      loading={result.loading} dataSource={result.data?.changes} scroll={{ x: 760 }} columns={[
        { key: "business_date", title: "回款 / 更正日期", dataIndex: "business_date" },
        { key: "difference", title: "本次变动", hidden: !can("price:view"), dataIndex: "difference", render: yuan },
        { key: "before_amount", title: deposit ? "更正前金额" : "维护前累计", hidden: !can("price:view"), dataIndex: "before_amount", render: yuan },
        { key: "after_amount", title: deposit ? "更正后金额" : "维护后累计", hidden: !can("price:view"), dataIndex: "after_amount", render: yuan },
        { key: "reason", title: "维护说明", dataIndex: "reason" },
        { key: "operator", title: "操作人", dataIndex: "operator" },
        { key: "created_at", title: "维护时间", dataIndex: "created_at", render: (v: string) => dayjs(v).format("YYYY-MM-DD HH:mm:ss") },
      ]} />
  </Modal>;
}
export function financeShipmentColumns({ onView, onReceipt, onSaved, payments }: {
  onView: (id: string) => void; onReceipt: (record: Charge) => void; onSaved: () => void; payments: Payment[];
}): TableColumnsType<Charge> {
  return [
    { key: "party_name", title: "客户", dataIndex: "party_name" },
    { key: "item_name", title: "货品 / 批次（全单）", width: 180, dataIndex: "item_name" },
    { key: "sales_amount", hidden: !can("price:view"), title: "销售金额（全单）", dataIndex: "sales_amount", render: yuan },
    { key: "returned", hidden: !can("price:view"), title: "退货 / 调整", dataIndex: "returned", render: yuan },
    { key: "amount", hidden: !can("price:view"), title: "净应收（全单）", dataIndex: "amount", render: yuan },
    { key: "allocated", hidden: !can("price:view"), title: "累计已回款", width: 200, render: (_, record) => <Space wrap>
      {yuan(record.allocated)}
      <FinancePaymentPopover record={record} payments={payments} onSaved={onSaved} />
    </Space> },
    { key: "outstanding", hidden: !can("price:view"), title: "待回款", dataIndex: "outstanding", render: yuan },
    { key: "business_date", title: "出库业务日期", dataIndex: "business_date" },
    { key: "actions", title: "操作", width: 140, render: (_, r) => <Space>
      {can("warehouse:view") && <Button size="small" aria-label="查看本笔出库" onClick={() => onView(r.document_id)}>查看</Button>}
      {can("finance:view") && can("price:view") && <Button size="small" aria-label="回款记录与本次回款" onClick={() => onReceipt(r)}>回款</Button>}
    </Space> },
  ];
}
export function Finance() {
  const { start, end } = useStore();
  const [customerId, setCustomer] = useState<string>();
  const [itemId, setItem] = useState<string>();
  const [page, setPage] = useState(1);
  const result = useResource<FinanceData>(
    `/finance/shipments?${query({ start, end, customerId, itemId, page, pageSize: 15 })}`,
  );
  const [detail, setDetail] = useState<string>();
  const [receipt, setReceipt] = useState<Charge>();
  return (
    <>
      <PageHeading
        title="销售出库回款"
        description="每笔出库一行 · 按次登记回款，累计及未回货款实时更新"
        actions={<><CustomerStatementExport customerId={customerId} /><RefreshButton onClick={result.refresh} /></>}
      />
      <Space wrap style={{ marginBottom: 20 }}>
        <DateFilter />
        <MasterSelect
          kind="customer"
          value={customerId}
          onChange={(v) => {
            setCustomer(v);
            setPage(1);
          }}
          style={{ width: 220 }}
        />
        <MasterSelect
          kind="product"
          value={itemId}
          onChange={(v) => {
            setItem(v);
            setPage(1);
          }}
          style={{ width: 220 }}
        />
      </Space>
      <ErrorState error={result.error} />
      <Row gutter={[16, 16]} style={{ marginBottom: 20 }}>
        {[
          ["receivable", "所选出库净应收"],
          ["received", "所选出库累计已回款"],
          ["outstandingReceivable", "所选出库待回款"],
        ].map(([key, title]) => (
          <Col xs={12} xl={6} key={key}>
            <Card loading={result.loading}>
              <Statistic
                title={title}
                value={yuan(result.data?.summary[key!])}
              />
            </Card>
          </Col>
        ))}
        <Col xs={12} xl={6}>
          <Card loading={result.loading}>
            <Statistic
              title="货物总计"
              value={num(result.data?.summary.shipmentWeight ?? "0")}
              suffix="kg"
            />
          </Card>
        </Col>
      </Row>
      <Alert
        showIcon
        title="日期按出库业务日期筛选。货品筛选按整笔出库汇总金额和重量。"
        style={{ marginBottom: 20 }}
      />
      <ConfigurableTable<Charge>
        listKey="finance:charges"
        rowKey="id"
        loading={result.loading}
        dataSource={result.data?.data}
        scroll={{ x: 1050 }}
        pagination={{
          current: page,
          pageSize: 15,
          total: result.data?.total,
          onChange: setPage,
        }}
        columns={financeShipmentColumns({ onView: setDetail, onReceipt: setReceipt, onSaved: result.refresh, payments: result.data?.payments ?? [] })}
      />
      {receipt && <FinanceReceiptModal key={receipt.document_id} record={receipt} onSaved={result.refresh} onClose={() => setReceipt(undefined)} />}
      {detail && <RawRecordDrawer key={detail} rootId={detail} rawContext={false}
        shipmentOutstanding={result.data?.data.find((row) => row.document_id === detail)?.outstanding}
        onClose={() => setDetail(undefined)} />}
    </>
  );
}
