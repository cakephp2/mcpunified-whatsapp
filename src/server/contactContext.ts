// "This contact": what the business knows about the person behind a WhatsApp number, in one shape that serves two readers.
//   The team  — the side panel of a chat: a NEXT MOVE card (the one step this contact should take now, why, its link, a ready
//               line for the reply box), the facts of today, and a dated timeline, newest first.
//   The AI    — `block`: a short plain-text version of the same thing, put in every prompt, so the answer is about THIS
//               person and not a general chat.
// Only the host knows its contacts, so the view comes from the host: `contacts().view(phone, card)`. The engine adds what it
// recorded itself (the templates and reply rules that reached this number). A host without view() still gets a small view
// from the contact's card (name, email, country), with no facts and no next move.
//
// An invented example of a host's view(), for a booking product:
//
//   async view(phone, card) {
//     if (!card) return null;                                   // not a contact: the engine says so to the AI and the team
//     const c = await db.customer(card.accountId);
//     const move = c.bookings === 0
//       ? { key: "first_booking", title: "Make the first booking", why: "Signed up 3 days ago, no booking yet.",
//           link: "https://app.example.com/book", say: { en: "You can book your first session here: https://app.example.com/book" } }
//       : null;
//     return {
//       name: c.name, subtitle: c.plan, host: null, country: c.country, email: c.email, lang: "en", suspended: c.blocked, move,
//       facts: [{ icon: "order", label: "Bookings", value: String(c.bookings), tone: c.bookings ? "ok" : "warn" }],
//       events: [{ icon: "signup", text: "Signed up", at: c.createdAt }],
//       block: `THIS CONTACT (our own records): ${c.name} · plan ${c.plan} · ${c.bookings} bookings\n` +
//              (move ? `NEXT MOVE: ${move.title} → ${move.link} (why: ${move.why})` : "NEXT MOVE: none right now."),
//     };
//   }
//
// `block` should start with "THIS CONTACT" and end with a "NEXT MOVE: …" line: the fixed rules of the AI (waAiText.ts) tell
// the model how to read those two labels. Keep emails, phone numbers and anything private out of it.
import { brand, contacts, query, tenantId } from "./host";
import type { WaMerchant } from "./chats";
import { listRules } from "./waAgents";
import { partMessages, type Rule } from "../core/agentRules.ts";

/** One line of "their setup today". `icon`: a name the panel knows (signup, seen, paid, store, product, theme, domain,
 *  delivery, pixel, app, order, request, whatsapp, rule, pay, credits, locked, suspended); an unknown name shows a default icon. */
export type ContactFact = { icon: string; label: string; value: string; tone?: "ok" | "warn" };
/** One dated thing that happened. `at`: ISO time. */
export type ContactEvent = { icon: string; text: string; at: string };
/** The single most useful next step for this contact. `key`: one of the host's moves (contacts().moves), so a reply rule can be
 *  tied to it. `say`: a line for the reply box per language code (the team edits it before sending). */
export type ContactMove = { key: string; title: string; why: string; link: string; say: Record<string, string> };
export type ContactView = {
  /** null = the business doesn't know this number. */
  name: string | null;
  /** The line under the name: their company, plan, store… */
  subtitle: string | null;
  /** The same as `subtitle`, under its first name (the first host was a store platform). Filled by contactView(). */
  store?: string | null;
  /** An address of theirs (a site), shown as a link; no scheme ("shop.example.com"). */
  host: string | null;
  /** ISO 3166 alpha-2. */
  country: string | null;
  email: string | null;
  /** The language the next move's line is shown in first ("en", "fr", "ar"…). */
  lang: string;
  /** true = promise nothing here: the panel says so and the AI is told to hand over. */
  suspended: boolean;
  move: ContactMove | null;
  facts: ContactFact[];
  /** Newest first. */
  events: ContactEvent[];
  /** When the thing in `subtitle` was created (ISO), for the reply rules "created in the last N days". Optional. */
  subtitleAt?: string | null;
  /** Exactly what the AI is given about this contact. */
  block: string;
};
/** The first names of these types. */
export type SellerView = ContactView;
export type SellerFact = ContactFact;
export type SellerEvent = ContactEvent;
export type Move = ContactMove;

const names = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch { return null; } })();
const countryName = (code: string | null) => { if (!code) return null; try { return names?.of(code) ?? code; } catch { return code; } };
const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
const langOf = (locale: string | null | undefined) => String(locale ?? "").slice(0, 2).toLowerCase() || "en";

/** What the engine itself recorded about a number: the templates (campaigns, automations) and the AI reply rules that reached
 *  it. Newest first; empty when nothing was recorded or the tables can't be read. */
export async function engineEvents(phone: string): Promise<ContactEvent[]> {
  const p = String(phone).replace(/\D/g, "");
  const [sends, rules] = await Promise.all([
    query<{ name: string; at: Date }>(
      `SELECT template_name AS name, coalesce(sent_at, claimed_at) AS at FROM wa_sends
        WHERE phone = $1 AND run = 0 AND kind <> 'test' AND status IN ('sent', 'delivered', 'read') AND coalesce(sent_at, claimed_at) IS NOT NULL
        ORDER BY 2 DESC LIMIT 6`, [p]).then((r) => r.rows, () => []),
    query<{ name: string; at: Date }>(
      "SELECT r.name, u.created_at AS at FROM wa_ai_rule_uses u JOIN wa_ai_rules r ON r.id = u.rule_id WHERE u.phone = $1 AND u.outcome = 'sent' ORDER BY u.created_at DESC LIMIT 6", [p]).then((r) => r.rows, () => []),
  ]);
  return [
    ...sends.map((x) => ({ icon: "whatsapp", text: `WhatsApp template sent: ${x.name}`, at: new Date(x.at).toISOString() })),
    ...rules.map((x) => ({ icon: "rule", text: `AI rule answered: ${x.name}`, at: new Date(x.at).toISOString() })),
  ].sort((x, y) => y.at.localeCompare(x.at));
}

/** The view of a number the host gave no view for: what its card says, nothing more. No card = not a contact. */
export function fallbackView(card: WaMerchant | null): ContactView {
  const none = "NEXT MOVE: none right now.";
  if (!card) return { name: null, subtitle: null, host: null, country: null, email: null, lang: "en", suspended: false, move: null, facts: [], events: [],
    block: `THIS CONTACT: Not a known contact yet (${brand().name} has no record of this number).\n${none}` };
  const events: ContactEvent[] = [], joined = card.joined ? new Date(card.joined) : null;
  if (joined && !Number.isNaN(joined.getTime())) events.push({ icon: "signup", text: "Signed up", at: joined.toISOString() });
  const lines = [`THIS CONTACT (${brand().name}'s own records, ${day(new Date().toISOString())}):`,
    `Name: ${card.name || "(no name)"} · language ${langOf(card.locale)}${card.shop ? ` · ${card.shop}` : ""}${card.country ? ` · ${countryName(card.country)}` : ""}${events[0] ? ` · signed up on ${day(events[0].at)}` : ""}`, none];
  return { name: card.name || card.email || null, subtitle: card.shop, host: card.host, country: card.country, email: card.email || null, lang: langOf(card.locale), suspended: false, move: null, facts: [], events, block: lines.join("\n") };
}

/** The view of one number: the host's (contacts().view), or the card's when the host has none. Then, in both cases, what the
 *  engine recorded is added to the timeline and to the AI's block. */
export async function contactView(phone: string, card: WaMerchant | null): Promise<ContactView> {
  const p = String(phone).replace(/\D/g, "");
  const [own, ours] = await Promise.all([contacts().view?.(p, card, tenantId()) ?? null, engineEvents(p)]);
  const v = own ?? fallbackView(card);
  const known = new Set(v.events.map((e) => `${e.at}|${e.text}`)), added = ours.filter((e) => !known.has(`${e.at}|${e.text}`));
  const events = [...v.events, ...added].sort((x, y) => y.at.localeCompare(x.at));
  const block = added.length ? `${v.block}\nWhatsApp from us (newest first):\n${added.map((e) => `- ${day(e.at)}: ${e.text}`).join("\n")}` : v.block;
  return { ...v, store: v.store ?? v.subtitle, events, block };
}
/** The same view, with the team's material for its next move in the AI's block: the link or file of the reply rule tied to
 *  that move ("Use it for the next move" in the rule). */
export const withMaterial = (v: ContactView, material: string | null | undefined): ContactView =>
  (v.move && material ? { ...v, block: `${v.block}\nThe team's material for the next move: ${material}` } : v);

/** The team's rule for a next move, as the line it sends: the first link or file of the rule tied to that move. */
export function moveMaterial(move: ContactMove | null, rules: readonly Rule[]): { rule: string; text: string } | null {
  const rule = move ? rules.find((r) => r.move === move.key) : undefined, part = rule?.reply.parts.find((x) => x.kind !== "text");
  return rule && part ? { rule: rule.name, text: partMessages([part], brand().origin)[0]! } : null;
}
/** What the side panel of a chat shows: the view of this number, and the team's material for its next move. Read only. */
export async function contactPanel(phone: string): Promise<{ view: ContactView; material: { rule: string; text: string } | null }> {
  const p = String(phone).replace(/\D/g, "");
  const [card, rules] = await Promise.all([contacts().cards([p], tenantId()).then((m) => m.get(p) ?? null), listRules().catch(() => [] as Rule[])]);
  const view = await contactView(p, card), material = moveMaterial(view.move, rules);
  return { view: withMaterial(view, material?.text.split("\n").pop() ?? null), material };
}
