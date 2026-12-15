import { useState } from "react";
import { DownloadOutlined } from "@ant-design/icons";
import { Button, DatePicker, Form, Modal, Typography } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { can, downloadExcel, query, useStore } from "./api";
import { ErrorState, MasterSelect, useMutation, yearLimits } from "./common";

type Fields = { customerId: string; dates: [Dayjs, Dayjs] };

export function CustomerStatementExport({ customerId }: { customerId?: string }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [form] = Form.useForm<Fields>();
  const { start, end } = useStore();
  const { busy, run, error, clearError } = useMutation("已生成客户对账单", false);
  if (!["finance:view", "finance:export", "warehouse:view", "warehouse:export", "tubes:view", "tubes:export", "price:view"].every(can))
    return null;
  const submit = ({ customerId, dates }: Fields) => run(() => downloadExcel(
    "/finance/customer-statement?" + query({ customerId, start: dates[0].format("YYYY-MM-DD"), end: dates[1].format("YYYY-MM-DD") }),
    "客户对账单",
  ), () => setOpen(false));

  return <>
    <Button icon={<DownloadOutlined />} onClick={() => { clearError(); setSearch(""); setOpen(true); }}>导出客户对账单</Button>
    <Modal title="导出客户对账单" open={open} destroyOnHidden okText="导出 Excel" cancelText="取消"
      confirmLoading={busy} onOk={() => form.submit()} onCancel={() => { if (!busy) setOpen(false); }}>
      <Form form={form} layout="vertical" clearOnDestroy disabled={busy} onFinish={submit}
        initialValues={{ customerId, dates: [dayjs(start), dayjs(end)] }}>
        <Form.Item name="customerId" label="客户" rules={[{ required: true, message: "请选择客户" }]}>
          <MasterSelect kind="customer" placeholder="输入客户名称或编码搜索" includeInactive
            search={search} showSearch={{ optionFilterProp: "label", onSearch: setSearch }} />
        </Form.Item>
        <Form.Item name="dates" label="出库日期" rules={[{ required: true, message: "请选择出库日期范围" }]}>
          <DatePicker.RangePicker {...yearLimits()} placeholder={["开始日期", "结束日期"]} style={{ width: "100%" }} />
        </Form.Item>
      </Form>
      <Typography.Paragraph type="secondary">
        按客户和出库日期导出全部有效出库单，不受列表分页和其他筛选影响。回款与还管统计至所选农历年度内的最新记录。
      </Typography.Paragraph>
      <ErrorState error={error} />
    </Modal>
  </>;
}
