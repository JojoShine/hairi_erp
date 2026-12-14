import { useEffect, useState } from "react";
import { Button, Tabs } from "antd";
import { useStore, type User } from "./api";
import { pagePath, resolvePage } from "./navigation";
import {
  allowedTab,
  closeTab,
  pageTitle,
  restoreTabs,
  visitTab,
  type PageTab,
} from "./workspaceTabs";
import { preferenceKey, readPreference, writePreference } from "./preferences";

export function PageTabs({ page, user }: { page: string; user: User }) {
  const { href, navigate } = useStore();
  const storageKey = preferenceKey(user.id, "tabs", "workspace");
  const [saved, setSaved] = useState<unknown>(() => readPreference(storageKey));
  const permitted = restoreTabs(saved, user.permissions);
  const active = allowedTab(href, user.permissions);
  const tabs = active ? visitTab(permitted, active) : permitted;
  const serialized = JSON.stringify({ version: 1, tabs });
  useEffect(() => {
    const next: unknown = JSON.parse(serialized);
    setSaved(next);
    writePreference(storageKey, next);
  }, [serialized, storageKey]);
  const home = resolvePage("dashboard", user.permissions);
  const retainedTabs = tabs.filter((tab) => tab.page === page || tab.page === "dashboard");
  const saveTabs = (next: PageTab[]) => {
    const value = { version: 1, tabs: next };
    setSaved(value);
    writePreference(storageKey, value);
  };
  return (
    <Tabs
      className="global-page-tabs"
      type="editable-card"
      hideAdd
      activeKey={page}
      tabBarExtraContent={{
        right: (
          <Button
            size="small"
            type="text"
            title="关闭其他业务页签"
            disabled={retainedTabs.length === tabs.length}
            onClick={() => saveTabs(retainedTabs)}
          >
            清理页签
          </Button>
        ),
      }}
      items={tabs.map((tab) => ({
        key: tab.page,
        label: pageTitle(tab.page),
        closable: tab.page !== "dashboard",
      }))}
      onChange={(key) => {
        const tab = tabs.find((item) => item.page === key);
        if (tab) navigate(tab.href);
      }}
      onEdit={(key, action) => {
        if (
          action !== "remove" ||
          typeof key !== "string" ||
          key === "dashboard"
        )
          return;
        const next = closeTab(tabs, key, page, pagePath(home ?? page));
        saveTabs(next.tabs);
        if (next.href) navigate(next.href);
      }}
    />
  );
}
