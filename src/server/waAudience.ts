// Who a campaign or an automation may write to. Server only.
// The people come from the host (`contacts().list()`): the contacts the business may write to, with the facts the filters use.
// Nobody else, no imported list. Each one is joined here with what the engine itself knows of the chat: the stop list, the last
// messages both ways, the templates already sent (campaigns, automations, the welcome, notices).
// Always left out, whatever the filter says, and counted by reason for the review screen: no valid number, a number that belongs
// to an older contact, a stopped number, a suspended contact, team and test contacts (unless asked for), US numbers for Marketing
// templates (WhatsApp does not deliver them), people who already got the template, people over the frequency cap.
import { parsePhoneNumberFromString } from "libphonenumber-js";
import { brand, contacts, query, tenantCache, tenantId } from "./host";
import { stoppedSet } from "./whatssy";
import { matchAudience, sourceGroup, zonesFor, type Audience, type Effective, type Person, type Reason } from "../core/rules.ts";
import { whyNot } from "../core/safeguards.ts";

const DAY = 86_400_000;
const digits = (p: string | null | undefined) => String(p ?? "").replace(/\D/g, "");
type When = string | Date | null | undefined;
const iso = (d: When): string | null => { if (!d) return null; const t = d instanceof Date ? d.getTime() : Date.parse(d); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

/** One contact as the host knows it (WaContacts.list()). Only the first six facts are required; everything a host leaves out
 *  gets a neutral value (0, null, false), so the filters and triggers built on it simply never match. */
export type ContactRecord = {
  /** The host's own id of the contact (a user id, a customer id). Stable: sends and results are tied to it. */
  id: string;
  /** Their WhatsApp number, any common format ("+20 100 123 4567"); null when they gave none. */
  phone: string | null;
  name: string;
  email: string;
  /** The language they use the product in ("en", "ar", "fr-FR"). */
  locale: string;
  /** When they signed up / were added. */
  createdAt: string | Date;

  /** Default: the first word of `name`. */
  firstName?: string | null;
  /** One of the business's own people or a test contact: left out of campaigns unless asked for. (Also: `brand.teamEmails`.) */
  team?: boolean;
  /** A blocked / suspended contact never gets anything. */
  suspended?: boolean;
  /** ISO 3166-1 alpha-2, as the host knows it (the number's own country is read from the number). */
  country?: string | null;
  /** IANA zone, when the host knows it; else it is derived from the number's country. */
  timezone?: string | null;
  /** Where they came from (a UTM source, a referrer). */
  source?: string | null;
  /** The partner / affiliate who brought them. */
  partnerId?: string | null;
  partnerName?: string | null;
  lastSeenAt?: When;

  // Commerce facts, for hosts whose contacts own stores (or anything that has products and orders). All optional.
  stores?: number;
  firstStoreAt?: When;
  shopName?: string | null;
  shopHandle?: string | null;
  /** The store's public host name ("shop.example.com"). */
  shopHost?: string | null;
  products?: number;
  firstProductAt?: When;
  /** Their store is published. */
  live?: boolean;
  orders?: number;
  orders30d?: number;
  firstOrderAt?: When;
  lastOrderAt?: When;
  revenueUsd?: number;
  /** Orders waiting for credits. */
  lockedOrders?: number;
  /** Orders this calendar month. */
  ordersMonth?: number;
  /** Credits left. */
  balance?: number;
  /** What they paid the business so far, in USD. */
  paidUsd?: number;

  /** Anything else the host wants to carry along (shown by its own screens; the engine doesn't read it). */
  attrs?: Record<string, string | number | boolean | null>;
};

/** The business's own people and test contacts: flagged by the host, or an email on `brand.teamEmails`. */
const isTeam = (r: ContactRecord, team: Set<string>) => r.team === true || team.has(r.email.toLowerCase());

/** The number as WhatsApp wants it and the country it belongs to; null when it can't be a phone number. */
export function parsePhone(raw: string | null | undefined): { phone: string; country: string | null } | null {
  const d = digits(raw);
  if (!/^[1-9]\d{7,14}$/.test(d)) return null;
  const n = parsePhoneNumberFromString(`+${d}`);
  return n?.isPossible() ? { phone: d, country: n.country ?? null } : null;
}

const cache = () => tenantCache("people", () => ({ v: null as { at: number; people: Person[] } | null }));
export const forgetPeople = () => { cache().v = null; };

/** Every contact with what the filters need. Cached for a few seconds: the builder asks on every change. */
export async function loadPeople(maxAgeMs = 15_000): Promise<Person[]> {
  const c = cache();
  if (c.v && Date.now() - c.v.at < maxAgeMs) return c.v.people;
  const [records, stopped, chats, aiIn, sends, welcomes, notices, aiOut] = await Promise.all([
    contacts().list(tenantId()),
    stoppedSet(),
    query<{ phone: string; last_in_at: Date | null; last_out_at: Date | null }>("SELECT phone, last_in_at, last_out_at FROM wa_contacts").then((r) => r.rows),
    query<{ phone: string; handled_at: Date }>("SELECT phone, handled_at FROM wa_ai_chats WHERE handled_at IS NOT NULL").then((r) => r.rows),
    // Our own template sends: real ones only (run 0), tests left out.
    query<{ phone: string; at: Date }>(
      "SELECT phone, coalesce(sent_at, claimed_at) AS at FROM wa_sends WHERE run = 0 AND kind <> 'test' AND status IN ('sending', 'sent', 'delivered', 'read') AND coalesce(sent_at, claimed_at) IS NOT NULL").then((r) => r.rows),
    query<{ phone: string; at: Date }>("SELECT phone, created_at AS at FROM wa_welcomes").then((r) => r.rows),
    // Notices (notices.ts records each one it sends): they count in the frequency cap too.
    query<{ phone: string; at: Date }>("SELECT phone, sent_at AS at FROM wa_notices").then((r) => r.rows),
    query<{ phone: string; at: Date }>("SELECT phone, max(created_at) AS at FROM wa_ai_replies GROUP BY phone").then((r) => r.rows),
  ]);
  // The same contact twice in the host's list would get two messages: the first row of an id is the contact.
  const seen = new Set<string>();
  const rows = records.flatMap((r) => { const id = String(r.id ?? ""); if (!id || seen.has(id)) return []; seen.add(id); return [{ r, id, created: iso(r.createdAt) ?? new Date(0).toISOString() }]; });
  const now = Date.now(), team = new Set((brand().teamEmails ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean));
  const lastIn = new Map<string, number>(), lastOut = new Map<string, number>(), tpl = new Map<string, Set<number>>();
  const bump = (m: Map<string, number>, phone: string, at: Date | null) => { if (at && at.getTime() > (m.get(phone) ?? 0)) m.set(phone, at.getTime()); };
  for (const x of chats) { bump(lastIn, x.phone, x.last_in_at); bump(lastOut, x.phone, x.last_out_at); }
  for (const x of aiIn) bump(lastIn, x.phone, x.handled_at);
  for (const x of aiOut) bump(lastOut, x.phone, x.at);
  // Templates we sent, one per minute at most (a notice about several things is one message).
  for (const s of [...sends, ...welcomes, ...notices]) {
    bump(lastOut, s.phone, s.at);
    const set = tpl.get(s.phone) ?? new Set<number>();
    set.add(Math.floor(s.at.getTime() / 60_000));
    tpl.set(s.phone, set);
  }
  // A number on several contacts belongs to the oldest one (same rule as the chat list).
  const owner = new Map<string, string>();
  for (const x of [...rows].sort((a, b) => Date.parse(a.created) - Date.parse(b.created) || a.id.localeCompare(b.id))) {
    const ph = parsePhone(x.r.phone);
    if (ph && !owner.has(ph.phone)) owner.set(ph.phone, x.id);
  }
  const n = (v: number | undefined) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
  const people = rows.map(({ r, id, created }): Person => {
    const ph = parsePhone(r.phone), phone = ph?.phone ?? null, shopCountry = r.country?.trim().toUpperCase() || null, shopTz = r.timezone?.trim() || null;
    const mins = phone ? [...(tpl.get(phone) ?? [])] : [];
    const li = phone ? lastIn.get(phone) : undefined, lo = phone ? lastOut.get(phone) : undefined;
    const name = String(r.name ?? "").trim();
    return {
      accountId: id, email: String(r.email ?? ""), firstName: String(r.firstName ?? name), name, phone,
      createdAt: created, locale: r.locale || "en", suspended: r.suspended === true, team: isTeam(r, team),
      duplicate: !!phone && owner.get(phone) !== id, stopped: !!phone && stopped.has(phone),
      partnerId: r.partnerId ?? null, partnerName: r.partnerName ?? null, source: r.source ?? null, lastSeenAt: iso(r.lastSeenAt),
      stores: n(r.stores), firstStoreAt: iso(r.firstStoreAt), shopName: r.shopName ?? null, shopHandle: r.shopHandle ?? null, shopHost: r.shopHost ?? null, shopCountry, shopTz,
      products: n(r.products), firstProductAt: iso(r.firstProductAt), live: r.live === true,
      orders: n(r.orders), orders30d: n(r.orders30d), firstOrderAt: iso(r.firstOrderAt), lastOrderAt: iso(r.lastOrderAt), revenueUsd: n(r.revenueUsd),
      lockedOrders: n(r.lockedOrders), ordersMonth: n(r.ordersMonth), balance: n(r.balance), paidUsd: n(r.paidUsd),
      phoneCountry: ph?.country ?? null, country: ph?.country ?? shopCountry, zones: zonesFor(ph?.country ?? null, shopCountry, shopTz),
      lastInAt: li ? new Date(li).toISOString() : null, lastOutAt: lo ? new Date(lo).toISOString() : null,
      sent24h: mins.filter((m) => m * 60_000 > now - DAY).length, sent7d: mins.filter((m) => m * 60_000 > now - 7 * DAY).length,
    };
  });
  c.v = { at: Date.now(), people };
  return people;
}

/** Phones that already got one of these templates from a campaign or an automation → when (ms). */
export async function gotTemplate(names: readonly string[], exceptId = 0): Promise<Map<string, number>> {
  if (!names.length) return new Map();
  // `exceptId`: the row being sent right now is not "already got it".
  const r = await query<{ phone: string; at: Date }>(
    `SELECT phone, max(coalesce(sent_at, claimed_at)) AS at FROM wa_sends
      WHERE run = 0 AND kind <> 'test' AND id <> $2 AND status IN ('sending', 'sent', 'delivered', 'read') AND template_name = ANY($1::text[]) GROUP BY phone`, [names, exceptId]);
  return new Map(r.rows.filter((x) => x.at).map((x) => [x.phone, x.at.getTime()]));
}

export type AudienceCtx = { category: "MARKETING" | "UTILITY"; /** The template's names (every language) for "already got it". */ templateNames: string[]; limits: Effective };
export type AudienceResult = { recipients: Person[]; excluded: Partial<Record<Reason, number>>; /** Contacts that pass the filters, before anyone is left out. */ matched: number; total: number };

/** Why this person can't get it, or null (core/safeguards.ts whyNot: the order is the order the review screen explains it in). */
export function exclusion(p: Person, f: Audience, ctx: AudienceCtx, got: Map<string, number>, now = Date.now()): Reason | null {
  return whyNot(p, { category: ctx.category, limits: ctx.limits, includeTeam: f.team, lastGotAt: p.phone ? got.get(p.phone) : null }, now);
}

export async function buildAudience(filter: Audience, ctx: AudienceCtx, maxAgeMs = 15_000): Promise<AudienceResult> {
  const [people, got] = await Promise.all([loadPeople(maxAgeMs), gotTemplate(ctx.templateNames)]);
  const now = Date.now(), tz = brand().timezone, excluded: Partial<Record<Reason, number>> = {}, recipients: Person[] = [];
  let matched = 0;
  for (const p of people) {
    if (!matchAudience(p, filter, now, tz)) continue;
    matched++;
    const why = exclusion(p, filter, ctx, got, now);
    if (why) excluded[why] = (excluded[why] ?? 0) + 1; else recipients.push(p);
  }
  return { recipients, excluded, matched, total: people.length };
}

// ── What the builder shows ───────────────────────────────────────────────────────────────────────────────────────────────────
export type AudienceMeta = {
  accounts: number; withPhone: number; stopped: number;
  countries: { code: string; n: number }[]; languages: { code: string; n: number }[]; zones: { zone: string; n: number }[];
  partners: { id: string; name: string; n: number }[]; sources: { id: string; n: number }[];
};
const tally = <K extends string>(keys: (K | null | undefined)[]) => { const m = new Map<K, number>(); for (const k of keys) if (k) m.set(k, (m.get(k) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };
/** The values that exist among people with a number (so the pickers only offer what can match). */
export async function audienceMeta(): Promise<AudienceMeta> {
  const all = await loadPeople(), people = all.filter((p) => p.phone && !p.duplicate);
  const names = new Map(people.filter((p) => p.partnerId).map((p) => [p.partnerId!, p.partnerName ?? "Partner"]));
  return {
    accounts: all.length, withPhone: people.length, stopped: people.filter((p) => p.stopped).length,
    countries: tally(people.flatMap((p) => [...new Set([p.phoneCountry, p.shopCountry])])).map(([code, n]) => ({ code, n })),
    languages: tally(people.map((p) => p.locale.slice(0, 2))).map(([code, n]) => ({ code, n })),
    zones: tally(people.map((p) => p.zones[0])).map(([zone, n]) => ({ zone, n })),
    partners: tally(people.map((p) => p.partnerId)).map(([id, n]) => ({ id, name: names.get(id) ?? "Partner", n })),
    sources: tally(people.map((p) => sourceGroup(p.source, !!p.partnerId))).map(([id, n]) => ({ id, n })),
  };
}

export type SamplePerson = { name: string; country: string | null; shop: string | null; locale: string; zone: string };
export const samplePerson = (p: Person): SamplePerson => ({ name: p.name || p.email, country: p.country, shop: p.shopName, locale: p.locale, zone: p.zones[0] ?? "UTC" });

// ── Meta's price ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** USD per delivered message, by the recipient's country ("*" = every other country), typed by the team from Meta's rate card. */
export type Rates = Record<string, { MARKETING?: number; UTILITY?: number }>;
export type Cost = { usd: number; priced: number; unpriced: number; markets: { code: string; n: number; rate: number | null }[] };
export function estimateCost(recipients: readonly Person[], category: "MARKETING" | "UTILITY", rates: Rates): Cost {
  const markets = tally(recipients.map((p) => p.phoneCountry ?? "??")).map(([code, n]) => {
    const rate = rates[code]?.[category] ?? rates["*"]?.[category] ?? null;
    return { code, n, rate: typeof rate === "number" && rate >= 0 ? rate : null };
  });
  return {
    usd: Math.round(markets.reduce((s, m) => s + (m.rate ?? 0) * m.n, 0) * 100) / 100,
    priced: markets.filter((m) => m.rate !== null).reduce((s, m) => s + m.n, 0), unpriced: markets.filter((m) => m.rate === null).reduce((s, m) => s + m.n, 0), markets,
  };
}
export function cleanRates(raw: unknown): Rates {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const price = (v: unknown) => { const n = Number(v); return v !== null && v !== undefined && v !== "" && Number.isFinite(n) && n >= 0 && n <= 5 ? Math.round(n * 1e5) / 1e5 : undefined; };
  return Object.fromEntries(Object.entries(r).flatMap(([code, v]) => {
    if (!/^([A-Z]{2}|\*)$/.test(code) || !v || typeof v !== "object") return [];
    const x = v as Record<string, unknown>, m = price(x.MARKETING), u = price(x.UTILITY);
    return m === undefined && u === undefined ? [] : [[code, { ...(m !== undefined ? { MARKETING: m } : {}), ...(u !== undefined ? { UTILITY: u } : {}) }]];
  }).slice(0, 260));
}
