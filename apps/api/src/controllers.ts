import {
  BadRequestException,
  Body,
  Controller,
  ConflictException,
  Delete,
  Get,
  Header,
  StreamableFile,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";
import {
  AuthGuard,
  AuthRequest,
  hashPassword,
  inScope,
  login,
  logout,
  permit,
  scopeSql,
} from "./auth";
import { audit, pool, rows, transaction } from "./db";
import { currentYear, firstYear, lastYear, lunarYears } from "./lunarYear";
import {
  date,
  documentInput,
  filters,
  freightFields,
  masterInput,
  Master,
  permissions,
  userInput,
  uuid,
} from "./schema";
import { DocumentsService, mask, master } from "./documents";
import { allocationInput, chargePaymentInput, FinanceService, paymentInput, shipmentReceiptInput, shipmentReceiptEntryInput, shipmentReceiptAmountInput } from "./finance";
import { tubeReturnInput, tubeShipmentEditInput, tubeDepositReceiptInput, tubeDepositAssignmentInput, tubeDepositCorrectionInput, TubesService } from "./tubes";
import { customerStatement, statementInput } from "./customerStatement";
import { DashboardService } from "./dashboard";
import { attachmentInput, AttachmentsService } from "./attachments";
import { dictionaryShipments } from "./dictionaryShipments";
import { freightHistory, freightInput, freightRange, payFreight, voidFreight } from "./freight";
import { shipmentExport, shipmentExportInput, shipmentReportFields } from "./shipmentExport";
import { lockDictionaryCodes, nextDictionaryCode } from "./dictionaryCodes";
import { officeMovementInput, officeReturnsFilter, OfficeService } from "./office";
const reasonInput = z
  .object({ reason: z.string().trim().min(2).max(300) })
  .strict();
const dictionaryWriteInput = masterInput.partial({ code: true });

function excelFile({ bytes, filename }: { bytes: Buffer; filename: string }) {
  return new StreamableFile(bytes, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    disposition: "attachment; filename*=UTF-8''" + encodeURIComponent(filename),
  });
}

@Controller("api")
export class PublicController {
  @Get("health") async health() {
    await pool.query("SELECT 1");
    return { status: "ok", service: "hairi-erp" };
  }
  @Get("auth/years") years() {
    return { current: currentYear().year, years: lunarYears };
  }
  @Post("auth/login") async login(
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    const p = z
      .object({
        username: z.string().min(1).max(40),
        password: z.string().min(1).max(200),
        lunarYear: z.number().int().min(firstYear).max(lastYear).optional(),
      })
      .strict()
      .parse(body);
    return login(p.username, p.password, req.ip ?? "local", p.lunarYear);
  }
}
@Controller("api/auth")
@UseGuards(AuthGuard)
export class AuthController {
  @Get("me") me(@Req() req: AuthRequest) {
    return req.user;
  }
  @Post("logout") logout(@Req() req: AuthRequest) {
    return logout(req.headers.authorization!.slice(7)).then(() => ({
      ok: true,
    }));
  }
}
@Controller("api/dictionary")
@UseGuards(AuthGuard)
export class DictionaryController {
  @Get() async list(@Query() query: unknown, @Req() req: AuthRequest) {
    const f = filters.safeExtend({ withShipments: z.literal("1").optional() }).parse(query);
    if (!req.user.permissions.some((p) => p.endsWith(":view")))
      permit(req.user, "dictionary:view");
    const v: unknown[] = [];
    let w = "WHERE true";
    if (f.kind) {
      masterInput.shape.kind.parse(f.kind);
      v.push(f.kind);
      w += ` AND m.kind=$${v.length}`;
    } else {
      w += " AND m.kind NOT IN ('customer','supplier')";
    }
    if (
      ["customer", "supplier"].includes(f.kind ?? "") &&
      req.user.customer_ids !== null
    ) {
      v.push(req.user.customer_ids);
      w += ` AND m.id=ANY($${v.length}::uuid[])`;
    }
    if (f.kind === "warehouse" && req.user.warehouse_ids !== null) {
      v.push(req.user.warehouse_ids);
      w += ` AND m.id=ANY($${v.length}::uuid[])`;
    }
    if (f.kind === "workshop" && req.user.workshop_ids !== null) {
      v.push(req.user.workshop_ids);
      w += ` AND m.id=ANY($${v.length}::uuid[])`;
    }
    if (f.q) {
      v.push(`%${f.q}%`);
      const spec = ["raw", "product", "tube"].includes(f.kind ?? "") ? ` OR m.data->>'spec' ILIKE $${v.length}` : "";
      w += ` AND (m.name ILIKE $${v.length} OR m.code ILIKE $${v.length}${spec})`;
    }
    const [count] = await rows<{ total: string }>(
      `SELECT count(*) total FROM masters m ${w}`,
      v,
    );
    v.push(f.pageSize, (f.page - 1) * f.pageSize);
    const data = await rows<Master>(
      `SELECT * FROM masters m ${w} ORDER BY code LIMIT $${v.length - 1} OFFSET $${v.length}`,
      v,
    );
    const result = { data: mask(data, req.user), total: Number(count?.total ?? 0) };
    if (!f.withShipments || (f.kind !== "logistics" && f.kind !== "salesperson") || !data.length) return result;
    permit(req.user, "dictionary:view");
    const { summaries } = await dictionaryShipments(f.kind, data.map(m => m.id), req.user);
    const byId = new Map(summaries.map(summary => [summary.owner, summary]));
    return { ...result, data: result.data.map(m => ({ ...m, shipments: byId.get(m.id) })) };
  }
  @Get(":id/shipments") async shipments(@Param("id") id: string, @Query() query: unknown, @Req() req: AuthRequest) {
    permit(req.user, "dictionary:view");
    const f = filters.safeExtend({ kind: z.enum(["logistics", "salesperson"]) }).parse(query);
    const { summaries, data } = await dictionaryShipments(f.kind, [uuid.parse(id)], req.user, f);
    return { data, total: summaries[0]?.count ?? 0, summary: summaries[0] };
  }
  @Post() save(@Body() body: unknown, @Req() req: AuthRequest) {
    return this.write(body, req);
  }
  @Patch(":id") edit(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.write(body, req, uuid.parse(id));
  }
  async write(body: unknown, req: AuthRequest, id?: string) {
    permit(req.user, `dictionary:${id ? "edit" : "create"}`);
    const p = dictionaryWriteInput.parse(body);
    if (p.data.referencePrice !== undefined) permit(req.user, "price:edit");
    return transaction(async (c) => {
      // Serialize code changes with automatic allocation for the same kind.
      await lockDictionaryCodes(c, p.kind);
      if (p.data.salespersonId) {
        const linked = await rows(
          "SELECT id FROM masters WHERE id=$1 AND kind='salesperson' FOR KEY SHARE",
          [p.data.salespersonId],
          c,
        );
        if (!linked.length) throw new BadRequestException("销售员档案不存在");
      }
      if (id) {
        const old = (
          await rows<Master>(
            "SELECT * FROM masters WHERE id=$1 FOR UPDATE",
            [id],
            c,
          )
        )[0];
        if (!old) throw new NotFoundException();
        if (old.kind !== p.kind)
          throw new BadRequestException("不能更改档案类型");
        if (["customer", "supplier"].includes(p.kind)) inScope(req.user, id);
        if (p.kind === "warehouse") inScope(req.user, null, id);
        if (p.kind === "workshop") inScope(req.user, null, null, id);
        await c.query(
          "UPDATE masters SET code=$2,name=$3,active=$4,data=$5 WHERE id=$1",
          [id, p.code ?? old.code, p.name, p.active, p.data],
        );
      } else {
        const code = p.code ?? await nextDictionaryCode(c, p.kind);
        const [m] = await rows<{ id: string }>(
          "INSERT INTO masters(kind,code,name,active,data) VALUES($1,$2,$3,$4,$5) RETURNING id",
          [p.kind, code, p.name, p.active, p.data],
          c,
        );
        id = m!.id;
      }
      await audit(c, req.user.id, "dictionary.save", id!);
      return { id };
    });
  }
  @Delete(":id") async remove(
    @Param("id") input: string,
    @Req() req: AuthRequest,
  ) {
    permit(req.user, "dictionary:edit");
    const id = uuid.parse(input);
    const referenced = "该档案已被业务或授权引用，不能删除；请编辑档案并停用";
    try {
      return await transaction(async (c) => {
        const [record] = await rows<Master>(
          "SELECT * FROM masters WHERE id=$1 FOR UPDATE",
          [id],
          c,
        );
        if (!record) throw new NotFoundException("档案不存在");
        if (record.kind === "office")
          throw new BadRequestException("办公物料不支持从字典中删除");
        if (record.kind === "customer" || record.kind === "supplier") inScope(req.user, record.id);
        if (record.kind === "warehouse") inScope(req.user, null, id);
        if (record.kind === "workshop") inScope(req.user, null, null, id);
        // Drafts store master IDs in JSON. Payments store the settlement name instead of an ID.
        const [usage] = await rows<{ used: boolean }>(
          `SELECT EXISTS (
            SELECT 1 FROM documents WHERE customer_id=$1 OR warehouse_id=$1 OR workshop_id=$1
              OR payload->>'logisticsId'=$1::text OR payload->>'salespersonId'=$1::text
              OR lower(payload->>'receiverId')=$1::text
              OR EXISTS (SELECT 1 FROM jsonb_each(payload->'snapshots') s WHERE s.value->>'id'=$1::text)
              OR ($2 IN ('raw','product') AND EXISTS (
                SELECT 1 FROM jsonb_array_elements(payload->'lines') line WHERE lower(line->>'itemId')=$1::text))
              OR ($2='raw' AND EXISTS (
                SELECT 1 FROM jsonb_array_elements_text(payload->'rawMaterialIds') raw WHERE lower(raw.value)=$1::text))
              OR ($2='tube' AND EXISTS (
                SELECT 1 FROM jsonb_array_elements(payload->'tubes') tube WHERE lower(tube->>'specId')=$1::text))
            UNION ALL SELECT 1 FROM masters WHERE data->>'salespersonId'=$1::text
            UNION ALL SELECT 1 FROM users WHERE $1=ANY(customer_ids) OR $1=ANY(warehouse_ids) OR $1=ANY(workshop_ids)
            UNION ALL SELECT 1 FROM plans WHERE workshop_id=$1 OR item_id=$1
            UNION ALL SELECT 1 FROM lots WHERE item_id=$1
            UNION ALL SELECT 1 FROM payments WHERE party_id=$1 OR ($2='method' AND method=$3)
            UNION ALL SELECT 1 FROM tube_deposit_receipts WHERE $2='method' AND method=$3
            UNION ALL SELECT 1 FROM freight_payments WHERE carrier_id=$1 OR ($2='method' AND method=$3)
            UNION ALL SELECT 1 FROM charges WHERE party_id=$1 OR item_id=$1
            UNION ALL SELECT 1 FROM tube_issues WHERE customer_id=$1 OR spec_id=$1
          ) AS used`,
          [record.id, record.kind, record.name],
          c,
        );
        if (usage?.used) throw new ConflictException(referenced);
        await c.query("DELETE FROM masters WHERE id=$1", [id]);
        await audit(c, req.user.id, "dictionary.delete", id, {
          kind: record.kind,
          code: record.code,
          name: record.name,
        });
        return { ok: true };
      });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "23503")
        throw new ConflictException(referenced);
      throw error;
    }
  }
  @Post("plans") async plan(@Body() body: unknown, @Req() req: AuthRequest) {
    permit(req.user, "dictionary:edit");
    const p = z
      .object({
        businessDate: date,
        workshopId: uuid,
        itemId: uuid,
        weight: z.coerce.number().positive().max(1e9),
      })
      .strict()
      .parse(body);
    inScope(req.user, null, null, p.workshopId);
    return transaction(async (c) => {
      await master(c, p.workshopId, "workshop");
      await master(c, p.itemId, "product");
      await c.query(
        "INSERT INTO plans(business_date,workshop_id,item_id,weight) VALUES($1,$2,$3,$4) ON CONFLICT(business_date,workshop_id,item_id) DO UPDATE SET weight=EXCLUDED.weight",
        [p.businessDate, p.workshopId, p.itemId, p.weight],
      );
      await audit(c, req.user.id, "plan.save", p.workshopId, {
        date: p.businessDate,
      });
      return { ok: true };
    });
  }
}
@Controller("api/documents")
@UseGuards(AuthGuard)
export class DocumentsController {
  constructor(
    @Inject(DocumentsService) private readonly service: DocumentsService,
  ) {}
  @Get() list(@Query() query: unknown, @Req() req: AuthRequest) {
    return this.service.list(filters.parse(query), req.user);
  }
  @Get("raw-return/sources") rawReturnSources(@Query() query: unknown, @Req() req: AuthRequest) {
    return this.service.rawReturnSources(filters.parse(query), req.user);
  }
  @Get("shipment-report") async shipmentReport(@Query() query: unknown, @Req() req: AuthRequest) {
    const f = filters.safeExtend({ ...shipmentReportFields, grouped: z.literal("1").optional() }).parse(query);
    const { summaries, data, owners } = await dictionaryShipments(f.kind, f.ownerId ? [f.ownerId] : undefined, req.user, f);
    return { data: data ?? [], owners, total: summaries[0]?.count ?? 0, summary: summaries[0] };
  }
  @Get("shipment-report/export")
  @Header("Cache-Control", "private, no-store")
  async exportShipmentReport(@Query() query: unknown, @Req() req: AuthRequest) {
    return excelFile(await shipmentExport(shipmentExportInput.parse(query), req.user));
  }
  @Get(":id/raw-return-lines") rawReturnLines(@Param("id") id: string, @Req() req: AuthRequest) {
    return this.service.rawReturnLines(uuid.parse(id), req.user);
  }
  @Get(":id") async get(@Param("id") id: string, @Req() req: AuthRequest) {
    return mask(await this.service.get(uuid.parse(id), req.user), req.user);
  }
  @Post() create(@Body() body: unknown, @Req() req: AuthRequest) {
    return this.service
      .save(documentInput.parse(body), req.user)
      .then((d) => mask(d, req.user));
  }
  @Post("production/save") saveProduction(@Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.saveProduction(documentInput.parse(body), req.user);
  }
  @Post("warehouse/save") saveWarehouse(@Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.saveWarehouse(documentInput.parse(body), req.user);
  }
  @Patch(":id/warehouse/save") saveExistingWarehouse(@Param("id") id: string, @Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.saveWarehouse(documentInput.parse(body), req.user, uuid.parse(id));
  }
  @Post(":id/warehouse/ship") shipWarehouse(@Param("id") id: string, @Body() body: unknown, @Req() req: AuthRequest) {
    const input = z.object({ logisticsId: uuid, ...freightFields, waybill: z.string().trim().max(300).optional(),
      vehicle: z.string().trim().max(300).optional(), expectedRevision: z.number().int().nonnegative() }).strict().parse(body);
    return this.service.verifyShipment(uuid.parse(id), input, req.user);
  }
  @Post(":id/warehouse/delete") deleteWarehouse(@Param("id") id: string, @Body() body: unknown, @Req() req: AuthRequest) {
    const input = reasonInput.extend({ expectedRevision: z.number().int().nonnegative() }).parse(body);
    return this.service.deleteWarehouse(uuid.parse(id), input.expectedRevision, input.reason, req.user);
  }
  @Patch(":id/production/save") saveExistingProduction(
    @Param("id") id: string, @Body() body: unknown, @Req() req: AuthRequest,
  ) {
    return this.service.saveProduction(documentInput.parse(body), req.user, uuid.parse(id));
  }
  @Post("raw-out/save") saveRawOut(
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.service.saveRawOut(documentInput.parse(body), req.user);
  }
  @Patch(":id/raw-out/save") saveExistingRawOut(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.service.saveRawOut(
      documentInput.parse(body),
      req.user,
      uuid.parse(id),
    );
  }
  @Post("raw-return/save") saveRawReturn(@Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.saveRawReturn(documentInput.parse(body), req.user);
  }
  @Patch(":id/raw-return/save") saveExistingRawReturn(
    @Param("id") id: string, @Body() body: unknown, @Req() req: AuthRequest,
  ) {
    return this.service.saveRawReturn(documentInput.parse(body), req.user, uuid.parse(id));
  }
  @Patch(":id") edit(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.service
      .save(documentInput.parse(body), req.user, uuid.parse(id))
      .then((d) => mask(d, req.user));
  }
  @Post(":id/post") post(@Param("id") id: string, @Req() req: AuthRequest) {
    return this.service.post(uuid.parse(id), req.user);
  }
  @Post(":id/void") void(@Param("id") id: string, @Req() req: AuthRequest) {
    return this.service.void(uuid.parse(id), req.user);
  }
  @Post(":id/reverse") reverse(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    const p = reasonInput.extend({ businessDate: date }).parse(body);
    return this.service.reverse(
      uuid.parse(id),
      req.user,
      p.businessDate,
      p.reason,
    );
  }
}
@Controller("api/inventory")
@UseGuards(AuthGuard)
export class InventoryController {
  constructor(
    @Inject(DocumentsService) private readonly service: DocumentsService,
  ) {}
  @Get("product/batches") productBatches(@Query() q: unknown, @Req() req: AuthRequest) {
    return this.service.productBatches(filters.parse(q), req.user);
  }
  @Get("product/summary") productSummary(@Query() q: unknown, @Req() req: AuthRequest) {
    const term = z.string().trim().max(300).optional();
    return this.service.productSummary(z.object({
      warehouseId: uuid.optional(), end: date, name: term, spec: term,
    }).strict().parse(q), req.user);
  }
  @Get("lot/:id/records") batchRecords(@Param("id") id: string, @Req() req: AuthRequest) {
    return this.service.batchRecords(uuid.parse(id), req.user);
  }
  @Get("lot/:id/movements/:direction") productMovementHistory(
    @Param("id") id: string, @Param("direction") direction: string, @Query() q: unknown, @Req() req: AuthRequest,
  ) {
    return this.service.productMovementHistory(uuid.parse(id), z.enum(["inbound", "outbound"]).parse(direction), filters.parse(q), req.user);
  }
  @Get(":category") list(
    @Param("category") category: string,
    @Query() q: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.service.inventory(
      z.enum(["product", "raw", "office"]).parse(category),
      category === "product" ? filters.safeExtend({
        spec: z.string().trim().max(300).optional(), withSummary: z.literal("1").optional(),
      }).parse(q) : filters.parse(q),
      req.user,
    );
  }
  @Get("lot/:id") trace(@Param("id") id: string, @Req() req: AuthRequest) {
    return this.service.trace(uuid.parse(id), req.user);
  }
}
@Controller("api/finance")
@UseGuards(AuthGuard)
export class FinanceController {
  constructor(
    @Inject(FinanceService) private readonly service: FinanceService,
  ) {}
  @Get() report(@Query() q: unknown, @Req() req: AuthRequest) {
    return this.service.report(filters.parse(q), req.user);
  }
  @Get("freight/:owner/payments") freight(@Param("owner") owner: string, @Query() q: unknown, @Req() req: AuthRequest) {
    return freightHistory(uuid.parse(owner), freightRange.parse(q), req.user);
  }
  @Post("freight/:owner/payments") payFreight(@Param("owner") owner: string, @Body() body: unknown, @Req() req: AuthRequest) {
    return payFreight(uuid.parse(owner), freightInput.parse(body), req.user);
  }
  @Post("freight/payments/:id/void") cancelFreight(@Param("id") id: string, @Req() req: AuthRequest) {
    return voidFreight(uuid.parse(id), req.user);
  }
  @Get("customer-statement")
  @Header("Cache-Control", "private, no-store")
  async statement(@Query() q: unknown, @Req() req: AuthRequest) {
    return excelFile(await customerStatement(statementInput.parse(q), req.user));
  }
  @Get("shipments") shipments(@Query() q: unknown, @Req() req: AuthRequest) {
    return this.service.shipments(filters.parse(q), req.user);
  }
  @Post("shipments/:id/receipt") receipt(@Param("id") id: string, @Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.setShipmentReceipt(uuid.parse(id), shipmentReceiptInput.parse(body), req.user);
  }
  @Get("shipments/:id/receipts") receipts(@Param("id") id: string, @Req() req: AuthRequest) {
    return this.service.shipmentReceipts(uuid.parse(id), req.user);
  }
  @Post("shipments/:id/receipts") addReceipt(@Param("id") id: string, @Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.addShipmentReceipt(uuid.parse(id), shipmentReceiptEntryInput.parse(body), req.user);
  }
  @Post("shipments/:id/receipts/:paymentId/amount") editReceipt(@Param("id") id: string, @Param("paymentId") paymentId: string, @Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.editShipmentReceipt(uuid.parse(id), uuid.parse(paymentId), shipmentReceiptAmountInput.parse(body), req.user);
  }
  @Post("shipments/:id/confirm") confirmShipment(@Param("id") id: string, @Req() req: AuthRequest) {
    return this.service.confirmShipment(uuid.parse(id), req.user);
  }
  @Post("charges/:id/confirm") confirm(
    @Param("id") id: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.confirm(uuid.parse(id), req.user);
  }
  @Post("payments") payment(@Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.payment(paymentInput.parse(body), req.user);
  }
  @Post("charges/:id/payments") payCharge(@Param("id") id: string, @Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.payCharge(uuid.parse(id), chargePaymentInput.parse(body), req.user);
  }
  @Post("allocations") allocate(
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.service.allocate(allocationInput.parse(body), req.user);
  }
  @Post("allocations/:id/revoke") revoke(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.service.revoke(
      uuid.parse(id),
      reasonInput.parse(body).reason,
      req.user,
    );
  }
}
@Controller("api/office")
@UseGuards(AuthGuard)
export class OfficeController {
  constructor(@Inject(OfficeService) private readonly service: OfficeService) {}
  @Get() list(@Query() q: unknown, @Req() req: AuthRequest) {
    return this.service.list(filters.parse(q), req.user);
  }
  @Get("history") history(@Query() q: unknown, @Req() req: AuthRequest) {
    return this.service.history(filters.parse(q), req.user);
  }
  @Get("returns") returns(@Query() q: unknown, @Req() req: AuthRequest) {
    const { itemId, warehouseId } = officeReturnsFilter.parse(q);
    return this.service.returnOptions(itemId, warehouseId, req.user);
  }
  @Post("movements") record(@Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.record(officeMovementInput.parse(body), req.user);
  }
}
@Controller("api/tubes")
@UseGuards(AuthGuard)
export class TubesController {
  constructor(@Inject(TubesService) private readonly service: TubesService) {}
  @Get() report(@Query() q: unknown, @Req() req: AuthRequest) {
    return this.service.report(filters.parse(q), req.user);
  }
  @Post("returns") return(@Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.return(tubeReturnInput.parse(body), req.user);
  }
  @Get("shipments/:id") shipmentDetails(@Param("id") id: string, @Req() req: AuthRequest) {
    return this.service.shipmentDetails(uuid.parse(id), req.user);
  }
  @Patch("shipments/:id") editShipment(@Param("id") id: string, @Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.editShipment(uuid.parse(id), tubeShipmentEditInput.parse(body), req.user);
  }
  @Get("shipments/:id/receipts") receipts(@Param("id") id: string, @Req() req: AuthRequest, @Query("issueId") issueId?: string) {
    return this.service.receipts(uuid.parse(id), req.user, uuid.optional().parse(issueId));
  }
  @Post("shipments/:id/receipts/:receiptId/issue") assignReceipt(
    @Param("id") id: string, @Param("receiptId") receiptId: string, @Body() body: unknown, @Req() req: AuthRequest,
  ) {
    return this.service.assignReceipt(uuid.parse(id), uuid.parse(receiptId), tubeDepositAssignmentInput.parse(body), req.user);
  }
  @Post("shipments/:id/receipts") addReceipt(@Param("id") id: string, @Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.addReceipt(uuid.parse(id), tubeDepositReceiptInput.parse(body), req.user);
  }
  @Post("shipments/:id/receipts/:receiptId/amount") correctReceipt(
    @Param("id") id: string, @Param("receiptId") receiptId: string, @Body() body: unknown, @Req() req: AuthRequest,
  ) {
    return this.service.correctReceipt(uuid.parse(id), uuid.parse(receiptId), tubeDepositCorrectionInput.parse(body), req.user);
  }
}
@Controller("api/dashboard")
@UseGuards(AuthGuard)
export class DashboardController {
  constructor(
    @Inject(DashboardService) private readonly service: DashboardService,
  ) {}
  @Get() report(@Query() q: unknown, @Req() req: AuthRequest) {
    return this.service.report(filters.parse(q), req.user);
  }
}
@Controller("api/attachments")
@UseGuards(AuthGuard)
export class AttachmentsController {
  constructor(
    @Inject(AttachmentsService) private readonly service: AttachmentsService,
  ) {}
  @Get() list(@Query("documentId") id: string, @Req() req: AuthRequest) {
    return this.service.list(uuid.parse(id), req.user);
  }
  @Post("authorize") create(@Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.create(attachmentInput.parse(body), req.user);
  }
  @Post(":id/complete") complete(
    @Param("id") id: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.complete(uuid.parse(id), req.user);
  }
  @Get(":id/download") download(
    @Param("id") id: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.download(uuid.parse(id), req.user);
  }
}
@Controller("api/system")
@UseGuards(AuthGuard)
export class SystemController {
  @Get("roles") async roles(@Req() req: AuthRequest) {
    permit(req.user, "system:view");
    return {
      data: await rows("SELECT * FROM roles ORDER BY name"),
      availablePermissions: permissions,
    };
  }
  @Post("roles") async role(@Body() body: unknown, @Req() req: AuthRequest) {
    permit(req.user, "system:edit");
    const p = z
      .object({
        name: z.string().min(1).max(50),
        permissions: z
          .array(z.string().refine((v) => permissions.includes(v), "未知权限"))
          .max(100),
      })
      .strict()
      .parse(body);
    return transaction(async (c) => {
      const [r] = await rows<{ id: string }>(
        "INSERT INTO roles(name,permissions) VALUES($1,$2) RETURNING *",
        [p.name, p.permissions],
        c,
      );
      await audit(c, req.user.id, "role.create", r!.id);
      return r!;
    });
  }
  @Get("users") async users(@Req() req: AuthRequest) {
    permit(req.user, "system:view");
    return rows(
      "SELECT id,username,name,active,role_ids,customer_ids,warehouse_ids,workshop_ids,last_login FROM users ORDER BY username",
    );
  }
  @Post("users") create(@Body() body: unknown, @Req() req: AuthRequest) {
    return this.save(body, req);
  }
  @Patch("users/:id") edit(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.save(body, req, uuid.parse(id));
  }
  async save(body: unknown, req: AuthRequest, id?: string) {
    permit(req.user, "system:edit");
    const p = userInput.parse(body);
    if (!id && !p.password)
      throw new BadRequestException("新用户密码必填，至少 12 个字符");
    return transaction(async (c) => {
      const roles = await rows<{ id: string }>(
        "SELECT id FROM roles WHERE id=ANY($1::uuid[])",
        [p.roleIds],
        c,
      );
      if (roles.length !== new Set(p.roleIds).size)
        throw new BadRequestException("角色不存在");
      if (id === req.user.id)
        throw new BadRequestException(
          "当前会话不可修改自身账户，请由另一管理员操作",
        );
      for (const [ids, kind] of [
        [p.customerIds, ["customer", "supplier"]],
        [p.warehouseIds, ["warehouse"]],
        [p.workshopIds, ["workshop"]],
      ] as const) {
        if (ids) {
          const result = await c.query(
            "SELECT id FROM masters WHERE id=ANY($1::uuid[]) AND kind=ANY($2::text[]) FOR KEY SHARE",
            [ids, kind],
          );
          if (result.rowCount !== new Set(ids).size)
            throw new BadRequestException("数据范围档案不存在");
        }
      }
      if (id) {
        const result = await c.query(
          "UPDATE users SET username=$2,name=$3,active=$4,role_ids=$5,customer_ids=$6,warehouse_ids=$7,workshop_ids=$8,password_hash=COALESCE($9,password_hash) WHERE id=$1",
          [
            id,
            p.username,
            p.name,
            p.active,
            p.roleIds,
            p.customerIds,
            p.warehouseIds,
            p.workshopIds,
            p.password ? hashPassword(p.password) : null,
          ],
        );
        if (!result.rowCount) throw new NotFoundException();
        await c.query("DELETE FROM sessions WHERE user_id=$1", [id]);
      } else {
        const [u] = await rows<{ id: string }>(
          "INSERT INTO users(username,name,password_hash,active,role_ids,customer_ids,warehouse_ids,workshop_ids) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
          [
            p.username,
            p.name,
            hashPassword(p.password!),
            p.active,
            p.roleIds,
            p.customerIds,
            p.warehouseIds,
            p.workshopIds,
          ],
          c,
        );
        id = u!.id;
      }
      await audit(c, req.user.id, "user.save", id!, { active: p.active });
      return { id };
    });
  }
  @Get("audit") async logs(@Query() q: unknown, @Req() req: AuthRequest) {
    permit(req.user, "system:view");
    const f = filters.parse(q);
    const [count] = await rows<{ total: string }>(
      "SELECT count(*) total FROM audit",
    );
    const entries = await rows<{
      action: string;
      details: Record<string, unknown>;
    }>(
      "SELECT a.*,u.name operator FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT $1 OFFSET $2",
      [f.pageSize, (f.page - 1) * f.pageSize],
    );
    const reference = z.object({
      customerId: uuid.optional(),
      warehouseId: uuid,
      workshopId: uuid.optional(),
    });
    const scope = z.object({ before: reference, after: reference });
    const visible = (value: z.infer<typeof reference>) =>
      (req.user.customer_ids === null ||
        !value.customerId ||
        req.user.customer_ids.includes(value.customerId)) &&
      (req.user.warehouse_ids === null ||
        req.user.warehouse_ids.includes(value.warehouseId)) &&
      (req.user.workshop_ids === null ||
        !value.workshopId ||
        req.user.workshop_ids.includes(value.workshopId));
    return {
      data: mask(
        entries.map((entry) => {
          if (["finance.receipt.change", "finance.payable.payment"].includes(entry.action)) {
            const data = reference.safeParse(entry.details);
            if (req.user.permissions.includes("finance:view") && req.user.permissions.includes("price:view") && data.success && visible(data.data)) return entry;
            return { ...entry, details: { redacted: true } };
          }
          if (entry.action !== "raw_in.correct") return entry;
          const details = scope.safeParse(entry.details);
          if (
            req.user.permissions.includes("raw:view") &&
            details.success &&
            visible(details.data.before) &&
            visible(details.data.after)
          )
            return entry;
          return {
            ...entry,
            details: { mode: entry.details.mode, redacted: true },
          };
        }),
        req.user,
      ),
      total: Number(count?.total),
    };
  }
}
