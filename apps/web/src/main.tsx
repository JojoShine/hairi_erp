import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  App as AntApp,
  Alert,
  Button,
  ConfigProvider,
  Flex,
  Form,
  Input,
  Layout,
  Menu,
  Result,
  Select,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import zhCN from "antd/locale/zh_CN";
import {
  ApartmentOutlined,
  AppstoreOutlined,
  CarOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  FileTextOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  SafetyOutlined,
  ShopOutlined,
  RiseOutlined,
  TeamOutlined,
  WalletOutlined,
} from "@ant-design/icons";
import type { MenuProps } from "antd";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import "antd/dist/reset.css";
import "./style.css";
import { api, appHref, appPath, labels, send, User, useStore } from "./api";
import { useResource } from "./common";
import type { LunarYear } from "../../api/src/schema";
import {
  canViewFreightPayments,
  canViewShipmentReports,
  dictionaryKinds,
  pageFromPath,
  pageParent,
  pagePath,
  resolvePage,
  systemSections,
} from "./navigation";
import { Dashboard } from "./Dashboard";
import { Inventory, StockDocuments } from "./Stock";
import { Finance } from "./Finance";
import { LogisticsPayments, ShipmentReport } from "./ShipmentReport";
import { Tubes } from "./Tubes";
import { Office } from "./Office";
import { Dictionary } from "./Dictionary";
import { System } from "./System";
import { PageTabs } from "./PageTabs";
const hairiLogo = new URL("./assets/hairi-logo.png", import.meta.url).href;
dayjs.locale("zh-cn");
const { Sider, Header, Content } = Layout;
const sidebarPalette = {
  background: "#141e30",
  subBackground: "#0f1726",
  text: "#cbd5e1",
  secondaryText: "#94a3b8",
  hover: "#1e2d47",
  selected: "#2055b8",
  focus: "#93c5fd",
};
const fieldFocusTokens = {
  activeShadow: "0 0 0 2px rgba(32, 85, 184, 0.14)",
  hoverBorderColor: "#5b84d6",
};
function Login() {
  const years = useResource<{ current: number; years: LunarYear[] }>("/auth/years");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const setSession = useStore((s) => s.setSession);
  return (
    <div className="login-shell">
      <aside className="login-aside">
        <svg
          className="login-aside-art"
          viewBox="0 0 640 720"
          preserveAspectRatio="xMidYMid slice"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="loginFiberBlue" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.06" />
              <stop offset="52%" stopColor="#60a5fa" stopOpacity="0.4" />
              <stop offset="100%" stopColor="#93c5fd" stopOpacity="0.06" />
            </linearGradient>
            <linearGradient id="loginFiberRed" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#ef4444" stopOpacity="0" />
              <stop offset="50%" stopColor="#ef4444" stopOpacity="0.3" />
              <stop offset="100%" stopColor="#ef4444" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path
            d="M-40 580 C 140 470, 270 610, 450 430 C 540 340, 600 250, 680 205"
            fill="none"
            stroke="url(#loginFiberBlue)"
            strokeWidth="2.4"
          />
          <path
            d="M-40 612 C 165 505, 295 642, 480 468 C 565 385, 618 302, 680 264"
            fill="none"
            stroke="url(#loginFiberBlue)"
            strokeWidth="1.5"
          />
          <path
            d="M-40 644 C 190 540, 320 668, 508 506 C 588 435, 634 360, 680 326"
            fill="none"
            stroke="url(#loginFiberRed)"
            strokeWidth="2"
          />
          <circle cx="540" cy="110" r="190" fill="none" stroke="rgba(148,163,184,0.08)" strokeWidth="1" />
          <circle cx="540" cy="110" r="260" fill="none" stroke="rgba(148,163,184,0.045)" strokeWidth="1" />
        </svg>
        <div className="login-aside-brand">
          <span className="login-logo-box">
            <img src={hairiLogo} alt="" width={512} height={512} />
          </span>
          <Typography.Title level={1} className="login-aside-title">
            海日化纤
          </Typography.Title>
          <p className="login-aside-sub">企业资源管理 ERP</p>
        </div>
        <div className="login-aside-footer">
          <p className="login-aside-tagline">连接原料、生产、仓储与经营往来</p>
          <p className="login-aside-meta">单公司 · 人民币 · 北京时间</p>
        </div>
      </aside>
      <main className="login-main">
        <Space orientation="vertical" size={24} className="login-panel">
          <div className="login-heading">
            <Typography.Title level={2} className="login-brand-name">
              账号登录
            </Typography.Title>
            <Typography.Text type="secondary">
              进入海日化纤运营工作台
            </Typography.Text>
          </div>
          {error && <Alert type="error" title={error} showIcon />}
          {years.error && <Alert type="error" title={years.error} action={<Button onClick={years.refresh}>重试</Button>} />}
          {years.data ? <Form
            layout="vertical"
            initialValues={{ lunarYear: years.data.current }}
            onFinish={async (v: { username: string; password: string; lunarYear: number }) => {
              setBusy(true);
              setError("");
              try {
                const { token } = await send<{ token: string }>("/auth/login", v);
                const user = await api<User>("/auth/me", { headers: { Authorization: `Bearer ${token}` } });
                setSession(token, user);
              } catch (e) {
                setError(e instanceof Error ? e.message : "登录失败");
              } finally {
                setBusy(false);
              }
            }}
          >
            <Form.Item
              name="lunarYear"
              label="农历年度"
              rules={[{ required: true, message: "请选择农历年度" }]}
            >
              <Select
                size="large"
                showSearch={{ optionFilterProp: "value" }}
                placeholder="请选择农历年度"
                options={years.data.years.map(({ year, start, end }) => ({
                  value: year,
                  label: `${year} 年（${start} 至 ${end}）`,
                }))}
              />
            </Form.Item>
            <Form.Item
              name="username"
              label="用户名"
              rules={[{ required: true, message: "请输入用户名" }]}
            >
              <Input autoComplete="username" size="large" placeholder="请输入用户名" />
            </Form.Item>
            <Form.Item
              name="password"
              label="密码"
              rules={[{ required: true, message: "请输入密码" }]}
            >
              <Input.Password autoComplete="current-password" size="large" placeholder="请输入密码" />
            </Form.Item>
            <Button
              htmlType="submit"
              type="primary"
              block
              size="large"
              className="login-submit"
              loading={busy}
            >
              登录系统
            </Button>
          </Form> : years.loading && <Spin />}
        </Space>
      </main>
    </div>
  );
}
function Shell() {
  const { token, user, page, href, setPage, setSession } = useStore();
  const [collapsed, setCollapsed] = useState(false);
  const [openKeys, setOpenKeys] = useState<string[]>(["warehouse", "raw"]);
  const [error, setError] = useState("");
  const displayPage = user ? resolvePage(page, user.permissions) : null;
  const parent = displayPage ? pageParent(displayPage) : undefined;
  useEffect(() => {
    const onPopState = () =>
      useStore.setState({
        page: pageFromPath(appPath()),
        href: appHref(),
      });
    window.addEventListener("popstate", onPopState);
    window.addEventListener("hashchange", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("hashchange", onPopState);
    };
  }, []);
  useEffect(() => {
    if (displayPage && (displayPage !== page || appPath() !== pagePath(displayPage))) {
      const preserveQuery = page === displayPage || page === "dictionary" || page === "system";
      useStore.getState().navigate(`${pagePath(displayPage)}${preserveQuery ? window.location.search + window.location.hash : ""}`, true);
    }
  }, [displayPage, page, href]);
  useEffect(() => {
    setOpenKeys((keys) =>
      collapsed
        ? []
        : parent && !keys.includes(parent)
          ? [...keys, parent]
          : keys,
    );
  }, [collapsed, displayPage, parent]);
  useEffect(() => {
    if (token && !user)
      api<User>("/auth/me")
        .then((u) => setSession(token, u))
        .catch((e: unknown) =>
          setError(e instanceof Error ? e.message : "会话验证失败"),
        );
  }, [token, user, setSession]);
  if (!token) return <Login />;
  if (!user)
    return (
      <Flex align="center" justify="center" style={{ minHeight: "100vh" }}>
        {error ? (
          <Alert
            type="error"
            title={error}
            action={
              <Button onClick={() => setSession(null, null)}>重新登录</Button>
            }
          />
        ) : (
          <Spin description="正在验证会话" />
        )}
      </Flex>
    );
  const has = (m: string) => user.permissions.includes(`${m}:view`);
  const items: MenuProps["items"] = [
    has("dashboard")
      ? { key: "dashboard", icon: <DashboardOutlined />, label: "数据看板" }
      : null,
    has("raw")
      ? {
          key: "raw",
          icon: <DatabaseOutlined />,
          label: "原料管理",
          children: [
            { key: "raw-in", label: "原料入库" },
            { key: "raw-out", label: "车间领料与退回" },
            { key: "raw-stock", label: "原料库存与追溯" },
          ],
        }
      : null,
    has("warehouse")
      ? {
          key: "warehouse",
          icon: <ShopOutlined />,
          label: "仓储管理",
          children: [
            { key: "inbound", label: "入库登记" },
            { key: "outbound", label: "出库登记" },
            { key: "stock", label: "库存查看" },
          ],
        }
      : null,
    has("finance")
      ? { key: "finance", icon: <WalletOutlined />, label: "财务管理" }
      : null,
    ...(canViewShipmentReports(user.permissions) ? [
      {
        key: "logistics-menu",
        icon: <CarOutlined />,
        label: "物流管理",
        children: [
          { key: "logistics", label: "物流明细" },
          ...(canViewFreightPayments(user.permissions)
            ? [{ key: "logistics-payments", label: "付款管理" }]
            : []),
        ],
      },
      { key: "sales", icon: <RiseOutlined />, label: "销售管理" },
    ] : []),
    has("tubes")
      ? { key: "tubes", icon: <AppstoreOutlined />, label: "筒管管理" }
      : null,
    has("office")
      ? { key: "office", icon: <FileTextOutlined />, label: "办公物料" }
      : null,
    has("dictionary")
      ? {
          key: "dictionary",
          icon: <ApartmentOutlined />,
          label: "字典管理",
          children: dictionaryKinds.map((kind) => ({
            key: `dictionary/${kind}`,
            label: labels[kind],
          })),
        }
      : null,
    has("system")
      ? {
          key: "system",
          icon: <SafetyOutlined />,
          label: "系统管理",
          children: systemSections.map(({ key, label }) => ({
            key: `system/${key}`,
            label,
          })),
        }
      : null,
  ].filter((x) => x !== null);
  const dictionaryKind = dictionaryKinds.find(
    (kind) => displayPage === `dictionary/${kind}`,
  );
  const systemSection = systemSections.find(
    ({ key }) => displayPage === `system/${key}`,
  )?.key;
  const menuToggleLabel = collapsed ? "展开菜单" : "收起菜单";
  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Sider
        theme="dark"
        width={228}
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        trigger={null}
        breakpoint="lg"
        className="app-sider"
        style={{ color: sidebarPalette.text }}
      >
        <div className="brand">
          <span className="brand-mark">
            <img
              src={hairiLogo}
              alt={collapsed ? "海日化纤" : ""}
              width={512}
              height={512}
            />
          </span>
          {!collapsed && (
            <span className="brand-name" style={{ color: sidebarPalette.text }}>
              海日化纤
            </span>
          )}
        </div>
        {!collapsed && (
          <Typography.Text
            className="brand-sub"
            style={{ color: sidebarPalette.secondaryText }}
          >
            企业资源管理
          </Typography.Text>
        )}
        <nav id="workspace-navigation" className="app-sider-nav" aria-label="主菜单">
          <Menu
            theme="dark"
            mode="inline"
            triggerSubMenuAction="click"
            selectedKeys={displayPage ? [displayPage] : []}
            openKeys={openKeys}
            onOpenChange={setOpenKeys}
            items={items}
            onClick={({ key }) => setPage(key)}
          />
        </nav>
        <div className="app-sider-footer">
          <Tooltip title={collapsed ? menuToggleLabel : undefined} placement="right">
            <Button type="text" className="app-sider-toggle" aria-label={menuToggleLabel}
              aria-expanded={!collapsed} aria-controls="workspace-navigation"
              icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={() => setCollapsed((value) => !value)}>
              {!collapsed && menuToggleLabel}
            </Button>
          </Tooltip>
        </div>
      </Sider>
      <Layout className="app-workspace">
        <Header className="app-header">
          <Space>
            <Typography.Text strong>运营工作台</Typography.Text>
            {user.lunarYear && (
              <Tooltip title={`${user.lunarYear.start} 至 ${user.lunarYear.end}`}>
                <Tag color="blue">农历 {user.lunarYear.year} 年</Tag>
              </Tooltip>
            )}
          </Space>
          <Space size={16}>
            <Typography.Text type="secondary">{user.name}</Typography.Text>
            <Button
              icon={<LogoutOutlined />}
              onClick={async () => {
                try {
                  await send("/auth/logout");
                } finally {
                  setSession(null, null);
                }
              }}
            >
              退出
            </Button>
          </Space>
        </Header>
        {displayPage && <PageTabs key={user.id} page={displayPage} user={user} />}
        <Content key={user.id} className="app-content">
          {!displayPage ? (
            <Result
              status="403"
              title="暂无可访问的模块"
              subTitle="请联系管理员分配查看权限"
            />
          ) : displayPage === "dashboard" ? (
            <Dashboard />
          ) : displayPage === "finance" ? (
            <Finance />
          ) : displayPage === "logistics-payments" ? (
            <LogisticsPayments />
          ) : displayPage === "logistics" || displayPage === "sales" ? (
            <ShipmentReport key={displayPage} kind={displayPage === "logistics" ? "logistics" : "salesperson"} />
          ) : displayPage === "tubes" ? (
            <Tubes />
          ) : dictionaryKind ? (
            <Dictionary key={dictionaryKind} kind={dictionaryKind} />
          ) : systemSection ? (
            <System key={systemSection} section={systemSection} />
          ) : displayPage === "stock" ? (
            <Inventory key="product" category="product" />
          ) : displayPage === "raw-stock" ? (
            <Inventory key="raw" category="raw" />
          ) : displayPage === "office" ? (
            <Office />
          ) : (
            <StockDocuments key={displayPage} page={displayPage} />
          )}
        </Content>
      </Layout>
    </Layout>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ConfigProvider
      locale={zhCN}
      modal={{
        classNames: {
          root: "business-modal",
          wrapper: "business-modal-wrapper",
          container: "business-modal-container",
          header: "business-modal-header",
          body: "business-modal-body",
          footer: "business-modal-footer",
        },
      }}
      inputSearch={{
        styles: ({ props }) => ({
          root: {
            height: `var(--ant-control-height${props.size === "small" ? "-sm" : props.size === "large" ? "-lg" : ""})`,
          },
          button: {
            root: { height: "100%" },
          },
        }),
      }}
      theme={{
        token: {
          controlHeight: 38,
          controlHeightSM: 24,
          controlHeightLG: 40,
          colorPrimary: "#2055b8",
          colorInfo: "#2055b8",
          colorTextBase: "#1e293b",
          colorBgLayout: "#f1f5f9",
          colorBorder: "#cbd5e1",
          colorBorderSecondary: "#e2e8f0",
          borderRadius: 6,
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
        },
        components: {
          Alert: { colorInfoBg: "#f0f5ff", colorInfoBorder: "#bfd4fa" },
          Button: { controlHeight: 32, colorPrimaryBorder: "#5b84d6" },
          Card: { headerBg: "#fafbfd", actionsBg: "#fafbfd" },
          Descriptions: {
            labelBg: "#f3f6fa",
            labelColor: "#334155",
            colorSplit: "#dce3ec",
          },
          Input: fieldFocusTokens,
          InputNumber: fieldFocusTokens,
          DatePicker: fieldFocusTokens,
          Pagination: { controlHeight: 32, itemSize: 32 },
          Menu: {
            itemSelectedBg: "#eaf1fb",
            itemSelectedColor: "#2055b8",
            darkItemBg: sidebarPalette.background,
            darkSubMenuItemBg: sidebarPalette.subBackground,
            darkPopupBg: sidebarPalette.background,
            darkItemColor: sidebarPalette.text,
            darkItemHoverBg: sidebarPalette.hover,
            darkItemHoverColor: "#ffffff",
            darkItemSelectedBg: sidebarPalette.selected,
            darkItemSelectedColor: "#ffffff",
            colorPrimaryBorder: sidebarPalette.focus,
            boxShadowSecondary: "none",
          },
          Select: {
            optionSelectedBg: "#eaf1fb",
            optionActiveBg: "#f4f7fc",
            controlItemBgActiveHover: "#dce7fa",
            hoverBorderColor: "#5b84d6",
            activeOutlineColor: "rgba(32, 85, 184, 0.14)",
          },
          Statistic: {
            titleFontSize: 13,
            colorTextDescription: "#475569",
            colorTextHeading: "#0f172a",
          },
          Table: {
            headerBg: "#eef2f7",
            headerColor: "#1e293b",
            headerSplitColor: "#cbd5e1",
            borderColor: "#dce3ec",
            rowHoverBg: "#eaf1fb",
            stickyScrollBarBg: "#2055b8",
            rowSelectedBg: "#e0ecfc",
            rowSelectedHoverBg: "#d2e3fa",
            footerBg: "#f4f7fb",
            selectionColumnWidth: 32,
          },
          Tabs: {
            cardBg: "#f8fafc",
            itemColor: "#475569",
            itemHoverColor: "#2055b8",
            itemSelectedColor: "#2055b8",
          },
          Layout: {
            headerBg: "#ffffff",
            siderBg: sidebarPalette.background,
          },
        },
      }}
    >
      <AntApp>
        <Shell />
      </AntApp>
    </ConfigProvider>
  </React.StrictMode>,
);
