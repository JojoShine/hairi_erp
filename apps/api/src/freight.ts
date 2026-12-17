import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { z } from "zod";
import { permit, scopeSql } from "./auth";
import { audit, rows, transaction } from "./db";
import { carrierSql } from "./dictionaryShipments";
import { D, money } from "./documents";
import { chargePaymentInput } from "./finance";
import { requireYear } from "./lunarYear";
import { date, uuid, type FreightRecord, type User } from "./schema";

const shipmentRange = z.object({ start: date, end: date, shipmentId: uuid.optional() }).strict();
export const freightRange = shipmentRange.refine(v => v.start <= v.end, "开始日期不能晚于结束日期");
export const freightInput = chargePaymentInput.omit({ paymentId: true }).extend({
  ...shipmentRange.shape, method: z.string().trim().min(1).max(100),
}).refine(v => v.start <= v.end, "开始日期不能晚于结束日期");

function checkAccess(user: User, range: z.infer<typeof freightRange>) {
  for (const key of ["warehouse:view", "finance:view", "price:view"]) permit(user, key);
  requireYear(user, range.start, true);
  requireYear(user, range.end, true);
}

export async function freightHistory(owner: string, range: z.infer<typeof freightRange>, user: User) {
  checkAccess(user, range);
  const v: unknown[] = [owner, range.start, range.end];
  let scope = scopeSql(user, "d", v);
  if (range.shipmentId) scope += ` AND d.id=$${v.push(range.shipmentId)}`;
  // A transfer may span more than one visible date or warehouse. Only show its matching share.
  return rows<FreightRecord>(`SELECT p.id,p.business_date,u.name operator,p.method,p.reason,p.voided_at,
      sum(l.amount)::text amount,sum(l.amount)=p.amount complete,
      string_agg(concat_ws(' · ',d.business_date,coalesce(nullif(d.payload->>'waybill',''),d.number::text),
        '¥ '||l.amount::text),'；' ORDER BY d.business_date,d.number) shipments
    FROM freight_payments p JOIN users u ON u.id=p.created_by
    JOIN freight_payment_lines l ON l.payment_id=p.id JOIN documents d ON d.id=l.document_id
    WHERE p.carrier_id=$1 AND d.business_date BETWEEN $2 AND $3 ${scope}
    GROUP BY p.id,p.business_date,p.created_at,p.amount,p.method,p.reason,p.voided_at,u.name
    ORDER BY p.business_date DESC,p.created_at DESC`, v);
}

export async function payFreight(owner: string, input: z.infer<typeof freightInput>, user: User) {
  checkAccess(user, input);
  for (const key of ["finance:create", "finance:post", "price:edit"]) permit(user, key);
  requireYear(user, input.businessDate, true);
  return transaction(async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${user.id}:${input.requestKey}`]);
    const [old] = await rows<{ id: string; matches: boolean }>(`SELECT id,(carrier_id=$3 AND business_date=$4
      AND amount=$5 AND method=$6 AND reason=$7 AND shipment_start=$8 AND shipment_end=$9
      AND ($10::uuid IS NULL OR EXISTS (SELECT 1 FROM freight_payment_lines l
        WHERE l.payment_id=p.id AND l.document_id=$10 AND l.amount=p.amount))) matches
      FROM freight_payments p WHERE created_by=$1 AND request_key=$2`,
      [user.id, input.requestKey, owner, input.businessDate, input.amount, input.method, input.reason, input.start, input.end, input.shipmentId], c);
    if (old) {
      if (!old.matches) throw new ConflictException("此付款请求已处理，请刷新后重试");
      return { id: old.id };
    }
    const v: unknown[] = [owner, input.start, input.end];
    let scope = scopeSql(user, "d", v);
    if (input.shipmentId) scope += ` AND d.id=$${v.push(input.shipmentId)}`;
    // Lock first, then read payments in a fresh snapshot so concurrent registrations cannot overpay.
    const bills = await rows<{ id: string; amount: string }>(`SELECT d.id,d.payload->>'freightAmount' amount
      FROM documents d WHERE d.kind='shipment' AND d.status='posted' AND ${carrierSql}=$1
      AND d.business_date BETWEEN $2 AND $3 AND d.payload->>'freightMethod'='prepaid'
      AND (d.payload->>'freightAmount')::numeric>0 ${scope}
      ORDER BY d.business_date,d.number,d.id FOR UPDATE`, v, c);
    const paid = await rows<{ id: string; amount: string }>(`SELECT l.document_id id,sum(l.amount)::text amount
      FROM freight_payment_lines l JOIN freight_payments p ON p.id=l.payment_id
      WHERE l.document_id=ANY($1::uuid[]) AND p.voided_at IS NULL GROUP BY l.document_id`, [bills.map(b => b.id)], c);
    const used = new Map(paid.map(p => [p.id, p.amount]));
    const lines: { id: string; amount: string }[] = [];
    let left = D(input.amount);
    for (const bill of bills) {
      const due = D(bill.amount).minus(used.get(bill.id) ?? 0);
      if (due.lte(0)) continue;
      const part = due.lt(left) ? due : left;
      lines.push({ id: bill.id, amount: money(part) });
      left = left.minus(part);
      if (left.isZero()) break;
    }
    if (left.gt(0)) throw new BadRequestException("本次付款超过所选发货的待付运费，请刷新后核对");
    const [payment] = await rows<{ id: string }>(`INSERT INTO freight_payments
      (carrier_id,business_date,amount,method,reason,shipment_start,shipment_end,created_by,request_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [owner, input.businessDate, input.amount, input.method, input.reason, input.start, input.end, user.id, input.requestKey], c);
    await c.query(`INSERT INTO freight_payment_lines(payment_id,document_id,amount)
      SELECT $1,id,amount FROM jsonb_to_recordset($2) AS l(id uuid,amount numeric)`, [payment!.id, JSON.stringify(lines)]);
    await audit(c, user.id, "finance.freight.payment", payment!.id);
    return payment!;
  });
}

export async function voidFreight(id: string, user: User) {
  for (const key of ["warehouse:view", "finance:view", "finance:reverse", "price:view", "price:edit"]) permit(user, key);
  return transaction(async c => {
    const [record] = await rows<{ business_date: string; voided_at: string | null; amount: string }>(
      "SELECT business_date,voided_at,amount FROM freight_payments WHERE id=$1 FOR UPDATE", [id], c);
    if (!record) throw new NotFoundException("未找到付款记录");
    requireYear(user, record.business_date);
    const v: unknown[] = [id, user.lunarYear!.start, user.lunarYear!.end];
    const [visible] = await rows<{ amount: string }>(`SELECT coalesce(sum(l.amount),0)::text amount
      FROM freight_payment_lines l JOIN documents d ON d.id=l.document_id
      WHERE l.payment_id=$1 AND d.business_date BETWEEN $2 AND $3 ${scopeSql(user, "d", v)}`, v, c);
    if (!D(record.amount).eq(visible!.amount)) throw new NotFoundException("未找到完整付款记录");
    if (!record.voided_at) {
      await c.query("UPDATE freight_payments SET voided_at=now(),voided_by=$2 WHERE id=$1", [id, user.id]);
      await audit(c, user.id, "finance.freight.void", id);
    }
    return { ok: true };
  });
}
