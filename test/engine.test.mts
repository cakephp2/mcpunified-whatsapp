// The engine end to end, on an in-memory Postgres (PGlite) with a fake provider: nothing real is contacted.
// It proves the safeguards where they live: a rehearsal sends nothing, stop = silence (also when the stop arrives between
// confirm and send), a test goes only to the admin's own number, the reviewed count is enforced, one row per campaign + run +
// number, "already got it", no automation backlog, an account refusal pauses everything, notices count toward the frequency cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
const R = "../src/server";
const { createPostgresDatabase, applySchema } = await import(R + "/postgres.ts");
const { runWithHost } = await import(R + "/host.ts");
const M = await import(R + "/waMarketing.ts");
const A = await import(R + "/waAudience.ts");
const W = await import(R + "/waWelcome.ts");
const pg = new PGlite();
const conv = (r: any): any => Array.isArray(r) ? r.map(conv) : { rows: r.rows, rowCount: r.affectedRows || r.rows.length };
const q = async (sql: string, params?: any[]) => conv(params?.length ? await pg.query(sql, params) : await pg.exec(sql));
const db = createPostgresDatabase({ query: q, connect: async () => ({ query: q, release() {} }) } as any);
await applySchema(db);
const sent: any[] = [];
const lastMsgs: Record<string, any[]> = { "201000000005": [{ from: "you", text: "hi", at: "2026-01-01T00:00:00Z" }, { from: "customer", text: "Stop messages", at: "2026-01-02T00:00:00Z" }] };
const tpls = [
  { id: "tplpromoen0001", name: "promo_en", language: "en", category: "MARKETING", status: "APPROVED", message: "Hi {{1}}, news!", variables: 1, buttons: [{ type: "QUICK_REPLY", label: "Stop messages", id: "stop" }] },
  { id: "tplpromoar0001", name: "promo_ar", language: "ar", category: "MARKETING", status: "APPROVED", message: "مرحبا {{1}}", variables: 1, buttons: [] },
  { id: "tplcode0000001", name: "order_code_en", language: "en", category: "UTILITY", status: "APPROVED", message: "Code {{1}}", variables: 1 },
  { id: "tplwelcome0001", name: "account_active_en", language: "en", category: "UTILITY", status: "APPROVED", message: "Hi {{1}} {{2}}", variables: 2 },
];
const provider: any = {
  name: "FakeWA", connected: () => true,
  listTemplates: async () => tpls, listConversations: async () => [], getAccount: async () => ({ whatsapp: { connected: true, quality: "GREEN" } }),
  getMessages: async ({ phone }: any) => { if (lastMsgs[phone]) return lastMsgs[phone]; throw new Error(`No chat with ${phone}`); },
  sendTemplate: async (a: any) => { sent.push(a); return { id: "m" + sent.length }; }, getMessageStatus: async () => ({ status: "delivered" }),
  createTemplate: async () => ({}), deleteTemplate: async () => {}, refreshTemplates: async () => {}, sendMessage: async () => { throw new Error("no free text here"); }, sendReaction: async () => ({}),
};
const now = new Date().toISOString();
const people = [
  { id: "u1", phone: "+201000000001", name: "Sara Ali", email: "sara@example.com", locale: "en", createdAt: "2026-01-01T00:00:00Z" },
  { id: "u2", phone: "+201000000002", name: "منى", email: "mona@example.com", locale: "ar", createdAt: "2026-01-02T00:00:00Z" },
  { id: "u3", phone: "+201000000003", name: "Stopped", email: "s@example.com", locale: "en", createdAt: now },
  { id: "u4", phone: "+12025550123", name: "US", email: "us@example.com", locale: "en", createdAt: now },
  { id: "u5", phone: "+201000000005", name: "LiveStop", email: "l@example.com", locale: "en", createdAt: now },
  { id: "u6", phone: "+201000000001", name: "Dup", email: "d@example.com", locale: "en", createdAt: now },
  { id: "u7", phone: "+201000000007", name: "Team", email: "boss@example.com", locale: "en", createdAt: now },
  { id: "u8", phone: "+201000000008", name: "Susp", email: "x@example.com", locale: "en", createdAt: now, suspended: true },
  { id: "u9", phone: null, name: "NoPhone", email: "n@example.com", locale: "en", createdAt: now },
  { id: "admin1", phone: "+201000000010", name: "Admin", email: "admin@example.com", locale: "en", createdAt: now, team: true },
];
const notices: any[] = [];
const host: any = { db, provider, storage: { put: async () => {}, get: async () => null }, contacts: { list: async () => people, cards: async () => new Map() }, auth: { admin: async () => null },
  brand: { name: "Acme", origin: "https://app.example.com", mediaPath: "/api/wa/file", timezone: "UTC", adminPath: "/admin/whatsapp", teamEmails: ["boss@example.com"] },
  notify: async (n: any) => { notices.push(n); }, systemTemplates: { "order_code_*": "sign-in codes" } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bad: string[] = [];
const eq = (label: string, got: any, want: any) => { if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
const fails = async (label: string, fn: () => Promise<any>, re: RegExp) => { try { await fn(); bad.push(`${label}: did not throw`); } catch (e: any) { if (!re.test(e.message)) bad.push(`${label}: threw "${e.message}"`); } };

test("engine safeguards, end to end", { timeout: 120_000 }, async () => {
await runWithHost(host, undefined, async () => {
  await db.query("INSERT INTO wa_optouts (phone, how) VALUES ('201000000003', 'text')");
  await M.saveSettings({ quietFrom: 0, quietTo: 1440, throttleMs: 1000 }, "admin@example.com");
  const t = await M.listTemplates();
  eq("system templates", t.map((x: any) => [x.name, x.system]), [["promo_en", null], ["promo_ar", null], ["order_code_en", "sign-in codes"], ["account_active_en", "the welcome message"]]);
  await fails("delete system template", () => M.deleteTemplate("tplcode0000001"), /Acme uses this template for sign-in codes/);
  const meta = await A.audienceMeta();
  eq("meta", [meta.accounts, meta.withPhone, meta.stopped, meta.languages], [10, 8, 1, [{ code: "en", n: 7 }, { code: "ar", n: 1 }]]);
  const draft = { name: "Promo", templateId: "tplpromoen0001", audience: {}, variables: [{ field: "first_name", fallback: { en: "there", ar: "بك" } }], schedule: { mode: "now" }, limits: {} };
  const id = await M.saveCampaign(draft, "admin@example.com");
  const pv = await M.previewCampaign(draft);
  eq("preview count/excluded", [pv.count, pv.excluded, pv.byLanguage.map((x: any) => [x.template, x.n])], [3, { stopped: 1, us_marketing: 1, duplicate: 1, team: 2, suspended: 1, no_phone: 1 }, [["promo_en", 2], ["promo_ar", 1]]]);
  // rehearsal
  eq("rehearsal confirm", await M.confirmCampaign(id, { rehearsal: true, expect: 3 }, "admin@example.com"), { status: "sending", recipients: 3 });
  for (let i = 0; i < 6; i++) { await M.sweepWaSends(); await sleep(50); }
  await M.sweepWaTracking();
  let c = await M.getCampaign(id);
  eq("after rehearsal", [c.status, c.run, c.rehearsalStats?.sent, c.rehearsalStats?.skipped, sent.length], ["draft", 1, 2, 1, 0]);
  eq("live stop recorded", (await db.query("SELECT phone, how FROM wa_optouts ORDER BY phone")).rows, [{ phone: "201000000003", how: "text" }, { phone: "201000000005", how: "button" }]);
  const rr = await M.recipients({ campaignId: id }, 1, null, 0);
  eq("rehearsal rows", rr.rows.map((x: any) => [x.name, x.status, x.reason, x.body]).sort(), [["LiveStop", "skipped", "stopped", null], ["Sara Ali", "sent", null, "Hi Sara, news!"], ["منى", "sent", null, "مرحبا منى"]].sort());
  // test send: only to the admin's own number
  await fails("test to unknown admin", () => M.sendCampaignTest(id, { accountId: "nobody", email: "x@example.com" }), /no WhatsApp number/);
  eq("test send", await M.sendCampaignTest(id, { accountId: "admin1", email: "admin@example.com" }), { to: "201000000010", template: "promo_en" });
  eq("test went to admin only", sent.map((s) => s.to), ["201000000010"]);
  // real confirm: expect too small is refused; paused is refused
  await fails("expect smaller than audience", () => M.confirmCampaign(id, { rehearsal: false, expect: 1 }, "a"), /audience changed: 2 people now, you reviewed 1/);
  await M.setPaused(true, "test", "admin@example.com");
  await fails("paused", () => M.confirmCampaign(id, { rehearsal: false, expect: 2 }, "a"), /All sending is paused/);
  await M.setPaused(false, null, "admin@example.com");
  eq("real confirm", await M.confirmCampaign(id, { rehearsal: false, expect: 2 }, "admin@example.com"), { status: "sending", recipients: 2 });
  await fails("second confirm", () => M.confirmCampaign(id, { rehearsal: false, expect: 2 }, "a"), /already been confirmed/);
  // someone stops between confirm and send
  await db.query("INSERT INTO wa_optouts (phone, how) VALUES ('201000000002', 'team')");
  const t0 = Date.now();
  for (let i = 0; i < 80; i++) { await M.sweepWaSends(); await sleep(100); }
  await M.sweepWaTracking();
  c = await M.getCampaign(id);
  eq("real sends", sent.slice(1).map((s) => [s.to, s.template_id, s.variables]), [["201000000001", "tplpromoen0001", ["Sara"]]]);
  eq("after real", [c.status, c.stats.sent, c.stats.skipped], ["done", 1, 1]);
  eq("campaign rows unique", (await db.query("SELECT run, count(*)::int AS n, count(DISTINCT phone)::int AS d FROM wa_sends WHERE campaign_id = $1 GROUP BY run ORDER BY run", [id])).rows, [{ run: 0, n: 2, d: 2 }, { run: 1, n: 3, d: 3 }]);
  // the same template again → already_got
  A.forgetPeople(); const id2 = await M.duplicateCampaign(id, "a");
  const pv2 = await M.previewCampaign({ ...draft, id: id2 });
  eq("second campaign: already got / capped", [pv2.count, pv2.excluded.already_got], [0, 1]);
  // automation: rehearsal, signup trigger, only moments after it was turned on
  const aid = await M.saveAutomation({ name: "Welcome back", templateId: "tplpromoen0001", trigger: { type: "signup", delay: 0 }, audience: {}, variables: draft.variables, limits: {} }, "a");
  await M.toggleAutomation(aid, true, true, "a");
  await M.evaluateAutomations();
  eq("automation: no backlog", (await db.query("SELECT count(*)::int AS n FROM wa_sends WHERE automation_id = $1", [aid])).rows[0], { n: 0 });
  people.push({ id: "u20", phone: "+201000000020", name: "New One", email: "new@example.com", locale: "en", createdAt: new Date().toISOString() });
  A.forgetPeople(); await sleep(20);
  await M.evaluateAutomations(); await M.evaluateAutomations();
  eq("automation: one row for the new sign-up", (await db.query("SELECT phone, run, occurrence, status FROM wa_sends WHERE automation_id = $1", [aid])).rows, [{ phone: "201000000020", run: 1, occurrence: "once", status: "queued" }]);
  for (let i = 0; i < 60; i++) { await M.sweepWaSends(); await sleep(100); }
  eq("automation rehearsal wrote, sent nothing", [(await db.query("SELECT status, body FROM wa_sends WHERE automation_id = $1", [aid])).rows, sent.length], [[{ status: "sent", body: "Hi New, news!" }], 2]);
  // welcome choice
  const wv = await W.welcomeView();
  eq("welcome view", wv.map((x: any) => [x.lang, x.picked, x.builtin]), [["en", null, { name: "account_active_en", id: "tplwelcome0001", approved: true }], ["ar", null, { name: "account_active_ar", id: null, approved: false }]]);
  await fails("welcome must be utility", () => W.saveWelcome({ en: "tplpromoen0001" }, "a"), /Marketing template/);
  const ov = await M.overview();
  eq("overview", [ov.connected, ov.sendingNow, ov.queue, ov.sentToday], [true, 0, 0, 1]);
  eq("notices to team", notices.length, 0);
  // account failure → pause everything + notify
  const id3 = await M.saveCampaign({ ...draft, name: "Fail", templateId: "tplpromoar0001", languages: false, audience: { languages: ["ar"], team: true } }, "a");
  await db.query("DELETE FROM wa_optouts WHERE phone = '201000000002'"); A.forgetPeople();
  provider.sendTemplate = async () => { throw new Error("Business eligibility payment issue"); };
  eq("confirm 3", await M.confirmCampaign(id3, { rehearsal: false, expect: null }, "a"), { status: "sending", recipients: 1 });
  for (let i = 0; i < 70; i++) { await M.sweepWaSends(); await sleep(100); }
  const st = await M.getSettings();
  eq("paused by system + notice", [st.paused, st.pausedBy, notices.map((n) => [n.kind, n.subject, n.link?.url])], [true, "system", [["wa_sending", "WhatsApp sending paused", "https://app.example.com/admin/whatsapp?wa=campaigns"]]]);
  eq("failed row", (await db.query("SELECT status, reason FROM wa_sends WHERE campaign_id = $1", [id3])).rows, [{ status: "failed", reason: "account" }]);
  // a notice counts toward "our messages to one person, at most"
  const N = await import(R + "/notices.ts");
  provider.sendTemplate = async (a: any) => { sent.push(a); return { id: "n1" }; };
  // (messages of the same minute count once, so the earlier campaign message is moved an hour back)
  await db.query("UPDATE wa_sends SET sent_at = sent_at - interval '1 hour', claimed_at = claimed_at - interval '1 hour' WHERE phone = '201000000001'");
  A.forgetPeople();
  const before = (await A.loadPeople(0)).find((p: any) => p.accountId === "u1")!.sent24h;
  const res = await N.sendNotice({ phone: "+201000000001", template: { name: "order_code_en", variables: ["4821"] } });
  eq("notice left as a template (window closed)", [res.sent, res.how], [true, "template"]);
  A.forgetPeople();
  eq("notice counted in the cap", (await A.loadPeople(0)).find((p: any) => p.accountId === "u1")!.sent24h, before + 1);
  eq("no notice to a stopped number", (await N.sendNotice({ phone: "+201000000003", text: "hello" })).why, "stopped");
});
assert.deepEqual(bad, []);
});
