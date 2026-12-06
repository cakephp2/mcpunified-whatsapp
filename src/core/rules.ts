// Automations and campaigns: who gets a message, when, and how often. Pure, shared by the screens and the server, so the count
// the admin sees is worked out by the same code that sends.
//   Audience  — filters on what the host knows of a contact (see `Person`) and of its WhatsApp chat.
//   Trigger   — the moment an automation fires for one person, from real timestamps (sign-up, store, product, order, last seen,
//               their last WhatsApp message) or from a state they enter (credits low, orders waiting for credits).
//   Limits    — quiet hours and weekdays in the recipient's own time zone, the frequency cap, once per person unless repeatable.
//   Variables — each {{n}} of the template mapped to a field, with a fallback per language.
// The commerce facts (stores, products, orders, credits, partner) are optional: a host that has none fills zeros and nulls, and
// hides the filters and triggers that need them.
import { COUNTRIES } from "./countries.ts";

/** The time zone used when the host gives none. The server passes `brand().timezone`, the screens `useWa().timezone`. */
export const DEFAULT_TZ = "UTC";
/** Older name of DEFAULT_TZ, kept for the code that imports it. */
export const ADMIN_TZ = DEFAULT_TZ;
const DAY = 86_400_000;

// ── People ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Person = {
  accountId: string; email: string; firstName: string; name: string; phone: string | null; createdAt: string; locale: string;
  suspended: boolean; team: boolean; duplicate: boolean; stopped: boolean;
  partnerId: string | null; partnerName: string | null; source: string | null; lastSeenAt: string | null;
  stores: number; firstStoreAt: string | null; shopName: string | null; shopHandle: string | null; shopHost: string | null; shopCountry: string | null; shopTz: string | null;
  products: number; firstProductAt: string | null; live: boolean;
  orders: number; orders30d: number; firstOrderAt: string | null; lastOrderAt: string | null; revenueUsd: number; lockedOrders: number; ordersMonth: number;
  balance: number; paidUsd: number;
  /** From the number itself (libphonenumber), then the store. */ phoneCountry: string | null; country: string | null; zones: string[];
  /** Their last WhatsApp message to us / ours to them (any kind), as far as the engine saw. */ lastInAt: string | null; lastOutAt: string | null;
  /** Templates sent to them in the last 24 h / 7 days (campaigns, automations, the welcome, the host's own notices). */ sent24h: number; sent7d: number;
};

// ── Audience filter ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Range = { min?: number; max?: number };
export type Billing = "paid" | "never_paid" | "has_credits" | "no_credits" | "locked";
export type Audience = {
  countries?: string[]; countryBy?: "either" | "phone" | "store";
  languages?: string[]; zones?: string[];
  /** Sign-up days, both included (in the time zone given to matchAudience). */ signup?: { from?: string; to?: string };
  /** Days since sign-up. */ signupDays?: Range;
  stores?: Range; products?: Range; live?: boolean;
  orders?: Range; orders30d?: Range; /** USD, all time. */ revenue?: Range;
  /** Any of these. */ billing?: Billing[];
  /** Days since they were last seen: {max: 7} = seen this week, {min: 14} = away for two weeks. */ seenDays?: Range;
  chatted?: "yes" | "no";
  /** Nothing from us on WhatsApp in the last N days. */ quietDays?: number;
  /** Partner ids, or "any" / "none". */ partners?: string[];
  sources?: string[];
  /** Also the business's own team and test accounts (left out by default). */ team?: boolean;
};

const num = (v: unknown, lo: number, hi: number): number | undefined => { const n = Number(v); return v === null || v === undefined || v === "" || !Number.isFinite(n) ? undefined : Math.min(hi, Math.max(lo, n)); };
const range = (v: unknown, hi = 1e9): Range | undefined => {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Range, min = num(r.min, 0, hi), max = num(r.max, 0, hi);
  return min === undefined && max === undefined ? undefined : { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
};
const list = (v: unknown, ok: (s: string) => boolean, cap = 300): string[] | undefined => {
  const a = Array.isArray(v) ? [...new Set(v.map((x) => String(x)).filter(ok))].slice(0, cap) : [];
  return a.length ? a : undefined;
};
const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
const BILLING: Billing[] = ["paid", "never_paid", "has_credits", "no_credits", "locked"];

/** Whatever the browser sent, as a filter with safe bounds. */
export function cleanAudience(raw: unknown): Audience {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const s = (r.signup && typeof r.signup === "object" ? r.signup : {}) as Record<string, unknown>;
  const from = day(s.from), to = day(s.to);
  const out: Audience = {
    countries: list(r.countries, (c) => /^[A-Z]{2}$/.test(c)), countryBy: r.countryBy === "phone" || r.countryBy === "store" ? r.countryBy : undefined,
    languages: list(r.languages, (c) => /^[a-z]{2}$/.test(c), 40), zones: list(r.zones, (z) => /^[A-Za-z_]+\/[A-Za-z_/+-]+$|^UTC$/.test(z), 80),
    signup: from || to ? { ...(from ? { from } : {}), ...(to ? { to } : {}) } : undefined, signupDays: range(r.signupDays, 5000),
    stores: range(r.stores, 1000), products: range(r.products, 1e6), live: typeof r.live === "boolean" ? r.live : undefined,
    orders: range(r.orders), orders30d: range(r.orders30d), revenue: range(r.revenue),
    billing: list(r.billing, (b) => (BILLING as string[]).includes(b)) as Billing[] | undefined,
    seenDays: range(r.seenDays, 5000), chatted: r.chatted === "yes" || r.chatted === "no" ? r.chatted : undefined,
    quietDays: num(r.quietDays, 1, 3650), partners: list(r.partners, (p) => p === "any" || p === "none" || /^[0-9a-f-]{36}$/.test(p)),
    sources: list(r.sources, (x) => /^[a-z_]{2,20}$/.test(x), 20), team: r.team === true ? true : undefined,
  };
  for (const k of Object.keys(out) as (keyof Audience)[]) if (out[k] === undefined) delete out[k];
  return out;
}
export const audienceSize = (f: Audience) => Object.keys(f).filter((k) => k !== "countryBy").length;

/** Where a contact came from, in a few plain groups (the source is a mix of UTM values and referrers). */
export function sourceGroup(source: string | null, partner: boolean): string {
  const s = (source ?? "").toLowerCase();
  if (partner) return "partner";
  if (!s || s === "direct") return "direct";
  if (/^(fb|facebook|meta)$|facebook\.com|fb\.com|fb\.me/.test(s)) return "facebook";
  if (/^(ig|instagram)$|instagram\.com/.test(s)) return "instagram";
  if (s === "an") return "audience_network";
  if (/tiktok/.test(s)) return "tiktok";
  if (/google|gmail|android\.gm/.test(s)) return "google";
  if (/bing|yahoo|duckduckgo/.test(s)) return "search";
  if (/whatsapp|wa\.me|telegram|t\.me/.test(s)) return "messaging";
  return "other";
}
export const SOURCE_LABEL: Record<string, string> = { facebook: "Facebook ads", instagram: "Instagram", audience_network: "Meta Audience Network", tiktok: "TikTok", google: "Google", search: "Other search", messaging: "WhatsApp / Telegram", partner: "A Partner's link", direct: "Direct", other: "Other sites" };

const inRange = (v: number, r: Range | undefined) => !r || ((r.min === undefined || v >= r.min) && (r.max === undefined || v <= r.max));
const daysSince = (iso: string | null, now: number) => (iso ? (now - Date.parse(iso)) / DAY : Infinity);
const localDay = (iso: string, tz: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: tz });

/** Does this person pass the filter? (Stops, duplicates and the frequency cap are not filters: see safeguards.ts whyNot.)
 *  `tz`: the zone the sign-up days are read in. */
export function matchAudience(p: Person, f: Audience, now = Date.now(), tz: string = DEFAULT_TZ): boolean {
  if (f.countries?.length) {
    const by = f.countryBy ?? "either";
    const ok = (by !== "store" && !!p.phoneCountry && f.countries.includes(p.phoneCountry)) || (by !== "phone" && !!p.shopCountry && f.countries.includes(p.shopCountry));
    if (!ok) return false;
  }
  if (f.languages?.length && !f.languages.includes(p.locale.slice(0, 2))) return false;
  if (f.zones?.length && !(p.zones[0] && f.zones.includes(p.zones[0]))) return false;
  if (f.signup) { const d = localDay(p.createdAt, tz); if ((f.signup.from && d < f.signup.from) || (f.signup.to && d > f.signup.to)) return false; }
  if (!inRange(daysSince(p.createdAt, now), f.signupDays)) return false;
  if (!inRange(p.stores, f.stores) || !inRange(p.products, f.products) || !inRange(p.orders, f.orders) || !inRange(p.orders30d, f.orders30d) || !inRange(p.revenueUsd, f.revenue)) return false;
  if (f.live !== undefined && p.live !== f.live) return false;
  if (f.billing?.length) {
    const is: Record<Billing, boolean> = { paid: p.paidUsd > 0, never_paid: p.paidUsd <= 0, has_credits: p.balance > 0, no_credits: p.balance <= 0, locked: p.lockedOrders > 0 };
    if (!f.billing.some((b) => is[b])) return false;
  }
  if (!inRange(daysSince(p.lastSeenAt, now), f.seenDays)) return false;
  if (f.chatted && (f.chatted === "yes") !== !!p.lastInAt) return false;
  if (f.quietDays && daysSince(p.lastOutAt, now) < f.quietDays) return false;
  if (f.partners?.length) {
    const ok = f.partners.includes("any") ? !!p.partnerId : false;
    if (!(ok || (f.partners.includes("none") && !p.partnerId) || (!!p.partnerId && f.partners.includes(p.partnerId)))) return false;
  }
  if (f.sources?.length && !f.sources.includes(sourceGroup(p.source, !!p.partnerId))) return false;
  return true;
}

// ── Who is left out, and why ─────────────────────────────────────────────────────────────────────────────────────────────────
export type Reason = "no_phone" | "duplicate" | "team" | "suspended" | "stopped" | "us_marketing" | "already_got" | "contacted_recently"
  | "number_changed" | "no_longer" | "missing_variable" | "expired" | "interrupted" | "template" | "undeliverable" | "meta_limit" | "account" | "error" | "cancelled";
export const REASON_LABEL: Record<Reason, string> = {
  no_phone: "No WhatsApp number", duplicate: "Number already on an older account", team: "Team or test account", suspended: "Suspended account",
  stopped: "Asked to stop messages", us_marketing: "US number: WhatsApp doesn't deliver marketing there", already_got: "Already got this template",
  contacted_recently: "Contacted recently (frequency cap)", number_changed: "Changed or removed their number", no_longer: "No longer applies to them",
  missing_variable: "A blank had no value", expired: "Too late to be useful", interrupted: "Interrupted: not retried, to never send twice",
  template: "The template couldn't be sent", undeliverable: "WhatsApp couldn't deliver it", meta_limit: "WhatsApp's own limit for this person",
  account: "A problem on the WhatsApp account", error: "Refused by WhatsApp", cancelled: "Cancelled",
};
export const AUDIENCE_REASONS: Reason[] = ["stopped", "contacted_recently", "no_phone", "duplicate", "team", "suspended", "us_marketing", "already_got"];

// ── Triggers ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type TriggerType = "signup" | "store_no_product" | "store_no_order" | "product_no_order" | "first_order" | "no_order_since" | "inactive" | "unanswered"
  | "date" | "credits_low" | "orders_locked" | "orders_month";
export type Trigger = { type: TriggerType; /** Minutes after the moment. */ delay: number; /** credits_low */ below?: number; /** orders_month */ count?: number; /** date (ISO instant) */ at?: string };
export type TriggerDef = { type: TriggerType; label: string; hint: string; /** "time": a real timestamp; "state": since they entered it; "date": one moment for everyone. */ kind: "time" | "state" | "date";
  /** Default delay in minutes. */ delay: number; /** The wording before the delay field. */ after: string; suggest: "UTILITY" | "MARKETING" };
export const TRIGGERS: TriggerDef[] = [
  { type: "signup", label: "After sign-up", hint: "Counted from the moment the account was created.", kind: "time", delay: 1440, after: "after they sign up", suggest: "MARKETING" },
  { type: "store_no_product", label: "Store with no product", hint: "They made a store and still have no product in it.", kind: "time", delay: 2880, after: "after the store was created, still no product", suggest: "MARKETING" },
  { type: "product_no_order", label: "Products but no order", hint: "They added a product and no buyer has ordered yet.", kind: "time", delay: 7200, after: "after their first product, still no order", suggest: "MARKETING" },
  { type: "store_no_order", label: "Store with no order", hint: "Counted from the store's creation, whatever is in it.", kind: "time", delay: 10080, after: "after the store was created, still no order", suggest: "MARKETING" },
  { type: "first_order", label: "First order received", hint: "Their store just got its first order.", kind: "time", delay: 10, after: "after their first order", suggest: "UTILITY" },
  { type: "no_order_since", label: "No order for a while", hint: "They had orders, then nothing.", kind: "time", delay: 20160, after: "after their last order", suggest: "MARKETING" },
  { type: "inactive", label: "Not seen for a while", hint: "Counted from the last time they were seen.", kind: "time", delay: 20160, after: "after they were last seen", suggest: "MARKETING" },
  { type: "unanswered", label: "WhatsApp message with no reply", hint: "They wrote to us on WhatsApp and nobody (team or AI) answered.", kind: "time", delay: 1440, after: "after their unanswered message", suggest: "UTILITY" },
  { type: "credits_low", label: "Credits run low", hint: "Their balance drops under a number you choose. People already under it when you turn this on are not messaged.", kind: "state", delay: 60, after: "after the balance drops", suggest: "UTILITY" },
  { type: "orders_locked", label: "Orders waiting for credits", hint: "They have orders that stay locked until they add credits.", kind: "state", delay: 30, after: "after an order gets locked", suggest: "UTILITY" },
  { type: "orders_month", label: "Orders this month reach a number", hint: "Their orders this month reach a number you choose.", kind: "state", delay: 30, after: "after they reach it", suggest: "UTILITY" },
  { type: "date", label: "On a date and time", hint: "Once, for everyone in the audience at that moment. For a one-off send with a review step, a campaign is the better tool.", kind: "date", delay: 0, after: "", suggest: "MARKETING" },
];
export const triggerDef = (t: TriggerType) => TRIGGERS.find((x) => x.type === t)!;
/** How long a trigger stays worth sending when limits or quiet hours hold it back. */
export const TRIGGER_TTL_MS = 3 * DAY;

export function cleanTrigger(raw: unknown): Trigger | null {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const def = TRIGGERS.find((x) => x.type === r.type);
  if (!def) return null;
  const t: Trigger = { type: def.type, delay: def.kind === "date" ? 0 : Math.round(num(r.delay, 0, 365 * 1440) ?? def.delay) };
  if (def.type === "credits_low") t.below = Math.round(num(r.below, 1, 1e7) ?? 50);
  if (def.type === "orders_month") t.count = Math.round(num(r.count, 1, 1e6) ?? 80);
  if (def.type === "date") { const at = typeof r.at === "string" && !Number.isNaN(Date.parse(r.at)) ? new Date(r.at).toISOString() : null; if (!at) return null; t.at = at; }
  return t;
}
/** Does the trigger's condition hold for this person right now? */
export function triggerHolds(p: Person, t: Trigger): boolean {
  switch (t.type) {
    case "signup": case "date": return true;
    case "store_no_product": return p.stores > 0 && p.products === 0;
    case "store_no_order": return p.stores > 0 && p.orders === 0;
    case "product_no_order": return p.products > 0 && p.orders === 0;
    case "first_order": case "no_order_since": return p.orders > 0;
    case "inactive": return !!p.lastSeenAt;
    case "unanswered": return !!p.lastInAt && (!p.lastOutAt || Date.parse(p.lastOutAt) < Date.parse(p.lastInAt));
    case "credits_low": return p.balance < (t.below ?? 50);
    case "orders_locked": return p.lockedOrders > 0;
    case "orders_month": return p.ordersMonth >= (t.count ?? 80);
  }
}
/** Time triggers: the timestamp the delay counts from, and a key for that occurrence. Null when there is none (or for state triggers). */
export function triggerBase(p: Person, t: Trigger): { at: number; key: string } | null {
  const of = (iso: string | null, key: string) => (iso ? { at: Date.parse(iso), key: `${key}:${iso.slice(0, 19)}` } : null);
  switch (t.type) {
    case "signup": return of(p.createdAt, "signup");
    case "store_no_product": case "store_no_order": return of(p.firstStoreAt, "store");
    case "product_no_order": return of(p.firstProductAt, "product");
    case "first_order": return of(p.firstOrderAt, "order1");
    case "no_order_since": return of(p.lastOrderAt, "order");
    case "inactive": return of(p.lastSeenAt, "seen");
    case "unanswered": return of(p.lastInAt, "in");
    case "date": return t.at ? of(t.at, "date") : null;
    default: return null;
  }
}
export function delayText(min: number): string {
  if (min <= 0) return "right away";
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? "" : "s"}`;
  if (min % 60 === 0) return `${min / 60} hour${min === 60 ? "" : "s"}`;
  return `${min} minute${min === 1 ? "" : "s"}`;
}
/** The trigger as a sentence. `tz`: the zone a "date" trigger is written in. */
export function triggerText(t: Trigger, tz: string = DEFAULT_TZ): string {
  const d = triggerDef(t.type);
  if (t.type === "date") return t.at ? `On ${new Date(t.at).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })} (${tz} time)` : d.label;
  const extra = t.type === "credits_low" ? ` (under ${t.below ?? 50} credits)` : t.type === "orders_month" ? ` (${t.count ?? 80} orders this month)` : "";
  return `${t.delay <= 0 ? "Right" : delayText(t.delay)} ${d.after}${extra}`;
}

// ── Limits: quiet hours, weekdays, frequency ─────────────────────────────────────────────────────────────────────────────────
export type Limits = { /** Minutes after midnight, the recipient's time. */ quietFrom?: number; quietTo?: number; /** 1 = Monday … 7 = Sunday. */ weekdays?: number[];
  maxPerDay?: number; capDay?: number; capWeek?: number; /** The same person may get it again. */ repeatable?: boolean; /** … but not within this many days. */ repeatDays?: number };
export type LimitDefaults = { quietFrom: number; quietTo: number; capDay: number; capWeek: number };
export type Effective = { quietFrom: number; quietTo: number; weekdays: number[]; maxPerDay: number | null; capDay: number; capWeek: number; repeatable: boolean; repeatDays: number };
export function cleanLimits(raw: unknown): Limits {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: Limits = {
    quietFrom: num(r.quietFrom, 0, 1439), quietTo: num(r.quietTo, 1, 1440),
    weekdays: Array.isArray(r.weekdays) ? [...new Set(r.weekdays.map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort() : undefined,
    maxPerDay: num(r.maxPerDay, 1, 100000), capDay: num(r.capDay, 1, 20), capWeek: num(r.capWeek, 1, 50), repeatable: r.repeatable === true ? true : undefined, repeatDays: num(r.repeatDays, 1, 3650),
  };
  if (out.quietFrom !== undefined && out.quietTo !== undefined && out.quietTo <= out.quietFrom) { delete out.quietFrom; delete out.quietTo; }
  if (out.weekdays && (out.weekdays.length === 0 || out.weekdays.length === 7)) delete out.weekdays;
  for (const k of Object.keys(out) as (keyof Limits)[]) if (out[k] === undefined) delete out[k];
  return out;
}
export const effective = (l: Limits, d: LimitDefaults): Effective => {
  const from = l.quietFrom ?? d.quietFrom, to = l.quietTo ?? d.quietTo;
  return { quietFrom: to > from ? from : d.quietFrom, quietTo: to > from ? to : d.quietTo, weekdays: l.weekdays?.length ? l.weekdays : [1, 2, 3, 4, 5, 6, 7], maxPerDay: l.maxPerDay ?? null,
    capDay: l.capDay ?? d.capDay, capWeek: Math.max(l.capWeek ?? d.capWeek, l.capDay ?? d.capDay), repeatable: !!l.repeatable, repeatDays: l.repeatDays ?? 30 };
};
export const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// Countries that span several hours: the message goes only when it is inside the window at both ends of the country. A store in the
// same country as the number gives the exact zone instead.
const WIDE: Record<string, string[]> = {
  US: ["America/New_York", "America/Los_Angeles"], CA: ["America/Toronto", "America/Vancouver"], MX: ["America/Mexico_City", "America/Tijuana"],
  BR: ["America/Sao_Paulo", "America/Manaus"], RU: ["Europe/Moscow", "Asia/Vladivostok"], AU: ["Australia/Sydney", "Australia/Perth"],
  ID: ["Asia/Jakarta", "Asia/Jayapura"], KZ: ["Asia/Almaty", "Asia/Aqtau"], CD: ["Africa/Kinshasa", "Africa/Lubumbashi"], MN: ["Asia/Ulaanbaatar", "Asia/Hovd"],
  ES: ["Europe/Madrid", "Atlantic/Canary"], PT: ["Europe/Lisbon", "Atlantic/Azores"],
};
const validZone = (tz: string | null | undefined): tz is string => { if (!tz || tz === "UTC") return false; try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };
/** The time zone(s) a number lives in: the store's own zone when the store is in the number's country, else the country's. */
export function zonesFor(phoneCountry: string | null, shopCountry: string | null, shopTz: string | null): string[] {
  const c = phoneCountry ?? shopCountry;
  if (c && shopCountry === c && validZone(shopTz)) return [shopTz];
  if (c && WIDE[c]) return WIDE[c]!;
  const tz = c ? COUNTRIES.find((x) => x.code === c)?.tz : null;
  if (validZone(tz)) return [tz];
  return validZone(shopTz) ? [shopTz] : ["UTC"];
}
const fmts = new Map<string, Intl.DateTimeFormat>();
/** Minutes after midnight and the weekday (1 = Monday) in a zone. */
export function localParts(tz: string, at: number): { min: number; dow: number } {
  let f = fmts.get(tz);
  if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", weekday: "short", hour: "2-digit", minute: "2-digit" }); fmts.set(tz, f); }
  const p = Object.fromEntries(f.formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return { min: Number(p.hour) * 60 + Number(p.minute), dow: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday ?? "Mon") + 1 };
}
export function allowedAt(zones: readonly string[], e: Pick<Effective, "quietFrom" | "quietTo" | "weekdays">, at: number): boolean {
  return zones.every((tz) => { const { min, dow } = localParts(tz, at); return e.weekdays.includes(dow) && min >= e.quietFrom && min < e.quietTo; });
}
/** The first moment from `from` when the window is open in every zone (5-minute steps, 8 days ahead at most). */
export function nextAllowed(zones: readonly string[], e: Pick<Effective, "quietFrom" | "quietTo" | "weekdays">, from: number): number | null {
  if (allowedAt(zones, e, from)) return from;
  const step = 5 * 60_000;
  for (let t = Math.ceil(from / step) * step, end = from + 8 * DAY; t <= end; t += step) if (allowedAt(zones, e, t)) return t;
  return null;
}
export const localTime = (tz: string, at = Date.now()) => new Date(at).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" });

// ── Variables ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const FIELDS = [
  { key: "first_name", label: "First name", sample: "Sara" }, { key: "full_name", label: "Full name", sample: "Sara Ahmed" },
  { key: "store_name", label: "Store name", sample: "Sara Home" }, { key: "store_link", label: "Store address", sample: "sarahome.example.com" },
  { key: "email", label: "Account email", sample: "sara@example.com" }, { key: "country", label: "Country", sample: "Egypt" },
  { key: "orders", label: "Orders, all time", sample: "12" }, { key: "orders_month", label: "Orders this month", sample: "8" },
  { key: "products", label: "Products", sample: "24" }, { key: "credits", label: "Credits", sample: "150" },
  { key: "locked_orders", label: "Orders waiting for credits", sample: "3" }, { key: "text", label: "The same text for everyone", sample: "" },
] as const;
export type FieldKey = (typeof FIELDS)[number]["key"];
export type VarMap = { field: FieldKey; /** field "text": the text itself. */ text?: string; /** Used when the field is empty, per template language. */ fallback?: Record<string, string> };
export const DEFAULT_FALLBACK: Partial<Record<FieldKey, Record<string, string>>> = { first_name: { en: "there", ar: "بك", fr: "à vous" } };

export function cleanVars(raw: unknown, count: number): VarMap[] {
  const a = Array.isArray(raw) ? raw : [];
  return Array.from({ length: Math.min(count, 20) }, (_, i) => {
    const r = (a[i] && typeof a[i] === "object" ? a[i] : {}) as Record<string, unknown>;
    const field = FIELDS.find((f) => f.key === r.field)?.key ?? "text";
    const fb = (r.fallback && typeof r.fallback === "object" ? r.fallback : {}) as Record<string, unknown>;
    const fallback = Object.fromEntries(Object.entries(fb).filter(([k, v]) => /^[a-z]{2}(_[A-Z]{2})?$/.test(k) && typeof v === "string" && v.trim()).map(([k, v]) => [k, cleanValue(String(v))]));
    return { field, ...(field === "text" ? { text: cleanValue(String(r.text ?? "")) } : {}), ...(Object.keys(fallback).length ? { fallback } : {}) };
  });
}
/** WhatsApp refuses a value with a line break, a tab or more than four spaces in a row. */
export const cleanValue = (s: string) => s.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, 200);
const regionName = (code: string, lang: string) => { try { return new Intl.DisplayNames([lang.replace("_", "-")], { type: "region" }).of(code) ?? code; } catch { return code; } };
/** Names and store names are typed at sign-up by whoever signed up, and the phone number is not checked, so someone can sign up
 *  with a stranger's number and a scam sentence as their name. Never a link, an address or a phone number from them; numbers
 *  that never wrote to us also get only a short plain name (letters, at most 2 words), or the template's fallback. */
const NO_LINKS = (s: string) => s.replace(/\b(?:https?:\/\/|www\.)\S*/gi, " ").replace(/\S+@\S+/g, " ").replace(/\S+\.[a-z]{2,}(?:\/\S*)?/gi, " ").replace(/\+?\d[\d\s().-]{5,}\d/g, " ");
export function profileText(raw: string, verified: boolean, words: number, max: number): string {
  const v = cleanValue(NO_LINKS(raw));
  if (verified) return v;
  return v.replace(/[^\p{L}\p{M}' -]/gu, " ").split(/\s+/).filter(Boolean).slice(0, words).join(" ").slice(0, max).trim();
}
export function fieldValue(p: Person, m: VarMap, lang: string): string {
  // A number that wrote to us on WhatsApp is theirs; any other was only typed at sign-up.
  const verified = !!p.lastInAt;
  const fb = () => cleanValue(m.fallback?.[lang] ?? m.fallback?.[lang.slice(0, 2)] ?? "");
  const raw = (() => {
    switch (m.field) {
      case "first_name": return profileText(p.firstName.trim().split(/\s+/)[0] ?? "", verified, 1, 20);
      case "full_name": return profileText(p.name, verified, 2, 30);
      case "store_name": return verified ? profileText(p.shopName ?? "", true, 99, 200) : fb() || profileText(p.shopName ?? "", false, 3, 30);
      case "store_link": return p.shopHost ?? "";
      case "email": return p.email;
      case "country": return p.country ? regionName(p.country, lang) : "";
      case "orders": return String(p.orders);
      case "orders_month": return String(p.ordersMonth);
      case "products": return String(p.products);
      case "credits": return String(p.balance);
      case "locked_orders": return String(p.lockedOrders);
      case "text": return m.text ?? "";
    }
  })();
  const v = cleanValue(raw);
  return v || fb();
}
/** One value per blank, or null when one stays empty (WhatsApp refuses an empty value). */
export function resolveVars(p: Person, maps: readonly VarMap[], lang: string): string[] | null {
  const out = maps.map((m) => fieldValue(p, m, lang));
  return out.every(Boolean) ? out : null;
}

// ── Campaign schedule ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Schedule = { mode: "now" | "at" | "spread"; /** ISO instant ("at", and the start of "spread" when set). */ at?: string; /** "spread": over how many hours. */ hours?: number };
export function cleanSchedule(raw: unknown): Schedule {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const at = typeof r.at === "string" && !Number.isNaN(Date.parse(r.at)) ? new Date(r.at).toISOString() : undefined;
  if (r.mode === "at") return at ? { mode: "at", at } : { mode: "now" };
  if (r.mode === "spread") return { mode: "spread", hours: Math.round(num(r.hours, 1, 168) ?? 6), ...(at ? { at } : {}) };
  return { mode: "now" };
}

// ── Template references ──────────────────────────────────────────────────────────────────────────────────────────────────────
export type TplRef = { id: string; name: string };
export function cleanAlts(raw: unknown): Record<string, TplRef> {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(r).flatMap(([lang, v]) => {
    const x = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
    return /^[a-z]{2}(_[A-Z]{2})?$/.test(lang) && typeof x.id === "string" && /^[a-z0-9]{10,40}$/i.test(x.id) && typeof x.name === "string" ? [[lang, { id: x.id, name: x.name.slice(0, 512) }]] : [];
  }).slice(0, 16));
}
/** The base of a template's name, without its language ending: promo_ar → promo. */
export const baseName = (name: string, lang: string) => { const end = `_${lang.slice(0, 2).toLowerCase()}`; return name.endsWith(end) ? name.slice(0, -end.length) : name; };
