import { lazy, Suspense, useState } from "react";
import type { Dayjs } from "dayjs";
import { Button, Card, DatePicker, Flex, Form, Modal, Progress, Spin, Table, Tooltip, Typography } from "antd";
import {
  AccountBookOutlined,
  ShopOutlined,
  ContainerOutlined,
  InboxOutlined,
  InfoCircleOutlined,
} from "@ant-design/icons";
import { ConfigurableTable } from "./ConfigurableTable";
import { PrecisionInputNumber } from "./PrecisionInputNumber";
import { businessToday, DateFilter, ErrorState, MasterSelect, RefreshButton, useMutation, useResource, yearLimits } from "./common";
import { can, labels, num, query, send, useStore, yuan } from "./api";

const DashboardCharts = lazy(() =>
  import("./DashboardCharts").then((module) => ({
    default: module.DashboardCharts,
  })),
);

interface StockItem {
  name: string;
  spec: string;
  quantity: string;
  weight: string;
}
interface Balance {
  category: string;
  ending_quantity: string;
  ending_weight: string;
  batches: number;
  details: StockItem[];
}
interface Ranking {
  name: string;
  orders: number;
  quantity: string;
  weight: string;
}
interface DashboardData {
  inventory: Balance[];
  shipping: {
    customers: number;
    quantity: string;
    weight: string;
    sales?: string;
  };
  products?: (Ranking & { spec: string })[];
  customers?: (Ranking & { id: string })[];
  finance?: { receivable: string; received: string; outstanding: string };
  tubes?: {
    customers: number;
    specs: number;
    sent: string;
    returned: string;
    balance: string;
    deposit?: string;
  };
  capacity: {
    workshopId: string;
    name: string;
    actual: string;
    plan: string | null;
  }[];
  trends: {
    date: string;
    category: string;
    incoming: string;
    outgoing: string;
  }[];
  shippingTrends: { date: string; quantity: string }[];
  planNote: string;
  priceNote: string;
}

function Metric({ label, value, attention }: { label: string; value: string; attention?: boolean }) {
  return (
    <div className="dashboard-stat">
      <span>{label}</span>
      <strong className={attention ? "dashboard-attention" : undefined}>{value}</strong>
    </div>
  );
}

function RankingTable({
  title,
  rows,
}: {
  title: string;
  rows: ((Ranking & { spec: string }) | (Ranking & { id: string }))[];
}) {
  return (
    <Card
      title={title}
      extra={<Typography.Text type="secondary">按净发货重量 · 前 5 名</Typography.Text>}
    >
      <Table
        bordered
        rowKey={(row) => ("id" in row ? row.id : JSON.stringify([row.name, row.spec]))}
        size="middle"
        pagination={false}
        dataSource={rows}
        locale={{ emptyText: "所选期间暂无净发货" }}
        columns={[
          {
            key: "name",
            title: "名称",
            render: (_, row) => (
              <>
                {row.name}
                {"spec" in row && row.spec && (
                  <div>
                    <Typography.Text type="secondary">{row.spec}</Typography.Text>
                  </div>
                )}
              </>
            ),
          },
          { key: "orders", title: "发货单数", dataIndex: "orders", align: "right", render: num },
          { key: "quantity", title: "件数", dataIndex: "quantity", align: "right", render: num },
          { key: "weight", title: "净重 kg", dataIndex: "weight", align: "right", render: num },
        ]}
      />
    </Card>
  );
}

function StockTable({ raw, balance, onView }: { raw: boolean; balance?: Balance; onView: () => void }) {
  const items = balance?.details ?? [];
  const showQuantity = !raw || items.some(item => Number(item.quantity) !== 0);
  return (
    <Card
      className="dashboard-inventory"
      title={raw ? <><InboxOutlined />原料库存</> : <><ShopOutlined />成品库存</>}
      extra={<Typography.Link onClick={onView}>{raw ? "原料台账" : "库存查看"}</Typography.Link>}
    >
      <Table<StockItem>
        bordered
        rowKey={row => JSON.stringify([row.name, row.spec])}
        size="middle"
        dataSource={items}
        locale={{ emptyText: raw ? "暂无原料库存" : "暂无成品库存" }}
        pagination={{ pageSize: 5, hideOnSinglePage: true, showSizeChanger: false, size: "small" }}
        columns={[
          { title: raw ? "原料名称" : "成品名称", dataIndex: "name" },
          { title: "规格型号", dataIndex: "spec", render: (value: string) => value || "—" },
          { title: raw ? "库存数量" : "库存件数", hidden: !showQuantity, dataIndex: "quantity", align: "right", render: num },
          { title: "净重 kg", dataIndex: "weight", align: "right", render: num },
        ]}
        summary={() => items.length > 0 && balance && (
          <Table.Summary.Row>
            <Table.Summary.Cell index={0} colSpan={2}>合计（{items.length} 种）</Table.Summary.Cell>
            {showQuantity && <Table.Summary.Cell index={2} align="right">{num(balance.ending_quantity)}</Table.Summary.Cell>}
            <Table.Summary.Cell index={showQuantity ? 3 : 2} align="right">{num(balance.ending_weight)}</Table.Summary.Cell>
          </Table.Summary.Row>
        )}
      />
    </Card>
  );
}

function WorkshopPlan({ workshopId, onSaved }: { workshopId?: string; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm<{ businessDate: Dayjs; workshopId: string; itemId: string; weight: number }>();
  const { busy, run } = useMutation();
  return <>
    <Button type="link" size="small" onClick={() => setOpen(true)}>维护日计划</Button>
    <Modal open={open} title="车间每日生产计划" destroyOnHidden onCancel={() => setOpen(false)}
      confirmLoading={busy} onOk={() => run(async () => {
        const plan = await form.validateFields();
        await send("/dictionary/plans", { ...plan, businessDate: plan.businessDate.format("YYYY-MM-DD") });
      }, () => { setOpen(false); onSaved(); })}>
      <Form form={form} layout="vertical" clearOnDestroy initialValues={{ businessDate: businessToday(), workshopId }}>
        <Form.Item name="businessDate" label="计划日期" rules={[{ required: true }]}>
          <DatePicker {...yearLimits()} placeholder="请选择计划日期" />
        </Form.Item>
        <Form.Item name="workshopId" label="车间" rules={[{ required: true }]}>
          <MasterSelect kind="workshop" />
        </Form.Item>
        <Form.Item name="itemId" label="货品" rules={[{ required: true }]}>
          <MasterSelect kind="product" />
        </Form.Item>
        <Form.Item name="weight" label="计划净重 kg" rules={[{ required: true }]}>
          <PrecisionInputNumber min={0.001} precision={3} placeholder="请输入计划净重" />
        </Form.Item>
      </Form>
    </Modal>
  </>;
}

export function Dashboard() {
  const { start, end, setPage } = useStore();
  const [workshopId, setWorkshop] = useState<string>();
  const [warehouseId, setWarehouse] = useState<string>();
  const { data, error, loading, refresh } = useResource<DashboardData>(
    `/dashboard?${query({ start, end, workshopId, warehouseId })}`,
  );
  const raw = data?.inventory.find((x) => x.category === "raw");
  const stock = data?.inventory.find((x) => x.category === "product");
  const { shipping, capacity = [], finance, tubes } = data ?? {};
  const output = capacity.reduce((sum, row) => sum + Number(row.actual), 0);
  const collectionRate =
    finance && Number(finance.receivable) > 0
      ? Math.round((Number(finance.received) / Number(finance.receivable)) * 10000) / 100
      : null;
  const metrics = [
    {
      label: "期末原料结存",
      value: num(raw?.ending_weight ?? 0),
      unit: "kg",
      note: `涉及 ${num(raw?.batches ?? 0)} 个批次`,
    },
    {
      label: "期末成品结存",
      value: num(stock?.ending_weight ?? 0),
      unit: "kg",
      note: `${num(stock?.ending_quantity ?? 0)} 件 · ${num(stock?.batches ?? 0)} 个批次`,
    },
    {
      label: "生产入库",
      value: num(output),
      unit: "kg",
      note: `${capacity.filter((row) => Number(row.actual) > 0).length} 个车间有产出`,
    },
    {
      label: "净发货",
      value: num(shipping?.weight ?? 0),
      unit: "kg",
      note: `${num(shipping?.quantity ?? 0)} 件 · ${num(shipping?.customers ?? 0)} 家客户`,
    },
  ];
  if (shipping?.sales !== undefined) {
    metrics.push({
      label: "报价货款",
      value: yuan(shipping.sales),
      unit: "",
      note: "不含筒管押金",
    });
  }
  const link = (page: string, text: string) => (
    <Typography.Link onClick={() => setPage(page)}>{text}</Typography.Link>
  );
  const accountNote = workshopId ? "包含所选车间货品的发货按整单统计。" : "";
  return (
    <div className="dashboard">
      <Flex className="page-heading" justify="space-between" align="center" wrap gap="small">
        <Typography.Title level={3} style={{ margin: 0 }}>
          经营概览
        </Typography.Title>
        <Flex gap="small" wrap className="dashboard-filters">
          <MasterSelect
            kind="workshop"
            placeholder="全部车间"
            value={workshopId}
            onChange={setWorkshop}
          />
          <MasterSelect
            kind="warehouse"
            placeholder="全部仓库"
            value={warehouseId}
            onChange={setWarehouse}
          />
          <DateFilter />
          <RefreshButton onClick={refresh} />
        </Flex>
      </Flex>
      <ErrorState error={error} />
      {!error &&
        (!data ? (
          <Spin />
        ) : (
          <Spin spinning={loading}>
            <div className="dashboard-body">
              <Card className="dashboard-metrics">
                {metrics.map(({ label, value, unit, note }) => (
                  <div key={label}>
                    <div>
                      {label}
                      {label === "报价货款" && (
                        <Tooltip title={data.priceNote}>
                          <InfoCircleOutlined />
                        </Tooltip>
                      )}
                    </div>
                    <strong>
                      {value} <small>{unit}</small>
                    </strong>
                    <span>{note}</span>
                  </div>
                ))}
              </Card>
              <div className="dashboard-groups">
                {can("raw:view") && <StockTable raw balance={raw} onView={() => setPage("raw-stock")} />}
                {can("warehouse:view") && <StockTable raw={false} balance={stock} onView={() => setPage("stock")} />}
                {finance && (
                  <Card
                    title={
                      <>
                        <AccountBookOutlined />
                        出库回款
                        <Tooltip title={`按出库日期筛选，展示当前回款进度。${accountNote}`}>
                          <InfoCircleOutlined />
                        </Tooltip>
                      </>
                    }
                    extra={link("finance", "财务管理")}
                  >
                    <div className="dashboard-stats">
                      <Metric label="净应收" value={yuan(finance.receivable)} />
                      <Metric label="累计已回款" value={yuan(finance.received)} />
                      <Metric
                        label="待回款"
                        value={yuan(finance.outstanding)}
                        attention={Number(finance.outstanding) > 0}
                      />
                    </div>
                    <div className="dashboard-recovery">
                      <span>回款率</span>
                      {collectionRate === null ? (
                        <Typography.Text type="secondary">暂无应收款</Typography.Text>
                      ) : (
                        <Progress percent={collectionRate} format={() => `${collectionRate}%`} />
                      )}
                    </div>
                  </Card>
                )}
                {tubes && (
                  <Card
                    title={
                      <>
                        <ContainerOutlined />
                        筒管往来
                        <Tooltip
                          title={`发出、归还按期间统计，在客数量与押金按截止日计算。${accountNote}`}
                        >
                          <InfoCircleOutlined />
                        </Tooltip>
                      </>
                    }
                    extra={link("tubes", "筒管管理")}
                  >
                    <div className="dashboard-stats">
                      <Metric label="期间发出" value={`${num(tubes.sent)} 个`} />
                      <Metric label="期间归还" value={`${num(tubes.returned)} 个`} />
                      <Metric label="在客数量" value={`${num(tubes.balance)} 个`} />
                      <Metric label="未还清客户" value={`${num(tubes.customers)} 家`} />
                      <Metric label="在客规格" value={`${num(tubes.specs)} 种`} />
                      {tubes.deposit !== undefined && (
                        <Metric label="在客应收押金" value={yuan(tubes.deposit)} />
                      )}
                    </div>
                  </Card>
                )}
              </div>
              {data.products && data.customers && (
                <div className="dashboard-rankings">
                  <RankingTable title="货品发货排行" rows={data.products} />
                  <RankingTable title="客户发货排行" rows={data.customers} />
                </div>
              )}
              <Suspense fallback={<Spin description="正在加载业务图表" />}>
                <DashboardCharts
                  start={start}
                  end={end}
                  trends={data.trends}
                  shipping={data.shippingTrends}
                  capacity={capacity}
                  warehouseFiltered={!!warehouseId}
                />
              </Suspense>
              <div className="dashboard-tables">
                <Card
                  title={
                    <>
                      车间产量 · kg
                      <Tooltip title={data.planNote}>
                        <InfoCircleOutlined />
                      </Tooltip>
                      {can("dictionary:edit") && <WorkshopPlan workshopId={workshopId} onSaved={refresh} />}
                    </>
                  }
                >
                  <ConfigurableTable
                    listKey="dashboard:capacity"
                    rowKey="workshopId"
                    size="middle"
                    pagination={false}
                    dataSource={capacity}
                    columns={[
                      { key: "name", title: "车间", dataIndex: "name" },
                      {
                        key: "actual",
                        title: "实际产量",
                        dataIndex: "actual",
                        render: num,
                        align: "right",
                      },
                      {
                        key: "plan",
                        title: "计划产量",
                        dataIndex: "plan",
                        align: "right",
                        render: (v: string | null) => (v === null ? "未维护" : num(v)),
                      },
                      {
                        key: "attainment",
                        title: "达成率",
                        width: "30%",
                        render: (_, row) => {
                          if (!Number(row.plan))
                            return <Typography.Text type="secondary">未维护</Typography.Text>;
                          const percent = Math.round((Number(row.actual) / Number(row.plan)) * 100);
                          return <Progress percent={percent} format={() => `${percent}%`} size="small" />;
                        },
                      },
                    ]}
                  />
                </Card>
                <Card title="每日流转 · kg">
                  <ConfigurableTable
                    listKey="dashboard:trends"
                    rowKey={(row) => row.date + row.category}
                    size="small"
                    dataSource={data.trends}
                    pagination={{ pageSize: 5, hideOnSinglePage: true, showSizeChanger: false }}
                    columns={[
                      { key: "date", title: "日期", dataIndex: "date" },
                      {
                        key: "category",
                        title: "类别",
                        dataIndex: "category",
                        render: (v: string) => labels[v],
                      },
                      {
                        key: "incoming",
                        title: "入库",
                        dataIndex: "incoming",
                        render: num,
                        align: "right",
                      },
                      {
                        key: "outgoing",
                        title: "出库",
                        dataIndex: "outgoing",
                        render: num,
                        align: "right",
                      },
                    ]}
                  />
                </Card>
              </div>
            </div>
          </Spin>
        ))}
    </div>
  );
}
