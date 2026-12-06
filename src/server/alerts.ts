// Alerts for chats that wait: a contact's new message that nobody answers.
//   Push   — it reaches every admin device that turned the bell on, except admins who have the admin page open and visible
//            right now (the page pings; they get a toast and a soft sound on the page instead). Web push needs the host's
//            VAPID keys (WaHost.push) and the optional package "web-push"; without them only the in-page toast exists.
//   Notice — still unanswered 5 minutes after it came: one notice per chat per waiting stretch (not per message) through
//            the host's notify hook (email, Slack…), with the message, the contact and an "Open chat" link.
// With the AI agent on, a message the AI is about to answer isn't pushed: the sweep waits ~45 s (the AI answers within
// 3–22 s); if the AI answers, the chat's last message is ours and nothing is sent. A message the AI leaves to the team (SKIP,
// chat AI off, team pause, hourly cap, its country's agent switched off) is pushed and noticed like any other. Stopped
// numbers never alert. Only messages from the last 30 minutes count, so turning this on never floods old chats.
// A worker calls sweepWaAlerts() every 15 seconds or so. Tables: wa_alerts (per chat: what was alerted, since when it waits),
// wa_alert_log, wa_admin_push (devices; account_id = the admin's id), wa_admin_presence.
import { brand, host, notifyTeam, provider, query, tenantCache, tenantId } from "./host";
import { chatCountry, routeFor, sharedCode } from "../core/agentRules.ts";
import { isStopText } from "../core/safeguards.ts";
import { listAgents } from "./waAgents";
import { isStopped, merchantsFor, waConnected } from "./chats";
import type { WaRawChat, WaRawMessage } from "./provider";

const AI_GRACE_MS = 45_000, EMAIL_AFTER_MS = 5 * 60_000, FRESH_MS = 30 * 60_000, PRESENT_MS = 45_000;
const digits = (p: string) => String(p ?? "").replace(/\D/g, "");
/** The admin page with this chat open, as a path: `${adminPath}?chat=<number>`. */
export const chatUrl = (phone: string) => { const base = brand().adminPath || "/"; return `${base}${base.includes("?") ? "&" : "?"}chat=${digits(phone)}`; };

/** true = pushes can be sent: the host gave VAPID keys. */
export const pushReady = () => !!(host().push?.publicKey && host().push?.privateKey);
type PushSend = (sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string) => Promise<unknown>;
/** The sender of web pushes, or null: no keys, or the package "web-push" isn't installed (said once in the log). */
async function pusher(): Promise<PushSend | null> {
  const keys = host().push;
  if (!keys?.publicKey || !keys.privateKey) return null;
  const mod = await import("web-push").catch(() => null) as null | { default?: typeof import("web-push"); sendNotification?: typeof import("web-push").sendNotification };
  const send = mod?.default?.sendNotification ?? mod?.sendNotification;
  if (!send) {
    const said = tenantCache("alerts-no-web-push", () => ({ v: false }));
    if (!said.v) { said.v = true; console.warn("[wa alerts] web push is configured but the package \"web-push\" isn't installed: only in-page alerts are shown."); }
    return null;
  }
  // The keys travel with each call (no global setup), so several tenants can have their own.
  return (sub, payload) => send(sub, payload, { TTL: 900, urgency: "high", vapidDetails: { subject: keys.subject, publicKey: keys.publicKey, privateKey: keys.privateKey } });
}

// ── Devices and presence (routes/alerts.ts). `adminId` = WaAdmin.id of the signed-in admin ───────────────────────────────────
export async function subscribeDevice(adminId: string, endpoint: string, p256dh: string, auth: string, ua: string) {
  await query(`INSERT INTO wa_admin_push (endpoint, account_id, p256dh, auth, user_agent) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (endpoint) DO UPDATE SET account_id = EXCLUDED.account_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent`,
  [endpoint.slice(0, 1000), adminId, p256dh.slice(0, 200), auth.slice(0, 100), ua.slice(0, 400)]);
}
export async function unsubscribeDevice(adminId: string, endpoint: string) {
  await query("DELETE FROM wa_admin_push WHERE endpoint = $1 AND account_id = $2", [endpoint, adminId]);
}
export async function deviceOn(adminId: string, endpoint: string) {
  return !!(await query("SELECT 1 FROM wa_admin_push WHERE endpoint = $1 AND account_id = $2", [endpoint, adminId])).rowCount;
}
/** This person is no longer an admin: their devices stop getting pushes. Call it from the host when an admin is removed. */
export async function forgetAdmin(adminId: string) {
  await query("DELETE FROM wa_admin_push WHERE account_id = $1", [adminId]);
  await query("DELETE FROM wa_admin_presence WHERE account_id = $1", [adminId]);
}
/** The admin page pings every 20 s while visible; returns the alerts since `since` for the in-page toast. */
export async function ping(adminId: string, since: Date | null) {
  await query("INSERT INTO wa_admin_presence (account_id, seen_at) VALUES ($1, now()) ON CONFLICT (account_id) DO UPDATE SET seen_at = now()", [adminId]);
  const now = (await query<{ now: Date }>("SELECT now()")).rows[0]!.now;
  if (!since) return { now, alerts: [] };
  const alerts = (await query<{ id: string; phone: string; name: string | null; body: string | null; created_at: Date }>(
    "SELECT id::text, phone, name, body, created_at FROM wa_alert_log WHERE kind = 'push' AND created_at > $1 AND created_at > now() - interval '10 minutes' ORDER BY created_at LIMIT 5",
    [since])).rows;
  return { now, alerts };
}

// ── The sweep ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Chat = WaRawChat;
type Row = { phone: string; alerted_at: Date | null; waiting_since: Date | null; emailed_for: Date | null };
type Ai = { phone: string; ai_off: boolean; human_at: Date | null; pending_text: string | null; handled_at: Date | null; skip_reason: string | null };

/** One pass: finds the chats that wait and alerts for them. Call it every 15 s or so for each tenant, inside runWithHost; a
 *  pass that is still running makes the next call return at once. */
export async function sweepWaAlerts() {
  const lock = tenantCache("alerts-sweep", () => ({ busy: false }));
  if (lock.busy || !waConnected()) return;
  lock.busy = true;
  try {
    const raw = await provider().listConversations<Chat[]>({ limit: 100 }, tenantId());
    const chats = (Array.isArray(raw) ? raw : []).filter((c) => c.last_message);
    // We (team or AI) wrote last: that chat's waiting stretch is over.
    const ours = chats.filter((c) => c.last_message!.from === "you").map((c) => digits(c.phone));
    if (ours.length) await query("UPDATE wa_alerts SET waiting_since = NULL, updated_at = now() WHERE phone = ANY($1::text[]) AND waiting_since IS NOT NULL", [ours]);
    const theirs = chats.filter((c) => c.last_message!.from !== "you" && Date.now() - new Date(c.last_message!.at).getTime() < FRESH_MS + EMAIL_AFTER_MS);
    if (!theirs.length) return;
    const phones = theirs.map((c) => digits(c.phone));
    const rows = new Map((await query<Row>("SELECT phone, alerted_at, waiting_since, emailed_for FROM wa_alerts WHERE phone = ANY($1::text[])", [phones])).rows.map((r) => [r.phone, r]));
    const aiOn = !!(await query<{ enabled: boolean }>("SELECT enabled FROM wa_ai_settings WHERE id = 1")).rows[0]?.enabled;
    // Each chat's own agent: its pause after a teammate's reply; an agent that is off answers nothing, so its chats ring at
    // once. The contact's own country is only needed where a calling code is shared (+1, +7, +44…).
    const agents = aiOn ? await listAgents().catch(() => []) : [];
    const shared = phones.filter(sharedCode), stores = aiOn && shared.length ? await merchantsFor(shared) : new Map<string, { country: string | null }>();
    const ai = new Map((await query<Ai>("SELECT phone, ai_off, human_at, pending_text, handled_at, skip_reason FROM wa_ai_chats WHERE phone = ANY($1::text[])", [phones])).rows.map((r) => [r.phone, r]));
    for (const c of theirs) {
      const phone = digits(c.phone), at = new Date(c.last_message!.at), age = Date.now() - at.getTime(), row = rows.get(phone), st = ai.get(phone);
      try {
        if (isStopText(c.last_message!.text) || (await isStopped(phone))) continue;
        // The AI is answering it (or about to): give it its pause first.
        // A message the AI already left to the team (a filter, a handed-over topic, SKIP) needs no grace: it rings now.
        const left = !!st?.skip_reason && !!st.handled_at && st.handled_at >= at;
        const agent = aiOn ? routeFor(agents, chatCountry(phone, stores.get(phone)?.country))?.agent ?? null : null;
        const aiHandles = !!agent && !left && !st?.ai_off && !(st?.human_at && Date.now() - st.human_at.getTime() < agent.teamPauseMin * 60_000);
        if (aiHandles && (age < AI_GRACE_MS || st?.pending_text != null)) continue;
        let r = row;
        if (age < FRESH_MS && (!row?.alerted_at || row.alerted_at < at)) {
          r = (await query<Row>(
            `INSERT INTO wa_alerts (phone, alerted_at, waiting_since) VALUES ($1, $2, $2)
             ON CONFLICT (phone) DO UPDATE SET alerted_at = $2, waiting_since = coalesce(wa_alerts.waiting_since, $2), updated_at = now()
             WHERE wa_alerts.alerted_at IS NULL OR wa_alerts.alerted_at < $2 RETURNING phone, alerted_at, waiting_since, emailed_for`, [phone, at])).rows[0];
          if (!r) continue; // another sweep took it
          await pushAll(phone, c.name ?? null, c.last_message!.text ?? null);
        }
        if (r?.waiting_since && Date.now() - r.waiting_since.getTime() >= EMAIL_AFTER_MS && (!r.emailed_for || r.emailed_for.getTime() !== r.waiting_since.getTime())) {
          const claimed = (await query("UPDATE wa_alerts SET emailed_for = waiting_since, updated_at = now() WHERE phone = $1 AND waiting_since = $2 AND emailed_for IS DISTINCT FROM waiting_since", [phone, r.waiting_since])).rowCount;
          if (claimed) await tellTeam(phone, c.name ?? null, r.waiting_since);
        }
      } catch (e) { console.error("[wa alerts]", phone.slice(0, 5), e); }
    }
  } catch (e) {
    // The alert tables don't exist yet: stay quiet.
    if ((e as { code?: string }).code !== "42P01") console.error("[wa alerts] sweep", e);
  } finally { lock.busy = false; }
}

async function pushAll(phone: string, name: string | null, text: string | null) {
  const who = name?.trim() || `+${phone}`, body = (text ?? "").trim().slice(0, 180) || "New message";
  // Every device whose admin isn't on the page right now. Only signed-in admins can add a device (routes/alerts.ts).
  const devices = (await query<{ endpoint: string; p256dh: string; auth: string; present: boolean }>(
    `SELECT d.endpoint, d.p256dh, d.auth, coalesce(p.seen_at > now() - make_interval(secs => $1), false) AS present
       FROM wa_admin_push d LEFT JOIN wa_admin_presence p ON p.account_id = d.account_id`, [PRESENT_MS / 1000])).rows.filter((d) => !d.present);
  let sent = 0;
  const send = devices.length ? await pusher() : null;
  if (send) {
    const payload = JSON.stringify({ title: `WhatsApp · ${who}`, body, tag: `wa-${phone}`, url: chatUrl(phone) });
    await Promise.all(devices.map(async (d) => {
      try {
        await send({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, payload);
        await query("UPDATE wa_admin_push SET ok_at = now() WHERE endpoint = $1", [d.endpoint]);
        sent++;
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        // The browser dropped this subscription: forget the device.
        if (code === 404 || code === 410) await query("DELETE FROM wa_admin_push WHERE endpoint = $1", [d.endpoint]);
        else console.error("[wa alerts] push", code, (err as Error).message);
      }
    }));
  }
  // Logged even with no device: admins on the page see it as a toast.
  await query("INSERT INTO wa_alert_log (phone, name, body, kind, sent_to) VALUES ($1, $2, $3, 'push', $4)", [phone, who, body, sent]);
}

type Msg = Pick<WaRawMessage, "from" | "text" | "at">;
/** The 5-minute notice to the team (the host's notify hook). Logged as kind 'email', the first channel it had. */
async function tellTeam(phone: string, name: string | null, since: Date) {
  const [t, merchants] = await Promise.all([
    provider().getMessages<Msg[] | { messages: Msg[] }>({ phone, limit: 15 }, tenantId()).catch(() => [] as Msg[]),
    merchantsFor([phone]),
  ]);
  const thread = Array.isArray(t) ? t : t?.messages ?? [];
  const lastOurs = [...thread].reverse().findIndex((x) => x.from === "you");
  const waiting = (lastOurs < 0 ? thread : thread.slice(thread.length - lastOurs)).filter((x) => x.from !== "you" && x.text).map((x) => x.text!.trim());
  const m = merchants.get(phone);
  const who = m?.name || name?.trim() || `+${phone}`;
  const mins = Math.max(5, Math.round((Date.now() - since.getTime()) / 60_000));
  const fields: [string, string][] = [
    ["From", who], ["Number", `+${phone}`], ...(m?.email ? [["Account", m.email] as [string, string]] : []), ...(m?.shop ? [["Company", m.shop] as [string, string]] : []),
    ["Waiting", `${mins} min, no reply yet`], ["Message", (waiting.join("\n") || "(a photo, voice note or file)").slice(0, 1200)],
  ];
  const ok = await notifyTeam({ kind: "wa_unanswered", ref: `${phone}:${since.toISOString()}`, subject: `WhatsApp waiting ${mins} min · ${who}`, fields, once: true,
    link: { label: "Open chat", url: `${brand().origin.replace(/\/$/, "")}${chatUrl(phone)}` } });
  await query("INSERT INTO wa_alert_log (phone, name, body, kind, sent_to) VALUES ($1, $2, $3, 'email', $4)", [phone, who, waiting.at(-1) ?? null, ok ? 1 : 0]);
}
