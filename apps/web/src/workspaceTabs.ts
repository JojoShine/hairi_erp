import {
  pageFromPath,
  pagePath,
  resolvePage,
  systemSections,
  dictionaryKinds,
} from "./navigation";

export interface PageTab {
  page: string;
  href: string;
}

const titles: Record<string, string> = {
  dashboard: "数据看板",
  "raw-in": "原料入库",
  "raw-out": "车间领料与退回",
  "raw-stock": "原料库存与追溯",
  inbound: "入库登记",
  outbound: "出库登记",
  stock: "库存查看",
  finance: "财务管理",
  logistics: "物流管理",
  sales: "销售管理",
  tubes: "筒管管理",
  office: "办公物料",
};
const dictionaryTitles = ["客户", "物流", "车间", "销售员", "仓库"];
dictionaryKinds.forEach((kind, index) => {
  titles[`dictionary/${kind}`] = dictionaryTitles[index]!;
});
systemSections.forEach(({ key, label }) => {
  titles[`system/${key}`] = label;
});
export function pageTitle(page: string) {
  return titles[page] ?? page;
}

export function allowedTab(
  href: unknown,
  permissions: readonly string[],
): PageTab | null {
  if (
    typeof href !== "string" ||
    !href.startsWith("/") ||
    href.startsWith("//") ||
    /[\\\u0000-\u0020]/.test(href) ||
    href.length > 4096
  )
    return null;
  try {
    const url = new URL(href, "http://local.invalid");
    const page = pageFromPath(url.pathname);
    if (
      !titles[page] ||
      resolvePage(page, permissions) !== page ||
      url.pathname !== pagePath(page)
    )
      return null;
    return { page, href: `${url.pathname}${url.search}${url.hash}` };
  } catch {
    return null;
  }
}

export function restoreTabs(
  value: unknown,
  permissions: readonly string[],
): PageTab[] {
  if (
    !value ||
    typeof value !== "object" ||
    !("version" in value) ||
    value.version !== 1 ||
    !("tabs" in value) ||
    !Array.isArray(value.tabs)
  )
    return [];
  const result: PageTab[] = [];
  for (const entry of value.tabs.slice(0, 50)) {
    const tab =
      entry && typeof entry === "object" && "href" in entry
        ? allowedTab(entry.href, permissions)
        : null;
    if (tab && !result.some((item) => item.page === tab.page)) result.push(tab);
  }
  return result;
}

export function visitTab(tabs: readonly PageTab[], active: PageTab) {
  return tabs.some((tab) => tab.page === active.page)
    ? tabs.map((tab) => (tab.page === active.page ? active : tab))
    : [...tabs, active];
}

export function closeTab(
  tabs: readonly PageTab[],
  closing: string,
  active: string,
  fallback: string,
) {
  const index = tabs.findIndex((tab) => tab.page === closing);
  const remaining = tabs.filter((tab) => tab.page !== closing);
  return {
    tabs: remaining,
    href:
      closing === active
        ? (remaining[Math.min(Math.max(index - 1, 0), remaining.length - 1)]
            ?.href ?? fallback)
        : null,
  };
}
