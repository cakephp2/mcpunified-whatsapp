// Templates, automations and campaigns. Server only.
//
// Templates    — read live from the provider (list / refresh), submitted to WhatsApp after core/templateRules.ts found no error,
//                deleted on request (never a template the business's own messages use). A header file submitted from here (a
//                voice note played as a video, an image, a video, a PDF) is remembered in wa_template_media.
// Automations  — "send this template X after <trigger>, to <audience>": off until an admin turns one on, and then only for trigger
//                moments that come after it was turned on (turning it on never messages the backlog).
// Campaigns    — a template to an audience, once: draft → (rehearsal) → confirm → scheduled / sending → done.
// Sending      — the host's ticker calls sweepWaSends() every second: one message per throttle period. Each recipient is a
//                wa_sends row, claimed before it is sent, so a restart or a double click never sends twice; a send the provider
//                didn't answer is never retried. sweepWaTracking() (every 20 seconds) follows what happened to each message.
//
// Never broken, checked again right before every send:
//   • stop = silence: wa_optouts, and the chat's last message from them read live (a stop tap nobody saw yet);
//   • only the host's contacts that gave a number (waAudience.ts), never the team, never a suspended contact;
//   • the frequency cap, the same template once per person, quiet hours and weekdays in the recipient's own time zone;
//   • Marketing templates never go to US numbers (WhatsApp doesn't deliver them);
//   • the template is still approved; every blank has a value.
// It stops by itself: too many failures in a campaign, a template WhatsApp paused, an account problem reported by Meta (payment,
// spam limit, restriction) or a quality drop pause the sending and tell the team.
// Rehearsals (wa_sends.run > 0) go through every check and write what would be sent; nothing leaves.
import { DEFAULT_MODELS, aiConfig, brand, host, notifyTeam, provider, query, tenantCache, tenantId, withAdminGate } from "./host";
import { isStopText, isStopped, markStopped, whatssyConnected } from "./whatssy";
import { readMedia } from "./waAgents";
import { buildAudience, cleanRates, estimateCost, forgetPeople, gotTemplate, loadPeople, samplePerson, type Cost, type Rates, type SamplePerson } from "./waAudience";
import {
  TRIGGER_TTL_MS, baseName, cleanAlts, cleanAudience, cleanLimits, cleanSchedule, cleanTrigger, cleanVars, effective, fieldValue, matchAudience,
  triggerBase, triggerDef, triggerHolds, type Audience, type Effective, type LimitDefaults, type Limits, type Person, type Reason, type Schedule, type TplRef, type Trigger, type VarMap,
} from "../core/rules.ts";
import { blocking, fillVars, toProviderTemplate, validateTemplate, type Issue, type TplDraft } from "../core/templateRules.ts";
import {
  afterFailureDecision, alreadyGot, automationBudget, automationOnDecision, blockingProblem, classifyError, confirmDecision, healthPause, lastMessageStop, limitDefaults, overFrequencyCap,
  sendKey, sendingHours, uniqueSends, type ErrorClass,
} from "../core/safeguards.ts";
import { WELCOME_LANGS, WELCOME_USE, type WelcomeLang } from "../core/welcomeRules.ts";

const DAY = 86_400_000, MIN = 60_000;
const isMissing = (e: unknown) => (e as { code?: string }).code === "42P01" || (e as { code?: string }).code === "42703";

// ── Settings ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Health = { at: string; connected: boolean; quality: string | null; checked: number; failed: number; errors: { error: string; n: number }[]; /** An account problem that makes every send fail. */ blocking: string | null };
export type MktSettings = {
  paused: boolean; pausedReason: string | null; pausedAt: string | null; pausedBy: string | null;
  throttleMs: number; dailyCap: number; capDay: number; capWeek: number; quietFrom: number; quietTo: number; failStopPct: number; failWindow: number;
  rates: Rates; ratesAt: string | null; health: Health | null;
};
type SettingsRow = { paused: boolean; paused_reason: string | null; paused_at: Date | null; paused_by: string | null; throttle_ms: number; daily_cap: number; cap_day: number; cap_week: number;
  quiet_from: number; quiet_to: number; fail_stop_pct: number; fail_window: number; rates: Rates; rates_at: Date | null; health: Health | null };
const sCache = () => tenantCache("mkt.settings", () => ({ v: null as { at: number; s: MktSettings } | null }));
export async function getSettings(maxAgeMs = 0): Promise<MktSettings> {
  const c = sCache();
  if (c.v && Date.now() - c.v.at < maxAgeMs) return c.v.s;
  const r = (await query<SettingsRow>("SELECT paused, paused_reason, paused_at, paused_by, throttle_ms, daily_cap, cap_day, cap_week, quiet_from, quiet_to, fail_stop_pct, fail_window, rates, rates_at, health FROM wa_mkt_settings WHERE id = 1")).rows[0];
  if (!r) throw new Error("WhatsApp sending settings are missing: apply schema/schema.sql (applySchema) to this database.");
  const s: MktSettings = { paused: r.paused, pausedReason: r.paused_reason, pausedAt: r.paused_at?.toISOString() ?? null, pausedBy: r.paused_by, throttleMs: r.throttle_ms, dailyCap: r.daily_cap,
    capDay: r.cap_day, capWeek: r.cap_week, quietFrom: r.quiet_from, quietTo: r.quiet_to, failStopPct: r.fail_stop_pct, failWindow: r.fail_window, rates: r.rates ?? {}, ratesAt: r.rates_at?.toISOString() ?? null, health: r.health };
  c.v = { at: Date.now(), s };
  return s;
}
const defaultsOf = (s: MktSettings): LimitDefaults => limitDefaults(s);
const int = (v: unknown, lo: number, hi: number, d: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

export async function saveSettings(raw: Record<string, unknown>, by: string): Promise<MktSettings> {
  const s = await getSettings();
  const from = int(raw.quietFrom, 0, 1439, s.quietFrom), to = int(raw.quietTo, 1, 1440, s.quietTo);
  if (to <= from) throw new Error("The sending hours must end after they start.");
  const capDay = int(raw.capDay, 1, 20, s.capDay), rates = raw.rates === undefined ? null : cleanRates(raw.rates);
  await query(
    `UPDATE wa_mkt_settings SET throttle_ms = $1, daily_cap = $2, cap_day = $3, cap_week = $4, quiet_from = $5, quiet_to = $6, fail_stop_pct = $7,
            rates = coalesce($8::jsonb, rates), rates_at = CASE WHEN $8::jsonb IS NULL OR $8::jsonb = rates THEN rates_at ELSE now() END, updated_by = $9, updated_at = now() WHERE id = 1`,
    [int(raw.throttleMs, 1000, 600_000, s.throttleMs), int(raw.dailyCap, 1, 100_000, s.dailyCap), capDay, Math.max(capDay, int(raw.capWeek, 1, 50, s.capWeek)), from, to,
      int(raw.failStopPct, 1, 100, s.failStopPct), rates ? JSON.stringify(rates) : null, by]);
  return getSettings();
}
/** The big switch. `by` = an admin's email, or "system". Returns true when it changed. */
export async function setPaused(on: boolean, reason: string | null, by: string): Promise<boolean> {
  const r = on
    ? await query("UPDATE wa_mkt_settings SET paused = true, paused_reason = $1, paused_at = now(), paused_by = $2, updated_at = now() WHERE id = 1 AND NOT paused", [reason?.slice(0, 300) ?? null, by])
    : await query("UPDATE wa_mkt_settings SET paused = false, paused_reason = NULL, paused_at = NULL, paused_by = NULL, updated_by = $1, updated_at = now() WHERE id = 1 AND paused", [by]);
  sCache().v = null;
  return !!r.rowCount;
}
const notify = (ref: string, subject: string, fields: [string, string][]) =>
  notifyTeam({ kind: "wa_sending", ref, subject, fields, link: { label: "Open campaigns", url: brand().origin + brand().adminPath + "?wa=campaigns" } });

// ── What a refusal means ─────────────────────────────────────────────────────────────────────────────────────────────────────
// The provider passes WhatsApp's own words ("Business eligibility payment issue", "Message undeliverable"…); the reading of them
// lives with the other safeguards (core/safeguards.ts).
export { classifyError, type ErrorClass };

// ── Templates (provider) ─────────────────────────────────────────────────────────────────────────────────────────────────────
type RawTpl = {
  id: string; name: string; language: string; category: string; status: string; reason?: string | null;
  header?: { format?: string; text?: string | null; example?: string | null; media_url?: string | null; url?: string | null; filename?: string | null } | null;
  message?: string | null; footer?: string | null; buttons?: { id?: string; type?: string; label?: string; url?: string; phone?: string; example?: string }[] | null;
  variables?: number; examples?: string[] | null; send_requires?: Record<string, unknown> | null; source?: string | null; editable?: boolean; created_at?: string; updated_at?: string;
};
export type Slot = { kind: "body" | "header" | "url" | "coupon"; n: number; label: string };
export type WaTpl = {
  id: string; name: string; language: string; category: string; status: string; reason: string | null;
  header: { format: string; text: string | null; mediaUrl: string | null;
    /** A voice note played as a video, made here (waVoiceVideo.ts): its length in seconds, size in bytes and still picture. */ voice?: { seconds: number; size: number; poster: string | null } } | null;
  message: string; footer: string | null;
  buttons: { type: string; label: string; id: string | null; url: string | null; phone: string | null }[];
  variables: number; examples: string[]; slots: Slot[]; source: string | null; createdAt: string | null; updatedAt: string | null;
  /** The business's own messages use it (the welcome, notices, one-time codes…): it can't be deleted here. */ system: string | null;
  /** Why a campaign or automation can't send it; null = it can. */ blocked: string | null;
  /** The welcome an admin chose it for (Templates › Welcome message), if any. */ welcome: WelcomeLang | null;
};
/** Templates the host's own code sends (notices, one-time codes, an older welcome…): template name → what it is used for, as
 *  the words that follow "used for" ("order updates", "sign-in codes"). A name ending in "*" covers every name that starts so
 *  ("order_code_*"). They are shown as "system", can't be deleted here and can't be chosen as the welcome. WaHost.systemTemplates. */
export type SystemTemplates = Record<string, string>;
/** What the business's own messages use this template for, or null. The built-in welcomes always count. */
function systemUse(name: string): string | null {
  if (WELCOME_LANGS.some((l) => l.builtin === name)) return WELCOME_USE;
  const own = host().systemTemplates ?? {};
  if (typeof own[name] === "string" && own[name]) return own[name];
  for (const [k, use] of Object.entries(own)) if (k.endsWith("*") && k.length > 1 && name.startsWith(k.slice(0, -1)) && use) return use;
  return null;
}
const STATUS_WORD: Record<string, string> = { PENDING: "still in review", REJECTED: "rejected", PAUSED: "paused by WhatsApp", DISABLED: "disabled by WhatsApp" };
function slotsOf(req: Record<string, unknown>): { slots: Slot[]; unknown: string[] } {
  const slots: Slot[] = [], unknown: string[] = [];
  for (const [k, v] of Object.entries(req)) {
    if (!v) continue;
    if (k === "variables") for (let i = 1; i <= Math.min(Number(v) || 0, 20); i++) slots.push({ kind: "body", n: i, label: `{{${i}}}` });
    else if (k === "header_variable") slots.push({ kind: "header", n: 1, label: "Header {{1}}" });
    else if (k === "url_suffixes") for (let i = 1; i <= Math.min(Number(v) || 0, 2); i++) slots.push({ kind: "url", n: i, label: `Link ${i} ending` });
    else if (k === "coupon_code") slots.push({ kind: "coupon", n: 1, label: "Offer code" });
    else if (k !== "header_media_url") unknown.push(k);
  }
  const order = { body: 0, header: 1, url: 2, coupon: 3 };
  return { slots: slots.sort((a, b) => order[a.kind] - order[b.kind] || a.n - b.n), unknown };
}
function toTpl(t: RawTpl): WaTpl {
  const { slots, unknown } = slotsOf(t.send_requires ?? { variables: t.variables ?? 0 });
  const via = provider().name;
  const system = t.source === "flow" ? `a ${via} flow (edited in ${via})` : systemUse(t.name);
  const blocked = t.category === "AUTHENTICATION" ? "Authentication templates carry one-time codes: they are sent by the feature that makes the code."
    : t.source === "flow" ? `This template belongs to a ${via} flow.`
    : t.status !== "APPROVED" ? `It is ${STATUS_WORD[t.status] ?? t.status.toLowerCase()}${t.reason ? `: ${t.reason}` : ""}.`
    : unknown.length ? `It needs a value that can't be filled from here yet (${unknown.join(", ")}).` : null;
  return {
    id: t.id, name: t.name, language: t.language, category: t.category, status: t.status, reason: t.reason ?? null,
    header: t.header?.format ? { format: t.header.format, text: t.header.text ?? null, mediaUrl: t.header.media_url ?? t.header.url ?? null } : null,
    message: t.message ?? "", footer: t.footer ?? null,
    buttons: (t.buttons ?? []).map((b) => ({ type: b.type ?? "QUICK_REPLY", label: b.label ?? (b.type === "COPY_CODE" ? "Copy offer code" : ""), id: b.id ?? null, url: b.url ?? null, phone: b.phone ?? null })),
    variables: t.variables ?? 0, examples: t.examples ?? [], slots, source: t.source ?? null, createdAt: t.created_at ?? null, updatedAt: t.updated_at ?? null, system, blocked, welcome: null,
  };
}
type MediaRow = { name: string; language: string; format: string; media_url: string; voice: { seconds?: unknown; size?: unknown; poster?: unknown } | null };
/** What the engine itself knows about the templates: the header file of those submitted here, and which one is a welcome.
 *  A database fault costs only these extras, never the list (campaigns read it too). */
async function ownFacts(): Promise<{ media: Map<string, MediaRow>; welcome: Map<string, WelcomeLang> }> {
  try {
    const [m, w] = await Promise.all([
      query<MediaRow>("SELECT name, language, format, media_url, voice FROM wa_template_media"),
      query<{ lang: WelcomeLang; template_id: string }>("SELECT lang, template_id FROM wa_welcome_templates WHERE template_id IS NOT NULL"),
    ]);
    return { media: new Map(m.rows.map((r) => [`${r.name}|${r.language}`, r])), welcome: new Map(w.rows.map((r) => [r.template_id, r.lang])) };
  } catch (e) {
    if (!isMissing(e)) console.error("[wa templates] header files and welcome choice not read", e);
    return { media: new Map(), welcome: new Map() };
  }
}
const tCache = () => tenantCache("mkt.templates", () => ({ v: null as { at: number; list: WaTpl[] } | null }));
/** The next read asks the provider and the database again. */
export const forgetTemplates = () => { tCache().v = null; };
export async function listTemplates(maxAgeMs = 20_000): Promise<WaTpl[]> {
  const c = tCache();
  if (c.v && Date.now() - c.v.at < maxAgeMs) return c.v.list;
  const [raw, own] = await Promise.all([provider().listTemplates<RawTpl[]>({}, tenantId()), ownFacts()]);
  const list = (Array.isArray(raw) ? raw : []).filter((t) => t?.id && t.name).map(toTpl).map((t): WaTpl => {
    const m = own.media.get(`${t.name}|${t.language}`), welcome = own.welcome.get(t.id) ?? null;
    if (!m || !t.header || t.header.format !== m.format) return welcome ? { ...t, welcome } : t;
    const v = m.voice, seconds = Number(v?.seconds) || 0;
    return { ...t, welcome, header: { ...t.header, mediaUrl: m.media_url, ...(v && seconds > 0 ? { voice: { seconds, size: Number(v.size) || 0, poster: typeof v.poster === "string" ? v.poster : null } } : {}) } };
  });
  c.v = { at: Date.now(), list };
  return list;
}
/** The public https link of a template's header file as it was recorded at submit, or null (a template made elsewhere). */
export async function ownHeaderLink(t: Pick<WaTpl, "name" | "language">): Promise<string | null> {
  return (await query<{ media_url: string }>("SELECT media_url FROM wa_template_media WHERE name = $1 AND language = $2", [t.name, t.language])).rows[0]?.media_url ?? null;
}
// A provider's template id: letters, digits and a few separators, 60 characters at most (the columns that keep it).
const tplId = (id: unknown) => { const s = String(id ?? ""); if (!/^[\w.:-]{1,60}$/.test(s)) throw new Error("Pick a template."); return s; };
/** Asks WhatsApp for every template's latest status, then reads the list again. */
export async function refreshTemplates(): Promise<WaTpl[]> {
  await provider().refreshTemplates(tenantId());
  forgetTemplates();
  return listTemplates(0);
}
/** The other-language versions of a template: the same name, or the same name with another language ending (promo_ar / promo_en). */
export function siblingsOf(t: WaTpl, all: readonly WaTpl[]): WaTpl[] {
  const base = baseName(t.name, t.language);
  return all.filter((x) => x.id !== t.id && x.language.slice(0, 2) !== t.language.slice(0, 2) && x.category === t.category && x.slots.length === t.slots.length && baseName(x.name, x.language) === base);
}

export type SubmitResult = { ok: boolean; issues: Issue[][]; payloads: Record<string, unknown>[]; created: { id: string; name: string; language: string; status: string }[] };
/** Checks one or several drafts (a template and its other-language versions) with WhatsApp's rules; submits them only when
 *  `submit` is true and none has an error. With submit false it returns exactly what would be sent. */
export async function submitTemplates(input: TplDraft[], submit: boolean, by: string | null = null): Promise<SubmitResult> {
  // A voice-note header carries the public link of the video made here (waVoiceVideo.ts), whatever the browser sent.
  const site = brand().origin.replace(/\/$/, "");
  const drafts = input.map((d): TplDraft => (d.header.format === "VIDEO" && d.header.voice?.video?.url ? { ...d, header: { ...d.header, mediaUrl: `${site}${d.header.voice.video.url}` } } : d));
  const existing = await listTemplates(0);
  // safeguard: template rules (core/safeguards.ts mustPassTemplateRules is the throwing form of this check). Here every draft's
  // issues go back to the screen, and nothing is submitted while one of them blocks.
  const issues = drafts.map((d, i) => validateTemplate(d, [...existing, ...drafts.filter((_, j) => j !== i).map((x) => ({ name: x.name, language: x.language, category: x.category, message: x.body, footer: x.footer }))]));
  const payloads = drafts.map(toProviderTemplate);
  if (!submit || issues.some((x) => blocking(x).length)) return { ok: !issues.some((x) => blocking(x).length), issues, payloads, created: [] };
  // WhatsApp fetches the sample: the video must still be in storage before anything is submitted.
  for (const [i, d] of drafts.entries()) {
    const video = d.header.format === "VIDEO" ? d.header.voice?.video : undefined;
    if (!video) continue;
    const stored = await readMedia(video.url.slice(video.url.lastIndexOf("/") + 1));
    if (!stored || stored.data.subarray(4, 8).toString("latin1") !== "ftyp") {
      issues[i]!.push({ level: "error", field: "header", message: "The video of the voice note isn't in storage any more. Press “Make it again” under the voice note, then submit." });
      return { ok: false, issues, payloads, created: [] };
    }
  }
  const created: SubmitResult["created"] = [];
  for (const [i, p] of payloads.entries()) {
    const r = await provider().createTemplate<{ id?: string; status?: string; template?: { id?: string; status?: string } }>(p, tenantId());
    const id = r.id ?? r.template?.id ?? "";
    created.push({ id, name: String(p.name), language: String(p.language), status: r.status ?? r.template?.status ?? "PENDING" });
    // The template is at WhatsApp now: failing to remember its file must not look like a failed submit.
    await rememberHeaderFile(drafts[i]!, id, by).catch((e) => console.error("[wa templates] header file not recorded", p.name, e));
  }
  forgetTemplates();
  return { ok: true, issues, payloads, created };
}
/** Keeps the header file of a template just submitted: the link a send carries as header_media_url, and for a
 *  voice note what the preview shows (length, size, still picture) and what it was made from. */
async function rememberHeaderFile(d: TplDraft, templateId: string, by: string | null): Promise<void> {
  const h = d.header, url = (h.mediaUrl ?? "").trim();
  if (d.category === "AUTHENTICATION" || !["IMAGE", "VIDEO", "DOCUMENT"].includes(h.format) || !/^https:\/\/\S+$/.test(url)) return;
  const v = h.format === "VIDEO" && h.voice?.video ? h.voice : null;
  const voice = v?.video ? { seconds: v.video.seconds, size: v.video.size, poster: v.video.poster || null, audio: v.audio?.url ?? null, picture: v.picture.kind === "card" ? { kind: "card", line: v.picture.line } : { kind: "image", url: v.picture.url } } : null;
  await query(
    `INSERT INTO wa_template_media (name, language, template_id, format, media_url, voice, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (name, language) DO UPDATE SET template_id = EXCLUDED.template_id, format = EXCLUDED.format, media_url = EXCLUDED.media_url, voice = EXCLUDED.voice,
       created_by = EXCLUDED.created_by, created_at = now()`,
    [d.name, d.language, templateId || null, h.format, url.slice(0, 2100), voice ? JSON.stringify(voice) : null, by]);
}
export const ARABIC_KINDS = {
  standard: "simple, friendly Arabic understood across every Arab country (the default)",
  egyptian: "Egyptian Arabic as people in Cairo really write on WhatsApp",
  darija: "Moroccan Darija as people really write it: everyday spoken words in Arabic letters, the French loanwords Moroccans use (never the classical Arabic noun where a spoken word exists)",
  gulf: "Saudi / Gulf Arabic as people there write on WhatsApp",
} as const;
/** "Also create the Arabic version": the same template in another language, blanks and line breaks kept. A person reads it before it is submitted. */
export async function translateDraft(d: TplDraft, to: string, arabic: keyof typeof ARABIC_KINDS = "standard"): Promise<TplDraft> {
  const ai = aiConfig();
  if (!ai.apiKey) throw new Error("The AI isn't set up, so it can't translate. Write the translation yourself.");
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic({ apiKey: ai.apiKey, ...(ai.baseURL ? { baseURL: ai.baseURL } : {}), ...(ai.defaultHeaders ? { defaultHeaders: ai.defaultHeaders } : {}) });
  const model = ai.models.smart ?? DEFAULT_MODELS.smart, name = brand().name;
  const target = to.startsWith("ar") ? `Arabic: ${ARABIC_KINDS[arabic] ?? ARABIC_KINDS.standard}` : new Intl.DisplayNames(["en"], { type: "language" }).of(to.replace("_", "-")) ?? to;
  const src = { header: d.header.format === "TEXT" ? d.header.text ?? "" : "", header_example: d.header.example ?? "", body: d.body, examples: d.examples, footer: d.footer, buttons: d.buttons.map((b) => b.label) };
  const msg = await client.messages.create({
    model, max_tokens: 2500,
    system: `You translate a WhatsApp Business message template that ${name} sends to its contacts.
Target language: ${target}.
Answer ONLY a JSON object with the same keys as the input: header, header_example, body, examples (array), footer, buttons (array).
Rules:
- Keep every {{1}}, {{2}}… exactly as written, the same ones, each once per place; never at the very start or end of the body, never two side by side.
- Keep the line breaks, the emoji and the links. Keep "${name}", product names and menu paths (Settings > Payments) as they are written.
- Natural words a person would type on WhatsApp, not a literal translation. Add nothing the original doesn't say.
- examples: translate names and sample values into what a real one looks like in that language (a first name stays a first name).
- Limits: body 1024 characters, header 60, footer 60, each button 25. A button that stops the messages is "${to.startsWith("ar") ? "إيقاف الرسائل" : to.startsWith("fr") ? "Stop les messages" : to.startsWith("en") ? "Stop messages" : "Stop"}".
- An empty input stays empty.`,
    messages: [{ role: "user", content: JSON.stringify(src) }],
  });
  try { ai.onUsage?.({ feature: "template_translation", model, inputTokens: msg.usage.input_tokens, outputTokens: msg.usage.output_tokens }, tenantId()); } catch { /* the host's books never break a translation */ }
  const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  let j: Partial<typeof src>;
  try { j = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as Partial<typeof src>; } catch { throw new Error("The AI didn't return a usable translation. Try again, or write it yourself."); }
  const base = baseName(d.name, d.language);
  return { ...d, name: base ? `${base}_${to.slice(0, 2).toLowerCase()}`.slice(0, 512) : "", language: to,
    header: d.header.format === "TEXT" ? { ...d.header, text: String(j.header ?? ""), example: String(j.header_example ?? d.header.example ?? "") } : d.header,
    body: String(j.body ?? ""), examples: d.examples.map((e, i) => String(Array.isArray(j.examples) ? j.examples[i] ?? e : e)), footer: String(j.footer ?? ""),
    buttons: d.buttons.map((b, i) => ({ ...b, label: b.type === "COPY_CODE" ? b.label : String(Array.isArray(j.buttons) ? j.buttons[i] ?? b.label : b.label).slice(0, 25) })) };
}

export async function deleteTemplate(id: string): Promise<void> {
  const t = (await listTemplates(0)).find((x) => x.id === tplId(id));
  if (!t) throw new Error("That template is gone already.");
  if (t.system) throw new Error(`${brand().name} uses this template for ${t.system}. It can't be deleted here.`);
  if (t.welcome) throw new Error(`It is the ${t.welcome === "ar" ? "Arabic" : "English"} welcome. Choose another welcome first (Templates › Welcome message), then delete it.`);
  const used = (await query<{ what: string }>(
    `SELECT 'the automation "' || name || '"' AS what FROM wa_automations WHERE archived_at IS NULL AND enabled AND (template_id = $1 OR alt_templates::text LIKE '%' || $1 || '%')
     UNION ALL SELECT 'the campaign "' || name || '"' FROM wa_campaigns WHERE status IN ('scheduled', 'sending', 'paused') AND (template_id = $1 OR alt_templates::text LIKE '%' || $1 || '%') LIMIT 1`, [t.id])).rows[0];
  if (used) throw new Error(`${used.what} is using it. Turn that off or cancel it first.`);
  await provider().deleteTemplate(t.id, tenantId());
  forgetTemplates();
}

// ── Number health ────────────────────────────────────────────────────────────────────────────────────────────────────────────
type RawMsg = { id?: string; from: string; type?: string; text?: string | null; status?: string | null; error?: string | null; at: string };
type RawChat = { phone: string; name: string | null; last_message: { from: string; text: string | null; at: string } | null };
const msgsOf = (t: RawMsg[] | { messages?: RawMsg[] } | null) => (Array.isArray(t) ? t : t?.messages ?? []);
/** The connected number's quality and whether its last messages were delivered. A payment problem or a restriction on the WhatsApp
 *  account makes every template fail after the provider accepted it: this is how the screens (and the ticker) see it before a campaign. */
export async function numberHealth(maxAgeMs = 180_000): Promise<Health> {
  const s = await getSettings();
  if (s.health && Date.now() - Date.parse(s.health.at) < maxAgeMs) return s.health;
  const acc = await provider().getAccount<{ whatsapp?: { connected?: boolean; quality?: string | null } }>(tenantId()).catch(() => null);
  const chats = await provider().listConversations<RawChat[]>({ limit: 100 }, tenantId()).then((c) => (Array.isArray(c) ? c : []), () => [] as RawChat[]);
  const ours = chats.filter((c) => c.last_message?.from === "you").sort((a, b) => b.last_message!.at.localeCompare(a.last_message!.at)).slice(0, 8);
  const last: { status: string | null; error: string | null }[] = [];
  for (const c of ours) {
    const m = await provider().getMessages<RawMsg[] | { messages?: RawMsg[] }>({ phone: c.phone.replace(/\D/g, ""), limit: 3 }, tenantId()).then(msgsOf, () => [] as RawMsg[]);
    const x = [...m].reverse().find((y) => y.from === "you");
    if (x) last.push({ status: x.status ?? null, error: x.error ?? null });
  }
  const failed = last.filter((x) => x.status === "failed");
  const errs = new Map<string, number>();
  for (const f of failed) errs.set(f.error || "Failed", (errs.get(f.error || "Failed") ?? 0) + 1);
  const h: Health = { at: new Date().toISOString(), connected: !!acc?.whatsapp?.connected, quality: acc?.whatsapp?.quality ?? null, checked: last.length, failed: failed.length,
    errors: [...errs].map(([error, n]) => ({ error, n })).sort((a, b) => b.n - a.n), blocking: blockingProblem(last) };
  await query("UPDATE wa_mkt_settings SET health = $1, health_at = now() WHERE id = 1", [JSON.stringify(h)]);
  sCache().v = null;
  return h;
}

// ── Shared: template choice, values, counts ─────────────────────────────────────────────────────────────────────────────────
type Parent = { template_id: string | null; template_name: string | null; template_lang: string | null; template_category: string | null; alt_templates: unknown; variables: unknown; limits: unknown; audience: unknown };
const primaryOf = (p: Parent): (TplRef & { lang: string }) | null => (p.template_id && p.template_name && p.template_lang ? { id: p.template_id, name: p.template_name, lang: p.template_lang } : null);
/** The version for this person's language; English when theirs doesn't exist; else the main one. */
export function pickTemplate(primary: TplRef & { lang: string }, alts: Record<string, TplRef>, locale: string): TplRef & { lang: string } {
  const all = [primary, ...Object.entries(alts).map(([lang, t]) => ({ ...t, lang }))], want = locale.slice(0, 2).toLowerCase();
  return all.find((t) => t.lang.slice(0, 2) === want) ?? all.find((t) => t.lang.slice(0, 2) === "en") ?? primary;
}
/** The values a send needs, in the template's own order; null when one is empty. */
function valuesFor(p: Person, t: WaTpl, maps: VarMap[]): { args: { template_id: string; variables: string[]; [more: string]: unknown }; body: string; values: string[] } | null {
  const values = t.slots.map((_, i) => (maps[i] ? fieldValue(p, maps[i]!, t.language) : ""));
  if (values.some((v) => !v)) return null;
  const of = (kind: Slot["kind"]) => t.slots.flatMap((s, i) => (s.kind === kind ? [values[i]!] : []));
  const body = of("body"), header = of("header")[0], urls = of("url"), coupon = of("coupon")[0];
  return { values, body: fillVars(t.message, body),
    args: { template_id: t.id, variables: body, ...(header ? { header_variable: header } : {}), ...(urls.length ? { url_suffixes: urls.map((u) => encodeURIComponent(u)) } : {}), ...(coupon ? { coupon_code: coupon.slice(0, 15) } : {}) } };
}
/** Templates we sent this number in the last 24 h and 7 days (campaigns, automations, the welcome, notices), this row left out. */
async function recentTemplates(phone: string, exceptId: number): Promise<{ d1: number; d7: number }> {
  const r = (await query<{ d1: string; d7: string }>(
    `WITH x AS (
       SELECT coalesce(sent_at, claimed_at) AS at FROM wa_sends WHERE phone = $1 AND run = 0 AND kind <> 'test' AND id <> $2 AND status IN ('sending', 'sent', 'delivered', 'read')
       UNION ALL SELECT created_at FROM wa_welcomes WHERE phone = $1
       UNION ALL SELECT DISTINCT date_trunc('minute', w.sent_at) FROM wa_notices w WHERE w.sent_at > now() - interval '7 days' AND w.phone = $1)
     SELECT count(*) FILTER (WHERE at > now() - interval '24 hours')::text AS d1, count(*) FILTER (WHERE at > now() - interval '7 days')::text AS d7 FROM x`, [phone, exceptId])).rows[0];
  return { d1: Number(r?.d1 ?? 0), d7: Number(r?.d7 ?? 0) };
}
/** Different numbers that got a template from us in the last 24 h (WhatsApp's messaging limit counts people, not messages). */
async function people24h(): Promise<number> {
  const r = (await query<{ n: string }>(
    `SELECT count(DISTINCT phone)::text AS n FROM (
       SELECT phone FROM wa_sends WHERE run = 0 AND status IN ('sending', 'sent', 'delivered', 'read') AND coalesce(sent_at, claimed_at) > now() - interval '24 hours'
       UNION SELECT phone FROM wa_welcomes WHERE created_at > now() - interval '24 hours') z`)).rows[0];
  return Number(r?.n ?? 0);
}
/** Is their last message a stop word? Read live from the chat, so a stop tap nobody opened yet still counts. "unknown" = the provider
 *  didn't answer: the send waits (never send without this check). */
async function liveStop(phone: string): Promise<"stop" | "ok" | "unknown"> {
  try {
    const msgs = msgsOf(await provider().getMessages<RawMsg[] | { messages?: RawMsg[] }>({ phone, limit: 15 }, tenantId()));
    return lastMessageStop(msgs.map((m) => ({ fromUs: m.from === "you", text: m.text })));
  } catch (e) { return /^no chat with/i.test((e as Error).message ?? "") ? "ok" : "unknown"; }
}

// ── Stats ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Stats = { total: number; queued: number; sent: number; delivered: number; read: number; failed: number; skipped: number; cancelled: number; replies: number; stops: number; lastAt: string | null };
const NO_STATS: Stats = { total: 0, queued: 0, sent: 0, delivered: 0, read: 0, failed: 0, skipped: 0, cancelled: 0, replies: 0, stops: 0, lastAt: null };
const STATS_SQL = `count(*)::int AS total, count(*) FILTER (WHERE s.status IN ('queued', 'sending'))::int AS queued,
  count(*) FILTER (WHERE s.status IN ('sent', 'delivered', 'read'))::int AS sent, count(*) FILTER (WHERE s.status IN ('delivered', 'read'))::int AS delivered,
  count(*) FILTER (WHERE s.status = 'read')::int AS read, count(*) FILTER (WHERE s.status = 'failed')::int AS failed, count(*) FILTER (WHERE s.status = 'skipped')::int AS skipped,
  count(*) FILTER (WHERE s.status = 'cancelled')::int AS cancelled, count(s.replied_at)::int AS replies,
  count(*) FILTER (WHERE s.run = 0 AND s.sent_at IS NOT NULL AND EXISTS (SELECT 1 FROM wa_optouts o WHERE o.phone = s.phone AND o.created_at > s.sent_at AND o.created_at < s.sent_at + interval '7 days'))::int AS stops,
  max(s.sent_at) AS last_at`;
type StatsRow = Omit<Stats, "lastAt"> & { last_at: Date | null };
const toStats = (r: StatsRow | undefined): Stats => (r ? { total: r.total, queued: r.queued, sent: r.sent, delivered: r.delivered, read: r.read, failed: r.failed, skipped: r.skipped, cancelled: r.cancelled, replies: r.replies, stops: r.stops, lastAt: r.last_at?.toISOString() ?? null } : NO_STATS);

// ── Automations ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
type AutoRow = Parent & { id: number; name: string; trigger: unknown; enabled: boolean; rehearsal: boolean; run: number; enabled_at: Date | null; enabled_by: string | null; seeded_at: Date | null;
  paused_reason: string | null; last_run_at: Date | null; last_error: string | null; created_by: string | null; created_at: Date; updated_at: Date };
const AUTO_COLS = "id::int AS id, name, template_id, template_name, template_lang, template_category, alt_templates, trigger, audience, variables, limits, enabled, rehearsal, run, enabled_at, enabled_by, seeded_at, paused_reason, last_run_at, last_error, created_by, created_at, updated_at";
export type AutomationView = {
  id: number; name: string; template: { id: string; name: string; lang: string; category: string }; alts: Record<string, TplRef>; trigger: Trigger; audience: Audience; variables: VarMap[]; limits: Limits;
  enabled: boolean; rehearsal: boolean; /** The number of its last rehearsal (wa_sends.run), 0 when it never had one. */ run: number; enabledAt: string | null; enabledBy: string | null; pausedReason: string | null;
  lastRunAt: string | null; lastError: string | null; createdAt: string; stats: Stats; rehearsalStats: Stats | null;
};
const autoView = (r: AutoRow, stats: Stats, rehearsalStats: Stats | null): AutomationView => ({
  id: r.id, name: r.name, template: { id: r.template_id!, name: r.template_name!, lang: r.template_lang!, category: r.template_category! }, alts: cleanAlts(r.alt_templates),
  trigger: cleanTrigger(r.trigger) ?? { type: "signup", delay: 1440 }, audience: cleanAudience(r.audience), variables: Array.isArray(r.variables) ? (r.variables as VarMap[]) : [], limits: cleanLimits(r.limits),
  enabled: r.enabled, rehearsal: r.rehearsal, run: r.run, enabledAt: r.enabled_at?.toISOString() ?? null, enabledBy: r.enabled_by, pausedReason: r.paused_reason, lastRunAt: r.last_run_at?.toISOString() ?? null,
  lastError: r.last_error, createdAt: r.created_at.toISOString(), stats, rehearsalStats,
});
export async function listAutomations(): Promise<AutomationView[]> {
  const rows = (await query<AutoRow>(`SELECT ${AUTO_COLS} FROM wa_automations WHERE archived_at IS NULL ORDER BY created_at DESC`)).rows;
  if (!rows.length) return [];
  const st = (await query<StatsRow & { automation_id: number; run: number }>(
    `SELECT s.automation_id::int AS automation_id, s.run, ${STATS_SQL} FROM wa_sends s WHERE s.automation_id = ANY($1::bigint[]) GROUP BY 1, 2`, [rows.map((r) => r.id)])).rows;
  return rows.map((r) => autoView(r, toStats(st.find((x) => x.automation_id === r.id && x.run === 0)), r.rehearsal || r.run > 0 ? toStats(st.find((x) => x.automation_id === r.id && x.run === r.run && r.run > 0)) : null));
}

/** What a screen posts: name, templateId, languages (false = this language only), audience, variables, limits, plus trigger or schedule. */
type Draft = Record<string, unknown>;
/** The template a draft points to, its other-language versions (when asked for) and its blanks. */
async function resolveDraft(d: Draft) {
  const all = await listTemplates(), t = all.find((x) => x.id === tplId(d.templateId));
  if (!t) throw new Error("That template no longer exists. Pick another one.");
  if (t.category !== "MARKETING" && t.category !== "UTILITY") throw new Error(t.blocked ?? "This template can't be used here.");
  const alts = d.languages === false ? {} : Object.fromEntries(siblingsOf(t, all).filter((x) => x.status === "APPROVED" && !x.blocked).map((x) => [x.language, { id: x.id, name: x.name }]));
  const name = String(d.name ?? "").trim().slice(0, 120);
  if (!name) throw new Error("Give it a name.");
  return { t, all, alts, name, audience: cleanAudience(d.audience), variables: cleanVars(d.variables, t.slots.length), limits: cleanLimits(d.limits) };
}
/** Blanks that would stay empty for everyone, and blanks that may be empty for some. */
function variableProblems(t: WaTpl, maps: VarMap[], langs: string[]): { fatal: string[]; soft: string[] } {
  const fatal: string[] = [], soft: string[] = [];
  t.slots.forEach((s, i) => {
    const m = maps[i];
    if (!m || (m.field === "text" && !m.text)) fatal.push(`Choose what goes in ${s.label}.`);
    else if (["first_name", "full_name", "store_name", "store_link", "country"].includes(m.field) && langs.some((l) => !(m.fallback?.[l] ?? m.fallback?.[l.slice(0, 2)])))
      soft.push(`${s.label} has no fallback: people with no value there are skipped.`);
  });
  return { fatal, soft };
}

export async function saveAutomation(raw: Draft, by: string): Promise<number> {
  const d = await resolveDraft(raw), trigger = cleanTrigger(raw.trigger);
  if (!trigger) throw new Error(raw && (raw.trigger as { type?: string })?.type === "date" ? "Pick the date and time." : "Pick when it is sent.");
  const args = [d.name, d.t.id, d.t.name, d.t.language, d.t.category, JSON.stringify(d.alts), JSON.stringify(trigger), JSON.stringify(d.audience), JSON.stringify(d.variables), JSON.stringify(d.limits)];
  if (raw.id) {
    // Changing a rule while it runs would change who gets what mid-flight: it is edited while off.
    const r = await query(
      `UPDATE wa_automations SET name = $2, template_id = $3, template_name = $4, template_lang = $5, template_category = $6, alt_templates = $7, trigger = $8, audience = $9, variables = $10, limits = $11, updated_at = now()
        WHERE id = $1 AND archived_at IS NULL AND NOT enabled`, [Number(raw.id), ...args]);
    if (!r.rowCount) throw new Error("Turn the automation off before changing it.");
    return Number(raw.id);
  }
  return (await query<{ id: number }>(
    `INSERT INTO wa_automations (name, template_id, template_name, template_lang, template_category, alt_templates, trigger, audience, variables, limits, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id::int AS id`, [...args, by])).rows[0]!.id;
}
/** On: only after everything it needs is in place. Rehearsal = it runs for real but writes instead of sending. */
export async function toggleAutomation(id: number, on: boolean, rehearsal: boolean, by: string): Promise<void> {
  if (!on) {
    await query("UPDATE wa_automations SET enabled = false, rehearsal = false, seeded_at = NULL, updated_at = now() WHERE id = $1", [id]);
    await query("DELETE FROM wa_automation_state WHERE automation_id = $1", [id]);
    // What was waiting for its hour is dropped: turning it on again starts from that moment.
    await query("UPDATE wa_sends SET status = 'cancelled', reason = 'cancelled' WHERE automation_id = $1 AND status = 'queued'", [id]);
    return;
  }
  const a = (await query<AutoRow>(`SELECT ${AUTO_COLS} FROM wa_automations WHERE id = $1 AND archived_at IS NULL`, [id])).rows[0];
  if (!a) throw new Error("That automation is gone.");
  const all = await listTemplates(0), t = all.find((x) => x.id === a.template_id), alts = cleanAlts(a.alt_templates), trigger = cleanTrigger(a.trigger);
  if (!t) throw new Error("Its template no longer exists.");
  if (t.blocked) throw new Error(`${t.name} can't be sent yet. ${t.blocked}`);
  for (const [lang, ref] of Object.entries(alts)) { const x = all.find((y) => y.id === ref.id); if (!x || x.blocked) throw new Error(`The ${lang} version (${ref.name}) can't be sent${x?.blocked ? `: ${x.blocked}` : "."} Save the automation again to drop it.`); }
  if (!trigger) throw new Error("Pick when it is sent.");
  if (trigger.type === "date" && Date.parse(trigger.at!) < Date.now()) throw new Error("That date has passed. Pick a later one.");
  const bad = variableProblems(t, cleanVars(a.variables, t.slots.length), [t.language, ...Object.keys(alts)]).fatal[0];
  if (bad) throw new Error(bad);
  const may = automationOnDecision({ rehearsal, health: rehearsal ? { blocking: null } : await numberHealth() });
  if (!may.ok) throw new Error(may.message);
  await query("DELETE FROM wa_automation_state WHERE automation_id = $1", [id]);
  await query(`UPDATE wa_automations SET enabled = true, rehearsal = $2, run = run + $3, enabled_at = now(), enabled_by = $4, seeded_at = NULL, paused_reason = NULL, last_error = NULL, updated_at = now() WHERE id = $1`,
    [id, rehearsal, rehearsal ? 1 : 0, by]);
}
export async function archiveAutomation(id: number): Promise<void> {
  await toggleAutomation(id, false, false, "");
  await query("UPDATE wa_automations SET archived_at = now() WHERE id = $1", [id]);
}

export type AutomationPreview = { count: number; matched: number; total: number; excluded: Partial<Record<Reason, number>>; /** In the audience and the trigger's condition holds now. */ holds: number;
  /** Time triggers: would fire in the next 7 days if it were turned on now. */ next7d: number | null; sample: SamplePerson[]; problems: string[]; notes: string[]; state: boolean };
export async function previewAutomation(raw: Draft): Promise<AutomationPreview> {
  const d = await resolveDraft({ ...raw, name: raw.name || "preview" }), s = await getSettings(5000), trigger = cleanTrigger(raw.trigger), e = effective(d.limits, defaultsOf(s));
  // The frequency cap is judged when each message is due, not today: someone welcomed this morning can still get tomorrow's message.
  const a = await buildAudience(d.audience, { category: d.t.category as "MARKETING" | "UTILITY", templateNames: [d.t.name, ...Object.values(d.alts).map((x) => x.name)], limits: { ...e, capDay: 1e9, capWeek: 1e9 } });
  const now = Date.now(), def = trigger ? triggerDef(trigger.type) : null;
  const holding = trigger ? a.recipients.filter((p) => triggerHolds(p, trigger)) : [];
  const next7d = trigger && def && def.kind !== "state" ? holding.filter((p) => { const b = triggerBase(p, trigger); const at = b ? b.at + trigger.delay * MIN : NaN; return at >= now && at <= now + 7 * DAY; }).length : null;
  const v = variableProblems(d.t, d.variables, [d.t.language, ...Object.keys(d.alts)]);
  return { count: a.recipients.length, matched: a.matched, total: a.total, excluded: a.excluded, holds: holding.length, next7d, sample: a.recipients.slice(0, 6).map(samplePerson),
    problems: [...(d.t.blocked ? [`${d.t.name}: ${d.t.blocked}`] : []), ...(trigger ? [] : ["Pick when it is sent."]), ...v.fatal], notes: v.soft, state: def?.kind === "state" };
}

// What the tickers remember between two calls, per tenant: one sweep of each kind at a time, and when each slower job last ran.
const ticker = () => tenantCache("mkt.ticker", () => ({ evaluating: false, sending: false, idleUntil: 0, tracking: false, lastContacts: 0, lastAutos: 0, lastHealth: 0 }));
/** Every minute (sweepWaTracking calls it): who reached their trigger moment → one queued row each. */
export async function evaluateAutomations(): Promise<void> {
  const tk = ticker();
  if (tk.evaluating) return;
  tk.evaluating = true;
  try {
    const autos = (await query<AutoRow>(`SELECT ${AUTO_COLS} FROM wa_automations WHERE enabled AND archived_at IS NULL ORDER BY id`)).rows;
    if (!autos.length) return;
    const [people, s, all] = [await loadPeople(30_000), await getSettings(5000), await listTemplates(60_000)];
    for (const a of autos) {
      try { await evaluateOne(a, people, s, all); await query("UPDATE wa_automations SET last_run_at = now(), last_error = NULL WHERE id = $1", [a.id]); }
      catch (e) { console.error("[wa automation]", a.id, e); await query("UPDATE wa_automations SET last_run_at = now(), last_error = $2 WHERE id = $1", [a.id, String((e as Error).message).slice(0, 300)]).catch(() => {}); }
    }
  } finally { tk.evaluating = false; }
}
async function evaluateOne(a: AutoRow, people: Person[], s: MktSettings, all: WaTpl[]) {
  const trigger = cleanTrigger(a.trigger), primary = primaryOf(a);
  if (!trigger || !primary || !a.enabled_at) return;
  const def = triggerDef(trigger.type), audience = cleanAudience(a.audience), e = effective(cleanLimits(a.limits), defaultsOf(s)), alts = cleanAlts(a.alt_templates);
  const now = Date.now(), since = a.enabled_at.getTime(), run = a.rehearsal ? a.run : 0, delay = trigger.delay * MIN;
  const base = people.filter((p) => p.phone && !p.duplicate && !p.suspended && (audience.team || !p.team) && matchAudience(p, audience, now, brand().timezone) && triggerHolds(p, trigger));
  let due: { p: Person; at: number; key: string }[];
  if (def.kind === "state") {
    // People already in the state when it was turned on are noted and never messaged for it; the others count from when they entered.
    const st = new Map((await query<{ phone: string; since: Date; backlog: boolean }>("SELECT phone, since, backlog FROM wa_automation_state WHERE automation_id = $1", [a.id])).rows.map((r) => [r.phone, r]));
    const inState = new Set(base.map((p) => p.phone!)), entered = base.filter((p) => !st.has(p.phone!)).map((p) => p.phone!), left = [...st.keys()].filter((ph) => !inState.has(ph));
    if (entered.length) await query("INSERT INTO wa_automation_state (automation_id, phone, backlog) SELECT $1, unnest($2::text[]), $3 ON CONFLICT DO NOTHING", [a.id, entered, !a.seeded_at]);
    if (left.length) await query("DELETE FROM wa_automation_state WHERE automation_id = $1 AND phone = ANY($2::text[])", [a.id, left]);
    if (!a.seeded_at) await query("UPDATE wa_automations SET seeded_at = now() WHERE id = $1", [a.id]);
    due = base.flatMap((p) => { const x = st.get(p.phone!); const at = x ? x.since.getTime() + delay : NaN; return x && !x.backlog && at <= now ? [{ p, at, key: `since:${x.since.toISOString().slice(0, 19)}` }] : []; });
  } else {
    due = base.flatMap((p) => { const b = triggerBase(p, trigger); const at = b ? b.at + delay : NaN; return b && at <= now && at >= since && now - at <= TRIGGER_TTL_MS ? [{ p, at, key: b.key }] : []; });
  }
  if (!due.length) return;
  const used = e.maxPerDay
    ? Number((await query<{ n: string }>("SELECT count(*)::text AS n FROM wa_sends WHERE automation_id = $1 AND run = $2 AND status <> 'skipped' AND created_at > now() - interval '24 hours'", [a.id, run])).rows[0]?.n ?? 0)
    : 0;
  let budget = automationBudget(e.maxPerDay, used);
  for (const d of due.sort((x, y) => x.at - y.at)) {
    if (budget <= 0) break;
    const ref = pickTemplate(primary, alts, d.p.locale), t = all.find((x) => x.id === ref.id);
    // safeguard: never twice. One row per automation, number, trigger moment and run (the unique index wa_sends_automation_uq).
    const ins = await query(
      `INSERT INTO wa_sends (kind, automation_id, occurrence, run, phone, account_id, template_id, template_name, language, category, due_at, expires_at)
       VALUES ('automation', $1, $2, $3, $4, $5, $6, $7, $8, $9, now(), $10) ON CONFLICT (automation_id, phone, occurrence, run) WHERE automation_id IS NOT NULL DO NOTHING`,
      [a.id, e.repeatable ? d.key.slice(0, 80) : "once", run, d.p.phone, d.p.accountId, ref.id, ref.name, t?.language ?? ref.lang, a.template_category, new Date(d.at + TRIGGER_TTL_MS)]);
    if (ins.rowCount) budget--;
  }
}

// ── Campaigns ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type CampRow = Parent & { id: number; name: string; status: string; schedule: unknown; rehearsal: boolean; run: number; rehearsed_at: Date | null; start_at: Date | null; excluded: Partial<Record<Reason, number>> | null;
  test_sent_at: Date | null; test_sent_by: string | null; confirmed_at: Date | null; confirmed_by: string | null; started_at: Date | null; finished_at: Date | null; paused_reason: string | null;
  created_by: string | null; created_at: Date; updated_at: Date };
const CAMP_COLS = "id::int AS id, name, status, template_id, template_name, template_lang, template_category, alt_templates, audience, variables, schedule, limits, rehearsal, run, rehearsed_at, start_at, excluded, test_sent_at, test_sent_by, confirmed_at, confirmed_by, started_at, finished_at, paused_reason, created_by, created_at, updated_at";
export type CampaignStatus = "draft" | "scheduled" | "sending" | "paused" | "done" | "cancelled";
export type CampaignView = {
  id: number; name: string; status: CampaignStatus; template: { id: string; name: string; lang: string; category: string } | null; alts: Record<string, TplRef>;
  audience: Audience; variables: VarMap[]; schedule: Schedule; limits: Limits; rehearsal: boolean; /** The number of its last rehearsal, 0 when none. */ run: number; rehearsedAt: string | null; startAt: string | null;
  excluded: Partial<Record<Reason, number>> | null;
  testSentAt: string | null; confirmedAt: string | null; confirmedBy: string | null; startedAt: string | null; finishedAt: string | null; pausedReason: string | null; createdBy: string | null; createdAt: string;
  stats: Stats; rehearsalStats: Stats | null;
};
const iso = (d: Date | null) => d?.toISOString() ?? null;
const campView = (r: CampRow, stats: Stats, rehearsalStats: Stats | null): CampaignView => ({
  id: r.id, name: r.name, status: r.status as CampaignStatus, template: r.template_id ? { id: r.template_id, name: r.template_name ?? "", lang: r.template_lang ?? "en", category: r.template_category ?? "MARKETING" } : null,
  alts: cleanAlts(r.alt_templates), audience: cleanAudience(r.audience), variables: Array.isArray(r.variables) ? (r.variables as VarMap[]) : [], schedule: cleanSchedule(r.schedule), limits: cleanLimits(r.limits),
  rehearsal: r.rehearsal, run: r.run, rehearsedAt: iso(r.rehearsed_at), startAt: iso(r.start_at), excluded: r.excluded, testSentAt: iso(r.test_sent_at), confirmedAt: iso(r.confirmed_at), confirmedBy: r.confirmed_by,
  startedAt: iso(r.started_at), finishedAt: iso(r.finished_at), pausedReason: r.paused_reason, createdBy: r.created_by, createdAt: r.created_at.toISOString(), stats, rehearsalStats,
});
async function campStats(ids: number[]) {
  return ids.length ? (await query<StatsRow & { campaign_id: number; run: number }>(`SELECT s.campaign_id::int AS campaign_id, s.run, ${STATS_SQL} FROM wa_sends s WHERE s.campaign_id = ANY($1::bigint[]) GROUP BY 1, 2`, [ids])).rows : [];
}
export async function listCampaigns(): Promise<CampaignView[]> {
  const rows = (await query<CampRow>(`SELECT ${CAMP_COLS} FROM wa_campaigns WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 200`)).rows;
  const st = await campStats(rows.map((r) => r.id));
  return rows.map((r) => campView(r, toStats(st.find((x) => x.campaign_id === r.id && x.run === 0)), r.run > 0 ? toStats(st.find((x) => x.campaign_id === r.id && x.run === r.run)) : null));
}
async function campRow(id: number): Promise<CampRow> {
  const r = (await query<CampRow>(`SELECT ${CAMP_COLS} FROM wa_campaigns WHERE id = $1 AND archived_at IS NULL`, [id])).rows[0];
  if (!r) throw new Error("That campaign is gone.");
  return r;
}
export async function getCampaign(id: number): Promise<CampaignView> {
  const r = await campRow(id), st = await campStats([id]);
  return campView(r, toStats(st.find((x) => x.run === 0)), r.run > 0 ? toStats(st.find((x) => x.run === r.run)) : null);
}
export type RecipientRow = { id: number; phone: string; name: string | null; status: string; reason: string | null; error: string | null; language: string; template: string; body: string | null;
  dueAt: string; sentAt: string | null; deliveredAt: string | null; readAt: string | null; repliedAt: string | null; stopped: boolean };
/** One page of a campaign's (or an automation's) results. `run` > 0 = that rehearsal. */
export async function recipients(of: { campaignId?: number; automationId?: number }, run: number, status: string | null, offset: number): Promise<{ rows: RecipientRow[]; more: boolean }> {
  const groups: Record<string, string[]> = { queued: ["queued", "sending"], sent: ["sent", "delivered", "read"], delivered: ["delivered", "read"], read: ["read"], failed: ["failed"], skipped: ["skipped", "cancelled"] };
  const st = status && groups[status] ? groups[status]! : null;
  const r = (await query<{ id: number; phone: string; account_id: string | null; status: string; reason: string | null; error: string | null; language: string; template_name: string; body: string | null;
    due_at: Date; sent_at: Date | null; delivered_at: Date | null; read_at: Date | null; replied_at: Date | null; stopped: boolean }>(
    `SELECT s.id::int AS id, s.phone, s.account_id, s.status, s.reason, s.error, s.language, s.template_name, s.body, s.due_at, s.sent_at, s.delivered_at, s.read_at, s.replied_at,
            EXISTS (SELECT 1 FROM wa_optouts o WHERE o.phone = s.phone) AS stopped
       FROM wa_sends s
      WHERE ${of.campaignId ? "s.campaign_id" : "s.automation_id"} = $1 AND s.run = $2 AND ($3::text[] IS NULL OR s.status = ANY($3::text[]))
      ORDER BY coalesce(s.sent_at, s.failed_at, s.claimed_at, s.due_at) DESC, s.id DESC LIMIT 51 OFFSET $4`, [of.campaignId ?? of.automationId ?? 0, run, st, Math.max(0, offset)])).rows;
  // The names are the host's: a contact list that can't be read costs the names, not the results.
  const names = r.length ? new Map((await loadPeople(60_000).catch(() => [])).map((p) => [p.accountId, p.name])) : new Map<string, string>();
  return { more: r.length > 50, rows: r.slice(0, 50).map((x) => ({ id: x.id, phone: x.phone, name: (x.account_id ? names.get(x.account_id) : null) || null, status: x.status, reason: x.reason, error: x.error,
    language: x.language, template: x.template_name, body: x.body, dueAt: x.due_at.toISOString(), sentAt: iso(x.sent_at), deliveredAt: iso(x.delivered_at), readAt: iso(x.read_at), repliedAt: iso(x.replied_at), stopped: x.stopped })) };
}

export async function saveCampaign(raw: Draft, by: string): Promise<number> {
  const name = String(raw.name ?? "").trim().slice(0, 120);
  if (!name) throw new Error("Give the campaign a name.");
  // A draft may still have no template: it is kept as it is and completed later.
  const d = raw.templateId ? await resolveDraft(raw) : null;
  const args = [name, d?.t.id ?? null, d?.t.name ?? null, d?.t.language ?? null, d?.t.category ?? null, JSON.stringify(d?.alts ?? {}), JSON.stringify(cleanAudience(raw.audience)),
    JSON.stringify(d?.variables ?? []), JSON.stringify(cleanSchedule(raw.schedule)), JSON.stringify(cleanLimits(raw.limits))];
  if (raw.id) {
    const r = await query(
      `UPDATE wa_campaigns SET name = $2, template_id = $3, template_name = $4, template_lang = $5, template_category = $6, alt_templates = $7, audience = $8, variables = $9, schedule = $10, limits = $11, updated_at = now()
        WHERE id = $1 AND status = 'draft' AND archived_at IS NULL`, [Number(raw.id), ...args]);
    if (!r.rowCount) throw new Error("Only a draft can be changed.");
    return Number(raw.id);
  }
  return (await query<{ id: number }>(
    `INSERT INTO wa_campaigns (name, template_id, template_name, template_lang, template_category, alt_templates, audience, variables, schedule, limits, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id::int AS id`, [...args, by])).rows[0]!.id;
}

export type PreviewMessage = { person: SamplePerson; template: string; language: string; header: WaTpl["header"]; body: string; footer: string | null; buttons: WaTpl["buttons"] };
export type CampaignPreview = {
  count: number; matched: number; total: number; excluded: Partial<Record<Reason, number>>; cost: Cost; category: string;
  byCountry: { code: string; n: number }[]; byLanguage: { lang: string; template: string; n: number }[]; messages: PreviewMessage[];
  /** Nobody gets a value for a blank: can't be sent. */ problems: string[]; notes: string[]; noValue: number;
  dailyCap: number; days: number; limits: Effective; health: Health | null;
};
/** Everything the review step shows, worked out by the code that will send. Nothing is written. */
export async function previewCampaign(raw: Draft): Promise<CampaignPreview> {
  const d = await resolveDraft({ ...raw, name: raw.name || "preview" }), s = await getSettings(5000), e = effective(d.limits, defaultsOf(s));
  const cat = d.t.category as "MARKETING" | "UTILITY", primary = { id: d.t.id, name: d.t.name, lang: d.t.language };
  const a = await buildAudience(d.audience, { category: cat, templateNames: [d.t.name, ...Object.values(d.alts).map((x) => x.name)], limits: e });
  const byLang = new Map<string, { lang: string; template: string; n: number }>(), byCountry = new Map<string, number>(), messages: PreviewMessage[] = [];
  let noValue = 0;
  for (const p of a.recipients) {
    const ref = pickTemplate(primary, d.alts, p.locale), t = d.all.find((x) => x.id === ref.id) ?? d.t, v = valuesFor(p, t, d.variables);
    if (!v) { noValue++; continue; }
    byLang.set(t.id, { lang: t.language, template: t.name, n: (byLang.get(t.id)?.n ?? 0) + 1 });
    byCountry.set(p.country ?? "??", (byCountry.get(p.country ?? "??") ?? 0) + 1);
    // One real example per language version.
    if (!messages.some((m) => m.template === t.name) && messages.length < 4) messages.push({ person: samplePerson(p), template: t.name, language: t.language, header: t.header, body: v.body, footer: t.footer, buttons: t.buttons });
  }
  const v = variableProblems(d.t, d.variables, [d.t.language, ...Object.keys(d.alts)]), count = a.recipients.length - noValue;
  const sched = cleanSchedule(raw.schedule);
  return {
    count, matched: a.matched, total: a.total, excluded: a.excluded, cost: estimateCost(a.recipients, cat, s.rates), category: cat,
    byCountry: [...byCountry].sort((x, y) => y[1] - x[1]).map(([code, n]) => ({ code, n })), byLanguage: [...byLang.values()].sort((x, y) => y.n - x.n), messages, noValue,
    problems: [...(d.t.blocked ? [`${d.t.name} can't be sent. ${d.t.blocked}`] : []), ...v.fatal, ...(sched.mode === "at" && sched.at && Date.parse(sched.at) < Date.now() - 5 * MIN ? ["The date you picked has passed."] : []),
      ...(count === 0 && !v.fatal.length ? ["Nobody would get it with these filters."] : [])],
    notes: [...v.soft, ...(cat === "MARKETING" && !d.t.buttons.some((b) => b.id === "stop" || isStopText(b.label)) ? ["This template has no Stop button. People who can't stop the messages report the number instead."] : [])],
    dailyCap: s.dailyCap, days: Math.max(1, Math.ceil(count / s.dailyCap)), limits: e, health: s.health,
  };
}

const shuffle = <T,>(a: T[]) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j]!, b[i]!]; } return b; };
/** The admin confirmed: the recipients are written (one row each, never two) and the campaign starts, or waits for its hour.
 *  `expect` = the number the review showed: a bigger audience than what was approved is refused. */
export async function confirmCampaign(id: number, opts: { rehearsal: boolean; expect: number | null }, by: string): Promise<{ status: string; recipients: number }> {
  const c = await campRow(id);
  if (c.status !== "draft") throw new Error("This campaign has already been confirmed.");
  const primary = primaryOf(c);
  if (!primary) throw new Error("Pick a template first.");
  const s = await getSettings(), all = await listTemplates(0), main = all.find((t) => t.id === primary.id), alts = cleanAlts(c.alt_templates);
  if (!main) throw new Error("Its template no longer exists.");
  if (main.blocked) throw new Error(`${main.name} can't be sent. ${main.blocked}`);
  const usable = Object.fromEntries(Object.entries(alts).filter(([, r]) => { const t = all.find((x) => x.id === r.id); return t && !t.blocked; }));
  const maps = cleanVars(c.variables, main.slots.length), e = effective(cleanLimits(c.limits), defaultsOf(s)), cat = main.category as "MARKETING" | "UTILITY";
  const bad = variableProblems(main, maps, [main.language]).fatal[0];
  if (bad) throw new Error(bad);
  // safeguard: the confirm (core/safeguards.ts confirmDecision). A real send needs: sending not paused, the number connected,
  // no account problem; a rehearsal needs none of them. The number is asked only for a real send that isn't paused already.
  const health = opts.rehearsal || s.paused ? { connected: true, blocking: null } : await numberHealth(60_000);
  const decide = (recipients: number, expect: number | null, now: number) =>
    confirmDecision({ status: c.status, rehearsal: opts.rehearsal, expect, recipients, paused: s.paused, health, schedule: cleanSchedule(c.schedule) }, now);
  const early = decide(1, null, Date.now());
  if (!early.ok) throw new Error(early.message);
  forgetPeople();
  const a = await buildAudience(cleanAudience(c.audience), { category: cat, templateNames: [main.name, ...Object.values(usable).map((x) => x.name)], limits: e }, 0);
  const picked = a.recipients.flatMap((p) => { const ref = pickTemplate(primary, usable, p.locale), t = all.find((x) => x.id === ref.id) ?? main; return valuesFor(p, t, maps) ? [{ p, t }] : []; });
  // … then: somebody is left, not more people than the review showed (`expect`), and when and how fast it starts.
  const now = Date.now(), plan = decide(picked.length, opts.expect, now);
  if (!plan.ok) throw new Error(plan.message);
  const start = plan.startAt, step = plan.stepMs, status = plan.status;
  // One row per number (the unique index refuses a second one anyway).
  const rows = uniqueSends(
    shuffle(picked).map(({ p, t }, i) => ({ phone: p.phone!, account_id: p.accountId, template_id: t.id, template_name: t.name, language: t.language, due_at: new Date(start + Math.round(i * step)).toISOString() })),
    (r) => sendKey({ campaignId: id, run: 0, phone: r.phone }));
  const excluded = { ...a.excluded, ...(a.recipients.length - picked.length ? { missing_variable: a.recipients.length - picked.length } : {}) };
  return withAdminGate(async (tx) => {
    // The status moves first, in the same transaction as the rows: a second click finds no draft and writes nothing.
    const up = await tx.query<{ run: number }>(
      `UPDATE wa_campaigns SET status = $2, rehearsal = $3, run = run + $4, start_at = $5, excluded = $6, confirmed_at = now(), confirmed_by = $7, started_at = CASE WHEN $2 = 'sending' THEN now() END,
              finished_at = NULL, paused_reason = NULL, paused_at = NULL, alt_templates = $8, updated_at = now() WHERE id = $1 AND status = 'draft' RETURNING run`,
      [id, status, opts.rehearsal, opts.rehearsal ? 1 : 0, new Date(start), JSON.stringify(excluded), by, JSON.stringify(usable)]);
    if (!up.rowCount) throw new Error("This campaign has already been confirmed.");
    // safeguard: never twice. One row per campaign, number and run (the unique index wa_sends_campaign_uq).
    const ins = await tx.query(
      `INSERT INTO wa_sends (kind, campaign_id, run, phone, account_id, template_id, template_name, language, category, due_at)
       SELECT 'campaign', $1, $2, x.phone, x.account_id, x.template_id, x.template_name, x.language, $3, x.due_at
         FROM jsonb_to_recordset($4::jsonb) AS x(phone text, account_id text, template_id text, template_name text, language text, due_at timestamptz)
       ON CONFLICT (campaign_id, phone, run) WHERE campaign_id IS NOT NULL DO NOTHING`, [id, opts.rehearsal ? up.rows[0]!.run : 0, cat, JSON.stringify(rows)]);
    return { status, recipients: ins.rowCount ?? 0 };
  });
}
export async function campaignAction(id: number, action: "pause" | "resume" | "cancel" | "archive", by: string): Promise<void> {
  if (action === "pause") {
    const r = await query("UPDATE wa_campaigns SET status = 'paused', paused_reason = $2, paused_at = now(), updated_at = now() WHERE id = $1 AND status IN ('sending', 'scheduled') AND NOT rehearsal", [id, `Paused by ${by}`]);
    if (!r.rowCount) throw new Error("Only a campaign that is sending or scheduled can be paused.");
  } else if (action === "resume") {
    const r = await query(
      `UPDATE wa_campaigns SET status = CASE WHEN start_at > now() THEN 'scheduled' ELSE 'sending' END, started_at = coalesce(started_at, CASE WHEN start_at > now() THEN NULL ELSE now() END),
              paused_reason = NULL, paused_at = NULL, updated_at = now() WHERE id = $1 AND status = 'paused'`, [id]);
    if (!r.rowCount) throw new Error("Only a paused campaign can be resumed.");
  } else if (action === "cancel") {
    const r = await query("UPDATE wa_campaigns SET status = CASE WHEN rehearsal THEN 'draft' ELSE 'cancelled' END, rehearsal = false, finished_at = now(), paused_reason = NULL, updated_at = now() WHERE id = $1 AND status IN ('sending', 'scheduled', 'paused')", [id]);
    if (!r.rowCount) throw new Error("This campaign isn't running.");
    await query("UPDATE wa_sends SET status = 'cancelled', reason = 'cancelled' WHERE campaign_id = $1 AND status = 'queued'", [id]);
  } else {
    const r = await query("UPDATE wa_campaigns SET archived_at = now() WHERE id = $1 AND status IN ('draft', 'done', 'cancelled')", [id]);
    if (!r.rowCount) throw new Error("Cancel the campaign before removing it.");
  }
}
export async function duplicateCampaign(id: number, by: string): Promise<number> {
  return (await query<{ id: number }>(
    `INSERT INTO wa_campaigns (name, template_id, template_name, template_lang, template_category, alt_templates, audience, variables, schedule, limits, created_by)
     SELECT left(name, 110) || ' (copy)', template_id, template_name, template_lang, template_category, alt_templates, audience, variables, '{"mode": "now"}'::jsonb, limits, $2 FROM wa_campaigns WHERE id = $1 RETURNING id::int AS id`, [id, by])).rows[0]?.id ?? 0;
}

/** "Send test to me": the campaign's message to the admin's own WhatsApp number, the one on their own contact in the host's
 *  list (`admin.accountId` = that contact's id). Never to a number typed in the browser. Stop = silence applies to the team too. */
export async function sendCampaignTest(id: number, admin: { accountId: string; email: string }): Promise<{ to: string; template: string }> {
  const c = await campRow(id), primary = primaryOf(c);
  if (!primary) throw new Error("Pick a template first.");
  const all = await listTemplates(0), people = await loadPeople(0), me = people.find((p) => p.accountId === admin.accountId);
  const phone = me?.phone;
  if (!me || !phone) throw new Error("Your own account has no WhatsApp number here. Add yours to your account, then send the test.");
  if ((await isStopped(phone)) || (await liveStop(phone)) === "stop") throw new Error("Your own number asked to stop messages, so it gets nothing.");
  const ref = pickTemplate(primary, cleanAlts(c.alt_templates), me.locale), t = all.find((x) => x.id === ref.id);
  if (!t) throw new Error("Its template no longer exists.");
  if (t.blocked) throw new Error(`${t.name} can't be sent. ${t.blocked}`);
  const v = valuesFor(me, t, cleanVars(c.variables, t.slots.length));
  if (!v) throw new Error("A blank has no value for your own account. Add a fallback, then send the test.");
  const row = (await query<{ id: number }>(
    `INSERT INTO wa_sends (kind, occurrence, phone, account_id, template_id, template_name, language, category, variables, body, status, claimed_at)
     VALUES ('test', $1, $2, $3, $4, $5, $6, $7, $8, $9, 'sending', now()) RETURNING id::int AS id`,
    [`campaign:${id}`, phone, admin.accountId, t.id, t.name, t.language, t.category, JSON.stringify(v.values), v.body])).rows[0]!;
  try {
    const r = await provider().sendTemplate<{ id?: string; wa_message_id?: string }>({ to: phone, ...v.args }, tenantId());
    await query("UPDATE wa_sends SET status = 'sent', sent_at = now(), message_id = $2, wa_message_id = $3, next_check_at = now() + interval '30 seconds' WHERE id = $1", [row.id, r?.id ?? null, r?.wa_message_id ?? null]);
  } catch (e) {
    await query("UPDATE wa_sends SET status = 'failed', failed_at = now(), error = $2, reason = $3 WHERE id = $1", [row.id, String((e as Error).message).slice(0, 500), classifyError((e as Error).message).reason]);
    throw new Error(`WhatsApp refused the test: ${(e as Error).message}`);
  }
  await query("UPDATE wa_campaigns SET test_sent_at = now(), test_sent_by = $2 WHERE id = $1", [id, admin.email]);
  return { to: phone, template: t.name };
}

// ── The sender (ticker) ──────────────────────────────────────────────────────────────────────────────────────────────────────
type SendRow = { id: number; kind: string; campaign_id: number | null; automation_id: number | null; run: number; phone: string; account_id: string | null; template_id: string; category: "MARKETING" | "UTILITY"; expires_at: Date | null };
// safeguard: rehearsals. The rows a campaign / automation works on right now carry its rehearsal's number, or 0 for the real
// thing (core/safeguards.ts liveRun); a paused, cancelled or archived parent has no live row.
const LIVE = `((s.campaign_id IS NOT NULL AND c.status = 'sending' AND c.archived_at IS NULL AND s.run = CASE WHEN c.rehearsal THEN c.run ELSE 0 END)
            OR (s.automation_id IS NOT NULL AND a.enabled AND a.archived_at IS NULL AND s.run = CASE WHEN a.rehearsal THEN a.run ELSE 0 END))`;
async function nextRow(rehearsal: boolean): Promise<SendRow | null> {
  return (await query<SendRow>(
    `SELECT s.id::int AS id, s.kind, s.campaign_id::int AS campaign_id, s.automation_id::int AS automation_id, s.run, s.phone, s.account_id, s.template_id, s.category, s.expires_at
       FROM wa_sends s LEFT JOIN wa_campaigns c ON c.id = s.campaign_id LEFT JOIN wa_automations a ON a.id = s.automation_id
      WHERE s.status = 'queued' AND s.due_at <= now() AND (s.run > 0) = $1 AND ${LIVE} ORDER BY s.due_at, s.id LIMIT 1`, [rehearsal])).rows[0] ?? null;
}
const stillLive = async (id: number) => !!(await query(`SELECT 1 FROM wa_sends s LEFT JOIN wa_campaigns c ON c.id = s.campaign_id LEFT JOIN wa_automations a ON a.id = s.automation_id WHERE s.id = $1 AND s.status = 'sending' AND ${LIVE}`, [id])).rowCount;

/** Every second, from the host's ticker. Rehearsal rows first (nothing leaves, so no throttle), then at most one real message per throttle
 *  period. With nothing waiting it looks again every 5 seconds only. */
export async function sweepWaSends(): Promise<void> {
  const tk = ticker();
  if (tk.sending || !whatssyConnected() || Date.now() < tk.idleUntil) return;
  tk.sending = true;
  try {
    if (!(await query("SELECT 1 FROM wa_sends WHERE status = 'queued' AND due_at <= now() LIMIT 1")).rowCount) { tk.idleUntil = Date.now() + 5000; return; }
    for (let i = 0; i < 2; i++) { const r = await nextRow(true); if (!r) break; await processSend(r); }
    const s = await getSettings(2000);
    if (s.paused) return;
    const free = (await query("SELECT 1 FROM wa_mkt_settings WHERE id = 1 AND (last_send_at IS NULL OR last_send_at <= now() - make_interval(secs => $1::numeric / 1000))", [s.throttleMs])).rowCount;
    if (!free) return;
    const r = await nextRow(false);
    if (r) await processSend(r);
  } catch (e) { if (!isMissing(e)) console.error("[wa sends]", e); tk.idleUntil = Date.now() + 5000; } finally { tk.sending = false; }
}

// safeguard: the last look before one message leaves. core/safeguards.ts sendDecision() is this same list of checks, in this
// order, as one pure function (the tests run it). Here each check reads what it needs only when the ones before it passed, so
// a row that is skipped early costs no further query and no call to the provider.
async function processSend(row: SendRow): Promise<void> {
  // Claimed first: whatever happens next, this row is never picked a second time.
  if (!(await query("UPDATE wa_sends SET status = 'sending', claimed_at = now() WHERE id = $1 AND status = 'queued'", [row.id])).rowCount) return;
  const rehearsal = row.run > 0;
  // Once the message was handed to the provider the row is never queued again, whatever fails after.
  let handed = false;
  const skip = (reason: Reason, error: string | null = null) => query("UPDATE wa_sends SET status = 'skipped', reason = $2, error = $3 WHERE id = $1 AND status = 'sending'", [row.id, reason, error?.slice(0, 500) ?? null]);
  const later = (ms: number) => query("UPDATE wa_sends SET status = 'queued', claimed_at = NULL, due_at = now() + make_interval(secs => $2::numeric / 1000) WHERE id = $1 AND status = 'sending'", [row.id, Math.max(1000, Math.round(ms))]);
  try {
    const parent = row.campaign_id
      ? (await query<Parent & { trigger: null }>("SELECT template_id, template_name, template_lang, template_category, alt_templates, variables, limits, audience, NULL AS trigger FROM wa_campaigns WHERE id = $1", [row.campaign_id])).rows[0]
      : (await query<Parent & { trigger: unknown }>("SELECT template_id, template_name, template_lang, template_category, alt_templates, variables, limits, audience, trigger FROM wa_automations WHERE id = $1", [row.automation_id])).rows[0];
    if (!parent) { await skip("cancelled"); return; }
    const s = await getSettings(2000), e = effective(cleanLimits(parent.limits), defaultsOf(s)), audience = cleanAudience(parent.audience), now = Date.now();
    if (row.expires_at && row.expires_at.getTime() < now) { await skip("expired"); return; }
    // The person today, not as they were when the campaign was confirmed.
    const p = (await loadPeople(20_000)).find((x) => x.accountId === row.account_id);
    if (!p || p.phone !== row.phone) { await skip("number_changed"); return; }
    if (p.duplicate) { await skip("duplicate"); return; }
    if (p.suspended) { await skip("suspended"); return; }
    if (p.team && !audience.team) { await skip("team"); return; }
    if (p.stopped || (await isStopped(row.phone))) { await skip("stopped"); return; }
    if (row.category === "MARKETING" && p.phoneCountry === "US") { await skip("us_marketing"); return; }
    if (row.automation_id) {
      const trigger = cleanTrigger(parent.trigger);
      if (!trigger || !matchAudience(p, audience, now, brand().timezone) || !triggerHolds(p, trigger)) { await skip("no_longer"); return; }
    }
    // The template: still there, still approved.
    const all = await listTemplates(60_000), t = all.find((x) => x.id === row.template_id);
    if (!t || t.blocked) { await stopParent(row, `${t?.name ?? "The template"} can't be sent any more. ${t?.blocked ?? "It was deleted."}`); await later(10 * MIN); return; }
    const names = [parent.template_name ?? t.name, ...Object.values(cleanAlts(parent.alt_templates)).map((x) => x.name)];
    const got = (await gotTemplate(names, row.id)).get(row.phone);
    if (alreadyGot(got, e, now)) { await skip("already_got"); return; }
    const recent = await recentTemplates(row.phone, row.id);
    if (overFrequencyCap(recent, e)) {
      // A campaign doesn't trail for days; an automation waits for room until its trigger is too old.
      if (row.campaign_id) await skip("contacted_recently"); else await later(30 * MIN);
      return;
    }
    const hours = sendingHours(p.zones, e, now);
    if (!hours.open) {
      // Up to 90 seconds at random on top, so a held-back crowd doesn't leave in the same second.
      if (hours.nextAt === null) await skip("expired"); else await later(hours.nextAt - now + Math.random() * 90_000);
      return;
    }
    if (e.maxPerDay) {
      const n = Number((await query<{ n: string }>(
        `SELECT count(*)::text AS n FROM wa_sends WHERE ${row.campaign_id ? "campaign_id" : "automation_id"} = $1 AND run = $2 AND id <> $3 AND status IN ('sending', 'sent', 'delivered', 'read') AND coalesce(sent_at, claimed_at) > now() - interval '24 hours'`,
        [row.campaign_id ?? row.automation_id, row.run, row.id])).rows[0]?.n ?? 0);
      if (n >= e.maxPerDay) { await later(15 * MIN); return; }
    }
    if (!rehearsal && (await people24h()) >= s.dailyCap) { await later(15 * MIN); return; }
    const v = valuesFor(p, t, cleanVars(parent.variables, t.slots.length));
    if (!v) { await skip("missing_variable"); return; }
    // Their last message, read live: a stop tap that nobody opened yet.
    const stop = await liveStop(row.phone);
    if (stop === "unknown") { await later(5 * MIN); return; }
    if (stop === "stop") { await markStopped(row.phone, "button"); forgetPeople(); await skip("stopped"); return; }
    if (rehearsal) {
      await query("UPDATE wa_sends SET status = 'sent', sent_at = now(), variables = $2, body = $3 WHERE id = $1 AND status = 'sending'", [row.id, JSON.stringify(v.values), v.body]);
      return;
    }
    // safeguard: pacing (core/safeguards.ts throttleFree is the same test in memory; the claim must be one atomic UPDATE).
    // The throttle's slot (one sender at a time, whatever the number of processes), then a last look: paused or cancelled meanwhile?
    const slot = await query("UPDATE wa_mkt_settings SET last_send_at = now() WHERE id = 1 AND NOT paused AND (last_send_at IS NULL OR last_send_at <= now() - make_interval(secs => $1::numeric / 1000))", [s.throttleMs]);
    if (!slot.rowCount || !(await stillLive(row.id))) { await later(1000); return; }
    let res: { id?: string; wa_message_id?: string } | null;
    handed = true;
    try { res = await provider().sendTemplate<{ id?: string; wa_message_id?: string }>({ to: row.phone, ...v.args }, tenantId()); }
    catch (err) {
      const msg = String((err as Error).message ?? err), timeout = (err as Error).name === "TimeoutError" || (err as Error).name === "AbortError" || /timed? ?out|aborted|fetch failed|network/i.test(msg);
      // No answer: it may have left. Never retried.
      await query("UPDATE wa_sends SET status = 'failed', failed_at = now(), error = $2, reason = $3, variables = $4, body = $5 WHERE id = $1",
        [row.id, msg.slice(0, 500), timeout ? "interrupted" : classifyError(msg).reason, JSON.stringify(v.values), v.body]);
      if (!timeout) await afterFailure(row, msg);
      return;
    }
    await query("UPDATE wa_sends SET status = 'sent', sent_at = now(), message_id = $2, wa_message_id = $3, variables = $4, body = $5, next_check_at = now() + interval '30 seconds' WHERE id = $1",
      [row.id, res?.id ?? null, res?.wa_message_id ?? null, JSON.stringify(v.values), v.body]);
  } catch (e) {
    console.error("[wa sends] row", row.id, e);
    // Nothing was handed over yet: try again in a while. After the hand-over the row stays claimed and is closed as interrupted.
    if (!handed) await later(5 * MIN).catch(() => {});
  }
}

/** A campaign is paused, an automation turned off, with the reason on screen and in the team's inbox. */
async function stopParent(row: Pick<SendRow, "campaign_id" | "automation_id">, reason: string) {
  if (row.campaign_id) {
    const r = await query<{ name: string }>("UPDATE wa_campaigns SET status = 'paused', paused_reason = $2, paused_at = now(), updated_at = now() WHERE id = $1 AND status = 'sending' RETURNING name", [row.campaign_id, reason.slice(0, 300)]);
    if (r.rows[0]) await notify(`campaign:${row.campaign_id}:${Date.now()}`, `WhatsApp campaign paused · ${r.rows[0].name}`, [["Campaign", r.rows[0].name], ["Why", reason], ["What now", "Look at it in Admin › WhatsApp › Campaigns, then resume or cancel."]]);
  } else if (row.automation_id) {
    const r = await query<{ name: string }>("UPDATE wa_automations SET enabled = false, paused_reason = $2, updated_at = now() WHERE id = $1 AND enabled RETURNING name", [row.automation_id, reason.slice(0, 300)]);
    if (r.rows[0]) await notify(`automation:${row.automation_id}:${Date.now()}`, `WhatsApp automation turned off · ${r.rows[0].name}`, [["Automation", r.rows[0].name], ["Why", reason], ["What now", "Look at it in Admin › WhatsApp › Templates, then turn it on again."]]);
  }
}
async function pauseEverything(reason: string) {
  if (await setPaused(true, reason, "system"))
    await notify(`all:${Date.now()}`, "WhatsApp sending paused", [["Why", reason], ["What stopped", "Every campaign and automation. Chats, the welcome and notices are not part of this switch."], ["What now", "Fix the cause, then resume in Admin › WhatsApp › Limits."]]);
}
/** After a refusal (at once, or seen later in the delivery status): the person, the template, or the whole account?
 *  The verdict is core/safeguards.ts afterFailureDecision(); only the count it needs is read. */
async function afterFailure(row: Pick<SendRow, "id" | "campaign_id" | "automation_id" | "phone" | "run">, error: string) {
  if (row.run > 0) return;
  const c = classifyError(error), s = await getSettings(2000);
  let accountFailures30m = 0, recent: { failed: number; n: number } | null = null;
  if (c.level === "account") {
    // One refusal can be a blip; three in half an hour is the account.
    accountFailures30m = Number((await query<{ n: string }>("SELECT count(*)::text AS n FROM wa_sends WHERE run = 0 AND status = 'failed' AND reason = 'account' AND failed_at > now() - interval '30 minutes'")).rows[0]?.n ?? 0);
  } else if (c.level !== "template") {
    const col = row.campaign_id ? "campaign_id" : row.automation_id ? "automation_id" : null;
    if (col) recent = (await query<{ failed: number; n: number }>(
      `SELECT count(*) FILTER (WHERE status = 'failed')::int AS failed, count(*)::int AS n FROM (
         SELECT status FROM wa_sends WHERE ${col} = $1 AND run = 0 AND status IN ('sent', 'delivered', 'read', 'failed') ORDER BY coalesce(failed_at, sent_at) DESC NULLS LAST LIMIT $2) z`, [row.campaign_id ?? row.automation_id, s.failWindow])).rows[0] ?? null;
  }
  const v = afterFailureDecision({ error, rehearsal: false, accountFailures30m, recent, failStopPct: s.failStopPct });
  if (v.markStopped) { await markStopped(row.phone, "button"); forgetPeople(); }
  if (v.do === "stop_parent") await stopParent(row, v.reason);
  else if (v.do === "pause_everything") await pauseEverything(v.reason);
}

// ── Tracking (ticker, every 20 s) ────────────────────────────────────────────────────────────────────────────────────────────
const RECHECK_S = [120, 600, 3600, 21_600, 86_400, 172_800];
export async function sweepWaTracking(): Promise<void> {
  const tk = ticker();
  if (tk.tracking || !whatssyConnected()) return;
  tk.tracking = true;
  try {
    const now = Date.now();
    if (now - tk.lastContacts > 60_000) { tk.lastContacts = now; await syncContacts(); }
    // Their first message after ours, within 3 days: a reply.
    await query(
      `UPDATE wa_sends s SET replied_at = x.at FROM (
         SELECT c.phone, greatest(c.last_in_at, h.handled_at) AS at FROM wa_contacts c LEFT JOIN wa_ai_chats h ON h.phone = c.phone
         UNION SELECT h.phone, h.handled_at FROM wa_ai_chats h WHERE h.handled_at IS NOT NULL) x
        WHERE x.phone = s.phone AND s.run = 0 AND s.replied_at IS NULL AND s.sent_at > now() - interval '3 days' AND x.at > s.sent_at`);
    await checkStatuses();
    // A claimed row that never finished (a restart mid-send): closed, never sent again.
    await query("UPDATE wa_sends SET status = 'failed', failed_at = now(), reason = 'interrupted', error = 'Interrupted before WhatsApp answered' WHERE status = 'sending' AND claimed_at < now() - interval '10 minutes'");
    await query("UPDATE wa_campaigns SET status = 'sending', started_at = coalesce(started_at, now()), updated_at = now() WHERE status = 'scheduled' AND start_at <= now() AND archived_at IS NULL");
    // Finished: every row has an outcome. A rehearsal goes back to draft with its results.
    await query(
      `UPDATE wa_campaigns c SET status = CASE WHEN c.rehearsal THEN 'draft' ELSE 'done' END, rehearsed_at = CASE WHEN c.rehearsal THEN now() ELSE c.rehearsed_at END,
              finished_at = CASE WHEN c.rehearsal THEN NULL ELSE now() END, rehearsal = false, updated_at = now()
        WHERE c.status = 'sending' AND NOT EXISTS (SELECT 1 FROM wa_sends s WHERE s.campaign_id = c.id AND s.run = CASE WHEN c.rehearsal THEN c.run ELSE 0 END AND s.status IN ('queued', 'sending'))`);
    if (now - tk.lastAutos > 60_000) { tk.lastAutos = now; await evaluateAutomations(); }
    if (now - tk.lastHealth > 5 * MIN && (await anythingLive())) { tk.lastHealth = now; await watchHealth(); }
  } catch (e) { if (!isMissing(e)) console.error("[wa tracking]", e); } finally { tk.tracking = false; }
}
const anythingLive = async () => !!(await query("SELECT 1 FROM wa_campaigns WHERE status = 'sending' AND NOT rehearsal UNION ALL SELECT 1 FROM wa_automations WHERE enabled AND NOT rehearsal AND archived_at IS NULL LIMIT 1")).rowCount;

/** The provider's chat list → wa_contacts (who wrote last, and when). A stop word as the chat's last message is recorded at once. */
async function syncContacts() {
  const raw = await provider().listConversations<RawChat[]>({ limit: 100 }, tenantId());
  const chats = (Array.isArray(raw) ? raw : []).filter((c) => c.last_message && /^[1-9]\d{6,14}$/.test(c.phone.replace(/\D/g, "")));
  if (!chats.length) return;
  for (const c of chats) if (c.last_message!.from !== "you" && isStopText(c.last_message!.text)) await markStopped(c.phone.replace(/\D/g, ""), "button");
  const rows = chats.map((c) => ({ phone: c.phone.replace(/\D/g, ""), name: c.name?.slice(0, 200) ?? null, in_at: c.last_message!.from !== "you" ? c.last_message!.at : null, out_at: c.last_message!.from === "you" ? c.last_message!.at : null }));
  await query(
    `INSERT INTO wa_contacts (phone, name, first_in_at, last_in_at, last_out_at)
     SELECT x.phone, x.name, x.in_at, x.in_at, x.out_at FROM jsonb_to_recordset($1::jsonb) AS x(phone text, name text, in_at timestamptz, out_at timestamptz)
     ON CONFLICT (phone) DO UPDATE SET name = coalesce(EXCLUDED.name, wa_contacts.name), first_in_at = coalesce(wa_contacts.first_in_at, EXCLUDED.first_in_at),
       last_in_at = greatest(wa_contacts.last_in_at, EXCLUDED.last_in_at), last_out_at = greatest(wa_contacts.last_out_at, EXCLUDED.last_out_at), updated_at = now()
     WHERE wa_contacts.last_in_at IS DISTINCT FROM greatest(wa_contacts.last_in_at, EXCLUDED.last_in_at) OR wa_contacts.last_out_at IS DISTINCT FROM greatest(wa_contacts.last_out_at, EXCLUDED.last_out_at)`,
    [JSON.stringify(rows)]);
}
/** Delivered? Read? Refused after all? Asked a few times over two days, then left. */
async function checkStatuses() {
  const due = (await query<{ id: number; message_id: string; status: string; checks: number; campaign_id: number | null; automation_id: number | null; phone: string; run: number }>(
    "SELECT id::int AS id, message_id, status, checks, campaign_id::int AS campaign_id, automation_id::int AS automation_id, phone, run FROM wa_sends WHERE next_check_at <= now() AND message_id IS NOT NULL ORDER BY next_check_at LIMIT 8")).rows;
  for (const d of due) {
    const next = RECHECK_S[d.checks];
    try {
      const r = await provider().getMessageStatus<{ status?: string; error?: string | null; message?: { status?: string; error?: string | null } }>({ id: d.message_id }, tenantId());
      const status = r?.status ?? r?.message?.status ?? null, error = r?.error ?? r?.message?.error ?? null;
      if (status === "failed") {
        await query("UPDATE wa_sends SET status = 'failed', failed_at = now(), error = $2, reason = $3, next_check_at = NULL, checks = checks + 1 WHERE id = $1", [d.id, (error ?? "Failed").slice(0, 500), classifyError(error).reason]);
        await afterFailure(d, error ?? "Failed");
      } else {
        const final = status === "read";
        await query(
          `UPDATE wa_sends SET status = CASE WHEN $2 IN ('delivered', 'read') THEN $2 ELSE status END, delivered_at = CASE WHEN $2 IN ('delivered', 'read') THEN coalesce(delivered_at, now()) ELSE delivered_at END,
                  read_at = CASE WHEN $2 = 'read' THEN coalesce(read_at, now()) ELSE read_at END, checks = checks + 1,
                  next_check_at = CASE WHEN $3 OR $4::int IS NULL THEN NULL ELSE now() + make_interval(secs => $4::int) END WHERE id = $1 AND status IN ('sent', 'delivered')`,
          [d.id, status ?? "", final, next ?? null]);
      }
    } catch (e) {
      // "Message not found" will not change; anything else is asked again later.
      const gone = /not found/i.test((e as Error).message ?? "");
      await query("UPDATE wa_sends SET checks = checks + 1, next_check_at = CASE WHEN $2 OR $3::int IS NULL THEN NULL ELSE now() + make_interval(secs => $3::int) END WHERE id = $1", [d.id, gone, next ?? null]);
    }
  }
}
/** While something is sending: a quality drop or an account problem pauses everything before more messages go. */
async function watchHealth() {
  const before = (await getSettings()).health, h = await numberHealth(0);
  const why = healthPause(before, h);
  if (why) await pauseEverything(why);
}

// ── One screen's worth ───────────────────────────────────────────────────────────────────────────────────────────────────────
export type Overview = { connected: boolean; settings: MktSettings; sendingNow: number; automationsOn: number; scheduled: number; queue: number; sentToday: number; people24h: number };
export async function overview(): Promise<Overview> {
  const [settings, n, p] = await Promise.all([getSettings(), query<{ sending: number; scheduled: number; autos: number; queue: number; today: number }>(
    `SELECT (SELECT count(*)::int FROM wa_campaigns WHERE status = 'sending' AND archived_at IS NULL) AS sending, (SELECT count(*)::int FROM wa_campaigns WHERE status = 'scheduled' AND archived_at IS NULL) AS scheduled,
            (SELECT count(*)::int FROM wa_automations WHERE enabled AND archived_at IS NULL) AS autos, (SELECT count(*)::int FROM wa_sends WHERE status = 'queued' AND run = 0) AS queue,
            (SELECT count(*)::int FROM wa_sends WHERE run = 0 AND kind <> 'test' AND sent_at > now() - interval '24 hours') AS today`).then((r) => r.rows[0]!), people24h()]);
  return { connected: whatssyConnected(), settings, sendingNow: n.sending, automationsOn: n.autos, scheduled: n.scheduled, queue: n.queue, sentToday: n.today, people24h: p };
}
