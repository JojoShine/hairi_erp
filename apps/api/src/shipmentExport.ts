import { BadRequestException } from "@nestjs/common";
import { Workbook } from "exceljs-community";
import { z } from "zod";
import { dictionaryShipments, type DictionaryShipment } from "./dictionaryShipments";
import { requireYear } from "./lunarYear";
import { date, uuid, type User } from "./schema";

export const shipmentReportFields = {
  kind: z.enum(["logistics", "salesperson"]),
  ownerId: uuid.optional(),
};
export const shipmentExportInput = z.object({ ...shipmentReportFields, start: date, end: date })
  .strict().refine(f => f.start <= f.end, "开始日期不能晚于结束日期");

type Column = {
  title: string;
  width: number;
  value: (r: DictionaryShipment) => string | number | Date;
  total?: number | string;
  format?: string;
};

export async function shipmentExport(f: z.infer<typeof shipmentExportInput>, user: User) {
  requireYear(user, f.start, true);
  requireYear(user, f.end, true);
  const { data, summaries } = await dictionaryShipments(f.kind, f.ownerId ? [f.ownerId] : undefined, user,
    { all: true, start: f.start, end: f.end });
  const summary = summaries[0];
  if (!data?.length || !summary) throw new BadRequestException("所选范围内没有可导出的发货记录");

  const logistics = f.kind === "logistics";
  const name = logistics ? "物流明细" : "销售明细";
  const ownerLabel = logistics ? "物流单位" : "销售员";
  const owner = f.ownerId ? data[0]!.owner_name : "全部" + ownerLabel;
  const title = `${user.lunarYear!.year}年海日-${owner}-${name}`;
  const columns: Column[] = [
    { title: ownerLabel, width: 20, value: r => r.owner_name, total: "合计" },
    { title: "采购客户", width: 22, value: r => r.customer },
    { title: "发货货品 / 批次", width: 46, value: r => r.items.replaceAll("；", "\n") },
    { title: "件数", width: 11, value: r => Number(r.quantity), total: data.reduce((n, r) => n + Number(r.quantity), 0) },
    { title: "净重 kg", width: 14, value: r => Number(r.weight), total: Number(summary.weight) },
  ];
  const money = (title: string, key: "amount" | "gross" | "returned" | "received" | "outstanding") => {
    const total = summary[key];
    if (total === undefined) return;
    columns.push({ title, width: 16, format: "#,##0.00", value: r => r[key] == null ? "未登记" : Number(r[key]),
      total: total === null ? "未登记" : Number(total) });
  };
  let subtitle = `出库日期  ${f.start} 至 ${f.end}`;
  if (summary.amount !== undefined) subtitle += "      金额单位  元";
  if (logistics) {
    columns.push(
      { title: "运单 / 车牌", width: 26, value: r => [r.waybill, r.vehicle].filter(Boolean).join(" / ") || "—" },
      { title: "运输方式", width: 12, value: r => r.freightMethod === "prepaid" ? "现结" : r.freightMethod === "collect" ? "到付" : "未登记" },
    );
    money("物流费用", "amount");
    if (summary.missing !== undefined)
      subtitle += `      现结 ${Number(summary.prepaid).toFixed(2)}      到付 ${Number(summary.collect).toFixed(2)}      未登记运费 ${summary.missing} 笔`;
  } else {
    money("销售金额", "gross");
    money("退货冲减", "returned");
    money("销售净额", "amount");
    money("累计已回款", "received");
    money("待回款", "outstanding");
  }
  columns.push({ title: "出库日期", width: 15, value: r => new Date(r.business_date), format: "yyyy-mm-dd" });

  const book = new Workbook();
  const sheet = book.addWorksheet(name, {
    views: [{ state: "frozen", ySplit: 3, xSplit: 2, showGridLines: false }],
    pageSetup: { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1,
      fitToHeight: 0, printTitlesRow: "1:3", horizontalCentered: true },
  });
  sheet.columns = columns.map(({ width }) => ({ width }));
  for (const text of [title, subtitle]) {
    const row = sheet.addRow([text]);
    sheet.mergeCells(row.number, 1, row.number, columns.length);
    row.height = row.number === 1 ? 32 : 24;
    row.getCell(1).font = { name: "宋体", bold: row.number === 1, size: row.number === 1 ? 16 : 11 };
    row.getCell(1).alignment = { horizontal: "center", vertical: "middle", shrinkToFit: true };
  }
  const header = sheet.addRow(columns.map(c => c.title));
  for (const record of data) sheet.addRow(columns.map(c => c.value(record)));
  sheet.autoFilter = { from: { row: 3, column: 1 }, to: { row: sheet.rowCount, column: columns.length } };
  const footer = sheet.addRow(columns.map(c => c.total ?? null));
  const dates = sheet.getColumn(columns.length).letter;
  footer.getCell(2).value = { formula: `SUBTOTAL(102,${dates}4:${dates}${footer.number - 1})`, result: summary.count };
  footer.getCell(2).numFmt = '0" 笔发货"';
  const edge = { style: "thin", color: { argb: "FFB8CAC5" } } as const;
  for (let n = header.number; n <= footer.number; n++) {
    const row = sheet.getRow(n);
    const bold = row === header || row === footer;
    if (bold) row.height = 26;
    columns.forEach((column, i) => {
      const cell = row.getCell(i + 1);
      cell.font = { name: "宋体", size: 11, bold };
      cell.border = { top: edge, bottom: edge, left: edge, right: edge };
      cell.alignment = { vertical: "middle", horizontal: row === header ? "center" : undefined, wrapText: true };
      if (bold) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0F1EB" } };
      if (column.format) cell.numFmt = column.format;
      if (row === footer && typeof column.total === "number") {
        const letter = sheet.getColumn(i + 1).letter;
        cell.value = { formula: `SUBTOTAL(109,${letter}4:${letter}${n - 1})`, result: column.total };
      }
    });
  }
  const filename = Array.from(title.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")).slice(0, 60).join("") + `_${f.start}_${f.end}.xlsx`;
  return { bytes: Buffer.from(await book.xlsx.writeBuffer()), filename };
}
