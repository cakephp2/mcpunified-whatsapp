// The demo's backend: a WaBackend kept in memory. No keys, no database, no network; the data is invented (lib/mockData.ts).
// It behaves like the real engine where a screen can tell the difference: messages are appended and get their ticks, stop
// and allow flip the chat, templates are checked by the package's own rules and wait in review, a campaign is confirmed by
// the same decision as the engine's and then "sends" (rows change, nothing leaves), a rehearsal writes what would be sent.
// The state lives on globalThis, so a reload of this file by `next dev` keeps it; it is built again after 12 hours, so the
// times ("5 minutes ago", the 24-hour window) always look like today.
import { randomBytes } from "node:crypto";
import type {
  AiOverview, AlertRow, AutomationPreview, AutomationView, CampaignPreview, CampaignView, ChatState, ContactEvent, ContactFact, ContactHit, ContactView, PreviewMessage,
  Raw, RecipientRow, Stats, SubmitResult, WaBackend, WaChat, WaMessage, WaTemplate, WaTpl,
} from "mcpunified-whatsapp/server";
import type { AudienceMeta } from "../../src/server/waAudience";
import type { WelcomeChoice } from "../../src/server/waWelcome";
import type { AiTest } from "../../src/server/whatsappAi";
import type { SavedMedia } from "../../src/server/waAgents";
import type { VoiceVideo } from "../../src/server/waVoiceVideo";
import { cleanRates, estimateCost, samplePerson } from "../../src/server/waAudience";
import { pickTemplate, siblingsOf } from "../../src/server/waMarketing";
import { AI_LEFT } from "../../src/server/whatsappAi";
import { customInstructions, defaultInstructions, fixedRulesText, readableInstructions } from "../../src/server/waAiText";
import {
  MEDIA_TYPES, MEDIA_URL, WELCOME_LANGS, aiLeaves, automationOnDecision, baseName, blocking, cardLine, cardLineProblem, chatCountry, cleanAiFilters, cleanAudience, cleanLimits, cleanRule,
  cleanSchedule, cleanTrigger, cleanVars, confirmDecision, countryClash, effective, fieldValue, fillVars, fold, isStopButton, isStopText, limitDefaults, matchAudience, partMessages, partsFor,
  routeFor, ruleCandidates, scriptLang, sourceGroup, stopLabel, toProviderTemplate, triggerBase, triggerDef, triggerHolds, validateTemplate, voiceSig, welcomeProblem, whyNot, windowOpen, youtubeId,
  type Agent, type Audience, type Effective, type Person, type Reason, type Rule, type RulePart, type TplDraft, type TplRef, type VarMap, type VoicePicture, type WelcomeLang,
} from "mcpunified-whatsapp/core";
import { BRAND, DAY, HOUR, MEDIA_PATH, MIN, MOVES, MP4_STUB, ORIGIN, SENDER, blockedWhy, seed, tplId, voicePoster, type Auto, type Camp, type Chat, type Send, type State } from "./mockData";

type Merchant = NonNullable<WaChat["merchant"]>;
/** The zone the demo's team works in (app/Demo.tsx gives the screens the same one). */
const TZ = "Europe/London";
const RESEED_MS = 12 * HOUR;
const G = globalThis as typeof globalThis & { __northwindWaDemo?: State };
/** The state, built on first use and again when it is half a day old. */
function S(): State {
  const s = G.__northwindWaDemo;
  if (s && Date.now() - s.seededAt < RESEED_MS) return s;
  return (G.__northwindWaDemo = seed());
}
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const digits = (p: unknown) => String(p ?? "").replace(/\D/g, "");
const idOf = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const clamp = (v: unknown, lo: number, hi: number, d: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const regions = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch { return null; } })();
const countryName = (code: string) => { try { return regions?.of(code) ?? code; } catch { return code; } };
const day = (at: string | null | undefined) => (at ? new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");

// ── Chats ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const lastAt = (c: Chat | undefined, from: "you" | "customer"): number | null => {
  if (c) for (let i = c.messages.length - 1; i >= 0; i--) if (c.messages[i]!.from === from) return Date.parse(c.messages[i]!.at);
  return null;
};
const personOf = (s: State, phone: string) => s.people.find((p) => p.phone === phone && !p.duplicate) ?? null;
const cardOf = (p: Person | null): Merchant | null => (p ? { accountId: p.accountId, shopId: null, locale: p.locale, photo: null, name: p.name, email: p.email, shop: p.shopName, host: p.shopHost, country: p.country, orders30d: p.orders30d, joined: p.createdAt } : null);
const agentOf = (s: State, phone: string, country: string | null | undefined) => {
  const route = routeFor(s.agents, chatCountry(phone, country));
  return route ? { route, card: { id: route.owner.id, name: route.owner.name, isDefault: route.owner.isDefault, on: !!route.agent } } : null;
};
function chatView(s: State, c: Chat): WaChat {
  const last = c.messages[c.messages.length - 1], theirs = lastAt(c, "customer"), merchant = cardOf(personOf(s, c.phone));
  return { phone: c.phone, name: c.name, unread: c.unread, windowOpen: theirs !== null && windowOpen(theirs), stopped: s.stopped.has(c.phone), aiOff: c.aiOff, aiPausedUntil: c.aiPausedUntil,
    last: last ? { from: last.from, text: last.text, at: last.at } : null, merchant, agent: agentOf(s, c.phone, merchant?.country)?.card ?? null };
}
const chatFor = (s: State, phone: string): Chat => {
  let c = s.chats.get(phone);
  if (!c) { c = { phone, name: null, unread: 0, aiOff: false, aiPausedUntil: null, messages: [] }; s.chats.set(phone, c); }
  return c;
};
/** A message the admin sends: it starts as "sent" and gets its ticks on the next reads. */
function push(s: State, c: Chat, m: Pick<WaMessage, "type" | "text"> & Partial<WaMessage>): WaMessage {
  const id = `demo-${Date.now().toString(36)}-${++s.seq}`;
  const msg: WaMessage = { id, from: "you", status: "sent", source: "api", at: iso(), replyTo: null, reactions: [], ...m };
  c.messages.push(msg); s.fresh.set(id, Date.now());
  return msg;
}
/** The ticks of what was sent in this session: delivered after a second, read a few seconds later (never by a stopped number). */
function tick(s: State, c: Chat) {
  const now = Date.now();
  for (const m of c.messages) {
    const at = m.id ? s.fresh.get(m.id) : undefined;
    if (at === undefined) continue;
    if (m.status === "sent" && now - at > 1200) m.status = "delivered";
    if (m.status === "delivered" && now - at > 4000 && !s.stopped.has(c.phone)) { m.status = "read"; s.fresh.delete(m.id!); }
  }
}

// ── The contact panel ────────────────────────────────────────────────────────────────────────────────────────────────────────
function viewOf(s: State, phone: string): ContactView {
  const p = personOf(s, phone), none = "NEXT MOVE: none right now.";
  if (!p) return { name: null, subtitle: null, store: null, host: null, country: null, email: null, lang: "en", suspended: false, move: null, facts: [], events: [],
    block: `THIS CONTACT: Not a known contact yet (${BRAND} has no record of this number).\n${none}` };
  const e = s.extra.get(p.accountId) ?? { plan: "Starter" as const, annual: false, tickets: 0, move: null }, money = (n: number) => `$${n.toLocaleString("en-US")}`;
  const facts: ContactFact[] = [
    { icon: "star", label: "Plan", value: `${e.plan} · ${e.annual ? "annual" : "monthly"}` },
    { icon: "date", label: "Customer since", value: day(p.createdAt) },
    { icon: "order", label: "Orders", value: p.orders ? `${p.orders} (${p.orders30d} in the last 30 days)` : "None yet", tone: p.orders30d ? "ok" : p.orders ? undefined : "warn" },
    { icon: "paid", label: "Paid so far", value: p.paidUsd ? money(p.paidUsd) : "Nothing yet", tone: p.paidUsd ? "ok" : undefined },
    { icon: "request", label: "Open tickets", value: e.tickets ? `${e.tickets} open` : "None", tone: e.tickets ? "warn" : "ok" },
    { icon: "seen", label: "Last seen", value: day(p.lastSeenAt) },
  ];
  const events: ContactEvent[] = [{ icon: "signup", text: "Signed up", at: p.createdAt }];
  if (p.paidUsd) events.push({ icon: "pay", text: `Paid for the ${e.plan} plan`, at: iso(Math.min(Date.now() - DAY, Date.parse(p.createdAt) + 2 * DAY)) });
  if (p.firstOrderAt) events.push({ icon: "order", text: "First order", at: p.firstOrderAt });
  if (p.lastOrderAt && p.orders > 1) events.push({ icon: "order", text: `Order number ${p.orders}`, at: p.lastOrderAt });
  if (e.ticket) events.push({ icon: "request", text: `Ticket opened: ${e.ticket}`, at: iso(Date.now() - 3 * DAY) });
  for (const x of s.sends) if (x.phone === phone && x.run === 0 && x.sentAt && ["sent", "delivered", "read"].includes(x.status)) events.push({ icon: "whatsapp", text: `WhatsApp template sent: ${x.template}`, at: x.sentAt });
  for (const m of s.chats.get(phone)?.messages ?? []) {
    if (m.from === "you" && m.type === "template" && !events.some((x) => x.at === m.at)) events.push({ icon: "whatsapp", text: "WhatsApp template sent", at: m.at });
    if (m.aiRule) events.push({ icon: "rule", text: `AI rule answered: ${m.aiRule}`, at: m.at });
  }
  events.sort((a, b) => b.at.localeCompare(a.at));
  const block = [`THIS CONTACT (${BRAND}'s own records, ${day(iso())}):`,
    `Name: ${p.name} · language ${p.locale.slice(0, 2)} · ${p.shopName} · ${countryName(p.country ?? "")} · customer since ${day(p.createdAt)}`,
    `Plan: ${e.plan} (${e.annual ? "annual" : "monthly"}) · orders: ${p.orders} (${p.orders30d} in 30 days) · open tickets: ${e.tickets}${e.ticket ? ` (${e.ticket})` : ""}`,
    e.move ? `NEXT MOVE: ${e.move.title} → ${e.move.link} (why: ${e.move.why})` : none].join("\n");
  const subtitle = `${p.shopName} · ${e.plan} plan`;
  return { name: p.name, subtitle, store: subtitle, host: p.shopHost, country: p.country, email: p.email, lang: p.locale.slice(0, 2), suspended: p.suspended, move: e.move, facts, events: events.slice(0, 12), subtitleAt: p.firstStoreAt, block };
}
function materialOf(s: State, v: ContactView): { rule: string; text: string } | null {
  const rule = v.move ? s.rules.find((r) => r.move === v.move!.key) : undefined, part = rule?.reply.parts.find((x) => x.kind !== "text");
  return rule && part ? { rule: rule.name, text: partMessages([part], ORIGIN)[0]! } : null;
}

// ── People, as the audience code wants them ──────────────────────────────────────────────────────────────────────────────────
/** The contacts with what the chats say right now: who stopped, who wrote last and when. */
function people(s: State): Person[] {
  return s.people.map((p) => {
    if (!p.phone) return p;
    const c = s.chats.get(p.phone), li = lastAt(c, "customer"), lo = lastAt(c, "you");
    return { ...p, stopped: s.stopped.has(p.phone), lastInAt: li ? iso(li) : p.lastInAt, lastOutAt: lo && (!p.lastOutAt || lo > Date.parse(p.lastOutAt)) ? iso(lo) : p.lastOutAt };
  });
}
type AudienceCtx = { category: "MARKETING" | "UTILITY"; templateNames: string[]; limits: Effective };
function buildAudience(s: State, filter: Audience, ctx: AudienceCtx) {
  const got = new Map<string, number>();
  for (const x of s.sends) if (x.run === 0 && x.sentAt && ["sent", "delivered", "read"].includes(x.status) && ctx.templateNames.includes(x.template)) got.set(x.phone, Math.max(got.get(x.phone) ?? 0, Date.parse(x.sentAt)));
  const all = people(s), now = Date.now(), excluded: Partial<Record<Reason, number>> = {}, recipients: Person[] = [];
  let matched = 0;
  for (const p of all) {
    if (!matchAudience(p, filter, now, TZ)) continue;
    matched++;
    const why = whyNot(p, { category: ctx.category, limits: ctx.limits, includeTeam: filter.team, lastGotAt: p.phone ? got.get(p.phone) : null }, now);
    if (why) excluded[why] = (excluded[why] ?? 0) + 1; else recipients.push(p);
  }
  return { recipients, excluded, matched, total: all.length };
}
const tally = <K extends string>(keys: (K | null | undefined)[]) => { const m = new Map<K, number>(); for (const k of keys) if (k) m.set(k, (m.get(k) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };

// ── Templates ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const templates = (s: State): WaTpl[] => s.templates.map((t) => ({ ...t, welcome: s.welcome.en?.id === t.id ? "en" : s.welcome.ar?.id === t.id ? "ar" : null }));
const existingOf = (s: State) => s.templates.map((x) => ({ id: x.id, name: x.name, language: x.language, category: x.category, message: x.message, footer: x.footer }));
const stored = (s: State, url: string) => s.media.get(url.slice(url.lastIndexOf("/") + 1)) ?? null;
function welcomeView(s: State): WelcomeChoice[] {
  const all = templates(s);
  return WELCOME_LANGS.map(({ lang, builtin }): WelcomeChoice => {
    const r = s.welcome[lang], live = r ? all.find((t) => t.id === r.id) : undefined, own = all.find((t) => t.name === builtin);
    return { lang, picked: r ? { ...r, problem: live ? welcomeProblem(live, lang) : "It isn't on the number any more: it was deleted." } : null, builtin: { name: builtin, id: own?.id ?? null, approved: own?.status === "APPROVED" } };
  });
}
/** An obviously made-up translation: the same blanks, in order, inside a canned sentence of the target language. */
const DEMO_TEXT: Record<string, { hi: string; plain: string; next: (k: number) => string; end: string; header: string; link: string; yes: string }> = {
  ar: { hi: "مرحباً {{1}}، هذه ترجمة تجريبية لرسالتك", plain: "هذه ترجمة تجريبية لرسالتك", next: (k) => `، والقيمة التالية {{${k}}} تظهر هنا`, end: " في النسخة التجريبية.", header: "رسالة من Northwind", link: "افتح الرابط", yes: "نعم" },
  fr: { hi: "Bonjour {{1}}, voici la traduction de démonstration de votre message", plain: "Voici la traduction de démonstration de votre message", next: (k) => `, et la valeur suivante {{${k}}} s'affiche ici`, end: " dans la version de démonstration.", header: "Un message de Northwind", link: "Ouvrir le lien", yes: "Oui" },
  es: { hi: "Hola {{1}}, esta es la traducción de demostración de tu mensaje", plain: "Esta es la traducción de demostración de tu mensaje", next: (k) => `, y el valor siguiente {{${k}}} aparece aquí`, end: " en la versión de demostración.", header: "Un mensaje de Northwind", link: "Abrir el enlace", yes: "Sí" },
  de: { hi: "Hallo {{1}}, dies ist die Demo-Übersetzung Ihrer Nachricht", plain: "Dies ist die Demo-Übersetzung Ihrer Nachricht", next: (k) => `, und der nächste Wert {{${k}}} steht hier`, end: " in der Demo-Version.", header: "Eine Nachricht von Northwind", link: "Link öffnen", yes: "Ja" },
  pt: { hi: "Olá {{1}}, esta é a tradução de demonstração da sua mensagem", plain: "Esta é a tradução de demonstração da sua mensagem", next: (k) => `, e o valor seguinte {{${k}}} aparece aqui`, end: " na versão de demonstração.", header: "Uma mensagem da Northwind", link: "Abrir o link", yes: "Sim" },
  it: { hi: "Ciao {{1}}, questa è la traduzione dimostrativa del tuo messaggio", plain: "Questa è la traduzione dimostrativa del tuo messaggio", next: (k) => `, e il valore successivo {{${k}}} appare qui`, end: " nella versione dimostrativa.", header: "Un messaggio da Northwind", link: "Apri il link", yes: "Sì" },
};
const countVars = (text: string) => new Set(text.match(/\{\{\d+\}\}/g) ?? []).size;

// ── Campaigns and automations: the same steps as the engine, on arrays ───────────────────────────────────────────────────────
const NO_STATS: Stats = { total: 0, queued: 0, sent: 0, delivered: 0, read: 0, failed: 0, skipped: 0, cancelled: 0, replies: 0, stops: 0, lastAt: null };
function statsOf(rows: Send[]): Stats {
  const st: Stats = { ...NO_STATS };
  for (const r of rows) {
    st.total++;
    if (r.status === "queued" || r.status === "sending") st.queued++;
    if (["sent", "delivered", "read"].includes(r.status)) st.sent++;
    if (r.status === "delivered" || r.status === "read") st.delivered++;
    if (r.status === "read") st.read++;
    if (r.status === "failed") st.failed++;
    if (r.status === "skipped") st.skipped++;
    if (r.status === "cancelled") st.cancelled++;
    if (r.repliedAt) st.replies++;
    if (r.stopped && r.run === 0 && r.sentAt) st.stops++;
    if (r.sentAt && (!st.lastAt || r.sentAt > st.lastAt)) st.lastAt = r.sentAt;
  }
  return st;
}
const campRows = (s: State, id: number, run: number) => s.sends.filter((r) => r.campaignId === id && r.run === run);
const autoRows = (s: State, id: number, run: number) => s.sends.filter((r) => r.automationId === id && r.run === run);
function campView(s: State, c: Camp): CampaignView {
  const { fast: _fast, lastTick: _lastTick, ...view } = c;
  return { ...view, stats: statsOf(campRows(s, c.id, 0)), rehearsalStats: c.rehearsal || c.run > 0 ? statsOf(campRows(s, c.id, c.run)) : null };
}
const autoView = (s: State, a: Auto): AutomationView => ({ ...a, stats: statsOf(autoRows(s, a.id, 0)), rehearsalStats: a.rehearsal || a.run > 0 ? statsOf(autoRows(s, a.id, a.run)) : null });
const campOf = (s: State, id: number) => { const c = s.campaigns.find((x) => x.id === id); if (!c) throw new Error("That campaign is gone."); return c; };

/** What a screen posts: name, templateId, languages (false = this language only), audience, variables, limits, plus trigger or schedule. */
function resolveDraft(s: State, d: Raw) {
  const all = templates(s), t = all.find((x) => x.id === String(d.templateId ?? ""));
  if (!t) throw new Error("That template no longer exists. Pick another one.");
  if (t.category !== "MARKETING" && t.category !== "UTILITY") throw new Error(t.blocked ?? "This template can't be used here.");
  const alts: Record<string, TplRef> = d.languages === false ? {} : Object.fromEntries(siblingsOf(t, all).filter((x) => x.status === "APPROVED" && !x.blocked).map((x) => [x.language, { id: x.id, name: x.name }]));
  const name = String(d.name ?? "").trim().slice(0, 120);
  if (!name) throw new Error("Give it a name.");
  return { t, all, alts, name, audience: cleanAudience(d.audience), variables: cleanVars(d.variables, t.slots.length), limits: cleanLimits(d.limits) };
}
/** Blanks that would stay empty for everyone, and blanks that may be empty for some. */
function variableProblems(t: WaTpl, maps: VarMap[], langs: string[]) {
  const fatal: string[] = [], soft: string[] = [];
  t.slots.forEach((slot, i) => {
    const m = maps[i];
    if (!m || (m.field === "text" && !m.text)) fatal.push(`Choose what goes in ${slot.label}.`);
    else if (["first_name", "full_name", "store_name", "store_link", "country"].includes(m.field) && langs.some((l) => !(m.fallback?.[l] ?? m.fallback?.[l.slice(0, 2)])))
      soft.push(`${slot.label} has no fallback: people with no value there are skipped.`);
  });
  return { fatal, soft };
}
/** The message one person would get; null when a blank stays empty. */
function bodyFor(p: Person, t: WaTpl, maps: VarMap[]): string | null {
  const values = t.slots.map((_, i) => (maps[i] ? fieldValue(p, maps[i]!, t.language) : ""));
  return values.some((v) => !v) ? null : fillVars(t.message, t.slots.flatMap((slot, i) => (slot.kind === "body" ? [values[i]!] : [])));
}
const category = (t: WaTpl) => t.category as "MARKETING" | "UTILITY";
const names = (t: WaTpl, alts: Record<string, TplRef>) => [t.name, ...Object.values(alts).map((x) => x.name)];
const refOf = (t: WaTpl) => ({ id: t.id, name: t.name, lang: t.language, category: t.category });

/** One real message "leaves": the row changes, and the template shows in that person's chat when they have one. */
function deliver(s: State, r: Send, now: number) {
  if (r.id % 23 === 0) { r.status = "failed"; r.reason = "undeliverable"; r.error = "Message undeliverable"; return; }
  r.status = "sent"; r.sentAt = iso(now); r.live = true;
  const c = s.chats.get(r.phone);
  if (c && r.body) push(s, c, { type: "template", text: r.body, source: "campaign" });
}
/** What happens to a message after it left, a few seconds apart: delivered, read by most, answered by a few. */
function follow(r: Send, now: number) {
  if (!r.live || !r.sentAt) return;
  const age = now - Date.parse(r.sentAt), k = r.id % 20;
  if (r.status === "sent" && age > 2000 && k !== 0) { r.status = "delivered"; r.deliveredAt = iso(now); }
  if (r.status === "delivered" && age > 5000 && k % 4 !== 1) { r.status = "read"; r.readAt = iso(now); }
  if (r.status === "read" && age > 8000 && k % 7 === 2 && !r.repliedAt) r.repliedAt = iso(now);
}
/** The demo's ticker, run by the reads: scheduled campaigns start at their hour, sending ones move on, a rehearsal ends as a draft.
 *  A campaign confirmed in this session finishes in three reads; the one that was already sending moves one message per 15 seconds. */
function advance(s: State) {
  const now = Date.now();
  for (const r of s.sends) follow(r, now);
  for (const c of s.campaigns) {
    if (c.status === "scheduled" && c.startAt && Date.parse(c.startAt) <= now) { c.status = "sending"; c.startedAt = iso(now); c.lastTick = now - 1000; }
    if (c.status !== "sending" || (!c.rehearsal && s.settings.paused)) continue;
    const rows = campRows(s, c.id, c.rehearsal ? c.run : 0), due = rows.filter((r) => r.status === "queued" && Date.parse(r.dueAt) <= now);
    const n = c.fast ? (now - c.lastTick >= 900 ? Math.max(1, Math.ceil(rows.length / 3)) : 0) : Math.floor((now - c.lastTick) / 15_000);
    if (n > 0) {
      for (const r of due.slice(0, n)) { if (c.rehearsal) { r.status = "sent"; r.sentAt = iso(now); } else deliver(s, r, now); }
      c.lastTick = c.fast ? now : c.lastTick + n * 15_000;
    }
    if (rows.some((r) => r.status === "queued")) continue;
    if (c.rehearsal) { c.status = "draft"; c.rehearsal = false; c.rehearsedAt = iso(now); c.startedAt = null; c.confirmedAt = null; c.confirmedBy = null; }
    else { c.status = "done"; c.finishedAt = iso(now); }
  }
}

// ── The AI's test answers: canned, picked by what the message is about ───────────────────────────────────────────────────────
const langOf = (text: string) => scriptLang(text) ?? (/\b(bonjour|bonsoir|merci|salut|combien|est-ce|comment|vous|je|s'il)\b/i.test(text) ? "fr" : "en");
const SAY: Record<string, Record<"hello" | "price" | "human" | "other" | "rule", (name: string) => string>> = {
  en: {
    hello: (n) => `Hi${n}! 👋 This is Northwind's assistant. How can I help you today?`,
    price: (n) => `Hi${n}! Starter is $19 a month, Growth $49 and Scale $129. Annual plans are two months free.`,
    human: () => "Of course. A teammate will reply here soon.",
    other: (n) => `Thanks${n}! You will find that under *Settings* in your account. Tell me what you see there if it still doesn't work.`,
    rule: () => "Sure, here it is 👇",
  },
  fr: {
    hello: (n) => `Bonjour${n} ! 👋 Je suis l'assistant de Northwind. Comment puis-je vous aider ?`,
    price: (n) => `Bonjour${n} ! Starter est à 19 $ par mois, Growth à 49 $ et Scale à 129 $. Deux mois sont offerts sur les formules annuelles.`,
    human: () => "Bien sûr. Un membre de l'équipe vous répond ici très vite.",
    other: (n) => `Merci${n} ! Vous trouverez cela dans *Paramètres* de votre compte. Dites-moi ce que vous voyez si cela ne fonctionne toujours pas.`,
    rule: () => "Bien sûr, le voici 👇",
  },
  ar: {
    hello: (n) => `أهلاً${n}! 👋 معك مساعد Northwind. كيف أقدر أساعدك اليوم؟`,
    price: (n) => `أهلاً${n}! باقة Starter بـ 19 دولار شهرياً، Growth بـ 49 و Scale بـ 129. والاشتراك السنوي فيه شهرين مجاناً.`,
    human: () => "أكيد. سيرد عليك أحد الزملاء هنا قريباً.",
    other: (n) => `شكراً${n}! تلقاها في *الإعدادات* داخل حسابك. لو ما اشتغلت قل لي وش يظهر لك.`,
    rule: () => "أكيد، تفضل 👇",
  },
};
const WORDS = (text: string) => fold(text).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= (/[؀-ۿ]/.test(w) ? 3 : 4));
const COMMON = new Set(["what", "that", "this", "show", "shows", "does", "have", "with", "your", "much", "there", "product", "works", "about", "which", "when", "from", "mois", "pour", "dans"]);
/** Stands in for the AI's judgement of an "asks about" rule: a word of the message is one of the rule's own words. */
function asksAbout(rule: Rule, text: string): boolean {
  if (rule.when.kind !== "asks") return false;
  const keys = WORDS([rule.when.topic, ...rule.when.examples].join(" ")).filter((w) => !COMMON.has(w)), said = WORDS(text);
  return said.some((w) => keys.some((k) => k === w || k.startsWith(w) || w.startsWith(k)));
}

/** What the bytes really are (never the name alone). */
function sniff(b: Buffer, claimed: string, name: string): string | null {
  const at = (i: number, x: string) => b.subarray(i, i + x.length).toString("latin1") === x;
  const audio = claimed.startsWith("audio/") || /\.(m4a|aac|mp3|ogg|oga|opus|weba)$/i.test(name);
  if (at(0, "OggS")) return "ogg";
  if (at(0, "ID3")) return "mp3";
  if (at(4, "ftyp")) return audio ? "m4a" : "mp4";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return audio ? "webm" : null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (at(0, "\x89PNG")) return "png";
  if (at(0, "%PDF")) return "pdf";
  if (b[0] === 0xff && ((b[1] ?? 0) & 0xf6) === 0xf0) return "aac";
  if (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0) return "mp3";
  return null;
}

// ── The backend ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const mockBackend: WaBackend = {
  async status() { return { connected: true, aiReady: true, providerName: "Demo provider", sender: SENDER }; },
  async chatState(phone): Promise<ChatState> { const s = S(), p = digits(phone); return { stopped: s.stopped.has(p), lastInboundAt: lastAt(s.chats.get(p), "customer") }; },

  chats: {
    async list() {
      const s = S();
      advance(s);
      const chats = [...s.chats.values()].filter((c) => c.messages.length).map((c) => chatView(s, c)).sort((a, b) => (b.last?.at ?? "").localeCompare(a.last?.at ?? ""));
      return { chats, aiEnabled: s.ai.enabled };
    },
    async thread(phone) {
      const s = S(), c = s.chats.get(phone);
      if (!c) return { messages: [], stopped: s.stopped.has(phone) };
      c.unread = 0; tick(s, c);
      return { messages: c.messages.map((m) => ({ ...m, reactions: [...m.reactions] })), stopped: s.stopped.has(phone) };
    },
    async templates(): Promise<WaTemplate[]> {
      return S().templates.filter((t) => t.status === "APPROVED" && !t.blocked).map((t) => ({ id: t.id, name: t.name, language: t.language, category: t.category, message: t.message, variables: t.variables, buttons: t.buttons.map((b) => ({ label: b.label })) }));
    },
    async sendText({ phone, text, replyTo }) {
      const s = S(), body = text.replace(/\r\n/g, "\n").trim();
      if (!body) return "Write a message first.";
      if (body.length > 4096) return "This message is too long for WhatsApp (4,096 characters at most).";
      const c = chatFor(s, phone), quoted = replyTo ? c.messages.find((m) => m.id === replyTo) : undefined;
      push(s, c, { type: "text", text: body, replyTo: quoted ? { id: quoted.id, from: quoted.from, text: quoted.text } : null });
      // A teammate answered: the AI stays out of this chat for a while, as the agent's setting says.
      const agent = agentOf(s, phone, personOf(s, phone)?.country)?.route.owner;
      if (s.ai.enabled && !c.aiOff && agent?.teamPauseMin) c.aiPausedUntil = iso(Date.now() + agent.teamPauseMin * MIN);
      return null;
    },
    async sendTemplate({ phone, templateId, variables }) {
      const s = S(), t = s.templates.find((x) => x.id === templateId);
      if (!t) return "That template no longer exists. Pick another one.";
      if (t.blocked) return `${t.name} can't be sent. ${t.blocked}`;
      const values = variables.map((v) => v.trim()).slice(0, t.variables);
      if (values.length < t.variables || values.some((v) => !v)) return "Fill every blank of the template first.";
      push(s, chatFor(s, phone), { type: "template", text: fillVars(t.message, values) });
      return null;
    },
    async react({ phone, messageId, emoji }) {
      const s = S(), m = s.chats.get(phone)?.messages.find((x) => x.id === messageId);
      if (!m) return "That message isn't in this chat any more.";
      m.reactions = [...m.reactions.filter((r) => r.from !== "you"), ...(emoji.trim() ? [{ from: "you" as const, emoji: [...emoji.trim()].slice(0, 4).join("") }] : [])];
      return null;
    },
    async stop(phone) { S().stopped.add(phone); },
    async allow(phone) { return S().stopped.delete(phone); },
    async setAi(phone, on) { const c = S().chats.get(phone); if (c) { c.aiOff = !on; if (on) c.aiPausedUntil = null; } },
    async contact(phone) {
      const s = S(), view = viewOf(s, phone), material = materialOf(s, view);
      return { view: view.move && material ? { ...view, block: `${view.block}\nThe team's material for the next move: ${material.text.split("\n").pop()}` } : view, material };
    },
  },

  settings: {
    async overview() {
      const s = S();
      advance(s);
      const since = Date.now() - DAY, today = s.sends.filter((r) => r.run === 0 && r.sentAt && Date.parse(r.sentAt) > since);
      return { connected: true, settings: s.settings, sendingNow: s.campaigns.filter((c) => c.status === "sending").length, automationsOn: s.automations.filter((a) => a.enabled).length,
        scheduled: s.campaigns.filter((c) => c.status === "scheduled").length, queue: s.sends.filter((r) => r.status === "queued" && r.run === 0).length, sentToday: today.length, people24h: new Set(today.map((r) => r.phone)).size };
    },
    async health(force) {
      const s = S();
      if (force || Date.now() - Date.parse(s.health.at) > 3 * MIN) { s.health = { ...s.health, at: iso() }; s.settings = { ...s.settings, health: s.health }; }
      return s.health;
    },
    async save(raw) {
      const s = S(), cur = s.settings, from = clamp(raw.quietFrom, 0, 1439, cur.quietFrom), to = clamp(raw.quietTo, 1, 1440, cur.quietTo);
      if (to <= from) throw new Error("The sending hours must end after they start.");
      const capDay = clamp(raw.capDay, 1, 20, cur.capDay), rates = raw.rates === undefined ? null : cleanRates(raw.rates);
      s.settings = { ...cur, throttleMs: clamp(raw.throttleMs, 1000, 600_000, cur.throttleMs), dailyCap: clamp(raw.dailyCap, 1, 100_000, cur.dailyCap), capDay, capWeek: Math.max(capDay, clamp(raw.capWeek, 1, 50, cur.capWeek)),
        quietFrom: from, quietTo: to, failStopPct: clamp(raw.failStopPct, 1, 100, cur.failStopPct), ...(rates && JSON.stringify(rates) !== JSON.stringify(cur.rates) ? { rates, ratesAt: iso() } : {}) };
      return s.settings;
    },
    async pauseAll(on, reason, ctx) {
      const s = S();
      if (on !== s.settings.paused) s.settings = { ...s.settings, paused: on, pausedReason: on ? reason : null, pausedAt: on ? iso() : null, pausedBy: on ? ctx.admin.email : null };
      return s.settings;
    },
  },

  templates: {
    async list() { return templates(S()); },
    async refresh() {
      const s = S(), now = Date.now();
      // WhatsApp's review, played fast: what was submitted here more than 20 seconds ago comes back approved.
      for (const t of s.templates) { const at = s.submitted.get(t.id); if (t.status === "PENDING" && at && now - at > 20_000) { t.status = "APPROVED"; t.blocked = blockedWhy(t); t.updatedAt = iso(now); s.submitted.delete(t.id); } }
      return templates(s);
    },
    async submit(input, submit): Promise<SubmitResult> {
      const s = S();
      // A voice-note header carries the public link of the video made here, whatever the browser sent.
      const drafts = input.map((d): TplDraft => (d.header.format === "VIDEO" && d.header.voice?.video?.url ? { ...d, header: { ...d.header, mediaUrl: `${ORIGIN}${d.header.voice.video.url}` } } : d));
      const existing = existingOf(s);
      const issues = drafts.map((d, i) => validateTemplate(d, [...existing, ...drafts.filter((_, j) => j !== i).map((x) => ({ name: x.name, language: x.language, category: x.category, message: x.body, footer: x.footer }))]));
      const payloads = drafts.map(toProviderTemplate), ok = !issues.some((x) => blocking(x).length);
      if (!submit || !ok) return { ok, issues, payloads, created: [] };
      for (const [i, d] of drafts.entries()) {
        const video = d.header.format === "VIDEO" ? d.header.voice?.video : undefined;
        if (video && stored(s, video.url)?.data.subarray(4, 8).toString("latin1") !== "ftyp") {
          issues[i]!.push({ level: "error", field: "header", message: "The video of the voice note isn't in storage any more. Press “Make it again” under the voice note, then submit." });
          return { ok: false, issues, payloads, created: [] };
        }
      }
      const created: SubmitResult["created"] = [], now = Date.now();
      for (const d of drafts) {
        const id = tplId(Math.floor(now / 1000) % 1_000_000_000 * 10 + ++s.seq % 10), auth = d.category === "AUTHENTICATION", h = d.header, v = h.format === "VIDEO" ? h.voice?.video : undefined;
        const message = auth ? "{{1}} is your verification code." : d.body.trim(), variables = countVars(message);
        const sorted = [...d.buttons.filter((b) => b.type === "QUICK_REPLY"), ...d.buttons.filter((b) => b.type !== "QUICK_REPLY")];
        s.templates.unshift({
          id, name: d.name, language: d.language, category: d.category, status: "PENDING", reason: null,
          header: auth || h.format === "NONE" ? null : h.format === "TEXT" ? { format: "TEXT", text: (h.text ?? "").trim(), mediaUrl: null }
            : { format: h.format, text: null, mediaUrl: (h.mediaUrl ?? "").trim() || null, ...(v ? { voice: { seconds: v.seconds, size: v.size, poster: v.poster || null } } : {}) },
          message, footer: auth ? null : d.footer.trim() || null,
          buttons: auth ? [] : sorted.map((b, i) => ({ type: b.type, label: b.label.trim() || (b.type === "COPY_CODE" ? "Copy offer code" : ""), id: b.type === "QUICK_REPLY" ? (isStopButton(b) ? "stop" : b.id?.trim() || `b${i + 1}`) : null, url: b.url?.trim() || null, phone: b.phone?.trim() || null })),
          variables, examples: d.examples.slice(0, variables).map((e) => e.trim()), slots: Array.from({ length: variables }, (_, i) => ({ kind: "body" as const, n: i + 1, label: `{{${i + 1}}}` })),
          source: null, createdAt: iso(now), updatedAt: iso(now), system: null, blocked: blockedWhy({ category: d.category, status: "PENDING", reason: null }), welcome: null,
        });
        s.submitted.set(id, now);
        created.push({ id, name: d.name, language: d.language, status: "PENDING" });
      }
      return { ok: true, issues, payloads, created };
    },
    async remove(id) {
      const s = S(), t = templates(s).find((x) => x.id === id);
      if (!t) throw new Error("That template is gone already.");
      if (t.system) throw new Error(`${BRAND} uses this template for ${t.system}. It can't be deleted here.`);
      if (t.welcome) throw new Error(`It is the ${t.welcome === "ar" ? "Arabic" : "English"} welcome. Choose another welcome first (Templates › Welcome message), then delete it.`);
      const uses = (x: { template: { id: string } | null; alts: Record<string, TplRef> }) => x.template?.id === id || Object.values(x.alts).some((a) => a.id === id);
      const auto = s.automations.find((a) => a.enabled && uses(a)), camp = s.campaigns.find((c) => ["scheduled", "sending", "paused"].includes(c.status) && uses(c));
      if (auto || camp) throw new Error(`${auto ? `the automation "${auto.name}"` : `the campaign "${camp!.name}"`} is using it. Turn that off or cancel it first.`);
      s.templates = s.templates.filter((x) => x.id !== id);
    },
    async translate(d, to) {
      const w = DEMO_TEXT[to.slice(0, 2)], base = baseName(d.name, d.language), n = countVars(d.body);
      const body = !w ? d.body : n === 0 ? `${w.plain}${w.end}` : `${w.hi}${Array.from({ length: n - 1 }, (_, i) => w.next(i + 2)).join("")}${w.end}`;
      return { ...d, name: base ? `${base}_${to.slice(0, 2).toLowerCase()}`.slice(0, 512) : "", language: to,
        header: d.header.format === "TEXT" && w && !countVars(d.header.text ?? "") ? { ...d.header, text: w.header } : d.header, body, footer: d.footer.trim() && w ? BRAND : d.footer,
        buttons: d.buttons.map((b) => ({ ...b, label: b.type === "COPY_CODE" ? b.label : isStopButton(b) ? stopLabel(to) : !w ? b.label : b.type === "URL" ? w.link : b.type === "QUICK_REPLY" ? w.yes : b.label })) };
    },
    async voiceVideo(raw): Promise<VoiceVideo> {
      const s = S(), kindOf = (u: string) => (MEDIA_URL.test(u) ? MEDIA_TYPES[u.split(".").pop() ?? ""]?.media : undefined);
      const voice = String(raw.voice ?? ""), p = (raw.picture && typeof raw.picture === "object" ? raw.picture : {}) as Record<string, unknown>;
      if (kindOf(voice) !== "voice") throw new Error("Upload or record the voice note first.");
      const picture: VoicePicture = p.kind === "image" ? { kind: "image", url: String(p.url ?? ""), name: "" } : { kind: "card", line: cardLine(String(p.line ?? "")) };
      if (picture.kind === "image" && kindOf(picture.url) !== "image") throw new Error("Upload the picture first, or use the brand card.");
      const unwritable = picture.kind === "card" ? cardLineProblem(picture.line) : null;
      if (unwritable) throw new Error(unwritable);
      const audio = stored(s, voice);
      if (!audio) throw new Error("The voice note isn't in storage any more. Upload it again.");
      const image = picture.kind === "image" ? stored(s, picture.url) : null;
      if (picture.kind === "image" && !image) throw new Error("The picture isn't in storage any more. Upload it again.");
      // No ffmpeg in the demo: the "video" is the first boxes of an MP4 followed by the voice's own bytes, and the still
      // picture is the admin's image or a drawn card. The length is a guess from the size (about 8 KB a second).
      const id = randomBytes(16).toString("hex"), mp4 = Buffer.concat([MP4_STUB, audio.data]);
      s.media.set(`${id}.mp4`, { data: mp4, mime: "video/mp4" });
      s.media.set(`${id}.jpg`, image ?? { data: voicePoster(audio.data.length), mime: "image/png" });
      return { url: `${MEDIA_PATH}/${id}.mp4`, link: `${ORIGIN}${MEDIA_PATH}/${id}.mp4`, poster: `${MEDIA_PATH}/${id}.jpg`, size: mp4.length, seconds: Math.min(120, Math.max(3, Math.round(audio.data.length / 8000))), width: 1280, height: 720,
        of: voiceSig({ audio: { url: voice, name: "", size: 0 }, picture }) };
    },
    async welcome() { return welcomeView(S()); },
    async saveWelcome(raw, ctx) {
      const s = S(), all = templates(s), next: Partial<State["welcome"]> = {};
      for (const { lang, label, builtin } of WELCOME_LANGS) {
        const v = raw[lang];
        if (v === undefined) continue;
        const t = v === null || v === "" ? null : all.find((x) => x.id === String(v));
        if (t === undefined) throw new Error(`The template chosen for the ${label} welcome isn't on the number any more. Pick another one.`);
        // The built-in template chosen by hand is the same as choosing nothing.
        if (!t || t.name === builtin) { next[lang] = null; continue; }
        const problem = welcomeProblem(t, lang);
        if (problem) throw new Error(`${t.name} can't be the ${label} welcome. ${problem}`);
        const file = !!t.header && ["IMAGE", "VIDEO", "DOCUMENT"].includes(t.header.format);
        next[lang] = { id: t.id, name: t.name, language: t.language, headerFormat: t.header?.format ?? null, mediaUrl: file ? t.header?.mediaUrl ?? null : null, by: ctx.admin.email, at: iso() };
      }
      if (!Object.keys(next).length) throw new Error("Nothing to save.");
      s.welcome = { ...s.welcome, ...next };
      return welcomeView(s);
    },
  },

  audience: {
    async meta(): Promise<AudienceMeta> {
      const all = people(S()), list = all.filter((p) => p.phone && !p.duplicate);
      const partner = new Map(list.filter((p) => p.partnerId).map((p) => [p.partnerId!, p.partnerName ?? "Partner"]));
      return {
        accounts: all.length, withPhone: list.length, stopped: list.filter((p) => p.stopped).length,
        countries: tally(list.flatMap((p) => [...new Set([p.phoneCountry, p.shopCountry])])).map(([code, n]) => ({ code, n })),
        languages: tally(list.map((p) => p.locale.slice(0, 2))).map(([code, n]) => ({ code, n })),
        zones: tally(list.map((p) => p.zones[0])).map(([zone, n]) => ({ zone, n })),
        partners: tally(list.map((p) => p.partnerId)).map(([id, n]) => ({ id, name: partner.get(id) ?? "Partner", n })),
        sources: tally(list.map((p) => sourceGroup(p.source, !!p.partnerId))).map(([id, n]) => ({ id, n })),
      };
    },
  },

  automations: {
    async list() { const s = S(); return [...s.automations].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((a) => autoView(s, a)); },
    async preview(raw): Promise<AutomationPreview> {
      const s = S(), d = resolveDraft(s, { ...raw, name: raw.name || "preview" }), trigger = cleanTrigger(raw.trigger), e = effective(d.limits, limitDefaults(s.settings));
      // The frequency cap is judged when each message is due, not today.
      const a = buildAudience(s, d.audience, { category: category(d.t), templateNames: names(d.t, d.alts), limits: { ...e, capDay: 1e9, capWeek: 1e9 } });
      const now = Date.now(), def = trigger ? triggerDef(trigger.type) : null, holding = trigger ? a.recipients.filter((p) => triggerHolds(p, trigger)) : [];
      const next7d = trigger && def && def.kind !== "state" ? holding.filter((p) => { const b = triggerBase(p, trigger), at = b ? b.at + trigger.delay * MIN : NaN; return at >= now && at <= now + 7 * DAY; }).length : null;
      const v = variableProblems(d.t, d.variables, [d.t.language, ...Object.keys(d.alts)]);
      return { count: a.recipients.length, matched: a.matched, total: a.total, excluded: a.excluded, holds: holding.length, next7d, sample: a.recipients.slice(0, 6).map(samplePerson),
        problems: [...(d.t.blocked ? [`${d.t.name}: ${d.t.blocked}`] : []), ...(trigger ? [] : ["Pick when it is sent."]), ...v.fatal], notes: v.soft, state: def?.kind === "state" };
    },
    async save(raw) {
      const s = S(), d = resolveDraft(s, raw), trigger = cleanTrigger(raw.trigger);
      if (!trigger) throw new Error((raw.trigger as { type?: string } | undefined)?.type === "date" ? "Pick the date and time." : "Pick when it is sent.");
      const fields = { name: d.name, template: refOf(d.t), alts: d.alts, trigger, audience: d.audience, variables: d.variables, limits: d.limits };
      if (raw.id) {
        // Changing a rule while it runs would change who gets what mid-flight: it is edited while off.
        const a = s.automations.find((x) => x.id === Number(raw.id));
        if (!a || a.enabled) throw new Error("Turn the automation off before changing it.");
        Object.assign(a, fields);
        return a.id;
      }
      const id = Math.max(0, ...s.automations.map((a) => a.id)) + 1;
      s.automations.push({ id, ...fields, enabled: false, rehearsal: false, run: 0, enabledAt: null, enabledBy: null, pausedReason: null, lastRunAt: null, lastError: null, createdAt: iso() });
      return id;
    },
    async toggle(id, on, rehearsal, ctx) {
      const s = S(), a = s.automations.find((x) => x.id === id);
      if (!on) {
        if (a) { a.enabled = false; a.rehearsal = false; }
        // What was waiting for its hour is dropped: turning it on again starts from that moment.
        for (const r of s.sends) if (r.automationId === id && r.status === "queued") { r.status = "cancelled"; r.reason = "cancelled"; }
        return;
      }
      if (!a) throw new Error("That automation is gone.");
      const all = templates(s), t = all.find((x) => x.id === a.template.id);
      if (!t) throw new Error("Its template no longer exists.");
      if (t.blocked) throw new Error(`${t.name} can't be sent yet. ${t.blocked}`);
      for (const [lang, ref] of Object.entries(a.alts)) { const x = all.find((y) => y.id === ref.id); if (!x || x.blocked) throw new Error(`The ${lang} version (${ref.name}) can't be sent${x?.blocked ? `: ${x.blocked}` : "."} Save the automation again to drop it.`); }
      if (a.trigger.type === "date" && Date.parse(a.trigger.at!) < Date.now()) throw new Error("That date has passed. Pick a later one.");
      const maps = cleanVars(a.variables, t.slots.length), bad = variableProblems(t, maps, [t.language, ...Object.keys(a.alts)]).fatal[0];
      if (bad) throw new Error(bad);
      const may = automationOnDecision({ rehearsal, health: rehearsal ? { blocking: null } : s.health });
      if (!may.ok) throw new Error(may.message);
      Object.assign(a, { enabled: true, rehearsal, run: a.run + (rehearsal ? 1 : 0), enabledAt: iso(), enabledBy: ctx.admin.email, pausedReason: null, lastError: null });
      if (!rehearsal) return;
      // A rehearsal goes through every check and writes what would be sent. Nothing leaves. In the demo its first pass is
      // written at once: the people the trigger holds for today.
      const e = effective(a.limits, limitDefaults(s.settings)), now = Date.now();
      const who = buildAudience(s, a.audience, { category: category(t), templateNames: names(t, a.alts), limits: { ...e, capDay: 1e9, capWeek: 1e9 } }).recipients.filter((p) => triggerHolds(p, a.trigger)).slice(0, 25);
      for (const p of who) {
        const ref = pickTemplate({ id: t.id, name: t.name, lang: t.language }, a.alts, p.locale), use = all.find((x) => x.id === ref.id) ?? t, body = bodyFor(p, use, maps);
        s.sends.push({ id: ++s.seq + 900_000, phone: p.phone!, name: p.name, status: body ? "sent" : "skipped", reason: body ? null : "missing_variable", error: null, language: use.language, template: use.name, body,
          dueAt: iso(now), sentAt: body ? iso(now) : null, deliveredAt: null, readAt: null, repliedAt: null, stopped: false, campaignId: null, automationId: a.id, run: a.run, accountId: p.accountId });
      }
      a.lastRunAt = iso(now);
    },
    async remove(id) {
      const s = S();
      for (const r of s.sends) if (r.automationId === id && r.status === "queued") { r.status = "cancelled"; r.reason = "cancelled"; }
      s.automations = s.automations.filter((a) => a.id !== id);
    },
  },

  campaigns: {
    async list() { const s = S(); advance(s); return [...s.campaigns].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((c) => campView(s, c)); },
    async get(id) { const s = S(); advance(s); return campView(s, campOf(s, id)); },
    async preview(raw): Promise<CampaignPreview> {
      const s = S(), d = resolveDraft(s, { ...raw, name: raw.name || "preview" }), e = effective(d.limits, limitDefaults(s.settings)), cat = category(d.t), primary = { id: d.t.id, name: d.t.name, lang: d.t.language };
      const a = buildAudience(s, d.audience, { category: cat, templateNames: names(d.t, d.alts), limits: e });
      const byLang = new Map<string, { lang: string; template: string; n: number }>(), byCountry = new Map<string, number>(), messages: PreviewMessage[] = [];
      let noValue = 0;
      for (const p of a.recipients) {
        const ref = pickTemplate(primary, d.alts, p.locale), t = d.all.find((x) => x.id === ref.id) ?? d.t, body = bodyFor(p, t, d.variables);
        if (!body) { noValue++; continue; }
        byLang.set(t.id, { lang: t.language, template: t.name, n: (byLang.get(t.id)?.n ?? 0) + 1 });
        byCountry.set(p.country ?? "??", (byCountry.get(p.country ?? "??") ?? 0) + 1);
        // One real example per language version.
        if (!messages.some((m) => m.template === t.name) && messages.length < 4) messages.push({ person: samplePerson(p), template: t.name, language: t.language, header: t.header, body, footer: t.footer, buttons: t.buttons });
      }
      const v = variableProblems(d.t, d.variables, [d.t.language, ...Object.keys(d.alts)]), count = a.recipients.length - noValue, sched = cleanSchedule(raw.schedule);
      return {
        count, matched: a.matched, total: a.total, excluded: a.excluded, cost: estimateCost(a.recipients, cat, s.settings.rates), category: cat,
        byCountry: [...byCountry].sort((x, y) => y[1] - x[1]).map(([code, n]) => ({ code, n })), byLanguage: [...byLang.values()].sort((x, y) => y.n - x.n), messages, noValue,
        problems: [...(d.t.blocked ? [`${d.t.name} can't be sent. ${d.t.blocked}`] : []), ...v.fatal, ...(sched.mode === "at" && sched.at && Date.parse(sched.at) < Date.now() - 5 * MIN ? ["The date you picked has passed."] : []),
          ...(count === 0 && !v.fatal.length ? ["Nobody would get it with these filters."] : [])],
        notes: [...v.soft, ...(cat === "MARKETING" && !d.t.buttons.some((b) => b.id === "stop" || isStopText(b.label)) ? ["This template has no Stop button. People who can't stop the messages report the number instead."] : [])],
        dailyCap: s.settings.dailyCap, days: Math.max(1, Math.ceil(count / s.settings.dailyCap)), limits: e, health: s.health,
      };
    },
    async save(raw, ctx) {
      const s = S(), name = String(raw.name ?? "").trim().slice(0, 120);
      if (!name) throw new Error("Give the campaign a name.");
      // A draft may still have no template: it is kept as it is and completed later.
      const d = raw.templateId ? resolveDraft(s, raw) : null;
      const fields = { name, template: d ? refOf(d.t) : null, alts: d?.alts ?? {}, audience: cleanAudience(raw.audience), variables: d?.variables ?? [], schedule: cleanSchedule(raw.schedule), limits: cleanLimits(raw.limits) };
      if (raw.id) {
        const c = s.campaigns.find((x) => x.id === Number(raw.id));
        if (!c || c.status !== "draft") throw new Error("Only a draft can be changed.");
        Object.assign(c, fields);
        return c.id;
      }
      const id = Math.max(0, ...s.campaigns.map((c) => c.id)) + 1;
      s.campaigns.push({ id, status: "draft", ...fields, rehearsal: false, run: 0, rehearsedAt: null, startAt: null, excluded: null, testSentAt: null, confirmedAt: null, confirmedBy: null, startedAt: null, finishedAt: null,
        pausedReason: null, createdBy: ctx.admin.email, createdAt: iso(), fast: true, lastTick: Date.now() });
      return id;
    },
    async test(id, ctx) {
      // "Send test to me": the campaign's message to the admin's own number. The demo records that it was asked; nothing is sent.
      const s = S(), c = campOf(s, id);
      if (!c.template) throw new Error("Pick a template first.");
      const all = templates(s), me = people(s).find((p) => p.accountId === ctx.admin.id);
      if (!me?.phone) throw new Error("Your own account has no WhatsApp number here. Add yours to your account, then send the test.");
      if (me.stopped) throw new Error("Your own number asked to stop messages, so it gets nothing.");
      const ref = pickTemplate({ id: c.template.id, name: c.template.name, lang: c.template.lang }, c.alts, me.locale), t = all.find((x) => x.id === ref.id);
      if (!t) throw new Error("Its template no longer exists.");
      if (t.blocked) throw new Error(`${t.name} can't be sent. ${t.blocked}`);
      if (!bodyFor(me, t, cleanVars(c.variables, t.slots.length))) throw new Error("A blank has no value for your own account. Add a fallback, then send the test.");
      c.testSentAt = iso();
      return { to: me.phone, template: t.name };
    },
    async confirm(id, opts, ctx) {
      const s = S(), c = campOf(s, id);
      if (c.status !== "draft") throw new Error("This campaign has already been confirmed.");
      if (!c.template) throw new Error("Pick a template first.");
      const primary = { id: c.template.id, name: c.template.name, lang: c.template.lang }, all = templates(s), main = all.find((t) => t.id === primary.id);
      if (!main) throw new Error("Its template no longer exists.");
      if (main.blocked) throw new Error(`${main.name} can't be sent. ${main.blocked}`);
      const usable = Object.fromEntries(Object.entries(c.alts).filter(([, r]) => { const t = all.find((x) => x.id === r.id); return t && !t.blocked; }));
      const maps = cleanVars(c.variables, main.slots.length), e = effective(cleanLimits(c.limits), limitDefaults(s.settings));
      const bad = variableProblems(main, maps, [main.language]).fatal[0];
      if (bad) throw new Error(bad);
      // The engine's own decision: a real send needs sending not paused, the number connected and no account problem; a rehearsal none of them.
      const decide = (recipients: number, expect: number | null, now: number) =>
        confirmDecision({ status: c.status, rehearsal: opts.rehearsal, expect, recipients, paused: s.settings.paused, health: { connected: s.health.connected, blocking: s.health.blocking }, schedule: cleanSchedule(c.schedule) }, now);
      const early = decide(1, null, Date.now());
      if (!early.ok) throw new Error(early.message);
      const a = buildAudience(s, cleanAudience(c.audience), { category: category(main), templateNames: names(main, usable), limits: e });
      const picked = a.recipients.flatMap((p) => { const ref = pickTemplate(primary, usable, p.locale), t = all.find((x) => x.id === ref.id) ?? main, body = bodyFor(p, t, maps); return body ? [{ p, t, body }] : []; });
      const now = Date.now(), plan = decide(picked.length, opts.expect, now);
      if (!plan.ok) throw new Error(plan.message);
      const run = opts.rehearsal ? c.run + 1 : 0, seen = new Set<string>();
      Object.assign(c, { status: plan.status, rehearsal: opts.rehearsal, run: opts.rehearsal ? run : c.run, startAt: iso(plan.startAt), confirmedAt: iso(now), confirmedBy: ctx.admin.email, startedAt: plan.status === "sending" ? iso(now) : null,
        finishedAt: null, pausedReason: null, alts: usable, fast: true, lastTick: now,
        excluded: { ...a.excluded, ...(a.recipients.length - picked.length ? { missing_variable: a.recipients.length - picked.length } : {}) } } satisfies Partial<Camp>);
      // One row per number, never two. A rehearsal's rows carry its run number: they are checked and written, nothing leaves.
      let n = 0;
      picked.forEach(({ p, t, body }, i) => {
        if (seen.has(p.phone!)) return;
        seen.add(p.phone!); n++;
        s.sends.push({ id: ++s.seq + 900_000, phone: p.phone!, name: p.name, status: "queued", reason: null, error: null, language: t.language, template: t.name, body, dueAt: iso(plan.startAt + Math.round(i * plan.stepMs)),
          sentAt: null, deliveredAt: null, readAt: null, repliedAt: null, stopped: false, campaignId: id, automationId: null, run, accountId: p.accountId });
      });
      return { status: plan.status, recipients: n };
    },
    async action(id, what, ctx) {
      const s = S(), c = s.campaigns.find((x) => x.id === id);
      if (what === "pause") {
        if (!c || !["sending", "scheduled"].includes(c.status) || c.rehearsal) throw new Error("Only a campaign that is sending or scheduled can be paused.");
        c.status = "paused"; c.pausedReason = `Paused by ${ctx.admin.email}`;
      } else if (what === "resume") {
        if (!c || c.status !== "paused") throw new Error("Only a paused campaign can be resumed.");
        const later = !!c.startAt && Date.parse(c.startAt) > Date.now();
        c.status = later ? "scheduled" : "sending"; c.startedAt = c.startedAt ?? (later ? null : iso()); c.pausedReason = null; c.lastTick = Date.now();
      } else if (what === "cancel") {
        if (!c || !["sending", "scheduled", "paused"].includes(c.status)) throw new Error("This campaign isn't running.");
        c.status = c.rehearsal ? "draft" : "cancelled"; c.rehearsal = false; c.finishedAt = iso(); c.pausedReason = null;
        for (const r of s.sends) if (r.campaignId === id && r.status === "queued") { r.status = "cancelled"; r.reason = "cancelled"; }
      } else {
        if (!c || !["draft", "done", "cancelled"].includes(c.status)) throw new Error("Cancel the campaign before removing it.");
        s.campaigns = s.campaigns.filter((x) => x.id !== id);
      }
    },
    async duplicate(id, ctx) {
      const s = S(), c = s.campaigns.find((x) => x.id === id);
      if (!c) return 0;
      const copy = Math.max(0, ...s.campaigns.map((x) => x.id)) + 1;
      s.campaigns.push({ id: copy, name: `${c.name.slice(0, 110)} (copy)`, status: "draft", template: c.template, alts: c.alts, audience: c.audience, variables: c.variables, schedule: { mode: "now" }, limits: c.limits, rehearsal: false, run: 0,
        rehearsedAt: null, startAt: null, excluded: null, testSentAt: null, confirmedAt: null, confirmedBy: null, startedAt: null, finishedAt: null, pausedReason: null, createdBy: ctx.admin.email, createdAt: iso(), fast: true, lastTick: Date.now() });
      return copy;
    },
    async recipients(of, run, status, offset) {
      const s = S();
      advance(s);
      const groups: Record<string, string[]> = { queued: ["queued", "sending"], sent: ["sent", "delivered", "read"], delivered: ["delivered", "read"], read: ["read"], failed: ["failed"], skipped: ["skipped", "cancelled"] };
      const st = status && groups[status] ? groups[status]! : null, when = (r: Send) => r.sentAt ?? r.dueAt;
      const all = ("campaignId" in of ? campRows(s, of.campaignId, run) : autoRows(s, of.automationId, run)).filter((r) => !st || st.includes(r.status))
        .sort((a, b) => when(b).localeCompare(when(a)) || b.id - a.id), from = Math.max(0, offset);
      const rows = all.slice(from, from + 50).map(({ campaignId: _c, automationId: _a, run: _r, accountId: _i, live: _l, ...row }): RecipientRow => ({ ...row, stopped: row.stopped || s.stopped.has(row.phone) }));
      return { rows, more: all.length > from + 50 };
    },
  },

  ai: {
    async overview(): Promise<AiOverview> {
      const s = S();
      return {
        settings: s.ai,
        agents: [...s.agents].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.toLowerCase().localeCompare(b.name.toLowerCase())).map((a) => ({ ...a, answers7d: s.agentStats.get(a.id)?.answers7d ?? 0, chats7d: s.agentStats.get(a.id)?.chats7d ?? 0 })),
        rules: [...s.rules].sort((a, b) => a.position - b.position || a.id - b.id),
        defaults: { instructions: readableInstructions(defaultInstructions(BRAND)), fixed: fixedRulesText(), knowledgeChars: 4180, moves: MOVES }, ready: true,
      };
    },
    async enable(on, ctx) { const s = S(), now = iso(); s.ai = { enabled: on, since: on && !s.ai.enabled ? now : s.ai.since, updatedBy: ctx.admin.email, updatedAt: now }; return s.ai; },
    async activity(agentId) {
      const s = S(), st = s.agentStats.get(agentId);
      if (!s.agents.some((a) => a.id === agentId)) return null;
      return { replies24h: st?.replies24h ?? 0, replies7d: st?.answers7d ?? 0, chats7d: st?.chats7d ?? 0, left: (st?.left ?? []).map((x) => ({ why: x.why, label: AI_LEFT[x.why] ?? x.why, n: x.n })), handovers7d: st?.handovers7d ?? 0,
        chatsOff: [...s.chats.values()].filter((c) => c.aiOff).map((c) => c.phone) };
    },
    async saveAgent(raw, ctx) {
      const s = S(), id = raw.id === undefined || raw.id === null ? null : idOf(raw.id), cur = id === null ? null : s.agents.find((a) => a.id === id) ?? null;
      if (raw.id !== undefined && raw.id !== null && !cur) throw new Error("That agent doesn't exist any more. Reload the page.");
      const name = String(raw.name ?? "").replace(/\s+/g, " ").trim();
      if (!name) throw new Error("Give the agent a name.");
      if (name.length > 60) throw new Error("The agent's name is too long (60 characters at most).");
      if (s.agents.some((a) => a.id !== cur?.id && a.name.toLowerCase() === name.toLowerCase())) throw new Error(`Another agent is already called “${name}”.`);
      const countries = cur?.isDefault ? [] : [...new Set((Array.isArray(raw.countries) ? raw.countries : []).map(String).filter((c) => /^[A-Z]{2}$/.test(c)))].sort();
      if (!cur?.isDefault && !countries.length) throw new Error("Pick at least one country for this agent.");
      const clash = countryClash(s.agents, cur?.id ?? null, countries);
      if (clash) throw new Error(`${countryName(clash.country)} already belongs to “${clash.agent.name}”. A country has one agent: remove it there first.`);
      const text = customInstructions(raw.instructions, defaultInstructions(BRAND));
      if ((text?.length ?? 0) > 12_000) throw new Error("The instructions are too long (12,000 characters at most).");
      const agent: Agent = { id: cur?.id ?? Math.max(0, ...s.agents.map((a) => a.id)) + 1, name, emoji: [...String(raw.emoji ?? "").trim()].slice(0, 4).join("") || null, isDefault: !!cur?.isDefault, countries, instructions: text,
        filters: cleanAiFilters(raw.filters, TZ), teamPauseMin: clamp(raw.teamPauseMin, 0, 1440, 30), maxPerHour: clamp(raw.maxPerHour, 1, 30, 4), enabled: cur ? cur.enabled : raw.enabled === true, updatedBy: ctx.admin.email, updatedAt: iso() };
      s.agents = cur ? s.agents.map((a) => (a.id === cur.id ? agent : a)) : [...s.agents, agent];
      return agent;
    },
    async toggleAgent(id, on, ctx) {
      const a = S().agents.find((x) => x.id === idOf(id));
      if (!a) throw new Error("That agent doesn't exist any more. Reload the page.");
      a.enabled = on; a.updatedBy = ctx.admin.email; a.updatedAt = iso();
    },
    async removeAgent(id) {
      const s = S(), a = s.agents.find((x) => x.id === idOf(id));
      if (!a || a.isDefault) throw new Error("The Default agent can't be deleted (switch it off instead), or this agent is already gone.");
      // Its countries go back to the Default agent; its rules stop with it.
      s.agents = s.agents.filter((x) => x.id !== a.id); s.rules = s.rules.filter((r) => r.agentId !== a.id); s.agentStats.delete(a.id);
    },
    async saveRule(raw) {
      const s = S(), d = cleanRule(raw, MOVES), id = raw.id === undefined || raw.id === null ? null : idOf(raw.id);
      if (d.agentId !== null && !s.agents.some((a) => a.id === d.agentId)) throw new Error("That agent doesn't exist any more. Reload the page.");
      const cur = id === null ? null : s.rules.find((r) => r.id === id);
      if (id !== null && !cur) throw new Error("That rule doesn't exist any more. Reload the page.");
      const rule: Rule = cur ? { ...cur, ...d, id: cur.id, updatedAt: iso() }
        : { ...d, id: Math.max(0, ...s.rules.map((r) => r.id)) + 1, position: Math.max(0, ...s.rules.map((r) => r.position)) + 1, enabled: raw.enabled === true, uses: 0, lastUsedAt: null, updatedAt: iso() };
      s.rules = cur ? s.rules.map((r) => (r.id === cur.id ? rule : r)) : [...s.rules, rule];
      return rule;
    },
    async toggleRule(id, on) {
      const r = S().rules.find((x) => x.id === idOf(id));
      if (!r) throw new Error("That rule doesn't exist any more. Reload the page.");
      r.enabled = on; r.updatedAt = iso();
    },
    async removeRule(id) {
      const s = S(), n = s.rules.length;
      s.rules = s.rules.filter((r) => r.id !== idOf(id));
      if (s.rules.length === n) throw new Error("That rule is already gone.");
    },
    async orderRules(ids) {
      const s = S(), order = (Array.isArray(ids) ? ids : []).map(idOf).filter((x): x is number => x !== null).slice(0, 500);
      const rest = s.rules.filter((r) => !order.includes(r.id)).sort((a, b) => a.position - b.position).map((r) => r.id);
      [...order, ...rest].forEach((id, i) => { const r = s.rules.find((x) => x.id === id); if (r) r.position = i + 1; });
    },
    async linkInfo(url) {
      const id = youtubeId(url);
      // No call to YouTube: a canned title, and no thumbnail (the ids of the demo don't exist there).
      return id ? { title: id === "DEMOtour001" ? "Northwind in 90 seconds" : "A demo video (titles are read from YouTube in a real app)", thumb: null, youtube: true } : { title: null, thumb: null, youtube: false };
    },
    async draft(countries) {
      const where = countries.filter((c) => /^[A-Z]{2}$/.test(c)).map(countryName), list = where.length > 1 ? `${where.slice(0, -1).join(", ")} and ${where[where.length - 1]}` : where[0] ?? "every country";
      return `You answer WhatsApp messages for ${BRAND}, for customers in ${list}.

Language: answer in the language and the dialect of their last message, the way people there really write on WhatsApp. Greet back first when they greet. Keep it short, warm and natural, with one emoji at most.

Prices: only the ones on the knowledge sheet, in US dollars. Say that the invoice can show the local currency. Never invent a discount.

Local habits: people in ${where[0] ?? "these countries"} often ask for a call before they pay. Offer the demo link once, then answer their question.

- Solve it first: give the exact path and steps from the sheet, as short numbered lines (5 at most), then ask what they see if it still doesn't work.
- A refund, a disputed charge, a blocked account or "I want a person": say a teammate will reply here soon, and stop there.
- Never promise a feature or a date that isn't on the sheet.

(Demo: this draft is canned. In a real app the AI writes it for the countries you picked.)`;
    },
    async searchContacts(q): Promise<ContactHit[]> {
      const k = fold(q), d = digits(q);
      return people(S()).filter((p) => p.phone && !p.duplicate && (!k || fold(p.name).includes(k) || p.email.toLowerCase().includes(k) || (d.length >= 3 && p.phone.includes(d)))).slice(0, 8)
        .map((p) => ({ accountId: p.accountId, name: p.name, email: p.email, shop: p.shopName, country: p.country, orders30d: p.orders30d, stores: p.stores }));
    },
    async test(a): Promise<AiTest> {
      const s = S(), d = a.draft, dId = d && d.id !== null && d.id !== undefined ? Number(d.id) : null, base = s.agents.find((x) => x.id === dId);
      // The agent on screen replaces its saved version; one that isn't saved yet joins the others as agent 0.
      const edited: Agent | null = d ? { id: base?.id ?? 0, name: String(d.name ?? base?.name ?? "New agent").trim() || "New agent", emoji: null, isDefault: !!base?.isDefault,
        countries: base?.isDefault ? [] : Array.isArray(d.countries) ? d.countries.map(String).filter((c) => /^[A-Z]{2}$/.test(c)) : base?.countries ?? [],
        instructions: base?.instructions ?? null, filters: d.filters === undefined ? base?.filters ?? {} : cleanAiFilters(d.filters, TZ), teamPauseMin: base?.teamPauseMin ?? 30, maxPerHour: base?.maxPerHour ?? 4, enabled: true, updatedBy: null, updatedAt: iso() } : null;
      const editedOn = base ? base.enabled : d?.enabled === true;
      const agents = edited ? [...s.agents.filter((x) => x.id !== edited.id).map((x) => ({ ...x, countries: x.countries.filter((c) => !edited.countries.includes(c)) })), edited] : s.agents;
      const real = a.contactId ? people(s).find((p) => p.accountId === a.contactId && p.phone) ?? null : null;
      const country = real ? chatCountry(real.phone!, real.country) : a.country, route = routeFor(agents, country);
      const none = { reply: null, lang: null, handover: null, ticket: null, rule: null, parts: [] as RulePart[], messages: [] as string[], context: null, move: null };
      if (!route) return { ...none, left: "agent_off", agent: null, country };
      const agent = { id: route.owner.id, name: route.owner.name, isDefault: route.owner.isDefault, on: edited && route.owner.id === edited.id ? editedOn : !!route.agent };
      if (!route.agent) return { ...none, left: "agent_off", agent, country };
      const known = !!real || a.known, left = aiLeaves(route.agent.filters, { merchant: known });
      if (left) return { ...none, left, agent, country };
      const text = a.text.slice(0, 1024), lang = langOf(text);
      if (route.agent.filters.languages?.length && !route.agent.filters.languages.includes(lang)) return { ...none, left: "language", lang, agent, country };
      const view = real ? viewOf(s, real.phone!) : null, first = real ? real.firstName : known ? "Sara" : null;
      const context = view?.block ?? (known ? `THIS CONTACT (${BRAND}'s own records): Sara Ahmed · language en · Sara Home${country ? ` · ${countryName(country)}` : ""}\nNEXT MOVE: none right now.` : `THIS CONTACT: Not a known contact yet (${BRAND} has no record of this number).\nNEXT MOVE: none right now.`);
      // Every rule of this agent, also the ones still off (they fire only in the test), top to bottom, by the package's own matcher.
      const rules = [...s.rules].sort((x, y) => x.position - y.position).filter((r) => r.agentId === null || r.agentId === route.owner.id);
      const cand = ruleCandidates(rules.map((r) => ({ ...r, enabled: true })), { text, at: Date.now(), firstEver: !real, joinedAt: real ? Date.parse(real.createdAt) : null, storeAt: real?.firstStoreAt ? Date.parse(real.firstStoreAt) : null, used: new Set() });
      const rule = cand.asks.find((r) => asksAbout(r, text)) ?? cand.instant, say = SAY[lang] ?? SAY.en!, hi = first ? ` ${first}` : "";
      const topic = route.agent.filters.handover?.find((h) => fold(text).includes(fold(h))) ?? (/\b(human|real person|agent|someone|conseiller|موظف)\b/i.test(text) ? "asks for a person" : null);
      const general = /^\W*(hi|hello|hey|bonjour|bonsoir|salut|مرحبا|السلام|اهلا|أهلا)(?![\p{L}])/iu.test(text) && text.length < 40 ? say.hello : /pric|cost|how much|combien|prix|tarif|سعر|بكم/i.test(text) ? say.price : say.other;
      if (rule) {
        const parts = partsFor(rule.reply, lang);
        return { reply: rule.reply.mode === "ai" ? (topic ? say.human : general === say.other ? say.rule : general)(hi) : null, left: null, lang, handover: rule.handover ? `Rule: ${rule.name}` : topic, ticket: null, agent, country,
          rule: { id: rule.id, name: rule.name, off: !rules.find((r) => r.id === rule.id)?.enabled }, parts, messages: partMessages(parts, ORIGIN), context, move: view?.move ?? null };
      }
      const reply = (topic ? say.human : general)(hi);
      return { reply, left: null, lang, handover: topic, ticket: null, agent, country, rule: null, parts: [], messages: [], context, move: view?.move ?? null };
    },
  },

  media: {
    /** An upload: checked by its content like the real engine, kept in memory, served back by read(). */
    async save(input, name, claimed): Promise<SavedMedia> {
      const bytes = Buffer.from(input), ext = bytes.length >= 12 ? sniff(bytes, claimed.toLowerCase(), name) : null, t = ext ? MEDIA_TYPES[ext] : undefined;
      if (!ext || !t) throw new Error("WhatsApp can't carry this kind of file. Use .ogg, .mp3 or .m4a for a voice note, .jpg or .png for an image, .mp4 for a video, or a PDF.");
      if (bytes.length > t.maxMb * 1024 * 1024) throw new Error(`This file is too big: WhatsApp takes ${t.maxMb} MB at most for ${t.media === "file" ? "a PDF here" : t.media === "voice" ? "a voice note" : `a${t.media === "image" ? "n" : ""} ${t.media}`}.`);
      const s = S(), id = randomBytes(16).toString("hex");
      if (s.media.size > 200) for (const k of [...s.media.keys()].slice(5, 60)) s.media.delete(k);
      s.media.set(`${id}.${ext}`, { data: bytes, mime: t.mime });
      return { url: `${MEDIA_PATH}/${id}.${ext}`, media: t.media, mime: t.mime, size: bytes.length, name: name.replace(/[^\p{L}\p{N} ._()-]/gu, "").trim().slice(0, 120) || `file.${ext}` };
    },
    async read(file) { return S().media.get(file) ?? null; },
  },

  alerts: {
    async ping(): Promise<{ now: string; alerts: AlertRow[] }> {
      const s = S(), now = Date.now();
      s.alerts.firstPing ??= now;
      if (s.alerts.fired || now - s.alerts.firstPing < 20_000) return { now: iso(now), alerts: [] };
      // Once, 20 seconds after the bell first asked: one chat that is waiting for an answer.
      s.alerts.fired = true;
      const c = [...s.chats.values()].filter((x) => x.unread && !s.stopped.has(x.phone)).sort((x, y) => y.unread - x.unread)[0];
      const last = c?.messages[c.messages.length - 1];
      return { now: iso(now), alerts: c && last ? [{ id: `demo-alert-${c.phone}`, phone: c.phone, name: personOf(s, c.phone)?.name ?? c.name, body: last.text, created_at: last.at }] : [] };
    },
    async deviceOn() { return false; },
    async subscribe() { /* the demo has no push service */ },
    async unsubscribe() { /* nothing was kept */ },
  },
};
