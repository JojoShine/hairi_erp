import { useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  DatePicker,
  Descriptions,
  Flex,
  Select,
  Space,
  Spin,
  Typography,
} from "antd";
import type { DescriptionsProps, SelectProps } from "antd";
import type { ReactNode } from "react";
import dayjs from "dayjs";
import { api, labels, Master, Page, useStore } from "./api";
export function DetailFields({ items, title }: {
  items: NonNullable<DescriptionsProps["items"]>;
  title?: ReactNode;
}) {
  return <Descriptions title={title} bordered size="small" column={{ xs: 1, md: 2 }}
    styles={{ label: { overflowWrap: "anywhere" }, content: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }}
    items={items} />;
}
export function useResource<T>(path: string | null) {
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    api<T>(path, { signal: controller.signal })
      .then((v) => {
        if (!controller.signal.aborted) setData(v);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "加载失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [path, version]);
  return { data, loading, error, refresh: () => setVersion((v) => v + 1) };
}
export function useMutation(successMessage = "操作成功", showErrorToast = true) {
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      message.success(successMessage);
      after?.();
    } catch (e) {
      const detail = e instanceof Error ? e.message : "请检查表单必填项";
      setError(detail);
      if (showErrorToast) message.error(detail);
    } finally {
      setBusy(false);
    }
  };
  return { busy, run, error, clearError: () => setError("") };
}
// Newly created options have an ID immediately. Codes arrive on the next dictionary load.
export type MasterOption = Omit<Master, "code"> & { code?: string };
export function MasterSelect({
  kind,
  initial,
  created = [],
  onMasterSelect,
  includeInactive = false,
  search = "",
  ...props
}: SelectProps<string> & {
  kind: string; initial?: Master; includeInactive?: boolean; search?: string;
  created?: MasterOption[]; onMasterSelect?: (item: MasterOption) => void;
}) {
  const result = useResource<Page<Master>>(
    `/dictionary?kind=${kind}&pageSize=500` + (search ? "&q=" + encodeURIComponent(search) : ""),
  );
  const options = new Map<string, MasterOption>();
  for (const m of result.data?.data ?? []) if (includeInactive || m.active) options.set(m.id, m);
  if (initial && !options.has(initial.id)) options.set(initial.id, initial);
  for (const m of created) if (m.kind === kind && !options.has(m.id)) options.set(m.id, m);
  return (
    <Select<string>
      showSearch
      optionFilterProp="label"
      allowClear
      placeholder={`选择${labels[kind] ?? kind}`}
      loading={result.loading}
      onSelect={id => {
        const item = options.get(id);
        if (item) onMasterSelect?.(item);
      }}
      options={[...options.values()].map((m) => {
        const spec = m.data.spec;
        const label = ["raw", "product", "tube"].includes(m.kind)
          ? [m.name, spec && !m.name.includes(spec) ? spec : undefined, m.data.variety, m.data.grade].filter(Boolean).join(" · ")
          : `${m.code} · ${m.name}`;
        return { value: m.id, label: label + (includeInactive && !m.active ? "（已停用）" : ""), disabled: !includeInactive && !m.active };
      })}
      notFoundContent={result.error || undefined}
      {...props}
    />
  );
}
export function ErrorState({ error }: { error: string }) {
  return error ? <Alert type="error" showIcon title={error} /> : null;
}
export function Loading({ loading }: { loading: boolean }) {
  return loading ? <Spin /> : null;
}
export function yearLimits() {
  const year = useStore.getState().user?.lunarYear;
  return year ? { minDate: dayjs(year.start), maxDate: dayjs(year.end) } : {};
}
export function businessToday() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
  const year = useStore.getState().user?.lunarYear;
  return year && (today < year.start || today > year.end) ? undefined : dayjs(today);
}
export function DateFilter() {
  const { start, end, setDates } = useStore();
  const { minDate, maxDate } = yearLimits();
  const today = businessToday();
  const withinYear = (date: dayjs.Dayjs) => minDate && date.isBefore(minDate) ? minDate : date;
  const presets: { label: string; value: [dayjs.Dayjs, dayjs.Dayjs] }[] = [];
  if (minDate && maxDate) presets.push({ label: "所选农历年", value: [minDate, maxDate] });
  if (today) presets.push(
    { label: "当天", value: [today, today] },
    { label: "近 7 天", value: [withinYear(today.subtract(6, "day")), today] },
    { label: "本月", value: [withinYear(today.startOf("month")), today] },
  );
  return (
    <DatePicker.RangePicker
      minDate={minDate}
      maxDate={maxDate}
      placeholder={["开始日期", "结束日期"]}
      value={[dayjs(start), dayjs(end)]}
      allowClear={false}
      onChange={(v) => {
        if (v?.[0] && v[1])
          setDates(v[0].format("YYYY-MM-DD"), v[1].format("YYYY-MM-DD"));
      }}
      presets={presets}
    />
  );
}
export function PageHeading({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: React.ReactNode;
}) {
  return (
    <Flex
      className="page-heading"
      justify="space-between"
      align="center"
      wrap
      gap={16}
      style={{ marginBottom: 24 }}
    >
      <Space orientation="vertical" size={2}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          {title}
        </Typography.Title>
        <Typography.Text type="secondary">{description}</Typography.Text>
      </Space>
      <Space wrap style={{ marginInlineStart: "auto" }}>
        {actions}
      </Space>
    </Flex>
  );
}
export function RefreshButton({ onClick }: { onClick: () => void }) {
  return <Button onClick={onClick}>刷新</Button>;
}
