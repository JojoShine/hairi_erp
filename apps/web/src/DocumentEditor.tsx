import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Col,
  DatePicker,
  Divider,
  Flex,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Space,
  Table,
  Typography,
} from "antd";
import dayjs, { Dayjs } from "dayjs";
import type { FormInstance } from "antd";
import { ClearOutlined, DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import {
  api,
  can,
  Document,
  DocumentInput,
  labels,
  freightMethods,
  lineCents,
  yuanFromCents,
  Lot,
  Master,
  num,
  Page,
  query,
  send,
  yuan,
} from "./api";
import { ErrorState, MasterSelect, useMutation, useResource, businessToday, yearLimits } from "./common";
import { useQuickCreate } from "./Dictionary";
import { rawIssueDescription } from "./RawMaterialDetail";
import { ProductionMaterials, ProductionMaterialSelect, productionItemName, ProductionNameField } from "./ProductionFields";
import { RawReturnLineTable, RawReturnSource } from "./RawReturnLines";
import { PrecisionInputNumber } from "./PrecisionInputNumber";
export function FreightFields({ required = false }: { required?: boolean }) {
  return <Row gutter={20}>
    <Col xs={24} sm={12}>
      <Form.Item name="freightMethod" label="运输方式（运费结算）" dependencies={["freightAmount"]}
        rules={[({ getFieldValue }) => ({ required: required || getFieldValue("freightAmount") != null, message: "请选择现结或到付" })]}>
        <Select placeholder="请选择运输方式" allowClear={!required}
          options={Object.entries(freightMethods).map(([value, label]) => ({ value, label }))} />
      </Form.Item>
    </Col>
    {can("price:view") && <Col xs={24} sm={12}>
      <Form.Item name="freightAmount" label="物流费用（元）"
        rules={[{ required: required && can("price:edit"), message: "请输入物流费用，无费用请填 0" }]}>
        <PrecisionInputNumber stringMode min="0" precision={2} disabled={!can("price:edit")}
          placeholder="请输入物流费用，最多两位小数" style={{ width: "100%" }} />
      </Form.Item>
    </Col>}
  </Row>;
}

interface EditorLine {
  lotId?: string;
  itemId?: string;
  itemName?: string;
  batch?: string;
  spec?: string;
  variety?: string;
  lotNumber?: string | number | null;
  grade?: string;
  gross?: string | number;
  tare?: string | number;
  weight: string | number;
  quantity: string | number;
  unitPrice?: string | number;
  priceUnit: "kg" | "ton" | "piece";
  sourceLine?: number;
}
interface Values {
  businessDate: Dayjs;
  warehouseId: string;
  workshopId?: string;
  customerId?: string;
  operator: string;
  actualTime: Dayjs;
  notes?: string;
  orderNumber?: string;
  unloader?: string;
  purpose?: string;
  recipient?: string;
  department?: string;
  salespersonId?: string;
  logisticsId?: string;
  freightAmount?: string | null;
  freightMethod?: DocumentInput["freightMethod"];
  receiverId?: string;
  vehicle?: string;
  waybill?: string;
  priceFlag: "unconfirmed" | "tax_inclusive" | "tax_exclusive";
  sourceId?: string;
  returnShipmentId?: string;
  lines: EditorLine[];
  tubes: TubeEditorValue[];
  tubeDepositWaived?: boolean;
  rawMaterialIds?: string[];
  materials: { issueId: string; lineIndex: number; weight: number | string }[];
}
interface TubeEditorValue {
  specId?: string;
  quantity?: number | null;
  unitPrice?: number | string | null;
}
export function hasTubeInput(tube?: TubeEditorValue) {
  return !!tube && Object.values(tube).some((value) => value !== undefined && value !== null && value !== "");
}
export function shipmentTubes(tubes: TubeEditorValue[], waived: boolean, preserveHiddenPrices = false): DocumentInput["tubes"] {
  return tubes.filter(hasTubeInput).map((tube) => {
    if (!tube.specId || tube.quantity == null || (!waived && !preserveHiddenPrices && tube.unitPrice == null))
      throw new Error("请完整填写筒管规格、数量和押金单价，或清空该行");
    return { specId: tube.specId, quantity: tube.quantity, unitPrice: waived ? "0" : String(tube.unitPrice ?? 0) };
  });
}
export function shipmentDescription(document: Document) {
  const p = document.payload;
  const batches = [...new Set(p.lines.flatMap((line) => line.batch ? [line.batch] : []))];
  return [
    p.businessDate,
    p.snapshots?.party?.name,
    batches.slice(0, 2).join("、"),
    batches.length > 2 ? `另 ${batches.length - 2} 个批次` : undefined,
  ].filter((value) => value?.trim()).join(" · ") || "查看原发货记录";
}
export function shipmentAvailability(lot: Lot, existing?: Document): Lot {
  // 更正时库存已经扣过原单，只有本单原批次可以加回原出库量。
  if (existing?.status !== "posted") return lot;
  const original = existing.payload.lines.find(line => line.lotId === lot.id);
  if (!original) return lot;
  return {
    ...lot,
    quantity: String(Number(lot.quantity) + Number(original.quantity)),
    weight: (Number(lot.weight) + Number(original.weight)).toFixed(3),
  };
}

export function shipmentStockError(lot: Pick<Lot, "quantity" | "weight">, field: "quantity" | "weight", value?: string | number | null) {
  if (value == null || value === "") return;
  const actual = Number(value);
  if (field === "quantity") {
    if (!Number.isInteger(actual) || actual <= 0) return "须为正整数";
    if (actual > Number(lot.quantity)) return `最多 ${num(lot.quantity)} 件`;
  } else {
    if (!Number.isFinite(actual) || actual <= 0) return "须大于 0 kg";
    if (actual > Number(lot.weight)) return `最多 ${num(lot.weight)} kg`;
  }
}

export function DocumentEditor({
  kind,
  existing,
  onClose,
  onSaved,
  combination = true,
  initialLot,
}: {
  kind: DocumentInput["kind"];
  existing?: Document;
  onClose: () => void;
  onSaved: () => void;
  combination?: boolean;
  initialLot?: Lot;
}) {
  const [form] = Form.useForm<Values>();
  const quickCreate = useQuickCreate();
  const fillItem = (index: number, item: Pick<Master, "data">) => {
    for (const key of ["spec", "variety", "grade"] as const)
      form.setFieldValue(["lines", index, key], item.data[key]);
  };
  const [savedId, setSavedId] = useState(existing?.id);
  const requestKey = useRef(
    existing?.payload.requestKey ?? crypto.randomUUID(),
  );
  const rawOut = kind === "raw_out";
  const rawReturn = kind === "raw_return";
  const returnIn = kind === "return_in";
  const namedProductInbound = kind === "production" || returnIn;
  const warehouseWorkflow = ["production", "opening", "return_in", "shipment", "shipment_return"].includes(kind);
  const { busy, run, error } = useMutation(rawOut ? "领料已保存" : rawReturn ? "退回已保存并加回库存" : "操作成功");
  const [selected, setSelected] = useState<string[]>(
    existing?.payload.lines.flatMap((l) => rawReturn
      ? l.sourceLine === undefined ? [] : [String(l.sourceLine)]
      : l.lotId ? [l.lotId] : []) ?? (initialLot ? [initialLot.id] : []),
  );
  const [returnSource, setReturnSource] = useState<RawReturnSource>();
  const [returnLoading, setReturnLoading] = useState(false);
  const [returnError, setReturnError] = useState("");
  const returnRequest = useRef<AbortController | null>(null);
  const category = kind.startsWith("raw")
    ? "raw"
    : kind.startsWith("office")
      ? "office"
      : "product";
  const incoming = ["raw_in", "production", "opening", "return_in", "office_in"].includes(
    kind,
  );
  const postedRaw = kind === "raw_in" && existing?.status === "posted";
  const rawTimeRow = useRef<HTMLDivElement>(null);
  const [rawTimeOpen, setRawTimeOpen] = useState(false);
  const [rawTimePopupStyle, setRawTimePopupStyle] =
    useState<React.CSSProperties>();
  useEffect(() => {
    if (!rawTimeOpen) return;
    const position = () => {
      if (window.innerWidth >= 600 && window.innerHeight >= 720) {
        setRawTimePopupStyle(undefined);
        return;
      }
      const body = rawTimeRow.current?.closest(".business-modal-body");
      if (!body) return;
      const box = body.getBoundingClientRect(),
        style = getComputedStyle(body);
      const start = parseFloat(style.paddingInlineStart),
        end = parseFloat(style.paddingInlineEnd);
      const top = parseFloat(style.paddingTop),
        bottom = parseFloat(style.paddingBottom);
      // Keep the picker within the scrollable body so modal actions stay exposed.
      setRawTimePopupStyle({
        position: "fixed",
        left: box.left + start,
        top: box.top + top,
        right: "auto",
        bottom: "auto",
        width: "max-content",
        maxWidth: body.clientWidth - start - end,
        maxHeight: body.clientHeight - top - bottom,
        overflow: "auto",
      });
    };
    position();
    const modal = rawTimeRow.current?.closest(".business-modal");
    window.addEventListener("resize", position);
    window.visualViewport?.addEventListener("resize", position);
    modal?.addEventListener("animationend", position);
    return () => {
      window.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("resize", position);
      modal?.removeEventListener("animationend", position);
    };
  }, [rawTimeOpen]);
  const returning = ["raw_return", "shipment_return", "office_return"].includes(
    kind,
  );
  const [search, setSearch] = useState("");
  const [retainedLots, setRetainedLots] = useState<Lot[]>([]);
  const warehouseId = Form.useWatch("warehouseId", form);
  const customerId = Form.useWatch("customerId", form);
  const watchedLines = Form.useWatch("lines", form) ?? [];
  const watchedTubes: TubeEditorValue[] = Form.useWatch("tubes", form) ?? [];
  const tubeDepositWaived = Form.useWatch("tubeDepositWaived", form) ?? false;
  const sourceId = Form.useWatch("sourceId", form);
  const returnShipmentId = Form.useWatch("returnShipmentId", form);
  const [shipmentSearch, setShipmentSearch] = useState("");
  const inventory = useResource<Page<Lot>>(
    !incoming && !rawReturn
      ? `/inventory/${category}?${query({ warehouseId, q: search, pageSize: 500 })}`
      : null,
  );
  const sources = useResource<Page<Document>>(
    rawReturn ? "/documents/raw-return/sources?pageSize=500" : returnIn
      ? `/documents?${query({ kind: "shipment", status: "posted", q: shipmentSearch.trim().slice(0, 100), pageSize: 50 })}`
      : returning
      ? `/documents?kind=${kind === "shipment_return" ? "shipment" : "office_out"}&status=posted&pageSize=500`
      : null,
  );
  const shipmentInList = returnIn ? sources.data?.data.find((doc) => doc.id === returnShipmentId) : undefined;
  const linkedShipment = useResource<Document>(returnIn && returnShipmentId && !shipmentInList ? `/documents/${returnShipmentId}` : null);
  const returnShipment = shipmentInList ??
    (linkedShipment.data?.id === returnShipmentId ? linkedShipment.data : undefined);
  useEffect(() => {
    if (!rawReturn || !sourceId) return;
    const controller = new AbortController();
    returnRequest.current = controller;
    setReturnLoading(true);
    setReturnError("");
    setReturnSource(undefined);
    api<RawReturnSource>(`/documents/${sourceId}/raw-return-lines`, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setReturnSource(result);
        form.setFieldsValue({
          warehouseId: result.source.warehouse_id,
          workshopId: result.source.workshop_id ?? undefined,
          customerId: result.source.customer_id ?? undefined,
        });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setReturnError(error instanceof Error ? error.message : "原领料加载失败");
      })
      .finally(() => { if (!controller.signal.aborted) setReturnLoading(false); });
    return () => controller.abort();
  }, [rawReturn, sourceId, form]);
  const parties = useResource<Page<Master>>(
    kind === "shipment" ? "/dictionary?kind=customer&pageSize=500" : null,
  );
  useEffect(() => {
    const p = existing?.payload;
    form.setFieldsValue(
      p
        ? {
            ...p,
            lines: p.lines.map(({ normalizedUnitPrice, ...line }, index) => namedProductInbound
              ? { ...line, itemName: productionItemName(existing, index) } : line),
            businessDate: dayjs(p.businessDate),
            actualTime: dayjs(p.actualTime),
            ...(kind === "shipment" ? { tubes: p.tubes.length ? p.tubes : [{}], tubeDepositWaived: p.tubeDepositWaived ?? false } : {}),
          }
        : {
            businessDate: businessToday(),
            actualTime: businessToday() ? dayjs() : undefined,
            operator: "值班操作员",
            priceFlag: "unconfirmed",
            lines: incoming
              ? [
                  {
                    weight: category === "office" ? 0 : undefined,
                    quantity: category === "raw" ? 0 : undefined,
                    priceUnit: category === "office" ? "piece" : "kg",
                  } as EditorLine,
                ]
              : [],
            tubes: kind === "shipment" ? [{}] : [],
            ...(kind === "shipment" ? { tubeDepositWaived: false } : {}),
            materials: [],
            rawMaterialIds: [],
          },
    );
    if (!p && initialLot) form.setFieldsValue({ warehouseId: initialLot.warehouse_id,
      lines: [{ lotId: initialLot.id, itemId: initialLot.item_id, batch: initialLot.batch,
        spec: initialLot.snapshot.spec, weight: undefined, quantity: undefined, priceUnit: "kg" }],
    });
  }, [existing, form, incoming, category, kind, initialLot, namedProductInbound]);
  const submit = (post: boolean) =>
    run(async () => {
      const v = await form.validateFields();
      if (rawReturn && (returnLoading || returnSource?.source.id !== v.sourceId))
        throw new Error("请先加载有效的原领料记录");
      if (!v.lines?.length) throw new Error(rawReturn ? "请至少选择一条原领料明细并填写实退净重" : "请至少选择一条库存或填写一行入库");
      const body = {
        ...v,
        freightAmount: v.freightAmount ?? undefined,
        ...(rawReturn && sourceDoc ? {
          warehouseId: sourceDoc.warehouse_id,
          workshopId: sourceDoc.workshop_id ?? undefined,
          customerId: sourceDoc.customer_id ?? undefined,
        } : {}),
        ...(kind === "raw_in" && existing
          ? { priceFlag: existing.payload.priceFlag }
          : {}),
        kind,
        businessDate: v.businessDate.format("YYYY-MM-DD"),
        actualTime: v.actualTime?.toISOString(),
        requestKey: requestKey.current,
        ...(warehouseWorkflow && existing ? { expectedRevision: existing.payload.warehouseRevision ?? 0 } : {}),
        notes: v.notes ?? "",
        lines: v.lines.map((l, i) => ({
          ...l,
          ...(!incoming && !rawReturn
            ? {
                lotId: selected[i],
                sourceLine: returning
                  ? l.sourceLine ?? sourceDoc?.payload.lines.findIndex(
                      (line) => line.lotId === selected[i],
                    )
                  : undefined,
              }
            : {}),
          quantity: String(l.quantity ?? 0),
          weight: String(l.weight ?? 0),
          lotNumber: l.lotNumber == null || String(l.lotNumber).trim() === "" ? undefined : String(l.lotNumber).trim(),
          priceUnit:
            kind === "shipment" ? existing?.payload.lines[i]?.priceUnit ?? "kg" :
            kind === "raw_in" && !can("price:edit")
              ? (existing?.payload.lines[i]?.priceUnit ?? l.priceUnit ?? "kg")
              : l.priceUnit,
          gross: l.gross == null ? undefined : String(l.gross),
          tare: l.tare == null ? undefined : String(l.tare),
          unitPrice:
            namedProductInbound ? undefined : l.unitPrice == null || (kind === "raw_in" && !can("price:edit"))
              ? undefined
              : String(l.unitPrice),
        })),
        tubes: kind === "shipment"
          ? shipmentTubes(v.tubes ?? [], !!v.tubeDepositWaived, !!existing && !can("price:view"))
          : (v.tubes ?? []).map((tube) => ({ ...tube, unitPrice: String(tube.unitPrice ?? 0) })),
        materials: (kind === "production" ? existing?.payload.materials ?? [] : v.materials ?? []).map((m) => ({
          ...m,
          weight: String(m.weight),
        })),
      };
      const doc = await send<Document>(
        warehouseWorkflow
          ? savedId ? `/documents/${savedId}/warehouse/save` : "/documents/warehouse/save"
          : kind === "production" && post
          ? savedId ? `/documents/${savedId}/production/save` : "/documents/production/save"
          : rawReturn
          ? savedId
            ? `/documents/${savedId}/raw-return/save`
            : "/documents/raw-return/save"
          : rawOut
          ? savedId
            ? `/documents/${savedId}/raw-out/save`
            : "/documents/raw-out/save"
          : savedId
            ? `/documents/${savedId}`
            : "/documents",
        body,
        savedId ? "PATCH" : "POST",
      );
      setSavedId(doc.id);
      if (post && !warehouseWorkflow && !postedRaw && !rawOut && !rawReturn && kind !== "production") await send(`/documents/${doc.id}/post`);
      onSaved();
    });
  const choose = (keys: React.Key[]) => {
    const ids = keys.map(String),
      old = form.getFieldValue("lines") as EditorLine[] | undefined;
    setSelected(ids);
    form.setFieldValue(
      "lines",
      ids.map((id) => {
        const before = old?.find((l) => l.lotId === id);
        if (before) return before;
        const lot = inventory.data?.data.find((l) => l.id === id);
        const source = sources.data?.data.find((d) => d.id === sourceId);
        const sourceLine = source?.payload.lines.findIndex(
          (l) => l.lotId === id,
        );
        return {
          lotId: id,
          quantity: category === "raw" ? 0 : undefined,
          weight: category === "office" ? 0 : undefined,
          priceUnit: kind === "shipment" ? "kg" : sourceLine !== undefined
            ? source?.payload.lines[sourceLine]?.priceUnit ?? "piece" : "piece",
          sourceLine:
            sourceLine === undefined || sourceLine < 0 ? undefined : sourceLine,
          unitPrice:
            sourceLine !== undefined
              ? source?.payload.lines[sourceLine]?.unitPrice
              : undefined,
          itemId: lot?.item_id,
        };
      }),
    );
  };
  const sourceDoc = rawReturn
    ? returnSource && returnSource.source.id === sourceId ? returnSource.source : undefined
    : sources.data?.data.find((d) => d.id === sourceId);
  const chooseReturn = (keys: React.Key[]) => {
    const ids = keys.map(String);
    const old = form.getFieldValue("lines") as EditorLine[] | undefined;
    setSelected(ids);
    form.setFieldValue("lines", ids.map((id) => {
      const before = old?.find((line) => line.sourceLine === Number(id));
      if (before) return before;
      const line = returnSource?.lines.find((line) => line.sourceLine === Number(id));
      return {
        lotId: line?.lotId, sourceLine: Number(id), priceUnit: line?.priceUnit ?? "kg",
        itemId: line?.itemId, batch: line?.batch, spec: line?.spec,
        variety: line?.variety, lotNumber: line?.lotNumber, grade: line?.grade,
        quantity: Number(line?.quantity ?? 0) === 0 ? 0 : undefined,
        weight: undefined,
      };
    }));
  };
  const selectedLots = selected
    .map((id) => inventory.data?.data.find((l) => l.id === id) ?? retainedLots.find(l => l.id === id) ?? (initialLot?.id === id ? initialLot : undefined) ??
      (existing?.payload.lines.some((line) => line.lotId === id) ? (() => {
        const index = existing.payload.lines.findIndex((line) => line.lotId === id);
        const line = existing.payload.lines[index]!;
        return { id, category, item_id: line.itemId ?? "", warehouse_id: existing.warehouse_id,
          batch: line.batch ?? "", snapshot: { ...line, name: existing.payload.snapshots?.[`item${index}`]?.name ?? "—" },
          quantity: "0", weight: "0", origin_id: "" } satisfies Lot;
      })() : undefined))
    .filter((l): l is Lot => !!l);
  const available = (lot: Lot) => kind === "shipment" ? shipmentAvailability(lot, existing) : lot;
  const selectedStock = selectedLots.map(available);
  const invalidStock = kind === "shipment" ? selectedStock.map((lot, i) =>
    shipmentStockError(lot, "quantity", watchedLines[i]?.quantity) ||
    shipmentStockError(lot, "weight", watchedLines[i]?.weight)) : [];
  const hasStockError = invalidStock.some(Boolean);
  const stockRules = (lot: Lot, field: "quantity" | "weight") => {
    if (kind !== "shipment") return [{ required: true }];
    return [
      { required: true, message: field === "quantity" ? "请输入实发件数" : "请输入实发净重" },
      { validator: async (_: unknown, value: string | number | null) => {
        const message = shipmentStockError(lot, field, value);
        if (message) throw new Error(message);
      } },
    ];
  };
  const perPiece = existing?.payload.lines[0]?.priceUnit === "piece" ||
    (kind === "shipment_return" && sourceDoc?.payload.lines[0]?.priceUnit === "piece");
  const subtotals = kind === "shipment" || kind === "shipment_return"
    ? watchedLines.map((line, i) => invalidStock[i] ? 0n : lineCents((perPiece ? line.quantity : line.weight) ?? 0, line.unitPrice ?? 0))
    : [];
  const total = subtotals.reduce((sum, value) => sum + value, 0n);
  const itemForm = (
    field: number,
    name: keyof EditorLine,
    label: string,
    required = false,
    precision = 3,
  ) => (
    <Form.Item
      name={[field, name]}
      label={label}
      rules={required ? [{ required: true, message: `请填写${label}` }] : []}
    >
      <PrecisionInputNumber
        style={{ width: "100%" }}
        min={0}
        precision={precision}
        placeholder={
          postedRaw && name === "unitPrice" && !can("price:view")
            ? "留空保留原单价"
            : `请输入${label}`
        }
      />
    </Form.Item>
  );
  return (
    <Modal
      open
      title={`${rawOut ? "车间领料记录" : kind === "shipment" ? "出库" : labels[kind]}${existing ? (warehouseWorkflow || postedRaw ? " · 修改" : rawOut ? " · 编辑" : " · 编辑草稿") : ""}`}
      width={1180}
      onCancel={onClose}
      mask={{ closable: false }}
      footer={
        <Space>
          <Button onClick={onClose}>返回</Button>
          {!warehouseWorkflow && !rawOut && !rawReturn && (
            <Button
              type={postedRaw ? "primary" : "default"}
              loading={busy}
              onClick={() => submit(false)}
            >
              {postedRaw ? "保存修改" : "保存草稿"}
            </Button>
          )}
          {!postedRaw && (
            <Button
              type="primary"
              loading={busy}
              disabled={warehouseWorkflow ? !can("warehouse:post") || hasStockError : (rawOut || rawReturn) && (!can("raw:post") || (rawReturn && (returnLoading || !sourceDoc)))}
              onClick={() => submit(true)}
            >
              保存
            </Button>
          )}
        </Space>
      }
    >
      <Alert
        type="info"
        showIcon
        title={
          returnIn
            ? "可选关联发货单并带入明细。请按实际退回情况填写本次入库批次、件数和净重。"
            : warehouseWorkflow
            ? incoming
              ? "保存后立即登记实际库存；件数和净重分别校验，失败不保留未完成记录。修改受已有出库和原料关联约束。"
              : "保存后立即登记实际库存；件数和净重分别校验，失败不保留空草稿。修改受已有退货、财务确认、核销和筒管归还约束。"
            : rawOut
            ? "保存后登记领料并实时扣减库存；件数与重量分别校验，库存不足时不保存。"
            : rawReturn
              ? "选择原领料明细，手填本次实际退回净重；件数独立填写。保存后加回原仓库、原批次，可分次退回。"
            : kind === "raw_in"
              ? postedRaw
                ? "操作人员、业务实际时间及作业与运输信息可更正；受已有业务关联约束的原料字段不可修改。保存会整体校验，失败不改变原单。"
                : "草稿不改变库存；点击保存后登记原料库存。件数与重量分别校验。"
              : "保存草稿不改变库存；点击保存后登记库存。正式保存后不可直接修改，请先核对。件数与重量分别校验。"
        }
        style={{ marginBottom: 20 }}
      />
      <ErrorState error={error} />
      <Form
        form={form}
        layout="vertical"
        onValuesChange={(_, all: Values) => {
          if (
            incoming &&
            all.lines?.some(
              (l) => l.gross !== undefined && l.tare !== undefined,
            )
          ) {
            const next = all.lines.map((l) =>
              l.gross !== undefined && l.tare !== undefined
                ? {
                    ...l,
                    weight: Number(
                      (Number(l.gross) - Number(l.tare)).toFixed(3),
                    ),
                  }
                : l,
            );
            form.setFieldValue("lines", next);
          }
        }}
      >
        {returnIn && <>
          <ErrorState error={sources.error} />
          <Row gutter={16} align="bottom">
            <Col xs={24} md={18}>
              <Form.Item name="returnShipmentId" label="关联发货单（可选）">
                <Select showSearch allowClear filterOption={false} loading={sources.loading || linkedShipment.loading}
                  placeholder="搜索客户、货品或发货批次" onSearch={setShipmentSearch}
                  options={[
                    ...(sources.data?.data ?? []).map((doc) => ({ value: doc.id, label: shipmentDescription(doc) })),
                    ...(returnShipmentId && !shipmentInList ? [{
                      value: returnShipmentId, label: returnShipment ? shipmentDescription(returnShipment) : "已关联发货单",
                    }] : []),
                  ]}
                />
              </Form.Item>
            </Col>
            {existing?.status !== "posted" && <Col xs={24} md={6}>
              <Form.Item>
                <Button disabled={!returnShipment} onClick={() => {
                  if (!returnShipment) return;
                  form.setFieldValue("lines", returnShipment.payload.lines.map((line, index) => ({
                    itemName: productionItemName(returnShipment, index),
                    spec: line.spec, variety: line.variety, lotNumber: line.lotNumber, grade: line.grade,
                    quantity: line.quantity, weight: line.weight, priceUnit: "kg",
                  })));
                }}>带入发货明细</Button>
              </Form.Item>
            </Col>}
          </Row>
        </>}
        {returning && (
          <>
          {rawReturn && <ErrorState error={sources.error} />}
          <Form.Item
            name="sourceId"
            label={kind === "raw_return" ? "原领料记录" : kind === "shipment_return" ? "原发货记录" : "原已过账单据"}
            rules={[{ required: true }]}
            getValueProps={rawReturn || kind === "shipment_return" ? (value: string | undefined) => ({
              value: sourceDoc || sources.data?.data.some((d) => d.id === value) ? value : undefined,
            }) : undefined}
          >
            <Select
              showSearch
              optionFilterProp="label"
              placeholder={rawReturn ? (returnLoading ? "正在加载原领料记录" : "请选择有效原领料记录") : kind === "shipment_return" ? "请选择原发货记录" : "请选择原已过账单据"}
              options={[
                ...(sources.data?.data ?? []),
                ...(rawReturn && sourceDoc && !sources.data?.data.some((d) => d.id === sourceDoc.id) ? [sourceDoc] : []),
              ].map((d) => ({
                value: d.id,
                label: kind === "raw_return" ? rawIssueDescription(d) : kind === "shipment_return" ? shipmentDescription(d) : `HR-${d.number} · ${d.payload.businessDate}`,
              }))}
              onChange={(id) => {
                returnRequest.current?.abort();
                setReturnSource(undefined);
                setReturnError("");
                setSelected([]);
                form.setFieldValue("lines", []);
                const d = sources.data?.data.find((s) => s.id === id);
                if (d) {
                  form.setFieldsValue({
                    customerId: d.customer_id ?? undefined,
                    warehouseId: d.warehouse_id,
                    workshopId: d.workshop_id ?? undefined,
                    lines: [],
                  });
                  setSelected([]);
                }
              }}
            />
          </Form.Item>
          </>
        )}
        {rawReturn && sourceDoc?.workshop_id && (
          <Form.Item name="workshopId" label="来源车间"
            getValueProps={() => ({ value: sourceDoc.payload.snapshots?.workshop?.name ?? "" })}>
            <Input readOnly placeholder="选择原领料记录后显示来源车间" />
          </Form.Item>
        )}
        <Row gutter={20}>
          <Col xs={24} md={6}>
            <Form.Item
              name="businessDate"
              label="业务日期"
              rules={[{ required: true }]}
            >
              <DatePicker {...yearLimits()} placeholder="请选择业务日期" style={{ width: "100%" }} disabled={warehouseWorkflow && existing?.status === "posted"} />
            </Form.Item>
          </Col>
          <Col xs={24} md={6}>
            <Form.Item
              name="warehouseId"
              label="仓库"
              rules={[{ required: true }]}
              getValueProps={rawReturn ? () => ({ value: sourceDoc?.payload.snapshots?.warehouse?.name ?? "" }) : undefined}
            >
              {rawReturn ? <Input readOnly placeholder="选择原领料记录后显示来源仓库" /> : <MasterSelect
                kind="warehouse"
                disabled={returning || (warehouseWorkflow && existing?.status === "posted")}
                onChange={() => {
                  if (!incoming) {
                    setSelected([]);
                    form.setFieldValue("lines", []);
                  }
                }}
              />}
            </Form.Item>
          </Col>
          <Col xs={24} md={6}>
            <Form.Item
              name="operator"
              label="操作人员"
              rules={[{ required: true }]}
            >
              <Input placeholder="请输入操作人员" />
            </Form.Item>
          </Col>
          <Col xs={24} md={6}>
            <Form.Item label="录入人员">
              <Input
                disabled
                placeholder="由系统记录录入人员"
                value={
                  existing?.created_by_name ?? "当前登录用户（服务端记录）"
                }
              />
            </Form.Item>
          </Col>
        </Row>
        {["raw_out", "production", "opening", "return_in"].includes(kind) && (
          <Row gutter={20}>
            <Col span={12}>
              <Form.Item
                name="workshopId"
                label="车间"
                rules={kind === "opening" || returnIn ? [] : [{ required: true }]}
              >
                <MasterSelect kind="workshop" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="actualTime"
                label={rawOut ? "实际领料时间" : "实际入库时间"}
                rules={category === "product" ? [{ required: true }] : []}
              >
                <DatePicker {...yearLimits()} showTime placeholder={rawOut ? "请选择实际领料时间" : "请选择实际入库时间"} style={{ width: "100%" }} />
              </Form.Item>
            </Col>
          </Row>
        )}
        {kind === "raw_in" && (
          <Row ref={rawTimeRow} gutter={20}>
            <Col xs={24} md={8}>
              <Form.Item
                name="actualTime"
                label="业务实际时间"
                rules={[{ required: true }]}
              >
                <DatePicker
                  {...yearLimits()}
                  showTime
                  placeholder="请选择业务实际时间"
                  format="YYYY-MM-DD HH:mm:ss"
                  style={{ width: "100%" }}
                  classNames={{ popup: { root: "raw-in-time-popup" } }}
                  styles={{ popup: { root: rawTimePopupStyle } }}
                  onOpenChange={setRawTimeOpen}
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={16}>
              <Form.Item
                name="customerId"
                label="生产 / 供应单位"
                rules={[{ required: true }]}
              >
                <MasterSelect kind="supplier" />
              </Form.Item>
            </Col>
          </Row>
        )}
        {!["raw_out", "production", "opening", "return_in", "raw_in"].includes(kind) && (
          <Form.Item
            name="actualTime"
            label={kind === "raw_return" ? "实际退回时间" : kind === "shipment" ? "实际出库时间" : "业务实际时间"}
            rules={[{ required: true }]}
          >
            <DatePicker {...yearLimits()} showTime placeholder={kind === "raw_return" ? "请选择实际退回时间" : kind === "shipment" ? "请选择实际出库时间" : "请选择业务实际时间"} />
          </Form.Item>
        )}
        {["shipment", "shipment_return"].includes(kind) && (
          <Row gutter={20}>
            <Col span={10}>
              <Form.Item
                name="customerId"
                label="采购客户"
                rules={[{ required: true }]}
              >
                <MasterSelect kind="customer" disabled={returning} />
              </Form.Item>
            </Col>
            {kind === "shipment" && <Col span={6}>
              <Form.Item name="salespersonId" label="销售员">
                <MasterSelect kind="salesperson" initial={existing?.payload.snapshots?.salesperson} />
              </Form.Item>
            </Col>}
            {kind === "shipment" && (
              <Col span={8}>
                <Form.Item label="联系人 / 联系方式（保存时留存快照）">
                  <Input
                    readOnly
                    placeholder="选择采购客户后显示联系人和联系方式"
                    value={
                      parties.data?.data.find((p) => p.id === customerId)
                        ? `${parties.data.data.find((p) => p.id === customerId)?.data.contact ?? "未维护"} / ${parties.data.data.find((p) => p.id === customerId)?.data.phone ?? "未维护"}`
                        : ""
                    }
                  />
                </Form.Item>
              </Col>
            )}
          </Row>
        )}
        {incoming ? (
          <Form.List name="lines" initialValue={[{}]}>
            {(fields, { add, remove }) => (
              <>
                {fields.map((field) => (
                  <CardLine
                    key={field.key}
                    title={
                      ["raw_in", "production"].includes(kind) && fields.length === 1
                        ? "入库明细"
                        : `入库明细 ${field.name + 1}`
                    }
                    onRemove={
                      !["raw_in", "production"].includes(kind) && (!returnIn || existing?.status !== "posted") && fields.length > 1
                        ? () => remove(field.name)
                        : undefined
                    }
                  >
                    <Row gutter={16}>
                      <Col span={8}>
                        {namedProductInbound ? <ProductionNameField index={field.name} /> : <Form.Item
                          name={[field.name, "itemId"]}
                          label={labels[category]}
                          rules={[{ required: true }]}
                        >
                          <MasterSelect
                            kind={category}
                            created={quickCreate.created}
                            onMasterSelect={item => fillItem(field.name, item)}
                            popupRender={category === "raw" ? quickCreate.popup("raw", item => {
                              form.setFieldValue(["lines", field.name, "itemId"], item.id);
                              fillItem(field.name, item);
                            }) : undefined}
                          />
                        </Form.Item>}
                      </Col>
                      <Col span={8}>
                        <Form.Item
                          name={[field.name, "batch"]}
                          label="内部批次"
                          rules={[{ required: true }]}
                        >
                          <Input placeholder="请输入内部批次" />
                        </Form.Item>
                      </Col>
                      <Col span={8}>
                        <Form.Item
                          name={[field.name, "spec"]}
                          label="规格型号"
                          rules={[{ required: true }]}
                        >
                          <Input placeholder="请输入规格型号" />
                        </Form.Item>
                      </Col>
                    </Row>
                    {category !== "office" && (
                      <Row gutter={16}>
                        {category === "product" ? (
                          <>
                            <Col span={8}>
                              <Form.Item name={[field.name, "variety"]} label="品种">
                                <Input placeholder="请输入品种" />
                              </Form.Item>
                            </Col>
                            <Col span={8}>
                              <Form.Item name={[field.name, "grade"]} label="等级">
                                <Input placeholder="请输入等级" />
                              </Form.Item>
                            </Col>
                            <Col span={8}>
                              <Form.Item
                                name={[field.name, "lotNumber"]}
                                label="每件筒管数量"
                                rules={[{ required: true, message: "请填写每件筒管数量" }]}
                              >
                                <PrecisionInputNumber<string>
                                  stringMode
                                  min="0"
                                  precision={0}
                                  style={{ width: "100%" }}
                                  placeholder="请输入每件筒管数量"
                                />
                              </Form.Item>
                            </Col>
                          </>
                        ) : (
                          (["variety", "lotNumber", "grade"] as const).map(
                            (k, i) => (
                              <Col span={8} key={k}>
                                <Form.Item
                                  name={[field.name, k]}
                                  label={["品种", "外部批号", "等级"][i]}
                                >
                                  <Input placeholder={`请输入${["品种", "外部批号", "等级"][i]}`} />
                                </Form.Item>
                              </Col>
                            ),
                          )
                        )}
                      </Row>
                    )}
                    <Row gutter={16}>
                      {category !== "office" && (
                        <>
                          <Col span={6}>
                            {itemForm(field.name, "gross", "毛重 kg")}
                          </Col>
                          <Col span={6}>
                            {itemForm(field.name, "tare", "皮重 kg")}
                          </Col>
                          <Col span={6}>
                            {itemForm(field.name, "weight", "净重 kg", true)}
                          </Col>
                        </>
                      )}
                      <Col span={6}>
                        {itemForm(
                          field.name,
                          "quantity",
                          category === "product" ? "入库件数" : "数量",
                          category !== "raw",
                          0,
                        )}
                      </Col>
                    </Row>
                    {can("price:edit") && category !== "office" && !namedProductInbound && (
                      <Row gutter={16}>
                        <Col span={8}>
                          {itemForm(
                            field.name,
                            "unitPrice",
                            category === "raw"
                              ? "原料单价"
                              : "入库参考价（元/kg）",
                            false,
                            4,
                          )}
                        </Col>
                        <Col span={8}>
                          <Form.Item
                            name={[field.name, "priceUnit"]}
                            label="价格单位"
                          >
                            <Select
                              placeholder="请选择价格单位"
                              onChange={(unit) => {
                                const line = watchedLines[field.name];
                                if (
                                  category === "raw" &&
                                  line?.unitPrice !== undefined &&
                                  line.priceUnit !== unit
                                )
                                  form.setFieldValue(
                                    ["lines", field.name, "unitPrice"],
                                    Number(line.unitPrice) *
                                      (unit === "ton" ? 1000 : 0.001),
                                  );
                              }}
                              options={
                                category === "raw"
                                  ? [
                                      { value: "kg", label: "元/kg" },
                                      { value: "ton", label: "元/吨" },
                                    ]
                                  : [{ value: "kg", label: "元/kg" }]
                              }
                            />
                          </Form.Item>
                        </Col>
                        <Col span={8}>
                          <Form.Item label="折合元/kg">
                            <Typography.Text>
                              {num(
                                Number(
                                  watchedLines[field.name]?.unitPrice ?? 0,
                                ) /
                                  (watchedLines[field.name]?.priceUnit === "ton"
                                    ? 1000
                                    : 1),
                              )}
                            </Typography.Text>
                          </Form.Item>
                        </Col>
                      </Row>
                    )}
                  </CardLine>
                ))}
                {!["raw_in", "production"].includes(kind) && (!returnIn || existing?.status !== "posted") && (
                  <Button
                    onClick={() =>
                      add({
                        weight: 0,
                        quantity: 0,
                        priceUnit:
                          category === "raw"
                            ? "kg"
                            : category === "product"
                              ? "kg"
                              : "piece",
                      })
                    }
                  >
                    添加入库明细
                  </Button>
                )}
              </>
            )}
          </Form.List>
        ) : rawReturn ? (
          <>
            <ErrorState error={returnError} />
            {(sourceDoc || returnLoading) && <RawReturnLineTable
              source={sourceDoc}
              lines={sourceDoc ? returnSource?.lines ?? [] : []}
              selected={selected}
              loading={returnLoading}
              onChange={chooseReturn}
            />}
          </>
        ) : (
          <>
            <Divider titlePlacement="start">从可用库存选择</Divider>
            <Space style={{ marginBottom: 12 }}>
              <Input.Search
                placeholder="货品、规格或批次"
                onSearch={(value) => {
                  if (kind === "shipment") setRetainedLots(selectedLots);
                  setSearch(value);
                }}
                allowClear
              />
              <Typography.Text type="secondary">
                {kind === "shipment" && existing?.status === "posted"
                  ? "可用量已加回本单原出库件数和净重，以保存时为准"
                  : "先选仓库，可用量以保存时为准"}
              </Typography.Text>
            </Space>
            <ErrorState error={inventory.error} />
            <Table<Lot>
              bordered
              rowKey="id"
              size="small"
              loading={inventory.loading}
              dataSource={inventory.data?.data.map(available).filter((l) =>
                returning
                  ? sourceDoc?.payload.lines.some((x) => x.lotId === l.id)
                  : Number(l.quantity) > 0 || Number(l.weight) > 0,
              )}
              rowSelection={{
                type: combination ? "checkbox" : "radio",
                selectedRowKeys: selected,
                preserveSelectedRowKeys: kind === "shipment",
                onChange: choose,
                getCheckboxProps: (lot) => ({ disabled: (warehouseWorkflow && existing?.status === "posted") ||
                  (kind === "shipment" && (Number(lot.quantity) <= 0 || Number(lot.weight) <= 0)) }),
              }}
              scroll={{ x: 640 }}
              pagination={{ pageSize: 5 }}
              columns={[
                {
                  title: "物料 / 规格",
                  render: (_, r) =>
                    `${r.snapshot.name} · ${r.snapshot.spec ?? ""}`,
                },
                { title: "批次", dataIndex: "batch" },
                { title: "可用数量", dataIndex: "quantity", render: num },
                { title: "可用净重 kg", dataIndex: "weight", render: num },
              ]}
            />
            <Form.List name="lines">
              {() => (
                <Table<Lot>
                  bordered
                  rowKey="id"
                  dataSource={selectedStock}
                  className={kind === "shipment" ? "shipment-lines" : undefined}
                  tableLayout={kind === "shipment" ? "fixed" : undefined}
                  pagination={false}
                  size="small"
                  scroll={{ x: 800 }}
                  columns={[
                    { title: "已选批次", dataIndex: "batch", width: kind === "shipment" ? "21%" : undefined },
                    {
                      title: "实发数量 / 件",
                      width: kind === "shipment" ? "22%" : undefined,
                      render: (_, lot, i) => (
                        <Form.Item
                          name={[i, "quantity"]}
                          rules={stockRules(lot, "quantity")}
                          style={{ margin: 0 }}
                        >
                          <PrecisionInputNumber min={0} precision={0} placeholder="请输入实发件数" />
                        </Form.Item>
                      ),
                    },
                    {
                      title: "实发净重 kg",
                      width: kind === "shipment" ? "23%" : undefined,
                      render: (_, lot, i) => (
                        <Form.Item
                          name={[i, "weight"]}
                          rules={stockRules(lot, "weight")}
                          style={{ margin: 0 }}
                        >
                          <PrecisionInputNumber
                            min={0}
                            precision={3}
                            placeholder="请输入实发净重"
                            disabled={category === "office"}
                          />
                        </Form.Item>
                      ),
                    },
                    ...(kind === "shipment" || kind === "shipment_return"
                      ? [
                          {
                            title: perPiece ? "单价 元/件（历史）" : "单价 元/kg",
                            width: kind === "shipment" ? "19%" : undefined,
                            render: (_: unknown, __: Lot, i: number) => (
                              <Form.Item
                                name={[i, "unitPrice"]}
                                rules={[{ required: !existing || can("price:view"), message: "请输入单价" }]}
                                style={{ margin: 0 }}
                              >
                                <PrecisionInputNumber
                                  min={0}
                                  precision={perPiece ? 4 : 2}
                                  placeholder={perPiece ? "请输入元/件单价" : "请输入元/kg 单价，最多两位小数"}
                                  disabled={returning || !can("price:edit")}
                                />
                              </Form.Item>
                            ),
                          },
                          {
                            title: "货款小计",
                            render: (_: unknown, __: Lot, i: number) =>
                              can("price:view") && !invalidStock[i] ? yuanFromCents(subtotals[i] ?? 0n) : "—",
                          },
                        ]
                      : []),
                  ]}
                />
              )}
            </Form.List>
          </>
        )}
        {kind === "shipment" && (
          <>
            <Divider titlePlacement="start">筒管与价格</Divider>
            <ShipmentTubeFields form={form} quickCreate={quickCreate} tubes={watchedTubes} waived={tubeDepositWaived} preserveHiddenPrices={!!existing && !can("price:view")} />
            <Row gutter={20} style={{ marginTop: 16 }}>
              <Col span={12}>
                <Form.Item name="priceFlag" label="原始报价税价标志">
                  <Select
                    placeholder="请选择税价标志"
                    options={[
                      { value: "unconfirmed", label: "待财务确认（默认）" },
                      {
                        value: "tax_inclusive",
                        label: "含税原始报价，不二次计税",
                      },
                      {
                        value: "tax_exclusive",
                        label: "未税原始报价，税额待确认",
                      },
                    ]}
                  />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item label="货款合计（不含运费及押金）">
                  <Typography.Title level={4}>{can("price:view") && !hasStockError ? yuanFromCents(total) : "—"}</Typography.Title>
                  <Typography.Text type="secondary">
                    {perPiece ? "原单按件计价" : "单价 × 实发净重，逐行保留两位小数"}
                  </Typography.Text>
                </Form.Item>
              </Col>
            </Row>
          </>
        )}
        {kind === "production" && (
          existing?.payload.materials.length
            ? <ProductionMaterials document={existing} />
            : <>
                <Divider titlePlacement="start">关联原料</Divider>
                <Form.Item name="rawMaterialIds" label="原料（可多选）">
                  <ProductionMaterialSelect initial={existing?.raw_materials} quickCreate={quickCreate} />
                </Form.Item>
              </>
        )}
        {kind !== "raw_return" && <Divider titlePlacement="start">{rawOut ? "领料信息" : namedProductInbound ? "作业信息" : "作业与运输信息"}</Divider>}
        <Row gutter={16}>
          {kind === "raw_in" && (
            <>
              <Col span={8}>
                <Form.Item name="orderNumber" label="购买原料订单编号">
                  <Input placeholder="请输入采购订单编号" />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="unloader" label="卸货人">
                  <Input placeholder="请输入卸货人" />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="receiverId" label="收货单位">
                  <MasterSelect kind="receiver" />
                </Form.Item>
              </Col>
            </>
          )}
          {["shipment", "raw_in"].includes(kind) && (
            <>
              <Col span={8}>
                <Form.Item name="logisticsId" label="运输 / 物流单位" dependencies={["freightAmount", "freightMethod"]}
                  rules={[({ getFieldValue }) => ({ required: !!getFieldValue("freightMethod") || getFieldValue("freightAmount") != null, message: "请选择承运商" })]}>
                  <MasterSelect kind="logistics" />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="vehicle" label="运输车牌">
                  <Input placeholder="请输入运输车牌" />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="waybill" label="运单号">
                  <Input placeholder="请输入运单号" />
                </Form.Item>
              </Col>
            </>
          )}
          {kind === "shipment" && <Col span={24}><FreightFields /></Col>}
          {["raw_out", "office_out", "office_return"].includes(kind) && (
            <>
              <Col span={8}>
                <Form.Item
                  name="recipient"
                  label="领取 / 接收人员"
                  rules={[{ required: true }]}
                >
                  <Input placeholder="请输入领取或接收人员" />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="department" label="部门">
                  <Input placeholder="请输入部门" />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="purpose" label="用途">
                  <Input placeholder="请输入用途" />
                </Form.Item>
              </Col>
            </>
          )}
        </Row>
        <Form.Item name="notes" label="备注">
          <Input.TextArea rows={2} maxLength={300} placeholder="请输入备注" />
        </Form.Item>
      </Form>
      {quickCreate.dialog}
    </Modal>
  );
}
export function ShipmentTubeFields({ form, tubes, waived, quickCreate, preserveHiddenPrices = false }: {
  quickCreate?: ReturnType<typeof useQuickCreate>;
  form: FormInstance<Values>; tubes: TubeEditorValue[]; waived: boolean; preserveHiddenPrices?: boolean;
}) {
  const deposit = waived ? 0 : tubes.reduce((sum, tube) => sum + Number(tube.quantity ?? 0) * Number(tube.unitPrice ?? 0), 0);
  return <>
    <Form.Item name="tubeDepositWaived" valuePropName="checked" initialValue={false}>
      <Checkbox disabled={!can("price:edit")}>免押金</Checkbox>
    </Form.Item>
    <Form.List name="tubes" initialValue={[{}]}>
      {(fields, { add, remove }) => <>
        {fields.map((field) => <Row key={field.key} gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name={[field.name, "specId"]} label="筒管规格" rules={[{ required: hasTubeInput(tubes[field.name]) }]}>
              <MasterSelect kind="tube" created={quickCreate?.created}
                popupRender={quickCreate?.popup("tube", item => form.setFieldValue(["tubes", field.name, "specId"], item.id))} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={8} md={4}>
            <Form.Item name={[field.name, "quantity"]} label="数量" rules={[{ required: hasTubeInput(tubes[field.name]) }]}>
              <PrecisionInputNumber min={1} precision={0} placeholder="请输入筒管数量" style={{ width: "100%" }} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={16} md={8}>
            <Form.Item label="押金单价 元/个" required={hasTubeInput(tubes[field.name]) && !waived && !preserveHiddenPrices}>
              <Flex align="flex-start" gap="small">
                <Form.Item name={[field.name, "unitPrice"]} noStyle
                  rules={[{ required: hasTubeInput(tubes[field.name]) && !waived && !preserveHiddenPrices }]}
                  getValueProps={waived ? () => ({ value: 0 }) : undefined}>
                  <PrecisionInputNumber min={0} precision={4} placeholder="请输入押金单价" disabled={waived || !can("price:edit")} style={{ flex: 1, minWidth: 0 }} />
                </Form.Item>
                <Button type="text" icon={fields.length === 1 ? <ClearOutlined /> : <DeleteOutlined />} danger={fields.length > 1}
                  aria-label={fields.length === 1 ? "清空筒管" : `移除第 ${field.name + 1} 行筒管`}
                  onClick={() => fields.length === 1 ? form.setFieldValue(["tubes", field.name], {}) : remove(field.name)}>{fields.length === 1 ? "清空" : "移除"}</Button>
              </Flex>
            </Form.Item>
          </Col>
        </Row>)}
        <Flex className="shipment-tubes-footer" justify="space-between" align="center" wrap gap="small" style={{ marginBottom: "var(--ant-margin-lg)" }}>
          <Button icon={<PlusOutlined />} onClick={() => add({ quantity: 1, unitPrice: 0 })}>添加筒管</Button>
          <Space size="small" wrap style={{ maxWidth: "100%" }}>
            <Typography.Text type="secondary">筒管应收押金合计</Typography.Text>
            <Typography.Text strong>{can("price:view") || waived ? yuan(deposit) : "—"}</Typography.Text>
          </Space>
        </Flex>
      </>}
    </Form.List>
  </>;
}
function CardLine({
  title,
  children,
  onRemove,
}: {
  title: string;
  children: React.ReactNode;
  onRemove?: () => void;
}) {
  return (
    <Space
      orientation="vertical"
      size={0}
      style={{
        width: "100%",
        marginBottom: 16,
        borderBottom: "1px solid #e2e8f0",
      }}
    >
      <Space style={{ marginBottom: 12 }}>
        <Typography.Text strong>{title}</Typography.Text>
        {onRemove && (
          <Button size="small" onClick={onRemove}>
            移除
          </Button>
        )}
      </Space>
      {children}
    </Space>
  );
}
