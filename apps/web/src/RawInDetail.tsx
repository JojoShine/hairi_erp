import { Button, Descriptions, Divider, Modal, Space, Spin, Typography } from "antd";
import { can, Document, Master, num } from "./api";
import { ErrorState, useResource } from "./common";

export const rawText = (value: string | number | null | undefined) =>
  value === undefined || value === null || value === "" ? "—" : String(value);
const masterText = (value: Master | undefined) =>
  value ? `${value.code} · ${value.name}` : "—";
export function businessTime(value: string | undefined) {
  if (!value || Number.isNaN(new Date(value).getTime())) return "—";
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")}`;
}
export function RawInDetail({
  id,
  onClose,
  document: provided,
}: {
  id: string;
  onClose: () => void;
  document?: Document;
}) {
  const result = useResource<Document>(provided ? null : `/documents/${id}`);
  const doc = provided ?? result.data;
  return (
    <Modal
      open
      title="原料入库 · 查看"
      width={1180}
      onCancel={onClose}
      footer={<Button onClick={onClose}>关闭</Button>}
    >
      <ErrorState error={result.error} />
      {result.loading && <Spin />}
      {doc && (
        <RawInDetailContent document={doc} />
      )}
    </Modal>
  );
}

export function RawInDetailContent({ document: doc }: { document: Document }) {
  const p = doc.payload;
  return (
    <Space orientation="vertical" size={20} style={{ width: "100%" }}>
      <Descriptions
        bordered
        size="small"
        column={{ xs: 1, md: 2 }}
        items={[
          { key: "date", label: "业务日期", children: rawText(p.businessDate) },
          { key: "actualTime", label: "业务实际时间", children: businessTime(p.actualTime) },
          { key: "warehouse", label: "仓库", children: masterText(p.snapshots?.warehouse) },
          { key: "party", label: "生产 / 供应单位", children: masterText(p.snapshots?.party) },
          { key: "operator", label: "操作人员", children: rawText(p.operator) },
          { key: "creator", label: "录入人员", children: rawText(doc.created_by_name) },
        ]}
      />
      {p.lines.map((line, index) => (
        <section key={index} style={{ width: "100%", minWidth: 0 }}>
          <Typography.Title level={5}>
            {p.lines.length === 1 ? "入库明细" : `入库明细 ${index + 1}`}
          </Typography.Title>
          <Descriptions
            bordered
            size="small"
            column={{ xs: 1, md: 2 }}
            styles={{ content: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }}
            items={[
              { key: "item", label: "原料名称", children: masterText(p.snapshots?.[`item${index}`]) },
              { key: "batch", label: "内部批次", children: rawText(line.batch) },
              { key: "spec", label: "规格型号", children: rawText(line.spec) },
              { key: "variety", label: "品种", children: rawText(line.variety) },
              { key: "lot", label: "外部批号", children: rawText(line.lotNumber) },
              { key: "grade", label: "等级", children: rawText(line.grade) },
              { key: "gross", label: "毛重 kg", children: rawText(line.gross) },
              { key: "tare", label: "皮重 kg", children: rawText(line.tare) },
              { key: "weight", label: "净重 kg", children: rawText(line.weight) },
              { key: "quantity", label: "数量", children: rawText(line.quantity) },
              ...(can("price:edit") ? [
                { key: "price", label: "原料单价", children: rawText(line.unitPrice) },
                { key: "unit", label: "价格单位", children: line.priceUnit === "ton" ? "元/吨" : line.priceUnit === "kg" ? "元/kg" : "—" },
                { key: "normalized", label: "折合元/kg", children: line.unitPrice === undefined ? "—" : num(Number(line.unitPrice) / (line.priceUnit === "ton" ? 1000 : 1)) },
              ] : []),
            ]}
          />
        </section>
      ))}
      <Divider titlePlacement="start">作业与运输信息</Divider>
      <Descriptions
        bordered
        size="small"
        column={{ xs: 1, md: 2 }}
        items={[
          {
            key: "order",
            label: "购买原料订单编号",
            children: rawText(p.orderNumber),
          },
          { key: "unloader", label: "卸货人", children: rawText(p.unloader) },
          {
            key: "receiver",
            label: "收货单位",
            children: masterText(p.snapshots?.receiver),
          },
          {
            key: "logistics",
            label: "运输 / 物流单位",
            children: masterText(p.snapshots?.logistics),
          },
          { key: "vehicle", label: "运输车牌", children: rawText(p.vehicle) },
          { key: "waybill", label: "运单号", children: rawText(p.waybill) },
        ]}
      />
      <Descriptions
        bordered
        size="small"
        column={1}
        items={[
          {
            key: "notes",
            label: "备注",
            children: (
              <span style={{ whiteSpace: "pre-wrap" }}>
                {rawText(p.notes)}
              </span>
            ),
          },
        ]}
      />
    </Space>
  );
}
