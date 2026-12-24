import { Divider, Form, Table } from "antd";
import type { Key } from "react";
import type { Document, DocumentInput } from "./api";
import { num } from "./api";
import { PrecisionInputNumber } from "./PrecisionInputNumber";

export type RawReturnLine = DocumentInput["lines"][number] & {
  sourceLine: number;
  returnedWeight: string;
  returnedQuantity: string;
  remainingWeight: string;
  remainingQuantity: string;
};
export interface RawReturnSource {
  source: Document;
  lines: RawReturnLine[];
}

export function RawReturnLineTable({
  source,
  lines,
  selected,
  loading,
  onChange,
}: {
  source?: Document;
  lines: RawReturnLine[];
  selected: string[];
  loading: boolean;
  onChange: (keys: Key[]) => void;
}) {
  const input = (line: RawReturnLine, field: "weight" | "quantity") => {
    const index = selected.indexOf(String(line.sourceLine));
    if (index < 0) return "—";
    const maximum = Number(
      field === "weight" ? line.remainingWeight : line.remainingQuantity,
    );
    const label = field === "weight" ? "实退净重" : "实退件数";
    return (
      <Form.Item
        name={[index, field]}
        rules={[
          { required: true, message: `请填写${label}` },
          {
            validator: (_, value: number | string | null | undefined) => {
              if (value == null) return Promise.resolve();
              const number = Number(value);
              return Number.isFinite(number) &&
                number >= (field === "weight" ? 0.001 : 0) &&
                number <= maximum
                ? Promise.resolve()
                : Promise.reject(
                    new Error(
                      `${label}${field === "weight" ? "须大于零且" : "不得为负且"}不能超过剩余可退量 ${num(maximum)}`,
                    ),
                  );
            },
          },
        ]}
        style={{ margin: 0 }}
      >
        <PrecisionInputNumber
          min={field === "weight" ? 0.001 : 0}
          precision={3}
          placeholder={field === "weight" ? "手填实退 kg" : "手填实退件数"}
        />
      </Form.Item>
    );
  };
  return (
    <>
      <Divider titlePlacement="start">原领料明细 · 选择本次退回行</Divider>
      <Form.List name="lines">
        {() => (
          <Table<RawReturnLine>
            bordered
            rowKey={(line) => String(line.sourceLine)}
            size="small"
            loading={loading}
            dataSource={lines}
            pagination={false}
            scroll={{ x: 1000 }}
            rowSelection={{
              selectedRowKeys: selected,
              onChange,
              getCheckboxProps: (line) => ({
                disabled: Number(line.remainingWeight) <= 0,
              }),
            }}
            columns={[
              {
                title: "原料 / 规格",
                render: (_, line) =>
                  `${source?.payload.snapshots?.[`item${line.sourceLine}`]?.name ?? "原料"} · ${line.spec ?? "—"}`,
              },
              { title: "批次", dataIndex: "batch" },
              { title: "原领料净重 kg", dataIndex: "weight", render: num },
              {
                title: "已退净重 kg",
                dataIndex: "returnedWeight",
                render: num,
              },
              {
                title: "剩余可退净重 kg",
                dataIndex: "remainingWeight",
                render: num,
              },
              ...(lines.some((line) => Number(line.quantity) > 0)
                ? [
                    {
                      title: "剩余可退件数",
                      render: (_: unknown, line: RawReturnLine) =>
                        Number(line.quantity) > 0
                          ? num(line.remainingQuantity)
                          : "仅记重量",
                    },
                    {
                      title: "实退件数",
                      render: (_: unknown, line: RawReturnLine) =>
                        Number(line.quantity) > 0
                          ? input(line, "quantity")
                          : "仅记重量",
                    },
                  ]
                : []),
              {
                title: "实退净重 kg",
                render: (_, line) => input(line, "weight"),
              },
            ]}
          />
        )}
      </Form.List>
    </>
  );
}
