// The HTTP handlers with a fake backend: the safeguards they enforce for ANY backend.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWaHandlers } from "../src/server/handlers.ts";

const HOUR = 3_600_000;
function setup(state: { stopped?: boolean; lastInboundAt?: number | null; admin?: boolean; stepUp?: boolean } = {}) {
  const calls: string[] = [];
  const rec = (name: string, value: unknown = undefined) => async () => { calls.push(name); return value as never; };
  const backend: any = {
    status: async () => ({ connected: true, aiReady: true }),
    chatState: async () => ({ stopped: !!state.stopped, lastInboundAt: state.lastInboundAt ?? null }),
    chats: { sendText: rec("sendText", null), sendTemplate: rec("sendTemplate", null), react: rec("react", null), stop: rec("stop"), allow: rec("allow", true), list: rec("list", { chats: [], aiEnabled: false }) },
    templates: { list: async () => [], submit: rec("submit", { ok: true, issues: [[]], payloads: [], created: [] }) },
    campaigns: { confirm: rec("confirm", { status: "sending", recipients: 1 }), action: rec("action") },
    ai: { enable: rec("aiEnable", { enabled: true }) },
    media: { read: async () => null },
  };
  const h = createWaHandlers({
    backend,
    auth: {
      admin: async () => (state.admin === false ? null : { id: "a1", email: "admin@example.com" }),
      stepUp: async () => (state.stepUp ? Response.json({ stepUp: true }, { status: 428 }) : null),
    },
  });
  const post = async (path: string, body: unknown) => {
    const r = await h.POST(new Request(`https://app.example.com/api/wa/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    return { status: r.status, json: (await r.json()) as any };
  };
  return { post, calls };
}
const phone = "+20 100 000 0001";

test("no admin: every endpoint answers 404", async () => {
  const { post, calls } = setup({ admin: false });
  for (const p of ["chats", "marketing", "media", "alerts"]) assert.equal((await post(p, { action: "chats" })).status, 404);
  assert.deepEqual(calls, []);
});

test("24-hour window: free text leaves inside it", async () => {
  const { post, calls } = setup({ lastInboundAt: Date.now() - 2 * HOUR });
  assert.equal((await post("chats", { action: "send", phone, text: "Hello" })).status, 200);
  assert.deepEqual(calls, ["sendText"]);
});

test("24-hour window: free text is refused outside it, a template still leaves", async () => {
  const { post, calls } = setup({ lastInboundAt: Date.now() - 25 * HOUR });
  const r = await post("chats", { action: "send", phone, text: "Hello" });
  assert.equal(r.status, 409);
  assert.equal(r.json.safeguard, "window_closed");
  assert.match(r.json.error, /template/i);
  assert.equal((await post("chats", { action: "react", phone, messageId: "m1", emoji: "👍" })).status, 409);
  assert.deepEqual(calls, []);
  assert.equal((await post("chats", { action: "template", phone, templateId: "t1", variables: [] })).status, 200);
  assert.deepEqual(calls, ["sendTemplate"]);
});

test("24-hour window: closes two minutes early, and a number that never wrote gets templates only", async () => {
  assert.equal((await setup({ lastInboundAt: Date.now() - (24 * HOUR - 60_000) }).post("chats", { action: "send", phone, text: "x" })).status, 409);
  const never = await setup({ lastInboundAt: null }).post("chats", { action: "send", phone, text: "x" });
  assert.equal(never.status, 409);
  assert.equal(never.json.safeguard, "never_wrote");
});

test("stop = silence: nothing leaves to a stopped number, not even a template", async () => {
  const { post, calls } = setup({ stopped: true, lastInboundAt: Date.now() - HOUR });
  for (const body of [{ action: "send", text: "Hello" }, { action: "template", templateId: "t1" }, { action: "react", messageId: "m1", emoji: "👍" }]) {
    const r = await post("chats", { ...body, phone });
    assert.equal(r.status, 409);
    assert.equal(r.json.safeguard, "stopped");
  }
  assert.deepEqual(calls, []);
  // Stopping always works.
  assert.equal((await post("chats", { action: "stop", phone })).status, 200);
});

test("Meta's template rules: a broken template is never submitted", async () => {
  const { post, calls } = setup();
  const draft = { name: "promo", language: "en", category: "MARKETING", header: { format: "NONE" }, body: "Hi {{2}}", examples: [], footer: "", buttons: [] };
  const r = await post("marketing", { action: "templateCreate", drafts: [draft] });
  assert.equal(r.status, 400);
  assert.equal(r.json.safeguard, "template_rules");
  assert.ok(r.json.issues[0].some((i: any) => i.level === "error"));
  assert.deepEqual(calls, []);
});

test("second factor: asked for what messages many people, never for switching off", async () => {
  const { post, calls } = setup({ stepUp: true });
  assert.equal((await post("marketing", { action: "campaignConfirm", id: 1, expect: 1 })).status, 428);
  assert.equal((await post("chats", { action: "aiAll", on: true })).status, 428);
  assert.deepEqual(calls, []);
  assert.equal((await post("marketing", { action: "campaignPause", id: 1 })).status, 200);
  assert.equal((await post("chats", { action: "aiAll", on: false })).status, 200);
  assert.deepEqual(calls, ["action", "aiEnable"]);
});
