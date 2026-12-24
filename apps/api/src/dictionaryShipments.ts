import { permit, scopeSql } from "./auth";
import { rows } from "./db";
import type { DocumentInput, Filters, User } from "./schema";

type Kind = "logistics" | "salesperson";
export const carrierSql = "coalesce(d.payload->>'logisticsId',d.payload#>>'{snapshots,logistics,id}')";
export interface ShipmentSummary {
  owner: string | null;
  owner_name?: string;
  paid?: string;
  count: number;
  quantity?: string;
  weight: string;
  gross?: string;
  returned?: string;
  received?: string;
  outstanding?: string;
  amount?: string | null;
  prepaid?: string | null;
  collect?: string | null;
  missing?: number;
}
export interface DictionaryShipment {
  id: string;
  owner?: string;
  business_date: string;
  customer: string;
  owner_name: string;
  items: string;
  quantity: string;
  weight: string;
  waybill?: string;
  vehicle?: string;
  freightMethod?: DocumentInput["freightMethod"];
  paid?: string;
  amount?: string | null;
  gross?: string;
  returned?: string;
  received?: string;
  outstanding?: string;
}

export async function dictionaryShipments(kind: Kind, ids: string[] | undefined, user: User,
  page?: (Pick<Filters, "page" | "pageSize" | "start" | "end"> & { grouped?: "1" }) | { all: true; start: string; end: string }) {
  if (!user.permissions.includes("finance:view")) permit(user, "dictionary:view");
  permit(user, "warehouse:view");
  const priced = user.permissions.includes("price:view");
  const logistics = kind === "logistics";
  const exporting = page && "all" in page;
  const grouped = logistics && page && "grouped" in page && page.grouped === "1";
  const payments = logistics && priced && user.permissions.includes("finance:view") && !exporting;
  if (exporting) permit(user, "warehouse:export");
  const receipts = !logistics && priced && user.permissions.includes("finance:view")
    && (!exporting || user.permissions.includes("finance:export"));
  const owner = logistics ? carrierSql : "coalesce(d.payload->>'salespersonId',d.payload#>>'{snapshots,salesperson,id}')";
  const values: unknown[] = [];
  let scope = scopeSql(user, "d", values);
  if (ids) { values.push(ids); scope += ` AND ${owner}=ANY($${values.length}::text[])`; }
  if (page?.start) { values.push(page.start); scope += ` AND d.business_date>=$${values.length}`; }
  if (page?.end) { values.push(page.end); scope += ` AND d.business_date<=$${values.length}`; }
  // Aggregate by shipment before expanding goods so a combined shipment pays freight only once.
  const shipments = `WITH shipments AS (
    SELECT d.id,d.business_date,d.number,d.payload,${owner} owner
    FROM documents d WHERE d.kind='shipment' AND d.status='posted'
      AND ${owner} IS NOT NULL ${scope}
  ), records AS (
    SELECT s.*${!priced ? "" : logistics ? ",(s.payload->>'freightAmount')::numeric amount" : `,
      (s.payload->>'total')::numeric gross,
      (s.payload->>'total')::numeric + coalesce(r.returned,0) amount, coalesce(r.returned,0) returned`}
      ${receipts ? `,coalesce((SELECT sum(a.amount) FROM charges c JOIN allocations a ON a.charge_id=c.id
        WHERE c.document_id=s.id AND c.direction='receivable' AND a.revoked_at IS NULL),0) received` : ""}
      ${payments ? `,coalesce((SELECT sum(l.amount) FROM freight_payment_lines l JOIN freight_payments p ON p.id=l.payment_id
        WHERE l.document_id=s.id AND p.voided_at IS NULL),0) paid` : ""}
    FROM shipments s ${priced && !logistics ? `LEFT JOIN (
      SELECT payload->>'sourceId' source,sum((payload->>'total')::numeric) returned
      FROM documents WHERE kind='shipment_return' AND status='posted' GROUP BY 1
    ) r ON r.source=s.id::text` : ""}
  )`;
  const summaries = await rows<ShipmentSummary>(`${shipments}
    SELECT ${ids || grouped ? "owner" : "NULL::text owner"},count(*)::int count,
      ${grouped ? "coalesce((SELECT name FROM masters WHERE id::text=owner),max(payload#>>'{snapshots,logistics,name}')) owner_name," : ""}
      coalesce(sum((SELECT sum((line->>'quantity')::numeric) FROM jsonb_array_elements(payload->'lines') line)),0)::text quantity,
      sum((SELECT sum((line->>'weight')::numeric) FROM jsonb_array_elements(payload->'lines') line))::text weight
      ${priced ? ",sum(amount)::text amount" : ""}
      ${priced && !logistics ? ",sum(gross)::text gross,sum(returned)::text returned" : ""}
      ${receipts ? ",sum(received)::text received,sum(amount-received)::text outstanding" : ""}
      ${payments ? `,sum(paid)::text paid,
        (coalesce(sum(amount) FILTER(WHERE payload->>'freightMethod'='prepaid'),0)-sum(paid))::text outstanding` : ""}
      ${priced && logistics ? `,sum(amount) FILTER(WHERE payload->>'freightMethod'='prepaid')::text prepaid,
        sum(amount) FILTER(WHERE payload->>'freightMethod'='collect')::text collect,
        count(*) FILTER(WHERE amount IS NULL)::int missing` : ""}
    FROM records ${grouped ? "GROUP BY GROUPING SETS ((),(owner))" : ids ? "GROUP BY owner" : ""} HAVING count(*)>0
    ${grouped ? "ORDER BY GROUPING(owner) DESC,owner_name,owner" : ""}`, values);
  if (grouped) return { summaries: summaries.slice(0, 1), owners: summaries.slice(1) };
  if (!page) return { summaries };
  const pagination = exporting ? "" : `LIMIT $${values.push(page.pageSize)} OFFSET $${values.push((page.page - 1) * page.pageSize)}`;
  const data = await rows<DictionaryShipment>(`${shipments}
    SELECT t.id,business_date,payload#>>'{snapshots,party,name}' customer,
      coalesce(payload#>>'{snapshots,${kind},name}',m.name) owner_name,
      payload->>'waybill' waybill,payload->>'vehicle' vehicle,payload->>'freightMethod' "freightMethod",
      goods.items,goods.quantity,goods.weight${priced ? ",amount::text" : ""}${priced && !logistics ? ",gross::text,returned::text" : ""}
      ${receipts ? ",received::text,(amount-received)::text outstanding" : ""}
      ${payments ? ",t.owner,paid::text,(CASE WHEN payload->>'freightMethod'='prepaid' THEN coalesce(amount,0) ELSE 0 END-paid)::text outstanding" : ""}
    FROM (SELECT * FROM records ORDER BY business_date DESC,number DESC ${pagination}) t
    LEFT JOIN masters m ON m.id::text=t.owner AND m.kind='${kind}'
    CROSS JOIN LATERAL (
      SELECT string_agg(concat_ws(' / ',coalesce(line->>'itemName',payload->'snapshots'->('item'||(n-1)) ->>'name'),
        line->>'batch'),'；' ORDER BY n) items,sum((line->>'quantity')::numeric)::text quantity,
        sum((line->>'weight')::numeric)::text weight
      FROM jsonb_array_elements(payload->'lines') WITH ORDINALITY l(line,n)
    ) goods ORDER BY business_date DESC,number DESC`, values);
  return { summaries, data };
}
