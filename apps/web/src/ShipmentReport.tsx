import { useEffect, useState } from "react";
import { DownloadOutlined } from "@ant-design/icons";
import { Button, Card, Col, DatePicker, Drawer, Popconfirm, Row, Space, Statistic, Tag, Tooltip } from "antd";
import dayjs from "dayjs";
import type { DictionaryShipment, ShipmentSummary } from "../../api/src/dictionaryShipments";
import type { FreightRecord } from "../../api/src/schema";
import { can, downloadExcel, freightLabel, num, Page, query, send, useStore, yuan } from "./api";
import { canMaintainReceipt, FinancePaymentPopover } from "./Finance";
import {
  businessToday,
  DateFilter,
  ErrorState,
  MasterSelect,
  PageHeading,
  RefreshButton,
  useMutation,
  useResource,
  yearLimits,
} from "./common";
import { ConfigurableTable } from "./ConfigurableTable";
import { RawRecordDrawer } from "./Stock";

type PaymentHistoryTarget = { owner: string; name: string };

export function ShipmentReport({ kind }: { kind: "logistics" | "salesperson" }) {
  const logistics = kind === "logistics";
  const ownerLabel = logistics ? "物流单位" : "销售员";
  const priced = can("price:view");
  const receipts = !logistics && priced && can("finance:view");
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
    ] : [
      ["销售金额", yuan(summary?.gross ?? 0)],
      ["退货冲减", yuan(summary?.returned ?? 0)],
      ["销售净额", yuan(summary?.amount ?? 0)],
      ...(receipts ? [["累计已回款", yuan(summary?.received ?? 0)], ["待回款", yuan(summary?.outstanding ?? 0)]] : []),
    ]),
  ];
  const cardsPerRow = metrics.length > 6 ? 4 : Math.min(3, metrics.length);
  return <>
    <PageHeading title={logistics ? "物流明细" : "销售管理"}
      description={logistics ? "按出库日期统计已关联物流单位的发货及运费，到付由收货方支付。"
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
      loading={result.loading} dataSource={report?.data} scroll={{ x: receipts ? 1530 : 1290 }}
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
        { key: "outstanding", title: "待回款", hidden: !receipts, width: 135, align: "right",
          render: (_, r) => yuan(r.outstanding) },
        { key: "business_date", title: "出库日期", dataIndex: "business_date", width: 125 },
        { key: "actions", title: "操作", fixed: "right", width: 85,
          render: (_, row) => <Button size="small" onClick={() => setDetail(row)}>查看</Button> },
      ]} />
    {detail && <RawRecordDrawer key={detail.id} rootId={detail.id} rawContext={false}
      shipmentOutstanding={receipts ? detail.outstanding : undefined} onClose={() => setDetail(undefined)} />}
  </>;
}

export function LogisticsPayments() {
  const user = useStore((s) => s.user);
  const storeStart = useStore((s) => s.start);
  const storeEnd = useStore((s) => s.end);
  const yearStart = user?.lunarYear?.start;
  const yearEnd = user?.lunarYear?.end;
  const [[start, end], setRange] = useState<[string, string]>([yearStart ?? storeStart, yearEnd ?? storeEnd]);
  const [ownerId, setOwner] = useState<string>();
  const [history, setHistory] = useState<PaymentHistoryTarget>();
  useEffect(() => {
    if (yearStart && yearEnd) setRange([yearStart, yearEnd]);
  }, [yearStart, yearEnd]);
  const { minDate, maxDate } = yearLimits();
  const today = businessToday();
  const withinYear = (date: dayjs.Dayjs) => minDate && date.isBefore(minDate) ? minDate : date;
  const presets: { label: string; value: [dayjs.Dayjs, dayjs.Dayjs] }[] = [];
  if (minDate && maxDate) presets.push({ label: "当前年度", value: [minDate, maxDate] });
  if (today) presets.push(
    { label: "当天", value: [today, today] },
    { label: "近 7 天", value: [withinYear(today.subtract(6, "day")), today] },
    { label: "本月", value: [withinYear(today.startOf("month")), today] },
  );
  const result = useResource<{ summary?: ShipmentSummary; owners?: ShipmentSummary[]; total: number }>(
    `/documents/shipment-report?${query({ kind: "logistics", grouped: "1", ownerId, start, end })}`,
  );
  const report = result.error ? undefined : result.data;
  const summary = report?.summary;
  const owners = report?.owners ?? [];
  const metrics = [
    ["物流公司数", `${num(owners.length)} 家`],
    ["总计物流费用", summary?.amount === null ? "未登记" : yuan(summary?.amount ?? 0)],
    ["累计已支付物流费用", yuan(summary?.paid ?? 0)],
    ["待支付物流费用", yuan(summary?.outstanding ?? 0)],
  ];
  return <>
    <PageHeading title="付款管理"
      description="按物流公司汇总当前年度发货与运费，支持一单一付或多单合并付款；待支付仅统计现结运费，到付由收货方支付。"
      actions={<RefreshButton onClick={result.refresh} />} />
    <Space wrap style={{ marginBottom: 20 }}>
      <MasterSelect kind="logistics" includeInactive placeholder="全部物流公司" style={{ width: 240 }}
        value={ownerId} onChange={setOwner} />
      <DatePicker.RangePicker
        minDate={minDate}
        maxDate={maxDate}
        placeholder={["开始日期", "结束日期"]}
        value={[dayjs(start), dayjs(end)]}
        allowClear={false}
        onChange={(v) => {
          if (v?.[0] && v[1]) setRange([v[0].format("YYYY-MM-DD"), v[1].format("YYYY-MM-DD")]);
        }}
        presets={presets}
      />
    </Space>
    <ErrorState error={result.error} />
    <Row gutter={[16, 16]} style={{ marginBottom: 20 }}>
      {metrics.map(([title, value]) => (
        <Col key={title} xs={12} lg={6}>
          <Card size="small" loading={result.loading && !report}>
            <Statistic title={title} value={result.error ? "—" : value}
              styles={{ content: { fontSize: "var(--ant-font-size-heading-4)", overflowWrap: "anywhere" } }} />
          </Card>
        </Col>
      ))}
    </Row>
    <ConfigurableTable<ShipmentSummary> listKey="logistics:payments"
      rowKey={(row) => row.owner ?? row.owner_name ?? ""}
      loading={result.loading} dataSource={owners} scroll={{ x: 1080 }}
      pagination={{ pageSize: 15, showSizeChanger: false }}
      columns={[
        { key: "owner_name", title: "公司名称", dataIndex: "owner_name", width: 180 },
        { key: "quantity", title: "已发件数", dataIndex: "quantity", align: "right", width: 110, render: num },
        { key: "weight", title: "已发净重 kg", dataIndex: "weight", align: "right", width: 130, render: num },
        {
          key: "amount",
          title: "总计物流费用",
          dataIndex: "amount",
          align: "right",
          width: 150,
          render: (_, row) => {
            const text = row.amount == null ? "未登记" : yuan(row.amount);
            const breakdown = [
              row.prepaid != null && Number(row.prepaid) > 0 ? `现结 ${yuan(row.prepaid)}` : "",
              row.collect != null && Number(row.collect) > 0 ? `到付 ${yuan(row.collect)}` : "",
              row.missing ? `未登记 ${num(row.missing)} 笔` : "",
            ].filter(Boolean);
            return breakdown.length > 1 || (row.collect != null && Number(row.collect) > 0)
              ? <Tooltip title={breakdown.join(" · ")}><span>{text}</span></Tooltip>
              : text;
          },
        },
        { key: "paid", title: "累计已支付物流费用", dataIndex: "paid", align: "right", width: 165, render: yuan },
        { key: "outstanding", title: "待支付物流费用", dataIndex: "outstanding", align: "right", width: 160, render: yuan },
        {
          key: "actions",
          title: "操作",
          fixed: "right",
          width: 210,
          render: (_, row) => {
            if (!row.owner) return null;
            return <Space>
              {canMaintainReceipt() && (Number(row.outstanding ?? 0) > 0 ? (
                <FinancePaymentPopover direction="payment" onSaved={result.refresh} record={{
                  party_id: row.owner,
                  party_name: row.owner_name ?? "物流公司",
                  allocated: row.paid ?? "0",
                  outstanding: row.outstanding ?? "0",
                  item_name: `出库日期 ${start} 至 ${end}`,
                  freight: { start, end },
                }} />
              ) : (
                <Tooltip title="暂无待付现结运费">
                  <Button size="small" type="link" disabled>登记付款</Button>
                </Tooltip>
              ))}
              <Button size="small" onClick={() => setHistory({ owner: row.owner!, name: row.owner_name ?? "物流公司" })}>
                查看付款记录
              </Button>
            </Space>;
          },
        },
      ]} />
    {history && <FreightHistory owner={history} start={start} end={end} onClose={() => setHistory(undefined)} onChange={result.refresh} />}
  </>;
}

function FreightHistory({ owner, start, end, onClose, onChange }: {
  owner: PaymentHistoryTarget; start: string; end: string; onClose: () => void; onChange: () => void;
}) {
  const result = useResource<FreightRecord[]>(`/finance/freight/${owner.owner}/payments?${query({ start, end })}`);
  const { run, busy, error } = useMutation("已撤销付款", false);
  return <Drawer open size="min(1100px, 100vw)" title={`${owner.name} · 付款记录`} onClose={onClose}>
    <p>{`仅列出 ${start} 至 ${end} 出库的发货所对应的付款金额。`}</p>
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
