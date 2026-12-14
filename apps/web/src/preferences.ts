export interface ColumnPreference {
  version: 1;
  order: string[];
  hidden: string[];
}

export function preferenceKey(accountId: string, kind: string, id: string) {
  return `hairi:${kind}:v1:${encodeURIComponent(accountId)}:${encodeURIComponent(id)}`;
}

export function readPreference(key: string): unknown {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : null;
  } catch {
    // Local preferences must not prevent a business page from opening.
    return null;
  }
}

export function writePreference(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or full storage still permits changes for this session.
  }
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string");
}

export function mergeColumns(
  ids: readonly string[],
  value: unknown,
): ColumnPreference {
  const defaults: ColumnPreference = {
    version: 1,
    order: [...ids],
    hidden: [],
  };
  if (
    !value ||
    typeof value !== "object" ||
    !("version" in value) ||
    value.version !== 1 ||
    !("order" in value) ||
    !strings(value.order) ||
    !("hidden" in value) ||
    !strings(value.hidden)
  )
    return defaults;
  const order = [...new Set(value.order.filter((id) => ids.includes(id)))];
  order.push(...ids.filter((id) => !order.includes(id)));
  const hidden = [...new Set(value.hidden.filter((id) => order.includes(id)))];
  if (order.length && order.every((id) => hidden.includes(id)))
    hidden.splice(hidden.indexOf(order[0]!), 1);
  return { version: 1, order, hidden };
}

export function moveColumn(
  preference: ColumnPreference,
  id: string,
  direction: -1 | 1,
) {
  const order = [...preference.order];
  const index = order.indexOf(id),
    target = index + direction;
  if (index >= 0 && target >= 0 && target < order.length)
    [order[index], order[target]] = [order[target]!, order[index]!];
  return { ...preference, order };
}
