import type { Master } from "./api";

export const dictionaryKinds = [
  "customer",
  "supplier",
  "receiver",
  "logistics",
  "workshop",
  "salesperson",
  "warehouse",
  "raw",
  "product",
  "tube",
  "method",
] as const satisfies readonly Master["kind"][];

export const dictionaryLabels = {
  customer: "客户",
  supplier: "供应单位",
  receiver: "收货单位",
  logistics: "物流",
  workshop: "车间",
  salesperson: "销售员",
  warehouse: "仓库",
  raw: "原料",
  product: "货品",
  tube: "筒管规格",
  method: "结算方式",
} satisfies Record<(typeof dictionaryKinds)[number], string>;

export const systemSections = [
  { key: "users", label: "用户管理" },
  { key: "roles", label: "角色管理" },
  { key: "logs", label: "操作日志" },
] as const;
export type SystemSection = (typeof systemSections)[number]["key"];

const pageModules: Record<string, string> = {
  dashboard: "dashboard",
  "raw-in": "raw",
  "raw-out": "raw",
  "raw-stock": "raw",
  inbound: "warehouse",
  outbound: "warehouse",
  stock: "warehouse",
  finance: "finance",
  tubes: "tubes",
  office: "office",
};

export function pageFromPath(pathname: string) {
  return pathname.replace(/^\/+|\/+$/g, "") || "dashboard";
}

export function pagePath(page: string) {
  return page === "dashboard" ? "/" : `/${page}`;
}

export function pageParent(page: string) {
  if (page.startsWith("dictionary/")) return "dictionary";
  if (page.startsWith("system/")) return "system";
  if (page === "logistics" || page === "logistics-payments") return "logistics-menu";
  const module = pageModules[page];
  return ["raw", "warehouse"].includes(module ?? "")
    ? module
    : undefined;
}

export function canViewShipmentReports(permissions: readonly string[]) {
  return permissions.includes("warehouse:view") &&
    (permissions.includes("dictionary:view") || permissions.includes("finance:view"));
}

export function canViewFreightPayments(permissions: readonly string[]) {
  return permissions.includes("warehouse:view") &&
    permissions.includes("finance:view") &&
    permissions.includes("price:view");
}

export function resolvePage(page: string, permissions: readonly string[]) {
  if ((page === "logistics" || page === "sales") && canViewShipmentReports(permissions)) return page;
  if (page === "logistics-payments" && canViewFreightPayments(permissions)) return page;
  const normalized =
    page === "dictionary"
      ? "dictionary/customer"
      : page === "system"
        ? "system/users"
        : page === "office-docs" || page === "office-stock"
          ? "office"
          : page;
  const module = dictionaryKinds.some(
    (kind) => normalized === `dictionary/${kind}`,
  )
    ? "dictionary"
    : systemSections.some(({ key }) => normalized === `system/${key}`)
      ? "system"
      : pageModules[normalized];
  if (module && permissions.includes(`${module}:view`)) return normalized;
  return (
    [
      "stock",
      "raw-stock",
      "finance",
      "tubes",
      "office",
      "dictionary/customer",
      "system/users",
      "dashboard",
    ].find((candidate) => {
      const required = candidate.startsWith("dictionary/")
        ? "dictionary"
        : candidate.startsWith("system/")
          ? "system"
          : pageModules[candidate];
      return permissions.includes(`${required}:view`);
    }) ?? null
  );
}
