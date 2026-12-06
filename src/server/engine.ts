// The default backend: this package's own engine on the host's Postgres and WhatsApp provider.
// Every call runs with the host and the tenant in scope (runWithHost), so the engine files stay free of plumbing.
import { aiConfig, aiReady, runWithHost, type WaHost } from "./host";
import type { WaBackend, WaCtx } from "./backend";
import * as chats from "./chats";
import { contactPanel } from "./contactContext";
import * as mkt from "./waMarketing";
import { audienceMeta, loadPeople } from "./waAudience";
import { saveWelcome, welcomeView } from "./waWelcome";
import * as agents from "./waAgents";
import * as ai from "./whatsappAi";
import { fixedRules, readableInstructions } from "./waAiText";
import { makeVoiceVideo } from "./waVoiceVideo";
import * as alerts from "./alerts";

export function createEngineBackend(host: WaHost): WaBackend {
  const run = <T>(ctx: WaCtx | { tenantId?: string }, fn: () => Promise<T>) => runWithHost(host, ctx.tenantId, fn);
  const by = (ctx: WaCtx) => ctx.admin.email;
  return {
    status: (ctx) => run(ctx, async () => ({ connected: chats.waConnected(), aiReady: aiReady(), providerName: host.provider.name, sender: host.sender ?? null })),
    // The stop list and their last message, read live: the handlers decide with core/safeguards.
    chatState: (phone, ctx) => run(ctx, async () => {
      const [stopped, thread] = await Promise.all([chats.isStopped(phone), chats.waThread(phone)]);
      const last = [...thread.messages].reverse().find((m) => m.from === "customer");
      const at = last ? Date.parse(last.at) : NaN;
      return { stopped: stopped || thread.stopped, lastInboundAt: Number.isFinite(at) ? at : null };
    }),

    chats: {
      list: (ctx) => run(ctx, () => chats.waChats()),
      thread: (phone, ctx) => run(ctx, async () => { const [t] = await Promise.all([chats.waThread(phone), chats.markRead(phone)]); return t; }),
      templates: (ctx) => run(ctx, () => chats.waTemplates()),
      // A team reply pauses the AI in that chat (teamReplied).
      sendText: (a, ctx) => run(ctx, async () => { const e = await chats.waSendText(a.phone, a.text, a.replyTo); if (!e) await ai.teamReplied(a.phone); return e; }),
      sendTemplate: (a, ctx) => run(ctx, async () => { const e = await chats.waSendTemplate(a.phone, a.templateId, a.variables); if (!e) await ai.teamReplied(a.phone); return e; }),
      react: (a, ctx) => run(ctx, () => chats.waReact(a.phone, a.messageId, a.emoji)),
      stop: (phone, ctx) => run(ctx, async () => { await chats.markStopped(phone, "team", by(ctx)); }),
      allow: (phone, ctx) => run(ctx, async () => !!(await chats.unmarkStopped(phone))),
      setAi: (phone, on, ctx) => run(ctx, () => ai.setChatAi(phone, on)),
      contact: (phone, ctx) => run(ctx, () => contactPanel(phone)),
    },

    settings: {
      overview: (ctx) => run(ctx, () => mkt.overview()),
      health: (force, ctx) => run(ctx, () => mkt.numberHealth(force ? 0 : 180_000)),
      save: (raw, ctx) => run(ctx, () => mkt.saveSettings(raw, by(ctx))),
      pauseAll: (on, reason, ctx) => run(ctx, async () => { await mkt.setPaused(on, on ? `Paused by ${by(ctx)}${reason ? `: ${reason}` : ""}` : null, by(ctx)); return mkt.getSettings(); }),
    },

    templates: {
      list: (fresh, ctx) => run(ctx, () => mkt.listTemplates(fresh ? 0 : 20_000)),
      refresh: (ctx) => run(ctx, () => mkt.refreshTemplates()),
      submit: (drafts, submit, ctx) => run(ctx, () => mkt.submitTemplates(drafts, submit, by(ctx))),
      remove: (id, ctx) => run(ctx, async () => { await mkt.deleteTemplate(id); }),
      translate: (draft, to, arabic, ctx) => run(ctx, () => mkt.translateDraft(draft, to, arabic as keyof typeof mkt.ARABIC_KINDS)),
      voiceVideo: (raw, ctx) => run(ctx, () => makeVoiceVideo(raw)),
      welcome: (ctx) => run(ctx, () => welcomeView()),
      saveWelcome: (raw, ctx) => run(ctx, () => saveWelcome(raw, by(ctx))),
    },

    audience: { meta: (ctx) => run(ctx, () => audienceMeta()) },

    automations: {
      list: (ctx) => run(ctx, () => mkt.listAutomations()),
      preview: (raw, ctx) => run(ctx, () => mkt.previewAutomation(raw)),
      save: (raw, ctx) => run(ctx, () => mkt.saveAutomation(raw, by(ctx))),
      toggle: (id, on, rehearsal, ctx) => run(ctx, async () => { await mkt.toggleAutomation(id, on, rehearsal, by(ctx)); }),
      remove: (id, ctx) => run(ctx, async () => { await mkt.archiveAutomation(id); }),
    },

    campaigns: {
      list: (ctx) => run(ctx, () => mkt.listCampaigns()),
      get: (id, ctx) => run(ctx, () => mkt.getCampaign(id)),
      preview: (raw, ctx) => run(ctx, () => mkt.previewCampaign(raw)),
      save: (raw, ctx) => run(ctx, () => mkt.saveCampaign(raw, by(ctx))),
      test: (id, ctx) => run(ctx, () => mkt.sendCampaignTest(id, { accountId: ctx.admin.id, email: ctx.admin.email })),
      confirm: (id, o, ctx) => run(ctx, () => mkt.confirmCampaign(id, o, by(ctx))),
      action: (id, what, ctx) => run(ctx, async () => { await mkt.campaignAction(id, what, by(ctx)); }),
      duplicate: (id, ctx) => run(ctx, () => mkt.duplicateCampaign(id, by(ctx))),
      recipients: (of, run_, status, offset, ctx) => run(ctx, () => mkt.recipients(of, run_, status, offset)),
    },

    ai: {
      overview: (ctx) => run(ctx, async () => {
        const [settings, list, stats, rules] = await Promise.all([ai.aiSettings(), agents.listAgents(), agents.agentStats(), agents.listRules()]);
        return {
          settings, rules, agents: list.map((a) => ({ ...a, answers7d: stats.get(a.id)?.answers7d ?? 0, chats7d: stats.get(a.id)?.chats7d ?? 0 })),
          defaults: { instructions: readableInstructions(), fixed: fixedRules(), knowledgeChars: (aiConfig().knowledge ?? "").length, moves: host.contacts.moves ?? [] },
          ready: aiReady() && chats.waConnected(),
        };
      }),
      enable: (on, ctx) => run(ctx, async () => { await ai.setAiEnabled(on, by(ctx)); return ai.aiSettings(); }),
      activity: (id, ctx) => run(ctx, async () => { const a = (await agents.listAgents()).find((x) => x.id === id); return a ? ai.aiActivity(a) : null; }),
      saveAgent: (raw, ctx) => run(ctx, () => agents.saveAgent(raw, by(ctx))),
      toggleAgent: (id, on, ctx) => run(ctx, async () => { await agents.toggleAgent(id, on, by(ctx)); }),
      removeAgent: (id, ctx) => run(ctx, async () => { await agents.archiveAgent(id, by(ctx)); }),
      saveRule: (raw, ctx) => run(ctx, () => agents.saveRule(raw, by(ctx))),
      toggleRule: (id, on, ctx) => run(ctx, async () => { await agents.toggleRule(id, on, by(ctx)); }),
      removeRule: (id, ctx) => run(ctx, async () => { await agents.archiveRule(id, by(ctx)); }),
      orderRules: (ids, ctx) => run(ctx, async () => { await agents.reorderRules(ids, by(ctx)); }),
      linkInfo: (url, ctx) => run(ctx, () => agents.linkInfo(url)),
      draft: (countries, ctx) => run(ctx, async () => {
        const base = (await agents.listAgents()).find((a) => a.isDefault)?.instructions ?? readableInstructions();
        return agents.draftInstructions(countries, base);
      }),
      // The newest first when nothing is typed.
      searchContacts: (q, ctx) => run(ctx, async () => {
        const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
        return (await loadPeople(60_000)).filter((p) => !p.team && words.every((w) => [p.name, p.email, p.shopName, p.shopHost, p.phone].join(" ").toLowerCase().includes(w)))
          .sort((x, y) => y.createdAt.localeCompare(x.createdAt)).slice(0, 8)
          .map((p) => ({ accountId: p.accountId, name: p.name || p.email, email: p.email, shop: p.shopName, country: p.shopCountry ?? p.phoneCountry, orders30d: p.orders30d, stores: p.stores }));
      }),
      test: (a, ctx) => run(ctx, async () => {
        let real: { merchant: chats.WaMerchant; phone: string } | null = null;
        if (a.contactId) {
          const p = (await loadPeople(60_000)).find((x) => x.accountId === a.contactId);
          if (!p) throw Object.assign(new Error("That contact wasn't found. Pick another one."), { status: 404 });
          const phone = p.phone ?? "";
          const card: chats.WaMerchant = (phone ? (await chats.merchantsFor([phone])).get(phone) : undefined) ?? { accountId: p.accountId, shopId: null, locale: p.locale, photo: null, name: p.name, email: p.email, shop: p.shopName, host: p.shopHost,
            country: p.shopCountry, orders30d: p.orders30d, joined: p.createdAt };
          real = { merchant: card.accountId === p.accountId ? card : { ...card, accountId: p.accountId, name: p.name, email: p.email }, phone };
        }
        return ai.testAnswer({ text: a.text, merchant: a.known, country: a.country, draft: a.draft, real });
      }),
    },

    media: {
      save: (bytes, name, mime, ctx) => run(ctx, () => agents.saveMedia(bytes, name, mime)),
      read: (file, tenantId) => run({ tenantId }, () => agents.readMedia(file)),
    },

    alerts: {
      ping: (since, ctx) => run(ctx, () => alerts.ping(ctx.admin.id, since)),
      deviceOn: (endpoint, ctx) => run(ctx, () => alerts.deviceOn(ctx.admin.id, endpoint)),
      subscribe: (d, ctx) => run(ctx, async () => { await alerts.subscribeDevice(ctx.admin.id, d.endpoint, d.p256dh, d.auth, d.userAgent); }),
      unsubscribe: (endpoint, ctx) => run(ctx, async () => { await alerts.unsubscribeDevice(ctx.admin.id, endpoint); }),
    },
  };
}

/** The timers of the engine, for one tenant: the sender (every second), tracking + automations + health (20 s), the AI's
 *  answers (8 s), the waiting-chat alerts (15 s). Call it from a cron, a worker, or startWaTicker(). Each sweep has its own
 *  lock, so overlapping calls are harmless. */
export async function tickWa(host: WaHost, what: "sends" | "tracking" | "ai" | "alerts", tenantId?: string): Promise<void> {
  await runWithHost(host, tenantId, async () => {
    if (what === "sends") await mkt.sweepWaSends();
    else if (what === "tracking") await mkt.sweepWaTracking();
    else if (what === "ai") await ai.sweepWhatsAppAi();
    else await alerts.sweepWaAlerts();
  });
}
/** In-process timers for a long-running Node server. → stop(). `tenants`: the ids to run for (default: the single tenant). */
export function startWaTicker(host: WaHost, opts: { tenants?: () => (string | undefined)[] | Promise<(string | undefined)[]>; ai?: boolean; alerts?: boolean } = {}): () => void {
  const every = (ms: number, what: Parameters<typeof tickWa>[1]) => setInterval(async () => {
    for (const t of await (opts.tenants?.() ?? [undefined])) await tickWa(host, what, t).catch((e) => console.error(`[wa tick ${what}]`, e));
  }, ms);
  const timers = [every(1000, "sends"), every(20_000, "tracking"), ...(opts.ai === false ? [] : [every(8000, "ai")]), ...(opts.alerts === false ? [] : [every(15_000, "alerts")])];
  for (const t of timers) t.unref?.();
  return () => timers.forEach(clearInterval);
}
/** A provider webhook said something arrived: answer now instead of at the next timer. Pass the stop button id / text when the
 *  webhook carries it, so a stop is recorded at once. */
export async function onInbound(host: WaHost, m: { phone: string; text?: string | null; buttonId?: string | null }, tenantId?: string): Promise<void> {
  await runWithHost(host, tenantId, async () => {
    if (chats.isStopText(m.text, m.buttonId)) await chats.markStopped(m.phone, m.buttonId === "stop" ? "button" : "text");
    await Promise.allSettled([ai.sweepWhatsAppAi(), alerts.sweepWaAlerts()]);
  });
}
