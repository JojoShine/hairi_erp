import { ConfigurableTable } from "./ConfigurableTable";
import { useState, type ReactNode } from "react";
import { PlusOutlined } from "@ant-design/icons";
import {
  Button,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Switch,
  Tag,
} from "antd";
import { can, labels, Master, Page, query, send } from "./api";
import {
  ErrorState,
  type MasterOption,
  PageHeading,
  RefreshButton,
  useMutation,
  useResource,
} from "./common";

const dictionaryFields = {
  customer: {
    name: "客户名称",
    details: [["contact", "联系人"], ["phone", "联系电话"], ["address", "客户地址"]],
  },
  supplier: {
    name: "供应单位名称",
    details: [["contact", "联系人"], ["phone", "联系电话"], ["address", "供应单位地址"]],
  },
  receiver: {
    name: "收货单位名称",
    details: [["contact", "联系人"], ["phone", "联系电话"], ["address", "收货地址"]],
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
  raw: {
    name: "原料名称",
    details: [["spec", "规格型号"], ["variety", "品种"], ["grade", "等级"]],
  },
  product: {
    name: "货品名称",
    details: [["spec", "规格型号"], ["variety", "品种"], ["grade", "等级"]],
  },
  tube: {
    name: "筒管名称",
    details: [["spec", "规格型号"]],
  },
  method: {
    name: "结算方式名称",
    details: [],
  },
} as const;

type DictionaryKind = keyof typeof dictionaryFields;

function DictionaryFields({ kind, editing }: { kind: DictionaryKind; editing?: Master | null }) {
  const { name: nameLabel, details } = dictionaryFields[kind];
  return <>
    <Form.Item name="name" label={nameLabel} rules={[{ required: true, whitespace: true }]}>
      <Input maxLength={kind === "product" ? 300 : 100} placeholder={`请输入${nameLabel}`} />
    </Form.Item>
    {details.map(([key, label]) => (
      <Form.Item key={key} name={["data", key]} label={label}
        rules={key === "spec" && (!editing || editing.data.spec) ? [{ required: true, whitespace: true }] : undefined}>
        <Input maxLength={300} placeholder={`请输入${label}`} />
      </Form.Item>
    ))}
    <Form.Item name={["data", "notes"]} label="备注">
      <Input.TextArea rows={2} placeholder="请输入备注" />
    </Form.Item>
  </>;
}

type QuickKind = "raw" | "tube";
type QuickTarget = { kind: QuickKind; select: (item: MasterOption) => void };

export function useQuickCreate() {
  const [target, setTarget] = useState<QuickTarget>();
  const [created, setCreated] = useState<MasterOption[]>([]);
  const [form] = Form.useForm<Master>();
  const { busy, run, error, clearError } = useMutation("已新增并选用", false);

  const popup = (kind: QuickKind, select: QuickTarget["select"]) => can("dictionary:create")
    ? (menu: ReactNode) => <>
        {menu}
        <Button block type="link" icon={<PlusOutlined />}
          onMouseDown={event => event.preventDefault()}
          onClick={() => { clearError(); setTarget({ kind, select }); }}>
          新增{labels[kind]}
        </Button>
      </>
    : undefined;

  const dialog = target && <Modal open title={`新增${labels[target.kind]}`} okText="保存并选用"
    confirmLoading={busy} onCancel={() => { if (!busy) setTarget(undefined); }} onOk={() => form.submit()}>
    <Form form={form} layout="vertical" clearOnDestroy disabled={busy} onFinish={values => run(async () => {
      const data = { spec: values.data.spec?.trim(), variety: values.data.variety?.trim(),
        grade: values.data.grade?.trim(), notes: values.data.notes?.trim() };
      const input = { kind: target.kind, name: values.name.trim(), active: true, data };
      const { id } = await send<{ id: string }>("/dictionary", input);
      const item = { id, ...input };
      setCreated(previous => [...previous, item]);
      target.select(item);
    }, () => setTarget(undefined))}>
      <DictionaryFields kind={target.kind} />
      <ErrorState error={error} />
    </Form>
  </Modal>;
  return { popup, dialog, created };
}

export function Dictionary({ kind }: { kind: DictionaryKind }) {
  const { name: nameLabel, details } = dictionaryFields[kind];
  const hasSpec = details.some(([key]) => key === "spec");
  const createTitle = `新增${kind === "logistics" ? "物流公司" : labels[kind]}`;
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Master | null | undefined>();
  const [form] = Form.useForm<Master>();
  const result = useResource<Page<Master>>(
    `/dictionary?${query({ kind, page, pageSize: 15, q: search })}`,
  );
  const { busy, run } = useMutation();
  return (
    <>
      <PageHeading
        title={`${labels[kind]}档案`}
        description="未引用档案可删除，已引用档案请编辑并停用"
        actions={
          <>
            <RefreshButton onClick={result.refresh} />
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
          placeholder={`搜索${nameLabel}${hasSpec ? "或规格型号" : ""}`}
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
          <DictionaryFields kind={kind} editing={editing} />
          <Form.Item name="active" label="启用" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
