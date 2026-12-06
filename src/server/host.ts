// The host: everything the engine needs from the app it is mounted in (database, file storage, the WhatsApp provider, who the
// contacts are, the AI key, how to reach the team). The engine never imports a database driver, an auth library or a provider
// SDK by itself: it asks the host of the current request.
//
// `runWithHost(host, tenantId, fn)` makes the host (and the tenant) current for everything `fn` awaits (AsyncLocalStorage), so
// the engine's functions keep plain signatures. The route handlers, the webhook entry and the tick entry do it for you.
import { AsyncLocalStorage } from "node:async_hooks";
import type { WaProvider } from "./provider";
import type { WaContacts } from "./contacts";
import type { WaWelcomeConfig } from "./chats";
import type { SystemTemplates } from "./waMarketing";

export type QueryResult<T> = { rows: T[]; rowCount: number | null };
/** One SQL runner (Postgres dialect, $1 placeholders). `tenantId`: pick that tenant's schema or database (see postgres.ts). */
export type QueryFn = <T = Record<string, unknown>>(sql: string, params?: readonly unknown[], tenantId?: string) => Promise<QueryResult<T>>;
export type Tx = { query: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => Promise<QueryResult<T>> };

export interface WaDatabase {
  query: QueryFn;
  /** Runs `fn` in one transaction (BEGIN … COMMIT, ROLLBACK when it throws). */
  transaction<T>(fn: (tx: Tx) => Promise<T>, tenantId?: string): Promise<T>;
}

/** Where uploaded files live (rule attachments, template headers, voice videos). Keys look like "wa/<32 hex>.<ext>". */
export interface WaStorage {
  put(key: string, data: Buffer, contentType: string, tenantId?: string): Promise<void>;
  get(key: string, tenantId?: string): Promise<Buffer | null>;
}

/** Who is calling an admin route. Return null and the route answers 404. */
export type WaAdmin = { id: string; email: string; tenantId?: string };
export interface WaAuth {
  /** The signed-in admin of this request (also check same-origin / CSRF here), or null. */
  admin(req: Request): Promise<WaAdmin | null>;
  /** Optional second factor for the actions that can message many people or change what the AI says. Return a Response
   *  (status 428, body {stepUp: true}) to ask for it, or null when this admin already passed. */
  stepUp?(req: Request, admin: WaAdmin, action: string): Promise<Response | null>;
}

export type WaAiConfig = {
  /** Anthropic API key. No key = the AI agent is "not set up" and never answers. */
  apiKey?: string;
  /** Model ids. smart: answers and drafts; fast: classifiers and translations. */
  models?: { smart?: string; fast?: string };
  baseURL?: string;
  defaultHeaders?: Record<string, string>;
  /** What the AI knows about the business (a plain-text sheet). */
  knowledge?: string;
  /** Called with each API answer's usage, for the host's cost books. */
  onUsage?: (u: { feature: string; model: string; inputTokens: number; outputTokens: number }, tenantId?: string) => void;
};
export const DEFAULT_MODELS = { smart: "claude-sonnet-5-5", fast: "claude-haiku-5-5" } as const;

export type WaBrand = {
  /** The business name used in texts ("Acme"). */
  name: string;
  /** The public origin of the app, no trailing slash ("https://app.example.com"). Links in messages are built on it. */
  origin: string;
  /** Path the files route is mounted at; a stored file is served at `${origin}${mediaPath}/<file>`. */
  mediaPath: string;
  /** IANA zone of the admin team (schedules, "today", office hours). */
  timezone: string;
  /** Path of the admin WhatsApp page, for "Open chat" links in alerts ("/admin/whatsapp"). */
  adminPath: string;
  /** Emails that belong to the team (left out of campaigns unless asked for). */
  teamEmails?: string[];
  /** "#RRGGBB": the background of the brand card (the picture of a voice-note header). Default WhatsApp teal. */
  color?: string;
  /** The brand mark on that card: an SVG fragment (no <svg> tag) drawn around 0,0 in about 100×100 units. Without it the name is written. */
  cardMark?: string;
  cardFont?: { family: string; file?: string };
};

export type WaNotice = { kind: string; ref: string; subject: string; fields: [string, string][]; link?: { label: string; url: string }; once?: boolean };

export interface WaHost {
  db: WaDatabase;
  storage: WaStorage;
  provider: WaProvider;
  contacts: WaContacts;
  auth: WaAuth;
  brand: WaBrand;
  ai?: WaAiConfig;
  /** Tell the team (email, Slack…): a campaign paused itself, a chat was handed over, a chat waits. Optional. */
  notify?(notice: WaNotice, tenantId?: string): Promise<void>;
  /** Admin audit log of every change. Optional. */
  audit?(entry: { admin: string; action: string; target: string | null; detail: unknown }, tenantId?: string): Promise<void>;
  /** true = over the limit. Default: an in-memory counter per process. */
  rateLimit?(key: string, max: number, windowMs: number, tenantId?: string): Promise<boolean>;
  /** The AI could not help and opened a request for the team (`need` in a few words, the contact's own words). Optional. */
  onRequest?(r: { phone: string; need: string; theirWords: string; accountId: string | null }, tenantId?: string): Promise<{ ref: string } | null>;
  /** The first message to a new contact (sendWelcome): template names, fallback, caps. */
  welcome?: WaWelcomeConfig;
  /** Templates the host's own code sends (codes, receipts…): name → what it is for. Shown as "system", never deletable here. */
  systemTemplates?: SystemTemplates;
  /** The business number shown on top of the chat list. */
  sender?: { name?: string; phone?: string };
  /** Web push for the admin alert bell (VAPID). Optional: without it the bell only shows in-page toasts. */
  push?: { publicKey: string; privateKey: string; subject: string };
}

type Scope = { host: WaHost; tenantId: string | undefined };
const als = new AsyncLocalStorage<Scope>();
export function runWithHost<T>(host: WaHost, tenantId: string | undefined, fn: () => Promise<T>): Promise<T> { return als.run({ host, tenantId }, fn); }
const scope = (): Scope => { const s = als.getStore(); if (!s) throw new Error("mcpunified-whatsapp: no host in scope. Call through createWaHandlers / runWithHost."); return s; };
export const host = (): WaHost => scope().host;
export const tenantId = (): string | undefined => scope().tenantId;
/** A stable key of the current tenant, for per-tenant in-memory caches. */
export const tenantKey = (): string => scope().tenantId ?? "";

// ── What the engine files import ────────────────────────────────────────────────────────────────────────────────────────────
export const query: Tx["query"] = (sql, params) => { const s = scope(); return s.host.db.query(sql, params, s.tenantId); };
/** One transaction. (The name is kept from the first home of this code, where it also lifted row-level security.) */
export const withAdminGate = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => { const s = scope(); return s.host.db.transaction(fn, s.tenantId); };
export const storagePut = (key: string, data: Buffer, contentType: string) => { const s = scope(); return s.host.storage.put(key, data, contentType, s.tenantId); };
export const storageGet = (key: string) => { const s = scope(); return s.host.storage.get(key, s.tenantId); };

export const brand = (): WaBrand => scope().host.brand;
export const provider = (): WaProvider => scope().host.provider;
export const contacts = (): WaContacts => scope().host.contacts;
export const aiConfig = (): Required<Pick<WaAiConfig, "models">> & WaAiConfig => { const a = scope().host.ai ?? {}; return { ...a, models: { ...DEFAULT_MODELS, ...a.models } }; };
export const aiReady = (): boolean => !!scope().host.ai?.apiKey;

const hits = new Map<string, { n: number; until: number }>();
/** true = this key is over `max` hits in the window. */
export async function limitedDb(key: string, max: number, windowMs: number): Promise<boolean> {
  const s = scope();
  if (s.host.rateLimit) return s.host.rateLimit(key, max, windowMs, s.tenantId).catch(() => false);
  const k = `${s.tenantId ?? ""}|${key}`, now = Date.now(), h = hits.get(k);
  if (!h || h.until < now) { hits.set(k, { n: 1, until: now + windowMs }); if (hits.size > 5000) for (const [kk, v] of hits) if (v.until < now) hits.delete(kk); return false; }
  h.n += 1;
  return h.n > max;
}
export async function notifyTeam(n: WaNotice): Promise<boolean> { const s = scope(); if (!s.host.notify) return false; try { await s.host.notify(n, s.tenantId); return true; } catch (e) { console.error("[wa notify]", e); return false; } }
export async function audit(admin: string, action: string, target: string | null, detail: unknown): Promise<void> { const s = scope(); await s.host.audit?.({ admin, action, target, detail }, s.tenantId)?.catch((e) => console.error("[wa audit]", e)); }

/** One per-tenant value kept in memory (template lists, the people list…): `cache("templates").value`. */
const caches = new Map<string, Map<string, unknown>>();
export function tenantCache<T>(name: string, init: () => T): T {
  const k = tenantKey(); let m = caches.get(name); if (!m) caches.set(name, (m = new Map()));
  if (!m.has(k)) m.set(k, init());
  return m.get(k) as T;
}
