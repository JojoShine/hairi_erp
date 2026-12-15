import { BadRequestException } from "@nestjs/common";
import { Workbook, type CellFormulaValue } from "exceljs-community";
import { z } from "zod";
import { inScope, permit } from "./auth";
import { readSnapshot, rows } from "./db";
import { D, shipmentAmount } from "./documents";
import { shipmentReceivables } from "./finance";
import { requireYear } from "./lunarYear";
import { date, uuid, type Document, type User } from "./schema";
import { issueAccount, issueBalances, shipmentAccount } from "./tubes";

export const statementInput = z.object({ customerId: uuid, start: date, end: date })
  .strict().refine(f => f.start <= f.end, "开始日期不能晚于结束日期");

export async function customerStatement(f: z.infer<typeof statementInput>, user: User) {
  for (const permission of ["finance:view", "finance:export", "warehouse:view", "warehouse:export", "tubes:view", "tubes:export", "price:view"])
    permit(user, permission);
  inScope(user, f.customerId);
  requireYear(user, f.start, true);
  requireYear(user, f.end, true);
  const records = await readSnapshot(async c => {
    const sales = await shipmentReceivables(f, user, c);
    if (!sales.length) throw new BadRequestException("该客户在所选日期内没有可导出的出库记录");
    const ids = sales.map(s => s.id);
    const docs = await rows<Pick<Document, "id" | "number" | "payload"> & { pending: string }>(
      `SELECT d.id,d.number,d.payload,COALESCE((SELECT sum(amount) FROM tube_deposit_receipts
        WHERE document_id=d.id AND issue_id IS NULL),0)::text pending
       FROM documents d WHERE d.id=ANY($1::uuid[])`, [ids], c);
    const byId = new Map(docs.map(d => [d.id, d]));
    const issues = await issueBalances(ids, true, c);
    const grouped = new Map<string, typeof issues>();
    for (const issue of issues) {
      const group = grouped.get(issue.document_id) ?? [];
      group.push(issue);
      grouped.set(issue.document_id, group);
    }
    return sales.reverse().map(sale => {
      const doc = byId.get(sale.id)!;
      const tubes = grouped.get(sale.id) ?? [];
      return { sale, doc, tubes };
    });
  });

  const customer = records[records.length - 1]!.sale.party_name;
  const title = `${user.lunarYear!.year}年海日-${customer}对账单`;
  const book = new Workbook();
  const sheet = book.addWorksheet("客户对账单", {
    views: [{ state: "frozen", ySplit: 3, xSplit: 2, showGridLines: false }],
    pageSetup: { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1,
      fitToHeight: 0, printTitlesRow: "1:3", horizontalCentered: true },
  });
  const amountLabel = records.every(r => r.doc.payload.priceFlag === "tax_exclusive") ? "金额（不含税）" : "货款金额";
  const headers = ["日期", "品名及规格", "件数", "净重 kg", "单价", amountLabel, "筒管规格", "押金单价", "筒管数", "筒管押金",
    "已还筒管", "已还筒管押金", "已付款", "其中已付押金", "物流", "欠管", "货款欠款", "筒管欠款", "欠款合计"];
  sheet.columns = [14, 30, 8, 12, 16, 15, 21, 11, 9, 13, 11, 15, 14, 15, 19, 8, 14, 13, 15].map(width => ({ width }));
  const heading = (value: string, size: number) => {
    const row = sheet.addRow([value]);
    sheet.mergeCells(row.number, 1, row.number, headers.length);
    row.height = size + 14;
    const cell = row.getCell(1);
    cell.font = { name: "宋体", size, bold: size > 12 };
    cell.alignment = { horizontal: "center", vertical: "middle", shrinkToFit: true };
  };
  heading(title, 18);
  heading(`出库日期  ${f.start} 至 ${f.end}      金额单位  元      筒管单位  个      回款与归还按所选农历年度内的最新记录计算`, 11);
  sheet.addRow(headers).height = 30;
  const formula = (formula: string, result: number): CellFormulaValue => ({ formula, result });
  const totals = new Map<number, ReturnType<typeof D>>();
  const description = (name: string, spec?: string | null) => spec && !name.includes(spec) ? name + " " + spec : name;
  const shipmentStarts = new Set<number>();
  for (const { sale, doc, tubes } of records) {
    const p = doc.payload;
    const first = sheet.rowCount + 1;
    shipmentStarts.add(first);
    for (const [index, line] of p.lines.entries()) {
      const item = p.snapshots?.[`item${index}`];
      const name = line.itemName || item?.name || "货品";
      const spec = line.spec || item?.data.spec;
      const label = description(name, spec);
      const n = sheet.rowCount + 1;
      const subtotal = Number(shipmentAmount(line));
      sheet.addRow([null, [label, line.batch].filter(Boolean).join("\n"), Number(line.quantity), Number(line.weight),
        Number(line.unitPrice), formula(`ROUND(${line.priceUnit === "kg" ? "D" : "C"}${n}*E${n},2)`, subtotal)]);
      sheet.getRow(n).getCell("E").numFmt = `#,##0.00##" 元/${line.priceUnit === "kg" ? "kg" : "件"}"`;
    }
    if (!D(sale.returned).isZero())
      sheet.addRow([null, "客户退货冲减", null, null, null, Number(sale.returned)]);
    // The two lists share a shipment, not a line ID. Lay them out side by side without multiplying the goods.
    const lastGoods = sheet.rowCount;
    if (!tubes.length) sheet.getRow(first).getCell("G").value = "无筒管";
    const lines = tubes.map((t, index) => {
      const account = issueAccount(t, t.allocated, true);
      const snapshot = p.snapshots?.[`tube${t.line_index}`];
      const label = description(snapshot?.name ?? t.spec_name, snapshot?.data.spec ?? t.spec_detail);
      const n = first + index;
      const row = sheet.getRow(n);
      row.getCell("G").value = label + (p.tubeDepositWaived ? "\n（免押金）" : "");
      row.getCell("H").value = Number(t.unit_price);
      row.getCell("I").value = t.quantity;
      row.getCell("J").value = formula(`ROUND(H${n}*I${n},2)`, Number(account.totalDeposit));
      row.getCell("K").value = t.quantity - Number(t.current_balance);
      row.getCell("L").value = Number(account.returnCredit);
      row.getCell("N").value = Number(account.allocated);
      row.getCell("P").value = formula(`I${n}-K${n}`, Number(t.current_balance));
      row.getCell("R").value = formula(`ROUND(J${n}-L${n}-N${n},2)`, Number(account.outstanding));
      return account;
    });
    const deposit = shipmentAccount(lines, doc.pending);
    // Unassigned historical cash cannot be attributed to a particular specification.
    if (D(doc.pending).gt(0)) {
      const row = sheet.getRow(first + tubes.length);
      const credits = lines.reduce((sum, line) => sum.plus(line.returnCredit), D(0));
      const adjustment = D(deposit.returnCredit).minus(credits);
      row.getCell("G").value = "历史押金回款（待确认规格）";
      row.getCell("L").value = adjustment.toNumber();
      row.getCell("N").value = Number(doc.pending);
      row.getCell("R").value = formula(`ROUND(-L${row.number}-N${row.number},2)`, adjustment.plus(doc.pending).negated().toNumber());
    }
    const last = sheet.rowCount;
    const summary = sheet.getRow(last);
    const paid = D(sale.allocated).plus(deposit.allocated);
    summary.getCell("M").value = paid.toNumber();
    summary.getCell("Q").value = formula(`ROUND(SUM(F${first}:F${lastGoods})-M${last}+SUM(N${first}:N${last}),2)`, Number(sale.outstanding));
    summary.getCell("S").value = formula(`ROUND(Q${last}+SUM(R${first}:R${last}),2)`, D(sale.outstanding).plus(deposit.outstanding).toNumber());
    sheet.getRow(first).getCell("O").value = [p.snapshots?.logistics?.name, p.waybill, p.vehicle].filter(Boolean).join("\n") || null;
    for (let n = first; n <= last; n++) {
      sheet.getRow(n).height = 42;
      const dateCell = sheet.getRow(n).getCell("A");
      dateCell.value = new Date(sale.business_date);
      dateCell.note = "出库单号 " + doc.number;
      sheet.getRow(n).eachCell((cell, col) => {
        if (col === 5 || col === 8) return;
        const value = cell.formula ? cell.result : cell.value;
        if (typeof value === "number") totals.set(col, (totals.get(col) ?? D(0)).plus(value));
      });
    }
  }
  const end = sheet.rowCount;
  const footer = sheet.addRow(["合计", records.length + " 笔出库"]);
  footer.height = 30;
  for (const [col, total] of totals) {
    const letter = sheet.getColumn(col).letter;
    footer.getCell(col).value = formula(`ROUND(SUM(${letter}4:${letter}${end}),${col === 4 ? 3 : col === 3 ? 4 : 2})`, total.toNumber());
  }
  const edge = { style: "thin", color: { argb: "FF879590" } } as const;
  for (let n = 3; n <= footer.number; n++) {
    const bold = n === 3 || n === footer.number;
    for (let col = 1; col <= headers.length; col++) {
      const cell = sheet.getCell(n, col);
      cell.font = { name: "宋体", size: 11, bold: bold || col === 19 };
      cell.border = { top: shipmentStarts.has(n) ? { ...edge, style: "medium" } : edge, bottom: edge, left: edge, right: edge };
      cell.alignment = { vertical: "middle", horizontal: n === 3 || col === 1 ? "center" : [2, 7, 15].includes(col) ? "left" : "right",
        wrapText: n === 3 || [2, 7, 15].includes(col), shrinkToFit: n !== 3 && ![2, 7, 15].includes(col) };
      if (bold || col === 12) cell.fill = { type: "pattern", pattern: "solid",
        fgColor: { argb: n === footer.number ? "FFE0F1EB" : col === 12 ? "FFFFF3FA" : "FFF1F5F4" } };
      if (col === 1) cell.numFmt = "yyyy-mm-dd";
      if ([6, 8, 10, 12, 13, 14, 17, 18, 19].includes(col)) cell.numFmt = "#,##0.00";
    }
  }
  heading("同一出库单的货品和筒管分别列示。已付款含货款和实收押金，按整单统计。还管仅抵扣未结清的押金。", 10);
  heading("欠管 = 筒管数 − 已还筒管       欠款合计 = 货款金额 + 筒管押金 − 已付款 − 已还筒管押金", 10);
  const filename = Array.from(title.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")).slice(0, 60).join("") + `_${f.start}_${f.end}.xlsx`;
  return { bytes: Buffer.from(await book.xlsx.writeBuffer()), filename };
}
