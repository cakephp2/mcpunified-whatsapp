"use client";
// Templates. Every template of the number, read live from the provider: name, language, category, WhatsApp's review status (and
// the reason of a rejection), the message as people see it. "New template" submits one to WhatsApp.
// Under each template, its automations: "send it X after <a moment>, to <an audience>", each off until someone turns it on.
// Above the list, "Used for": which template is the welcome a new contact gets, per language (Welcome.tsx).
import { useCallback, useEffect, useMemo, useState } from "react";
import { askConfirm } from "./kit/Confirm";
import {
  AlertCircle, Ban, CircleCheck, Clock, Copy, FileText, FlaskConical, Hourglass, KeyRound, ListChecks, Lock, Megaphone, PencilLine, Plus, RefreshCw, Search, Trash2, Wrench, X, Zap, type LucideIcon,
} from "lucide-react";
import type { AudienceMeta } from "../server/waAudience";
import type { AutomationView, MktSettings, WaTpl } from "../server/waMarketing";
import type { WelcomeChoice } from "../server/waWelcome";
import type { WelcomeLang } from "../core/welcomeRules.ts";
import { baseName, triggerText } from "../core/rules.ts";
import { CATEGORIES, langLabel, type TplDraft } from "../core/templateRules.ts";
import { AutomationEditor } from "./AutomationEditor";
import { Results, StatTiles } from "./Results";
import { TRIGGER_ICON, audienceWords, limitsText } from "./Rules";
import { TemplateForm, draftFrom } from "./TemplateForm";
import { WelcomeDrawer, WelcomeStrip, WelcomeUse, withMarks } from "./Welcome";
import { useWa } from "./config";
import { Banner, Btn, Bubble, C, Card, Chips, Drawer, Flag, IconBtn, LANG_FLAG, Pill, SectionHead, Switch, TONE, Wall, useFmt, type Tone, type ToastFn } from "./ui";

export const TPL_STATUS: Record<string, { label: string; tone: Tone; Icon: LucideIcon }> = {
  APPROVED: { label: "Approved", tone: "good", Icon: CircleCheck }, PENDING: { label: "In review", tone: "neutral", Icon: Hourglass }, REJECTED: { label: "Rejected", tone: "bad", Icon: X },
  PAUSED: { label: "Paused", tone: "warn", Icon: Clock }, DISABLED: { label: "Disabled", tone: "bad", Icon: Ban },
};
export const CAT: Record<string, { label: string; Icon: LucideIcon }> = { MARKETING: { label: "Marketing", Icon: Megaphone }, UTILITY: { label: "Utility", Icon: Wrench }, AUTHENTICATION: { label: "Authentication", Icon: KeyRound } };
type Filter = "all" | "APPROVED" | "PENDING" | "REJECTED" | "off";
const inFilter = (tpl: WaTpl, f: Filter) => f === "all" || (f === "off" ? tpl.status === "PAUSED" || tpl.status === "DISABLED" : tpl.status === f);
export const TplStatus = ({ t: tpl }: { t: Pick<WaTpl, "status"> }) => { const { t } = useWa(), s = TPL_STATUS[tpl.status] ?? { label: tpl.status, tone: "neutral" as Tone, Icon: Clock }; return <Pill tone={s.tone} icon={s.Icon}>{t(s.label)}</Pill>; };
const lowerFirst = (text: string) => text.replace(/^\p{Lu}/u, (c) => c.toLowerCase());
const sameFamily = (a: AutomationView, tpl: WaTpl) => a.template.id === tpl.id || Object.values(a.alts).some((x) => x.id === tpl.id);

export function TemplatesSection({ wide, toast, settings, onCampaign }: { wide: boolean; toast: ToastFn; settings: MktSettings | null; onCampaign: (templateId: string) => void }) {
  const { t, api, brand } = useWa();
  const fmt = useFmt(), { dayOf, plural, when, tz } = fmt;
  // Sentences from the rules or the server: translated, with their {brand}, {contact} and {contacts} blanks filled.
  const names = useMemo(() => ({ brand: brand.name, contact: brand.contactWord, contacts: brand.contactWordPlural }), [brand]);
  const tc = (text: string) => t(text, names);
  const [templates, setTemplates] = useState<WaTpl[] | null>(null);
  const [autos, setAutos] = useState<AutomationView[]>([]);
  const [meta, setMeta] = useState<AudienceMeta | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [form, setForm] = useState<{ initial: TplDraft | null } | null>(null);
  const [editor, setEditor] = useState<{ automation: AutomationView | null } | null>(null);
  const [results, setResults] = useState<{ a: AutomationView; dry: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // The welcome choice: "loading", the two languages, or null when it can't be read (the strip then stays away).
  const [welcome, setWelcome] = useState<WelcomeChoice[] | "loading" | null>("loading");
  const [welcomeOpen, setWelcomeOpen] = useState<{ preset?: { lang: WelcomeLang; id: string } } | null>(null);

  const load = useCallback(async (fresh = false) => {
    try {
      const [list, a] = await Promise.all([api<{ templates: WaTpl[] }>({ action: "templates", fresh }), api<{ automations: AutomationView[] }>({ action: "automations" })]);
      setTemplates(list.templates); setAutos(a.automations); setErr(null);
    } catch (e) { setErr((e as Error).message); setTemplates((x) => x ?? []); }
    api<{ welcome: WelcomeChoice[] }>({ action: "welcome" }).then((j) => setWelcome(j.welcome), () => setWelcome((w) => (w === "loading" ? null : w)));
  }, [api]);
  useEffect(() => { void load(); }, [load]);
  // The audience pickers' values, once, when an editor opens.
  useEffect(() => { if (editor && !meta) api<AudienceMeta>({ action: "audienceMeta" }).then(setMeta).catch((e) => toast((e as Error).message, "error")); }, [editor, meta, toast, api]);
  // Anything in review, or an automation running: look again every 30 seconds.
  const live = (templates ?? []).some((tpl) => tpl.status === "PENDING") || autos.some((a) => a.enabled);
  useEffect(() => { if (!live) return; const every = setInterval(() => { if (!document.hidden) void load(); }, 30_000); return () => clearInterval(every); }, [live, load]);

  const all = templates ?? [];
  const counts = useMemo(() => ({ all: all.length, APPROVED: all.filter((tpl) => inFilter(tpl, "APPROVED")).length, PENDING: all.filter((tpl) => inFilter(tpl, "PENDING")).length, REJECTED: all.filter((tpl) => inFilter(tpl, "REJECTED")).length, off: all.filter((tpl) => inFilter(tpl, "off")).length }), [all]);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((tpl) => (words.length > 0 || inFilter(tpl, filter)) && words.every((w) => `${tpl.name} ${tpl.message} ${langLabel(tpl.language)} ${t(langLabel(tpl.language))} ${tpl.category} ${t(CAT[tpl.category]?.label ?? "")}`.toLowerCase().includes(w)));
  }, [all, q, filter, t]);
  const current = all.find((tpl) => tpl.id === sel) ?? null;
  const siblings = current ? all.filter((x) => x.id !== current.id && x.language.slice(0, 2) !== current.language.slice(0, 2) && x.category === current.category && x.slots.length === current.slots.length && baseName(x.name, x.language) === baseName(current.name, current.language)) : [];
  const mine = current ? autos.filter((a) => sameFamily(a, current)) : [];

  async function refresh() {
    setBusy("refresh");
    try { const j = await api<{ templates: WaTpl[] }>({ action: "templateRefresh" }); setTemplates(j.templates); toast(t("Statuses are up to date with WhatsApp.")); } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function remove(tpl: WaTpl) {
    if (!(await askConfirm({ title: t("Delete {name}?", { name: tpl.name }), body: t("It is removed from WhatsApp too, and can't be sent any more. WhatsApp keeps the name {name} blocked for 30 days. Its automations stop.", { name: tpl.name }), confirm: t("Delete template") }))) return;
    setBusy("delete");
    try { await api({ action: "templateDelete", id: tpl.id }); setSel(null); toast(t("{name} deleted", { name: tpl.name })); await load(true); } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function toggle(a: AutomationView, on: boolean, rehearsal = false) {
    if (on && !(await askConfirm(rehearsal
      ? { title: t("Rehearse this automation?"), tone: "neutral", confirm: t("Start the rehearsal"), body: t("It runs exactly like the real thing: same people, same hours, same limits. But it only writes what it would send. Nothing reaches anyone. Turn it off when you have seen enough.") }
      : { title: t("Turn on “{name}”?", { name: a.name }), tone: "neutral", confirm: t("Turn on"),
          body: t("From now on, people get {template} {moment}. Nobody already past that moment is messaged. Stopped numbers never get it; the sending hours and the frequency cap always apply.", { template: a.template.name, moment: lowerFirst(tc(triggerText(a.trigger, tz))) }) }))) return;
    setBusy(`a${a.id}`);
    try { await api({ action: "automationToggle", id: a.id, on, rehearsal }); toast(on ? (rehearsal ? t("Rehearsal started: nothing is sent") : t("“{name}” is on", { name: a.name })) : t("“{name}” is off", { name: a.name })); await load(); }
    catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function removeAuto(a: AutomationView) {
    if (!(await askConfirm({ title: t("Delete “{name}”?", { name: a.name }), body: t("The automation stops and leaves the list. What it already sent stays in the records."), confirm: t("Delete automation") }))) return;
    setBusy(`a${a.id}`);
    try { await api({ action: "automationDelete", id: a.id }); toast(t("Automation deleted")); await load(); } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }

  const list = (
    <section className="flex min-h-0 min-w-0 flex-col bg-white" style={{ borderInlineEnd: wide ? `1px solid ${C.line}` : undefined }} aria-label={t("Templates")}>
      <SectionHead icon={FileText} title={t("Templates")} sub={templates ? `${plural(counts.all, "template")} · ${t("{n} approved", { n: counts.APPROVED })}` : t("Loading…")}>
        <IconBtn icon={RefreshCw} label={t("Ask WhatsApp for the latest statuses")} busy={busy === "refresh"} onClick={() => void refresh()} />
        <Btn kind="primary" small icon={Plus} onClick={() => { setSel(null); setForm({ initial: null }); }}>{t("New template")}</Btn>
      </SectionHead>
      <div className="shrink-0 space-y-2 border-b px-3 py-2" style={{ borderColor: C.line }}>
        <label className="flex h-[35px] items-center gap-3 rounded-lg px-3" style={{ background: C.panel }}>
          <Search size={16} style={{ color: C.icon }} className="shrink-0" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Search a name or the words of a message")} aria-label={t("Search templates")} className="h-full min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-[#667781]" style={{ color: C.ink }} />
          {q && <button type="button" onClick={() => setQ("")} aria-label={t("Clear search")} className="cursor-pointer" style={{ color: C.sub }}><X size={15} /></button>}
        </label>
        <Chips<Filter> label={t("Filter templates")} value={filter} onChange={setFilter} items={[{ id: "all", label: t("All"), icon: ListChecks, count: counts.all }, { id: "APPROVED", label: t("Approved"), icon: CircleCheck, count: counts.APPROVED },
          { id: "PENDING", label: t("In review"), icon: Hourglass, count: counts.PENDING }, { id: "REJECTED", label: t("Rejected"), icon: X, count: counts.REJECTED }, { id: "off", label: t("Paused"), icon: Clock, count: counts.off }]} />
      </div>
      {welcome && !q && <WelcomeStrip welcome={welcome} onOpen={() => setWelcomeOpen({})} onShow={(id) => { setForm(null); setSel(id); }} />}
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {templates === null && Array.from({ length: 8 }).map((_, i) => (
          <li key={i} className="flex items-center gap-3 px-3 py-3"><span className="size-10 shrink-0 animate-pulse rounded-full" style={{ background: C.panel }} /><span className="flex-1 space-y-2"><span className="block h-3 w-1/2 animate-pulse rounded" style={{ background: C.panel }} /><span className="block h-3 w-4/5 animate-pulse rounded" style={{ background: C.panel }} /></span></li>
        ))}
        {templates !== null && shown.length === 0 && <li className="px-6 py-12 text-center text-[14px]" style={{ color: C.sub }}>{err ? <span className="inline-flex items-center gap-1.5" style={{ color: C.red }}><AlertCircle size={15} />{err}</span> : q ? t("No template has these words") : t("No template here")}</li>}
        {shown.map((tpl) => {
          const on = current?.id === tpl.id, cat = CAT[tpl.category], n = autos.filter((a) => sameFamily(a, tpl)).length, live = autos.filter((a) => sameFamily(a, tpl) && a.enabled).length;
          return (
            <li key={tpl.id}>
              <button type="button" onClick={() => { setForm(null); setSel(tpl.id); }} aria-current={on || undefined} className="flex w-full cursor-pointer items-center gap-3 px-3 text-start hover:bg-[#F5F6F6]" style={on ? { background: C.panel } : undefined}>
                <span className="grid size-10 shrink-0 place-items-center rounded-full" style={{ background: tpl.system ? "#E9EDEF" : C.chip, color: tpl.system ? C.icon : C.teal }}>{tpl.system ? <Lock size={17} /> : cat ? <cat.Icon size={18} /> : <FileText size={18} />}</span>
                <span className="min-w-0 flex-1 border-b py-2.5" style={{ borderColor: C.line }}>
                  <span className="flex items-center gap-2"><span dir="ltr" className="min-w-0 flex-1 truncate text-start font-mono text-[13.5px] font-medium" style={{ color: C.ink }}>{tpl.name}</span><TplStatus t={tpl} /></span>
                  <span className="mt-1 flex items-center gap-1.5 text-[12.5px]" style={{ color: C.sub }}>
                    <Flag code={LANG_FLAG[tpl.language.slice(0, 2)]} size={15} /><span className="truncate">{t(langLabel(tpl.language))} · {t(cat?.label ?? tpl.category)}{tpl.variables ? ` · ${plural(tpl.variables, "blank")}` : ""}</span>
                    {n > 0 && <span className="ms-auto inline-flex shrink-0 items-center gap-1" style={{ color: live ? C.teal : C.sub }} title={t("{automations}, {n} on", { automations: plural(n, "automation"), n: live })}><Zap size={12} />{n}</span>}
                  </span>
                  {tpl.status === "REJECTED" && tpl.reason && <span className="mt-1 block truncate text-[12.5px]" style={{ color: TONE.bad.ink }}>{tc(tpl.reason)}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );

  const detail = current && (() => {
    const tpl = current, cat = CAT[tpl.category], about = CATEGORIES.find((c) => c.id === tpl.category);
    return (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={tpl.name}>
        <SectionHead icon={cat?.Icon ?? FileText} title={tpl.name} sub={`${t(langLabel(tpl.language))} · ${t(cat?.label ?? tpl.category)}`} onBack={wide ? undefined : () => setSel(null)}>
          <TplStatus t={tpl} />
          <IconBtn icon={RefreshCw} label={t("Refresh the status")} busy={busy === "refresh"} onClick={() => void refresh()} />
          <IconBtn icon={Copy} label={t("Start a new template from this one")} onClick={() => setForm({ initial: draftFrom(tpl) })} />
          <IconBtn icon={Trash2} tone="red" label={tpl.system ? t("Can't be deleted: {brand} uses it for {use}", { brand: brand.name, use: tc(tpl.system) }) : tpl.welcome ? t("Can't be deleted: it is a welcome. Choose another welcome first") : t("Delete this template")} disabled={!!tpl.system || !!tpl.welcome} busy={busy === "delete"} onClick={() => void remove(tpl)} />
        </SectionHead>
        <div className="min-h-0 flex-1 overflow-y-auto" style={{ background: C.panel }}>
          <div className="mx-auto grid max-w-[1180px] gap-4 p-4 xl:grid-cols-[minmax(0,1fr)_380px]">
            <div className="order-2 min-w-0 space-y-4 xl:order-1">
              {tpl.status === "REJECTED" && <Banner tone="bad" icon={X} title={t("WhatsApp rejected this template")}>{tpl.reason ? tc(tpl.reason) : t("No reason was given.")} {t("Start a new template from this one, fix the wording and submit it again.")}</Banner>}
              {(tpl.status === "PAUSED" || tpl.status === "DISABLED") && <Banner tone="warn" icon={Clock} title={tpl.status === "PAUSED" ? t("WhatsApp paused this template") : t("WhatsApp disabled this template")}>{t("Too many people ignored, blocked or reported it.")} {tpl.status === "PAUSED" ? t("It comes back by itself after the pause; sending it again to people who don't expect it gets it disabled.") : t("It can't be sent any more.")}{tpl.reason ? ` ${tc(tpl.reason)}` : ""}</Banner>}
              {tpl.status === "PENDING" && <Banner tone="info" icon={Hourglass} title={t("In review at WhatsApp")}>{t("Usually a few minutes, 24 hours at most. This page checks again every 30 seconds.")}</Banner>}
              {tpl.system && <Banner tone="neutral" icon={Lock} title={t("{brand} uses this template for {use}", { brand: brand.name, use: tc(tpl.system) })}>{t("It can't be deleted here: that message would stop going out.")}</Banner>}
              <WelcomeUse t={tpl} welcome={welcome} onOpen={(preset) => setWelcomeOpen({ preset })} />

              <Card title={t("Automations")} icon={Zap} right={!tpl.blocked || tpl.status === "PENDING" ? <Btn small icon={Plus} onClick={() => setEditor({ automation: null })}>{t("New automation")}</Btn> : undefined}>
                {tpl.category === "AUTHENTICATION" || tpl.source === "flow" ? <p className="text-[13.5px] leading-snug" style={{ color: C.sub }}>{tpl.blocked ? tc(tpl.blocked) : null}</p>
                  : mine.length === 0 ? <p className="text-[13.5px] leading-snug" style={{ color: C.sub }}>{t("Send this template by itself: some time after a sign-up, or at another moment you choose, to the people you choose. Every automation starts off.")}</p>
                  : (
                    <ul className="space-y-2">
                      {mine.map((a) => { const TIcon = TRIGGER_ICON[a.trigger.type], st = a.stats; return (
                        <li key={a.id} className="rounded-lg p-3" style={{ background: C.panel }}>
                          <div className="flex items-start gap-3">
                            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white" style={{ color: a.enabled ? C.teal : C.icon }}><TIcon size={17} /></span>
                            <div className="min-w-0 flex-1">
                              <p className="flex flex-wrap items-center gap-2 text-[14px] font-medium" style={{ color: C.ink }}><span className="min-w-0 truncate">{a.name}</span>
                                {a.enabled ? (a.rehearsal ? <Pill tone="info" icon={FlaskConical}>{t("Rehearsal")}</Pill> : <Pill tone="good" icon={CircleCheck}>{t("On")}</Pill>) : <Pill tone="neutral">{t("Off")}</Pill>}</p>
                              <p className="mt-0.5 text-[12.5px] leading-snug" style={{ color: C.sub }}>{tc(triggerText(a.trigger, tz))} · {audienceWords(a.audience, t, fmt).join(" · ")}</p>
                              <p className="text-[12.5px] leading-snug" style={{ color: C.sub }}>{limitsText(a.limits, settings ?? { quietFrom: 540, quietTo: 1200, capDay: 1, capWeek: 2 }, t)}</p>
                              {a.pausedReason && !a.enabled && <p className="mt-1 flex items-start gap-1.5 text-[12.5px] leading-snug" style={{ color: TONE.bad.ink }}><AlertCircle size={13} className="mt-px shrink-0" />{t("Turned off automatically:")} {tc(a.pausedReason)}</p>}
                              <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[12.5px] tabular-nums" style={{ color: C.sub }}>
                                <span>{withMarks(t("{n} sent"), { n: <strong style={{ color: C.ink }}>{st.sent}</strong> })}</span><span>{withMarks(t("{n} failed"), { n: <strong style={{ color: st.failed ? TONE.bad.ink : C.ink }}>{st.failed}</strong> })}</span><span>{withMarks(t("{n} skipped"), { n: <strong style={{ color: C.ink }}>{st.skipped + st.cancelled}</strong> })}</span>
                                {st.replies > 0 && <span>{withMarks(t("{n} replies"), { n: <strong style={{ color: C.ink }}>{st.replies}</strong> })}</span>}{st.lastAt && <span>{t("last {when}", { when: when(st.lastAt) })}</span>}
                                {a.rehearsalStats && a.rehearsalStats.total > 0 && <span style={{ color: TONE.info.ink }}>{t("rehearsal: {n} would be sent", { n: a.rehearsalStats.sent })}</span>}
                              </p>
                            </div>
                            <Switch on={a.enabled} busy={busy === `a${a.id}`} onChange={(v) => void toggle(a, v)} label={a.enabled ? t("Turn this automation off") : t("Turn this automation on")} />
                          </div>
                          <div className="mt-2 flex flex-wrap justify-end gap-1.5">
                            {!a.enabled && <Btn small icon={FlaskConical} onClick={() => void toggle(a, true, true)} title={t("Run it without sending anything")}>{t("Rehearse")}</Btn>}
                            {(st.total > 0 || (a.rehearsalStats?.total ?? 0) > 0) && <Btn small icon={ListChecks} onClick={() => setResults({ a, dry: a.rehearsal || st.total === 0 })}>{t("Results")}</Btn>}
                            <Btn small icon={PencilLine} disabled={a.enabled} title={a.enabled ? t("Turn it off to change it") : undefined} onClick={() => setEditor({ automation: a })}>{t("Change")}</Btn>
                            <Btn small kind="danger" icon={Trash2} onClick={() => void removeAuto(a)}>{t("Delete")}</Btn>
                          </div>
                        </li>
                      ); })}
                    </ul>
                  )}
              </Card>

              <Card title={t("About this template")} icon={FileText} right={!tpl.blocked ? <Btn small icon={Megaphone} onClick={() => onCampaign(tpl.id)}>{t("Use in a campaign")}</Btn> : undefined}>
                <dl className="grid gap-x-6 gap-y-3 text-[13.5px] sm:grid-cols-2">
                  <div><dt style={{ color: C.sub }}>{t("Category")}</dt><dd className="mt-0.5 flex items-center gap-1.5" style={{ color: C.ink }}>{cat && <cat.Icon size={14} style={{ color: C.teal }} />}{t(cat?.label ?? tpl.category)}</dd></div>
                  <div><dt style={{ color: C.sub }}>{t("Language")}</dt><dd className="mt-0.5 flex items-center gap-1.5" style={{ color: C.ink }}><Flag code={LANG_FLAG[tpl.language.slice(0, 2)]} />{t(langLabel(tpl.language))}{siblings.length > 0 && <span style={{ color: C.sub }}>{t("· also {languages}", { languages: siblings.map((s) => t(langLabel(s.language))).join(", ") })}</span>}</dd></div>
                  <div><dt style={{ color: C.sub }}>{t("Created")}</dt><dd className="mt-0.5" style={{ color: C.ink }}>{dayOf(tpl.createdAt) || "—"}</dd></div>
                  <div><dt style={{ color: C.sub }}>{t("Last change")}</dt><dd className="mt-0.5" style={{ color: C.ink }}>{when(tpl.updatedAt) || "—"}</dd></div>
                </dl>
                {about && <p className="mt-3 border-t pt-3 text-[12.5px] leading-snug" style={{ borderColor: C.line, color: C.sub }}>{tc(about.what)} {tc(about.price)}</p>}
                {tpl.examples.length > 0 && (
                  <div className="mt-3 border-t pt-3" style={{ borderColor: C.line }}>
                    <p className="mb-1.5 text-[12.5px]" style={{ color: C.sub }}>{t("Blanks and the examples WhatsApp reviewed")}</p>
                    <div className="flex flex-wrap gap-1.5">{tpl.examples.map((e, i) => <span key={i} className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px]" style={{ background: C.chip, color: C.teal }}><span dir="ltr">{`{{${i + 1}}}`}</span><bdi style={{ color: C.ink }}>{e}</bdi></span>)}</div>
                  </div>
                )}
              </Card>
            </div>
            <aside className="order-1 min-w-0 xl:order-2">
              <div className="overflow-hidden rounded-xl xl:sticky xl:top-4" style={{ boxShadow: `0 0 0 1px ${C.line}` }}>
                <Wall className="min-h-[260px] items-start">
                  {tpl.category === "AUTHENTICATION"
                    ? <Bubble language={tpl.language} body={tpl.message || t("*123456* is your verification code.")} footer={tpl.footer} buttons={[{ type: "COPY_CODE", label: t("Copy code") }]} />
                    : <Bubble language={tpl.language} header={tpl.header} body={tpl.message} values={tpl.examples} footer={tpl.footer} buttons={tpl.buttons} />}
                </Wall>
                <p className="bg-white px-4 py-2.5 text-[12.5px] leading-snug" style={{ color: C.sub }}>{t("As a {contact} sees it, with the examples in the blanks.", names)}</p>
              </div>
            </aside>
          </div>
        </div>
      </section>
    );
  })();

  const right = form ? <TemplateForm existing={all} initial={form.initial} toast={toast} onClose={() => setForm(null)} onDone={() => { setForm(null); void load(true); }} />
    : detail ?? (wide ? (
      <section className="hidden flex-1 flex-col items-center justify-center gap-3 border-b-[6px] px-10 text-center md:flex" style={{ background: "#F8F9FA", borderColor: C.unread }}>
        <span className="grid size-16 place-items-center rounded-full" style={{ background: C.chip, color: C.teal }}><FileText size={28} /></span>
        <p className="text-[28px] font-light" style={{ color: "#41525D" }}>{t("Message templates")}</p>
        <p className="max-w-md text-[14px]" style={{ color: C.sub }}>{t("What {brand} may send someone who hasn't written in the last 24 hours. WhatsApp reviews every template before it can be sent. Pick one to see it, or write a new one.", names)}</p>
        <Btn kind="primary" icon={Plus} className="mt-3" onClick={() => setForm({ initial: null })}>{t("New template")}</Btn>
      </section>
    ) : null);

  return (
    <div className="grid h-full min-h-0" style={{ gridTemplateColumns: wide && !form ? "minmax(300px, 32%) minmax(0, 1fr)" : "minmax(0,1fr)" }}>
      {!form && (wide || !current) && list}
      {(form || current || wide) && <div className="flex min-h-0 min-w-0 flex-col">{right}</div>}
      {welcomeOpen && Array.isArray(welcome) && <WelcomeDrawer welcome={welcome} templates={all} preset={welcomeOpen.preset} toast={toast} onClose={() => setWelcomeOpen(null)} onSaved={(w) => { setWelcome(w); setWelcomeOpen(null); void load(true); }} />}
      {editor && current && <AutomationEditor template={current} siblings={siblings.filter((s) => !s.blocked || s.status === "PENDING")} automation={editor.automation} meta={meta} settings={settings} toast={toast} onClose={() => setEditor(null)} onSaved={() => { setEditor(null); void load(); }} />}
      {results && (() => {
        const a = autos.find((x) => x.id === results.a.id) ?? results.a, dry = results.dry, stats = dry ? a.rehearsalStats ?? a.stats : a.stats;
        return (
          <Drawer title={dry ? t("{name}: rehearsal", { name: a.name }) : t("{name}: results", { name: a.name })} icon={dry ? FlaskConical : ListChecks} onClose={() => setResults(null)} width={720}>
            <div className="space-y-3">
              {dry && <Banner tone="info" icon={FlaskConical} title={t("A rehearsal: nothing was sent")}>{t("These are the people it would have written to, and the ones it would have skipped, with the reason.")}</Banner>}
              <StatTiles stats={stats} rehearsal={dry} />
              <Results of={{ automationId: a.id }} run={dry ? a.run : 0} stats={stats} toast={toast} />
            </div>
          </Drawer>
        );
      })()}
    </div>
  );
}
