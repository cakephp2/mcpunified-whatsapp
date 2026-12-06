// node --test --experimental-strip-types src/core/welcomeRules.test.ts
// The welcome template choice must not change anything until an admin picks a template: same sends, same order, same log
// lines. This check keeps a frozen copy of the welcome as it was written before the choice existed, as one straight function,
// and compares it, send for send and log line for log line, with what welcomeSteps + runWelcome do when nothing is chosen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WELCOME_USE, runWelcome, welcomeProblem, welcomeSteps, type WelcomeAnswer, type WelcomeInput, type WelcomePick, type WelcomeStep } from "./welcomeRules.ts";

/** One send, without its log label: what the provider would be asked to do. */
type Send = { kind: "template"; to: string; templateId: string; variables: string[]; headerMediaUrl?: string } | { kind: "flow"; to: string; name: string; flow?: string };
type Post = (send: Send) => Promise<WelcomeAnswer>;
type Log = (label: string, status: number, text: string) => void;
type Case = Omit<WelcomeInput, "picked" | "fallbackTemplate"> & { /** The older Arabic template's id. */ arTemplate: string };

/** The welcome before the choice existed: the built-in template, then (Arabic only) the older template, then the flow.
 *  Never edit this copy: it is what the code under test is compared with. */
async function welcomeBefore(i: Case, post: Post, log: Log): Promise<void> {
  const { to, ar, first } = i, acc = i.email === undefined ? undefined : { email: i.email };
  const active = i.approved.find((x) => x.name === (ar ? "account_active_ar" : "account_active_en"));
  if (active && acc?.email) {
    const r = await post({ kind: "template", to, templateId: active.id, variables: [first || (ar ? "بك" : "there"), acc.email] });
    if (r.ok) return;
    log("[wa welcome built-in → older welcome]", r.status, (await r.text()).slice(0, 200));
  }
  if (ar) {
    const r = await post({ kind: "template", to, templateId: i.arTemplate, variables: [first || "بك"] });
    if (r.ok) return;
    log("[wa welcome older → flow]", r.status, (await r.text()).slice(0, 200));
  }
  const flow = i.flow;
  const r = await post({ kind: "flow", to, name: first || "there", ...(flow ? { flow } : {}) });
  if (!r.ok) log("[wa welcome]", r.status, (await r.text()).slice(0, 200));
}
/** The code under test, given the same case: the older template exists for Arabic only, as in the frozen copy. */
const stepsOf = (c: Case, picked: WelcomePick | null) => { const { arTemplate, ...rest } = c; return welcomeSteps({ ...rest, picked, fallbackTemplate: c.ar ? arTemplate : undefined }); };
const bare = (s: WelcomeStep): Send => { const { onFail: _label, ...send } = s; return send; };

/** A fake provider: send k is accepted, refused (with a long error text) or never answers, as `plan` says. Records everything. */
function fake(plan: readonly ("ok" | "refuse" | "throw")[]) {
  const seen: string[] = [];
  const post: Post = async (send) => {
    const what = plan[seen.filter((s) => s.startsWith("SEND ")).length] ?? "ok";
    seen.push(`SEND ${JSON.stringify(send)}`);
    if (what === "throw") throw new Error("no answer");
    return { ok: what === "ok", status: what === "ok" ? 200 : 422, text: async () => `{"error":"${"refused by WhatsApp ".repeat(20)}"}` };
  };
  const log: Log = (label, status, text) => { seen.push(`LOG ${label} ${status} ${text}`); };
  return { seen, post, log };
}
const trace = async (run: (post: Post, log: Log) => Promise<void>, plan: readonly ("ok" | "refuse" | "throw")[]) => {
  const f = fake(plan);
  try { await run(f.post, f.log); } catch (e) { f.seen.push(`THROWN ${(e as Error).message}`); }
  return f.seen;
};
const now = (c: Case, picked: WelcomePick | null, plan: readonly ("ok" | "refuse" | "throw")[]) => trace((post, log) => runWelcome(stepsOf(c, picked), (s) => post(bare(s)), log), plan);
const before = (c: Case, plan: readonly ("ok" | "refuse" | "throw")[]) => trace((post, log) => welcomeBefore(c, post, log), plan);

const APPROVED = [
  [],
  [{ id: "tplactiveen0001", name: "account_active_en" }, { id: "tplactivear0001", name: "account_active_ar" }],
  [{ id: "tplother0000001", name: "order_code_en" }],
  [{ id: "tplother0000001", name: "order_code_en" }, { id: "tplactiveen0001", name: "account_active_en" }, { id: "tplactivear0001", name: "account_active_ar" }, { id: "tplvoice0000001", name: "welcome_voice_en" }],
] as const;
const PLANS = (["ok", "refuse", "throw"] as const).flatMap((a) => (["ok", "refuse", "throw"] as const).flatMap((b) => (["ok", "refuse", "throw"] as const).map((c) => [a, b, c] as const)));
function* everyCase(): Generator<Case> {
  for (const ar of [false, true]) for (const first of [undefined, "", "Sara"]) for (const email of [undefined, "", "sara@example.com"])
    for (const approved of APPROVED) for (const flow of [undefined, "", "flow_welcome_2"]) for (const arTemplate of ["tplolderar00001", "customarabic0001"])
      yield { to: "15550100000", ar, first, email, approved, arTemplate, flow };
}
const VOICE: WelcomePick = { templateId: "tplvoice0000001", name: "welcome_voice_en", language: "en", headerFormat: "VIDEO", mediaUrl: "https://app.example.com/api/wa/file/0123456789abcdef0123456789abcdef.mp4" };
const ONE: Case = { to: "15550100000", ar: false, first: "Sara", email: "sara@example.com", approved: APPROVED[3], arTemplate: "tplolderar00001", flow: undefined };

test("nothing chosen: the same sends and the same log lines as before, in every case", async () => {
  let n = 0;
  for (const c of everyCase()) for (const plan of PLANS) {
    assert.deepEqual(await now(c, null, plan), await before(c, plan), `differs for ${JSON.stringify({ ...c, approved: c.approved.map((x) => x.name) })} with answers ${plan.join(", ")}`);
    n++;
  }
  assert.equal(n, 2 * 3 * 3 * 4 * 3 * 2 * 27);
});

test("a choice WhatsApp no longer approves, or a contact with no email: still the same as before", async () => {
  for (const c of everyCase()) for (const plan of PLANS) {
    // Not in the approved list (paused, deleted, or the list could not be read).
    const gone: WelcomePick = { ...VOICE, templateId: "tplgone00000001" };
    // In the list, but there is no email for {{2}}.
    const picked = c.email ? gone : VOICE;
    assert.deepEqual(await now(c, picked, plan), await before(c, plan));
  }
});

test("choosing the built-in template changes nothing", async () => {
  for (const c of everyCase()) for (const plan of PLANS) {
    const own = c.approved.find((x) => x.name === (c.ar ? "account_active_ar" : "account_active_en"));
    if (!own) continue;
    const picked: WelcomePick = { templateId: own.id, name: own.name, language: c.ar ? "ar" : "en", headerFormat: null, mediaUrl: null };
    assert.deepEqual(await now(c, picked, plan), await before(c, plan));
  }
});

test("a chosen template goes first, with the same two values and its header file", async () => {
  const sent = await now(ONE, VOICE, ["ok"]);
  assert.deepEqual(sent, [`SEND ${JSON.stringify({ kind: "template", to: "15550100000", templateId: "tplvoice0000001", variables: ["Sara", "sara@example.com"], headerMediaUrl: VOICE.mediaUrl })}`]);
  // No stored file: the provider uses the sample the template was submitted with, so no header file is named at all.
  const plain = stepsOf(ONE, { ...VOICE, headerFormat: null, mediaUrl: null })[0]!;
  assert.deepEqual(bare(plain), { kind: "template", to: "15550100000", templateId: "tplvoice0000001", variables: ["Sara", "sara@example.com"] });
  // No first name: the same word as the built-in welcome.
  const vars = (s: WelcomeStep | undefined) => (s?.kind === "template" ? s.variables : null);
  assert.deepEqual(vars(stepsOf({ ...ONE, first: undefined }, VOICE)[0]), ["there", "sara@example.com"]);
  assert.deepEqual(vars(stepsOf({ ...ONE, ar: true, first: "" }, VOICE)[0]), ["بك", "sara@example.com"]);
});

test("a chosen template that is refused: the built-in welcome follows, exactly as before", async () => {
  for (const c of everyCase()) {
    if (!c.email || !c.approved.some((x) => x.id === VOICE.templateId)) continue;
    for (const plan of PLANS) {
      const got = await now(c, VOICE, ["refuse", ...plan]), was = await before(c, plan);
      assert.equal(got.length, was.length + 2);
      assert.match(got[0]!, /^SEND \{"kind":"template",.*"templateId":"tplvoice0000001".*"headerMediaUrl":"https:\/\/app\.example\.com\/api\/wa\/file\/[0-9a-f]{32}\.mp4"\}$/);
      assert.match(got[1]!, /^LOG \[wa welcome chosen template → the built-in welcome\] 422 /);
      assert.equal(got[1]!.length, "LOG [wa welcome chosen template → the built-in welcome] 422 ".length + 200);
      assert.deepEqual(got.slice(2), was);
    }
  }
});

test("a chosen template that never answers: nothing else is sent (a second welcome could follow the first)", async () => {
  const sent = await now({ ...ONE, ar: true, first: "سارة" }, VOICE, ["throw"]);
  assert.equal(sent.length, 2);
  assert.equal(sent[1], "THROWN no answer");
});

test("the host's own names and switches: another built-in template, an older template in any language, no flow", () => {
  const kinds = (i: WelcomeInput) => welcomeSteps(i).map((s) => (s.kind === "template" ? s.templateId : "flow"));
  const base: WelcomeInput = { to: "15550100000", ar: false, first: "Sara", email: "sara@example.com", approved: [{ id: "tplhello0000001", name: "hello_en" }, ...APPROVED[1]], picked: null, flow: undefined };
  assert.deepEqual(kinds(base), ["tplactiveen0001", "flow"]);
  assert.deepEqual(kinds({ ...base, builtin: "hello_en" }), ["tplhello0000001", "flow"]);
  assert.deepEqual(kinds({ ...base, builtin: "hello_en", fallbackTemplate: "tplolderen00001" }), ["tplhello0000001", "tplolderen00001", "flow"]);
  // A provider without flows: the welcome ends with the last template.
  assert.deepEqual(kinds({ ...base, useFlow: false }), ["tplactiveen0001"]);
  assert.deepEqual(kinds({ ...base, email: undefined, useFlow: false }), []);
});

test("which templates can be the welcome", () => {
  const ok = { id: "t1", name: "welcome_voice_en", language: "en", category: "UTILITY", status: "APPROVED", source: null, blocked: null, slots: [{ kind: "body" }, { kind: "body" }] };
  assert.equal(welcomeProblem(ok, "en"), null);
  assert.equal(welcomeProblem({ ...ok, language: "en_US" }, "en"), null);
  assert.equal(welcomeProblem({ ...ok, language: "ar" }, "ar"), null);
  assert.match(welcomeProblem({ ...ok, language: "ar" }, "en")!, /English welcome needs a template written in English/);
  assert.match(welcomeProblem(ok, "ar")!, /Arabic welcome needs a template written in Arabic/);
  assert.match(welcomeProblem({ ...ok, category: "MARKETING" }, "en")!, /only a Utility template/);
  assert.match(welcomeProblem({ ...ok, status: "PENDING" }, "en")!, /still in review/);
  assert.match(welcomeProblem({ ...ok, status: "PAUSED" }, "en")!, /paused by WhatsApp/);
  assert.match(welcomeProblem({ ...ok, source: "flow" }, "en")!, /flow of the WhatsApp provider/);
  // The number of blanks must be the welcome's own: two.
  assert.match(welcomeProblem({ ...ok, slots: [] }, "en")!, /This template has no blank/);
  assert.match(welcomeProblem({ ...ok, slots: [{ kind: "body" }] }, "en")!, /This template has 1 blank/);
  assert.match(welcomeProblem({ ...ok, slots: [{ kind: "body" }, { kind: "body" }, { kind: "body" }] }, "en")!, /This template has 3 blanks/);
  assert.match(welcomeProblem({ ...ok, slots: [{ kind: "body" }, { kind: "header" }] }, "en")!, /can't fill/);
  assert.match(welcomeProblem({ ...ok, slots: [{ kind: "body" }, { kind: "body" }, { kind: "url" }] }, "en")!, /can't fill/);
  assert.equal(welcomeProblem({ ...ok, blocked: "It needs a value that can't be filled yet (location)." }, "en"), "It needs a value that can't be filled yet (location).");
  // A template the app sends as another message is never offered, even with two blanks: there they hold other things.
  assert.equal(welcomeProblem({ ...ok, name: "request_update_en", system: "request notices" }, "en"), "It is already used for request notices, where its blanks mean something else.");
  assert.match(welcomeProblem({ ...ok, name: "order_code_en", category: "AUTHENTICATION", system: "one-time codes" }, "en")!, /one-time codes/);
  // The built-in welcome templates are not "another message".
  assert.equal(welcomeProblem({ ...ok, name: "account_active_en", system: WELCOME_USE }, "en"), null);
  assert.match(welcomeProblem({ ...ok, name: "account_manager_welcome_ar", language: "ar", system: WELCOME_USE, slots: [{ kind: "body" }] }, "ar")!, /This template has 1 blank/);
  // The sentence names the host's own built-in template when it has one.
  assert.match(welcomeProblem({ ...ok, slots: [] }, "en", "hello_en")!, /as hello_en does/);
});
