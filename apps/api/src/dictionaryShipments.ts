import { permit, scopeSql } from "./auth";
import { rows } from "./db";
import type { DocumentInput, Filters, User } from "./schema";

type Kind = "logistics" | "salesperson";
export interface ShipmentSummary {
  owner: string;
  count: number;
  amount?: string | null;
  prepaid?: string | null;
  collect?: string | null;
  missing?: number;
}
export interface DictionaryShipment {
  id: string;
  business_date: string;
  customer: string;
  items: string;
  weight: string;
  waybill?: string;
  vehicle?: string;
  freightMethod?: DocumentInput["freightMethod"];
  amount?: string | null;
  returned?: string;
}

export async function dictionaryShipments(kind: Kind, ids: string[], user: User, page?: Pick<Filters, "page" | "pageSize">) {
  permit(user, "dictionary:view");
  permit(user, "warehouse:view");
  const priced = user.permissions.includes("price:view");
  const logistics = kind === "logistics";
  const field = logistics ? "logisticsId" : "salespersonId";
  const values: unknown[] = [ids];
  const scope = scopeSql(user, "d", values);
  // Aggregate by shipment before expanding goods so a combined shipment pays freight only once.
  const shipments = `WITH shipments AS (
    SELECT d.id,d.business_date,d.number,d.payload,
      coalesce(d.payload->>'${field}',d.payload#>>'{snapshots,${kind},id}') owner
    FROM documents d WHERE d.kind='shipment' AND d.status='posted'
      AND coalesce(d.payload->>'${field}',d.payload#>>'{snapshots,${kind},id}')=ANY($1::text[]) ${scope}
  ), records AS (
    SELECT s.*${!priced ? "" : logistics ? ",(s.payload->>'freightAmount')::numeric amount" : `,
      (s.payload->>'total')::numeric + coalesce(r.returned,0) amount, coalesce(r.returned,0) returned`}
    FROM shipments s ${priced && !logistics ? `LEFT JOIN (
      SELECT payload->>'sourceId' source,sum((payload->>'total')::numeric) returned
      FROM documents WHERE kind='shipment_return' AND status='posted' GROUP BY 1
    ) r ON r.source=s.id::text` : ""}
  )`;
  const summaries = await rows<ShipmentSummary>(`${shipments}
    SELECT owner,count(*)::int count${priced ? ",sum(amount)::text amount" : ""}
      ${priced && logistics ? `,sum(amount) FILTER(WHERE payload->>'freightMethod'='prepaid')::text prepaid,
        sum(amount) FILTER(WHERE payload->>'freightMethod'='collect')::text collect,
        count(*) FILTER(WHERE amount IS NULL)::int missing` : ""}
    FROM records GROUP BY owner`, values);
  if (!page) return { summaries };
  const data = await rows<DictionaryShipment>(`${shipments}
    SELECT id,business_date,payload#>>'{snapshots,party,name}' customer,
      payload->>'waybill' waybill,payload->>'vehicle' vehicle,payload->>'freightMethod' "freightMethod",
      goods.items,goods.weight${priced ? ",amount::text" : ""}${priced && !logistics ? ",returned::text" : ""}
    FROM (SELECT * FROM records ORDER BY business_date DESC,number DESC
      LIMIT $${values.length + 1} OFFSET $${values.length + 2}) t
    CROSS JOIN LATERAL (
      SELECT string_agg(concat_ws(' / ',coalesce(line->>'itemName',payload->'snapshots'->('item'||(n-1)) ->>'name'),
        line->>'batch'),'；' ORDER BY n) items,sum((line->>'weight')::numeric)::text weight
      FROM jsonb_array_elements(payload->'lines') WITH ORDINALITY l(line,n)
    ) goods ORDER BY business_date DESC,number DESC`, [...values, page.pageSize, (page.page - 1) * page.pageSize]);
  return { summaries, data };
}
