// Run: node --test --experimental-strip-types "src/core/**/*.test.ts"
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNT_FAILURES_TO_PAUSE, DEFAULT_SEND_SETTINGS, SEND_UNIQUE_INDEXES, STOP_REFUSAL, SafeguardError, WELCOME_CAPS, WELCOME_DAILY_CAP, WELCOME_PER_IP, WINDOW_MS,
  afterFailureDecision, alreadyGot, assertMayConfirm, assertMaySend, automationBudget, automationOnDecision, blockingProblem, canSendAnything, canSendFreeForm, canSendTemplate,
  classifyError, confirmDecision, effectiveLimits, healthPause, isRehearsalRun, isStopText, lastMessageStop, limitDefaults, liveRun, mayWelcome, mustPassTemplateRules,
  overFrequencyCap, qualityRank, sendDecision, sendKey, sendingHours, stopRefusal, throttleFree, uniqueSends, whyNot, windowOpen, type SendCheck,
} from "./safeguards.ts";
import { effective, type Effective, type Person } from "./rules.ts";
import { emptyDraft, isStopButton, stopLabel, type TplDraft } from "./templateRules.ts";

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const NOW = Date.parse("2026-03-04T12:00:00Z"); // a Wednesday, 12:00 UTC
const person = (over: Partial<Person> = {}): Person => ({
  accountId: "a1", email: "sara@example.com", firstName: "Sara", name: "Sara Ahmed", phone: "201000000001", createdAt: "2026-01-01T10:00:00.000Z", locale: "en",
  suspended: false, team: false, duplicate: false, stopped: false, partnerId: null, partnerName: null, source: null, lastSeenAt: null,
  stores: 0, firstStoreAt: null, shopName: null, shopHandle: null, shopHost: null, shopCountry: null, shopTz: null, products: 0, firstProductAt: null, live: false,
  orders: 0, orders30d: 0, firstOrderAt: null, lastOrderAt: null, revenueUsd: 0, lockedOrders: 0, ordersMonth: 0, balance: 0, paidUsd: 0,
  phoneCountry: "EG", country: "EG", zones: ["UTC"], lastInAt: null, lastOutAt: null, sent24h: 0, sent7d: 0, ...over,
});
const LIMITS: Effective = effective({}, limitDefaults());

// ── 1. The 24-hour window ───────────────────────────────────────────────────────────────────────────────────────────────────
test("window: 24 hours, closed 2 minutes early", () => {
  assert.equal(WINDOW_MS, 24 * HOUR);
  assert.equal(windowOpen(NOW - (23 * HOUR + 57 * MIN), NOW), true);
  assert.equal(windowOpen(NOW - (23 * HOUR + 57 * MIN + 59_999), NOW), true);
  assert.equal(windowOpen(NOW - (23 * HOUR + 58 * MIN), NOW), false, "the margin starts at 23 h 58");
  assert.equal(windowOpen(NOW - (23 * HOUR + 59 * MIN), NOW), false);
  assert.equal(windowOpen(NOW - 25 * HOUR, NOW), false);
  assert.equal(windowOpen(NOW, NOW), true);
});
test("free text: inside the window only, never to a stopped number, never before they wrote", () => {
  assert.deepEqual(canSendFreeForm({ stopped: false, lastInboundAt: NOW - HOUR }, NOW), { ok: true });
  assert.deepEqual(canSendFreeForm({ stopped: false, lastInboundAt: new Date(NOW - (23 * HOUR + 57 * MIN)) }, NOW), { ok: true });
  const late = canSendFreeForm({ stopped: false, lastInboundAt: new Date(NOW - (23 * HOUR + 59 * MIN)).toISOString() }, NOW);
  assert.equal(late.ok, false);
  assert.equal(!late.ok && late.reason, "window_closed");
  assert.match(!late.ok ? late.message : "", /only allows an approved template/);
  const never = canSendFreeForm({ stopped: false, lastInboundAt: null }, NOW);
  assert.equal(!never.ok && never.reason, "never_wrote");
  assert.equal((() => { const d = canSendFreeForm({ stopped: false, lastInboundAt: "not a date" }, NOW); return !d.ok && d.reason; })(), "never_wrote");
  // Stop wins over an open window.
  const stopped = canSendFreeForm({ stopped: true, lastInboundAt: NOW - MIN }, NOW);
  assert.equal(!stopped.ok && stopped.reason, "stopped");
});

// ── 2. Stop = silence ───────────────────────────────────────────────────────────────────────────────────────────────────────
test("stop words in English, Arabic and French", () => {
  for (const t of ["stop", "STOP", " Stop. ", "stop!", "Stop messages", "unsubscribe", "إيقاف", "ايقاف", "إيقاف الرسائل", "ايقاف الرسائل", "arrêter", "Arreter", "Stop les messages"])
    assert.equal(isStopText(t), true, t);
  for (const t of ["", null, undefined, "please stop sending the invoice twice", "don't stop", "stopping", "stop it now", "ok", "توقف عن العمل", "arrête de rire"])
    assert.equal(isStopText(t), false, String(t));
});
test("the stop button counts by its id, whatever its text", () => {
  assert.equal(isStopText("Whatever", "stop"), true);
  assert.equal(isStopText("Whatever", "other"), false);
  assert.equal(isStopText(null, "stop"), true);
});
test("the stop label of every language is understood by both detections", () => {
  for (const lang of ["en", "en_US", "ar", "fr", "es", "de", "pt_BR"]) {
    const label = stopLabel(lang);
    assert.equal(isStopText(label), true, `${lang}: ${label}`);
    assert.equal(isStopButton({ label }), true, `${lang}: ${label}`);
  }
});
test("a stopped number gets nothing: no text, no reaction, no template", () => {
  assert.deepEqual(canSendAnything({ stopped: false }), { ok: true });
  const d = canSendAnything({ stopped: true });
  assert.equal(!d.ok && d.reason, "stopped");
  assert.equal(canSendTemplate({ stopped: true }).ok, false);
  for (const kind of ["free", "reaction", "template"] as const)
    assert.throws(() => assertMaySend({ kind, stopped: true, lastInboundAt: NOW - MIN }, NOW), (e: unknown) => e instanceof SafeguardError && e.code === "stopped");
});
test("assertMaySend: the window for free text and reactions, not for templates", () => {
  assert.doesNotThrow(() => assertMaySend({ kind: "free", stopped: false, lastInboundAt: NOW - HOUR }, NOW));
  assert.throws(() => assertMaySend({ kind: "free", stopped: false, lastInboundAt: NOW - 25 * HOUR }, NOW), (e: unknown) => e instanceof SafeguardError && e.code === "window_closed" && e.name === "SafeguardError");
  assert.throws(() => assertMaySend({ kind: "reaction", stopped: false, lastInboundAt: NOW - 25 * HOUR }, NOW), (e: unknown) => e instanceof SafeguardError && e.code === "window_closed");
  assert.throws(() => assertMaySend({ kind: "free", stopped: false }, NOW), (e: unknown) => e instanceof SafeguardError && e.code === "never_wrote");
  assert.doesNotThrow(() => assertMaySend({ kind: "template", stopped: false, lastInboundAt: null }, NOW));
  assert.doesNotThrow(() => assertMaySend({ kind: "template", stopped: false, lastInboundAt: NOW - 30 * DAY }, NOW));
});
test("the refusal names the brand", () => {
  assert.match(STOP_REFUSAL, /\{brand\}/);
  assert.equal(stopRefusal("Acme"), "This number asked to stop messages. Acme never writes to it again.");
});
test("their last message, read live: stop, ok, or unknown when the provider is silent", () => {
  assert.equal(lastMessageStop(null), "unknown");
  assert.equal(lastMessageStop([]), "ok");
  assert.equal(lastMessageStop([{ fromUs: false, text: "hello" }, { fromUs: true, text: "Hi!" }]), "ok");
  assert.equal(lastMessageStop([{ fromUs: false, text: "hello" }, { fromUs: false, text: "إيقاف الرسائل" }, { fromUs: true, text: "Hi!" }]), "stop");
  // Only THEIR last message counts: an older stop followed by a new message of theirs is not a stop tap waiting.
  assert.equal(lastMessageStop([{ fromUs: false, text: "stop" }, { fromUs: false, text: "sorry, I meant: when does it ship?" }]), "ok");
  assert.equal(lastMessageStop([{ fromUs: true, text: "Offer" }, { fromUs: false, text: "x", buttonId: "stop" }]), "stop");
});

// ── 3. The welcome ──────────────────────────────────────────────────────────────────────────────────────────────────────────
test("welcome: once per number, 200 a day, 5 a day per network, never to a stopped number", () => {
  assert.equal(WELCOME_DAILY_CAP, 200);
  assert.equal(WELCOME_PER_IP, 5);
  assert.deepEqual(WELCOME_CAPS, { daily: 200, perNetwork: 5 });
  const fresh = { stopped: false, alreadyWelcomed: false, sentToday: 0, sentFromIpToday: 0 };
  assert.deepEqual(mayWelcome(fresh), { ok: true });
  const why = (w: Partial<typeof fresh>, caps = WELCOME_CAPS) => { const d = mayWelcome({ ...fresh, ...w }, caps); return d.ok ? null : d.reason; };
  assert.equal(why({ alreadyWelcomed: true }), "already_welcomed");
  assert.equal(why({ sentToday: 199 }), null);
  assert.equal(why({ sentToday: 200 }), "daily_cap");
  assert.equal(why({ sentFromIpToday: 4 }), null, "the 5th from one network still goes");
  assert.equal(why({ sentFromIpToday: 5 }), "network_cap", "the 6th does not");
  assert.equal(why({ stopped: true }), "stopped");
  // Order: stop, network, once, daily.
  assert.equal(why({ stopped: true, alreadyWelcomed: true, sentToday: 999, sentFromIpToday: 99 }), "stopped");
  assert.equal(why({ alreadyWelcomed: true, sentToday: 999, sentFromIpToday: 99 }), "network_cap");
  assert.equal(why({ alreadyWelcomed: true, sentToday: 999 }), "already_welcomed");
  assert.equal(why({ sentToday: 3 }, { daily: 3, perNetwork: 1 }), "daily_cap");
});

// ── 4. Limits ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
test("defaults: 09:00 to 20:00, 1 a day and 2 a week per person, 250 people a day", () => {
  assert.deepEqual({ ...DEFAULT_SEND_SETTINGS }, { throttleMs: 3000, dailyCap: 250, capDay: 1, capWeek: 2, quietFrom: 540, quietTo: 1200, failStopPct: 20, failWindow: 50 });
  assert.deepEqual(LIMITS, { quietFrom: 540, quietTo: 1200, weekdays: [1, 2, 3, 4, 5, 6, 7], maxPerDay: null, capDay: 1, capWeek: 2, repeatable: false, repeatDays: 30 });
  // A campaign's own limits win; a week cap is never under the day cap; junk is dropped.
  assert.deepEqual(effectiveLimits({ capDay: 3, quietFrom: 600, quietTo: 1080, weekdays: [1, 2, 3, 4, 5], maxPerDay: 40, junk: 1 }),
    { quietFrom: 600, quietTo: 1080, weekdays: [1, 2, 3, 4, 5], maxPerDay: 40, capDay: 3, capWeek: 3, repeatable: false, repeatDays: 30 });
  assert.equal(effectiveLimits({ quietFrom: 900, quietTo: 600 }).quietFrom, 540, "an upside-down window falls back to the account's");
});
test("frequency cap per person: per day and per week", () => {
  assert.equal(overFrequencyCap({ d1: 0, d7: 0 }, LIMITS), false);
  assert.equal(overFrequencyCap({ d1: 1, d7: 1 }, LIMITS), true);
  assert.equal(overFrequencyCap({ d1: 0, d7: 2 }, LIMITS), true);
  assert.equal(overFrequencyCap({ d1: 0, d7: 1 }, LIMITS), false);
  assert.equal(overFrequencyCap({ d1: 2, d7: 4 }, { capDay: 3, capWeek: 5 }), false);
});
test("once per person, unless repeatable and long enough ago", () => {
  assert.equal(alreadyGot(null, LIMITS, NOW), false);
  assert.equal(alreadyGot(NOW - 300 * DAY, LIMITS, NOW), true, "not repeatable: ever is enough");
  const rep = { repeatable: true, repeatDays: 30 };
  assert.equal(alreadyGot(NOW - 29 * DAY, rep, NOW), true);
  assert.equal(alreadyGot(NOW - 31 * DAY, rep, NOW), false);
});
test("sending hours in the recipient's own time, across midnight UTC and over weekdays", () => {
  // 12:00 UTC on Wednesday = 21:00 in Tokyo (closed), 07:00 in New York (closed), 13:00 in Paris (open).
  assert.deepEqual(sendingHours(["Europe/Paris"], LIMITS, NOW), { open: true });
  const tokyo = sendingHours(["Asia/Tokyo"], LIMITS, NOW);
  assert.equal(tokyo.open, false);
  assert.equal(!tokyo.open && tokyo.nextAt, Date.parse("2026-03-05T00:00:00Z"), "09:00 the next morning in Tokyo, which is midnight UTC");
  const ny = sendingHours(["America/New_York"], LIMITS, NOW);
  assert.equal(!ny.open && ny.nextAt, Date.parse("2026-03-04T14:00:00Z"), "09:00 in New York (EST)");
  // The last minute of the day's window, and the first one after it.
  assert.equal(sendingHours(["UTC"], LIMITS, Date.parse("2026-03-04T19:59:00Z")).open, true);
  assert.equal(sendingHours(["UTC"], LIMITS, Date.parse("2026-03-04T20:00:00Z")).open, false);
  assert.equal(sendingHours(["UTC"], LIMITS, Date.parse("2026-03-04T08:59:00Z")).open, false);
  assert.equal(sendingHours(["UTC"], LIMITS, Date.parse("2026-03-04T09:00:00Z")).open, true);
  // Late evening UTC is already tomorrow morning in Tokyo: 23:30 UTC Wednesday = 08:30 Thursday there (closed), 00:00 UTC = 09:00 (open).
  assert.equal(sendingHours(["Asia/Tokyo"], LIMITS, Date.parse("2026-03-04T23:30:00Z")).open, false);
  assert.equal(sendingHours(["Asia/Tokyo"], LIMITS, Date.parse("2026-03-05T00:00:00Z")).open, true);
  // A wide country: open only when it is open at both ends.
  assert.equal(sendingHours(["America/New_York", "America/Los_Angeles"], LIMITS, Date.parse("2026-03-04T15:00:00Z")).open, false, "10:00 in New York, 07:00 in Los Angeles");
  assert.equal(sendingHours(["America/New_York", "America/Los_Angeles"], LIMITS, Date.parse("2026-03-04T18:00:00Z")).open, true);
  // Weekdays only: Saturday noon waits for Monday 09:00.
  const week = { ...LIMITS, weekdays: [1, 2, 3, 4, 5] };
  const sat = sendingHours(["UTC"], week, Date.parse("2026-03-07T12:00:00Z"));
  assert.equal(!sat.open && sat.nextAt, Date.parse("2026-03-09T09:00:00Z"));
  // A window that never opens: null.
  assert.deepEqual(sendingHours(["UTC"], { ...LIMITS, weekdays: [] }, NOW), { open: false, nextAt: null });
});
test("throttle and the automation's budget", () => {
  assert.equal(throttleFree(null, 3000, NOW), true);
  assert.equal(throttleFree(NOW - 2999, 3000, NOW), false);
  assert.equal(throttleFree(NOW - 3000, 3000, NOW), true);
  assert.equal(automationBudget(null, 0), 200);
  assert.equal(automationBudget(50, 20), 30);
  assert.equal(automationBudget(1000, 0), 200);
  assert.equal(automationBudget(50, 80), 0);
});

// ── 9. Who is left out ──────────────────────────────────────────────────────────────────────────────────────────────────────
test("whyNot: every reason, in the order the review explains them", () => {
  const ctx = { category: "MARKETING" as const, limits: LIMITS };
  assert.equal(whyNot(person(), ctx, NOW), null);
  assert.equal(whyNot(person({ phone: null }), ctx, NOW), "no_phone");
  assert.equal(whyNot(person({ duplicate: true }), ctx, NOW), "duplicate");
  assert.equal(whyNot(person({ team: true }), ctx, NOW), "team");
  assert.equal(whyNot(person({ team: true }), { ...ctx, includeTeam: true }, NOW), null);
  assert.equal(whyNot(person({ suspended: true }), ctx, NOW), "suspended");
  assert.equal(whyNot(person({ stopped: true }), ctx, NOW), "stopped");
  assert.equal(whyNot(person({ phoneCountry: "US" }), ctx, NOW), "us_marketing");
  assert.equal(whyNot(person({ phoneCountry: "US" }), { ...ctx, category: "UTILITY" }, NOW), null);
  assert.equal(whyNot(person(), { ...ctx, lastGotAt: NOW - 90 * DAY }, NOW), "already_got");
  assert.equal(whyNot(person(), { ...ctx, limits: { ...LIMITS, repeatable: true }, lastGotAt: NOW - 90 * DAY }, NOW), null);
  assert.equal(whyNot(person({ sent24h: 1, sent7d: 1 }), ctx, NOW), "contacted_recently");
  assert.equal(whyNot(person({ sent7d: 2 }), ctx, NOW), "contacted_recently");
  // Order: a stopped, suspended team duplicate with no phone is "no phone" first; stop comes before the US rule and the caps.
  assert.equal(whyNot(person({ phone: null, duplicate: true, team: true, suspended: true, stopped: true }), ctx, NOW), "no_phone");
  assert.equal(whyNot(person({ team: true, suspended: true, stopped: true }), ctx, NOW), "team");
  assert.equal(whyNot(person({ stopped: true, phoneCountry: "US", sent24h: 9 }), { ...ctx, lastGotAt: NOW }, NOW), "stopped");
});

// ── The last look before a message leaves ───────────────────────────────────────────────────────────────────────────────────
const check = (over: Partial<SendCheck> = {}): SendCheck => ({
  kind: "campaign", rehearsal: false, category: "MARKETING", phone: "201000000001", expiresAt: null, person: person(), stoppedNow: false, includeTeam: false, templateOk: true,
  lastGotAt: null, recent: { d1: 0, d7: 0 }, limits: LIMITS, parentSent24h: 0, people24h: 0, dailyCap: 250, hasValues: true, liveStop: "ok", paused: false, ...over,
});
test("sendDecision: a clean row leaves; a rehearsal row is only written", () => {
  assert.deepEqual(sendDecision(check(), NOW), { do: "send" });
  assert.deepEqual(sendDecision(check({ rehearsal: true }), NOW), { do: "record" });
});
test("sendDecision: stop always wins, also in a rehearsal, also when only the live look knows", () => {
  assert.deepEqual(sendDecision(check({ person: person({ stopped: true }) }), NOW), { do: "skip", reason: "stopped" });
  assert.deepEqual(sendDecision(check({ stoppedNow: true }), NOW), { do: "skip", reason: "stopped" });
  assert.deepEqual(sendDecision(check({ stoppedNow: true, rehearsal: true }), NOW), { do: "skip", reason: "stopped" });
  assert.deepEqual(sendDecision(check({ liveStop: "stop" }), NOW), { do: "skip", reason: "stopped", markStopped: true });
  assert.deepEqual(sendDecision(check({ liveStop: "stop", rehearsal: true }), NOW), { do: "skip", reason: "stopped", markStopped: true });
  assert.deepEqual(sendDecision(check({ liveStop: "unknown" }), NOW), { do: "later", ms: 5 * MIN, why: "stop_unknown" }, "never sent without the live look");
});
test("sendDecision: the person today", () => {
  const skip = (o: Partial<SendCheck>) => { const v = sendDecision(check(o), NOW); return v.do === "skip" ? v.reason : v.do; };
  assert.equal(skip({ expiresAt: NOW - 1 }), "expired");
  assert.equal(skip({ expiresAt: NOW + 1 }), "send");
  assert.equal(skip({ person: null }), "number_changed");
  assert.equal(skip({ person: person({ phone: "201000000002" }) }), "number_changed");
  assert.equal(skip({ person: person({ duplicate: true }) }), "duplicate");
  assert.equal(skip({ person: person({ suspended: true }) }), "suspended");
  assert.equal(skip({ person: person({ team: true }) }), "team");
  assert.equal(skip({ person: person({ team: true }), includeTeam: true }), "send");
  assert.equal(skip({ person: person({ phoneCountry: "US" }) }), "us_marketing");
  assert.equal(skip({ person: person({ phoneCountry: "US" }), category: "UTILITY" }), "send");
  assert.equal(skip({ kind: "automation", stillApplies: false }), "no_longer");
  assert.equal(skip({ kind: "campaign", stillApplies: false }), "send", "a campaign's audience was fixed when it was confirmed");
  assert.equal(skip({ lastGotAt: NOW - DAY }), "already_got");
  assert.equal(skip({ hasValues: false }), "missing_variable");
});
test("sendDecision: caps, quiet hours and the pause make it wait or drop", () => {
  assert.deepEqual(sendDecision(check({ templateOk: false }), NOW), { do: "later", ms: 10 * MIN, why: "template", stopParent: true });
  assert.deepEqual(sendDecision(check({ recent: { d1: 1, d7: 1 } }), NOW), { do: "skip", reason: "contacted_recently" });
  assert.deepEqual(sendDecision(check({ kind: "automation", stillApplies: true, recent: { d1: 1, d7: 1 } }), NOW), { do: "later", ms: 30 * MIN, why: "frequency_cap" });
  assert.deepEqual(sendDecision(check({ person: person({ zones: ["Asia/Tokyo"] }) }), NOW), { do: "later", ms: 12 * HOUR, why: "quiet_hours" });
  assert.deepEqual(sendDecision(check({ limits: { ...LIMITS, weekdays: [] } }), NOW), { do: "skip", reason: "expired" });
  const capped = { ...LIMITS, maxPerDay: 10 };
  assert.deepEqual(sendDecision(check({ limits: capped, parentSent24h: 9 }), NOW), { do: "send" });
  assert.deepEqual(sendDecision(check({ limits: capped, parentSent24h: 10 }), NOW), { do: "later", ms: 15 * MIN, why: "max_per_day" });
  assert.deepEqual(sendDecision(check({ people24h: 249 }), NOW), { do: "send" });
  assert.deepEqual(sendDecision(check({ people24h: 250 }), NOW), { do: "later", ms: 15 * MIN, why: "daily_cap" });
  assert.deepEqual(sendDecision(check({ people24h: 250, rehearsal: true }), NOW), { do: "record" }, "a rehearsal uses nobody's quota");
  assert.deepEqual(sendDecision(check({ paused: true }), NOW), { do: "later", ms: 1000, why: "paused" });
  assert.deepEqual(sendDecision(check({ paused: true, rehearsal: true }), NOW), { do: "record" });
  // A rehearsal still respects the hours and the per-person cap: it shows what the real run would do.
  assert.deepEqual(sendDecision(check({ rehearsal: true, recent: { d1: 1, d7: 1 } }), NOW), { do: "skip", reason: "contacted_recently" });
  assert.equal(sendDecision(check({ rehearsal: true, person: person({ zones: ["Asia/Tokyo"] }) }), NOW).do, "later");
});

// ── 5. Health ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
test("classifyError: the person, the template, or the account", () => {
  assert.deepEqual(classifyError("User has opted out of marketing messages"), { level: "recipient", reason: "stopped", optout: true });
  assert.deepEqual(classifyError("(#131049) This message was not delivered to maintain healthy ecosystem engagement"), { level: "recipient", reason: "meta_limit" });
  assert.deepEqual(classifyError("Message undeliverable"), { level: "recipient", reason: "undeliverable" });
  assert.deepEqual(classifyError("131026"), { level: "recipient", reason: "undeliverable" });
  assert.deepEqual(classifyError("Business eligibility payment issue"), { level: "account", reason: "account" });
  assert.deepEqual(classifyError("Spam rate limit hit"), { level: "account", reason: "account" });
  assert.deepEqual(classifyError("Account has been restricted"), { level: "account", reason: "account" });
  assert.deepEqual(classifyError("401 Unauthorized"), { level: "account", reason: "account" });
  assert.deepEqual(classifyError("Template name does not exist in the translation (132001)"), { level: "template", reason: "template" });
  assert.deepEqual(classifyError("Number of parameters does not match"), { level: "template", reason: "template" });
  assert.deepEqual(classifyError("Something odd"), { level: "unknown", reason: "error" });
  assert.deepEqual(classifyError(null), { level: "unknown", reason: "error" });
});
test("blockingProblem: three of the five newest refused for an account reason", () => {
  const pay = { status: "failed", error: "Business eligibility payment issue" }, ok = { status: "delivered", error: null }, person1 = { status: "failed", error: "Message undeliverable" };
  assert.equal(blockingProblem([pay, pay, pay, ok, ok]), "Business eligibility payment issue");
  assert.equal(blockingProblem([pay, ok, pay, ok, pay]), "Business eligibility payment issue");
  assert.equal(blockingProblem([pay, pay, ok, ok, ok]), null);
  assert.equal(blockingProblem([person1, person1, person1, person1, person1]), null, "failures about the recipients are not the account");
  assert.equal(blockingProblem([ok, ok, ok, pay, pay, pay, pay]), null, "only the five newest count");
  assert.equal(blockingProblem([]), null);
});
test("healthPause: an account problem or a quality drop pauses everything", () => {
  assert.equal(qualityRank("GREEN"), 0); assert.equal(qualityRank(null), 0); assert.equal(qualityRank("YELLOW"), 1); assert.equal(qualityRank("RED"), 2);
  assert.equal(healthPause({ quality: "GREEN" }, { quality: "GREEN", blocking: null }), null);
  assert.equal(healthPause(null, { quality: "GREEN", blocking: null }), null);
  assert.equal(healthPause({ quality: "GREEN" }, { quality: "YELLOW", blocking: null }), "The number's quality dropped to medium (yellow). Sending more now risks a restriction.");
  assert.equal(healthPause({ quality: "YELLOW" }, { quality: "RED", blocking: null }), "The number's quality dropped to low (red). Sending more now risks a restriction.");
  assert.equal(healthPause(null, { quality: "RED", blocking: null })?.includes("low (red)"), true);
  assert.equal(healthPause({ quality: "YELLOW" }, { quality: "YELLOW", blocking: null }), null, "no new drop: the admin already resumed with it");
  assert.equal(healthPause({ quality: "RED" }, { quality: "YELLOW", blocking: null }), null, "getting better never pauses");
  assert.equal(healthPause({ quality: "GREEN" }, { quality: "GREEN", blocking: "Payment issue" }), "WhatsApp refuses our templates: Payment issue");
});
test("afterFailureDecision: what a refusal stops", () => {
  const base = { rehearsal: false, accountFailures30m: 1, recent: { failed: 1, n: 30 }, failStopPct: 20 };
  assert.equal(ACCOUNT_FAILURES_TO_PAUSE, 3);
  assert.deepEqual(afterFailureDecision({ ...base, error: "Business eligibility payment issue", rehearsal: true }), { markStopped: false, do: "nothing" });
  assert.deepEqual(afterFailureDecision({ ...base, error: "Template parameter mismatch" }), { markStopped: false, do: "stop_parent", reason: "WhatsApp refused the template: Template parameter mismatch" });
  // Payment / restriction / spam: at once.
  assert.equal(afterFailureDecision({ ...base, error: "Business eligibility payment issue" }).do, "pause_everything");
  assert.equal(afterFailureDecision({ ...base, error: "Account restricted" }).do, "pause_everything");
  // Another account refusal (a rate limit): a blip twice, the account at three.
  assert.equal(afterFailureDecision({ ...base, error: "Too many requests", accountFailures30m: 2 }).do, "nothing");
  assert.deepEqual(afterFailureDecision({ ...base, error: "Too many requests", accountFailures30m: 3 }), { markStopped: false, do: "pause_everything", reason: "WhatsApp reports a problem on the account: Too many requests" });
  // An opt-out reported by WhatsApp is put on the stop list, and is one failure among the campaign's.
  assert.deepEqual(afterFailureDecision({ ...base, error: "User opted out" }), { markStopped: true, do: "nothing" });
  // The failure rate: more than 20% of the last outcomes, 10 at least.
  assert.equal(afterFailureDecision({ ...base, error: "Message undeliverable", recent: { failed: 9, n: 9 } }).do, "nothing");
  assert.equal(afterFailureDecision({ ...base, error: "Message undeliverable", recent: { failed: 2, n: 10 } }).do, "nothing", "exactly 20% is not more than 20%");
  assert.deepEqual(afterFailureDecision({ ...base, error: "Message undeliverable", recent: { failed: 3, n: 10 } }),
    { markStopped: false, do: "stop_parent", reason: "3 of the last 10 messages failed (more than 20%). Last reason: Message undeliverable" });
  assert.equal(afterFailureDecision({ ...base, error: "Message undeliverable", recent: null }).do, "nothing");
});

// ── 6. Template rules ───────────────────────────────────────────────────────────────────────────────────────────────────────
test("mustPassTemplateRules: blocks on errors, lets warnings through", () => {
  const good: TplDraft = { ...emptyDraft(), name: "order_ready", body: "Hi {{1}}, your order is ready to collect today.", examples: ["Sara"] };
  assert.deepEqual(mustPassTemplateRules(good), []);
  // A warning only (Marketing with no stop button): returned, not thrown.
  const warned = mustPassTemplateRules({ ...good, name: "news_march", category: "MARKETING" });
  assert.equal(warned.length, 1);
  assert.equal(warned[0]!.level, "warn");
  assert.throws(() => mustPassTemplateRules({ ...good, name: "Order Ready", examples: [] }), (e: unknown) => {
    assert.ok(e instanceof SafeguardError);
    assert.equal(e.code, "template_rules");
    assert.deepEqual(e.issues.map((i) => i.field), ["name", "examples"]);
    assert.ok(e.issues.every((i) => i.level === "error"));
    assert.match(e.message, /lowercase letters/);
    assert.match(e.message, /Give an example for \{\{1\}\}/);
    return true;
  });
  assert.throws(() => mustPassTemplateRules(good, [{ name: "order_ready", language: "en" }]), (e: unknown) => e instanceof SafeguardError && /already exists/.test(e.message));
});

// ── 7. Rehearsals and the confirmation ──────────────────────────────────────────────────────────────────────────────────────
const confirm = (over: Partial<Parameters<typeof confirmDecision>[0]> = {}) => ({ status: "draft", rehearsal: false, expect: 120 as number | null, recipients: 120, paused: false, health: { connected: true, blocking: null as string | null }, schedule: { mode: "now" as const }, ...over });
test("confirm: a real send starts now, at its hour, or spread", () => {
  assert.deepEqual(confirmDecision(confirm(), NOW), { ok: true, rehearsal: false, status: "sending", startAt: NOW, stepMs: 0, run: 0 });
  const at = new Date(NOW + 2 * HOUR).toISOString();
  assert.deepEqual(confirmDecision(confirm({ schedule: { mode: "at", at } }), NOW), { ok: true, rehearsal: false, status: "scheduled", startAt: NOW + 2 * HOUR, stepMs: 0, run: 0 });
  assert.deepEqual(confirmDecision(confirm({ schedule: { mode: "at", at: new Date(NOW - HOUR).toISOString() } }), NOW), { ok: true, rehearsal: false, status: "sending", startAt: NOW, stepMs: 0, run: 0 });
  assert.deepEqual(confirmDecision(confirm({ schedule: { mode: "spread", hours: 6 } }), NOW), { ok: true, rehearsal: false, status: "sending", startAt: NOW, stepMs: (6 * HOUR) / 120, run: 0 });
  assert.equal((() => { const d = confirmDecision(confirm({ schedule: { mode: "at", at: new Date(NOW + 4000).toISOString() } }), NOW); return d.ok && d.status; })(), "sending", "within 5 seconds is now");
});
test("confirm: the audience that was reviewed is the most that may be written", () => {
  const why = (o: Parameters<typeof confirm>[0]) => { const d = confirmDecision(confirm(o), NOW); return d.ok ? null : d.reason; };
  assert.equal(why({ recipients: 121 }), "audience_changed");
  assert.equal(why({ recipients: 119 }), null, "fewer people than reviewed is fine");
  assert.equal(why({ recipients: 5000, expect: null }), null, "no number given, no comparison");
  assert.equal(why({ recipients: 0, expect: 0 }), "nobody");
  assert.equal(why({ status: "sending" }), "not_draft");
  assert.equal(why({ status: "done" }), "not_draft");
  const d = confirmDecision(confirm({ recipients: 130 }), NOW);
  assert.equal(!d.ok && d.message, "The audience changed: 130 people now, you reviewed 120. Look at the review again.");
});
test("confirm: a real send needs a healthy, connected, unpaused number; a rehearsal needs none of it", () => {
  const why = (o: Parameters<typeof confirm>[0]) => { const d = confirmDecision(confirm(o), NOW); return d.ok ? null : d.reason; };
  assert.equal(why({ paused: true }), "paused");
  assert.equal(why({ health: { connected: false, blocking: null } }), "not_connected");
  assert.equal(why({ health: { connected: true, blocking: "Payment issue" } }), "account_problem");
  const dry = confirm({ rehearsal: true, paused: true, health: { connected: false, blocking: "Payment issue" }, schedule: { mode: "spread", hours: 6, at: new Date(NOW + DAY).toISOString() } });
  assert.deepEqual(confirmDecision(dry, NOW), { ok: true, rehearsal: true, status: "sending", startAt: NOW, stepMs: 0, run: "next" }, "at once, not spread, on its own run");
  // A rehearsal is still bound to the review and to a draft.
  assert.equal(why({ rehearsal: true, recipients: 121 }), "audience_changed");
  assert.equal(why({ rehearsal: true, status: "sending" }), "not_draft");
  assert.throws(() => assertMayConfirm(confirm({ paused: true }), NOW), (e: unknown) => e instanceof SafeguardError && e.code === "confirm" && e.message === "All sending is paused. Resume it in Limits first.");
  assert.equal(assertMayConfirm(confirm(), NOW).status, "sending");
});
test("rehearsal runs are their own rows; an automation's real start needs a healthy number", () => {
  assert.equal(isRehearsalRun(0), false);
  assert.equal(isRehearsalRun(1), true);
  assert.equal(liveRun({ rehearsal: true, run: 3 }), 3);
  assert.equal(liveRun({ rehearsal: false, run: 3 }), 0);
  assert.deepEqual(automationOnDecision({ rehearsal: false, health: { blocking: null } }), { ok: true });
  assert.deepEqual(automationOnDecision({ rehearsal: true, health: { blocking: "Payment issue" } }), { ok: true });
  const d = automationOnDecision({ rehearsal: false, health: { blocking: "Payment issue" } });
  assert.equal(!d.ok && d.message, "WhatsApp refuses our templates right now: Payment issue. Fix that first (a rehearsal still works).");
});

// ── 8. Never twice ──────────────────────────────────────────────────────────────────────────────────────────────────────────
test("sendKey: one per campaign, run and number; one per automation, occurrence, run and number", () => {
  const k = sendKey({ campaignId: 7, run: 0, phone: "201000000001" });
  assert.equal(k, sendKey({ campaignId: 7, run: 0, phone: "+20 100 000 0001" }), "the same number however it is written");
  assert.equal(k, sendKey({ campaignId: "7", run: 0, phone: "201000000001" }));
  const others = [
    sendKey({ campaignId: 7, run: 0, phone: "201000000002" }), sendKey({ campaignId: 8, run: 0, phone: "201000000001" }), sendKey({ campaignId: 7, run: 1, phone: "201000000001" }),
    sendKey({ automationId: 7, run: 0, phone: "201000000001" }), sendKey({ automationId: 7, run: 0, phone: "201000000001", occurrence: "order:2026-03-01T10:00:00" }),
    sendKey({ automationId: 7, run: 1, phone: "201000000001" }),
  ];
  assert.equal(new Set([k, ...others]).size, others.length + 1, "all different");
  assert.equal(sendKey({ automationId: 7, run: 0, phone: "201000000001" }), sendKey({ automationId: 7, run: 0, phone: "201000000001", occurrence: "once" }));
  // No way to build one key from two different sends by moving digits between the parts.
  assert.notEqual(sendKey({ campaignId: 1, run: 12, phone: "3456789012" }), sendKey({ campaignId: 11, run: 2, phone: "3456789012" }));
});
test("uniqueSends drops the doubles the index would refuse", () => {
  const rows = [{ phone: "201000000001" }, { phone: "+201000000001" }, { phone: "201000000002" }, { phone: "201000000001" }];
  assert.deepEqual(uniqueSends(rows, (r) => sendKey({ campaignId: 1, run: 0, phone: r.phone })), [{ phone: "201000000001" }, { phone: "201000000002" }]);
  assert.equal(SEND_UNIQUE_INDEXES.length, 2);
  assert.match(SEND_UNIQUE_INDEXES[0], /UNIQUE INDEX.*\(campaign_id, phone, run\)/);
  assert.match(SEND_UNIQUE_INDEXES[1], /UNIQUE INDEX.*\(automation_id, phone, occurrence, run\)/);
});
