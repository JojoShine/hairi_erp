import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Lunar } from "lunar-typescript";
import type { LunarYear, User } from "./schema";

export const firstYear = 1900;
export const lastYear = 2100;

export const lunarYears: LunarYear[] = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => {
  const year = firstYear + index;
  return {
    year,
    start: Lunar.fromYmd(year, 1, 1).getSolar().toYmd(),
    end: Lunar.fromYmd(year + 1, 1, 1).getSolar().next(-1).toYmd(),
  };
});

export function currentYear() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
  const active = lunarYears.find(({ start, end }) => start <= today && today <= end);
  if (!active) throw new Error("当前日期超出农历支持范围");
  return active;
}

export function requireYear(user: User, date: string, input = false) {
  const period = user.lunarYear;
  if (period && date >= period.start && date <= period.end) return;
  if (input && period)
    throw new BadRequestException(`业务日期须在所选农历年度内（${period.start} 至 ${period.end}）`);
  throw new NotFoundException("所选年度内未找到该记录");
}
