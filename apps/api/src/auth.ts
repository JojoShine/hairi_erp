import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
} from "@nestjs/common";
import {
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHash,
} from "node:crypto";
import { Request } from "express";
import { rows, pool, transaction } from "./db";
import { User } from "./schema";
import { currentYear, firstYear, lunarYears, requireYear } from "./lunarYear";
export interface AuthRequest extends Request {
  user: User;
}
export const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");
export function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}
function verify(password: string, hash: string) {
  const [salt, key] = hash.split(":");
  if (!salt || !key) return false;
  const bytes = Buffer.from(key, "hex");
  return (
    bytes.length === 64 &&
    timingSafeEqual(scryptSync(password, salt, 64), bytes)
  );
}
export async function login(username: string, password: string, ip: string, year = currentYear().year) {
  const key = hashToken(`${username.toLowerCase()}|${ip}`);
  await transaction(async (c) => {
    await c.query(
      "INSERT INTO login_attempts(key) VALUES($1) ON CONFLICT DO NOTHING",
      [key],
    );
    const result = await c.query<{ attempts: number; recent: boolean }>(
      "SELECT attempts,window_start>now()-interval '15 minutes' recent FROM login_attempts WHERE key=$1 FOR UPDATE",
      [key],
    );
    if (result.rows[0]?.recent && result.rows[0].attempts >= 10)
      throw new UnauthorizedException("尝试过多，请 15 分钟后重试");
    await c.query(
      "UPDATE login_attempts SET attempts=CASE WHEN window_start<now()-interval '15 minutes' THEN 1 ELSE attempts+1 END,window_start=CASE WHEN window_start<now()-interval '15 minutes' THEN now() ELSE window_start END WHERE key=$1",
      [key],
    );
  });
  const [user] = await rows<{
    id: string;
    password_hash: string;
    active: boolean;
  }>("SELECT id,password_hash,active FROM users WHERE username=$1", [username]);
  if (!user || !verify(password, user.password_hash) || !user.active)
    throw new UnauthorizedException("用户名或密码错误");
  const token = randomBytes(32).toString("base64url");
  await transaction(async (c) => {
    await c.query("DELETE FROM login_attempts WHERE key=$1", [key]);
    await c.query(
      "INSERT INTO sessions(token_hash,user_id,expires_at,lunar_year) VALUES($1,$2,now()+interval '8 hours',$3)",
      [hashToken(token), user.id, year],
    );
    await c.query("UPDATE users SET last_login=now() WHERE id=$1", [user.id]);
  });
  return { token };
}
@Injectable()
export class AuthGuard implements CanActivate {
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<AuthRequest>();
    const auth = req.headers.authorization;
    if (!auth?.startsWith("Bearer "))
      throw new UnauthorizedException("请先登录");
    const [session] = await rows<User & { lunar_year: number | null }>(
      `SELECT u.id,u.username,u.name,u.role_ids,u.customer_ids,u.warehouse_ids,u.workshop_ids,s.lunar_year,COALESCE(array_agg(DISTINCT p) FILTER(WHERE p IS NOT NULL),'{}') permissions FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN roles r ON r.id=ANY(u.role_ids) LEFT JOIN LATERAL unnest(r.permissions) p ON true WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active GROUP BY u.id,s.lunar_year`,
      [hashToken(auth.slice(7))],
    );
    if (!session) throw new UnauthorizedException("会话失效，请重新登录");
    const { lunar_year, ...user } = session;
    const lunarYear = lunar_year === null ? currentYear() : lunarYears[lunar_year - firstYear];
    if (!lunarYear) throw new UnauthorizedException("年度无效，请重新登录");
    req.user = { ...user, lunarYear };
    if (typeof req.body?.businessDate === "string") requireYear(req.user, req.body.businessDate, true);
    return true;
  }
}
export function permit(user: User, permission: string) {
  if (!user.permissions.includes(permission))
    throw new ForbiddenException("无此操作权限");
}
export function inScope(
  user: User,
  customer: string | null | undefined,
  warehouse?: string | null,
  workshop?: string | null,
) {
  if (
    customer &&
    user.customer_ids !== null &&
    !user.customer_ids.includes(customer)
  )
    throw new ForbiddenException("无此往来方数据权限");
  if (
    warehouse &&
    user.warehouse_ids !== null &&
    !user.warehouse_ids.includes(warehouse)
  )
    throw new ForbiddenException("无此仓库数据权限");
  if (
    workshop &&
    user.workshop_ids !== null &&
    !user.workshop_ids.includes(workshop)
  )
    throw new ForbiddenException("无此车间数据权限");
}
export function scopeSql(
  user: User,
  alias: string,
  values: unknown[],
  fields: { customer?: string; warehouse?: string; workshop?: string } = {
    customer: "customer_id",
    warehouse: "warehouse_id",
    workshop: "workshop_id",
  },
) {
  let sql = "";
  for (const [dimension, field] of Object.entries(fields)) {
    const allowed =
      dimension === "customer"
        ? user.customer_ids
        : dimension === "warehouse"
          ? user.warehouse_ids
          : user.workshop_ids;
    if (allowed !== null) {
      values.push(allowed);
      sql += ` AND (${alias}.${field} IS NULL OR ${alias}.${field}=ANY($${values.length}::uuid[]))`;
    }
  }
  return sql;
}
export async function logout(token: string) {
  await pool.query("DELETE FROM sessions WHERE token_hash=$1", [
    hashToken(token),
  ]);
}
