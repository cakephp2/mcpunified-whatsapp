// The default Postgres pieces: a WaDatabase over a `pg` Pool the host made, a contact directory (table wa_people), two file
// stores (table wa_files, or a folder on disk) and the function that creates the tables. A host can use all of them, or only the
// database and bring its own contacts and storage.
//
//   import { Pool } from "pg";
//   const db = createPostgresDatabase(new Pool({ connectionString }));
//   await applySchema(db);
//   const host = { db, contacts: postgresContacts(db), storage: postgresStorage(db), … };
//
// Only types are imported from "pg": the package loads without it when the host brings another driver.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool, PoolClient } from "pg";
import type { QueryResult, Tx, WaDatabase, WaStorage } from "./host";
import type { WaContactCard, WaContacts } from "./contacts";
import type { ContactRecord } from "./waAudience";

type Runner = Pick<Pool | PoolClient, "query">;
/** `"name"`, safe to put in SQL as an identifier. */
function quoteIdent(name: string): string {
  if (!name || name.length > 63 || name.includes("\0")) throw new Error("mcpunified-whatsapp: not a usable schema name.");
  return `"${name.replace(/"/g, '""')}"`;
}
async function run<T>(c: Runner, sql: string, params?: readonly unknown[]): Promise<QueryResult<T>> {
  // No values = the simple protocol, which also takes several statements at once (schema.sql).
  const r = (params && params.length ? await c.query(sql, params as unknown[]) : await c.query(sql)) as unknown;
  const last = (Array.isArray(r) ? r[r.length - 1] : r) as { rows?: T[]; rowCount?: number | null } | undefined;
  return { rows: last?.rows ?? [], rowCount: last?.rowCount ?? null };
}

export type PostgresOptions = {
  /** One Postgres schema per tenant: return its name for a tenant id (undefined = the connection's own search_path). The
   *  schema must exist; applySchema(db, { tenantId }) creates the tables in it. */
  schemaFor?: (tenantId?: string) => string | undefined;
};

/** A WaDatabase over a pg Pool. With `schemaFor`, every query of a tenant runs with `search_path` set to that tenant's schema
 *  only (inside a transaction, so the setting never leaks to the next user of the connection). */
export function createPostgresDatabase(pool: Pool, opts: PostgresOptions = {}): WaDatabase {
  const schemaOf = (tenantId?: string) => opts.schemaFor?.(tenantId) || undefined;
  async function inTx<T>(schema: string | undefined, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    let broken: unknown;
    try {
      await c.query("BEGIN");
      if (schema) await c.query(`SET LOCAL search_path TO ${quoteIdent(schema)}`);
      const out = await fn(c);
      await c.query("COMMIT");
      return out;
    } catch (e) {
      // A connection that can't even roll back is thrown away, not handed to the next caller.
      await c.query("ROLLBACK").catch((e2: unknown) => { broken = e2; });
      throw e;
    } finally { c.release(broken ? (broken as Error) : undefined); }
  }
  return {
    query: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[], tenantId?: string) => {
      const schema = schemaOf(tenantId);
      return schema ? inTx(schema, (c) => run<T>(c, sql, params)) : run<T>(pool, sql, params);
    },
    transaction: <T>(fn: (tx: Tx) => Promise<T>, tenantId?: string) =>
      inTx(schemaOf(tenantId), (c) => fn({ query: <R = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => run<R>(c, sql, params) })),
  };
}

// ── Schema ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The text of schema/schema.sql (every wa_* table; safe to run again and again). */
export function schemaSql(): Promise<string> {
  return readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../schema/schema.sql"), "utf8");
}
/** Creates what is missing: tables, indexes, the one-row settings. Nothing is dropped or changed, so it can run at every start.
 *  `sql`: the schema text, for builds where the package's files can't be read from disk (import "mcpunified-whatsapp/schema.sql"). */
export async function applySchema(db: WaDatabase, opts: { tenantId?: string; sql?: string } = {}): Promise<void> {
  const sql = opts.sql ?? (await schemaSql());
  await db.transaction(async (tx) => { await tx.query(sql); }, opts.tenantId);
}

// ── Contacts (wa_people) ─────────────────────────────────────────────────────────────────────────────────────────────────────
type PeopleRow = {
  id: string; phone: string | null; name: string | null; email: string | null; locale: string | null; country: string | null; timezone: string | null;
  created_at: Date; last_seen_at: Date | null; team: boolean; suspended: boolean; source: string | null; attrs: Record<string, unknown> | null;
};
const PEOPLE_COLS = "id, phone, name, email, locale, country, timezone, created_at, last_seen_at, team, suspended, source, attrs";
// Facts a host may keep in wa_people.attrs under these names: they are lifted into the record, so audiences can filter on them.
const TEXT_FACTS = ["firstName", "partnerId", "partnerName", "shopName", "shopHandle", "shopHost"] as const;
const NUMBER_FACTS = ["stores", "products", "orders", "orders30d", "revenueUsd", "lockedOrders", "ordersMonth", "balance", "paidUsd"] as const;
const DATE_FACTS = ["firstStoreAt", "firstProductAt", "firstOrderAt", "lastOrderAt"] as const;
function toRecord(r: PeopleRow): ContactRecord {
  const a = r.attrs && typeof r.attrs === "object" ? r.attrs : {};
  const attrs: NonNullable<ContactRecord["attrs"]> = {};
  for (const [k, v] of Object.entries(a)) if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") attrs[k] = v;
  const rec: ContactRecord = {
    id: r.id, phone: r.phone, name: r.name ?? "", email: r.email ?? "", locale: r.locale || "en", createdAt: r.created_at,
    team: r.team, suspended: r.suspended, country: r.country, timezone: r.timezone, source: r.source, lastSeenAt: r.last_seen_at, attrs,
  };
  for (const k of TEXT_FACTS) if (typeof a[k] === "string") rec[k] = a[k];
  for (const k of NUMBER_FACTS) if (typeof a[k] === "number" && Number.isFinite(a[k])) rec[k] = a[k];
  for (const k of DATE_FACTS) if (typeof a[k] === "string" && !Number.isNaN(Date.parse(a[k]))) rec[k] = a[k];
  if (typeof a.live === "boolean") rec.live = a.live;
  return rec;
}
/** The contact directory kept in wa_people (the host writes its rows: one per person it may message). list() and cards();
 *  no view(): a chat's side panel then shows the card only. */
export function postgresContacts(db: WaDatabase): WaContacts {
  return {
    list: async (tenantId) => (await db.query<PeopleRow>(`SELECT ${PEOPLE_COLS} FROM wa_people`, [], tenantId)).rows.map(toRecord),
    cards: async (phones, tenantId) => {
      const want = [...new Set(phones.map((p) => String(p).replace(/\D/g, "")).filter(Boolean))];
      if (!want.length) return new Map<string, WaContactCard>();
      // A number on several rows belongs to the oldest one (the audience follows the same rule).
      const rows = (await db.query<PeopleRow & { digits: string }>(
        `SELECT DISTINCT ON (p.digits) p.digits, ${PEOPLE_COLS}
           FROM (SELECT *, regexp_replace(phone, '\\D', '', 'g') AS digits FROM wa_people WHERE regexp_replace(phone, '\\D', '', 'g') = ANY($1::text[])) p
          ORDER BY p.digits, p.created_at, p.id`, [want], tenantId)).rows;
      return new Map(rows.map((r) => [r.digits, toCard(toRecord(r))]));
    },
  };
}
function toCard(r: ContactRecord): WaContactCard {
  const photo = r.attrs?.photo;
  return {
    accountId: r.id, shopId: null, locale: r.locale, photo: typeof photo === "string" && /^https:\/\//.test(photo) ? photo : null, name: r.name, email: r.email,
    shop: r.shopName ?? null, host: r.shopHost ?? null, country: r.country?.trim().toUpperCase() || null, orders30d: r.orders30d ?? 0,
    joined: new Date(r.createdAt).toISOString(),
  };
}

// ── Storage ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Files kept in the database (table wa_files). Fine for the small files this engine stores (pictures, voice notes, short
 *  videos); a host with an object store brings its own WaStorage. */
export function postgresStorage(db: WaDatabase): WaStorage {
  return {
    put: async (key, data, contentType, tenantId) => {
      await db.query("INSERT INTO wa_files (key, content_type, data) VALUES ($1, $2, $3) ON CONFLICT (key) DO UPDATE SET content_type = EXCLUDED.content_type, data = EXCLUDED.data, created_at = now()",
        [key, contentType, data], tenantId);
    },
    get: async (key, tenantId) => {
      const data = (await db.query<{ data: Buffer | Uint8Array }>("SELECT data FROM wa_files WHERE key = $1", [key], tenantId)).rows[0]?.data;
      return data ? (Buffer.isBuffer(data) ? data : Buffer.from(data)) : null;
    },
  };
}
/** Files kept in a folder: `<dir>/<key>`, or `<dir>/<tenant>/<key>` when the host has tenants. */
export function fsStorage(dir: string): WaStorage {
  const root = path.resolve(dir);
  const fileOf = (key: string, tenantId?: string) => {
    // Keys are made by the engine ("wa/<32 hex>.<ext>"); anything that could leave the folder is refused all the same.
    if (!/^[\w-]+(\/[\w.-]+)*$/.test(key) || key.split("/").some((part) => part.startsWith("."))) throw new Error("mcpunified-whatsapp: not a storage key.");
    if (tenantId !== undefined && !/^[\w-]{1,100}$/.test(tenantId)) throw new Error("mcpunified-whatsapp: this tenant id can't name a folder.");
    return path.join(root, ...(tenantId !== undefined ? [tenantId] : []), ...key.split("/"));
  };
  return {
    put: async (key, data, _contentType, tenantId) => {
      const file = fileOf(key, tenantId), tmp = `${file}.${process.pid}.${Date.now()}.part`;
      await mkdir(path.dirname(file), { recursive: true });
      // Written beside, then moved: a reader never sees half a file.
      await writeFile(tmp, data);
      await rename(tmp, file);
    },
    get: async (key, tenantId) => {
      try { return await readFile(fileOf(key, tenantId)); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
    },
  };
}
