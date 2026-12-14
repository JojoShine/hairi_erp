import type { PoolClient } from "pg";
import { rows } from "./db";
import type { Master } from "./schema";

const prefixes: Record<Master["kind"], string> = {
  customer: "C", supplier: "S", warehouse: "W", workshop: "WS",
  logistics: "L", salesperson: "SP", raw: "R", product: "P",
  tube: "T", office: "O", method: "M", receiver: "RC",
};

export async function lockDictionaryCodes(c: PoolClient, kind: Master["kind"]) {
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`dictionary.code.${kind}`]);
}

export async function nextDictionaryCode(c: PoolClient, kind: Master["kind"]) {
  const prefix = prefixes[kind];
  const [next] = await rows<{ serial: string }>(
    "SELECT (COALESCE(max(substring(code from $2)::numeric),0)+1)::text serial FROM masters WHERE kind=$1",
    [kind, `^${prefix}([0-9]+)$`], c,
  );
  return prefix + next!.serial.padStart(3, "0");
}
