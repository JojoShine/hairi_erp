import assert from "node:assert/strict";
import { masterKind } from "../apps/api/src/schema";
import { pageTitle } from "../apps/web/src/workspaceTabs";
import {
  dictionaryKinds,
  dictionaryLabels,
  pageFromPath,
  pageParent,
  pagePath,
  resolvePage,
  systemSections,
} from "../apps/web/src/navigation";

// Office supplies are created directly in the stock entry form.
assert.deepEqual([...dictionaryKinds].sort(), masterKind.options.filter(kind => kind !== "office").sort());
assert.equal(resolvePage("dictionary/office", ["dictionary:view"]), "dictionary/customer");

for (const kind of dictionaryKinds) {
  const page = `dictionary/${kind}`;
  assert.equal(pageTitle(page), dictionaryLabels[kind]);
  assert.equal(pageFromPath(pagePath(page)), page);
  assert.equal(resolvePage(page, ["dictionary:view"]), page);
  assert.equal(pageParent(page), "dictionary");
  assert.equal(resolvePage(page, ["warehouse:view"]), "stock");
}
for (const { key } of systemSections) {
  const page = `system/${key}`;
  assert.equal(pageFromPath(pagePath(page)), page);
  assert.equal(resolvePage(page, ["system:view"]), page);
  assert.equal(pageParent(page), "system");
  assert.equal(resolvePage(page, ["finance:view"]), "finance");
}
assert.equal(
  resolvePage("dictionary", ["dictionary:view"]),
  "dictionary/customer",
);
assert.equal(resolvePage("system", ["system:view"]), "system/users");
assert.equal(
  resolvePage("dictionary/unknown", ["dictionary:view"]),
  "dictionary/customer",
);
assert.equal(resolvePage("system/unknown", ["system:view"]), "system/users");
assert.equal(resolvePage("dictionary/customer", []), null);
assert.equal(resolvePage("system/users", []), null);
assert.equal(resolvePage("unknown", ["dashboard:view"]), "dashboard");
assert.equal(pageFromPath("/"), "dashboard");
assert.equal(pageFromPath("/dictionary/logistics/"), "dictionary/logistics");
assert.equal(pageParent("raw-in"), "raw");
assert.equal(pageParent("stock"), "warehouse");
assert.equal(pageParent("office"), undefined);
for (const page of ["office", "office-docs", "office-stock"]) {
  assert.equal(resolvePage(page, ["office:view"]), "office");
  assert.equal(resolvePage(page, ["warehouse:view"]), "stock");
}
console.log("Navigation route and permission regression checks passed");
