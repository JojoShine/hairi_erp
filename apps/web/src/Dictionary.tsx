import { ConfigurableTable } from "./ConfigurableTable";
import { useState } from "react";
import {
  Button,
  DatePicker,
  Drawer,
  Flex,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Switch,
  Tag,
  Typography,
} from "antd";
import dayjs from "dayjs";
import type { DictionaryShipment, ShipmentSummary } from "../../api/src/dictionaryShipments";
import { can, freightLabel, labels, Master, num, Page, query, send, yuan } from "./api";
import { PrecisionInputNumber } from "./PrecisionInputNumber";
import {
  ErrorState,
  MasterSelect,
  PageHeading,
  RefreshButton,
  useMutation,
  useResource,
  businessToday,
  yearLimits,
} from "./common";

const dictionaryFields = {
  customer: {
    name: "客户名称",
    details: [["contact", "联系人"], ["phone", "联系电话"], ["address", "客户地址"]],
  },
  logistics: {
    name: "物流公司名称",
    details: [["contact", "联系人"], ["phone", "联系电话"], ["address", "物流公司地址"]],
  },
  workshop: {
    name: "车间名称",
    details: [["manager", "车间负责人"], ["phone", "负责人电话"]],
  },
  salesperson: {
    name: "销售员姓名",
    details: [["phone", "联系方式"]],
  },
  warehouse: {
    name: "仓库名称",
    details: [["address", "仓库地址"], ["manager", "仓库负责人"], ["phone", "联系电话"]],
  },
} as const;

type DictionaryRow = Master & { shipments?: ShipmentSummary };

function ShipmentDetails({ owner, logistics, onClose }: { owner: Master; logistics: boolean; onClose: () => void }) {
  const [page, setPage] = useState(1);
  const priced = can("price:view");
  const result = useResource<Page<DictionaryShipment> & { summary?: ShipmentSummary }>(
    `/dictionary/${owner.id}/shipments?${query({ kind: owner.kind, page, pageSize: 15 })}`,
  );
  const summary = result.data?.summary;
  return <Drawer open size={1050} title={`${owner.name} · ${logistics ? "物流明细" : "销售明细"}`} onClose={onClose}>
    <Flex vertical gap="middle">
      <ErrorState error={result.error} />
      {summary && <Space wrap size="large">
        <span>本年度出库 {summary.count} 笔</span>
        {priced && logistics && <>
          <span>现结 {yuan(summary.prepaid ?? 0)}</span>
          <span>到付 {yuan(summary.collect ?? 0)}</span>
          {!!summary.missing && <Typography.Text type="secondary">{summary.missing} 笔未登记运费</Typography.Text>}
        </>}
        {priced && <Typography.Text strong>{logistics ? "物流费用合计" : "销售净额合计"} {summary.amount == null ? "未登记" : yuan(summary.amount)}</Typography.Text>}
      </Space>}
      <ConfigurableTable<DictionaryShipment> listKey={`dictionary:${owner.kind}:shipments`} rowKey="id"
        loading={result.loading} dataSource={result.data?.data} scroll={{ x: 900 }}
        pagination={{ current: page, pageSize: 15, total: result.data?.total, onChange: setPage, showSizeChanger: false }}
        columns={[
          { key: "customer", title: "采购客户", dataIndex: "customer", width: 135 },
          { key: "items", title: "发货货品 / 批次", dataIndex: "items" },
          { key: "weight", title: "净重 kg", dataIndex: "weight", align: "right", width: 105, render: num },
          { key: "waybill", title: "运单 / 车牌", hidden: !logistics, width: 160,
            render: (_, r) => [r.waybill, r.vehicle].filter(Boolean).join(" / ") || "—" },
          { key: "freightMethod", title: "运输方式", hidden: !logistics, width: 100, dataIndex: "freightMethod", render: freightLabel },
          { key: "returned", title: "退货冲减", hidden: logistics || !priced, width: 120, align: "right", dataIndex: "returned", render: yuan },
          { key: "amount", title: logistics ? "物流费用" : "销售净额", hidden: !priced, width: 135, align: "right",
            render: (_, r) => r.amount == null ? "未登记" : yuan(r.amount) },
          { key: "business_date", title: "出库日期", dataIndex: "business_date", width: 125 },
        ]} />
    </Flex>
  </Drawer>;
}

export function Dictionary({ kind }: { kind: keyof typeof dictionaryFields }) {
  const { name: nameLabel, details } = dictionaryFields[kind];
  const createTitle = `新增${kind === "logistics" ? "物流公司" : labels[kind]}`;
  const withShipments = (kind === "logistics" || kind === "salesperson") && can("warehouse:view") && can("dictionary:view");
  const [owner, setOwner] = useState<Master>();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Master | null | undefined>();
  const [form] = Form.useForm<Master>();
  const [planForm] = Form.useForm<{
    businessDate: dayjs.Dayjs;
    workshopId: string;
    itemId: string;
    weight: number;
  }>();
  const [plan, setPlan] = useState(false);
  const result = useResource<Page<DictionaryRow>>(
    `/dictionary?${query({ kind, page, pageSize: 15, q: search, withShipments: withShipments ? 1 : undefined })}`,
  );
  const { busy, run } = useMutation();
  return (
    <>
      <PageHeading
        title={`${labels[kind]}档案`}
        description="未引用档案可删除；已引用档案请停用，历史单据保留过账快照"
        actions={
          <>
            <RefreshButton onClick={result.refresh} />
            {kind === "workshop" && can("dictionary:edit") && (
              <Button
                onClick={() => {
                  planForm.resetFields();
                  setPlan(true);
                }}
              >
                维护日计划
              </Button>
            )}
            {can("dictionary:create") && (
              <Button
                type="primary"
                onClick={() => {
                  form.resetFields();
                  setEditing(null);
                }}
              >
                {createTitle}
              </Button>
            )}
          </>
        }
      />
      <Space style={{ marginBottom: 20 }} wrap>
        <Input.Search
          placeholder={`搜索${nameLabel}`}
          onSearch={(v) => {
            setSearch(v);
            setPage(1);
          }}
          allowClear
        />
      </Space>
      <ErrorState error={result.error} />
      <ConfigurableTable<DictionaryRow>
        scroll={withShipments ? { x: kind === "logistics" ? 1100 : 850 } : undefined}
        listKey={`dictionary:${kind}`}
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
          { key: "name", title: nameLabel, dataIndex: "name" },
          ...details.map(([key, title]) => ({
            key,
            title,
            render: (_: unknown, record: Master) => record.data[key] || "—",
          })),
          {
            key: "shipments", title: kind === "logistics" ? "物流明细" : "销售明细", hidden: !withShipments, width: 120,
            render: (_, r) => r.shipments
              ? <Button type="link" size="small" onClick={() => setOwner(r)}>{r.shipments.count} 笔 · 查看</Button>
              : "0 笔",
          },
          {
            key: "shipmentAmount", title: kind === "logistics" ? "物流费用合计" : "销售净额合计",
            hidden: !withShipments || !can("price:view"), width: 165, align: "right",
            render: (_, r) => r.shipments?.amount === null ? "未登记" : yuan(r.shipments?.amount ?? 0),
          },
          {
            key: "active",
            title: "状态",
            dataIndex: "active",
            render: (v: boolean) => (
              <Tag color={v ? "green" : "default"}>{v ? "启用" : "停用"}</Tag>
            ),
          },
          {
            key: "actions",
            title: "操作",
            render: (_, r) =>
              can("dictionary:edit") && (
                <Space>
                  <Button
                    onClick={() => {
                      form.resetFields();
                      form.setFieldsValue(r);
                      setEditing(r);
                    }}
                  >
                    编辑
                  </Button>
                  <Popconfirm
                    title={`删除${labels[kind]}「${r.name}」？`}
                    description="仅删除未被引用的档案；已引用的档案请编辑并停用。"
                    okText="删除"
                    okButtonProps={{ danger: true }}
                    onConfirm={() =>
                      run(async () => {
                        await send(`/dictionary/${r.id}`, {}, "DELETE");
                        if (result.data?.data.length === 1 && page > 1)
                          setPage(page - 1);
                        else result.refresh();
                      })
                    }
                  >
                    <Button danger loading={busy}>
                      删除
                    </Button>
                  </Popconfirm>
                </Space>
              ),
          },
        ]}
      />
      {owner && withShipments && <ShipmentDetails owner={owner} logistics={kind === "logistics"} onClose={() => setOwner(undefined)} />}
      <Modal
        open={editing !== undefined}
        title={editing ? `编辑${labels[kind]}` : createTitle}
        onCancel={() => setEditing(undefined)}
        confirmLoading={busy}
        onOk={() =>
          run(
            async () => {
              const v = await form.validateFields();
              await send(
                editing ? `/dictionary/${editing.id}` : "/dictionary",
                {
                  kind,
                  name: v.name,
                  active: v.active,
                  data: { ...editing?.data, ...v.data },
                },
                editing ? "PATCH" : "POST",
              );
            },
            () => {
              setEditing(undefined);
              result.refresh();
            },
          )
        }
      >
        <Form form={form} layout="vertical" initialValues={{ active: true }}>
          <Form.Item name="name" label={nameLabel} rules={[{ required: true }]}>
            <Input maxLength={100} placeholder={`请输入${nameLabel}`} />
          </Form.Item>
          {details.map(([key, label]) => (
            <Form.Item key={key} name={["data", key]} label={label}>
              <Input placeholder={`请输入${label}`} />
            </Form.Item>
          ))}
          <Form.Item name={["data", "notes"]} label="备注">
            <Input.TextArea rows={2} placeholder="请输入备注" />
          </Form.Item>
          <Form.Item name="active" label="启用" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        open={plan}
        title="车间每日生产计划"
        onCancel={() => setPlan(false)}
        confirmLoading={busy}
        onOk={() =>
          run(
            async () => {
              const p = await planForm.validateFields();
              await send("/dictionary/plans", {
                ...p,
                businessDate: p.businessDate.format("YYYY-MM-DD"),
              });
            },
            () => setPlan(false),
          )
        }
      >
        <Form
          form={planForm}
          layout="vertical"
          initialValues={{ businessDate: businessToday() }}
        >
          <Form.Item
            name="businessDate"
            label="计划日期"
            rules={[{ required: true }]}
          >
            <DatePicker {...yearLimits()} placeholder="请选择计划日期" />
          </Form.Item>
          <Form.Item
            name="workshopId"
            label="车间"
            rules={[{ required: true }]}
          >
            <MasterSelect kind="workshop" />
          </Form.Item>
          <Form.Item name="itemId" label="货品" rules={[{ required: true }]}>
            <MasterSelect kind="product" />
          </Form.Item>
          <Form.Item
            name="weight"
            label="计划净重 kg"
            rules={[{ required: true }]}
          >
            <PrecisionInputNumber min={0.001} precision={3} placeholder="请输入计划净重" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
