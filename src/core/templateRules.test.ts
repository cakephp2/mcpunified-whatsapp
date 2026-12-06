// Run: node --test --experimental-strip-types "src/core/**/*.test.ts"
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LIMITS, blocking, cardLine, cardLineProblem, cleanDraft, emptyDraft, emptyVoice, fillVars, isStopButton, langFlag, slugName, stopLabel, toProviderTemplate, toWhatssyTemplate,
  validateTemplate, varsOf, voiceSig, type Issue, type TplButton, type TplDraft, type VoiceHeader,
} from "./templateRules.ts";

const draft = (over: Partial<TplDraft> = {}): TplDraft => ({ ...emptyDraft(), name: "order_ready", body: "Hi {{1}}, your order is ready to collect today.", examples: ["Sara"], ...over });
const errors = (d: TplDraft, existing: Parameters<typeof validateTemplate>[1] = []) => blocking(validateTemplate(d, existing));
const says = (issues: readonly Issue[], re: RegExp, level?: "error" | "warn") => issues.some((i) => re.test(i.message) && (!level || i.level === level));
const STOP: TplButton = { type: "QUICK_REPLY", label: "Stop messages", id: "stop" };

test("a clean Utility draft has no issue", () => {
  assert.deepEqual(validateTemplate(draft()), []);
});
test("name: lowercase letters, digits and underscores, with a letter, 512 at most", () => {
  assert.ok(says(errors(draft({ name: "" })), /Give the template a name/));
  for (const name of ["Order_Ready", "order ready", "order-ready", "commande_prête", "طلب"]) assert.ok(says(errors(draft({ name })), /Only lowercase letters, digits and underscores/), name);
  assert.ok(says(errors(draft({ name: "2026_03" })), /at least one letter/));
  assert.ok(says(errors(draft({ name: "a".repeat(513) })), /too long/));
  assert.deepEqual(errors(draft({ name: "a".repeat(512) })), []);
  assert.deepEqual(errors(draft({ name: "order_ready_2" })), []);
  assert.equal(slugName("Black Friday 20%!"), "black_friday_20_");
  assert.equal(slugName("  Été à Paris"), "ete_a_paris");
});
test("language and category must be known", () => {
  assert.ok(says(errors(draft({ language: "xx" })), /Pick a language/));
  assert.ok(says(errors(draft({ category: "PROMO" as TplDraft["category"] })), /Pick a category/));
});
test("blanks: {{1}}, {{2}}… in order, no gap, never first, last, side by side or alone on a line", () => {
  assert.ok(says(errors(draft({ body: "Hi {{2}}, your order is ready today.", examples: ["Sara"] })), /Number the blanks in order/));
  assert.ok(says(errors(draft({ body: "Hi {{1}}, order {{3}} is ready to collect today.", examples: ["Sara", "A12"] })), /found \{\{3\}\} where \{\{2\}\} was expected/));
  assert.ok(says(errors(draft({ body: "Hi {{0}}, your order is ready today.", examples: ["Sara"] })), /Blanks start at \{\{1\}\}/));
  assert.ok(says(errors(draft({ body: "{{1}}, your order is ready to collect today." })), /can't start with a blank/));
  assert.ok(says(errors(draft({ body: "Your order is ready to collect today, {{1}}" })), /can't end with a blank/));
  assert.ok(says(validateTemplate(draft({ body: "Your order is ready to collect today, {{1}}!" })), /Only punctuation follows the last blank/, "warn"));
  assert.ok(says(errors(draft({ body: "Hi {{1}} {{2}}, your order is ready to collect today.", examples: ["Sara", "Ahmed"] })), /side by side/));
  assert.ok(says(errors(draft({ body: "Hi, your order is ready to collect:\n{{1}}\nSee you soon." })), /A line can't be only a blank/));
  assert.ok(says(errors(draft({ body: "Hi {1}, your order is ready to collect today.", examples: [] })), /stray brace/));
  assert.ok(says(errors(draft({ body: "Hi {{name}}, your order is ready to collect today.", examples: [] })), /stray brace/));
  assert.ok(says(errors(draft({ body: "Hi {{1}} bye", examples: ["Sara"] })), /Too many blanks for so few words/));
  // A blank used twice is one blank.
  assert.deepEqual(varsOf("Hi {{1}}, order {{2}} for {{1}} is ready"), [1, 2]);
  assert.equal(fillVars("Hi {{1}}, order {{2}}", ["Sara", ""]), "Hi Sara, order {{2}}");
});
test("every blank needs a real example", () => {
  assert.ok(says(errors(draft({ examples: [] })), /Give an example for \{\{1\}\}/));
  assert.ok(says(errors(draft({ examples: ["  "] })), /Give an example for \{\{1\}\}/));
  assert.ok(says(errors(draft({ examples: ["Sara\nAhmed"] })), /can't contain a line break or a tab/));
  assert.ok(says(errors(draft({ examples: ["{{1}}"] })), /must be a real value/));
  const two = draft({ body: "Hi {{1}}, your order {{2}} is ready to collect today.", examples: ["Sara"] });
  const e = errors(two).filter((i) => i.field === "examples");
  assert.equal(e.length, 1);
  assert.equal(e[0]!.index, 1, "the issue points at the second example");
});
test("body: required, 1024 at most, no tabs, long gaps or runs of spaces", () => {
  assert.ok(says(errors(draft({ body: " ", examples: [] })), /Write the message/));
  assert.ok(says(errors(draft({ body: `Hi {{1}}, ${"word ".repeat(210)}`.slice(0, 1025) + "." })), /1024 at most/));
  const head = "Hi {{1}}, your order is ", full = `${head}${"a".repeat(1024 - head.length - 1)}.`;
  assert.equal(full.length, 1024);
  assert.deepEqual(errors(draft({ body: full })), []);
  assert.ok(says(errors(draft({ body: `${full.slice(0, -1)}a.` })), /1025 characters: 1024 at most/));
  assert.ok(says(errors(draft({ body: "Hi {{1}}, your order\n\n\nis ready to collect today." })), /at most one empty line/));
  assert.ok(says(errors(draft({ body: "Hi {{1}}, your order\tis ready to collect today." })), /tab characters/));
  assert.ok(says(errors(draft({ body: "Hi {{1}}, your order      is ready to collect today." })), /long runs of spaces/));
  assert.deepEqual(errors(draft({ body: "Hi {{1}}, your order    is ready to collect today." })), [], "four spaces pass");
  assert.ok(says(validateTemplate(draft({ body: `Hi {{1}}, your order is ready ${"🎉".repeat(11)} today.` })), /11 emoji/, "warn"));
});
test("content warnings: sensitive data, shorteners, wa.me, a language that doesn't match", () => {
  assert.ok(says(validateTemplate(draft({ body: "Hi {{1}}, please reply with your password to continue." })), /passwords, card numbers or ID numbers/, "warn"));
  assert.ok(says(validateTemplate(draft({ body: "Hi {{1}}, see your order at bit.ly/abc when you can." })), /Shortened links/, "warn"));
  assert.ok(says(validateTemplate(draft({ body: "Hi {{1}}, write to us at wa.me/15550100 when you can." })), /wa\.me link/, "warn"));
  assert.ok(says(validateTemplate(draft({ language: "ar" })), /doesn't look like Arabic/, "warn"));
  assert.ok(says(validateTemplate(draft({ body: "مرحبا {{1}}، طلبك جاهز للاستلام اليوم من المتجر.", examples: ["سارة"] })), /doesn't look like English/, "warn"));
  assert.deepEqual(validateTemplate(draft({ language: "ar", body: "مرحبا {{1}}، طلبك جاهز للاستلام اليوم من المتجر.", examples: ["سارة"] })), []);
});
test("category: promotion in a Utility template, and Marketing without a stop button, are warned (never blocked)", () => {
  const promo = validateTemplate(draft({ body: "Hi {{1}}, get 20% off your next order this week." }));
  assert.ok(says(promo, /"20%" reads as promotion/, "warn"));
  assert.deepEqual(blocking(promo), []);
  assert.ok(says(validateTemplate(draft({ body: "Your order is ready to collect today.", examples: [] })), /With no blank at all it reads as a general announcement/, "warn"));
  const mk = validateTemplate(draft({ category: "MARKETING", name: "news_march" }));
  assert.deepEqual(mk.map((i) => [i.level, i.field]), [["warn", "buttons"]]);
  assert.match(mk[0]!.message, /Add the "Stop messages" button/);
  assert.ok(says(validateTemplate(draft({ category: "MARKETING", language: "ar", body: "مرحبا {{1}}، جديدنا هذا الأسبوع في المتجر وصل.", examples: ["سارة"] })), /Add the "إيقاف الرسائل" button/, "warn"));
  assert.deepEqual(validateTemplate(draft({ category: "MARKETING", name: "news_march", buttons: [STOP] })), []);
  assert.deepEqual(validateTemplate(draft({ category: "MARKETING", name: "news_march", buttons: [{ type: "QUICK_REPLY", label: "Unsubscribe" }] })), [], "a stop word as the label counts too");
});
test("the stop button: by id or by label, in each language", () => {
  assert.equal(isStopButton({ id: "stop", label: "No more" }), true);
  for (const label of ["Stop", "stop messages", "Unsubscribe", "إيقاف", "إيقاف الرسائل", "ايقاف الرسائل", "Arrêter", "Stop les messages", stopLabel("ar"), stopLabel("fr"), stopLabel("en_GB"), stopLabel("de")]) assert.equal(isStopButton({ label }), true, label);
  for (const label of ["Stop the order", "Don't stop", "Shop now", ""]) assert.equal(isStopButton({ label }), false, label);
  assert.equal(langFlag("ar"), "SA");
});
test("header: text of 60 at most, one line, no formatting, no emoji, one blank with an example", () => {
  const h = (text: string, example?: string) => errors(draft({ header: { format: "TEXT", text, example } })).filter((i) => i.field === "header");
  assert.deepEqual(h("Your order"), []);
  assert.ok(says(h(""), /Write the header/));
  assert.ok(says(h("a".repeat(61)), /60 at most/));
  assert.deepEqual(h("a".repeat(60)), []);
  assert.ok(says(h("Your\norder"), /one line/));
  assert.ok(says(h("*Your order*"), /No formatting characters/));
  assert.ok(says(h("Your order 🎉"), /No emoji in the header/));
  assert.ok(says(h("Order {{1}} and {{2}}", "A12"), /one blank at most/));
  assert.ok(says(h("Order {{2}}", "A12"), /one blank at most/));
  assert.ok(says(h("Order {{1}}"), /Give an example for the header's blank/));
  assert.ok(says(h("{{1}}", "A12"), /can't be only a blank/));
  assert.deepEqual(h("Order {{1}}", "A12"), []);
});
test("header: media needs a public https sample of the right type", () => {
  const h = (format: "IMAGE" | "VIDEO" | "DOCUMENT", mediaUrl?: string) => validateTemplate(draft({ header: { format, mediaUrl } })).filter((i) => i.field === "header");
  assert.ok(says(h("IMAGE"), /Paste a public https link to a sample JPG or PNG/, "error"));
  assert.ok(says(h("IMAGE", "http://example.com/a.jpg"), /must be a public https:\/\/ link/, "error"));
  assert.ok(says(h("IMAGE", "https://example.com/a.gif"), /JPG or PNG/, "warn"));
  assert.deepEqual(h("IMAGE", "https://example.com/a.jpg?v=2"), []);
  assert.ok(says(h("VIDEO", "https://example.com/a.mov"), /MP4/, "warn"));
  assert.ok(says(h("DOCUMENT", "https://example.com/a.docx"), /PDF/, "warn"));
  assert.deepEqual(h("DOCUMENT", "https://example.com/a.pdf"), []);
});
test("header: a voice note waits for its video, and the card writes Latin and Arabic only", () => {
  const audio = { url: `/api/wa/file/${"a".repeat(32)}.m4a`, name: "hello.m4a", size: 1000 };
  const voice: VoiceHeader = { ...emptyVoice(), audio };
  const h = (v: VoiceHeader, mediaUrl = "") => validateTemplate(draft({ header: { format: "VIDEO", mediaUrl, voice: v } })).filter((i) => i.field === "header");
  assert.ok(says(h(emptyVoice()), /Upload or record the voice note/, "error"));
  assert.ok(says(h(voice), /isn't ready yet/, "error"));
  assert.ok(says(h({ ...voice, picture: { kind: "image", url: "", name: "" } }), /or use the brand card/, "error"));
  assert.ok(says(h({ ...voice, picture: { kind: "card", line: "こんにちは" } }), /Latin and Arabic letters only/, "error"));
  const video = { url: `/api/wa/file/${"b".repeat(32)}.mp4`, poster: "", size: 5000, seconds: 30, width: 720, height: 720, of: voiceSig(voice) };
  assert.deepEqual(h({ ...voice, video }, `https://app.example.com${video.url}`), []);
  assert.ok(says(h({ ...voice, video: { ...video, of: "something else" } }, `https://app.example.com${video.url}`), /isn't ready yet/, "error"), "the voice changed after the video was made");
  assert.ok(says(h({ ...voice, video: { ...video, seconds: 90 } }, `https://app.example.com${video.url}`), /Few people listen past a minute/, "warn"));
  assert.ok(says(h({ ...voice, video: { ...video, seconds: 122 } }, `https://app.example.com${video.url}`), /2 minutes at most/, "error"));
  assert.equal(cardLine("  Hello   🎉 there "), "Hello there");
  assert.equal(cardLineProblem("Hello مرحبا 2026!"), null);
});
test("footer: 60 at most, one line, no blank", () => {
  const f = (footer: string) => validateTemplate(draft({ footer })).filter((i) => i.field === "footer");
  assert.deepEqual(f("Thank you"), []);
  assert.ok(says(f("a".repeat(61)), /60 at most/, "error"));
  assert.ok(says(f("Thank\nyou"), /one line/, "error"));
  assert.ok(says(f("Thanks {{1}}"), /takes no blank/, "error"));
  assert.ok(says(f("Thanks 🙏"), /emoji in the footer/, "warn"));
});
test("buttons: 10 at most, 2 links, 1 call, 1 offer code, quick replies together, each its own text", () => {
  const b = (buttons: TplButton[], over: Partial<TplDraft> = {}) => errors(draft({ buttons, ...over })).filter((i) => i.field === "buttons");
  const q = (label: string): TplButton => ({ type: "QUICK_REPLY", label }), url = (label: string, u = "https://example.com/a"): TplButton => ({ type: "URL", label, url: u });
  assert.equal(LIMITS.buttons, 10);
  assert.deepEqual(b(Array.from({ length: 10 }, (_, i) => q(`Choice ${i + 1}`))), []);
  assert.ok(says(b(Array.from({ length: 11 }, (_, i) => q(`Choice ${i + 1}`))), /10 buttons at most/));
  assert.ok(says(b([url("One"), url("Two"), url("Three")]), /Two link buttons at most/));
  assert.ok(says(b([{ type: "PHONE_NUMBER", label: "Call", phone: "+15550100000" }, { type: "PHONE_NUMBER", label: "Call 2", phone: "+15550100001" }]), /One call button at most/));
  assert.ok(says(b([{ type: "COPY_CODE", label: "", example: "SAVE10" }, { type: "COPY_CODE", label: "", example: "SAVE20" }], { category: "MARKETING" }), /One offer-code button at most/));
  assert.ok(says(b([{ type: "COPY_CODE", label: "", example: "SAVE10" }]), /Marketing templates only/));
  assert.deepEqual(b([{ type: "COPY_CODE", label: "", example: "SAVE10" }, STOP], { category: "MARKETING" }), []);
  assert.ok(says(b([{ type: "COPY_CODE", label: "" }], { category: "MARKETING" }), /Give an example offer code/));
  assert.ok(says(b([{ type: "COPY_CODE", label: "", example: "SAVE 10" }], { category: "MARKETING" }), /15 characters at most, with no space/));
  assert.ok(says(b([q("Yes"), url("Open"), q("No")]), /Keep the quick-reply buttons together/));
  assert.deepEqual(b([q("Yes"), q("No"), url("Open")]), []);
  assert.ok(says(b([q("Yes"), q("yes")]), /Two buttons say "yes"/));
  assert.ok(says(b([q("")]), /Write the button's text/));
  assert.ok(says(b([q("a".repeat(26))]), /25 at most on a button/));
  assert.deepEqual(b([q("a".repeat(25))]), []);
  assert.ok(says(b([q("Hi {{1}}")]), /one line, with no blank/));
  assert.ok(says(validateTemplate(draft({ buttons: [q("Yes 👍")] })), /emoji on buttons/, "warn"));
});
test("buttons: links and phone numbers", () => {
  const b = (button: TplButton) => errors(draft({ buttons: [button] })).filter((i) => i.field === "buttons");
  assert.ok(says(b({ type: "URL", label: "Open", url: "example.com" }), /full link starting with https:\/\//));
  assert.ok(says(b({ type: "URL", label: "Open", url: `https://example.com/${"a".repeat(2000)}` }), /link is too long/));
  assert.ok(says(b({ type: "URL", label: "Open", url: "https://example.com/{{1}}/x" }), /one blank at most, \{\{1\}\}, at its very end/));
  assert.ok(says(b({ type: "URL", label: "Open", url: "https://example.com/o/{{1}}" }), /Give a full example link/));
  assert.ok(says(b({ type: "URL", label: "Open", url: "https://example.com/o/{{1}}", urlExample: "https://other.example.com/o/12" }), /must start with https:\/\/example\.com\/o\//));
  assert.deepEqual(b({ type: "URL", label: "Open", url: "https://example.com/o/{{1}}", urlExample: "https://example.com/o/12" }), []);
  assert.ok(says(b({ type: "PHONE_NUMBER", label: "Call", phone: "0555 0100" }), /with \+ and the country code/));
  assert.deepEqual(b({ type: "PHONE_NUMBER", label: "Call", phone: "+1 (555) 010-0000" }), []);
});
test("duplicates against the templates already on the number", () => {
  const existing = [{ name: "order_ready", language: "en", category: "UTILITY", message: "Hello {{1}}, we got your payment. Thank you for it.", footer: null }];
  assert.ok(says(errors(draft(), existing), /A template named order_ready already exists in English/));
  assert.deepEqual(errors(draft({ language: "fr", body: "Bonjour {{1}}, votre commande est prête aujourd'hui." }), existing), [], "the same name in another language is a translation");
  assert.ok(says(validateTemplate(draft({ language: "fr", category: "MARKETING", body: "Bonjour {{1}}, votre commande est prête aujourd'hui.", buttons: [STOP] }), existing), /Keep one category for every language/, "warn"));
  // The same words under another name (blank numbers and spacing don't matter).
  assert.ok(says(errors(draft({ name: "payment_ok", body: "hello {{1}},  we got your payment. thank you for it." }), existing), /same text as order_ready/));
  assert.deepEqual(errors(draft({ name: "payment_ok", body: "Hello {{1}}, we got your payment. Thank you for it.", footer: "Acme" }), existing), [], "another footer makes it another template");
  assert.deepEqual(errors(draft({ name: "payment_ok", language: "en_GB", body: "Hello {{1}}, we got your payment. Thank you for it." }), existing), []);
});
test("authentication: only the code's expiry and button text are judged", () => {
  const a = (auth: TplDraft["auth"], over: Partial<TplDraft> = {}) => validateTemplate(draft({ category: "AUTHENTICATION", name: "login_code", body: "", examples: [], auth, ...over }));
  assert.deepEqual(a({ expiry: 10, security: true, buttonText: "Copy code" }), []);
  assert.ok(says(a({ expiry: 0, security: true, buttonText: "" }), /1 to 90 minutes/, "error"));
  assert.ok(says(a({ expiry: 91, security: true, buttonText: "" }), /1 to 90 minutes/, "error"));
  assert.ok(says(a({ expiry: 10, security: true, buttonText: "a".repeat(26) }), /25 characters at most/, "error"));
  assert.ok(says(a({ expiry: 10, security: true, buttonText: "" }, { body: "Your code" }), /WhatsApp writes authentication messages itself/, "warn"));
});
test("what the provider receives: quick replies first, the stop button with id \"stop\", examples trimmed", () => {
  assert.equal(toProviderTemplate, toWhatssyTemplate);
  const d = draft({ category: "MARKETING", name: "news_march", header: { format: "TEXT", text: " News for {{1}} ", example: " Sara " }, body: " Hi {{1}}, here is what is new this week. ", examples: [" Sara ", "extra"], footer: " Acme ",
    buttons: [{ type: "URL", label: " Open ", url: "https://example.com/n/{{1}}", urlExample: "https://example.com/n/5" }, { type: "QUICK_REPLY", label: "Stop messages" }, { type: "QUICK_REPLY", label: "More", id: "more" }, { type: "PHONE_NUMBER", label: "Call", phone: "+1 (555) 010-0000" }] });
  assert.deepEqual(toProviderTemplate(d), {
    name: "news_march", language: "en", category: "MARKETING", header: { format: "TEXT", text: "News for {{1}}", example: "Sara" }, message: "Hi {{1}}, here is what is new this week.", examples: ["Sara"], footer: "Acme",
    buttons: [{ type: "QUICK_REPLY", id: "stop", label: "Stop messages" }, { type: "QUICK_REPLY", id: "more", label: "More" },
      { type: "URL", label: "Open", url: "https://example.com/n/{{1}}", url_example: "https://example.com/n/5" }, { type: "PHONE_NUMBER", label: "Call", phone: "+15550100000" }],
  });
  assert.deepEqual(toProviderTemplate(draft({ category: "AUTHENTICATION", name: "login_code", auth: { expiry: 5, security: false, buttonText: " Copy " } })),
    { name: "login_code", language: "en", category: "AUTHENTICATION", auth: { otp_type: "COPY_CODE", add_security_recommendation: false, code_expiration_minutes: 5, button_text: "Copy" } });
  assert.deepEqual(toProviderTemplate(draft({ header: { format: "DOCUMENT", mediaUrl: "https://example.com/a.pdf", filename: "Guide.pdf" } })).header, { format: "DOCUMENT", media_url: "https://example.com/a.pdf", filename: "Guide.pdf" });
});
test("cleanDraft bounds whatever the browser sent, and keeps only the host's own stored files in a voice header", () => {
  assert.deepEqual(cleanDraft(null), emptyDraft());
  const d = cleanDraft({ name: " order_ready ", language: "", category: "NOPE", body: "x".repeat(5000), examples: Array.from({ length: 40 }, () => "e"), footer: 5, buttons: [{ type: "QUICK_REPLY", label: "Yes" }, { type: "EVIL", label: "No" }, "junk"], header: { format: "GIF" } });
  assert.equal(d.name, "order_ready"); assert.equal(d.language, "en"); assert.equal(d.category, "UTILITY"); assert.equal(d.body.length, 4000); assert.equal(d.examples.length, 30);
  assert.equal(d.footer, "5"); assert.deepEqual(d.header, { format: "NONE" }); assert.equal(d.buttons.length, 1);
  const hex = "0123456789abcdef0123456789abcdef";
  const v = cleanDraft({ header: { format: "VIDEO", mediaUrl: "https://app.example.com/x.mp4", voice: { audio: { url: `/api/wa/file/${hex}.m4a`, name: "a.m4a", size: 10 }, picture: { kind: "image", url: "https://evil.example.com/x.png", name: "x" }, video: { url: `/files/wa/${hex}.mp4`, poster: `/files/wa/${hex}.exe`, size: "12", seconds: 9, width: 720, height: 720, of: "sig" } } } }).header.voice!;
  assert.equal(v.audio?.url, `/api/wa/file/${hex}.m4a`);
  assert.deepEqual(v.picture, { kind: "image", url: "", name: "x" }, "a link to another site is dropped");
  assert.equal(v.video?.url, `/files/wa/${hex}.mp4`);
  assert.equal(v.video?.poster, "");
  assert.equal(v.video?.size, 12);
  assert.equal(cleanDraft({ header: { format: "VIDEO", voice: { audio: { url: `/api/wa/file/${hex}.exe` } } } }).header.voice?.audio, null);
  assert.equal(cleanDraft({ header: { format: "VIDEO", voice: { audio: { url: `https://x.example.com/${hex}.m4a` } } } }).header.voice?.audio, null);
});
