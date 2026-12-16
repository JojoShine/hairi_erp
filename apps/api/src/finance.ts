import { requireYear } from "./lunarYear";
import {
  BadRequestException,
  Injectable,
  Inject,
  NotFoundException,
  ConflictException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { PoolClient } from "pg";
import { z } from "zod";
import { audit, pool, readSnapshot, rows, transaction } from "./db";
import { inScope, permit, scopeSql } from "./auth";
import { Charge, date, decimal, Document, Filters, User, uuid } from "./schema";
import { D, DocumentsService, money } from "./documents";
export const paymentInput = z
  .object({
    partyId: uuid,
    direction: z.enum(["receipt", "payment"]),
    amount: decimal.refine(
      (v) => D(v).decimalPlaces() <= 2,
      "金额最多两位小数",
    ),
    businessDate: date,
    method: z.string().min(1).max(100),
    reference: z.string().max(200).default(""),
    requestKey: uuid,
  })
  .strict();
export const allocationInput = z
  .object({
    paymentId: uuid,
    chargeId: uuid,
    amount: decimal.refine(
      (v) => D(v).decimalPlaces() <= 2,
      "金额最多两位小数",
    ),
    requestKey: uuid,
  })
  .strict();
export const shipmentReceiptInput = z.object({
  target: decimal.refine((v) => D(v).decimalPlaces() <= 2, "金额最多两位小数"),
  version: z.string({ error: "账目版本缺失或无效，请刷新页面后重新打开回款记录" }).regex(/^[a-f0-9]{32}$/, "账目版本无效，请刷新页面后重新打开回款记录"),
  businessDate: date,
  method: z.string().trim().min(1).max(100).optional(),
  paymentId: uuid.optional(),
  reason: z.string().trim().min(1).max(300),
  requestKey: uuid,
}).strict();
export const shipmentReceiptEntryInput = shipmentReceiptInput.omit({ target: true, version: true }).extend({
  amount: decimal.refine((v) => D(v).decimalPlaces() <= 2 && D(v).gt(0), "本次回款须大于零，最多两位小数"),
  reason: z.string().trim().max(300).default(""),
  version: z.string({ error: "账目版本无效，请刷新页面后重新打开回款记录" }).regex(/^[a-f0-9]{32}$/, "账目版本无效，请刷新页面后重新打开回款记录").optional(),
});
export const chargePaymentInput = shipmentReceiptEntryInput.omit({ version: true }).extend({
  amount: decimal.refine((v) => D(v).decimalPlaces() <= 2 && D(v).gt(0), "本次付款须大于零，最多两位小数"),
  reason: z.string().trim().min(1).max(300),
});
export const shipmentReceiptAmountInput = z.object({
  amount: decimal.refine((v) => D(v).decimalPlaces() <= 2, "金额最多两位小数"),
  version: z.string({ error: "账目版本缺失或无效，请刷新页面后重新打开回款记录" }).regex(/^[a-f0-9]{32}$/, "账目版本无效，请刷新页面后重新打开回款记录"),
  requestKey: uuid,
}).strict();
type ReceiptOperation = { kind: "add" } | { kind: "entry"; paymentId: string };
type ReceiptChangeInput = Omit<z.infer<typeof shipmentReceiptInput>, "version"> & { version?: string };
interface ShipmentReceivable {
  id: string;
  document_id: string;
  party_id: string;
  business_date: string;
  party_name: string;
  item_name: string;
  shipped_weight: string;
  amount: string;
  sales_amount: string;
  returned: string;
  allocated: string;
  outstanding: string;
  confirmed: boolean;
  version: string;
  latest_receipt_id: string | null;
  latest_receipt_amount: string;
}
// A product selects complete shipments. Receipts are never apportioned to other products.
export async function shipmentReceivables(f: Partial<Filters>, user: User, client: typeof pool | PoolClient, id?: string) {
  const v: unknown[] = [];
  let where = "WHERE d.kind='shipment' AND d.status='posted'";
  where += scopeSql(user, "d", v);
  if (id) { v.push(id); where += ` AND d.id=$${v.length}`; }
  for (const [key, column] of [["customerId", "d.customer_id"], ["warehouseId", "d.warehouse_id"], ["workshopId", "d.workshop_id"]] as const) {
    if (f[key]) { v.push(f[key]); where += ` AND ${column}=$${v.length}`; }
  }
  if (f.start) { v.push(f.start); where += ` AND d.business_date>=$${v.length}`; }
  if (f.end) { v.push(f.end); where += ` AND d.business_date<=$${v.length}`; }
  if (f.itemId) { v.push(f.itemId); where += ` AND EXISTS(SELECT 1 FROM charges x WHERE x.document_id=d.id AND x.item_id=$${v.length})`; }
  return rows<ShipmentReceivable>(`SELECT d.id,d.id document_id,d.customer_id party_id,d.business_date::text,
    COALESCE(d.payload->'snapshots'->'party'->>'name',party.name) party_name,
    ch.item_name,COALESCE((SELECT -sum(m.weight) FROM movements m WHERE m.document_id=d.id),0)::text shipped_weight,
    ch.sales_amount::text,(ch.sales_amount+ret.amount)::text amount,
    ret.amount::numeric(18,2)::text returned,ch.allocated::numeric(18,2)::text allocated,(ch.sales_amount+ret.amount-ch.allocated)::text outstanding,
    ch.confirmed,md5(ch.version||ret.version||d.status) version,
    latest.payment_id latest_receipt_id,COALESCE(latest.amount,0)::numeric(18,2)::text latest_receipt_amount
    FROM documents d JOIN masters party ON party.id=d.customer_id
    JOIN LATERAL(SELECT sum(c.amount) sales_amount,bool_and(c.confirmed) confirmed,
      string_agg(COALESCE(d.payload->'lines'->c.line_index->>'itemName',m.name)||COALESCE(' / '||NULLIF(d.payload->'lines'->c.line_index->>'batch',''),''),'；' ORDER BY c.line_index) item_name,
      COALESCE(sum(a.amount),0) allocated,
      string_agg(c.id::text||':'||c.amount::text||':'||c.confirmed::text||':'||COALESCE(a.version,''),'|' ORDER BY c.id) version
      FROM charges c JOIN masters m ON m.id=c.item_id
      LEFT JOIN LATERAL(SELECT sum(a.amount) FILTER(WHERE a.revoked_at IS NULL) amount,
        string_agg(a.id::text||':'||a.amount::text||':'||COALESCE(a.revoked_at::text,''),'|' ORDER BY a.id) version
        FROM allocations a WHERE a.charge_id=c.id) a ON true
      WHERE c.document_id=d.id AND c.direction='receivable') ch ON ch.sales_amount IS NOT NULL
    LEFT JOIN LATERAL(SELECT COALESCE(sum(c.amount),0) amount,
      COALESCE(string_agg(t.id::text||':'||c.amount::text||':'||t.status,'|' ORDER BY t.id,c.id),'') version
      FROM documents t JOIN charges c ON c.document_id=t.id
      WHERE t.payload->>'sourceId'=d.id::text AND t.status IN ('posted','reversed')
      AND (t.kind='shipment_return' OR t.kind='reversal' AND t.payload->>'kind'='shipment_return')) ret ON true
    LEFT JOIN LATERAL(SELECT a.payment_id,COALESCE(sum(a.amount) FILTER(WHERE a.revoked_at IS NULL),0) amount
      FROM allocations a JOIN charges c ON c.id=a.charge_id WHERE c.document_id=d.id
      GROUP BY a.payment_id ORDER BY min(a.created_at) DESC,a.payment_id DESC LIMIT 1) latest ON true
    ${where} ORDER BY d.business_date DESC,d.number DESC`, v, client);
}
interface Payment {
  id: string;
  party_id: string;
  direction: "receipt" | "payment";
  amount: string;
  business_date: string;
  method: string;
  reference: string;
  allocated: string;
}
@Injectable()
export class FinanceService {
  constructor(
    @Inject(DocumentsService) private readonly documents: DocumentsService,
  ) {}
  async shipments(f: Filters, user: User) {
    permit(user, "finance:view");
    permit(user, "price:view");
    return readSnapshot(async (c) => {
      const data = await shipmentReceivables(f, user, c);
      const history = await this.report(f, user, c);
      return {
        ...history,
        data: data.slice((f.page - 1) * f.pageSize, f.page * f.pageSize), total: data.length,
        summary: {
          ...history.summary,
          shipmentWeight: data.reduce((sum, r) => sum.plus(r.shipped_weight), D(0)).toFixed(3),
          receivable: money(data.reduce((sum, r) => sum.plus(r.amount), D(0))),
          received: money(data.reduce((sum, r) => sum.plus(r.allocated), D(0))),
          outstandingReceivable: money(data.reduce((sum, r) => sum.plus(r.outstanding), D(0))),
          payable: money(history.payables.filter((r) => r.business_date >= (f.start ?? "")).reduce((sum, r) => sum.plus(r.amount), D(0))),
          paid: money(history.payables.reduce((sum, r) => sum.plus(r.period_paid), D(0))),
          outstandingPayable: money(history.payables.reduce((sum, r) => sum.plus(r.amount).minus(r.allocated), D(0))),
          pending: "0.00",
        },
        notes: "日期筛选销售出库业务日期；销售净额、累计已回款和待回款按当前真实账目计算，关联退货含撤销冲回只计一次。货品筛选包含该货品的整笔出库，展示及合计均为全单金额，不作单品分摊。采购应付指标沿用原期间口径；收付款流水含未分配款，不按货品拆分。",
      };
    });
  }
  async setShipmentReceipt(id: string, input: z.infer<typeof shipmentReceiptInput>, user: User) {
    return this.changeShipmentReceipt(id, input, user);
  }
  async addShipmentReceipt(id: string, input: z.infer<typeof shipmentReceiptEntryInput>, user: User) {
    const { amount, ...values } = input;
    return this.changeShipmentReceipt(id, { ...values, target: amount }, user, { kind: "add" });
  }
  async editShipmentReceipt(id: string, paymentId: string, input: z.infer<typeof shipmentReceiptAmountInput>, user: User) {
    const businessDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
    if (user.lunarYear && businessDate > user.lunarYear.end)
      throw new BadRequestException("回款更正按当天记账，不能跨农历年度更正");
    return this.changeShipmentReceipt(id, { target: input.amount, version: input.version, requestKey: input.requestKey,
      businessDate, reason: "修改本次回款金额" }, user, { kind: "entry", paymentId });
  }
  async shipmentReceipts(id: string, user: User) {
    permit(user, "finance:view");
    permit(user, "price:view");
    return readSnapshot(async (c) => {
      const [doc] = await rows<Document>("SELECT * FROM documents WHERE id=$1", [id], c);
      if (!doc) throw new NotFoundException();
      requireYear(user, doc.business_date);
      inScope(user, doc.customer_id, doc.warehouse_id, doc.workshop_id);
      const [current] = await shipmentReceivables({}, user, c, id);
      if (!current) throw new BadRequestException("请选择有效销售出库查看回款");
      const receipts = await rows(`SELECT p.id,p.business_date::text,p.method,
        CASE WHEN $2::boolean THEN p.reference ELSE '' END reference,
        COALESCE(sum(a.amount) FILTER(WHERE a.revoked_at IS NULL),0)::numeric(18,2)::text amount,
        min(a.created_at) created_at,(array_agg(u.name ORDER BY a.created_at,a.id))[1] operator
        FROM allocations a JOIN charges ch ON ch.id=a.charge_id JOIN payments p ON p.id=a.payment_id
        JOIN users u ON u.id=a.created_by WHERE ch.document_id=$1 AND p.direction='receipt'
        GROUP BY p.id,p.business_date,p.method,p.reference ORDER BY min(a.created_at) DESC,p.id DESC`, [id, user.warehouse_ids === null && user.workshop_ids === null], c);
      const changes = await rows(`SELECT change.id,change.business_date::text,change.before_amount::text,change.after_amount::text,
        (change.after_amount-change.before_amount)::text difference,change.reason,change.created_at,u.name operator
        FROM shipment_receipt_changes change JOIN users u ON u.id=change.created_by WHERE change.document_id=$1
        ORDER BY change.created_at DESC,change.id DESC`, [id], c);
      return { current, receipts, changes };
    });
  }
  private async changeShipmentReceipt(id: string, input: ReceiptChangeInput, user: User, operation?: ReceiptOperation) {
    for (const permission of ["finance:view", "finance:create", "finance:post", "price:view", "price:edit"]) permit(user, permission);
    const { target: requestedAmount, ...values } = input;
    const request = operation?.kind === "entry"
      ? { operation: "entry", receiptPaymentId: operation.paymentId, amount: requestedAmount, version: input.version, requestKey: input.requestKey }
      : operation ? { ...values, operation: "add", amount: requestedAmount } : input;
    return transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${user.id}:${input.requestKey}`]);
      const [doc] = await rows<Document>("SELECT * FROM documents WHERE id=$1 FOR UPDATE", [id], c);
      if (!doc) throw new NotFoundException();
      requireYear(user, doc.business_date);
      inScope(user, doc.customer_id, doc.warehouse_id, doc.workshop_id);
      const [old] = await rows<{ id: string; document_id: string; input: unknown; before_amount: string; after_amount: string }>(
        "SELECT * FROM shipment_receipt_changes WHERE created_by=$1 AND request_key=$2", [user.id, input.requestKey], c);
      if (old) {
        const saved = old.input;
        const same = old.document_id === id && typeof saved === "object" && saved !== null &&
          Object.keys(saved).length === Object.keys(request).length && Object.entries(request).every(([key, value]) => Reflect.get(saved, key) === value);
        if (!same) throw new BadRequestException("幂等键内容不一致");
        if (D(old.after_amount).lt(old.before_amount)) permit(user, "finance:reverse");
        return { id: old.id, allocated: old.after_amount };
      }
      if (doc.kind !== "shipment" || doc.status !== "posted") throw new BadRequestException("仅可修改有效销售出库的回款");
      const [current] = await shipmentReceivables({}, user, c, id);
      if (!current) throw new BadRequestException("该出库没有销售货款");
      // Additions use the locked, current balance, so independent receipts can both commit.
      // Absolute corrections retain their original optimistic version protection.
      if (operation?.kind !== "add" && input.version !== current.version) throw new ConflictException("账目或退货已变化，请刷新后重新修改回款");
      let target = operation?.kind === "add" ? money(D(current.allocated).plus(requestedAmount)) : requestedAmount;
      let entryBefore: string | undefined;
      if (operation?.kind === "entry") {
        const [payment] = await rows<Payment>("SELECT * FROM payments WHERE id=$1 FOR UPDATE", [operation.paymentId], c);
        if (!payment) throw new NotFoundException("原回款记录不存在");
        requireYear(user, payment.business_date);
        inScope(user, payment.party_id);
        if (payment.party_id !== doc.customer_id || payment.direction !== "receipt") throw new BadRequestException("原回款的客户或方向不符");
        if (input.businessDate < payment.business_date) throw new BadRequestException("原回款日期尚未到达，不能提前更正金额");
        const [entry] = await rows<{ amount: string; count: string }>(`SELECT COALESCE(sum(a.amount) FILTER(WHERE a.revoked_at IS NULL),0)::text amount,count(*)::text count
          FROM allocations a JOIN charges ch ON ch.id=a.charge_id WHERE ch.document_id=$1 AND a.payment_id=$2`, [id, operation.paymentId], c);
        if (!entry || entry.count === "0") throw new NotFoundException("本笔出库没有该回款记录");
        entryBefore = entry.amount;
        target = money(D(current.allocated).minus(entryBefore).plus(requestedAmount));
      }
      const delta = D(target).minus(current.allocated);
      if (delta.gt(0) && D(target).gt(current.amount)) throw new BadRequestException("新增回款不得超过退货后的净应收");
      if (delta.lt(0)) permit(user, "finance:reverse");
      if (input.businessDate < doc.business_date) throw new BadRequestException("回款或更正日期不能早于出库业务日期");
      if (input.paymentId && !delta.gt(0)) throw new BadRequestException("仅新增回款分配可选择已有收款");
      if (delta.gt(0) && operation?.kind !== "entry" && !input.paymentId && !input.method) throw new BadRequestException("请填写本次实际回款的结算方式");
      if (delta.gt(0) && operation?.kind !== "entry" && !input.paymentId) {
        const [method] = await rows<{ id: string }>("SELECT id FROM masters WHERE kind='method' AND active AND name=$1 FOR KEY SHARE", [input.method], c);
        if (!method) throw new BadRequestException("请选择有效的结算方式字典项");
        const [party] = await rows<{ id: string }>("SELECT id FROM masters WHERE id=$1 AND kind='customer' AND active", [doc.customer_id], c);
        if (!party) throw new BadRequestException("出库客户已停用，不能登记新增回款");
      }
      const [change] = await rows<{ id: string }>(
        "INSERT INTO shipment_receipt_changes(document_id,before_amount,after_amount,business_date,reason,input,created_by,request_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
        [id, current.allocated, money(target), input.businessDate, input.reason, request, user.id, input.requestKey], c);
      const charges = await rows<Charge & { allocated: string }>(
        "SELECT c.*,COALESCE((SELECT sum(amount) FROM allocations WHERE charge_id=c.id AND revoked_at IS NULL),0)::text allocated FROM charges c WHERE c.document_id=$1 ORDER BY c.line_index FOR UPDATE", [id], c);
      if (charges.some((charge) => charge.party_id !== doc.customer_id || charge.direction !== "receivable"))
        throw new BadRequestException("历史货款与出库客户或应收方向不一致，请先由财务核对，原记录已保留");
      if (delta.gt(0)) {
        let paymentId: string;
        if (operation?.kind === "entry") {
          const [balance] = await rows<{ available: string }>(`SELECT (p.amount+
            COALESCE((SELECT sum(amount) FROM payment_corrections WHERE payment_id=p.id),0)-
            COALESCE((SELECT sum(amount) FROM allocations WHERE payment_id=p.id AND revoked_at IS NULL),0))::text available
            FROM payments p WHERE p.id=$1`, [operation.paymentId], c);
          if (D(balance?.available ?? 0).lt(0)) throw new BadRequestException("历史回款分配余额异常，请先由财务核对");
          await c.query("INSERT INTO payment_corrections(payment_id,change_id,amount) VALUES($1,$2,$3)", [operation.paymentId, change!.id, money(delta)]);
          paymentId = operation.paymentId;
        } else if (input.paymentId) {
          const [existing] = await rows<Payment>("SELECT * FROM payments WHERE id=$1 FOR UPDATE", [input.paymentId], c);
          if (!existing) throw new NotFoundException("原实际收款不存在");
          inScope(user, existing.party_id);
          if (existing.party_id !== doc.customer_id || existing.direction !== "receipt") throw new BadRequestException("已有收款的客户或方向与出库不符");
          if (existing.business_date !== input.businessDate) throw new BadRequestException("请选择原收款的真实业务日期");
          const [balance] = await rows<{ available: string }>(`SELECT (p.amount+
            COALESCE((SELECT sum(amount) FROM payment_corrections WHERE payment_id=p.id),0)-
            COALESCE((SELECT sum(amount) FROM allocations WHERE payment_id=p.id AND revoked_at IS NULL),0))::text available
            FROM payments p WHERE p.id=$1`, [existing.id], c);
          if (D(balance?.available ?? 0).lt(delta)) throw new BadRequestException("已有收款的未分配余额不足，请刷新后重试");
          paymentId = existing.id;
        } else {
          const [payment] = await rows<{ id: string }>(
            "INSERT INTO payments(party_id,direction,amount,business_date,method,reference,created_by,request_key) VALUES($1,'receipt',$2,$3,$4,$5,$6,$7) RETURNING id",
            [doc.customer_id, money(delta), input.businessDate, input.method, input.reason, user.id, randomUUID()], c);
          paymentId = payment!.id;
          await audit(c, user.id, "payment.create", paymentId, { shipmentId: id, changeId: change!.id });
        }
        let remaining = delta;
        for (const charge of charges) {
          const part = D(charge.amount).minus(charge.allocated).clamp(0, remaining);
          if (part.lte(0)) continue;
          const [allocation] = await rows<{ id: string }>("INSERT INTO allocations(payment_id,charge_id,amount,created_by,request_key,effective_at) VALUES($1,$2,$3,$4,$5,CASE WHEN $6 THEN now() END) RETURNING id", [paymentId, charge.id, money(part), user.id, randomUUID(), operation?.kind === "entry"], c);
          await audit(c, user.id, "allocation.create", allocation!.id, { changeId: change!.id });
          remaining = remaining.minus(part);
        }
        if (!remaining.isZero()) throw new BadRequestException("现有货款分配余额不足，请核对历史调整");
      } else if (delta.lt(0)) {
        // Release only this shipment's allocations; original payments and other shipments stay intact.
        const allocations = await rows<{ id: string; payment_id: string; charge_id: string; amount: string; business_date: string }>(
          "SELECT a.*,p.business_date::text FROM allocations a JOIN charges ch ON ch.id=a.charge_id JOIN payments p ON p.id=a.payment_id WHERE ch.document_id=$1 AND ($2::uuid IS NULL OR a.payment_id=$2) AND a.revoked_at IS NULL ORDER BY p.id,a.id", [id, operation?.kind === "entry" ? operation.paymentId : null], c);
        await c.query("SELECT id FROM payments WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE", [allocations.map((a) => a.payment_id)]);
        const inconsistent = await rows<{ id: string }>(`SELECT p.id FROM payments p
          WHERE p.id=ANY($1::uuid[]) AND (p.party_id<>$2 OR p.direction<>'receipt' OR
          p.amount+COALESCE((SELECT sum(amount) FROM payment_corrections WHERE payment_id=p.id),0)<
          (SELECT COALESCE(sum(amount),0) FROM allocations WHERE payment_id=p.id AND revoked_at IS NULL))`, [allocations.map((a) => a.payment_id), doc.customer_id], c);
        if (inconsistent.length) throw new BadRequestException("历史收款与客户、方向或分配余额不一致，请先由财务核对，原记录已保留");
        let remaining = delta.neg();
        for (const allocation of allocations) {
          if (remaining.isZero()) break;
          if (input.businessDate < allocation.business_date) throw new BadRequestException("更正日期不能早于原实际收款日期");
          const part = D(allocation.amount).clamp(0, remaining);
          await c.query("UPDATE allocations SET revoked_at=now(),revoke_reason=$2 WHERE id=$1 AND revoked_at IS NULL", [allocation.id, input.reason]);
          if (part.lt(allocation.amount)) {
            const [replacement] = await rows<{ id: string }>("INSERT INTO allocations(payment_id,charge_id,amount,created_by,request_key,replaces_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
              [allocation.payment_id, allocation.charge_id, money(D(allocation.amount).minus(part)), user.id, randomUUID(), allocation.id], c);
            await audit(c, user.id, "allocation.create", replacement!.id, { changeId: change!.id, replaces: allocation.id });
          }
          await c.query("INSERT INTO payment_corrections(payment_id,change_id,amount) VALUES($1,$2,$3) ON CONFLICT(payment_id,change_id) DO UPDATE SET amount=payment_corrections.amount+EXCLUDED.amount",
            [allocation.payment_id, change!.id, money(part.neg())]);
          remaining = remaining.minus(part);
          await audit(c, user.id, "allocation.revoke", allocation.id, { changeId: change!.id });
        }
        if (!remaining.isZero()) throw new ConflictException("原分配已变化，请刷新后重试");
      }
      await audit(c, user.id, "finance.receipt.change", id, { changeId: change!.id,
        operation: operation?.kind ?? "total",
        customerId: doc.customer_id, warehouseId: doc.warehouse_id, workshopId: doc.workshop_id ?? undefined,
        before: { amount: current.allocated }, after: { amount: money(target) }, amount: money(delta), reason: input.reason, businessDate: input.businessDate,
        ...(operation?.kind === "entry" ? { receiptPaymentId: operation.paymentId, receiptBefore: { amount: entryBefore }, receiptAfter: { amount: money(requestedAmount) } } : {}) });
      return { id: change!.id, allocated: money(target) };
    });
  }
  async report(f: Filters, user: User, client: typeof pool | PoolClient = pool) {
    permit(user, "finance:view");
    permit(user, "price:view");
    const v: unknown[] = [f.end ?? "9999-12-31", f.start ?? "0001-01-01"];
    let where = "WHERE d.business_date<=$1";
    where += scopeSql(user, "d", v);
    for (const [key, col] of [
      ["customerId", "c.party_id"],
      ["itemId", "c.item_id"],
      ["warehouseId", "d.warehouse_id"],
      ["workshopId", "d.workshop_id"],
    ] as const) {
      if (f[key]) {
        v.push(f[key]);
        where += ` AND ${col}=$${v.length}`;
      }
    }
    const all = await rows<
      Charge & {
        number: string;
        business_date: string;
        party_name: string;
        item_name: string;
        period_paid: string;
        document_kind: string;
        document_status: string;
      }
    >(
      `SELECT c.*,d.number,d.kind document_kind,d.status document_status,d.business_date::text,d.payload->'snapshots'->'party'->>'name' party_name,m.name item_name,COALESCE(a.allocated,0)::text allocated,(c.amount-COALESCE(a.allocated,0))::text outstanding,COALESCE(a.period_paid,0)::text period_paid FROM charges c JOIN documents d ON d.id=c.document_id JOIN masters m ON m.id=c.item_id LEFT JOIN LATERAL(SELECT sum(a.amount) allocated,sum(a.amount) FILTER(WHERE p.business_date>=$2) period_paid FROM allocations a JOIN payments p ON p.id=a.payment_id WHERE a.charge_id=c.id AND (a.revoked_at IS NULL OR (a.revoked_at AT TIME ZONE 'Asia/Shanghai')::date>$1) AND (a.replaces_id IS NULL OR (a.created_at AT TIME ZONE 'Asia/Shanghai')::date<=$1) AND (a.effective_at IS NULL OR (a.effective_at AT TIME ZONE 'Asia/Shanghai')::date<=$1) AND p.business_date<=$1) a ON true ${where} ORDER BY d.number DESC,c.line_index`,
      v,
      client,
    );
    const summary = {
      receivable: "0.00",
      payable: "0.00",
      received: "0.00",
      paid: "0.00",
      outstandingReceivable: "0.00",
      outstandingPayable: "0.00",
      pending: "0.00",
    };
    for (const c of all) {
      if (!c.confirmed) {
        summary.pending = money(D(summary.pending).plus(c.amount));
        continue;
      }
      if (c.direction === "receivable") {
        if (c.business_date >= (f.start ?? ""))
          summary.receivable = money(D(summary.receivable).plus(c.amount));
        summary.received = money(D(summary.received).plus(c.period_paid));
        summary.outstandingReceivable = money(
          D(summary.outstandingReceivable).plus(c.amount).minus(c.allocated),
        );
      } else {
        if (c.business_date >= (f.start ?? ""))
          summary.payable = money(D(summary.payable).plus(c.amount));
        summary.paid = money(D(summary.paid).plus(c.period_paid));
        summary.outstandingPayable = money(
          D(summary.outstandingPayable).plus(c.amount).minus(c.allocated),
        );
      }
    }
    const pv: unknown[] = [f.end ?? "9999-12-31"];
    let pw = "WHERE p.business_date<=$1";
    pw += scopeSql(user, "p", pv, { customer: "party_id" });
    if (f.customerId) {
      pv.push(f.customerId);
      pw += ` AND p.party_id=$${pv.length}`;
    }
    // Unallocated/shared cash has no warehouse or workshop identity; do not expose its full amount to a restricted viewer.
    if (user.warehouse_ids !== null || user.workshop_ids !== null) pw += " AND false";
    const payments = await rows<Payment>(
      `SELECT p.*,p.amount::text original_amount,COALESCE(pc.amount,0)::text correction,(p.amount+COALESCE(pc.amount,0))::text amount,m.name party_name,COALESCE(sum(a.amount),0)::text allocated,(p.amount+COALESCE(pc.amount,0)-COALESCE(sum(a.amount),0))::text unallocated FROM payments p JOIN masters m ON m.id=p.party_id LEFT JOIN LATERAL(SELECT sum(pc.amount) amount FROM payment_corrections pc JOIN shipment_receipt_changes change ON change.id=pc.change_id WHERE pc.payment_id=p.id AND (change.created_at AT TIME ZONE 'Asia/Shanghai')::date<=$1) pc ON true LEFT JOIN allocations a ON a.payment_id=p.id AND (a.revoked_at IS NULL OR (a.revoked_at AT TIME ZONE 'Asia/Shanghai')::date>$1) AND (a.replaces_id IS NULL OR (a.created_at AT TIME ZONE 'Asia/Shanghai')::date<=$1) AND (a.effective_at IS NULL OR (a.effective_at AT TIME ZONE 'Asia/Shanghai')::date<=$1) ${pw} GROUP BY p.id,p.party_id,p.direction,p.amount,p.business_date,p.method,p.reference,p.created_by,p.request_key,m.name,pc.amount ORDER BY p.business_date DESC`,
      pv,
      client,
    );
    const av: unknown[] = [];
    let aw = "WHERE true";
    aw += scopeSql(user, "d", av);
    if (f.customerId) {
      av.push(f.customerId);
      aw += ` AND c.party_id=$${av.length}`;
    }
    if (f.itemId) {
      av.push(f.itemId);
      aw += ` AND c.item_id=$${av.length}`;
    }
    const allocations = await rows(
      `SELECT a.*,d.number,d.id document_id,d.business_date::text,d.payload->'snapshots'->'party'->>'name' party_name,m.name item_name FROM allocations a JOIN charges c ON c.id=a.charge_id JOIN documents d ON d.id=c.document_id JOIN masters m ON m.id=c.item_id ${aw} ORDER BY a.created_at DESC LIMIT 500`,
      av,
      client,
    );
    const cv: unknown[] = [];
    let cw = "WHERE true" + scopeSql(user, "d", cv);
    if (f.customerId) { cv.push(f.customerId); cw += ` AND d.customer_id=$${cv.length}`; }
    if (f.itemId) { cv.push(f.itemId); cw += ` AND EXISTS(SELECT 1 FROM charges ch WHERE ch.document_id=d.id AND ch.item_id=$${cv.length})`; }
    const corrections = await rows(
      `SELECT change.*,u.name operator,d.payload->'snapshots'->'party'->>'name' party_name
       FROM shipment_receipt_changes change JOIN documents d ON d.id=change.document_id
       JOIN users u ON u.id=change.created_by ${cw}
       ORDER BY change.created_at DESC LIMIT 500`, cv, client);
    return {
      summary,
      data: all.slice((f.page - 1) * f.pageSize, f.page * f.pageSize),
      payables: all.filter((charge) => charge.direction === "payable" && charge.document_kind === "raw_in" && charge.document_status === "posted"),
      total: all.length,
      payments,
      allocations,
      corrections,
      notes:
        "待确认金额不计入正式应收应付；实收按明细核销分配，未分配资金单列；筒管押金不属于货款。",
    };
  }
  async confirm(id: string, user: User) {
    permit(user, "finance:post");
    permit(user, "price:edit");
    return transaction(async (c) => {
      const [charge] = await rows<Charge>(
        "SELECT * FROM charges WHERE id=$1",
        [id],
        c,
      );
      if (!charge) throw new NotFoundException();
      await c.query("SELECT id FROM documents WHERE id=$1 FOR UPDATE", [
        charge.document_id,
      ]);
      const [current] = await rows<Charge>(
        "SELECT * FROM charges WHERE id=$1 FOR UPDATE",
        [id],
        c,
      );
      if (!current)
        throw new BadRequestException("货款记录已更新，请刷新后重新确认");
      const doc = await this.documents.get(charge.document_id, user, c);
      if (doc.status !== "posted" || doc.kind === "reversal")
        throw new BadRequestException("仅有效原始货款可由财务确认");
      await c.query("UPDATE charges SET confirmed=true WHERE id=$1", [id]);
      await audit(c, user.id, "finance.confirm", id);
      return { ok: true };
    });
  }
  async confirmShipment(id: string, user: User) {
    permit(user, "finance:post");
    permit(user, "price:edit");
    permit(user, "price:view");
    return transaction(async (c) => {
      const [doc] = await rows<Document>("SELECT * FROM documents WHERE id=$1 FOR UPDATE", [id], c);
      if (!doc) throw new NotFoundException();
      requireYear(user, doc.business_date);
      inScope(user, doc.customer_id, doc.warehouse_id, doc.workshop_id);
      if (doc.kind !== "shipment" || doc.status !== "posted") throw new BadRequestException("仅可确认有效销售出库货款");
      await c.query("UPDATE charges SET confirmed=true WHERE document_id=$1 AND direction='receivable'", [id]);
      await audit(c, user.id, "finance.shipment.confirm", id);
      return { ok: true };
    });
  }
  async payment(input: z.infer<typeof paymentInput>, user: User) {
    permit(user, "finance:create");
    permit(user, "price:edit");
    permit(user, "price:view");
    inScope(user, input.partyId);
    if (D(input.amount).lte(0))
      throw new BadRequestException("收付款金额须大于零");
    return transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `${user.id}:${input.requestKey}`,
      ]);
      const [old] = await rows<Payment>(
        "SELECT * FROM payments WHERE created_by=$1 AND request_key=$2",
        [user.id, input.requestKey],
        c,
      );
      if (old) {
        requireYear(user, old.business_date);
        if (
          old.party_id !== input.partyId ||
          !D(old.amount).eq(input.amount) ||
          old.direction !== input.direction
        )
          throw new BadRequestException("幂等键内容不一致");
        return old;
      }
      const [party] = await rows<{ kind: string }>(
        "SELECT kind FROM masters WHERE id=$1 AND active",
        [input.partyId],
        c,
      );
      if (
        !party ||
        party.kind !== (input.direction === "receipt" ? "customer" : "supplier")
      )
        throw new BadRequestException("收付款往来方类型无效");
      const [payment] = await rows<Payment>(
        "INSERT INTO payments(party_id,direction,amount,business_date,method,reference,created_by,request_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",
        [
          input.partyId,
          input.direction,
          money(input.amount),
          input.businessDate,
          input.method,
          input.reference,
          user.id,
          input.requestKey,
        ],
        c,
      );
      await audit(c, user.id, "payment.create", payment!.id);
      return payment!;
    });
  }
  async payCharge(id: string, input: z.infer<typeof chargePaymentInput>, user: User) {
    for (const permission of ["finance:view", "finance:create", "finance:post", "price:view", "price:edit"]) permit(user, permission);
    return transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${user.id}:${input.requestKey}`]);
      const [source] = await rows<Charge>("SELECT * FROM charges WHERE id=$1", [id], c);
      if (!source) throw new NotFoundException("采购货款不存在");
      const [doc] = await rows<Document>("SELECT * FROM documents WHERE id=$1 FOR UPDATE", [source.document_id], c);
      if (!doc) throw new NotFoundException();
      requireYear(user, doc.business_date);
      inScope(user, doc.customer_id, doc.warehouse_id, doc.workshop_id);
      inScope(user, source.party_id);
      const [old] = await rows<{ entity_id: string; details: { input: Record<string, unknown>; allocationId: string; after: { amount: string } } }>(
        "SELECT entity_id,details FROM audit WHERE user_id=$1 AND action='finance.payable.payment' AND details->>'requestKey'=$2 ORDER BY id LIMIT 1", [user.id, input.requestKey], c);
      if (old) {
        if (old.entity_id !== id || Object.keys(old.details.input).length !== Object.keys(input).length ||
          !Object.entries(input).every(([key, value]) => old.details.input[key] === value)) throw new BadRequestException("幂等键内容不一致");
        return { id: old.details.allocationId, allocated: old.details.after.amount };
      }
      const [charge] = await rows<Charge>("SELECT * FROM charges WHERE id=$1 FOR UPDATE", [id], c);
      if (!charge || doc.kind !== "raw_in" || doc.status !== "posted" || charge.direction !== "payable" || D(charge.amount).lte(0))
        throw new BadRequestException("仅可为有效采购入库的正向货款登记付款");
      if (charge.party_id !== doc.customer_id) throw new BadRequestException("采购供应方与货款关联不一致，请先核对");
      if (input.businessDate < doc.business_date) throw new BadRequestException("付款日期不能早于采购业务日期");
      const [used] = await rows<{ amount: string }>("SELECT COALESCE(sum(amount),0)::text amount FROM allocations WHERE charge_id=$1 AND revoked_at IS NULL", [id], c);
      const before = used?.amount ?? "0";
      const after = money(D(before).plus(input.amount));
      if (D(after).gt(charge.amount)) throw new BadRequestException("本次付款超过该笔采购的未付货款");
      let paymentId: string;
      if (input.paymentId) {
        const [payment] = await rows<Payment>("SELECT * FROM payments WHERE id=$1 FOR UPDATE", [input.paymentId], c);
        if (!payment) throw new NotFoundException("原付款记录不存在");
        inScope(user, payment.party_id);
        if (payment.party_id !== charge.party_id || payment.direction !== "payment") throw new BadRequestException("已有付款的供应方或方向不符");
        if (payment.business_date !== input.businessDate) throw new BadRequestException("请选择原付款的真实业务日期");
        const [balance] = await rows<{ amount: string }>(`SELECT (p.amount+
          COALESCE((SELECT sum(amount) FROM payment_corrections WHERE payment_id=p.id),0)-
          COALESCE((SELECT sum(amount) FROM allocations WHERE payment_id=p.id AND revoked_at IS NULL),0))::text amount FROM payments p WHERE p.id=$1`, [payment.id], c);
        if (D(balance?.amount ?? 0).lt(input.amount)) throw new BadRequestException("已有付款的未分配余额不足");
        paymentId = payment.id;
      } else {
        if (!input.method) throw new BadRequestException("请选择本次实际付款的结算方式");
        const [method] = await rows<{ id: string }>("SELECT id FROM masters WHERE kind='method' AND active AND name=$1 FOR KEY SHARE", [input.method], c);
        if (!method) throw new BadRequestException("请选择有效的结算方式字典项");
        const [party] = await rows<{ id: string }>("SELECT id FROM masters WHERE id=$1 AND kind='supplier' AND active", [charge.party_id], c);
        if (!party) throw new BadRequestException("采购供应方已停用或类型无效，不能新增付款");
        const [payment] = await rows<{ id: string }>("INSERT INTO payments(party_id,direction,amount,business_date,method,reference,created_by,request_key) VALUES($1,'payment',$2,$3,$4,$5,$6,$7) RETURNING id",
          [charge.party_id, money(input.amount), input.businessDate, input.method, input.reason, user.id, randomUUID()], c);
        paymentId = payment!.id;
        await audit(c, user.id, "payment.create", paymentId, { documentId: doc.id, chargeId: id });
      }
      const [allocation] = await rows<{ id: string }>("INSERT INTO allocations(payment_id,charge_id,amount,created_by,request_key) VALUES($1,$2,$3,$4,$5) RETURNING id",
        [paymentId, id, money(input.amount), user.id, randomUUID()], c);
      await audit(c, user.id, "allocation.create", allocation!.id);
      await audit(c, user.id, "finance.payable.payment", id, { documentId: doc.id, customerId: charge.party_id, warehouseId: doc.warehouse_id,
        workshopId: doc.workshop_id ?? undefined, requestKey: input.requestKey, input, allocationId: allocation!.id, paymentId,
        amount: money(input.amount), before: { amount: money(before) }, after: { amount: after }, businessDate: input.businessDate });
      return { id: allocation!.id, allocated: after };
    });
  }
  async allocate(input: z.infer<typeof allocationInput>, user: User) {
    permit(user, "finance:post");
    permit(user, "price:edit");
    permit(user, "price:view");
    if (D(input.amount).lte(0))
      throw new BadRequestException("核销金额须大于零");
    return transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `${user.id}:${input.requestKey}`,
      ]);
      const [old] = await rows<{
        id: string;
        payment_id: string;
        charge_id: string;
        amount: string;
      }>(
        "SELECT * FROM allocations WHERE created_by=$1 AND request_key=$2",
        [user.id, input.requestKey],
        c,
      );
      if (old) {
        if (
          old.payment_id !== input.paymentId ||
          old.charge_id !== input.chargeId ||
          !D(old.amount).eq(input.amount)
        )
          throw new BadRequestException("幂等键内容不一致");
      }
      const [p] = await rows<Payment>(
        "SELECT * FROM payments WHERE id=$1 FOR UPDATE",
        [input.paymentId],
        c,
      );
      const [sourceCharge] = await rows<Charge>(
        "SELECT * FROM charges WHERE id=$1",
        [input.chargeId],
        c,
      );
      if (!p || !sourceCharge) throw new NotFoundException();
      requireYear(user, p.business_date);
      await c.query("SELECT id FROM documents WHERE id=$1 FOR UPDATE", [
        sourceCharge.document_id,
      ]);
      const [ch] = await rows<Charge>(
        "SELECT * FROM charges WHERE id=$1 FOR UPDATE",
        [input.chargeId],
        c,
      );
      if (!ch) throw new NotFoundException();
      inScope(user, p.party_id);
      const doc = await this.documents.get(ch.document_id, user, c);
      if (doc.status !== "posted" || !ch.confirmed || D(ch.amount).lte(0))
        throw new BadRequestException("只能核销已确认的有效正向货款");
      if (
        p.party_id !== ch.party_id ||
        p.direction !== (ch.direction === "receivable" ? "receipt" : "payment")
      )
        throw new BadRequestException("往来方或收付方向不符");
      if (old) return old;
      if (String(p.business_date).slice(0, 10) < doc.payload.businessDate)
        throw new BadRequestException(
          "预收款请在业务发生后登记核销，当前收付日期早于来源单",
        );
      const [used] = await rows<{ paid: string; settled: string }>(
        "SELECT (SELECT COALESCE(sum(amount),0) FROM allocations WHERE payment_id=$1 AND revoked_at IS NULL)::text paid,(SELECT COALESCE(sum(amount),0) FROM allocations WHERE charge_id=$2 AND revoked_at IS NULL)::text settled",
        [p.id, ch.id],
        c,
      );
      const [correction] = await rows<{ amount: string }>("SELECT COALESCE(sum(amount),0)::text amount FROM payment_corrections WHERE payment_id=$1", [p.id], c);
      if (doc.kind === "shipment") {
        const [shipment] = await shipmentReceivables({}, user, c, doc.id);
        if (!shipment || D(shipment.allocated).plus(input.amount).gt(shipment.amount))
          throw new BadRequestException("核销超过该出库退货后的净应收余额");
      }
      if (
        D(used?.paid ?? 0)
          .plus(input.amount)
          .gt(D(p.amount).plus(correction?.amount ?? 0)) ||
        D(used?.settled ?? 0)
          .plus(input.amount)
          .gt(ch.amount)
      )
        throw new BadRequestException("核销超过未分配资金或货款余额");
      const [a] = await rows<{ id: string }>(
        "INSERT INTO allocations(payment_id,charge_id,amount,created_by,request_key) VALUES($1,$2,$3,$4,$5) RETURNING *",
        [p.id, ch.id, money(input.amount), user.id, input.requestKey],
        c,
      );
      await audit(c, user.id, "allocation.create", a!.id);
      return a!;
    });
  }
  async revoke(id: string, reason: string, user: User) {
    permit(user, "finance:reverse");
    permit(user, "price:edit");
    permit(user, "price:view");
    return transaction(async (c) => {
      const [a] = await rows<{ charge_id: string; payment_id: string }>(
        "SELECT * FROM allocations WHERE id=$1",
        [id],
        c,
      );
      if (!a) throw new NotFoundException();
      const [source] = await rows<Charge>("SELECT * FROM charges WHERE id=$1", [a.charge_id], c);
      if (!source) throw new NotFoundException();
      await c.query("SELECT id FROM documents WHERE id=$1 FOR UPDATE", [source.document_id]);
      const [payment] = await rows<Payment>("SELECT * FROM payments WHERE id=$1 FOR UPDATE", [a.payment_id], c);
      if (!payment) throw new NotFoundException();
      requireYear(user, payment.business_date);
      const [ch] = await rows<Charge>(
        "SELECT * FROM charges WHERE id=$1 FOR UPDATE",
        [a.charge_id],
        c,
      );
      await this.documents.get(ch!.document_id, user, c);
      await c.query(
        "UPDATE allocations SET revoked_at=COALESCE(revoked_at,now()),revoke_reason=$2 WHERE id=$1",
        [id, reason],
      );
      await audit(c, user.id, "allocation.revoke", id, { reason });
      return { ok: true };
    });
  }
}
