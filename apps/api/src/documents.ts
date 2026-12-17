import { requireYear } from "./lunarYear";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import Decimal from "decimal.js";
import { createHash, randomUUID } from "node:crypto";
import { PoolClient } from "pg";
import { audit, pool, readSnapshot, rows, transaction } from "./db";
import {
  Document,
  DocumentInput,
  Filters,
  Line,
  Lot,
  Master,
  ProductBatch,
  ProductMovementRecord,
  ProductStockTotals,
  InventorySummary,
  RawInventoryLot,
  User,
} from "./schema";
import { inScope, permit, scopeSql } from "./auth";
export const D = (v: Decimal.Value) => new Decimal(v);
export const money = (v: Decimal.Value) =>
  D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
export function shipmentAmount(line: Line, returning = false) {
  if (line.unitPrice === undefined) fail("销售单价必填");
  if (line.priceUnit === "ton") fail("销售单价请使用元/kg");
  // Explicit per-piece prices on legacy invoices and their returns keep their original basis.
  const basis = line.priceUnit === "piece" ? line.quantity : line.weight;
  return money(D(basis).mul(line.unitPrice).mul(returning ? -1 : 1));
}
const namedProductInbound = (kind: string) => kind === "production" || kind === "return_in";
// A posted label alone is insufficient: each original line must have deducted stock.
const registeredRawIssue = `EXISTS(SELECT 1 FROM movements m WHERE m.document_id=d.id)
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(d.payload->'lines') WITH ORDINALITY AS l(line,n)
    WHERE NOT EXISTS(SELECT 1 FROM movements m WHERE m.document_id=d.id AND m.line_index=l.n-1
      AND m.lot_id::text=l.line->>'lotId' AND m.weight=-(l.line->>'weight')::numeric
      AND m.quantity=-(l.line->>'quantity')::numeric AND m.weight<0))`;
function rawLedgerFields(p: DocumentInput) {
  const decimal = (value: string | undefined) =>
    value === undefined ? null : D(value).toString();
  return JSON.stringify({
    date: p.businessDate,
    party: p.customerId,
    warehouse: p.warehouseId,
    workshop: p.workshopId,
    priceFlag: p.priceFlag,
    tubes: p.tubes,
    tubeDepositWaived: !!p.tubeDepositWaived,
    materials: p.materials,
    lines: p.lines.map((line) => ({
      item: line.itemId,
      batch: line.batch,
      spec: line.spec,
      variety: line.variety,
      lotNumber: line.lotNumber,
      grade: line.grade,
      gross: decimal(line.gross),
      tare: decimal(line.tare),
      weight: decimal(line.weight),
      quantity: decimal(line.quantity),
      unitPrice: decimal(line.unitPrice),
      priceUnit: line.priceUnit,
    })),
  });
}
async function lockDraftLots(input: DocumentInput, user: User, c: PoolClient) {
  const ids = [
    ...new Set(input.lines.flatMap((line) => (line.lotId ? [line.lotId] : []))),
  ].sort();
  if (!ids.length) return;
  // Coordinate JSON draft references with corrections replacing unconsumed lots.
  const lots = await rows<{
    id: string;
    warehouse_id: string;
    business_date: string;
    customer_id: string | null;
    workshop_id: string | null;
  }>(
    "SELECT l.id,l.warehouse_id,origin.business_date,origin.customer_id,origin.workshop_id FROM lots l JOIN documents origin ON origin.id=l.origin_id WHERE l.id=ANY($1::uuid[]) ORDER BY l.id FOR KEY SHARE OF l",
    [ids],
    c,
  );
  if (lots.length !== ids.length) fail("所选库存批次已变更，请重新选择");
  for (const lot of lots) {
    requireYear(user, lot.business_date);
    inScope(user, lot.customer_id, lot.warehouse_id, lot.workshop_id);
    if (lot.warehouse_id !== input.warehouseId)
      fail("所选库存批次不属于本单仓库");
  }
}
async function resolveDocumentReferences(
  documents: Document[],
  client: typeof pool | PoolClient,
  user: User,
) {
  const missing: { doc: Document; key: string; id: string }[] = [];
  for (const doc of documents) {
    const kind = doc.kind === "reversal" ? doc.payload.kind : doc.kind;
    if (doc.kind !== "raw_in" && !["production", "opening", "return_in", "shipment", "shipment_return"].includes(kind)) continue;
    const p = doc.payload;
    const references: [string, string | undefined][] = [
      ["warehouse", p.warehouseId],
      ["party", p.customerId],
      ["receiver", p.receiverId],
      ["logistics", p.logisticsId],
      ["salesperson", p.salespersonId],
      ["workshop", p.workshopId],
      ...p.lines.map((line, index): [string, string | undefined] => [
        `item${index}`,
        line.itemId,
      ]),
    ];
    if (kind === "production") {
      references.push(["workshop", p.workshopId]);
      if (user.permissions.includes("raw:view")) {
        doc.raw_materials = (p.rawMaterialIds ?? []).map(() => null);
        for (const [index, id] of (p.rawMaterialIds ?? []).entries())
          missing.push({ doc, key: `rawMaterial${index}`, id });
      }
    }
    for (const [key, id] of references)
      if (id && !p.snapshots?.[key]) missing.push({ doc, key, id });
  }
  const production = documents.filter((doc) =>
    (doc.kind === "reversal" ? doc.payload.kind : doc.kind) === "production");
  const legacy = production.filter((doc) => doc.payload.lines.some((line) => !line.itemName));
  if (legacy.length) {
    const stock = await rows<{ document_id: string; line_index: number; item_id: string; snapshot: { name?: string } }>(
      "SELECT m.document_id,m.line_index,l.item_id,l.snapshot FROM movements m JOIN lots l ON l.id=m.lot_id WHERE m.document_id=ANY($1::uuid[]) AND l.category='product'",
      [legacy.map((doc) => doc.id)], client,
    );
    const byId = new Map(legacy.map((doc) => [doc.id, doc]));
    for (const record of stock) {
      const doc = byId.get(record.document_id);
      if (doc && doc.payload.lines[record.line_index]?.itemId === record.item_id &&
          typeof record.snapshot.name === "string" && record.snapshot.name.trim()) {
        doc.production_item_names ??= doc.payload.lines.map(() => null);
        doc.production_item_names[record.line_index] = record.snapshot.name;
      }
    }
  }
  const sourceIds = [...new Set(production.flatMap((doc) =>
    doc.payload.materials.map((m) => m.issueId)))];
  if (sourceIds.length && user.permissions.includes("raw:view")) {
    const values: unknown[] = [sourceIds];
    const scope = scopeSql(user, "d", values);
    const sources = await rows<Document>(
      `SELECT d.* FROM documents d WHERE d.kind='raw_out' AND d.id=ANY($1::uuid[]) ${scope}`,
      values, client,
    );
    const byId = new Map(sources.map((source) => [source.id, source]));
    for (const doc of production)
      doc.material_sources = doc.payload.materials.map((m) => byId.get(m.issueId) ?? null);
  }
  if (!missing.length) return;
  const masters = await rows<Master>(
    "SELECT * FROM masters WHERE id=ANY($1::uuid[])",
    [[...new Set(missing.map((entry) => entry.id))]],
    client,
  );
  const byId = new Map(masters.map((master) => [master.id, master]));
  for (const { doc, key, id } of missing) {
    const value = byId.get(id);
    if (key.startsWith("rawMaterial")) {
      if (value?.kind === "raw" && doc.raw_materials)
        doc.raw_materials[Number(key.slice(11))] = value;
      continue;
    }
    if (value) {
      doc.payload.snapshots ??= {};
      doc.payload.snapshots[key] = value;
    }
  }
}
export function moduleFor(kind: string) {
  return kind.startsWith("raw")
    ? "raw"
    : kind.startsWith("office")
      ? "office"
      : "warehouse";
}
function fail(message: string): never {
  throw new BadRequestException(message);
}
async function checkFreightPayment(c: PoolClient, doc: Document,
  next?: Pick<DocumentInput, "logisticsId" | "freightAmount" | "freightMethod">) {
  if (doc.kind !== "shipment" || doc.payload.freightMethod !== "prepaid") return;
  if (next && next.logisticsId === doc.payload.logisticsId && next.freightMethod === "prepaid"
    && D(next.freightAmount ?? 0).eq(doc.payload.freightAmount ?? 0)) return;
  if ((await rows(`SELECT 1 FROM freight_payment_lines l JOIN freight_payments p ON p.id=l.payment_id
    WHERE l.document_id=$1 AND p.voided_at IS NULL LIMIT 1`, [doc.id], c)).length)
    fail("该发货已有物流付款，请先在物流管理撤销对应付款，再修改运费、承运商或撤销发货");
}
export function mask<T>(value: T, user: User): T {
  if (user.permissions.includes("price:view")) return value;
  return JSON.parse(
    JSON.stringify(value, (key, v: unknown) =>
      /^(unitPrice|normalizedUnitPrice|unit_price|referencePrice|freightAmount|total|deposit|amount|allocated|paid|unallocated|refund|sales|purchase|money|priceFlag)$/.test(
        key,
      )
        ? undefined
        : v,
    ),
  ) as T;
}
export async function master(
  client: PoolClient,
  id: string | undefined,
  kind: string,
  lock = false,
) {
  if (!id) fail(`请选择 ${kind} 档案`);
  const [m] = await rows<Master>(
    `SELECT * FROM masters WHERE id=$1 AND kind=$2 AND active${lock ? " FOR SHARE" : ""}`,
    [id, kind],
    client,
  );
  if (!m) fail(lock && kind === "product"
    ? "成品档案不存在或已停用，请联系档案管理员或更正未入库草稿的货品名称"
    : `档案不可用: ${kind}`);
  return m;
}
@Injectable()
export class DocumentsService {
  async get(id: string, user: User, client: typeof pool | PoolClient = pool) {
    const [doc] = await rows<Document>(
      "SELECT d.*,u.name created_by_name FROM documents d LEFT JOIN users u ON u.id=d.created_by WHERE d.id=$1",
      [id],
      client,
    );
    if (!doc) throw new NotFoundException("单据不存在");
    requireYear(user, doc.business_date);
    permit(
      user,
      `${moduleFor(doc.kind === "reversal" ? doc.payload.kind : doc.kind)}:view`,
    );
    inScope(user, doc.customer_id, doc.warehouse_id, doc.workshop_id);
    await resolveDocumentReferences([doc], client, user);
    return doc;
  }
  async list(f: Filters, user: User, registeredIssuesOnly = false) {
    const values: unknown[] = [];
    let where = "WHERE true";
    where += scopeSql(user, "d", values);
    if (registeredIssuesOnly) where += ` AND (${registeredRawIssue})`;
    if (f.kind) {
      permit(user, `${moduleFor(f.kind)}:view`);
      values.push(f.kind);
      where += ` AND d.kind=$${values.length}`;
    } else {
      const kinds = [
        "raw_in",
        "raw_out",
        "raw_return",
        "production",
        "opening",
        "return_in",
        "shipment",
        "shipment_return",
        "office_in",
        "office_out",
        "office_return",
      ].filter((k) => user.permissions.includes(`${moduleFor(k)}:view`));
      values.push(kinds);
      where += ` AND (d.kind=ANY($${values.length}::text[]) OR (d.kind='reversal' AND d.payload->>'kind'=ANY($${values.length}::text[])))`;
    }
    for (const [key, column] of [
      ["start", "business_date >="],
      ["end", "business_date <="],
      ["customerId", "customer_id ="],
      ["warehouseId", "warehouse_id ="],
      ["workshopId", "workshop_id ="],
      ["status", "status ="],
    ] as const) {
      if (f[key]) {
        values.push(f[key]);
        where += ` AND d.${column} $${values.length}`;
      }
    }
    if (f.q) {
      values.push(`%${f.q}%`);
      where += ` AND (d.number::text ILIKE $${values.length} OR d.payload::text ILIKE $${values.length})`;
    }
    const [count] = await rows<{ total: string }>(
      `SELECT count(*) total FROM documents d ${where}`,
      values,
    );
    values.push(f.pageSize, (f.page - 1) * f.pageSize);
    const data = await rows<Document>(
      `SELECT d.* FROM documents d ${where} ORDER BY d.number ${f.sort} LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    await resolveDocumentReferences(data, pool, user);
    for (const doc of data) {
      if (doc.kind !== "raw_in") continue;
      doc.raw_summary = {
        itemNames: [
          ...new Set(
            doc.payload.lines.flatMap((_, index) => {
              const item = doc.payload.snapshots?.[`item${index}`];
              return item ? [item.name] : [];
            }),
          ),
        ],
        batches: [
          ...new Set(
            doc.payload.lines.flatMap((line) =>
              line.batch ? [line.batch] : [],
            ),
          ),
        ],
        netWeight: doc.payload.lines
          .reduce((sum, line) => sum.plus(line.weight), D(0))
          .toFixed(3),
      };
    }
    return { data: mask(data, user), total: Number(count?.total ?? 0) };
  }
  async save(input: DocumentInput, user: User, id?: string) {
    return transaction((c) => this.saveWithinTransaction(input, user, c, id));
  }
  async registerOffice(input: DocumentInput, user: User, c: PoolClient, fingerprint: string) {
    if (!["office_in", "office_out", "office_return"].includes(input.kind))
      fail("此入口仅用于办公物料");
    permit(user, "office:post");
    const doc = await this.saveWithinTransaction(input, user, c, undefined, true, fingerprint);
    return this.postWithinTransaction(doc.id, user, c);
  }
  async saveWarehouse(input: DocumentInput, user: User, id?: string) {
    if (!["production", "opening", "return_in", "shipment", "shipment_return"].includes(input.kind))
      fail("此保存入口仅用于成品仓储");
    permit(user, "warehouse:view");
    permit(user, "warehouse:post");
    permit(user, `warehouse:${id ? "edit" : "create"}`);
    return transaction(async (c) => {
      if (id) {
        await this.get(id, user, c);
        const [doc] = await rows<Document & { fingerprint: string }>(
          "SELECT * FROM documents WHERE id=$1 FOR UPDATE", [id], c,
        );
        if (!doc || doc.kind !== input.kind) fail("单据类型不符");
        const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
        if (doc.status === "posted" && doc.fingerprint === fingerprint)
          return mask(await this.get(id, user, c), user);
        this.checkWarehouseRevision(doc, input.expectedRevision);
        if (doc.status === "posted") return this.correctWarehouse(input, doc, user, c);
      }
      const doc = await this.saveWithinTransaction(input, user, c, id, true);
      if (doc.status === "draft") {
        const payload = { ...doc.payload,
          warehouseRevision: (doc.payload.warehouseRevision ?? 0) + 1,
          ...(input.kind === "shipment" ? { fulfillment: { state: "pending" as const } } : {}),
        };
        await c.query("UPDATE documents SET payload=$2 WHERE id=$1", [doc.id, payload]);
      }
      return this.postWithinTransaction(doc.id, user, c);
    });
  }
  private checkWarehouseRevision(doc: Document, revision: number | undefined) {
    if (revision === undefined || revision !== (doc.payload.warehouseRevision ?? 0))
      throw new ConflictException("记录已更新或缺少版本，请刷新后重新核对");
  }
  private normalizeTubeDeposit(input: DocumentInput, user: User, original?: Document): DocumentInput {
    if (input.kind !== "shipment") {
      if (input.tubeDepositWaived !== undefined) fail("免押金仅适用于销售出库");
      return input;
    }
    const waived = input.tubeDepositWaived ?? original?.payload.tubeDepositWaived;
    if (!!waived !== !!original?.payload.tubeDepositWaived) permit(user, "price:edit");
    return { ...input, ...(waived === undefined ? {} : { tubeDepositWaived: waived }),
      tubes: waived ? input.tubes.map((tube) => ({ ...tube, unitPrice: "0" })) : input.tubes,
    };
  }
  private async checkWarehouseDependencies(doc: Document, c: PoolClient) {
    const charges = await rows<{ id: string; confirmed: boolean }>(
      "SELECT id,confirmed FROM charges WHERE document_id=$1 ORDER BY id FOR UPDATE", [doc.id], c,
    );
    if (charges.some((charge) => charge.confirmed))
      fail("货款已由财务确认，请先处理财务确认，当前记录未改变");
    const [dependent] = await rows<{ n: string }>(
      `SELECT (SELECT count(*) FROM allocations WHERE charge_id=ANY($2::uuid[]))
        +(SELECT count(*) FROM documents WHERE status IN ('draft','posted') AND payload->>'sourceId'=$1::uuid::text)
        +(SELECT count(*) FROM tube_returns r JOIN tube_issues t ON t.id=r.issue_id WHERE t.document_id=$1) n`,
      [doc.id, charges.map((charge) => charge.id)], c,
    );
    if (Number(dependent?.n)) fail("已有退货、核销或筒管归还记录，请先处理下游业务，当前记录未改变");
  }
  private async correctWarehouse(input: DocumentInput, doc: Document, user: User, c: PoolClient) {
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    if (input.kind === "shipment_return") fail("客户退货保留原关联，请撤销后重新登记");
    if (input.requestKey !== doc.payload.requestKey) fail("不能更改单据标识");
    inScope(user, input.customerId, input.warehouseId, input.workshopId);
    if (input.warehouseId !== doc.warehouse_id || input.businessDate !== doc.business_date)
      fail("已登记记录不能移动仓库或业务日期，请撤销后重新登记");
    if (input.lines.length !== doc.payload.lines.length)
      fail("已登记记录须保留原明细行；组合出库按整单更正，不可增删批次行");
    if (!namedProductInbound(input.kind) && input.lines.some((line) => line.itemName !== undefined))
      fail("仅生产入库和退货入库可手填货品名称");
    if (input.kind !== "shipment" && input.lines.some((line) => line.lotId || line.sourceLine !== undefined))
      fail("入库不能关联已有库存明细");
    if (input.sourceId !== doc.payload.sourceId ||
        JSON.stringify(input.materials) !== JSON.stringify(doc.payload.materials))
      fail("已登记记录不能改动原料用量或退货来源关联");
    if (doc.payload.materials.length && input.workshopId !== doc.workshop_id)
      fail("已关联领料的生产入库不能更换车间");
    if (input.returnShipmentId !== doc.payload.returnShipmentId)
      await this.validateReturnShipment(input.returnShipmentId, user, c);
    await this.validateRawMaterials(input, user, c);
    input = await this.resolveInboundItems(input, user, c, doc);
    input = this.normalizeTubeDeposit(input, user, doc);
    const priced = user.permissions.includes("price:edit") && user.permissions.includes("price:view");
    if (!priced && input.freightAmount !== undefined && input.freightAmount !== doc.payload.freightAmount)
      fail("无价格编辑权限");
    if (!priced && doc.payload.freightAmount !== undefined && input.logisticsId !== doc.payload.logisticsId)
      fail("已登记物流费用，请由有价格权限的人员更换承运商");
    const corrected: DocumentInput = { ...input,
      ...(input.kind === "return_in" ? { returnShipmentId: input.returnShipmentId } : {}),
      customerId: input.customerId, workshopId: input.workshopId, salespersonId: input.salespersonId,
      logisticsId: input.logisticsId, waybill: input.waybill, vehicle: input.vehicle, orderNumber: input.orderNumber,
      freightMethod: input.freightMethod,
      freightAmount: priced ? input.freightAmount : doc.payload.freightAmount,
      priceFlag: priced ? input.priceFlag : doc.payload.priceFlag,
      tubes: input.tubes.map((tube, index) => ({ ...tube,
        unitPrice: input.tubeDepositWaived ? "0" : priced ? tube.unitPrice
          : doc.payload.tubes[index]?.specId === tube.specId ? doc.payload.tubes[index]!.unitPrice : tube.unitPrice,
      })),
      lines: input.lines.map((line, index) => {
        const old = doc.payload.lines[index]!;
        if (doc.kind === "shipment" && old.priceUnit !== line.priceUnit) fail("已登记的出库单不能更换计价单位");
        if (!priced && line.unitPrice !== undefined && line.unitPrice !== old.unitPrice)
          fail("无价格编辑权限");
        return { ...line, unitPrice: priced ? line.unitPrice : old.unitPrice };
      }),
    };
    const ledgerChanged = rawLedgerFields(corrected) !== rawLedgerFields(doc.payload) ||
      corrected.lines.some((line, index) => line.lotId !== doc.payload.lines[index]?.lotId);
    if (doc.kind === "shipment") {
      await checkFreightPayment(c, doc, corrected);
      const partyChanged = (corrected.customerId ?? null) !== doc.customer_id;
      const tubesChanged = !!corrected.tubeDepositWaived !== !!doc.payload.tubeDepositWaived ||
        corrected.tubes.length !== doc.payload.tubes.length || corrected.tubes.some((tube, index) => {
          const original = doc.payload.tubes[index];
          return !original || tube.specId !== original.specId || tube.quantity !== original.quantity ||
            !D(tube.unitPrice).eq(original.unitPrice);
        });
      if ((partyChanged || tubesChanged) && (await rows(
        "SELECT 1 FROM tube_deposit_receipts WHERE document_id=$1 LIMIT 1", [doc.id], c,
      )).length) fail("该发货已有押金回款记录，请在筒管管理更正筒管明细；客户须保留");
    }
    const snapshots = { ...doc.payload.snapshots };
    for (const [id, key, kind] of [
      [corrected.customerId, "party", "customer"], [corrected.workshopId, "workshop", "workshop"],
      [corrected.salespersonId, "salesperson", "salesperson"], [corrected.logisticsId, "logistics", "logistics"],
    ] as const) {
      if (id && snapshots[key]?.id === id) continue;
      if (id) snapshots[key] = await master(c, id, kind);
      else delete snapshots[key];
    }
    if (corrected.kind === "production" && !corrected.workshopId) fail("请选择车间");
    if (!corrected.actualTime) fail("请填写实际时间");
    if (corrected.kind === "shipment" && !corrected.customerId) fail("请选择采购客户");
    let total = D(doc.payload.total ?? 0), deposit = D(doc.payload.deposit ?? 0);
    if (ledgerChanged) {
      await this.checkWarehouseDependencies(doc, c);
      const movements = await rows<{ lot_id: string; line_index: number; quantity: string; weight: string }>(
        "SELECT * FROM movements WHERE document_id=$1 ORDER BY line_index", [doc.id], c,
      );
      if (movements.length !== corrected.lines.length) fail("历史库存流水不完整，请核对后处理");
      const lots = await rows<Lot>(
        "SELECT * FROM lots WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [[...new Set(movements.map((movement) => movement.lot_id))]], c,
      );
      const byId = new Map(lots.map((lot) => [lot.id, lot]));
      const balances = new Map(lots.map((lot) => [lot.id, { quantity: D(lot.quantity), weight: D(lot.weight) }]));
      total = D(0);
      for (const [index, line] of corrected.lines.entries()) {
        const movement = movements.find((movement) => movement.line_index === index);
        const lot = movement && byId.get(movement.lot_id);
        if (!movement || !lot) fail("库存流水与原批次不符");
        const old = doc.payload.lines[index]!;
        if (corrected.kind === "shipment" && line.lotId !== lot.id)
          fail("出库更正须保留原库存批次；更换批次请撤销后重新登记");
        if (!D(line.quantity).isInteger() || D(line.quantity).lte(0) || D(line.weight).lte(0))
          fail("成品件数须为正整数，净重须大于零");
        if (line.gross !== undefined && line.tare !== undefined &&
            !D(line.gross).minus(line.tare).eq(line.weight)) fail("净重须等于毛重减皮重");
        const sign = corrected.kind === "shipment" ? -1 : 1;
        const balance = balances.get(lot.id)!;
        balance.quantity = balance.quantity.plus(D(line.quantity).mul(sign).minus(movement.quantity));
        balance.weight = balance.weight.plus(D(line.weight).mul(sign).minus(movement.weight));
        const identityChanged = (["itemId", "itemName", "batch", "spec", "variety", "grade", "lotNumber"] as const).some(
          (key) => line[key] !== old[key]);
        if (sign > 0 && identityChanged) {
          const [used] = await rows<{ n: string }>(
            `SELECT (SELECT count(*) FROM movements WHERE lot_id=$1 AND document_id<>$2)
              +(SELECT count(*) FROM documents d WHERE d.id<>$2 AND EXISTS(
                SELECT 1 FROM jsonb_array_elements(d.payload->'lines') line WHERE line->>'lotId'=$1::uuid::text)) n`,
            [lot.id, doc.id], c,
          );
          if (Number(used?.n)) fail("该入库批次已有出库、退货或外链，不能更改货品和批次身份；可按实际余量更正件数和净重");
          const item = await master(c, line.itemId, "product");
          if (!line.batch || !line.spec) fail("批次和规格必填");
          snapshots[`item${index}`] = { ...item, name: line.itemName ?? item.name };
          await c.query("UPDATE lots SET item_id=$2,batch=$3,snapshot=$4 WHERE id=$1",
            [lot.id, item.id, line.batch, { ...line, name: line.itemName ?? item.name }]);
        }
        if (sign > 0 && !identityChanged)
          await c.query("UPDATE lots SET snapshot=$2 WHERE id=$1", [lot.id, { ...lot.snapshot, ...line }]);
        if (sign < 0) {
          // Stored lot identity and prices remain authoritative; only actual amounts are edited here.
          Object.assign(line, { itemId: old.itemId, batch: old.batch, spec: old.spec,
            variety: old.variety, grade: old.grade, lotNumber: old.lotNumber });
          const amount = shipmentAmount(line);
          total = total.plus(amount);
          await c.query("UPDATE charges SET amount=$3,party_id=$4 WHERE document_id=$1 AND line_index=$2",
            [doc.id, index, amount, corrected.customerId]);
        }
        await c.query("UPDATE movements SET quantity=$3,weight=$4 WHERE document_id=$1 AND line_index=$2",
          [doc.id, index, D(line.quantity).mul(sign).toString(), D(line.weight).mul(sign).toString()]);
      }
      for (const [id, balance] of balances) {
        if (balance.quantity.lt(0) || balance.weight.lt(0))
          throw new ConflictException("更正后库存件数或净重不足，整单未保存");
        await c.query("UPDATE lots SET quantity=$2,weight=$3 WHERE id=$1",
          [id, balance.quantity.toString(), balance.weight.toString()]);
      }
      const [negativeHistory] = await rows(
        `SELECT lot_id FROM (SELECT lot_id,
          sum(sum(quantity)) OVER(PARTITION BY lot_id ORDER BY business_date) quantity,
          sum(sum(weight)) OVER(PARTITION BY lot_id ORDER BY business_date) weight
          FROM movements WHERE lot_id=ANY($1::uuid[]) GROUP BY lot_id,business_date) balances
          WHERE quantity<0 OR weight<0 LIMIT 1`, [lots.map((lot) => lot.id)], c,
      );
      if (negativeHistory) fail("更正会导致历史业务日库存不足，整单未保存");
      if (corrected.tubes.length !== doc.payload.tubes.length || corrected.tubes.some(
        (tube, index) => tube.specId !== doc.payload.tubes[index]?.specId))
        fail("已登记筒管须保留原规格行；增删规格请撤销后重新登记");
      deposit = D(0);
      for (const [index, tube] of corrected.tubes.entries()) {
        await master(c, tube.specId, "tube");
        deposit = deposit.plus(D(tube.unitPrice).mul(tube.quantity));
        await c.query("UPDATE tube_issues SET customer_id=$3,quantity=$4,unit_price=$5 WHERE document_id=$1 AND line_index=$2",
          [doc.id, index, corrected.customerId, tube.quantity, tube.unitPrice]);
      }
    }
    const reviewChanged = JSON.stringify({ customer: corrected.customerId, salesperson: corrected.salespersonId,
      lines: corrected.lines, actualTime: corrected.actualTime, logistics: corrected.logisticsId,
      freightAmount: corrected.freightAmount, freightMethod: corrected.freightMethod,
      waybill: corrected.waybill, vehicle: corrected.vehicle }) !== JSON.stringify({
      customer: doc.payload.customerId, salesperson: doc.payload.salespersonId, lines: doc.payload.lines,
      actualTime: doc.payload.actualTime, logistics: doc.payload.logisticsId,
      freightAmount: doc.payload.freightAmount, freightMethod: doc.payload.freightMethod, waybill: doc.payload.waybill, vehicle: doc.payload.vehicle });
    const payload: Document["payload"] = { ...doc.payload, ...corrected, snapshots,
      total: money(total), deposit: money(deposit), warehouseRevision: (doc.payload.warehouseRevision ?? 0) + 1,
      ...(doc.kind === "shipment" && reviewChanged ? { fulfillment: { ...doc.payload.fulfillment, state: "needs_review" } } : {}),
    };
    await c.query("UPDATE documents SET customer_id=$2,workshop_id=$3,payload=$4,fingerprint=$5 WHERE id=$1",
      [doc.id, corrected.customerId ?? null, corrected.workshopId ?? null, payload,
        fingerprint]);
    // Keep the original document, lot, movement, charge and tube IDs; the full before/after is permanent audit history.
    await audit(c, user.id, "warehouse.correct", doc.id, { before: doc.payload, after: payload, ledgerChanged });
    return mask(await this.get(doc.id, user, c), user);
  }
  async verifyShipment(id: string, input: Pick<DocumentInput, "waybill" | "vehicle" | "freightAmount" | "freightMethod"> & { logisticsId: string; expectedRevision: number }, user: User) {
    permit(user, "warehouse:edit");
    permit(user, "warehouse:post");
    if (!input.waybill?.trim() && !input.vehicle?.trim()) fail("请填写运单号或运输车牌");
    return transaction(async (c) => {
      await this.get(id, user, c);
      const [doc] = await rows<Document>("SELECT * FROM documents WHERE id=$1 FOR UPDATE", [id], c);
      if (!doc || doc.kind !== "shipment" || doc.status !== "posted") fail("请选择已保存且有效的具体出库记录，不能直接对库存确认发货");
      const [registered] = await rows(
        `SELECT d.id FROM documents d WHERE d.id=$1 AND NOT EXISTS(
          SELECT 1 FROM jsonb_array_elements(d.payload->'lines') WITH ORDINALITY l(line,n)
          WHERE NOT EXISTS(SELECT 1 FROM movements m WHERE m.document_id=d.id AND m.line_index=l.n-1
            AND m.lot_id::text=l.line->>'lotId' AND m.quantity=-(l.line->>'quantity')::numeric AND m.weight=-(l.line->>'weight')::numeric))`,
        [id], c,
      );
      if (!registered) fail("历史出库库存流水不完整，请先核对实际出库，不能直接确认发货");
      if (input.freightAmount !== undefined) permit(user, "price:edit");
      if (doc.payload.freightAmount !== undefined && input.logisticsId !== doc.payload.logisticsId) permit(user, "price:edit");
      const freightAmount = input.freightAmount ?? doc.payload.freightAmount;
      const freightMethod = input.freightMethod ?? doc.payload.freightMethod;
      if (doc.payload.fulfillment?.state === "verified" && doc.payload.logisticsId === input.logisticsId &&
          doc.payload.freightAmount === freightAmount && doc.payload.freightMethod === freightMethod &&
          (doc.payload.waybill ?? "") === (input.waybill ?? "") && (doc.payload.vehicle ?? "") === (input.vehicle ?? ""))
        return mask(doc, user);
      this.checkWarehouseRevision(doc, input.expectedRevision);
      if (doc.payload.fulfillment?.state === "verified") fail("记录已核验，请通过修改更正后重新核验");
      await checkFreightPayment(c, doc, { logisticsId: input.logisticsId, freightAmount, freightMethod });
      const logistics = await master(c, input.logisticsId, "logistics");
      const payload: Document["payload"] = { ...doc.payload, logisticsId: input.logisticsId,
        waybill: input.waybill, vehicle: input.vehicle, freightAmount, freightMethod,
        snapshots: { ...doc.payload.snapshots, logistics }, warehouseRevision: (doc.payload.warehouseRevision ?? 0) + 1,
        fulfillment: { state: "verified", verifiedBy: user.id, verifiedName: user.name, verifiedAt: new Date().toISOString() },
      };
      await c.query("UPDATE documents SET payload=$2 WHERE id=$1", [id, payload]);
      await audit(c, user.id, "warehouse.shipment.verify", id, { before: doc.payload, after: payload });
      return mask(await this.get(id, user, c), user);
    });
  }
  async saveProduction(input: DocumentInput, user: User, id?: string) {
    if (input.kind !== "production") fail("此保存入口仅用于生产入库");
    permit(user, "warehouse:post");
    return transaction(async (c) => {
      const doc = await this.saveWithinTransaction(input, user, c, id, true);
      return this.postWithinTransaction(doc.id, user, c);
    });
  }
  async saveRawOut(input: DocumentInput, user: User, id?: string) {
    if (input.kind !== "raw_out") fail("此保存入口仅用于车间领料");
    permit(user, "raw:post");
    return transaction(async (c) => {
      const doc = await this.saveWithinTransaction(input, user, c, id, true);
      return this.postWithinTransaction(doc.id, user, c);
    });
  }
  async saveRawReturn(input: DocumentInput, user: User, id?: string) {
    if (input.kind !== "raw_return") fail("此保存入口仅用于领料退回");
    permit(user, "raw:post");
    return transaction(async (c) => {
      const doc = await this.saveWithinTransaction(input, user, c, id, true);
      return this.postWithinTransaction(doc.id, user, c);
    });
  }
  async rawReturnSources(f: Filters, user: User) {
    return this.list({ ...f, kind: "raw_out", status: "posted" }, user, true);
  }
  private async validateRawReturnSource(source: Document, c: typeof pool | PoolClient) {
    if (source.kind !== "raw_out" || source.status !== "posted")
      fail("请选择有效且已登记扣库的原领料记录");
    const [registered] = await rows(
      `SELECT d.id FROM documents d WHERE d.id=$1 AND (${registeredRawIssue})`,
      [source.id], c,
    );
    if (!registered) fail("原领料尚未登记扣库，不能退回");
  }
  async rawReturnLines(id: string, user: User) {
    const source = await this.get(id, user);
    await this.validateRawReturnSource(source, pool);
    const returned = await rows<{ source_line: string; weight: string; quantity: string }>(
      `SELECT d.payload->'lines'->m.line_index->>'sourceLine' source_line,
        sum(m.weight)::text weight,sum(m.quantity)::text quantity
       FROM movements m JOIN documents d ON d.id=m.document_id
       WHERE d.kind='raw_return' AND d.status='posted' AND d.payload->>'sourceId'=$1
       GROUP BY source_line`, [id],
    );
    const linked = await rows<{ issue_line: number; weight: string }>(
      `SELECT ml.issue_line,sum(ml.weight)::text weight FROM material_links ml
       JOIN documents d ON d.id=ml.production_id WHERE ml.issue_id=$1 AND d.status='posted'
       GROUP BY ml.issue_line`, [id],
    );
    return mask({ source, lines: source.payload.lines.map((line, sourceLine) => {
      const prior = returned.find((r) => r.source_line === String(sourceLine));
      return { ...line, sourceLine,
        returnedWeight: prior?.weight ?? "0", returnedQuantity: prior?.quantity ?? "0",
        remainingWeight: D(line.weight).minus(prior?.weight ?? 0)
          .minus(linked.find((r) => r.issue_line === sourceLine)?.weight ?? 0).toString(),
        remainingQuantity: D(line.quantity).minus(prior?.quantity ?? 0).toString(),
      };
    }) }, user);
  }
  private async saveWithinTransaction(
    input: DocumentInput,
    user: User,
    c: PoolClient,
    id?: string,
    registerStock = false,
    intentFingerprint?: string,
  ) {
    permit(user, `${moduleFor(input.kind)}:${id ? "edit" : "create"}`);
    inScope(user, input.customerId, input.warehouseId, input.workshopId);
    if (input.kind !== "shipment" && input.tubeDepositWaived !== undefined) fail("免押金仅适用于销售出库");
    if (!namedProductInbound(input.kind) && input.lines.some((line) => line.itemName !== undefined))
      fail("仅生产入库和退货入库可手填货品名称");
    if (namedProductInbound(input.kind) && input.lines.some((line) => !line.itemName && !line.itemId))
      fail("请填写货品名称，或提供已有成品档案");
    if (
      !user.permissions.includes("price:edit") &&
      (input.freightAmount !== undefined || input.lines.some((l) => l.unitPrice !== undefined) ||
        input.tubes.some((t) => D(t.unitPrice).gt(0)))
    )
      fail("无价格编辑权限，请留空单价或由有权限人员补充");
    await this.validateRawMaterials(input, user, c);
    // These references live in JSON rather than foreign-key columns.
    for (const [id, kind] of [
      [input.logisticsId, "logistics"],
      [input.salespersonId, "salesperson"],
      [input.receiverId, "receiver"],
    ] as const) {
      if (!id) continue;
      const linked = await rows(
        "SELECT id FROM masters WHERE id=$1 AND kind=$2 FOR KEY SHARE",
        [id, kind],
        c,
      );
      if (!linked.length) fail(`档案不存在: ${kind}`);
    }
    // Drafts have no lot or tube issue foreign keys until posting.
    if (!registerStock) {
      const ids = new Set([
        ...input.lines.flatMap(line => line.itemId ? [line.itemId.toLowerCase()] : []),
        ...input.tubes.map(tube => tube.specId.toLowerCase()),
      ]);
      if (ids.size) {
        const linked = await rows("SELECT id FROM masters WHERE id=ANY($1::uuid[]) ORDER BY id FOR KEY SHARE", [[...ids]], c);
        if (linked.length !== ids.size) fail("所选物料或筒管规格不存在，请重新选择");
      }
    }
    const fingerprint = intentFingerprint ?? createHash("sha256")
      .update(JSON.stringify(input))
      .digest("hex");
    if (id) {
      const doc = await this.get(id, user, c);
      if (doc.kind !== input.kind) fail("不能更改单据类型");
      const locked = await rows<Document & { fingerprint: string }>(
        "SELECT * FROM documents WHERE id=$1 FOR UPDATE",
        [id],
        c,
      );
      // A lost response may be retried after this exact save already registered stock.
      if (
        registerStock &&
        locked[0]?.status === "posted" &&
        locked[0].fingerprint === fingerprint
      )
        return locked[0];
      if (input.kind === "production" && locked[0]) {
        const original = locked[0].payload.lines;
        if (input.lines.length !== original.length)
          fail("生产入库不能追加或删除明细，请保留历史批次行");
      }
      if (input.kind === "raw_in" && locked[0]) {
        const original = locked[0].payload.lines;
        if (input.lines.length !== original.length)
          fail("原料入库单不能追加或删除明细，请按原有行更正");
        // Historical rows use their array position for prices, snapshots and ledgers.
        const identity = (line: Line) => JSON.stringify([line.itemId, line.batch]);
        if (
          original.length > 1 &&
          input.lines.some(
            (line, index) =>
              identity(line) !== identity(original[index]!) &&
              original.some(
                (old, oldIndex) =>
                  oldIndex !== index && identity(old) === identity(line),
              ),
          )
        )
          fail("历史原料入库明细不能调换顺序，请按原有行更正");
      }
      if (locked[0]?.status === "posted" && locked[0].kind === "raw_in")
        return this.correctRawIn(input, locked[0], user, c);
      if (locked[0]?.status !== "draft")
        throw new ConflictException(
          locked[0]?.kind === "raw_in"
            ? locked[0].status === "reversed"
              ? "已冲销的原料入库单保留历史，不能修改"
              : "已作废的原料入库草稿不能修改"
            : "仅草稿可编辑",
        );
      if (input.returnShipmentId !== doc.payload.returnShipmentId)
        await this.validateReturnShipment(input.returnShipmentId, user, c);
      input = await this.resolveInboundItems(input, user, c, doc);
      input = this.normalizeTubeDeposit(input, user, doc);
      if (input.kind === "production" && locked[0]) {
        // Reference prices are no longer edited here; retain hidden legacy metadata.
        const original = locked[0].payload.lines;
        input = { ...input, lines: input.lines.map((line, index) => ({
          ...line,
          unitPrice: line.unitPrice ?? (line.itemId === original[index]?.itemId
            ? original[index]?.unitPrice : undefined),
        })) };
      }
      if (!registerStock) await lockDraftLots(input, user, c);
      await c.query(
        "UPDATE documents SET business_date=$2,customer_id=$3,warehouse_id=$4,workshop_id=$5,payload=$6,fingerprint=$7 WHERE id=$1",
        [
          id,
          input.businessDate,
          input.customerId ?? null,
          input.warehouseId,
          input.workshopId ?? null,
          input,
          fingerprint,
        ],
      );
      await audit(c, user.id, "draft.edit", id);
      return this.get(id, user, c);
    }
    // Atomic issues validate and exclusively lock lots during registration below.
    if (!registerStock) await lockDraftLots(input, user, c);
    input = this.normalizeTubeDeposit(input, user);
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `${user.id}:${input.requestKey}`,
    ]);
    const [old] = await rows<Document & { fingerprint: string }>(
      "SELECT * FROM documents WHERE created_by=$1 AND request_key=$2",
      [user.id, input.requestKey],
      c,
    );
    if (old) {
      if (old.fingerprint !== fingerprint)
        throw new ConflictException("幂等键已用于其他内容");
      return this.get(old.id, user, c);
    }
    if (["raw_in", "production"].includes(input.kind) && input.lines.length !== 1)
      fail(`${input.kind === "production" ? "生产" : "原料"}入库一批次一张单，每张新单须恰有一条明细`);
    await this.validateReturnShipment(input.returnShipmentId, user, c);
    input = await this.resolveInboundItems(input, user, c);
    const [doc] = await rows<Document>(
      "INSERT INTO documents(kind,business_date,customer_id,warehouse_id,workshop_id,payload,created_by,request_key,fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *",
      [
        input.kind,
        input.businessDate,
        input.customerId ?? null,
        input.warehouseId,
        input.workshopId ?? null,
        input,
        user.id,
        input.requestKey,
        fingerprint,
      ],
      c,
    );
    if (!doc) throw new Error("单据创建失败");
    await audit(c, user.id, "draft.create", doc.id);
    if (namedProductInbound(input.kind)) await resolveDocumentReferences([doc], c, user);
    return doc;
  }

  private async validateReturnShipment(id: string | undefined, user: User, c: PoolClient) {
    if (!id) return;
    const shipment = await this.get(id, user, c);
    if (shipment.kind !== "shipment" || !["posted", "reversed"].includes(shipment.status))
      fail("请选择已登记的销售出库记录作为关联发货单");
  }

  private async resolveInboundItems(
    input: DocumentInput, user: User, c: PoolClient, original?: Document,
  ): Promise<DocumentInput> {
    if (!namedProductInbound(input.kind)) return input;
    // Only manual name resolution uses this identity; legacy itemId remains authoritative.
    const keys = [...new Set(input.lines.flatMap((line) => line.itemName
      ? [JSON.stringify(["production.product", line.itemName, line.spec ?? ""])] : []))].sort();
    for (const key of keys)
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
    const lines: Line[] = [];
    for (const [index, line] of input.lines.entries()) {
      if (line.itemName === undefined) {
        const prior = original?.payload.lines[index];
        lines.push(prior?.itemName && line.itemId === prior.itemId
          ? { ...line, itemName: prior.itemName } : line);
        continue;
      }
      if (!line.spec) fail("手填货品名称时请填写规格型号");
      const prior = original?.payload.lines[index];
      const priorName = prior?.itemName ?? original?.production_item_names?.[index] ??
        original?.payload.snapshots?.[`item${index}`]?.name;
      if (prior?.itemId && line.itemName === priorName && line.spec === prior.spec &&
          (!line.itemId || line.itemId === prior.itemId)) {
        await master(c, prior.itemId, "product", true);
        lines.push({ ...line, itemId: prior.itemId });
        continue;
      }
      const matches = await rows<Master>(
        "SELECT * FROM masters WHERE kind='product' AND btrim(name)=$1 AND btrim(COALESCE(data->>'spec',''))=$2 ORDER BY id FOR SHARE",
        [line.itemName, line.spec], c,
      );
      if (matches.length > 1) fail("同名同规格货品有多个档案，请联系档案管理员核实后再入库");
      let item = matches[0];
      if (item && !item.active) fail("该名称和规格的成品档案已停用，请联系档案管理员");
      const changingPrior = prior?.itemId && (!line.itemId || line.itemId === prior.itemId);
      if (line.itemId && !changingPrior && line.itemId !== item?.id)
        fail("货品名称、规格与指定的成品档案不一致");
      if (!item) {
        [item] = await rows<Master>(
          "INSERT INTO masters(kind,code,name,data) VALUES('product',$1,$2,$3) RETURNING *",
          [`AUTO-P-${randomUUID()}`, line.itemName, { spec: line.spec }], c,
        );
        if (!item) throw new Error("成品记录创建失败");
        await audit(c, user.id, input.kind === "production" ? "production.item.create" : "warehouse.return.item.create", item.id);
      }
      lines.push({ ...line, itemId: item.id });
    }
    return { ...input, lines };
  }

  private async validateRawMaterials(p: DocumentInput, user: User, c: PoolClient) {
    const ids = p.rawMaterialIds ?? [];
    if (!ids.length) return;
    if (p.kind !== "production") fail("只有生产入库可关联原料档案");
    permit(user, "raw:view");
    if (p.materials.length) fail("原料档案关联不能混用历史领料来源");
    if (new Set(ids).size !== ids.length) fail("不能重复关联同一原料");
    const selected = await rows<Master>(
      "SELECT * FROM masters WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE",
      [ids],
      c,
    );
    if (
      selected.length !== ids.length ||
      selected.some((m) => m.kind !== "raw" || !m.active)
    )
      fail("所选原料档案不存在、已停用或不是原料");
  }

  private async correctRawIn(
    input: DocumentInput,
    doc: Document,
    user: User,
    c: PoolClient,
  ) {
    if (input.requestKey !== doc.payload.requestKey) fail("不能更改单据标识");
    if (
      input.lines.some((line) => line.lotId || line.sourceLine !== undefined) ||
      input.tubes.length ||
      input.materials.length
    )
      fail("原料入库明细不能关联已有批次、筒管或领料来源");
    const corrected: DocumentInput = {
      ...doc.payload,
      ...input,
      priceFlag:
        user.permissions.includes("price:edit") &&
        user.permissions.includes("price:view")
          ? input.priceFlag
          : doc.payload.priceFlag,
      orderNumber: input.orderNumber,
      unloader: input.unloader,
      receiverId: input.receiverId,
      logisticsId: input.logisticsId,
      vehicle: input.vehicle,
      waybill: input.waybill,
      lines: input.lines.map((line, index) => {
        const old = doc.payload.lines[index];
        const preserveHiddenPrice =
          !user.permissions.includes("price:view") &&
          line.unitPrice === undefined &&
          old?.itemId === line.itemId;
        if (
          preserveHiddenPrice &&
          old?.unitPrice !== undefined &&
          line.priceUnit !== old.priceUnit
        )
          fail("留空保留原单价时不能更改价格单位，请填写新单价");
        if (
          !user.permissions.includes("price:edit") &&
          old &&
          line.priceUnit !== old.priceUnit
        )
          fail("无价格编辑权限，不能更改价格单位");
        if (
          !user.permissions.includes("price:edit") &&
          old?.unitPrice !== undefined &&
          line.itemId !== old.itemId
        )
          fail("原单已有参考单价，更换原料需要价格编辑权限");
        return {
          ...line,
          unitPrice:
            user.permissions.includes("price:edit") && !preserveHiddenPrice
              ? line.unitPrice
              : old?.itemId === line.itemId
                ? old?.unitPrice
                : undefined,
        };
      }),
    };
    const ledgerChanged =
      rawLedgerFields(corrected) !== rawLedgerFields(doc.payload);
    if (!ledgerChanged) {
      const snapshots = { ...doc.payload.snapshots };
      for (const [field, key] of [
        ["logisticsId", "logistics"],
        ["receiverId", "receiver"],
        ["salespersonId", "salesperson"],
      ] as const) {
        if (corrected[field] === doc.payload[field]) continue;
        if (corrected[field])
          snapshots[key] = await master(c, corrected[field], key);
        else delete snapshots[key];
      }
      const payload = {
        ...corrected,
        lines: corrected.lines.map((line, index) => ({
          ...doc.payload.lines[index],
          ...line,
        })),
        snapshots,
        total: doc.payload.total,
        deposit: doc.payload.deposit,
      };
      await c.query(
        "UPDATE documents SET payload=$2,fingerprint=$3 WHERE id=$1",
        [
          doc.id,
          payload,
          createHash("sha256").update(JSON.stringify(corrected)).digest("hex"),
        ],
      );
    } else {
      permit(user, "raw:post");
      const lots = await rows<{ id: string }>(
        "SELECT id FROM lots WHERE origin_id=$1 ORDER BY id FOR UPDATE",
        [doc.id],
        c,
      );
      const ids = lots.map((lot) => lot.id);
      const [used] = await rows<{ n: string }>(
        "SELECT count(*) n FROM movements WHERE lot_id=ANY($1::uuid[]) AND document_id<>$2",
        [ids, doc.id],
        c,
      );
      if (Number(used?.n))
        fail(
          "该入库批次已有领用、退回或其他库存流水，不能更改库存、货款或业务日期；作业与运输信息仍可修改",
        );
      const [draft] = await rows<{ n: string }>(
        "SELECT count(*) n FROM documents d WHERE d.id<>$2 AND EXISTS(SELECT 1 FROM jsonb_array_elements(d.payload->'lines') line WHERE line->>'lotId'=ANY($1::text[]))",
        [ids, doc.id],
        c,
      );
      if (Number(draft?.n))
        fail(
          "该入库批次已被其他单据引用（含草稿），不能更改库存或货款；作业与运输信息仍可修改",
        );
      const charges = await rows<{ id: string; confirmed: boolean }>(
        "SELECT id,confirmed FROM charges WHERE document_id=$1 ORDER BY id FOR UPDATE",
        [doc.id],
        c,
      );
      const [allocated] = await rows<{ n: string }>(
        "SELECT count(*) n FROM allocations WHERE charge_id=ANY($1::uuid[])",
        [charges.map((charge) => charge.id)],
        c,
      );
      if (Number(allocated?.n))
        fail(
          "该入库货款已有核销记录，不能更改库存、供应商或货款；作业与运输信息仍可修改",
        );
      if (charges.some((charge) => charge.confirmed))
        fail(
          "该入库货款已由财务确认，不能更改库存、供应商或货款；作业与运输信息仍可修改",
        );
      await c.query("DELETE FROM charges WHERE document_id=$1", [doc.id]);
      await c.query("DELETE FROM movements WHERE document_id=$1", [doc.id]);
      await c.query("DELETE FROM lots WHERE origin_id=$1", [doc.id]);
      await c.query(
        "UPDATE documents SET status='draft',business_date=$2,customer_id=$3,warehouse_id=$4,workshop_id=$5,payload=$6,fingerprint=$7 WHERE id=$1",
        [
          doc.id,
          corrected.businessDate,
          corrected.customerId ?? null,
          corrected.warehouseId,
          corrected.workshopId ?? null,
          corrected,
          createHash("sha256").update(JSON.stringify(corrected)).digest("hex"),
        ],
      );
      await this.postWithinTransaction(doc.id, user, c);
      await c.query("UPDATE documents SET posted_at=$2 WHERE id=$1", [
        doc.id,
        doc.posted_at,
      ]);
    }
    const current = await this.get(doc.id, user, c);
    await audit(c, user.id, "raw_in.correct", doc.id, {
      mode: ledgerChanged ? "ledger" : "metadata",
      before: doc.payload,
      after: current.payload,
    });
    return mask(current, user);
  }
  async post(id: string, user: User) {
    return transaction((c) => this.postWithinTransaction(id, user, c));
  }
  private async postWithinTransaction(id: string, user: User, c: PoolClient) {
    await this.get(id, user, c);
    const [doc] = await rows<Document>(
      "SELECT * FROM documents WHERE id=$1 FOR UPDATE",
      [id],
      c,
    );
    if (!doc) throw new NotFoundException();
    permit(user, `${moduleFor(doc.kind)}:post`);
    if (doc.status === "posted") return mask(await this.get(id, user, c), user);
    if (doc.status !== "draft") throw new ConflictException("仅草稿可以过账");
    const p = doc.payload,
      kind = p.kind;
    const normalizedTubes = this.normalizeTubeDeposit(p, user, doc);
    p.tubes = normalizedTubes.tubes;
    if (normalizedTubes.tubeDepositWaived !== undefined) p.tubeDepositWaived = normalizedTubes.tubeDepositWaived;
    await this.validateRawMaterials(p, user, c);
    const snapshots: Record<string, Master> = {};
    snapshots.warehouse = await master(c, p.warehouseId, "warehouse");
    if (p.workshopId)
      snapshots.workshop = await master(c, p.workshopId, "workshop");
    if (p.customerId) {
      snapshots.party = await master(
        c,
        p.customerId,
        kind === "raw_in" ? "supplier" : "customer",
      );
      inScope(user, p.customerId);
    }
    if (p.salespersonId)
      snapshots.salesperson = await master(c, p.salespersonId, "salesperson");
    if (p.logisticsId)
      snapshots.logistics = await master(c, p.logisticsId, "logistics");
    if (p.receiverId)
      snapshots.receiver = await master(c, p.receiverId, "receiver");
    if (["production", "raw_out"].includes(kind) && !p.workshopId)
      fail("请选择车间");
    if (
      ["raw_in", "shipment", "shipment_return"].includes(kind) &&
      !p.customerId
    )
      fail("请选择往来方");
    if (kind === "production" && !p.actualTime) fail("请填写实际入库时间");
    p.actualTime ??= new Date().toISOString();
    if (["raw_out", "office_out"].includes(kind) && !p.recipient?.trim())
      fail("领取或接收人员必填");
    if (p.tubes.length && kind !== "shipment") fail("仅销售发货可登记发出筒管");
    if (p.materials.length && kind !== "production")
      fail("只有生产入库可关联领料");
    let source: Document | undefined;
    if (["shipment_return", "raw_return", "office_return"].includes(kind)) {
      if (!p.sourceId) fail("退回必须关联原单");
      source = await this.get(p.sourceId!, user, c);
      const [locked] = await rows<Document>(
        "SELECT * FROM documents WHERE id=$1 FOR UPDATE",
        [p.sourceId],
        c,
      );
      if (
        !locked ||
        locked.status !== "posted" ||
        locked.kind !==
          (kind === "shipment_return"
            ? "shipment"
            : kind === "raw_return"
              ? "raw_out"
              : "office_out")
      )
        fail("原单不是对应的已过账单据");
      source = locked;
      if (kind === "raw_return") {
        if (!p.lines.length) fail("请至少填写一条实际退回明细");
        await this.validateRawReturnSource(source, c);
        inScope(user, source.customer_id, source.warehouse_id, source.workshop_id);
        if ((p.workshopId ?? null) !== source.workshop_id)
          fail("退回来源车间须与原领料一致");
        const seen = new Set<number>();
        for (const line of p.lines) {
          const sourceLine = line.sourceLine;
          if (sourceLine === undefined) fail("请选择原领料明细行");
          const original = source.payload.lines[sourceLine];
          if (!original || line.lotId !== original.lotId)
            fail("退回批次与原领料明细行不符");
          if (seen.has(sourceLine)) fail("同一原领料行不能重复选择");
          seen.add(sourceLine);
          for (const field of ["itemId", "batch", "spec", "variety", "lotNumber", "grade"] as const)
            if (line[field] !== undefined && line[field] !== original[field])
              fail("退回原料、规格或批次须与原领料行一致");
          if (D(line.weight).lte(0) || D(line.quantity).lt(0))
            fail("实退净重须大于零，件数不得为负");
        }
      }
      if (
        source.customer_id !== doc.customer_id ||
        source.warehouse_id !== doc.warehouse_id
      )
        fail("退回往来方和仓库须与原单一致");
      if (p.businessDate < source.payload.businessDate)
        fail("退回日期早于原单");
    }
    const incoming = ["raw_in", "production", "opening", "return_in", "office_in"].includes(
        kind,
      ),
      returning = !!source;
    const category = kind.startsWith("raw")
      ? "raw"
      : kind.startsWith("office")
        ? "office"
        : "product";
    // Stable lot ordering prevents cross-document deadlocks; duplicate selections share the locked row.
    const lotIds = [
      ...new Set(p.lines.flatMap((l) => (l.lotId ? [l.lotId] : []))),
    ].sort();
    if (lotIds.length)
      await c.query(
        "SELECT id FROM lots WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [lotIds],
      );
    let total = D(0),
      deposit = D(0);
    for (const [index, line] of p.lines.entries()) {
      let net = D(line.weight),
        qty = D(line.quantity);
      if (qty.decimalPlaces() > 3) fail("数量精度最多三位小数");
      if (line.gross !== undefined && line.tare !== undefined) {
        if (D(line.gross).lt(line.tare)) fail("毛重不得小于皮重");
        const computed = D(line.gross).minus(line.tare);
        if (!computed.eq(net)) fail("净重须等于毛重减皮重");
      }
      if (
        category === "product" &&
        (!qty.isInteger() || qty.lte(0) || net.lte(0))
      )
        fail("成品件数须为正整数，净重须大于零");
      if (category === "raw" && net.lte(0)) fail("原料净重须大于零");
      if (
        category === "office" &&
        (!qty.isInteger() || qty.lte(0) || !net.eq(0))
      )
        fail("办公数量须为正整数，重量须为零");
      let lot: Lot;
      let item: Master;
      if (incoming) {
        item = await master(
          c,
          line.itemId,
          category === "product" ? "product" : category,
          namedProductInbound(kind) && line.itemName !== undefined,
        );
        snapshots[`item${index}`] = namedProductInbound(kind) && line.itemName
          ? { ...item, name: line.itemName } : item;
        if (!line.batch || !line.spec) fail("批次和规格必填");
        if (category === "product" && !p.actualTime) fail("实际入库时间必填");
        const [existing] = await rows<Lot>(
          "SELECT * FROM lots WHERE category=$1 AND item_id=$2 AND warehouse_id=$3 AND batch=$4",
          [category, item.id, p.warehouseId, line.batch],
          c,
        );
        if (existing && kind !== "raw_in")
          throw new ConflictException("该批次已存在，请使用新的内部批次");
        const [newLot] = await rows<Lot>(
          "INSERT INTO lots(category,item_id,warehouse_id,batch,snapshot,origin_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",
          [
            category,
            item.id,
            p.warehouseId,
            line.batch,
            { ...line, name: line.itemName ?? item.name },
            id,
          ],
          c,
        );
        if (!newLot) throw new Error("批次创建失败");
        lot = newLot;
      } else {
        if (!line.lotId) fail("请选择库存批次");
        const [found] = await rows<Lot>(
          "SELECT * FROM lots WHERE id=$1 FOR UPDATE",
          [line.lotId],
          c,
        );
        if (
          !found ||
          found.category !== category ||
          found.warehouse_id !== p.warehouseId
        )
          fail("库存批次与仓库或物料类别不符");
        lot = found!;
        inScope(user, null, lot.warehouse_id);
        await this.get(lot.origin_id, user, c);
        item = await master(
          c,
          lot.item_id,
          category === "product" ? "product" : category,
        );
        snapshots[`item${index}`] = item;
        line.itemId = lot.item_id;
        line.batch = lot.batch;
        line.spec = lot.snapshot.spec;
        line.variety = lot.snapshot.variety;
        line.grade = lot.snapshot.grade;
        line.lotNumber = lot.snapshot.lotNumber;
        const [future] = await rows<{ exists: boolean }>(
          "SELECT EXISTS(SELECT 1 FROM movements WHERE lot_id=$1 AND business_date>$2) exists",
          [lot.id, p.businessDate],
          c,
        );
        if (future?.exists)
          fail("该批次已有较晚业务日期流水，请按时间顺序过账");
        if (returning) {
          const sourceIndex = line.sourceLine;
          if (sourceIndex === undefined) fail("请选择原单行");
          const original = source!.payload.lines[sourceIndex!];
          if (!original || original.lotId !== lot.id)
            fail("退回批次与原单行不符");
          const [prior] = await rows<{ quantity: string; weight: string }>(
            `SELECT COALESCE(sum(m.quantity),0) quantity,COALESCE(sum(m.weight),0) weight FROM movements m JOIN documents d ON d.id=m.document_id WHERE d.payload->>'sourceId'=$1 AND d.payload->'lines'->m.line_index->>'sourceLine'=$2 AND d.status='posted' ${kind === "raw_return" ? "AND d.kind='raw_return'" : ""}`,
            [source!.id, String(sourceIndex)],
            c,
          );
          const same = p.lines
            .slice(0, index)
            .filter((l) => l.sourceLine === sourceIndex);
          if (
            D(prior?.quantity ?? 0)
              .plus(Decimal.sum(0, ...same.map((l) => l.quantity)))
              .plus(qty)
              .gt(original!.quantity) ||
            D(prior?.weight ?? 0)
              .plus(Decimal.sum(0, ...same.map((l) => l.weight)))
              .plus(net)
              .gt(original!.weight)
          )
            fail("累计退回数量或重量超过原单");
          if (kind === "raw_return") {
            const [linked] = await rows<{ weight: string }>(
              `SELECT COALESCE(sum(ml.weight),0)::text weight FROM material_links ml JOIN documents d ON d.id=ml.production_id WHERE ml.issue_id=$1 AND ml.issue_line=$2 AND d.status='posted'`,
              [source!.id, sourceIndex],
              c,
            );
            if (
              D(prior?.weight ?? 0)
                .plus(Decimal.sum(0, ...same.map((l) => l.weight)))
                .plus(net)
                .plus(linked?.weight ?? 0)
                .gt(original!.weight)
            )
              fail("已关联生产的用料不能退回，请先更正生产入库");
          }
          line.unitPrice = original!.unitPrice;
          if (kind === "shipment_return") line.priceUnit = original!.priceUnit;
        } else {
          if (D(lot.quantity).lt(qty) || D(lot.weight).lt(net))
            throw new ConflictException(
              `库存不足：${lot.batch}，可用 ${lot.quantity} 件 / ${lot.weight} kg`,
            );
          const [origin] = await rows<{ business_date: string }>(
            "SELECT business_date::text FROM documents WHERE id=$1",
            [lot.origin_id],
            c,
          );
          if (origin && p.businessDate < origin.business_date)
            fail("出库日期不能早于入库日期");
        }
      }
      const sign = incoming || returning ? 1 : -1;
      await c.query(
        "UPDATE lots SET quantity=quantity+$2,weight=weight+$3 WHERE id=$1",
        [lot.id, qty.mul(sign).toString(), net.mul(sign).toString()],
      );
      await c.query(
        "INSERT INTO movements(document_id,lot_id,line_index,business_date,quantity,weight) VALUES($1,$2,$3,$4,$5,$6)",
        [
          id,
          lot.id,
          index,
          p.businessDate,
          qty.mul(sign).toString(),
          net.mul(sign).toString(),
        ],
      );
      if (kind === "shipment" || kind === "shipment_return") {
        const amount = shipmentAmount(line, kind === "shipment_return");
        total = total.plus(amount);
        await c.query(
          "INSERT INTO charges(document_id,line_index,party_id,item_id,direction,amount,confirmed) VALUES($1,$2,$3,$4,'receivable',$5,$6)",
          [id, index, p.customerId, item.id, amount, false],
        );
      }
      if (kind === "raw_in" && line.unitPrice !== undefined) {
        if (!["kg", "ton"].includes(line.priceUnit))
          fail("原料单价单位须为元/kg或元/吨");
        line.normalizedUnitPrice = D(line.unitPrice)
          .div(line.priceUnit === "ton" ? 1000 : 1)
          .toFixed(7);
        const amount = money(
          net.mul(line.unitPrice).div(line.priceUnit === "ton" ? 1000 : 1),
        );
        total = total.plus(amount);
        await c.query(
          "INSERT INTO charges(document_id,line_index,party_id,item_id,direction,amount,confirmed) VALUES($1,$2,$3,$4,'payable',$5,false)",
          [id, index, p.customerId, item.id, amount],
        );
      }
    }
    for (const material of [...p.materials].sort((a, b) =>
      a.issueId.localeCompare(b.issueId),
    )) {
      const issue = await this.get(material.issueId, user, c);
      const [locked] = await rows<Document>(
        "SELECT * FROM documents WHERE id=$1 FOR UPDATE",
        [issue.id],
        c,
      );
      if (
        !locked ||
        locked.kind !== "raw_out" ||
        locked.status !== "posted" ||
        locked.workshop_id !== p.workshopId
      )
        fail("原料来源须是该车间已过账领料");
      if (p.businessDate < locked!.payload.businessDate)
        fail("生产入库日期不得早于领料日期");
      const l = locked!.payload.lines[material.lineIndex];
      if (!l || D(material.weight).lte(0)) fail("关联领用行或用量无效");
      const [used] = await rows<{ weight: string }>(
        `SELECT COALESCE((SELECT sum(ml.weight) FROM material_links ml JOIN documents d ON d.id=ml.production_id WHERE issue_id=$1 AND issue_line=$2 AND d.status='posted'),0)+COALESCE((SELECT sum(m.weight) FROM movements m JOIN documents d ON d.id=m.document_id WHERE d.kind='raw_return' AND d.status='posted' AND d.payload->>'sourceId'=$1::uuid::text AND d.payload->'lines'->m.line_index->>'sourceLine'=$2::integer::text),0) weight`,
        [issue.id, material.lineIndex],
        c,
      );
      if (
        D(used?.weight ?? 0)
          .plus(material.weight)
          .gt(l!.weight)
      )
        fail("关联用量超过原料领用剩余可关联量");
      await c.query("INSERT INTO material_links VALUES($1,$2,$3,$4)", [
        id,
        issue.id,
        material.lineIndex,
        material.weight,
      ]);
    }
    for (const [i, tube] of p.tubes.entries()) {
      snapshots[`tube${i}`] = await master(c, tube.specId, "tube");
      deposit = deposit.plus(D(tube.unitPrice).mul(tube.quantity));
      await c.query(
        "INSERT INTO tube_issues(document_id,line_index,customer_id,spec_id,quantity,unit_price) VALUES($1,$2,$3,$4,$5,$6)",
        [id, i, p.customerId, tube.specId, tube.quantity, tube.unitPrice],
      );
    }
    const payload = {
      ...p,
      snapshots,
      total: money(total),
      deposit: money(deposit),
    };
    await c.query(
      "UPDATE documents SET status='posted',posted_at=now(),payload=$2 WHERE id=$1",
      [id, payload],
    );
    await audit(c, user.id, "document.post", id, { kind });
    return mask(await this.get(id, user, c), user);
  }
  async void(id: string, user: User) {
    return transaction(async (c) => {
      const doc = await this.get(id, user, c);
      permit(user, `${moduleFor(doc.kind)}:edit`);
      const result = await c.query(
        "UPDATE documents SET status='void' WHERE id=$1 AND status='draft'",
        [id],
      );
      if (result.rowCount !== 1) fail("仅草稿可作废");
      await audit(c, user.id, "document.void", id);
      return { ok: true };
    });
  }
  async reverse(id: string, user: User, businessDate: string, reason: string) {
    return transaction((c) => this.reverseWithinTransaction(id, user, businessDate, reason, c));
  }
  async deleteWarehouse(id: string, revision: number, reason: string, user: User) {
    permit(user, "warehouse:view");
    permit(user, "warehouse:edit");
    permit(user, "warehouse:post");
    permit(user, "warehouse:reverse");
    return transaction(async (c) => {
      await this.get(id, user, c);
      const [doc] = await rows<Document>("SELECT * FROM documents WHERE id=$1 FOR UPDATE", [id], c);
      if (!doc || !["production", "opening", "return_in", "shipment", "shipment_return"].includes(doc.kind)) fail("请选择成品入库或出库记录");
      if (["reversed", "void"].includes(doc.status)) return { ok: true };
      this.checkWarehouseRevision(doc, revision);
      if (doc.status === "draft") {
        await c.query("UPDATE documents SET status='void' WHERE id=$1", [id]);
        await audit(c, user.id, "warehouse.delete", id, { reason, before: doc.payload });
        return { ok: true };
      }
      await this.checkWarehouseDependencies(doc, c);
      const originalMovements = await rows<{ line_index: number; quantity: string; weight: string }>(
        "SELECT line_index,quantity,weight FROM movements WHERE document_id=$1", [id], c,
      );
      const sign = doc.kind === "shipment" ? -1 : 1;
      if (originalMovements.length !== doc.payload.lines.length || doc.payload.lines.some((line, index) => {
        const movement = originalMovements.find((movement) => movement.line_index === index);
        return !movement || !D(movement.quantity).eq(D(line.quantity).mul(sign)) || !D(movement.weight).eq(D(line.weight).mul(sign));
      })) fail("历史库存流水与登记实际量不符，请先核对，当前记录未删除");
      if (["production", "opening", "return_in"].includes(doc.kind)) {
        const lots = await rows<{ id: string }>("SELECT id FROM lots WHERE origin_id=$1 ORDER BY id FOR UPDATE", [id], c);
        const [dependent] = await rows<{ n: string }>(
          `SELECT (SELECT count(*) FROM movements WHERE lot_id=ANY($1::uuid[]) AND document_id<>$2)
            +(SELECT count(*) FROM documents d WHERE d.id<>$2 AND EXISTS(
              SELECT 1 FROM jsonb_array_elements(d.payload->'lines') line WHERE line->>'lotId'=ANY($1::text[]))) n`,
          [lots.map((lot) => lot.id), id], c,
        );
        if (Number(dependent?.n)) fail("入库批次已有出库、退货或外链记录，不能删除，请先处理下游业务");
      }
      const [latest] = await rows<{ date: string }>(
        "SELECT max(business_date)::text date FROM movements WHERE lot_id IN (SELECT lot_id FROM movements WHERE document_id=$1)", [id], c,
      );
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
      const date = latest?.date && latest.date > today ? latest.date : today;
      if (user.lunarYear && date > user.lunarYear.end)
        fail("删除时的自动冲销日期超出所选农历年度，请在原年度内登记冲销");
      const reversed = await this.reverseWithinTransaction(id, user, date, reason, c);
      await audit(c, user.id, "warehouse.delete", id, { reason, before: doc.payload, reversal: reversed.id });
      return { ok: true };
    });
  }
  private async reverseWithinTransaction(id: string, user: User, businessDate: string, reason: string, c: PoolClient) {
      await this.get(id, user, c);
      const [doc] = await rows<Document>(
        "SELECT * FROM documents WHERE id=$1 FOR UPDATE",
        [id],
        c,
      );
      if (!doc) throw new NotFoundException();
      permit(user, `${moduleFor(doc.kind)}:reverse`);
      const [old] = await rows<Document>(
        "SELECT * FROM documents WHERE reverse_of=$1",
        [id],
        c,
      );
      if (old) return mask(old, user);
      if (doc.status !== "posted" || doc.kind === "reversal")
        fail("该单据不能冲销");
      if (businessDate < doc.payload.businessDate) fail("冲销日期不得早于原单");
      await checkFreightPayment(c, doc);
      if (doc.kind === "shipment" && (await rows(
        "SELECT 1 FROM tube_deposit_receipts WHERE document_id=$1 AND amount>0 LIMIT 1", [id], c,
      )).length) fail("该发货已有筒管押金回款，请先核对回款记录再撤销");
      // Serialize return cancellation with new returns using the same original issue.
      if (["raw_return", "shipment_return"].includes(doc.kind) && doc.payload.sourceId)
        await c.query("SELECT id FROM documents WHERE id=$1 FOR UPDATE", [doc.payload.sourceId]);
      const [dependencies] = await rows<{ n: string }>(
        `SELECT (SELECT count(*) FROM documents WHERE status='posted' AND payload->>'sourceId'=$1::uuid::text)+(SELECT count(*) FROM material_links ml JOIN documents d ON d.id=ml.production_id WHERE ml.issue_id=$1 AND d.status='posted')+(SELECT count(*) FROM allocations a JOIN charges ch ON ch.id=a.charge_id WHERE ch.document_id=$1 AND a.revoked_at IS NULL)+(SELECT count(*) FROM tube_returns tr JOIN tube_issues ti ON ti.id=tr.issue_id WHERE ti.document_id=$1) n`,
        [id],
        c,
      );
      if (Number(dependencies?.n))
        fail("请先处理退回、原料关联、核销或筒管归还等下游记录");
      const movements = await rows<{
        lot_id: string;
        quantity: string;
        weight: string;
        line_index: number;
      }>(
        "SELECT * FROM movements WHERE document_id=$1 ORDER BY lot_id",
        [id],
        c,
      );
      for (const m of movements) {
        const [lot] = await rows<Lot>(
          "SELECT * FROM lots WHERE id=$1 FOR UPDATE",
          [m.lot_id],
          c,
        );
        if (
          !lot ||
          D(lot.quantity).minus(m.quantity).lt(0) ||
          D(lot.weight).minus(m.weight).lt(0)
        )
          fail("原批次可用量不足，不能冲销");
        const [future] = await rows<{ n: string }>(
          "SELECT count(*) n FROM movements WHERE lot_id=$1 AND business_date>$2",
          [m.lot_id, businessDate],
          c,
        );
        if (Number(future?.n)) fail("冲销日期须不早于批次最新流水");
      }
      const [rev] = await rows<Document>(
        "INSERT INTO documents(kind,business_date,customer_id,warehouse_id,workshop_id,payload,created_by,request_key,fingerprint,status,posted_at,reverse_of) VALUES('reversal',$1,$2,$3,$4,$5,$6,gen_random_uuid(),'reversal','posted',now(),$7) RETURNING *",
        [
          businessDate,
          doc.customer_id,
          doc.warehouse_id,
          doc.workshop_id,
          {
            ...doc.payload,
            businessDate,
            reason,
            total: money(D(doc.payload.total ?? 0).neg()),
            deposit: money(D(doc.payload.deposit ?? 0).neg()),
          },
          user.id,
          id,
        ],
        c,
      );
      if (!rev) throw new Error("冲销创建失败");
      for (const m of movements) {
        await c.query(
          "UPDATE lots SET quantity=quantity-$2,weight=weight-$3 WHERE id=$1",
          [m.lot_id, m.quantity, m.weight],
        );
        await c.query(
          "INSERT INTO movements(document_id,lot_id,line_index,business_date,quantity,weight) VALUES($1,$2,$3,$4,$5,$6)",
          [
            rev.id,
            m.lot_id,
            m.line_index,
            businessDate,
            D(m.quantity).neg().toString(),
            D(m.weight).neg().toString(),
          ],
        );
      }
      await c.query(
        "INSERT INTO charges(document_id,line_index,party_id,item_id,direction,amount,confirmed) SELECT $2,line_index,party_id,item_id,direction,-amount,confirmed FROM charges WHERE document_id=$1",
        [id, rev.id],
      );
      await c.query("UPDATE documents SET status='reversed' WHERE id=$1", [id]);
      await audit(c, user.id, "document.reverse", id, {
        reverseId: rev.id,
        reason,
      });
      return mask(rev, user);
  }
  async productBatches(f: Filters, user: User) {
    permit(user, "warehouse:view");
    const values: unknown[] = [];
    let where = "WHERE l.category='product' AND origin.status='posted'";
    where += scopeSql(user, "origin", values);
    for (const [key, column] of [["warehouseId", "l.warehouse_id"], ["workshopId", "origin.workshop_id"], ["itemId", "l.item_id"]] as const)
      if (f[key]) { values.push(f[key]); where += ` AND ${column}=$${values.length}`; }
    const actualDate = "(COALESCE(NULLIF(origin.payload->>'actualTime','')::timestamptz,origin.posted_at,origin.created_at) AT TIME ZONE 'Asia/Shanghai')::date";
    for (const [key, op] of [["start", ">="], ["end", "<="]] as const)
      if (f[key]) { values.push(f[key]); where += ` AND ${actualDate}${op}$${values.length}::date`; }
    if (f.q) {
      values.push(`%${f.q}%`);
      where += ` AND (l.batch ILIKE $${values.length} OR l.snapshot->>'name' ILIKE $${values.length} OR l.snapshot->>'spec' ILIKE $${values.length})`;
    }
    const [count] = await rows<{ total: string }>(`SELECT count(*) total FROM lots l JOIN documents origin ON origin.id=l.origin_id ${where}`, values);
    values.push(f.pageSize, (f.page - 1) * f.pageSize);
    const data = await rows<ProductBatch>(
      `SELECT l.*,to_jsonb(origin) origin FROM lots l JOIN documents origin ON origin.id=l.origin_id ${where}
        ORDER BY origin.created_at ${f.sort},l.id LIMIT $${values.length - 1} OFFSET $${values.length}`, values,
    );
    if (data.length) {
      const v: unknown[] = [data.map((lot) => lot.id)];
      const scope = scopeSql(user, "d", v);
      const counts = await rows<{ lot_id: string; total: string; pending: string }>(
        `SELECT m.lot_id,count(DISTINCT d.id)::text total,
          count(DISTINCT d.id) FILTER(WHERE d.status='posted' AND d.payload#>>'{fulfillment,state}' IN ('pending','needs_review'))::text pending
         FROM movements m JOIN documents d ON d.id=m.document_id
         WHERE m.lot_id=ANY($1::uuid[]) AND d.kind='shipment' ${scope} GROUP BY m.lot_id`, v,
      );
      const byId = new Map(counts.map((entry) => [entry.lot_id, entry]));
      await resolveDocumentReferences(data.map((lot) => lot.origin), pool, user);
      for (const lot of data) {
        lot.outboundCount = Number(byId.get(lot.id)?.total ?? 0);
        lot.pendingCount = Number(byId.get(lot.id)?.pending ?? 0);
      }
    }
    return { data: mask(data, user), total: Number(count?.total ?? 0) };
  }
  async batchRecords(id: string, user: User) {
    permit(user, "warehouse:view");
    const [lot] = await rows<Lot>("SELECT * FROM lots WHERE id=$1 AND category='product'", [id]);
    if (!lot) throw new NotFoundException("成品批次不存在");
    const origin = await this.get(lot.origin_id, user);
    const v: unknown[] = [id];
    const scope = scopeSql(user, "d", v);
    const outbound = await rows<Document>(
      `SELECT d.* FROM documents d WHERE d.kind IN ('shipment','shipment_return') AND (
        EXISTS(SELECT 1 FROM movements m WHERE m.document_id=d.id AND m.lot_id=$1)
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(d.payload->'lines') line WHERE line->>'lotId'=$1::uuid::text)) ${scope}
        ORDER BY d.created_at DESC,d.id`, v,
    );
    await resolveDocumentReferences(outbound, pool, user);
    return mask({ lot, origin, outbound }, user);
  }
  async productMovementHistory(id: string, direction: "inbound" | "outbound", f: Filters, user: User) {
    permit(user, "warehouse:view");
    return readSnapshot(async (c) => {
      const [anchor] = await rows<{
        name: string; spec: string; warehouse_id: string; customer_id: string | null; workshop_id: string | null;
      }>(`SELECT btrim(l.snapshot->>'name') name,btrim(COALESCE(l.snapshot->>'spec','')) spec,
          l.warehouse_id,origin.customer_id,origin.workshop_id
        FROM lots l JOIN documents origin ON origin.id=l.origin_id WHERE l.category='product' AND l.id=$1`, [id], c);
      if (!anchor) throw new NotFoundException("成品批次不存在");
      inScope(user, anchor.customer_id, anchor.warehouse_id, anchor.workshop_id);

      const values: unknown[] = [anchor.name, anchor.spec];
      const sign = direction === "inbound" ? ">" : "<";
      let where = `WHERE l.category='product' AND btrim(l.snapshot->>'name')=$1
        AND btrim(COALESCE(l.snapshot->>'spec',''))=$2
        AND (m.quantity${sign}0 OR m.quantity=0 AND m.weight${sign}0)`;
      where += scopeSql(user, "l", values, { warehouse: "warehouse_id" });
      where += scopeSql(user, "origin", values, { customer: "customer_id", workshop: "workshop_id" });
      where += scopeSql(user, "d", values);
      if (f.warehouseId) { values.push(f.warehouseId); where += ` AND l.warehouse_id=$${values.length}`; }
      const from = `FROM lots l JOIN documents origin ON origin.id=l.origin_id
        JOIN movements m ON m.lot_id=l.id JOIN documents d ON d.id=m.document_id`;
      const [count] = await rows<{ total: string }>(`SELECT count(DISTINCT d.id) total ${from} ${where}`, values, c);
      const data = await rows<ProductMovementRecord>(`SELECT d.id document_id,d.business_date::text,d.kind,
          string_agg(DISTINCT l.batch,'、' ORDER BY l.batch) batches,
          COALESCE(d.payload#>>'{snapshots,warehouse,name}',warehouse.name) warehouse,
          abs(sum(m.quantity))::text quantity,abs(sum(m.weight))::text weight,d.payload->>'operator' operator
        ${from} JOIN masters warehouse ON warehouse.id=d.warehouse_id ${where}
        GROUP BY d.id,d.kind,d.business_date,d.number,d.payload,warehouse.id ORDER BY d.business_date DESC,d.number DESC
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [...values, f.pageSize, (f.page - 1) * f.pageSize], c);
      return { data, total: Number(count?.total ?? 0) };
    });
  }
  async productSummary(f: { warehouseId?: string; end: string; name?: string; spec?: string }, user: User) {
    permit(user, "warehouse:view");
    const values: unknown[] = [f.end];
    let scope = scopeSql(user, "l", values, { warehouse: "warehouse_id" })
      + scopeSql(user, "origin", values, { customer: "customer_id", workshop: "workshop_id" });
    if (f.warehouseId) scope += ` AND l.warehouse_id=$${values.push(f.warehouseId)}`;
    for (const key of ["name", "spec"] as const) {
      if (f[key]) scope += ` AND strpos(lower(l.snapshot->>'${key}'),lower($${values.push(f[key])}))>0`;
    }
    const [summary] = await rows<InventorySummary>(`WITH balances AS (
      SELECT l.id,btrim(l.snapshot->>'name') name,btrim(coalesce(l.snapshot->>'spec','')) spec,
        w.name warehouse,sum(m.quantity) quantity,sum(m.weight) weight
      FROM lots l JOIN movements m ON m.lot_id=l.id JOIN documents origin ON origin.id=l.origin_id
      JOIN masters w ON w.id=l.warehouse_id
      WHERE l.category='product' AND m.business_date<=$1 ${scope}
      GROUP BY l.id,l.snapshot,w.name HAVING sum(m.quantity)<>0 OR sum(m.weight)<>0
    ), products AS (
      SELECT name,spec,string_agg(DISTINCT warehouse,'、' ORDER BY warehouse) warehouses,
        count(*) batches,sum(quantity) quantity,sum(weight) weight
      FROM balances GROUP BY name,spec
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('name',name,'spec',spec,'warehouses',warehouses,
      'batches',batches,'quantity',quantity::text,'weight',weight::text) ORDER BY name,spec),'[]') data,
      coalesce(sum(quantity),0)::text quantity,coalesce(sum(weight),0)::text weight FROM products`, values);
    return summary!;
  }
  async inventory(category: string, f: Filters & { spec?: string; withSummary?: "1" }, user: User) {
    permit(user, `${category === "product" ? "warehouse" : category}:view`);
    const raw = category === "raw";
    const v: unknown[] = [category, f.end ?? "9999-12-31"];
    let where =
      "WHERE l.category=$1 AND EXISTS(SELECT 1 FROM movements history WHERE history.lot_id=l.id AND history.business_date<=$2)";
    where += scopeSql(user, "l", v, { warehouse: "warehouse_id" });
    where += scopeSql(user, "origin", v, {
      customer: "customer_id",
      workshop: "workshop_id",
    });
    for (const [key, col] of [
      ["warehouseId", "warehouse_id"],
      ["itemId", "item_id"],
    ] as const) {
      if (f[key]) {
        v.push(f[key]);
        where += ` AND l.${col}=$${v.length}`;
      }
    }
    if (f.spec) where += ` AND strpos(lower(l.snapshot->>'spec'),lower($${v.push(f.spec)}))>0`;
    if (f.q) {
      v.push(`%${f.q}%`);
      const term = `$${v.length}`;
      where += ` AND (l.batch ILIKE ${term} OR l.snapshot->>'name' ILIKE ${term} OR l.snapshot->>'spec' ILIKE ${term}
        ${raw ? `OR l.snapshot->>'lotNumber' ILIKE ${term} OR l.snapshot->>'variety' ILIKE ${term}
          OR l.snapshot->>'grade' ILIKE ${term} OR origin.payload->>'orderNumber' ILIKE ${term}
          OR origin.payload#>>'{snapshots,party,name}' ILIKE ${term}` : ""})`;
    }
    const lotSource = `FROM lots l JOIN documents origin ON origin.id=l.origin_id`;
    const [count] = await rows<{ total: string; summary?: ProductStockTotals }>(
      f.withSummary ? `WITH balances AS (
        SELECT l.id,btrim(l.snapshot->>'name') name,btrim(coalesce(l.snapshot->>'spec','')) spec,
          sum(m.quantity) quantity,sum(m.weight) weight
        ${lotSource} JOIN movements m ON m.lot_id=l.id AND m.business_date<=$2
        ${where} GROUP BY l.id,l.snapshot
      )
      SELECT count(*) total,jsonb_build_object(
        'products',count(DISTINCT (name,spec)) FILTER (WHERE quantity<>0 OR weight<>0),
        'batches',count(*) FILTER (WHERE quantity<>0 OR weight<>0),
        'quantity',coalesce(sum(quantity),0)::text,'weight',coalesce(sum(weight),0)::text
      ) summary FROM balances` : `SELECT count(*) total ${lotSource} ${where}`, v);
    const activityScope = raw ? scopeSql(user, "activity", v) : "";
    v.push(f.pageSize, (f.page - 1) * f.pageSize);
    // Reversals retain the original kind in their payload and carry the opposite movement sign.
    const data = await rows<Lot | RawInventoryLot>(
      `SELECT l.id,l.category,l.item_id,l.warehouse_id,l.batch,l.snapshot,l.origin_id,
        COALESCE(sum(m.quantity),0)::text quantity,COALESCE(sum(m.weight),0)::text weight
        ${raw ? `,origin.business_date,origin.payload#>>'{snapshots,warehouse,name}' warehouse_name,
          origin.payload#>>'{snapshots,party,name}' supplier_name,origin.payload->>'orderNumber' order_number,
          COALESCE(-sum(m.weight) FILTER (WHERE activity.payload->>'kind'='raw_out'),0)::text issued_weight,
          COALESCE(sum(m.weight) FILTER (WHERE activity.payload->>'kind'='raw_return'),0)::text returned_weight` : ""}
        ${lotSource}
        LEFT JOIN movements m ON m.lot_id=l.id AND m.business_date<=$2
        ${raw ? `LEFT JOIN documents activity ON activity.id=m.document_id ${activityScope}` : ""}
        ${where}
        GROUP BY l.id,l.category,l.item_id,l.warehouse_id,l.batch,l.snapshot,l.origin_id
        ${raw ? ",origin.business_date,warehouse_name,supplier_name,order_number" : ""}
        ORDER BY l.batch ${f.sort},l.id LIMIT $${v.length - 1} OFFSET $${v.length}`,
      v,
    );
    return { data: mask(data, user), total: Number(count?.total ?? 0), summary: count?.summary };
  }
  async trace(id: string, user: User) {
    const [lot] = await rows<Lot>("SELECT * FROM lots WHERE id=$1", [id]);
    if (!lot) throw new NotFoundException("库存不存在");
    permit(
      user,
      `${lot.category === "product" ? "warehouse" : lot.category}:view`,
    );
    inScope(user, null, lot.warehouse_id);
    const v: unknown[] = [id];
    const scope = scopeSql(user, "d", v);
    const movements = await rows(
      `SELECT m.*,d.number,d.kind,d.payload->'snapshots' snapshots,d.payload->>'operator' operator
        ${lot.category === "raw" ? ",d.payload->>'recipient' recipient,d.payload->>'purpose' purpose,d.payload->>'department' department" : ""}
        FROM movements m JOIN documents d ON d.id=m.document_id WHERE m.lot_id=$1 ${scope} ORDER BY m.business_date,m.id`,
      v,
    );
    const origin = await this.get(lot.origin_id, user);
    const linked = await rows<{
      issue_id: string; issue_line: number; weight: string; number: string;
      lines: Document["payload"]["lines"];
      customer_id: string | null; warehouse_id: string; workshop_id: string | null;
    }>(
      `SELECT ml.*,d.number,d.customer_id,d.warehouse_id,d.workshop_id,d.payload->'lines' lines FROM material_links ml JOIN documents d ON d.id=ml.issue_id WHERE ml.production_id=$1`,
      [lot.origin_id],
    );
    if (linked.length) permit(user, "raw:view");
    for (const material of linked)
      inScope(user, material.customer_id, material.warehouse_id, material.workshop_id);
    const materials = linked.map(({ customer_id: _, warehouse_id: __, workshop_id: ___, ...material }) => material);
    return mask({ lot, origin, movements, materials }, user);
  }
}
