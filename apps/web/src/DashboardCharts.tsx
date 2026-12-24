import { useMemo, useRef, useState } from "react";
import { Card, Empty, Segmented, theme, Tooltip } from "antd";
import { InfoCircleOutlined } from "@ant-design/icons";
import { Column, Line } from "@ant-design/plots";
import dayjs from "dayjs";
import { num } from "./api";

interface Flow {
  date: string;
  category: string;
  incoming: string;
  outgoing: string;
}
interface Shipping {
  date: string;
  quantity: string;
}
interface Capacity {
  workshopId: string;
  name: string;
  actual: string;
  plan: string | null;
}
interface Point {
  date: string;
  series: string;
  value: number;
}
export function DashboardCharts({
  start,
  end,
  trends,
  shipping,
  capacity,
  warehouseFiltered,
}: {
  start: string;
  end: string;
  trends: Flow[];
  shipping: Shipping[];
  capacity: Capacity[];
  warehouseFiltered: boolean;
}) {
  const { token } = theme.useToken();
  const [category, setCategory] = useState("raw");
  const container = useRef<HTMLDivElement>(null);
  const colors = [token.colorPrimary, "#94a3b8"];
  const flowColors = ["#16a34a", "#dc2626"];
  const dayCount = dayjs(end).diff(dayjs(start), "day") + 1;
  // Bound zero-filling for unusually long ranges; never truncate real aggregates.
  const sparse = dayCount > 3660;
  const dates = useMemo(
    () =>
      sparse
        ? [...new Set([...trends, ...shipping].map((row) => row.date))].sort()
        : Array.from({ length: Math.max(0, dayCount) }, (_, index) =>
            dayjs(start).add(index, "day").format("YYYY-MM-DD"),
          ),
    [start, dayCount, sparse, trends, shipping],
  );
  const flowRows = trends.filter((row) => row.category === category);
  const flowByDate = new Map(flowRows.map((row) => [row.date, row]));
  const flowData: Point[] = dates.flatMap((date) => [
    {
      date,
      series: "入库",
      value: Number(flowByDate.get(date)?.incoming ?? 0),
    },
    {
      date,
      series: "出库",
      value: Number(flowByDate.get(date)?.outgoing ?? 0),
    },
  ]);
  const shippingByDate = new Map(shipping.map((row) => [row.date, row]));
  const shippingData: Point[] = dates.map((date) => ({
    date,
    series: "净发货件数",
    value: Number(shippingByDate.get(date)?.quantity ?? 0),
  }));
  const capacityData = capacity.flatMap((row) => [
    { workshop: row.workshopId, series: "实际产量", value: Number(row.actual) },
    ...(row.plan === null
      ? []
      : [
          {
            workshop: row.workshopId,
            series: "计划产量",
            value: Number(row.plan),
          },
        ]),
  ]);
  const names = new Map(capacity.map((row) => [row.workshopId, row.name]));
  const common = {
    height: 252,
    autoFit: true,
    animate: false,
    paddingRight: token.paddingSM,
    axis: {
      x: {
        title: false,
        labelFormatter: (date: string) => date.slice(5),
        labelAutoHide: true,
        labelAutoRotate: false,
        tickCount: 6,
      },
      y: { title: false, grid: true, labelAutoHide: true },
    },
    legend: { color: { position: "top" } },
    interaction: { tooltip: { shared: true } },
    onReady: (plot: { chart: { on: (event: string, listener: () => void) => void } }) => {
      plot.chart.on("tooltip:show", () => {
        // G2 positions before the HTML tooltip has its final width on first hover.
        requestAnimationFrame(() => {
          container.current?.querySelectorAll<HTMLElement>(".g2-tooltip").forEach((tooltip) => {
            const viewportWidth = document.documentElement.clientWidth;
            tooltip.style.maxWidth = `${viewportWidth - token.padding * 2}px`;
            const bounds = tooltip.getBoundingClientRect();
            const shift =
              bounds.right > viewportWidth - token.paddingXS
                ? viewportWidth - token.paddingXS - bounds.right
                : bounds.left < token.paddingXS
                  ? token.paddingXS - bounds.left
                  : 0;
            if (shift) tooltip.style.left = `${parseFloat(tooltip.style.left) + shift}px`;
          });
        });
      });
    },
  };
  const dailyNote = sparse ? "长周期仅展示有流水日期。" : "无流水业务日按 0 展示。";
  return (
    <div ref={container} className="dashboard-charts">
      <Card
        title={
          <>
            出入库趋势 · kg
            <Tooltip title={`按库存流水正负分为入、出，含退回与业务日冲销。${dailyNote}`}>
              <InfoCircleOutlined />
            </Tooltip>
          </>
        }
        extra={
          <Segmented
            size="small"
            options={[
              { label: "原料", value: "raw" },
              { label: "成品", value: "product" },
            ]}
            value={category}
            onChange={setCategory}
          />
        }
      >
        <div role="img" aria-label="按业务日期比较入库与出库净重，单位 kg" data-testid="flow-chart">
          {flowRows.length ? (
            <Line
              {...common}
              data={flowData}
              xField="date"
              yField="value"
              colorField="series"
              style={{ lineWidth: 2 }}
              scale={{
                color: { domain: ["入库", "出库"], range: flowColors },
                y: { zero: true },
              }}
              point={dates.length <= 31 ? { sizeField: 3 } : false}
              tooltip={{
                title: "date",
                items: [
                  (point: Point) => ({
                    name: point.series,
                    value: `${num(point.value)} kg`,
                  }),
                ],
              }}
            />
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选期间暂无该类过账流水" />
          )}
        </div>
      </Card>
      <Card
        title={
          <>
            发货趋势 · 件
            <Tooltip title={`发货减退货，冲销按业务日计入。${dailyNote}`}>
              <InfoCircleOutlined />
            </Tooltip>
          </>
        }
      >
        <div role="img" aria-label="按业务日期展示净发货件数，单位件" data-testid="shipping-chart">
          {shipping.length ? (
            <Line
              {...common}
              height={296}
              data={shippingData}
              xField="date"
              yField="value"
              colorField="series"
              scale={{
                color: { range: [token.colorPrimary] },
                y: { zero: true },
              }}
              point={dates.length <= 31 ? { sizeField: 3 } : false}
              tooltip={{
                title: "date",
                items: [
                  (point: Point) => ({
                    name: point.series,
                    value: `${num(point.value)} 件`,
                  }),
                ],
              }}
            />
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选期间暂无已过账发货或退货" />
          )}
        </div>
      </Card>
      <Card
        title={
          <>
            车间计划与实际产量 · kg
            <Tooltip
              title={`实际产量含生产入库及其业务日冲销，未维护计划的车间仅展示实际产量。${warehouseFiltered ? "计划按车间维护，不按仓库拆分。" : ""}`}
            >
              <InfoCircleOutlined />
            </Tooltip>
          </>
        }
      >
        <div
          role="img"
          aria-label="按车间比较计划与实际生产入库净重，单位 kg"
          data-testid="capacity-chart"
        >
          {capacity.length ? (
            <Column
              {...common}
              data={capacityData}
              xField="workshop"
              yField="value"
              colorField="series"
              group
              style={{ maxWidth: token.controlHeightLG }}
              scale={{
                color: { domain: ["实际产量", "计划产量"], range: colors },
                y: { zero: true },
              }}
              axis={{
                ...common.axis,
                x: {
                  title: false,
                  labelFormatter: (id: string) => names.get(id) ?? id,
                  labelAutoHide: true,
                  labelAutoRotate: false,
                },
              }}
              tooltip={{
                title: (row: { workshop: string }) => names.get(row.workshop),
                items: [
                  (row: { series: string; value: number }) => ({
                    name: row.series,
                    value: `${num(row.value)} kg`,
                  }),
                ],
              }}
            />
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选期间暂无生产入库或计划" />
          )}
        </div>
      </Card>
    </div>
  );
}
