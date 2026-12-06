// Calendar days and date filters in a given time zone (not the browser's): "today" starts at midnight where the business is.

/** Minutes the timezone is ahead of UTC at a given moment. */
export function tzOffset(tz: string, at: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return (Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - at.getTime()) / 60000;
}

/** A calendar day in the given timezone. Months are 0-based like Date. */
export type Day = { y: number; m: number; d: number };
export const dayKey = (x: Day) => `${x.y}-${String(x.m + 1).padStart(2, "0")}-${String(x.d).padStart(2, "0")}`;
export const parseDay = (s: string): Day => { const [y, m, d] = s.split("-").map(Number); return { y: y!, m: m! - 1, d: d! }; };
/** Normalizes overflow (day 0, day 32, month 12 …). */
export const addDays = (x: Day, n: number): Day => { const t = new Date(Date.UTC(x.y, x.m, x.d + n)); return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate() }; };
export const sameDay = (a: Day, b: Day) => a.y === b.y && a.m === b.m && a.d === b.d;
export const before = (a: Day, b: Day) => Date.UTC(a.y, a.m, a.d) < Date.UTC(b.y, b.m, b.d);

export function today(tz: string): Day {
  const now = new Date();
  const local = new Date(now.getTime() + tzOffset(tz, now) * 60000);
  return { y: local.getUTCFullYear(), m: local.getUTCMonth(), d: local.getUTCDate() };
}
/** The instant a local day begins. */
export function startOf(tz: string, x: Day) {
  const wall = Date.UTC(x.y, x.m, x.d);
  return new Date(wall - tzOffset(tz, new Date(wall)) * 60000);
}

export const PRESETS = [
  { key: "today", k: "period.today" },
  { key: "yesterday", k: "period.yesterday" },
  { key: "this_week", k: "period.thisWeek" },
  { key: "last_7", k: "period.last7" },
  { key: "last_30", k: "period.last30" },
  { key: "this_month", k: "period.thisMonth" },
  { key: "last_month", k: "period.lastMonth" },
  { key: "last_3_months", k: "period.last3Months" },
] as const;
export type Preset = (typeof PRESETS)[number]["key"];
/** "all", a preset, or a custom "YYYY-MM-DD..YYYY-MM-DD" (both days included). */
export type DateFilter = "all" | Preset | `${string}..${string}`;

/** First and last day (inclusive) of a filter, in the given timezone. */
export function dayRange(f: DateFilter, tz: string): { from: Day; to: Day } | null {
  if (f === "all") return null;
  const t = today(tz);
  if (f.includes("..")) { const [a, b] = f.split(".."); return { from: parseDay(a!), to: parseDay(b!) }; }
  const dow = (new Date(Date.UTC(t.y, t.m, t.d)).getUTCDay() + 6) % 7; // Monday = 0
  switch (f) {
    case "today": return { from: t, to: t };
    case "yesterday": { const y = addDays(t, -1); return { from: y, to: y }; }
    case "this_week": return { from: addDays(t, -dow), to: t };
    case "last_7": return { from: addDays(t, -6), to: t };
    case "last_30": return { from: addDays(t, -29), to: t };
    case "this_month": return { from: { ...t, d: 1 }, to: t };
    case "last_month": { const end = addDays({ ...t, d: 1 }, -1); return { from: { ...end, d: 1 }, to: end }; }
    case "last_3_months": return { from: addDays({ y: t.y, m: t.m - 2, d: 1 }, 0), to: t };
  }
  return null;
}
/** The filter as instants: since (inclusive) and until (exclusive). */
export function instantRange(f: DateFilter, tz: string) {
  const r = dayRange(f, tz);
  return r ? { since: startOf(tz, r.from), until: startOf(tz, addDays(r.to, 1)) } : null;
}
/** The filter's name in the interface language (t = useT()). */
export function label(f: DateFilter, tz: string, t: ((k: "period.all" | (typeof PRESETS)[number]["k"]) => string) & { locale: string }) {
  if (f === "all") return t("period.all");
  const p = PRESETS.find((x) => x.key === f);
  if (p) return t(p.k);
  const r = dayRange(f, tz)!;
  const fmt = (x: Day) => new Date(Date.UTC(x.y, x.m, x.d)).toLocaleDateString(t.locale === "ar" ? "ar-u-nu-latn" : t.locale, { day: "numeric", month: "short", timeZone: "UTC" });
  return sameDay(r.from, r.to) ? fmt(r.from) : `${fmt(r.from)} – ${fmt(r.to)}`;
}
