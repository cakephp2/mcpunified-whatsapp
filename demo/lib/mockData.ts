// The invented world of the demo: Northwind's customers, their WhatsApp chats, the templates, the AI agents and their rules,
// the campaigns and automations. Everything here is made up: the names are drawn from small lists by a seeded generator, the
// phone numbers sit in fictional ranges (+1 202 555 01xx, +44 7700 900xxx, <code> 5550 1xx…), every email is @example.com and
// every link goes to example.com (or to a YouTube id that doesn't exist).
// Times are counted back from the moment the data is built, so the demo always looks like "today".
import { deflateSync } from "node:zlib";
import type { CampaignView, AutomationView, ContactMove, Health, MktSettings, RecipientRow, WaMessage, WaTpl } from "mcpunified-whatsapp/server";
import type { AiSettings } from "../../src/server/whatsappAi";
import {
  DEFAULT_SEND_SETTINGS, WELCOME_USE, fillVars, varCount, zonesFor,
  type Agent, type MoveDef, type Person, type Rule,
} from "mcpunified-whatsapp/core";

export const BRAND = "Northwind";
/** Where the stored files are served (the handlers' GET …/file/<name>). */
export const MEDIA_PATH = "/api/wa/file";
/** The public origin written in front of a stored file's path (a template's sample link must be https). */
export const ORIGIN = (process.env.DEMO_ORIGIN ?? "https://demo.example.com").replace(/\/$/, "");
export const SENDER = { name: BRAND, phone: "+1 202 555 0100" };
/** The admin of the demo (app/api/wa/[...wa]/route.ts) as one of the contacts: "Send test to me" goes to this number. */
export const ADMIN = { id: "admin-1", email: "admin@example.com", phone: "12025550199" };

export const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

// ── Types of what is kept ────────────────────────────────────────────────────────────────────────────────────────────────────
export type Chat = { phone: string; /** Their WhatsApp profile name. */ name: string | null; unread: number; aiOff: boolean; aiPausedUntil: string | null; messages: WaMessage[] };
export type Send = RecipientRow & { campaignId: number | null; automationId: number | null; run: number; accountId: string | null; /** Sent during this session: its ticks still move. */ live?: boolean };
export type Camp = Omit<CampaignView, "stats" | "rehearsalStats"> & { /** Confirmed in this session: it finishes after a few reads. */ fast: boolean; lastTick: number };
export type Auto = Omit<AutomationView, "stats" | "rehearsalStats">;
export type Extra = { plan: "Starter" | "Growth" | "Scale"; annual: boolean; tickets: number; move: ContactMove | null; ticket?: string };
export type WelcomePicked = { id: string; name: string; language: string; headerFormat: string | null; mediaUrl: string | null; by: string | null; at: string };
export type State = {
  seededAt: number; seq: number;
  chats: Map<string, Chat>; stopped: Set<string>; /** Message id → when the admin sent it (its ticks move for a few seconds). */ fresh: Map<string, number>;
  people: Person[]; extra: Map<string, Extra>;
  templates: WaTpl[]; /** Submitted in this session → when. */ submitted: Map<string, number>; welcome: { en: WelcomePicked | null; ar: WelcomePicked | null };
  settings: MktSettings; health: Health;
  ai: AiSettings; agents: Agent[]; agentStats: Map<number, { answers7d: number; chats7d: number; replies24h: number; handovers7d: number; left: { why: string; n: number }[] }>; rules: Rule[];
  campaigns: Camp[]; automations: Auto[]; sends: Send[];
  media: Map<string, { data: Buffer; mime: string }>;
  alerts: { firstPing: number | null; fired: boolean };
};

// ── A seeded generator: the same world on every start ────────────────────────────────────────────────────────────────────────
function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ── Files: drawn here, no asset on disk ──────────────────────────────────────────────────────────────────────────────────────
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** A PNG from a function of each pixel. */
export function png(w: number, h: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = pixel(x, y), i = y * (w * 3 + 1) + 1 + x * 3; raw[i] = r; raw[i + 1] = g; raw[i + 2] = b; }
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type, "latin1"), data]), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
const mix = (a: number[], b: number[], t: number): [number, number, number] => [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * Math.min(1, Math.max(0, t)))) as [number, number, number];
/** The picture of the "spring offer" template: the brand blue, a lighter band and a pale disc. */
const offerPicture = () => png(640, 360, (x, y) => {
  const d = Math.hypot(x - 470, y - 150);
  if (d < 86) return [247, 232, 180];
  if (d < 96) return [255, 255, 255];
  const band = Math.abs(x + y * 1.4 - 520) < 46;
  return mix([31, 78, 121], band ? [120, 178, 214] : [58, 124, 165], y / 360);
});
/** The still picture of a voice note played as a video: a dark card, the voice drawn as bars. */
export const voicePoster = (seed = 7) => {
  const rnd = mulberry(seed), bars = Array.from({ length: 44 }, (_, i) => 10 + Math.round(rnd() * 46 * (0.45 + 0.55 * Math.sin((i / 43) * Math.PI))));
  return png(640, 360, (x, y) => {
    if (Math.hypot(x - 320, y - 110) < 34) return [255, 255, 255];
    const i = Math.floor((x - 144) / 8);
    if (x >= 144 && i < bars.length && (x - 144) % 8 < 4 && Math.abs(y - 236) < bars[i]! / 2) return [214, 228, 240];
    return mix([19, 48, 76], [31, 78, 121], y / 360);
  });
};
/** Not a film: the first boxes of an MP4 file (ftyp + free), so what reads the header sees a video file. */
export const MP4_STUB = Buffer.from("AAAAGGZ0eXBpc29tAAACAGlzb21pc28yAAAACGZyZWU=", "base64");
const pdf = (line: string) => {
  const stream = `BT /F1 20 Tf 72 720 Td (${line}) Tj ET`;
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let out = "%PDF-1.4\n"; const at: number[] = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
};
const fileId = (n: number) => `${"0".repeat(29)}d${String(n).padStart(2, "0")}`;
export const FILES = { offer: `${fileId(1)}.png`, voice: `${fileId(2)}.mp4`, voicePoster: `${fileId(2)}.jpg`, tour: `${fileId(3)}.mp4`, invoice: `${fileId(4)}.pdf` };

// ── People ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Land = { code: string; locale: string; phone: (n: number) => string; first: string[]; last: string[] };
const p2 = (n: number) => String(n % 100).padStart(2, "0");
const LANDS: Land[] = [
  { code: "US", locale: "en", phone: (n) => `120255501${p2(n)}`, first: ["Emily", "Jacob", "Ava", "Ethan", "Mia", "Noah"], last: ["Carter", "Hayes", "Brooks", "Reed", "Foster", "Ellis"] },
  { code: "GB", locale: "en", phone: (n) => `447700900${String(n % 1000).padStart(3, "0")}`, first: ["Oliver", "Amelia", "Harry", "Isla", "George", "Freya"], last: ["Bennett", "Wright", "Hughes", "Walker", "Shaw", "Palmer"] },
  { code: "FR", locale: "fr", phone: (n) => `336555501${p2(n)}`, first: ["Camille", "Julien", "Léa", "Hugo", "Manon", "Théo"], last: ["Laurent", "Moreau", "Girard", "Lefèvre", "Mercier", "Blanc"] },
  { code: "DE", locale: "de", phone: (n) => `49151555501${p2(n)}`, first: ["Lukas", "Hannah", "Jonas", "Lea", "Felix", "Marie"], last: ["Becker", "Hoffmann", "Schäfer", "Koch", "Richter", "Wolf"] },
  { code: "SA", locale: "ar", phone: (n) => `9665555501${p2(n)}`, first: ["Noura", "Faisal", "Reem", "Saad", "Lama", "Turki"], last: ["Al-Harbi", "Al-Otaibi", "Al-Qahtani", "Al-Dosari", "Al-Shehri", "Al-Zahrani"] },
  { code: "AE", locale: "ar", phone: (n) => `9715555501${p2(n)}`, first: ["Khalid", "Maryam", "Omar", "Hessa", "Rashid", "Salma"], last: ["Mansour", "Al-Mazrouei", "Al-Suwaidi", "Al-Ketbi", "Al-Nuaimi", "Al-Hammadi"] },
  { code: "EG", locale: "ar", phone: (n) => `2010055501${p2(n)}`, first: ["Mona", "Karim", "Yasmin", "Tarek", "Dina", "Hany"], last: ["Abdelrahman", "Fawzy", "Mostafa", "Helmy", "Sabry", "Naguib"] },
  { code: "BR", locale: "pt", phone: (n) => `55119555501${p2(n)}`, first: ["Rafael", "Beatriz", "Thiago", "Larissa", "Bruno", "Camila"], last: ["Costa", "Almeida", "Ribeiro", "Cardoso", "Teixeira", "Barros"] },
  { code: "IN", locale: "en", phone: (n) => `919555501${String(n % 1000).padStart(3, "0")}`, first: ["Priya", "Arjun", "Ananya", "Rohan", "Kavya", "Vikram"], last: ["Nair", "Mehta", "Iyer", "Kapoor", "Reddy", "Joshi"] },
  { code: "MA", locale: "fr", phone: (n) => `2126555501${p2(n)}`, first: ["Yassine", "Salma", "Mehdi", "Imane", "Anas", "Hajar"], last: ["El Idrissi", "Bennani", "Tazi", "Alaoui", "Berrada", "Chraibi"] },
  { code: "KW", locale: "ar", phone: (n) => `965555501${p2(n)}`, first: ["Abdullah", "Dalal", "Yousef", "Shaikha"], last: ["Al-Mutairi", "Al-Enezi", "Al-Rashidi", "Al-Ajmi"] },
  { code: "QA", locale: "ar", phone: (n) => `974555501${p2(n)}`, first: ["Hamad", "Aisha", "Jassim", "Moza"], last: ["Al-Kuwari", "Al-Marri", "Al-Naimi", "Al-Sulaiti"] },
];
const land = (code: string) => LANDS.find((l) => l.code === code)!;
const TRADES = ["Studio", "Trading", "Logistics", "Dental", "Travel", "Fitness", "Bakery", "Consulting", "Motors", "Academy", "Foods", "Design"];
const SOURCES = ["facebook", "google", "instagram", "direct", null, "tiktok", "whatsapp", "bing", "google", "facebook"];
const PARTNERS = [{ id: "00000000-0000-4000-8000-000000000001", name: "Sample Agency" }, { id: "00000000-0000-4000-8000-000000000002", name: "Example Partners" }];
const slug = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** The contacts who also have a chat: [country, suffix of the number, name, trade, plan, days since sign-up]. */
const KNOWN: [string, number, string, string, Extra["plan"], number][] = [
  ["US", 43, "Emily Carter", "Interiors", "Growth", 212], ["GB", 152, "Oliver Bennett", "Cycles", "Starter", 96], ["FR", 27, "Camille Laurent", "Atelier", "Growth", 11],
  ["SA", 18, "Noura Al-Harbi", "Boutique", "Scale", 340], ["AE", 62, "Khalid Mansour", "Trading", "Scale", 401], ["EG", 39, "Mona Abdelrahman", "Pharmacy", "Starter", 3],
  ["IN", 204, "Priya Nair", "Tutoring", "Starter", 5], ["BR", 71, "Rafael Costa", "Coffee", "Growth", 150], ["MA", 48, "Yassine El Idrissi", "Conseil", "Starter", 58],
  ["DE", 34, "Lukas Becker", "Werkstatt", "Growth", 77], ["GB", 118, "Hannah Wright", "Florist", "Starter", 264], ["FR", 93, "Julien Moreau", "Vélos", "Growth", 189],
  ["SA", 76, "Faisal Al-Otaibi", "Logistics", "Growth", 352],
];
/** A stranger writes too: this number is nobody's. */
export const UNKNOWN_PHONE = "12025550187";

function buildPeople(now: number): { people: Person[]; extra: Map<string, Extra> } {
  const rnd = mulberry(20_261_206), people: Person[] = [], extra = new Map<string, Extra>();
  const used = new Set<string>([UNKNOWN_PHONE, ADMIN.phone, SENDER.phone.replace(/\D/g, "")]), next = new Map<string, number>();
  const add = (o: { code: string; name: string; trade: string; phone: string | null; plan: Extra["plan"]; days: number; flags?: Partial<Person>; email?: string }) => {
    const l = land(o.code), id = o.flags?.accountId ?? `cus_${String(people.length + 1001)}`, first = o.name.split(" ")[0]!, family = o.name.split(" ").slice(1).join(" ").replace(/^(Al-|El )/, "");
    const shop = `${family} ${o.trade}`, created = now - o.days * DAY - Math.floor(rnd() * 20) * HOUR;
    const orders = o.days < 4 ? 0 : Math.floor(rnd() * Math.min(60, o.days / 3)), orders30d = Math.min(orders, Math.floor(rnd() * 9)), price = { Starter: 19, Growth: 49, Scale: 129 }[o.plan];
    const months = Math.max(0, Math.floor(o.days / 30)), paid = o.days < 14 && rnd() < 0.5 ? 0 : price * Math.max(1, months);
    const partner = people.length % 8 === 6 ? PARTNERS[people.length % 16 === 6 ? 0 : 1]! : null;
    const lastOrder = orders ? now - Math.floor(rnd() * Math.min(40, o.days)) * DAY - 3 * HOUR : null;
    people.push({
      accountId: id, email: o.email ?? `${slug(o.name).replace(/-/g, ".")}@example.com`, firstName: first, name: o.name, phone: o.phone, createdAt: iso(created), locale: l.locale,
      suspended: false, team: false, duplicate: false, stopped: false, partnerId: partner?.id ?? null, partnerName: partner?.name ?? null, source: partner ? null : SOURCES[Math.floor(rnd() * SOURCES.length)] ?? null,
      lastSeenAt: iso(now - Math.floor(rnd() * Math.min(45, o.days + 1)) * DAY - Math.floor(rnd() * 20) * HOUR),
      stores: 1, firstStoreAt: iso(created + 2 * HOUR), shopName: shop, shopHandle: slug(shop), shopHost: `${slug(shop)}.example.com`, shopCountry: o.code, shopTz: null,
      products: 3 + Math.floor(rnd() * 80), firstProductAt: iso(created + 5 * HOUR), live: o.days > 2,
      orders, orders30d, firstOrderAt: orders ? iso(Math.min(now - DAY, created + 3 * DAY)) : null, lastOrderAt: lastOrder ? iso(lastOrder) : null, revenueUsd: orders * (40 + Math.floor(rnd() * 160)),
      lockedOrders: 0, ordersMonth: Math.min(orders30d, 6), balance: Math.floor(rnd() * 400), paidUsd: paid,
      phoneCountry: o.phone ? o.code : null, country: o.code, zones: zonesFor(o.phone ? o.code : null, o.code, null), lastInAt: null, lastOutAt: null, sent24h: 0, sent7d: 0,
      ...o.flags,
    });
    extra.set(id, { plan: o.plan, annual: rnd() < 0.4, tickets: 0, move: null });
    if (o.phone) used.add(o.phone);
    return id;
  };
  for (const [code, n, name, trade, plan, days] of KNOWN) add({ code, name, trade, plan, days, phone: land(code).phone(n) });
  // The admin's own contact (team: left out of campaigns, and where "Send test to me" goes).
  add({ code: "US", name: "Northwind Admin", trade: "Team", plan: "Scale", days: 500, phone: ADMIN.phone, email: ADMIN.email, flags: { team: true, accountId: ADMIN.id } });
  const order = ["GB", "FR", "SA", "DE", "AE", "US", "EG", "IN", "BR", "MA", "KW", "GB", "FR", "QA", "SA", "DE", "AE", "IN", "EG", "US"];
  for (let i = 0; i < 47; i++) {
    const l = land(order[i % order.length]!), name = `${l.first[Math.floor(rnd() * l.first.length)]} ${l.last[Math.floor(rnd() * l.last.length)]}`;
    if (people.some((p) => p.name === name)) { rnd(); continue; }
    let n = next.get(l.code) ?? 1; while (used.has(l.phone(n))) n++; next.set(l.code, n + 1);
    const plan = (["Starter", "Starter", "Growth", "Growth", "Scale"] as const)[Math.floor(rnd() * 5)]!, days = 2 + Math.floor(rnd() * 420);
    const flags: Partial<Person> = i === 9 ? { suspended: true } : i === 12 || i === 23 || i === 31 ? { stopped: true } : i === 28 ? { team: true } : i % 9 === 4 ? { sent7d: 2, lastOutAt: iso(now - 2 * DAY) } : i % 11 === 3 ? { sent24h: 1, sent7d: 1, lastOutAt: iso(now - 5 * HOUR) } : {};
    const phone = i === 5 || i === 17 ? null : i === 20 ? people[people.length - 1]!.phone : l.phone(n);
    add({ code: l.code, name, trade: TRADES[Math.floor(rnd() * TRADES.length)]!, plan, days, phone, flags: { ...flags, ...(i === 20 ? { duplicate: true } : {}), ...(i % 5 === 1 ? { lastInAt: iso(now - (3 + i) * DAY) } : {}) } });
  }
  return { people, extra };
}

// ── Next moves ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const MOVES: readonly MoveDef[] = [
  { key: "finish_onboarding", title: "Finish onboarding" }, { key: "book_demo", title: "Book a demo" }, { key: "renew_plan", title: "Renew the plan" }, { key: "invite_team", title: "Invite the team" },
];
const MOVE: Record<string, (first: string) => ContactMove> = {
  book_demo: (n) => ({ key: "book_demo", title: "Book a demo", why: "Asked about the API twice this month and is on Growth: a 20-minute call usually settles it.", link: "https://example.com/demo",
    say: { en: `Happy to walk you through it, ${n}. You can pick a time that suits you here: https://example.com/demo`, fr: `Avec plaisir, ${n}. Choisissez le créneau qui vous convient ici : https://example.com/demo`, ar: `بكل سرور يا ${n}. اختر الوقت المناسب لك من هنا: https://example.com/demo` } }),
  renew_plan: (n) => ({ key: "renew_plan", title: "Renew the plan", why: "The annual plan ends in 9 days and auto-renew is off.", link: "https://app.example.com/billing/renew",
    say: { ar: `أهلاً ${n}، اشتراكك السنوي ينتهي خلال 9 أيام. تقدر تجدده بضغطة واحدة من هنا: https://app.example.com/billing/renew`, en: `Hi ${n}, your annual plan ends in 9 days. You can renew it in one tap here: https://app.example.com/billing/renew` } }),
  finish_onboarding: (n) => ({ key: "finish_onboarding", title: "Finish onboarding", why: "Signed up this week: the account has no imported contacts yet (step 2 of 4).", link: "https://app.example.com/start",
    say: { en: `Hi ${n}, you are two steps away from being fully set up. Pick up where you left off: https://app.example.com/start`, fr: `Bonjour ${n}, il ne vous reste que deux étapes. Reprenez ici : https://app.example.com/start`, ar: `أهلاً ${n}، باقي لك خطوتين فقط لإكمال الإعداد. كمّل من هنا: https://app.example.com/start` } }),
  invite_team: (n) => ({ key: "invite_team", title: "Invite the team", why: "Growth includes 5 seats and only 1 is used.", link: "https://app.example.com/settings/team",
    say: { fr: `${n}, votre formule comprend 5 utilisateurs. Invitez votre équipe ici : https://app.example.com/settings/team`, en: `${n}, your plan includes 5 seats. Invite your team here: https://app.example.com/settings/team` } }),
};

// ── Chats ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Line = ["c" | "y", number, string, (Partial<WaMessage> & { /** Quotes the line at this index. */ re?: number })?];
const ai = (agent: string, rule?: string): Partial<WaMessage> => ({ source: "ai", aiAgent: agent, aiRule: rule ?? null });
function thread(now: number, phone: string, lines: Line[]): WaMessage[] {
  const out: WaMessage[] = [];
  lines.forEach(([who, ago, text, x], i) => {
    const { re, ...more } = x ?? {}, quoted = re !== undefined ? out[re] : undefined;
    out.push({ id: `demo-${phone.slice(-4)}-${String(i + 1).padStart(2, "0")}`, from: who === "c" ? "customer" : "you", type: "text", text, status: who === "y" ? "read" : null, source: who === "y" ? "api" : null,
      at: iso(now - ago * MIN), replyTo: quoted ? { id: quoted.id, from: quoted.from, text: quoted.text } : null, reactions: [], ...more });
  });
  return out;
}

function buildChats(now: number, tpl: (name: string) => WaTpl): Map<string, Chat> {
  const ph = (code: string, n: number) => land(code).phone(n), chats = new Map<string, Chat>();
  const put = (phone: string, name: string | null, o: { unread?: number; aiOff?: boolean; aiPausedUntil?: string | null }, lines: Line[]) =>
    chats.set(phone, { phone, name, unread: o.unread ?? 0, aiOff: o.aiOff ?? false, aiPausedUntil: o.aiPausedUntil ?? null, messages: thread(now, phone, lines) });
  const offer = (first: string, lang: "en" | "ar" = "en") => fillVars(tpl(`spring_offer_${lang}`).message, [first, "20%"]);

  put(ph("US", 43), "Emily", { unread: 2 }, [
    ["c", 95, "Hi! We just upgraded to the Growth plan. Is the shared team inbox included?"],
    ["y", 94, "Hi Emily 👋 Yes, the shared inbox comes with Growth. You can invite teammates under *Settings > Team*.", { ...ai("Default agent"), reactions: [{ from: "customer", emoji: "🙏" }] }],
    ["c", 40, "Great. Can I also get last month's invoice as a PDF?"],
    ["y", 38, "Sure, it is waiting for you here: https://app.example.com/billing/invoices"],
    ["c", 7, "Perfect, thank you!!"],
    ["c", 6, "One more thing: could we book a quick call about the API?"],
  ]);
  put(ph("SA", 18), "نورة", { unread: 3 }, [
    ["c", 15, "السلام عليكم، كم سعر الباقة الاحترافية؟"],
    ["y", 14, "وعليكم السلام نورة 🌟 الباقة الاحترافية بـ 49 دولار شهرياً وتشمل كل المزايا. كل التفاصيل هنا:\nhttps://example.com/pricing", ai("Gulf", "Pricing question")],
    ["c", 5, "ممتاز"],
    ["c", 4, "هل يوجد خصم على الاشتراك السنوي؟"],
    ["c", 3, "🙏🙏"],
  ]);
  put(UNKNOWN_PHONE, "Alex", { unread: 1 }, [
    ["c", 18, "Hi, is this Northwind support? I found this number on your website."],
  ]);
  put(ph("FR", 27), "Camille L.", { unread: 1, aiPausedUntil: iso(now + 12 * MIN) }, [
    ["c", 70, "Bonjour, est-ce que je peux changer de formule en cours de mois ?"],
    ["y", 69, "Bonjour Camille ! Oui, à tout moment : *Paramètres > Abonnement*. La différence est calculée au prorata.", ai("Europe")],
    ["c", 30, "Super, merci. Et pour ajouter un deuxième utilisateur ?"],
    ["y", 28, "C'est dans *Paramètres > Équipe*, bouton « Inviter ». Le guide pas à pas : https://help.example.com/fr/equipe", { status: "delivered" }],
    ["c", 25, "Merci beaucoup 🙏"],
  ]);
  put(ph("AE", 62), "Khalid Mansour", { aiOff: true }, [
    ["c", 300, "Hello, I need the tax invoice for March please"],
    ["y", 290, "Hi Khalid, it is in your inbox now ✅"],
    ["c", 55, "Received, thanks. شكراً جزيلاً"],
    ["y", 50, "العفو! 😊", { status: "delivered", reactions: [{ from: "customer", emoji: "👍" }] }],
  ]);
  put(ph("SA", 76), "Faisal", {}, [
    ["c", 80, "متى ينتهي اشتراكي؟"],
    ["y", 75, "اشتراكك ينتهي يوم 30 من هذا الشهر. تحب نجدده لك؟", { re: 0 }],
    ["c", 62, "نعم لو سمحت", { re: 1 }],
    ["y", 60, "تم ✅ راح يوصلك الإيصال على الإيميل.", { status: "delivered" }],
  ]);
  put(ph("GB", 152), "Oliver B", {}, [
    ["c", 180, "Morning! My order still says *processing*. Any update?"],
    ["y", 179, "Good morning Oliver. Your last order left our warehouse yesterday. You can follow it here:\nhttps://app.example.com/orders", ai("Europe", "Order status")],
    ["c", 125, "Brilliant, cheers"],
    ["y", 120, "You're welcome! Anything else, just reply here.", { re: 2, reactions: [{ from: "customer", emoji: "❤️" }] }],
  ]);
  put(ph("EG", 39), "منى", {}, [
    ["y", 3 * 1440 + 20, fillVars(tpl("account_active_ar").message, ["منى", "mona.abdelrahman@example.com"]), { type: "template", source: "flow" }],
    ["c", 310, "ازاي أضيف موظف جديد على الحساب؟"],
    ["y", 309, "أهلاً منى! من *الإعدادات > الفريق* اضغطي «دعوة» واكتبي الإيميل. لو الدعوة ما وصلتش قوليلي 🙂", ai("Default agent")],
    ["c", 300, "تمام شكراً"],
  ]);
  put(ph("IN", 204), "Priya", {}, [
    ["c", 560, "Hi, do you have a video that shows how to import contacts?"],
    ["y", 559, "Here is a 90-second walkthrough:\nhttps://www.youtube.com/watch?v=DEMOtour001", ai("Default agent", "Product tour video")],
    ["c", 545, "That's exactly what I needed 🙌"],
    ["c", 544, "👍"],
  ]);
  put(ph("MA", 48), "Yassine", {}, [
    ["c", 5800, "Bonjour, vous avez une offre pour les équipes de 10 personnes ?"],
    ["y", 5790, "Bonjour Yassine, oui : la formule Équipe. Je vous prépare un devis aujourd'hui."],
    ["c", 5760, "Parfait, merci !"],
    ["y", 1500, offer("Yassine"), { type: "template", source: "campaign", status: "delivered" }],
  ]);
  put(ph("FR", 93), "Julien Moreau", {}, [
    ["c", 8700, "Bonjour, ma commande est-elle partie ?"],
    ["y", 8690, "Bonjour Julien, elle part demain matin 📦"],
    ["y", 1440, fillVars(tpl("order_shipped_en").message, ["Julien", "NW-10482", "Friday"]), { type: "template" }],
  ]);
  put(ph("BR", 71), "Rafa Costa", {}, [
    ["c", 3700, "Hi! The export to CSV is not working for me."],
    ["y", 3690, "Thanks Rafael, we found the cause and fixed it. Could you try again?"],
    ["c", 3650, "Works now 👌"],
    ["y", 3640, "Great! Have a nice weekend."],
  ]);
  put(ph("DE", 34), "Lukas", {}, [
    ["c", 4400, "Hello, can I pay by bank transfer instead of card?"],
    ["y", 4399, "Hello Lukas, yes. Choose *Bank transfer* at checkout or under *Settings > Billing*. The invoice arrives by email.", ai("Europe")],
    ["c", 4390, "Danke!"],
  ]);
  put(ph("GB", 118), "Hannah W.", {}, [
    ["y", 2900, offer("Hannah"), { type: "template", source: "campaign" }],
    ["c", 2890, "Stop messages"],
  ]);
  return chats;
}

// ── Templates ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const STATUS_WORD: Record<string, string> = { PENDING: "still in review", REJECTED: "rejected", PAUSED: "paused by WhatsApp", DISABLED: "disabled by WhatsApp" };
/** Why a campaign or an automation can't send a template (the engine's own wording). */
export const blockedWhy = (t: { category: string; status: string; reason: string | null }) =>
  t.category === "AUTHENTICATION" ? "Authentication templates carry one-time codes: they are sent by the feature that makes the code."
    : t.status !== "APPROVED" ? `It is ${STATUS_WORD[t.status] ?? t.status.toLowerCase()}${t.reason ? `: ${t.reason}` : ""}.` : null;
export const tplId = (n: number) => `nwt${String(1_000_000_000 + n)}`;
type Btn = WaTpl["buttons"][number];
const quick = (label: string, id: string): Btn => ({ type: "QUICK_REPLY", label, id, url: null, phone: null });
const link = (label: string, url: string): Btn => ({ type: "URL", label, id: null, url, phone: null });

function buildTemplates(now: number): WaTpl[] {
  let n = 0;
  const file = (name: string) => `${ORIGIN}${MEDIA_PATH}/${name}`;
  const t = (name: string, language: string, category: string, status: string, message: string, o: { header?: WaTpl["header"]; footer?: string; buttons?: Btn[]; examples?: string[]; reason?: string; system?: string; days: number }): WaTpl => {
    const variables = varCount(message), reason = o.reason ?? null, at = iso(now - o.days * DAY - 3 * HOUR);
    return { id: tplId(++n), name, language, category, status, reason, header: o.header ?? null, message, footer: o.footer ?? null, buttons: o.buttons ?? [], variables, examples: o.examples ?? [],
      slots: Array.from({ length: variables }, (_, i) => ({ kind: "body" as const, n: i + 1, label: `{{${i + 1}}}` })), source: null, createdAt: at, updatedAt: at, system: o.system ?? null, blocked: blockedWhy({ category, status, reason }), welcome: null };
  };
  return [
    t("welcome_voice_en", "en", "UTILITY", "APPROVED", "Hello {{1}}, welcome to Northwind! Your account {{2}} is set up.\n\nTap the video above to hear a short hello from our customer team 🎧\nAnswer here whenever you have a question.",
      { header: { format: "VIDEO", text: null, mediaUrl: file(FILES.voice), voice: { seconds: 14, size: 262_144, poster: `${MEDIA_PATH}/${FILES.voicePoster}` } }, examples: ["Emily", "emily@example.com"], days: 9 }),
    t("spring_offer_en", "en", "MARKETING", "APPROVED", "Hi {{1}}, spring is here 🌱\n\nUntil Sunday, every annual plan is {{2}} off. Your team keeps everything it has today, for less.",
      { header: { format: "IMAGE", text: null, mediaUrl: file(FILES.offer) }, footer: "You get this because you are a Northwind customer.", buttons: [quick("Stop messages", "stop"), link("See the offer", "https://example.com/spring")], examples: ["Emily", "20%"], days: 16 }),
    t("spring_offer_ar", "ar", "MARKETING", "APPROVED", "مرحباً {{1}}، حلّ الربيع 🌱\n\nحتى يوم الأحد، خصم {{2}} على كل الباقات السنوية. فريقك يحتفظ بكل مزاياه الحالية بسعر أقل.",
      { header: { format: "IMAGE", text: null, mediaUrl: file(FILES.offer) }, footer: "تصلك هذه الرسالة لأنك من عملاء Northwind.", buttons: [quick("إيقاف الرسائل", "stop"), link("شاهد العرض", "https://example.com/spring")], examples: ["نورة", "20%"], days: 16 }),
    t("product_tour_en", "en", "MARKETING", "APPROVED", "Hi {{1}}, here is a 90-second tour of what is new in Northwind this month 🎬\n\nReply to this message if you would like a walkthrough with our team.",
      { header: { format: "VIDEO", text: null, mediaUrl: file(FILES.tour) }, buttons: [quick("Book a walkthrough", "walkthrough"), quick("Stop messages", "stop")], examples: ["Oliver"], days: 31 }),
    t("order_shipped_en", "en", "UTILITY", "APPROVED", "Hi {{1}}, order {{2}} left our warehouse today and should arrive by {{3}}.\n\nYou can follow it from your account at any time.",
      { header: { format: "TEXT", text: "Your order is on its way", mediaUrl: null }, buttons: [link("Track the order", "https://app.example.com/orders")], examples: ["Oliver", "NW-10482", "Friday"], days: 74 }),
    t("invoice_ready_en", "en", "UTILITY", "APPROVED", "Hi {{1}}, your invoice for {{2}} is attached.\n\nYou will also find it under Settings > Billing in your account.",
      { header: { format: "DOCUMENT", text: null, mediaUrl: file(FILES.invoice) }, examples: ["Khalid", "March"], days: 58 }),
    t("renewal_reminder_en", "en", "UTILITY", "PENDING", "Hi {{1}}, your Northwind plan renews on {{2}}.\n\nNothing to do if your payment details are up to date. You can check them under Settings > Billing.",
      { examples: ["Faisal", "30 April"], days: 0.4 }),
    t("renewal_reminder_ar", "ar", "UTILITY", "PENDING", "مرحباً {{1}}، يتجدد اشتراكك في Northwind يوم {{2}}.\n\nلا حاجة لأي إجراء إذا كانت بيانات الدفع محدثة. يمكنك مراجعتها من الإعدادات > الفواتير.",
      { examples: ["فيصل", "30 أبريل"], days: 0.4 }),
    t("flash_sale_en", "en", "MARKETING", "REJECTED", "Hi {{1}}! Today only: upgrade now and win a free year of Northwind 🎁", { reason: "The text promises a prize. Rewrite it without the prize and submit it again.", examples: ["Emily"], days: 6 }),
    t("account_active_en", "en", "UTILITY", "APPROVED", "Welcome {{1}}! Your Northwind account ({{2}}) is ready.\n\nWe use this WhatsApp number for your order updates and for support. Write to us here any time.",
      { examples: ["Emily", "emily@example.com"], system: WELCOME_USE, days: 240 }),
    t("account_active_ar", "ar", "UTILITY", "APPROVED", "أهلاً {{1}}! حسابك في Northwind ({{2}}) جاهز.\n\nنستخدم هذا الرقم على واتساب لتحديثات طلباتك وللدعم. راسلنا هنا في أي وقت.",
      { examples: ["نورة", "noura@example.com"], system: WELCOME_USE, days: 240 }),
    t("ticket_update_en", "en", "UTILITY", "APPROVED", "Hi {{1}}, your support ticket {{2}} has a new reply from our team.\n\nOpen your account to read it and answer.",
      { buttons: [link("Open the ticket", "https://app.example.com/support")], examples: ["Rafael", "T-2291"], system: "support ticket updates", days: 130 }),
    t("signin_code_en", "en", "AUTHENTICATION", "APPROVED", "{{1}} is your verification code. For your security, do not share this code.", { examples: ["481 207"], system: "sign-in codes", days: 240 }),
  ];
}

// ── AI agents and reply rules ────────────────────────────────────────────────────────────────────────────────────────────────
const GULF = `You answer WhatsApp messages for Northwind, for customers in Saudi Arabia, the United Arab Emirates, Kuwait and Qatar.

Language: most people write Gulf Arabic, some English. Answer in the language and the dialect of their last message; never switch to formal Arabic when they write as they speak. Greet back first when they greet ("وعليكم السلام").

Prices: give them in US dollars as on the sheet, and say that the invoice can show SAR or AED. VAT invoices are under Settings > Billing.

Hours: the team in Riyadh works Sunday to Thursday. On Friday and Saturday say that a teammate will reply on Sunday morning when you can't solve it yourself.

- Solve it first with the steps from the sheet, in short numbered lines.
- A refund, a blocked account or "I want a person": say a teammate will reply here soon.`;
const EUROPE = `You answer WhatsApp messages for Northwind, for customers in France, Germany and the United Kingdom.

Language: French to people who write French (vouvoiement, unless they say "tu" first), German to people who write German (Sie), English otherwise. Keep it short and polite; one emoji at most.

Prices: in euros or pounds as on the sheet, VAT included. Bank transfer (SEPA) is offered at checkout.

Privacy: when they ask what we keep about them or want their data removed, say the team will handle it and hand over.

- Solve it first with the steps from the sheet, in short numbered lines.
- A refund, a contract question or "I want a person": say a teammate will reply here soon.`;

function buildAi(now: number) {
  const at = iso(now - 6 * DAY);
  const agents: Agent[] = [
    { id: 1, name: "Default agent", emoji: null, isDefault: true, countries: [], instructions: null, filters: {}, teamPauseMin: 30, maxPerHour: 4, enabled: true, updatedBy: ADMIN.email, updatedAt: iso(now - 40 * DAY) },
    { id: 2, name: "Gulf", emoji: "🌙", isDefault: false, countries: ["AE", "KW", "QA", "SA"], instructions: GULF, filters: { languages: ["ar", "en"], handover: ["refund", "speak to a person", "استرجاع المبلغ"] }, teamPauseMin: 45, maxPerHour: 6, enabled: true, updatedBy: ADMIN.email, updatedAt: at },
    { id: 3, name: "Europe", emoji: "🇪🇺", isDefault: false, countries: ["DE", "FR", "GB"], instructions: EUROPE, filters: { who: "merchants", hours: { mode: "office", from: 420, to: 1320, days: [1, 2, 3, 4, 5, 6, 7], tz: "Europe/Paris" }, handover: ["remboursement", "refund", "Kündigung"] },
      teamPauseMin: 30, maxPerHour: 4, enabled: true, updatedBy: ADMIN.email, updatedAt: iso(now - 2 * DAY) },
  ];
  const agentStats: State["agentStats"] = new Map([
    [1, { answers7d: 128, chats7d: 61, replies24h: 19, handovers7d: 7, left: [{ why: "team", n: 14 }, { why: "chat_off", n: 6 }, { why: "skip", n: 5 }, { why: "window", n: 2 }] }],
    [2, { answers7d: 86, chats7d: 34, replies24h: 12, handovers7d: 4, left: [{ why: "team", n: 9 }, { why: "language", n: 3 }, { why: "cap", n: 1 }] }],
    [3, { answers7d: 73, chats7d: 29, replies24h: 8, handovers7d: 5, left: [{ why: "hours", n: 11 }, { why: "not_merchant", n: 8 }, { why: "team", n: 6 }] }],
  ]);
  const r = (id: number, name: string, agentId: number | null, when: Rule["when"], reply: Rule["reply"], o: { uses: number; usedH: number | null; once?: boolean; handover?: boolean; move?: string; off?: boolean }): Rule =>
    ({ id, agentId, name, when, reply, once: o.once ?? false, handover: o.handover ?? false, move: o.move ?? null, position: id, enabled: !o.off, uses: o.uses, lastUsedAt: o.usedH === null ? null : iso(now - o.usedH * HOUR), updatedAt: iso(now - (id + 2) * DAY) });
  const rules: Rule[] = [
    r(1, "Pricing question", null, { kind: "asks", topic: "prices, plans or what a plan costs", examples: ["How much is the Growth plan?", "كم سعر الباقة؟", "C'est combien par mois ?"] },
      { mode: "ai", parts: [{ kind: "link", url: "https://example.com/pricing", text: "All plans and prices:" }], variants: { ar: [{ kind: "link", url: "https://example.com/pricing", text: "كل الباقات والأسعار:" }] } }, { uses: 41, usedH: 0.25 }),
    r(2, "Order status", 3, { kind: "contains", words: ["order status", "where is my order", "tracking", "processing", "ma commande", "Bestellung"] },
      { mode: "fixed", parts: [{ kind: "text", text: "Your orders and where each one is, live:" }, { kind: "link", url: "https://app.example.com/orders", text: "" }] }, { uses: 27, usedH: 3 }),
    r(3, "Product tour video", null, { kind: "asks", topic: "a video or tutorial that shows how the product works", examples: ["Do you have a video?", "Is there a tutorial?", "في فيديو شرح؟"] },
      { mode: "fixed", parts: [{ kind: "link", url: "https://www.youtube.com/watch?v=DEMOtour001", text: "Here is a 90-second walkthrough:", title: "Northwind in 90 seconds" }] }, { uses: 18, usedH: 9 }),
    r(4, "Book a demo", null, { kind: "contains", words: ["demo", "book a call", "quick call", "meeting", "rendez-vous", "موعد"] },
      { mode: "ai", parts: [{ kind: "link", url: "https://example.com/demo", text: "Pick a time that suits you:" }] }, { uses: 12, usedH: 26, once: true, move: "book_demo" }),
    r(5, "Refund request", null, { kind: "contains", words: ["refund", "money back", "remboursement", "استرجاع"] },
      { mode: "fixed", parts: [{ kind: "text", text: "I am passing this to a teammate who can look at your payment. They will reply here shortly." }], variants: { ar: [{ kind: "text", text: "سأحوّل طلبك لأحد الزملاء لمراجعة عملية الدفع، وسيرد عليك هنا قريباً." }] } },
      { uses: 6, usedH: 50, handover: true }),
    r(6, "First hello", null, { kind: "first_message" },
      { mode: "ai", parts: [{ kind: "text", text: "By the way, our help centre answers most questions in a minute: https://help.example.com" }] }, { uses: 0, usedH: null, once: true, off: true }),
  ];
  const settings: AiSettings = { enabled: true, since: iso(now - 40 * DAY), updatedBy: ADMIN.email, updatedAt: iso(now - 40 * DAY) };
  return { agents, agentStats, rules, settings };
}

// ── Campaigns, automations and their recipients ──────────────────────────────────────────────────────────────────────────────
type Target = { phone: string; name: string; accountId: string | null; lang: string };
/** Invented recipients beyond the contact list, so the results look like a business with a few hundred customers. */
function crowd(seed: number, n: number, codes: string[]): Target[] {
  const rnd = mulberry(seed), out: Target[] = [], at = new Map<string, number>();
  for (let i = 0; out.length < n; i++) {
    const l = land(codes[i % codes.length]!), k = (at.get(l.code) ?? 0) + 1; at.set(l.code, k);
    out.push({ phone: l.phone(k + 10), name: `${l.first[Math.floor(rnd() * l.first.length)]} ${l.last[Math.floor(rnd() * l.last.length)]}`, accountId: null, lang: l.locale === "ar" ? "ar" : "en" });
  }
  return out;
}

function buildSending(now: number, people: Person[], tpl: (name: string) => WaTpl) {
  const sends: Send[] = []; let id = 5000;
  const ref = (name: string) => { const t = tpl(name); return { id: t.id, name: t.name, lang: t.language, category: t.category }; };
  const alt = (name: string) => { const t = tpl(name); return { [t.language]: { id: t.id, name: t.name } }; };
  const first = { field: "first_name" as const, fallback: { en: "there", ar: "بك" } }, text = (v: string) => ({ field: "text" as const, text: v });
  /** One row per recipient; `fate` says what happened to the i-th one. */
  const rows = (of: { campaignId?: number; automationId?: number }, run: number, list: Target[], pick: (t: Target) => WaTpl, values: (t: Target) => string[],
    fate: (i: number) => { status: string; reason?: string; error?: string; replied?: boolean; stopped?: boolean }, from: number, span: number) => {
    list.forEach((p, i) => {
      const f = fate(i), t = pick(p), sent = ["sent", "delivered", "read", "failed"].includes(f.status), at = from + Math.round((i / Math.max(1, list.length)) * span);
      sends.push({ id: ++id, phone: p.phone, name: p.name, status: f.status, reason: f.reason ?? null, error: f.error ?? null, language: t.language, template: t.name, body: fillVars(t.message, values(p)),
        dueAt: iso(at), sentAt: sent && f.status !== "failed" ? iso(at + 4000) : null, deliveredAt: f.status === "delivered" || f.status === "read" ? iso(at + 9000) : null, readAt: f.status === "read" ? iso(at + 6 * MIN + (i % 50) * MIN) : null,
        repliedAt: f.replied ? iso(at + 20 * MIN + (i % 30) * MIN) : null, stopped: !!f.stopped, campaignId: of.campaignId ?? null, automationId: of.automationId ?? null, run, accountId: p.accountId });
    });
  };
  const fname = (t: Target) => t.name.split(" ")[0]!;
  const own = (codes: string[]): Target[] => people.filter((p) => p.phone && !p.team && !p.duplicate && !p.stopped && !p.suspended && p.phoneCountry && codes.includes(p.phoneCountry)).map((p) => ({ phone: p.phone!, name: p.name, accountId: p.accountId, lang: p.locale.slice(0, 2) }));
  const undeliverable = { status: "failed", reason: "undeliverable", error: "Message undeliverable" };
  const camp = (c: Partial<Camp> & Pick<Camp, "id" | "name" | "status" | "template">): Camp => ({
    alts: {}, audience: {}, variables: [], schedule: { mode: "now" }, limits: {}, rehearsal: false, run: 0, rehearsedAt: null, startAt: null, excluded: null, testSentAt: null, confirmedAt: null, confirmedBy: null,
    startedAt: null, finishedAt: null, pausedReason: null, createdBy: ADMIN.email, createdAt: iso(now - DAY), fast: false, lastTick: now, ...c });

  // 1 · done: the spring offer, Europe.
  const eu = [...own(["FR", "DE", "GB"]), ...crowd(11, 190, ["GB", "FR", "DE", "FR", "GB"])].slice(0, 212), euStart = now - 2 * DAY - 5 * HOUR;
  rows({ campaignId: 1 }, 0, eu, () => tpl("spring_offer_en"), (t) => [fname(t), "20%"], (i) => {
    const k = eu.length - 1 - i;
    if (k < 3) return undeliverable;
    if (k < 5) return { status: "failed", reason: "meta_limit", error: "This person already got too many marketing messages this week" };
    if (k < 8) return { status: "skipped", reason: k === 5 ? "stopped" : "contacted_recently" };
    if (k < 15) return { status: "sent" };
    if (k < 61) return { status: "delivered" };
    return { status: "read", replied: i % 7 === 3 && i < 160, stopped: i === 40 || i === 97 };
  }, euStart, 3 * HOUR);
  // 2 · sending now: the March invoices.
  const inv = crowd(23, 180, ["US", "GB", "IN", "AE", "BR", "FR", "SA", "DE"]);
  rows({ campaignId: 2 }, 0, inv, () => tpl("invoice_ready_en"), (t) => [fname(t), "March"], (i) =>
    (i >= 64 ? { status: "queued" } : i === 9 || i === 31 ? undeliverable : i < 40 ? { status: "read", replied: i % 9 === 2 } : i < 57 ? { status: "delivered" } : { status: "sent" }), now - 14 * MIN, 13 * MIN);
  for (const s of sends) if (s.campaignId === 2 && s.status === "queued") s.dueAt = iso(now - MIN);
  // 3 · scheduled: the spring offer, the Gulf, in two days.
  const gulf = [...own(["SA", "AE", "KW", "QA"]), ...crowd(37, 60, ["SA", "AE", "KW", "QA", "SA"])].slice(0, 64), gulfAt = now + 2 * DAY + 3 * HOUR;
  rows({ campaignId: 3 }, 0, gulf, (t) => tpl(t.lang === "ar" ? "spring_offer_ar" : "spring_offer_en"), (t) => [fname(t), "20%"], () => ({ status: "queued" }), gulfAt, 0);
  // 4 · cancelled half way: the webinar invite.
  const web = crowd(41, 90, ["GB", "IN", "FR", "DE", "BR", "AE"]);
  rows({ campaignId: 4 }, 0, web, () => tpl("product_tour_en"), (t) => [fname(t)], (i) => (i < 20 ? { status: "read", replied: i === 4 || i === 13 } : i < 28 ? { status: "delivered" } : i < 31 ? { status: "sent" } : { status: "cancelled", reason: "cancelled" }), now - 9 * DAY, 2 * HOUR);

  const campaigns: Camp[] = [
    camp({ id: 5, name: "April product update", status: "draft", template: ref("product_tour_en"), audience: { languages: ["en"], signupDays: { min: 14 } }, variables: [first], createdAt: iso(now - 3 * HOUR) }),
    camp({ id: 3, name: "Spring offer · Gulf", status: "scheduled", template: ref("spring_offer_en"), alts: alt("spring_offer_ar"), audience: { countries: ["SA", "AE", "KW", "QA"] }, variables: [first, text("20%")],
      schedule: { mode: "at", at: iso(gulfAt) }, startAt: iso(gulfAt), excluded: { stopped: 2, contacted_recently: 5, no_phone: 1 }, testSentAt: iso(now - 5 * HOUR), confirmedAt: iso(now - 4 * HOUR), confirmedBy: ADMIN.email, createdAt: iso(now - 6 * HOUR) }),
    camp({ id: 2, name: "March invoices", status: "sending", template: ref("invoice_ready_en"), audience: { billing: ["paid"] }, variables: [first, text("March")], schedule: { mode: "spread", hours: 2 }, startAt: iso(now - 14 * MIN),
      excluded: { stopped: 3, no_phone: 4, suspended: 1 }, testSentAt: iso(now - 40 * MIN), confirmedAt: iso(now - 15 * MIN), confirmedBy: ADMIN.email, startedAt: iso(now - 14 * MIN), createdAt: iso(now - 50 * MIN) }),
    camp({ id: 1, name: "Spring offer · Europe", status: "done", template: ref("spring_offer_en"), audience: { countries: ["FR", "DE", "GB"] }, variables: [first, text("20%")], startAt: iso(euStart), excluded: { stopped: 4, contacted_recently: 9, no_phone: 3, team: 1 },
      testSentAt: iso(euStart - 30 * MIN), confirmedAt: iso(euStart - MIN), confirmedBy: ADMIN.email, startedAt: iso(euStart), finishedAt: iso(euStart + 3 * HOUR + 4 * MIN), createdAt: iso(euStart - 2 * HOUR) }),
    camp({ id: 4, name: "Webinar invite", status: "cancelled", template: ref("product_tour_en"), audience: { seenDays: { max: 30 } }, variables: [first], startAt: iso(now - 9 * DAY), excluded: { us_marketing: 12, stopped: 2 },
      confirmedAt: iso(now - 9 * DAY - MIN), confirmedBy: ADMIN.email, startedAt: iso(now - 9 * DAY), finishedAt: iso(now - 9 * DAY + 41 * MIN), createdAt: iso(now - 9 * DAY - HOUR) }),
  ];

  // Automations.
  const tips = crowd(53, 96, ["GB", "FR", "SA", "IN", "DE", "AE", "EG", "BR"]);
  rows({ automationId: 1 }, 0, tips, () => tpl("product_tour_en"), (t) => [fname(t)], (i) =>
    (i < 3 ? undeliverable : i < 8 ? { status: "skipped", reason: i < 6 ? "contacted_recently" : "expired" } : i < 14 ? { status: "sent" } : i < 36 ? { status: "delivered" } : { status: "read", replied: i % 6 === 1 && i < 90, stopped: i === 44 }), now - 20 * DAY, 20 * DAY - 2 * HOUR);
  const back = crowd(67, 14, ["SA", "GB", "AE", "FR", "EG"]);
  rows({ automationId: 2 }, 1, back, (t) => tpl(t.lang === "ar" ? "spring_offer_ar" : "spring_offer_en"), (t) => [fname(t), "20%"], (i) => (i === 3 || i === 10 ? { status: "skipped", reason: "contacted_recently" } : { status: "sent" }), now - 26 * HOUR, 25 * HOUR);
  const bill = crowd(71, 41, ["US", "GB", "AE", "IN", "DE"]);
  rows({ automationId: 3 }, 0, bill, () => tpl("invoice_ready_en"), (t) => [fname(t), "March"], (i) => (i < 6 ? undeliverable : i < 11 ? { status: "delivered" } : { status: "read", replied: i === 20 }), now - 12 * DAY, 8 * DAY);
  const auto = (a: Partial<Auto> & Pick<Auto, "id" | "name" | "template" | "trigger">): Auto => ({
    alts: {}, audience: {}, variables: [], limits: {}, enabled: false, rehearsal: false, run: 0, enabledAt: null, enabledBy: null, pausedReason: null, lastRunAt: null, lastError: null, createdAt: iso(now - 30 * DAY), ...a });
  const automations: Auto[] = [
    auto({ id: 1, name: "Product tour · one day after sign-up", template: ref("product_tour_en"), trigger: { type: "signup", delay: 1440 }, variables: [first], limits: { maxPerDay: 40 }, enabled: true, enabledAt: iso(now - 20 * DAY), enabledBy: ADMIN.email, lastRunAt: iso(now - 2 * HOUR) }),
    auto({ id: 2, name: "Win back · quiet for 30 days", template: ref("spring_offer_en"), alts: alt("spring_offer_ar"), trigger: { type: "inactive", delay: 43_200 }, audience: { billing: ["paid"] }, variables: [first, text("20%")], enabled: true, rehearsal: true, run: 1,
      enabledAt: iso(now - 26 * HOUR), enabledBy: ADMIN.email, lastRunAt: iso(now - HOUR), createdAt: iso(now - 27 * HOUR) }),
    auto({ id: 3, name: "Invoice · right after the first order", template: ref("invoice_ready_en"), trigger: { type: "first_order", delay: 10 }, variables: [first, text("March")], enabledAt: iso(now - 12 * DAY), enabledBy: ADMIN.email,
      pausedReason: "6 of its last 20 messages failed (Message undeliverable). It was turned off so the number's quality doesn't drop.", lastRunAt: iso(now - 4 * DAY), lastError: "Message undeliverable", createdAt: iso(now - 13 * DAY) }),
  ];
  return { campaigns, automations, sends };
}

// ── Everything, built once ───────────────────────────────────────────────────────────────────────────────────────────────────
export function seed(now = Date.now()): State {
  const { people, extra } = buildPeople(now), templates = buildTemplates(now), tpl = (name: string) => templates.find((t) => t.name === name)!;
  const byName = (name: string) => people.find((p) => p.name === name)!, give = (name: string, move: string, more: Partial<Extra> = {}) => { const p = byName(name), e = extra.get(p.accountId)!; extra.set(p.accountId, { ...e, move: MOVE[move]!(p.firstName), ...more }); };
  give("Emily Carter", "book_demo"); give("Noura Al-Harbi", "renew_plan", { annual: true }); give("Faisal Al-Otaibi", "renew_plan", { annual: true });
  give("Priya Nair", "finish_onboarding"); give("Mona Abdelrahman", "finish_onboarding"); give("Camille Laurent", "invite_team");
  extra.get(byName("Rafael Costa").accountId)!.tickets = 1; extra.get(byName("Rafael Costa").accountId)!.ticket = "CSV export fails on large lists";
  extra.get(byName("Oliver Bennett").accountId)!.tickets = 1; extra.get(byName("Oliver Bennett").accountId)!.ticket = "Order shown as processing";
  const chats = buildChats(now, tpl), aiSeed = buildAi(now), sending = buildSending(now, people, tpl);
  const stopped = new Set<string>([land("GB").phone(118), ...people.filter((p) => p.stopped && p.phone).map((p) => p.phone!)]);
  const voice = tpl("welcome_voice_en"), poster = voicePoster();
  const media = new Map<string, { data: Buffer; mime: string }>([
    [FILES.offer, { data: offerPicture(), mime: "image/png" }], [FILES.voice, { data: MP4_STUB, mime: "video/mp4" }], [FILES.voicePoster, { data: poster, mime: "image/png" }],
    [FILES.tour, { data: MP4_STUB, mime: "video/mp4" }], [FILES.invoice, { data: pdf("Northwind - invoice for March (demo)"), mime: "application/pdf" }],
  ]);
  const health: Health = { at: iso(now - 2 * MIN), connected: true, quality: "GREEN", checked: 8, failed: 0, errors: [], blocking: null };
  const settings: MktSettings = { paused: false, pausedReason: null, pausedAt: null, pausedBy: null, ...DEFAULT_SEND_SETTINGS,
    rates: { "*": { MARKETING: 0.06, UTILITY: 0.02 }, GB: { MARKETING: 0.05, UTILITY: 0.02 }, FR: { MARKETING: 0.08, UTILITY: 0.03 }, DE: { MARKETING: 0.11, UTILITY: 0.05 }, SA: { MARKETING: 0.04, UTILITY: 0.01 }, AE: { MARKETING: 0.04, UTILITY: 0.01 }, IN: { MARKETING: 0.01, UTILITY: 0.002 } },
    ratesAt: iso(now - 19 * DAY), health };
  return {
    seededAt: now, seq: 0, chats, stopped, fresh: new Map(), people, extra, templates, submitted: new Map(),
    welcome: { en: { id: voice.id, name: voice.name, language: voice.language, headerFormat: "VIDEO", mediaUrl: voice.header?.mediaUrl ?? null, by: ADMIN.email, at: iso(now - 8 * DAY) }, ar: null },
    settings, health, ai: aiSeed.settings, agents: aiSeed.agents, agentStats: aiSeed.agentStats, rules: aiSeed.rules, ...sending, media, alerts: { firstPing: null, fired: false },
  };
}
