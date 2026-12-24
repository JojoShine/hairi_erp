import { useState } from "react";
import { Button, Checkbox, Flex, Popover, Space, Table } from "antd";
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  SettingOutlined,
} from "@ant-design/icons";
import type { TableProps } from "antd";
import { useStore } from "./api";
import {
  mergeColumns,
  moveColumn,
  preferenceKey,
  readPreference,
  writePreference,
} from "./preferences";

const dateColumns = new Set([
  "date", "businessDate", "business_date", "shipment_date", "actualTime", "created_at", "last_login",
]);

function tablePreference(ids: string[], saved: unknown) {
  const preference = mergeColumns(ids, saved);
  // Move dates in defaults and legacy layouts, but respect later manual reordering.
  if (saved && typeof saved === "object" && "customDateOrder" in saved && saved.customDateOrder === true)
    return preference;
  preference.order.sort((a, b) => Number(dateColumns.has(a)) - Number(dateColumns.has(b)));
  return preference;
}

export function ConfigurableTable<T extends object>({
  listKey,
  fallbackListKey,
  fallbackListKeys,
  ...props
}: TableProps<T> & { listKey: string; fallbackListKey?: string; fallbackListKeys?: string[] }) {
  const accountId = useStore((s) => s.user?.id);
  const key = preferenceKey(accountId ?? "", "columns", listKey);
  return (
    <ColumnTable
      key={key}
      storageKey={accountId ? key : undefined}
      fallbackStorageKeys={accountId
        ? [ ...(fallbackListKey ? [fallbackListKey] : []), ...(fallbackListKeys ?? []) ]
          .map((list) => preferenceKey(accountId, "columns", list))
        : []}
      {...props}
    />
  );
}

function ColumnTable<T extends object>({
  storageKey,
  fallbackStorageKeys,
  columns = [],
  ...props
}: TableProps<T> & { storageKey?: string; fallbackStorageKeys: string[] }) {
  const [saved, setSaved] = useState<unknown>(() =>
    (storageKey ? readPreference(storageKey) : null) ??
    fallbackStorageKeys.map(readPreference).find((value) => value !== null && value !== undefined),
  );
  // Only current, allowed columns enter the settings. Actions stay in their original slot.
  const allowed = columns.filter((column) => !column.hidden);
  const configurable = allowed.filter((column) => column.key !== "actions");
  const ids = configurable.map((column) => String(column.key));
  const preference = tablePreference(ids, saved);
  const update = (next: typeof preference) => {
    const customDateOrder = next.order.some((id, index) =>
      index > 0 && !dateColumns.has(id) && dateColumns.has(next.order[index - 1]!),
    );
    const layout = customDateOrder ? { ...next, customDateOrder } : next;
    setSaved(layout);
    if (storageKey) writePreference(storageKey, layout);
  };
  const ordered = preference.order.flatMap((id) => {
    const column = configurable.find((item) => String(item.key) === id);
    return column && !preference.hidden.includes(id) ? [column] : [];
  });
  let nextData = 0;
  const visible = allowed.flatMap((column) =>
    column.key === "actions"
      ? [column]
      : nextData < ordered.length
        ? [ordered[nextData++]!]
        : [],
  );
  return (
    <>
      <Flex justify="flex-end" className="column-settings-toolbar">
        <Popover
          trigger="click"
          placement="bottomRight"
          title="列配置"
          content={
            <Space orientation="vertical" className="column-settings-panel">
              {preference.order.map((id, index) => {
                const column = configurable.find(
                  (item) => String(item.key) === id,
                )!;
                const title =
                  typeof column.title === "string" ? column.title : id;
                const checked = !preference.hidden.includes(id);
                return (
                  <Flex
                    key={id}
                    align="center"
                    justify="space-between"
                    gap="small"
                  >
                    <Checkbox
                      checked={checked}
                      disabled={checked && ordered.length <= 1}
                      onChange={(event) =>
                        update({
                          ...preference,
                          hidden: event.target.checked
                            ? preference.hidden.filter((item) => item !== id)
                            : [...preference.hidden, id],
                        })
                      }
                    >
                      {title}
                    </Checkbox>
                    <Space size="small">
                      <Button
                        size="small"
                        icon={<ArrowUpOutlined />}
                        aria-label={`上移${title}`}
                        disabled={index === 0}
                        onClick={() => update(moveColumn(preference, id, -1))}
                      />
                      <Button
                        size="small"
                        icon={<ArrowDownOutlined />}
                        aria-label={`下移${title}`}
                        disabled={index === ids.length - 1}
                        onClick={() => update(moveColumn(preference, id, 1))}
                      />
                    </Space>
                  </Flex>
                );
              })}
              <Button onClick={() => update(tablePreference(ids, null))}>
                恢复默认
              </Button>
            </Space>
          }
        >
          <Button icon={<SettingOutlined />}>列配置</Button>
        </Popover>
      </Flex>
      <Table<T>
        bordered={props.bordered ?? true}
        size={props.size ?? "middle"}
        sticky={!!props.scroll?.x}
        {...props}
        columns={visible}
      />
    </>
  );
}
