"use client";
// The pieces every section shares (Chats · Templates · AI Agent · Campaigns · Limits).
// WhatsApp Web's light look (inside a WhatsApp context the screens use WhatsApp's own colors); status pills use five soft tones.
// No native select, date input or browser dialog anywhere: Select, DateField below, askConfirm.
// Callers pass texts ALREADY translated; only the words these pieces own go through the dictionary here.
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Select, type SelectOption } from "./kit/Select";
import { COUNTRIES } from "../core/countries.ts";
import { AlertCircle, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Copy, ExternalLink, FileText, ImageIcon, Loader2, Phone, Play, Plus, Reply, Video, X, type LucideIcon } from "lucide-react";
import { addDays, dayKey, parseDay, sameDay, startOf, today, tzOffset, type Day } from "../core/period.ts";
import { fillVars, isRtlLang } from "../core/templateRules.ts";
import { useWa } from "./config";

// WhatsApp Web (light) palette.
export const C = { panel: "#F0F2F5", line: "#E9EDEF", ink: "#111B21", sub: "#667781", icon: "#54656F", green: "#00A884", teal: "#008069", unread: "#25D366", out: "#D9FDD3", wall: "#EFEAE2", link: "#027EB5", blue: "#53BDEB", chip: "#E7FCE3", red: "#EA0038" };
// The five soft status tones, light values.
export const TONE = {
  neutral: { bg: "rgba(20,20,20,0.06)", ink: "#6b6f6c" }, good: { bg: "rgba(98,135,106,0.2)", ink: "#3d5c45" }, info: { bg: "rgba(92,118,150,0.16)", ink: "#445f7d" },
  warn: { bg: "rgba(150,122,70,0.16)", ink: "#735d2e" }, bad: { bg: "rgba(160,90,80,0.15)", ink: "#864a41" },
} as const;
export type Tone = keyof typeof TONE;
export type ToastFn = (text: string, tone?: "ok" | "error") => void;

const dirOf = (t: { rtl: boolean }) => (t.rtl ? "rtl" : "ltr");
/** The locale Intl formats with. Plain English keeps the day-first, 24-hour form ("3 Dec, 10:24"). */
const intlLocale = (locale: string) => {
  const l = locale.toLowerCase() === "en" ? "en-GB" : locale.replace("_", "-");
  try { new Intl.DateTimeFormat(l); return l; } catch { return "en-GB"; }
};

/** Toasts sit bottom right (bottom left when the screen reads right to left). */
export function useToast() {
  const { t: tr } = useWa();
  const [t, setT] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback<ToastFn>((text, tone = "ok") => { setT({ text, tone }); clearTimeout(timer.current); timer.current = setTimeout(() => setT(null), tone === "error" ? 6500 : 4000); }, []);
  const node = t && typeof document !== "undefined" ? createPortal(
    <div role="status" dir={dirOf(tr)} className="wa-root fixed bottom-5 end-5 z-[1100] flex max-w-[min(92vw,400px)] items-start gap-2 rounded-lg bg-[#111B21] px-4 py-3 text-[14px] text-white shadow-[0_6px_18px_rgba(11,20,26,0.35)] max-md:bottom-24">
      {t.tone === "error" ? <AlertCircle size={16} className="mt-0.5 shrink-0 text-[#ff8a80]" /> : <Check size={16} className="mt-0.5 shrink-0 text-[#25D366]" />}
      <span dir="auto" className="min-w-0">{t.text}</span>
      <button type="button" onClick={() => setT(null)} aria-label={tr("Close")} className="ms-1 shrink-0 text-white/60 hover:text-white"><X size={15} /></button>
    </div>, document.body) : null;
  return { show, node };
}

// ── Small pieces ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export function Pill({ tone = "neutral", icon: Icon, children, title }: { tone?: Tone; icon?: LucideIcon; children: ReactNode; title?: string }) {
  return <span title={title} className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] font-medium whitespace-nowrap" style={{ background: TONE[tone].bg, color: TONE[tone].ink }}>{Icon && <Icon size={12} />}{children}</span>;
}
export function Flag({ code, size = 18 }: { code: string | null | undefined; size?: number }) {
  const { flagUrl } = useWa();
  if (!code || !/^[A-Z]{2}$/.test(code)) return <span className="inline-block shrink-0 rounded-[3px]" style={{ width: size, height: size * 0.7, background: C.line }} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={flagUrl(code)} alt="" width={size} height={Math.round(size * 0.7)} loading="lazy" className="shrink-0 rounded-[3px] object-cover shadow-[0_0_0_1px_rgba(0,0,0,.08)]" style={{ width: size, height: Math.round(size * 0.7) }} />;
}
/** The flag a language is shown with. Arabic = the Saudi flag. */
export const LANG_FLAG: Record<string, string> = { ar: "SA", en: "US", fr: "FR", es: "ES", pt: "BR", de: "DE", it: "IT", tr: "TR", nl: "NL", id: "ID", hi: "IN", zh: "CN", ja: "JP", ko: "KR", ru: "RU", pl: "PL", vi: "VN" };

type BtnKind = "primary" | "soft" | "ghost" | "danger";
const BTN: Record<BtnKind, string> = {
  primary: "text-white hover:brightness-95", soft: "bg-white hover:bg-[#F5F6F6]", ghost: "hover:bg-black/5", danger: "bg-white hover:bg-[#FFF1F3]",
};
/** Every button has an icon. `busy` shows the spinner and blocks a second click. */
export function Btn({ kind = "soft", icon: Icon, busy, small, children, className = "", style, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: BtnKind; icon: LucideIcon; busy?: boolean; small?: boolean }) {
  return (
    <button type="button" {...rest} disabled={rest.disabled || busy}
      className={`inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-55 ${small ? "h-8 px-3 text-[13px]" : "h-10 px-4 text-[14px]"} ${BTN[kind]} ${className}`}
      style={{ ...(kind === "primary" ? { background: C.green } : kind === "soft" ? { color: C.teal, boxShadow: `inset 0 0 0 1px ${C.line}` } : kind === "danger" ? { color: C.red, boxShadow: `inset 0 0 0 1px ${C.line}` } : { color: C.icon }), ...style }}>
      {busy ? <Loader2 size={small ? 14 : 16} className="animate-spin" /> : <Icon size={small ? 14 : 16} />}{children}
    </button>
  );
}
export function IconBtn({ icon: Icon, label, busy, tone, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string; busy?: boolean; tone?: "red" | "green" }) {
  return (
    <button type="button" {...rest} aria-label={label} title={rest.title ?? label} disabled={rest.disabled || busy}
      className={`grid size-9 shrink-0 cursor-pointer place-items-center rounded-full transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-45 ${className}`}
      style={{ color: tone === "red" ? C.red : tone === "green" ? C.teal : C.icon }}>
      {busy ? <Loader2 size={17} className="animate-spin" /> : <Icon size={18} />}
    </button>
  );
}
export function Switch({ on, onChange, label, disabled, busy }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; busy?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} title={label} disabled={disabled || busy} onClick={() => onChange(!on)}
      className="relative h-[22px] w-[40px] shrink-0 cursor-pointer rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50" style={{ background: on ? C.green : "#C4CCD0" }}>
      <span className={`absolute top-[2px] grid size-[18px] place-items-center rounded-full bg-white shadow transition-[inset-inline-start] ${on ? "start-[20px]" : "start-[2px]"}`}>{busy && <Loader2 size={11} className="animate-spin" style={{ color: C.sub }} />}</span>
    </button>
  );
}
export const inputCls = "h-10 w-full min-w-0 rounded-lg bg-white px-3 text-[14px] outline-none transition-shadow placeholder:text-[#8696A0] focus:shadow-[inset_0_0_0_1.5px_#00A884] shadow-[inset_0_0_0_1px_#DDE2E5]";
export const selectCls = "h-10 min-w-0 rounded-lg bg-white px-3 text-[14px] shadow-[inset_0_0_0_1px_#DDE2E5] outline-none focus-visible:shadow-[inset_0_0_0_1.5px_#00A884]";
export function Field({ label, hint, error, right, children, id }: { label: string; hint?: ReactNode; error?: string | null; right?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <div id={id} className="min-w-0 scroll-mt-4">
      <div className="mb-1 flex items-baseline gap-2"><span className="text-[13px] font-medium" style={{ color: C.ink }}>{label}</span>{right && <span className="ms-auto text-[12px] tabular-nums" style={{ color: C.sub }}>{right}</span>}</div>
      {children}
      {error ? <p className="mt-1 flex items-start gap-1 text-[12.5px] leading-snug" style={{ color: TONE.bad.ink }}><AlertCircle size={13} className="mt-px shrink-0" />{error}</p> : hint ? <p className="mt-1 text-[12.5px] leading-snug" style={{ color: C.sub }}>{hint}</p> : null}
    </div>
  );
}
/** A whole number typed as text (no browser spinner), kept inside its bounds. */
export function Num({ value, onChange, min = 0, max = 1e9, placeholder, label, className = "", suffix }: { value: number | undefined; onChange: (v: number | undefined) => void; min?: number; max?: number; placeholder?: string; label: string; className?: string; suffix?: string }) {
  return (
    <span className={`relative inline-flex min-w-0 items-center ${className}`}>
      <input inputMode="numeric" aria-label={label} value={value ?? ""} placeholder={placeholder}
        onChange={(e) => { const s = e.target.value.replace(/[^\d]/g, ""); onChange(s === "" ? undefined : Math.min(max, Math.max(min, Number(s)))); }}
        className={`${inputCls} tabular-nums ${suffix ? "pe-14" : ""}`} style={{ color: C.ink }} />
      {suffix && <span className="pointer-events-none absolute end-3 text-[12.5px]" style={{ color: C.sub }}>{suffix}</span>}
    </span>
  );
}
export function Chips<T extends string>({ items, value, onChange, label }: { items: { id: T; label: string; icon?: LucideIcon; count?: number }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="tablist" aria-label={label}>
      {items.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}
          className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13.5px]" style={value === t.id ? { background: C.chip, color: C.teal } : { background: C.panel, color: C.sub }}>
          {t.icon && <t.icon size={13} />}{t.label}{t.count ? <span className="tabular-nums opacity-80">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}
export function Card({ title, icon: Icon, right, children, className = "", id }: { title?: string; icon?: LucideIcon; right?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={`scroll-mt-4 rounded-xl bg-white ${className}`} style={{ boxShadow: `0 0 0 1px ${C.line}` }}>
      {title && <header className="flex min-h-[48px] items-center gap-2 px-4 pt-1" style={{ color: C.ink }}>{Icon && <Icon size={17} style={{ color: C.teal }} />}<h3 className="min-w-0 flex-1 truncate text-[15px] font-medium">{title}</h3>{right}</header>}
      <div className={title ? "px-4 pb-4" : "p-4"}>{children}</div>
    </section>
  );
}
export function Skeleton({ rows = 4, className = "" }: { rows?: number; className?: string }) {
  return <div className={`space-y-2.5 ${className}`} aria-hidden>{Array.from({ length: rows }).map((_, i) => <span key={i} className="block h-3.5 animate-pulse rounded" style={{ background: C.panel, width: `${[92, 70, 84, 55, 78][i % 5]}%` }} />)}</div>;
}
export function Empty({ icon: Icon, title, text, action }: { icon: LucideIcon; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      <span className="grid size-14 place-items-center rounded-full" style={{ background: C.chip, color: C.teal }}><Icon size={24} /></span>
      <p className="text-[16px] font-medium" style={{ color: C.ink }}>{title}</p>
      {text && <p className="max-w-sm text-[13.5px] leading-snug" style={{ color: C.sub }}>{text}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
export function Banner({ tone, icon: Icon, title, children, action }: { tone: Tone; icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div role={tone === "bad" ? "alert" : "status"} className="flex flex-wrap items-start gap-3 rounded-xl px-4 py-3" style={{ background: TONE[tone].bg, color: TONE[tone].ink }}>
      <Icon size={18} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1 text-[13.5px] leading-snug"><p className="font-semibold">{title}</p>{children && <div className="mt-0.5">{children}</div>}</div>
      {action}
    </div>
  );
}
export function SectionHead({ icon: Icon, title, sub, children, onBack }: { icon: LucideIcon; title: string; sub?: string; children?: ReactNode; onBack?: () => void }) {
  const { t } = useWa();
  return (
    <header className="flex min-h-[59px] shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2" style={{ background: C.panel }}>
      {onBack && <IconBtn icon={t.rtl ? ChevronRight : ChevronLeft} label={t("Back")} onClick={onBack} className="-ms-2" />}
      <Icon size={20} style={{ color: C.teal }} className="shrink-0" />
      {/* The title keeps its room: on a phone the actions go to a second line instead of squeezing it. */}
      <span className="min-w-[150px] flex-1"><span className="block truncate text-[16px] font-medium" style={{ color: C.ink }}>{title}</span>{sub && <span className="block truncate text-[12.5px]" style={{ color: C.sub }}>{sub}</span>}</span>
      {children && <span className="ms-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1.5">{children}</span>}
    </header>
  );
}

/** A panel from the end side (the right; the left in a right-to-left language; full screen on phones). Esc or the backdrop closes it; `locked` keeps it while something is saving. */
export function Drawer({ title, icon: Icon, onClose, children, footer, width = 620, locked }: { title: string; icon: LucideIcon; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number; locked?: boolean }) {
  const { t } = useWa();
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !locked && !document.querySelector("[role=listbox], [role=alertdialog], [data-pop]")) onClose(); };
    window.addEventListener("keydown", key);
    const prev = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", key); document.body.style.overflow = prev; };
  }, [onClose, locked]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div dir={dirOf(t)} className="wa-root fixed inset-0 z-[55] flex justify-end" role="dialog" aria-modal aria-label={title}>
      <button type="button" aria-label={t("Close")} className="absolute inset-0 cursor-default bg-[#0B141A]/45" onClick={() => { if (!locked) onClose(); }} />
      <div className={`relative flex h-full w-full flex-col ${t.rtl ? "shadow-[8px_0_30px_rgba(11,20,26,0.18)]" : "shadow-[-8px_0_30px_rgba(11,20,26,0.18)]"} max-md:pb-[env(safe-area-inset-bottom)]`} style={{ maxWidth: width, background: C.panel }}>
        <header className="flex h-[59px] shrink-0 items-center gap-3 px-4" style={{ background: C.teal, color: "#fff" }}>
          <Icon size={19} className="shrink-0" /><h2 className="min-w-0 flex-1 truncate text-[16px] font-medium">{title}</h2>
          <button type="button" onClick={() => { if (!locked) onClose(); }} aria-label={t("Close")} className="grid size-9 cursor-pointer place-items-center rounded-full hover:bg-white/15"><X size={20} /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{children}</div>
        {footer && <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 bg-white px-4 py-3" style={{ boxShadow: `0 -1px 0 ${C.line}` }}>{footer}</footer>}
      </div>
    </div>, document.body);
}

// ── Pickers ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Several values: a Select that adds, chips that remove. */
export function MultiPick({ value, onChange, options, placeholder, label }: { value: string[]; onChange: (v: string[]) => void; options: SelectOption[]; placeholder: string; label: string }) {
  const { t } = useWa();
  const left = options.filter((o) => !value.includes(o.value));
  return (
    <div className="min-w-0">
      {value.length > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1.5">
          {value.map((v) => { const o = options.find((x) => x.value === v); return (
            <span key={v} className="inline-flex h-7 items-center gap-1.5 rounded-full ps-2 pe-1 text-[13px]" style={{ background: C.chip, color: C.teal }}>
              {o?.icon}<span className="max-w-[160px] truncate">{o?.label ?? v}</span>
              <button type="button" onClick={() => onChange(value.filter((x) => x !== v))} aria-label={t("Remove {name}", { name: o?.label ?? v })} className="grid size-5 cursor-pointer place-items-center rounded-full hover:bg-black/10"><X size={12} /></button>
            </span>
          ); })}
        </div>
      )}
      <Select value={null} onChange={(v) => onChange([...value, v])} options={left} placeholder={left.length ? placeholder : t("Everything is picked")} disabled={!left.length} aria-label={label} searchable={left.length > 8} className={`${selectCls} w-full`} />
    </div>
  );
}
/** Times of day for a Select: every half hour, value = minutes after midnight. */
export const timeOptions = (from = 0, to = 1440): SelectOption[] => Array.from({ length: 49 }, (_, i) => i * 30).filter((m) => m >= from && m <= to)
  .map((m) => ({ value: String(m), label: m === 1440 ? "24:00" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`, icon: <Clock size={13} /> }));

const pad = (n: number) => String(n).padStart(2, "0");
const WEEK = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

// ── Words, dates and names in the team's time zone and language ───────────────────────────────────────────────────────────────
/**
 * Formatting that depends on the config: the team's time zone (`timezone`) and the screen's language.
 * `toLocal`/`fromLocal`: an instant ↔ the day and time it is on the team's clock. `plural(3, "chat")` → "3 chats", the words
 * through the dictionary. `countryName`/`languageName`: names in the screen's language.
 */
export function useFmt() {
  const { t, timezone: tz } = useWa();
  return useMemo(() => {
    const locale = intlLocale(t.locale);
    const display = (type: "region" | "language") => { try { return typeof Intl !== "undefined" && "DisplayNames" in Intl ? new Intl.DisplayNames([t.locale.replace("_", "-"), "en"], { type }) : null; } catch { return null; } };
    const names = display("region"), langNames = display("language");
    const toLocal = (iso: string | undefined): { day: Day; time: string } | null => {
      if (!iso || Number.isNaN(Date.parse(iso))) return null;
      const at = new Date(iso), l = new Date(at.getTime() + tzOffset(tz, at) * 60_000);
      return { day: { y: l.getUTCFullYear(), m: l.getUTCMonth(), d: l.getUTCDate() }, time: `${pad(l.getUTCHours())}:${pad(l.getUTCMinutes())}` };
    };
    const fromLocal = (day: Day, time: string): string => {
      const [h, m] = time.split(":").map(Number);
      return new Date(startOf(tz, day).getTime() + ((h ?? 0) * 60 + (m ?? 0)) * 60_000).toISOString();
    };
    return {
      tz, locale, toLocal, fromLocal,
      todayDay: (): Day => today(tz),
      when: (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(locale, { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : ""),
      dayOf: (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(locale, { timeZone: tz, day: "numeric", month: "short", year: "numeric" }) : ""),
      plural: (n: number, one: string, many = `${one}s`) => `${n.toLocaleString(locale === "en-GB" ? "en-US" : locale)} ${t(n === 1 ? one : many)}`,
      countryName: (code: string) => { try { return names?.of(code) ?? COUNTRIES.find((c) => c.code === code)?.name ?? code; } catch { return code; } },
      languageName: (code: string) => { try { return langNames?.of(code.replace("_", "-")) ?? code; } catch { return code; } },
    };
  }, [tz, t]);
}
export type Fmt = ReturnType<typeof useFmt>;

/**
 * The one date control here (never a native date input). `value`: "YYYY-MM-DD", or with `withTime` an ISO instant shown on the
 * team's clock. The calendar opens under the field, inside the screen.
 */
export function DateField({ value, onChange, withTime, placeholder, label, min }: { value: string | undefined; onChange: (v: string | undefined) => void; withTime?: boolean; placeholder?: string; label: string; min?: Day }) {
  const { t } = useWa();
  const { toLocal, fromLocal, tz, locale } = useFmt();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null);
  const cur = withTime ? toLocal(value) : value ? { day: parseDay(value), time: "09:00" } : null;
  const now = today(tz), rtl = t.rtl;
  const [mon, setMon] = useState({ y: (cur?.day ?? now).y, m: (cur?.day ?? now).m });
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => { const r = btn.current!.getBoundingClientRect(), w = Math.min(320, innerWidth - 16), below = innerHeight - r.bottom, left = Math.max(8, Math.min(rtl ? r.right - w : r.left, innerWidth - w - 8)); setPos(below < 400 && r.top > below ? { left, bottom: innerHeight - r.top + 6 } : { left, top: r.bottom + 6 }); };
    place();
    const away = (e: MouseEvent) => { if (!btn.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    addEventListener("resize", place); addEventListener("scroll", place, true); document.addEventListener("mousedown", away); addEventListener("keydown", esc, true);
    return () => { removeEventListener("resize", place); removeEventListener("scroll", place, true); document.removeEventListener("mousedown", away); removeEventListener("keydown", esc, true); };
  }, [open, rtl]);
  const time = cur?.time ?? "10:00", [hh, mm] = time.split(":") as [string, string];
  const emit = (d: Day, at: string) => onChange(withTime ? fromLocal(d, at) : dayKey(d));
  const text = cur ? new Date(Date.UTC(cur.day.y, cur.day.m, cur.day.d)).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) + (withTime ? ` · ${cur.time}` : "") : placeholder ?? t("Pick a date");
  const Prev = rtl ? ChevronRight : ChevronLeft, Next = rtl ? ChevronLeft : ChevronRight;
  const first = { y: mon.y, m: mon.m, d: 1 }, lead = (new Date(Date.UTC(mon.y, mon.m, 1)).getUTCDay() + 6) % 7;
  const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i - lead));
  const before = (a: Day, b: Day) => Date.UTC(a.y, a.m, a.d) < Date.UTC(b.y, b.m, b.d);
  const move = (n: number) => setMon((x) => { const d = addDays({ y: x.y, m: x.m + n, d: 1 }, 0); return { y: d.y, m: d.m }; });
  return (
    <>
      <button ref={btn} type="button" aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={`${selectCls} flex w-full cursor-pointer items-center gap-2 text-start`} style={{ color: cur ? C.ink : "#8696A0" }}>
        <CalendarDays size={15} className="shrink-0" style={{ color: C.icon }} /><span className="min-w-0 flex-1 truncate">{text}</span>
        {cur && <span role="button" tabIndex={0} aria-label={t("Clear the date")} onClick={(e) => { e.stopPropagation(); onChange(undefined); }} onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); onChange(undefined); } }} className="grid size-6 place-items-center rounded-full hover:bg-black/5" style={{ color: C.sub }}><X size={13} /></span>}
        <ChevronDown size={15} className="shrink-0 opacity-60" />
      </button>
      {open && pos && createPortal(
        <div ref={pop} data-pop role="dialog" aria-label={label} dir={dirOf(t)} className="wa-root fixed z-[1000] w-[min(320px,calc(100vw-16px))] rounded-2xl bg-white p-3 text-[14px] shadow-[0_20px_50px_-15px_rgba(11,20,26,0.45)]" style={{ ...pos, color: C.ink, boxShadow: `0 0 0 1px ${C.line}, 0 20px 50px -15px rgba(11,20,26,0.45)` }}>
          <div className="mb-2 flex gap-1.5">
            {([["Today", now], ["Tomorrow", addDays(now, 1)]] as const).map(([l, d]) => <button key={l} type="button" onClick={() => { emit(d, time); setMon({ y: d.y, m: d.m }); if (!withTime) setOpen(false); }} className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-3 text-[12.5px] font-medium" style={{ background: C.panel, color: C.teal }}><CalendarDays size={12} />{t(l)}</button>)}
          </div>
          <div className="mb-1 flex items-center justify-between">
            <IconBtn icon={Prev} label={t("Previous month")} onClick={() => move(-1)} />
            <span className="text-[14px] font-semibold">{new Date(Date.UTC(mon.y, mon.m, 1)).toLocaleDateString(locale, { month: "long", year: "numeric", timeZone: "UTC" })}</span>
            <IconBtn icon={Next} label={t("Next month")} onClick={() => move(1)} />
          </div>
          <div className="grid grid-cols-7 text-center text-[12px]" style={{ color: C.sub }}>{WEEK.map((w) => <span key={w} className="py-1">{t(w)}</span>)}</div>
          <div className="grid grid-cols-7 gap-y-0.5 text-center text-[13.5px]">
            {cells.map((d) => {
              const out = d.m !== mon.m, sel = !!cur && sameDay(d, cur.day), off = !!min && before(d, min);
              return <button key={dayKey(d)} type="button" disabled={off} onClick={() => { emit(d, time); if (!withTime) setOpen(false); }}
                className={`h-9 cursor-pointer rounded-lg tabular-nums disabled:cursor-not-allowed disabled:opacity-25 ${sel ? "font-semibold text-white" : "hover:bg-black/5"} ${out && !sel ? "opacity-40" : ""}`}
                style={sel ? { background: C.green } : sameDay(d, now) ? { color: C.teal, fontWeight: 600 } : undefined}>{d.d}</button>;
            })}
          </div>
          {withTime && (
            <div className="mt-3 space-y-2 border-t pt-3" style={{ borderColor: C.line }}>
              <div className="flex items-center gap-2">
                <Clock size={15} style={{ color: C.icon }} /><span className="flex-1 text-[13px]" style={{ color: C.sub }}>{t("Time ({zone})", { zone: tz })}</span>
                <IconBtn icon={Prev} label={t("One hour earlier")} onClick={() => emit(cur?.day ?? now, `${pad((+hh + 23) % 24)}:${mm}`)} />
                <span dir="ltr" className="w-12 text-center text-[15px] font-semibold tabular-nums">{hh}:{mm}</span>
                <IconBtn icon={Next} label={t("One hour later")} onClick={() => emit(cur?.day ?? now, `${pad((+hh + 1) % 24)}:${mm}`)} />
              </div>
              <div className="flex items-center justify-between gap-2">
                <div dir="ltr" className="flex rounded-full p-0.5" style={{ background: C.panel }}>
                  {["00", "15", "30", "45"].map((m) => <button key={m} type="button" onClick={() => emit(cur?.day ?? now, `${hh}:${m}`)} className="cursor-pointer rounded-full px-2.5 py-0.5 text-[12.5px] tabular-nums" style={mm === m ? { background: "#fff", color: C.teal, fontWeight: 600, boxShadow: "0 1px 2px rgba(11,20,26,.15)" } : { color: C.sub }}>:{m}</button>)}
                </div>
                <Btn kind="primary" small icon={Check} onClick={() => { if (!cur) emit(now, time); setOpen(false); }}>{t("Done")}</Btn>
              </div>
            </div>
          )}
        </div>, document.body)}
    </>
  );
}

// ── The WhatsApp preview ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** Text as WhatsApp shows it: links, *bold*, _italic_, ~strike~; blanks still empty stand out. */
export function Rich({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /((?:https?:\/\/|www\.)[^\s<]+[^\s<.,;:!?)\]'"»”])|(\{\{\d+\}\})/gi;
  let last = 0, m: RegExpExecArray | null, k = 0;
  const fmt = (s: string) => s.split(/(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g).map((p, i) =>
    /^\*[^*]+\*$/.test(p) ? <strong key={`${k}-${i}`}>{p.slice(1, -1)}</strong> : /^_[^_]+_$/.test(p) ? <em key={`${k}-${i}`}>{p.slice(1, -1)}</em> : /^~[^~]+~$/.test(p) ? <s key={`${k}-${i}`}>{p.slice(1, -1)}</s> : <Fragment key={`${k}-${i}`}>{p}</Fragment>);
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(<Fragment key={k++}>{fmt(text.slice(last, m.index))}</Fragment>);
    if (m[2]) parts.push(<span key={k++} className="rounded px-1 font-medium" style={{ background: C.chip, color: C.teal }}>{m[2]}</span>);
    else parts.push(<span key={k++} className="[overflow-wrap:anywhere]" style={{ color: C.link }}>{m[0]}</span>);
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(<Fragment key={k++}>{fmt(text.slice(last))}</Fragment>);
  return <>{parts}</>;
}
export type PreviewButton = { type: string; label: string };
export type PreviewHeader = { format: string; text?: string | null; mediaUrl?: string | null;
  /** A voice note played as a video: its length in seconds, size in bytes and still picture. */ voice?: { seconds: number; size: number; poster: string | null } | null;
  /** Said in place of the file while it isn't there yet ("Making the video…"). */ pending?: string | null } | null;
const BUTTON_ICON: Record<string, LucideIcon> = { QUICK_REPLY: Reply, URL: ExternalLink, PHONE_NUMBER: Phone, COPY_CODE: Copy };
/**
 * A stored file behind a link (`<mediaPath>/<32 hex>.<ext>`, whatever the media path is), as a path of this site: the only media
 * these screens load. A link to anywhere else gives null.
 */
export const ownFile = (u: string | null | undefined) => u?.replace(/^https?:\/\/[^/]+/i, "").match(/^\/(?!\/)[\w\/-]*\/[0-9a-f]{32}\.[a-z0-9]{2,4}$/)?.[0] ?? null;
export const fileSize = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
export const mmss = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds) % 60).padStart(2, "0")}`;
/** A video header as WhatsApp shows it before it plays: the picture, the round play button, the length. A click plays it here. */
function HeaderVideo({ src, voice }: { src: string; voice?: { seconds: number; size: number; poster: string | null } | null }) {
  const { t } = useWa();
  const [state, setState] = useState<"still" | "play" | "failed">("still");
  useEffect(() => setState("still"), [src]);
  const poster = ownFile(voice?.poster);
  if (state === "play") return <video src={src} poster={poster ?? undefined} controls autoPlay playsInline className="block aspect-video w-full bg-black" onError={() => setState("failed")} aria-label={t("The header video")} />;
  return (
    <button type="button" onClick={() => setState("play")} aria-label={t("Play the video")} title={t("Play it here")} className="group relative block aspect-video w-full cursor-pointer overflow-hidden bg-[#0B141A]">
      {poster
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={poster} alt="" className="size-full object-cover" />
        : <video src={`${src}#t=0.1`} preload="metadata" muted playsInline tabIndex={-1} aria-hidden className="size-full object-cover" />}
      <span className="absolute inset-0 grid place-items-center"><span className="grid size-[54px] place-items-center rounded-full bg-[#0B141A]/55 text-white transition group-hover:bg-[#0B141A]/75"><Play size={23} fill="currentColor" className="ms-[3px]" /></span></span>
      {/* As WhatsApp lays them: the length in the bottom left corner; the size opposite, so neither covers the picture's middle. */}
      <span dir="ltr" className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 rounded-full bg-[#0B141A]/60 px-2 py-[2px] text-[11px] font-medium tabular-nums text-white">
        <Video size={11} />{state === "failed" ? t("This browser can't play it") : voice ? mmss(voice.seconds) : t("Video")}
      </span>
      {voice && state !== "failed" && <span dir="ltr" className="absolute bottom-1.5 right-1.5 rounded-full bg-[#0B141A]/60 px-2 py-[2px] text-[11px] font-medium tabular-nums text-white">{fileSize(voice.size)}</span>}
    </button>
  );
}
/** The message as the person will see it: a received bubble on WhatsApp's wallpaper, its buttons under it. */
export function Bubble({ header, body, footer, buttons, language, values, headerValue }: { header?: PreviewHeader; body: string; footer?: string | null; buttons?: PreviewButton[]; language: string; values?: readonly (string | undefined)[]; headerValue?: string }) {
  const { t } = useWa();
  const rtl = isRtlLang(language), text = values ? fillVars(body, values) : body;
  const media = header && header.format !== "TEXT" && header.format !== "NONE" ? header : null;
  const MediaIcon = media?.format === "VIDEO" ? Video : media?.format === "DOCUMENT" ? FileText : ImageIcon;
  const video = media?.format === "VIDEO" && !media.pending ? ownFile(media.mediaUrl) : null;
  const show = (buttons ?? []).slice(0, 3), more = (buttons ?? []).length - show.length;
  return (
    <div dir={rtl ? "rtl" : "ltr"} className="w-full max-w-[340px]">
      <div className="relative rounded-[7.5px] rounded-ss-none bg-white px-[9px] pb-[8px] pt-[6px] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]" style={{ color: C.ink }}>
        <svg viewBox="0 1 8 12" width="8" height="12" aria-hidden className="absolute top-0 -start-[8px]" style={{ transform: rtl ? undefined : "scaleX(-1)", filter: "drop-shadow(0 1px 0.5px rgba(11,20,26,0.13))" }}><path d="M5.188 1H0v11.193l6.467-8.625C7.526 2.156 6.958 1 5.188 1z" fill="#fff" /></svg>
        {media && video && <div className="-mx-[5px] -mt-[2px] mb-1.5 overflow-hidden rounded-[5px]"><HeaderVideo src={video} voice={media.voice} /></div>}
        {media && !video && (
          <div className="-mx-[5px] -mt-[2px] mb-1.5 grid h-[150px] place-items-center overflow-hidden rounded-[5px]" style={{ background: "#E4E8EA", color: "#8696A0" }}>
            {media.format === "IMAGE" && media.mediaUrl && /^https:\/\//.test(media.mediaUrl)
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={media.mediaUrl} alt="" className="size-full object-cover" onError={(e) => { e.currentTarget.style.display = "none"; }} />
              : media.pending ? <span className="flex flex-col items-center gap-1.5 px-4 text-center text-[12px]"><Loader2 size={24} className="animate-spin" />{media.pending}</span>
              : <span className="flex flex-col items-center gap-1 text-[12px]"><MediaIcon size={30} />{media.format === "IMAGE" ? t("Image") : media.format === "VIDEO" ? t("Video") : t("PDF")}</span>}
          </div>
        )}
        {header?.format === "TEXT" && header.text && <p dir="auto" className="mb-1 text-[15px] font-semibold leading-[20px] [overflow-wrap:anywhere]">{<Rich text={headerValue ? fillVars(header.text, [headerValue]) : header.text} />}</p>}
        <p dir="auto" className="whitespace-pre-wrap text-start text-[14.2px] leading-[19px] [overflow-wrap:anywhere]">{text ? <Rich text={text} /> : <span style={{ color: "#8696A0" }}>{t("Your message shows here as you type.")}</span>}</p>
        {footer && <p dir="auto" className="mt-1 text-[13px] leading-[17px] [overflow-wrap:anywhere]" style={{ color: C.sub }}>{footer}</p>}
        <p className="mt-0.5 text-end text-[11px] leading-[15px]" style={{ color: C.sub }} dir="ltr">10:24</p>
      </div>
      {show.length > 0 && (
        <div className="mt-[3px] space-y-[3px]">
          {show.map((b, i) => { const Icon = BUTTON_ICON[b.type] ?? Reply; return (
            <div key={i} className="flex h-[36px] items-center justify-center gap-1.5 rounded-[7.5px] bg-white px-3 text-[14px] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]" style={{ color: C.link }}><Icon size={15} className="shrink-0" /><span dir="auto" className="truncate">{b.label || t("Button")}</span></div>
          ); })}
          {more > 0 && <div className="flex h-[36px] items-center justify-center gap-1.5 rounded-[7.5px] bg-white px-3 text-[14px] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]" style={{ color: C.link }}><Plus size={15} />{t("See all options ({n} more)", { n: more })}</div>}
        </div>
      )}
    </div>
  );
}
export function Wall({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`flex justify-center px-5 py-5 ${className}`} style={{ backgroundColor: C.wall, backgroundImage: "radial-gradient(rgba(11,20,26,0.045) 1px, transparent 1px)", backgroundSize: "18px 18px" }}>{children}</div>;
}

// ── Words ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Dates, plurals and names live in useFmt() above (they need the time zone and the language).
export const initials = (s: string) => (s.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0] ?? "").join("") || "?").toUpperCase();
