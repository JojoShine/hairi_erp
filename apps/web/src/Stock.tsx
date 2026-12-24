import { ConfigurableTable } from "./ConfigurableTable";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { TableColumnsType } from "antd";
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Flex,
  Input,
  Popconfirm,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
  Upload,
} from "antd";
import {
  can,
  Document,
  DocumentInput,
  labels,
  Lot,
  num,
  Page,
  query,
  send,
  useStore,
  yuan,
  yuanForQuantity,
  freightLabel,
  api,
} from "./api";
import {
  DateFilter,
  DetailFields,
  ErrorState,
  MasterSelect,
  PageHeading,
  RefreshButton,
  useMutation,
  useResource,
} from "./common";
import { DocumentEditor } from "./DocumentEditor";
import { WarehouseRecords, ProductInventory } from "./WarehouseRecords";
import { ProductionDetailContent, ProductionMaterials, productionItemName } from "./ProductionFields";
import { RawInDetail } from "./RawInDetail";
import { RawMaterialFields } from "./RawMaterialDetail";
const statusLabels = {
  draft: "草稿",
  posted: "已过账",
  reversed: "已冲销",
  void: "已作废",
};
const rawOutStatusLabels = {
  draft: "未完成（未扣库存）",
  posted: "已保存",
  reversed: "已撤销",
  void: "未完成记录已作废",
};
const historicalStatusLabels = {
  draft: "未完成（未登记库存）",
  reversed: "已撤销",
  void: "未完成记录已作废",
};
const rawLines = (
  record: Document,
  value: (
    line: Document["payload"]["lines"][number],
    index: number,
  ) => string | number | undefined,
  total?: string,
) => (
  <div>
    {record.payload.lines.slice(0, 2).map((line, index) => {
      const v = value(line, index);
      const text = v == null || v === "" ? "—" : String(v);
      return (
        <div className="raw-in-line-value" key={index} title={text}>
          {record.payload.lines.length > 1 ? `${index + 1}. ` : ""}
          {text}
        </div>
      );
    })}
    {record.payload.lines.length > 2 && (
      <Typography.Text type="secondary">
        另 {record.payload.lines.length - 2} 条明细
      </Typography.Text>
    )}
    {total && (
      <div>
        <Typography.Text type="secondary">{total}</Typography.Text>
      </div>
    )}
  </div>
);
const rawOutValue = (value: string | number | null | undefined) =>
  value == null || value === "" ? "—" : String(value);
const rawUnitPrice = (line: DocumentInput["lines"][number]) =>
  line.unitPrice == null ? "—" :
    `${line.unitPrice} ${line.priceUnit === "ton" ? "元/吨" : line.priceUnit === "kg" ? "元/kg" : "（单位未确认）"}`;

export function rawOutColumns(
  onView: (id: string) => void,
  onEdit: (record: Document) => void,
): TableColumnsType<Document> {
  return [
    {
      key: "business_date",
      title: "业务日期",
      width: 120,
      render: (_, r) => rawOutValue(r.payload.businessDate),
    },
    {
      key: "actualTime",
      title: "实际领料时间",
      width: 190,
      render: (_, r) => {
        const value = r.payload.actualTime;
        const time = value ? new Date(value) : undefined;
        return time && !Number.isNaN(time.getTime())
          ? time.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })
          : "—";
      },
    },
    {
      key: "workshop",
      title: "车间",
      width: 160,
      render: (_, r) => rawOutValue(r.payload.snapshots?.workshop?.name),
    },
    {
      key: "warehouse",
      title: "仓库",
      width: 160,
      render: (_, r) => rawOutValue(r.payload.snapshots?.warehouse?.name),
    },
    {
      key: "recipient",
      title: "领取 / 接收人员",
      width: 180,
      dataIndex: ["payload", "recipient"],
      render: rawOutValue,
    },
    {
      key: "department",
      title: "部门",
      width: 140,
      dataIndex: ["payload", "department"],
      render: rawOutValue,
    },
    {
      key: "purpose",
      title: "用途",
      width: 180,
      ellipsis: true,
      dataIndex: ["payload", "purpose"],
      render: rawOutValue,
    },
    {
      key: "operator",
      title: "操作人员",
      width: 140,
      dataIndex: ["payload", "operator"],
      render: rawOutValue,
    },
    {
      key: "item",
      title: "原料名称",
      width: 180,
      ellipsis: true,
      render: (_, r) => rawLines(r, (_, index) => r.payload.snapshots?.[`item${index}`]?.name),
    },
    {
      key: "spec",
      title: "规格",
      width: 160,
      render: (_, r) => rawLines(r, (line) => line.spec),
    },
    {
      key: "batch",
      title: "批次",
      width: 180,
      render: (_, r) => rawLines(r, (line) => line.batch),
    },
    {
      key: "quantity",
      title: "实发数量 / 件",
      width: 140,
      render: (_, r) => rawLines(r, (line) => line.quantity),
    },
    {
      key: "weight",
      title: "实发净重 kg",
      width: 150,
      render: (_, r) => rawLines(r, (line) => line.weight),
    },
    {
      key: "notes",
      title: "备注",
      width: 220,
      ellipsis: true,
      dataIndex: ["payload", "notes"],
      render: rawOutValue,
    },
    {
      key: "actions",
      title: "操作",
      width: 240,
      fixed: "right",
      render: (_, r) => (
        <Space wrap>
          <Button size="small" onClick={() => onView(r.id)}>查看</Button>
          {r.status !== "posted" && <Tag>{rawOutStatusLabels[r.status]}</Tag>}
          {r.status === "draft" && can("raw:edit") && can("raw:post") && (
            <Button size="small" onClick={() => onEdit(r)}>编辑</Button>
          )}
        </Space>
      ),
    },
  ];
}
export function rawReturnColumns(
  onView: (id: string) => void,
  actions: (record: Document) => ReactNode,
): TableColumnsType<Document> {
  const fields = rawOutColumns(onView, () => {});
  const titles: Record<string, string> = {
    actualTime: "实际退回时间",
    workshop: "来源车间",
    quantity: "实退数量 / 件",
    weight: "实退净重 kg",
  };
  const keys = ["business_date", "actualTime", "warehouse", "workshop", "operator", "item", "spec", "batch", "quantity", "weight", "notes"];
  return [
    ...keys.flatMap((key) => {
      const column = fields.find((field) => field.key === key);
      return column ? [{ ...column, title: titles[key] ?? column.title }] : [];
    }),
    {
      key: "actions",
      title: "操作",
      width: 300,
      fixed: "right",
      render: (_, record) => (
        <Space wrap>
          <Button size="small" onClick={() => onView(record.id)}>查看</Button>
          {record.status !== "posted" && <Tag>{historicalStatusLabels[record.status]}</Tag>}
          {actions(record)}
        </Space>
      ),
    },
  ];
}
export function productionColumns(
  onView: (id: string) => void,
  actions: (record: Document) => ReactNode,
): TableColumnsType<Document> {
  const fields = [
    ...rawOutColumns(onView, () => {}),
    ...([ ["variety", "品种"], ["grade", "等级"], ["lotNumber", "每件筒管数量"],
      ["gross", "毛重 kg"], ["tare", "皮重 kg"] ] as const).map(([key, title]) => ({
        key, title, width: 140,
        render: (_: unknown, record: Document) => rawLines(record, (line) => line[key]),
      })),
  ];
  const itemColumn = fields.find((field) => field.key === "item");
  if (itemColumn) itemColumn.render = (_: unknown, record: Document) => rawLines(record, (_, index) => productionItemName(record, index));
  const titles: Record<string, string> = {
    actualTime: "实际入库时间", item: "成品名称", quantity: "入库件数", weight: "净重 kg",
  };
  return [
    ...["business_date", "actualTime", "item", "spec", "batch", "variety", "grade", "lotNumber",
      "workshop", "warehouse", "gross", "tare", "quantity", "weight", "operator", "notes"].flatMap((key) => {
      const column = fields.find((field) => field.key === key);
      return column ? [{ ...column, title: titles[key] ?? column.title }] : [];
    }),
    {
      key: "actions", title: "操作", width: 300, fixed: "right",
      render: (_, record) => <Space wrap>
        <Button size="small" onClick={() => onView(record.id)}>查看</Button>
        {record.status !== "posted" && <Tag>{historicalStatusLabels[record.status]}</Tag>}
        {actions(record)}
      </Space>,
    },
  ];
}
export function DraftDocumentActions({ record, module, onEdit, onVoid }: {
  record: Document;
  module: "raw" | "office" | "warehouse";
  onEdit: (record: Document) => void;
  onVoid: (record: Document) => Promise<void>;
}) {
  if (record.status !== "draft" || !can(`${module}:edit`)) return null;
  return (
    <Space>
      <Button size="small" onClick={() => onEdit(record)}>编辑</Button>
      <Popconfirm title="作废此草稿？" onConfirm={() => onVoid(record)}>
        <Button size="small">作废</Button>
      </Popconfirm>
    </Space>
  );
}
export function shipmentColumns(
  onView: (id: string) => void,
  actions: (record: Document) => ReactNode,
): TableColumnsType<Document> {
  return [
    { key: "business_date", title: "业务日期", dataIndex: "business_date" },
    { key: "kind", title: "类型", dataIndex: "kind", render: (value: string) => labels[value] },
    { key: "party", title: "客户 / 供应方", render: (_, record) => record.payload.snapshots?.party?.name ?? "—" },
    { key: "lineCount", title: "明细数", render: (_, record) => record.payload.lines.length },
    {
      key: "total", title: "货款", hidden: !can("price:view"),
      render: (_, record) => record.status === "draft" ? "未过账" : yuan(record.payload.total),
    },
    {
      key: "status", title: "状态", dataIndex: "status",
      render: (value: Document["status"]) => <Tag color={value === "posted" ? "green" : value === "draft" ? "default" : "orange"}>{statusLabels[value]}</Tag>,
    },
    {
      key: "actions", title: "操作", fixed: "right", width: 240,
      render: (_, record) => <Space wrap>
        <Button size="small" onClick={() => onView(record.id)}>查看</Button>
        {actions(record)}
      </Space>,
    },
  ];
}
export function StockDocuments({ page }: { page: string }) {
  return page === "inbound" || page === "outbound"
    ? <WarehouseRecords page={page} /> : <StockDocumentHistory page={page} />;
}
function StockDocumentHistory({ page }: { page: string }) {
  const { start, end } = useStore();
  const [pageNo, setPageNo] = useState(1);
  const [status, setStatus] = useState<string>();
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState<{
    kind: DocumentInput["kind"];
    existing?: Document;
    combination?: boolean;
  }>();
  const [detail, setDetail] = useState<string>();
  const raw = page.startsWith("raw"),
    office = page.startsWith("office");
  const kinds: DocumentInput["kind"][] = raw
    ? page === "raw-in"
      ? ["raw_in"]
      : ["raw_out", "raw_return"]
    : office
      ? ["office_in", "office_out", "office_return"]
      : page === "inbound"
        ? ["production", "opening"]
        : ["shipment", "shipment_return"];
  const [selectedKind, setKind] = useState(kinds[0]!);
  const module = raw ? "raw" : office ? "office" : "warehouse";
  const kind = kinds.includes(selectedKind) ? selectedKind : kinds[0]!;
  const rawOut = kind === "raw_out";
  const rawReturn = kind === "raw_return";
  const production = kind === "production";
  const shipment = kind === "shipment" || kind === "shipment_return";
  const result = useResource<Page<Document>>(
    `/documents?${query({ kind, start, end, status: rawOut || rawReturn ? undefined : status, q: search, page: pageNo, pageSize: 15 })}`,
  );
  const { busy, run } = useMutation();
  const rawActions = (r: Document) => (
    <Space wrap>
      <Button size="small" onClick={() => setDetail(r.id)}>
        查看
      </Button>
      {r.status !== "posted" && <Tag title={historicalStatusLabels[r.status]}>
        {r.status === "draft" ? "未完成" : r.status === "reversed" ? "已撤销" : "已作废"}
      </Tag>}
      {can("raw:edit") && (
        <Button
          size="small"
          disabled={r.status !== "draft" && r.status !== "posted"}
          title={
            r.status === "reversed"
              ? "已撤销单据保留历史，不可修改"
              : r.status === "void"
                ? "已作废草稿不可修改"
                : undefined
          }
          loading={busy}
          onClick={() =>
            run(async () => {
              const original = await api<Document>(`/documents/${r.id}`);
              setEditor({ kind: "raw_in", existing: original });
            })
          }
        >
          修改
        </Button>
      )}
    </Space>
  );
  const documentActions = (record: Document) => (
    <DraftDocumentActions
      record={record}
      module={module}
      onEdit={(existing) => setEditor({ kind: existing.payload.kind, existing })}
      onVoid={(draft) => run(() => send(`/documents/${draft.id}/void`), result.refresh)}
    />
  );
  return (
    <>
      <PageHeading
        title={
          office
            ? "办公物料流水"
            : raw
              ? page === "raw-in"
                ? "原料入库"
                : rawOut ? "车间领料记录" : rawReturn ? "原料退回记录" : "车间领料与退回"
              : page === "inbound"
                ? "入库登记"
                : "出库登记"
        }
        description={
          rawOut
            ? "领料登记与查询 · 保存后实时扣减库存"
            : rawReturn
              ? "原料退回登记与查询 · 保留原领料关联"
            : page === "raw-in"
            ? "原料入库登记与查询 · 原单及更正记录可追溯"
            : "草稿可暂存，保存后登记库存 · 原单与更正记录可追溯"
        }
        actions={
          <>
            <RefreshButton onClick={result.refresh} />
            {can(`${module}:create`) && (!rawOut || can("raw:post")) && (
              <Button
                type="primary"
                onClick={() => setEditor({ kind, combination: false })}
              >
                新增{labels[kind]}
              </Button>
            )}
            {!raw &&
              !office &&
              page === "outbound" &&
              can("warehouse:create") && (
                <Button
                  type="primary"
                  onClick={() =>
                    setEditor({ kind: "shipment", combination: true })
                  }
                >
                  组合出库
                </Button>
              )}
          </>
        }
      />
      <Space wrap style={{ marginBottom: 20 }}>
        <Select
          value={kind}
          placeholder="请选择单据类型"
          onChange={(v) => {
            setKind(v);
            setPageNo(1);
          }}
          options={kinds.map((k) => ({ value: k, label: labels[k] }))}
          style={{ width: 170 }}
        />
        <DateFilter />
        {!rawOut && !rawReturn && <Select
          allowClear
          placeholder="全部状态"
          value={status}
          onChange={(v) => {
            setStatus(v);
            setPageNo(1);
          }}
          style={{ width: 130 }}
          options={Object.entries(statusLabels).map(([value, label]) => ({
            value,
            label,
          }))}
        />}
        <Input.Search
          placeholder={
            rawOut
              ? "原料、规格、批次、领料人或备注"
              : rawReturn
                ? "原料、规格、批次、操作人员或备注"
              : page === "raw-in"
              ? "批次、采购订单或备注"
              : shipment
                ? "批次、订单或备注"
              : "单号、批次、订单或备注"
          }
          onSearch={(v) => {
            setSearch(v);
            setPageNo(1);
          }}
          allowClear
        />
      </Space>
      <ErrorState error={result.error} />
      <ConfigurableTable<Document>
        listKey={`documents:${kind}`}
        className={page === "raw-in" || rawOut || rawReturn || production ? "raw-in-list" : undefined}
        rowKey="id"
        loading={result.loading}
        dataSource={result.data?.data}
        scroll={{
          x: production ? 2800 : rawOut ? 2540 : rawReturn ? 2100 : page === "raw-in" ? (can("price:view") ? 2200 : 2020) : 950,
        }}
        pagination={{
          current: pageNo,
          pageSize: 15,
          total: result.data?.total,
          onChange: setPageNo,
        }}
        columns={
          production
            ? productionColumns(setDetail, documentActions)
            : shipment
              ? shipmentColumns(setDetail, documentActions)
            : rawOut
            ? rawOutColumns(setDetail, (existing) => setEditor({ kind: "raw_out", existing }))
            : rawReturn
              ? rawReturnColumns(setDetail, documentActions)
            : page === "raw-in"
            ? [
                {
                  key: "businessDate",
                  title: "业务日期",
                  width: 120,
                  render: (_, r) => r.payload.businessDate,
                },
                {
                  key: "item",
                  title: "原料名称",
                  width: 180,
                  ellipsis: true,
                  render: (_, r) =>
                    rawLines(
                      r,
                      (_, index) => r.payload.snapshots?.[`item${index}`]?.name,
                    ),
                },
                {
                  key: "orderNumber",
                  title: "购买原料订单编号",
                  width: 180,
                  dataIndex: ["payload", "orderNumber"],
                  ellipsis: true,
                  render: (value: string | undefined) => value || "—",
                },
                {
                  key: "batch",
                  title: "内部批次",
                  width: 180,
                  ellipsis: true,
                  render: (_, r) => rawLines(r, (line) => line.batch),
                },
                {
                  key: "spec",
                  title: "规格型号",
                  width: 160,
                  render: (_, r) => rawLines(r, (line) => line.spec),
                },
                {
                  key: "variety",
                  title: "品种",
                  width: 140,
                  render: (_, r) => rawLines(r, (line) => line.variety),
                },
                {
                  key: "lotNumber",
                  title: "外部批号",
                  width: 160,
                  render: (_, r) => rawLines(r, (line) => line.lotNumber),
                },
                {
                  key: "grade",
                  title: "等级",
                  width: 100,
                  render: (_, r) => rawLines(r, (line) => line.grade),
                },
                {
                  key: "gross",
                  title: "毛重 kg",
                  width: 120,
                  render: (_, r) => rawLines(r, (line) => line.gross),
                },
                {
                  key: "tare",
                  title: "皮重 kg",
                  width: 120,
                  render: (_, r) => rawLines(r, (line) => line.tare),
                },
                {
                  key: "weight",
                  title: "净重 kg",
                  width: 140,
                  render: (_, r) =>
                    rawLines(
                      r,
                      (line) => line.weight,
                      r.payload.lines.length > 1 && r.raw_summary
                        ? `合计 ${num(r.raw_summary.netWeight)} kg`
                        : undefined,
                    ),
                },
                {
                  key: "quantity",
                  title: "数量",
                  width: 100,
                  render: (_, r) => rawLines(r, (line) => line.quantity),
                },
                ...(can("price:view")
                  ? [
                      {
                        key: "unitPrice",
                        title: "原料单价",
                        width: 180,
                        render: (_: unknown, r: Document) => rawLines(r, rawUnitPrice),
                      },
                    ]
                  : []),
                {
                  key: "party",
                  title: "生产 / 供应单位",
                  width: 180,
                  ellipsis: true,
                  render: (_, r) => r.payload.snapshots?.party?.name ?? "—",
                },
                {
                  key: "actions",
                  title: "操作",
                  width: 140,
                  fixed: "right",
                  render: (_, r) => rawActions(r),
                },
              ]
            : [
                {
                  key: "number",
                  title: "单号",
                  dataIndex: "number",
                  render: (v: string, r) => (
                    <Button type="link" onClick={() => setDetail(r.id)}>
                      HR-{v.padStart(6, "0")}
                    </Button>
                  ),
                },
                {
                  key: "business_date", title: "业务日期", dataIndex: "business_date" },
                {
                  key: "kind",
                  title: "类型",
                  dataIndex: "kind",
                  render: (v: string) => labels[v],
                },
                {
                  key: "party", hidden: raw,
                  title: "客户 / 供应方",
                  render: (_, r) => r.payload.snapshots?.party?.name ?? "—",
                },
                {
                  key: "lineCount", title: "明细数", render: (_, r) => r.payload.lines.length },
                {
                  key: "total", hidden: raw || !can("price:view"),
                  title: "货款",
                  render: (_, r) =>
                    r.status === "draft" ? rawOut ? "未完成" : "未过账" : yuan(r.payload.total),
                },
                {
                  key: "status",
                  title: "状态",
                  dataIndex: "status",
                  render: (v: Document["status"]) => (
                    <Tag
                      color={
                        v === "posted"
                          ? "green"
                          : v === "draft"
                            ? "default"
                            : "orange"
                      }
                    >
                      {(rawOut ? rawOutStatusLabels : statusLabels)[v]}
                    </Tag>
                  ),
                },
                {
                  key: "actions",
                  title: "操作",
                  render: (_, r) => <Space wrap>
                    <Button size="small" onClick={() => setDetail(r.id)}>查看</Button>
                    {documentActions(r)}
                  </Space>,
                },
              ]
        }
      />
      {editor && (
        <DocumentEditor
          {...editor}
          onClose={() => setEditor(undefined)}
          onSaved={() => {
            setEditor(undefined);
            result.refresh();
          }}
        />
      )}
      {detail && (
        <DocumentDetail id={detail} rawContext={raw} shipmentKind={shipment ? kind : undefined} onClose={() => setDetail(undefined)} />
      )}
    </>
  );
}
export function Inventory({
  category,
}: {
  category: "raw" | "product" | "office";
}) {
  return category === "product" ? <ProductInventory /> : <MaterialInventory category={category} />;
}
function MaterialInventory({ category }: { category: "raw" | "office" }) {
  const raw = category === "raw";
  const { end } = useStore();
  const [warehouseId, setWarehouse] = useState<string>();
  const [itemId, setItem] = useState<string>();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [trace, setTrace] = useState<string>();
  const result = useResource<Page<Lot>>(
    `/inventory/${category}?${query({ end, warehouseId, itemId, q: search, page, pageSize: 15 })}`,
  );
  return (
    <>
      <PageHeading
        title={
          category === "raw"
            ? "原料库存与追溯"
            : category === "office"
              ? "办公物料库存"
              : "库存查看"
        }
        description={raw ? "按入库批次查看库存，领用、退回和可用余额统计至所选截止日" : "截止日余额由流水计算；件数与净重分别保存"}
        actions={
          <>
            <DateFilter />
            <RefreshButton onClick={result.refresh} />
          </>
        }
      />
      <Space wrap style={{ marginBottom: 20 }}>
        <MasterSelect
          kind="warehouse"
          style={{ width: 220 }}
          value={warehouseId}
          onChange={(v) => {
            setWarehouse(v);
            setPage(1);
          }}
        />
        <MasterSelect
          kind={category}
          style={{ width: 220 }}
          value={itemId}
          onChange={(v) => {
            setItem(v);
            setPage(1);
          }}
        />
        <Input.Search
          placeholder={raw ? "名称、规格、批次、批号、订单或供应单位" : "批次、名称、规格"}
          style={raw ? { width: 360, maxWidth: "60vw" } : undefined}
          onSearch={(v) => {
            setSearch(v);
            setPage(1);
          }}
          allowClear
        />
      </Space>
      <ErrorState error={result.error} />
      <ConfigurableTable<Lot>
        listKey={`inventory:${category}`}
        scroll={raw ? { x: "max-content" } : undefined}
        rowKey="id"
        loading={result.loading}
        dataSource={result.data?.data}
        pagination={{
          current: page,
          pageSize: 15,
          total: result.data?.total,
          onChange: setPage,
        }}
        columns={[
          {
            key: "name", title: raw ? "原料名称" : "物料名称", render: (_, r) => r.snapshot.name },
          {
            key: "spec", title: "规格型号", render: (_, r) => rawOutValue(r.snapshot.spec) },
          {
            key: "batch", title: "内部批次", dataIndex: "batch" },
          ...(raw ? [
            { key: "warehouse", title: "仓库", dataIndex: "warehouse_name", render: rawOutValue },
          ] : []),
          {
            key: "quantity", title: "可用数量", dataIndex: "quantity", render: num },
          {
            key: "weight", title: "可用净重 kg", dataIndex: "weight", render: num },
          ...(raw ? [
            { key: "receivedWeight", title: "入库净重 kg", dataIndex: ["snapshot", "weight"], render: num },
            { key: "issuedWeight", title: "累计领用 kg", dataIndex: "issued_weight", render: num },
            { key: "returnedWeight", title: "累计退回 kg", dataIndex: "returned_weight", render: num },
            { key: "lotNumber", title: "外部批号", dataIndex: ["snapshot", "lotNumber"], render: rawOutValue },
            { key: "variety", title: "品种", dataIndex: ["snapshot", "variety"], render: rawOutValue },
            { key: "grade", title: "等级", dataIndex: ["snapshot", "grade"], render: rawOutValue },
            { key: "supplier", title: "生产 / 供应单位", dataIndex: "supplier_name", render: rawOutValue },
            { key: "orderNumber", title: "采购订单编号", dataIndex: "order_number", render: rawOutValue },
            { key: "unitPrice", title: "原料单价", hidden: !can("price:view"), render: (_: unknown, r: Lot) => rawUnitPrice(r.snapshot) },
            { key: "business_date", title: "入库日期", dataIndex: "business_date", render: rawOutValue },
          ] : []),
          {
            key: "actions",
            title: "操作",
            fixed: raw ? "right" : undefined,
            render: (_, r) => (
              <Button type="link" onClick={() => setTrace(r.id)}>
                流水与追溯
              </Button>
            ),
          },
        ]}
      />
      {trace && <Trace id={trace} category={category} onClose={() => setTrace(undefined)} />}
    </>
  );
}
interface Movement {
  id: string;
  document_id: string;
  number: string;
  kind: string;
  business_date: string;
  quantity: string;
  weight: string;
  operator?: string;
  recipient?: string;
  department?: string;
  purpose?: string;
  snapshots?: Document["payload"]["snapshots"];
}
export function Trace(props: { id: string; category: Lot["category"]; onClose: () => void }) {
  return props.category === "raw"
    ? <RawRecordDrawer key={props.id} traceId={props.id} onClose={props.onClose} />
    : <LegacyTrace {...props} />;
}
export interface TraceData {
  lot: Lot;
  origin: Document;
  movements: Movement[];
  materials: {
    issue_id: string;
    issue_line: number;
    weight: string;
    number: string;
    lines?: Document["payload"]["lines"];
  }[];
}
function LegacyTrace({ id, category, onClose }: { id: string; category: Lot["category"]; onClose: () => void }) {
  const result = useResource<TraceData>(`/inventory/lot/${id}`);
  const raw = (result.data?.lot.category ?? category) === "raw";
  const [doc, setDoc] = useState<string>();
  return (
    <Drawer
      open
      width={880}
      title={`批次 ${result.data?.lot.batch ?? ""} · 流水与追溯`}
      onClose={onClose}
    >
      <ErrorState error={result.error} />
      <TraceContents data={result.data} raw={raw} loading={result.loading} onView={setDoc} />
      {doc && <DocumentDetail id={doc} rawContext={raw} onClose={() => setDoc(undefined)} />}
    </Drawer>
  );
}
export function TraceContents({ data, raw, loading, onView, hideSystemNumbers = false }: {
  data?: TraceData;
  raw: boolean;
  loading?: boolean;
  onView: (id: string) => void;
  hideSystemNumbers?: boolean;
}) {
  const production = data?.origin.payload.kind === "production";
  const businessLinks = raw || hideSystemNumbers;
  const showLegacy = !production || (data?.materials.length ?? 0) > 0;
  return (
    <Space orientation="vertical" style={{ width: "100%" }} size={20}>
      <Button
        onClick={() => data?.origin.id && onView(data.origin.id)}
        disabled={!data?.origin.id}
      >
        {raw ? "查看原始入库记录" : "查看原始入库单"}
      </Button>
      {raw && data && <DetailFields items={[
        { key: "name", label: "原料名称", children: data.lot.snapshot.name },
        { key: "spec", label: "规格型号", children: rawOutValue(data.lot.snapshot.spec) },
        { key: "variety", label: "品种", children: rawOutValue(data.lot.snapshot.variety) },
        { key: "grade", label: "等级", children: rawOutValue(data.lot.snapshot.grade) },
        { key: "batch", label: "内部批次", children: data.lot.batch },
        { key: "lotNumber", label: "外部批号", children: rawOutValue(data.lot.snapshot.lotNumber) },
        { key: "supplier", label: "生产 / 供应单位", children: rawOutValue(data.origin.payload.snapshots?.party?.name) },
        { key: "order", label: "采购订单编号", children: rawOutValue(data.origin.payload.orderNumber) },
        { key: "quantity", label: "入库数量", children: num(data.lot.snapshot.quantity) },
        { key: "weight", label: "入库净重 kg", children: num(data.lot.snapshot.weight) },
        { key: "availableQuantity", label: "当前可用数量", children: num(data.lot.quantity) },
        { key: "availableWeight", label: "当前可用净重 kg", children: num(data.lot.weight) },
        { key: "warehouse", label: "入库仓库", children: rawOutValue(data.origin.payload.snapshots?.warehouse?.name) },
        { key: "date", label: "入库日期", children: data.origin.business_date },
      ]} />}
      <ConfigurableTable<Movement>
        listKey={raw ? "trace:movements:raw" : "trace:movements"}
        fallbackListKey={raw ? "trace:movements" : undefined}
        rowKey="id"
        loading={loading}
        dataSource={data?.movements}
        scroll={raw ? { x: "max-content" } : businessLinks ? { x: 1240 } : undefined}
        columns={[
          {
            key: "business_date", title: "业务日期", dataIndex: "business_date" },
          ...(!businessLinks ? [{
            key: "number",
            title: "单号",
            render: (_: unknown, r: Movement) => (
              <Button type="link" onClick={() => onView(r.document_id)}>HR-{r.number}</Button>
            ),
          }] : []),
          {
            key: "kind",
            title: "类型",
            dataIndex: "kind",
            render: (v: string) => raw && v === "reversal" ? "原料撤销记录" : labels[v],
          },
          {
            key: "quantity", title: "数量变动", dataIndex: "quantity", render: num },
          {
            key: "weight", title: "重量变动 kg", dataIndex: "weight", render: num },
          ...(businessLinks ? [
            { key: "warehouse", title: "仓库", render: (_: unknown, r: Movement) => rawOutValue(r.snapshots?.warehouse?.name) },
            { key: "workshop", title: "车间", render: (_: unknown, r: Movement) => rawOutValue(r.snapshots?.workshop?.name) },
            ...(raw ? [
              { key: "recipient", title: "领料人", dataIndex: "recipient", render: rawOutValue },
              { key: "department", title: "部门", dataIndex: "department", render: rawOutValue },
              { key: "purpose", title: "用途", dataIndex: "purpose", render: rawOutValue, width: 180, ellipsis: true },
            ] : []),
            { key: "batch", title: "原料批次", render: () => rawOutValue(data?.lot.batch) },
            { key: "operator", title: "操作人员", dataIndex: "operator", render: rawOutValue },
            {
              key: "actions", title: "操作", width: 100, fixed: "right" as const,
              render: (_: unknown, r: Movement) => r.document_id
                ? <Button type="link" onClick={() => onView(r.document_id)}>查看记录</Button>
                : "—",
            },
          ] : []),
        ]}
      />
      {production && data && <ProductionMaterials document={data.origin} includeHistory={false} />}
      {showLegacy && <Typography.Title level={5}>{production ? "历史领料来源" : "生产原料来源"}</Typography.Title>}
      {showLegacy && <ConfigurableTable
        listKey={raw ? "trace:materials:raw" : "trace:materials"}
        fallbackListKey={raw ? "trace:materials" : undefined}
        rowKey={(r) => r.issue_id + r.issue_line}
        dataSource={data?.materials}
        pagination={false}
        columns={[
          {
            key: businessLinks ? "source" : "number",
            title: "领料来源",
            render: (_, r) => (
              businessLinks && !r.issue_id ? "—" :
                <Button type="link" onClick={() => onView(r.issue_id)}>
                  {businessLinks ? "查看原领料记录" : `HR-${r.number}`}
                </Button>
            ),
          },
          {
            key: "issue_line", title: "原单行", dataIndex: "issue_line" },
          {
            key: "weight", title: "关联用量 kg", dataIndex: "weight", render: num },
          ...(raw ? [
            { key: "batch", title: "原料批次", render: (_: unknown, r: TraceData["materials"][number]) => rawOutValue(r.lines?.[r.issue_line]?.batch) },
            { key: "spec", title: "规格", render: (_: unknown, r: TraceData["materials"][number]) => rawOutValue(r.lines?.[r.issue_line]?.spec) },
          ] : []),
        ]}
      />}
    </Space>
  );
}
interface Attachment {
  id: string;
  filename: string;
  size: number;
}
function shipmentLineSubtotal(line: Document["payload"]["lines"][number], negative: boolean) {
  if (line.unitPrice == null || line.priceUnit === "ton") return "—";
  return yuanForQuantity(line.priceUnit === "kg" ? line.weight : line.quantity, line.unitPrice, negative);
}
export function DocumentFields({
  document: d,
  onViewSource,
  rawContext = false,
  shipmentOutstanding,
}: {
  document: Document;
  onViewSource?: (id: string) => void;
  rawContext?: boolean;
  shipmentOutstanding?: string;
}) {
  const p = d.payload;
  const kind = d.kind === "reversal" ? p.kind : d.kind;
  const shipment = kind === "shipment" || kind === "shipment_return";
  const negativeShipmentAmount = (kind === "shipment_return") !== (d.kind === "reversal");
  const registeredShipment = d.kind === "shipment" && d.status === "posted";
  if ((kind === "production" || kind === "return_in") && !rawContext)
    return <ProductionDetailContent document={d} onViewSource={onViewSource} />;
  if (kind.startsWith("raw_"))
    return <RawMaterialFields document={d} onViewSource={onViewSource} />;
  if (rawContext)
    return <Alert type="info" title="此记录不属于原料业务" />;
  return (
    <div className={shipment ? "shipment-fields" : undefined}>
      <Descriptions
        bordered
        size="small"
        column={{ xs: 1, md: 2 }}
        styles={{ content: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }}
        style={shipment ? { marginBottom: "var(--ant-margin, 16px)" } : undefined}
        items={[
          ...(!shipment ? [
            { key: "kind", label: "单据类型", children: labels[d.kind] },
            {
              key: "status", label: "状态",
              children: (d.kind === "raw_out" ? rawOutStatusLabels : statusLabels)[d.status],
            },
          ] : []),
          {
            key: "date", label: "业务日期", children: p.businessDate },
          {
            key: "time",
            label: shipment ? kind === "shipment" ? "实际出库时间" : "实际退货时间" : d.kind === "raw_out" ? "实际领料时间" : "实际入库时间",
            children: p.actualTime
              ? new Date(p.actualTime).toLocaleString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                })
              : "—",
          },
          {
            key: "operator", label: "操作人", children: p.operator },
          ...(d.kind === "raw_out" ? [
            { key: "recipient", label: "领料人", children: p.recipient ?? "—" },
            { key: "department", label: "部门", children: p.department ?? "—" },
            { key: "purpose", label: "用途", children: p.purpose ?? "—" },
          ] : []),
          {
            key: "creator", label: shipment ? "录入人员" : "录入人员 ID", children: shipment ? d.created_by_name?.trim() || "—" : d.created_by },
          {
            key: "party",
            label: "往来方",
            children: p.snapshots?.party?.name ?? "—",
          },
          ...(shipment ? [{ key: "salesperson", label: "销售员", children: p.snapshots?.salesperson?.name ?? "未登记" }] : []),
          {
            key: "contact",
            label: "联系人 / 联系方式",
            children: `${p.snapshots?.party?.data.contact ?? "—"} / ${p.snapshots?.party?.data.phone ?? "—"}`,
          },
          {
            key: "warehouse",
            label: "仓库 / 车间",
            children: `${p.snapshots?.warehouse?.name ?? "—"} / ${p.snapshots?.workshop?.name ?? "—"}`,
          },
          ...(!shipment ? [{
            key: "order",
            label: "采购订单编号",
            children: p.orderNumber ?? "—",
          }] : []),
          {
            key: "logistics",
            label: "运输单位 / 运单",
            children: `${p.snapshots?.logistics?.name ?? "—"} / ${p.waybill ?? "—"}`,
          },
          {
            key: "vehicle",
            label: "车牌 / 卸货人",
            children: `${p.vehicle ?? "—"} / ${p.unloader ?? "—"}`,
          },
          ...(kind === "shipment" ? [
            { key: "freightMethod", label: "运输方式", children: freightLabel(p.freightMethod) },
            ...(can("price:view") ? [{ key: "freightAmount", label: "物流费用", children: p.freightAmount == null ? "未登记" : yuan(p.freightAmount) }] : []),
          ] : []),
          ...(!shipment ? [{
            key: "total",
            label: "货款 / 采购参考金额",
            children: yuan(p.total),
          }] : []),
          {
            key: "deposit",
            label: "筒管应收押金（独立）",
            children: kind === "shipment" && p.tubeDepositWaived ? `${yuan(p.deposit)}（免押金）` : yuan(p.deposit),
          },
          ...(!shipment ? [{
            key: "tax",
            label: "税额 / 实收",
            children: "税额未确认；实收以财务核销为准",
          }] : []),
          {
            key: "notes",
            label: "备注 / 更正原因",
            children: p.reason ?? p.notes,
          },
          ...(kind === "shipment_return" ? [{
            key: "source", label: "原发货记录",
            children: p.sourceId
              ? onViewSource
                ? <Button type="link" onClick={() => p.sourceId && onViewSource(p.sourceId)}>查看原发货记录</Button>
                : "已关联原发货记录"
              : "—",
          }] : []),
        ]}
      />
      {p.lines.map((line, index) => <DetailFields key={index}
        title={`${shipment ? kind === "shipment" ? "出库明细" : "退货明细" : "明细"}${p.lines.length > 1 ? ` ${index + 1}` : ""}`}
        items={[
          { key: "item", label: "货品 / 原料", children: p.snapshots?.[`item${index}`]?.name ?? (shipment ? line.itemName || "—" : line.itemId) },
          { key: "batch", label: "批次", children: rawOutValue(line.batch) },
          { key: "spec", label: "规格 / 等级", children: `${line.spec ?? ""} / ${line.grade ?? ""}` },
          { key: "quantity", label: "数量", children: num(line.quantity) },
          { key: "weight", label: "净重 kg", children: num(line.weight) },
          { key: "unitPrice", label: "单价", children: line.unitPrice === undefined ? "—" : `${line.unitPrice} 元/${line.priceUnit === "piece" ? "件" : line.priceUnit === "ton" ? "吨" : "kg"}` },
          ...(shipment ? [{ key: "subtotal", label: "货款小计", children: shipmentLineSubtotal(line, negativeShipmentAmount) }] : []),
        ]} />)}
      {shipment && p.lines.length > 0 && <DetailFields title="合计" items={[
        { key: "quantity", label: "数量", children: num(p.lines.reduce((total, line) => total + Number(line.quantity ?? 0), 0)) },
        { key: "weight", label: "净重 kg", children: num(p.lines.reduce((total, line) => total + Number(line.weight ?? 0), 0)) },
        { key: "total", label: "货款合计", children: yuan(p.total) },
        ...(registeredShipment && shipmentOutstanding !== undefined && can("price:view")
          ? [{ key: "outstanding", label: "剩余款项", children: yuan(shipmentOutstanding) }] : []),
      ]} />}
      {p.materials.length > 0 && (
        <Alert
          type="info"
          title={`已关联 ${p.materials.length} 条原料领用记录，合计 ${num(p.materials.reduce((s, l) => s + Number(l.weight), 0))} kg；库存查看可展开追溯。`}
        />
      )}
    </div>
  );
}
function useDocumentRecord(id: string) {
  const result = useResource<Document>(`/documents/${id}`);
  const attachments = useResource<Attachment[]>(
    can("attachments:view") ? `/attachments?documentId=${id}` : null,
  );
  const { busy, run } = useMutation();
  return { result, attachments, busy, run };
}
export function DocumentDetailBody({ id, state, rawContext = false, onViewSource, shipmentOutstanding }: {
  id: string;
  state: ReturnType<typeof useDocumentRecord>;
  rawContext?: boolean;
  onViewSource: (id: string) => void;
  shipmentOutstanding?: string;
}) {
  const { result, attachments, busy, run } = state;
  const d = result.data, p = d?.payload;
  return (
    <>
      <ErrorState error={result.error} />
      {result.loading && <Spin />}
      {d && p && (
        <Space orientation="vertical" size={20} style={{ width: "100%" }}>
          <DocumentFields document={d} rawContext={rawContext} onViewSource={onViewSource} shipmentOutstanding={shipmentOutstanding} />
          <Flex justify="space-between">
            <Typography.Title level={5}>私有附件</Typography.Title>
            {can("attachments:create") && (
              <Upload
                showUploadList={false}
                accept=".pdf,.png,.jpg,.jpeg,.txt"
                beforeUpload={(file) => {
                  run(async () => {
                    const r = await send<{ id: string; url: string }>(
                      "/attachments/authorize",
                      {
                        documentId: id,
                        filename: file.name,
                        contentType: file.type,
                        size: file.size,
                      },
                    );
                    const upload = await fetch(r.url, {
                      method: "PUT",
                      headers: { "Content-Type": file.type },
                      body: file,
                    });
                    if (!upload.ok)
                      throw new Error(`上传失败 ${upload.status}`);
                    await send(`/attachments/${r.id}/complete`);
                  }, attachments.refresh);
                  return false;
                }}
              >
                <Button loading={busy}>上传附件</Button>
              </Upload>
            )}
          </Flex>
          <ErrorState error={attachments.error} />
          {attachments.data?.length ? attachments.data.map((file, index) => <DetailFields key={file.id}
            title={attachments.data && attachments.data.length > 1 ? `附件 ${index + 1}` : undefined}
            items={[
              { key: "filename", label: "文件名", children: rawOutValue(file.filename) },
              { key: "size", label: "大小", children: `${(file.size / 1024).toFixed(1)} KB` },
              { key: "download", label: "下载", children: <Button type="link" onClick={() => run(async () => {
                const link = await api<{ url: string }>(`/attachments/${file.id}/download`);
                window.open(link.url, "_blank", "noopener");
              })}>授权下载</Button> },
            ]} />) : <Typography.Text type="secondary">暂无附件</Typography.Text>}

        </Space>
      )}
    </>
  );
}
export function documentDetailTitle(document?: Document, rawContext = false, shipmentKind?: "shipment" | "shipment_return") {
  const kind = document?.kind === "reversal" ? document.payload.kind : document?.kind;
  const salesKind = kind === "shipment" || kind === "shipment_return" ? kind : !document ? shipmentKind : undefined;
  if (salesKind)
    return `${labels[salesKind]} · ${document?.kind === "reversal" ? "冲销记录" : "查看"}`;
  if (kind === "production" && !rawContext) return `生产入库 · ${document?.kind === "reversal" ? "冲销记录" : "查看"}`;
  if (kind === "return_in" && !rawContext) return `退货入库 · ${document?.kind === "reversal" ? "撤销记录" : "查看"}`;
  if (kind === "opening" && !rawContext) return `期初入库 · ${document?.kind === "reversal" ? "撤销记录" : "查看"}`;
  if (kind?.startsWith("raw_"))
    return `${kind === "raw_out" ? "车间领料记录" : labels[kind]} · ${document?.kind === "reversal" ? "撤销记录" : "查看"}`;
  return rawContext ? "原料记录 · 查看" : `单据详情 · HR-${document?.number ?? ""}`;
}
export function openRawRecord(path: readonly string[], id: string): readonly string[] {
  if (!id || path.at(-1) === id) return path;
  const index = path.indexOf(id);
  return index < 0 ? [...path, id] : path.slice(0, index + 1);
}
export function previousRawRecord(path: readonly string[], rootId?: string): readonly string[] {
  return path.length > (rootId ? 1 : 0) ? path.slice(0, -1) : path;
}
export function rawRecordBackLabel(path: readonly string[], rootId?: string) {
  if (path.length <= (rootId ? 1 : 0)) return undefined;
  return !rootId && path.length === 1 ? "返回追溯" : "返回上一层";
}
export function RawRecordDrawerView({ title, backLabel, onBack, onClose, children }: {
  title: string;
  backLabel?: string;
  onBack: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Drawer open width={1180} onClose={onClose} title={
      <Space wrap>
        {backLabel && <Button onClick={onBack}>{backLabel}</Button>}
        <span>{title}</span>
      </Space>
    }>
      {children}
    </Drawer>
  );
}
interface RawPanePosition {
  top: number;
  left: number;
  tables: number[];
  focus?: { text: string; row?: string };
}
export function RawRecordDrawer({ traceId, rootId, rootSummary, history, shipmentOutstanding, onClose, rawContext = true }: {
  onClose: () => void; rawContext?: boolean;
} & (
  { traceId: string; rootId?: never; history?: never; rootSummary?: never; shipmentOutstanding?: never }
  | { rootId: string; traceId?: never; history?: never; rootSummary?: ReactNode; shipmentOutstanding?: string }
  | { history: { title: string; render: (onView: (id: string) => void) => ReactNode };
      traceId?: never; rootId?: never; rootSummary?: never; shipmentOutstanding?: never }
)) {
  const trace = useResource<TraceData>(traceId ? `/inventory/lot/${traceId}` : null);
  const [path, setPath] = useState<readonly string[]>(() => rootId ? [rootId] : []);
  const [document, setDocument] = useState<Document>();
  const id = path.at(-1);
  const currentId = useRef(id);
  currentId.current = id;
  const paneKey = id ? `document:${id}` : "trace";
  const currentKey = useRef(paneKey);
  currentKey.current = paneKey;
  const content = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, RawPanePosition>());
  const pendingFrame = useRef<number | undefined>(undefined);
  const capture = useCallback(() => {
    const root = content.current;
    const body = root?.closest<HTMLElement>(".ant-drawer-body");
    if (!root || !body) return;
    const active = window.document.activeElement;
    positions.current.set(currentKey.current, {
      top: body.scrollTop,
      left: body.scrollLeft,
      tables: Array.from(root.querySelectorAll<HTMLElement>(".ant-table-content, .ant-table-body"), (table) => table.scrollLeft),
      focus: active instanceof HTMLElement && root.contains(active) ? {
        text: active.textContent?.replace(/\s/g, "") ?? "",
        row: active.closest("tr")?.getAttribute("data-row-key") ?? undefined,
      } : undefined,
    });
  }, []);
  const restore = useCallback(() => {
    if (pendingFrame.current !== undefined) cancelAnimationFrame(pendingFrame.current);
    const key = currentKey.current;
    pendingFrame.current = requestAnimationFrame(() => {
      if (currentKey.current !== key) return;
      const root = content.current;
      const body = root?.closest<HTMLElement>(".ant-drawer-body");
      if (!root || !body) return;
      const saved = positions.current.get(key);
      body.scrollTop = saved?.top ?? 0;
      body.scrollLeft = saved?.left ?? 0;
      root.querySelectorAll<HTMLElement>(".ant-table-content, .ant-table-body").forEach((table, index) => {
        table.scrollLeft = saved?.tables[index] ?? 0;
      });
      const focus = saved?.focus;
      const target = focus && Array.from(root.querySelectorAll<HTMLElement>("button,[tabindex]")).find((element) =>
        element.textContent?.replace(/\s/g, "") === focus.text &&
        (focus.row === undefined || element.closest("tr")?.getAttribute("data-row-key") === focus.row),
      );
      (target || root).focus({ preventScroll: true });
    });
  }, []);
  useEffect(restore, [paneKey, restore]);
  useEffect(() => {
    const opener = window.document.activeElement;
    return () => {
      if (pendingFrame.current !== undefined) cancelAnimationFrame(pendingFrame.current);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  const loaded = useCallback((record: Document) => {
    if (record.id !== currentId.current) return;
    setDocument(record);
    restore();
  }, [restore]);
  const view = (nextId: string) => {
    capture();
    setPath((current) => openRawRecord(current, nextId));
  };
  const back = () => {
    capture();
    setPath((current) => previousRawRecord(current, rootId));
  };
  const close = () => {
    positions.current.clear();
    setPath(rootId ? [rootId] : []);
    setDocument(undefined);
    onClose();
  };
  return (
    <RawRecordDrawerView
      title={id
        ? document?.id === id ? documentDetailTitle(document, rawContext) : rawContext ? "原料记录 · 查看" : "仓储记录 · 查看"
        : history?.title ?? `批次 ${trace.data?.lot.batch ?? ""} · 流水与追溯`}
      backLabel={history && path.length === 1 ? "返回记录" : rawRecordBackLabel(path, rootId)}
      onBack={back}
      onClose={close}
    >
      <div ref={content} tabIndex={-1}>
        {id === rootId && rootSummary}
        {id ? (
          <InlineDocumentDetail key={id} id={id} rawContext={rawContext} onLoaded={loaded} onViewSource={view}
            shipmentOutstanding={id === rootId ? shipmentOutstanding : undefined} />
        ) : history ? history.render(view) : (
          <>
            <ErrorState error={trace.error} />
            <TraceContents data={trace.data} raw={rawContext} hideSystemNumbers={!rawContext} loading={trace.loading} onView={view} />
          </>
        )}
      </div>
    </RawRecordDrawerView>
  );
}
export function InlineDocumentDetail({ id, onLoaded, onViewSource, rawContext = true, shipmentOutstanding }: {
  id: string;
  onLoaded: (document: Document) => void;
  onViewSource: (id: string) => void;
  rawContext?: boolean;
  shipmentOutstanding?: string;
}) {
  const state = useDocumentRecord(id);
  useEffect(() => {
    if (state.result.data?.id === id) onLoaded(state.result.data);
  }, [id, state.result.data, onLoaded]);
  return <DocumentDetailBody id={id} state={state} rawContext={rawContext} onViewSource={onViewSource}
    shipmentOutstanding={shipmentOutstanding} />;
}
export function DocumentDetail(props: { id: string; onClose: () => void; rawContext?: boolean; shipmentKind?: "shipment" | "shipment_return" }) {
  return props.rawContext
    ? <RawRecordDrawer key={props.id} rootId={props.id} onClose={props.onClose} />
    : <LegacyDocumentDetail {...props} />;
}
function LegacyDocumentDetail({
  id,
  onClose,
  rawContext = false,
  shipmentKind,
}: {
  id: string;
  onClose: () => void;
  rawContext?: boolean;
  shipmentKind?: "shipment" | "shipment_return";
}) {
  const state = useDocumentRecord(id);
  const { result } = state;
  const [related, setRelated] = useState<string>();
  const d = result.data;
  if (d?.kind === "raw_in")
    return <RawInDetail id={id} document={d} onClose={onClose} />;
  return (
    <Drawer
      open
      title={documentDetailTitle(d, rawContext, shipmentKind)}
      width={950}
      onClose={onClose}
      loading={result.loading}
    >
      <DocumentDetailBody id={id} state={state} rawContext={rawContext} onViewSource={setRelated} />
      {related && <DocumentDetail id={related} rawContext={rawContext} shipmentKind={shipmentKind ? "shipment" : undefined} onClose={() => setRelated(undefined)} />}
    </Drawer>
  );
}
