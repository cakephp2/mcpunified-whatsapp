// A notice: one WhatsApp message the business sends a contact about something of theirs ("your request is done", "your order
// left"). The host decides when and what; this file only makes sure it leaves the right way:
//   - never to a number that asked to stop (stop = silence);
//   - inside WhatsApp's 24-hour window (they wrote in the last 24 hours) as a plain message: the template's own words with
//     the blanks filled, or the host's text;
//   - outside it, only as an approved template; with no approved template the notice does not leave ("no_template"): the
//     caller keeps it and tries again later (a template in review can be approved tomorrow).
// Nothing is stored here: queues, retries and what a notice is about belong to the host.
import { provider, query, tenantId } from "./host";
import { canSendAnything } from "../core/safeguards.ts";
import { isStopped, waConnected } from "./chats";
import type { WaRawChat } from "./provider";

type Tpl = { id: string; name: string; message: string };
/** What a batch of notices shares: the approved templates and which chats are inside the 24-hour window, read once. */
export type NoticeContext = { approved: Tpl[]; /** The provider says this number wrote in the last 24 hours. */ open: (phone: string) => boolean };
export async function noticeContext(): Promise<NoticeContext> {
  const [approved, chats] = await Promise.all([
    provider().listTemplates<Tpl[]>({ status: "APPROVED" }, tenantId()).then((t) => (Array.isArray(t) ? t : [])),
    provider().listConversations<WaRawChat[]>({ limit: 100 }, tenantId()).then((c) => (Array.isArray(c) ? c : [])),
  ]);
  return { approved, open: (phone) => chats.some((c) => String(c.phone).replace(/\D/g, "") === phone && !!c.window_open) };
}

export type Notice = {
  /** The number, any format. */ phone: string;
  /** The approved template to use: its id, or its name on the business number. `variables` fill {{1}}, {{2}}… in order. */
  template?: { id?: string; name?: string; variables?: string[] };
  /** The same message as plain text, for a chat inside the window when the template isn't approved (yet). */
  text?: string;
};
export type NoticeResult =
  | { sent: true; /** How it left. */ how: "text" | "template"; /** The words the contact received. */ text: string; note: string }
  | { sent: false; why: "not_connected" | "bad_number" | "stopped" | "no_template" | "refused"; note: string };

const fill = (m: string, vars: string[]) => m.replace(/\{\{(\d+)\}\}/g, (_, i: string) => vars[Number(i) - 1] ?? "");

/** Sends one notice. Never throws: a refusal of the provider comes back as { sent: false, why: "refused" } with its words.
 *  `ctx`: pass noticeContext() once when sending several. */
/** Every notice that left is written to wa_notices: the frequency cap ("our messages to one person, at most") counts notices
 *  together with campaigns, automations and the welcome. Best effort: a failed write never undoes a send. */
const counted = (phone: string, how: "text" | "template", template: string | null) =>
  query("INSERT INTO wa_notices (phone, how, template_name) VALUES ($1, $2, $3)", [phone, how, template]).then(() => {}, () => {});

export async function sendNotice(n: Notice, ctx?: NoticeContext): Promise<NoticeResult> {
  if (!waConnected()) return { sent: false, why: "not_connected", note: "WhatsApp isn't connected" };
  const phone = String(n.phone ?? "").replace(/\D/g, "");
  if (!/^\d{8,15}$/.test(phone)) return { sent: false, why: "bad_number", note: "no valid WhatsApp number" };
  // Stop = silence, before anything is read or sent.
  if (!canSendAnything({ stopped: await isStopped(phone) }).ok) return { sent: false, why: "stopped", note: "asked to stop messages" };
  try {
    const c = ctx ?? (await noticeContext());
    const vars = (n.template?.variables ?? []).map((v) => String(v).slice(0, 200));
    const tpl = n.template ? c.approved.find((t) => (n.template!.id ? t.id === n.template!.id : t.name === n.template!.name)) : undefined;
    const isOpen = c.open(phone), plain = n.text?.trim().slice(0, 1024);
    // Outside the window only an approved template may leave.
    if (!isOpen && !tpl) return { sent: false, why: "no_template", note: n.template ? `waiting for WhatsApp to approve ${n.template.name ?? n.template.id}` : "the 24-hour window is closed and no template was given" };
    if (isOpen) {
      const text = tpl ? fill(tpl.message, vars) : plain;
      if (!text) return { sent: false, why: "no_template", note: "no approved template and no text to send" };
      await provider().sendMessage({ to: phone, message: text }, tenantId());
      await counted(phone, "text", tpl?.name ?? null);
      return { sent: true, how: "text", text, note: tpl ? "plain message (window open)" : "plain message (template not approved yet)" };
    }
    await provider().sendTemplate({ to: phone, template_id: tpl!.id, variables: vars }, tenantId());
    await counted(phone, "template", tpl!.name ?? null);
    return { sent: true, how: "template", text: fill(tpl!.message, vars), note: `template ${tpl!.name}` };
  } catch (e) {
    return { sent: false, why: "refused", note: String((e as Error).message).slice(0, 300) };
  }
}
