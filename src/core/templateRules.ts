// WhatsApp template rules. Pure: the form checks while the admin types and the server checks again before anything goes to the
// provider, so a template that Meta would refuse is never submitted.
// Sources: Meta's "Template components" (limits), "Template review" (rejection reasons), "Template categorization" (Marketing /
// Utility / Authentication, re-categorisation) and "Per-user marketing template limits"; and what a provider accepts (header
// TEXT / IMAGE / VIDEO / DOCUMENT, body, footer, QUICK_REPLY / URL / PHONE_NUMBER / COPY_CODE buttons).
// Errors block the submit; warnings are shown and the admin decides.

export const TPL_LANGS = [
  { code: "en", label: "English", flag: "US" }, { code: "ar", label: "Arabic", flag: "SA" }, { code: "fr", label: "French", flag: "FR" },
  { code: "es", label: "Spanish", flag: "ES" }, { code: "en_US", label: "English (US)", flag: "US" }, { code: "en_GB", label: "English (UK)", flag: "GB" },
  { code: "es_MX", label: "Spanish (Mexico)", flag: "MX" }, { code: "pt_BR", label: "Portuguese (Brazil)", flag: "BR" },
  { code: "pt_PT", label: "Portuguese (Portugal)", flag: "PT" }, { code: "de", label: "German", flag: "DE" }, { code: "it", label: "Italian", flag: "IT" },
  { code: "nl", label: "Dutch", flag: "NL" }, { code: "tr", label: "Turkish", flag: "TR" }, { code: "id", label: "Indonesian", flag: "ID" },
  { code: "hi", label: "Hindi", flag: "IN" }, { code: "ru", label: "Russian", flag: "RU" },
] as const;
export type TplLang = (typeof TPL_LANGS)[number]["code"];
/** The flag a language is shown with. Arabic is shown with the Saudi flag. */
export const langFlag = (code: string) => TPL_LANGS.find((l) => l.code === code)?.flag ?? (code.startsWith("ar") ? "SA" : code.slice(-2).toUpperCase());
export const langLabel = (code: string) => TPL_LANGS.find((l) => l.code === code)?.label ?? code;
export const isRtlLang = (code: string) => /^(ar|he|fa|ur)/.test(code);

export type TplCategory = "MARKETING" | "UTILITY" | "AUTHENTICATION";
export const CATEGORIES: { id: TplCategory; label: string; what: string; price: string }[] = [
  { id: "UTILITY", label: "Utility",
    what: "About something this person did or has: their account, an order, a request, a payment. No offer, no persuasion.",
    price: "Meta's lowest price per delivered message. A Utility text that promotes anything is moved to Marketing by Meta, and repeats block new Utility templates for 7 to 30 days." },
  { id: "MARKETING", label: "Marketing",
    what: "Anything that promotes: news, new features, offers, reminders to come back, greetings. Also any mixed or unclear text.",
    price: "Meta's highest price per delivered message. WhatsApp limits how many marketing messages one person gets from all businesses, and does not deliver them to US numbers." },
  { id: "AUTHENTICATION", label: "Authentication",
    what: "One-time codes only. WhatsApp writes the words itself; you choose the code button and the expiry.",
    price: "Priced per delivered code. No links, media or emoji are allowed." },
];

export type TplButton = { type: "QUICK_REPLY" | "URL" | "PHONE_NUMBER" | "COPY_CODE"; label: string; id?: string; url?: string; urlExample?: string; phone?: string; example?: string };
/** A voice note can't be a template header: WhatsApp takes text, an image, a video, a PDF or a location, never audio. So it plays
 *  as a video, the voice over one still picture, made on the server. The header stays a VIDEO for WhatsApp; `voice` remembers
 *  what the video was made from, so it is made again when the voice or the picture changes. */
export const VOICE = { maxSeconds: 120, warnSeconds: 60, line: 60 } as const;
export type VoicePicture = { kind: "card"; /** A short line under the brand mark. */ line: string } | { kind: "image"; /** `${mediaPath}/<32 hex>.jpg` or .png, uploaded by the admin. */ url: string; name: string };
export type VoiceHeader = {
  /** The uploaded or recorded voice: `${mediaPath}/<32 hex>.m4a` … */ audio: { url: string; name: string; size: number } | null;
  picture: VoicePicture;
  /** The MP4 made from them (its link is the header's mediaUrl) and its still picture; `of` = voiceSig() of what it was made from. */
  video: { url: string; poster: string; size: number; seconds: number; width: number; height: number; of: string } | null;
};
export const emptyVoice = (): VoiceHeader => ({ audio: null, picture: { kind: "card", line: "" }, video: null });
/** The card's line as it is drawn: emoji taken out (the card's font has none), spaces collapsed, VOICE.line characters at most. */
export const cardLine = (s: string) => s.replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, "").replace(/\s+/g, " ").trim().slice(0, VOICE.line);
/** Why the card can't write this line, or null. Its font has Latin and Arabic letters; anything else would show as empty boxes. */
export function cardLineProblem(line: string): string | null {
  const bad = [...new Set(cardLine(line).match(/[^\p{Script=Latin}\p{Script=Arabic}\p{Script=Common}\p{Script=Inherited}]/gu) ?? [])];
  return bad.length ? `The card writes Latin and Arabic letters only. Take ${bad.slice(0, 4).map((c) => `“${c}”`).join(" ")} out of the line, or use your own image.` : null;
}
/** What a voice video is made from, as one text: the video is up to date while this still equals its `of`. */
export const voiceSig = (v: Pick<VoiceHeader, "audio" | "picture">) => `${v.audio?.url ?? ""}|${v.picture.kind}|${v.picture.kind === "card" ? cardLine(v.picture.line) : v.picture.url}`;
const mmss = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds) % 60).padStart(2, "0")}`;
export type TplHeader = { format: "NONE" | "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT"; text?: string; example?: string; mediaUrl?: string; filename?: string; /** VIDEO only: the header is a voice note played as a video. */ voice?: VoiceHeader };
export type TplDraft = {
  name: string; language: string; category: TplCategory; header: TplHeader; body: string; examples: string[]; footer: string; buttons: TplButton[];
  /** Authentication only. */ auth?: { expiry: number; security: boolean; buttonText: string };
};
export const emptyDraft = (): TplDraft => ({ name: "", language: "en", category: "UTILITY", header: { format: "NONE" }, body: "", examples: [], footer: "", buttons: [] });

export type IssueField = "name" | "language" | "category" | "header" | "body" | "examples" | "footer" | "buttons" | "auth";
export type Issue = { level: "error" | "warn"; field: IssueField; message: string; index?: number };

export const LIMITS = { name: 512, body: 1024, header: 60, footer: 60, button: 25, url: 2000, phone: 20, code: 15, buttons: 10, urlButtons: 2, emojis: 10 } as const;

/** "Black Friday 20%!" → "black_friday_20". */
export const slugName = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+/, "").slice(0, LIMITS.name);
const VAR = /\{\{(\d+)\}\}/g;
/** The blanks of a text, in the order they first appear. */
export function varsOf(text: string): number[] {
  const seen: number[] = [];
  for (const m of text.matchAll(VAR)) { const n = Number(m[1]); if (!seen.includes(n)) seen.push(n); }
  return seen;
}
export const varCount = (text: string) => varsOf(text).length;
/** The text with its blanks filled; an empty value keeps {{n}} visible. */
export const fillVars = (text: string, values: readonly (string | undefined)[]) => text.replace(VAR, (all, n: string) => values[Number(n) - 1]?.trim() || all);

const EMOJI = /\p{Extended_Pictographic}/gu, HAS_EMOJI = /\p{Extended_Pictographic}/u;
const letters = (s: string) => s.match(/\p{L}/gu) ?? [];
const arabicShare = (s: string) => { const l = letters(s); return l.length ? l.filter((c) => /[؀-ۿݐ-ݿࢠ-ࣿ]/.test(c)).length / l.length : 0; };
const norm = (s: string) => s.replace(VAR, "{}").replace(/\s+/g, " ").trim().toLowerCase();

const PROMO = /(\d{1,3}\s?%|\b(discount|sale|sales|offer|offers|promo|promotion|coupon|voucher|deal|deals|free (shipping|trial|gift|credits?)|buy now|shop now|order now|limited[- ]time|special price|black friday|cyber monday|flash sale|save (up to )?\$?\d|upgrade (now|today)|don'?t miss|last chance|hurry|exclusive|giveaway|win |réduction|remise|offre|offres|soldes|gratuit|gratuite|achetez|profitez|code promo|oferta|ofertas|descuento|gratis|rabatt|sconto|indirim|kampanya)\b|خصم|خصومات|تخفيض|تخفيضات|عرض خاص|عروض|مجانا|مجاناً|مجاني|كوبون|اشتر الآن|اشتري|لفترة محدودة|هدية|وفر|وفّر|آخر فرصة|سارع|حصري)/i;
const SENSITIVE = /(card number|cvv|cvc|password|passcode|pin code|social security|national id|id number|passport number|bank account number|رقم البطاقة|كلمة السر|كلمة المرور|الرقم السري|رقم الهوية|mot de passe|numéro de carte|code secret|contraseña|número de tarjeta)/i;
const SHORTENER = /\b(bit\.ly|tinyurl\.com|goo\.gl|t\.co|ow\.ly|is\.gd|buff\.ly|rebrand\.ly|cutt\.ly|shorturl\.at|tiny\.cc|rb\.gy|s\.id|lnkd\.in)\b/i;
/** The labels the stop detection understands (safeguards.ts STOP_TEXT), per language. */
export const stopLabel = (lang: string) => (lang.startsWith("ar") ? "إيقاف الرسائل" : lang.startsWith("fr") ? "Stop les messages" : lang.startsWith("en") ? "Stop messages" : "Stop");
/** Is this button the stop button? Its id is "stop", or its label is one of the stop words (the same list as safeguards.ts STOP_TEXT). */
export const isStopButton = (b: { id?: string; label?: string }) => b.id === "stop" || /^\s*(إيقاف الرسائل|ايقاف الرسائل|إيقاف|ايقاف|stop( messages)?|unsubscribe|arrêter|arreter|stop les messages)\s*$/i.test(b.label ?? "");

export type ExistingTpl = { id?: string; name: string; language: string; category?: string; message?: string | null; footer?: string | null };

/** Everything wrong (or risky) with a draft. `existing` = the templates already on the number. */
export function validateTemplate(d: TplDraft, existing: readonly ExistingTpl[] = []): Issue[] {
  const out: Issue[] = [];
  const err = (field: IssueField, message: string, index?: number) => out.push({ level: "error", field, message, index });
  const warn = (field: IssueField, message: string, index?: number) => out.push({ level: "warn", field, message, index });
  const auth = d.category === "AUTHENTICATION";

  // Name: lowercase letters, digits, underscores; 512 at most; one per language.
  if (!d.name) err("name", "Give the template a name.");
  else if (!/^[a-z0-9_]+$/.test(d.name)) err("name", "Only lowercase letters, digits and underscores (a-z, 0-9, _).");
  else if (d.name.length > LIMITS.name) err("name", `The name is too long (${LIMITS.name} characters at most).`);
  else if (!/[a-z]/.test(d.name)) err("name", "Use at least one letter in the name.");
  if (!TPL_LANGS.some((l) => l.code === d.language)) err("language", "Pick a language.");
  if (!CATEGORIES.some((c) => c.id === d.category)) err("category", "Pick a category.");
  const twin = existing.find((t) => t.name === d.name && t.language === d.language);
  if (d.name && twin) err("name", `A template named ${d.name} already exists in ${langLabel(d.language)}. Pick another name (a deleted name can't be reused for 30 days either).`);
  const sibling = existing.find((t) => t.name === d.name && t.language !== d.language && t.category && t.category !== d.category);
  if (d.name && sibling) warn("category", `${d.name} already exists in ${langLabel(sibling.language)} as ${sibling.category?.toLowerCase()}. Keep one category for every language of a template.`);

  if (auth) {
    const a = d.auth ?? { expiry: 10, security: true, buttonText: "" };
    if (!(a.expiry >= 1 && a.expiry <= 90)) err("auth", "The code's expiry is 1 to 90 minutes.");
    if (a.buttonText.length > LIMITS.button) err("auth", `The button text is ${LIMITS.button} characters at most.`);
    if (d.body.trim() || d.footer.trim() || d.buttons.length || d.header.format !== "NONE") warn("auth", "WhatsApp writes authentication messages itself: your text, header, footer and buttons are not sent.");
    return out;
  }

  // Body.
  const body = d.body;
  if (!body.trim()) err("body", "Write the message.");
  if (body.length > LIMITS.body) err("body", `The message is ${body.length} characters: ${LIMITS.body} at most.`);
  const stray = body.replace(VAR, "");
  if (/[{}]/.test(stray)) err("body", "A blank is written {{1}}, {{2}}… with two braces on each side and only a number inside. Fix the stray brace.");
  const vars = varsOf(body);
  if (vars.includes(0)) err("body", "Blanks start at {{1}}.");
  const bad = vars.findIndex((n, i) => n !== i + 1);
  if (bad >= 0 && !vars.includes(0)) err("body", `Number the blanks in order, with no gap: {{1}}, {{2}}, {{3}}… (found {{${vars[bad]}}} where {{${bad + 1}}} was expected).`);
  if (/^\s*\{\{\d+\}\}/.test(body)) err("body", "The message can't start with a blank. Put a word before it (\"Hi {{1}}\").");
  if (/\{\{\d+\}\}\s*$/.test(body)) err("body", "The message can't end with a blank. Add words after it.");
  else if (/\{\{\d+\}\}[^\p{L}\p{N}]*$/u.test(body) && vars.length) warn("body", "Only punctuation follows the last blank. WhatsApp often counts that as ending with a blank: add a word after it.");
  if (/\{\{\d+\}\}\s*\{\{\d+\}\}/.test(body)) err("body", "Two blanks can't sit side by side. Put words between them.");
  if (body.split("\n").some((line) => /^[^\p{L}\p{N}]*\{\{\d+\}\}[^\p{L}\p{N}]*$/u.test(line))) err("body", "A line can't be only a blank. Add words on that line.");
  const words = stray.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  if (vars.length && words < vars.length * 2 + 1) err("body", `Too many blanks for so few words: with ${vars.length} blank${vars.length > 1 ? "s" : ""} write at least ${vars.length * 2 + 1} words (you have ${words}). WhatsApp rejects it otherwise.`);
  if (/\n{3,}/.test(body)) err("body", "Leave at most one empty line between paragraphs.");
  if (/\t/.test(body)) err("body", "Remove the tab characters.");
  if (/ {5,}/.test(body)) err("body", "Remove the long runs of spaces (4 in a row at most).");
  const emojis = (body.match(EMOJI) ?? []).length;
  if (emojis > LIMITS.emojis) warn("body", `${emojis} emoji: WhatsApp limits emoji in templates. Keep ${LIMITS.emojis} or fewer.`);
  // Samples.
  vars.forEach((n, i) => {
    const ex = (d.examples[i] ?? "").trim();
    if (!ex) err("examples", `Give an example for {{${n}}}: WhatsApp's reviewers need to see a real value.`, i);
    else if (/[\r\n\t]/.test(ex)) err("examples", `The example for {{${n}}} can't contain a line break or a tab.`, i);
    else if (/\{\{|\}\}/.test(ex)) err("examples", `The example for {{${n}}} must be a real value, not another blank.`, i);
  });
  if (body.trim() && SENSITIVE.test(body)) warn("body", "WhatsApp rejects templates that ask for passwords, card numbers or ID numbers.");
  if (SHORTENER.test(body) || d.buttons.some((b) => b.url && SHORTENER.test(b.url))) warn("body", "Shortened links hide where they go and are often rejected. Use the full link on your own domain.");
  if (/\bwa\.me\//i.test(body)) warn("body", "A wa.me link inside a template is often rejected: people can simply reply to the message.");
  const ar = arabicShare(stray);
  if (letters(stray).length >= 12 && ((d.language.startsWith("ar") && ar < 0.4) || (!isRtlLang(d.language) && ar > 0.5)))
    warn("language", `The text doesn't look like ${langLabel(d.language)}. WhatsApp rejects a template whose language doesn't match its words.`);

  // Category.
  const all = [d.header.format === "TEXT" ? d.header.text ?? "" : "", body, d.footer, ...d.buttons.map((b) => b.label)].join("\n");
  if (d.category === "UTILITY") {
    const hit = all.match(PROMO)?.[0];
    if (hit) warn("category", `"${hit.trim()}" reads as promotion. Meta moves Utility templates with any promotion to Marketing (higher price), and after repeats blocks new Utility templates. Send this as Marketing, or remove the promotional part.`);
    if (!vars.length) warn("category", "A Utility message is about one person's own account, order or request. With no blank at all it reads as a general announcement, which Meta treats as Marketing.");
  }
  if (d.category === "MARKETING" && !d.buttons.some(isStopButton)) warn("buttons", `Add the "${stopLabel(d.language)}" button. People who can't stop the messages block or report the number instead, and that is what lowers its quality.`);

  // Header.
  const h = d.header;
  if (h.format === "TEXT") {
    const t = h.text ?? "";
    if (!t.trim()) err("header", "Write the header, or choose No header.");
    if (t.length > LIMITS.header) err("header", `The header is ${t.length} characters: ${LIMITS.header} at most.`);
    if (/[\r\n]/.test(t)) err("header", "The header is one line.");
    if (/[*_~`]/.test(t)) err("header", "No formatting characters (* _ ~ `) in the header.");
    if (HAS_EMOJI.test(t)) err("header", "No emoji in the header.");
    const hv = varsOf(t);
    if (/[{}]/.test(t.replace(VAR, ""))) err("header", "A blank is written {{1}}.");
    if (hv.length > 1 || (hv.length === 1 && hv[0] !== 1)) err("header", "The header takes one blank at most, written {{1}}.");
    if (hv.length === 1 && !(h.example ?? "").trim()) err("header", "Give an example for the header's blank.");
    if (hv.length === 1 && t.replace(VAR, "").trim() === "") err("header", "The header can't be only a blank.");
  } else if (h.format === "VIDEO" && h.voice) {
    // A voice note: the form made the video; nothing is submitted until it exists and matches the voice and picture chosen.
    const v = h.voice, u = (h.mediaUrl ?? "").trim();
    if (!v.audio) err("header", "Upload or record the voice note, or choose another kind of header.");
    else if (v.picture.kind === "image" && !v.picture.url) err("header", "Upload the picture that shows while the voice plays, or use the brand card.");
    else if (v.picture.kind === "card" && cardLineProblem(v.picture.line)) err("header", cardLineProblem(v.picture.line)!);
    else if (!v.video || v.video.of !== voiceSig(v) || !u.endsWith(v.video.url)) err("header", "The video of the voice note isn't ready yet. Wait until it shows in the preview, then submit.");
    else if (!/^https:\/\/[^\s]+$/i.test(u)) err("header", "The sample must be a public https:// link.");
    else if (v.video.seconds > VOICE.maxSeconds + 1) err("header", `The voice note is ${mmss(v.video.seconds)} long: ${VOICE.maxSeconds / 60} minutes at most.`);
    else if (v.video.seconds > VOICE.warnSeconds) warn("header", `The voice note is ${mmss(v.video.seconds)} long. Few people listen past a minute: a shorter one is heard to the end.`);
  } else if (h.format !== "NONE") {
    const u = (h.mediaUrl ?? "").trim();
    if (!u) err("header", `Paste a public https link to a sample ${h.format === "IMAGE" ? "JPG or PNG (5 MB at most)" : h.format === "VIDEO" ? "MP4 (16 MB at most)" : "PDF"}. WhatsApp reviews it with the template.`);
    else if (!/^https:\/\/[^\s]+$/i.test(u)) err("header", "The sample must be a public https:// link.");
    else if (h.format === "IMAGE" && !/\.(jpe?g|png)(\?|#|$)/i.test(u)) warn("header", "Image headers are JPG or PNG. Check the link ends with a file of that type.");
    else if (h.format === "VIDEO" && !/\.mp4(\?|#|$)/i.test(u)) warn("header", "Video headers are MP4. Check the link ends with an .mp4 file.");
    else if (h.format === "DOCUMENT" && !/\.pdf(\?|#|$)/i.test(u)) warn("header", "Document headers are PDF. Check the link ends with a .pdf file.");
  }

  // Footer.
  const f = d.footer;
  if (f.length > LIMITS.footer) err("footer", `The footer is ${f.length} characters: ${LIMITS.footer} at most.`);
  if (/[\r\n]/.test(f)) err("footer", "The footer is one line.");
  if (/\{\{|\}\}/.test(f)) err("footer", "The footer takes no blank.");
  if (HAS_EMOJI.test(f)) warn("footer", "WhatsApp usually rejects emoji in the footer.");

  // Buttons.
  const bs = d.buttons;
  if (bs.length > LIMITS.buttons) err("buttons", `${LIMITS.buttons} buttons at most.`);
  if (bs.filter((b) => b.type === "URL").length > LIMITS.urlButtons) err("buttons", "Two link buttons at most.");
  if (bs.filter((b) => b.type === "PHONE_NUMBER").length > 1) err("buttons", "One call button at most.");
  if (bs.filter((b) => b.type === "COPY_CODE").length > 1) err("buttons", "One offer-code button at most.");
  if (bs.some((b) => b.type === "COPY_CODE") && d.category !== "MARKETING") err("buttons", "Offer-code buttons are for Marketing templates only.");
  // Quick replies stay together (URL, Quick reply, URL is refused).
  const kinds = bs.map((b) => (b.type === "QUICK_REPLY" ? "q" : "o")).join("");
  if (/qo+q/.test(kinds)) err("buttons", "Keep the quick-reply buttons together, not mixed between the other buttons.");
  const labels = new Set<string>();
  bs.forEach((b, i) => {
    if (b.type !== "COPY_CODE") {
      const l = b.label.trim();
      if (!l) err("buttons", "Write the button's text.", i);
      if (l.length > LIMITS.button) err("buttons", `"${l}" is ${l.length} characters: ${LIMITS.button} at most on a button.`, i);
      if (/[\r\n]/.test(l) || /\{\{|\}\}/.test(l)) err("buttons", "A button's text is one line, with no blank.", i);
      if (HAS_EMOJI.test(l)) warn("buttons", "WhatsApp usually rejects emoji on buttons.", i);
      if (l && labels.has(l.toLowerCase())) err("buttons", `Two buttons say "${l}". Each button needs its own text.`, i);
      labels.add(l.toLowerCase());
    }
    if (b.type === "URL") {
      const u = (b.url ?? "").trim();
      if (!/^https?:\/\/[^\s]+$/i.test(u)) err("buttons", "A link button needs a full link starting with https://.", i);
      if (u.length > LIMITS.url) err("buttons", `The link is too long (${LIMITS.url} characters at most).`, i);
      const uv = [...u.matchAll(VAR)];
      if (uv.length > 1 || (uv.length === 1 && !/\{\{1\}\}$/.test(u))) err("buttons", "A link takes one blank at most, {{1}}, at its very end.", i);
      if (uv.length === 1) {
        const ex = (b.urlExample ?? "").trim(), head = u.replace(/\{\{1\}\}$/, "");
        if (!ex) err("buttons", "Give a full example link for the blank at the end.", i);
        else if (!ex.startsWith(head) || ex.length <= head.length) err("buttons", `The example link must start with ${head} and add the value.`, i);
      }
    }
    if (b.type === "PHONE_NUMBER") {
      const p = (b.phone ?? "").replace(/[\s().-]/g, "");
      if (!/^\+[1-9]\d{6,14}$/.test(p)) err("buttons", "A call button needs the number with + and the country code.", i);
      if ((b.phone ?? "").length > LIMITS.phone) err("buttons", `The number is ${LIMITS.phone} characters at most.`, i);
    }
    if (b.type === "COPY_CODE") {
      const c = (b.example ?? "").trim();
      if (!c) err("buttons", "Give an example offer code.", i);
      else if (c.length > LIMITS.code || /\s/.test(c)) err("buttons", `The example code is ${LIMITS.code} characters at most, with no space.`, i);
    }
  });

  // Meta refuses a template whose body and footer repeat an existing one.
  if (body.trim()) {
    const same = existing.find((t) => t.language === d.language && t.message && norm(t.message) === norm(body) && norm(t.footer ?? "") === norm(f));
    if (same) err("body", `This is the same text as ${same.name}. WhatsApp rejects a template that repeats an existing one: reuse ${same.name} or change the wording.`);
  }
  return out;
}
export const blocking = (issues: readonly Issue[]) => issues.filter((i) => i.level === "error");

/** What the provider's "create template" call receives. Quick replies first (WhatsApp's rule), ids kept; the stop button always
 *  has id "stop". */
export function toWhatssyTemplate(d: TplDraft): Record<string, unknown> {
  if (d.category === "AUTHENTICATION") {
    const a = d.auth ?? { expiry: 10, security: true, buttonText: "" };
    return { name: d.name, language: d.language, category: d.category,
      auth: { otp_type: "COPY_CODE", add_security_recommendation: a.security, code_expiration_minutes: a.expiry, ...(a.buttonText.trim() ? { button_text: a.buttonText.trim() } : {}) } };
  }
  const h = d.header;
  const header = h.format === "TEXT" ? { format: "TEXT", text: (h.text ?? "").trim(), ...(varCount(h.text ?? "") ? { example: (h.example ?? "").trim() } : {}) }
    : h.format === "NONE" ? null : { format: h.format, media_url: (h.mediaUrl ?? "").trim(), ...(h.format === "DOCUMENT" && h.filename?.trim() ? { filename: h.filename.trim() } : {}) };
  const buttons = [...d.buttons.filter((b) => b.type === "QUICK_REPLY"), ...d.buttons.filter((b) => b.type !== "QUICK_REPLY")].map((b, i) =>
    b.type === "QUICK_REPLY" ? { type: b.type, id: isStopButton(b) ? "stop" : b.id?.trim() || `b${i + 1}`, label: b.label.trim() }
    : b.type === "URL" ? { type: b.type, label: b.label.trim(), url: (b.url ?? "").trim(), ...(/\{\{1\}\}$/.test((b.url ?? "").trim()) ? { url_example: (b.urlExample ?? "").trim() } : {}) }
    : b.type === "PHONE_NUMBER" ? { type: b.type, label: b.label.trim(), phone: (b.phone ?? "").replace(/[\s().-]/g, "") }
    : { type: b.type, example: (b.example ?? "").trim() });
  const n = varCount(d.body);
  return { name: d.name, language: d.language, category: d.category, ...(header ? { header } : {}), message: d.body.trim(),
    ...(n ? { examples: d.examples.slice(0, n).map((e) => e.trim()) } : {}), ...(d.footer.trim() ? { footer: d.footer.trim() } : {}), ...(buttons.length ? { buttons } : {}) };
}

/** The same under a provider-neutral name. */
export const toProviderTemplate = toWhatssyTemplate;

/** Whatever the browser sent, as a draft with bounded sizes (the rules above then judge it). */
export function cleanDraft(raw: unknown): TplDraft {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => String(v ?? "").replace(/\r\n/g, "\n").slice(0, max);
  const h = (r.header && typeof r.header === "object" ? r.header : {}) as Record<string, unknown>;
  const format = ["TEXT", "IMAGE", "VIDEO", "DOCUMENT"].includes(String(h.format)) ? (h.format as TplHeader["format"]) : "NONE";
  const a = (r.auth && typeof r.auth === "object" ? r.auth : {}) as Record<string, unknown>;
  const category = CATEGORIES.find((c) => c.id === r.category)?.id ?? "UTILITY";
  // The voice-note header: only the host's own stored files (`${mediaPath}/<32 hex>.<ext>`), sizes as numbers.
  const voice = ((): VoiceHeader | undefined => {
    if (format !== "VIDEO" || !h.voice || typeof h.voice !== "object") return undefined;
    const obj = (v: unknown) => (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
    const own = (v: unknown, exts: string) => { const u = String(v ?? ""); return u.length <= 300 && new RegExp(`^/[\\w/-]*[0-9a-f]{32}\\.(${exts})$`).test(u) ? u : ""; };
    const num = (v: unknown, max: number) => Math.min(max, Math.max(0, Number(v) || 0));
    const w = obj(h.voice), au = obj(w.audio), pic = obj(w.picture), vid = obj(w.video);
    const audio = own(au.url, "ogg|mp3|m4a|aac|webm"), video = own(vid.url, "mp4");
    return {
      audio: audio ? { url: audio, name: str(au.name, 120), size: num(au.size, 1e9) } : null,
      picture: pic.kind === "image" ? { kind: "image", url: own(pic.url, "jpg|png"), name: str(pic.name, 120) } : { kind: "card", line: str(pic.line, VOICE.line) },
      video: video ? { url: video, poster: own(vid.poster, "jpg"), size: num(vid.size, 1e9), seconds: num(vid.seconds, 1e5), width: num(vid.width, 1e4), height: num(vid.height, 1e4), of: str(vid.of, 400) } : null,
    };
  })();
  return {
    name: str(r.name, 600).trim(), language: str(r.language, 10) || "en", category,
    header: { format, ...(format === "TEXT" ? { text: str(h.text, 200), example: str(h.example, 200) } : format === "NONE" ? {} : { mediaUrl: str(h.mediaUrl, 2100), filename: str(h.filename, 200), ...(voice ? { voice } : {}) }) },
    body: str(r.body, 4000), examples: (Array.isArray(r.examples) ? r.examples : []).slice(0, 30).map((e) => str(e, 300)), footer: str(r.footer, 200),
    buttons: (Array.isArray(r.buttons) ? r.buttons : []).slice(0, 12).flatMap((x): TplButton[] => {
      const b = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
      const type = ["QUICK_REPLY", "URL", "PHONE_NUMBER", "COPY_CODE"].find((t) => t === b.type) as TplButton["type"] | undefined;
      return type ? [{ type, label: str(b.label, 100), id: str(b.id, 60) || undefined, url: str(b.url, 2100) || undefined, urlExample: str(b.urlExample, 2100) || undefined, phone: str(b.phone, 40) || undefined, example: str(b.example, 40) || undefined }] : [];
    }),
    ...(category === "AUTHENTICATION" ? { auth: { expiry: Math.round(Number(a.expiry)) || 10, security: a.security !== false, buttonText: str(a.buttonText, 60) } } : {}),
  };
}
