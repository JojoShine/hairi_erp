import { ConfigurableTable } from "./ConfigurableTable";
import { useState } from "react";
import {
  Button,
  DatePicker,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Switch,
  Tag,
} from "antd";
import dayjs from "dayjs";
import { can, labels, Master, Page, query, send } from "./api";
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

export function Dictionary({ kind }: { kind: keyof typeof dictionaryFields }) {
  const { name: nameLabel, details } = dictionaryFields[kind];
  const createTitle = `新增${kind === "logistics" ? "物流公司" : labels[kind]}`;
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
  const result = useResource<Page<Master>>(
    `/dictionary?${query({ kind, page, pageSize: 15, q: search })}`,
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
      <ConfigurableTable<Master>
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
