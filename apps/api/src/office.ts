import { BadRequestException, ConflictException, Inject, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import { z } from "zod";
import { inScope, permit, scopeSql } from "./auth";
import { audit, readSnapshot, rows, transaction } from "./db";
import { nextDictionaryCode, lockDictionaryCodes } from "./dictionaryCodes";
import { D, DocumentsService, master } from "./documents";
import { date, documentInput, type Filters, type Line, type OfficeMovement, type OfficeReturnOption, type OfficeStock, type User, uuid } from "./schema";

const label = z.string().trim().min(1).max(100);
const note = z.string().trim().max(300).optional();
const movement = z.object({ warehouseId: uuid, businessDate: date, quantity: z.number().int().min(1).max(999999999), requestKey: uuid, notes: note });
export const officeMovementInput = z.discriminatedUnion("action", [
  movement.extend({ action: z.literal("add"), name: label, spec: note, unit: label }).strict(),
  movement.extend({ action: z.literal("restock"), itemId: uuid }).strict(),
  movement.extend({ action: z.literal("issue"), itemId: uuid, recipient: label, department: note, purpose: note }).strict(),
  movement.extend({ action: z.literal("return"), itemId: uuid, issueId: uuid }).strict(),
]);
export const officeReturnsFilter = z.object({ itemId: uuid, warehouseId: uuid }).strict();

interface ReturnLine {
  document_id: string;
  business_date: string;
  recipient: string;
  department: string;
  lot_id: string;
  line_index: number;
  remaining: string;
}

function lookup(f: Filters, user: User, withMovementDate = false) {
  const values: unknown[] = [];
  let scope = scopeSql(user, "origin", values);
  for (const key of ["warehouseId", "itemId"] as const) {
    if (f[key]) {
      values.push(f[key]);
      scope += ` AND l.${key === "warehouseId" ? "warehouse_id" : "item_id"}=$${values.length}`;
    }
  }
  if (f.q) {
    values.push(`%${f.q}%`);
    scope += ` AND (item.name ILIKE $${values.length} OR item.data->>'spec' ILIKE $${values.length} OR l.snapshot->>'spec' ILIKE $${values.length})`;
  }
  if (withMovementDate) {
    scope += scopeSql(user, "d", values);
    for (const key of ["start", "end"] as const) {
      if (f[key]) {
        values.push(f[key]);
        scope += ` AND d.business_date${key === "start" ? ">=" : "<="}$${values.length}`;
      }
    }
  }
  return { scope, values };
}

async function page<T extends QueryResultRow>(select: string, orderedBy: string, values: unknown[], f: Filters) {
  return readSnapshot(async (c) => {
    const [count] = await rows<{ n: string }>(`SELECT count(*) n FROM (${select}) records`, values, c);
    const data = await rows<T>(`${select} ORDER BY ${orderedBy} LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, f.pageSize, (f.page - 1) * f.pageSize], c);
    return { data, total: Number(count!.n) };
  });
}

const stockFrom = `FROM lots l JOIN masters item ON item.id=l.item_id
  JOIN masters warehouse ON warehouse.id=l.warehouse_id JOIN documents origin ON origin.id=l.origin_id`;

@Injectable()
export class OfficeService {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

  async list(f: Filters, user: User) {
    permit(user, "office:view");
    const { scope, values } = lookup(f, user);
    return page<OfficeStock>(`SELECT l.item_id,l.warehouse_id,item.name,warehouse.name warehouse,
        COALESCE(NULLIF(item.data->>'spec',''),MAX(NULLIF(l.snapshot->>'spec','—')),'—') spec,
        COALESCE(NULLIF(item.data->>'unit',''),'件') unit,item.active,SUM(l.quantity)::text quantity
      ${stockFrom} WHERE l.category='office' ${scope} GROUP BY l.item_id,l.warehouse_id,item.id,warehouse.id`,
    "item.name,l.item_id,l.warehouse_id", values, f);
  }

  async history(f: Filters, user: User) {
    permit(user, "office:view");
    const { scope, values } = lookup(f, user, true);
    return page<OfficeMovement>(`SELECT d.id document_id,d.kind,d.status,d.business_date::text,l.item_id,item.name,
        warehouse.name warehouse,COALESCE(NULLIF(item.data->>'unit',''),'件') unit,
        ABS(SUM(m.quantity))::text quantity,d.payload->>'recipient' recipient,d.payload->>'department' department,
        d.payload->>'purpose' purpose,d.payload->>'notes' notes
      ${stockFrom} JOIN movements m ON m.lot_id=l.id JOIN documents d ON d.id=m.document_id
      WHERE l.category='office' AND d.kind IN ('office_out','office_return') AND d.status IN ('posted','reversed') ${scope}
      GROUP BY d.id,d.kind,d.status,d.business_date,d.number,d.payload,l.item_id,item.id,warehouse.id`, "d.business_date DESC,d.number DESC,l.item_id", values, f);
  }

  async returnOptions(itemId: string, warehouseId: string, user: User) {
    permit(user, "office:view");
    inScope(user, undefined, warehouseId);
    const lines = await this.returnLines(itemId, warehouseId, user);
    const byIssue = new Map<string, OfficeReturnOption>();
    for (const line of lines) {
      const entry = byIssue.get(line.document_id);
      byIssue.set(line.document_id, {
        id: line.document_id, businessDate: line.business_date, recipient: line.recipient, department: line.department,
        quantity: D(entry?.quantity ?? 0).plus(line.remaining).toString(),
      });
    }
    return [...byIssue.values()];
  }

  private async returnLines(itemId: string, warehouseId: string, user: User, c?: PoolClient, issueId?: string) {
    const values: unknown[] = [itemId, warehouseId];
    let scope = scopeSql(user, "d", values) + scopeSql(user, "origin", values);
    if (issueId) { values.push(issueId); scope += ` AND d.id=$${values.length}`; }
    return rows<ReturnLine>(`SELECT d.id document_id,d.business_date::text,d.payload->>'recipient' recipient,
        COALESCE(d.payload->>'department','') department,m.lot_id,m.line_index,(-m.quantity-COALESCE(r.quantity,0))::text remaining
      FROM movements m JOIN documents d ON d.id=m.document_id JOIN lots l ON l.id=m.lot_id
      JOIN documents origin ON origin.id=l.origin_id
      LEFT JOIN LATERAL (
        SELECT SUM(ret.quantity) quantity FROM documents returned JOIN movements ret ON ret.document_id=returned.id
        WHERE returned.kind='office_return' AND returned.status='posted' AND returned.payload->>'sourceId'=d.id::text
          AND returned.payload->'lines'->ret.line_index->>'sourceLine'=m.line_index::text
      ) r ON true
      WHERE l.category='office' AND l.item_id=$1 AND l.warehouse_id=$2 AND d.kind='office_out' AND d.status='posted'
      AND -m.quantity>COALESCE(r.quantity,0) ${scope} ORDER BY d.business_date DESC,d.number DESC,m.line_index`, values, c);
  }

  async record(input: z.infer<typeof officeMovementInput>, user: User) {
    for (const permission of ["office:view", "office:create", "office:post"]) permit(user, permission);
    if (input.action === "add") permit(user, "dictionary:create");
    inScope(user, undefined, input.warehouseId);
    return transaction(async (c) => {
      const fingerprint = createHash("sha256").update(`office:${JSON.stringify(input)}`).digest("hex");
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${user.id}:${input.requestKey}`]);
      const [old] = await rows<{ id: string; fingerprint: string }>(
        "SELECT id,fingerprint FROM documents WHERE created_by=$1 AND request_key=$2", [user.id, input.requestKey], c,
      );
      if (old) {
        if (old.fingerprint !== fingerprint) throw new ConflictException("幂等键已用于其他内容");
        await this.documents.get(old.id, user, c);
        return { id: old.id };
      }
      const kind = input.action === "issue" ? "office_out" : input.action === "return" ? "office_return" : "office_in";
      let lines: Line[];
      let recipient: string | undefined, department: string | undefined, purpose: string | undefined;
      if (input.action === "issue") {
        const values: unknown[] = [input.itemId, input.warehouseId, input.businessDate, user.lunarYear?.start];
        const scope = scopeSql(user, "origin", values);
        const available = await rows<{ id: string; quantity: string; business_date: string }>(
          `SELECT l.id,l.quantity,origin.business_date::text FROM lots l JOIN documents origin ON origin.id=l.origin_id
          WHERE l.category='office' AND l.item_id=$1 AND l.warehouse_id=$2 AND l.quantity>0 AND origin.business_date BETWEEN $4 AND $3
          AND NOT EXISTS(SELECT 1 FROM movements m WHERE m.lot_id=l.id AND m.business_date>$3) ${scope}
          ORDER BY l.id FOR UPDATE OF l`, values, c,
        );
        available.sort((a, b) => a.business_date.localeCompare(b.business_date));
        lines = this.allocate(input.quantity, available.map((lot) => ({ lotId: lot.id, quantity: lot.quantity })), "领用数量超过所选日期的可用库存");
        ({ recipient, department, purpose } = input);
      } else if (input.action === "return") {
        await this.documents.get(input.issueId, user, c);
        await c.query("SELECT id FROM documents WHERE id=$1 FOR UPDATE", [input.issueId]);
        const available = await this.returnLines(input.itemId, input.warehouseId, user, c, input.issueId);
        lines = this.allocate(input.quantity, available.map((line) => ({ lotId: line.lot_id, sourceLine: line.line_index, quantity: line.remaining })),
          "退回数量超过该笔领用的可退数量");
        recipient = available[0]?.recipient;
        department = available[0]?.department;
      } else {
        let itemId: string, spec: string | undefined;
        if (input.action === "add") {
          await lockDictionaryCodes(c, "office");
          const code = await nextDictionaryCode(c, "office");
          const [item] = await rows<{ id: string }>("INSERT INTO masters(kind,code,name,data) VALUES('office',$1,$2,$3) RETURNING id",
            [code, input.name, { unit: input.unit, spec: input.spec }], c);
          itemId = item!.id;
          spec = input.spec;
          await audit(c, user.id, "dictionary.save", itemId);
        } else {
          const item = await master(c, input.itemId, "office");
          itemId = item.id;
          spec = item.data.spec;
        }
        lines = [{ itemId, spec: spec || "—", batch: input.requestKey, quantity: String(input.quantity), weight: "0", priceUnit: "piece" }];
      }
      const doc = await this.documents.registerOffice(documentInput.parse({
        kind, businessDate: input.businessDate, warehouseId: input.warehouseId, operator: user.name,
        requestKey: input.requestKey, notes: input.notes, recipient, department, purpose, lines,
        sourceId: input.action === "return" ? input.issueId : undefined,
      }), user, c, fingerprint);
      return { id: doc.id };
    });
  }

  private allocate(quantity: number, options: { lotId: string; quantity: string; sourceLine?: number }[], error: string) {
    let remaining = D(quantity);
    const lines: Line[] = [];
    for (const option of options) {
      if (remaining.isZero()) break;
      const take = remaining.lt(option.quantity) ? remaining : D(option.quantity);
      lines.push({ lotId: option.lotId, sourceLine: option.sourceLine, quantity: take.toString(), weight: "0", priceUnit: "piece" });
      remaining = remaining.minus(take);
    }
    if (!remaining.isZero()) throw new ConflictException(error);
    if (lines.length > 100) throw new BadRequestException("本次涉及的库存批次过多，请分次登记");
    return lines;
  }
}
