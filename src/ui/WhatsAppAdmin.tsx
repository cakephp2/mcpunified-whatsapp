"use client";
// The whole WhatsApp space, as one component: <WhatsAppAdmin config={…} />.
// It looks and behaves like WhatsApp Web, light theme: two panes at full height (chat list | conversation), WhatsApp's own colors,
// filter chips, unread green badges, bubbles with tails grouped by sender, date chips, grey/blue ticks, links that open, emoji-only
// messages bigger, a menu on each bubble (Reply · React · Copy), the contact panel on the side (their next move with a line for the
// reply box, their setup, their timeline; ./ContactPanel.tsx) with the chat's switches.
// An AI message says which agent wrote it and which reply rule fired ("AI · Europe agent · rule: Connect the pixel").
// Reply and reactions: a smiley beside the bubble opens 👍 ❤️ 😂 😮 😢 🙏 (tap your own again to remove it), quoted messages show in
// the bubble (tap → jumps to the original), reactions sit on the bubble's bottom edge. Both are WhatsApp messages: only inside the
// 24-hour window, never to a stopped number (the server checks too).
// Around the chats sits a rail of sections (a bar on top on phones): Chats is this file; Templates, AI Agent, Campaigns and Limits
// are their own files. The section and the open chat are kept in the address (?wa=templates, ?chat=<number>) unless the host gives
// its own `navigation`. The AI's on/off switch lives in the AI Agent section: the chat list's header keeps a chip that shows its
// state and opens that section.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ConfirmHost, askConfirm } from "./kit/Confirm";
import { Select } from "./kit/Select";
import {
  AlertCircle, ArrowLeft, Ban, Bot, BotOff, Check, CheckCheck, ChevronDown, Clock, Copy, Download, FileText, ListFilter, Loader2, Lock, Mail, Megaphone, MessageCircle, MessageCircleReply, PanelRight, RefreshCw, Reply, Search, SendHorizontal, ShieldCheck, SmilePlus, Store, X, ZoomIn, ZoomOut, type LucideIcon,
} from "lucide-react";
import type { ContactView } from "../server/contactContext";
import type { Health, MktSettings, Overview } from "../server/waMarketing";
import type { WaChat, WaMessage, WaTemplate } from "../server/chats";
import { OPEN_CHAT_EVENT, WaBell } from "./Alerts";
import { AiAgentSection } from "./AiAgent";
import { CampaignsSection } from "./Campaigns";
import { WaConfigProvider, useT, useWa, type WaSection, type WaUiConfig } from "./config";
import { ContactPanel } from "./ContactPanel";
import { LimitsSection, healthAdvice } from "./Limits";
import { TemplatesSection } from "./Templates";
import { Banner, Btn, C, Flag, useFmt, useToast, type ToastFn } from "./ui";

type Tab = "all" | "unread" | "reply" | "stopped";
const TABS: { id: Tab; label: string; Icon: LucideIcon }[] = [{ id: "all", label: "All", Icon: ListFilter }, { id: "unread", label: "Unread", Icon: Mail }, { id: "reply", label: "Needs reply", Icon: MessageCircleReply }, { id: "stopped", label: "Stopped", Icon: Ban }];
const inTab = (c: WaChat, t: Tab) => t === "all" ? true : t === "stopped" ? c.stopped : c.stopped ? false : t === "unread" ? c.unread > 0 : c.last?.from === "customer";

/** Days and times on the team's clock (the config's time zone), the words in the screen's language. */
function useDates() {
  const t = useT(), { tz, locale } = useFmt();
  return useMemo(() => {
    const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: tz });
    const hm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz });
    const words = (d: Date, o: Intl.DateTimeFormatOptions) => { try { return d.toLocaleDateString(locale, { ...o, timeZone: tz }); } catch { return d.toLocaleDateString("en-GB", { ...o, timeZone: tz }); } };
    const kind = (iso: string): "today" | "yesterday" | "week" | "date" => {
      const k = dayKey(iso);
      if (k === dayKey(new Date().toISOString())) return "today";
      if (k === dayKey(new Date(Date.now() - 86_400_000).toISOString())) return "yesterday";
      return Date.now() - new Date(iso).getTime() < 6 * 86_400_000 ? "week" : "date";
    };
    const dayLabel = (iso: string) => {
      const k = kind(iso), d = new Date(iso);
      return k === "today" ? t("Today") : k === "yesterday" ? t("Yesterday") : k === "week" ? words(d, { weekday: "long" }) : words(d, { day: "numeric", month: "long", year: "numeric" });
    };
    /** The chat list's time column, like WhatsApp: a time today, "Yesterday", a weekday this week, else a date. */
    const listTime = (iso: string) => {
      const k = kind(iso);
      return k === "today" ? hm(iso) : k === "date" ? new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: tz }) : dayLabel(iso);
    };
    return { dayKey, hm, dayLabel, listTime };
  }, [t, tz, locale]);
}
const pretty = (p: string) => `+${p}`;
const who = (c: WaChat) => c.merchant?.name || c.name || pretty(c.phone);
const initials = (s: string) => (s.replace(/^\+/, "").trim().split(/\s+/).slice(0, 2).map((w) => [...w][0] ?? "").join("") || "?").toUpperCase();
const firstName = (c: WaChat) => (c.merchant?.name || c.name || "").trim().split(/\s+/)[0] ?? "";
const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
// Who sent one of our messages. The package's own AI agent is "ai".
const AI_SOURCES = ["ai"];
const SOURCE: Record<string, string> = { api: "Team", agent: "Provider AI", ai: "AI", flow: "Welcome flow", campaign: "Campaign", dashboard: "Provider dashboard" };
// Avatar tints (WhatsApp's default-avatar family), picked from the number so a chat keeps its color.
const TINTS = ["#DFE5E7", "#D1F4CC", "#FFE7C2", "#D8E8FF", "#F7D9E3", "#E2DCF5"];
const tint = (p: string) => TINTS[[...p].reduce((a, ch) => a + ch.charCodeAt(0), 0) % TINTS.length]!;

/** WhatsApp's mark, drawn here so the package needs no image file from the host. */
function WaLogo({ size, className = "" }: { size: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={`shrink-0 ${className}`} fill="#25D366">
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
    </svg>
  );
}

/** Text with clickable links (http(s)://… and www.…), WhatsApp's link blue; *bold* and _italic_ like WhatsApp. */
function Rich({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /((?:https?:\/\/|www\.)[^\s<]+[^\s<.,;:!?)\]'"»”])/gi;
  let last = 0, m: RegExpExecArray | null, k = 0;
  const fmt = (s: string) => s.split(/(\*[^*\n]+\*|_[^_\n]+_)/g).map((p, i) =>
    /^\*[^*]+\*$/.test(p) ? <strong key={`${k}-${i}`}>{p.slice(1, -1)}</strong> : /^_[^_]+_$/.test(p) ? <em key={`${k}-${i}`}>{p.slice(1, -1)}</em> : <Fragment key={`${k}-${i}`}>{p}</Fragment>);
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(<Fragment key={k++}>{fmt(text.slice(last, m.index))}</Fragment>);
    const url = m[0].startsWith("http") ? m[0] : `https://${m[0]}`;
    parts.push(<a key={k++} href={url} target="_blank" rel="noreferrer noopener" dir="ltr" className="hover:underline [overflow-wrap:anywhere]" style={{ color: C.link }}>{m[0]}</a>);
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(<Fragment key={k++}>{fmt(text.slice(last))}</Fragment>);
  return <>{parts}</>;
}
/** Arabic/Hebrew text: its last line ends on the left, so the time can't float over it — it gets its own row. */
const isRtl = (t: string) => { const m = t.match(/[A-Za-z\u00C0-\u024F\u0590-\u08FF]/); return !!m && /[\u0590-\u08FF]/.test(m[0]); };
const emojiOnly = (t: string) => t.length <= 12 && /^(\p{Extended_Pictographic}|\p{Emoji_Component}|\s|‍|️)+$/u.test(t) && /\p{Extended_Pictographic}/u.test(t);

function Ticks({ m }: { m: WaMessage }) {
  const t = useT();
  if (m.from !== "you") return null;
  if (m.status === "failed") return <AlertCircle size={14} className="text-[#EA0038]" aria-label={t("Failed")} />;
  if (m.status === "read") return <CheckCheck size={16} style={{ color: C.blue }} aria-label={t("Read")} />;
  if (m.status === "delivered") return <CheckCheck size={16} style={{ color: C.sub }} aria-label={t("Delivered")} />;
  if (m.status === "sent") return <Check size={16} style={{ color: C.sub }} aria-label={t("Sent")} />;
  return <Clock size={13} style={{ color: C.sub }} aria-label={t("Sending")} />;
}

/** The contact's photo when the host has one, else initials on a tint. `onOpen`: the photo is a button that opens it big in the
 *  photo viewer. A Google profile photo is asked at the size shown (its "=s<size>" suffix); any other address is used as it is. */
const GOOGLE_PHOTO = /^https:\/\/[\w-]+\.googleusercontent\.com\//;
const photoAt = (url: string, size: number, crop = true) => (GOOGLE_PHOTO.test(url) ? url.replace(/=s\d+(-c)?$/, "") + `=s${size}${crop ? "-c" : ""}` : url);
function Avatar({ c, size = 40, onOpen }: { c: WaChat; size?: number; onOpen?: (src: string) => void }) {
  const t = useT();
  const [broken, setBroken] = useState(false);
  const photo = c.merchant?.photo && !broken ? photoAt(c.merchant.photo, size * 2) : null;
  if (photo) {
    const img = <img src={photo} alt="" width={size} height={size} referrerPolicy="no-referrer" onError={() => setBroken(true)} className={`shrink-0 rounded-full object-cover ${c.stopped ? "opacity-60 grayscale" : ""}`} style={{ width: size, height: size }} />;
    return onOpen ? (
      <button type="button" onClick={() => onOpen(photoAt(c.merchant!.photo!, 1024, false))} title={t("View photo")} aria-label={t("View {name}'s photo", { name: who(c) })}
        className="shrink-0 cursor-zoom-in rounded-full transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2" style={{ outlineColor: C.green }}>{img}</button>
    ) : img;
  }
  return (
    <span className="grid shrink-0 place-items-center rounded-full font-medium" style={{ width: size, height: size, background: c.stopped ? "#E9EDEF" : tint(c.phone), color: "#54656F", fontSize: size * 0.34 }}>
      {initials(who(c))}
    </span>
  );
}

/** WhatsApp-style photo viewer: a modal over the page (never a new tab), the contact on top, Download / Zoom / Close, Esc or the
 *  backdrop closes, a click on the photo zooms to full size. */
function PhotoViewer({ c, src, onClose }: { c: WaChat; src: string; onClose: () => void }) {
  const t = useT();
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const btn = "grid size-10 cursor-pointer place-items-center rounded-full transition hover:bg-black/5";
  return createPortal(
    <div role="dialog" aria-modal aria-label={t("{name}'s photo", { name: who(c) })} dir={t.rtl ? "rtl" : "ltr"} onClick={onClose} className="wa-root fixed inset-0 z-[95] flex flex-col bg-white/95 backdrop-blur-sm">
      <div className="flex h-[59px] shrink-0 items-center gap-3 px-4" style={{ borderBottom: `1px solid ${C.line}` }} onClick={(e) => e.stopPropagation()}>
        <Avatar c={c} size={40} />
        <span className="min-w-0 flex-1">
          <span dir="auto" className="block truncate text-[16px]" style={{ color: C.ink }}>{who(c)}</span>
          <bdi dir="ltr" className="block truncate text-[13px]" style={{ color: C.sub }}>{pretty(c.phone)}</bdi>
        </span>
        <button type="button" onClick={() => setZoom((z) => !z)} className={btn} style={{ color: "#54656F" }} title={zoom ? t("Fit to screen") : t("Zoom")} aria-label={zoom ? t("Fit to screen") : t("Zoom")}>{zoom ? <ZoomOut size={20} /> : <ZoomIn size={20} />}</button>
        <a href={src} target="_blank" rel="noreferrer" download className={btn} style={{ color: "#54656F" }} title={t("Download")} aria-label={t("Download")}><Download size={20} /></a>
        <button type="button" onClick={onClose} className={btn} style={{ color: "#54656F" }} title={t("Close")} aria-label={t("Close")}><X size={22} /></button>
      </div>
      <div className={`min-h-0 flex-1 p-6 ${zoom ? "overflow-auto" : "grid place-items-center overflow-hidden"}`}>
        <img src={src} alt="" referrerPolicy="no-referrer" onClick={(e) => { e.stopPropagation(); setZoom((z) => !z); }}
          className={zoom ? "mx-auto max-w-none cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in object-contain shadow-[0_8px_40px_rgba(11,20,26,0.18)]"} />
      </div>
    </div>,
    document.body,
  );
}

// ── The panel: the rail and the section it shows ─────────────────────────────────────────────────────────────────────────────
type Section = WaSection;
const SECTIONS: { id: Section; label: string; Icon: LucideIcon; hint: string }[] = [
  { id: "chats", label: "Chats", Icon: MessageCircle, hint: "Chats with {contacts}" }, { id: "templates", label: "Templates", Icon: FileText, hint: "Templates and their automations" },
  { id: "ai", label: "AI Agent", Icon: Bot, hint: "The AI's instructions and which chats it answers" }, { id: "campaigns", label: "Campaigns", Icon: Megaphone, hint: "Send a template to an audience" },
];
const LIMITS = { id: "limits" as Section, label: "Limits", Icon: ShieldCheck, hint: "The number's health, pace, frequency cap, pause everything" };
const isSection = (v: string | null | undefined): v is Section => v === "templates" || v === "ai" || v === "campaigns" || v === "limits" || v === "chats";

/**
 * The WhatsApp space: chats, templates, the AI agent, campaigns and limits. It fills its parent (give the parent a height).
 * `config`: where the API is mounted, the language, the brand, the time zone… (see WaUiConfig).
 */
export function WhatsAppAdmin({ config, className, style }: { config?: WaUiConfig; className?: string; style?: CSSProperties }) {
  return <WaConfigProvider config={config}><Panel className={className} style={style} /></WaConfigProvider>;
}

function Panel({ className = "", style }: { className?: string; style?: CSSProperties }) {
  const { t, api, brand, navigation, sections } = useWa();
  const toast = useToast();
  const can = useCallback((s: Section) => sections.includes(s), [sections]);
  const first: Section = sections[0] ?? "chats";
  const [section, setSectionState] = useState<Section>(first);
  const [sel, setSelState] = useState<string | null>(null);
  const selNow = useRef<string | null>(null);
  const [opened, setOpened] = useState(0);
  const [wide, setWide] = useState(false);
  const [over, setOver] = useState<Overview | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [campaignWith, setCampaignWith] = useState<string | null>(null);
  // The section and the open chat live in the address, so a reload, the back button and a shared link land on the same screen.
  // Other query parameters of the page are left alone. A host with its own router gives `navigation` instead.
  const nav = useMemo(() => navigation ?? {
    read: () => { const p = new URLSearchParams(location.search); return { section: p.get("wa") ?? undefined, chat: p.get("chat") ?? undefined }; },
    write: (next: { section: string; chat?: string | null }, push: boolean) => {
      const u = new URL(location.href);
      if (next.section === first) u.searchParams.delete("wa"); else u.searchParams.set("wa", next.section);
      if (next.chat) u.searchParams.set("chat", next.chat); else u.searchParams.delete("chat");
      if (u.href === location.href) return;
      if (push) history.pushState(null, "", u); else history.replaceState(history.state, "", u);
    },
  }, [navigation, first]);
  const go = useCallback((next: Section, push = true) => {
    setSectionState(next);
    nav.write({ section: next, chat: next === "chats" ? selNow.current : null }, push);
  }, [nav]);
  const setSel = useCallback((phone: string | null) => {
    selNow.current = phone; setSelState(phone);
    nav.write({ section: "chats", chat: phone }, false);
  }, [nav]);
  useEffect(() => {
    const read = () => {
      const r = nav.read(), chat = r.chat?.replace(/\D/g, "");
      // A push / toast / email "Open chat" lands on ?chat=<number>: always the Chats.
      if (chat && can("chats")) { setSectionState("chats"); selNow.current = chat; setSelState(chat); } else setSectionState(isSection(r.section) && can(r.section) ? r.section : first);
    };
    read();
    const open = (e: Event) => { const n = String((e as CustomEvent<string>).detail ?? "").replace(/\D/g, ""); if (n && can("chats")) { setSectionState("chats"); setSel(n); setOpened((x) => x + 1); } };
    window.addEventListener(OPEN_CHAT_EVENT, open);
    window.addEventListener("popstate", read);
    return () => { window.removeEventListener(OPEN_CHAT_EVENT, open); window.removeEventListener("popstate", read); };
  }, [nav, can, first, setSel]);
  useEffect(() => { const m = window.matchMedia("(min-width: 900px)"); const f = () => setWide(m.matches); f(); m.addEventListener("change", f); return () => m.removeEventListener("change", f); }, []);
  // What the rail and the sections share: the sending settings, what is running, the number's health.
  const loadOver = useCallback(() => api<Overview>({ action: "overview" }).then((o) => { setOver(o); setHealth((h) => o.settings.health ?? h); }).catch(() => { /* the sections show their own errors */ }), [api]);
  useEffect(() => { void loadOver(); const timer = setInterval(() => { if (!document.hidden) void loadOver(); }, 30_000); return () => clearInterval(timer); }, [loadOver]);
  useEffect(() => { if (section !== "chats" && over?.connected) api<{ health: Health }>({ action: "health" }).then((j) => setHealth(j.health)).catch(() => {}); }, [section, over?.connected, api]);
  const settings = over?.settings ?? null;
  const setSettings = useCallback((s: MktSettings) => setOver((o) => (o ? { ...o, settings: s } : o)), []);
  const dots: Partial<Record<Section, string>> = { campaigns: over && over.sendingNow > 0 ? C.unread : "", limits: health?.blocking || settings?.paused ? C.red : "" };
  // On phones a chat takes the whole screen, like WhatsApp: the bar comes back with the list.
  const bar = !(section === "chats" && sel && !wide);
  const main = SECTIONS.filter((s) => can(s.id)), limits = can("limits") ? [LIMITS] : [];

  const item = (s: (typeof SECTIONS)[number], vertical: boolean) => {
    const on = section === s.id, dot = dots[s.id];
    return (
      <button key={s.id} type="button" onClick={() => go(s.id)} aria-current={on ? "page" : undefined} title={t(s.hint, { contacts: brand.contactWordPlural })}
        className={vertical ? "group relative flex w-full cursor-pointer flex-col items-center gap-1 py-1.5" : "relative flex min-w-0 flex-1 cursor-pointer flex-col items-center gap-0.5 py-1.5"}>
        <span className={`relative grid place-items-center rounded-full transition ${vertical ? "h-8 w-12" : "h-7 w-11"} ${on ? "" : "group-hover:bg-black/5"}`} style={on ? { background: C.chip, color: C.teal } : { color: C.icon }}>
          <s.Icon size={vertical ? 20 : 19} strokeWidth={on ? 2.2 : 1.9} />
          {dot && <span className="absolute end-1.5 top-0.5 size-2 rounded-full ring-2 ring-[#F0F2F5]" style={{ background: dot }} />}
        </span>
        <span className="max-w-full truncate px-0.5 text-[11px] leading-tight" style={{ color: on ? C.teal : C.sub, fontWeight: on ? 600 : 500 }}>{t(s.label)}</span>
      </button>
    );
  };
  const seeLimits = can("limits") ? <Btn small icon={ShieldCheck} onClick={() => go("limits")}>{t("See Limits")}</Btn> : undefined;
  const notice = section !== "chats" && section !== "limits" && (health?.blocking || settings?.paused) ? (
    <div className="shrink-0 px-3 pt-3" style={{ background: C.panel }}>
      {health?.blocking
        ? <Banner tone="bad" icon={AlertCircle} title={t("WhatsApp is refusing our templates: “{error}”", { error: t(health.blocking) })} action={seeLimits}>{healthAdvice(health.blocking, t)}</Banner>
        : <Banner tone="warn" icon={Clock} title={t("Every campaign and automation is paused")} action={seeLimits}>{settings?.pausedReason ? t(settings.pausedReason) : null}</Banner>}
    </div>
  ) : null;

  return (
    <div dir={t.rtl ? "rtl" : "ltr"} lang={t.locale} className={`wa-root h-full min-h-[480px] overflow-hidden bg-white ${className}`} style={style}>
      {toast.node}
      <ConfirmHost />
      <div className={wide ? "grid h-full grid-cols-[84px_minmax(0,1fr)]" : "flex h-full flex-col"}>
        {wide ? (
          <nav aria-label="WhatsApp" className="flex min-h-0 flex-col items-stretch gap-1 overflow-y-auto px-1 py-2" style={{ background: C.panel, borderInlineEnd: `1px solid ${C.line}` }}>
            {main.map((s) => item(s, true))}
            <span className="flex-1" />
            {limits.map((s) => item(s, true))}
          </nav>
        ) : bar && (
          <nav aria-label="WhatsApp" className="flex shrink-0 items-stretch px-1" style={{ background: C.panel, borderBottom: `1px solid ${C.line}` }}>
            {[...main, ...limits].map((s) => item(s, false))}
          </nav>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {notice}
          <div className="min-h-0 flex-1">
            {section === "chats" && <ChatsSection toast={toast.show} wide={wide} sel={sel} setSel={setSel} opened={opened} onAi={can("ai") ? () => go("ai") : undefined} />}
            {section === "templates" && <TemplatesSection wide={wide} toast={toast.show} settings={settings} onCampaign={(id) => { setCampaignWith(id); go("campaigns"); }} />}
            {section === "ai" && <AiAgentSection wide={wide} toast={toast.show} onChanged={() => void loadOver()} />}
            {section === "campaigns" && <CampaignsSection wide={wide} toast={toast.show} settings={settings} startWith={campaignWith} onStarted={() => setCampaignWith(null)} onLimits={() => go("limits")} />}
            {section === "limits" && <LimitsSection toast={toast.show} settings={settings} health={health} onSettings={setSettings} onHealth={setHealth} />}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Chats ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The business number the chats are sent from, when the server tells it (optional in the "chats" answer). */
type Sender = { name?: string | null; phone?: string | null };
function ChatsSection({ toast, wide, sel, setSel, opened, onAi }: { toast: ToastFn; wide: boolean; sel: string | null; setSel: (p: string | null) => void; opened: number; onAi?: () => void }) {
  const { t, call, brand, alerts } = useWa(), { listTime } = useDates();
  const [sender, setSender] = useState<Sender | null>(null);
  const [chats, setChats] = useState<WaChat[] | null>(null);
  const [connected, setConnected] = useState(true);
  const [aiOn, setAiOn] = useState<boolean | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [q, setQ] = useState("");
  // A chat opened from an alert: the search is cleared so it shows in the list.
  useEffect(() => { if (opened) setQ(""); }, [opened]);

  const loadChats = useCallback(async () => {
    try { const j = await call<{ chats: WaChat[]; connected: boolean; aiEnabled: boolean; sender?: Sender | null }>({ action: "chats" }); setChats(j.chats); setSender(j.sender ?? null); setConnected(j.connected); setAiOn(j.aiEnabled); setLoadErr(null); }
    catch (e) { setLoadErr((e as Error).message); setChats((c) => c ?? []); }
  }, [call]);
  useEffect(() => { void loadChats(); const timer = setInterval(() => { if (!document.hidden) void loadChats(); }, 15_000); return () => clearInterval(timer); }, [loadChats]);
  const senderName = sender?.name || brand.name, senderPhone = sender?.phone ? pretty(String(sender.phone).replace(/\D/g, "")) : null;

  const all = chats ?? [];
  const counts = useMemo(() => Object.fromEntries(TABS.map((f) => [f.id, all.filter((c) => inTab(c, f.id)).length])) as Record<Tab, number>, [all]);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((c) => (words.length > 0 || inTab(c, tab)) && words.every((w) => [c.phone, c.name, c.merchant?.name, c.merchant?.email, c.merchant?.shop, c.last?.text].join(" ").toLowerCase().includes(w)))
      .sort((a, b) => (b.last?.at ?? "").localeCompare(a.last?.at ?? ""));
  }, [all, q, tab]);
  const current = all.find((c) => c.phone === sel) ?? null;

  const list = (
    <section className="flex min-h-0 min-w-0 flex-col bg-white" style={{ borderInlineEnd: wide ? `1px solid ${C.line}` : undefined }} aria-label={t("Chats")}>
      <header className="flex h-[59px] shrink-0 items-center gap-3 px-4" style={{ background: C.panel }}>
        <WaLogo size={32} />
        <span className="min-w-0 flex-1">
          <span dir="auto" className="block truncate text-[16px] font-medium" style={{ color: C.ink }}>{senderName}</span>
          {senderPhone && <bdi dir="ltr" className="block truncate text-[12.5px]" style={{ color: C.sub }}>{senderPhone}</bdi>}
        </span>
        {aiOn !== null && connected && (
          <button type="button" onClick={onAi} disabled={!onAi} title={aiOn ? t("{brand}'s AI answers new messages after a human-like pause, and steps back when you reply. Its switch and settings are in AI Agent: click to open.", { brand: brand.name }) : t("The AI is off: the team answers every chat. Its switch is in AI Agent: click to open.")}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium" style={aiOn ? { background: C.chip, color: C.teal } : { background: "#fff", color: C.sub, boxShadow: `inset 0 0 0 1px ${C.line}` }}>
            {aiOn ? <Bot size={15} /> : <BotOff size={15} />}{aiOn ? t("AI on") : t("AI off")}</button>
        )}
        {alerts && <WaBell onToast={toast} />}
        <button type="button" onClick={() => void loadChats()} aria-label={t("Refresh")} title={t("Refresh")} className="grid size-10 place-items-center rounded-full hover:bg-black/5" style={{ color: "#54656F" }}><RefreshCw size={18} /></button>
      </header>
      <div className="shrink-0 space-y-2 border-b px-3 py-2" style={{ borderColor: C.line }}>
        <label className="flex h-[35px] items-center gap-3 rounded-lg px-3" style={{ background: C.panel }}>
          <Search size={16} style={{ color: "#54656F" }} className="shrink-0" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Search or start a new chat")} aria-label={t("Search chats")} className="h-full min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-[#667781]" style={{ color: C.ink }} />
          {q && <button type="button" onClick={() => setQ("")} aria-label={t("Clear search")} style={{ color: C.sub }}><X size={15} /></button>}
        </label>
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label={t("Filter chats")}>
          {TABS.map((f) => (
            <button key={f.id} type="button" role="tab" aria-selected={tab === f.id} onClick={() => setTab(f.id)}
              className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13.5px]" style={tab === f.id ? { background: C.chip, color: C.teal } : { background: C.panel, color: C.sub }}>
              <f.Icon size={13} />{t(f.label)}{counts[f.id] ? <span className="tabular-nums opacity-80">{counts[f.id]}</span> : null}
            </button>
          ))}
        </div>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {chats === null && Array.from({ length: 8 }).map((_, i) => (
          <li key={i} className="flex items-center gap-3 px-3 py-2.5">
            <span className="size-10 shrink-0 animate-pulse rounded-full" style={{ background: C.panel }} />
            <span className="flex-1 space-y-2 border-b pb-3" style={{ borderColor: C.line }}><span className="block h-3 w-1/2 animate-pulse rounded" style={{ background: C.panel }} /><span className="block h-3 w-4/5 animate-pulse rounded" style={{ background: C.panel }} /></span>
          </li>
        ))}
        {chats !== null && shown.length === 0 && (
          <li className="px-6 py-12 text-center text-[14px]" style={{ color: C.sub }}>
            {!connected ? t("WhatsApp isn't connected: the provider's key is missing on the server.") : loadErr ? <span className="inline-flex items-center gap-1.5 text-[#EA0038]"><AlertCircle size={15} />{loadErr}</span> : q ? t("No chats, contacts or messages found") : tab === "reply" ? t("Nothing waiting. Every chat got its answer.") : t("No chats here")}
          </li>
        )}
        {shown.map((c) => {
          const on = current?.phone === c.phone, unread = c.unread > 0;
          return (
            <li key={c.phone}>
              <button type="button" onClick={() => { setSel(c.phone); if (c.unread) setChats((all) => all && all.map((x) => (x.phone === c.phone ? { ...x, unread: 0 } : x))); }} aria-current={on || undefined} className="flex w-full items-center gap-3 px-3 text-start hover:bg-[#F5F6F6]" style={on ? { background: C.panel } : undefined}>
                <Avatar c={c} />
                <span className="min-w-0 flex-1 border-b py-2.5" style={{ borderColor: C.line }}>
                  <span className="flex items-baseline gap-2">
                    <span className="truncate text-[15px] font-medium" style={{ color: C.ink }}><bdi>{who(c)}</bdi></span>
                    <span className="ms-auto shrink-0 text-[11.5px]" style={{ color: unread ? C.unread : C.sub }}>{c.last ? listTime(c.last.at) : ""}</span>
                  </span>
                  <span className="mt-0.5 flex items-center gap-1.5">
                    {c.last?.from === "you" && <CheckCheck size={15} className="shrink-0" style={{ color: C.sub }} />}
                    {c.stopped && <Ban size={14} className="shrink-0" style={{ color: C.sub }} />}
                    {!c.stopped && c.aiOff && <span title={t("AI off: the team answers this chat")}><BotOff size={14} className="shrink-0" style={{ color: C.sub }} /></span>}
                    <span className="min-w-0 flex-1 truncate text-start text-[13px]" style={{ color: C.sub }}><bdi>{c.last?.text || " "}</bdi></span>
                    {unread && <span className="grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded-full px-1 text-[11px] font-semibold text-white" style={{ background: C.unread }}>{c.unread}</span>}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );

  return (
      <div className="grid h-full min-h-0" style={{ gridTemplateColumns: wide ? "minmax(300px, 32%) minmax(0, 1fr)" : "minmax(0,1fr)" }}>
        {(wide || !current) && list}
        {current ? <Chat key={current.phone} c={current} aiAll={!!aiOn} wide={wide} sender={senderName} onBack={() => setSel(null)} toast={toast} onChanged={() => void loadChats()} />
          : wide && (
            <section className="hidden flex-col items-center justify-center gap-3 border-b-[6px] px-10 text-center md:flex" style={{ background: "#F8F9FA", borderColor: C.unread }}>
              {brand.logo ? <span className="grid place-items-center">{brand.logo}</span> : <WaLogo size={64} className="opacity-80" />}
              <p className="text-[28px] font-light" style={{ color: "#41525D" }}>{t("WhatsApp in {brand}", { brand: brand.name })}</p>
              <p className="max-w-md text-[14px]" style={{ color: C.sub }}>{t("Answer {contacts} from here. The AI answers new messages after a human-like pause and steps back when you reply. Stopped numbers never get a message.", { contacts: brand.contactWordPlural })}</p>
              <p className="mt-6 inline-flex items-center gap-1.5 text-[13px]" style={{ color: "#8696A0" }}><Lock size={13} />{t("Sent through {name}", { name: senderName })}{senderPhone && <> · <bdi dir="ltr">{senderPhone}</bdi></>}</p>
            </section>
          )}
      </div>
  );
}

function Chat({ c, aiAll, wide, sender, onBack, toast, onChanged }: { c: WaChat; aiAll: boolean; wide: boolean; sender: string; onBack: () => void; toast: ToastFn; onChanged: () => void }) {
  const { t, call, brand, storageKey } = useWa(), { dayKey, hm, dayLabel } = useDates();
  const panelKey = `${storageKey}:contact-panel`;
  const [msgs, setMsgs] = useState<WaMessage[] | null>(null);
  const [stopped, setStopped] = useState(c.stopped);
  const [aiOff, setAiOff] = useState(c.aiOff);
  useEffect(() => setAiOff(c.aiOff), [c.aiOff]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [templates, setTemplates] = useState<WaTemplate[] | null>(null);
  const [tpl, setTpl] = useState<string | null>(null);
  const [vars, setVars] = useState<string[]>([]);
  // The contact panel: open beside the chat on a large screen (remembered in this browser), a full sheet from the header on a phone.
  const [info, setInfoState] = useState(false);
  useEffect(() => { try { if (wide && window.innerWidth >= 1280 && localStorage.getItem(panelKey) !== "0") setInfoState(true); } catch { /* storage blocked */ } }, [wide, panelKey]);
  const setInfo = useCallback((v: boolean | ((was: boolean) => boolean)) => setInfoState((was) => { const next = typeof v === "function" ? v(was) : v; try { localStorage.setItem(panelKey, next ? "1" : "0"); } catch { /* storage blocked */ } return next; }), [panelKey]);
  const contactLoad = useCallback(() => call<{ view: ContactView; material: { rule: string; text: string } | null }>({ action: "contact", phone: c.phone }), [c.phone, call]);
  const [viewing, setViewing] = useState<string | null>(null);
  const [menu, setMenu] = useState<number | null>(null);
  // The ⌄ menu opens upward when the bubble sits near the bottom of the chat (the scroll box would cut it).
  const [menuUp, setMenuUp] = useState(false);
  const [picker, setPicker] = useState<number | null>(null);
  const [replying, setReplying] = useState<WaMessage | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const windowOpen = c.windowOpen;

  const load = useCallback(async () => {
    try { const j = await call<{ messages: WaMessage[]; stopped: boolean }>({ action: "thread", phone: c.phone }); setMsgs(j.messages); setStopped(j.stopped); }
    catch (e) { setMsgs((m) => m ?? []); toast((e as Error).message, "error"); }
  }, [c.phone, toast, call]);
  useEffect(() => { void load(); const timer = setInterval(() => { if (!document.hidden) void load(); }, 8_000); return () => clearInterval(timer); }, [load]);
  // Stay at the newest message (after layout, and when the contact info pane changes the width).
  useEffect(() => { requestAnimationFrame(() => box.current?.scrollTo({ top: box.current.scrollHeight })); }, [msgs?.length, info]);
  useEffect(() => { if (wide && windowOpen && !stopped) input.current?.focus(); }, [wide, windowOpen, stopped]);
  useEffect(() => { if (menu === null && picker === null) return; const off = () => { setMenu(null); setPicker(null); }; document.addEventListener("click", off); return () => document.removeEventListener("click", off); }, [menu, picker]);
  useEffect(() => {
    if (windowOpen || stopped || templates) return;
    void call<{ templates: WaTemplate[] }>({ action: "templates" }).then((j) => setTemplates(j.templates)).catch((e) => { setTemplates([]); toast((e as Error).message, "error"); });
  }, [windowOpen, stopped, templates, toast, call]);
  const chosen = templates?.find((x) => x.id === tpl) ?? null;
  const first = firstName(c);
  useEffect(() => { if (chosen) setVars(Array.from({ length: chosen.variables }, (_, i) => (i === 0 ? first : ""))); }, [chosen?.id, chosen?.variables, first]); // eslint-disable-line react-hooks/exhaustive-deps
  // Grow the composer with its text, like WhatsApp (up to 6 lines).
  useEffect(() => { const el = input.current; if (!el) return; el.style.height = "0px"; el.style.height = `${Math.min(el.scrollHeight, 132)}px`; }, [text]);

  async function send() {
    if (busy || !text.trim()) return;
    setBusy(true);
    try { await call({ action: "send", phone: c.phone, text, replyTo: replying?.id ?? undefined }); setText(""); setReplying(null); await load(); onChanged(); }
    catch (e) { toast((e as Error).message, "error"); } finally { setBusy(false); input.current?.focus(); }
  }
  async function react(x: WaMessage, emoji: string) {
    setPicker(null); setMenu(null);
    if (!x.id) return;
    const mine = x.reactions.find((r) => r.from === "you")?.emoji;
    try { await call({ action: "react", phone: c.phone, messageId: x.id, emoji: mine === emoji ? "" : emoji }); await load(); }
    catch (e) { toast((e as Error).message, "error"); }
  }
  function startReply(x: WaMessage) { setMenu(null); setReplying(x); requestAnimationFrame(() => input.current?.focus()); }
  /** Tap a quote: jump to the message it quotes, and flash it. */
  function jumpTo(id: string | null) {
    const el = id ? box.current?.querySelector<HTMLElement>(`[data-mid="${CSS.escape(id)}"]`) : null;
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.animate([{ filter: "brightness(0.85)" }, { filter: "none" }], { duration: 1200 });
  }
  async function sendTemplate() {
    if (busy || !chosen) return;
    if (vars.some((v) => !v.trim())) return toast(t("Fill every blank of the template."), "error");
    setBusy(true);
    try { await call({ action: "template", phone: c.phone, templateId: chosen.id, variables: vars }); setTpl(null); toast(t("{name} sent", { name: chosen.name })); await load(); onChanged(); }
    catch (e) { toast((e as Error).message, "error"); } finally { setBusy(false); }
  }
  async function markStop() {
    if (!(await askConfirm({ title: t("Stop writing to this number?"), body: t("{brand} will never send it a message again: no reply, no campaign, no welcome. Use it when the {contact} asked us to stop.", { brand: brand.name, contact: brand.contactWord }), confirm: t("Stop messages"), cancel: t("Cancel") }))) return;
    try { await call({ action: "stop", phone: c.phone }); setStopped(true); toast(t("Marked as stopped")); onChanged(); } catch (e) { toast((e as Error).message, "error"); }
  }
  async function allow() {
    if (!(await askConfirm({ title: t("Allow messages again?"), body: t("Only if this {contact} asked to hear from us again. They asked to stop before.", { contact: brand.contactWord }), confirm: t("Allow again"), cancel: t("Cancel"), tone: "neutral" }))) return;
    try { await call({ action: "allow", phone: c.phone }); setStopped(false); toast(t("Messages allowed again")); onChanged(); } catch (e) { toast((e as Error).message, "error"); }
  }
  async function toggleAi() {
    try { await call({ action: "ai", phone: c.phone, on: aiOff }); setAiOff(!aiOff); toast(aiOff ? t("AI answers this chat again") : t("You answer this chat (AI off)")); onChanged(); } catch (e) { toast((e as Error).message, "error"); }
  }
  const preview = chosen ? chosen.message.replace(/\{\{(\d+)\}\}/g, (_, n: string) => vars[Number(n) - 1] || `{{${n}}}`) : "";
  const m = c.merchant;
  const paused = c.aiPausedUntil && new Date(c.aiPausedUntil) > new Date() ? c.aiPausedUntil : null;
  // The agent of this chat's country: when it is off, the team answers (never the Default agent in its place).
  const agentOff = aiAll && !aiOff && !!c.agent && !c.agent.on, agentName = c.agent && !c.agent.isDefault ? c.agent.name : t("AI");
  const status = stopped ? t("asked to stop messages") : !aiAll || aiOff ? t("you answer this chat") : agentOff ? t("{agent} is off: you answer this chat", { agent: c.agent!.name }) : paused ? t("{agent} steps back until {time}", { agent: agentName, time: hm(paused) }) : t("{agent} answers after a human-like pause", { agent: agentName });
  const youOr = (from: "you" | "customer") => (from === "you" ? t("You") : who(c));

  const infoPane = (
    <aside className="flex min-h-0 flex-col bg-white" style={{ borderInlineStart: `1px solid ${C.line}` }} aria-label={t("Contact info")}>
      <header className="flex h-[59px] shrink-0 items-center gap-6 px-5" style={{ background: C.panel }}>
        <button type="button" onClick={() => setInfo(false)} aria-label={t("Close contact info")} title={t("Close")} className="cursor-pointer" style={{ color: "#54656F" }}><X size={20} /></button>
        <span className="text-[16px]" style={{ color: C.ink }}>{t("Contact info")}</span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto" style={{ background: C.panel }}>
        <div className="flex flex-col items-center gap-1 bg-white px-6 pb-3 pt-5 text-center">
          <Avatar c={c} size={wide ? 88 : 64} onOpen={setViewing} />
          <p dir="auto" className="mt-2 text-[20px]" style={{ color: C.ink }}>{who(c)}</p>
          <bdi dir="ltr" className="text-[16px]" style={{ color: C.sub }}>{pretty(c.phone)}</bdi>
          {c.name && m && c.name !== m.name && <p className="text-[13px]" style={{ color: C.sub }}>~<bdi>{c.name}</bdi></p>}
        </div>
        <div className="flex flex-col items-center bg-white px-6 pb-4 text-center text-[13.5px]" style={{ color: C.sub }}>
          {m ? <>{(m.shop || m.country) && <span dir="auto" className="flex max-w-full items-center gap-1.5 truncate" style={{ color: C.ink }}>{m.shop && <><Store size={15} style={{ color: C.sub }} className="shrink-0" /><span className="truncate">{m.shop}</span></>}{m.country && <Flag code={m.country} size={15} />}</span>}
            <bdi dir="ltr" className="max-w-full truncate">{m.email}</bdi></> : <span>{t("Not in your {contacts} yet", { contacts: brand.contactWordPlural })}</span>}
          {aiAll && c.agent && !stopped && <span className="mt-1 inline-flex items-center gap-1.5">{c.agent.on && !aiOff ? <Bot size={14} style={{ color: C.teal }} /> : <BotOff size={14} />}{!c.agent.on ? t("{agent} (off: the team answers)", { agent: c.agent.name }) : aiOff ? t("{agent} (off for this chat)", { agent: c.agent.name }) : c.agent.name}</span>}
        </div>
        <ContactPanel load={contactLoad} toast={toast} canWrite={windowOpen && !stopped} whyNot={stopped ? t("This number asked to stop: nothing can be sent.") : t("WhatsApp's 24-hour window is closed: send a template first, then this line.")}
          onUse={(line) => { setText(line.slice(0, 1024)); if (!wide) setInfo(false); requestAnimationFrame(() => input.current?.focus()); }} />
        <div className="mt-2 bg-white py-2">
          {!stopped && aiAll && (
            <button type="button" onClick={() => void toggleAi()} className="flex w-full cursor-pointer items-center gap-4 px-6 py-3 text-start text-[15px] hover:bg-[#F5F6F6]" style={{ color: C.ink }}>
              {aiOff ? <Bot size={20} style={{ color: C.teal }} /> : <BotOff size={20} style={{ color: C.sub }} />}
              <span className="flex-1">{aiOff ? t("Let the AI answer this chat") : t("Answer this chat yourself (AI off)")}</span>
            </button>
          )}
          {stopped
            ? <button type="button" onClick={() => void allow()} className="flex w-full items-center gap-4 px-6 py-3 text-start text-[15px] hover:bg-[#F5F6F6]" style={{ color: C.teal }}><ShieldCheck size={20} />{t("Allow messages again")}</button>
            : <button type="button" onClick={() => void markStop()} className="flex w-full items-center gap-4 px-6 py-3 text-start text-[15px] hover:bg-[#F5F6F6]" style={{ color: "#EA0038" }}><Ban size={20} />{first ? t("Stop messages to {name}", { name: first }) : t("Stop messages to this number")}</button>}
        </div>
      </div>
    </aside>
  );

  // Group: a date chip when the day changes; the tail only on the first bubble of a run from the same side.
  const rows: ReactNode[] = [];
  (msgs ?? []).forEach((x, i) => {
    const prev = msgs![i - 1];
    if (!prev || dayKey(prev.at) !== dayKey(x.at)) rows.push(
      <div key={`d${i}`} className="my-3 flex justify-center"><span className="rounded-lg bg-white px-3 py-1.5 text-[12.5px] uppercase shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]" style={{ color: C.sub }}>{dayLabel(x.at)}</span></div>);
    const mine = x.from === "you", tail = !prev || prev.from !== x.from || dayKey(prev.at) !== dayKey(x.at);
    const big = emojiOnly(x.text), rtl = isRtl(x.text), ai = mine && AI_SOURCES.includes(x.source ?? "");
    const src = ai ? [t("AI"), x.aiAgent, x.aiRule ? t("rule: {rule}", { rule: x.aiRule }) : null].filter(Boolean).join(" · ") : mine && x.source ? t(SOURCE[x.source] ?? x.source) : null;
    const canAct = windowOpen && !stopped && !!x.id, reacted = x.reactions.length > 0;
    // Reactions grouped like WhatsApp: each emoji once, the count when several.
    const counts = x.reactions.reduce<Record<string, number>>((a, r) => ({ ...a, [r.emoji]: (a[r.emoji] ?? 0) + 1 }), {});
    const myEmoji = x.reactions.find((r) => r.from === "you")?.emoji;
    rows.push(
      <div key={x.id ?? i} data-mid={x.id ?? undefined} className={`group flex items-center gap-1.5 ${mine ? "flex-row-reverse" : ""} ${tail ? "mt-3" : "mt-0.5"} ${reacted ? "mb-3.5" : ""} px-3 sm:px-5`}>
        <div className={`relative max-w-[85%] rounded-[7.5px] px-[9px] pb-[8px] pt-[6px] sm:max-w-[72%] ${big ? "" : "shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]"} ${tail && !big ? (mine ? "rounded-se-none" : "rounded-ss-none") : ""}`}
          style={{ background: big ? "transparent" : mine ? C.out : "#fff", color: C.ink }}>
          {tail && !big && (
            <svg viewBox="0 1 8 12" width="8" height="12" aria-hidden className={`absolute top-0 ${mine ? "-end-[8px]" : "-start-[8px]"}`}
              style={{ transform: mine !== t.rtl ? undefined : "scaleX(-1)", filter: "drop-shadow(0 1px 0.5px rgba(11,20,26,0.13))" }}>
              <path d="M5.188 1H0v11.193l6.467-8.625C7.526 2.156 6.958 1 5.188 1z" fill={mine ? C.out : "#fff"} />
            </svg>
          )}
          <button type="button" onClick={(e) => {
            e.stopPropagation();
            const at = e.currentTarget.getBoundingClientRect(), view = e.currentTarget.closest(".overflow-y-auto")?.getBoundingClientRect();
            setMenuUp(!!view && view.bottom - at.bottom < 230 && at.top - view.top > 230);
            setMenu(menu === i ? null : i);
          }} aria-label={t("Message menu")} title={t("Message menu")}
            className="absolute end-1 top-1 hidden cursor-pointer rounded-full p-0.5 group-hover:block" style={{ background: `linear-gradient(to ${t.rtl ? "right" : "left"}, ${mine ? C.out : "#fff"} 60%, transparent)`, color: "#8696A0" }}><ChevronDown size={18} /></button>
          {menu === i && (
            <div className={`absolute z-20 w-[230px] rounded-[3px] bg-white py-2 ${mine ? "end-1" : "start-1"} ${menuUp ? "bottom-full mb-1" : "top-7"}`} style={{ boxShadow: "0 2px 5px rgba(11,20,26,0.26), 0 2px 10px rgba(11,20,26,0.16)" }} role="menu" onClick={(e) => e.stopPropagation()}>
              {canAct ? <>
                <button type="button" role="menuitem" onClick={() => startReply(x)} className="flex w-full items-center gap-3 px-6 py-2.5 text-start text-[14.5px] hover:bg-[#F5F6F6]" style={{ color: "#3B4A54" }}><Reply size={16} />{t("Reply")}</button>
                <button type="button" role="menuitem" onClick={() => { setMenu(null); setPicker(i); }} className="flex w-full items-center gap-3 px-6 py-2.5 text-start text-[14.5px] hover:bg-[#F5F6F6]" style={{ color: "#3B4A54" }}><SmilePlus size={16} />{t("React")}</button>
              </> : (
                <p className="px-6 py-2 text-[12.5px] leading-snug" style={{ color: C.sub }}>{stopped ? t("This number asked to stop: no reply or reaction.") : t("Reply and React work within 24 h of their last message.")}</p>
              )}
              <button type="button" role="menuitem" onClick={() => { void navigator.clipboard.writeText(x.text); toast(t("Message copied")); setMenu(null); }} className="flex w-full items-center gap-3 px-6 py-2.5 text-start text-[14.5px] hover:bg-[#F5F6F6]" style={{ color: "#3B4A54" }}><Copy size={16} />{t("Copy")}</button>
            </div>
          )}
          {picker === i && (
            <div className={`absolute -top-12 z-20 flex items-center gap-0.5 rounded-full bg-white p-1.5 shadow-[0_2px_5px_rgba(11,20,26,0.26),0_2px_10px_rgba(11,20,26,0.16)] ${mine ? "end-0" : "start-0"}`} role="menu" aria-label={t("React")} onClick={(e) => e.stopPropagation()}>
              {REACTIONS.map((em) => (
                <button key={em} type="button" role="menuitem" onClick={() => void react(x, em)} aria-label={t("React {emoji}", { emoji: em })} title={myEmoji === em ? t("Remove your reaction") : t("React {emoji}", { emoji: em })}
                  className="grid size-9 place-items-center rounded-full text-[22px] transition hover:scale-125" style={myEmoji === em ? { background: "#E9EDEF" } : undefined}>{em}</button>
              ))}
            </div>
          )}
          {x.replyTo && (
            <button type="button" onClick={() => jumpTo(x.replyTo!.id)} className="mb-1 flex w-full min-w-[160px] overflow-hidden rounded-[6px] text-start" style={{ background: mine ? "#D1F4CC" : "#F5F6F6" }}>
              <span className="w-1 shrink-0" style={{ background: x.replyTo.from === "you" ? "#06CF9C" : "#53BDEB" }} />
              <span className="min-w-0 px-2 py-1.5">
                <span className="block text-[12.5px] font-medium" style={{ color: x.replyTo.from === "you" ? "#06CF9C" : "#53BDEB" }}>{youOr(x.replyTo.from)}</span>
                <span dir="auto" className="line-clamp-2 block text-[13px]" style={{ color: C.sub }}>{x.replyTo.text || t("Message")}</span>
              </span>
            </button>
          )}
          {x.type === "template" && <span className="mb-0.5 flex items-center gap-1 text-[11.5px]" style={{ color: C.teal }}><FileText size={11} />{t("Template")}</span>}
          <span dir="auto" className={`block whitespace-pre-wrap text-start [overflow-wrap:anywhere] ${big ? "text-[40px] leading-tight" : "text-[14.2px] leading-[19px]"}`}>
            {x.text ? <Rich text={x.text} /> : <span className="italic" style={{ color: C.sub }}>[{x.type}]</span>}
            {/* Room for the time, like WhatsApp: in left-to-right text the stamp sits at the end of the last line. */}
            {!big && <span className="inline-block" style={{ width: 58 + (mine ? 18 : 0) + (src ? src.length * 6.4 + 12 : 0) }} aria-hidden />}
          </span>
          <span className={`flex items-center justify-end gap-1 text-[11px] leading-[15px] ${big ? "mt-0.5 w-fit ms-auto rounded-full bg-white/90 px-1.5 shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]" : rtl ? "float-left -mb-[5px] -mt-[14px]" : "float-right -mb-[5px] -mt-[14px]"}`} style={{ color: C.sub }}>
            {src && <span className="inline-flex min-w-0 items-center gap-0.5">{ai && <Bot size={11} className="shrink-0" />}<span className="truncate">{src}</span> ·</span>}{hm(x.at)}<Ticks m={x} />
          </span>
          {reacted && (
            <button type="button" onClick={(e) => { e.stopPropagation(); if (canAct) setPicker(i); }} title={x.reactions.map((r) => `${youOr(r.from)} ${r.emoji}`).join(" · ")}
              className={`absolute -bottom-[18px] z-10 flex items-center gap-0.5 rounded-full bg-white px-1.5 py-0.5 text-[15px] leading-none shadow-[0_1px_2px_rgba(11,20,26,0.2)] ring-1 ring-black/5 ${mine ? "end-2" : "start-2"}`}>
              {Object.entries(counts).map(([em, n]) => <span key={em} className="inline-flex items-center">{em}{n > 1 && <span className="ms-0.5 text-[11px]" style={{ color: C.sub }}>{n}</span>}</span>)}
            </button>
          )}
        </div>
        {canAct && (
          <button type="button" onClick={(e) => { e.stopPropagation(); setPicker(picker === i ? null : i); }} aria-label={t("React to this message")} title={t("React")}
            className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-full bg-white/70 opacity-0 shadow-sm transition group-hover:opacity-100 focus:opacity-100" style={{ color: "#8696A0" }}><SmilePlus size={16} /></button>
        )}
      </div>,
    );
  });

  return (
    <div className="grid min-h-0 min-w-0" style={{ gridTemplateColumns: info && wide ? "minmax(0,1fr) minmax(300px, 380px)" : "minmax(0,1fr)" }}>
      {(!info || wide) && (
        <section className="flex min-h-0 min-w-0 flex-col" aria-label={t("Chat with {name}", { name: who(c) })}>
          <header className="flex h-[59px] shrink-0 items-center gap-3 px-4" style={{ background: C.panel, borderInlineStart: wide ? `1px solid ${C.line}` : undefined }}>
            {!wide && <button type="button" onClick={onBack} aria-label={t("Back to chats")} title={t("Back to chats")} className="-ms-1 grid size-9 place-items-center rounded-full hover:bg-black/5" style={{ color: "#54656F" }}><ArrowLeft size={20} /></button>}
            <button type="button" onClick={() => setInfo(true)} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-start" title={t("Contact info")}>
              <Avatar c={c} size={40} />
              <span className="min-w-0">
                <span dir="auto" className="block truncate text-[16px]" style={{ color: C.ink }}>{who(c)}</span>
                <span className="block truncate text-[13px]" style={{ color: C.sub }}>{m?.shop ? `${m.shop} · ` : ""}{status}</span>
              </span>
            </button>
            <button type="button" onClick={() => void load()} aria-label={t("Refresh chat")} title={t("Refresh")} className="grid size-10 place-items-center rounded-full hover:bg-black/5" style={{ color: "#54656F" }}><RefreshCw size={18} /></button>
            <button type="button" onClick={() => setInfo((v) => !v)} aria-label={t("Contact info")} aria-pressed={info} title={t("Contact info: next move, setup, timeline")} className="grid size-10 place-items-center rounded-full hover:bg-black/5" style={{ color: info ? C.teal : "#54656F", background: info ? "rgba(0,168,132,0.12)" : undefined }}><PanelRight size={20} /></button>
          </header>

          <div ref={box} className="min-h-0 flex-1 overflow-y-auto pb-6"
            style={{ backgroundColor: C.wall, backgroundImage: "radial-gradient(rgba(11,20,26,0.045) 1px, transparent 1px)", backgroundSize: "18px 18px" }}>
            <div className="mt-3 flex justify-center px-6">
              <span className="max-w-md rounded-lg px-3 py-1.5 text-center text-[12.5px] leading-snug" style={{ background: "#FFEECD", color: "#54656F" }}>
                <Lock size={11} className="me-1 inline -translate-y-px" />{t("Messages go through your WhatsApp provider from {name}. Stopped numbers never get a message.", { name: sender })}
              </span>
            </div>
            {msgs === null && Array.from({ length: 5 }).map((_, i) => <div key={i} className={`mx-5 mt-3 h-10 w-1/2 animate-pulse rounded-[7.5px] bg-white/80 ${i % 2 ? "ms-auto" : ""}`} />)}
            {rows}
          </div>

          <footer className="shrink-0 px-4 py-[10px]" style={{ background: C.panel }}>
            {stopped ? (
              <p className="flex items-center justify-center gap-2 py-2 text-center text-[14px]" style={{ color: C.sub }}><Ban size={16} />{t("This {contact} asked to stop messages. {brand} never writes to them again.", { contact: brand.contactWord, brand: brand.name })}</p>
            ) : windowOpen ? (
              <div>
              {replying && (
                <div className="mb-2 flex items-stretch gap-2 rounded-lg bg-white p-1.5">
                  <span className="flex min-w-0 flex-1 overflow-hidden rounded-[6px]" style={{ background: "#F5F6F6" }}>
                    <span className="w-1 shrink-0" style={{ background: replying.from === "you" ? "#06CF9C" : "#53BDEB" }} />
                    <span className="min-w-0 px-2 py-1.5">
                      <span className="block text-[12.5px] font-medium" style={{ color: replying.from === "you" ? "#06CF9C" : "#53BDEB" }}>{youOr(replying.from)}</span>
                      <span dir="auto" className="line-clamp-2 block text-[13px]" style={{ color: C.sub }}>{replying.text || t("Message")}</span>
                    </span>
                  </span>
                  <button type="button" onClick={() => setReplying(null)} aria-label={t("Cancel reply")} title={t("Cancel reply")} className="grid w-9 place-items-center rounded-full hover:bg-black/5" style={{ color: "#8696A0" }}><X size={18} /></button>
                </div>
              )}
              <div className="flex items-end gap-2">
                <textarea ref={input} dir="auto" value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={1024} aria-label={t("Type a message")}
                  onKeyDown={(e) => { if (e.key === "Escape" && replying) setReplying(null); if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
                  placeholder={t("Type a message")}
                  className="min-h-[42px] min-w-0 flex-1 resize-none rounded-lg bg-white px-3 py-[10px] text-[15px] leading-[21px] outline-none placeholder:text-[#667781]" style={{ color: C.ink }} />
                <button type="button" onClick={() => void send()} disabled={busy || !text.trim()} aria-label={t("Send")} title={t("Send")}
                  className="grid size-[42px] shrink-0 place-items-center rounded-full text-white disabled:opacity-60" style={{ background: C.green }}>
                  {busy ? <Loader2 size={20} className="animate-spin" /> : <SendHorizontal size={20} />}</button>
              </div>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="flex items-center gap-2 text-[13px]" style={{ color: C.sub }}><Clock size={14} className="shrink-0" />{t("More than 24 hours since their last message: WhatsApp only allows an approved template.")}</p>
                {chosen && <p dir="auto" className="max-h-28 overflow-y-auto whitespace-pre-wrap rounded-lg px-3 py-2 text-start text-[14px] leading-[19px]" style={{ background: C.out, color: C.ink }}><Rich text={preview} /></p>}
                <div className="flex flex-wrap items-center gap-2">
                  <Select value={tpl} onChange={(v) => setTpl(v)} placeholder={templates === null ? t("Loading templates…") : templates.length ? t("Choose a template") : t("No approved template")} disabled={!templates?.length} searchable
                    options={(templates ?? []).map((x) => ({ value: x.id, label: x.name, hint: `${x.language.toUpperCase()} · ${t(x.category.toLowerCase())}`, icon: <FileText size={14} /> }))}
                    aria-label={t("Template")} className="h-[42px] min-w-[200px] flex-1 rounded-lg bg-white px-3 text-[14px]" />
                  {chosen && vars.map((v, i) => (
                    <input key={i} dir="auto" value={v} onChange={(e) => setVars((a) => a.map((y, j) => (j === i ? e.target.value : y)))} placeholder={`{{${i + 1}}}`} aria-label={t("Blank {n}", { n: i + 1 })}
                      className="h-[42px] w-36 min-w-0 rounded-lg bg-white px-3 text-[14px] outline-none" style={{ color: C.ink }} />
                  ))}
                  <button type="button" onClick={() => void sendTemplate()} disabled={busy || !chosen} aria-label={t("Send template")} title={t("Send template")}
                    className="grid size-[42px] shrink-0 place-items-center rounded-full text-white disabled:opacity-60" style={{ background: C.green }}>
                    {busy ? <Loader2 size={20} className="animate-spin" /> : <SendHorizontal size={20} />}</button>
                </div>
              </div>
            )}
          </footer>
        </section>
      )}
      {info && infoPane}
      {viewing && <PhotoViewer c={c} src={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
