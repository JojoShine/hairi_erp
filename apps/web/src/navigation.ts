import type { Master } from "./api";

export const dictionaryKinds = [
  "customer",
  "logistics",
  "workshop",
  "salesperson",
  "warehouse",
] as const satisfies readonly Master["kind"][];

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
  const module = pageModules[page];
  return ["raw", "warehouse"].includes(module ?? "")
    ? module
    : undefined;
}

export function canViewShipmentReports(permissions: readonly string[]) {
  return permissions.includes("warehouse:view") &&
    (permissions.includes("dictionary:view") || permissions.includes("finance:view"));
}

export function resolvePage(page: string, permissions: readonly string[]) {
  if ((page === "logistics" || page === "sales") && canViewShipmentReports(permissions)) return page;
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
