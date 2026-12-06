"use client";
// WhatsApp › AI Agent. A split view: the agents on the left (the Default agent first: it answers every country no other agent
// has), the chosen agent's editor on the right: who it is and its countries, its instructions (the fixed rules are always added
// after them), its reply rules (AgentRules.tsx), which chats it answers, what it hands over. One country has one agent. An agent
// that is OFF leaves its countries to the team; they do not fall back to the Default agent (said on screen wherever it matters).
// The switch in the header is the master: off pauses every agent. "Test the AI" routes a message by its country like a real chat,
// with what is on screen (saved or not), and can run as a real contact: it shows the agent that answers, the rule that fires,
// what the AI was told about the contact. Nothing is sent.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { askConfirm } from "./kit/Confirm";
import { Select } from "./kit/Select";
import { COUNTRIES } from "../core/countries.ts";
import {
  Activity, AlertCircle, Bot, BotOff, ChevronDown, Clock, Compass, FileText, FlaskConical, Globe, Handshake, Hourglass, Languages, Lightbulb, ListChecks, ListFilter, Lock, MessageCircle, Plus, RotateCcw, Save,
  Search, SendHorizontal, Sparkles, Trash2, Undo2, UserRound, UserRoundCheck, UserRoundSearch, Users, X,
} from "lucide-react";
import type { Agent, AiFilters, Rule } from "../core/agentRules.ts";
import { WEEKDAYS } from "../core/rules.ts";
import type { AiSettings, AiTest } from "../server/whatsappAi";
import { openChat } from "./Alerts";
import { ReplyBubbles, RulesCard, type MoveOption } from "./AgentRules";
import { useWa } from "./config";
import { Banner, Btn, C, Card, Field, Flag, LANG_FLAG, MultiPick, Num, Pill, SectionHead, Skeleton, Switch, TONE, initials, inputCls, selectCls, timeOptions, useFmt, type ToastFn } from "./ui";

type AgentRow = Agent & { answers7d: number; chats7d: number };
type Data = { settings: AiSettings; agents: AgentRow[]; rules: Rule[]; ready: boolean;
  defaults: { instructions: string; fixed: string; knowledgeChars: number; /** The "next moves" a rule can belong to, when the host has any. */ moves?: MoveOption[] } };
type Stats = { replies24h: number; replies7d: number; chats7d: number; left: { why: string; label: string; n: number }[]; handovers7d: number; chatsOff: string[] };
type Form = { id: number | null; name: string; emoji: string; countries: string[]; instructions: string; filters: AiFilters; teamPauseMin: number; maxPerHour: number; enabled: boolean };
/** One row of the "aiSellers" answer: a real contact to test as. The commerce fields are optional extras of the host. */
type ContactHit = { accountId: string; name: string; email: string; shop?: string | null; country: string | null; orders30d?: number; stores?: number };
const LANGS = ["ar", "en", "fr", "es", "pt", "de", "it", "tr", "nl", "id", "hi", "ru", "zh", "ja", "ko", "pl", "vi"];
const TOPICS = ["A refund or a charge they dispute", "A blocked or suspended account", "Legal or privacy requests", "Partnership or press", "Deleting their account"];
// Why a test message got no answer. {contacts} is filled with the host's word for its contacts.
const LEFT_WHY: Record<string, string> = { not_merchant: "This number is not in your {contacts}.", hours: "It is outside the hours this agent answers.", language: "The language is not in its list.", skip: "The AI found nothing to answer (SKIP).",
  agent_off: "This country's agent is off, so the team answers. It does not fall back to the Default agent." };
const formOf = (a: AgentRow, builtIn: string): Form => ({ id: a.id, name: a.name, emoji: a.emoji ?? "", countries: a.countries, instructions: a.instructions ?? builtIn, filters: a.filters, teamPauseMin: a.teamPauseMin, maxPerHour: a.maxPerHour, enabled: a.enabled });
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

function Face({ a, size = 40 }: { a: { name: string; emoji: string | null; isDefault?: boolean; enabled?: boolean; countries?: string[] }; size?: number }) {
  return <span className="grid shrink-0 place-items-center rounded-full font-medium" style={{ width: size, height: size, fontSize: a.emoji ? size * 0.5 : size * 0.36, background: a.enabled === false ? C.panel : a.isDefault ? C.teal : C.chip, color: a.enabled === false ? C.sub : a.isDefault ? "#fff" : C.teal }} aria-hidden>
    {a.emoji || (a.isDefault ? <Globe size={size * 0.48} /> : a.countries?.[0] ? <Flag code={a.countries[0]} size={size * 0.55} /> : initials(a.name || "?"))}</span>;
}

export function AiAgentSection({ wide, toast, onChanged }: { wide: boolean; toast: ToastFn; onChanged: () => void }) {
  const { t, api, brand, timezone } = useWa();
  const { when, plural, countryName, languageName } = useFmt();
  const contact = brand.contactWord, contacts = brand.contactWordPlural;
  const [data, setData] = useState<Data | null>(null);
  const [sel, setSel] = useState<number | "new" | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [fixedOpen, setFixedOpen] = useState(false);
  const [drafted, setDrafted] = useState(false);
  const [topic, setTopic] = useState("");
  const [stats, setStats] = useState<Stats | null>(null);
  // Test the AI
  const [text, setText] = useState("");
  const [who, setWho] = useState<"merchant" | "stranger" | "real">("merchant");
  const [country, setCountry] = useState("EG");
  const [person, setPerson] = useState<ContactHit | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<ContactHit[] | null>(null);
  const [tests, setTests] = useState<{ text: string; out: AiTest | null; error?: string; told?: boolean }[]>([]);
  const [testing, setTesting] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  /** "Egypt, France and 2 more". */
  const list = (codes: string[], max = 3) => { const shown = codes.slice(0, max).map(countryName).join(", "); return codes.length > max ? t("{list} and {n} more", { list: shown, n: codes.length - max }) : shown; };

  const load = useCallback(async (pick?: number | "keep") => {
    try {
      const d = await api<Data>({ action: "ai" });
      setData(d); setErr(null);
      if (pick === "keep") return;
      const a = d.agents.find((x) => x.id === pick) ?? d.agents[0];
      if (a) { setSel(a.id); setForm(formOf(a, d.defaults.instructions)); setDrafted(false); }
    } catch (e) { setErr((e as Error).message); }
  }, [api]);
  useEffect(() => { void load(); }, [load]);
  const agent = data && typeof sel === "number" ? data.agents.find((a) => a.id === sel) ?? null : null;
  const saved = useMemo(() => (data && agent ? formOf(agent, data.defaults.instructions) : null), [data, agent]);
  const isNew = sel === "new", dirty = !!form && (isNew || (!!saved && JSON.stringify(form) !== JSON.stringify(saved)));
  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const setFilters = (patch: Partial<AiFilters>) => setForm((f) => { if (!f) return f; const next = { ...f.filters, ...patch }; for (const k of Object.keys(next) as (keyof AiFilters)[]) { const v = next[k]; if (v === undefined || (Array.isArray(v) && !v.length)) delete next[k]; } return { ...f, filters: next }; });
  useEffect(() => { requestAnimationFrame(() => box.current?.scrollTo({ top: box.current.scrollHeight, behavior: "smooth" })); }, [tests.length, testing]);
  // The chosen agent's own 7 days.
  useEffect(() => { setStats(null); if (typeof sel !== "number") return; let live = true; void api<{ activity: Stats }>({ action: "aiActivity", id: sel }).then((j) => { if (live) setStats(j.activity); }).catch(() => {}); return () => { live = false; }; }, [sel, data, api]);
  // "Test as a real contact": the search.
  useEffect(() => { if (who !== "real" || person) return; let live = true; const timer = setTimeout(() => { void api<{ sellers: ContactHit[] }>({ action: "aiSellers", q }).then((j) => { if (live) setHits(j.sellers); }).catch(() => { if (live) setHits([]); }); }, 250); return () => { live = false; clearTimeout(timer); }; }, [who, q, person, api]);

  async function leave(): Promise<boolean> {
    return !dirty || (await askConfirm({ title: isNew ? t("Leave the new agent?") : t("Leave {name} without saving?", { name: form?.name || t("this agent") }), body: t("What you changed here will be lost."), confirm: t("Leave"), cancel: t("Cancel"), tone: "neutral" }));
  }
  async function pick(id: number) {
    if (id === sel || !data || !(await leave())) return;
    const a = data.agents.find((x) => x.id === id);
    if (a) { setSel(id); setForm(formOf(a, data.defaults.instructions)); setDrafted(false); setTests([]); if (a.countries[0]) setCountry(a.countries[0]); }
  }
  async function startNew() {
    if (!data || isNew || !(await leave())) return;
    const def = data.agents.find((a) => a.isDefault);
    setSel("new"); setDrafted(false); setTests([]);
    setForm({ id: null, name: "", emoji: "", countries: [], instructions: def?.instructions ?? data.defaults.instructions, filters: def?.filters ?? {}, teamPauseMin: def?.teamPauseMin ?? 30, maxPerHour: def?.maxPerHour ?? 4, enabled: false });
  }
  async function power() {
    if (!data) return;
    const on = !data.settings.enabled;
    if (!(await askConfirm(on
      ? { title: t("Turn the AI answers on?"), tone: "neutral", confirm: t("Turn on"), cancel: t("Cancel"), body: t("From now on every agent that is switched on answers new WhatsApp messages from its countries, after a human-like pause. Messages that came while it was off stay with the team.") }
      : { title: t("Turn off AI answers?"), tone: "neutral", confirm: t("Turn off"), cancel: t("Cancel"), body: t("Every agent pauses: no chat gets an automatic answer until you turn it back on. The team answers everything from the Chats.") }))) return;
    setBusy("power");
    try { await api({ action: "aiEnable", on }); toast(on ? t("AI answers on (new messages from now)") : t("AI answers off: every agent is paused")); await load("keep"); onChanged(); } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function toggle(a: AgentRow) {
    const on = !a.enabled, where = a.isDefault ? t("every country that has no agent of its own") : list(a.countries, 4);
    if (!(await askConfirm(on
      ? { title: t("Turn {name} on?", { name: a.name }), tone: "neutral", confirm: t("Turn on"), cancel: t("Cancel"), body: t("From now on it answers new messages from {where}, with what is saved for it.", { where }) }
      : { title: t("Turn {name} off?", { name: a.name }), tone: "neutral", confirm: t("Turn off"), cancel: t("Cancel"), body: a.isDefault ? t("Chats from {where} then go to the team.", { where }) : t("Chats from {where} then go to the team. They do NOT fall back to the Default agent.", { where }) }))) return;
    setBusy(`t${a.id}`);
    try { await api({ action: "aiAgentToggle", id: a.id, on }); toast(on ? t("{name} is on", { name: a.name }) : t("{name} is off: the team answers its chats", { name: a.name })); await load("keep"); setForm((f) => (f && f.id === a.id ? { ...f, enabled: on } : f)); onChanged(); }
    catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function save() {
    if (!form) return;
    setBusy("save");
    try {
      const j = await api<{ agent: Agent }>({ action: "aiAgentSave", ...form, id: form.id ?? undefined });
      toast(isNew ? (j.agent.enabled ? t("{name} is saved and on", { name: j.agent.name }) : t("{name} is saved, still off: its countries go to the team until you switch it on", { name: j.agent.name })) : t("Saved. It uses this from its next answer."));
      await load(j.agent.id); onChanged();
    } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function remove() {
    if (!agent || agent.isDefault) return;
    if (!(await askConfirm({ title: t("Delete {name}?", { name: agent.name }), confirm: t("Delete agent"), cancel: t("Cancel"), body: t("Chats from {where} go back to the Default agent, and this agent's rules stop. The answers it already sent keep its name.", { where: list(agent.countries, 4) }) }))) return;
    setBusy("delete");
    try { await api({ action: "aiAgentDelete", id: agent.id }); toast(t("{name} deleted", { name: agent.name })); await load(); onChanged(); } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function draft() {
    if (!form || !data) return;
    if (!form.countries.length) return toast(t("Pick the agent's countries first."), "error");
    if (squash(form.instructions) && !(await askConfirm({ title: t("Write the instructions with AI?"), tone: "neutral", confirm: t("Write a draft"), cancel: t("Cancel"),
      body: t("The AI writes instructions for {where}: language and dialect, greetings, how people pay, delivery, holidays. It replaces the text on screen. Nothing is saved until you press Save.", { where: list(form.countries, 4) }) }))) return;
    setBusy("draft");
    try { const j = await api<{ text: string }>({ action: "aiDraft", countries: form.countries }); set({ instructions: j.text }); setDrafted(true); toast(t("Draft written. Read it and edit it before saving.")); }
    catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function test() {
    const msg = text.trim();
    if (!msg || testing || !form) return;
    if (who === "real" && !person) return toast(t("Pick a {contact} first.", { contact }), "error");
    setText(""); setTesting(true); setTests((all) => [...all, { text: msg, out: null }]);
    try {
      const out = await api<AiTest>({ action: "aiTest", text: msg, merchant: who !== "stranger", country, accountId: who === "real" ? person?.accountId : undefined,
        draft: { id: form.id, name: form.name, countries: form.countries, instructions: form.instructions, filters: form.filters, enabled: form.enabled } });
      setTests((all) => all.map((x, i) => (i === all.length - 1 ? { ...x, out } : x)));
    } catch (e) { setTests((all) => all.map((x, i) => (i === all.length - 1 ? { ...x, error: (e as Error).message } : x))); } finally { setTesting(false); }
  }
  function addTopic(v: string) { const s = v.trim().slice(0, 80); if (s.length >= 2 && form && !(form.filters.handover ?? []).includes(s)) setFilters({ handover: [...(form.filters.handover ?? []), s].slice(0, 20) }); setTopic(""); }

  if (err && !data) return <div className="p-6"><Banner tone="bad" icon={AlertCircle} title={t("The AI Agent's settings didn't load")} action={<Btn small icon={RotateCcw} onClick={() => void load()}>{t("Try again")}</Btn>}>{err}</Banner></div>;
  const s = data?.settings, hours = form?.filters.hours, mode = hours?.mode ?? "always";
  const isDefault = !!agent?.isDefault, others = (data?.agents ?? []).filter((a) => a.id !== form?.id && !a.isDefault);
  const taken = new Map(others.flatMap((a) => a.countries.map((c) => [c, a.name] as const)));
  const countries = COUNTRIES.map((c) => ({ value: c.code, label: countryName(c.code), icon: <Flag code={c.code} />, keywords: c.code })).sort((a, b) => a.label.localeCompare(b.label, t.locale));
  const pickable = countries.map((c) => (taken.has(c.value) ? { ...c, disabled: true, hint: t("Taken by {name}", { name: taken.get(c.value) ?? "" }) } : c));
  const builtIn = !!form && !!data && squash(form.instructions) === squash(data.defaults.instructions);
  const name = form?.name.trim() || (isNew ? t("New agent") : t("this agent"));
  const switchLabel = (a: { name: string; enabled: boolean }) => (a.enabled ? t("Turn {name} off", { name: a.name }) : t("Turn {name} on", { name: a.name }));
  const countriesOf = (n: number) => plural(n, "country", "countries");
  // What is shown under a real contact's name: the host's extras when it has them, else the email.
  const about = (h: ContactHit, withEmail: boolean) => [h.shop || null, withEmail ? h.email : null, !withEmail && (h.orders30d ?? 0) > 0 ? t("{orders} in 30 days", { orders: plural(h.orders30d ?? 0, "order") }) : null].filter(Boolean).join(" · ") || h.email;
  const offNote = !isDefault && <p className="flex items-start gap-2 text-[12.5px] leading-snug" style={{ color: C.sub }}><AlertCircle size={14} className="mt-px shrink-0" style={{ color: TONE.warn.ink }} />
    <span>{t("While this agent is off, chats from its countries go to the team. They do not fall back to the Default agent.")}</span></p>;

  const agentList = (data?.agents ?? []).map((a) => { const on = sel === a.id; return (
    <li key={a.id} className="flex items-center gap-1 pe-3" style={{ background: on ? C.panel : undefined, boxShadow: `inset 0 -1px 0 ${C.line}` }}>
      <button type="button" onClick={() => void pick(a.id)} aria-current={on} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-3 ps-3 text-start">
        <Face a={a} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px]" style={{ color: C.ink, fontWeight: on ? 600 : 500 }}>{a.name}</span>
          <span className="mt-0.5 flex items-center gap-1 text-[12.5px]" style={{ color: C.sub }}>{a.isDefault ? <><Globe size={12} className="shrink-0" /><span className="truncate">{t("Every other country")}</span></>
            : <>{a.countries.slice(0, 3).map((c) => <Flag key={c} code={c} size={14} />)}<span className="truncate">{a.countries.length === 1 ? countryName(a.countries[0]!) : countriesOf(a.countries.length)}</span></>}</span>
          <span className="block truncate text-[12px]" style={{ color: a.enabled ? C.sub : TONE.warn.ink }}>{a.enabled ? t("{answers} in 7 days", { answers: plural(a.answers7d, "answer") }) : t("Off: the team answers")}</span>
        </span>
      </button>
      <Switch on={a.enabled} busy={busy === `t${a.id}`} onChange={() => void toggle(a)} label={switchLabel(a)} />
    </li>
  ); });

  const editor = !form || !data ? <Card><Skeleton rows={10} /></Card> : <>
    {!data.ready && <Banner tone="warn" icon={AlertCircle} title={t("The AI can't answer on this server")}>{t("The WhatsApp connection or the AI key is missing. The agents can still be prepared.")}</Banner>}
    {s && !s.enabled && <Banner tone="warn" icon={BotOff} title={t("AI answers are off for every agent")}>{t("The switch at the top pauses all agents. What you prepare here applies when it is back on.")}</Banner>}

    <Card title={isNew ? t("New agent") : isDefault ? t("Default agent") : t("Agent")} icon={Bot} id="ai-agent"
      right={agent && !isDefault ? <Btn small kind="ghost" icon={Trash2} busy={busy === "delete"} onClick={() => void remove()}>{t("Delete")}</Btn> : undefined}>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_120px]">
          <Field label={t("Name")} hint={t("For you: it shows on its answers in Chats (“AI · Europe agent”).")}>
            <input dir="auto" value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={60} placeholder={t("Europe agent")} aria-label={t("Agent name")} className={inputCls} style={{ color: C.ink }} />
          </Field>
          <Field label={t("Emoji")} hint={t("Optional.")}>
            <input value={form.emoji} onChange={(e) => set({ emoji: [...e.target.value.trim()].slice(0, 4).join("") })} aria-label={t("Emoji")} className={`${inputCls} text-center`} style={{ color: C.ink }} />
          </Field>
        </div>
        {isDefault ? (
          <p className="flex items-start gap-2 rounded-lg px-3 py-2.5 text-[13px] leading-snug" style={{ background: C.panel, color: C.icon }}><Globe size={15} className="mt-px shrink-0" style={{ color: C.teal }} />
            <span>{t("It answers every country that no other agent has")}{taken.size ? <>{t(": today, everywhere except")} {[...taken.keys()].slice(0, 8).map((c) => <span key={c} className="mx-0.5 inline-flex translate-y-[2px]" title={`${countryName(c)}: ${taken.get(c)}`}><Flag code={c} size={15} /></span>)}{taken.size > 8 ? ` +${taken.size - 8}` : ""}</> : t(". No other agent exists yet, so that is every country")}{t(". It can't be deleted, only switched off.")}</span></p>
        ) : (
          <Field label={t("Countries it serves")} hint={t("From the number's country code. For numbers that share a code (+1, +7, +44…) the country saved on the {contact}'s record decides. A country has one agent: the ones another agent has are greyed out.", { contact })}>
            <MultiPick label={t("Countries")} placeholder={t("Add a country")} value={form.countries} onChange={(v) => set({ countries: v })} options={pickable} />
          </Field>
        )}
        <div className="flex items-start gap-3 rounded-lg px-3 py-2.5" style={{ background: C.panel }}>
          {isNew ? <Switch on={form.enabled} onChange={(v) => set({ enabled: v })} label={t("Switch it on when saved")} />
            : agent && <Switch on={agent.enabled} busy={busy === `t${agent.id}`} onChange={() => void toggle(agent)} label={switchLabel(agent)} />}
          <span className="min-w-0 flex-1 text-[13.5px] leading-snug" style={{ color: C.ink }}>
            {isNew ? (form.enabled ? t("On as soon as you save") : t("Saved off: you switch it on when it is ready")) : agent?.enabled ? t("On: it answers its chats") : t("Off: the team answers its chats")}
            <span className="mt-0.5 block text-[12.5px]" style={{ color: C.sub }}>{isDefault ? t("Off = chats from every country without its own agent go to the team.") : form.countries.length ? t("Off = chats from {where} go to the team, not to the Default agent.", { where: list(form.countries) }) : t("Off = its chats go to the team, not to the Default agent.")}</span>
          </span>
        </div>
      </div>
    </Card>

    <Card title={t("Instructions")} icon={FileText} id="ai-instructions" right={<div className="flex flex-wrap items-center justify-end gap-1.5">
      {!isDefault && <Btn small icon={Sparkles} busy={busy === "draft"} disabled={!form.countries.length} title={form.countries.length ? t("A draft for its countries: dialect, greetings, payments, delivery, holidays") : t("Pick the countries first")} onClick={() => void draft()}>{t("Write with AI")}</Btn>}
      {!builtIn ? <Btn small icon={RotateCcw} onClick={() => { set({ instructions: data.defaults.instructions }); setDrafted(false); }} title={t("Put the default text back")}>{t("Default text")}</Btn> : <Pill tone="neutral" icon={FileText}>{t("Default text")}</Pill>}
    </div>}>
      {isNew && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[13px]" style={{ color: C.sub }}>{t("Start from")}
          {([["Default agent's text", data.agents.find((a) => a.isDefault)?.instructions ?? data.defaults.instructions, FileText], ["A blank page", "", Plus]] as const).map(([label, value, Icon]) => (
            <button key={label} type="button" onClick={() => { set({ instructions: value }); setDrafted(false); }} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px]"
              style={squash(form.instructions) === squash(value) ? { background: C.chip, color: C.teal, boxShadow: `inset 0 0 0 1.5px ${C.green}` } : { background: "#fff", color: C.icon, boxShadow: `inset 0 0 0 1px ${C.line}` }}><Icon size={14} />{t(label)}</button>
          ))}
          <span>{t("or let the AI write it for the countries you picked.")}</span>
        </div>
      )}
      {drafted && <div className="mb-3"><Banner tone="info" icon={Sparkles} title={t("A draft written by the AI")}>{t("Read it and correct it before saving: the AI knows these countries in general, but you know your {contacts}. The fixed rules are still added after it.", { contacts })}</Banner></div>}
      <Field label={t("Who it is, what it knows, how it talks")} right={<span style={form.instructions.length > 12000 ? { color: TONE.bad.ink, fontWeight: 600 } : undefined}>{form.instructions.length.toLocaleString("en-US")}/12,000</span>}
        hint={t("Written in plain English, as you would brief a new teammate. Left empty, it uses the default text. Each chat also gives it what is known about that {contact}, so nothing about one {contact} belongs here.", { contact })}>
        <textarea dir="auto" value={form.instructions} onChange={(e) => set({ instructions: e.target.value })} rows={14} aria-label={t("Instructions")} spellCheck
          className="w-full resize-y rounded-lg bg-white px-3 py-2.5 text-[13.5px] leading-[20px] outline-none shadow-[inset_0_0_0_1px_#DDE2E5] focus:shadow-[inset_0_0_0_1.5px_#00A884]" style={{ color: C.ink, minHeight: 220 }} />
      </Field>
      <button type="button" onClick={() => setFixedOpen((o) => !o)} aria-expanded={fixedOpen} className="mt-3 flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-start text-[13.5px]" style={{ background: C.panel, color: C.ink }}>
        <Lock size={15} style={{ color: C.teal }} className="shrink-0" /><span className="min-w-0 flex-1">{t("Always added after your text")} <span style={{ color: C.sub }}>{t("(can't be removed)")}</span></span><ChevronDown size={16} className={`shrink-0 transition ${fixedOpen ? "rotate-180" : ""}`} style={{ color: C.sub }} />
      </button>
      {fixedOpen && (
        <div className="mt-2 rounded-lg px-3 py-2.5" style={{ background: C.panel }}>
          <pre dir="auto" className="whitespace-pre-wrap font-sans text-[12.5px] leading-[19px]" style={{ color: C.sub }}>{data.defaults.fixed}</pre>
          <p className="mt-2 border-t pt-2 text-[12.5px] leading-snug" style={{ borderColor: C.line, color: C.sub }}>{data.defaults.knowledgeChars > 0
            ? <>{t("Then this agent's rules, and")} {t("the business's knowledge sheet ({n} characters)", { n: data.defaults.knowledgeChars.toLocaleString("en-US") })}{t(": what {brand} does today and where each thing is. The AI never invents a feature that isn't on it.", { brand: brand.name })}</>
            : t("Then this agent's rules.")}</p>
        </div>
      )}
    </Card>

    <RulesCard agent={{ id: form.id, name }} rules={data.rules} moves={data.defaults.moves} toast={toast} reload={() => load("keep")} />

    <Card title={t("Which chats it answers")} icon={ListFilter} id="ai-filters">
      <div className="space-y-4">
        <Field label={t("Who")} hint={t("A chat it doesn't answer is left to the team, and the team is alerted like for any unanswered message.")}>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("Who")}>
            {([["everyone", t("Everyone who writes"), t("Also numbers that are not in your {contacts} yet", { contacts }), Users], ["merchants", t("Known {contacts} only", { contacts }), t("Numbers saved on a {contact} record", { contact }), UserRoundCheck]] as const).map(([id, label, hint, Icon]) => { const on = (form.filters.who ?? "everyone") === id; return (
              <button key={id} type="button" role="radio" aria-checked={on} onClick={() => setFilters({ who: id === "merchants" ? "merchants" : undefined })} className="cursor-pointer rounded-xl p-3 text-start"
                style={on ? { background: C.chip, boxShadow: `inset 0 0 0 1.5px ${C.green}` } : { background: "#fff", boxShadow: `inset 0 0 0 1px ${C.line}` }}>
                <span className="flex items-center gap-2 text-[14px] font-medium" style={{ color: on ? C.teal : C.ink }}><Icon size={16} />{label}</span><span className="mt-0.5 block text-[12.5px]" style={{ color: C.sub }}>{hint}</span>
              </button>
            ); })}
          </div>
        </Field>
        <Field label={t("Languages")} hint={t("The language they write in. None picked = every language. Another language is left to the team.")}>
          <MultiPick label={t("Languages")} placeholder={t("Every language")} value={form.filters.languages ?? []} onChange={(v) => setFilters({ languages: v })} options={LANGS.map((l) => ({ value: l, label: languageName(l), icon: <Flag code={LANG_FLAG[l]} /> }))} />
        </Field>
        <Field label={t("Hours")} hint={mode === "always" ? t("Day and night.") : t("{zone} time, the team's clock.", { zone: hours?.tz || timezone })}>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={mode} aria-label={t("When it answers")} searchable={false} className={`${selectCls} w-64`}
              onChange={(m) => setFilters({ hours: m === "always" ? undefined : { mode: m as "office" | "outside", from: hours?.from ?? 540, to: hours?.to ?? 1080, days: hours?.days ?? [1, 2, 3, 4, 5], tz: hours?.tz || timezone } })}
              options={[{ value: "always", label: t("At any time"), icon: <Clock size={14} /> }, { value: "office", label: t("Only inside these hours"), icon: <Clock size={14} /> }, { value: "outside", label: t("Only outside these hours"), icon: <Hourglass size={14} /> }]} />
            {hours && <>
              <Select value={String(hours.from)} onChange={(v) => setFilters({ hours: { ...hours, from: Number(v), to: Math.max(hours.to, Number(v) + 30) } })} options={timeOptions(0, 1410)} aria-label={t("From")} searchable={false} className={`${selectCls} w-28`} />
              <span className="text-[13px]" style={{ color: C.sub }}>{t("to")}</span>
              <Select value={String(hours.to)} onChange={(v) => setFilters({ hours: { ...hours, to: Number(v), from: Math.min(hours.from, Number(v) - 30) } })} options={timeOptions(30, 1440)} aria-label={t("To")} searchable={false} className={`${selectCls} w-28`} />
            </>}
          </div>
          {hours && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {WEEKDAYS.map((w, i) => { const d = i + 1, on = hours.days.includes(d); return (
                <button key={w} type="button" aria-pressed={on} onClick={() => { const next = on ? hours.days.filter((x) => x !== d) : [...hours.days, d].sort(); if (next.length) setFilters({ hours: { ...hours, days: next } }); }}
                  className="h-8 min-w-12 cursor-pointer rounded-full px-2 text-[13px] font-medium" style={on ? { background: C.chip, color: C.teal } : { background: "#fff", color: C.sub, boxShadow: `inset 0 0 0 1px ${C.line}` }}>{t(w)}</button>
              ); })}
            </div>
          )}
          {hours && <p className="mt-2 text-[12.5px] leading-snug" style={{ color: C.sub }}>{hours.mode === "office" ? t("Outside these hours and days the AI stays silent: the team finds the messages when it is back.") : t("Inside these hours the team answers; the AI covers the rest of the day and the other days.")}</p>}
        </Field>
      </div>
    </Card>

    <Card title={t("Handed to a teammate")} icon={Handshake} id="ai-handover">
      <p className="mb-2 text-[13.5px] leading-snug" style={{ color: C.sub }}>{t("When a message is about one of these, the AI doesn't try to solve it: it says a teammate will reply, emails the team, and stays out of that chat until one of you answered.")}</p>
      {(form.filters.handover ?? []).length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {(form.filters.handover ?? []).map((h) => (
            <span key={h} dir="auto" className="inline-flex min-h-7 items-center gap-1.5 rounded-full py-0.5 ps-2.5 pe-1 text-[13px]" style={{ background: C.chip, color: C.teal }}>{h}
              <button type="button" onClick={() => setFilters({ handover: (form.filters.handover ?? []).filter((x) => x !== h) })} aria-label={t("Remove {name}", { name: h })} className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-full hover:bg-black/10"><X size={12} /></button></span>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <input dir="auto" value={topic} onChange={(e) => setTopic(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTopic(topic); } }} maxLength={80} placeholder={t("A topic, in a few words")} aria-label={t("A topic to hand over")} className={`${inputCls} flex-1`} style={{ color: C.ink }} />
        <Btn icon={Plus} onClick={() => addTopic(topic)} disabled={topic.trim().length < 2}>{t("Add")}</Btn>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {TOPICS.map((x) => t(x)).filter((x) => !(form.filters.handover ?? []).includes(x)).map((x) => (
          <button key={x} type="button" onClick={() => addTopic(x)} className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12.5px]" style={{ background: C.panel, color: C.sub }}><Lightbulb size={12} />{x}</button>
        ))}
      </div>
    </Card>

    <Card title={t("Stepping back")} icon={Hourglass} id="ai-limits">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("After a teammate replies, it stays quiet for")} hint={t("So the two of you don't answer the same chat. 0 = it never steps back.")}>
          <Num label={t("Minutes")} suffix={t("minutes")} min={0} max={1440} value={form.teamPauseMin} onChange={(v) => set({ teamPauseMin: v ?? 0 })} className="w-44" />
        </Field>
        <Field label={t("Answers to one chat, per hour")} hint={t("Stops two bots from answering each other for ever.")}>
          <Num label={t("Answers per hour")} suffix={t("an hour")} min={1} max={30} value={form.maxPerHour} onChange={(v) => set({ maxPerHour: v ?? 1 })} className="w-44" />
        </Field>
      </div>
      <p className="mt-3 flex items-start gap-2 text-[12.5px] leading-snug" style={{ color: C.sub }}><Lock size={14} className="mt-px shrink-0" style={{ color: C.teal }} />{t("Never changed by any setting: a number that asked to stop gets no answer, and each chat can be taken over from its side panel (“Answer this chat yourself”).")}</p>
      {offNote && <div className="mt-2">{offNote}</div>}
    </Card>
  </>;

  const side = (
    <div className="space-y-4">
      <Card title={t("Test the AI")} icon={FlaskConical} right={tests.length > 0 ? <Btn small icon={Undo2} onClick={() => setTests([])}>{t("Clear")}</Btn> : undefined}>
        <div className="flex flex-wrap gap-2">
          <Select value={who} onChange={(v) => { setWho(v as typeof who); setTests([]); }} aria-label={t("Who writes")} searchable={false} className={`${selectCls} min-w-[150px] flex-1`} menuWidth={260}
            options={[{ value: "merchant", label: t("A known {contact}", { contact }), hint: t("A made-up {contact} record", { contact }), icon: <UserRoundCheck size={14} /> }, { value: "stranger", label: t("Unknown number"), hint: t("Not in your {contacts}", { contacts }), icon: <UserRound size={14} /> },
              { value: "real", label: t("A real {contact}", { contact }), hint: t("What is really known about them"), icon: <UserRoundSearch size={14} /> }]} />
          {who !== "real" && <Select value={country} onChange={setCountry} aria-label={t("Their country")} className={`${selectCls} min-w-[150px] flex-1`} options={countries} />}
        </div>
        {who === "real" && (person ? (
          <div className="mt-2 flex items-center gap-2 rounded-lg px-3 py-2" style={{ background: C.chip }}>
            <Flag code={person.country} size={16} /><span className="min-w-0 flex-1"><span dir="auto" className="block truncate text-[13.5px] font-medium" style={{ color: C.teal }}>{person.name}</span><span className="block truncate text-[12px]" style={{ color: C.sub }}>{about(person, false)}</span></span>
            <button type="button" onClick={() => { setPerson(null); setTests([]); }} aria-label={t("Pick another {contact}", { contact })} title={t("Pick another {contact}", { contact })} className="grid size-7 cursor-pointer place-items-center rounded-full hover:bg-black/10" style={{ color: C.teal }}><X size={15} /></button>
          </div>
        ) : (
          <div className="mt-2">
            <div className="relative"><Search size={15} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2" style={{ color: C.sub }} />
              <input dir="auto" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Name, email or number")} aria-label={t("Find a {contact}", { contact })} className={`${inputCls} ps-9`} style={{ color: C.ink }} /></div>
            <ul className="mt-1.5 max-h-[232px] overflow-y-auto rounded-lg bg-white" style={{ boxShadow: `inset 0 0 0 1px ${C.line}` }}>
              {hits === null ? <li className="p-3"><Skeleton rows={3} /></li> : hits.length === 0 ? <li className="px-3 py-3 text-[13px]" style={{ color: C.sub }}>{t("No {contact} matches.", { contact })}</li> : hits.map((h) => (
                <li key={h.accountId} style={{ boxShadow: `inset 0 -1px 0 ${C.line}` }}><button type="button" onClick={() => setPerson(h)} className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-start hover:bg-[#F5F6F6]">
                  <Flag code={h.country} size={16} /><span className="min-w-0 flex-1"><span dir="auto" className="block truncate text-[13.5px]" style={{ color: C.ink }}>{h.name}</span><span className="block truncate text-[12px]" style={{ color: C.sub }}>{about(h, true)}</span></span>
                </button></li>
              ))}
            </ul>
          </div>
        ))}
        <div ref={box} className="mt-3 max-h-[420px] min-h-[150px] overflow-y-auto rounded-lg px-3 py-3" style={{ backgroundColor: C.wall, backgroundImage: "radial-gradient(rgba(11,20,26,0.045) 1px, transparent 1px)", backgroundSize: "18px 18px" }}>
          {tests.length === 0 && <p className="mx-auto mt-6 max-w-[250px] rounded-lg px-3 py-1.5 text-center text-[12.5px] leading-snug" style={{ background: "#FFEECD", color: C.icon }}>{t("Write what a {contact} could write. You see which agent answers, the rule that fires and the answer. Nothing is sent to anyone.", { contact })}</p>}
          {tests.map((one, i) => { const o = one.out; return (
            <div key={i} className="mb-3 space-y-1.5">
              <div className="flex"><p dir="auto" className="max-w-[85%] whitespace-pre-wrap rounded-[7.5px] bg-white px-[9px] py-[6px] text-[14px] leading-[19px] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] [overflow-wrap:anywhere]" style={{ color: C.ink }}>{one.text}</p></div>
              {one.error ? <p className="mx-auto w-fit max-w-[90%] rounded-lg px-3 py-1.5 text-center text-[12.5px]" style={{ background: "#fff", color: C.red }}>{one.error}</p>
                : !o ? <div className="flex justify-end"><span className="h-9 w-40 animate-pulse rounded-[7.5px]" style={{ background: C.out }} /></div>
                : <>
                  {o.agent && <p className="mx-auto flex w-fit max-w-[95%] flex-wrap items-center justify-center gap-1.5 rounded-lg bg-white px-2.5 py-1 text-center text-[12px] leading-snug" style={{ color: C.icon }}>
                    {o.country ? <><Flag code={o.country} size={14} />{countryName(o.country)}</> : t("Unknown country")} <span aria-hidden>{t.rtl ? "←" : "→"}</span> {o.agent.on || o.left !== "agent_off" ? <Bot size={12} style={{ color: C.teal }} /> : <BotOff size={12} />}<b className="font-semibold">{o.agent.name}</b>
                    {!o.agent.on && o.left !== "agent_off" && <span style={{ color: TONE.warn.ink }}>{t("(still off: a real chat goes to the team)")}</span>}</p>}
                  {o.reply && <div className="flex justify-end"><p dir="auto" className="max-w-[85%] whitespace-pre-wrap rounded-[7.5px] px-[9px] py-[6px] text-[14px] leading-[19px] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] [overflow-wrap:anywhere]" style={{ background: C.out, color: C.ink }}>{o.reply}</p></div>}
                  {o.parts.length > 0 && <ReplyBubbles parts={o.parts} side="out" />}
                  {!o.reply && !o.parts.length && <p className="mx-auto w-fit max-w-[92%] rounded-lg bg-white px-3 py-1.5 text-center text-[12.5px] leading-snug" style={{ color: C.icon }}><BotOff size={12} className="me-1 inline -translate-y-px" />{t("No answer, left to the team.")} {LEFT_WHY[o.left ?? ""] ? t(LEFT_WHY[o.left ?? ""]!, { contacts }) : ""}</p>}
                  {(o.rule || o.handover || o.ticket || o.lang || o.move) && <div className="flex flex-wrap justify-end gap-1.5">
                    {o.rule && <Pill tone="good" icon={ListChecks} title={o.rule.off ? t("This rule is still switched off: it only fires in this test") : t("This rule fired")}>{o.rule.off ? t("Rule: {name} (still off)", { name: o.rule.name }) : t("Rule: {name}", { name: o.rule.name })}</Pill>}
                    {o.lang && <Pill tone="neutral" icon={Languages}>{languageName(o.lang)}</Pill>}
                    {o.handover && <Pill tone="warn" icon={Handshake} title={t("It would email the team and stay out of the chat until a teammate answers")}>{t("Hands over: {topic}", { topic: o.handover })}</Pill>}
                    {o.ticket && <Pill tone="info" icon={Lightbulb} title={o.ticket}>{t("Would open a request")}</Pill>}
                    {o.move && <Pill tone="info" icon={Compass} title={t(o.move.why)}>{t("Next move: {title}", { title: t(o.move.title) })}</Pill>}
                  </div>}
                  {o.context && <div className="flex justify-end"><button type="button" onClick={() => setTests((all) => all.map((x, j) => (j === i ? { ...x, told: !x.told } : x)))} aria-expanded={!!one.told} className="inline-flex cursor-pointer items-center gap-1 text-[12px] hover:underline" style={{ color: C.link }}><UserRoundSearch size={12} />{one.told ? t("Hide what the AI was told about this {contact}", { contact }) : t("See what the AI was told about this {contact}", { contact })}</button></div>}
                  {o.context && one.told && <pre dir="auto" className="whitespace-pre-wrap rounded-lg bg-white px-3 py-2 font-sans text-[12px] leading-[17px] [overflow-wrap:anywhere]" style={{ color: C.icon }}>{o.context}</pre>}
                </>}
            </div>
          ); })}
        </div>
        <div className="mt-2 flex items-end gap-2">
          <textarea dir="auto" value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={1024} aria-label={t("A message to test")} placeholder={t("How do I track my order?")}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void test(); } }}
            className="min-h-[42px] min-w-0 flex-1 resize-none rounded-lg bg-white px-3 py-[10px] text-[14.5px] leading-[20px] outline-none shadow-[inset_0_0_0_1px_#DDE2E5] placeholder:text-[#8696A0] focus:shadow-[inset_0_0_0_1.5px_#00A884]" style={{ color: C.ink }} />
          <button type="button" onClick={() => void test()} disabled={testing || !text.trim() || !form} aria-label={t("Test this message")} title={t("Test this message")} className="grid size-[42px] shrink-0 cursor-pointer place-items-center rounded-full text-white disabled:cursor-not-allowed disabled:opacity-60" style={{ background: C.green }}><SendHorizontal size={20} className="rtl:-scale-x-100" /></button>
        </div>
        <p className="mt-2 text-[12.5px] leading-snug" style={{ color: C.sub }}>{t("Routed by country like a real chat.")} {dirty ? t("Uses {name} as it is on screen, before you save.", { name }) : t("Uses the saved agents.")} {t("Rules that are still off are tried too.")}</p>
      </Card>

      {typeof sel === "number" && <Card title={t("Last 7 days · {name}", { name: agent?.name ?? "" })} icon={Activity}>
        {!stats ? <Skeleton rows={4} /> : <>
          <div className="grid grid-cols-3 gap-2">
            {([[t("Answers"), stats.replies7d, t("{n} today", { n: stats.replies24h })], [t("Chats"), stats.chats7d, t("answered")], [t("Handed over"), stats.handovers7d, t("to the team")]] as const).map(([label, n, sub]) => (
              <div key={label} className="rounded-lg px-3 py-2.5" style={{ background: C.panel }}><p className="truncate text-[12px]" style={{ color: C.sub }}>{label}</p><p className="text-[20px] font-semibold leading-tight tabular-nums" style={{ color: C.ink }}>{n}</p><p className="truncate text-[11.5px]" style={{ color: C.sub }}>{sub}</p></div>
            ))}
          </div>
          {stats.left.length > 0 && <div className="mt-3 border-t pt-3" style={{ borderColor: C.line }}>
            <p className="mb-1.5 text-[12.5px]" style={{ color: C.sub }}>{t("Chats whose last message it left to the team")}</p>
            <ul className="space-y-1">{stats.left.map((l) => <li key={l.why} className="flex items-center gap-2 text-[13px]" style={{ color: C.sub }}><BotOff size={13} className="shrink-0" /><span className="min-w-0 flex-1 truncate">{t(l.label)}</span><span className="tabular-nums font-medium" style={{ color: C.ink }}>{l.n}</span></li>)}</ul>
          </div>}
          {stats.chatsOff.length > 0 && <div className="mt-3 border-t pt-3" style={{ borderColor: C.line }}>
            <p className="mb-1.5 text-[12.5px]" style={{ color: C.sub }}>{t("{chats} you answer yourself (AI off for them, any agent)", { chats: plural(stats.chatsOff.length, "chat") })}</p>
            <div className="flex flex-wrap gap-1.5">{stats.chatsOff.slice(0, 12).map((p) => <button key={p} type="button" onClick={() => openChat(p)} className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12.5px]" style={{ background: C.panel, color: C.teal }}><MessageCircle size={12} /><bdi dir="ltr">+{p}</bdi></button>)}</div>
          </div>}
        </>}
      </Card>}
    </div>
  );

  const on = (data?.agents ?? []).filter((a) => a.enabled).length, all = data?.agents.length ?? 0;
  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col" aria-label={t("AI Agent")}>
      <SectionHead icon={s?.enabled ? Bot : BotOff} title={t("AI Agent")} sub={!s ? t("Loading…") : s.enabled ? t("On since {when} · {agents} · answers after a human-like pause", { when: when(s.since), agents: all === 1 ? t("1 agent") : t("{on} of {all} agents on", { on, all }) }) : t("Off: every agent is paused, the team answers every chat")}>
        {dirty && <>
          <span className="text-[13px] max-sm:hidden" style={{ color: C.sub }}>{isNew ? t("New agent, not saved") : t("Unsaved changes")}</span>
          <Btn small icon={Undo2} onClick={() => { if (isNew) void load(); else if (saved) { setForm(saved); setDrafted(false); } }}>{t("Discard")}</Btn>
          <Btn small kind="primary" icon={Save} busy={busy === "save"} onClick={() => void save()}>{t("Save")}</Btn>
        </>}
        {s && <label className="flex items-center gap-2 text-[13.5px] font-medium" style={{ color: s.enabled ? C.teal : C.sub }}>{s.enabled ? t("AI answers") : t("AI is off")}<Switch on={s.enabled} busy={busy === "power"} onChange={() => void power()} label={s.enabled ? t("Turn the AI answers off for every agent") : t("Turn the AI answers on")} /></label>}
      </SectionHead>
      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-[280px] shrink-0 flex-col bg-white lg:flex" style={{ borderInlineEnd: `1px solid ${C.line}` }} aria-label={t("Agents")}>
          <div className="flex h-[52px] shrink-0 items-center gap-2 px-3" style={{ boxShadow: `inset 0 -1px 0 ${C.line}` }}>
            <span className="flex-1 text-[15px] font-medium" style={{ color: C.ink }}>{t("Agents")}</span>
            <Btn small kind="primary" icon={Plus} disabled={!data || isNew} title={isNew ? t("Save or discard the new agent first") : t("An agent for one or several countries")} onClick={() => void startNew()}>{t("New agent")}</Btn>
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {!data ? <li className="p-3"><Skeleton rows={4} /></li> : agentList}
            {isNew && <li className="flex items-center gap-3 px-3 py-3" style={{ background: C.panel, boxShadow: `inset 0 -1px 0 ${C.line}` }}><Face a={{ name: form?.name || "+", emoji: form?.emoji || null, countries: form?.countries }} /><span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-semibold" style={{ color: C.ink }}>{form?.name.trim() || t("New agent")}</span><span className="block text-[12.5px]" style={{ color: C.sub }}>{t("Not saved yet")}</span></span></li>}
          </ul>
          <p className="shrink-0 px-3 py-3 text-[12px] leading-snug" style={{ color: C.sub, boxShadow: `inset 0 1px 0 ${C.line}` }}>{t("A chat goes to the agent of its country, else to the Default agent. If its agent is off, the team answers.")}</p>
        </aside>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto" style={{ background: C.panel }}>
          <div className="flex items-center gap-2 bg-white px-4 py-2.5 lg:hidden" style={{ boxShadow: `inset 0 -1px 0 ${C.line}` }}>
            <Select value={isNew ? "new" : sel === null ? null : String(sel)} onChange={(v) => { if (v !== "new") void pick(Number(v)); }} aria-label={t("Agent")} searchable={false} placeholder={t("Agent")} className={`${selectCls} min-w-0 flex-1`}
              options={[...(data?.agents ?? []).map((a) => ({ value: String(a.id), label: a.name, hint: a.isDefault ? t("Every other country") : a.enabled ? countriesOf(a.countries.length) : t("{countries} · off", { countries: countriesOf(a.countries.length) }), icon: a.isDefault ? <Globe size={15} /> : <Flag code={a.countries[0]} /> })),
                ...(isNew ? [{ value: "new", label: form?.name.trim() || t("New agent"), hint: t("Not saved yet"), icon: <Plus size={15} /> }] : [])]} />
            <Btn small kind="primary" icon={Plus} disabled={!data || isNew} onClick={() => void startNew()}>{t("New")}</Btn>
          </div>
          <div className="mx-auto grid max-w-[1180px] gap-4 p-4 min-[1360px]:grid-cols-[minmax(0,1fr)_380px]">
            <div className="min-w-0 space-y-4">{editor}</div>
            <aside className="min-w-0"><div className={wide ? "min-[1360px]:sticky min-[1360px]:top-4" : ""}>{side}</div></aside>
          </div>
        </div>
      </div>
    </section>
  );
}
