import { Button, Descriptions, Space, Tag } from "antd";
import { Document } from "./api";
import { DetailFields } from "./common";
import { businessTime, RawInDetailContent, rawText } from "./RawInDetail";

export function rawIssueDescription(document: Document) {
  const p = document.payload;
  const time = businessTime(p.actualTime);
  const batches = [...new Set(p.lines.flatMap((line) => line.batch ? [line.batch] : []))];
  const parts = [
    time === "—" ? p.businessDate : time,
    p.snapshots?.workshop?.name,
    batches.slice(0, 2).join("、"),
    batches.length > 2 ? `另 ${batches.length - 2} 个批次` : undefined,
    p.operator,
  ].filter((value): value is string => value != null && value.trim() !== "");
  return parts.length ? parts.join(" · ") : "查看原领料记录";
}

export function RawMaterialFields({
  document: doc,
  onViewSource,
}: {
  document: Document;
  onViewSource?: (id: string) => void;
}) {
  const p = doc.payload;
  const kind = doc.kind === "reversal" ? p.kind : doc.kind;
  const issue = kind === "raw_out";
  const status = doc.kind === "reversal" ? "撤销记录" : {
    draft: "未完成（未登记库存）",
    posted: "",
    reversed: "已撤销",
    void: "未完成记录已作废",
  }[doc.status];
  return (
    <Space orientation="vertical" size={20} style={{ width: "100%" }}>
      {status && <Tag>{status}</Tag>}
      {kind === "raw_in" ? <RawInDetailContent document={doc} /> : (
        <>
          <Descriptions
            bordered
            size="small"
            column={{ xs: 1, md: 2 }}
            styles={{ content: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }}
            items={[
              { key: "date", label: "业务日期", children: rawText(p.businessDate) },
              { key: "time", label: issue ? "实际领料时间" : "实际退回时间", children: businessTime(p.actualTime) },
              { key: "warehouse", label: "仓库", children: rawText(p.snapshots?.warehouse?.name) },
              ...(issue || p.workshopId ? [{ key: "workshop", label: issue ? "车间" : "来源车间", children: rawText(p.snapshots?.workshop?.name) }] : []),
              { key: "operator", label: "操作人员", children: rawText(p.operator) },
              ...(doc.created_by_name?.trim() ? [{ key: "creator", label: "录入人员", children: doc.created_by_name }] : []),
              ...(issue ? [
                { key: "recipient", label: "领料人", children: rawText(p.recipient) },
                { key: "department", label: "部门", children: rawText(p.department) },
                { key: "purpose", label: "用途", children: rawText(p.purpose) },
              ] : [{
                key: "source", label: "原领料记录",
                children: p.sourceId
                  ? onViewSource
                    ? <Button type="link" onClick={() => p.sourceId && onViewSource(p.sourceId)}>查看原领料记录</Button>
                    : "已关联原领料记录"
                  : "—",
              }]),
              { key: "notes", label: "备注", children: <span style={{ whiteSpace: "pre-wrap" }}>{rawText(p.notes)}</span> },
              ...(p.reason ? [{ key: "reason", label: "更正原因", children: p.reason }] : []),
            ]}
          />
          {p.lines.map((line, index) => <DetailFields key={index}
            title={`${issue ? "领料明细" : "退回明细"}${p.lines.length > 1 ? ` ${index + 1}` : ""}`}
            items={[
              { key: "item", label: "原料名称", children: rawText(p.snapshots?.[`item${index}`]?.name) },
              { key: "spec", label: "规格", children: rawText(line.spec) },
              { key: "batch", label: "批次", children: rawText(line.batch) },
              { key: "quantity", label: issue ? "实发数量 / 件" : "实退数量 / 件", children: rawText(line.quantity) },
              { key: "weight", label: issue ? "实发净重 kg" : "实退净重 kg", children: rawText(line.weight) },
            ]} />)}
        </>
      )}
    </Space>
  );
}
