/// <reference types="vite/client" />
import { create } from "zustand";
import dayjs from "dayjs";
import { pageFromPath, pagePath, resolvePage } from "./navigation";
import { restoreTabs } from "./workspaceTabs";
import { preferenceKey, readPreference } from "./preferences";
import type {
  User,
  Master,
  Document,
  DocumentInput,
  Lot,
} from "../../api/src/schema";
export type { User, Master, Document, DocumentInput, Lot };
interface Session {
  token: string | null;
  user: User | null;
  page: string;
  href: string;
  start: string;
  end: string;
  setSession: (token: string | null, user: User | null) => void;
  setPage: (page: string) => void;
  navigate: (href: string, replace?: boolean) => void;
  setDates: (start: string, end: string) => void;
}
let lastAccountId: string | null = null;
// Keep tab URLs app-relative. Only browser history and HTTP requests need the deployment prefix.
const prefix = (import.meta.env?.BASE_URL ?? "/").replace(/\/$/, "");
export function appPath() {
  const { pathname } = window.location;
  return pathname.startsWith(prefix + "/") ? pathname.slice(prefix.length) : pathname;
}
export function appHref() {
  return appPath() + window.location.search + window.location.hash;
}
export const useStore = create<Session>((set, get) => ({
  token: sessionStorage.getItem("hairi_token"),
  user: null,
  page: pageFromPath(appPath()),
  href: appHref(),
  start: dayjs().startOf("month").format("YYYY-MM-DD"),
  end: dayjs().format("YYYY-MM-DD"),
  setSession: (token, user) => {
    if (token) sessionStorage.setItem("hairi_token", token);
    else sessionStorage.removeItem("hairi_token");
    if (user) {
      if (lastAccountId && lastAccountId !== user.id)
        get().navigate(pagePath(resolvePage("dashboard", user.permissions) ?? "dashboard"), true);
      lastAccountId = user.id;
    }
    const year = user?.lunarYear;
    set({ token, user, ...(year ? { start: year.start, end: year.end } : {}) });
  },
  setPage: (page) => {
    const path = pagePath(page);
    if (appPath() !== path) {
      const user = get().user;
      const opened = user ? restoreTabs(readPreference(preferenceKey(user.id, "tabs", "workspace")), user.permissions) : [];
      get().navigate(opened.find((tab) => tab.page === page)?.href ?? path);
    }
  },
  navigate: (href, replace = false) => {
    const current = appHref();
    if (!href.startsWith("/") || href.startsWith("//") || /[\\\u0000-\u0020]/.test(href)) return;
    if (current !== href) window.history[replace ? "replaceState" : "pushState"](null, "", prefix + href);
    set({ page: pageFromPath(appPath()), href });
  },
  setDates: (start, end) => {
    const year = get().user?.lunarYear;
    if (start > end || (year && (start < year.start || end > year.end))) return;
    set({ start, end });
  },
}));
async function request(path: string, options: RequestInit = {}) {
  const token = useStore.getState().token;
  return fetch(`${prefix}/api${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
}
async function parseResponse<T>(res: Response): Promise<T> {
  const raw = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error("服务暂不可用，请确认 API 已启动后重试");
  }
  if (!res.ok) {
    if (res.status === 401) useStore.getState().setSession(null, null);
    throw new Error(
      typeof body === "object" && body !== null && "message" in body
        ? String(body.message)
        : `请求失败 ${res.status}`,
    );
  }
  return body as T;
}
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  return parseResponse<T>(await request(path, options));
}
export async function downloadExcel(path: string, name: string) {
  const res = await request(path);
  if (!res.ok) return parseResponse<never>(res);
  if (!res.headers.get("content-type")?.includes("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
    throw new Error(`${name}下载失败，请稍后重试`);
  const filename = res.headers.get("content-disposition")?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const link = document.createElement("a");
  link.download = filename ? decodeURIComponent(filename) : `${name}.xlsx`;
  link.href = URL.createObjectURL(await res.blob());
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
export const send = <T>(path: string, body: unknown = {}, method = "POST") =>
  api<T>(path, { method, body: JSON.stringify(body) });
export function query(values: Record<string, string | number | undefined>) {
  return new URLSearchParams(
    Object.entries(values)
      .filter(
        (e): e is [string, string | number] =>
          e[1] !== undefined && e[1] !== "",
      )
      .map(([k, v]) => [k, String(v)]),
  ).toString();
}
export interface Page<T> {
  data: T[];
  total: number;
}
export const labels: Record<string, string> = {
  raw_in: "原料入库",
  raw_out: "车间领料",
  raw_return: "领料退回",
  production: "生产入库",
  opening: "期初入库",
  return_in: "退货入库",
  shipment: "销售发货",
  shipment_return: "客户退货",
  office_in: "办公物料入库",
  office_out: "办公物料领用",
  office_return: "办公物料退回",
  reversal: "冲销单",
  customer: "客户",
  supplier: "供应单位",
  logistics: "物流",
  workshop: "车间",
  salesperson: "销售员",
  raw: "原料",
  product: "货品",
  warehouse: "仓库",
  tube: "筒管规格",
  office: "办公物料",
  method: "结算方式",
  receiver: "收货单位",
};
export const can = (permission: string) =>
  useStore.getState().user?.permissions.includes(permission) ?? false;
export const num = (value: string | number | undefined) =>
  value === undefined
    ? "—"
    : Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 3 });
export const yuan = (value: string | number | undefined) =>
  value === undefined
    ? "无价格权限"
    : `¥ ${Number(value).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const freightMethods = { prepaid: "现结", collect: "到付" };
export function freightLabel(method: DocumentInput["freightMethod"]) {
  return method ? freightMethods[method] : "未登记";
}
export function lineCents(quantity: string | number, unitPrice: string | number) {
  const toTenThousandths = (value: string | number) => {
    const [whole = "0", fraction = ""] = String(value).split(".");
    return BigInt(whole + fraction.padEnd(4, "0"));
  };
  // Round to cents after multiplication, without binary floating-point rounding errors.
  const product = toTenThousandths(quantity) * toTenThousandths(unitPrice);
  return (product + 500_000n) / 1_000_000n;
}
export function yuanForQuantity(quantity: string | number, unitPrice: string, negative = false) {
  return yuanFromCents(lineCents(quantity, unitPrice), negative);
}
export function yuanFromCents(cents: bigint, negative = false) {
  const sign = negative && cents > 0n ? "-" : "";
  return `¥ ${sign}${(cents / 100n).toLocaleString("zh-CN")}.${(cents % 100n).toString().padStart(2, "0")}`;
}
