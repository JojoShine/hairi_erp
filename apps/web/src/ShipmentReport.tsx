import { useEffect, useState } from "react";
import { DownloadOutlined } from "@ant-design/icons";
import { Button, Card, Col, Drawer, Popconfirm, Row, Space, Statistic, Tag, Tooltip } from "antd";
import type { DictionaryShipment, ShipmentSummary } from "../../api/src/dictionaryShipments";
import type { FreightRecord } from "../../api/src/schema";
import { can, downloadExcel, freightLabel, num, Page, query, send, useStore, yuan } from "./api";
import { canMaintainReceipt, FinancePaymentPopover } from "./Finance";
import { DateFilter, ErrorState, MasterSelect, PageHeading, RefreshButton, useMutation, useResource } from "./common";
import { ConfigurableTable } from "./ConfigurableTable";
import { RawRecordDrawer } from "./Stock";

type PaymentHistoryTarget = { owner: string; name: string; shipmentId?: string };

export function ShipmentReport({ kind }: { kind: "logistics" | "salesperson" }) {
  const logistics = kind === "logistics";
  const ownerLabel = logistics ? "物流单位" : "销售员";
  const priced = can("price:view");
  const receipts = !logistics && priced && can("finance:view");
  const payments = logistics && priced && can("finance:view");
  const [history, setHistory] = useState<PaymentHistoryTarget>();
  const { start, end } = useStore();
  const [ownerId, setOwner] = useState<string>();
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<DictionaryShipment>();
  useEffect(() => { setPage(1); }, [start, end]);
  const filters = { kind, ownerId, start, end };
  const exportName = logistics ? "物流明细" : "销售明细";
  const { busy, run } = useMutation("已生成" + exportName);
  const result = useResource<Page<DictionaryShipment> & { summary?: ShipmentSummary }>(
    `/documents/shipment-report?${query({ ...filters, page, pageSize: 15 })}`,
  );
  const report = result.error ? undefined : result.data;
  const summary = report?.summary;
  const metrics = [
    ["发货单数", `${num(report?.total ?? 0)} 笔`],
    [logistics ? "发货净重" : "销售净重", `${num(summary?.weight ?? 0)} kg`],
    ...(!priced ? [] : logistics ? [
      ["物流费用合计", summary?.amount === null ? "未登记" : yuan(summary?.amount ?? 0)],
      ["现结费用", yuan(summary?.prepaid ?? 0)],
      ["到付费用", yuan(summary?.collect ?? 0)],
      ["未登记运费", `${num(summary?.missing ?? 0)} 笔`],
      ...(payments ? [["累计已付款", yuan(summary?.paid ?? 0)], ["待付款", yuan(summary?.outstanding ?? 0)]] : []),
    ] : [
      ["销售金额", yuan(summary?.gross ?? 0)],
      ["退货冲减", yuan(summary?.returned ?? 0)],
      ["销售净额", yuan(summary?.amount ?? 0)],
      ...(receipts ? [["累计已回款", yuan(summary?.received ?? 0)], ["待回款", yuan(summary?.outstanding ?? 0)]] : []),
    ]),
  ];
  const cardsPerRow = metrics.length > 6 ? 4 : Math.min(3, metrics.length);
  const carrier = payments && ownerId && summary?.owner === ownerId && !result.loading
    ? { ...summary, owner: ownerId, owner_name: report?.data[0]?.owner_name ?? "物流单位" } : undefined;
  const register = (row: ShipmentSummary | DictionaryShipment) => {
    if (!canMaintainReceipt() || !row.owner || row.paid == null || row.outstanding == null) return null;
    const shipment = "id" in row ? row : undefined;
    if (Number(row.outstanding) <= 0) {
      const missing = shipment && (!shipment.freightMethod || shipment.amount == null);
      return <Tooltip title={missing ? "请先在出库登记中补充运输方式和物流费用" : "暂无待付现结运费"}>
        <Button size="small" type="link" disabled>{shipment ? "登记付款" : "按单位登记付款"}</Button>
      </Tooltip>;
    }
    return <FinancePaymentPopover direction="payment" onSaved={result.refresh} record={{
      party_id: row.owner, party_name: row.owner_name ?? "物流单位", allocated: row.paid, outstanding: row.outstanding,
      item_name: shipment ? [shipment.business_date, shipment.customer, shipment.waybill || shipment.items].filter(Boolean).join(" · ")
        : `出库日期 ${start} 至 ${end}`,
      freight: { start, end, shipmentId: shipment?.id },
    }} />;
  };
  return <>
    <PageHeading title={logistics ? "物流管理" : "销售管理"}
      description={logistics ? "按出库日期统计，现结运费可逐单登记付款，也可选择物流单位后统一登记。到付由收货方支付。"
        : "按出库日期统计已关联销售员的发货，销售净额已扣除关联退货"}
      actions={<>
        {can("warehouse:export") && <Button icon={<DownloadOutlined />} loading={busy} disabled={result.loading || !report?.total}
          onClick={() => run(() => downloadExcel(`/documents/shipment-report/export?${query(filters)}`, exportName))}>
          导出{exportName}
        </Button>}
        <RefreshButton onClick={result.refresh} />
      </>} />
    <Space wrap style={{ marginBottom: 20 }}>
      <MasterSelect kind={kind} includeInactive placeholder={`全部${ownerLabel}`} style={{ width: 240 }}
        value={ownerId} onChange={id => { setOwner(id); setPage(1); }} />
      <DateFilter />
      {carrier && <>
        {register(carrier)}
        <Button onClick={() => setHistory({ owner: carrier.owner, name: carrier.owner_name })}>单位付款记录</Button>
      </>}
    </Space>
    <ErrorState error={result.error} />
    <Row gutter={[16, 16]} style={{ marginBottom: 20 }}>
      {metrics.map(([title, value], index) => (
        <Col key={title} xs={12}
          lg={24 / (index < cardsPerRow ? cardsPerRow : metrics.length - cardsPerRow)}
          xl={metrics.length <= 6 ? { flex: "1 1 0" } : undefined} xxl={{ flex: "1 1 0" }}>
          <Card size="small" loading={result.loading && !report}>
            <Statistic title={title} value={result.error ? "—" : value}
              styles={{ content: { fontSize: "var(--ant-font-size-heading-4)", overflowWrap: "anywhere" } }} />
          </Card>
        </Col>
      ))}
    </Row>
    <ConfigurableTable<DictionaryShipment> listKey={`shipment-report:${kind}`}
      fallbackListKey={`dictionary:${kind}:shipments`} rowKey="id"
      loading={result.loading} dataSource={report?.data} scroll={{ x: payments ? 1710 : receipts ? 1530 : 1290 }}
      pagination={{ current: page, pageSize: 15, total: report?.total, onChange: setPage, showSizeChanger: false }}
      columns={[
        { key: "owner", title: ownerLabel, dataIndex: "owner_name", width: 145 },
        { key: "customer", title: "采购客户", dataIndex: "customer", width: 150 },
        { key: "items", title: "发货货品 / 批次", dataIndex: "items" },
        { key: "quantity", title: "件数", dataIndex: "quantity", align: "right", width: 85, render: num },
        { key: "weight", title: "净重 kg", dataIndex: "weight", align: "right", width: 110, render: num },
        { key: "waybill", title: "运单 / 车牌", hidden: !logistics, width: 160,
          render: (_, r) => [r.waybill, r.vehicle].filter(Boolean).join(" / ") || "—" },
        { key: "freightMethod", title: "运输方式", hidden: !logistics, width: 110, dataIndex: "freightMethod", render: freightLabel },
        { key: "gross", title: "销售金额", hidden: logistics || !priced, width: 135, align: "right", dataIndex: "gross", render: yuan },
        { key: "returned", title: "退货冲减", hidden: logistics || !priced, width: 120, align: "right", dataIndex: "returned", render: yuan },
        { key: "amount", title: logistics ? "物流费用" : "销售净额", hidden: !priced, width: 135, align: "right",
          render: (_, r) => r.amount == null ? "未登记" : yuan(r.amount) },
        { key: "received", title: "累计已回款", hidden: !receipts, width: 135, align: "right", dataIndex: "received", render: yuan },
        { key: "paid", title: "累计已付款", hidden: !payments, width: 210,
          render: (_, row) => row.freightMethod === "collect" ? "—" : <Space wrap>
            {row.freightMethod && row.amount != null ? yuan(row.paid) : "—"}
            {register(row)}
          </Space> },
        { key: "outstanding", title: logistics ? "待付款" : "待回款", hidden: !receipts && !payments, width: 135, align: "right",
          render: (_, r) => !logistics || (r.freightMethod === "prepaid" && r.amount != null) ? yuan(r.outstanding) : "—" },
        { key: "business_date", title: "出库日期", dataIndex: "business_date", width: 125 },
        { key: "actions", title: "操作", fixed: "right", width: payments ? 165 : 85,
          render: (_, row) => {
            const { owner } = row;
            return <Space>
              <Button size="small" onClick={() => setDetail(row)}>查看</Button>
              {payments && owner && row.freightMethod === "prepaid" &&
                <Button size="small" onClick={() => setHistory({ owner, name: row.owner_name, shipmentId: row.id })}>付款记录</Button>}
            </Space>;
          } },
      ]} />
    {history && <FreightHistory owner={history} start={start} end={end} onClose={() => setHistory(undefined)} onChange={result.refresh} />}
    {detail && <RawRecordDrawer key={detail.id} rootId={detail.id} rawContext={false}
      shipmentOutstanding={receipts ? detail.outstanding : undefined} onClose={() => setDetail(undefined)} />}
  </>;
}

function FreightHistory({ owner, start, end, onClose, onChange }: {
  owner: PaymentHistoryTarget; start: string; end: string; onClose: () => void; onChange: () => void;
}) {
  const result = useResource<FreightRecord[]>(`/finance/freight/${owner.owner}/payments?${query({ start, end, shipmentId: owner.shipmentId })}`);
  const { run, busy, error } = useMutation("已撤销付款", false);
  return <Drawer open size="min(1100px, 100vw)" title={`${owner.name} · ${owner.shipmentId ? "本单付款记录" : "单位付款记录"}`} onClose={onClose}>
    <p>{owner.shipmentId ? "仅列出本单对应的付款金额。跨单付款请在单位付款记录中核对或撤销。" : `仅列出 ${start} 至 ${end} 出库的发货所对应的付款金额。`}</p>
    <ErrorState error={error || result.error} />
    <ConfigurableTable<FreightRecord> listKey="freight:history" rowKey="id" scroll={{ x: 960 }}
      loading={result.loading || busy} dataSource={result.data} pagination={{ pageSize: 15, showSizeChanger: false }}
      columns={[
        { key: "amount", title: "付款金额", width: 120, align: "right", dataIndex: "amount", render: yuan },
        { key: "method", title: "结算方式", width: 110, dataIndex: "method" },
        { key: "shipments", title: "出库日期 / 运单或单号 / 抵扣金额", dataIndex: "shipments" },
        { key: "reason", title: "付款说明 / 凭证", width: 150, dataIndex: "reason" },
        { key: "operator", title: "登记人", width: 100, dataIndex: "operator" },
        { key: "business_date", title: "付款日期", width: 120, dataIndex: "business_date" },
        { key: "actions", title: "状态", width: 115, fixed: "right", render: (_, row) => row.voided_at ? <Tag>已撤销</Tag>
          : !row.complete ? <Tag>部分匹配</Tag> : can("finance:reverse") && can("price:edit") ?
            <Popconfirm title={`撤销这笔 ${yuan(row.amount)} 付款？`} description="关联发货的待付款将恢复，付款记录保留。"
              onConfirm={() => run(() => send(`/finance/freight/payments/${row.id}/void`, {}), () => { result.refresh(); onChange(); })}>
              <Button size="small" danger disabled={busy}>撤销付款</Button>
            </Popconfirm> : <Tag color="green">已付款</Tag> },
      ]} />
  </Drawer>;
}
