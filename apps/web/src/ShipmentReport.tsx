import { useEffect, useState } from "react";
import { DownloadOutlined } from "@ant-design/icons";
import { Button, Card, Col, Row, Space, Statistic } from "antd";
import type { DictionaryShipment, ShipmentSummary } from "../../api/src/dictionaryShipments";
import { can, downloadExcel, freightLabel, num, Page, query, useStore, yuan } from "./api";
import { DateFilter, ErrorState, MasterSelect, PageHeading, RefreshButton, useMutation, useResource } from "./common";
import { ConfigurableTable } from "./ConfigurableTable";
import { RawRecordDrawer } from "./Stock";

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
    ...(logistics || !priced ? [["发货净重", `${num(summary?.weight ?? 0)} kg`]] : []),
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
  return <>
    <PageHeading title={logistics ? "物流管理" : "销售管理"}
      description={logistics ? "按出库日期统计已关联物流单位的发货，组合出库只计一次运费"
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
      {metrics.map(([title, value]) => (
        <Col key={title} xs={12} lg={metrics.length === 6 ? 8 : 24 / metrics.length} xl={24 / metrics.length}>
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
        { key: "outstanding", title: "待回款", hidden: !receipts, width: 135, align: "right", dataIndex: "outstanding", render: yuan },
        { key: "business_date", title: "出库日期", dataIndex: "business_date", width: 125 },
        { key: "actions", title: "操作", fixed: "right", width: 85,
          render: (_, row) => <Button size="small" onClick={() => setDetail(row)}>查看</Button> },
      ]} />
    {detail && <RawRecordDrawer key={detail.id} rootId={detail.id} rawContext={false}
      shipmentOutstanding={detail.outstanding} onClose={() => setDetail(undefined)} />}
  </>;
}
