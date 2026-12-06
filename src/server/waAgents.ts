// The WhatsApp AI agents and their reply rules in the database. The pure logic (routing by country, rule matching, what a
// rule really sends) is core/agentRules.ts; the worker that answers is whatsappAi.ts.
//   Agents    — one Default agent (every country no other agent has) plus agents with their own countries; a country belongs
//               to one agent (checked here with a sentence for the admin, and again by a unique index). "Deleting" archives:
//               the row stays so old answers keep their agent's name, and its countries go back to the Default agent.
//   Rules     — per agent, or shared by all agents (agent_id NULL). A new rule is saved OFF; an admin switches it on.
//   Media     — the files of a rule (voice note, image, video, PDF) go to the host's storage under "wa/" and are served by
//               the files route at `${mediaPath}/<id>.<ext>`: the link the contact receives.
//   Drafting  — "Write the instructions for this country with AI": a draft from the Default agent's text and the host's
//               knowledge sheet, made local for the agent's countries. The admin edits it before saving.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MODELS, aiConfig, brand, contacts, query, storageGet, storagePut, tenantCache, tenantId } from "./host";
import { COUNTRIES } from "../core/countries.ts";
import { MEDIA_TYPES, MEDIA_URL, cleanAiFilters, cleanRule, countryClash, youtubeId, type Agent, type MediaKind, type Rule, type RuleReply, type RuleWhen } from "../core/agentRules.ts";
import { customInstructions } from "./waAiText";

// ── The AI client ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** An Anthropic client made from the host's AI settings (key, base URL, headers). The SDK is loaded when first needed, so a
 *  host without the AI agent doesn't need the package. */
export async function aiClient() {
  const cfg = aiConfig();
  if (!cfg.apiKey) throw new Error("The AI isn't set up on the server.");
  const { default: Anthropic } = await import("@anthropic-ai/sdk").catch(() => { throw new Error("The AI agent needs the package @anthropic-ai/sdk. Install it on the server."); });
  return new Anthropic({ apiKey: cfg.apiKey, ...(cfg.baseURL ? { baseURL: cfg.baseURL } : {}), ...(cfg.defaultHeaders ? { defaultHeaders: cfg.defaultHeaders } : {}) });
}
/** The model id for a job: "smart" writes answers and drafts, "fast" classifies and translates. */
export const aiModel = (kind: "smart" | "fast"): string => aiConfig().models[kind] || DEFAULT_MODELS[kind];
/** Tells the host what one answer cost (WaAiConfig.onUsage). Never throws. */
export function aiUsage(feature: string, model: string, usage: { input_tokens?: number | null; output_tokens?: number | null } | null | undefined) {
  try { aiConfig().onUsage?.({ feature, model, inputTokens: usage?.input_tokens ?? 0, outputTokens: usage?.output_tokens ?? 0 }, tenantId()); } catch (e) { console.error("[wa ai] usage", e); }
}

const names = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch { return null; } })();
export const countryLabel = (code: string) => { try { return names?.of(code) ?? code; } catch { return code; } };
const clamp = (v: unknown, lo: number, hi: number, d: number) => { const x = Math.round(Number(v)); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
const idOf = (v: unknown) => { const x = Number(v); return Number.isInteger(x) && x > 0 ? x : null; };

// ── Agents ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type AgentRow = { id: string; name: string; emoji: string | null; is_default: boolean; countries: string[]; instructions: string | null; filters: unknown; team_pause_min: number; max_per_hour: number; enabled: boolean; updated_by: string | null; updated_at: Date };
const AGENT_COLS = "id, name, emoji, is_default, countries, instructions, filters, team_pause_min, max_per_hour, enabled, updated_by, updated_at";
const toAgent = (r: AgentRow): Agent => ({ id: Number(r.id), name: r.name, emoji: r.emoji, isDefault: r.is_default, countries: r.countries ?? [], instructions: r.instructions?.trim() || null, filters: cleanAiFilters(r.filters),
  teamPauseMin: r.team_pause_min, maxPerHour: r.max_per_hour, enabled: r.enabled, updatedBy: r.updated_by, updatedAt: r.updated_at.toISOString() });

/** Once per tenant and process: a database with no Default agent gets one (off until an admin switches the AI on). */
async function ensureDefault() {
  const done = tenantCache("ai-default-agent", () => ({ v: false }));
  if (done.v) return;
  await query("INSERT INTO wa_ai_agents (name, is_default, enabled, created_by) SELECT 'Default agent', true, true, 'setup' WHERE NOT EXISTS (SELECT 1 FROM wa_ai_agents WHERE is_default) ON CONFLICT DO NOTHING");
  done.v = true;
}

/** The agents that exist (not the archived ones), the Default agent first. */
export async function listAgents(): Promise<Agent[]> {
  await ensureDefault();
  return (await query<AgentRow>(`SELECT ${AGENT_COLS} FROM wa_ai_agents WHERE archived_at IS NULL ORDER BY is_default DESC, lower(name), id`)).rows.map(toAgent);
}
/** Answers and chats of the last 7 days, per agent (answers from before the agents existed count for the Default agent). */
export async function agentStats(): Promise<Map<number, { answers7d: number; chats7d: number }>> {
  const rows = (await query<{ id: string; answers: number; chats: number }>(
    `SELECT coalesce(agent_id, (SELECT id FROM wa_ai_agents WHERE is_default)) AS id, count(*) FILTER (WHERE seq = 0)::int AS answers, count(DISTINCT phone)::int AS chats
       FROM wa_ai_replies WHERE created_at > now() - interval '7 days' GROUP BY 1`)).rows;
  return new Map(rows.map((r) => [Number(r.id), { answers7d: r.answers, chats7d: r.chats }]));
}

/** Creates or updates an agent. A new agent takes `enabled` from the form (off unless the admin switched it on); an existing one
 *  keeps its switch (toggleAgent). The Default agent has no countries of its own. */
export async function saveAgent(raw: Record<string, unknown>, by: string): Promise<Agent> {
  const agents = await listAgents(), id = raw.id === undefined || raw.id === null ? null : idOf(raw.id);
  const cur = id === null ? null : agents.find((a) => a.id === id) ?? null;
  if (raw.id !== undefined && raw.id !== null && !cur) throw new Error("That agent doesn't exist any more. Reload the page.");
  const name = String(raw.name ?? "").replace(/\s+/g, " ").trim();
  if (!name) throw new Error("Give the agent a name.");
  if (name.length > 60) throw new Error("The agent's name is too long (60 characters at most).");
  if (agents.some((a) => a.id !== cur?.id && a.name.toLowerCase() === name.toLowerCase())) throw new Error(`Another agent is already called “${name}”.`);
  const emoji = [...String(raw.emoji ?? "").trim()].slice(0, 4).join("") || null;
  const countries = cur?.isDefault ? [] : [...new Set((Array.isArray(raw.countries) ? raw.countries : []).map(String).filter((c) => /^[A-Z]{2}$/.test(c)))].sort();
  if (!cur?.isDefault && !countries.length) throw new Error("Pick at least one country for this agent.");
  const clash = countryClash(agents, cur?.id ?? null, countries);
  if (clash) throw new Error(`${countryLabel(clash.country)} already belongs to “${clash.agent.name}”. A country has one agent: remove it there first.`);
  const text = customInstructions(raw.instructions);
  if ((text?.length ?? 0) > 12_000) throw new Error("The instructions are too long (12,000 characters at most).");
  const vals = [name, emoji, countries, text, JSON.stringify(cleanAiFilters(raw.filters)), clamp(raw.teamPauseMin, 0, 1440, 30), clamp(raw.maxPerHour, 1, 30, 4), by];
  try {
    const saved = cur
      ? (await query<{ id: string }>("UPDATE wa_ai_agents SET name = $1, emoji = $2, countries = $3, instructions = $4, filters = $5, team_pause_min = $6, max_per_hour = $7, updated_by = $8, updated_at = now() WHERE id = $9 AND archived_at IS NULL RETURNING id", [...vals, cur.id])).rows[0]
      : (await query<{ id: string }>("INSERT INTO wa_ai_agents (name, emoji, countries, instructions, filters, team_pause_min, max_per_hour, updated_by, created_by, enabled) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9) RETURNING id", [...vals, raw.enabled === true])).rows[0];
    const out = (await listAgents()).find((a) => a.id === Number(saved?.id));
    if (!out) throw new Error("That agent doesn't exist any more. Reload the page.");
    return out;
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new Error("One of these countries was just given to another agent. Reload the page and try again.");
    throw e;
  }
}
export async function toggleAgent(id: unknown, on: boolean, by: string) {
  if (!(await query("UPDATE wa_ai_agents SET enabled = $2, updated_by = $3, updated_at = now() WHERE id = $1 AND archived_at IS NULL", [idOf(id), on, by])).rowCount) throw new Error("That agent doesn't exist any more. Reload the page.");
}
/** "Delete" on the screen: archived and off. Its countries go back to the Default agent; its rules stop with it. Never the Default agent. */
export async function archiveAgent(id: unknown, by: string) {
  if (!(await query("UPDATE wa_ai_agents SET archived_at = now(), enabled = false, updated_by = $2, updated_at = now() WHERE id = $1 AND NOT is_default AND archived_at IS NULL", [idOf(id), by])).rowCount)
    throw new Error("The Default agent can't be deleted (switch it off instead), or this agent is already gone.");
}

// ── Rules ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type RuleRow = { id: string; agent_id: string | null; position: number; enabled: boolean; name: string; when_kind: string; when_data: unknown; reply: unknown; once: boolean; handover: boolean; move: string | null; updated_at: Date; uses: number; last_used_at: Date | null };
const toRule = (r: RuleRow): Rule => ({ id: Number(r.id), agentId: r.agent_id === null ? null : Number(r.agent_id), position: r.position, enabled: r.enabled, name: r.name,
  when: { ...(r.when_data && typeof r.when_data === "object" ? r.when_data : {}), kind: r.when_kind } as RuleWhen, reply: r.reply as RuleReply, once: r.once, handover: r.handover, move: r.move,
  uses: r.uses, lastUsedAt: r.last_used_at?.toISOString() ?? null, updatedAt: r.updated_at.toISOString() });
/** Every rule (not the archived ones) in the order they are checked, with how often each one answered. */
export async function listRules(): Promise<Rule[]> {
  return (await query<RuleRow>(
    `SELECT r.id, r.agent_id, r.position, r.enabled, r.name, r.when_kind, r.when_data, r.reply, r.once, r.handover, r.move, r.updated_at, coalesce(u.n, 0)::int AS uses, u.last AS last_used_at
       FROM wa_ai_rules r LEFT JOIN (SELECT rule_id, count(*) AS n, max(created_at) AS last FROM wa_ai_rule_uses WHERE outcome = 'sent' GROUP BY 1) u ON u.rule_id = r.id
      WHERE r.archived_at IS NULL ORDER BY r.position, r.id`)).rows.map(toRule);
}
/** The rules one agent follows: its own and the shared ones, switched on, top to bottom. */
export const rulesOf = (rules: Rule[], agentId: number) => rules.filter((r) => r.enabled && (r.agentId === null || r.agentId === agentId));

export async function saveRule(raw: Record<string, unknown>, by: string): Promise<Rule> {
  const d = cleanRule(raw, contacts().moves ?? []), id = raw.id === undefined || raw.id === null ? null : idOf(raw.id);
  if (d.agentId !== null && !(await listAgents()).some((a) => a.id === d.agentId)) throw new Error("That agent doesn't exist any more. Reload the page.");
  const { kind, ...data } = d.when;
  const vals = [d.agentId, d.name, kind, JSON.stringify(data), JSON.stringify(d.reply), d.once, d.handover, d.move, by];
  const saved = id !== null
    ? (await query<{ id: string }>("UPDATE wa_ai_rules SET agent_id = $1, name = $2, when_kind = $3, when_data = $4, reply = $5, once = $6, handover = $7, move = $8, updated_by = $9, updated_at = now() WHERE id = $10 AND archived_at IS NULL RETURNING id", [...vals, id])).rows[0]
    : (await query<{ id: string }>("INSERT INTO wa_ai_rules (agent_id, name, when_kind, when_data, reply, once, handover, move, updated_by, created_by, position) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, (SELECT coalesce(max(position), 0) + 1 FROM wa_ai_rules)) RETURNING id", vals)).rows[0];
  const out = (await listRules()).find((r) => r.id === Number(saved?.id));
  if (!out) throw new Error("That rule doesn't exist any more. Reload the page.");
  return out;
}
export async function toggleRule(id: unknown, on: boolean, by: string) {
  if (!(await query("UPDATE wa_ai_rules SET enabled = $2, updated_by = $3, updated_at = now() WHERE id = $1 AND archived_at IS NULL", [idOf(id), on, by])).rowCount) throw new Error("That rule doesn't exist any more. Reload the page.");
}
export async function archiveRule(id: unknown, by: string) {
  if (!(await query("UPDATE wa_ai_rules SET archived_at = now(), enabled = false, updated_by = $2, updated_at = now() WHERE id = $1 AND archived_at IS NULL", [idOf(id), by])).rowCount) throw new Error("That rule is already gone.");
}
/** The order they are checked in: the ids from top to bottom. */
export async function reorderRules(ids: unknown, by: string) {
  const list = (Array.isArray(ids) ? ids : []).map(idOf).filter((x): x is number => x !== null).slice(0, 500);
  if (list.length) await query("UPDATE wa_ai_rules r SET position = o.n, updated_by = $2 FROM unnest($1::bigint[]) WITH ORDINALITY o(id, n) WHERE r.id = o.id AND r.archived_at IS NULL", [list, by]);
}
/** The "once per chat" rules that already answered this number. */
export async function usedRules(phone: string): Promise<Set<number>> {
  return new Set((await query<{ rule_id: string }>("SELECT DISTINCT rule_id FROM wa_ai_rule_uses WHERE phone = $1 AND outcome = 'sent'", [phone])).rows.map((r) => Number(r.rule_id)));
}
export async function logRuleUse(ruleId: number, agentId: number | null, phone: string, outcome: "sent" | "team", note: string | null = null) {
  await query("INSERT INTO wa_ai_rule_uses (rule_id, agent_id, phone, outcome, note) VALUES ($1, $2, $3, $4, $5)", [ruleId, agentId, phone, outcome, note?.slice(0, 300) ?? null]);
}

// ── Media ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What the bytes really are (never the name alone). */
function sniff(b: Buffer, claimed: string, name: string): string | null {
  const at = (i: number, s: string) => b.subarray(i, i + s.length).toString("latin1") === s;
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
export type SavedMedia = { url: string; media: MediaKind; mime: string; size: number; name: string };
/** Stores one file of a rule and returns where it is served. Checked by its content; WhatsApp's own size limits apply. */
export async function saveMedia(bytes: Buffer, name: string, claimed: string): Promise<SavedMedia> {
  let ext = bytes.length >= 12 ? sniff(bytes, claimed.toLowerCase(), name) : null, t = ext ? MEDIA_TYPES[ext] : undefined;
  if (!ext || !t) throw new Error("WhatsApp can't carry this kind of file. Use .ogg, .mp3 or .m4a for a voice note, .jpg or .png for an image, .mp4 for a video, or a PDF.");
  if (bytes.length > t.maxMb * 1024 * 1024) throw new Error(`This file is too big: WhatsApp takes ${t.maxMb} MB at most for ${t.media === "file" ? "a PDF here" : t.media === "voice" ? "a voice note" : `a${t.media === "image" ? "n" : ""} ${t.media}`}.`);
  // Safari (Mac and iPhone) can't play Ogg/Opus or WebM: WhatsApp's own voice notes (.opus) and Chrome's recordings show
  // "Error" in the preview, and a contact on an iPhone tapping the link would get the same. They are turned into .m4a (AAC),
  // which every phone and browser plays.
  if (ext === "ogg" || ext === "webm") { bytes = await toM4a(bytes, ext); ext = "m4a"; t = MEDIA_TYPES.m4a!; }
  const id = randomBytes(16).toString("hex");
  await storagePut(`wa/${id}.${ext}`, bytes, t.mime);
  const shown = name.replace(/[^\p{L}\p{N} ._()-]/gu, "").trim().slice(0, 120) || `file.${ext}`;
  return { url: `${brand().mediaPath}/${id}.${ext}`, media: t.media, mime: t.mime, size: bytes.length, name: ext === "m4a" ? shown.replace(/\.(opus|ogg|oga|webm|weba)$/i, ".m4a") : shown };
}
/** Ogg/Opus or WebM audio → .m4a (AAC, mono, 64 kb/s, faststart so it plays while loading). Needs ffmpeg on the server. */
async function toM4a(bytes: Buffer, ext: string): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "wa-voice-"));
  try {
    const src = join(dir, `in.${ext}`), out = join(dir, "out.m4a");
    await writeFile(src, bytes);
    await new Promise<void>((ok, ko) => execFile("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", src, "-vn", "-ac", "1", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", out],
      { timeout: 60_000 }, (e) => (e ? ko(e) : ok())));
    const m4a = await readFile(out);
    if (m4a.length < 100) throw new Error("empty");
    return m4a;
  } catch (e) {
    console.error("[wa media] voice to m4a", (e as Error).message);
    if ((e as { code?: string }).code === "ENOENT") throw new Error("This kind of voice note needs ffmpeg on the server, and it isn't installed. Upload an .m4a or .mp3 file instead.");
    throw new Error("This voice note couldn't be read. Try another file, or record it here.");
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
/** The bytes of a stored file, by its name ("<32 hex>.<ext>"), for the public files route; or null. */
export async function readMedia(file: string): Promise<{ data: Buffer; mime: string } | null> {
  const ext = file.split(".").pop() ?? "", t = MEDIA_TYPES[ext];
  if (!t || !MEDIA_URL.test(`${brand().mediaPath}/${file}`)) return null;
  const data = await storageGet(`wa/${file}`).catch(() => null);
  return data ? { data, mime: t.mime } : null;
}

/** A YouTube link's title and picture, for the rule editor (asked from YouTube itself, never another host). */
export async function linkInfo(url: string): Promise<{ title: string | null; thumb: string | null; youtube: boolean }> {
  const id = youtubeId(url);
  if (!id) return { title: null, thumb: null, youtube: false };
  const j = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`, { signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? (r.json() as Promise<{ title?: string }>) : null)).catch(() => null);
  return { title: typeof j?.title === "string" ? j.title.slice(0, 200) : null, thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, youtube: true };
}

// ── "Write the instructions for this country with AI" ───────────────────────────────────────────────────────────────────────
const draftSystem = (brandName: string) => `You write the working instructions for one of ${brandName}'s WhatsApp assistant agents. The agent answers ${brandName}'s contacts on WhatsApp. This agent serves only the countries given below, because every country has its own language, manners and buying habits.

Write ONLY the instructions: plain text, short paragraphs and "- " bullets, no markdown (# or **), in English, 2,200 to 3,800 characters. Start with "You answer WhatsApp messages for ${brandName}, for contacts in <countries>."

Keep every fact and rule of the BASE INSTRUCTIONS (the prices exactly, "you solve it first", when a teammate takes over, the knowledge sheet is the truth); write them compactly. Then add what makes this agent local:
- Language and dialect: which languages people there write in, and how they really type on WhatsApp. Dialect means the words people actually use: for Morocco, Darija as typed (Arabic letters, or Latin letters with 3/7/9) with the everyday French words Moroccans use, never classical Arabic words for everyday things; for Egypt, Egyptian Arabic as typed; the Gulf its own; French or English when they write it. Give 4 to 6 short example lines of the tone in the local language(s).
- Greetings and polite forms used there, and how formal to be.
- How people pay there (cash, cards, wallets): only what is commonly true, and only where the KNOWLEDGE SHEET shows that payments matter for ${brandName}.
- The calendar: weekend days, Ramadan and the Eids where they are observed (shorter days, late-evening activity), national holidays, the main seasons. Be considerate about them; never state a date you are not sure of.
- Local habits that change the advice, when the KNOWLEDGE SHEET gives a reason to mention them.

Hard limits: never invent a feature, price, partner or payment method of ${brandName} that is not in the BASE INSTRUCTIONS, the KNOWLEDGE SHEET or FACTS. Never name competitors. Nothing about politics; religion only as respectful greetings and the calendar. If you are not sure something is true for this country, leave it out.`;

/** A first draft of an agent's instructions for these countries, for the admin to edit. Nothing is saved. */
export async function draftInstructions(countries: string[], base: string): Promise<string> {
  const list = [...new Set(countries.filter((c) => /^[A-Z]{2}$/.test(c)))].slice(0, 12);
  if (!list.length) throw new Error("Pick the agent's countries first.");
  const facts = list.map((c) => { const cur = COUNTRIES.find((x) => x.code === c)?.currency; return `- ${countryLabel(c)} (${c})${cur ? `: currency ${cur}` : ""}`; });
  const model = aiModel("smart"), sheet = (aiConfig().knowledge ?? "").trim();
  const client = await aiClient();
  const msg = await client.messages.create({
    model, max_tokens: 2600, system: draftSystem(brand().name),
    messages: [{ role: "user", content: `COUNTRIES: ${list.map((c) => `${countryLabel(c)} (${c})`).join(", ")}\n\nFACTS:\n${facts.join("\n")}\n\nBASE INSTRUCTIONS:\n${base.trim().slice(0, 12_000)}${sheet ? `\n\nKNOWLEDGE SHEET:\n${sheet.slice(0, 40_000)}` : ""}` }],
  });
  aiUsage("whatsapp_ai_draft", model, msg.usage);
  const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
  if (msg.stop_reason === "refusal" || text.length < 200) throw new Error("The AI didn't write a draft this time. Try again, or start from the Default agent's text.");
  return text.slice(0, 12_000);
}
