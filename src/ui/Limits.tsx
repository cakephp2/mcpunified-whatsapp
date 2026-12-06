"use client";
// Limits: everything that keeps the WhatsApp number out of trouble with Meta. The number's
// health as WhatsApp reports it, the one switch that stops every campaign and automation, the pace, the frequency cap, the default
// sending hours, when sending stops by itself, and Meta's prices (typed here once, for the cost estimates). What can never be
// switched off is listed at the bottom.
import { useEffect, useMemo, useState } from "react";
import { askConfirm } from "./kit/Confirm";
import { Select } from "./kit/Select";
import { COUNTRIES } from "../core/countries.ts";
import { Activity, AlertCircle, Ban, CircleCheck, CircleDollarSign, CirclePause, Clock, Gauge, Globe, HeartPulse, Lock, Play, Plus, RefreshCw, Save, ShieldCheck, Timer, Trash2, Undo2, Users } from "lucide-react";
import type { Rates } from "../server/waAudience";
import type { Health, MktSettings } from "../server/waMarketing";
import type { TFn } from "../i18n/index";
import { useWa } from "./config";
import { Banner, Btn, C, Card, Field, Flag, IconBtn, Num, Pill, SectionHead, Skeleton, TONE, inputCls, selectCls, timeOptions, useFmt, type ToastFn } from "./ui";

type Form = { throttleMs: number; dailyCap: number; capDay: number; capWeek: number; quietFrom: number; quietTo: number; failStopPct: number; rates: [string, string, string][] };
const formOf = (s: MktSettings): Form => ({ throttleMs: s.throttleMs, dailyCap: s.dailyCap, capDay: s.capDay, capWeek: s.capWeek, quietFrom: s.quietFrom, quietTo: s.quietTo, failStopPct: s.failStopPct,
  rates: Object.entries(s.rates).map(([code, r]) => [code, r.MARKETING !== undefined ? String(r.MARKETING) : "", r.UTILITY !== undefined ? String(r.UTILITY) : ""]) });
const ratesOf = (f: Form): Rates => Object.fromEntries(f.rates.filter(([c]) => c).map(([c, m, u]) => [c, { ...(m.trim() ? { MARKETING: Number(m) } : {}), ...(u.trim() ? { UTILITY: Number(u) } : {}) }]));
const PACE = [1, 2, 3, 5, 10, 20, 30, 60];
const paceLabel = (seconds: number, t: TFn) => (seconds === 1 ? t("every second") : t("every {n} seconds", { n: seconds }));
const TIERS = [250, 2000, 10000, 100000];
const QUALITY: Record<string, { label: string; tone: "good" | "warn" | "bad" | "neutral" }> = { GREEN: { label: "High quality", tone: "good" }, YELLOW: { label: "Medium quality", tone: "warn" }, RED: { label: "Low quality", tone: "bad" } };
/** What a WhatsApp refusal means for the team, in plain words. `error` is WhatsApp's own (English) message; `t` translates the advice. */
export function healthAdvice(error: string, t: TFn): string {
  if (/payment|billing|eligibility/i.test(error)) return t("WhatsApp can't charge the business account: no valid payment method, a failed payment or an unpaid balance. It is fixed in Meta Business Suite › Billing & payments › the WhatsApp Business account. Until then every template fails, the welcome and automatic notices too.");
  if (/spam|rate limit/i.test(error)) return t("WhatsApp is slowing the number down after too many blocked or reported messages. Stop every send and wait: it lifts by itself when the quality recovers.");
  if (/locked|restricted|disabled|policy/i.test(error)) return t("WhatsApp restricted the account. Look at Meta Business Suite › Account quality for the reason and the appeal.");
  return t("WhatsApp refuses the number's messages. Look at the WhatsApp Business account in Meta for the reason.");
}

export function LimitsSection({ toast, settings, health, onSettings, onHealth }: { toast: ToastFn; settings: MktSettings | null; health: Health | null; onSettings: (s: MktSettings) => void; onHealth: (h: Health) => void }) {
  const { t, api, brand } = useWa(), { countryName, when } = useFmt();
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState<"save" | "pause" | "health" | null>(null);
  useEffect(() => { if (settings && !form) setForm(formOf(settings)); }, [settings, form]);
  const saved = useMemo(() => (settings ? formOf(settings) : null), [settings]);
  const dirty = !!form && !!saved && JSON.stringify(form) !== JSON.stringify(saved);
  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));

  async function save() {
    if (!form) return;
    if (form.rates.some(([, m, u]) => [m, u].some((x) => x.trim() && !(Number(x) >= 0 && Number(x) <= 5)))) return toast(t("A price is a number of dollars, like 0.05."), "error");
    setBusy("save");
    try { const j = await api<{ settings: MktSettings }>({ action: "settingsSave", ...form, rates: ratesOf(form) }); onSettings(j.settings); setForm(formOf(j.settings)); toast(t("Limits saved")); }
    catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function pause(on: boolean) {
    if (!(await askConfirm(on
      ? { title: t("Pause every campaign and automation?"), tone: "neutral", confirm: t("Pause everything"), cancel: t("Cancel"), body: t("Nothing more leaves until someone resumes here. Chats, the AI's answers, the welcome and automatic notices are not part of this switch.") }
      : { title: t("Resume sending?"), tone: "neutral", confirm: t("Resume"), cancel: t("Cancel"), body: t("Campaigns that were sending continue where they stopped, and the automations that are on start again.") }))) return;
    setBusy("pause");
    try { const j = await api<{ settings: MktSettings }>({ action: "pauseAll", on }); onSettings(j.settings); toast(on ? t("Everything is paused") : t("Sending resumed")); } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function check() {
    setBusy("health");
    try { const j = await api<{ health: Health }>({ action: "health", force: true }); onHealth(j.health); toast(j.health.blocking ? t("WhatsApp is still refusing our templates") : t("Checked: the last messages went through")); }
    catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  const q = health?.quality ? QUALITY[health.quality] ?? { label: health.quality, tone: "neutral" as const } : null;
  const countryOptions = [{ value: "*", label: t("Every other country"), icon: <Globe size={14} /> }, ...COUNTRIES.map((c) => ({ value: c.code, label: countryName(c.code), icon: <Flag code={c.code} />, keywords: c.code })).sort((a, b) => a.label.localeCompare(b.label))];
  const custom = !!form && !TIERS.includes(form.dailyCap);
  const paceOptions = (form && !PACE.includes(form.throttleMs / 1000) ? [...PACE, form.throttleMs / 1000] : PACE).map((sec) => ({ value: String(sec * 1000), label: paceLabel(sec, t), icon: <Timer size={13} /> }));

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col" aria-label={t("Limits")}>
      <SectionHead icon={ShieldCheck} title={t("Limits")} sub={t("What keeps the number in good standing with WhatsApp")}>
        {dirty && <>
          <span className="text-[13px] max-sm:hidden" style={{ color: C.sub }}>{t("Unsaved changes")}</span>
          <Btn small icon={Undo2} onClick={() => saved && setForm(saved)}>{t("Discard")}</Btn>
          <Btn small kind="primary" icon={Save} busy={busy === "save"} onClick={() => void save()}>{t("Save")}</Btn>
        </>}
      </SectionHead>
      <div className="min-h-0 flex-1 overflow-y-auto" style={{ background: C.panel }}>
        <div className="mx-auto grid max-w-[1180px] gap-4 p-4 lg:grid-cols-2">
          <div className="min-w-0 space-y-4">
            <Card title={t("The number's health")} icon={HeartPulse} right={<IconBtn icon={RefreshCw} label={t("Check now")} busy={busy === "health"} onClick={() => void check()} />}>
              {!health ? <Skeleton rows={3} /> : <>
                <div className="flex flex-wrap items-center gap-2">
                  <span dir="auto" className="text-[14px] font-medium" style={{ color: C.ink }}>{brand.name}</span>
                  {health.connected ? <Pill tone="good" icon={CircleCheck}>{t("Connected")}</Pill> : <Pill tone="bad" icon={AlertCircle}>{t("Not connected")}</Pill>}
                  {q && <Pill tone={q.tone} icon={Activity} title={t("WhatsApp's own rating of the number, from how people react to its messages")}>{t(q.label)}</Pill>}
                </div>
                <p className="mt-2 text-[13.5px] leading-snug" style={{ color: C.sub }}>{t("Of its last {n} messages to {contacts},", { n: health.checked, contacts: brand.contactWordPlural })} <strong style={{ color: health.failed ? TONE.bad.ink : C.ink }}>{t("{n} failed", { n: health.failed })}</strong>. {t("Checked {when}.", { when: when(health.at) })}</p>
                {health.errors.map((e) => <p key={e.error} className="mt-1 flex items-start gap-1.5 text-[13px] leading-snug" style={{ color: TONE.bad.ink }}><AlertCircle size={14} className="mt-px shrink-0" />{e.n} × “{t(e.error)}”</p>)}
                {health.blocking && <div className="mt-3"><Banner tone="bad" icon={AlertCircle} title={t("WhatsApp is refusing our templates")}>{healthAdvice(health.blocking, t)}</Banner></div>}
              </>}
            </Card>

            <Card title={t("Stop everything")} icon={CirclePause}>
              {!settings ? <Skeleton rows={2} /> : settings.paused ? (
                <div className="space-y-3">
                  <Banner tone="warn" icon={CirclePause} title={settings.pausedBy === "system" ? t("Paused by {brand} {when}", { brand: brand.name, when: when(settings.pausedAt) }) : t("Paused {when}", { when: when(settings.pausedAt) })}>{settings.pausedReason ? t(settings.pausedReason) : t("No campaign or automation message leaves.")}</Banner>
                  <Btn kind="primary" icon={Play} busy={busy === "pause"} onClick={() => void pause(false)}>{t("Resume sending")}</Btn>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <p className="min-w-[220px] flex-1 text-[13.5px] leading-snug" style={{ color: C.sub }}>{t("One switch for every campaign and automation. {brand} also pulls it by itself when WhatsApp reports a problem on the account or the number's quality drops.", { brand: brand.name })}</p>
                  <Btn kind="danger" icon={CirclePause} busy={busy === "pause"} onClick={() => void pause(true)}>{t("Pause everything")}</Btn>
                </div>
              )}
            </Card>

            <Card title={t("Pace")} icon={Gauge}>
              {!form ? <Skeleton rows={3} /> : (
                <div className="space-y-4">
                  <Field label={t("One message")} hint={t("Slow and steady reads as a person, not a blast. The same pace for all campaigns and automations together.")}>
                    <Select value={String(form.throttleMs)} onChange={(v) => set({ throttleMs: Number(v) })} options={paceOptions} aria-label={t("Pace")} searchable={false} className={`${selectCls} w-56`} />
                  </Field>
                  <Field label={t("Different people a day")} hint={t("WhatsApp's own messaging limit for the business (Meta Business Suite › WhatsApp Manager › Account tools › Messaging limits). New accounts start at 250; going over gets messages refused.")}>
                    <div className="flex flex-wrap items-center gap-2">
                      <Select value={custom ? "other" : String(form.dailyCap)} onChange={(v) => set({ dailyCap: v === "other" ? 500 : Number(v) })} aria-label={t("People a day")} searchable={false} className={`${selectCls} w-56`}
                        options={[...TIERS.map((n) => ({ value: String(n), label: t("{n} people", { n: n.toLocaleString("en-US") }), icon: <Users size={13} /> })), { value: "other", label: t("Another number"), icon: <Users size={13} /> }]} />
                      {custom && <Num label={t("People a day")} suffix={t("people")} min={1} max={100000} value={form.dailyCap} onChange={(v) => set({ dailyCap: v ?? 1 })} className="w-44" />}
                    </div>
                  </Field>
                </div>
              )}
            </Card>

            <Card title={t("For each person")} icon={Users}>
              {!form ? <Skeleton rows={3} /> : (
                <div className="space-y-4">
                  <Field label={t("Our templates to one person, at most")} hint={t("Counts every campaign and automation, plus the welcome and automatic notices. A campaign or an automation can set its own, stricter or looser.")}>
                    <div className="flex flex-wrap items-center gap-2">
                      <Num label={t("Per 24 hours")} suffix={t("/ day")} min={1} max={20} value={form.capDay} onChange={(v) => set({ capDay: v ?? 1, capWeek: Math.max(form.capWeek, v ?? 1) })} className="w-32" />
                      <Num label={t("Per 7 days")} suffix={t("/ week")} min={1} max={50} value={form.capWeek} onChange={(v) => set({ capWeek: Math.max(v ?? 1, form.capDay) })} className="w-32" />
                    </div>
                  </Field>
                  <Field label={t("Sending hours")} hint={t("In each person's own time zone. The default for new campaigns and automations.")}>
                    <div className="flex flex-wrap items-center gap-2">
                      <Select value={String(form.quietFrom)} onChange={(v) => set({ quietFrom: Number(v), quietTo: Math.max(form.quietTo, Number(v) + 30) })} options={timeOptions(0, 1410)} aria-label={t("From")} searchable={false} className={`${selectCls} w-28`} />
                      <span className="text-[13px]" style={{ color: C.sub }}>{t("to")}</span>
                      <Select value={String(form.quietTo)} onChange={(v) => set({ quietTo: Number(v), quietFrom: Math.min(form.quietFrom, Number(v) - 30) })} options={timeOptions(30, 1440)} aria-label={t("To")} searchable={false} className={`${selectCls} w-28`} />
                    </div>
                  </Field>
                </div>
              )}
            </Card>
          </div>

          <div className="min-w-0 space-y-4">
            <Card title={t("It stops by itself")} icon={Ban}>
              {!form ? <Skeleton rows={2} /> : <>
                <Field label={t("A campaign or automation pauses when more than")} hint={t("Counted on its last 50 messages, once 10 have gone. WhatsApp reads a high failure rate as careless sending.")}>
                  <Num label={t("Failure rate")} suffix={t("% fail")} min={1} max={100} value={form.failStopPct} onChange={(v) => set({ failStopPct: v ?? 20 })} className="w-40" />
                </Field>
                <ul className="mt-3 space-y-1.5 border-t pt-3 text-[13px] leading-snug" style={{ borderColor: C.line, color: C.sub }}>
                  <li className="flex items-start gap-2"><AlertCircle size={14} className="mt-px shrink-0" style={{ color: C.teal }} />{t("Everything pauses when WhatsApp reports a payment problem, a spam limit or a restriction on the account.")}</li>
                  <li className="flex items-start gap-2"><Activity size={14} className="mt-px shrink-0" style={{ color: C.teal }} />{t("Everything pauses when the number's quality drops to medium or low.")}</li>
                  <li className="flex items-start gap-2"><Clock size={14} className="mt-px shrink-0" style={{ color: C.teal }} />{t("A campaign pauses when WhatsApp pauses or disables its template.")}</li>
                  <li className="flex items-start gap-2"><Users size={14} className="mt-px shrink-0" style={{ color: C.teal }} />{t("Each time the team is told, with the reason.")}</li>
                </ul>
              </>}
            </Card>

            <Card title={t("Meta's prices")} icon={CircleDollarSign} right={settings?.ratesAt ? <span className="text-[12px]" style={{ color: C.sub }}>{t("typed {when}", { when: when(settings.ratesAt) })}</span> : undefined}>
              <p className="mb-3 text-[13px] leading-snug" style={{ color: C.sub }}>{t("Meta charges per delivered template, by the recipient's country and the category, and changes its price list a few times a year. {brand} can't read that list, so the review step estimates a campaign's cost from the US-dollar prices typed here (Meta publishes them on its WhatsApp Business pricing page).", { brand: brand.name })}</p>
              {!form ? <Skeleton rows={2} /> : <>
                <div className="space-y-2">
                  {form.rates.map(([code, m, u], i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2">
                      <Select value={code || null} placeholder={t("Country")} onChange={(v) => set({ rates: form.rates.map((r, j) => (j === i ? [v, r[1], r[2]] : r)) })} aria-label={t("Country")} searchable className={`${selectCls} min-w-[150px] flex-1`}
                        options={countryOptions.filter((o) => o.value === code || !form.rates.some((r) => r[0] === o.value))} />
                      <label className="relative w-[112px]"><input inputMode="decimal" value={m} onChange={(e) => set({ rates: form.rates.map((r, j) => (j === i ? [r[0], e.target.value.replace(/[^\d.]/g, ""), r[2]] : r)) })} placeholder="0.00" aria-label={t("Marketing price in dollars")} className={`${inputCls} ps-6 tabular-nums`} style={{ color: C.ink }} /><span className="pointer-events-none absolute start-2.5 top-2.5 text-[13px]" style={{ color: C.sub }}>$</span><span className="mt-0.5 block text-[11px]" style={{ color: C.sub }}>{t("Marketing")}</span></label>
                      <label className="relative w-[112px]"><input inputMode="decimal" value={u} onChange={(e) => set({ rates: form.rates.map((r, j) => (j === i ? [r[0], r[1], e.target.value.replace(/[^\d.]/g, "")] : r)) })} placeholder="0.00" aria-label={t("Utility price in dollars")} className={`${inputCls} ps-6 tabular-nums`} style={{ color: C.ink }} /><span className="pointer-events-none absolute start-2.5 top-2.5 text-[13px]" style={{ color: C.sub }}>$</span><span className="mt-0.5 block text-[11px]" style={{ color: C.sub }}>{t("Utility")}</span></label>
                      <IconBtn icon={Trash2} label={t("Remove this price")} className="mb-4" onClick={() => set({ rates: form.rates.filter((_, j) => j !== i) })} />
                    </div>
                  ))}
                </div>
                {form.rates.length === 0 && <p className="mb-2 rounded-lg px-3 py-2 text-[13px]" style={{ background: C.panel, color: C.sub }}>{t("No price yet: the review step says “not known”.")}</p>}
                <Btn small icon={Plus} onClick={() => set({ rates: [...form.rates, ["", "", ""]] })}>{t("Add a country")}</Btn>
              </>}
            </Card>

            <Card title={t("Never switched off")} icon={Lock}>
              <ul className="space-y-2 text-[13px] leading-snug" style={{ color: C.sub }}>
                {[
                  [Ban, "Stop means silence. A number that tapped the Stop button, wrote stop or was marked by the team gets nothing: no campaign, no automation, no test. It is checked again right before each message, with the chat's last message read live."],
                  [Users, "Only people with a {brand} account who gave their WhatsApp number. No imported list, ever. The team's own accounts are left out unless a campaign asks for them."],
                  [ShieldCheck, "Every campaign starts as a draft and every automation off. Nothing leaves before an admin confirms on screen."],
                  [Lock, "One row per person per campaign, claimed before it is sent: a restart or a double click never sends twice. A send WhatsApp didn't answer is never retried."],
                  [Globe, "Marketing templates never go to US numbers: WhatsApp doesn't deliver them there."],
                  [Clock, "Turning an automation on only counts moments from then on. Nobody who was already past it gets a message."],
                ].map(([Icon, text], i) => { const I = Icon as typeof Ban; return <li key={i} className="flex items-start gap-2"><I size={14} className="mt-px shrink-0" style={{ color: C.teal }} />{t(text as string, { brand: brand.name })}</li>; })}
              </ul>
            </Card>
          </div>
        </div>
      </div>
    </section>
  );
}
