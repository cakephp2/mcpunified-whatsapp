// The sending safeguards, in one place. Pure: no database, no network, no clock of its own (every function takes `now`), so the
// screens, the server and the tests read the same rules. Each rule is a small function that answers "may this leave?" with a
// reason, so a host can't skip one by accident: call the function, obey the answer.
//
//   1. The 24-hour window   free text (and reactions) only in the 24 hours after the person's last message; a template outside.
//   2. Stop = silence       a number that asked to stop gets nothing, ever: no reply, no template, no welcome, no reaction.
//   3. The welcome          one per number, ever; a cap per day and per network.
//   4. Send limits          hours and weekdays in the recipient's own time, caps per person, per campaign and per day.
//   5. Health               which refusals pause a campaign, and which pause everything.
//   6. Template rules       nothing is submitted while a blocking issue is left.
//   7. Rehearsals           a dry run goes through every check and writes what would be sent; nothing leaves.
//   8. Never twice          one row per campaign and number (per automation, number and occurrence), enforced by a unique index.
//   9. Who is left out      the reasons a person in the audience gets nothing.
//
// Where the engine has to weave a rule into SQL (a claim that must be atomic), the pure decision is here with the same
// thresholds, and a note says which statement enforces it.
import { WINDOW_MARGIN_MS, WINDOW_MS, windowOpen } from "./agentRules.ts";
import { AUDIENCE_REASONS, REASON_LABEL, TRIGGER_TTL_MS, allowedAt, cleanLimits, effective, nextAllowed, type Effective, type LimitDefaults, type Limits, type Person, type Reason, type Schedule } from "./rules.ts";
import { blocking, isStopButton, stopLabel, validateTemplate, type ExistingTpl, type Issue, type TplDraft } from "./templateRules.ts";

export { WINDOW_MARGIN_MS, WINDOW_MS, windowOpen, AUDIENCE_REASONS, REASON_LABEL, TRIGGER_TTL_MS, allowedAt, cleanLimits, effective, nextAllowed, blocking, isStopButton, stopLabel, validateTemplate };

const MIN = 60_000, DAY = 86_400_000;
const digits = (p: string | null | undefined) => String(p ?? "").replace(/\D/g, "");
const ms = (v: number | string | Date | null | undefined): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(n) ? n : null;
};

// ── Answers ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Yes, or no with a code and a sentence a person can read. */
export type Decision<R extends string = string> = { ok: true } | { ok: false; reason: R; message: string };
const yes = { ok: true } as const;
const no = <R extends string>(reason: R, message: string): { ok: false; reason: R; message: string } => ({ ok: false, reason, message });

export type SafeguardCode = "stopped" | "window_closed" | "never_wrote" | "template_rules" | "welcome" | "confirm";
/** Thrown by the guards (`assert…`, `mustPass…`). `code` says which safeguard refused; `message` is for the admin. */
export class SafeguardError extends Error {
  code: SafeguardCode;
  /** template_rules: the blocking issues. */
  issues: Issue[];
  constructor(code: SafeguardCode, message: string, issues: Issue[] = []) {
    super(message);
    this.name = "SafeguardError";
    this.code = code;
    this.issues = issues;
  }
}

// ── 1 + 2. The 24-hour window, and stop = silence ───────────────────────────────────────────────────────────────────────────
// Stop words: the buttons of our own templates, plus plain "stop" in the languages the templates are written in. The same
// words as templateRules.isStopButton (which reads a button's label); here a full stop or "!" may follow, as people type it.
export const STOP_TEXT = /^\s*(إيقاف الرسائل|ايقاف الرسائل|إيقاف|ايقاف|stop( messages)?|unsubscribe|arrêter|arreter|stop les messages)\s*[.!]?\s*$/i;
/** Did they ask to stop? Their whole message is a stop word, or they tapped the button whose id is "stop".
 *  The engine calls this on every incoming message and on a chat's last message before any send. */
export const isStopText = (text: string | null | undefined, buttonId?: string | null): boolean => buttonId === "stop" || STOP_TEXT.test(String(text ?? ""));

/** What the server answers when someone tries to write to a stopped number. `{brand}` is a blank for the business name. */
export const STOP_REFUSAL = "This number asked to stop messages. {brand} never writes to it again.";
export const stopRefusal = (brand: string) => STOP_REFUSAL.replace("{brand}", brand);
/** What the chat shows instead of the reply box. */
export const STOPPED_MESSAGE = "This number asked to stop: nothing can be sent.";
export const WINDOW_CLOSED_MESSAGE = "More than 24 hours since their last message: WhatsApp only allows an approved template.";
export const NEVER_WROTE_MESSAGE = "They have not written yet: WhatsApp only allows an approved template.";

/** Stop = total silence. Checked on the server before EVERY send, of any kind: reply, reaction, template, welcome, test. */
export function canSendAnything(to: { stopped: boolean }): Decision<"stopped"> {
  return to.stopped ? no("stopped", STOPPED_MESSAGE) : yes;
}

/** May a free message (plain text, a link, media, a reaction) leave? Only to a number that did not stop, and only inside the
 *  24 hours after their last message (closed 2 minutes early: see windowOpen). Outside it, only an approved template. */
export function canSendFreeForm(to: { stopped: boolean; lastInboundAt: number | string | Date | null | undefined }, now = Date.now()): Decision<"stopped" | "window_closed" | "never_wrote"> {
  if (to.stopped) return no("stopped", STOPPED_MESSAGE);
  const at = ms(to.lastInboundAt);
  if (at === null) return no("never_wrote", NEVER_WROTE_MESSAGE);
  return windowOpen(at, now) ? yes : no("window_closed", WINDOW_CLOSED_MESSAGE);
}

/** May an approved template leave? At any time, but never to a stopped number. (Limits, caps and quiet hours of campaigns and
 *  automations are judged by sendDecision.) */
export const canSendTemplate = canSendAnything;

/** The guard for a send path: throws SafeguardError when the message must not leave.
 *  kind "free" / "reaction": stop + the 24-hour window. kind "template": stop only. */
export function assertMaySend(send: { kind: "free" | "reaction" | "template"; stopped: boolean; lastInboundAt?: number | string | Date | null }, now = Date.now()): void {
  const d = send.kind === "template" ? canSendTemplate(send) : canSendFreeForm({ stopped: send.stopped, lastInboundAt: send.lastInboundAt }, now);
  if (!d.ok) throw new SafeguardError(d.reason, d.message);
}

/** Is their last message a stop word? Read live from the chat right before a campaign or automation message, so a stop tap that
 *  nobody opened yet still counts. `messages` oldest first; null = the provider didn't answer → "unknown": the send waits
 *  (never send without this check). The engine calls this in liveStop(). */
export function lastMessageStop(messages: readonly { fromUs: boolean; text?: string | null; buttonId?: string | null }[] | null): "stop" | "ok" | "unknown" {
  if (!messages) return "unknown";
  const last = [...messages].reverse().find((m) => !m.fromUs);
  return last && isStopText(last.text, last.buttonId) ? "stop" : "ok";
}

// ── 3. The welcome ──────────────────────────────────────────────────────────────────────────────────────────────────────────
// A typed number isn't proven to belong to whoever typed it, so the welcome can't be used to message strangers: one welcome
// per number, ever; a cap on welcomes a day; a cap on tries a day from one network.
export const WELCOME_DAILY_CAP = 200;
export const WELCOME_PER_IP = 5;
export type WelcomeCaps = { /** Welcomes in 24 hours, all numbers together. */ daily: number; /** Tries in 24 hours from one network (IP). */ perNetwork: number };
export const WELCOME_CAPS: WelcomeCaps = { daily: WELCOME_DAILY_CAP, perNetwork: WELCOME_PER_IP };

/** May this number get the welcome? Checked in this order (the order matters: a try from a network counts even when it is
 *  refused later). `sentFromIpToday` = tries from this network in the last 24 hours, before this one.
 *  In SQL the last two are ONE statement, so two requests can't both pass:
 *    INSERT INTO wa_welcomes (phone, …) SELECT … WHERE (SELECT count(*) FROM wa_welcomes WHERE created_at > now() - interval '1 day') < $cap
 *    ON CONFLICT (phone) DO NOTHING        -- no row written = no welcome
 *  The engine calls this in the welcome sender. */
export function mayWelcome(w: { stopped: boolean; alreadyWelcomed: boolean; sentToday: number; sentFromIpToday: number }, caps: WelcomeCaps = WELCOME_CAPS): Decision<"stopped" | "network_cap" | "already_welcomed" | "daily_cap"> {
  if (w.stopped) return no("stopped", STOPPED_MESSAGE);
  if (w.sentFromIpToday >= caps.perNetwork) return no("network_cap", "Too many welcomes from one network today.");
  if (w.alreadyWelcomed) return no("already_welcomed", "This number was already welcomed.");
  if (w.sentToday >= caps.daily) return no("daily_cap", "The daily cap of welcomes is reached.");
  return yes;
}

// ── 4. Send limits ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The account-wide settings a new installation starts with (the columns of wa_mkt_settings). */
export const DEFAULT_SEND_SETTINGS = {
  /** At least this long between two real messages, whatever the number of processes. */ throttleMs: 3000,
  /** Different people a day (WhatsApp's messaging limit counts people, not messages). */ dailyCap: 250,
  /** Templates to one person per 24 hours / per 7 days, everything counted (campaigns, automations, the welcome, notices). */ capDay: 1, capWeek: 2,
  /** Sending hours, minutes after midnight in the recipient's own time: 09:00 to 20:00. */ quietFrom: 540, quietTo: 1200,
  /** A campaign pauses itself when more than this share of its last `failWindow` messages failed. */ failStopPct: 20, failWindow: 50,
} as const;
/** The settings as the defaults `effective()` needs. */
export const limitDefaults = (s: { quietFrom: number; quietTo: number; capDay: number; capWeek: number } = DEFAULT_SEND_SETTINGS): LimitDefaults => ({ quietFrom: s.quietFrom, quietTo: s.quietTo, capDay: s.capDay, capWeek: s.capWeek });
/** A campaign's or automation's own limits over the account's: what really applies. */
export const effectiveLimits = (raw: unknown, settings: { quietFrom: number; quietTo: number; capDay: number; capWeek: number } = DEFAULT_SEND_SETTINGS): Effective => effective(cleanLimits(raw) as Limits, limitDefaults(settings));

/** Has this person had their share of templates? `d1` / `d7` = templates they got in the last 24 hours / 7 days, this one left out. */
export const overFrequencyCap = (recent: { d1: number; d7: number }, e: Pick<Effective, "capDay" | "capWeek">): boolean => recent.d1 >= e.capDay || recent.d7 >= e.capWeek;
/** Did they already get this template (any language of it)? Once per person, unless it is repeatable and `repeatDays` passed. */
export const alreadyGot = (lastGotAt: number | null | undefined, e: Pick<Effective, "repeatable" | "repeatDays">, now = Date.now()): boolean => !!lastGotAt && (!e.repeatable || now - lastGotAt < e.repeatDays * DAY);
/** Is it an hour and a weekday they may be written to, in every time zone they may live in? Else when it next is (null: not in
 *  the next 8 days). */
export function sendingHours(zones: readonly string[], e: Pick<Effective, "quietFrom" | "quietTo" | "weekdays">, now = Date.now()): { open: true } | { open: false; nextAt: number | null } {
  return allowedAt(zones, e, now) ? { open: true } : { open: false, nextAt: nextAllowed(zones, e, now) };
}
/** One sender at a time: is the throttle's slot free? In SQL it is taken in one UPDATE (… WHERE NOT paused AND last_send_at <= now() - throttle). */
export const throttleFree = (lastSendAt: number | null, throttleMs: number, now = Date.now()): boolean => lastSendAt === null || lastSendAt <= now - throttleMs;
/** How many messages one automation may queue in one pass: 200, and never past its own "max per day" (`queued24h` = rows it
 *  wrote in the last 24 hours, skipped ones left out). The engine calls this in evaluateOne(). */
export const AUTOMATION_PASS_BUDGET = 200;
export const automationBudget = (maxPerDay: number | null, queued24h: number): number => Math.max(0, maxPerDay ? Math.min(AUTOMATION_PASS_BUDGET, maxPerDay - queued24h) : AUTOMATION_PASS_BUDGET);

// ── 9. Who is left out, and why ─────────────────────────────────────────────────────────────────────────────────────────────
export type WhyNotCtx = {
  category: "MARKETING" | "UTILITY";
  limits: Pick<Effective, "capDay" | "capWeek" | "repeatable" | "repeatDays">;
  /** The audience asked for the team and test accounts too. */ includeTeam?: boolean;
  /** When this number last got this template (any language of it), in ms; null = never. */ lastGotAt?: number | null;
};
/** Why this person can't get it, or null. Always left out, whatever the filter says: no valid number, a number that belongs to
 *  an older account, team and test accounts (unless asked for), a suspended account, a stopped number, US numbers for Marketing
 *  templates (WhatsApp does not deliver them), people who already got the template, people over the frequency cap.
 *  The order is the order the review screen explains it in. The engine calls this in exclusion() / buildAudience(). */
export function whyNot(p: Person, ctx: WhyNotCtx, now = Date.now()): Reason | null {
  if (!p.phone) return "no_phone";
  if (p.duplicate) return "duplicate";
  if (p.team && !ctx.includeTeam) return "team";
  if (p.suspended) return "suspended";
  if (p.stopped) return "stopped";
  if (ctx.category === "MARKETING" && p.phoneCountry === "US") return "us_marketing";
  if (alreadyGot(ctx.lastGotAt, ctx.limits, now)) return "already_got";
  if (overFrequencyCap({ d1: p.sent24h, d7: p.sent7d }, ctx.limits)) return "contacted_recently";
  return null;
}

// ── The last look before one message leaves ─────────────────────────────────────────────────────────────────────────────────
export type SendCheck = {
  kind: "campaign" | "automation"; /** The row belongs to a rehearsal (run > 0). */ rehearsal: boolean; category: "MARKETING" | "UTILITY";
  /** The number the row was written for. */ phone: string;
  /** Automations: after this the message is no longer worth sending (ms); null = never too late. */ expiresAt: number | null;
  /** The person as they are today, not as they were when the campaign was confirmed; null = gone. */ person: Person | null;
  /** The stop list, read again right now. */ stoppedNow: boolean;
  /** The audience asked for the team too. */ includeTeam: boolean;
  /** Automations: the audience filter and the trigger's condition still hold for them. */ stillApplies?: boolean;
  /** The template still exists and may be sent (approved, not paused by WhatsApp). */ templateOk: boolean;
  /** When this number last got this template, this row left out. */ lastGotAt: number | null;
  /** Templates this number got in the last 24 h / 7 days, this row left out. */ recent: { d1: number; d7: number };
  limits: Effective;
  /** Messages of this campaign / automation (same run) that left in the last 24 hours, this row left out. */ parentSent24h: number;
  /** Different numbers that got a template in the last 24 hours, and the account's cap. */ people24h: number; dailyCap: number;
  /** Every blank of the template has a value for this person. */ hasValues: boolean;
  /** lastMessageStop() of their chat, read live. */ liveStop: "stop" | "ok" | "unknown";
  /** All sending is paused (the switch in Limits, or an automatic pause). */ paused: boolean;
};
export type SendVerdict =
  | { do: "send" }
  /** A rehearsal: write what would have been sent, send nothing. */
  | { do: "record" }
  /** Never sent, with the reason shown in the results. `markStopped`: also put the number on the stop list. */
  | { do: "skip"; reason: Reason; markStopped?: true }
  /** Back in the queue for `ms`. `stopParent`: also pause the campaign / turn the automation off (its template can't be sent). */
  | { do: "later"; ms: number; why: "template" | "frequency_cap" | "quiet_hours" | "max_per_day" | "daily_cap" | "stop_unknown" | "paused"; stopParent?: true };

/** Every check one queued message goes through right before it leaves, in the engine's order. A rehearsal goes through all of
 *  them except the account's daily cap and the pause switch, and ends in "record". After "send" the engine still takes the
 *  throttle's slot (throttleFree, one UPDATE) and looks once more that its campaign is still sending.
 *  For quiet hours the engine adds up to 90 seconds at random to `ms`, so a held-back crowd doesn't leave in the same second.
 *  The engine calls this in processSend(). */
export function sendDecision(c: SendCheck, now = Date.now()): SendVerdict {
  const skip = (reason: Reason): SendVerdict => ({ do: "skip", reason });
  const e = c.limits, p = c.person;
  if (c.expiresAt !== null && c.expiresAt < now) return skip("expired");
  if (!p || p.phone !== c.phone) return skip("number_changed");
  if (p.duplicate) return skip("duplicate");
  if (p.suspended) return skip("suspended");
  if (p.team && !c.includeTeam) return skip("team");
  if (p.stopped || c.stoppedNow) return skip("stopped");
  if (c.category === "MARKETING" && p.phoneCountry === "US") return skip("us_marketing");
  if (c.kind === "automation" && c.stillApplies === false) return skip("no_longer");
  if (!c.templateOk) return { do: "later", ms: 10 * MIN, why: "template", stopParent: true };
  if (alreadyGot(c.lastGotAt, e, now)) return skip("already_got");
  // A campaign doesn't trail for days; an automation waits for room until its trigger is too old.
  if (overFrequencyCap(c.recent, e)) return c.kind === "campaign" ? skip("contacted_recently") : { do: "later", ms: 30 * MIN, why: "frequency_cap" };
  const hours = sendingHours(p.zones, e, now);
  if (!hours.open) return hours.nextAt === null ? skip("expired") : { do: "later", ms: hours.nextAt - now, why: "quiet_hours" };
  if (e.maxPerDay && c.parentSent24h >= e.maxPerDay) return { do: "later", ms: 15 * MIN, why: "max_per_day" };
  if (!c.rehearsal && c.people24h >= c.dailyCap) return { do: "later", ms: 15 * MIN, why: "daily_cap" };
  if (!c.hasValues) return skip("missing_variable");
  if (c.liveStop === "unknown") return { do: "later", ms: 5 * MIN, why: "stop_unknown" };
  if (c.liveStop === "stop") return { do: "skip", reason: "stopped", markStopped: true };
  if (c.rehearsal) return { do: "record" };
  if (c.paused) return { do: "later", ms: 1000, why: "paused" };
  return { do: "send" };
}

// ── 5. Health: what a refusal means, and what pauses the sending ────────────────────────────────────────────────────────────
// A provider passes WhatsApp's own words ("Business eligibility payment issue", "Message undeliverable"…); codes are matched too.
export type ErrorClass = { level: "account" | "template" | "recipient" | "unknown"; reason: Reason; /** They told WhatsApp to stop marketing from us. */ optout?: boolean };
export function classifyError(text: string | null | undefined): ErrorClass {
  const t = String(text ?? "").toLowerCase();
  if (/opted out|stopped receiving marketing|131050/.test(t)) return { level: "recipient", reason: "stopped", optout: true };
  if (/pair rate|131056|ecosystem|healthy|131049|experiment|130472/.test(t)) return { level: "recipient", reason: "meta_limit" };
  if (/undeliverable|131026|not (a |on )?whatsapp|invalid (phone|number|recipient)|recipient cannot be sender|131021|131030|no whatsapp account/.test(t)) return { level: "recipient", reason: "undeliverable" };
  if (/payment|billing|eligibility|131042/.test(t)) return { level: "account", reason: "account" };
  if (/spam rate|131048|rate limit|130429|80007|too many requests|\b429\b|messaging limit|limit reached|131064/.test(t)) return { level: "account", reason: "account" };
  if (/account.{0,24}(locked|restricted|disabled|blocked|suspended)|131031|polic(y|ies) violation|\b368\b|maintenance|131057|not registered|133010/.test(t)) return { level: "account", reason: "account" };
  if (/no number connected|not connected|api key|unauthori[sz]ed|\b401\b|access token|\b190\b/.test(t)) return { level: "account", reason: "account" };
  if (/template|13200\d|13201\d|parameter|variable|missing value|hydrated|header|button|url suffix/.test(t)) return { level: "template", reason: "template" };
  return { level: "unknown", reason: "error" };
}

/** An account problem that makes every send fail, read from the number's own last messages (newest first): three of the five
 *  newest refused for an account reason → nothing will get through until it is fixed. Returns WhatsApp's words, or null.
 *  The engine calls this in numberHealth(). */
export function blockingProblem(lastOwn: readonly { status: string | null; error: string | null }[]): string | null {
  const newest = lastOwn.slice(0, 5).filter((x) => x.status === "failed" && classifyError(x.error).level === "account");
  return newest.length >= 3 ? newest[0]!.error ?? "A problem on the WhatsApp account" : null;
}
/** WhatsApp's quality rating of the number as a rank: GREEN (or unknown) 0, YELLOW 1, RED 2. */
export const qualityRank = (q: string | null | undefined): 0 | 1 | 2 => (q === "RED" ? 2 : q === "YELLOW" ? 1 : 0);
/** While something is sending, the number's health is read every 5 minutes: an account problem, or a quality rating worse than
 *  at the last look, pauses everything before more messages go. Returns the reason to pause with, or null.
 *  The engine calls this in watchHealth(). */
export function healthPause(before: { quality?: string | null } | null | undefined, now: { quality: string | null; blocking: string | null }): string | null {
  if (now.blocking) return `WhatsApp refuses our templates: ${now.blocking}`;
  if (qualityRank(now.quality) > qualityRank(before?.quality)) return `The number's quality dropped to ${now.quality === "RED" ? "low (red)" : "medium (yellow)"}. Sending more now risks a restriction.`;
  return null;
}

/** Account refusals in half an hour that pause everything (one can be a blip; three is the account). */
export const ACCOUNT_FAILURES_TO_PAUSE = 3;
export const ACCOUNT_FAILURES_WINDOW_MS = 30 * MIN;
/** A campaign's failure rate is judged only once this many of its messages have an outcome. */
export const FAILURE_RATE_MIN_SAMPLE = 10;
export type FailureVerdict = { /** They told WhatsApp to stop: put the number on the stop list. */ markStopped: boolean } & (
  | { do: "nothing" }
  /** Pause this campaign / turn this automation off, and tell the team. */
  | { do: "stop_parent"; reason: string }
  /** Pause every campaign and automation, and tell the team. */
  | { do: "pause_everything"; reason: string });
/** After a refusal (at once, or seen later in the delivery status): was it the person, the template, or the whole account?
 *  - a rehearsal never pauses anything;
 *  - the template was refused → its campaign / automation stops;
 *  - the account was refused → everything pauses at the third such refusal in 30 minutes (this one counted), or at once when
 *    WhatsApp's words name a payment, eligibility, lock, restriction or spam problem;
 *  - anything else → the campaign / automation stops when more than `failStopPct` % of its last `failWindow` outcomes failed
 *    (10 outcomes at least).
 *  The engine calls this in afterFailure(). */
export function afterFailureDecision(f: {
  error: string; rehearsal: boolean;
  /** Real sends refused for an account reason in the last 30 minutes, this one counted. */ accountFailures30m: number;
  /** The last `failWindow` outcomes of its campaign / automation; null when the message belongs to none (a test). */ recent: { failed: number; n: number } | null;
  failStopPct: number;
}): FailureVerdict {
  if (f.rehearsal) return { markStopped: false, do: "nothing" };
  const c = classifyError(f.error), markStopped = !!c.optout;
  if (c.level === "template") return { markStopped, do: "stop_parent", reason: `WhatsApp refused the template: ${f.error}` };
  if (c.level === "account") {
    return f.accountFailures30m >= ACCOUNT_FAILURES_TO_PAUSE || /payment|eligibility|locked|restricted|disabled|spam/i.test(f.error)
      ? { markStopped, do: "pause_everything", reason: `WhatsApp reports a problem on the account: ${f.error}` } : { markStopped, do: "nothing" };
  }
  const r = f.recent;
  if (r && r.n >= FAILURE_RATE_MIN_SAMPLE && r.failed * 100 > f.failStopPct * r.n)
    return { markStopped, do: "stop_parent", reason: `${r.failed} of the last ${r.n} messages failed (more than ${f.failStopPct}%). Last reason: ${f.error}` };
  return { markStopped, do: "nothing" };
}

// ── 6. Template rules ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** The guard before a template is submitted for review: throws SafeguardError("template_rules") listing every blocking issue
 *  (warnings never block). `existing` = the templates already on the number, and the other drafts submitted with this one.
 *  Returns all the issues (the warnings) when nothing blocks. */
export function mustPassTemplateRules(draft: TplDraft, existing: readonly ExistingTpl[] = []): Issue[] {
  const issues = validateTemplate(draft, existing), errors = blocking(issues);
  if (errors.length) throw new SafeguardError("template_rules", errors.map((i) => i.message).join(" "), errors);
  return issues;
}

// ── 7. Rehearsals (dry runs) ────────────────────────────────────────────────────────────────────────────────────────────────
// A rehearsal runs for real but writes instead of sending: its rows go through every check of sendDecision (stop, caps, quiet
// hours, values, the live stop look) and end as "sent" with the text that would have left. Nothing is handed to the provider, no
// throttle applies, the account's daily cap and the pause switch are not consulted, and a failure never pauses anything.
// Rehearsal rows carry run > 0 (the campaign's run counter goes up by one per rehearsal); real rows carry run 0, so a rehearsal
// never counts as "already got it", never uses up a frequency cap, and never blocks the real send of the same campaign.
// A real send does not require a rehearsal first: the review step (`expect`) is what guards it.
/** Does this row belong to a rehearsal? */
export const isRehearsalRun = (run: number): boolean => run > 0;
/** The run number the rows of a campaign / automation carry right now: its rehearsal's number, or 0 for the real thing. */
export const liveRun = (parent: { rehearsal: boolean; run: number }): number => (parent.rehearsal ? parent.run : 0);

export type ConfirmInput = {
  /** The campaign's status: only a draft can be confirmed. */ status: string;
  rehearsal: boolean;
  /** The number of recipients the review showed; null = not given (no comparison). */ expect: number | null;
  /** The recipients now, with a value for every blank. */ recipients: number;
  /** All sending is paused. */ paused: boolean;
  /** The number's health, read at most a minute ago. */ health: { connected: boolean; blocking: string | null };
  schedule: Schedule;
};
export type ConfirmPlan = { ok: true; rehearsal: boolean; /** "sending": it starts now; "scheduled": it waits for its hour. */ status: "sending" | "scheduled"; /** When the first message is due (ms). */ startAt: number;
  /** "spread": the gap between two recipients (ms); else 0. */ stepMs: number; /** The run its rows carry: 0, or "next" = the campaign's run counter plus one. */ run: 0 | "next" };
/** The admin confirmed a campaign: may it start, and how?
 *  - only a draft, once (in SQL the status moves in the same transaction as the rows, so a second click writes nothing);
 *  - a real send needs: sending not paused, the number connected, no account problem. A rehearsal needs none of them;
 *  - somebody must be left to get it;
 *  - `expect`: a bigger audience than the one that was reviewed is refused (a smaller one is fine);
 *  - a rehearsal starts at once, with no spreading, whatever the schedule says.
 *  The engine calls this in confirmCampaign(). */
export function confirmDecision(c: ConfirmInput, now = Date.now()): ConfirmPlan | { ok: false; reason: "not_draft" | "paused" | "not_connected" | "account_problem" | "nobody" | "audience_changed"; message: string } {
  if (c.status !== "draft") return no("not_draft", "This campaign has already been confirmed.");
  if (!c.rehearsal) {
    if (c.paused) return no("paused", "All sending is paused. Resume it in Limits first.");
    if (!c.health.connected) return no("not_connected", "The WhatsApp number isn't connected.");
    if (c.health.blocking) return no("account_problem", `WhatsApp refuses our templates right now: ${c.health.blocking}. Fix that on the WhatsApp account first.`);
  }
  if (!c.recipients) return no("nobody", "Nobody would get it with these filters.");
  if (c.expect !== null && c.recipients > c.expect) return no("audience_changed", `The audience changed: ${c.recipients} people now, you reviewed ${c.expect}. Look at the review again.`);
  const at = c.schedule.at ? Date.parse(c.schedule.at) : now;
  const startAt = c.rehearsal ? now : Math.max(now, at);
  const stepMs = !c.rehearsal && c.schedule.mode === "spread" ? ((c.schedule.hours ?? 6) * 3_600_000) / c.recipients : 0;
  return { ok: true, rehearsal: c.rehearsal, status: c.rehearsal || startAt <= now + 5000 ? "sending" : "scheduled", startAt, stepMs, run: c.rehearsal ? "next" : 0 };
}
/** The same as a guard: throws SafeguardError("confirm") with the sentence for the admin. */
export function assertMayConfirm(c: ConfirmInput, now = Date.now()): ConfirmPlan {
  const d = confirmDecision(c, now);
  if (!d.ok) throw new SafeguardError("confirm", d.message);
  return d;
}
/** Turning an automation on for real needs a number WhatsApp accepts templates from; a rehearsal doesn't.
 *  The engine calls this in toggleAutomation(). */
export function automationOnDecision(a: { rehearsal: boolean; health: { blocking: string | null } }): Decision<"account_problem"> {
  return !a.rehearsal && a.health.blocking ? no("account_problem", `WhatsApp refuses our templates right now: ${a.health.blocking}. Fix that first (a rehearsal still works).`) : yes;
}

// ── 8. Never twice ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The identity of one send: a campaign writes one row per number and run; an automation one per number, occurrence and run
 *  (`occurrence` is "once" unless the automation is repeatable, then the key of the moment that fired it). Two sends with the
 *  same key are the same send. Rehearsals (run > 0) have their own keys, so they never stand in for the real one.
 *  The database enforces it (SEND_UNIQUE_INDEXES), and the sender claims a row (queued → sending, in one UPDATE) before
 *  anything else, so a row is never picked twice. A row whose hand-over to the provider got no answer is closed as
 *  "interrupted" and never retried: unknown is treated as sent. */
export function sendKey(s: { campaignId: number | string; run: number; phone: string } | { automationId: number | string; occurrence?: string; run: number; phone: string }): string {
  const phone = digits(s.phone);
  return "campaignId" in s ? `c:${s.campaignId}:${s.run}:${phone}` : `a:${s.automationId}:${s.run}:${phone}:${s.occurrence ?? "once"}`;
}
/** The unique indexes that make a second row for the same send impossible (inserts use ON CONFLICT … DO NOTHING). */
export const SEND_UNIQUE_INDEXES = [
  "CREATE UNIQUE INDEX IF NOT EXISTS wa_sends_campaign_uq ON wa_sends (campaign_id, phone, run) WHERE campaign_id IS NOT NULL",
  "CREATE UNIQUE INDEX IF NOT EXISTS wa_sends_automation_uq ON wa_sends (automation_id, phone, occurrence, run) WHERE automation_id IS NOT NULL",
] as const;
/** The recipients with doubles taken out (same key): what the unique index would refuse, found before the insert. */
export function uniqueSends<T extends { phone: string }>(rows: readonly T[], keyOf: (row: T) => string): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => { const k = keyOf(r); if (seen.has(k)) return false; seen.add(k); return true; });
}
