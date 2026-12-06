// The adapter. The route handlers (handlers.ts) never touch a database or a provider: they check who is calling, apply the
// safeguards that must hold for ANY backend (stop = silence, the 24-hour window, Meta's template rules, the second factor,
// rate limits), then call one method of a WaBackend.
//
//   createEngineBackend(host)  → the real engine of this package (Postgres + a WaProvider such as Whatssy), engine.ts
//   your own object            → another database, a mock (demo/lib/mockBackend.ts), a remote service…
//
// Every method takes a context last: the admin who is calling and the tenant (optional: single-tenant apps never pass one).
// Types come straight from the engine, so a backend that compiles answers exactly what the screens expect.
import type { WaAdmin } from "./host";
import type * as Chats from "./chats";
import type * as Ctx from "./contactContext";
import type * as Mkt from "./waMarketing";
import type * as Aud from "./waAudience";
import type * as Wel from "./waWelcome";
import type * as Ag from "./waAgents";
import type * as Ai from "./whatsappAi";
import type * as Vv from "./waVoiceVideo";
import type { Agent, MoveDef, Rule } from "../core/agentRules.ts";
import type { TplDraft } from "../core/templateRules.ts";

export type WaCtx = { admin: WaAdmin; tenantId?: string };
export type Raw = Record<string, unknown>;
/** What the send safeguards need to know about one number, read right now. */
export type ChatState = { stopped: boolean; /** Their last message to the business (ms since epoch), null = they never wrote. */ lastInboundAt: number | null };
export type AgentRow = Agent & { answers7d: number; chats7d: number };
export type AiOverview = {
  settings: Ai.AiSettings; agents: AgentRow[]; rules: Rule[];
  defaults: { instructions: string; fixed: string; knowledgeChars: number; moves?: readonly MoveDef[] };
  /** The AI key and the WhatsApp connection are both there. */ ready: boolean;
};
export type ContactHit = { accountId: string; name: string; email: string; shop?: string | null; country: string | null; orders30d?: number; stores?: number };
export type AlertRow = { id: string; phone: string; name: string | null; body: string | null; created_at: Date | string };

export interface WaBackend {
  /** Is a WhatsApp number connected, is the AI usable, which number is it. */
  status(ctx: WaCtx): Promise<{ connected: boolean; aiReady: boolean; providerName?: string; sender?: { name?: string; phone?: string } | null }>;
  /** SAFEGUARD INPUT: the handlers call this before every free text, reaction and template an admin sends. */
  chatState(phone: string, ctx: WaCtx): Promise<ChatState>;

  chats: {
    list(ctx: WaCtx): Promise<{ chats: Chats.WaChat[]; aiEnabled: boolean }>;
    /** Also marks the chat as read. */
    thread(phone: string, ctx: WaCtx): Promise<{ messages: Chats.WaMessage[]; stopped: boolean }>;
    /** Approved templates, for the composer outside the 24-hour window. */
    templates(ctx: WaCtx): Promise<Chats.WaTemplate[]>;
    /** → an error sentence, or null when it left. Called only after the stop + 24-hour checks passed. */
    sendText(a: { phone: string; text: string; replyTo: string | null }, ctx: WaCtx): Promise<string | null>;
    sendTemplate(a: { phone: string; templateId: string; variables: string[] }, ctx: WaCtx): Promise<string | null>;
    react(a: { phone: string; messageId: string; emoji: string }, ctx: WaCtx): Promise<string | null>;
    /** Stop = silence for this number, from now on. */
    stop(phone: string, ctx: WaCtx): Promise<void>;
    /** Lifts a stop (the person asked to hear from the business again). false = it wasn't stopped. */
    allow(phone: string, ctx: WaCtx): Promise<boolean>;
    /** The AI's switch for one chat. */
    setAi(phone: string, on: boolean, ctx: WaCtx): Promise<void>;
    /** The side panel: what the business knows about this number. */
    contact(phone: string, ctx: WaCtx): Promise<{ view: Ctx.ContactView; material: { rule: string; text: string } | null }>;
  };

  settings: {
    overview(ctx: WaCtx): Promise<Mkt.Overview>;
    health(force: boolean, ctx: WaCtx): Promise<Mkt.Health>;
    save(raw: Raw, ctx: WaCtx): Promise<Mkt.MktSettings>;
    /** The one switch that stops every campaign and automation. → the settings after. */
    pauseAll(on: boolean, reason: string | null, ctx: WaCtx): Promise<Mkt.MktSettings>;
  };

  templates: {
    list(fresh: boolean, ctx: WaCtx): Promise<Mkt.WaTpl[]>;
    refresh(ctx: WaCtx): Promise<Mkt.WaTpl[]>;
    /** submit false = only check (the rules + exactly what would be submitted); true = send to WhatsApp's review. */
    submit(drafts: TplDraft[], submit: boolean, ctx: WaCtx): Promise<Mkt.SubmitResult>;
    remove(id: string, ctx: WaCtx): Promise<void>;
    translate(draft: TplDraft, to: string, arabic: string, ctx: WaCtx): Promise<TplDraft>;
    /** A voice note + a picture → the MP4 of a template header. Sends nothing. */
    voiceVideo(raw: { voice?: unknown; picture?: unknown }, ctx: WaCtx): Promise<Vv.VoiceVideo>;
    welcome(ctx: WaCtx): Promise<Awaited<ReturnType<typeof Wel.welcomeView>>>;
    saveWelcome(raw: Raw, ctx: WaCtx): Promise<Awaited<ReturnType<typeof Wel.saveWelcome>>>;
  };

  audience: { meta(ctx: WaCtx): Promise<Aud.AudienceMeta> };

  automations: {
    list(ctx: WaCtx): Promise<Mkt.AutomationView[]>;
    preview(raw: Raw, ctx: WaCtx): Promise<Mkt.AutomationPreview>;
    save(raw: Raw, ctx: WaCtx): Promise<number>;
    /** on + rehearsal = a dry run: rows are recorded, nothing is sent. */
    toggle(id: number, on: boolean, rehearsal: boolean, ctx: WaCtx): Promise<void>;
    remove(id: number, ctx: WaCtx): Promise<void>;
  };

  campaigns: {
    list(ctx: WaCtx): Promise<Mkt.CampaignView[]>;
    get(id: number, ctx: WaCtx): Promise<Awaited<ReturnType<typeof Mkt.getCampaign>>>;
    preview(raw: Raw, ctx: WaCtx): Promise<Mkt.CampaignPreview>;
    save(raw: Raw, ctx: WaCtx): Promise<number>;
    /** To the admin's own number only. */
    test(id: number, ctx: WaCtx): Promise<Awaited<ReturnType<typeof Mkt.sendCampaignTest>>>;
    /** The only way a campaign leaves. `expect`: the count the admin saw; more recipients than that is refused. */
    confirm(id: number, o: { rehearsal: boolean; expect: number | null }, ctx: WaCtx): Promise<Awaited<ReturnType<typeof Mkt.confirmCampaign>>>;
    action(id: number, what: "pause" | "resume" | "cancel" | "archive", ctx: WaCtx): Promise<void>;
    duplicate(id: number, ctx: WaCtx): Promise<number>;
    recipients(of: { automationId: number } | { campaignId: number }, run: number, status: string | null, offset: number, ctx: WaCtx): Promise<Awaited<ReturnType<typeof Mkt.recipients>>>;
  };

  ai: {
    overview(ctx: WaCtx): Promise<AiOverview>;
    /** The master switch, every agent. */
    enable(on: boolean, ctx: WaCtx): Promise<Ai.AiSettings>;
    /** null = that agent is gone. */
    activity(agentId: number, ctx: WaCtx): Promise<Awaited<ReturnType<typeof Ai.aiActivity>> | null>;
    saveAgent(raw: Raw, ctx: WaCtx): Promise<Agent>;
    toggleAgent(id: unknown, on: boolean, ctx: WaCtx): Promise<void>;
    removeAgent(id: unknown, ctx: WaCtx): Promise<void>;
    saveRule(raw: Raw, ctx: WaCtx): Promise<Rule>;
    toggleRule(id: unknown, on: boolean, ctx: WaCtx): Promise<void>;
    removeRule(id: unknown, ctx: WaCtx): Promise<void>;
    orderRules(ids: unknown, ctx: WaCtx): Promise<void>;
    linkInfo(url: string, ctx: WaCtx): Promise<Awaited<ReturnType<typeof Ag.linkInfo>>>;
    /** Instructions for these countries, written by the AI for the admin to edit. */
    draft(countries: string[], ctx: WaCtx): Promise<string>;
    /** "Test as a real contact": search by name, email or number. */
    searchContacts(q: string, ctx: WaCtx): Promise<ContactHit[]>;
    /** One test answer. Nothing is sent to anyone. */
    test(a: { text: string; known: boolean; country: string | null; draft: Raw | null; contactId: string | null }, ctx: WaCtx): Promise<Ai.AiTest>;
  };

  media: {
    /** Stores one uploaded file (checked by content). */
    save(bytes: Buffer, name: string, mime: string, ctx: WaCtx): Promise<Ag.SavedMedia>;
    /** Public: a stored file by its name (32 hex + extension). No admin: files are found only by who has the link. */
    read(file: string, tenantId?: string): Promise<{ data: Buffer; mime: string } | null>;
  };

  /** The bell. Optional: without it the alerts endpoint answers "not set up". */
  alerts?: {
    ping(since: Date | null, ctx: WaCtx): Promise<{ now: Date | string; alerts: AlertRow[] }>;
    deviceOn(endpoint: string, ctx: WaCtx): Promise<boolean>;
    subscribe(d: { endpoint: string; p256dh: string; auth: string; userAgent: string }, ctx: WaCtx): Promise<void>;
    unsubscribe(endpoint: string, ctx: WaCtx): Promise<void>;
  };
}
