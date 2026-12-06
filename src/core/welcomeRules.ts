// The welcome: the first WhatsApp message a new contact gets, and the order of the sends that deliver it. Pure: no database,
// no network, no import, so the unit check runs it as it is (`node --test --experimental-strip-types src/core/welcomeRules.test.ts`).
//
// Until an admin chooses a template, the welcome is the built-in one:
//   1. the built-in template of the contact's language (by name, e.g. account_active_en) when WhatsApp approves it and the
//      contact has an email: {{1}} first name, {{2}} email;
//   2. an older template of that language, when the host configured one ({{1}} first name);
//   3. the provider's own welcome flow, when the provider has flows.
// Each is tried only when the one before was refused. A chosen template goes in front of them, with the same two values, and
// with its header file when it has one; refused, or no longer approved, the steps above still run.
// The checks before any of this (the provider is connected, stop = silence, one welcome per number, the daily and per-network
// limits) are made by the sender (server/chats.ts) and are the same for every template.
//
// A step says WHAT is sent, never how: the sender turns { kind: "template" } into the provider's template send and
// { kind: "flow" } into its flow trigger.

export type WelcomeLang = "en" | "ar";
/** The two welcomes: Arabic for contacts whose language is Arabic, English for everyone else. `builtin` = the default name of
 *  the built-in template (a host can give other names in its welcome config). */
export const WELCOME_LANGS: readonly { lang: WelcomeLang; label: string; who: string; flag: string; builtin: string }[] = [
  { lang: "en", label: "English", who: "Everyone whose language isn't Arabic", flag: "US", builtin: "account_active_en" },
  { lang: "ar", label: "Arabic", who: "People whose language is Arabic", flag: "SA", builtin: "account_active_ar" },
];
/** What the welcome fills, in order: the two blanks of the built-in templates. */
export const WELCOME_BLANKS = ["the contact's first name", "their email"] as const;
/** The examples a preview shows in those blanks. */
export const WELCOME_EXAMPLES: Record<WelcomeLang, readonly string[]> = { en: ["Sara", "sara@example.com"], ar: ["سارة", "sara@example.com"] };

/** An admin's choice for one language (table wa_welcome_templates). */
export type WelcomePick = { templateId: string; name: string; language: string; /** IMAGE, VIDEO, DOCUMENT, TEXT or null. */ headerFormat: string | null; /** The header's file, a public https link. */ mediaUrl: string | null };

/** What the templates list calls the use of the built-in welcome templates (the `system` field of a listed template). */
export const WELCOME_USE = "the welcome message";
type Tpl = { id: string; name: string; language: string; category: string; status: string; source?: string | null; blocked?: string | null; slots: readonly { kind: string }[];
  /** What the app's own messages use it for (the welcome, a notice, a one-time code), if they do. */ system?: string | null };
const STATUS_WORD: Record<string, string> = { PENDING: "still in review", REJECTED: "rejected", PAUSED: "paused by WhatsApp", DISABLED: "disabled by WhatsApp" };
const blanks = (n: number) => (n === 0 ? "no blank" : n === 1 ? "1 blank" : `${n} blanks`);

/** Why this template can't be the welcome of that language, as a sentence; null when it can. `builtin`: the built-in
 *  template's name when the host gave its own. */
export function welcomeProblem(t: Tpl, lang: WelcomeLang, builtin?: string): string | null {
  const own = WELCOME_LANGS.find((l) => l.lang === lang)!;
  if (t.source === "flow") return "It belongs to a flow of the WhatsApp provider: that flow sends it, not this app.";
  // One of the app's other messages (a notice can have two blanks too): what fills them there isn't a name and an email.
  if (t.system && t.system !== WELCOME_USE) return `It is already used for ${t.system}, where its blanks mean something else.`;
  if (t.category !== "UTILITY") return `It is ${t.category === "AUTHENTICATION" ? "an Authentication" : "a Marketing"} template. The welcome is about the person's own account, so only a Utility template can be the welcome.`;
  if (t.status !== "APPROVED") return `It is ${STATUS_WORD[t.status] ?? t.status.toLowerCase()}. Only a template WhatsApp approved can be the welcome.`;
  if (!t.language.toLowerCase().startsWith(lang)) return `The ${own.label} welcome needs a template written in ${own.label}.`;
  if (t.slots.some((s) => s.kind !== "body")) return "It needs a value the welcome can't fill: a blank in its header, a link ending or an offer code.";
  const n = t.slots.length;
  if (n !== WELCOME_BLANKS.length) return `The welcome fills two blanks, as ${builtin || own.builtin} does: {{1}} with ${WELCOME_BLANKS[0]} and {{2}} with ${WELCOME_BLANKS[1]}. This template has ${blanks(n)}, so its text would go out wrong.`;
  return t.blocked ?? null;
}

/** One send of the welcome. `onFail`: the log line's label when the provider refuses this step. */
export type WelcomeStep =
  | { kind: "template"; to: string; templateId: string; variables: string[]; /** The header's file, when the template has one of ours. */ headerMediaUrl?: string; onFail: string }
  | { kind: "flow"; to: string; /** The name the flow greets. */ name: string; /** A flow other than the provider's default one. */ flow?: string; onFail: string };
export type WelcomeInput = {
  /** The number, digits only. */ to: string; /** The contact's language is Arabic. */ ar: boolean;
  /** The contact's first name (first word) and email; either may be missing. */ first: string | undefined; email: string | undefined;
  /** The provider's approved templates, read right before the send. Empty when the list couldn't be read. */ approved: readonly { id: string; name: string }[];
  /** The admin's choice for this language, or null. */ picked: WelcomePick | null;
  /** The built-in template's name for this language. Default: WELCOME_LANGS. */ builtin?: string;
  /** The id of an older template of this language, tried after the built-in one ({{1}} first name). */ fallbackTemplate?: string | undefined;
  /** The flow to trigger last, when it isn't the provider's default one. */ flow: string | undefined;
  /** false = no flow step at all (the provider has no flows, or the host switched it off). Default true. */ useFlow?: boolean;
};
/** The sends of one welcome, in the order they are tried. */
export function welcomeSteps(i: WelcomeInput): WelcomeStep[] {
  const steps: WelcomeStep[] = [];
  const name = i.builtin || WELCOME_LANGS.find((l) => l.lang === (i.ar ? "ar" : "en"))!.builtin;
  const active = i.approved.find((x) => x.name === name);
  const hello = i.first || (i.ar ? "بك" : "there");
  // The admin's choice: only while WhatsApp still approves it, and only with an email for {{2}}. Choosing the built-in template
  // adds nothing (the step below is that send).
  const p = i.picked;
  if (p && i.email && p.templateId !== active?.id && i.approved.some((x) => x.id === p.templateId))
    steps.push({ kind: "template", to: i.to, templateId: p.templateId, variables: [hello, i.email], ...(p.mediaUrl ? { headerMediaUrl: p.mediaUrl } : {}), onFail: "[wa welcome chosen template → the built-in welcome]" });
  if (active && i.email) steps.push({ kind: "template", to: i.to, templateId: active.id, variables: [hello, i.email], onFail: "[wa welcome built-in → older welcome]" });
  if (i.fallbackTemplate) steps.push({ kind: "template", to: i.to, templateId: i.fallbackTemplate, variables: [hello], onFail: "[wa welcome older → flow]" });
  if (i.useFlow !== false) steps.push({ kind: "flow", to: i.to, name: i.first || "there", ...(i.flow ? { flow: i.flow } : {}), onFail: "[wa welcome]" });
  return steps;
}

export type WelcomeAnswer = { ok: boolean; status: number; text: () => Promise<string> };
/** Tries the steps in order and stops at the first one the provider accepts; a refusal is reported and the next step is tried.
 *  A send that throws (no answer) ends the welcome: whether that message left is unknown, so nothing else is sent after it. */
export async function runWelcome(steps: readonly WelcomeStep[], send: (step: WelcomeStep) => Promise<WelcomeAnswer>, refused: (label: string, status: number, text: string) => void): Promise<void> {
  for (const s of steps) {
    const r = await send(s);
    if (r.ok) return;
    refused(s.onFail, r.status, (await r.text()).slice(0, 200));
  }
}
