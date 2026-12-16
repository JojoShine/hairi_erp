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
export const tubeDepositAssignmentInput = z.object({ issueId: uuid, version: uuid }).strict();
export const tubeDepositReceiptInput = z.object({
  issueId: uuid.optional(),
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
  issue_id: string | null;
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
type BalanceRow = Pick<TubeReportIssue, "id" | "quantity" | "unit_price" | "current_balance">;
export function issueAccount(issue: BalanceRow, allocated: string, active: boolean) {
  const amount = money(D(issue.current_balance).mul(issue.unit_price));
  const totalDeposit = money(D(issue.quantity).mul(issue.unit_price));
  // A return can only offset deposit that cash has not already settled on this line.
  const returnCredit = active ? outstandingDeposit(totalDeposit, D(amount).gt(allocated) ? amount : allocated) : "0.00";
  return { totalDeposit, amount, allocated, outstanding: outstandingDeposit(amount, allocated),
    returnCredit, settled: money(D(allocated).plus(returnCredit)) };
}
export function shipmentAccount(lines: ReturnType<typeof issueAccount>[], pending: string) {
  const sum = (key: keyof ReturnType<typeof issueAccount>) => money(lines.reduce((total, line) => total.plus(line[key]), D(0)));
  const allocated = money(D(sum("allocated")).plus(pending));
  const unpaid = sum("outstanding");
  const outstanding = outstandingDeposit(unpaid, pending);
  const totalDeposit = sum("totalDeposit");
  // Until a legacy receipt is assigned, count its cash only once in the shipment totals.
  const returnCredit = outstandingDeposit(sum("returnCredit"), outstandingDeposit(pending, unpaid));
  return { amount: sum("amount"), allocated, outstanding, totalDeposit, returnCredit, settled: money(D(allocated).plus(returnCredit)) };
}
export function issueBalances(ids: string[], active: boolean, c: PoolClient) {
  return rows<BalanceRow & { document_id: string; allocated: string; line_index: number; spec_name: string; spec_detail: string | null }>(
    `SELECT t.document_id,t.id,t.quantity,t.unit_price,t.line_index,spec.name spec_name,spec.data->>'spec' spec_detail,
       CASE WHEN $2 THEN t.quantity-COALESCE((SELECT sum(quantity) FROM tube_returns WHERE issue_id=t.id),0) ELSE 0 END AS current_balance,
       COALESCE((SELECT sum(amount) FROM tube_deposit_receipts WHERE document_id=t.document_id AND issue_id=t.id),0) AS allocated
     FROM tube_issues t JOIN masters spec ON spec.id=t.spec_id WHERE t.document_id=ANY($1::uuid[]) ORDER BY t.document_id,t.line_index`, [ids, active], c,
  );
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
    const visibleIssues = new Set(issuePage.map((issue) => issue.document_id));
    const visibleShipments = [...new Set([
      ...visibleIssues,
      ...shipmentPage.map((issues) => issues[0]!.document_id),
    ])];
    const priced = user.permissions.includes("price:view");
    const collection = priced && visibleShipments.length
      ? await rows<Pick<DepositReceipt, "id" | "document_id" | "issue_id" | "amount" | "version" | "business_date">>(
          `SELECT id,document_id,issue_id,amount,version,business_date FROM tube_deposit_receipts
           WHERE document_id=ANY($1::uuid[]) ORDER BY created_at,id`, [visibleShipments], c,
        )
      : [];
    const collected = new Map<string, string>();
    const pending = new Map<string, string>();
    const pendingReceipts = [];
    for (const receipt of collection) {
      if (receipt.issue_id) {
        collected.set(receipt.issue_id, money(D(collected.get(receipt.issue_id) ?? 0).plus(receipt.amount)));
      } else if (D(receipt.amount).gt(0)) {
        const issues = byShipment.get(receipt.document_id)!;
        pending.set(receipt.document_id, money(D(pending.get(receipt.document_id) ?? 0).plus(receipt.amount)));
        if (visibleIssues.has(receipt.document_id)) {
          pendingReceipts.push({ ...receipt, customer: issues[0]!.customer_name, items: issues[0]!.item_name,
            options: issues.map((issue) => ({ id: issue.id, name: issue.spec_name, quantity: issue.quantity, unitPrice: issue.unit_price })) });
        }
      }
    }
    const issueAccounts = new Map<string, ReturnType<typeof issueAccount>>();
    const accounts = new Map(priced ? visibleShipments.map((id) => {
      const lines = byShipment.get(id)!.map((issue) => {
        const account = issueAccount(issue, collected.get(issue.id) ?? "0.00", issue.active);
        issueAccounts.set(issue.id, account);
        return account;
      });
      return [id, shipmentAccount(lines, pending.get(id) ?? "0.00")] as const;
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
            amount: issueAccounts.get(issue.id)!.amount,
            issueFinancials: issueAccounts.get(issue.id),
            hasReceipts: collected.has(issue.id),
            shipmentFinancials: accounts.get(issue.document_id),
          } : {}),
        })),
        summary,
        returns,
        shipments: { data: shipments },
        ...(priced ? { pendingReceipts } : {}),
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
  private async balances(doc: Document, c: PoolClient) {
    const issues = await issueBalances([doc.id], doc.status === "posted", c);
    const [unassigned] = await rows<{ amount: string }>(
      "SELECT COALESCE(sum(amount),0)::text amount FROM tube_deposit_receipts WHERE document_id=$1 AND issue_id IS NULL", [doc.id], c,
    );
    const lines = new Map(issues.map((issue) => [issue.id, issueAccount(issue, money(issue.allocated), doc.status === "posted")]));
    const pending = unassigned!.amount;
    return { lines, pending, shipment: shipmentAccount([...lines.values()], pending) };
  }
  async receipts(id: string, user: User, issueId?: string) {
    permit(user, "tubes:view");
    permit(user, "price:view");
    return readSnapshot(async (c) => {
      const doc = await this.shipment(id, user, c);
      const balances = await this.balances(doc, c);
      const account = issueId ? balances.lines.get(issueId) : balances.shipment;
      if (!account) throw new BadRequestException("请选择本笔发货的筒管明细");
      const { amount, allocated, outstanding } = account;
      const current = { amount, allocated, outstanding };
      const receipts = await rows(
        `SELECT r.id,r.issue_id,r.amount::text,r.business_date,r.method,r.reference,r.version,r.created_at,u.name operator
        FROM tube_deposit_receipts r JOIN users u ON u.id=r.created_by WHERE r.document_id=$1 AND ($2::uuid IS NULL OR r.issue_id=$2)
        ORDER BY r.created_at DESC,r.id DESC`, [id, issueId], c,
      );
      const changes = await rows(
        `SELECT ch.id,timezone('Asia/Shanghai',ch.created_at)::date::text business_date,ch.before_amount::text,ch.after_amount::text,
          (ch.after_amount-ch.before_amount)::text difference,'更正本次押金回款金额' reason,ch.created_at,u.name operator
        FROM tube_deposit_receipt_changes ch JOIN tube_deposit_receipts r ON r.id=ch.receipt_id
        JOIN users u ON u.id=ch.created_by WHERE r.document_id=$1 AND ($2::uuid IS NULL OR r.issue_id=$2) ORDER BY ch.created_at DESC,ch.id DESC`,
        [id, issueId], c,
      );
      return { current, receipts, changes };
    });
  }
  async addReceipt(id: string, input: z.infer<typeof tubeDepositReceiptInput>, user: User) {
    permitDepositWrite(user);
    return transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`tube.receipt:${user.id}:${input.requestKey}`]);
      const doc = await this.shipment(id, user, c, true);
      const { lines, pending } = await this.balances(doc, c);
      const issueId = input.issueId ?? (lines.size === 1 ? lines.keys().next().value : undefined);
      const current = issueId && lines.get(issueId);
      if (!current) throw new BadRequestException("请选择本笔发货的筒管明细");
      const [old] = await rows<DepositReceipt>(
        "SELECT * FROM tube_deposit_receipts WHERE created_by=$1 AND request_key=$2", [user.id, input.requestKey], c,
      );
      if (old) {
        if (old.document_id !== id || old.issue_id !== issueId || !D(old.original_amount).eq(input.amount) ||
            old.business_date !== input.businessDate || old.method !== input.method || old.reference !== input.reason)
          throw new BadRequestException("幂等键内容不一致");
        return { id: old.id };
      }
      if (doc.status !== "posted" || input.businessDate < doc.business_date)
        throw new BadRequestException("请选择有效发货记录，回款日期须为发货业务日期或之后");
      if (D(pending).gt(0)) throw new BadRequestException("请先确认该出库单的历史押金回款归属");
      if (D(input.amount).gt(current.outstanding)) throw new BadRequestException("本次回款超过待回押金");
      const [method] = await rows("SELECT id FROM masters WHERE kind='method' AND active AND name=$1 FOR KEY SHARE", [input.method], c);
      if (!method) throw new BadRequestException("请选择有效的结算方式");
      const [receipt] = await rows<{ id: string }>(
        `INSERT INTO tube_deposit_receipts(document_id,original_amount,amount,business_date,method,reference,created_by,request_key,issue_id)
        VALUES($1,$2,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [id, input.amount, input.businessDate, input.method, input.reason, user.id, input.requestKey, issueId], c,
      );
      await audit(c, user.id, "tube.deposit.receipt", receipt!.id, { documentId: id, issueId });
      return { id: receipt!.id };
    });
  }
  async assignReceipt(id: string, receiptId: string, input: z.infer<typeof tubeDepositAssignmentInput>, user: User) {
    permitDepositWrite(user);
    return transaction(async (c) => {
      const doc = await this.shipment(id, user, c, true);
      const [receipt] = await rows<DepositReceipt>(
        "SELECT * FROM tube_deposit_receipts WHERE id=$1 AND document_id=$2", [receiptId, id], c,
      );
      if (!receipt) throw new NotFoundException("押金回款记录不存在");
      requireYear(user, receipt.business_date);
      if (receipt.issue_id === input.issueId) return { id: receiptId };
      if (receipt.issue_id || receipt.version !== input.version) throw new ConflictException("回款已更新，请刷新后重试");
      const line = (await this.balances(doc, c)).lines.get(input.issueId);
      if (!line || doc.status !== "posted") throw new BadRequestException("请选择本笔发货的有效筒管明细");
      if (D(receipt.amount).plus(line.allocated).gt(line.totalDeposit))
        throw new BadRequestException("历史回款超过该行总押金，请核对筒管规格");
      await c.query("UPDATE tube_deposit_receipts SET issue_id=$2,version=gen_random_uuid() WHERE id=$1", [receiptId, input.issueId]);
      await audit(c, user.id, "tube.deposit.assign", receiptId, { documentId: id, issueId: input.issueId });
      return { id: receiptId };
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
      const { lines, pending } = await this.balances(doc, c);
      if (delta.gt(0) && D(pending).gt(0)) throw new BadRequestException("请先确认该出库单的历史押金回款归属");
      const current = receipt.issue_id && lines.get(receipt.issue_id);
      if (!current) throw new BadRequestException("请先确认回款所属筒管明细");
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
      const { lines, shipment: current, pending } = await this.balances(doc, c);
      let balance = D(0), issued = D(0);
      const tubes = issues.map((original) => {
        const issue = edits.get(original.id);
        if (!issue) throw new BadRequestException("请选择本笔发货的筒管明细");
        const unitPrice = input.waived ? "0" : issue.unitPrice;
        const returned = Number(original.returned);
        if (issue.quantity < returned) throw new BadRequestException("发出数量不能少于已归还数量");
        if (returned > 0 && (!D(unitPrice).eq(original.unit_price) || input.waived !== !!doc.payload.tubeDepositWaived))
          throw new BadRequestException("筒管已有归还记录，须保留原押金单价和免押金状态");
        const line = lines.get(original.id)!;
        const nextLine = D(money(D(unitPrice).mul(issue.quantity - returned)));
        if (nextLine.lt(line.amount) && nextLine.lt(line.allocated))
          throw new BadRequestException("更正后该行应收押金低于已登记回款，请先核对押金回款");
        balance = balance.plus(nextLine);
        issued = issued.plus(D(unitPrice).mul(issue.quantity));
        return { specId: original.spec_id, quantity: issue.quantity, unitPrice };
      });
      const nextAmount = D(money(balance));
      if (D(pending).gt(0) && nextAmount.lt(current.amount) && nextAmount.lt(current.allocated))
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
