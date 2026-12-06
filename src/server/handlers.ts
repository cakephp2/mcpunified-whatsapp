// The HTTP side: five small endpoints the screens call, for any WaBackend.
//   POST …/chats      {action}  the conversations (list, thread, send, template, react, stop, allow, ai, contact)
//   POST …/marketing  {action}  templates, welcome, audience, automations, campaigns, limits, AI agents and rules
//   POST …/media      multipart {file} → a stored file (a rule's attachment, a template header, a voice note)
//   POST …/alerts     {action}  the bell (ping, status, on, off)
//   GET  …/file/<name>          a stored file, public by its unguessable name, with Range support
//
// Mount once (Next.js: app/api/wa/[...wa]/route.ts → `export const { GET, POST } = createWaHandlers({ … })`).
//
// What is enforced HERE, whatever the backend is:
//   · only a signed-in admin (auth.admin); anything else gets 404;
//   · stop = silence: no text, reaction or template to a stopped number;
//   · the 24-hour window: free text and reactions only inside it (core/safeguards assertMaySend);
//   · Meta's template rules before a template is submitted (core validateTemplate);
//   · the second factor (auth.stepUp) for what can message many people or change what the AI says; switching OFF,
//     pausing and stopping never ask: stopping must always be one click;
//   · rate limits on uploads, translations, tests, drafts.
// Nothing here sends by itself: a campaign leaves only after "campaignConfirm", an automation only after "automationToggle" on.
import { SafeguardError, assertMaySend } from "../core/safeguards.ts";
import { TPL_LANGS, blocking, cleanDraft, validateTemplate, type ExistingTpl } from "../core/templateRules.ts";
import type { WaAdmin, WaAuth } from "./host";
import type { Raw, WaBackend, WaCtx } from "./backend";

export type WaHandlersOptions = {
  backend: WaBackend;
  auth: WaAuth;
  /** Every successful change, for the host's admin log. */
  audit?: (entry: { admin: string; action: string; target: string | null; detail: unknown }, tenantId?: string) => Promise<void> | void;
  /** true = over the limit. Default: an in-memory counter per process. */
  rateLimit?: (key: string, max: number, windowMs: number, tenantId?: string) => Promise<boolean>;
  /** The tenant of a request when it doesn't come from the admin (the public file route). */
  tenantOf?: (req: Request) => string | undefined | Promise<string | undefined>;
  /** Largest upload, bytes. Default 16 MB (WhatsApp's own limit). */
  maxUpload?: number;
};

const fail = (error: string, status = 400, more: Record<string, unknown> = {}) => Response.json({ error, ...more }, { status });
const ok = (data: unknown = { ok: true }) => Response.json(data);
const idOf = (v: unknown) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw new Error("Not found."); return n; };

const CHANGES = new Set(["templateCreate", "templateDelete", "templateRefresh", "welcomeSave", "automationSave", "automationToggle", "automationDelete", "campaignSave", "campaignTest", "campaignConfirm",
  "campaignPause", "campaignResume", "campaignCancel", "campaignDelete", "campaignDuplicate", "settingsSave", "pauseAll", "aiEnable",
  "aiAgentSave", "aiAgentToggle", "aiAgentDelete", "aiRuleSave", "aiRuleToggle", "aiRuleDelete", "aiRuleOrder"]);
/** Actions that talk to WhatsApp: they need a connected number. */
const NEEDS_WHATSAPP = new Set(["health", "templates", "check", "templateCreate", "templateDelete", "templateRefresh", "welcome", "welcomeSave", "automationSave", "automationToggle", "automationPreview", "campaignSave",
  "campaignPreview", "campaignConfirm", "campaignTest"]);
const NEEDS_AI = new Set(["aiDraft", "aiTest"]);
/** What can message many people from the business number, or change what the AI says, asks for the second factor.
 *  Switching OFF (an automation, the AI, one agent, one rule), deleting a rule and pausing never ask. Deleting an agent does:
 *  its countries go back to the Default agent, which then answers them. Choosing a welcome template asks (every new contact
 *  gets it); going back to the built-in welcome doesn't. */
export const needsStepUp = (b: Raw): boolean => {
  switch (b.action) {
    case "templateCreate": case "campaignConfirm": case "settingsSave": case "aiAgentSave": case "aiAgentDelete": case "aiRuleSave": case "aiRuleOrder": return true;
    case "automationToggle": case "aiEnable": case "aiAgentToggle": case "aiRuleToggle": case "aiAll": return b.on === true;
    case "welcomeSave": return [b.en, b.ar].some((v) => typeof v === "string" && v !== "");
    default: return false;
  }
};

export function createWaHandlers(o: WaHandlersOptions) {
  const be = o.backend, MAX = o.maxUpload ?? 16 * 1024 * 1024;
  const hits = new Map<string, { n: number; until: number }>();
  const limited = async (key: string, max: number, windowMs: number, tenantId?: string) => {
    if (o.rateLimit) return o.rateLimit(key, max, windowMs, tenantId).catch(() => false);
    const k = `${tenantId ?? ""}|${key}`, now = Date.now(), h = hits.get(k);
    if (!h || h.until < now) { hits.set(k, { n: 1, until: now + windowMs }); return false; }
    return ++h.n > max;
  };
  const log = async (ctx: WaCtx, action: string, target: string | null, detail: unknown) => { try { await o.audit?.({ admin: ctx.admin.email, action: `whatsapp.${action}`, target, detail }, ctx.tenantId); } catch (e) { console.error("[wa audit]", e); } };
  /** A refusal of a safeguard is a 409 with its code, so a screen can explain it. */
  const guarded = (e: unknown): Response | null => (e instanceof SafeguardError ? fail(e.message, 409, { safeguard: e.code, ...(e.issues.length ? { issues: e.issues } : {}) }) : null);

  // ── chats ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  async function chats(req: Request, ctx: WaCtx): Promise<Response> {
    const b = (await req.json().catch(() => ({}))) as Raw;
    const status = await be.status(ctx);
    if (!status.connected) return b.action === "chats" ? ok({ chats: [], aiEnabled: false, connected: false, sender: status.sender ?? null }) : fail("WhatsApp isn't connected.", 503);
    const phone = String(b.phone ?? "").replace(/\D/g, "");
    if (b.action !== "chats" && b.action !== "templates" && b.action !== "aiAll" && !/^\d{8,15}$/.test(phone)) return fail("That number isn't valid.");
    try {
      switch (b.action) {
        case "chats": return ok({ ...(await be.chats.list(ctx)), connected: true, sender: status.sender ?? null });
        case "templates": return ok({ templates: await be.chats.templates(ctx) });
        case "thread": return ok(await be.chats.thread(phone, ctx));
        case "send": {
          // Stop = silence, then WhatsApp's 24 hours: outside them only an approved template may leave.
          assertMaySend({ kind: "free", ...(await be.chatState(phone, ctx)) });
          const e = await be.chats.sendText({ phone, text: String(b.text ?? ""), replyTo: b.replyTo ? String(b.replyTo) : null }, ctx);
          if (e) return fail(e);
          await log(ctx, "send", phone, null);
          return ok();
        }
        case "template": {
          assertMaySend({ kind: "template", ...(await be.chatState(phone, ctx)) });
          const e = await be.chats.sendTemplate({ phone, templateId: String(b.templateId ?? ""), variables: Array.isArray(b.variables) ? b.variables.map(String) : [] }, ctx);
          if (e) return fail(e);
          await log(ctx, "template", phone, { templateId: b.templateId });
          return ok();
        }
        case "react": {
          assertMaySend({ kind: "reaction", ...(await be.chatState(phone, ctx)) });
          const e = await be.chats.react({ phone, messageId: String(b.messageId ?? ""), emoji: String(b.emoji ?? "") }, ctx);
          return e ? fail(e) : ok();
        }
        case "stop": await be.chats.stop(phone, ctx); await log(ctx, "stop", phone, null); return ok();
        case "allow": if (!(await be.chats.allow(phone, ctx))) return fail("This number wasn't stopped.", 404); await log(ctx, "allow", phone, null); return ok();
        case "ai": await be.chats.setAi(phone, b.on !== false, ctx); return ok();
        case "contact": case "seller": return ok(await be.chats.contact(phone, ctx));
        // The AI for every chat: turning it on asks for the second factor (off never does).
        case "aiAll": {
          if (b.on !== false) { const step = await o.auth.stepUp?.(req, ctx.admin, "aiEnable"); if (step) return step; }
          await be.ai.enable(b.on !== false, ctx); await log(ctx, "aiEnable", null, { on: b.on !== false });
          return ok();
        }
        default: return fail("Bad request");
      }
    } catch (e) {
      const g = guarded(e); if (g) return g;
      console.error("[wa chats]", b.action, e);
      return fail(`WhatsApp didn't answer: ${(e as Error).message}`.slice(0, 240), 502);
    }
  }

  // ── marketing ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  async function runMarketing(b: Raw, ctx: WaCtx): Promise<Response> {
    const who = ctx.admin.id, t = ctx.tenantId;
    switch (b.action) {
      case "overview": return ok(await be.settings.overview(ctx));
      case "health": return ok({ health: await be.settings.health(!!b.force, ctx) });
      case "settingsSave": return ok({ settings: await be.settings.save(b, ctx) });
      case "pauseAll": return ok({ settings: await be.settings.pauseAll(b.on !== false, typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 200) : null, ctx) });

      case "templates": return ok({ templates: await be.templates.list(!!b.fresh, ctx) });
      case "templateRefresh": return ok({ templates: await be.templates.refresh(ctx) });
      case "check": case "templateCreate": {
        const drafts = (Array.isArray(b.drafts) ? b.drafts : []).slice(0, 4).map(cleanDraft);
        if (!drafts.length) return fail("Nothing to check.");
        if (b.action === "templateCreate") {
          // Meta's rules, checked here too: no backend can submit a template that breaks them.
          const existing: ExistingTpl[] = (await be.templates.list(false, ctx).catch(() => [])).map((x) => ({ id: x.id, name: x.name, language: x.language, category: x.category, message: x.message, footer: x.footer }));
          const issues = drafts.map((d, i) => validateTemplate(d, [...existing, ...drafts.filter((_, j) => j !== i).map((x) => ({ name: x.name, language: x.language, category: x.category, message: x.body, footer: x.footer }))]));
          if (issues.some((list) => blocking(list).length)) return fail("Fix what is marked in red first.", 400, { issues, safeguard: "template_rules" });
        }
        const r = await be.templates.submit(drafts, b.action === "templateCreate", ctx);
        if (b.action === "templateCreate" && !r.ok) return fail("Fix what is marked in red first.", 400, { issues: r.issues });
        return ok(r);
      }
      case "templateDelete": await be.templates.remove(String(b.id ?? ""), ctx); return ok();
      case "voiceVideo": {
        if (await limited(`wa-voice-video:${who}`, 40, 600_000, t)) return fail("Too many videos in a few minutes. Wait a little.", 429);
        return ok({ video: await be.templates.voiceVideo({ voice: b.voice, picture: b.picture }, ctx) });
      }
      case "welcome": return ok({ welcome: await be.templates.welcome(ctx) });
      case "welcomeSave": return ok({ welcome: await be.templates.saveWelcome(b, ctx) });
      case "translate": {
        if (await limited(`wa-translate:${who}`, 30, 600_000, t)) return fail("Too many translations in a few minutes. Wait a little.", 429);
        const to = String(b.to ?? "");
        if (!TPL_LANGS.some((l) => l.code === to)) return fail("Pick a language.");
        return ok({ draft: await be.templates.translate(cleanDraft(b.draft), to, typeof b.arabic === "string" ? b.arabic : "standard", ctx) });
      }

      case "audienceMeta": return ok(await be.audience.meta(ctx));

      case "automations": return ok({ automations: await be.automations.list(ctx) });
      case "automationPreview": return ok(await be.automations.preview(b, ctx));
      case "automationSave": return ok({ id: await be.automations.save(b, ctx) });
      case "automationToggle": await be.automations.toggle(idOf(b.id), b.on === true, b.rehearsal === true, ctx); return ok();
      case "automationDelete": await be.automations.remove(idOf(b.id), ctx); return ok();

      case "campaigns": return ok({ campaigns: await be.campaigns.list(ctx), overview: await be.settings.overview(ctx) });
      case "campaign": return ok({ campaign: await be.campaigns.get(idOf(b.id), ctx) });
      case "campaignPreview": return ok(await be.campaigns.preview(b, ctx));
      case "campaignSave": return ok({ id: await be.campaigns.save(b, ctx) });
      case "campaignTest": {
        if (await limited(`wa-test:${who}`, 5, 3_600_000, t)) return fail("Five tests an hour at most.", 429);
        return ok(await be.campaigns.test(idOf(b.id), ctx));
      }
      case "campaignConfirm": return ok(await be.campaigns.confirm(idOf(b.id), { rehearsal: b.rehearsal === true, expect: Number.isInteger(b.expect) ? Number(b.expect) : null }, ctx));
      case "campaignPause": await be.campaigns.action(idOf(b.id), "pause", ctx); return ok();
      case "campaignResume": await be.campaigns.action(idOf(b.id), "resume", ctx); return ok();
      case "campaignCancel": await be.campaigns.action(idOf(b.id), "cancel", ctx); return ok();
      case "campaignDelete": await be.campaigns.action(idOf(b.id), "archive", ctx); return ok();
      case "campaignDuplicate": return ok({ id: await be.campaigns.duplicate(idOf(b.id), ctx) });
      case "recipients": return ok(await be.campaigns.recipients(b.automationId ? { automationId: idOf(b.automationId) } : { campaignId: idOf(b.campaignId) }, Math.max(0, Math.round(Number(b.run)) || 0),
        typeof b.status === "string" ? b.status : null, Math.round(Number(b.offset)) || 0, ctx));

      case "ai": return ok(await be.ai.overview(ctx));
      case "aiActivity": { const activity = await be.ai.activity(Number(b.id), ctx); return activity ? ok({ activity }) : fail("That agent doesn't exist any more. Reload the page.", 404); }
      case "aiEnable": return ok({ settings: await be.ai.enable(b.on === true, ctx) });
      case "aiAgentSave": return ok({ agent: await be.ai.saveAgent(b, ctx) });
      case "aiAgentToggle": await be.ai.toggleAgent(b.id, b.on === true, ctx); return ok();
      case "aiAgentDelete": await be.ai.removeAgent(b.id, ctx); return ok();
      case "aiRuleSave": return ok({ rule: await be.ai.saveRule(b, ctx) });
      case "aiRuleToggle": await be.ai.toggleRule(b.id, b.on === true, ctx); return ok();
      case "aiRuleDelete": await be.ai.removeRule(b.id, ctx); return ok();
      case "aiRuleOrder": await be.ai.orderRules(b.ids, ctx); return ok();
      case "aiLink": return ok(await be.ai.linkInfo(String(b.url ?? "").slice(0, 500), ctx));
      case "aiDraft": {
        if (await limited(`wa-ai-draft:${who}`, 12, 600_000, t)) return fail("Too many drafts in a few minutes. Wait a little.", 429);
        return ok({ text: await be.ai.draft(Array.isArray(b.countries) ? b.countries.map(String) : [], ctx) });
      }
      case "aiSellers": case "aiContacts": return ok({ sellers: await be.ai.searchContacts(String(b.q ?? ""), ctx) });
      case "aiTest": {
        const text = String(b.text ?? "").trim();
        if (!text) return fail("Type a message to test.");
        if (await limited(`wa-ai-test:${who}`, 40, 600_000, t)) return fail("Too many tests in a few minutes. Wait a little.", 429);
        return ok(await be.ai.test({ text, known: b.merchant !== false, country: typeof b.country === "string" && /^[A-Z]{2}$/.test(b.country) ? b.country : null,
          draft: b.draft && typeof b.draft === "object" ? (b.draft as Raw) : null, contactId: typeof b.accountId === "string" && b.accountId ? b.accountId : null }, ctx));
      }
      default: return fail("Bad request");
    }
  }
  async function marketing(req: Request, ctx: WaCtx): Promise<Response> {
    const b = (await req.json().catch(() => ({}))) as Raw, action = String(b.action ?? "");
    if (needsStepUp(b)) { const step = await o.auth.stepUp?.(req, ctx.admin, action); if (step) return step; }
    if (NEEDS_WHATSAPP.has(action) || NEEDS_AI.has(action)) {
      const s = await be.status(ctx);
      if (NEEDS_WHATSAPP.has(action) && !s.connected) return fail("WhatsApp isn't connected.", 503);
      if (NEEDS_AI.has(action) && !s.aiReady) return fail("The AI isn't set up on the server.", 503);
    }
    try {
      const res = await runMarketing(b, ctx);
      if (res.ok && CHANGES.has(action)) await log(ctx, action, typeof b.id === "string" || typeof b.id === "number" ? String(b.id) : typeof b.name === "string" ? b.name.slice(0, 200) : null, b);
      return res;
    } catch (e) {
      const g = guarded(e); if (g) return g;
      const code = (e as { code?: string }).code, status = (e as { status?: number }).status;
      if (code === "42P01" || code === "42703") return fail("The WhatsApp tables aren't set up yet: apply schema/schema.sql.", 503);
      // A database or network fault: the details stay in the log.
      if (code || e instanceof TypeError || (e as Error).name === "TimeoutError") { console.error("[wa marketing]", action, e); return fail((e as Error).name === "TimeoutError" ? "WhatsApp didn't answer in time. Try again." : "Something went wrong. Try again.", 502); }
      return fail(String((e as Error).message || "Something went wrong. Try again.").slice(0, 400), typeof status === "number" ? status : 400);
    }
  }

  // ── media ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  async function media(req: Request, ctx: WaCtx): Promise<Response> {
    if (await limited(`wa-media:${ctx.admin.id}`, 40, 600_000, ctx.tenantId)) return fail("Too many uploads in a few minutes. Wait a little.", 429);
    const big = `This file is over ${Math.round(MAX / 1048576)} MB, WhatsApp's limit.`;
    if (Number(req.headers.get("content-length") ?? 0) > MAX + 64_000) return fail(big, 413);
    const file = (await req.formData().catch(() => null))?.get("file");
    if (!(file instanceof File) || !file.size) return fail("Choose a file.");
    if (file.size > MAX) return fail(big, 413);
    try {
      const saved = await be.media.save(Buffer.from(await file.arrayBuffer()), file.name || "file", file.type || "", ctx);
      await log(ctx, "mediaUpload", saved.url, { name: saved.name, size: saved.size, mime: saved.mime });
      return ok(saved);
    } catch (e) {
      if ((e as { code?: string }).code || /storage/i.test(String((e as Error).message))) { console.error("[wa media]", e); return fail("The file couldn't be stored. Try again.", 502); }
      return fail(String((e as Error).message).slice(0, 300));
    }
  }

  // ── alerts ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  async function alerts(req: Request, ctx: WaCtx): Promise<Response> {
    const b = (await req.json().catch(() => ({}))) as { action?: string; since?: string; endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    if (!be.alerts) return fail("Alerts aren't set up on the server.", 503);
    const endpoint = String(b.endpoint ?? "");
    try {
      switch (b.action) {
        case "ping": return ok(await be.alerts.ping(b.since && !Number.isNaN(Date.parse(b.since)) ? new Date(b.since) : null, ctx));
        case "status": return ok({ on: endpoint ? await be.alerts.deviceOn(endpoint, ctx) : false });
        case "on": {
          if (!endpoint.startsWith("https://") || !b.keys?.p256dh || !b.keys.auth) return fail("This browser gave no push subscription.");
          await be.alerts.subscribe({ endpoint, p256dh: b.keys.p256dh, auth: b.keys.auth, userAgent: req.headers.get("user-agent") ?? "" }, ctx);
          return ok();
        }
        case "off": if (endpoint) await be.alerts.unsubscribe(endpoint, ctx); return ok();
        default: return fail("Unknown action");
      }
    } catch (e) {
      if ((e as { code?: string }).code === "42P01") return fail("Alerts aren't set up on the server yet.", 503);
      console.error("[wa alerts]", e);
      return fail("Something went wrong. Try again.", 500);
    }
  }

  // ── stored files (public) ──────────────────────────────────────────────────────────────────────────────────────────────────
  // Names are 32 random hex characters: a file is found only by who received its link. Only audio, images, video and PDF are
  // ever stored (checked by content at upload) and each is served with its exact type and nosniff, so nothing here can run as
  // a page of the host's site. Range requests are answered: phones need them to play audio and video.
  async function file(req: Request, name: string): Promise<Response> {
    const f = /^[0-9a-f]{32}\.[a-z0-9]{2,4}$/.test(name) ? await be.media.read(name, await o.tenantOf?.(req)).catch(() => null) : null;
    if (!f) return new Response("Not found", { status: 404 });
    const size = f.data.length, head = {
      "Content-Type": f.mime, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline", "Cross-Origin-Resource-Policy": "cross-origin",
    };
    const m = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
    if (m && (m[1] || m[2])) {
      const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2])), end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start >= size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
      return new Response(new Uint8Array(f.data.subarray(start, end + 1)), { status: 206, headers: { ...head, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) } });
    }
    return new Response(new Uint8Array(f.data), { headers: { ...head, "Content-Length": String(size) } });
  }

  const tail = (req: Request) => new URL(req.url).pathname.replace(/\/+$/, "").split("/").slice(-2);
  async function admin(req: Request): Promise<WaAdmin | null> { try { return await o.auth.admin(req); } catch (e) { console.error("[wa auth]", e); return null; } }

  async function POST(req: Request): Promise<Response> {
    const who = await admin(req);
    if (!who) return fail("Not found", 404);
    const ctx: WaCtx = { admin: who, tenantId: who.tenantId }, [, last] = tail(req);
    switch (last) {
      case "chats": return chats(req, ctx);
      case "marketing": return marketing(req, ctx);
      case "media": return media(req, ctx);
      case "alerts": return alerts(req, ctx);
      default: return fail("Not found", 404);
    }
  }
  async function GET(req: Request): Promise<Response> {
    const [dir, name] = tail(req);
    return dir === "file" && name ? file(req, name) : new Response("Not found", { status: 404 });
  }
  return { GET, POST };
}
