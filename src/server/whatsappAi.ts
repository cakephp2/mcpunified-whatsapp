// The AI agent of the business number. A worker calls sweepWhatsAppAi() every few seconds; it reads the chats from the
// provider, and for each new message from a contact:
//   - a stop tap/text → recorded (wa_optouts), never answered (stop = silence);
//   - AI off (the master switch, or this chat's switch), or a teammate replied in the last minutes → left to the team;
//   - otherwise the model writes the answer (or SKIP: automatic greetings of the contact's own WhatsApp Business, chats that
//     are over) and it is sent after a human-like pause: reading + typing time from the lengths, ±20 %, 3–22 s after their
//     message. A new message during the pause replaces the pending answer (both are read together).
// Guards: at most N AI answers per chat per hour (two bots answering each other), only messages after the AI was switched on.
// Tables: wa_ai_settings (the master switch + since when), wa_ai_chats (per chat: off, last handled, team reply, pending
// answer), wa_ai_replies (what the AI sent, so the chat shows "AI" on it).
//
//   agents   — wa_ai_agents (waAgents.ts). A chat belongs to the agent that has its country (from the number; the contact's
//              own country decides inside a shared calling code), else to the Default agent. That agent's instructions,
//              filters, pause and hourly limit apply. An agent that is OFF leaves its chats to the team: they never fall back
//              to the Default agent. wa_ai_settings.enabled stays the master switch for all agents.
//   rules    — wa_ai_rules: the first matching rule of the agent (its own and the shared ones, top to bottom) sends the
//              team's own messages instead of, or after, the AI's answer. Word and event rules need no AI; "asks about" rules
//              are judged by the same AI call that writes the answer (a "RULE: <id>" line). Once-per-chat is kept in
//              wa_ai_rule_uses.
//   contact  — every prompt carries "THIS CONTACT" (contactContext.ts): what the host knows about the person and the one
//              next move.
//   filters  — who (known contacts only or everyone), the team's office hours (only inside, or only outside), languages,
//              and topics handed to a teammate. A message a filter excludes is left to the team like a chat with AI off (the
//              alerts of alerts.ts still ring).
// A handed-over topic: the AI sends one line ("a teammate will reply here"), the team is told (notifyTeam), and the AI stays
// out of that chat until a teammate answered (or a day passed).
// WhatsApp's 24-hour window: a free message can only leave in the 24 hours after the contact's last message. An answer that
// became older than that (the worker was down) is never sent: the chat goes to the team.
// Free messages leave as text only, so a rule's voice note, image, video or PDF leaves as its link (core/agentRules.ts
// partMessages). When a provider can send media, sendParts() below is the one place to change.
import { aiConfig, aiReady, brand, host, limitedDb, notifyTeam, provider, query, tenantCache, tenantId } from "./host";
import { aiLeaves, chatCountry, cleanAiFilters, partMessages, partsFor, routeFor, ruleCandidates, scriptLang, type Agent, type AiFilters, type Rule, type RulePart } from "../core/agentRules.ts";
import { canSendAnything, canSendFreeForm, isStopText } from "../core/safeguards.ts";
import { aiClient, aiModel, aiUsage, listAgents, listRules, logRuleUse, rulesOf, usedRules } from "./waAgents";
import { builtinInstructions, customInstructions, fixedRules } from "./waAiText";
import { contactView, fallbackView, moveMaterial, withMaterial, type ContactMove, type ContactView } from "./contactContext";
import { chatUrl } from "./alerts";
import { isStopped, markStopped, merchantsFor, waConnected, type WaMerchant } from "./chats";
import type { WaRawChat, WaRawMessage } from "./provider";

export { DEFAULT_INSTRUCTIONS, FIXED_RULES, builtinInstructions, defaultInstructions, fixedRules, readableInstructions } from "./waAiText";
export { aiLeaves, cleanAiFilters, type AiFilters, type AiHours } from "../core/agentRules.ts";

const HANDOVER_HOLD_MS = 24 * 3_600_000;
/** An answer that waited this long past its moment (the worker was down, or the AI was off meanwhile) is out of date: the team's. */
const LATE_MS = 15 * 60_000;
const digits = (p: string) => String(p ?? "").replace(/\D/g, "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const origin = () => brand().origin.replace(/\/$/, "");

/** How long a person would take to read their message and type ours. */
export function humanDelayMs(reply: string, incoming: string) {
  const base = 2000 + (reply.length / 25) * 1000 + (incoming.length / 50) * 1000;
  return Math.round(Math.min(22_000, Math.max(3000, base * (0.8 + Math.random() * 0.4))));
}

// ── The master switch ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type AiSettings = { /** AI answers for every agent. */ enabled: boolean; since: string; updatedBy: string | null; updatedAt: string };
export const AI_LEFT: Record<string, string> = {
  chat_off: "AI off for this chat", team: "A teammate is answering", cap: "Hourly limit reached", handover: "Waiting for a teammate (handed over)", agent_off: "Its country's agent is off",
  not_merchant: "Not a known contact", hours: "Outside the hours it answers", language: "Language not in the list", skip: "Nothing to answer", window: "Older than 24 hours (WhatsApp's window closed)",
  late: "The answer came too late to send",
};
export async function aiSettings(): Promise<AiSettings> {
  const r = (await query<{ enabled: boolean; since: Date; updated_by: string | null; updated_at: Date }>("SELECT enabled, since, updated_by, updated_at FROM wa_ai_settings WHERE id = 1")).rows[0];
  return { enabled: !!r?.enabled, since: (r?.since ?? new Date()).toISOString(), updatedBy: r?.updated_by ?? null, updatedAt: (r?.updated_at ?? new Date()).toISOString() };
}

type Cfg = Pick<Agent, "instructions" | "filters">;
/** The system text: the agent's instructions, the rules nobody can remove, what its filters and reply rules ask of the model, then
 *  the host's knowledge sheet. The same for every chat of an agent, so the provider's prompt cache holds it. */
export function systemPrompt(cfg: Cfg, asks: Rule[] = []): string {
  const extra: string[] = [];
  if (cfg.filters.handover?.length) extra.push(`- Topics the team answers itself: ${cfg.filters.handover.join("; ")}. When their last message is about one of them, don't try to solve it: start
  your answer with ONE line "HANDOVER: <the topic>", then one short, warm message in their language saying a teammate will reply here soon.`);
  if (cfg.filters.languages?.length || asks.some((r) => r.reply.variants)) extra.push(`- Start your answer with ONE line "LANG: <the two-letter ISO 639-1 code of the language they write in, e.g. ar, en, fr>" (before any other
  line for the code). Not for SKIP.`);
  if (asks.length) extra.push(`- The team's reply rules. When their LAST message is about one of these topics (in any language or dialect, whatever the wording), put ONE
  line "RULE: <number>" before your message. Only when it really is about that topic: a greeting or another question gets no RULE line.
${asks.map((r) => `  RULE ${r.id}: ${r.when.kind === "asks" ? `${r.when.topic}${r.when.examples.length ? ` (they may write: ${r.when.examples.map((x) => `"${x}"`).join(", ")})` : ""}` : r.name} → ${r.reply.mode === "fixed"
    ? "the team's own reply is sent: write nothing after the RULE line." : "then write your normal answer; the team's link or file is sent right after it, so don't describe or invent a link yourself."}`).join("\n")}`);
  const sheet = (aiConfig().knowledge ?? "").trim();
  return `${(cfg.instructions ?? builtinInstructions()).trim()}\n${fixedRules()}${extra.length ? `\n${extra.join("\n")}` : ""}${sheet ? `\n\n${sheet}` : ""}`;
}

type Raw = Pick<WaRawMessage, "from" | "text" | "type" | "at">;
export type Composed = { /** The WhatsApp message, or null when the AI writes nothing. */ text: string | null; /** Why nothing is sent. */ why: string | null;
  lang: string | null; handover: string | null; /** A request to open for the team ({REF} in the text becomes its number). */ ticket: string | null; /** The "asks about" rule the AI recognised. */ rule: Rule | null };

/** What the model is told about who writes when there is no contact view: one line from the card. */
const whoLine = (m: WaMerchant | null) => (m ? `Known contact: ${m.name || "(no name)"}${m.shop ? ` · ${m.shop}` : ""}${m.country ? ` (${m.country})` : ""}${m.orders30d ? ` · ${m.orders30d} orders in 30 days` : ""}` : "Not a known contact: no record has this number.");
export const chatPrompt = (thread: Raw[], who: string, whatsappName: string | null, brandName: string = brand().name) =>
  `${who}\nWhatsApp name: ${whatsappName || "(none)"}\n\nThe chat so far (oldest first):\n${thread.slice(-20).map((x) => `${x.from === "you" ? brandName : "Contact"} (${x.at.slice(0, 16).replace("T", " ")}): ${(x.text || `[${x.type ?? "message"}]`).slice(0, 800)}`).join("\n")}\n\nWrite ${brandName}'s next WhatsApp message, or SKIP.`;

/** The model's answer to the chat, with the lines the code reads taken out of it. */
export async function composeAnswer(thread: Raw[], m: WaMerchant | null, whatsappName: string | null, cfg: Cfg, opts: { block?: string | null; asks?: Rule[] } = {}): Promise<Composed> {
  const client = await aiClient(), model = aiModel("smart");
  const asks = opts.asks ?? [];
  const msg = await client.messages.create({
    model, max_tokens: 1200,
    // The instructions + knowledge sheet are the same for every chat of an agent: cached. What changes per chat (the contact) is below.
    system: [{ type: "text", text: systemPrompt(cfg, asks), cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: chatPrompt(thread, opts.block || whoLine(m), whatsappName) }],
  });
  aiUsage("whatsapp_ai", model, msg.usage);
  let text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
  // Cut short (long Arabic answers): end at the last full sentence, never mid-word.
  if (msg.stop_reason === "max_tokens") { const cut = Math.max(...[".", "!", "?", "؟", "\n"].map((c) => text.lastIndexOf(c))); if (cut > 40) text = text.slice(0, cut + 1).trim(); }
  // The lines for the code, in any order, before the message itself.
  let lang: string | null = null, handover: string | null = null, ticket: string | null = null, rule: Rule | null = null;
  for (let i = 0; i < 4; i++) {
    const t = text.match(/^\s*(LANG|HANDOVER|TICKET|RULE):[ \t]*([^\n]*)(?:\n+|$)/);
    if (!t) break;
    const v = t[2]!.trim();
    if (t[1] === "LANG") lang = v.slice(0, 2).toLowerCase() || null; else if (t[1] === "HANDOVER") handover = v.slice(0, 200) || "handover"; else if (t[1] === "TICKET") ticket = v.slice(0, 1000) || null;
    else rule = asks.find((r) => r.id === Number(v.match(/\d+/)?.[0])) ?? null;
    text = text.slice(t[0].length).trim();
  }
  if (msg.stop_reason === "refusal" || /^SKIP\b/i.test(text) || (!text && !rule)) return { text: null, why: "skip", lang, handover: null, ticket: null, rule: null };
  const allowed = cfg.filters.languages;
  if (allowed?.length) {
    // No LANG line: read the script of their last message (Arabic letters = ar); anything else unknown is left to the team.
    const last = [...thread].reverse().find((x) => x.from !== "you")?.text ?? "";
    const seen = lang ?? scriptLang(last);
    if (!seen || !allowed.includes(seen)) return { text: null, why: "language", lang: seen, handover: null, ticket: null, rule: null };
    lang = seen;
  }
  return { text: text ? text.slice(0, 1400) : null, why: null, lang, handover, ticket, rule };
}

/** Everything they wrote since our last message: what we "read" before answering. */
export const theirLast = (thread: Raw[]) => { const i = [...thread].reverse().findIndex((x) => x.from === "you"); return (i < 0 ? thread : thread.slice(thread.length - i)).filter((x) => x.from !== "you").map((x) => x.text ?? "").join(" ").trim(); };
export type Plan = { /** The AI's own message (null: only the rule's messages, or nothing at all). */ text: string | null; /** The rule's messages, in order. */ parts: RulePart[]; rule: Rule | null;
  lang: string | null; handover: string | null; ticket: string | null; /** Why nothing is sent. */ why: string | null; /** What the AI was told about the contact. */ block: string };
/** What would be answered to this chat: the agent's rules first (top to bottom), the AI for the rest. Sends and writes nothing. */
export async function planAnswer(input: { thread: Raw[]; at: number; merchant: WaMerchant | null; name: string | null; agent: Cfg; /** The agent's rules, switched on, top to bottom. */ rules: Rule[];
  used: ReadonlySet<number>; /** What is known about the contact (contactView); null = it couldn't be read. */ view: ContactView | null; firstEver: boolean }): Promise<Plan> {
  const { thread, merchant, rules, view } = input, theirs = theirLast(thread);
  // A view that couldn't be read keeps the one-line "who writes" from the card (never "not a contact" for a known one).
  // The team's rule tied to the next move ("Use it for the next move"): its link or file goes into the block.
  const block = view ? withMaterial(view, moveMaterial(view.move, rules)?.text.split("\n").pop()).block : whoLine(merchant);
  const time = (iso: string | null | undefined) => { const t = iso ? Date.parse(iso) : NaN; return Number.isNaN(t) ? null : t; };
  const { instant, asks } = ruleCandidates(rules, { text: theirs, at: input.at, firstEver: input.firstEver, joinedAt: merchant ? time(merchant.joined) : null,
    storeAt: time(view?.subtitleAt), used: input.used });
  const speaks = (lang: string | null) => lang ?? scriptLang(theirs) ?? (merchant?.locale ? merchant.locale.slice(0, 2).toLowerCase() : null);
  const fromRule = (rule: Rule, lang: string | null, text: string | null, more: Partial<Plan> = {}): Plan =>
    ({ text: rule.reply.mode === "ai" ? text : null, parts: partsFor(rule.reply, speaks(lang)), rule, lang: speaks(lang), handover: rule.handover ? `Rule: ${rule.name}` : null, ticket: null, why: null, block, ...more });
  // A word or event rule with the team's own reply, and no "asks about" rule above it: no AI needed.
  if (instant && instant.reply.mode === "fixed" && !asks.length) return fromRule(instant, null, null);
  const out = await composeAnswer(thread, merchant, input.name, input.agent, { block, asks });
  if (out.why === "language") return { text: null, parts: [], rule: null, lang: out.lang, handover: null, ticket: null, why: "language", block };
  const rule = out.rule ?? instant;
  if (!rule) return { text: out.text, parts: [], rule: null, lang: out.lang, handover: out.handover, ticket: out.ticket, why: out.why, block };
  return fromRule(rule, out.lang, out.text, rule.reply.mode === "ai" ? { handover: rule.handover ? `Rule: ${rule.name}` : out.handover, ticket: out.text ? out.ticket : null } : {});
}

export type AiTest = { reply: string | null; left: string | null; lang: string | null; handover: string | null; ticket: string | null;
  /** The agent this country belongs to, and whether it answers (off = the team). */ agent: { id: number; name: string; isDefault: boolean; on: boolean } | null; country: string | null;
  /** The rule that fired; `off` = it is still switched off, so it only fires in this test. */ rule: { id: number; name: string; off: boolean } | null; parts: RulePart[]; /** The rule's messages exactly as they would leave. */ messages: string[];
  /** What the AI was told about the contact, and the next move. */ context: string | null; move: ContactMove | null };
/** "Test the AI" (the AI Agent screen): what one message would get, routed by its country like a real chat, with the agent
 *  on screen (saved or not) and every rule (also the ones still off). Nothing is sent, no request is opened, nothing is written. */
export async function testAnswer(input: { text: string; country: string | null; /** Test as a known contact (a made-up one), or as an unknown number. */ merchant: boolean; /** The agent being edited, as it is on screen. */ draft?: Record<string, unknown> | null;
  /** "Test as a real contact": their card and number. `view`: their contact view when the caller already has it. */ real?: { merchant: WaMerchant; phone: string; view?: ContactView | null } | null }): Promise<AiTest> {
  const [saved, allRules] = await Promise.all([listAgents(), listRules()]);
  const d = input.draft, dId = d && d.id !== null && d.id !== undefined ? Number(d.id) : null, base = saved.find((a) => a.id === dId);
  // The agent on screen replaces its saved version; one that isn't saved yet joins the others as agent 0.
  const edited: Agent | null = d ? { id: base?.id ?? 0, name: String(d.name ?? base?.name ?? "New agent").trim() || "New agent", emoji: null, isDefault: !!base?.isDefault,
    countries: base?.isDefault ? [] : (Array.isArray(d.countries) ? d.countries.map(String).filter((c) => /^[A-Z]{2}$/.test(c)) : base?.countries ?? []),
    instructions: d.instructions === undefined ? base?.instructions ?? null : customInstructions(d.instructions)?.slice(0, 12_000) ?? null, filters: d.filters === undefined ? base?.filters ?? {} : cleanAiFilters(d.filters),
    teamPauseMin: base?.teamPauseMin ?? 30, maxPerHour: base?.maxPerHour ?? 4, enabled: true, updatedBy: null, updatedAt: new Date().toISOString() } : null;
  // The agent on screen always answers in the test, also while it is off: `on` says what its switch really is.
  const editedOn = base ? base.enabled : d?.enabled === true;
  const agents = edited ? [...saved.filter((a) => a.id !== edited.id).map((a) => ({ ...a, countries: a.countries.filter((c) => !edited.countries.includes(c)) })), edited] : saved;
  const real = input.real ?? null, country = real ? chatCountry(real.phone, real.merchant.country) : input.country;
  const route = routeFor(agents, country);
  const none = { reply: null, lang: null, handover: null, ticket: null, rule: null, parts: [], messages: [], context: null, move: null };
  if (!route) return { ...none, left: "agent_off", agent: null, country };
  const agent = { id: route.owner.id, name: route.owner.name, isDefault: route.owner.isDefault, on: edited && route.owner.id === edited.id ? editedOn : !!route.agent };
  if (!route.agent) return { ...none, left: "agent_off", agent, country };
  // The made-up contact of the test when no real one is picked.
  const m: WaMerchant | null = real ? real.merchant : input.merchant ? { accountId: "test", shopId: null, locale: "en", photo: null, name: "Sara Ahmed", email: "sara@example.com", shop: "Sara Home", host: "sarahome.example.com", country, orders30d: 12, joined: new Date(Date.now() - 40 * 86_400_000).toISOString() } : null;
  const view = real ? real.view ?? (await contactView(real.phone, real.merchant).catch(() => null)) : fallbackView(m);
  const left = aiLeaves(route.agent.filters, { merchant: !!m });
  if (left) return { ...none, left, agent, country };
  const rules = allRules.filter((r) => r.agentId === null || r.agentId === route.owner.id);
  const now = Date.now();
  const plan = await planAnswer({ thread: [{ from: "customer", text: input.text.slice(0, 1024), at: new Date(now).toISOString() }], at: now, merchant: m, name: m ? m.name.split(" ")[0]! : null, agent: route.agent,
    rules: rules.map((r) => ({ ...r, enabled: true })), used: new Set(), view, firstEver: !real });
  const fired = plan.rule ? { id: plan.rule.id, name: plan.rule.name, off: !rules.find((r) => r.id === plan.rule!.id)?.enabled } : null;
  return { reply: plan.text?.replace(/\{REF\}/g, "REQ-123") ?? null, left: plan.text || plan.parts.length ? null : plan.why ?? "skip", lang: plan.lang, handover: plan.handover, ticket: plan.ticket, agent, country,
    rule: fired, parts: plan.parts, messages: partMessages(plan.parts, origin()), context: plan.block, move: view?.move ?? null };
}
async function remember(phone: string, set: Record<string, unknown>) {
  const cols = Object.keys(set);
  await query(`INSERT INTO wa_ai_chats (phone, ${cols.join(", ")}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")})
               ON CONFLICT (phone) DO UPDATE SET ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(", ")}, updated_at = now()`, [phone, ...cols.map((c) => set[c])]);
}
const NOTHING_PENDING = { pending_text: null, pending_parts: null, pending_rule: null, due_at: null };

/** A teammate replied from the admin screens: the AI leaves this chat alone for a while and drops what it was about to send. */
export async function teamReplied(phone: string) {
  await remember(digits(phone), { human_at: new Date(), ...NOTHING_PENDING });
}

/** One pass of the AI agent: finds the new messages and plans their answers, then sends the answers whose pause is over.
 *  Call it every few seconds (8 s is a good pace) for each tenant, inside runWithHost; a pass that is still running makes the
 *  next call return at once. It may also be called right after a webhook says a message came in. */
export async function sweepWhatsAppAi() {
  const lock = tenantCache("ai-sweep", () => ({ busy: false }));
  if (lock.busy || !waConnected() || !aiReady()) return;
  lock.busy = true;
  try {
    const s = await aiSettings();
    if (!s.enabled) return;
    const [agents, rules] = await Promise.all([listAgents(), listRules()]);
    await detect(s, agents, rules);
    await sendDue(agents);
  } finally { lock.busy = false; }
}

type Chat = WaRawChat;
type State = { phone: string; ai_off: boolean; handled_at: Date | null; human_at: Date | null; handover_at: Date | null };

/** The team hears about a handed-over chat at once: the AI's own line makes the chat look answered to the alert sweep. */
async function alertHandover(phone: string, name: string | null, topic: string, theirs: string, m: WaMerchant | null) {
  const who = m?.name || name?.trim() || `+${phone}`;
  await query("INSERT INTO wa_alert_log (phone, name, body, kind, sent_to) VALUES ($1, $2, $3, 'push', 0)", [phone, who, `Handed to the team (${topic}): ${theirs}`.slice(0, 180)]).catch(() => {});
  await notifyTeam({ kind: "wa_handover", ref: `${phone}:${new Date().toISOString().slice(0, 13)}`, subject: `WhatsApp handed to the team · ${who}`, once: true,
    fields: [["From", who], ["Number", `+${phone}`], ...(m?.email ? [["Account", m.email] as [string, string]] : []), ["Topic", topic], ["Message", theirs.slice(0, 1200) || "(a photo, voice note or file)"],
      ["The AI said", "A teammate will reply here soon. It stays out of this chat until one of you answers."]], link: { label: "Open chat", url: `${origin()}${chatUrl(phone)}` } });
}

/** A "TICKET: …" line of the AI → a request for the team, opened by the host (WaHost.onRequest). At most 3 a day per number.
 *  Returns the request's reference for the message, or null (no host hook, over the limit, or the host refused). */
async function openRequest(phone: string, m: WaMerchant, need: string, theirWords: string): Promise<string | null> {
  const open = host().onRequest;
  if (!open || (await limitedDb(`wa-request:${phone}`, 3, 86_400_000))) return null;
  const r = await open({ phone, need: need.slice(0, 1000), theirWords: theirWords.slice(0, 4000), accountId: m.accountId }, tenantId());
  return r?.ref ? String(r.ref).slice(0, 40) : null;
}

async function detect(s: AiSettings, agents: Agent[], allRules: Rule[]) {
  const since = new Date(s.since);
  const raw = await provider().listConversations<Chat[]>({ limit: 100 }, tenantId());
  const fresh = (Array.isArray(raw) ? raw : []).filter((c) => c.last_message && c.last_message.from !== "you" && new Date(c.last_message.at) > since);
  if (!fresh.length) return;
  const phones = fresh.map((c) => digits(c.phone));
  const st = new Map((await query<State>("SELECT phone, ai_off, handled_at, human_at, handover_at FROM wa_ai_chats WHERE phone = ANY($1::text[])", [phones])).rows.map((r) => [r.phone, r]));
  const todo = fresh.filter((c) => { const h = st.get(digits(c.phone))?.handled_at; return !h || new Date(c.last_message!.at) > h; });
  if (!todo.length) return;
  const merchants = await merchantsFor(todo.map((c) => digits(c.phone)));
  for (const c of todo) {
    const phone = digits(c.phone), at = new Date(c.last_message!.at), state = st.get(phone), merchant = merchants.get(phone) ?? null;
    // The agent of this chat's country (the contact's own country decides inside a shared calling code).
    const route = routeFor(agents, chatCountry(phone, merchant?.country));
    const leave = (why: string | null) => remember(phone, { handled_at: at, ...NOTHING_PENDING, skip_reason: why, agent_id: route?.owner.id ?? null });
    try {
      if (isStopText(c.last_message!.text)) { await markStopped(phone, "button"); await leave(null); continue; }
      if (await isStopped(phone)) { await leave(null); continue; }
      // Its agent is off: the team answers. Never the Default agent in its place.
      const agent = route?.agent;
      if (!agent) { await leave("agent_off"); continue; }
      const teamBusy = state?.human_at && Date.now() - state.human_at.getTime() < agent.teamPauseMin * 60_000;
      const recent = Number((await query<{ n: string }>("SELECT count(*)::text AS n FROM wa_ai_replies WHERE phone = $1 AND seq = 0 AND created_at > now() - interval '1 hour'", [phone])).rows[0]?.n ?? 0);
      // Handed to the team: the AI waits for a teammate's answer (a day at most).
      const waiting = state?.handover_at && Date.now() - state.handover_at.getTime() < HANDOVER_HOLD_MS && (!state.human_at || state.human_at < state.handover_at);
      // The 24-hour window: a message older than that can't get a free answer any more.
      const why = state?.ai_off ? "chat_off" : teamBusy ? "team" : recent >= agent.maxPerHour ? "cap" : waiting ? "handover" : !canSendFreeForm({ stopped: false, lastInboundAt: at }).ok ? "window" : aiLeaves(agent.filters, { merchant: !!merchant });
      if (why) { await leave(why); continue; }
      const t = await provider().getMessages<Raw[] | { messages: Raw[] }>({ phone, limit: 20 }, tenantId());
      const thread = Array.isArray(t) ? t : t?.messages ?? [];
      if (thread.some((x) => x.from !== "you" && isStopText(x.text) && new Date(x.at) >= at)) { await markStopped(phone, "button"); await leave(null); continue; }
      const rules = rulesOf(allRules, agent.id);
      // What the host knows about the contact is extra: when it can't be read, the AI still answers from the chat.
      const [view, used, known] = await Promise.all([
        contactView(phone, merchant).catch((e) => { console.error("[whatsapp ai] contact view", phone.slice(0, 5), e); return null; }),
        rules.some((r) => r.once) ? usedRules(phone) : new Set<number>(),
        rules.some((r) => r.when.kind === "first_message") ? query<{ first_in_at: Date | null }>("SELECT first_in_at FROM wa_contacts WHERE phone = $1", [phone]).then((r) => r.rows[0]?.first_in_at ?? null) : null,
      ]);
      // "First message of a new number": nothing from them before the last 6 hours, in the chat or in what was recorded.
      const early = at.getTime() - 6 * 3_600_000, firstEver = !thread.some((x) => x.from !== "you" && Date.parse(x.at) < early) && !(known && known.getTime() < early);
      const out = await planAnswer({ thread, at: at.getTime(), merchant, name: c.name ?? null, agent, rules, used, view, firstEver });
      if (!out.text && !out.parts.length) { await leave(out.why ?? "skip"); continue; }
      let answer = out.text ?? "";
      const theirs = theirLast(thread);
      // A "TICKET: …" line → a request for the team, opened by the host; its reference goes into the message.
      if (out.ticket && answer) {
        const theirs0 = thread.filter((x) => x.from !== "you").slice(-3).map((x) => x.text ?? "").join("\n");
        const ref = merchant ? await openRequest(phone, merchant, out.ticket, theirs0 || out.ticket).catch((e) => { console.error("[whatsapp ai] request", e); return null; }) : null;
        answer = answer.replace(/\{REF\}/g, ref ?? "").replace(/[ \t]{2,}/g, " ").trim();
      }
      answer = answer.replace(/\{REF\}/g, "").slice(0, 1024);
      const first = answer || partMessages(out.parts, origin())[0] || "";
      await remember(phone, { handled_at: at, pending_for: at, pending_text: answer, pending_parts: out.parts.length ? JSON.stringify(out.parts) : null, pending_rule: out.rule?.id ?? null,
        due_at: new Date(at.getTime() + humanDelayMs(first, theirs)), skip_reason: null, agent_id: agent.id, ...(out.handover ? { handover_at: new Date(), handover_topic: out.handover } : {}) });
      if (out.handover) await alertHandover(phone, c.name ?? null, out.handover, theirs, merchant);
    } catch (e) { console.error("[whatsapp ai] detect", phone.slice(0, 5), e); }
  }
}

/** Why a waiting answer must not leave any more, or null. Pure, so the tests read the same checks as the worker. */
export function holdBack(r: { ai_off: boolean; human_at: Date | null; pending_for: Date; due_at: Date; agent_id: number | null }, agents: Agent[], stopped: boolean, now = Date.now()): "stopped" | "chat_off" | "team" | "agent_off" | "window" | "late" | null {
  if (!canSendAnything({ stopped }).ok) return "stopped";
  if (r.ai_off) return "chat_off";
  if (r.human_at && r.human_at > r.pending_for) return "team";
  // Its agent was switched off or deleted while the answer waited.
  if (r.agent_id !== null && !agents.find((a) => a.id === r.agent_id)?.enabled) return "agent_off";
  // WhatsApp's 24 hours since their message are over: nothing free can leave, with or without media.
  if (!canSendFreeForm({ stopped: false, lastInboundAt: r.pending_for }, now).ok) return "window";
  return now - r.due_at.getTime() > LATE_MS ? "late" : null;
}

/** One answer leaves: the AI's message, then the rule's messages in order, a short pause between them. Text only: see the top of
 *  this file (a media part goes as its link). Returns how many left. */
async function sendParts(phone: string, texts: string[], agentId: number | null, ruleId: number | null): Promise<number> {
  let sent = 0;
  for (const body of texts) {
    if (sent > 0) { await sleep(1500 + Math.random() * 1500); if (await isStopped(phone)) break; }
    await provider().sendMessage({ to: phone, message: body }, tenantId());
    await query("INSERT INTO wa_ai_replies (phone, body, agent_id, rule_id, seq) VALUES ($1, $2, $3, $4, $5)", [phone, body, agentId, ruleId, sent]);
    sent++;
  }
  return sent;
}

async function sendDue(agents: Agent[]) {
  const due = (await query<{ phone: string; pending_text: string; pending_for: Date; due_at: Date; pending_parts: RulePart[] | null; pending_rule: string | null; agent_id: string | null; ai_off: boolean; human_at: Date | null }>(
    "SELECT phone, pending_text, pending_for, due_at, pending_parts, pending_rule, agent_id, ai_off, human_at FROM wa_ai_chats WHERE pending_text IS NOT NULL AND due_at <= now() ORDER BY due_at LIMIT 20")).rows;
  for (const r of due) {
    // Claim it first, so a second sweep never sends it twice.
    const claimed = (await query("UPDATE wa_ai_chats SET pending_text = NULL, pending_parts = NULL, pending_rule = NULL, due_at = NULL, updated_at = now() WHERE phone = $1 AND pending_text = $2 AND pending_for = $3", [r.phone, r.pending_text, r.pending_for])).rowCount;
    if (!claimed) continue;
    const agentId = r.agent_id === null ? null : Number(r.agent_id), ruleId = r.pending_rule === null ? null : Number(r.pending_rule);
    const hold = holdBack({ ...r, agent_id: agentId }, agents, await isStopped(r.phone));
    if (hold) {
      // Left to the team for a reason they can see (the alert sweep rings for it); a stopped number just stays silent.
      if (hold === "agent_off" || hold === "window" || hold === "late") {
        await query("UPDATE wa_ai_chats SET skip_reason = $2, updated_at = now() WHERE phone = $1", [r.phone, hold]);
        if (ruleId !== null) await logRuleUse(ruleId, agentId, r.phone, "team", AI_LEFT[hold] ?? hold).catch(() => {});
      }
      continue;
    }
    const texts = [...(r.pending_text ? [r.pending_text] : []), ...partMessages(Array.isArray(r.pending_parts) ? r.pending_parts : [], origin())];
    let sent = 0;
    try { sent = await sendParts(r.phone, texts, agentId, ruleId); }
    catch (e) { console.error("[whatsapp ai] send", r.phone.slice(0, 5), e); }
    if (ruleId !== null) await logRuleUse(ruleId, agentId, r.phone, sent === texts.length ? "sent" : "team", sent === texts.length ? null : `${sent} of ${texts.length} messages left`).catch((e) => console.error("[whatsapp ai] rule log", e));
  }
}

// ── Admin switches ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function aiStatus(phones: string[]) {
  const g = (await query<{ enabled: boolean }>("SELECT enabled FROM wa_ai_settings WHERE id = 1")).rows[0];
  const off = new Set((await query<{ phone: string }>("SELECT phone FROM wa_ai_chats WHERE ai_off AND phone = ANY($1::text[])", [phones])).rows.map((r) => r.phone));
  // The pause after a teammate's reply is the chat's agent's own.
  const paused = new Map((await query<{ phone: string; until: Date }>(
    `SELECT c.phone, c.human_at + make_interval(mins => coalesce(a.team_pause_min, 30)) AS until FROM wa_ai_chats c LEFT JOIN wa_ai_agents a ON a.id = c.agent_id
      WHERE c.phone = ANY($1::text[]) AND c.human_at > now() - make_interval(mins => coalesce(a.team_pause_min, 30))`, [phones])).rows.map((r) => [r.phone, r.until.toISOString()]));
  return { enabled: !!g?.enabled, off, paused };
}
export async function setAiEnabled(on: boolean, by: string) {
  // Turning it on starts from now: messages that came while it was off are the team's.
  await query(`UPDATE wa_ai_settings SET enabled = $1, updated_by = $2, updated_at = now()${on ? ", since = now()" : ""} WHERE id = 1`, [on, by]);
}
export async function setChatAi(phone: string, on: boolean) {
  await remember(digits(phone), on ? { ai_off: false } : { ai_off: true, ...NOTHING_PENDING });
}
/** What the AI sent to this number, with the agent and the rule behind each message (the chat shows "AI · <agent> · rule: <rule>"). */
export async function aiSentTexts(phone: string) {
  return (await query<{ body: string; created_at: Date; agent: string | null; rule: string | null }>(
    `SELECT r.body, r.created_at, a.name AS agent, u.name AS rule FROM wa_ai_replies r LEFT JOIN wa_ai_agents a ON a.id = r.agent_id LEFT JOIN wa_ai_rules u ON u.id = r.rule_id
      WHERE r.phone = $1 ORDER BY r.created_at DESC LIMIT 200`, [digits(phone)])).rows;
}

/** What the AI Agent screen shows beside one agent: how much it answered, and what it left to the team and why. */
export async function aiActivity(agent: Pick<Agent, "id" | "isDefault">) {
  // Answers and chats from before the agents existed (no agent recorded) count for the Default agent.
  const mine = agent.isDefault ? "(agent_id = $1 OR agent_id IS NULL)" : "agent_id = $1";
  const [r, left, off, handovers] = await Promise.all([
    query<{ d1: number; d7: number; chats7: number }>(`SELECT count(*) FILTER (WHERE seq = 0 AND created_at > now() - interval '24 hours')::int AS d1, count(*) FILTER (WHERE seq = 0)::int AS d7, count(DISTINCT phone)::int AS chats7 FROM wa_ai_replies WHERE created_at > now() - interval '7 days' AND ${mine}`, [agent.id]).then((x) => x.rows[0]),
    query<{ why: string; n: number }>(`SELECT skip_reason AS why, count(*)::int AS n FROM wa_ai_chats WHERE skip_reason IS NOT NULL AND handled_at > now() - interval '7 days' AND ${mine} GROUP BY 1 ORDER BY 2 DESC`, [agent.id]).then((x) => x.rows),
    query<{ phone: string }>("SELECT phone FROM wa_ai_chats WHERE ai_off ORDER BY updated_at DESC LIMIT 50").then((x) => x.rows.map((y) => y.phone)),
    query<{ n: number }>(`SELECT count(*)::int AS n FROM wa_ai_chats WHERE handover_at > now() - interval '7 days' AND ${mine}`, [agent.id]).then((x) => x.rows[0]?.n ?? 0),
  ]);
  return { replies24h: r?.d1 ?? 0, replies7d: r?.d7 ?? 0, chats7d: r?.chats7 ?? 0, left: left.map((x) => ({ why: x.why, label: AI_LEFT[x.why] ?? x.why, n: x.n })), handovers7d: handovers, chatsOff: off };
}
