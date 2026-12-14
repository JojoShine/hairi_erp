import { lazy, Suspense, useState } from "react";
import { Card, Flex, Progress, Spin, Table, Tooltip, Typography } from "antd";
import {
  AccountBookOutlined,
  CarOutlined,
  ContainerOutlined,
  InboxOutlined,
  InfoCircleOutlined,
} from "@ant-design/icons";
import { ConfigurableTable } from "./ConfigurableTable";
import { DateFilter, ErrorState, MasterSelect, RefreshButton, useResource } from "./common";
import { can, labels, num, query, useStore, yuan } from "./api";

const DashboardCharts = lazy(() =>
  import("./DashboardCharts").then((module) => ({
    default: module.DashboardCharts,
  })),
);

interface Balance {
  category: string;
  incoming_quantity: string;
  incoming_weight: string;
  outgoing_quantity: string;
  outgoing_weight: string;
  ending_quantity: string;
  ending_weight: string;
  batches: number;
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
    orders: number;
    customers: number;
    pending: number;
    review: number;
    verified: number;
    combined: number;
    legacy: number;
    canceled: number;
    quantity: string;
    weight: string;
    sales?: string;
  };
  returns: { quantity: string; weight: string; linked_quantity: string; linked_weight: string };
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

function flow(label: string, incoming = "0", outgoing = "0", ending = "0") {
  const change = Number(incoming) - Number(outgoing);
  return { label, incoming, outgoing, ending, change, opening: Number(ending) - change };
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
                <Card
                  title={
                    <>
                      <InboxOutlined />
                      库存流转
                    </>
                  }
                  extra={
                    <Flex gap="middle">
                      {can("raw:view") && link("raw-stock", "原料台账")}
                      {can("warehouse:view") && link("stock", "成品库存")}
                    </Flex>
                  }
                >
                  <Table
                    size="middle"
                    pagination={false}
                    rowKey="label"
                    dataSource={[
                      flow("原料 kg", raw?.incoming_weight, raw?.outgoing_weight, raw?.ending_weight),
                      flow(
                        "成品 kg",
                        stock?.incoming_weight,
                        stock?.outgoing_weight,
                        stock?.ending_weight,
                      ),
                      flow(
                        "成品件数",
                        stock?.incoming_quantity,
                        stock?.outgoing_quantity,
                        stock?.ending_quantity,
                      ),
                    ]}
                    columns={[
                      { title: "类别", dataIndex: "label" },
                      { title: "期初", dataIndex: "opening", align: "right", render: num },
                      { title: "入库", dataIndex: "incoming", align: "right", render: num },
                      { title: "出库", dataIndex: "outgoing", align: "right", render: num },
                      {
                        title: "净变化",
                        dataIndex: "change",
                        align: "right",
                        render: (value: number) => (
                          <Typography.Text
                            type={value > 0 ? "success" : value < 0 ? "warning" : undefined}
                          >
                            {value > 0 ? "+" : ""}
                            {num(value)}
                          </Typography.Text>
                        ),
                      },
                      { title: "期末", dataIndex: "ending", align: "right", render: num },
                    ]}
                  />
                </Card>
                <Card
                  title={
                    <>
                      <CarOutlined />
                      发货与退货
                    </>
                  }
                  extra={can("warehouse:view") && link("outbound", "出库登记")}
                >
                  <div className="dashboard-stats">
                    <Metric label="发货单数" value={num(shipping?.orders)} />
                    <Metric label="其中组合出库" value={num(shipping?.combined)} />
                    <Metric label="已撤销" value={num(shipping?.canceled)} />
                    <Metric label="已核验发货" value={num(shipping?.verified)} />
                    <Metric
                      label="待发货"
                      value={num(shipping?.pending)}
                      attention={!!shipping?.pending}
                    />
                    <Metric
                      label="更正后待复核"
                      value={num(shipping?.review)}
                      attention={!!shipping?.review}
                    />
                    <Metric label="旧单未记核验状态" value={num(shipping?.legacy)} />
                    <Metric
                      label="退货入库"
                      value={`${num(data.returns.quantity)} 件 / ${num(data.returns.weight)} kg`}
                    />
                    <Metric
                      label="销售退货"
                      value={`${num(data.returns.linked_quantity)} 件 / ${num(data.returns.linked_weight)} kg`}
                    />
                  </div>
                </Card>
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
