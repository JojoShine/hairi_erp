import { requireYear } from "./lunarYear";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Inject,
  NotFoundException,
} from "@nestjs/common";
import { z } from "zod";
import type { PoolClient } from "pg";
import { audit, readSnapshot, rows, transaction } from "./db";
import { inScope, permit, scopeSql } from "./auth";
import { date, decimal, Document, Filters, TubeShipmentDetail, User, uuid } from "./schema";
import { D, DocumentsService, mask, money } from "./documents";
export const tubeReturnInput = z
  .object({
    issueId: uuid,
    quantity: z.number().int().positive(),
    businessDate: date,
    requestKey: uuid,
  })
  .strict();
const depositAmount = decimal.refine((value) => D(value).decimalPlaces() <= 2, "金额最多两位小数");
export const tubeDepositReceiptInput = z.object({
  amount: depositAmount.refine((value) => D(value).gt(0), "本次回款须大于零"),
  businessDate: date,
  method: z.string().trim().min(1).max(100),
  reason: z.string().trim().max(300).default(""),
  requestKey: uuid,
}).strict();
export const tubeDepositCorrectionInput = z.object({ amount: depositAmount, version: uuid, requestKey: uuid }).strict();
export const tubeShipmentEditInput = z.object({
  expectedRevision: z.number().int().nonnegative(),
  waived: z.boolean(),
  issues: z.array(z.object({
    id: uuid, quantity: z.number().int().positive().max(1000000), unitPrice: decimal,
  }).strict()).min(1).max(20),
}).strict();
interface TubeIssue {
  id: string;
  document_id: string;
  quantity: number;
  unit_price: string;
  customer_id: string;
  spec_id: string;
  returned: string;
}
interface TubeReportIssue extends TubeIssue {
  balance: string;
  current_balance: string;
  deposit: string;
  sent_period: string;
  returned_period: string;
  number: string;
  business_date: string;
  customer_name: string;
  spec_name: string;
  spec_detail: string | null;
  item_name: string;
  waived: boolean;
  active: boolean;
  revision: number;
}
interface DepositReceipt {
  id: string;
  document_id: string;
  amount: string;
  original_amount: string;
  business_date: string;
  method: string;
  reference: string;
  version: string;
}
function permitDepositWrite(user: User) {
  for (const permission of ["tubes:view", "finance:view", "finance:create", "finance:post", "price:view", "price:edit"])
    permit(user, permission);
}
function outstandingDeposit(amount: string, allocated: string) {
  const balance = D(amount).minus(allocated);
  return balance.gt(0) ? money(balance) : "0.00";
}
@Injectable()
export class TubesService {
  constructor(
    @Inject(DocumentsService) private readonly documents: DocumentsService,
  ) {}
  async report(f: Filters, user: User) {
    permit(user, "tubes:view");
    return readSnapshot(async (c) => {
      return this.reportSnapshot(f, user, c);
    });
  }
  private async reportSnapshot(f: Filters, user: User, c: PoolClient) {
    const v: unknown[] = [f.end ?? "9999-12-31", f.start ?? "0001-01-01"];
    let scope = scopeSql(user, "d", v);
    if (f.customerId) {
      v.push(f.customerId);
      scope += ` AND t.customer_id=$${v.length}`;
    }
    if (f.itemId) {
      v.push(f.itemId);
      scope += ` AND d.payload->'lines' @> jsonb_build_array(jsonb_build_object('itemId',$${v.length}::text))`;
    }
    const data = await rows<TubeReportIssue>(
      `SELECT t.*,d.number,d.business_date::text,d.status='posted' active,
        COALESCE((d.payload->>'warehouseRevision')::int,0) revision,
        COALESCE((d.payload->>'tubeDepositWaived')::boolean,false) waived,
        COALESCE(d.payload#>>'{snapshots,party,name}',party.name) customer_name,
        COALESCE(d.payload->'snapshots'->('tube'||t.line_index)->>'name',spec.name) spec_name,
        COALESCE(d.payload->'snapshots'->('tube'||t.line_index)#>>'{data,spec}',spec.data->>'spec') spec_detail,
        goods.item_name,COALESCE(r.quantity,0)::text returned,
        (CASE WHEN rev.business_date<=$1 THEN 0 ELSE t.quantity END-COALESCE(r.quantity,0))::text balance,
        (CASE WHEN d.status='posted' THEN t.quantity-COALESCE(r.total,0) ELSE 0 END)::text current_balance,
        ((CASE WHEN rev.business_date<=$1 THEN 0 ELSE t.quantity END-COALESCE(r.quantity,0))*t.unit_price)::text deposit,
        (CASE WHEN d.business_date>=$2 THEN t.quantity ELSE 0 END-CASE WHEN rev.business_date BETWEEN $2 AND $1 THEN t.quantity ELSE 0 END)::text sent_period,
        COALESCE(r.period,0)::text returned_period
      FROM tube_issues t JOIN documents d ON d.id=t.document_id
      JOIN masters party ON party.id=t.customer_id JOIN masters spec ON spec.id=t.spec_id
      LEFT JOIN documents rev ON rev.reverse_of=d.id
      LEFT JOIN LATERAL (
        SELECT string_agg(COALESCE(line->>'itemName',d.payload->'snapshots'->('item'||(n-1))->>'name','货品')
          ||COALESCE(' / '||NULLIF(line->>'batch',''),''),'；' ORDER BY n) item_name
        FROM jsonb_array_elements(d.payload->'lines') WITH ORDINALITY AS l(line,n)
      ) goods ON true
      LEFT JOIN LATERAL (
        SELECT sum(quantity) total,sum(quantity) FILTER(WHERE business_date<=$1) quantity,
          sum(quantity) FILTER(WHERE business_date BETWEEN $2 AND $1) period
        FROM tube_returns WHERE issue_id=t.id
      ) r ON true WHERE d.business_date<=$1 ${scope} ORDER BY d.number DESC,t.line_index`,
      v, c,
    );
    const summary = { sent: 0, returned: 0, balance: 0, deposit: "0.00" };
    for (const row of data) {
      summary.sent += Number(row.sent_period);
      summary.returned += Number(row.returned_period);
      summary.balance += Number(row.balance);
      summary.deposit = money(D(summary.deposit).plus(row.deposit));
    }
    const byShipment = new Map<string, TubeReportIssue[]>();
    for (const issue of data) {
      const group = byShipment.get(issue.document_id);
      if (group) group.push(issue);
      else byShipment.set(issue.document_id, [issue]);
    }
    const offset = (f.page - 1) * f.pageSize;
    const issuePage = data.slice(offset, offset + f.pageSize);
    const shipmentPage = [...byShipment.values()].slice(offset, offset + f.pageSize);
    const visibleShipments = [...new Set([
      ...issuePage.map((issue) => issue.document_id),
      ...shipmentPage.map((issues) => issues[0]!.document_id),
    ])];
    const priced = user.permissions.includes("price:view");
    const collection = priced && visibleShipments.length
      ? await rows<{ document_id: string; allocated: string }>(
          "SELECT document_id,sum(amount)::text allocated FROM tube_deposit_receipts WHERE document_id=ANY($1::uuid[]) GROUP BY document_id",
          [visibleShipments], c,
        )
      : [];
    const collected = new Map(collection.map((row) => [row.document_id, row.allocated]));
    const accounts = new Map(priced ? visibleShipments.map((id) => {
      const issues = byShipment.get(id)!;
      const amount = money(issues.reduce((sum, issue) => sum.plus(D(issue.current_balance).mul(issue.unit_price)), D(0)));
      const allocated = collected.get(id) ?? "0.00";
      const totalDeposit = money(issues.reduce((sum, issue) => sum.plus(D(issue.quantity).mul(issue.unit_price)), D(0)));
      // Returned tubes settle only the portion of the issued deposit that cash has not already covered.
      const returnCredit = issues[0]!.active
        ? outstandingDeposit(totalDeposit, D(amount).gt(allocated) ? amount : allocated)
        : "0.00";
      return [id, {
        totalDeposit, amount, allocated, outstanding: outstandingDeposit(amount, allocated),
        returnCredit, settled: money(D(allocated).plus(returnCredit)),
      }] as const;
    }) : []);
    const shipments = shipmentPage.map((issues) => {
      const first = issues[0]!;
      return {
        id: first.document_id, document_id: first.document_id, party_id: first.customer_id,
        party_name: first.customer_name, item_name: first.item_name ?? "", business_date: first.business_date,
        active: first.active, waived: first.waived, revision: first.revision, issues,
        financials: accounts.get(first.document_id),
      };
    });
    const returns = await rows(
      `SELECT r.*,d.id document_id,d.number,d.business_date::text shipment_date,
        COALESCE(d.payload#>>'{snapshots,party,name}',party.name) customer_name,
        COALESCE(d.payload->'snapshots'->('tube'||t.line_index)->>'name',spec.name) spec_name,
        (r.quantity*t.unit_price)::text refund
        FROM tube_returns r JOIN tube_issues t ON t.id=r.issue_id JOIN documents d ON d.id=t.document_id
        JOIN masters party ON party.id=t.customer_id JOIN masters spec ON spec.id=t.spec_id
        WHERE r.business_date BETWEEN $2 AND $1 ${scope} ORDER BY r.business_date DESC`,
      v, c,
    );
    const report = mask(
      {
        data: issuePage.map((issue) => ({
          ...issue,
          ...(priced ? {
            amount: money(D(issue.current_balance).mul(issue.unit_price)),
            shipmentFinancials: accounts.get(issue.document_id),
          } : {}),
        })),
        summary,
        returns,
        shipments: { data: shipments },
        note: "归还按原押金单价计算抵扣，与实际回款分开记录。",
      },
      user,
    );
    return { ...report, total: data.length, shipments: { ...report.shipments, total: byShipment.size } };
  }
  private async shipment(id: string, user: User, c: PoolClient, lock = false) {
    const [doc] = await rows<Document>(
      `SELECT * FROM documents WHERE id=$1 AND kind='shipment'${lock ? " FOR UPDATE" : ""}`, [id], c,
    );
    if (!doc) throw new NotFoundException("发货记录不存在");
    requireYear(user, doc.business_date);
    inScope(user, doc.customer_id, doc.warehouse_id, doc.workshop_id);
    return doc;
  }
  async shipmentDetails(id: string, user: User): Promise<TubeShipmentDetail> {
    permit(user, "tubes:view");
    return readSnapshot(async (c) => {
      const doc = await this.shipment(id, user, c);
      const issues = await rows<{
        id: string; name: string; spec: string | null; line_index: number;
        quantity: number; returned: number; unit_price: string;
      }>(`SELECT t.id,t.quantity,t.line_index,t.unit_price,spec.name,spec.data->>'spec' spec,
          COALESCE(r.quantity,0)::int returned
        FROM tube_issues t JOIN masters spec ON spec.id=t.spec_id
        LEFT JOIN LATERAL (SELECT SUM(quantity) quantity FROM tube_returns WHERE issue_id=t.id) r ON true
        WHERE t.document_id=$1 ORDER BY t.line_index`, [id], c);
      const active = doc.status === "posted";
      const remainingDeposit = active
        ? money(issues.reduce((total, issue) => total.plus(D(issue.unit_price).mul(issue.quantity - issue.returned)), D(0)))
        : "0.00";
      return mask({
        waived: !!doc.payload.tubeDepositWaived,
        revision: doc.payload.warehouseRevision ?? 0,
        deposit: money(issues.reduce((total, issue) => total.plus(D(issue.unit_price).mul(issue.quantity)), D(0))),
        ...(user.permissions.includes("price:view") ? { remainingDeposit } : {}),
        issues: issues.map(({ line_index, name, spec, ...issue }) => {
          const snapshot = doc.payload.snapshots?.[`tube${line_index}`];
          return { ...issue, name: snapshot?.name ?? name, spec: snapshot?.data?.spec ?? spec ?? undefined,
            balance: active ? issue.quantity - issue.returned : 0 };
        }),
      }, user);
    });
  }
  private async account(doc: Document, c: PoolClient) {
    const [totals] = await rows<{ amount: string; allocated: string }>(
      `SELECT COALESCE((
        SELECT sum((t.quantity-COALESCE(r.quantity,0))*t.unit_price) FROM tube_issues t
        LEFT JOIN LATERAL (SELECT sum(quantity) quantity FROM tube_returns WHERE issue_id=t.id) r ON true
        WHERE t.document_id=$1
      ),0)::text amount,
      COALESCE((SELECT sum(amount) FROM tube_deposit_receipts WHERE document_id=$1),0)::text allocated`,
      [doc.id], c,
    );
    const amount = doc.status === "posted" ? money(totals!.amount) : "0.00";
    const allocated = money(totals!.allocated);
    return { amount, allocated, outstanding: outstandingDeposit(amount, allocated) };
  }
  async receipts(id: string, user: User) {
    permit(user, "tubes:view");
    permit(user, "price:view");
    return readSnapshot(async (c) => {
      const doc = await this.shipment(id, user, c);
      const current = await this.account(doc, c);
      const receipts = await rows(
        `SELECT r.id,r.amount::text,r.business_date,r.method,r.reference,r.version,r.created_at,u.name operator
        FROM tube_deposit_receipts r JOIN users u ON u.id=r.created_by WHERE r.document_id=$1
        ORDER BY r.created_at DESC,r.id DESC`, [id], c,
      );
      const changes = await rows(
        `SELECT ch.id,timezone('Asia/Shanghai',ch.created_at)::date::text business_date,ch.before_amount::text,ch.after_amount::text,
          (ch.after_amount-ch.before_amount)::text difference,'更正本次押金回款金额' reason,ch.created_at,u.name operator
        FROM tube_deposit_receipt_changes ch JOIN tube_deposit_receipts r ON r.id=ch.receipt_id
        JOIN users u ON u.id=ch.created_by WHERE r.document_id=$1 ORDER BY ch.created_at DESC,ch.id DESC`,
        [id], c,
      );
      return { current, receipts, changes };
    });
  }
  async addReceipt(id: string, input: z.infer<typeof tubeDepositReceiptInput>, user: User) {
    permitDepositWrite(user);
    return transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`tube.receipt:${user.id}:${input.requestKey}`]);
      const doc = await this.shipment(id, user, c, true);
      const [old] = await rows<DepositReceipt>(
        "SELECT * FROM tube_deposit_receipts WHERE created_by=$1 AND request_key=$2", [user.id, input.requestKey], c,
      );
      if (old) {
        if (old.document_id !== id || !D(old.original_amount).eq(input.amount) ||
            old.business_date !== input.businessDate || old.method !== input.method || old.reference !== input.reason)
          throw new BadRequestException("幂等键内容不一致");
        return { id: old.id };
      }
      if (doc.status !== "posted" || input.businessDate < doc.business_date)
        throw new BadRequestException("请选择有效发货记录，回款日期须为发货业务日期或之后");
      const current = await this.account(doc, c);
      if (D(input.amount).gt(current.outstanding)) throw new BadRequestException("本次回款超过待回押金");
      const [method] = await rows("SELECT id FROM masters WHERE kind='method' AND active AND name=$1", [input.method], c);
      if (!method) throw new BadRequestException("请选择有效的结算方式");
      const [receipt] = await rows<{ id: string }>(
        `INSERT INTO tube_deposit_receipts(document_id,original_amount,amount,business_date,method,reference,created_by,request_key)
        VALUES($1,$2,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [id, input.amount, input.businessDate, input.method, input.reason, user.id, input.requestKey], c,
      );
      await audit(c, user.id, "tube.deposit.receipt", receipt!.id, { documentId: id });
      return { id: receipt!.id };
    });
  }
  async correctReceipt(id: string, receiptId: string, input: z.infer<typeof tubeDepositCorrectionInput>, user: User) {
    permitDepositWrite(user);
    return transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`tube.receipt.correction:${user.id}:${input.requestKey}`]);
      const doc = await this.shipment(id, user, c, true);
      const [receipt] = await rows<DepositReceipt>(
        "SELECT * FROM tube_deposit_receipts WHERE id=$1 AND document_id=$2", [receiptId, id], c,
      );
      if (!receipt) throw new NotFoundException("押金回款记录不存在");
      requireYear(user, receipt.business_date);
      const [old] = await rows<{ id: string; receipt_id: string; version: string; before_amount: string; after_amount: string }>(
        "SELECT * FROM tube_deposit_receipt_changes WHERE created_by=$1 AND request_key=$2", [user.id, input.requestKey], c,
      );
      if (old) {
        if (old.receipt_id !== receiptId || old.version !== input.version || !D(old.after_amount).eq(input.amount))
          throw new BadRequestException("幂等键内容不一致");
        if (D(old.after_amount).lt(old.before_amount)) permit(user, "finance:reverse");
        return { id: old.id };
      }
      if (doc.status !== "posted") throw new BadRequestException("请选择有效发货记录");
      if (receipt.version !== input.version) throw new ConflictException("押金回款已更新，请刷新后重新修改");
      const delta = D(input.amount).minus(receipt.amount);
      if (delta.lt(0)) permit(user, "finance:reverse");
      const current = await this.account(doc, c);
      if (delta.gt(current.outstanding)) throw new BadRequestException("更正后的累计回款超过应收押金");
      const [change] = await rows<{ id: string }>(
        `INSERT INTO tube_deposit_receipt_changes(receipt_id,version,before_amount,after_amount,created_by,request_key)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
        [receiptId, input.version, receipt.amount, input.amount, user.id, input.requestKey], c,
      );
      await c.query("UPDATE tube_deposit_receipts SET amount=$2,version=$3 WHERE id=$1", [receiptId, input.amount, change!.id]);
      await audit(c, user.id, "tube.deposit.correct", receiptId, { documentId: id, changeId: change!.id });
      return { id: change!.id };
    });
  }
  async editShipment(id: string, input: z.infer<typeof tubeShipmentEditInput>, user: User) {
    for (const permission of ["tubes:view", "tubes:edit", "price:view", "price:edit"]) permit(user, permission);
    return transaction(async (c) => {
      const doc = await this.shipment(id, user, c, true);
      if (doc.status !== "posted") throw new BadRequestException("请选择有效发货记录");
      const revision = doc.payload.warehouseRevision ?? 0;
      if (revision !== input.expectedRevision) throw new ConflictException("发货记录已更新，请刷新后重新修改");
      const issues = await rows<TubeIssue>(
        `SELECT t.*,COALESCE(r.quantity,0)::text returned FROM tube_issues t
        LEFT JOIN LATERAL (SELECT sum(quantity) quantity FROM tube_returns WHERE issue_id=t.id) r ON true
        WHERE t.document_id=$1 ORDER BY t.line_index`, [id], c,
      );
      const edits = new Map(input.issues.map((issue) => [issue.id, issue]));
      if (issues.length !== input.issues.length || edits.size !== issues.length)
        throw new BadRequestException("请保留本笔发货的所有筒管规格行");
      let balance = D(0), issued = D(0);
      const tubes = issues.map((original) => {
        const issue = edits.get(original.id);
        if (!issue) throw new BadRequestException("请选择本笔发货的筒管明细");
        const unitPrice = input.waived ? "0" : issue.unitPrice;
        const returned = Number(original.returned);
        if (issue.quantity < returned) throw new BadRequestException("发出数量不能少于已归还数量");
        if (returned > 0 && (!D(unitPrice).eq(original.unit_price) || input.waived !== !!doc.payload.tubeDepositWaived))
          throw new BadRequestException("筒管已有归还记录，须保留原押金单价和免押金状态");
        balance = balance.plus(D(unitPrice).mul(issue.quantity - returned));
        issued = issued.plus(D(unitPrice).mul(issue.quantity));
        return { specId: original.spec_id, quantity: issue.quantity, unitPrice };
      });
      const current = await this.account(doc, c);
      const nextAmount = D(money(balance));
      if (nextAmount.lt(current.amount) && nextAmount.lt(current.allocated))
        throw new BadRequestException("更正后应收押金低于已登记回款，请先核对押金回款");
      for (const [index, issue] of issues.entries()) {
        const tube = tubes[index]!;
        await c.query("UPDATE tube_issues SET quantity=$2,unit_price=$3 WHERE id=$1", [issue.id, tube.quantity, tube.unitPrice]);
      }
      const payload = { ...doc.payload, tubes, tubeDepositWaived: input.waived, deposit: money(issued), warehouseRevision: revision + 1 };
      await c.query("UPDATE documents SET payload=$2 WHERE id=$1", [id, payload]);
      await audit(c, user.id, "tube.shipment.correct", id, {
        before: { tubes: doc.payload.tubes, waived: doc.payload.tubeDepositWaived, deposit: doc.payload.deposit },
        after: { tubes, waived: input.waived, deposit: payload.deposit },
      });
      return { id };
    });
  }
  async return(input: z.infer<typeof tubeReturnInput>, user: User) {
    permit(user, "tubes:post");
    return transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `${user.id}:${input.requestKey}`,
      ]);
      const [old] = await rows<{
        id: string;
        issue_id: string;
        business_date: string;
        quantity: number;
      }>(
        "SELECT * FROM tube_returns WHERE created_by=$1 AND request_key=$2",
        [user.id, input.requestKey],
        c,
      );
      if (old) {
        requireYear(user, old.business_date);
        if (old.issue_id !== input.issueId || old.quantity !== input.quantity)
          throw new BadRequestException("幂等键内容不一致");
        return old;
      }
      const [source] = await rows<{ document_id: string }>(
        "SELECT document_id FROM tube_issues WHERE id=$1",
        [input.issueId],
        c,
      );
      if (!source) throw new NotFoundException();
      await c.query("SELECT id FROM documents WHERE id=$1 FOR UPDATE", [
        source.document_id,
      ]);
      const [issue] = await rows<TubeIssue>("SELECT * FROM tube_issues WHERE id=$1 FOR UPDATE", [input.issueId], c);
      if (!issue) throw new NotFoundException();
      inScope(user, issue.customer_id);
      const doc = await this.documents.get(issue.document_id, user, c);
      if (
        doc.status !== "posted" ||
        input.businessDate < doc.payload.businessDate
      )
        throw new BadRequestException("发出单无效或归还日期早于发出");
      const [used] = await rows<{ n: string }>(
        "SELECT COALESCE(sum(quantity),0)::text n FROM tube_returns WHERE issue_id=$1",
        [issue.id],
        c,
      );
      if (Number(used?.n) + input.quantity > issue.quantity)
        throw new BadRequestException("归还超过在客数量");
      const [r] = await rows<{ id: string }>(
        "INSERT INTO tube_returns(issue_id,quantity,business_date,created_by,request_key) VALUES($1,$2,$3,$4,$5) RETURNING *",
        [
          issue.id,
          input.quantity,
          input.businessDate,
          user.id,
          input.requestKey,
        ],
        c,
      );
      await audit(c, user.id, "tube.return", r!.id);
      return r!;
    });
  }
}
