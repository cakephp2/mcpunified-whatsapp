"use client";
// Pieces shared by an automation and a campaign: what goes in each blank of the template, the
// sending hours and limits, and the short texts that describe an audience or a trigger in a list.
import { Select } from "./kit/Select";
import {
  CalendarClock, Coins, Hash, Link as LinkIcon, Lock, Mail, MessageCircleQuestion, Moon, Package, PackageX, PartyPopper, Repeat, ShoppingBag, Store, TrendingDown, Type, UserPlus, UserRound, Wallet,
  type LucideIcon,
} from "lucide-react";
import type { Slot } from "../server/waMarketing";
import { DEFAULT_FALLBACK, FIELDS, SOURCE_LABEL, WEEKDAYS, hhmm, type Audience, type FieldKey, type LimitDefaults, type Limits, type TriggerType, type VarMap } from "../core/rules.ts";
import { langLabel } from "../core/templateRules.ts";
import type { TFn } from "../i18n/index";
import { useT } from "./config";
import { C, Field, Flag, LANG_FLAG, Num, Switch, inputCls, selectCls, timeOptions } from "./ui";

export const TRIGGER_ICON: Record<TriggerType, LucideIcon> = {
  signup: UserPlus, store_no_product: PackageX, product_no_order: Package, store_no_order: Store, first_order: PartyPopper, no_order_since: TrendingDown, inactive: Moon,
  unanswered: MessageCircleQuestion, date: CalendarClock, credits_low: Coins, orders_locked: Lock, orders_month: ShoppingBag,
};
const FIELD_ICON: Record<FieldKey, LucideIcon> = {
  first_name: UserRound, full_name: UserRound, store_name: Store, store_link: LinkIcon, email: Mail, country: Hash, orders: ShoppingBag, orders_month: ShoppingBag, products: Package, credits: Wallet,
  locked_orders: Lock, text: Type,
};
const CAN_BE_EMPTY: FieldKey[] = ["first_name", "full_name", "store_name", "store_link", "country"];

/** A first guess for a template's blanks: {{1}} = the first name when its reviewed example is a single name (the way most
 *  templates start). The rest is left for the team to choose; the preview shows a real person before anything is confirmed. */
export function guessVars(slots: Slot[], examples: string[], langs: string[]): VarMap[] {
  const name = /^[\p{L}]{2,14}$/u.test((examples[0] ?? "").trim());
  return slots.map((s, i) => (i === 0 && s.kind === "body" && name
    ? { field: "first_name" as FieldKey, fallback: Object.fromEntries(langs.map((l) => [l, DEFAULT_FALLBACK.first_name?.[l.slice(0, 2)] ?? ""]).filter(([, v]) => v)) } : { field: "text" as FieldKey, text: "" }));
}

/** What goes in each blank. A field that can be empty for some people gets a fallback per language, else those people are skipped. */
export function VarsEditor({ slots, value, onChange, langs, examples }: { slots: Slot[]; value: VarMap[]; onChange: (v: VarMap[]) => void; langs: string[]; examples?: string[] }) {
  const t = useT();
  if (!slots.length) return <p className="text-[13.5px]" style={{ color: C.sub }}>{t("This template has no blank: everyone gets the same words.")}</p>;
  const set = (i: number, m: VarMap) => onChange(slots.map((_, j) => (j === i ? m : value[j] ?? { field: "text", text: "" })));
  return (
    <div className="space-y-2">
      {slots.map((s, i) => {
        const m = value[i] ?? { field: "text" as FieldKey, text: "" };
        return (
          <div key={`${s.kind}${s.n}`} className="rounded-lg bg-white p-3" style={{ boxShadow: `inset 0 0 0 1px ${C.line}` }}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-7 shrink-0 items-center rounded-md px-2 text-[13px] font-medium" style={{ background: C.chip, color: C.teal }}>{t(s.label)}</span>
              <Select value={m.field} aria-label={t("What goes in {blank}", { blank: t(s.label) })} className={`${selectCls} min-w-[190px] flex-1`} searchable={false}
                onChange={(f) => set(i, f === "text" ? { field: "text", text: "" } : { field: f as FieldKey, ...(DEFAULT_FALLBACK[f as FieldKey] ? { fallback: Object.fromEntries(langs.map((l) => [l, DEFAULT_FALLBACK[f as FieldKey]![l.slice(0, 2)] ?? ""]).filter(([, v]) => v)) } : {}) })}
                options={FIELDS.map((f) => { const Icon = FIELD_ICON[f.key]; return { value: f.key, label: t(f.label), hint: f.sample ? t("e.g. {sample}", { sample: f.sample }) : undefined, icon: <Icon size={14} /> }; })} />
            </div>
            {m.field === "text" ? (
              <input dir="auto" value={m.text ?? ""} onChange={(e) => set(i, { field: "text", text: e.target.value })} placeholder={examples?.[i] ? t("e.g. {sample}", { sample: examples[i]! }) : t("The text everyone gets")} aria-label={t("Text for {blank}", { blank: t(s.label) })} maxLength={200} className={`${inputCls} mt-2`} style={{ color: C.ink }} />
            ) : CAN_BE_EMPTY.includes(m.field) ? (
              <div className="mt-2 space-y-1.5">
                {langs.map((l) => (
                  <label key={l} className="flex items-center gap-2">
                    <Flag code={LANG_FLAG[l.slice(0, 2)]} /><span className="w-28 shrink-0 truncate text-[12.5px]" style={{ color: C.sub }}>{t("If empty, {language}", { language: t(langLabel(l)) })}</span>
                    <input dir="auto" value={m.fallback?.[l] ?? ""} onChange={(e) => set(i, { ...m, fallback: { ...m.fallback, [l]: e.target.value } })} placeholder={t("skip that person")} aria-label={t("Fallback for {blank} in {language}", { blank: t(s.label), language: t(langLabel(l)) })} maxLength={60} className={inputCls} style={{ color: C.ink }} />
                  </label>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** Sending hours in each person's own time, weekdays, how many a day, the frequency cap, once per person unless repeatable. */
export function LimitsEditor({ value, onChange, defaults, kind }: { value: Limits; onChange: (l: Limits) => void; defaults: LimitDefaults; kind: "campaign" | "automation" }) {
  const t = useT();
  const set = (patch: Partial<Limits>) => { const next = { ...value, ...patch }; for (const k of Object.keys(next) as (keyof Limits)[]) if (next[k] === undefined) delete next[k]; onChange(next); };
  const from = value.quietFrom ?? defaults.quietFrom, to = value.quietTo ?? defaults.quietTo, days = value.weekdays?.length ? value.weekdays : [1, 2, 3, 4, 5, 6, 7];
  return (
    <div className="space-y-4">
      <Field label={t("Sending hours")} hint={t("In each person's own time zone (from their number's country, or their account's). A message due outside these hours waits for the next opening.")}>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={String(from)} onChange={(v) => set({ quietFrom: Number(v), quietTo: Math.max(to, Number(v) + 30) })} options={timeOptions(0, 1410)} aria-label={t("From")} searchable={false} className={`${selectCls} w-28`} />
          <span className="text-[13px]" style={{ color: C.sub }}>{t("to")}</span>
          <Select value={String(to)} onChange={(v) => set({ quietFrom: Math.min(from, Number(v) - 30), quietTo: Number(v) })} options={timeOptions(30, 1440)} aria-label={t("To")} searchable={false} className={`${selectCls} w-28`} />
        </div>
      </Field>
      <Field label={t("Days")}>
        <div className="flex flex-wrap gap-1.5">
          {WEEKDAYS.map((w, i) => { const d = i + 1, on = days.includes(d); return (
            <button key={w} type="button" aria-pressed={on} onClick={() => { const next = on ? days.filter((x) => x !== d) : [...days, d].sort(); if (next.length) set({ weekdays: next.length === 7 ? undefined : next }); }}
              className="h-8 w-12 cursor-pointer rounded-full text-[13px] font-medium" style={on ? { background: C.chip, color: C.teal } : { background: "#fff", color: C.sub, boxShadow: `inset 0 0 0 1px ${C.line}` }}>{t(w)}</button>
          ); })}
        </div>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={kind === "campaign" ? t("At most a day (this campaign)") : t("At most a day (this automation)")} hint={t("Empty = no limit of its own. The account's daily limit still applies.")}>
          <Num label={t("Maximum a day")} value={value.maxPerDay} onChange={(v) => set({ maxPerDay: v })} min={1} max={100000} placeholder={t("no limit")} suffix={t("people")} className="w-full" />
        </Field>
        <Field label={t("Frequency cap")} hint={t("Our templates to one person, all campaigns and automations together. Default: {day} a day, {week} a week.", { day: defaults.capDay, week: defaults.capWeek })}>
          <div className="flex items-center gap-2">
            <Num label={t("Per 24 hours")} value={value.capDay} onChange={(v) => set({ capDay: v })} min={1} max={20} placeholder={String(defaults.capDay)} suffix={t("/ day")} className="w-full" />
            <Num label={t("Per 7 days")} value={value.capWeek} onChange={(v) => set({ capWeek: v })} min={1} max={50} placeholder={String(defaults.capWeek)} suffix={t("/ week")} className="w-full" />
          </div>
        </Field>
      </div>
      <div className="flex items-start gap-3 rounded-lg bg-white p-3" style={{ boxShadow: `inset 0 0 0 1px ${C.line}` }}>
        <Repeat size={17} className="mt-0.5 shrink-0" style={{ color: C.teal }} />
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-medium" style={{ color: C.ink }}>{kind === "campaign" ? t("Also people who already got this template") : t("The same person can get it again")}</p>
          <p className="text-[12.5px] leading-snug" style={{ color: C.sub }}>{t("Off: nobody gets the same template twice. On: again, but not before the number of days you set.")}</p>
          {value.repeatable && <div className="mt-2 flex items-center gap-2"><span className="text-[13px]" style={{ color: C.sub }}>{t("Not before")}</span><Num label={t("Days between two")} value={value.repeatDays} onChange={(v) => set({ repeatDays: v })} min={1} max={3650} placeholder="30" suffix={t("days")} className="w-32" /></div>}
        </div>
        <Switch on={!!value.repeatable} onChange={(v) => set({ repeatable: v ? true : undefined, repeatDays: v ? value.repeatDays : undefined })} label={t("Repeatable")} />
      </div>
    </div>
  );
}
/** A campaign's or an automation's hours and limits in one line, for lists. `t`: the screen's dictionary (useT()). */
export const limitsText = (l: Limits, d: LimitDefaults, t: TFn) => {
  const days = l.weekdays?.length ? l.weekdays.map((x) => t(WEEKDAYS[x - 1] ?? "")).join(" ") : t("every day");
  const hours = t("{from} to {to} their time, {days}", { from: hhmm(l.quietFrom ?? d.quietFrom), to: hhmm(l.quietTo ?? d.quietTo), days });
  return l.maxPerDay ? `${hours}${t(", {n} a day at most", { n: l.maxPerDay })}` : hours;
};

// "2 to 5 stores", "3+ orders", "up to 10 products": one sentence per unit, so a language can order the words its own way.
const rangeText = (r: { min?: number; max?: number }, unit: string, none: string, t: TFn) =>
  r.max === 0 ? t(none) : r.min !== undefined && r.max !== undefined ? t(`{min} to {max} ${unit}`, { min: r.min, max: r.max }) : r.min !== undefined ? t(`{min}+ ${unit}`, { min: r.min }) : t(`up to {max} ${unit}`, { max: r.max ?? 0 });
const BILLING: Record<string, string> = { paid: "bought credits", never_paid: "never bought", has_credits: "has credits", no_credits: "no credits", locked: "orders waiting" };
const intlName = (type: "region" | "language", locale: string) => (code: string) => { try { return new Intl.DisplayNames([locale.replace("_", "-"), "en"], { type }).of(code.replace("_", "-")) ?? code; } catch { return code; } };
/** An audience in a few words, for lists. `t`: the screen's dictionary; `fmt` (useFmt()) is optional: without it the country and
 *  language names come straight from the browser, in the dictionary's language. */
export function audienceWords(a: Audience, t: TFn, fmt?: { countryName: (code: string) => string; languageName: (code: string) => string }): string[] {
  const countryName = fmt?.countryName ?? intlName("region", t.locale), languageName = fmt?.languageName ?? intlName("language", t.locale);
  const out: string[] = [];
  if (a.countries?.length) out.push(a.countries.length > 3 ? t("{n} countries", { n: a.countries.length }) : a.countries.map(countryName).join(", "));
  if (a.languages?.length) out.push(a.languages.map(languageName).join(", "));
  if (a.zones?.length) out.push(a.zones.length > 1 ? t("{n} time zones", { n: a.zones.length }) : a.zones[0]!.split("/").pop()!.replace(/_/g, " "));
  if (a.signupDays?.max !== undefined) out.push(t("signed up in the last {n} days", { n: a.signupDays.max }));
  if (a.signupDays?.min !== undefined) out.push(t("signed up {n}+ days ago", { n: a.signupDays.min }));
  if (a.signup?.from || a.signup?.to) out.push(t("signed up {from} to {to}", { from: a.signup.from ?? "…", to: a.signup.to ?? t("today") }));
  if (a.seenDays?.max !== undefined) out.push(t("seen in the last {n} days", { n: a.seenDays.max }));
  if (a.seenDays?.min !== undefined) out.push(t("away {n}+ days", { n: a.seenDays.min }));
  if (a.stores) out.push(rangeText(a.stores, "stores", "no store", t));
  if (a.products) out.push(rangeText(a.products, "products", "no product", t));
  if (a.live !== undefined) out.push(a.live ? t("store published") : t("store not published"));
  if (a.orders) out.push(rangeText(a.orders, "orders", "no order", t));
  if (a.orders30d) out.push(t("{orders} in 30 days", { orders: rangeText(a.orders30d, "orders", "no order", t) }));
  if (a.revenue) out.push(t("revenue {amount}", { amount: rangeText(a.revenue, "USD", "none", t) }));
  if (a.billing?.length) out.push(a.billing.map((b) => t(BILLING[b] ?? b)).join(t(" or ")));
  if (a.chatted) out.push(a.chatted === "yes" ? t("wrote to us before") : t("never wrote to us"));
  if (a.quietDays) out.push(t("not contacted for {n} days", { n: a.quietDays }));
  if (a.partners?.length) out.push(a.partners.includes("none") && a.partners.length === 1 ? t("no Partner") : t("from a Partner"));
  if (a.sources?.length) out.push(a.sources.map((x) => t(SOURCE_LABEL[x] ?? x)).join(", "));
  if (a.team) out.push(t("team included"));
  return out.length ? out : [t("everyone with a number")];
}
