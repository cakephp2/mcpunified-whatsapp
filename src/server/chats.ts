// The chats of the business number, the stop list and the welcome. Provider-neutral: every call goes through the host's
// WhatsApp provider (provider.ts), every "who is this number" question through the host's contacts (contacts.ts).
//
// 1. Chats: read live from the provider, each number matched to the host's contact card, replies sent from the admin screens.
// 2. Stop = silence (table wa_optouts): a number that tapped a "Stop messages" button, wrote a stop word, or that the team
//    marked, is never written to again: not by the team, not by the AI, not by a campaign, not by the welcome. It is checked
//    here, on the server, before every send.
// 3. The welcome: the first message to a new contact (sendWelcome). A typed number isn't proven, so it must not be usable to
//    spam strangers from the business number: one welcome per number, ever (table wa_welcomes), a daily cap for all welcomes
//    together, a daily cap per network the number was typed from, and never to a stopped number. Which templates are tried,
//    in which order: core/welcomeRules.ts (pure, with its unit check). "One contact per number" is the host's own rule: it
//    saves the number on its side and calls sendWelcome only for a contact's first number.
import { brand, contacts, host, limitedDb, provider, query, tenantId } from "./host";
import { WaRefused, type WaRawChat, type WaRawMessage } from "./provider";
import { aiSentTexts, aiStatus } from "./whatsappAi";
import { chatCountry, routeFor } from "../core/agentRules.ts";
import { listAgents } from "./waAgents";
import { WELCOME_LANGS, runWelcome, welcomeSteps, type WelcomeLang, type WelcomePick } from "../core/welcomeRules.ts";
import { WELCOME_DAILY_CAP, WELCOME_PER_IP, canSendAnything, isStopText, mayWelcome, stopRefusal } from "../core/safeguards.ts";

export { isStopText };
/** false = the provider has no key / isn't set up: nothing is sent and the admin sees "not connected". */
export const waConnected = () => provider().connected(tenantId());
/** The first name of waConnected (the first provider was Whatssy). */
export const whatssyConnected = waConnected;
const digits = (p: string) => String(p ?? "").replace(/\D/g, "");

// ── Stop list ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function stoppedSet(): Promise<Set<string>> {
  return new Set((await query<{ phone: string }>("SELECT phone FROM wa_optouts")).rows.map((r) => r.phone));
}
export async function isStopped(phone: string) {
  return !!(await query("SELECT 1 FROM wa_optouts WHERE phone = $1", [digits(phone)])).rowCount;
}
export async function markStopped(phone: string, how: "button" | "text" | "team", by: string | null = null) {
  await query("INSERT INTO wa_optouts (phone, how, by_email) VALUES ($1, $2, $3) ON CONFLICT (phone) DO NOTHING", [digits(phone), how, by]);
}
export async function unmarkStopped(phone: string) {
  return !!(await query("DELETE FROM wa_optouts WHERE phone = $1", [digits(phone)])).rowCount;
}

// ── Welcome ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The host's settings of the welcome (WaHost.welcome). Everything is optional: with none, the welcome is the built-in
 *  template of the contact's language when WhatsApp approves it, then the provider's welcome flow when it has flows. */
export type WaWelcomeConfig = {
  /** The names of the built-in welcome templates on the business number, per language. Default account_active_en / _ar.
   *  Each has two blanks: {{1}} the first name, {{2}} the email. */
  templates?: Partial<Record<WelcomeLang, string>>;
  /** The id of an older template per language, tried when the built-in one is refused or not approved ({{1}} first name). */
  fallbackTemplateIds?: Partial<Record<WelcomeLang, string>>;
  /** The provider flow tried last: its id, or false for no flow at all. Default: the provider's own welcome flow. */
  flow?: string | false;
  /** Welcomes a day, all numbers together. Default 200. */
  dailyCap?: number;
  /** Welcomes a day from one network (IP). Default 5. */
  perNetwork?: number;
};
const cap = (v: number | undefined, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : d);
/** The welcome settings with their defaults filled in. */
export function welcomeConfig() {
  const c = host().welcome ?? {};
  const name = (lang: WelcomeLang) => c.templates?.[lang]?.trim() || WELCOME_LANGS.find((l) => l.lang === lang)!.builtin;
  return {
    templates: { en: name("en"), ar: name("ar") } as Record<WelcomeLang, string>,
    fallbackTemplateIds: { en: c.fallbackTemplateIds?.en?.trim() || undefined, ar: c.fallbackTemplateIds?.ar?.trim() || undefined } as Record<WelcomeLang, string | undefined>,
    flow: typeof c.flow === "string" && c.flow.trim() ? c.flow.trim() : undefined,
    useFlow: c.flow !== false && typeof provider().triggerFlow === "function",
    dailyCap: cap(c.dailyCap, WELCOME_DAILY_CAP), perNetwork: cap(c.perNetwork, WELCOME_PER_IP),
  };
}

/** The template an admin chose as this language's welcome, or null: nothing is chosen, or the choice can't be read (the table
 *  is missing, a database fault). Null always means the built-in welcome, so a problem here never costs a contact their welcome. */
export async function welcomePick(lang: WelcomeLang): Promise<WelcomePick | null> {
  try {
    const r = (await query<{ template_id: string; template_name: string; template_lang: string; header_format: string | null; media_url: string | null }>(
      "SELECT template_id, template_name, template_lang, header_format, media_url FROM wa_welcome_templates WHERE lang = $1 AND template_id IS NOT NULL", [lang])).rows[0];
    return r ? { templateId: r.template_id, name: r.template_name, language: r.template_lang, headerFormat: r.header_format, mediaUrl: r.media_url } : null;
  } catch (e) {
    if ((e as { code?: string }).code !== "42P01") console.error("[wa welcome] the chosen template couldn't be read", e);
    return null;
  }
}

export type WelcomeArgs = {
  /** The host's own id of the contact (kept beside the number in wa_welcomes). */ contactId: string;
  /** The number they gave, any format. */ phone: string;
  /** Their language ("ar-SA", "en"): Arabic gets the Arabic welcome, everything else the English one. */ locale: string;
  /** The network the number was typed from (limits one person creating contacts to message many phones). */ ip: string | null;
  /** Their first name and email, for the template's two blanks. Default: the contact's card (contacts().cards). */ firstName?: string; email?: string;
};
/** Sends the welcome to a new contact's number: call it when a contact gives a WhatsApp number for the first time. It never
 *  throws and never blocks the save: the returned promise resolves when the welcome left or was skipped. */
export function sendWelcome(a: WelcomeArgs): Promise<void> {
  return (async () => {
    if (!waConnected()) return;
    const to = digits(a.phone), cfg = welcomeConfig();
    // Stop = silence, before anything else. The other three checks of mayWelcome are made where they can't be raced: the
    // per-network count by the rate limiter (it counts the try even when refused later), then the daily cap and "once per
    // number" in one INSERT.
    if (!mayWelcome({ stopped: await isStopped(to), alreadyWelcomed: false, sentToday: 0, sentFromIpToday: 0 }, { daily: cfg.dailyCap, perNetwork: cfg.perNetwork }).ok) return;
    if (a.ip && (await limitedDb(`wa-welcome-ip:${a.ip}`, cfg.perNetwork, 86_400_000))) { console.warn("[wa welcome] skipped: too many from one network", a.contactId); return; }
    const claimed = (await query(
      `INSERT INTO wa_welcomes (phone, account_id) SELECT $1, $2 WHERE (SELECT count(*) FROM wa_welcomes WHERE created_at > now() - interval '1 day') < $3
       ON CONFLICT (phone) DO NOTHING`, [to, a.contactId, cfg.dailyCap])).rowCount;
    if (!claimed) { console.warn("[wa welcome] skipped: number already welcomed or daily cap reached", a.contactId); return; }
    const card = a.firstName !== undefined && a.email !== undefined ? null : (await contacts().cards([to], tenantId()).catch(() => null))?.get(to) ?? null;
    const first = (a.firstName ?? card?.name ?? "").trim().split(/\s+/)[0] || undefined, email = (a.email ?? card?.email)?.trim() || undefined;
    const ar = a.locale.startsWith("ar"), lang: WelcomeLang = ar ? "ar" : "en";
    // The built-in template is used as soon as WhatsApp approves it; an admin's chosen template, if any, is tried before it.
    const approved = await provider().listTemplates<{ id: string; name: string; status: string }[]>({ status: "APPROVED" }, tenantId()).then((t) => (Array.isArray(t) ? t : []), () => []);
    const steps = welcomeSteps({ to, ar, first, email, approved, picked: await welcomePick(lang), builtin: cfg.templates[lang], fallbackTemplate: cfg.fallbackTemplateIds[lang], flow: cfg.flow, useFlow: cfg.useFlow });
    await runWelcome(steps, async (s) => {
      try {
        if (s.kind === "template") await provider().sendTemplate({ to: s.to, template_id: s.templateId, variables: s.variables, ...(s.headerMediaUrl ? { header_media_url: s.headerMediaUrl } : {}) }, tenantId());
        else await provider().triggerFlow!({ to: s.to, name: s.name, ...(s.flow ? { flow: s.flow } : {}) }, tenantId());
        return { ok: true, status: 200, text: async () => "" };
      } catch (e) {
        // The provider said no: the next step may be tried. Anything else (no answer) ends the welcome.
        if (e instanceof WaRefused) return { ok: false, status: e.status, text: async () => e.message };
        throw e;
      }
    }, (label, status, text) => console.error(label, a.contactId, status, text));
  })().catch((e) => console.error("[wa welcome]", a.contactId, e));
}
/** The first name of sendWelcome, with its first arguments. */
export function whatssyWelcome(contactId: string, phone: string, locale: string, ip: string | null) { void sendWelcome({ contactId, phone, locale, ip }); }

// ── Chats ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The card of a chat's number: who the host says it is. (The first host was a store platform, hence the field names: `shop`
 *  is the line under the name (a company, a plan, a store), `host` an address of theirs, `orders30d` any 30-day activity
 *  count.) `accountId` is the host's own id of the contact. */
export type WaMerchant = { accountId: string; shopId: string | null; locale: string; photo: string | null; name: string; email: string; shop: string | null; host: string | null; country: string | null; orders30d: number; joined: string };
export type WaChat = {
  phone: string; name: string | null; unread: number; windowOpen: boolean; stopped: boolean; aiOff: boolean; aiPausedUntil: string | null;
  last: { from: "you" | "customer"; text: string; at: string } | null; merchant: WaMerchant | null;
  /** The AI agent this chat's country belongs to; `on` false = that agent is off, so the team answers. */
  agent: { id: number; name: string; isDefault: boolean; on: boolean } | null;
};
export type WaReaction = { from: "you" | "customer"; emoji: string };
/** `source` of a message the engine's own AI agent wrote (the provider's own values pass through as they are). */
export const AI_SOURCE = "ai";
export type WaMessage = {
  id: string | null; from: "you" | "customer"; type: string; text: string; status: string | null; source: string | null; at: string;
  /** On a message of the AI agent (source AI_SOURCE): the agent that wrote it and the reply rule that fired, when recorded. */
  aiAgent?: string | null; aiRule?: string | null;
  /** The message this one quotes (a WhatsApp reply), and the emoji reactions on it. */
  replyTo: { id: string | null; from: "you" | "customer"; text: string } | null; reactions: WaReaction[];
};
export type WaTemplate = { id: string; name: string; language: string; category: string; message: string; variables: number; buttons: { label: string }[] };

/** The host's cards for these numbers (digits). A number the host doesn't know is absent. */
export async function merchantsFor(phones: string[]): Promise<Map<string, WaMerchant>> {
  if (!phones.length) return new Map();
  return contacts().cards(phones, tenantId());
}
export const cardsFor = merchantsFor;

export async function waChats(): Promise<{ chats: WaChat[]; aiEnabled: boolean }> {
  const raw = await provider().listConversations<WaRawChat[]>({ limit: 200 }, tenantId());
  const list = Array.isArray(raw) ? raw : [];
  // A stop tap that is the chat's last message lands on the list at once (older ones are caught when the chat is opened).
  for (const c of list) if (c.last_message && c.last_message.from !== "you" && isStopText(c.last_message.text)) await markStopped(c.phone, "button");
  const phones = list.map((c) => digits(c.phone));
  const [stopped, merchants, ai, reads, agents] = await Promise.all([stoppedSet(), merchantsFor(phones), aiStatus(phones), readTimes(phones), listAgents().catch(() => [])]);
  const agentOf = (phone: string) => { const r = routeFor(agents, chatCountry(phone, merchants.get(phone)?.country)); return r ? { id: r.owner.id, name: r.owner.name, isDefault: r.owner.isDefault, on: !!r.agent } : null; };
  return { aiEnabled: ai.enabled, chats: list.map((c) => ({
    // Unread like WhatsApp: nothing once the team opened the chat after its last message, or answered it.
    phone: digits(c.phone), name: c.name ?? null, unread: unreadAfter(c, reads.get(digits(c.phone))), windowOpen: !!c.window_open, stopped: stopped.has(digits(c.phone)),
    aiOff: ai.off.has(digits(c.phone)), aiPausedUntil: ai.paused.get(digits(c.phone)) ?? null,
    last: c.last_message ? { from: c.last_message.from === "you" ? "you" : "customer", text: c.last_message.text ?? "", at: c.last_message.at } : null,
    merchant: merchants.get(digits(c.phone)) ?? null, agent: agentOf(digits(c.phone)),
  })) };
}

const readTimes = async (phones: string[]) =>
  new Map((await query<{ phone: string; read_at: Date }>("SELECT phone, read_at FROM wa_ai_chats WHERE read_at IS NOT NULL AND phone = ANY($1::text[])", [phones])).rows.map((r) => [r.phone, r.read_at]));
function unreadAfter(c: WaRawChat, readAt: Date | undefined) {
  if (!c.unread || !c.last_message || c.last_message.from === "you") return 0;
  return readAt && readAt >= new Date(c.last_message.at) ? 0 : c.unread;
}
/** The team opened this chat: seen up to now. */
export async function markRead(phone: string) {
  await query("INSERT INTO wa_ai_chats (phone, read_at) VALUES ($1, now()) ON CONFLICT (phone) DO UPDATE SET read_at = now()", [digits(phone)]);
}

export async function waThread(phone: string): Promise<{ messages: WaMessage[]; stopped: boolean }> {
  const p = digits(phone);
  const raw = await provider().getMessages<WaRawMessage[] | { messages: WaRawMessage[] }>({ phone: p, limit: 80 }, tenantId());
  const msgs = (Array.isArray(raw) ? raw : raw?.messages ?? []).map((m): WaMessage => ({
    id: m.wa_message_id ?? m.id ?? null, from: m.from === "you" ? "you" : "customer", type: m.type ?? "text", text: m.text ?? "", status: m.status ?? null, source: m.source ?? null, at: m.at,
    replyTo: m.reply_to ? { id: m.reply_to.wa_message_id ?? m.reply_to.id ?? null, from: m.reply_to.from === "you" ? "you" : "customer", text: m.reply_to.text ?? "" } : null,
    reactions: (m.reactions ?? []).filter((r) => r.emoji).map((r) => ({ from: r.from === "you" ? "you" : "customer", emoji: r.emoji! })),
  }));
  if (msgs.some((m) => m.from === "customer" && isStopText(m.text))) await markStopped(p, "button");
  const ai = await aiSentTexts(p);
  for (const m of msgs) {
    const a = m.from === "you" ? ai.find((x) => x.body === m.text && Math.abs(x.created_at.getTime() - new Date(m.at).getTime()) < 5 * 60_000) : undefined;
    if (a) { m.source = AI_SOURCE; m.aiAgent = a.agent; m.aiRule = a.rule; }
  }
  return { messages: msgs, stopped: await isStopped(p) };
}

export async function waTemplates(): Promise<WaTemplate[]> {
  const raw = await provider().listTemplates<{ id: string; name: string; language: string; category: string; message: string; variables?: number; buttons?: { label: string }[] }[]>({ status: "APPROVED" }, tenantId());
  return (Array.isArray(raw) ? raw : []).map((t) => ({ id: t.id, name: t.name, language: t.language, category: t.category, message: t.message, variables: t.variables ?? 0, buttons: t.buttons ?? [] }));
}

/** Stop = silence, asked right before a send: the sentence for the admin, or null when the number may be written to. */
const refusedByStop = async (phone: string) => (canSendAnything({ stopped: await isStopped(phone) }).ok ? null : stopRefusal(brand().name));

/** A reply inside WhatsApp's 24-hour window. Returns an error text, or null when the provider accepted it. The window itself
 *  is enforced by WhatsApp (the provider refuses a free text outside it, and its sentence is returned); the screens only open
 *  the reply box inside it. */
export async function waSendText(phone: string, text: string, replyTo: string | null = null): Promise<string | null> {
  const p = digits(phone), body = text.trim();
  if (!/^\d{8,15}$/.test(p)) return "That number isn't valid.";
  if (!body || body.length > 1024) return "Write a message of up to 1024 characters.";
  const stop = await refusedByStop(p);
  if (stop) return stop;
  const quote = replyTo && /^[\w.=+/-]{6,200}$/.test(replyTo) ? { reply_to: replyTo } : {};
  try { await provider().sendMessage({ to: p, message: body, ...quote }, tenantId()); return null; } catch (e) { return (e as Error).message || "The message was refused."; }
}

/** React to one message of the chat ("" removes our reaction). A reaction is a WhatsApp message too: never to a stopped number. */
export async function waReact(phone: string, messageId: string, emoji: string): Promise<string | null> {
  const p = digits(phone), e = String(emoji ?? "").trim();
  if (!/^\d{8,15}$/.test(p)) return "That number isn't valid.";
  if (!/^[\w.=+/-]{6,200}$/.test(messageId)) return "Pick a message.";
  if (e && (e.length > 16 || !/\p{Extended_Pictographic}/u.test(e) || /[A-Za-z0-9<>]/.test(e))) return "Pick an emoji.";
  const stop = await refusedByStop(p);
  if (stop) return stop;
  try { await provider().sendReaction({ to: p, message_id: messageId, emoji: e }, tenantId()); return null; } catch (err) { return (err as Error).message || "The reaction was refused."; }
}

/** An approved template, at any time. */
export async function waSendTemplate(phone: string, templateId: string, variables: string[]): Promise<string | null> {
  const p = digits(phone);
  if (!/^\d{8,15}$/.test(p)) return "That number isn't valid.";
  if (!/^[\w.:-]{1,100}$/.test(templateId)) return "Pick a template.";
  const stop = await refusedByStop(p);
  if (stop) return stop;
  try { await provider().sendTemplate({ to: p, template_id: templateId, variables: variables.map((v) => String(v).slice(0, 200)) }, tenantId()); return null; }
  catch (e) { return (e as Error).message || "The template was refused."; }
}
