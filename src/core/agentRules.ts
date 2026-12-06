// The WhatsApp AI agents: which agent a chat belongs to, and each agent's reply rules. Pure: no database, no network, so the
// screens and the tests read the same code as the worker.
//
// Routing: a chat's country comes from its number. Where several countries share a calling code (+1 US/CA…, +7 RU/KZ, +44 GB/JE…)
// the country the host knows for the contact (their store, their profile) decides. The chat goes to the agent that has that
// country, else to the Default agent. An agent that is switched off leaves its countries to the team: they do NOT fall back to
// the Default agent.
//
// Rules ("reply with media if they ask for X", one per row): WHEN the person asks about a topic (the AI decides, in any
// language), or the message contains exact words, or a real event holds when they write (first message of a new number,
// signed up / created a store in the last N days) → REPLY with fixed messages in order (text, link, voice note, image, video, PDF),
// or the AI's own answer followed by them. The first matching rule from the top wins.
import { getCountries, getCountryCallingCode, parsePhoneNumberFromString } from "libphonenumber-js";
import { DEFAULT_TZ, localParts } from "./rules.ts";

const digits = (p: string | null | undefined) => String(p ?? "").replace(/\D/g, "");
const str = (v: unknown, max: number) => String(v ?? "").replace(/\r\n/g, "\n").trim().slice(0, max);

// ── Filters of one agent ────────────────────────────────────────────────────────────────────────────────────────────────────
export type AiHours = { mode: "always" | "office" | "outside"; /** Minutes after midnight in `tz`. */ from: number; to: number; /** 1 = Monday … 7 = Sunday. */ days: number[]; tz: string };
/** `who: "merchants"` = only numbers the host knows as a contact (the name is kept from the first host of this code). */
export type AiFilters = { who?: "merchants"; languages?: string[]; hours?: AiHours; handover?: string[] };

/** `tz`: the zone the office hours fall back to when the form sent none (or one that does not exist). */
export function cleanAiFilters(raw: unknown, tz: string = DEFAULT_TZ): AiFilters {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>, out: AiFilters = {};
  if (r.who === "merchants") out.who = "merchants";
  const list = (v: unknown, re: RegExp, cap: number) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter((x) => re.test(x)))].slice(0, cap) : []);
  const languages = list(r.languages, /^[a-z]{2}$/, 40), handover = list(r.handover, /^[^\n\r]{2,80}$/, 20);
  if (languages.length) out.languages = languages;
  if (handover.length) out.handover = handover;
  const h = (r.hours && typeof r.hours === "object" ? r.hours : {}) as Record<string, unknown>;
  if (h.mode === "office" || h.mode === "outside") {
    const from = Math.min(1439, Math.max(0, Math.round(Number(h.from)) || 0)), to = Math.min(1440, Math.max(1, Math.round(Number(h.to)) || 0));
    const days = (Array.isArray(h.days) ? [...new Set(h.days.map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort() : []);
    let zone = typeof h.tz === "string" ? h.tz : tz;
    try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); } catch { zone = tz; }
    if (to > from && days.length) out.hours = { mode: h.mode, from, to, days, tz: zone };
  }
  return out;
}
/** The filters that need no AI: why this message is left to the team, or null. */
export function aiLeaves(f: AiFilters, ctx: { merchant: boolean; at?: number }): string | null {
  if (f.who === "merchants" && !ctx.merchant) return "not_merchant";
  if (f.hours && f.hours.mode !== "always") {
    const { min, dow } = localParts(f.hours.tz, ctx.at ?? Date.now()), inside = f.hours.days.includes(dow) && min >= f.hours.from && min < f.hours.to;
    if (f.hours.mode === "office" ? !inside : inside) return "hours";
  }
  return null;
}

// ── Agents and routing ──────────────────────────────────────────────────────────────────────────────────────────────────────
export type Agent = {
  id: number; name: string; emoji: string | null; isDefault: boolean; /** ISO codes; empty for the Default agent. */ countries: string[];
  /** null = the engine's built-in text. */ instructions: string | null; filters: AiFilters; teamPauseMin: number; maxPerHour: number; enabled: boolean; updatedBy: string | null; updatedAt: string;
};

let sharing: Map<string, string[]> | null = null;
/** The countries that use this calling code. */
function sharers(code: string): string[] {
  if (!sharing) { sharing = new Map(); for (const c of getCountries()) { const k = getCountryCallingCode(c); sharing.set(k, [...(sharing.get(k) ?? []), c]); } }
  return sharing.get(code) ?? [];
}
/** True when the number alone can't name one country (its calling code is shared): the country the host knows is needed. */
export function sharedCode(phone: string): boolean {
  const p = parsePhoneNumberFromString(`+${digits(phone)}`);
  return !!p && sharers(p.countryCallingCode).length > 1;
}
/** The chat's country: from the number; inside a shared calling code the store's country wins; a number that can't be read falls
 *  back to the store's country. null = unknown (the Default agent's). */
export function chatCountry(phone: string, storeCountry?: string | null): string | null {
  const store = storeCountry && /^[A-Z]{2}$/.test(storeCountry) ? storeCountry : null;
  const p = parsePhoneNumberFromString(`+${digits(phone)}`);
  if (!p) return store;
  const group = sharers(p.countryCallingCode);
  if (group.length > 1 && store && group.includes(store)) return store;
  return p.country ?? (group.length === 1 ? group[0]! : null) ?? store;
}

export type Route = { /** The agent this country belongs to. */ owner: Agent; /** Who answers: the owner when it is on, else nobody (the team). */ agent: Agent | null; country: string | null };
export function routeFor(agents: Agent[], country: string | null): Route | null {
  const owner = (country ? agents.find((a) => !a.isDefault && a.countries.includes(country)) : undefined) ?? agents.find((a) => a.isDefault);
  return owner ? { owner, agent: owner.enabled ? owner : null, country } : null;
}
/** The other agent that already has one of these countries (each country belongs to one agent). */
export function countryClash(agents: Agent[], id: number | null, countries: string[]): { agent: Agent; country: string } | null {
  for (const a of agents) { if (a.id === id || a.isDefault) continue; const c = a.countries.find((x) => countries.includes(x)); if (c) return { agent: a, country: c }; }
  return null;
}

// ── Reply rules ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type MediaKind = "voice" | "image" | "video" | "file";
export type RulePart =
  | { kind: "text"; text: string }
  | { kind: "link"; url: string; text: string; /** The page's title (YouTube), for the editor only. */ title?: string }
  | { kind: "media"; media: MediaKind; /** `${mediaPath}/<32 hex>.<ext>`, uploaded by an admin. */ url: string; name: string; mime: string; size: number; seconds?: number; caption: string };
export type RuleReply = { /** fixed = these messages are the whole answer · ai = the AI answers, then these are added. */ mode: "fixed" | "ai"; parts: RulePart[]; /** The same reply in other languages, by ISO code. */ variants?: Record<string, RulePart[]> };
export type RuleWhen =
  | { kind: "asks"; topic: string; examples: string[] }
  | { kind: "contains"; words: string[] }
  | { kind: "first_message" }
  | { kind: "signed_up"; days: number }
  | { kind: "store_created"; days: number };
export type RuleDraft = { id?: number; agentId: number | null; name: string; when: RuleWhen; reply: RuleReply; once: boolean; handover: boolean; move: string | null };
export type Rule = RuleDraft & { id: number; position: number; enabled: boolean; uses: number; lastUsedAt: string | null; updatedAt: string };

/** A "next move" of the contact panel a rule can belong to: the rule's link or media is offered with that move. The host
 *  supplies its own list (the steps of its own journey); the package has none built in. */
export type MoveDef = { key: string; title: string };
export type MoveKey = string;
/** Kept for the code that imports it: empty, because the moves are the host's. Pass your list to cleanRule. */
export const MOVES: readonly MoveDef[] = [];

/** A stored file's path: any path prefix (the host's `mediaPath`), then 32 hex characters and a known extension. */
export const MEDIA_URL = /^\/[\w\/-]*[0-9a-f]{32}\.(ogg|mp3|m4a|aac|webm|jpg|png|mp4|pdf)$/;
/** What an upload may be, by extension: its kind, the type it is served as, and WhatsApp's own size limit. */
export const MEDIA_TYPES: Record<string, { media: MediaKind; mime: string; maxMb: number }> = {
  ogg: { media: "voice", mime: "audio/ogg", maxMb: 16 }, mp3: { media: "voice", mime: "audio/mpeg", maxMb: 16 }, m4a: { media: "voice", mime: "audio/mp4", maxMb: 16 },
  aac: { media: "voice", mime: "audio/aac", maxMb: 16 }, webm: { media: "voice", mime: "audio/webm", maxMb: 16 },
  jpg: { media: "image", mime: "image/jpeg", maxMb: 5 }, png: { media: "image", mime: "image/png", maxMb: 5 }, mp4: { media: "video", mime: "video/mp4", maxMb: 16 }, pdf: { media: "file", mime: "application/pdf", maxMb: 16 },
};
export const MEDIA_LABEL: Record<MediaKind, string> = { voice: "Voice note", image: "Image", video: "Video", file: "PDF" };
/** The longest free message the provider takes. */
export const MESSAGE_MAX = 1024;
export const youtubeId = (url: string) => url.match(/^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/)?.[1] ?? null;

function cleanParts(raw: unknown, where: string): RulePart[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length > 6) throw new Error(`${where}: 6 messages at most in one rule.`);
  return raw.map((x, i): RulePart => {
    const p = (x && typeof x === "object" ? x : {}) as Record<string, unknown>, n = `${where}, message ${i + 1}`;
    if (p.kind === "text") {
      const text = str(p.text, MESSAGE_MAX + 1);
      if (!text) throw new Error(`${n}: write the text.`);
      if (text.length > MESSAGE_MAX) throw new Error(`${n}: ${MESSAGE_MAX.toLocaleString("en-US")} characters at most.`);
      return { kind: "text", text };
    }
    if (p.kind === "link") {
      const url = str(p.url, 500), text = str(p.text, 600), title = str(p.title, 200);
      let ok = false;
      try { const u = new URL(url); ok = (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".") && !/\s/.test(url); } catch { /* not a link */ }
      if (!ok) throw new Error(`${n}: paste a full link, starting with https://`);
      if (text.length + url.length + 1 > MESSAGE_MAX) throw new Error(`${n}: the line and the link are too long together.`);
      return { kind: "link", url, text, ...(title ? { title } : {}) };
    }
    if (p.kind === "media") {
      const url = str(p.url, 300), ext = url.split(".").pop() ?? "", t = MEDIA_TYPES[ext];
      if (!MEDIA_URL.test(url) || !t) throw new Error(`${n}: upload the file first.`);
      const caption = str(p.caption, 700), seconds = Math.round(Number(p.seconds));
      return { kind: "media", media: t.media, url, name: str(p.name, 120) || `file.${ext}`, mime: t.mime, size: Math.max(0, Math.round(Number(p.size)) || 0), ...(seconds > 0 && seconds < 3600 ? { seconds } : {}), caption };
    }
    throw new Error(`${n}: pick what to send.`);
  });
}

/** A rule as typed by an admin → what is stored. Throws with a sentence the admin can act on.
 *  `moves`: the host's next moves; a rule's move is kept only when it is one of them (no list = no move). */
export function cleanRule(raw: Record<string, unknown>, moves: readonly MoveDef[] = MOVES): RuleDraft {
  const name = str(raw.name, 81);
  if (!name) throw new Error("Give the rule a name.");
  if (name.length > 80) throw new Error("The rule's name is too long (80 characters at most).");
  const w = (raw.when && typeof raw.when === "object" ? raw.when : {}) as Record<string, unknown>;
  const lines = (v: unknown, cap: number, max: number) => (Array.isArray(v) ? [...new Set(v.map((x) => str(x, max)).filter(Boolean))].slice(0, cap) : []);
  const days = (v: unknown) => Math.min(90, Math.max(1, Math.round(Number(v)) || 7));
  let when: RuleWhen;
  if (w.kind === "asks") {
    const topic = str(w.topic, 200);
    if (topic.length < 3) throw new Error("Say what the person asks about, in a few words.");
    when = { kind: "asks", topic, examples: lines(w.examples, 8, 160) };
  } else if (w.kind === "contains") {
    const words = lines(w.words, 30, 60).filter((x) => x.length >= 2);
    if (!words.length) throw new Error("Add at least one word or phrase (2 letters or more).");
    when = { kind: "contains", words };
  } else if (w.kind === "first_message") when = { kind: "first_message" };
  else if (w.kind === "signed_up" || w.kind === "store_created") when = { kind: w.kind, days: days(w.days) };
  else throw new Error("Pick when the rule applies.");
  const r = (raw.reply && typeof raw.reply === "object" ? raw.reply : {}) as Record<string, unknown>;
  const parts = cleanParts(r.parts, "Reply");
  if (!parts.length) throw new Error("Add at least one message to the reply.");
  const variants: Record<string, RulePart[]> = {};
  if (r.variants && typeof r.variants === "object") for (const [lang, v] of Object.entries(r.variants as Record<string, unknown>).slice(0, 12)) {
    if (!/^[a-z]{2}$/.test(lang)) continue;
    const p = cleanParts(v, `Reply in “${lang}”`);
    if (p.length) variants[lang] = p;
  }
  const agentId = raw.agentId === null || raw.agentId === undefined || raw.agentId === "" ? null : Number(raw.agentId);
  if (agentId !== null && !(Number.isInteger(agentId) && agentId > 0)) throw new Error("That agent doesn't exist.");
  const move = typeof raw.move === "string" && moves.some((m) => m.key === raw.move) ? raw.move : null;
  return { agentId, name, when, reply: { mode: r.mode === "ai" ? "ai" : "fixed", parts, ...(Object.keys(variants).length ? { variants } : {}) }, once: raw.once !== false, handover: raw.handover === true, move };
}

/** Lower case, without accents, Arabic vowel marks or the letter variants people type differently (أ إ آ → ا, ى → ي, ة → ه). */
export const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ًͯ-ٰٟـ]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/\s+/g, " ").trim();
/** The first of these words or phrases the text contains. Latin words match whole (so "pix" doesn't match "pixel"); Arabic ones
 *  also match glued to a prefix (وبالبكسل), as people write them. */
export function containsWord(text: string, words: string[]): string | null {
  const t = fold(text);
  for (const w of words) {
    const k = fold(w);
    if (!k) continue;
    if (/[؀-ۿ]/.test(k)) { if (t.includes(k)) return w; continue; }
    if (new RegExp(`(?<![\\p{L}\\p{N}])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(t)) return w;
  }
  return null;
}

const DAY = 86_400_000;
/** What the code knows when a message arrives. */
export type RuleCtx = { /** Everything they wrote since our last message. */ text: string; /** When they wrote. */ at: number; /** No earlier message from this number. */ firstEver: boolean;
  /** When the contact signed up / their newest store was created (null: not a contact, no store). */ joinedAt: number | null; storeAt: number | null; /** "Once per chat" rules already used here. */ used: ReadonlySet<number> };
const live = (r: Rule, ctx: RuleCtx) => r.enabled && !(r.once && ctx.used.has(r.id));
/** Does a rule that needs no AI hold? */
export function ruleHolds(r: Rule, ctx: RuleCtx): boolean {
  switch (r.when.kind) {
    case "contains": return !!containsWord(ctx.text, r.when.words);
    case "first_message": return ctx.firstEver;
    case "signed_up": return ctx.joinedAt !== null && ctx.at - ctx.joinedAt < r.when.days * DAY;
    case "store_created": return ctx.storeAt !== null && ctx.at - ctx.storeAt < r.when.days * DAY;
    default: return false;
  }
}
/** The rules in the order they are checked (top to bottom): the first word / event rule that holds, and the "asks about" rules
 *  above it, which only the AI can judge. When `instant` is a fixed reply and nothing is above it, no AI is needed at all. */
export function ruleCandidates(rules: Rule[], ctx: RuleCtx): { instant: Rule | null; asks: Rule[] } {
  const asks: Rule[] = [];
  for (const r of rules) {
    if (!live(r, ctx)) continue;
    if (r.when.kind === "asks") { asks.push(r); continue; }
    if (ruleHolds(r, ctx)) return { instant: r, asks };
  }
  return { instant: null, asks };
}
/** The reply in the chat's language when the rule has that variant, else its main reply. */
export const partsFor = (reply: RuleReply, lang: string | null): RulePart[] => (lang && reply.variants?.[lang]?.length ? reply.variants[lang]! : reply.parts);
/** The language of a text when its script says it (Arabic letters = ar); null = can't tell. */
export const scriptLang = (text: string): string | null => (/[؀-ۿ]/.test(text) ? "ar" : null);

/** What is really sent for each part when the provider sends free messages as text only: a voice note, image, video or PDF
 *  goes as its link, which opens when tapped. `origin` = the host's public origin ("https://app.example.com"). */
export function partMessages(parts: RulePart[], origin: string): string[] {
  return parts.map((p) => (p.kind === "text" ? p.text : p.kind === "link" ? [p.text, p.url].filter(Boolean).join("\n") : [p.caption, `${origin.replace(/\/$/, "")}${p.url}`].filter(Boolean).join("\n")).slice(0, MESSAGE_MAX));
}

/** WhatsApp's customer-service window: a business may write freely only in the 24 hours after the customer's last message. */
export const WINDOW_MS = 24 * 3_600_000;
/** Kept back from the window, so a message that is on its way never arrives after it closed. */
export const WINDOW_MARGIN_MS = 120_000;
/** Is the window still open? `theirLastAt` = when they last wrote (ms). Closed 2 minutes early, on purpose. */
export const windowOpen = (theirLastAt: number, now = Date.now()) => now - theirLastAt < WINDOW_MS - WINDOW_MARGIN_MS;

// ── A rule as a sentence (the rows of the rules screen) ─────────────────────────────────────────────────────────────────────
const q = (s: string, max = 44) => `“${s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s}”`;
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds) % 60).padStart(2, "0")}`;
/** `contact`: the host's word for the people who write ("customer", "member"…). */
export function whenText(w: RuleWhen, contact = "contact"): string {
  switch (w.kind) {
    case "asks": return `${contact} asks about ${q(w.topic)}`;
    case "contains": return `message contains ${w.words.slice(0, 3).map((x) => q(x, 20)).join(", ")}${w.words.length > 3 ? ` +${w.words.length - 3}` : ""}`;
    case "first_message": return "a new number writes for the first time";
    case "signed_up": return `they write within ${w.days} day${w.days === 1 ? "" : "s"} of signing up`;
    case "store_created": return `they write within ${w.days} day${w.days === 1 ? "" : "s"} of creating a store`;
  }
}
export function partText(p: RulePart): string {
  if (p.kind === "text") return `text ${q(p.text)}`;
  if (p.kind === "link") return `${youtubeId(p.url) ? "YouTube link" : "link"} ${q(p.title || p.text || p.url.replace(/^https?:\/\/(www\.)?/, ""))}`;
  return `${p.media === "file" ? "PDF" : MEDIA_LABEL[p.media].toLowerCase()}${p.seconds ? ` (${clock(p.seconds)})` : ""}${p.caption ? ` ${q(p.caption, 30)}` : ""}`;
}
export const replyText = (r: RuleReply) => `${r.mode === "ai" ? "AI answer + " : ""}${r.parts.map(partText).join(", then ")}`;
