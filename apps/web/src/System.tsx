import { ConfigurableTable } from "./ConfigurableTable";
import { useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
} from "antd";
import { can, Master, Page, send, useStore } from "./api";
import { systemSections, type SystemSection } from "./navigation";
import {
  ErrorState,
  PageHeading,
  RefreshButton,
  useMutation,
  useResource,
} from "./common";
interface Role {
  id: string;
  name: string;
  permissions: string[];
}
interface SystemUser {
  id: string;
  username: string;
  name: string;
  active: boolean;
  role_ids: string[];
  customer_ids: string[] | null;
  warehouse_ids: string[] | null;
  workshop_ids: string[] | null;
  last_login: string | null;
}
interface UserValues {
  username: string;
  name: string;
  password?: string;
  active: boolean;
  roleIds: string[];
  customerIds: string[];
  warehouseIds: string[];
  workshopIds: string[];
  allCustomers: boolean;
  allWarehouses: boolean;
  allWorkshops: boolean;
}
const scopeFields = [
  {
    kind: "customer",
    name: "customerIds",
    all: "allCustomers",
    label: "往来方",
  },
  {
    kind: "warehouse",
    name: "warehouseIds",
    all: "allWarehouses",
    label: "仓库",
  },
  { kind: "workshop", name: "workshopIds", all: "allWorkshops", label: "车间" },
] as const;
function ScopeSelect({
  kind,
  value,
  onChange,
}: {
  kind: string;
  value?: string[];
  onChange?: (v: string[]) => void;
}) {
  const result = useResource<Page<Master>>(
    `/dictionary?kind=${kind}&pageSize=500`,
  );
  const suppliers = useResource<Page<Master>>(
    kind === "customer" ? "/dictionary?kind=supplier&pageSize=500" : null,
  );
  return (
    <Select
      mode="multiple"
      value={value}
      onChange={onChange}
      optionFilterProp="label"
      placeholder="空选表示无此范围数据权限"
      options={[
        ...(result.data?.data ?? []),
        ...(suppliers.data?.data ?? []),
      ].map((m) => ({ value: m.id, label: m.name }))}
    />
  );
}
export function System({ section }: { section: SystemSection }) {
  const result = useResource<SystemUser[]>(
    section === "users" ? "/system/users" : null,
  );
  const roles = useResource<{ data: Role[]; availablePermissions: string[] }>(
    section !== "logs" ? "/system/roles" : null,
  );
  const [auditPage, setAuditPage] = useState(1);
  const logs = useResource<
    Page<{
      id: string;
      operator: string;
      action: string;
      entity_id: string;
      created_at: string;
    }>
  >(section === "logs" ? `/system/audit?page=${auditPage}&pageSize=15` : null);
  const [editing, setEditing] = useState<SystemUser | null | undefined>();
  const [form] = Form.useForm<UserValues>();
  const [roleForm] = Form.useForm<{ name: string; permissions: string[] }>();
  const [roleOpen, setRoleOpen] = useState(false);
  const { busy, run } = useMutation();
  const me = useStore((s) => s.user);
  return (
    <>
      <PageHeading
        title={
          systemSections.find(({ key }) => key === section)?.label ?? "系统管理"
        }
        description="会话有效期 8 小时；停用、重置密码或修改授权后立即撤销会话"
        actions={
          <>
            <RefreshButton
              onClick={() => {
                result.refresh();
                roles.refresh();
                logs.refresh();
              }}
            />
            {can("system:edit") && section === "roles" && (
              <Button
                onClick={() => {
                  roleForm.resetFields();
                  setRoleOpen(true);
                }}
              >
                新增角色
              </Button>
            )}
            {can("system:edit") && section === "users" && (
              <Button
                type="primary"
                onClick={() => {
                  form.resetFields();
                  setEditing(null);
                }}
              >
                新增用户
              </Button>
            )}
          </>
        }
      />
      <ErrorState error={result.error || roles.error || logs.error} />
      {section === "users" ? (
        <ConfigurableTable<SystemUser>
          listKey={"system:users"}
          rowKey="id"
          loading={result.loading}
          dataSource={result.data}
          columns={[
            {
              key: "username", title: "用户名", dataIndex: "username" },
            {
              key: "name", title: "姓名", dataIndex: "name" },
            {
              key: "roles",
              title: "角色",
              render: (_, r) =>
                r.role_ids.map((id) => (
                  <Tag key={id}>
                    {roles.data?.data.find((role) => role.id === id)?.name ??
                      id}
                  </Tag>
                )),
            },
            {
              key: "active",
              title: "状态",
              dataIndex: "active",
              render: (v: boolean) => (v ? "启用" : "停用"),
            },
            {
              key: "last_login",
              title: "最近登录",
              dataIndex: "last_login",
              render: (v: string | null) =>
                v
                  ? new Date(v).toLocaleString("zh-CN", {
                      timeZone: "Asia/Shanghai",
                    })
                  : "尚未登录",
            },
            {
              key: "actions",
              title: "操作",
              render: (_, r) =>
                can("system:edit") && (
                  <Button
                    disabled={me?.id === r.id}
                    onClick={() => {
                      form.setFieldsValue({
                        username: r.username,
                        name: r.name,
                        password: undefined,
                        active: r.active,
                        roleIds: r.role_ids,
                        customerIds: r.customer_ids ?? [],
                        warehouseIds: r.warehouse_ids ?? [],
                        workshopIds: r.workshop_ids ?? [],
                        allCustomers: r.customer_ids === null,
                        allWarehouses: r.warehouse_ids === null,
                        allWorkshops: r.workshop_ids === null,
                      });
                      setEditing(r);
                    }}
                  >
                    编辑 / 重置
                  </Button>
                ),
            },
          ]}
        />
      ) : section === "roles" ? (
        <ConfigurableTable<Role>
          listKey={"system:roles"}
          rowKey="id"
          dataSource={roles.data?.data}
          columns={[
            {
              key: "name", title: "角色", dataIndex: "name", width: 180 },
            {
              key: "permissions",
              title: "已授予权限",
              render: (_, r) => (
                <Space wrap>
                  {r.permissions.map((p) => (
                    <Tag key={p}>{p}</Tag>
                  ))}
                </Space>
              ),
            },
          ]}
        />
      ) : (
        <ConfigurableTable
          listKey={"system:logs"}
          rowKey="id"
          loading={logs.loading}
          dataSource={logs.data?.data}
          pagination={{
            current: auditPage,
            pageSize: 15,
            total: logs.data?.total,
            onChange: setAuditPage,
          }}
          columns={[
            {
              key: "created_at",
              title: "时间",
              dataIndex: "created_at",
              render: (v: string) =>
                new Date(v).toLocaleString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                }),
            },
            {
              key: "operator", title: "操作人", dataIndex: "operator" },
            {
              key: "action", title: "操作", dataIndex: "action" },
            {
              key: "entity_id", title: "关联 ID", dataIndex: "entity_id" },
          ]}
        />
      )}
      <Modal
        open={editing !== undefined}
        title={editing ? "编辑用户 / 重置密码" : "新增用户"}
        width={680}
        confirmLoading={busy}
        onCancel={() => setEditing(undefined)}
        onOk={() =>
          run(
            async () => {
              const v = await form.validateFields();
              await send(
                editing ? `/system/users/${editing.id}` : "/system/users",
                {
                  username: v.username,
                  name: v.name,
                  password: v.password || undefined,
                  active: v.active,
                  roleIds: v.roleIds,
                  customerIds: v.allCustomers ? null : (v.customerIds ?? []),
                  warehouseIds: v.allWarehouses ? null : (v.warehouseIds ?? []),
                  workshopIds: v.allWorkshops ? null : (v.workshopIds ?? []),
                },
                editing ? "PATCH" : "POST",
              );
            },
            () => {
              setEditing(undefined);
              result.refresh();
              logs.refresh();
            },
          )
        }
      >
        <Alert
          showIcon
          title="角色控制操作与价格权限，数据范围另行授权。空范围不授予相应档案数据。"
          style={{ marginBottom: 16 }}
        />
        <Form
          form={form}
          layout="vertical"
          initialValues={{
            active: true,
            allCustomers: false,
            allWarehouses: false,
            allWorkshops: false,
          }}
        >
          <Form.Item
            name="username"
            label="用户名"
            rules={[
              { required: true },
              {
                pattern: /^[a-zA-Z0-9_-]{3,40}$/,
                message: "3–40 位字母、数字、下划线或连字符",
              },
            ]}
          >
            <Input placeholder="请输入用户名" />
          </Form.Item>
          <Form.Item name="name" label="姓名" rules={[{ required: true }]}>
            <Input placeholder="请输入姓名" />
          </Form.Item>
          <Form.Item
            name="password"
            label={editing ? "新密码（留空保留）" : "初始密码"}
            rules={[
              { required: !editing },
              { min: 12, message: "至少 12 个字符" },
            ]}
          >
            <Input.Password autoComplete="new-password" placeholder={editing ? "请输入新密码" : "请输入初始密码"} />
          </Form.Item>
          <Form.Item name="roleIds" label="角色" rules={[{ required: true }]}>
            <Select
              mode="multiple"
              placeholder="请选择角色"
              options={roles.data?.data.map((r) => ({
                value: r.id,
                label: r.name,
              }))}
            />
          </Form.Item>
          {scopeFields.map((scope) => (
            <Space
              orientation="vertical"
              style={{ width: "100%" }}
              key={scope.kind}
            >
              <Form.Item
                name={scope.all}
                valuePropName="checked"
                style={{ marginBottom: 0 }}
              >
                <Checkbox>全部{scope.label}</Checkbox>
              </Form.Item>
              <Form.Item name={scope.name} label={`授权${scope.label}`}>
                <ScopeSelect kind={scope.kind} />
              </Form.Item>
            </Space>
          ))}
          <Form.Item name="active" label="启用" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        open={roleOpen}
        title="新增角色"
        width={800}
        onCancel={() => setRoleOpen(false)}
        confirmLoading={busy}
        onOk={() =>
          run(
            async () => {
              await send("/system/roles", await roleForm.validateFields());
            },
            () => {
              setRoleOpen(false);
              roles.refresh();
            },
          )
        }
      >
        <Form form={roleForm} layout="vertical">
          <Form.Item name="name" label="角色名称" rules={[{ required: true }]}>
            <Input placeholder="请输入角色名称" />
          </Form.Item>
          <Typography.Paragraph type="secondary">
            view 查看 · create 新增 · edit 编辑草稿 · post 保存 · reverse 冲销 ·
            price 价格 · export 导出。客户对账单需要仓库、财务和筒管的查看及导出权限，以及价格查看权限。
          </Typography.Paragraph>
          <Form.Item
            name="permissions"
            label="权限"
            rules={[{ required: true }]}
          >
            <Checkbox.Group
              options={roles.data?.availablePermissions.map((p) => ({
                label: p,
                value: p,
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
