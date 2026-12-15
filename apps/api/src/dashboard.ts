import { Injectable } from "@nestjs/common";
import { rows } from "./db";
import { permit, scopeSql } from "./auth";
import { Filters, User } from "./schema";
import { mask } from "./documents";
@Injectable()
export class DashboardService {
  async report(f: Filters, user: User) {
    permit(user, "dashboard:view");
    const v: unknown[] = [f.start ?? "0001-01-01", f.end ?? "9999-12-31"];
    let where = "WHERE m.business_date<=$2";
    where += scopeSql(user, "l", v, { warehouse: "warehouse_id" });
    where += scopeSql(user, "origin", v, {
      customer: "customer_id",
      workshop: "workshop_id",
    });
    for (const [key, col] of [
      ["itemId", "l.item_id"],
      ["warehouseId", "d.warehouse_id"],
      ["workshopId", "origin.workshop_id"],
    ] as const) {
      if (f[key]) {
        v.push(f[key]);
        where += ` AND ${col}=$${v.length}`;
      }
    }
    const shippingValues = [...v];
    let shippingWhere =
      where + scopeSql(user, "d", shippingValues, { customer: "customer_id" });
    if (f.customerId) {
      shippingValues.push(f.customerId);
      shippingWhere += ` AND d.customer_id=$${shippingValues.length}`;
    }
    const stockCategories = [
      ...(user.permissions.includes("raw:view") ? ["raw"] : []),
      ...(user.permissions.includes("warehouse:view") ? ["product"] : []),
    ];
    // Only period flows use the start date. Stock includes earlier movements up to the cutoff.
    const inventory = await rows(
      `WITH balances AS (
        SELECT l.category,btrim(l.snapshot->>'name') name,btrim(COALESCE(l.snapshot->>'spec','')) spec,
          sum(m.quantity) FILTER(WHERE m.business_date>=$1 AND m.quantity>0) incoming_quantity,
          sum(m.weight) FILTER(WHERE m.business_date>=$1 AND m.weight>0) incoming_weight,
          -sum(m.quantity) FILTER(WHERE m.business_date>=$1 AND m.quantity<0) outgoing_quantity,
          -sum(m.weight) FILTER(WHERE m.business_date>=$1 AND m.weight<0) outgoing_weight,
          sum(m.quantity) quantity,sum(m.weight) weight,count(DISTINCT l.id) batches
        FROM movements m JOIN lots l ON l.id=m.lot_id JOIN documents d ON d.id=m.document_id
        JOIN documents origin ON origin.id=l.origin_id ${where} GROUP BY 1,2,3
      )
      SELECT category,COALESCE(sum(incoming_quantity),0)::text incoming_quantity,
        COALESCE(sum(incoming_weight),0)::text incoming_weight,
        COALESCE(sum(outgoing_quantity),0)::text outgoing_quantity,
        COALESCE(sum(outgoing_weight),0)::text outgoing_weight,
        sum(quantity)::text ending_quantity,sum(weight)::text ending_weight,sum(batches)::int batches,
        COALESCE(jsonb_agg(jsonb_build_object('name',name,'spec',spec,'quantity',quantity::text,'weight',weight::text)
          ORDER BY weight DESC,name,spec) FILTER(WHERE category=ANY($${v.length + 1}::text[])
          AND (quantity<>0 OR weight<>0)), '[]'::jsonb) details
      FROM balances GROUP BY category`,
      [...v, stockCategories],
    );
    const shipmentLines = `FROM movements m JOIN lots l ON l.id=m.lot_id
      JOIN documents d ON d.id=m.document_id JOIN documents origin ON origin.id=l.origin_id
      ${shippingWhere} AND m.business_date>=$1 AND (d.kind IN ('shipment','shipment_return')
        OR (d.kind='reversal' AND d.payload->>'kind' IN ('shipment','shipment_return')))`;
    const [shipping] = await rows(
      `SELECT count(DISTINCT d.id) FILTER(WHERE d.kind='shipment')::int orders,
        count(DISTINCT d.id) FILTER(WHERE d.kind='shipment' AND d.status='posted' AND d.payload#>>'{fulfillment,state}'='pending')::int pending,
        count(DISTINCT d.id) FILTER(WHERE d.kind='shipment' AND d.status='posted' AND d.payload#>>'{fulfillment,state}'='needs_review')::int review,
        count(DISTINCT d.id) FILTER(WHERE d.kind='shipment' AND d.status='posted' AND d.payload#>>'{fulfillment,state}'='verified')::int verified,
        count(DISTINCT d.id) FILTER(WHERE d.kind='shipment' AND d.status='reversed')::int canceled,
        count(DISTINCT d.id) FILTER(WHERE d.kind='shipment' AND d.status='posted' AND
          COALESCE(d.payload#>>'{fulfillment,state}','') NOT IN ('pending','verified','needs_review'))::int legacy,
        count(DISTINCT d.id) FILTER(WHERE d.kind='shipment' AND jsonb_array_length(d.payload->'lines')>1)::int combined,
        count(DISTINCT d.customer_id)::int customers,COALESCE(-sum(m.quantity),0)::text quantity,COALESCE(-sum(m.weight),0)::text weight
        ${shipmentLines}`,
      shippingValues,
    );
    const [returns] = await rows(
      `SELECT COALESCE(sum(m.quantity) FILTER(WHERE COALESCE(d.payload->>'kind',d.kind)='return_in'),0)::text quantity,
         COALESCE(sum(m.weight) FILTER(WHERE COALESCE(d.payload->>'kind',d.kind)='return_in'),0)::text weight,
         COALESCE(sum(m.quantity) FILTER(WHERE COALESCE(d.payload->>'kind',d.kind)='shipment_return'),0)::text linked_quantity,
         COALESCE(sum(m.weight) FILTER(WHERE COALESCE(d.payload->>'kind',d.kind)='shipment_return'),0)::text linked_weight
       FROM movements m JOIN lots l ON l.id=m.lot_id JOIN documents d ON d.id=m.document_id
       JOIN documents origin ON origin.id=l.origin_id ${shippingWhere} AND m.business_date>=$1
       AND (d.kind IN ('return_in','shipment_return') OR (d.kind='reversal' AND d.payload->>'kind' IN ('return_in','shipment_return')))`,
      shippingValues,
    );
    const accountValues = [...shippingValues];
    const accountScope = scopeSql(user, "d", accountValues, { warehouse: "warehouse_id", workshop: "workshop_id" });
    const rankingTotals = `count(DISTINCT d.id) FILTER(WHERE d.kind='shipment')::int orders,
      (-sum(m.quantity))::text quantity,(-sum(m.weight))::text weight
      ${shipmentLines} ${accountScope}`;
    const products = user.permissions.includes("warehouse:view")
      ? await rows(`SELECT btrim(l.snapshot->>'name') name,btrim(COALESCE(l.snapshot->>'spec','')) spec,
          ${rankingTotals} GROUP BY 1,2 HAVING sum(m.weight)<0
          ORDER BY sum(m.weight),1,2 LIMIT 5`, accountValues)
      : undefined;
    const customers = user.permissions.includes("warehouse:view")
      ? await rows(`SELECT d.customer_id id,
          (SELECT name FROM masters WHERE id=d.customer_id) name,${rankingTotals}
          GROUP BY d.customer_id HAVING sum(m.weight)<0
          ORDER BY sum(m.weight),d.customer_id LIMIT 5`, accountValues)
      : undefined;
    // Receipts and tube issues belong to the entire shipment, even when several lots match.
    const shipments = `WITH shipments AS (
      SELECT DISTINCT d.id,d.business_date,d.status FROM movements m
      JOIN lots l ON l.id=m.lot_id JOIN documents d ON d.id=m.document_id
      JOIN documents origin ON origin.id=l.origin_id
      ${shippingWhere} ${accountScope} AND d.kind='shipment'
    )`;
    const [finance] = user.permissions.includes("finance:view") && user.permissions.includes("price:view")
      ? await rows(`${shipments}, selected AS (
          SELECT id FROM shipments WHERE status='posted' AND business_date>=$1
        ), invoices AS (
          SELECT c.id,c.amount FROM selected s JOIN charges c ON c.document_id=s.id WHERE c.direction='receivable'
        ), totals AS (
          SELECT COALESCE((SELECT sum(amount) FROM invoices),0) +
            COALESCE((SELECT sum(c.amount) FROM selected s JOIN documents r ON r.payload->>'sourceId'=s.id::text
              JOIN charges c ON c.document_id=r.id WHERE r.kind='shipment_return' AND r.status='posted'),0) due,
            COALESCE((SELECT sum(a.amount) FROM invoices i JOIN allocations a ON a.charge_id=i.id WHERE a.revoked_at IS NULL),0) received
        )
        SELECT due::text receivable,received::text received,(due-received)::text outstanding FROM totals`, accountValues)
      : [];
    const [tubes] = user.permissions.includes("tubes:view")
      ? await rows(`${shipments}, issues AS (
          SELECT (CASE WHEN s.business_date>=$1 THEN t.quantity ELSE 0 END -
            CASE WHEN rev.business_date BETWEEN $1 AND $2 THEN t.quantity ELSE 0 END) sent,
            COALESCE(r.period,0) returned,
            (CASE WHEN rev.business_date<=$2 THEN 0 ELSE t.quantity END - COALESCE(r.quantity,0)) balance,
            t.customer_id,t.spec_id,t.unit_price
          FROM shipments s JOIN tube_issues t ON t.document_id=s.id
          LEFT JOIN documents rev ON rev.reverse_of=s.id
          LEFT JOIN LATERAL (
            SELECT sum(quantity) quantity,sum(quantity) FILTER(WHERE business_date>=$1) period
            FROM tube_returns WHERE issue_id=t.id AND business_date<=$2
          ) r ON true
        )
        SELECT COALESCE(sum(sent),0)::text sent,COALESCE(sum(returned),0)::text returned,
          count(DISTINCT customer_id) FILTER(WHERE balance>0)::int customers,
          count(DISTINCT spec_id) FILTER(WHERE balance>0)::int specs,
          COALESCE(sum(balance),0)::text balance,COALESCE(sum(round(balance*unit_price,2)),0)::text deposit FROM issues`, accountValues)
      : [];
    const [sales] = await rows(
      `SELECT COALESCE(sum(c.amount),0)::text sales FROM charges c JOIN documents d ON d.id=c.document_id JOIN movements m ON m.document_id=d.id AND m.line_index=c.line_index JOIN lots l ON l.id=m.lot_id JOIN documents origin ON origin.id=l.origin_id ${shippingWhere} AND m.business_date>=$1 AND c.direction='receivable'`,
      shippingValues,
    );
    const shippingTrends = await rows(
      `SELECT m.business_date::text date,COALESCE(-sum(m.quantity),0)::text quantity ${shipmentLines} GROUP BY m.business_date ORDER BY m.business_date`,
      shippingValues,
    );
    const production = await rows<{
      workshop_id: string;
      name: string;
      actual: string;
    }>(
      `SELECT d.workshop_id,COALESCE(w.name,'未登记车间') name,sum(m.weight)::text actual
       FROM movements m JOIN lots l ON l.id=m.lot_id JOIN documents d ON d.id=m.document_id
       JOIN documents origin ON origin.id=l.origin_id LEFT JOIN masters w ON w.id=d.workshop_id
       ${where} AND m.business_date>=$1 AND (d.kind='production' OR (d.kind='reversal' AND d.payload->>'kind'='production')) GROUP BY d.workshop_id,w.name ORDER BY sum(m.weight) DESC`,
      v,
    );
    const pv: unknown[] = [f.start ?? "0001-01-01", f.end ?? "9999-12-31"];
    let pw = "WHERE p.business_date BETWEEN $1 AND $2";
    pw += scopeSql(user, "p", pv, { workshop: "workshop_id" });
    if (f.workshopId) {
      pv.push(f.workshopId);
      pw += ` AND p.workshop_id=$${pv.length}`;
    }
    if (f.itemId) {
      pv.push(f.itemId);
      pw += ` AND p.item_id=$${pv.length}`;
    }
    const plans = await rows<{
      workshop_id: string;
      plan: string;
      name: string;
    }>(
      `SELECT p.workshop_id,sum(p.weight)::text plan,m.name FROM plans p JOIN masters m ON m.id=p.workshop_id ${pw} GROUP BY p.workshop_id,m.name`,
      pv,
    );
    const capacity = [
      ...new Set([
        ...production.map((p) => p.workshop_id),
        ...plans.map((p) => p.workshop_id),
      ]),
    ].map((id) => ({
      workshopId: id,
      name:
        production.find((p) => p.workshop_id === id)?.name ??
        plans.find((p) => p.workshop_id === id)?.name,
      actual: production.find((p) => p.workshop_id === id)?.actual ?? "0",
      plan: plans.find((p) => p.workshop_id === id)?.plan ?? null,
    }));
    const trends = await rows(
      `SELECT m.business_date::text date,l.category,COALESCE(sum(m.weight) FILTER(WHERE m.weight>0),0)::text incoming,COALESCE(-sum(m.weight) FILTER(WHERE m.weight<0),0)::text outgoing FROM movements m JOIN lots l ON l.id=m.lot_id JOIN documents d ON d.id=m.document_id JOIN documents origin ON origin.id=l.origin_id ${where} AND m.business_date>=$1 GROUP BY m.business_date,l.category ORDER BY m.business_date DESC`,
      v,
    );
    return mask(
      {
        inventory,
        shipping: { ...shipping, ...sales },
        returns,
        products,
        customers,
        finance,
        tubes,
        capacity,
        trends,
        shippingTrends,
        planNote:
          "无计划时达成率显示未维护；实际产量仅取已过账生产入库，包含按业务日发生的冲销。",
        priceNote: "货款按各出库明细的原始计价单位计算，排除筒管押金，税额待财务确认。",
      },
      user,
    );
  }
}
