// Run: node --test --experimental-strip-types "src/core/**/*.test.ts"
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ADMIN_TZ, AUDIENCE_REASONS, DEFAULT_TZ, FIELDS, REASON_LABEL, TRIGGERS, TRIGGER_TTL_MS, allowedAt, audienceSize, baseName, cleanAlts, cleanAudience, cleanLimits, cleanSchedule, cleanTrigger,
  cleanValue, cleanVars, delayText, effective, fieldValue, hhmm, localParts, matchAudience, nextAllowed, profileText, resolveVars, sourceGroup, triggerBase, triggerDef, triggerHolds, triggerText,
  zonesFor, type Audience, type Person, type Trigger,
} from "./rules.ts";

const HOUR = 3_600_000, DAY = 86_400_000;
const NOW = Date.parse("2026-03-04T12:00:00Z"); // a Wednesday
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const person = (over: Partial<Person> = {}): Person => ({
  accountId: "a1", email: "sara@example.com", firstName: "Sara", name: "Sara Ahmed", phone: "201000000001", createdAt: ago(10), locale: "ar-EG",
  suspended: false, team: false, duplicate: false, stopped: false, partnerId: null, partnerName: null, source: null, lastSeenAt: ago(1),
  stores: 1, firstStoreAt: ago(9), shopName: "Sara Home", shopHandle: "sarahome", shopHost: "sarahome.example.com", shopCountry: "EG", shopTz: "Africa/Cairo", products: 4, firstProductAt: ago(8), live: true,
  orders: 3, orders30d: 3, firstOrderAt: ago(5), lastOrderAt: ago(2), revenueUsd: 120, lockedOrders: 0, ordersMonth: 3, balance: 40, paidUsd: 10,
  phoneCountry: "EG", country: "EG", zones: ["Africa/Cairo"], lastInAt: ago(3), lastOutAt: ago(2), sent24h: 0, sent7d: 0, ...over,
});
const match = (f: Audience, over: Partial<Person> = {}, tz?: string) => matchAudience(person(over), f, NOW, tz);

test("the default time zone is UTC, and ADMIN_TZ is the same thing", () => {
  assert.equal(DEFAULT_TZ, "UTC");
  assert.equal(ADMIN_TZ, DEFAULT_TZ);
});

// ── Audience ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test("matchAudience: an empty filter takes everyone", () => {
  assert.equal(match({}), true);
  assert.equal(match({}, { phone: null, stopped: true, suspended: true }), true, "stops and missing numbers are not filters (see safeguards.whyNot)");
});
test("matchAudience: country by the number, the store, or either", () => {
  const p = { phoneCountry: "FR", shopCountry: "EG" };
  assert.equal(match({ countries: ["FR"] }, p), true);
  assert.equal(match({ countries: ["EG"] }, p), true);
  assert.equal(match({ countries: ["SA"] }, p), false);
  assert.equal(match({ countries: ["EG"], countryBy: "phone" }, p), false);
  assert.equal(match({ countries: ["FR"], countryBy: "phone" }, p), true);
  assert.equal(match({ countries: ["FR"], countryBy: "store" }, p), false);
  assert.equal(match({ countries: ["EG"], countryBy: "store" }, p), true);
  assert.equal(match({ countries: ["EG"] }, { phoneCountry: null, shopCountry: null }), false);
});
test("matchAudience: language, time zone", () => {
  assert.equal(match({ languages: ["ar"] }), true);
  assert.equal(match({ languages: ["en", "fr"] }), false);
  assert.equal(match({ zones: ["Africa/Cairo"] }), true);
  assert.equal(match({ zones: ["Europe/Paris"] }), false);
  assert.equal(match({ zones: ["Africa/Cairo"] }, { zones: [] }), false);
});
test("matchAudience: sign-up days are read in the given time zone", () => {
  const p = { createdAt: "2026-01-01T23:30:00.000Z" };
  assert.equal(match({ signup: { from: "2026-01-01", to: "2026-01-01" } }, p), true, "UTC by default");
  assert.equal(match({ signup: { from: "2026-01-02" } }, p), false);
  assert.equal(match({ signup: { from: "2026-01-02", to: "2026-01-02" } }, p, "Asia/Tokyo"), true, "already 2 January in Tokyo");
  assert.equal(match({ signup: { to: "2026-01-01" } }, p, "Asia/Tokyo"), false);
  assert.equal(match({ signup: { from: "2026-01-01" } }, p, "America/New_York"), true);
  assert.equal(match({ signupDays: { max: 7 } }), false);
  assert.equal(match({ signupDays: { min: 7, max: 14 } }), true);
});
test("matchAudience: ranges on stores, products, orders, revenue; live", () => {
  assert.equal(match({ stores: { min: 1 } }), true);
  assert.equal(match({ stores: { max: 0 } }), false);
  assert.equal(match({ products: { min: 4, max: 4 } }), true);
  assert.equal(match({ products: { min: 5 } }), false);
  assert.equal(match({ orders: { max: 2 } }), false);
  assert.equal(match({ orders30d: { min: 3 } }), true);
  assert.equal(match({ revenue: { min: 121 } }), false);
  assert.equal(match({ live: true }), true);
  assert.equal(match({ live: false }), false);
});
test("matchAudience: billing is any of the chosen states", () => {
  assert.equal(match({ billing: ["paid"] }), true);
  assert.equal(match({ billing: ["never_paid"] }), false);
  assert.equal(match({ billing: ["never_paid", "has_credits"] }), true);
  assert.equal(match({ billing: ["no_credits"] }, { balance: 0 }), true);
  assert.equal(match({ billing: ["locked"] }), false);
  assert.equal(match({ billing: ["locked"] }, { lockedOrders: 2 }), true);
});
test("matchAudience: last seen, chatted, quiet days", () => {
  assert.equal(match({ seenDays: { max: 7 } }), true);
  assert.equal(match({ seenDays: { min: 14 } }), false);
  assert.equal(match({ seenDays: { max: 7 } }, { lastSeenAt: null }), false, "never seen is not 'seen this week'");
  assert.equal(match({ seenDays: { min: 14 } }, { lastSeenAt: null }), true);
  assert.equal(match({ chatted: "yes" }), true);
  assert.equal(match({ chatted: "no" }), false);
  assert.equal(match({ chatted: "no" }, { lastInAt: null }), true);
  assert.equal(match({ quietDays: 1 }), true, "our last message was 2 days ago");
  assert.equal(match({ quietDays: 3 }), false);
  assert.equal(match({ quietDays: 3 }, { lastOutAt: null }), true);
});
test("matchAudience: partners and sources", () => {
  const withPartner = { partnerId: "11111111-1111-1111-1111-111111111111", source: "fb" };
  assert.equal(match({ partners: ["any"] }), false);
  assert.equal(match({ partners: ["none"] }), true);
  assert.equal(match({ partners: ["any"] }, withPartner), true);
  assert.equal(match({ partners: ["none"] }, withPartner), false);
  assert.equal(match({ partners: [withPartner.partnerId] }, withPartner), true);
  assert.equal(match({ partners: ["22222222-2222-2222-2222-222222222222"] }, withPartner), false);
  assert.equal(match({ sources: ["facebook"] }, { source: "fb" }), true);
  assert.equal(match({ sources: ["facebook"] }, withPartner), false, "a partner's sign-up is the partner's, whatever the referrer");
  assert.equal(match({ sources: ["partner"] }, withPartner), true);
  assert.equal(match({ sources: ["direct"] }), true);
});
test("sourceGroup", () => {
  assert.deepEqual(["fb", "l.facebook.com", "ig", "an", "tiktok", "www.google.com", "bing", "wa.me", "example.org", "", null].map((s) => sourceGroup(s, false)),
    ["facebook", "facebook", "instagram", "audience_network", "tiktok", "google", "search", "messaging", "other", "direct", "direct"]);
});
test("cleanAudience keeps what is valid, bounds it, and drops the rest", () => {
  assert.deepEqual(cleanAudience(null), {});
  assert.deepEqual(cleanAudience({ countries: ["EG", "eg", "EGY", "EG"], countryBy: "phone", languages: ["ar", "AR", "arabic"], zones: ["Africa/Cairo", "nope"], signup: { from: "2026-01-01", to: "01/02/2026" },
    signupDays: { min: -5, max: 99999 }, stores: { min: "2" }, live: "yes", billing: ["paid", "rich"], chatted: "maybe", quietDays: 0, partners: ["any", "x"], sources: ["facebook", "Not OK"], team: "true", junk: 1 }),
    { countries: ["EG"], countryBy: "phone", languages: ["ar"], zones: ["Africa/Cairo"], signup: { from: "2026-01-01" }, signupDays: { min: 0, max: 5000 }, stores: { min: 2 }, billing: ["paid"], quietDays: 1, partners: ["any"], sources: ["facebook"] });
  assert.deepEqual(cleanAudience({ team: true }), { team: true });
  assert.equal(audienceSize({ countries: ["EG"], countryBy: "phone", live: true }), 2);
});
test("every audience reason has a label", () => {
  for (const r of AUDIENCE_REASONS) assert.ok(REASON_LABEL[r], r);
  assert.deepEqual(AUDIENCE_REASONS, ["stopped", "contacted_recently", "no_phone", "duplicate", "team", "suspended", "us_marketing", "already_got"]);
});

// ── Triggers ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test("cleanTrigger: a known type, a bounded delay, its own number", () => {
  assert.equal(cleanTrigger(null), null);
  assert.equal(cleanTrigger({ type: "nope" }), null);
  assert.deepEqual(cleanTrigger({ type: "signup" }), { type: "signup", delay: 1440 });
  assert.deepEqual(cleanTrigger({ type: "signup", delay: 90.4 }), { type: "signup", delay: 90 });
  assert.deepEqual(cleanTrigger({ type: "signup", delay: -5 }), { type: "signup", delay: 0 });
  assert.deepEqual(cleanTrigger({ type: "signup", delay: 1e9 }), { type: "signup", delay: 365 * 1440 });
  assert.deepEqual(cleanTrigger({ type: "credits_low", delay: 60 }), { type: "credits_low", delay: 60, below: 50 });
  assert.deepEqual(cleanTrigger({ type: "orders_month", delay: 30, count: 90 }), { type: "orders_month", delay: 30, count: 90 });
  assert.equal(cleanTrigger({ type: "date" }), null, "a date trigger needs its date");
  assert.deepEqual(cleanTrigger({ type: "date", delay: 500, at: "2026-03-10T09:00:00+01:00" }), { type: "date", delay: 0, at: "2026-03-10T08:00:00.000Z" });
});
test("triggerHolds: the condition, for the person as they are now", () => {
  const holds = (t: Trigger, over: Partial<Person> = {}) => triggerHolds(person(over), t);
  assert.equal(holds({ type: "signup", delay: 0 }), true);
  assert.equal(holds({ type: "store_no_product", delay: 0 }), false);
  assert.equal(holds({ type: "store_no_product", delay: 0 }, { products: 0 }), true);
  assert.equal(holds({ type: "store_no_product", delay: 0 }, { products: 0, stores: 0 }), false);
  assert.equal(holds({ type: "store_no_order", delay: 0 }, { orders: 0 }), true);
  assert.equal(holds({ type: "product_no_order", delay: 0 }, { orders: 0 }), true);
  assert.equal(holds({ type: "product_no_order", delay: 0 }), false);
  assert.equal(holds({ type: "first_order", delay: 0 }), true);
  assert.equal(holds({ type: "no_order_since", delay: 0 }, { orders: 0 }), false);
  assert.equal(holds({ type: "inactive", delay: 0 }, { lastSeenAt: null }), false);
  // Unanswered: their message is newer than ours.
  assert.equal(holds({ type: "unanswered", delay: 0 }), false);
  assert.equal(holds({ type: "unanswered", delay: 0 }, { lastInAt: ago(1), lastOutAt: ago(2) }), true);
  assert.equal(holds({ type: "unanswered", delay: 0 }, { lastInAt: ago(1), lastOutAt: null }), true);
  assert.equal(holds({ type: "unanswered", delay: 0 }, { lastInAt: null }), false);
  assert.equal(holds({ type: "credits_low", delay: 0, below: 50 }), true);
  assert.equal(holds({ type: "credits_low", delay: 0, below: 40 }), false);
  assert.equal(holds({ type: "orders_locked", delay: 0 }, { lockedOrders: 1 }), true);
  assert.equal(holds({ type: "orders_month", delay: 0, count: 3 }), true);
  assert.equal(holds({ type: "orders_month", delay: 0 }), false, "80 by default");
});
test("triggerBase: the moment the delay counts from, with a key for that occurrence", () => {
  const p = person();
  assert.deepEqual(triggerBase(p, { type: "signup", delay: 0 }), { at: Date.parse(p.createdAt), key: `signup:${p.createdAt.slice(0, 19)}` });
  assert.equal(triggerBase(p, { type: "store_no_order", delay: 0 })?.key, `store:${p.firstStoreAt!.slice(0, 19)}`);
  assert.equal(triggerBase(p, { type: "product_no_order", delay: 0 })?.at, Date.parse(p.firstProductAt!));
  assert.equal(triggerBase(p, { type: "first_order", delay: 0 })?.key.startsWith("order1:"), true);
  assert.equal(triggerBase(p, { type: "no_order_since", delay: 0 })?.at, Date.parse(p.lastOrderAt!));
  assert.equal(triggerBase(p, { type: "inactive", delay: 0 })?.at, Date.parse(p.lastSeenAt!));
  assert.equal(triggerBase(p, { type: "unanswered", delay: 0 })?.at, Date.parse(p.lastInAt!));
  assert.equal(triggerBase(person({ firstStoreAt: null }), { type: "store_no_order", delay: 0 }), null);
  assert.equal(triggerBase(p, { type: "credits_low", delay: 0 }), null, "a state has no timestamp");
  assert.equal(triggerBase(p, { type: "date", delay: 0, at: "2026-03-10T08:00:00.000Z" })?.at, Date.parse("2026-03-10T08:00:00Z"));
  // A new order is a new occurrence.
  assert.notEqual(triggerBase(p, { type: "no_order_since", delay: 0 })?.key, triggerBase(person({ lastOrderAt: ago(1) }), { type: "no_order_since", delay: 0 })?.key);
});
test("trigger wording, in the given time zone, with no brand in it", () => {
  assert.deepEqual([0, 1, 45, 60, 120, 1440, 4320, 90].map(delayText), ["right away", "1 minute", "45 minutes", "1 hour", "2 hours", "1 day", "3 days", "90 minutes"]);
  assert.equal(triggerText({ type: "signup", delay: 1440 }), "1 day after they sign up");
  assert.equal(triggerText({ type: "first_order", delay: 0 }), "Right after their first order");
  assert.equal(triggerText({ type: "credits_low", delay: 60, below: 20 }), "1 hour after the balance drops (under 20 credits)");
  assert.equal(triggerText({ type: "orders_month", delay: 30 }), "30 minutes after they reach it (80 orders this month)");
  assert.equal(triggerText({ type: "date", delay: 0, at: "2026-03-04T12:00:00.000Z" }), "On 4 Mar 2026, 12:00 (UTC time)");
  assert.equal(triggerText({ type: "date", delay: 0, at: "2026-03-04T12:00:00.000Z" }, "Asia/Tokyo"), "On 4 Mar 2026, 21:00 (Asia/Tokyo time)");
  assert.equal(TRIGGER_TTL_MS, 3 * DAY);
  assert.equal(triggerDef("signup").kind, "time");
  for (const t of TRIGGERS) assert.doesNotMatch(`${t.label} ${t.hint} ${t.after}`, /seller|merchant|free 100/i, t.type);
  assert.equal(FIELDS.find((f) => f.key === "store_link")?.sample, "sarahome.example.com");
});

// ── Limits ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const D = { quietFrom: 540, quietTo: 1200, capDay: 1, capWeek: 2 };
test("cleanLimits and effective", () => {
  assert.deepEqual(cleanLimits(null), {});
  assert.deepEqual(cleanLimits({ quietFrom: 600, quietTo: 1080, weekdays: [5, 1, 1, 9, "3"], maxPerDay: 0, capDay: 99, capWeek: 3, repeatable: true, repeatDays: 7 }),
    { quietFrom: 600, quietTo: 1080, weekdays: [1, 3, 5], maxPerDay: 1, capDay: 20, capWeek: 3, repeatable: true, repeatDays: 7 });
  assert.deepEqual(cleanLimits({ quietFrom: 1000, quietTo: 600 }), {}, "a window that ends before it starts is dropped");
  assert.deepEqual(cleanLimits({ weekdays: [1, 2, 3, 4, 5, 6, 7] }), {}, "every day = no restriction");
  assert.deepEqual(cleanLimits({ weekdays: [] }), {});
  assert.deepEqual(effective({}, D), { quietFrom: 540, quietTo: 1200, weekdays: [1, 2, 3, 4, 5, 6, 7], maxPerDay: null, capDay: 1, capWeek: 2, repeatable: false, repeatDays: 30 });
  assert.equal(effective({ capDay: 4 }, D).capWeek, 4, "the week cap is never under the day cap");
  assert.equal(effective({ capDay: 2, capWeek: 5 }, D).capWeek, 5);
  assert.deepEqual([hhmm(0), hhmm(540), hhmm(1439)], ["00:00", "09:00", "23:59"]);
});
test("zonesFor: the store's own zone in the number's country, both ends of a wide country, else the country's main zone", () => {
  assert.deepEqual(zonesFor("EG", "EG", "Africa/Cairo"), ["Africa/Cairo"]);
  assert.deepEqual(zonesFor("US", null, null), ["America/New_York", "America/Los_Angeles"]);
  assert.deepEqual(zonesFor("US", "US", "America/Chicago"), ["America/Chicago"]);
  assert.deepEqual(zonesFor("FR", "MA", "Africa/Casablanca"), ["Europe/Paris"], "the number's country wins over a store elsewhere");
  assert.deepEqual(zonesFor(null, "MA", "Africa/Casablanca"), ["Africa/Casablanca"]);
  assert.deepEqual(zonesFor(null, null, null), ["UTC"]);
  assert.deepEqual(zonesFor("EG", "EG", "Not/AZone"), ["Africa/Cairo"]);
});
test("localParts: minutes after midnight and the weekday (1 = Monday) in a zone", () => {
  assert.deepEqual(localParts("UTC", NOW), { min: 720, dow: 3 });
  assert.deepEqual(localParts("Asia/Tokyo", Date.parse("2026-03-04T23:30:00Z")), { min: 510, dow: 4 }, "already Thursday in Tokyo");
  assert.deepEqual(localParts("UTC", Date.parse("2026-03-08T00:00:00Z")), { min: 0, dow: 7 });
  assert.deepEqual(localParts("America/Los_Angeles", Date.parse("2026-03-02T03:00:00Z")), { min: 19 * 60, dow: 7 }, "still Sunday evening in Los Angeles");
});
test("allowedAt / nextAllowed: hours and weekdays in every zone, across midnight", () => {
  const e = effective({}, D);
  assert.equal(allowedAt(["UTC"], e, NOW), true);
  assert.equal(allowedAt(["UTC"], e, Date.parse("2026-03-04T08:59:59Z")), false);
  assert.equal(allowedAt(["UTC"], e, Date.parse("2026-03-04T19:59:59Z")), true);
  assert.equal(allowedAt(["UTC"], e, Date.parse("2026-03-04T20:00:00Z")), false);
  assert.equal(allowedAt(["UTC", "Asia/Tokyo"], e, NOW), false, "21:00 in Tokyo");
  assert.equal(allowedAt(["UTC", "Asia/Tokyo"], e, Date.parse("2026-03-04T09:30:00Z")), true, "09:30 UTC, 18:30 in Tokyo");
  assert.equal(nextAllowed(["UTC"], e, NOW), NOW, "open now = now");
  assert.equal(nextAllowed(["UTC"], e, Date.parse("2026-03-04T22:17:00Z")), Date.parse("2026-03-05T09:00:00Z"), "the next morning, across midnight");
  assert.equal(nextAllowed(["UTC"], e, Date.parse("2026-03-04T03:02:30Z")), Date.parse("2026-03-04T09:00:00Z"));
  assert.equal(nextAllowed(["Asia/Tokyo"], e, Date.parse("2026-03-04T12:00:00Z")), Date.parse("2026-03-05T00:00:00Z"), "09:00 in Tokyo is midnight UTC");
  // Evening hours only (18:00–23:00) in New York are the small hours of the next UTC day.
  const evening = { ...e, quietFrom: 1080, quietTo: 1380 };
  assert.equal(allowedAt(["America/New_York"], evening, Date.parse("2026-03-05T02:00:00Z")), true, "21:00 on Wednesday in New York");
  assert.equal(nextAllowed(["America/New_York"], evening, Date.parse("2026-03-05T05:00:00Z")), Date.parse("2026-03-05T23:00:00Z"));
  // Weekdays: Friday 21:00 with Monday-to-Friday → Monday 09:00.
  const week = { ...e, weekdays: [1, 2, 3, 4, 5] };
  assert.equal(nextAllowed(["UTC"], week, Date.parse("2026-03-06T21:00:00Z")), Date.parse("2026-03-09T09:00:00Z"));
  // The weekday is the recipient's: Sunday 23:30 UTC is Monday 08:30 in Tokyo, open at 09:00 there.
  assert.equal(nextAllowed(["Asia/Tokyo"], week, Date.parse("2026-03-08T23:30:00Z")), Date.parse("2026-03-09T00:00:00Z"));
  assert.equal(nextAllowed(["UTC"], { ...e, weekdays: [] }, NOW), null, "never open in the next 8 days");
  // Two zones that are never open together.
  assert.equal(nextAllowed(["Asia/Tokyo", "America/Los_Angeles"], { ...e, quietFrom: 600, quietTo: 720 }, NOW), null);
});

// ── Variables ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
test("resolveVars: one value per blank, or null when one stays empty", () => {
  const p = person();
  assert.deepEqual(resolveVars(p, [{ field: "first_name" }, { field: "store_name" }, { field: "orders" }, { field: "country" }, { field: "text", text: "Friday" }], "en"), ["Sara", "Sara Home", "3", "Egypt", "Friday"]);
  assert.deepEqual(resolveVars(p, [{ field: "country" }], "ar"), ["مصر"]);
  assert.deepEqual(resolveVars(p, [{ field: "store_link" }, { field: "email" }, { field: "credits" }, { field: "products" }, { field: "orders_month" }, { field: "locked_orders" }, { field: "full_name" }], "en"),
    ["sarahome.example.com", "sara@example.com", "40", "4", "3", "0", "Sara Ahmed"]);
  assert.equal(resolveVars(person({ firstName: "" }), [{ field: "first_name" }], "en"), null);
  assert.deepEqual(resolveVars(person({ firstName: "" }), [{ field: "first_name", fallback: { en: "there", ar: "بك" } }], "en"), ["there"]);
  assert.deepEqual(resolveVars(person({ firstName: "" }), [{ field: "first_name", fallback: { en: "there", ar: "بك" } }], "ar"), ["بك"]);
  assert.deepEqual(resolveVars(person({ firstName: "" }), [{ field: "first_name", fallback: { en: "there" } }], "en_GB"), ["there"], "en_GB falls back to en");
  assert.equal(resolveVars(person({ shopHost: null }), [{ field: "first_name" }, { field: "store_link" }], "en"), null, "one empty blank refuses the whole message");
  assert.equal(resolveVars(p, [{ field: "text", text: "" }], "en"), null);
  assert.deepEqual(resolveVars(p, [], "en"), []);
});
test("names typed at sign-up: never a link or a number, and only a short plain name from a number that never wrote", () => {
  const scam = person({ firstName: "Visit www.scam.example now", name: "Win a prize at http://scam.example/x +1 555 010 0000", shopName: "Free iPhone → scam.example", lastInAt: null });
  assert.equal(fieldValue(scam, { field: "first_name" }, "en"), "Visit");
  assert.equal(fieldValue(scam, { field: "full_name" }, "en"), "Win a");
  assert.equal(fieldValue(scam, { field: "store_name", fallback: { en: "your store" } }, "en"), "your store", "an unverified store name gives way to the fallback");
  assert.equal(fieldValue(scam, { field: "store_name" }, "en"), "Free iPhone");
  // A number that wrote to us is theirs: the name is kept (still without links).
  const real = person({ name: "Sara Ahmed (Home & Co) www.example.com", shopName: "Sara Home & Co. 2" });
  assert.equal(fieldValue(real, { field: "full_name" }, "en"), "Sara Ahmed (Home & Co)");
  assert.equal(fieldValue(real, { field: "store_name" }, "en"), "Sara Home & Co. 2");
  assert.deepEqual([profileText("Sara-Lee O'Neil 3rd", false, 2, 30), profileText("win@prize.example", false, 2, 30), profileText("سارة أحمد علي", false, 2, 30)], ["Sara-Lee O'Neil", "", "سارة أحمد"]);
});
test("cleanValue and cleanVars: what WhatsApp accepts as a value", () => {
  assert.equal(cleanValue("  two\nlines\tand     spaces  "), "two lines and spaces");
  assert.equal(cleanValue("x".repeat(300)).length, 200);
  assert.deepEqual(cleanVars([{ field: "first_name", fallback: { en: " there ", EN: "x", xx_YY: "ok", fr: "" } }, { field: "nope", text: " a\nb " }, null], 3),
    [{ field: "first_name", fallback: { en: "there", xx_YY: "ok" } }, { field: "text", text: "a b" }, { field: "text", text: "" }]);
  assert.equal(cleanVars([], 50).length, 20);
});

// ── Schedule and template references ────────────────────────────────────────────────────────────────────────────────────────
test("cleanSchedule, cleanAlts, baseName", () => {
  assert.deepEqual(cleanSchedule(null), { mode: "now" });
  assert.deepEqual(cleanSchedule({ mode: "at" }), { mode: "now" }, "no date = now");
  assert.deepEqual(cleanSchedule({ mode: "at", at: "2026-03-10T09:00:00+01:00" }), { mode: "at", at: "2026-03-10T08:00:00.000Z" });
  assert.deepEqual(cleanSchedule({ mode: "spread" }), { mode: "spread", hours: 6 });
  assert.deepEqual(cleanSchedule({ mode: "spread", hours: 1000 }), { mode: "spread", hours: 168 });
  assert.deepEqual(cleanAlts({ ar: { id: "abcdefghij1234", name: "promo_ar" }, "fr!": { id: "abcdefghij1234", name: "x" }, fr: { id: "short", name: "x" }, es: "nope" }), { ar: { id: "abcdefghij1234", name: "promo_ar" } });
  assert.equal(baseName("promo_ar", "ar"), "promo");
  assert.equal(baseName("promo_ar", "ar_EG"), "promo");
  assert.equal(baseName("promo", "ar"), "promo");
  assert.equal(HOUR, 3_600_000);
});
