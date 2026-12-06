"use client";
// The audience builder, used by campaigns and automations. Filters are added from one menu and combine with AND; each is a fact
// the host really knows of a contact (core/rules.ts matchAudience). The count beside it comes from the server, worked out by the
// same code that sends. A host that has no stores, orders or credits narrows the menu with the config's `audienceFields`.
import type { ReactNode } from "react";
import { Select, type SelectOption } from "./kit/Select";
import {
  Activity, ArrowLeftRight, Ban, BellOff, CalendarDays, Check, CircleDollarSign, Clock, Copy, Eye, Flag as FlagIcon, Globe, Handshake, Languages, ListFilter, Megaphone, MessageCircle, Package, PhoneOff,
  Repeat, ShieldCheck, ShoppingBag, Store, Timer, TrendingUp, UserX, Users, Wallet, X, type LucideIcon,
} from "lucide-react";
import type { AudienceMeta, SamplePerson } from "../server/waAudience";
import { REASON_LABEL, SOURCE_LABEL, type Audience, type Billing, type Range, type Reason } from "../core/rules.ts";
import { useT, useWa } from "./config";
import { C, DateField, Flag, LANG_FLAG, MultiPick, Num, Skeleton, initials, selectCls, useFmt } from "./ui";

export type AudienceFilterKey = "country" | "language" | "zone" | "signup" | "stores" | "products" | "live" | "orders" | "orders30d" | "revenue" | "billing" | "seen" | "chatted" | "quiet" | "partner" | "source" | "team";
type Key = AudienceFilterKey;
// label and hint are English sentences (the dictionary keys), translated where they are drawn; "{brand}" is filled from the config.
type Def = { key: Key; label: string; hint: string; Icon: LucideIcon; on: (a: Audience) => boolean; add: (a: Audience) => Audience; drop: (a: Audience) => Audience };
const without = <K extends keyof Audience>(a: Audience, ...keys: K[]) => { const b = { ...a }; for (const k of keys) delete b[k]; return b; };
const FILTERS: Def[] = [
  { key: "country", label: "Country", hint: "From the number's country code, or the store's country", Icon: Globe, on: (a) => !!a.countries, add: (a) => ({ ...a, countries: [] }), drop: (a) => without(a, "countries", "countryBy") },
  { key: "language", label: "Language", hint: "The language they use {brand} in", Icon: Languages, on: (a) => !!a.languages, add: (a) => ({ ...a, languages: [] }), drop: (a) => without(a, "languages") },
  { key: "zone", label: "Time zone", hint: "Where the number lives", Icon: Clock, on: (a) => !!a.zones, add: (a) => ({ ...a, zones: [] }), drop: (a) => without(a, "zones") },
  { key: "signup", label: "Signed up", hint: "In the last days, long ago, or between two dates", Icon: CalendarDays, on: (a) => !!a.signup || !!a.signupDays, add: (a) => ({ ...a, signupDays: { max: 7 } }), drop: (a) => without(a, "signup", "signupDays") },
  { key: "seen", label: "Last seen on {brand}", hint: "Active lately, or away for a while", Icon: Activity, on: (a) => !!a.seenDays, add: (a) => ({ ...a, seenDays: { min: 14 } }), drop: (a) => without(a, "seenDays") },
  { key: "stores", label: "Stores", hint: "Has a store, none, or several", Icon: Store, on: (a) => !!a.stores, add: (a) => ({ ...a, stores: { min: 1 } }), drop: (a) => without(a, "stores") },
  { key: "products", label: "Products", hint: "Has products, or none yet", Icon: Package, on: (a) => !!a.products, add: (a) => ({ ...a, products: { max: 0 } }), drop: (a) => without(a, "products") },
  { key: "live", label: "Store published", hint: "A live theme, or not yet", Icon: Eye, on: (a) => a.live !== undefined, add: (a) => ({ ...a, live: false }), drop: (a) => without(a, "live") },
  { key: "orders", label: "Orders, all time", hint: "Buyer orders: online store and WhatsApp", Icon: ShoppingBag, on: (a) => !!a.orders, add: (a) => ({ ...a, orders: { min: 1 } }), drop: (a) => without(a, "orders") },
  { key: "orders30d", label: "Orders, last 30 days", hint: "Who is selling right now", Icon: TrendingUp, on: (a) => !!a.orders30d, add: (a) => ({ ...a, orders30d: { min: 1 } }), drop: (a) => without(a, "orders30d") },
  { key: "revenue", label: "Revenue", hint: "All time, in US dollars", Icon: CircleDollarSign, on: (a) => !!a.revenue, add: (a) => ({ ...a, revenue: { min: 100 } }), drop: (a) => without(a, "revenue") },
  { key: "billing", label: "Credits and billing", hint: "Bought credits or not, has credits, orders waiting", Icon: Wallet, on: (a) => !!a.billing, add: (a) => ({ ...a, billing: [] }), drop: (a) => without(a, "billing") },
  { key: "chatted", label: "WhatsApp chat", hint: "Wrote to us before, or never", Icon: MessageCircle, on: (a) => !!a.chatted, add: (a) => ({ ...a, chatted: "no" }), drop: (a) => without(a, "chatted") },
  { key: "quiet", label: "Not contacted lately", hint: "Nothing from us on WhatsApp for some days", Icon: BellOff, on: (a) => !!a.quietDays, add: (a) => ({ ...a, quietDays: 7 }), drop: (a) => without(a, "quietDays") },
  { key: "partner", label: "Partner", hint: "Came through a Partner's link, or not", Icon: Handshake, on: (a) => !!a.partners, add: (a) => ({ ...a, partners: [] }), drop: (a) => without(a, "partners") },
  { key: "source", label: "Came from", hint: "Facebook ads, Instagram, Google, direct…", Icon: Megaphone, on: (a) => !!a.sources, add: (a) => ({ ...a, sources: [] }), drop: (a) => without(a, "sources") },
  { key: "team", label: "Team and test accounts", hint: "Left out unless you add this", Icon: ShieldCheck, on: (a) => !!a.team, add: (a) => ({ ...a, team: true }), drop: (a) => without(a, "team") },
];
/** Every filter the builder knows: the values the config's `audienceFields` may list. */
export const AUDIENCE_FILTER_KEYS: AudienceFilterKey[] = FILTERS.map((f) => f.key);
const BILLING: { value: Billing; label: string }[] = [
  { value: "paid", label: "Bought credits" }, { value: "never_paid", label: "Never bought credits" }, { value: "has_credits", label: "Has credits now" },
  { value: "no_credits", label: "No credits left" }, { value: "locked", label: "Orders waiting for credits" },
];

/** A number range with the two usual cases one click away. `unit`, `some` and `none` arrive translated. */
function RangeRow({ value, onChange, unit, some, none }: { value: Range | undefined; onChange: (r: Range) => void; unit: string; some?: string; none?: string }) {
  const t = useT();
  const r = value ?? {};
  const mode = some && r.min === 1 && r.max === undefined ? "some" : none && r.max === 0 && r.min === undefined ? "none" : "range";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {(some || none) && (
        <Select value={mode} aria-label={t("Kind")} searchable={false} className={`${selectCls} w-44`} onChange={(m) => onChange(m === "some" ? { min: 1 } : m === "none" ? { max: 0 } : { min: 1, max: 10 })}
          options={[...(some ? [{ value: "some", label: some, icon: <Check size={13} /> }] : []), ...(none ? [{ value: "none", label: none, icon: <Ban size={13} /> }] : []), { value: "range", label: t("Between two numbers"), icon: <ArrowLeftRight size={13} /> }]} />
      )}
      {mode === "range" && <>
        <Num label={t("At least ({unit})", { unit })} value={r.min} onChange={(v) => onChange({ ...(v !== undefined ? { min: v } : {}), ...(r.max !== undefined ? { max: r.max } : {}) })} placeholder={t("at least")} className="w-28" />
        <span className="text-[13px]" style={{ color: C.sub }}>{t("to")}</span>
        <Num label={t("At most ({unit})", { unit })} value={r.max} onChange={(v) => onChange({ ...(r.min !== undefined ? { min: r.min } : {}), ...(v !== undefined ? { max: v } : {}) })} placeholder={t("no limit")} className="w-28" />
        <span className="text-[13px]" style={{ color: C.sub }}>{unit}</span>
      </>}
    </div>
  );
}

export function AudienceBuilder({ value, onChange, meta }: { value: Audience; onChange: (a: Audience) => void; meta: AudienceMeta | null }) {
  const { t, brand, audienceFields } = useWa();
  const { countryName, languageName } = useFmt();
  const blanks = { brand: brand.name, contact: brand.contactWord, contacts: brand.contactWordPlural };
  // A filter the host does not offer but that is already saved still shows, and can be removed.
  const active = FILTERS.filter((f) => f.on(value)), rest = FILTERS.filter((f) => !f.on(value) && (!audienceFields || audienceFields.includes(f.key)));
  const set = (patch: Partial<Audience>) => onChange({ ...value, ...patch });
  const countries: SelectOption[] = (meta?.countries ?? []).map((c) => ({ value: c.code, label: `${countryName(c.code)} · ${c.n}`, icon: <Flag code={c.code} />, keywords: c.code }));
  const languages: SelectOption[] = (meta?.languages ?? []).map((l) => ({ value: l.code, label: `${languageName(l.code)} · ${l.n}`, icon: <Flag code={LANG_FLAG[l.code]} /> }));
  const zones: SelectOption[] = (meta?.zones ?? []).map((z) => ({ value: z.zone, label: `${z.zone.replace(/_/g, " ")} · ${z.n}`, icon: <Clock size={13} /> }));
  const partners: SelectOption[] = [{ value: "any", label: t("Any Partner"), icon: <Handshake size={13} /> }, { value: "none", label: t("No Partner"), icon: <UserX size={13} /> },
    ...(meta?.partners ?? []).map((p) => ({ value: p.id, label: `${p.name} · ${p.n}`, icon: <Handshake size={13} /> }))];
  const sources: SelectOption[] = (meta?.sources ?? []).map((s) => ({ value: s.id, label: `${t(SOURCE_LABEL[s.id] ?? s.id)} · ${s.n}`, icon: <Megaphone size={13} /> }));
  const signupMode = value.signup ? "dates" : value.signupDays?.min !== undefined ? "older" : "recent";
  const seenMode = value.seenDays?.max !== undefined ? "recent" : "away";

  const body: Record<Key, () => ReactNode> = {
    country: () => (
      <div className="space-y-2">
        <MultiPick label={t("Countries")} placeholder={t("Add a country")} value={value.countries ?? []} onChange={(v) => set({ countries: v })} options={countries} />
        <Select value={value.countryBy ?? "either"} onChange={(v) => set({ countryBy: v === "either" ? undefined : (v as "phone" | "store") })} aria-label={t("Which country")} searchable={false} className={`${selectCls} w-full`}
          options={[{ value: "either", label: t("Their number or their store is there"), icon: <Globe size={13} /> }, { value: "phone", label: t("Their number is from there"), icon: <MessageCircle size={13} /> }, { value: "store", label: t("Their store is there"), icon: <Store size={13} /> }]} />
      </div>),
    language: () => <MultiPick label={t("Languages")} placeholder={t("Add a language")} value={value.languages ?? []} onChange={(v) => set({ languages: v })} options={languages} />,
    zone: () => <MultiPick label={t("Time zones")} placeholder={t("Add a time zone")} value={value.zones ?? []} onChange={(v) => set({ zones: v })} options={zones} />,
    signup: () => (
      <div className="flex flex-wrap items-center gap-2">
        <Select value={signupMode} aria-label={t("When")} searchable={false} className={`${selectCls} w-44`}
          onChange={(m) => onChange(m === "dates" ? { ...without(value, "signupDays"), signup: {} } : { ...without(value, "signup"), signupDays: m === "older" ? { min: 30 } : { max: 7 } })}
          options={[{ value: "recent", label: t("In the last…"), icon: <Timer size={13} /> }, { value: "older", label: t("More than… ago"), icon: <CalendarDays size={13} /> }, { value: "dates", label: t("Between two dates"), icon: <CalendarDays size={13} /> }]} />
        {signupMode === "dates" ? <>
          <span className="w-44"><DateField label={t("From")} placeholder={t("From any date")} value={value.signup?.from} onChange={(v) => set({ signup: { ...(v ? { from: v } : {}), ...(value.signup?.to ? { to: value.signup.to } : {}) } })} /></span>
          <span className="w-44"><DateField label={t("To")} placeholder={t("Until today")} value={value.signup?.to} onChange={(v) => set({ signup: { ...(value.signup?.from ? { from: value.signup.from } : {}), ...(v ? { to: v } : {}) } })} /></span>
        </> : <Num label={t("Days")} suffix={t("days")} className="w-32" min={1} max={3650} value={signupMode === "older" ? value.signupDays?.min : value.signupDays?.max} onChange={(v) => set({ signupDays: signupMode === "older" ? { min: v ?? 1 } : { max: v ?? 1 } })} />}
      </div>),
    seen: () => (
      <div className="flex flex-wrap items-center gap-2">
        <Select value={seenMode} aria-label={t("Seen")} searchable={false} className={`${selectCls} w-52`} onChange={(m) => set({ seenDays: m === "recent" ? { max: 7 } : { min: 14 } })}
          options={[{ value: "recent", label: t("Seen in the last…"), icon: <Activity size={13} /> }, { value: "away", label: t("Not seen for at least…"), icon: <Timer size={13} /> }]} />
        <Num label={t("Days")} suffix={t("days")} className="w-32" min={1} max={3650} value={seenMode === "recent" ? value.seenDays?.max : value.seenDays?.min} onChange={(v) => set({ seenDays: seenMode === "recent" ? { max: v ?? 1 } : { min: v ?? 1 } })} />
      </div>),
    stores: () => <RangeRow unit={t("stores")} some={t("Has a store")} none={t("No store yet")} value={value.stores} onChange={(r) => set({ stores: r })} />,
    products: () => <RangeRow unit={t("products")} some={t("Has products")} none={t("No product yet")} value={value.products} onChange={(r) => set({ products: r })} />,
    live: () => <Select value={value.live ? "yes" : "no"} onChange={(v) => set({ live: v === "yes" })} aria-label={t("Published")} searchable={false} className={`${selectCls} w-56`}
      options={[{ value: "yes", label: t("Store is published"), icon: <Eye size={13} /> }, { value: "no", label: t("Not published yet"), icon: <Eye size={13} /> }]} />,
    orders: () => <RangeRow unit={t("orders")} some={t("Got at least one order")} none={t("No order yet")} value={value.orders} onChange={(r) => set({ orders: r })} />,
    orders30d: () => <RangeRow unit={t("orders")} some={t("Sold in the last 30 days")} none={t("Nothing in 30 days")} value={value.orders30d} onChange={(r) => set({ orders30d: r })} />,
    revenue: () => <RangeRow unit="USD" value={value.revenue} onChange={(r) => set({ revenue: r })} />,
    billing: () => <MultiPick label={t("Billing")} placeholder={t("Add a case (any of them matches)")} value={value.billing ?? []} onChange={(v) => set({ billing: v as Billing[] })} options={BILLING.map((b) => ({ value: b.value, label: t(b.label), icon: <Wallet size={13} /> }))} />,
    chatted: () => <Select value={value.chatted ?? "no"} onChange={(v) => set({ chatted: v as "yes" | "no" })} aria-label={t("Chat")} searchable={false} className={`${selectCls} w-64`}
      options={[{ value: "yes", label: t("Wrote to us on WhatsApp before"), icon: <MessageCircle size={13} /> }, { value: "no", label: t("Never wrote to us"), icon: <MessageCircle size={13} /> }]} />,
    quiet: () => <div className="flex items-center gap-2"><span className="text-[13.5px]" style={{ color: C.sub }}>{t("Nothing from us for")}</span><Num label={t("Days")} suffix={t("days")} className="w-32" min={1} max={3650} value={value.quietDays} onChange={(v) => set({ quietDays: v ?? 1 })} /></div>,
    partner: () => <MultiPick label={t("Partners")} placeholder={t("Add a Partner")} value={value.partners ?? []} onChange={(v) => set({ partners: v })} options={partners} />,
    source: () => <MultiPick label={t("Sources")} placeholder={t("Add where they came from")} value={value.sources ?? []} onChange={(v) => set({ sources: v })} options={sources} />,
    team: () => <p className="text-[13.5px]" style={{ color: C.sub }}>{t("Your own team and test accounts are included. Remove this to leave them out again.")}</p>,
  };

  return (
    <div className="space-y-2">
      {active.length === 0 && (
        <p className="flex items-center gap-2 rounded-lg bg-white px-3 py-2.5 text-[13.5px]" style={{ color: C.sub, boxShadow: `inset 0 0 0 1px ${C.line}` }}>
          <Users size={16} style={{ color: C.teal }} />{t("No filter: everyone with a WhatsApp number in your {contacts}.", blanks)}
        </p>
      )}
      {active.map((f) => { const label = t(f.label, blanks); return (
        <div key={f.key} className="rounded-lg bg-white p-3" style={{ boxShadow: `inset 0 0 0 1px ${C.line}` }}>
          <div className="mb-2 flex items-center gap-2">
            <f.Icon size={16} style={{ color: C.teal }} className="shrink-0" /><span className="min-w-0 flex-1 truncate text-[13.5px] font-medium" style={{ color: C.ink }}>{label}</span>
            <button type="button" onClick={() => onChange(f.drop(value))} aria-label={t("Remove the {name} filter", { name: label })} title={t("Remove this filter")} className="grid size-7 cursor-pointer place-items-center rounded-full hover:bg-black/5" style={{ color: C.sub }}><X size={15} /></button>
          </div>
          {meta ? body[f.key]() : <Skeleton rows={1} />}
        </div>
      ); })}
      {rest.length > 0 && (
        <Select value={null} onChange={(k) => { const f = FILTERS.find((x) => x.key === k); if (f) onChange(f.add(value)); }} placeholder={active.length ? t("Add another filter") : t("Add a filter")} aria-label={t("Add a filter")} searchable menuWidth={320}
          className={`${selectCls} w-full cursor-pointer font-medium text-[#008069]`} options={rest.map((f) => ({ value: f.key, label: t(f.label, blanks), hint: t(f.hint, blanks), icon: <f.Icon size={15} /> }))} />
      )}
    </div>
  );
}
const REASON_ICON: Partial<Record<Reason, LucideIcon>> = { stopped: Ban, contacted_recently: BellOff, no_phone: PhoneOff, duplicate: Copy, team: ShieldCheck, suspended: UserX, us_marketing: FlagIcon, already_got: Repeat, missing_variable: ListFilter };
/** Who is left out, and why: one line per reason, the biggest first. */
export function Excluded({ excluded }: { excluded: Partial<Record<Reason, number>> }) {
  const t = useT();
  const rows = (Object.entries(excluded) as [Reason, number][]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (!rows.length) return <p className="text-[13px]" style={{ color: C.sub }}>{t("Nobody who matches is left out.")}</p>;
  return (
    <ul className="space-y-1">
      {rows.map(([why, n]) => { const Icon = REASON_ICON[why] ?? ListFilter; return (
        <li key={why} className="flex items-center gap-2 text-[13px]" style={{ color: C.sub }}><Icon size={14} className="shrink-0" /><span className="min-w-0 flex-1 truncate">{t(REASON_LABEL[why] ?? why)}</span><span className="tabular-nums font-medium" style={{ color: C.ink }}>{n.toLocaleString("en-US")}</span></li>
      ); })}
    </ul>
  );
}
export function People({ sample }: { sample: SamplePerson[] }) {
  if (!sample.length) return null;
  return (
    <ul className="space-y-1.5">
      {sample.map((p, i) => (
        <li key={i} className="flex items-center gap-2 text-[13px]">
          <span className="grid size-7 shrink-0 place-items-center rounded-full text-[10.5px] font-medium" style={{ background: C.panel, color: C.icon }}>{initials(p.name)}</span>
          <span className="min-w-0 flex-1 truncate" style={{ color: C.ink }}><bdi>{p.name}</bdi>{p.shop && <span style={{ color: C.sub }}> · <bdi>{p.shop}</bdi></span>}</span>
          <Flag code={p.country} size={16} />
        </li>
      ))}
    </ul>
  );
}
/** "N people match", who is left out and why, a few names. `unit` arrives translated (default "will get it"). */
export function AudienceResult({ loading, count, matched, total, excluded, sample, unit, children }: { loading: boolean; count: number | null; matched?: number; total?: number; excluded?: Partial<Record<Reason, number>>; sample?: SamplePerson[]; unit?: string; children?: ReactNode }) {
  const t = useT();
  const { plural } = useFmt();
  return (
    <div className="rounded-xl bg-white p-4" style={{ boxShadow: `0 0 0 1px ${C.line}` }} aria-live="polite" aria-busy={loading}>
      <div className="flex items-end gap-2">
        <Users size={22} style={{ color: C.teal }} className="mb-1 shrink-0" />
        {count === null ? <span className="mb-1 block h-7 w-24 animate-pulse rounded" style={{ background: C.panel }} /> : <span className={`text-[30px] font-semibold leading-none tabular-nums transition-opacity ${loading ? "opacity-40" : ""}`} style={{ color: C.ink }}>{count.toLocaleString("en-US")}</span>}
        <span className="mb-0.5 text-[14px]" style={{ color: C.sub }}>{count === 1 ? t("person") : t("people")} {unit ?? t("will get it")}</span>
      </div>
      {count !== null && matched !== undefined && total !== undefined && <p className="mt-1 text-[12.5px]" style={{ color: C.sub }}>{t("{accounts} match the filters, out of {total}. Only accounts that gave a WhatsApp number can be written to.", { accounts: plural(matched, "account"), total: total.toLocaleString("en-US") })}</p>}
      {count !== null && excluded && <div className="mt-3 border-t pt-3" style={{ borderColor: C.line }}><p className="mb-1.5 text-[12px] font-medium uppercase tracking-wide" style={{ color: C.sub }}>{t("Left out, always")}</p><Excluded excluded={excluded} /></div>}
      {count !== null && sample && sample.length > 0 && <div className="mt-3 border-t pt-3" style={{ borderColor: C.line }}><p className="mb-1.5 text-[12px] font-medium uppercase tracking-wide" style={{ color: C.sub }}>{t("Some of them")}</p><People sample={sample} /></div>}
      {children}
    </div>
  );
}
