"use client";
// One automation of a template: when (the trigger and its delay), who (the audience builder), what goes in the blanks, and the
// limits. It is saved off: turning it on is a separate, confirmed step in the list, and only counts moments after that.
// A host that has no stores, orders or credits narrows the triggers with the config's `triggers`.
import { useEffect, useMemo, useRef, useState } from "react";
import { Select } from "./kit/Select";
import { AlertCircle, CalendarClock, Clock, Hourglass, Info, Languages, ListFilter, Save, SlidersHorizontal, Type, Zap } from "lucide-react";
import type { AudienceMeta } from "../server/waAudience";
import type { AutomationPreview, AutomationView, MktSettings, WaTpl } from "../server/waMarketing";
import { TRIGGERS, triggerDef, type Audience, type Limits, type Trigger, type TriggerType, type VarMap } from "../core/rules.ts";
import { langLabel } from "../core/templateRules.ts";
import type { TFn } from "../i18n/index";
import { AudienceBuilder, AudienceResult } from "./Audience";
import { useWa } from "./config";
import { LimitsEditor, TRIGGER_ICON, VarsEditor, guessVars } from "./Rules";
import { Banner, Btn, C, Card, DateField, Drawer, Field, Flag, LANG_FLAG, Num, Switch, TONE, inputCls, selectCls, useFmt, type Fmt, type ToastFn } from "./ui";

const UNITS = [{ value: "1", label: "minutes" }, { value: "60", label: "hours" }, { value: "1440", label: "days" }];
const unitOf = (min: number) => (min > 0 && min % 1440 === 0 ? 1440 : min > 0 && min % 60 === 0 ? 60 : 1);
type Blanks = { brand: string; contact: string; contacts: string };

/** The trigger as a sentence, in the screen's language (the same words as core triggerText). */
function triggerWords(tr: Trigger, t: TFn, fmt: Fmt, blanks: Blanks): string {
  const d = triggerDef(tr.type);
  if (tr.type === "date") {
    return tr.at ? t("On {date} ({zone} time)", { date: new Date(tr.at).toLocaleString(fmt.locale, { timeZone: fmt.tz, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), zone: fmt.tz }) : t(d.label, blanks);
  }
  const min = tr.delay, after = t(d.after, blanks);
  const base = min <= 0 ? t("Right {after}", { after })
    : t("{delay} {after}", { after, delay: min % 1440 === 0 ? fmt.plural(min / 1440, "day") : min % 60 === 0 ? fmt.plural(min / 60, "hour") : fmt.plural(min, "minute") });
  const extra = tr.type === "credits_low" ? ` ${t("(under {n} credits)", { n: tr.below ?? 50 })}` : tr.type === "orders_month" ? ` ${t("({n} orders this month)", { n: tr.count ?? 80 })}` : "";
  return `${base}${extra}`;
}

export function AutomationEditor({ template, siblings, automation, meta, settings, onClose, onSaved, toast }: {
  template: WaTpl; siblings: WaTpl[]; automation: AutomationView | null; meta: AudienceMeta | null; settings: MktSettings | null; onClose: () => void; onSaved: () => void; toast: ToastFn;
}) {
  const { t, api, brand, triggers: allowed } = useWa();
  const fmt = useFmt();
  const { plural, todayDay } = fmt;
  const blanks = useMemo<Blanks>(() => ({ brand: brand.name, contact: brand.contactWord, contacts: brand.contactWordPlural }), [brand.name, brand.contactWord, brand.contactWordPlural]);
  // The moments the host offers. A new automation starts on the first of them (sign-up when it is offered).
  const offered = useMemo(() => TRIGGERS.filter((x) => !allowed || allowed.includes(x.type)), [allowed]);
  const first = offered.find((x) => x.type === "signup") ?? offered[0] ?? triggerDef("signup");
  const [name, setName] = useState(automation?.name ?? "");
  const [trigger, setTrigger] = useState<Trigger>(automation?.trigger ?? { type: first.type, delay: first.delay, ...(first.type === "credits_low" ? { below: 50 } : {}), ...(first.type === "orders_month" ? { count: 80 } : {}) });
  const [unit, setUnit] = useState(() => unitOf(automation?.trigger.delay ?? first.delay));
  const [audience, setAudience] = useState<Audience>(automation?.audience ?? {});
  const [variables, setVariables] = useState<VarMap[]>(() => automation?.variables ?? guessVars(template.slots, template.examples, [template.language, ...siblings.map((s) => s.language)]));
  const [limits, setLimits] = useState<Limits>(automation?.limits ?? {});
  const [languages, setLanguages] = useState(automation ? Object.keys(automation.alts).length > 0 : siblings.length > 0);
  const [preview, setPreview] = useState<AutomationPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const def = triggerDef(trigger.type), langs = useMemo(() => [template.language, ...(languages ? siblings.map((s) => s.language) : [])], [template.language, languages, siblings]);
  const draft = useMemo(() => ({ templateId: template.id, languages, trigger, audience, variables, limits }), [template.id, languages, trigger, audience, variables, limits]);
  const seq = useRef(0);
  useEffect(() => {
    setLoading(true);
    const mine = ++seq.current, timer = setTimeout(() => {
      api<AutomationPreview>({ action: "automationPreview", ...draft }).then((p) => { if (mine === seq.current) setPreview(p); }).catch((e) => { if (mine === seq.current) toast((e as Error).message, "error"); })
        .finally(() => { if (mine === seq.current) setLoading(false); });
    }, 350);
    return () => clearTimeout(timer);
  }, [draft, toast, api]);

  function pickType(type: TriggerType) {
    const d = triggerDef(type);
    setTrigger({ type, delay: d.delay, ...(type === "credits_low" ? { below: 50 } : {}), ...(type === "orders_month" ? { count: 80 } : {}) });
    setUnit(unitOf(d.delay));
    // A name that is still a trigger's own label follows the trigger.
    if (!name.trim() || TRIGGERS.some((x) => x.label === name || t(x.label, blanks) === name)) setName(t(d.label, blanks));
  }
  async function save() {
    if (!name.trim()) return toast(t("Give the automation a name."), "error");
    if (trigger.type === "date" && !trigger.at) return toast(t("Pick the date and time."), "error");
    setBusy(true);
    try { await api({ action: "automationSave", id: automation?.id, name, ...draft }); toast(automation ? t("Automation saved. It is still off.") : t("Automation saved. It is off until you turn it on.")); onSaved(); }
    catch (e) { toast((e as Error).message, "error"); } finally { setBusy(false); }
  }
  const defaults = settings ? { quietFrom: settings.quietFrom, quietTo: settings.quietTo, capDay: settings.capDay, capWeek: settings.capWeek } : { quietFrom: 540, quietTo: 1200, capDay: 1, capWeek: 2 };
  const TIcon = TRIGGER_ICON[trigger.type];
  // A saved trigger the host no longer offers still shows, so it can be read and changed.
  const choices = offered.some((x) => x.type === trigger.type) ? offered : [def, ...offered];

  return (
    <Drawer title={automation ? t("Change the automation") : t("New automation for {name}", { name: template.name })} icon={Zap} onClose={onClose} locked={busy} width={680}
      footer={<><span className="me-auto text-[12.5px]" style={{ color: C.sub }}>{t("Saved off. Nothing is sent until you turn it on.")}</span><Btn icon={Save} kind="primary" busy={busy} onClick={() => void save()}>{t("Save")}</Btn></>}>
      <div className="space-y-4">
        {template.blocked && <Banner tone="warn" icon={AlertCircle} title={t("This template can't be sent yet")}>{t(template.blocked)} {t("You can prepare the automation; it can be turned on once the template is approved.")}</Banner>}
        <Card title={t("When")} icon={Clock}>
          <div className="space-y-3">
            <Field label={t("The moment")} hint={t(def.hint, blanks)}>
              <Select value={trigger.type} onChange={(v) => pickType(v as TriggerType)} aria-label={t("Trigger")} className={`${selectCls} w-full`} searchable={false}
                options={choices.map((x) => { const Icon = TRIGGER_ICON[x.type]; return { value: x.type, label: t(x.label, blanks), hint: x.kind === "state" ? t("From the moment they enter it") : x.kind === "date" ? t("Once") : undefined, icon: <Icon size={15} /> }; })} />
            </Field>
            {trigger.type === "date" ? (
              <Field label={t("Date and time ({zone})", { zone: fmt.tz })} hint={t("Each person still gets it inside their own sending hours.")}><DateField withTime label={t("Date and time")} min={todayDay()} value={trigger.at} onChange={(v) => setTrigger({ ...trigger, at: v })} /></Field>
            ) : (
              <Field label={t("How long after")}>
                <div className="flex flex-wrap items-center gap-2">
                  <Num label={t("Delay")} value={Math.round(trigger.delay / unit)} min={0} max={unit === 1 ? 10080 : unit === 60 ? 720 : 365} onChange={(v) => setTrigger({ ...trigger, delay: (v ?? 0) * unit })} className="w-24" />
                  <Select value={String(unit)} onChange={(v) => { const u = Number(v); setTrigger({ ...trigger, delay: Math.max(0, Math.round(trigger.delay / unit)) * u }); setUnit(u); }} options={UNITS.map((u) => ({ value: u.value, label: t(u.label), icon: <Hourglass size={13} /> }))} aria-label={t("Unit")} searchable={false} className={`${selectCls} w-32`} />
                  <span className="text-[13.5px]" style={{ color: C.sub }}>{t(def.after, blanks)}</span>
                </div>
              </Field>
            )}
            {trigger.type === "credits_low" && <Field label={t("Low means under")}><Num label={t("Credits")} suffix={t("credits")} value={trigger.below} min={1} max={1e7} onChange={(v) => setTrigger({ ...trigger, below: v ?? 50 })} className="w-44" /></Field>}
            {trigger.type === "orders_month" && <Field label={t("Orders this month")}><Num label={t("Orders")} suffix={t("orders")} value={trigger.count} min={1} max={1e6} onChange={(v) => setTrigger({ ...trigger, count: v ?? 80 })} className="w-44" /></Field>}
            <p className="flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px] leading-snug" style={{ background: C.chip, color: C.teal }}>
              <TIcon size={15} className="mt-px shrink-0" /><span>{triggerWords(trigger, t, fmt, blanks)}. {def.kind === "state" ? t("Only people who enter this state after you turn it on.") : def.kind === "date" ? "" : t("Only moments that come after you turn it on: nobody from before is messaged.")} {t("If it can't go within 3 days (hours, limits), it is skipped, not sent late.")}</span>
            </p>
            {def.suggest !== template.category && template.category === "UTILITY" && (
              <p className="flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px] leading-snug" style={{ background: TONE.warn.bg, color: TONE.warn.ink }}><Info size={15} className="mt-px shrink-0" />{t("A reminder to come back or to do something is promotion for WhatsApp. This template is Utility: Meta moves Utility templates used that way to Marketing.")}</p>
            )}
          </div>
        </Card>

        <Card title={t("Who")} icon={ListFilter}>
          <div className="space-y-3">
            <AudienceBuilder value={audience} onChange={setAudience} meta={meta} />
            <AudienceResult loading={loading} count={preview?.count ?? null} matched={preview?.matched} total={preview?.total} excluded={preview?.excluded} sample={preview?.sample} unit={t("could get it")}>
              {preview && (
                <p className="mt-3 border-t pt-3 text-[13px] leading-snug" style={{ borderColor: C.line, color: C.sub }}>
                  {preview.state ? <>{t("{people} are in this state today and will", { people: plural(preview.holds, "person", "people") })} <strong>{t("not")}</strong> {t("be messaged for it. Only those who enter it later.")}</>
                    : preview.next7d !== null ? <>{t("If you turned it on now, about")} <strong style={{ color: C.ink }}>{plural(preview.next7d, "person", "people")}</strong> {t("would reach that moment in the next 7 days.")} {t("{people} are already in that situation; those past the moment are not messaged.", { people: plural(preview.holds, "person", "people") })}</> : null}
                </p>
              )}
            </AudienceResult>
          </div>
        </Card>

        {siblings.length > 0 && (
          <Card title={t("Languages")} icon={Languages}>
            <label className="flex items-start gap-3">
              <span className="min-w-0 flex-1 text-[13.5px] leading-snug" style={{ color: C.ink }}>{t("Each person gets their own language's version")}
                <span className="mt-1 flex flex-wrap gap-1.5">{[template, ...siblings].map((x) => <span key={x.id} className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px]" style={{ background: C.panel, color: C.sub }}><Flag code={LANG_FLAG[x.language.slice(0, 2)]} size={15} /><bdi dir="ltr">{x.name}</bdi>{x.blocked ? ` ${t("(not approved yet)")}` : ""}</span>)}</span>
                <span className="mt-1 block text-[12.5px]" style={{ color: C.sub }}>{t("Anyone whose language has no version gets the English one, else {name}.", { name: template.name })}</span>
              </span>
              <Switch on={languages} onChange={setLanguages} label={t("Use the language versions")} />
            </label>
          </Card>
        )}

        <Card title={t("The blanks")} icon={Type}>
          <VarsEditor slots={template.slots} value={variables} onChange={setVariables} langs={langs} examples={template.examples} />
          {preview?.notes.map((n, i) => <p key={i} className="mt-2 flex items-start gap-1.5 text-[12.5px]" style={{ color: TONE.warn.ink }}><Info size={13} className="mt-px shrink-0" />{t(n)}</p>)}
        </Card>

        <Card title={t("Hours and limits")} icon={SlidersHorizontal}><LimitsEditor value={limits} onChange={setLimits} defaults={defaults} kind="automation" /></Card>

        <Card title={t("Name")} icon={CalendarClock}>
          <Field label={t("What you call it")} hint={t("Shown in the list under {name} ({language}).", { name: template.name, language: t(langLabel(template.language)) })}>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder={t(def.label, blanks)} aria-label={t("Automation name")} dir="auto" className={inputCls} style={{ color: C.ink }} />
          </Field>
        </Card>
      </div>
    </Drawer>
  );
}
