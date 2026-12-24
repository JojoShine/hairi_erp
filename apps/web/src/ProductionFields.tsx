import { useEffect, useState } from "react";
import {
  Button,
  Descriptions,
  Divider,
  Form,
  Input,
  Select,
  Space,
  Table,
} from "antd";
import { can, Document, labels, Master, num, Page, query } from "./api";
import { DetailFields, ErrorState, type MasterOption, useResource } from "./common";
import type { useQuickCreate } from "./Dictionary";
import { businessTime, rawText } from "./RawInDetail";

export function productionItemName(document: Document | undefined, index: number) {
  return document?.payload.lines[index]?.itemName ?? document?.production_item_names?.[index] ??
    document?.payload.snapshots?.[`item${index}`]?.name;
}

export function ProductionNameField({ index }: { index: number }) {
  return <Form.Item name={[index, "itemName"]} label="货品名称"
    rules={[{ required: true, whitespace: true, message: "请填写货品名称" }]}>
    <Input maxLength={300} placeholder="请输入货品名称" />
  </Form.Item>;
}

export function materialLabel(master: MasterOption | null | undefined) {
  return master
    ? [
        master.code,
        master.name,
        master.data.spec,
        master.data.variety,
        master.data.grade,
        master.active ? undefined : "已停用",
      ]
        .filter(Boolean)
        .join(" · ")
    : "—";
}

export function ProductionMaterialSelect({
  value = [],
  onChange,
  initial = [],
  quickCreate,
}: {
  value?: string[];
  onChange?: (ids: string[]) => void;
  initial?: (Master | null)[];
  quickCreate?: ReturnType<typeof useQuickCreate>;
}) {
  const [search, setSearch] = useState("");
  const [known, setKnown] = useState<Master[]>(() =>
    initial.filter((m): m is Master => m !== null),
  );
  const result = useResource<Page<Master>>(
    can("raw:view")
      ? `/dictionary?${query({ kind: "raw", q: search || undefined, pageSize: 100 })}`
      : null,
  );
  useEffect(() => {
    const loaded = result.data?.data;
    if (loaded)
      setKnown((old) => [
        ...new Map([...old, ...loaded].map((m) => [m.id, m])).values(),
      ]);
  }, [result.data]);
  const created = quickCreate?.created ?? [];
  const selected = new Map(
    [...created, ...known, ...initial.filter((m): m is Master => m !== null)].map((m) => [
      m.id,
      m,
    ]),
  );
  const options = new Map(
    [...(search ? [] : created), ...(result.data?.data ?? [])]
      .filter((m) => m.active)
      .map((m) => [
        m.id,
        {
          value: m.id,
          label: materialLabel(m),
          disabled: false,
        },
      ]),
  );
  for (const id of value) {
    const master = selected.get(id);
    options.set(id, {
      value: id,
      label: master ? materialLabel(master) : "原料档案不可用",
      disabled: !master?.active,
    });
  }
  return (
    <Space orientation="vertical" style={{ width: "100%" }}>
      <Select<string[]>
        mode="multiple"
        showSearch
        allowClear
        filterOption={false}
        value={value}
        onChange={onChange}
        onSearch={setSearch}
        popupRender={can("raw:view") ? quickCreate?.popup("raw", item => {
          setSearch("");
          onChange?.([...value, item.id]);
        }) : undefined}
        placeholder={
          can("raw:view")
            ? "搜索原料名称或编码，可选择多种原料"
            : "需要原料查看权限"
        }
        disabled={!can("raw:view")}
        loading={result.loading}
        options={[...options.values()]}
        style={{ width: "100%" }}
      />
      <ErrorState error={result.error} />
    </Space>
  );
}

export function ProductionMaterials({
  document: doc,
  onViewSource,
  includeHistory = true,
  detailLayout = false,
}: {
  document: Document;
  onViewSource?: (id: string) => void;
  includeHistory?: boolean;
  detailLayout?: boolean;
}) {
  const ids = doc.payload.rawMaterialIds ?? [];
  if (detailLayout) return <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
    <DetailFields title="关联原料" items={ids.length ? ids.map((_, index) => ({
      key: index, label: `原料 ${index + 1}`, children: materialLabel(doc.raw_materials?.[index]),
    })) : [{ key: "none", label: "关联原料", children: "—" }]} />
    {includeHistory && doc.payload.materials.map((material, index) => <DetailFields key={index}
      title={`历史领料来源${doc.payload.materials.length > 1 ? ` ${index + 1}` : ""}`}
      items={[
        { key: "item", label: "原料", children: materialLabel(doc.material_sources?.[index]?.payload.snapshots?.[`item${material.lineIndex}`]) },
        { key: "batch", label: "批次", children: rawText(doc.material_sources?.[index]?.payload.lines[material.lineIndex]?.batch) },
        { key: "spec", label: "规格", children: rawText(doc.material_sources?.[index]?.payload.lines[material.lineIndex]?.spec) },
        { key: "weight", label: "历史关联用量 kg", children: rawText(material.weight) },
        { key: "source", label: "来源", children: doc.material_sources?.[index] && onViewSource
          ? <Button type="link" onClick={() => onViewSource(material.issueId)}>查看历史领料记录</Button> : "—" },
      ]} />)}
  </Space>;
  return (
    <>
      <Divider titlePlacement="start">关联原料</Divider>
      {ids.length ? (
        <Space orientation="vertical">
          {ids.map((_, index) => (
            <span key={index}>{materialLabel(doc.raw_materials?.[index])}</span>
          ))}
        </Space>
      ) : (
        <span>—</span>
      )}
      {includeHistory && doc.payload.materials.length > 0 && (
        <>
          <Divider titlePlacement="start">历史领料来源</Divider>
          <Table
            bordered
            pagination={false}
            rowKey={(material) => `${material.issueId}:${material.lineIndex}`}
            dataSource={doc.payload.materials}
            scroll={{ x: 600 }}
            columns={[
              {
                title: "原料",
                render: (_, m, i) =>
                  materialLabel(
                    doc.material_sources?.[i]?.payload.snapshots?.[
                      `item${m.lineIndex}`
                    ],
                  ),
              },
              {
                title: "批次",
                render: (_, m, i) =>
                  rawText(
                    doc.material_sources?.[i]?.payload.lines[m.lineIndex]
                      ?.batch,
                  ),
              },
              {
                title: "规格",
                render: (_, m, i) =>
                  rawText(
                    doc.material_sources?.[i]?.payload.lines[m.lineIndex]?.spec,
                  ),
              },
              { title: "历史关联用量 kg", dataIndex: "weight" },
              {
                title: "来源",
                render: (_, m, i) =>
                  doc.material_sources?.[i] && onViewSource ? (
                    <Button type="link" onClick={() => onViewSource(m.issueId)}>
                      查看历史领料记录
                    </Button>
                  ) : (
                    "—"
                  ),
              },
            ]}
          />
        </>
      )}
    </>
  );
}

export function ProductionDetailContent({
  document: doc,
  onViewSource,
}: {
  document: Document;
  onViewSource?: (id: string) => void;
}) {
  const p = doc.payload;
  const returnIn = p.kind === "return_in";
  const shipmentId = p.returnShipmentId;
  return (
    <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
      <Descriptions
        bordered
        size="small"
        column={{ xs: 1, sm: 1, md: 2 }}
        items={[
          { key: "kind", label: "单据类型", children: labels[p.kind] },
          {
            key: "status",
            label: "状态",
            children: {
              draft: "草稿",
              posted: "已过账",
              reversed: "已冲销",
              void: "已作废",
            }[doc.status],
          },
          { key: "date", label: "业务日期", children: rawText(p.businessDate) },
          {
            key: "time",
            label: "实际入库时间",
            children: businessTime(p.actualTime),
          },
          { key: "operator", label: "操作人员", children: rawText(p.operator) },
          {
            key: "creator",
            label: "录入人员",
            children: rawText(doc.created_by_name),
          },
          {
            key: "warehouse",
            label: "仓库",
            children: rawText(p.snapshots?.warehouse?.name),
          },
          {
            key: "workshop",
            label: "车间",
            children: rawText(p.snapshots?.workshop?.name),
          },
          ...(returnIn ? [{
            key: "returnShipment",
            label: "关联发货单",
            children: shipmentId
              ? onViewSource
                ? <Button type="link" onClick={() => onViewSource(shipmentId)}>查看关联发货单</Button>
                : "已关联"
              : "未关联",
          }] : []),
          {
            key: "notes",
            label: "备注 / 冲销原因",
            children: rawText(p.reason ?? p.notes),
          },
        ]}
      />
      {p.lines.map((line, index) => <DetailFields key={index}
        title={`入库明细${p.lines.length > 1 ? ` ${index + 1}` : ""}`}
        items={[
          { key: "item", label: "成品名称", children: rawText(productionItemName(doc, index)) },
          { key: "batch", label: "内部批次", children: rawText(line.batch) },
          { key: "spec", label: "规格型号", children: rawText(line.spec) },
          { key: "variety", label: "品种", children: rawText(line.variety) },
          { key: "grade", label: "等级", children: rawText(line.grade) },
          { key: "lotNumber", label: "每件筒管数量", children: rawText(line.lotNumber) },
          { key: "quantity", label: "入库件数", children: num(line.quantity) },
          { key: "gross", label: "毛重 kg", children: num(line.gross) },
          { key: "tare", label: "皮重 kg", children: num(line.tare) },
          { key: "weight", label: "净重 kg", children: num(line.weight) },
        ]} />)}
      {p.lines.length > 0 && <DetailFields title="合计" items={[
        { key: "quantity", label: "入库件数", children: num(p.lines.reduce((sum, line) => sum + Number(line.quantity ?? 0), 0)) },
        { key: "weight", label: "净重 kg", children: num(p.lines.reduce((sum, line) => sum + Number(line.weight ?? 0), 0)) },
      ]} />}
      {!returnIn && <ProductionMaterials document={doc} onViewSource={onViewSource} detailLayout />}
    </Space>
  );
}
