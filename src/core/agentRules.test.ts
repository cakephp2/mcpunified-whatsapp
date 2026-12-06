// Run: node --test --experimental-strip-types "src/core/**/*.test.ts"
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MEDIA_URL, MESSAGE_MAX, MOVES, WINDOW_MARGIN_MS, WINDOW_MS, aiLeaves, chatCountry, cleanAiFilters, cleanRule, clock, containsWord, countryClash, fold, partMessages, partText, partsFor, replyText,
  routeFor, ruleCandidates, ruleHolds, scriptLang, sharedCode, whenText, windowOpen, youtubeId, type Agent, type Rule, type RuleCtx, type RuleWhen,
} from "./agentRules.ts";

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const NOW = Date.parse("2026-03-04T12:00:00Z"); // a Wednesday
const HEX = "0123456789abcdef0123456789abcdef";
const agent = (over: Partial<Agent> = {}): Agent => ({ id: 1, name: "Default", emoji: null, isDefault: false, countries: [], instructions: null, filters: {}, teamPauseMin: 30, maxPerHour: 4, enabled: true, updatedBy: null, updatedAt: "2026-03-01T00:00:00.000Z", ...over });
const DEFAULT = agent({ id: 1, name: "Default", isDefault: true }), GULF = agent({ id: 2, name: "Gulf", countries: ["SA", "AE", "KW"] }), MAGHREB = agent({ id: 3, name: "Maghreb", countries: ["MA", "DZ"], enabled: false });
const AGENTS = [DEFAULT, GULF, MAGHREB];

// ── Routing ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test("chatCountry: from the number; inside a shared calling code the known country decides", () => {
  assert.equal(chatCountry("201000000001"), "EG");
  assert.equal(chatCountry("+966 51 234 5678"), "SA");
  assert.equal(chatCountry("966512345678", "MA"), "SA", "a number with its own calling code is not moved by the store's country");
  assert.equal(chatCountry("33612345678", "MA"), "FR");
  // +1 is shared by the US, Canada and others: the number's own area code, unless the host knows better inside the group.
  assert.equal(chatCountry("12125550123"), "US");
  assert.equal(chatCountry("14165550123"), "CA");
  assert.equal(chatCountry("12125550123", "CA"), "CA");
  assert.equal(chatCountry("14165550123", "US"), "US");
  assert.equal(chatCountry("12125550123", "FR"), "US", "a country outside the group can't claim the number");
  assert.equal(chatCountry("79161234567", "KZ"), "KZ");
  assert.equal(chatCountry("12125550123", "ca"), "US", "only a real ISO code counts");
  assert.equal(chatCountry("", "MA"), "MA", "an unreadable number falls back to the known country");
  assert.equal(chatCountry("", null), null);
  assert.equal(sharedCode("12125550123"), true);
  assert.equal(sharedCode("201000000001"), false);
  assert.equal(sharedCode("966512345678"), false);
});
test("routeFor: the agent that has the country, else the Default agent; an agent that is off answers nothing", () => {
  assert.deepEqual(routeFor(AGENTS, "SA"), { owner: GULF, agent: GULF, country: "SA" });
  assert.deepEqual(routeFor(AGENTS, "EG"), { owner: DEFAULT, agent: DEFAULT, country: "EG" });
  assert.deepEqual(routeFor(AGENTS, null), { owner: DEFAULT, agent: DEFAULT, country: null });
  // Switched off: its countries go to the team, NOT to the Default agent.
  assert.deepEqual(routeFor(AGENTS, "MA"), { owner: MAGHREB, agent: null, country: "MA" });
  assert.deepEqual(routeFor([{ ...DEFAULT, enabled: false }, GULF], "EG"), { owner: { ...DEFAULT, enabled: false }, agent: null, country: "EG" });
  assert.equal(routeFor([GULF], "EG"), null, "no Default agent, nobody's country");
  assert.equal(routeFor([], "SA"), null);
  // The Default agent's own list is never used for routing.
  assert.equal(routeFor([agent({ id: 9, isDefault: true, countries: ["SA"] }), GULF], "SA")?.owner.id, 2);
});
test("countryClash: each country belongs to one agent", () => {
  assert.deepEqual(countryClash(AGENTS, null, ["EG", "AE"]), { agent: GULF, country: "AE" });
  assert.deepEqual(countryClash(AGENTS, 2, ["SA", "AE"]), null, "an agent doesn't clash with itself");
  assert.deepEqual(countryClash(AGENTS, 2, ["SA", "DZ"]), { agent: MAGHREB, country: "DZ" }, "an agent that is off still owns its countries");
  assert.equal(countryClash(AGENTS, null, ["EG", "FR"]), null);
  assert.equal(countryClash(AGENTS, null, []), null);
  assert.equal(countryClash([agent({ id: 9, isDefault: true, countries: ["FR"] })], null, ["FR"]), null, "the Default agent has every country left");
});

// ── Filters ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test("cleanAiFilters: office hours fall back to the given time zone", () => {
  assert.deepEqual(cleanAiFilters(null), {});
  assert.deepEqual(cleanAiFilters({ who: "merchants", languages: ["ar", "AR", "english", "fr"], handover: ["refunds", "x", "refunds"], hours: { mode: "always" } }), { who: "merchants", languages: ["ar", "fr"], handover: ["refunds"] });
  const hours = { mode: "office", from: 540, to: 1080, days: [5, 1, 1, 8] };
  assert.deepEqual(cleanAiFilters({ hours }).hours, { mode: "office", from: 540, to: 1080, days: [1, 5], tz: "UTC" });
  assert.equal(cleanAiFilters({ hours }, "Europe/Paris").hours?.tz, "Europe/Paris");
  assert.equal(cleanAiFilters({ hours: { ...hours, tz: "Asia/Dubai" } }, "Europe/Paris").hours?.tz, "Asia/Dubai");
  assert.equal(cleanAiFilters({ hours: { ...hours, tz: "Not/AZone" } }, "Europe/Paris").hours?.tz, "Europe/Paris");
  assert.equal(cleanAiFilters({ hours: { ...hours, to: 500 } }).hours, undefined, "hours that end before they start are dropped");
  assert.equal(cleanAiFilters({ hours: { ...hours, days: [] } }).hours, undefined);
});
test("aiLeaves: who and when the agent answers", () => {
  assert.equal(aiLeaves({}, { merchant: false }), null);
  assert.equal(aiLeaves({ who: "merchants" }, { merchant: false }), "not_merchant");
  assert.equal(aiLeaves({ who: "merchants" }, { merchant: true }), null);
  const office = { mode: "office" as const, from: 540, to: 1080, days: [1, 2, 3, 4, 5], tz: "UTC" };
  assert.equal(aiLeaves({ hours: office }, { merchant: true, at: NOW }), null, "Wednesday noon");
  assert.equal(aiLeaves({ hours: office }, { merchant: true, at: NOW + 8 * HOUR }), "hours", "Wednesday 20:00");
  assert.equal(aiLeaves({ hours: office }, { merchant: true, at: NOW + 3 * DAY }), "hours", "Saturday");
  assert.equal(aiLeaves({ hours: { ...office, mode: "outside" } }, { merchant: true, at: NOW }), "hours", "outside office hours only");
  assert.equal(aiLeaves({ hours: { ...office, mode: "outside" } }, { merchant: true, at: NOW + 8 * HOUR }), null);
  assert.equal(aiLeaves({ hours: { ...office, tz: "Asia/Tokyo" } }, { merchant: true, at: NOW }), "hours", "21:00 in Tokyo");
});

// ── The 24-hour window ──────────────────────────────────────────────────────────────────────────────────────────────────────
test("windowOpen: 24 hours after their message, less a 2-minute margin", () => {
  assert.equal(WINDOW_MS, 86_400_000);
  assert.equal(WINDOW_MARGIN_MS, 120_000);
  assert.equal(windowOpen(NOW, NOW), true);
  assert.equal(windowOpen(NOW - 12 * HOUR, NOW), true);
  assert.equal(windowOpen(NOW - (23 * HOUR + 57 * MIN), NOW), true);
  assert.equal(windowOpen(NOW - (24 * HOUR - 2 * MIN - 1), NOW), true, "one millisecond before the margin");
  assert.equal(windowOpen(NOW - (24 * HOUR - 2 * MIN), NOW), false, "23 h 58 exactly: closed");
  assert.equal(windowOpen(NOW - (23 * HOUR + 59 * MIN), NOW), false);
  assert.equal(windowOpen(NOW - 24 * HOUR, NOW), false);
  assert.equal(windowOpen(NOW - 3 * DAY, NOW), false);
});

// ── Rules ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const TEXT = { kind: "text", text: "Here is how." };
const raw = (over: Record<string, unknown> = {}) => ({ name: "Pixel help", when: { kind: "contains", words: ["pixel"] }, reply: { mode: "fixed", parts: [TEXT] }, ...over });
test("cleanRule: what is stored", () => {
  assert.deepEqual(cleanRule(raw()), { agentId: null, name: "Pixel help", when: { kind: "contains", words: ["pixel"] }, reply: { mode: "fixed", parts: [{ kind: "text", text: "Here is how." }] }, once: true, handover: false, move: null });
  assert.deepEqual(cleanRule(raw({ agentId: "2", once: false, handover: true, reply: { mode: "ai", parts: [TEXT] } })), { agentId: 2, name: "Pixel help", when: { kind: "contains", words: ["pixel"] }, reply: { mode: "ai", parts: [{ kind: "text", text: "Here is how." }] }, once: false, handover: true, move: null });
  assert.deepEqual(cleanRule(raw({ when: { kind: "asks", topic: " refunds ", examples: ["money back", "", "money back"] } })).when, { kind: "asks", topic: "refunds", examples: ["money back"] });
  assert.deepEqual(cleanRule(raw({ when: { kind: "contains", words: ["pixel", "p", " Pixel ID ", "pixel"] } })).when, { kind: "contains", words: ["pixel", "Pixel ID"] });
  assert.deepEqual(cleanRule(raw({ when: { kind: "first_message" } })).when, { kind: "first_message" });
  assert.deepEqual(cleanRule(raw({ when: { kind: "signed_up", days: 500 } })).when, { kind: "signed_up", days: 90 });
  assert.deepEqual(cleanRule(raw({ when: { kind: "store_created" } })).when, { kind: "store_created", days: 7 });
});
test("cleanRule: refusals the admin can act on", () => {
  const fails = (over: Record<string, unknown>, re: RegExp) => assert.throws(() => cleanRule(raw(over)), re);
  fails({ name: " " }, /Give the rule a name/);
  fails({ name: "x".repeat(81) }, /too long/);
  fails({ when: {} }, /Pick when the rule applies/);
  fails({ when: { kind: "asks", topic: "ab" } }, /Say what the person asks about/);
  fails({ when: { kind: "contains", words: ["a"] } }, /at least one word or phrase/);
  fails({ reply: { mode: "fixed", parts: [] } }, /Add at least one message/);
  fails({ reply: { parts: Array.from({ length: 7 }, () => TEXT) } }, /6 messages at most/);
  fails({ reply: { parts: [{ kind: "text", text: "" }] } }, /message 1: write the text/);
  fails({ reply: { parts: [{ kind: "text", text: "x".repeat(MESSAGE_MAX + 1) }] } }, /1,024 characters at most/);
  fails({ reply: { parts: [TEXT, { kind: "link", url: "example.com", text: "" }] } }, /message 2: paste a full link/);
  fails({ reply: { parts: [{ kind: "link", url: "ftp://example.com/x", text: "" }] } }, /paste a full link/);
  fails({ reply: { parts: [{ kind: "sticker" }] } }, /pick what to send/);
  fails({ reply: { parts: [{ kind: "media", url: "https://evil.example.com/x.mp4" }] } }, /upload the file first/);
  fails({ reply: { parts: [{ kind: "media", url: `/api/wa/file/${HEX}.exe` }] } }, /upload the file first/);
  fails({ agentId: "abc" }, /That agent doesn't exist/);
  fails({ agentId: -1 }, /That agent doesn't exist/);
  fails({ reply: { parts: [TEXT], variants: { ar: [{ kind: "text", text: "" }] } } }, /Reply in “ar”, message 1/);
});
test("cleanRule: links, media under any media path, language variants", () => {
  const r = cleanRule(raw({ reply: { parts: [
    { kind: "link", url: "https://youtu.be/dQw4w9WgXcQ", text: "Watch this", title: "Setup" },
    { kind: "media", url: `/api/wa/file/${HEX}.ogg`, name: "", size: "1200.4", seconds: 42, caption: " Listen " },
    { kind: "media", url: `/files/${HEX}.pdf`, name: "Guide.pdf", size: -1, seconds: 99999, media: "image", mime: "text/html" },
  ], variants: { ar: [{ kind: "text", text: "مرحبا" }], english: [TEXT], fr: [] } } }));
  assert.deepEqual(r.reply.parts, [
    { kind: "link", url: "https://youtu.be/dQw4w9WgXcQ", text: "Watch this", title: "Setup" },
    { kind: "media", media: "voice", url: `/api/wa/file/${HEX}.ogg`, name: "file.ogg", mime: "audio/ogg", size: 1200, seconds: 42, caption: "Listen" },
    { kind: "media", media: "file", url: `/files/${HEX}.pdf`, name: "Guide.pdf", mime: "application/pdf", size: 0, caption: "" },
  ], "the kind and type come from the extension, never from the browser");
  assert.deepEqual(r.reply.variants, { ar: [{ kind: "text", text: "مرحبا" }] });
});
test("MEDIA_URL: any path prefix, 32 hex characters, a known extension", () => {
  for (const u of [`/api/wa/file/${HEX}.mp4`, `/cdn/wa/${HEX}.jpg`, `/${HEX}.pdf`, `/a/b-c/d_e/${HEX}.webm`]) assert.equal(MEDIA_URL.test(u), true, u);
  for (const u of [`https://example.com/api/wa/file/${HEX}.mp4`, `//example.com/${HEX}.mp4`.replace("//", "//x."), `/api/wa/file/${HEX}.gif`, `/api/wa/file/${HEX.slice(1)}.mp4`, `/api/wa/file/${HEX.toUpperCase()}.mp4`, `/api/wa/file/../${HEX}.mp4`, `/api/wa/file/${HEX}.mp4?x=1`, `api/wa/file/${HEX}.mp4`, `/a b/${HEX}.mp4`])
    assert.equal(MEDIA_URL.test(u), false, u);
});
test("cleanRule: the move is the host's; none is built in", () => {
  assert.deepEqual(MOVES, []);
  assert.equal(cleanRule(raw({ move: "pricing" })).move, null, "no list given: no move");
  const moves = [{ key: "pricing", title: "Show the prices" }, { key: "demo", title: "Book a demo" }];
  assert.equal(cleanRule(raw({ move: "pricing" }), moves).move, "pricing");
  assert.equal(cleanRule(raw({ move: "other" }), moves).move, null);
  assert.equal(cleanRule(raw({ move: 5 }), moves).move, null);
  assert.equal(cleanRule(raw(), moves).move, null);
});
test("containsWord: whole Latin words, Arabic also behind a prefix, accents and case folded", () => {
  assert.equal(containsWord("Do you have Pixel setup?", ["pix", "pixel"]), "pixel", "\"pix\" is not in \"pixel\"");
  assert.equal(containsWord("the pixels are fine", ["pixel"]), null);
  assert.equal(containsWord("PRIX ÉLEVÉ", ["eleve"]), "eleve");
  assert.equal(containsWord("how do I connect my   pixel id", ["Pixel ID"]), "Pixel ID");
  assert.equal(containsWord("وبالبكسل كيف", ["البكسل"]), "البكسل");
  assert.equal(containsWord("أريد إضافة", ["اضافه"]), "اضافه", "hamza and ta marbuta variants are the same word");
  assert.equal(containsWord("price?", ["c++", "(price)"]), null, "special characters in a word are literal");
  assert.equal(containsWord("anything", []), null);
  assert.equal(fold("  Élève  أحمد مُحَمَّد "), "eleve احمد محمد");
});
const rule = (id: number, when: RuleWhen, over: Partial<Rule> = {}): Rule => ({ id, agentId: null, name: `r${id}`, when, reply: { mode: "fixed", parts: [{ kind: "text", text: `reply ${id}` }] }, once: false, handover: false, move: null, position: id, enabled: true, uses: 0, lastUsedAt: null, updatedAt: "2026-03-01T00:00:00.000Z", ...over });
const ctx = (over: Partial<RuleCtx> = {}): RuleCtx => ({ text: "hello, how do I add the pixel?", at: NOW, firstEver: false, joinedAt: null, storeAt: null, used: new Set(), ...over });
test("ruleHolds: words and events hold by themselves; a topic needs the AI", () => {
  assert.equal(ruleHolds(rule(1, { kind: "contains", words: ["pixel"] }), ctx()), true);
  assert.equal(ruleHolds(rule(1, { kind: "contains", words: ["refund"] }), ctx()), false);
  assert.equal(ruleHolds(rule(1, { kind: "first_message" }), ctx()), false);
  assert.equal(ruleHolds(rule(1, { kind: "first_message" }), ctx({ firstEver: true })), true);
  assert.equal(ruleHolds(rule(1, { kind: "signed_up", days: 7 }), ctx({ joinedAt: NOW - 6 * DAY })), true);
  assert.equal(ruleHolds(rule(1, { kind: "signed_up", days: 7 }), ctx({ joinedAt: NOW - 7 * DAY })), false, "7 days exactly is no longer within 7 days");
  assert.equal(ruleHolds(rule(1, { kind: "signed_up", days: 7 }), ctx()), false, "not a contact");
  assert.equal(ruleHolds(rule(1, { kind: "store_created", days: 3 }), ctx({ storeAt: NOW - DAY })), true);
  assert.equal(ruleHolds(rule(1, { kind: "store_created", days: 3 }), ctx({ joinedAt: NOW - DAY })), false);
  assert.equal(ruleHolds(rule(1, { kind: "asks", topic: "the pixel", examples: [] }), ctx()), false);
});
test("ruleCandidates: the first rule from the top that holds, and the topic rules above it", () => {
  const asks1 = rule(1, { kind: "asks", topic: "refunds", examples: [] }), words = rule(2, { kind: "contains", words: ["pixel"] }), asks3 = rule(3, { kind: "asks", topic: "delivery", examples: [] }), first = rule(4, { kind: "first_message" });
  assert.deepEqual(ruleCandidates([asks1, words, asks3, first], ctx({ firstEver: true })), { instant: words, asks: [asks1] }, "the topic rule under the match is never asked");
  assert.deepEqual(ruleCandidates([first, words], ctx({ firstEver: true })), { instant: first, asks: [] });
  assert.deepEqual(ruleCandidates([asks1, words, asks3, first], ctx({ text: "hello" })), { instant: null, asks: [asks1, asks3] });
  assert.deepEqual(ruleCandidates([words], ctx()), { instant: words, asks: [] }, "nothing above it: no AI needed at all");
  // Off, or already used in this chat when it is once per chat.
  assert.deepEqual(ruleCandidates([{ ...words, enabled: false }, first], ctx({ firstEver: true })), { instant: first, asks: [] });
  assert.deepEqual(ruleCandidates([{ ...words, once: true }, { ...asks3, once: true }], ctx({ used: new Set([2, 3]) })), { instant: null, asks: [] });
  assert.deepEqual(ruleCandidates([{ ...words, once: false }], ctx({ used: new Set([2]) })).instant?.id, 2);
  assert.deepEqual(ruleCandidates([], ctx()), { instant: null, asks: [] });
});

// ── What leaves, and how a rule reads ───────────────────────────────────────────────────────────────────────────────────────
test("partsFor, scriptLang, partMessages", () => {
  const reply = { mode: "fixed" as const, parts: [{ kind: "text" as const, text: "Hello" }], variants: { ar: [{ kind: "text" as const, text: "مرحبا" }], fr: [] } };
  assert.equal(partsFor(reply, "ar")[0], reply.variants.ar[0]);
  assert.equal(partsFor(reply, "fr"), reply.parts, "an empty variant is no variant");
  assert.equal(partsFor(reply, null), reply.parts);
  assert.equal(scriptLang("كيف الحال"), "ar");
  assert.equal(scriptLang("hello"), null);
  assert.deepEqual(partMessages([
    { kind: "text", text: "Hello" }, { kind: "link", url: "https://example.com/a", text: "Read this" }, { kind: "link", url: "https://example.com/b", text: "" },
    { kind: "media", media: "voice", url: `/api/wa/file/${HEX}.ogg`, name: "a.ogg", mime: "audio/ogg", size: 1, caption: "Listen" },
    { kind: "media", media: "image", url: `/api/wa/file/${HEX}.jpg`, name: "a.jpg", mime: "image/jpeg", size: 1, caption: "" },
  ], "https://app.example.com/"), ["Hello", "Read this\nhttps://example.com/a", "https://example.com/b", `Listen\nhttps://app.example.com/api/wa/file/${HEX}.ogg`, `https://app.example.com/api/wa/file/${HEX}.jpg`]);
  assert.equal(partMessages([{ kind: "text", text: "x".repeat(2000) }], "https://app.example.com")[0]!.length, MESSAGE_MAX);
});
test("a rule as a sentence, with the host's word for its contacts", () => {
  assert.equal(whenText({ kind: "asks", topic: "refunds", examples: [] }), "contact asks about “refunds”");
  assert.equal(whenText({ kind: "asks", topic: "refunds", examples: [] }, "customer"), "customer asks about “refunds”");
  assert.equal(whenText({ kind: "contains", words: ["pixel", "meta", "tiktok", "ads", "tag"] }), "message contains “pixel”, “meta”, “tiktok” +2");
  assert.equal(whenText({ kind: "first_message" }), "a new number writes for the first time");
  assert.equal(whenText({ kind: "signed_up", days: 1 }), "they write within 1 day of signing up");
  assert.equal(whenText({ kind: "store_created", days: 7 }), "they write within 7 days of creating a store");
  assert.equal(partText({ kind: "link", url: "https://youtu.be/dQw4w9WgXcQ", text: "" }), "YouTube link “youtu.be/dQw4w9WgXcQ”");
  assert.equal(partText({ kind: "media", media: "voice", url: `/api/wa/file/${HEX}.ogg`, name: "a.ogg", mime: "audio/ogg", size: 1, seconds: 75, caption: "" }), "voice note (1:15)");
  assert.equal(replyText({ mode: "ai", parts: [{ kind: "text", text: "Hello" }, { kind: "media", media: "file", url: `/api/wa/file/${HEX}.pdf`, name: "a.pdf", mime: "application/pdf", size: 1, caption: "" }] }), "AI answer + text “Hello”, then PDF");
  assert.equal(clock(125), "2:05");
  assert.equal(youtubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5"), "dQw4w9WgXcQ");
  assert.equal(youtubeId("https://example.com/watch?v=dQw4w9WgXcQ"), null);
});
