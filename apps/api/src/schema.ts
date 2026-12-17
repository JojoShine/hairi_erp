import { z } from "zod";
export const uuid = z.uuid();
export const date = z.iso.date();
const text = z.string().trim().max(300);
export const decimal = z
  .union([z.number(), z.string()])
  .transform(String)
  .refine(
    (v) => /^\d{1,12}(\.\d{1,4})?$/.test(v),
    "请输入非负数字，最多 4 位小数",
  );
export const weight = decimal.refine(
  (v) => /^\d+(\.\d{1,3})?$/.test(v),
  "重量精度最多 3 位",
);
export const kindSchema = z.enum([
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
]);
export const masterKind = z.enum([
  "customer",
  "supplier",
  "logistics",
  "workshop",
  "salesperson",
  "raw",
  "product",
  "warehouse",
  "tube",
  "office",
  "method",
  "receiver",
]);
export const masterInput = z
  .object({
    kind: masterKind,
    code: text.min(1),
    name: text.min(1),
    active: z.boolean().default(true),
    data: z
      .object({
        contact: text.optional(),
        phone: text.optional(),
        address: text.optional(),
        spec: text.optional(),
        variety: text.optional(),
        grade: text.optional(),
        unit: text.optional(),
        threshold: weight.optional(),
        referencePrice: decimal.optional(),
        salespersonId: uuid.optional(),
        userId: uuid.optional(),
        category: text.optional(),
        manager: text.optional(),
        notes: text.optional(),
      })
      .strict()
      .default({}),
  })
  .strict();
export const freightFields = {
  freightAmount: decimal.refine(v => /^\d+(\.\d{1,2})?$/.test(v), "物流费用最多两位小数").optional(),
  freightMethod: z.enum(["prepaid", "collect"]).optional(),
};
export const lineInput = z
  .object({
    lotId: uuid.optional(),
    itemId: uuid.optional(),
    itemName: text.min(1).optional(),
    batch: text.optional(),
    spec: text.optional(),
    variety: text.optional(),
    lotNumber: text.optional(),
    grade: text.optional(),
    gross: weight.optional(),
    tare: weight.optional(),
    weight: weight.default("0"),
    quantity: decimal.default("0"),
    unitPrice: decimal.optional(),
    priceUnit: z.enum(["kg", "ton", "piece"]).default("piece"),
    sourceLine: z.number().int().nonnegative().optional(),
  })
  .strict();
export const documentInput = z
  .object({
    kind: kindSchema,
    businessDate: date,
    customerId: uuid.optional(),
    warehouseId: uuid,
    workshopId: uuid.optional(),
    operator: text.min(1),
    actualTime: z.iso.datetime({ offset: true }).optional(),
    notes: text.default(""),
    orderNumber: text.optional(),
    supplierLot: text.optional(),
    unloader: text.optional(),
    purpose: text.optional(),
    recipient: text.optional(),
    department: text.optional(),
    salespersonId: uuid.optional(),
    logisticsId: uuid.optional(),
    ...freightFields,
    receiverId: uuid.optional(),
    vehicle: text.optional(),
    waybill: text.optional(),
    priceFlag: z
      .enum(["unconfirmed", "tax_inclusive", "tax_exclusive"])
      .default("unconfirmed"),
    sourceId: uuid.optional(),
    returnShipmentId: uuid.optional(),
    lines: z.array(lineInput.extend({ priceUnit: lineInput.shape.priceUnit.removeDefault().optional() })).min(1).max(100),
    tubes: z
      .array(
        z.object({
          specId: uuid,
          quantity: z.number().int().positive().max(1000000),
          unitPrice: decimal,
        }),
      )
      .max(20)
      .default([]),
    tubeDepositWaived: z.boolean().optional(),
    rawMaterialIds: z.array(uuid).max(100).optional(),
    materials: z
      .array(
        z.object({
          issueId: uuid,
          lineIndex: z.number().int().nonnegative(),
          weight: weight,
        }),
      )
      .max(100)
      .default([]),
    requestKey: uuid,
    expectedRevision: z.number().int().nonnegative().optional(),
  })
  .strict()
  .transform(p => ({
    ...p,
    lines: p.lines.map((line): Line => ({ ...line, priceUnit: line.priceUnit ?? (p.kind === "shipment" ? "kg" : "piece") })),
  }))
  .refine(p => p.kind !== "shipment" || p.lines.every(line => line.priceUnit === p.lines[0]?.priceUnit),
    "同一笔出库请使用相同的计价单位")
  .refine(p => (p.freightAmount === undefined && !p.freightMethod) || (p.kind === "shipment" && p.logisticsId),
    "请在销售出库中选择承运商后登记运费")
  .refine((p) => !p.returnShipmentId || p.kind === "return_in", "仅退货入库可登记关联发货单")
  .refine((p) => p.kind !== "return_in" || (!p.sourceId && p.lines.every((line) => !line.lotId && line.sourceLine === undefined)),
    "退货入库明细须按本次入库批次填写");
export type DocumentInput = z.infer<typeof documentInput>;
export type Line = z.infer<typeof lineInput>;
export interface Master {
  id: string;
  kind: z.infer<typeof masterKind>;
  code: string;
  name: string;
  active: boolean;
  data: z.infer<typeof masterInput>["data"];
}
export interface Document {
  id: string;
  number: string;
  kind: DocumentInput["kind"] | "reversal";
  business_date: string;
  status: "draft" | "posted" | "reversed" | "void";
  customer_id: string | null;
  warehouse_id: string;
  workshop_id: string | null;
  payload: Omit<DocumentInput, "lines"> & {
    lines: (Line & { normalizedUnitPrice?: string })[];
    snapshots?: Record<string, Master>;
    total?: string;
    deposit?: string;
    reason?: string;
    warehouseRevision?: number;
    fulfillment?: {
      state: "pending" | "verified" | "needs_review";
      verifiedBy?: string;
      verifiedName?: string;
      verifiedAt?: string;
    };
  };
  created_by: string;
  created_by_name?: string;
  raw_materials?: (Master | null)[];
  production_item_names?: (string | null)[];
  material_sources?: (Document | null)[];
  raw_summary?: { itemNames: string[]; batches: string[]; netWeight: string };
  created_at: string;
  posted_at: string | null;
  reverse_of: string | null;
}
export interface Lot {
  id: string;
  category: "raw" | "product" | "office";
  item_id: string;
  warehouse_id: string;
  batch: string;
  snapshot: Line & { name: string };
  quantity: string;
  weight: string;
  origin_id: string;
}
export interface RawInventoryLot extends Lot {
  warehouse_name: string | null;
  supplier_name: string | null;
  order_number: string | null;
  business_date: string;
  issued_weight: string;
  returned_weight: string;
}
export interface ProductBatch extends Lot {
  origin: Document;
  outboundCount: number;
  pendingCount: number;
}
export interface FreightRecord {
  id: string; business_date: string; operator: string; method: string; reason: string;
  amount: string; shipments: string; voided_at: string | null; complete: boolean;
}
export interface InventorySummary {
  data: { name: string; spec: string; warehouses: string; batches: number; quantity: string; weight: string }[];
  quantity: string;
  weight: string;
}
export interface ProductStockTotals {
  products: number;
  batches: number;
  quantity: string;
  weight: string;
}
export interface ProductMovementRecord {
  document_id: string;
  business_date: string;
  kind: Document["kind"];
  batches: string;
  warehouse: string;
  quantity: string;
  weight: string;
  operator: string | null;
}
export interface TubeShipmentDetail {
  waived: boolean;
  revision: number;
  deposit?: string;
  remainingDeposit?: string;
  issues: {
    id: string;
    name: string;
    spec: string | undefined;
    quantity: number;
    returned: number;
    balance: number;
    unit_price?: string;
  }[];
}
export interface OfficeStock {
  item_id: string;
  warehouse_id: string;
  name: string;
  warehouse: string;
  spec: string;
  unit: string;
  quantity: string;
  active: boolean;
}
export interface OfficeMovement extends Pick<OfficeStock, "item_id" | "name" | "warehouse" | "quantity" | "unit"> {
  document_id: string;
  kind: "office_out" | "office_return";
  status: "posted" | "reversed";
  business_date: string;
  recipient: string | null;
  department: string | null;
  purpose: string | null;
  notes: string | null;
}
export interface OfficeReturnOption {
  id: string;
  businessDate: string;
  recipient: string;
  department: string;
  quantity: string;
}
export interface LunarYear {
  year: number;
  start: string;
  end: string;
}
export interface User {
  lunarYear?: LunarYear;
  id: string;
  username: string;
  name: string;
  permissions: string[];
  role_ids: string[];
  customer_ids: string[] | null;
  warehouse_ids: string[] | null;
  workshop_ids: string[] | null;
}
export interface Charge {
  id: string;
  document_id: string;
  line_index: number;
  party_id: string;
  item_id: string;
  direction: "receivable" | "payable";
  amount: string;
  confirmed: boolean;
  allocated: string;
}
export const modules = [
  "dashboard",
  "raw",
  "warehouse",
  "finance",
  "tubes",
  "office",
  "dictionary",
  "system",
  "attachments",
] as const;
export const permissions = modules
  .flatMap((m) =>
    ["view", "create", "edit", "post", "reverse", "export"].map(
      (a) => `${m}:${a}`,
    ),
  )
  .concat(["price:view", "price:edit"]);
export const userInput = z
  .object({
    username: z.string().regex(/^[a-zA-Z0-9_-]{3,40}$/),
    name: text.min(1),
    password: z.string().min(12).max(200).optional(),
    active: z.boolean().default(true),
    roleIds: z.array(uuid).min(1).max(20),
    customerIds: z.array(uuid).nullable().default([]),
    warehouseIds: z.array(uuid).nullable().default([]),
    workshopIds: z.array(uuid).nullable().default([]),
  })
  .strict();
export const filters = z
  .object({
    start: date.optional(),
    end: date.optional(),
    customerId: uuid.optional(),
    itemId: uuid.optional(),
    warehouseId: uuid.optional(),
    workshopId: uuid.optional(),
    kind: z.string().max(30).optional(),
    status: z.enum(["draft", "posted", "reversed", "void"]).optional(),
    q: z.string().max(100).optional(),
    page: z.coerce.number().int().positive().default(1),
    pageSize: z.coerce.number().int().min(1).max(500).default(50),
    sort: z.enum(["asc", "desc"]).default("desc"),
  })
  .strict()
  .refine(
    (v) => !v.start || !v.end || v.start <= v.end,
    "开始日期须早于结束日期",
  );
export type Filters = z.infer<typeof filters>;
