"use client";
// Campaigns: one approved template, to an audience, once. The list on the left (draft · scheduled · sending · paused · done, with
// progress); on the right the chosen campaign's results, or the five steps that build one:
// template → audience → blanks → schedule → review. Nothing leaves before the review's confirm: "Send test to me" goes to the admin's
// own number, "Rehearse" runs the whole campaign without sending and shows what it would have done.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { askConfirm } from "./kit/Confirm";
import {
  AlertCircle, ArrowLeft, ArrowRight, Ban, CalendarClock, Check, CircleCheck, CircleDollarSign, CirclePause, Clock, Copy, FileText, FlaskConical, Globe, Hourglass, Info, Languages, LayoutList, ListChecks, ListFilter,
  Megaphone, PencilLine, Play, Plus, Search, Send, SlidersHorizontal, Smartphone, Timer, Trash2, Type, Users, X, Zap, type LucideIcon,
} from "lucide-react";
import type { AudienceMeta } from "../server/waAudience";
import type { CampaignPreview, CampaignStatus, CampaignView, MktSettings, Overview, WaTpl } from "../server/waMarketing";
import { baseName, hhmm, type Audience, type Limits, type Schedule, type VarMap } from "../core/rules.ts";
import { langLabel } from "../core/templateRules.ts";
import type { TFn } from "../i18n/index";
import { AudienceBuilder, AudienceResult, Excluded } from "./Audience";
import { useT, useWa } from "./config";
import { Results, StatTiles } from "./Results";
import { LimitsEditor, VarsEditor, audienceWords, guessVars, limitsText } from "./Rules";
import { CAT, TplStatus } from "./Templates";
import { Banner, Btn, Bubble, C, Card, Chips, DateField, Drawer, Empty, Field, Flag, IconBtn, LANG_FLAG, Num, Pill, SectionHead, Skeleton, Switch, TONE, Wall, inputCls, useFmt, type Fmt, type Tone, type ToastFn } from "./ui";

// Labels here are English sentences (the dictionary keys); they are translated where they are drawn.
const STATUS: Record<CampaignStatus, { label: string; tone: Tone; Icon: LucideIcon }> = {
  draft: { label: "Draft", tone: "neutral", Icon: PencilLine }, scheduled: { label: "Scheduled", tone: "info", Icon: CalendarClock }, sending: { label: "Sending", tone: "info", Icon: Send },
  paused: { label: "Paused", tone: "warn", Icon: CirclePause }, done: { label: "Done", tone: "good", Icon: CircleCheck }, cancelled: { label: "Cancelled", tone: "neutral", Icon: Ban },
};
type Filter = "all" | "draft" | "live" | "paused" | "done";
const inFilter = (c: CampaignView, f: Filter) => f === "all" || (f === "live" ? c.status === "sending" || c.status === "scheduled" : f === "done" ? c.status === "done" || c.status === "cancelled" : c.status === f);
type Draft = { id: number | null; name: string; templateId: string | null; languages: boolean; audience: Audience; variables: VarMap[]; schedule: Schedule; limits: Limits };
const blank = (templateId: string | null = null): Draft => ({ id: null, name: "", templateId, languages: true, audience: {}, variables: [], schedule: { mode: "now" }, limits: {} });
const STEPS: { id: number; label: string; Icon: LucideIcon }[] = [{ id: 0, label: "Template", Icon: FileText }, { id: 1, label: "Audience", Icon: ListFilter }, { id: 2, label: "Blanks", Icon: Type }, { id: 3, label: "Schedule", Icon: CalendarClock }, { id: 4, label: "Review", Icon: ListChecks }];
const WHEN: { mode: Schedule["mode"]; label: string; hint: string; Icon: LucideIcon }[] = [
  { mode: "now", label: "Send now", hint: "Starts when you confirm", Icon: Send }, { mode: "at", label: "At a date and time", hint: "Starts by itself then", Icon: CalendarClock }, { mode: "spread", label: "Spread it out", hint: "Evenly over some hours", Icon: Timer },
];
export const CampaignStatusPill = ({ c }: { c: Pick<CampaignView, "status" | "rehearsal"> }) => {
  const t = useT();
  return c.rehearsal ? <Pill tone="info" icon={FlaskConical}>{t("Rehearsing")}</Pill> : <Pill tone={STATUS[c.status].tone} icon={STATUS[c.status].Icon}>{t(STATUS[c.status].label)}</Pill>;
};
/** When a campaign goes, as the end of a sentence ("… goes to 40 people as soon as you confirm"). Times are on the team's clock. */
const scheduleText = (s: Schedule, t: TFn, fmt: Fmt) => (s.mode === "at" && s.at ? t("on {date} ({zone} time)", { date: fmt.when(s.at), zone: fmt.tz })
  : s.mode === "spread" ? (s.at ? t("spread over {n} hours, from {date}", { n: s.hours ?? 6, date: fmt.when(s.at) }) : t("spread over {n} hours, starting now", { n: s.hours ?? 6 })) : t("as soon as you confirm"));
const NO_LIMITS = { quietFrom: 540, quietTo: 1200, capDay: 1, capWeek: 2 };

function Progress({ c }: { c: CampaignView }) {
  const t = useT();
  const s = c.stats, total = s.total || 1, done = s.sent + s.failed + s.skipped + s.cancelled;
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full" style={{ background: C.line }} role="progressbar" aria-valuemin={0} aria-valuemax={s.total} aria-valuenow={done} aria-label={t("Progress")}>
      <span className="block h-full rounded-full transition-[width]" style={{ width: `${Math.round((done / total) * 100)}%`, background: c.status === "paused" ? TONE.warn.ink : C.green }} />
    </span>
  );
}

export function CampaignsSection({ wide, toast, settings, startWith, onStarted, onLimits }: { wide: boolean; toast: ToastFn; settings: MktSettings | null; startWith: string | null; onStarted: () => void; onLimits: () => void }) {
  const { t, api } = useWa();
  const { when, plural } = useFmt();
  const [list, setList] = useState<CampaignView[] | null>(null);
  const [over, setOver] = useState<Overview | null>(null);
  const [templates, setTemplates] = useState<WaTpl[] | null>(null);
  const [meta, setMeta] = useState<AudienceMeta | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [sel, setSel] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { const j = await api<{ campaigns: CampaignView[]; overview: Overview }>({ action: "campaigns" }); setList(j.campaigns); setOver(j.overview); setErr(null); }
    catch (e) { setErr((e as Error).message); setList((x) => x ?? []); }
  }, [api]);
  useEffect(() => { void load(); }, [load]);
  const running = (list ?? []).some((c) => c.status === "sending" || c.status === "scheduled");
  useEffect(() => { const timer = setInterval(() => { if (!document.hidden) void load(); }, running ? 5_000 : 60_000); return () => clearInterval(timer); }, [running, load]);
  useEffect(() => { if (draft && !templates) api<{ templates: WaTpl[] }>({ action: "templates" }).then((j) => setTemplates(j.templates)).catch((e) => toast((e as Error).message, "error")); }, [draft, templates, toast, api]);
  useEffect(() => { if (draft && !meta) api<AudienceMeta>({ action: "audienceMeta" }).then(setMeta).catch((e) => toast((e as Error).message, "error")); }, [draft, meta, toast, api]);
  // "Use in a campaign" on a template lands here.
  useEffect(() => { if (startWith) { setSel(null); setDraft(blank(startWith)); setStep(0); onStarted(); } }, [startWith, onStarted]);

  const all = list ?? [];
  const counts = useMemo(() => ({ all: all.length, draft: all.filter((c) => inFilter(c, "draft")).length, live: all.filter((c) => inFilter(c, "live")).length, paused: all.filter((c) => inFilter(c, "paused")).length, done: all.filter((c) => inFilter(c, "done")).length }), [all]);
  const shown = all.filter((c) => inFilter(c, filter));
  const current = all.find((c) => c.id === sel) ?? null;

  function open(c: CampaignView) {
    if (c.status === "draft") { setSel(null); setDraft({ id: c.id, name: c.name, templateId: c.template?.id ?? null, languages: Object.keys(c.alts).length > 0 || !c.template, audience: c.audience, variables: c.variables, schedule: c.schedule, limits: c.limits }); setStep(c.template ? 4 : 0); }
    else { setDraft(null); setSel(c.id); }
  }
  async function act(c: CampaignView, action: "campaignPause" | "campaignResume" | "campaignCancel" | "campaignDelete" | "campaignDuplicate") {
    const people = plural(c.stats.queued, "person", "people");
    const ask = action === "campaignCancel" ? { title: t("Cancel “{name}”?", { name: c.name }), body: t("{people} still waiting will not get it. What was already sent can't be taken back.", { people }), confirm: t("Cancel the campaign") }
      : action === "campaignDelete" ? { title: t("Remove “{name}”?", { name: c.name }), body: t("It leaves the list. What it sent stays in the records."), confirm: t("Remove") }
      : action === "campaignResume" ? { title: t("Resume “{name}”?", { name: c.name }), body: t("{people} are still waiting. Sending continues with the same limits.", { people }), confirm: t("Resume"), tone: "neutral" as const } : null;
    if (ask && !(await askConfirm(ask))) return;
    setBusy(`${action}${c.id}`);
    try {
      const j = await api<{ id?: number }>({ action, id: c.id });
      if (action === "campaignDelete") setSel(null);
      toast(action === "campaignPause" ? t("Paused. Nothing more leaves until you resume.") : action === "campaignResume" ? t("Sending again") : action === "campaignCancel" ? t("Cancelled") : action === "campaignDelete" ? t("Removed") : t("Copied as a new draft"));
      await load();
      if (action === "campaignDuplicate" && j.id) { const copy = (await api<{ campaign: CampaignView }>({ action: "campaign", id: j.id })).campaign; open(copy); }
    } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }

  const listPane = (
    <section className="flex min-h-0 min-w-0 flex-col bg-white" style={{ borderInlineEnd: wide ? `1px solid ${C.line}` : undefined }} aria-label={t("Campaigns")}>
      <SectionHead icon={Megaphone} title={t("Campaigns")} sub={over ? t("{sent} sent in 24 h · {n} of {cap} people today", { sent: over.sentToday, n: over.people24h, cap: over.settings.dailyCap }) : t("Loading…")}>
        <Btn kind="primary" small icon={Plus} onClick={() => { setSel(null); setDraft(blank()); setStep(0); }}>{t("New campaign")}</Btn>
      </SectionHead>
      <div className="shrink-0 border-b px-3 py-2" style={{ borderColor: C.line }}>
        <Chips<Filter> label={t("Filter campaigns")} value={filter} onChange={setFilter} items={[{ id: "all", label: t("All"), icon: LayoutList, count: counts.all }, { id: "draft", label: t("Drafts"), icon: PencilLine, count: counts.draft }, { id: "live", label: t("Running"), icon: Send, count: counts.live },
          { id: "paused", label: t("Paused"), icon: CirclePause, count: counts.paused }, { id: "done", label: t("Done"), icon: CircleCheck, count: counts.done }]} />
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {list === null && Array.from({ length: 5 }).map((_, i) => <li key={i} className="px-4 py-3"><Skeleton rows={2} /></li>)}
        {list !== null && shown.length === 0 && (
          <li>{err ? <p className="flex items-center justify-center gap-1.5 px-6 py-12 text-[14px]" style={{ color: C.red }}><AlertCircle size={15} />{err}</p>
            : all.length === 0 ? <Empty icon={Megaphone} title={t("No campaign yet")} text={t("One approved template, to the people you choose, once. You review everything before it goes.")} action={<Btn kind="primary" icon={Plus} onClick={() => { setDraft(blank()); setStep(0); }}>{t("New campaign")}</Btn>} />
            : <p className="px-6 py-12 text-center text-[14px]" style={{ color: C.sub }}>{t("No campaign in this state")}</p>}</li>
        )}
        {shown.map((c) => {
          const on = current?.id === c.id || draft?.id === c.id, s = c.stats;
          return (
            <li key={c.id}>
              <button type="button" onClick={() => open(c)} aria-current={on || undefined} className="block w-full cursor-pointer border-b px-4 py-2.5 text-start hover:bg-[#F5F6F6]" style={{ borderColor: C.line, ...(on ? { background: C.panel } : {}) }}>
                <span className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate text-[15px] font-medium" style={{ color: C.ink }}><bdi>{c.name}</bdi></span><CampaignStatusPill c={c} /></span>
                <span className="mt-1 flex items-center gap-1.5 text-[12.5px]" style={{ color: C.sub }}>
                  {c.template ? <><Flag code={LANG_FLAG[c.template.lang.slice(0, 2)]} size={15} /><span dir="ltr" className="truncate font-mono text-[12px]">{c.template.name}</span></> : <span>{t("No template yet")}</span>}
                  <span className="ms-auto shrink-0 tabular-nums">{c.status === "draft" ? (c.rehearsedAt ? t("rehearsed {date}", { date: when(c.rehearsedAt) }) : when(c.createdAt)) : c.status === "scheduled" ? t("starts {date}", { date: when(c.startAt) }) : t("{n} of {total} sent", { n: s.sent, total: s.total })}</span>
                </span>
                {c.status !== "draft" && s.total > 0 && <span className="mt-2 block"><Progress c={c} /></span>}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );

  const right: ReactNode = draft
    ? <Wizard key={draft.id ?? "new"} wide={wide} draft={draft} setDraft={setDraft} step={step} setStep={setStep} templates={templates} meta={meta} settings={settings} toast={toast} onLimits={onLimits}
        campaign={draft.id ? all.find((c) => c.id === draft.id) ?? null : null} onClose={() => { setDraft(null); void load(); }} onConfirmed={(id, rehearsal) => { void load(); if (!rehearsal) { setDraft(null); setSel(id); } }} onSaved={() => void load()} />
    : current ? <Detail c={current} wide={wide} settings={settings} toast={toast} busy={busy} onBack={() => setSel(null)} onAct={(a) => void act(current, a)} />
    : wide ? (
      <section className="hidden flex-1 flex-col items-center justify-center gap-3 border-b-[6px] px-10 text-center md:flex" style={{ background: "#F8F9FA", borderColor: C.unread }}>
        <span className="grid size-16 place-items-center rounded-full" style={{ background: C.chip, color: C.teal }}><Megaphone size={28} /></span>
        <p className="text-[28px] font-light" style={{ color: "#41525D" }}>{t("Campaigns")}</p>
        <p className="max-w-md text-[14px]" style={{ color: C.sub }}>{t("An approved template to an audience you choose, now or later. Sent slowly, inside each person's own daytime, never to anyone who asked to stop, and it pauses by itself if WhatsApp starts refusing.")}</p>
        <Btn kind="primary" icon={Plus} className="mt-3" onClick={() => { setDraft(blank()); setStep(0); }}>{t("New campaign")}</Btn>
      </section>
    ) : null;

  return (
    <div className="grid h-full min-h-0" style={{ gridTemplateColumns: wide && !draft ? "minmax(300px, 32%) minmax(0, 1fr)" : "minmax(0,1fr)" }}>
      {!draft && (wide || !current) && listPane}
      {(draft || current || wide) && <div className="flex min-h-0 min-w-0 flex-col">{right}</div>}
    </div>
  );
}

// ── One campaign that was confirmed ──────────────────────────────────────────────────────────────────────────────────────────
function Detail({ c, wide, settings, toast, busy, onBack, onAct }: { c: CampaignView; wide: boolean; settings: MktSettings | null; toast: ToastFn; busy: string | null; onBack: () => void; onAct: (a: "campaignPause" | "campaignResume" | "campaignCancel" | "campaignDelete" | "campaignDuplicate") => void }) {
  const t = useT();
  const fmt = useFmt();
  const { when } = fmt;
  const s = c.stats, live = c.status === "sending" || c.status === "scheduled";
  const [dry, setDry] = useState(false);
  const stats = dry && c.rehearsalStats ? c.rehearsalStats : s;
  const words = audienceWords(c.audience, t, fmt).join(" · ");
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={c.name}>
      <SectionHead icon={Megaphone} title={c.name} sub={c.template ? `${c.template.name} · ${words}` : undefined} onBack={wide ? undefined : onBack}>
        <CampaignStatusPill c={c} />
        {live && <Btn small icon={CirclePause} busy={busy === `campaignPause${c.id}`} onClick={() => onAct("campaignPause")}>{t("Pause")}</Btn>}
        {c.status === "paused" && <Btn small kind="primary" icon={Play} busy={busy === `campaignResume${c.id}`} onClick={() => onAct("campaignResume")}>{t("Resume")}</Btn>}
        {(live || c.status === "paused") && <Btn small kind="danger" icon={X} busy={busy === `campaignCancel${c.id}`} onClick={() => onAct("campaignCancel")}>{t("Cancel")}</Btn>}
        <IconBtn icon={Copy} label={t("Copy as a new draft")} busy={busy === `campaignDuplicate${c.id}`} onClick={() => onAct("campaignDuplicate")} />
        {(c.status === "done" || c.status === "cancelled") && <IconBtn icon={Trash2} tone="red" label={t("Remove from the list")} busy={busy === `campaignDelete${c.id}`} onClick={() => onAct("campaignDelete")} />}
      </SectionHead>
      <div className="min-h-0 flex-1 overflow-y-auto" style={{ background: C.panel }}>
        <div className="mx-auto max-w-[980px] space-y-4 p-4">
          {c.status === "paused" && <Banner tone="warn" icon={CirclePause} title={t("Paused")}>{c.pausedReason ? t(c.pausedReason) : t("Nothing more leaves until someone resumes it.")}</Banner>}
          {c.status === "scheduled" && <Banner tone="info" icon={CalendarClock} title={t("Starts {date} ({zone} time)", { date: when(c.startAt), zone: fmt.tz })}>{t("Each person gets it inside their own sending hours. You can pause or cancel before then.")}</Banner>}
          {c.rehearsalStats && c.rehearsalStats.total > 0 && <Chips<"real" | "dry"> label={t("Which run")} value={dry ? "dry" : "real"} onChange={(v) => setDry(v === "dry")} items={[{ id: "real", label: t("The real send"), icon: Send, count: s.total }, { id: "dry", label: t("The rehearsal"), icon: FlaskConical, count: c.rehearsalStats.total }]} />}
          <StatTiles stats={stats} rehearsal={dry} />
          {!dry && s.total > 0 && <Progress c={c} />}
          <Card title={t("What was sent, and to whom")} icon={Info}>
            <dl className="grid gap-x-6 gap-y-3 text-[13.5px] sm:grid-cols-2">
              <div><dt style={{ color: C.sub }}>{t("Template")}</dt><dd className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[13px]" style={{ color: C.ink }}>{c.template && <Flag code={LANG_FLAG[c.template.lang.slice(0, 2)]} size={15} />}<span dir="ltr">{c.template?.name}</span>{Object.entries(c.alts).map(([l, x]) => <span key={l} className="inline-flex items-center gap-1" style={{ color: C.sub }}>· <Flag code={LANG_FLAG[l.slice(0, 2)]} size={15} /><span dir="ltr">{x.name}</span></span>)}</dd></div>
              <div><dt style={{ color: C.sub }}>{t("Audience")}</dt><dd className="mt-0.5" style={{ color: C.ink }}>{words}</dd></div>
              <div><dt style={{ color: C.sub }}>{t("When")}</dt><dd className="mt-0.5" style={{ color: C.ink }}>{c.startedAt ? t("Started {date}", { date: when(c.startedAt) }) : scheduleText(c.schedule, t, fmt)}{c.finishedAt ? ` · ${t("ended {date}", { date: when(c.finishedAt) })}` : ""}</dd></div>
              <div><dt style={{ color: C.sub }}>{t("Hours and limits")}</dt><dd className="mt-0.5" style={{ color: C.ink }}>{limitsText(c.limits, settings ?? NO_LIMITS, t)}</dd></div>
              <div><dt style={{ color: C.sub }}>{t("Confirmed by")}</dt><dd className="mt-0.5" style={{ color: C.ink }}><bdi dir="ltr">{c.confirmedBy ?? "—"}</bdi>{c.confirmedAt ? ` · ${when(c.confirmedAt)}` : ""}</dd></div>
              {c.testSentAt && <div><dt style={{ color: C.sub }}>{t("Test")}</dt><dd className="mt-0.5" style={{ color: C.ink }}>{t("Sent to an admin's own number {date}", { date: when(c.testSentAt) })}</dd></div>}
            </dl>
            {c.excluded && Object.keys(c.excluded).length > 0 && <div className="mt-3 border-t pt-3" style={{ borderColor: C.line }}><p className="mb-1.5 text-[12.5px]" style={{ color: C.sub }}>{t("Left out when it was confirmed")}</p><Excluded excluded={c.excluded} /></div>}
          </Card>
          <Results of={{ campaignId: c.id }} run={dry ? c.run : 0} stats={stats} toast={toast} />
        </div>
      </div>
    </section>
  );
}

// ── The five steps ───────────────────────────────────────────────────────────────────────────────────────────────────────────
function Wizard({ wide, draft, setDraft, step, setStep, templates, meta, settings, campaign, toast, onClose, onConfirmed, onSaved, onLimits }: {
  wide: boolean; draft: Draft; setDraft: (d: Draft) => void; step: number; setStep: (n: number) => void; templates: WaTpl[] | null; meta: AudienceMeta | null; settings: MktSettings | null; campaign: CampaignView | null;
  toast: ToastFn; onClose: () => void; onConfirmed: (id: number, rehearsal: boolean) => void; onSaved: () => void; onLimits: () => void;
}) {
  const { t, api, brand } = useWa();
  const fmt = useFmt();
  const { when, plural, todayDay, countryName } = fmt;
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | "rehearse" | "confirm" | "delete" | null>(null);
  const [q, setQ] = useState("");
  const [rehearsalOpen, setRehearsalOpen] = useState(false);
  const tpl = templates?.find((x) => x.id === draft.templateId) ?? null;
  const siblings = useMemo(() => (tpl && templates ? templates.filter((x) => x.id !== tpl.id && !x.blocked && x.language.slice(0, 2) !== tpl.language.slice(0, 2) && x.category === tpl.category && x.slots.length === tpl.slots.length && baseName(x.name, x.language) === baseName(tpl.name, tpl.language)) : []), [tpl, templates]);
  const langs = useMemo(() => (tpl ? [tpl.language, ...(draft.languages ? siblings.map((s) => s.language) : [])] : []), [tpl, draft.languages, siblings]);
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  // A template just chosen (here, or with "Use in a campaign"): its blanks get a first guess.
  useEffect(() => { if (tpl && tpl.slots.length > 0 && draft.variables.length === 0) setDraft({ ...draft, variables: guessVars(tpl.slots, tpl.examples, langs) }); }, [tpl?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const body = useMemo(() => ({ name: draft.name, templateId: draft.templateId, languages: draft.languages, audience: draft.audience, variables: draft.variables, schedule: draft.schedule, limits: draft.limits }), [draft.name, draft.templateId, draft.languages, draft.audience, draft.variables, draft.schedule, draft.limits]);
  const seq = useRef(0);
  useEffect(() => {
    if (!draft.templateId) { setPreview(null); return; }
    setLoading(true);
    const mine = ++seq.current, timer = setTimeout(() => {
      api<CampaignPreview>({ action: "campaignPreview", ...body }).then((p) => { if (mine === seq.current) setPreview(p); }).catch((e) => { if (mine === seq.current) toast((e as Error).message, "error"); })
        .finally(() => { if (mine === seq.current) setLoading(false); });
    }, 350);
    return () => clearTimeout(timer);
  }, [body, draft.templateId, toast, api]);
  const defaults = settings ? { quietFrom: settings.quietFrom, quietTo: settings.quietTo, capDay: settings.capDay, capWeek: settings.capWeek } : NO_LIMITS;
  const rehearsing = !!campaign?.rehearsal;
  const seconds = Math.round((settings?.throttleMs ?? 3000) / 1000);

  async function save(): Promise<number | null> {
    if (!draft.name.trim()) { setStep(0); toast(t("Give the campaign a name."), "error"); requestAnimationFrame(() => document.getElementById("cw-name")?.focus()); return null; }
    try { const j = await api<{ id: number }>({ action: "campaignSave", id: draft.id, ...body }); if (j.id !== draft.id) setDraft({ ...draft, id: j.id }); onSaved(); return j.id; }
    catch (e) { toast((e as Error).message, "error"); return null; }
  }
  async function go(n: number) {
    if (n > 0 && !tpl) { toast(t("Pick a template first."), "error"); return setStep(0); }
    if (n > step) { setBusy("save"); const id = await save(); setBusy(null); if (!id) return; }
    // A template with no blank has no "Blanks" step.
    setStep(n === 2 && tpl && tpl.slots.length === 0 ? (n > step ? 3 : 1) : n);
  }
  async function test() {
    setBusy("test");
    try { const id = await save(); if (!id) return; const j = await api<{ to: string; template: string }>({ action: "campaignTest", id }); toast(t("Test sent to your own number ({number}). Look at it on your phone.", { number: `+${j.to}` })); onSaved(); }
    catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function confirm(rehearsal: boolean) {
    if (!preview || !tpl) return;
    if (preview.problems.length) return toast(t(preview.problems[0]!), "error");
    const n = preview.count, people = plural(n, "person", "people");
    if (!(await askConfirm(rehearsal
      ? { title: t("Rehearse with {people}?", { people }), tone: "neutral", confirm: t("Start the rehearsal"), body: t("The campaign runs through every check, person by person, and writes what it would send and who it would skip. Nothing reaches anyone. It comes back here as a draft with the results.") }
      : { title: t("Send to {people}?", { people }), tone: "neutral", confirm: draft.schedule.mode === "at" ? t("Schedule it") : t("Send it"),
          body: t("{template} goes to {people} {when}, about one every {seconds} seconds, between {from} and {to} in each person's own time. You can pause or cancel while it runs; a message that left can't be taken back.", {
            template: `${tpl.name}${preview.byLanguage.length > 1 ? ` ${t("(each person in their own language)")}` : ""}`, people, when: scheduleText(draft.schedule, t, fmt), seconds, from: hhmm(preview.limits.quietFrom), to: hhmm(preview.limits.quietTo) }) }))) return;
    setBusy(rehearsal ? "rehearse" : "confirm");
    try {
      const id = await save(); if (!id) return;
      // `expect`: the count the admin just read. The server refuses when the audience is no longer that size.
      await api({ action: "campaignConfirm", id, expect: n, rehearsal });
      toast(rehearsal ? t("Rehearsal started: nothing is sent. Results show here in a moment.") : draft.schedule.mode === "at" ? t("Scheduled") : t("The campaign is sending"));
      onConfirmed(id, rehearsal);
    } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function remove() {
    if (!(await askConfirm({ title: draft.id ? t("Delete this draft?") : t("Discard this campaign?"), body: t("Nothing was sent. The draft is removed."), confirm: draft.id ? t("Delete draft") : t("Discard") }))) return;
    setBusy("delete");
    try { if (draft.id) await api({ action: "campaignDelete", id: draft.id }); onClose(); } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }

  const shownTpl = (templates ?? []).filter((x) => x.category !== "AUTHENTICATION" && (!q.trim() || `${x.name} ${x.message}`.toLowerCase().includes(q.trim().toLowerCase())))
    .sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked) || Number(!!a.system) - Number(!!b.system));
  const example = preview?.messages[0] ?? null;
  const category = preview ? t(preview.category.toLowerCase()) : "";

  const side = (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-xl" style={{ boxShadow: `0 0 0 1px ${C.line}` }}>
        <Wall className="min-h-[200px] items-start">
          {tpl ? (example ? <Bubble language={example.language} header={example.header} body={example.body} footer={example.footer} buttons={example.buttons} /> : <Bubble language={tpl.language} header={tpl.header} body={tpl.message} values={tpl.examples} footer={tpl.footer} buttons={tpl.buttons} />)
            : <p className="self-center text-center text-[13.5px]" style={{ color: C.sub }}>{t("Pick a template to see the message.")}</p>}
        </Wall>
        {tpl && <p className="bg-white px-4 py-2.5 text-[12.5px] leading-snug" style={{ color: C.sub }}>{example ? <>{t("As")} <bdi style={{ color: C.ink }}>{example.person.name}</bdi> {t("will see it.")}</> : t("With the template's example values.")}</p>}
      </div>
      {tpl && step !== 1 && <AudienceResult loading={loading} count={preview?.count ?? null} matched={preview?.matched} total={preview?.total} />}
    </div>
  );
  const Back = t.rtl ? ArrowRight : ArrowLeft, Next = t.rtl ? ArrowLeft : ArrowRight;

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={t("Campaign")}>
      <SectionHead icon={Megaphone} title={draft.name.trim() || t("New campaign")} sub={rehearsing ? t("Rehearsing: nothing is sent") : t("Draft. Nothing is sent until you confirm at the last step.")} onBack={onClose}>
        {(draft.id || draft.name) && <IconBtn icon={Trash2} tone="red" label={t("Delete this draft")} busy={busy === "delete"} onClick={() => void remove()} />}
      </SectionHead>
      <nav aria-label={t("Steps")} className="flex shrink-0 flex-wrap gap-1 border-b bg-white px-3 py-2" style={{ borderColor: C.line }}>
        {STEPS.filter((s) => !(s.id === 2 && tpl && tpl.slots.length === 0)).map((s, i) => { const on = step === s.id, done = step > s.id, label = t(s.label); return (
          <button key={s.id} type="button" onClick={() => void go(s.id)} aria-current={on ? "step" : undefined} aria-label={label} title={label} className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full text-[13.5px] ${on ? "px-3" : "px-1.5 sm:px-3"}`}
            style={on ? { background: C.chip, color: C.teal, fontWeight: 600 } : { color: done ? C.teal : C.sub }}>
            <span className="grid size-6 place-items-center rounded-full text-[11.5px] font-semibold" style={on ? { background: C.teal, color: "#fff" } : done ? { background: C.chip, color: C.teal } : { background: C.panel, color: C.sub }}>{done ? <Check size={13} /> : i + 1}</span>
            <s.Icon size={14} className="max-sm:hidden" />{/* On a phone only the step you are on is named: the five fit without scrolling. */}<span className={on ? "" : "max-sm:hidden"}>{label}</span>
          </button>
        ); })}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto" style={{ background: C.panel }}>
        <div className={`mx-auto grid max-w-[1180px] gap-4 p-4 ${step === 4 ? "" : "lg:grid-cols-[minmax(0,1fr)_360px]"}`}>
          <div className="min-w-0 space-y-4">
            {step === 0 && <>
              <Card title={t("Name")} icon={PencilLine}>
                <Field label={t("What you call this campaign")} hint={t("Only the team sees it.")}>
                  <input id="cw-name" value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} placeholder={t("Payments news, Egypt")} aria-label={t("Campaign name")} dir="auto" className={inputCls} style={{ color: C.ink }} />
                </Field>
              </Card>
              <Card title={t("Template")} icon={FileText} right={<span className="text-[12.5px]" style={{ color: C.sub }}>{t("Approved ones can be sent")}</span>}>
                <label className="mb-2 flex h-[38px] items-center gap-3 rounded-lg px-3" style={{ background: C.panel }}>
                  <Search size={16} style={{ color: C.icon }} className="shrink-0" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Search a template")} aria-label={t("Search a template")} dir="auto" className="h-full min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-[#667781]" style={{ color: C.ink }} />
                </label>
                {templates === null ? <Skeleton rows={5} /> : shownTpl.length === 0 ? <p className="py-6 text-center text-[13.5px]" style={{ color: C.sub }}>{t("No template has these words.")}</p> : (
                  <ul className="max-h-[420px] space-y-1.5 overflow-y-auto pe-1" role="radiogroup" aria-label={t("Template")}>
                    {shownTpl.map((x) => { const on = x.id === draft.templateId, cat = CAT[x.category]; return (
                      <li key={x.id}>
                        <button type="button" role="radio" aria-checked={on} disabled={!!x.blocked} onClick={() => set({ templateId: x.id, variables: [] })} title={x.blocked ? t(x.blocked) : undefined}
                          className="flex w-full cursor-pointer items-start gap-3 rounded-lg p-2.5 text-start disabled:cursor-not-allowed" style={on ? { background: C.chip, boxShadow: `inset 0 0 0 1.5px ${C.green}` } : { background: "#fff", boxShadow: `inset 0 0 0 1px ${C.line}`, opacity: x.blocked ? 0.6 : 1 }}>
                          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full" style={{ background: on ? "#fff" : C.panel, color: C.teal }}>{cat ? <cat.Icon size={15} /> : <FileText size={15} />}</span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-2"><span dir="ltr" className="min-w-0 flex-1 truncate text-start font-mono text-[13px] font-medium" style={{ color: C.ink }}>{x.name}</span><TplStatus t={x} /></span>
                            <span className="mt-0.5 flex items-center gap-1.5 text-[12.5px]" style={{ color: C.sub }}><Flag code={LANG_FLAG[x.language.slice(0, 2)]} size={15} />{t(langLabel(x.language))} · {cat ? t(cat.label) : x.category}{x.system ? ` · ${t("used by {brand}", { brand: brand.name })}` : ""}</span>
                            <span dir="auto" className="mt-1 line-clamp-2 block text-[12.5px] leading-snug" style={{ color: C.sub }}>{x.blocked ? t(x.blocked) : x.message}</span>
                          </span>
                          {on && <Check size={17} className="mt-1 shrink-0" style={{ color: C.teal }} />}
                        </button>
                      </li>
                    ); })}
                  </ul>
                )}
              </Card>
              {tpl && siblings.length > 0 && (
                <Card title={t("Languages")} icon={Languages}>
                  <label className="flex items-start gap-3">
                    <span className="min-w-0 flex-1 text-[13.5px] leading-snug" style={{ color: C.ink }}>{t("Each person gets their own language's version")}
                      <span className="mt-1 flex flex-wrap gap-1.5">{[tpl, ...siblings].map((x) => <span key={x.id} className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 font-mono text-[12px]" style={{ background: C.panel, color: C.sub }}><Flag code={LANG_FLAG[x.language.slice(0, 2)]} size={15} /><span dir="ltr">{x.name}</span></span>)}</span>
                    </span>
                    <Switch on={draft.languages} onChange={(v) => set({ languages: v })} label={t("Use the language versions")} />
                  </label>
                </Card>
              )}
            </>}

            {step === 1 && <>
              <Card title={t("Who gets it")} icon={ListFilter}><AudienceBuilder value={draft.audience} onChange={(a) => set({ audience: a })} meta={meta} /></Card>
              <div className="lg:hidden"><AudienceResult loading={loading} count={preview?.count ?? null} matched={preview?.matched} total={preview?.total} excluded={preview?.excluded} /></div>
            </>}

            {step === 2 && tpl && (
              <Card title={t("What goes in each blank")} icon={Type}>
                <VarsEditor slots={tpl.slots} value={draft.variables} onChange={(v) => set({ variables: v })} langs={langs} examples={tpl.examples} />
                {preview && preview.noValue > 0 && <p className="mt-3 flex items-start gap-1.5 text-[12.5px] leading-snug" style={{ color: TONE.warn.ink }}><Info size={13} className="mt-px shrink-0" />{preview.noValue === 1 ? t("{n} person has no value for a blank and no fallback: they are skipped.", { n: 1 }) : t("{n} people have no value for a blank and no fallback: they are skipped.", { n: preview.noValue.toLocaleString("en-US") })}</p>}
              </Card>
            )}

            {step === 3 && <>
              <Card title={t("When")} icon={CalendarClock}>
                <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t("When")}>
                  {WHEN.map(({ mode, label, hint, Icon }) => { const on = draft.schedule.mode === mode; return (
                    <button key={mode} type="button" role="radio" aria-checked={on} onClick={() => set({ schedule: mode === "now" ? { mode } : mode === "at" ? { mode, at: draft.schedule.at } : { mode, hours: draft.schedule.hours ?? 6, at: draft.schedule.at } })}
                      className="cursor-pointer rounded-xl p-3 text-start" style={on ? { background: C.chip, boxShadow: `inset 0 0 0 1.5px ${C.green}` } : { background: "#fff", boxShadow: `inset 0 0 0 1px ${C.line}` }}>
                      <span className="flex items-center gap-2 text-[14px] font-medium" style={{ color: on ? C.teal : C.ink }}><Icon size={16} />{t(label)}{on && <Check size={15} className="ms-auto" />}</span>
                      <span className="mt-0.5 block text-[12.5px]" style={{ color: C.sub }}>{t(hint)}</span>
                    </button>
                  ); })}
                </div>
                {draft.schedule.mode !== "now" && (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <Field label={draft.schedule.mode === "at" ? t("Date and time ({zone})", { zone: fmt.tz }) : t("Start (empty = when you confirm)")}><DateField withTime label={t("Start")} min={todayDay()} value={draft.schedule.at} onChange={(v) => set({ schedule: { ...draft.schedule, at: v } })} placeholder={draft.schedule.mode === "at" ? t("Pick the date and time") : t("When you confirm")} /></Field>
                    {draft.schedule.mode === "spread" && <Field label={t("Spread over")} hint={t("The first goes at the start, the last at the end. People outside their hours wait for their morning.")}><Num label={t("Hours")} suffix={t("hours")} min={1} max={168} value={draft.schedule.hours} onChange={(v) => set({ schedule: { ...draft.schedule, hours: v ?? 6 } })} className="w-40" /></Field>}
                  </div>
                )}
                <p className="mt-3 flex items-start gap-2 text-[12.5px] leading-snug" style={{ color: C.sub }}><Clock size={14} className="mt-px shrink-0" style={{ color: C.teal }} /><span>{t("About one message every {seconds} seconds, and {cap} different people a day at most (WhatsApp's own limit for the number).", { seconds, cap: settings?.dailyCap ?? 250 })} <button type="button" onClick={onLimits} className="inline-flex cursor-pointer items-center gap-1 font-medium hover:underline" style={{ color: C.teal }}><SlidersHorizontal size={12} />{t("Change in Limits")}</button></span></p>
              </Card>
              <Card title={t("Hours and limits")} icon={SlidersHorizontal}><LimitsEditor value={draft.limits} onChange={(l) => set({ limits: l })} defaults={defaults} kind="campaign" /></Card>
            </>}

            {step === 4 && (
              !tpl || !preview ? <Card><Skeleton rows={8} /></Card> : <>
                {preview.health?.blocking && <Banner tone="bad" icon={AlertCircle} title={t("WhatsApp is refusing our templates right now")}>{t("Its last messages failed with “{error}”. This is on the WhatsApp Business account at Meta (billing or a restriction), not in {brand}. The campaign can't start until it is fixed; a rehearsal still works.", { error: t(preview.health.blocking), brand: brand.name })}</Banner>}
                {settings?.paused && <Banner tone="warn" icon={CirclePause} title={t("All sending is paused")} action={<Btn small icon={SlidersHorizontal} onClick={onLimits}>{t("Open Limits")}</Btn>}>{settings.pausedReason ? t(settings.pausedReason) : t("Resume it in Limits before confirming.")}</Banner>}
                {preview.problems.map((p, i) => <Banner key={i} tone="bad" icon={AlertCircle} title={t(p)} />)}
                {rehearsing && <Banner tone="info" icon={FlaskConical} title={t("The rehearsal is running")}>{campaign?.rehearsalStats ? t("{n} of {total} checked.", { n: campaign.rehearsalStats.sent + campaign.rehearsalStats.skipped, total: campaign.rehearsalStats.total }) : t("Starting…")} {t("Nothing is sent.")}</Banner>}
                {!rehearsing && campaign?.rehearsedAt && campaign.rehearsalStats && (
                  <Banner tone="good" icon={FlaskConical} title={t("Rehearsed {date}: {messages} would have been sent, {skipped} skipped", { date: when(campaign.rehearsedAt), messages: plural(campaign.rehearsalStats.sent, "message"), skipped: campaign.rehearsalStats.skipped })} action={<Btn small icon={ListChecks} onClick={() => setRehearsalOpen(true)}>{t("See each person")}</Btn>}>{t("Nothing was sent.")}</Banner>
                )}
                <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                  <div className="min-w-0 space-y-4">
                    <AudienceResult loading={loading} count={preview.count} matched={preview.matched} total={preview.total} excluded={{ ...preview.excluded, ...(preview.noValue ? { missing_variable: preview.noValue } : {}) }}>
                      <p className="mt-3 border-t pt-3 text-[12.5px] leading-snug" style={{ borderColor: C.line, color: C.sub }}>{t("Checked again right before each message: someone who stops, changes number or gets another message from us in the meantime is skipped.")}</p>
                    </AudienceResult>
                    <Card title={t("Where and in which language")} icon={Globe}>
                      <ul className="flex flex-wrap gap-1.5">{preview.byCountry.slice(0, 12).map((c) => <li key={c.code} className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px]" style={{ background: C.panel, color: C.ink }}><Flag code={c.code} size={15} />{countryName(c.code)}<span className="tabular-nums" style={{ color: C.sub }}>{c.n}</span></li>)}</ul>
                      <ul className="mt-3 space-y-1 border-t pt-3" style={{ borderColor: C.line }}>{preview.byLanguage.map((l) => <li key={l.template} className="flex items-center gap-2 text-[13px]" style={{ color: C.sub }}><Flag code={LANG_FLAG[l.lang.slice(0, 2)]} size={15} /><span dir="ltr" className="min-w-0 flex-1 truncate text-start font-mono text-[12.5px]">{l.template}</span><span className="tabular-nums font-medium" style={{ color: C.ink }}>{l.n}</span></li>)}</ul>
                    </Card>
                    <Card title={t("When and how fast")} icon={Clock}>
                      <ul className="space-y-1.5 text-[13.5px]" style={{ color: C.ink }}>
                        <li className="flex items-start gap-2"><CalendarClock size={15} className="mt-0.5 shrink-0" style={{ color: C.teal }} /><span className="first-letter:uppercase">{scheduleText(draft.schedule, t, fmt)}</span></li>
                        <li className="flex items-start gap-2"><Hourglass size={15} className="mt-0.5 shrink-0" style={{ color: C.teal }} />{limitsText(draft.limits, defaults, t)}</li>
                        <li className="flex items-start gap-2"><Users size={15} className="mt-0.5 shrink-0" style={{ color: C.teal }} />{preview.limits.repeatable ? t("Each person: {day} of our messages a day, {week} a week at most", { day: preview.limits.capDay, week: preview.limits.capWeek }) : t("Each person: {day} of our messages a day, {week} a week at most, this template once", { day: preview.limits.capDay, week: preview.limits.capWeek })}</li>
                        {preview.days > 1 && <li className="flex items-start gap-2"><Timer size={15} className="mt-0.5 shrink-0" style={{ color: C.teal }} />{t("With {cap} people a day it takes about {days} days.", { cap: preview.dailyCap, days: preview.days })}</li>}
                      </ul>
                    </Card>
                    <Card title={t("What Meta charges")} icon={CircleDollarSign}>
                      {preview.cost.priced > 0
                        ? <p className="text-[13.5px] leading-snug" style={{ color: C.ink }}>{t("About")} <strong dir="ltr">${preview.cost.usd.toFixed(2)}</strong> {t("for {messages}", { messages: plural(preview.cost.priced, "delivered message") })}{preview.cost.unpriced > 0 ? t("; no price entered for {n} more", { n: preview.cost.unpriced }) : ""}. <span style={{ color: C.sub }}>{t("From the prices typed in Limits. Meta charges per delivered {category} message, by the recipient's country.", { category })}</span></p>
                        : <p className="text-[13.5px] leading-snug" style={{ color: C.sub }}>{t("Not known here: Meta charges per delivered {category} message, by the recipient's country, and its price list isn't available to {brand}. Type the prices for your countries once and every review shows the estimate.", { category, brand: brand.name })}</p>}
                      <div className="mt-2"><Btn small icon={CircleDollarSign} onClick={onLimits}>{preview.cost.priced > 0 ? t("Change the prices") : t("Enter Meta's prices")}</Btn></div>
                    </Card>
                  </div>
                  <div className="min-w-0 space-y-3">
                    {preview.messages.map((m) => (
                      <div key={m.template} className="overflow-hidden rounded-xl" style={{ boxShadow: `0 0 0 1px ${C.line}` }}>
                        <Wall className="items-start"><Bubble language={m.language} header={m.header} body={m.body} footer={m.footer} buttons={m.buttons} /></Wall>
                        <p className="flex items-center gap-1.5 bg-white px-4 py-2.5 text-[12.5px]" style={{ color: C.sub }}><Flag code={LANG_FLAG[m.language.slice(0, 2)]} size={15} /><span className="min-w-0 truncate">{t("As")} <bdi style={{ color: C.ink }}>{m.person.name}</bdi> {t("will see it")} · <span dir="ltr" className="font-mono">{m.template}</span></span></p>
                      </div>
                    ))}
                    {preview.notes.map((n, i) => <p key={i} className="flex items-start gap-1.5 rounded-lg px-3 py-2 text-[12.5px] leading-snug" style={{ background: TONE.warn.bg, color: TONE.warn.ink }}><Info size={13} className="mt-px shrink-0" />{t(n)}</p>)}
                    <Card title={t("Before it goes")} icon={Zap}>
                      <ul className="space-y-2 text-[13px] leading-snug" style={{ color: C.sub }}>
                        <li className="flex items-start gap-2"><Smartphone size={15} className="mt-px shrink-0" style={{ color: C.teal }} /><span><strong style={{ color: C.ink }}>{t("Send test to me")}</strong> {t("sends this message to your own number only, the one on your {brand} account.", { brand: brand.name })}{campaign?.testSentAt ? ` ${t("Last test: {date}.", { date: when(campaign.testSentAt) })}` : ""}</span></li>
                        <li className="flex items-start gap-2"><FlaskConical size={15} className="mt-px shrink-0" style={{ color: C.teal }} /><span><strong style={{ color: C.ink }}>{t("Rehearse")}</strong> {t("runs the whole campaign without sending, and shows who would get it and who would be skipped.")}</span></li>
                        <li className="flex items-start gap-2"><Send size={15} className="mt-px shrink-0" style={{ color: C.teal }} /><span><strong style={{ color: C.ink }}>{draft.schedule.mode === "at" ? t("Schedule") : t("Send")}</strong> {draft.schedule.mode === "at" ? t("asks once more, then it starts by itself at its hour. You can pause or cancel while it runs.") : t("asks once more, then it starts. You can pause or cancel while it runs.")}</span></li>
                      </ul>
                    </Card>
                  </div>
                </div>
              </>
            )}
          </div>
          {step !== 4 && <aside className="min-w-0"><div className="lg:sticky lg:top-4">{step === 1 ? <div className="max-lg:hidden"><AudienceResult loading={loading} count={preview?.count ?? null} matched={preview?.matched} total={preview?.total} excluded={preview?.excluded} /></div> : side}</div></aside>}
        </div>
      </div>
      <footer className="flex shrink-0 items-center gap-2 bg-white px-4 py-2.5" style={{ boxShadow: `0 -1px 0 ${C.line}` }}>
        {step > 0 && <Btn icon={Back} onClick={() => void go(step - 1)} aria-label={t("Back")}><span className={step === 4 ? "max-sm:hidden" : ""}>{t("Back")}</span></Btn>}
        <span className="min-w-0 flex-1 truncate text-end text-[12.5px] max-sm:hidden" style={{ color: C.sub }}>{draft.id ? t("Saved as a draft") : ""}</span><span className="flex-1 sm:hidden" />
        {step < 4 && <Btn kind="primary" icon={Next} busy={busy === "save"} onClick={() => void go(step + 1)}>{step === 3 ? t("Review") : t("Next")}</Btn>}
        {/* The review's three actions stay on screen whatever the scroll; the one that sends is the last, where the eye ends. */}
        {step === 4 && preview && tpl && <>
          <Btn icon={Smartphone} busy={busy === "test"} disabled={rehearsing} onClick={() => void test()} title={t("Send this message to your own number only")} aria-label={t("Send test to me")}><span className="max-sm:hidden">{t("Send test to me")}</span></Btn>
          <Btn icon={FlaskConical} busy={busy === "rehearse"} disabled={rehearsing} onClick={() => void confirm(true)} title={t("Run the whole campaign without sending anything")} aria-label={t("Rehearse")}><span className="max-sm:hidden">{t("Rehearse")}</span></Btn>
          <Btn kind="primary" icon={Send} busy={busy === "confirm"} disabled={rehearsing} onClick={() => void confirm(false)}>{draft.schedule.mode === "at" ? t("Schedule for {people}", { people: plural(preview.count, "person", "people") }) : t("Send to {people}", { people: plural(preview.count, "person", "people") })}</Btn>
        </>}
      </footer>
      {rehearsalOpen && campaign?.rehearsalStats && (
        <Drawer title={t("{name}: rehearsal", { name: campaign.name })} icon={FlaskConical} onClose={() => setRehearsalOpen(false)} width={720}>
          <div className="space-y-3">
            <Banner tone="info" icon={FlaskConical} title={t("A rehearsal: nothing was sent")}>{t("Who it would have written to, and who it would have skipped, with the reason.")}</Banner>
            <StatTiles stats={campaign.rehearsalStats} rehearsal />
            <Results of={{ campaignId: campaign.id }} run={campaign.run} stats={campaign.rehearsalStats} toast={toast} />
          </div>
        </Drawer>
      )}
    </section>
  );
}
