"use client";
// Templates › Used for › Welcome message. Which template a new contact gets when they give their WhatsApp number: one per
// welcome language, picked from the approved Utility templates whose two blanks are the welcome's own (first name, sign-in
// email). Nothing picked = the built-in welcome. One control (the drawer), reached from the strip above the list and from a
// template's own page. Saving sends nothing: it decides what the next new contact receives (the server sends it after the same
// checks as always: stop = silence, one welcome per number, the limits).
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { Select, type SelectOption } from "./kit/Select";
import { AlertTriangle, ChevronDown, ChevronUp, CircleCheck, FileText, Hand, ImageIcon, Info, Lock, Mic, PencilLine, Save, Type, Video, Wrench, X } from "lucide-react";
import type { WaTpl } from "../server/waMarketing";
import type { WelcomeChoice } from "../server/waWelcome";
import { WELCOME_BLANKS, WELCOME_EXAMPLES, WELCOME_LANGS, welcomeProblem, type WelcomeLang } from "../core/welcomeRules.ts";
import type { TFn } from "../i18n/index";
import { useWa } from "./config";
import { Banner, Btn, Bubble, C, Card, Drawer, Flag, Pill, TONE, Wall, mmss, selectCls, useFmt, type ToastFn } from "./ui";

const OWN = "own";
const headerIcon = (tpl: WaTpl) => (tpl.header?.voice ? Mic : tpl.header?.format === "VIDEO" ? Video : tpl.header?.format === "IMAGE" ? ImageIcon : tpl.header?.format === "DOCUMENT" ? FileText : tpl.header?.format === "TEXT" ? Type : Wrench);
const headerWords = (tpl: WaTpl, t: TFn) => (tpl.header?.voice ? t("Voice note · {length}", { length: mmss(tpl.header.voice.seconds) }) : tpl.header?.format === "VIDEO" ? t("Video header") : tpl.header?.format === "IMAGE" ? t("Image header") : tpl.header?.format === "DOCUMENT" ? t("PDF header") : t("Text only"));
/** The dictionary for sentences that come from the rules or the server: their {brand}, {contact} and {contacts} blanks are filled. */
function useWords() {
  const { t, brand } = useWa();
  const names = useMemo(() => ({ brand: brand.name, contact: brand.contactWord, contacts: brand.contactWordPlural }), [brand]);
  return { t, names, tc: (text: string) => t(text, names) };
}
/** A translated sentence with elements in it: `marks` replace the blanks the dictionary left as they are ("{one}"). */
export function withMarks(text: string, marks: Record<string, ReactNode>): ReactNode {
  return text.split(/(\{\w+\})/).map((piece, i) => <Fragment key={i}>{/^\{\w+\}$/.test(piece) && piece.slice(1, -1) in marks ? marks[piece.slice(1, -1)] : piece}</Fragment>);
}
/** The welcome language a template could serve, by its own language. */
export const welcomeLangOf = (t: Pick<WaTpl, "language">): WelcomeLang | null => (t.language.toLowerCase().startsWith("ar") ? "ar" : t.language.toLowerCase().startsWith("en") ? "en" : null);

/** The strip above the templates list: what the welcome is now, per language. */
export function WelcomeStrip({ welcome, onOpen, onShow }: { welcome: WelcomeChoice[] | "loading"; onOpen: () => void; onShow: (templateId: string) => void }) {
  const { t, tc } = useWords();
  return (
    <div className="shrink-0 border-b px-3 py-2.5" style={{ borderColor: C.line }}>
      <section className="rounded-xl p-2.5" style={{ background: C.panel }} aria-label={t("Used for: the welcome message")}>
        <div className="flex items-center gap-2">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-white" style={{ color: C.teal }}><Hand size={16} /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-[11.5px] leading-tight" style={{ color: C.sub }}>{t("Used for")}</span>
            <span className="block truncate text-[14px] font-medium leading-tight" style={{ color: C.ink }}>{t("Welcome message")}</span>
          </span>
          <Btn small icon={PencilLine} disabled={welcome === "loading"} onClick={onOpen}>{t("Change")}</Btn>
        </div>
        <ul className="mt-2 space-y-1">
          {WELCOME_LANGS.map(({ lang, label, flag }) => {
            const c = welcome === "loading" ? null : welcome.find((x) => x.lang === lang);
            // Two lines per language, as the list's own rows: the template's whole name fits beside its pill on a phone too.
            if (!c) return (
              <li key={lang} className="flex h-[42px] items-center gap-2.5 rounded-lg bg-white px-2.5">
                <Flag code={flag} size={16} />
                <span className="flex-1 space-y-1.5"><span className="block h-2.5 w-12 animate-pulse rounded" style={{ background: C.panel }} /><span className="block h-3 w-3/5 animate-pulse rounded" style={{ background: C.panel }} /></span>
              </li>
            );
            const id = c.picked?.id ?? c.builtin.id;
            return (
              <li key={lang}>
                <button type="button" disabled={!id} onClick={() => id && onShow(id)} title={id ? t("Open {name}", { name: c.picked?.name ?? c.builtin.name }) : undefined}
                  className="flex h-[42px] w-full cursor-pointer items-center gap-2.5 rounded-lg bg-white px-2.5 text-start transition hover:bg-[#F5F6F6] disabled:cursor-default">
                  <Flag code={flag} size={16} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[11.5px] leading-tight" style={{ color: C.sub }}>{t(label)}</span>
                    <span dir="ltr" className="block truncate text-start font-mono text-[12.5px] leading-snug" style={{ color: C.ink }}>{c.picked?.name ?? c.builtin.name}</span>
                  </span>
                  {c.picked ? (c.picked.problem ? <Pill tone="warn" icon={AlertTriangle} title={tc(c.picked.problem)}>{t("Not sent")}</Pill> : <Pill tone="good" icon={CircleCheck}>{t("Chosen")}</Pill>) : <Pill tone="neutral" icon={Lock} title={t("Nothing is chosen: the built-in welcome goes out, as before")}>{t("Built-in")}</Pill>}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

/** "Used for" on a template's own page: whether it is, or could be, a welcome. Only for the templates that could (Utility, in
 *  a welcome language, not a flow's, not one the app sends as another message). */
export function WelcomeUse({ t: tpl, welcome, onOpen }: { t: WaTpl; welcome: WelcomeChoice[] | "loading" | null; onOpen: (preset?: { lang: WelcomeLang; id: string }) => void }) {
  const { t, tc, names } = useWords();
  const lang = welcomeLangOf(tpl), own = WELCOME_LANGS.find((l) => l.lang === lang);
  if (!lang || !own || tpl.category !== "UTILITY" || tpl.source === "flow" || !welcome) return null;
  const chosen = welcome === "loading" ? null : welcome.find((c) => c.lang === lang) ?? null, problem = welcomeProblem(tpl, lang);
  const mine = chosen?.picked?.id === tpl.id, builtin = tpl.name === own.builtin;
  // A template the app sends as something else (another notice, an older welcome) says so in its own banner: no card here.
  if (tpl.system && !builtin && !mine) return null;
  return (
    <Card title={t("Used for")} icon={Hand}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-[180px] flex-1 text-[13.5px] leading-snug">
          <p className="mb-0.5 flex flex-wrap items-center gap-2 font-medium" style={{ color: C.ink }}><Flag code={own.flag} />{t("The {language} welcome", { language: t(own.label) })}
            {mine ? (chosen?.picked?.problem ? <Pill tone="warn" icon={AlertTriangle}>{t("Chosen, not sent now")}</Pill> : <Pill tone="good" icon={CircleCheck}>{t("This template")}</Pill>)
              : builtin && chosen && !chosen.picked ? <Pill tone="good" icon={CircleCheck}>{t("This template")}</Pill> : builtin ? <Pill tone="neutral" icon={Lock}>{t("In reserve")}</Pill> : null}</p>
          <p style={{ color: C.sub }}>
            {mine ? (chosen?.picked?.problem ? `${tc(chosen.picked.problem)} ${t("Until that changes, new {contacts} get the built-in welcome.", names)}`
                : `${tpl.header?.voice ? t("Every new {contact} gets it as their first message, with its voice note.", names) : t("Every new {contact} gets it as their first message.", names)} ${tc(own.who)}.`)
              : builtin ? (chosen?.picked ? t("The built-in welcome. {name} is chosen now; this one goes out if that one is ever refused.", { name: chosen.picked.name }) : `${t("The built-in welcome: new {contacts} get it as their first message.", names)} ${tc(own.who)}.`)
              : problem ? `${t("It can't be the welcome.")} ${tc(problem)}`
              : t("It can be the welcome: {{1}} gets {first}, {{2}} {second}.", { first: tc(WELCOME_BLANKS[0]), second: tc(WELCOME_BLANKS[1]) })}
          </p>
        </div>
        {mine || builtin ? <Btn small icon={PencilLine} disabled={welcome === "loading"} onClick={() => onOpen()}>{t("Change")}</Btn>
          : !problem ? <Btn small icon={Hand} disabled={welcome === "loading"} onClick={() => onOpen({ lang, id: tpl.id })}>{t("Use as the welcome")}</Btn> : null}
      </div>
    </Card>
  );
}

export function WelcomeDrawer({ welcome, templates, preset, onClose, onSaved, toast }: {
  welcome: WelcomeChoice[]; templates: WaTpl[]; /** Opened from a template's page: that template, already picked for its language (not saved yet). */ preset?: { lang: WelcomeLang; id: string } | null;
  onClose: () => void; onSaved: (w: WelcomeChoice[]) => void; toast: ToastFn;
}) {
  const { api } = useWa();
  const { t, tc, names } = useWords();
  const { when } = useFmt();
  const saved = useMemo(() => Object.fromEntries(WELCOME_LANGS.map(({ lang }) => [lang, welcome.find((c) => c.lang === lang)?.picked?.id ?? null])) as Record<WelcomeLang, string | null>, [welcome]);
  const [choice, setChoice] = useState<Record<WelcomeLang, string | null>>(() => ({ ...saved, ...(preset ? { [preset.lang]: preset.id } : {}) }));
  const [why, setWhy] = useState<WelcomeLang | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = WELCOME_LANGS.filter(({ lang }) => choice[lang] !== saved[lang]);

  async function save() {
    if (!changed.length) return onClose();
    setBusy(true);
    try {
      const j = await api<{ welcome: WelcomeChoice[] }>({ action: "welcomeSave", ...Object.fromEntries(changed.map(({ lang }) => [lang, choice[lang]])) });
      toast(changed.map(({ lang, label }) => { const now = templates.find((x) => x.id === choice[lang]); return now ? t("The {language} welcome is now {name}.", { language: t(label), name: now.name }) : t("The {language} welcome is the built-in one again.", { language: t(label) }); }).join(" "));
      onSaved(j.welcome);
    } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(false); }
  }

  return (
    <Drawer title={t("Welcome message")} icon={Hand} onClose={onClose} locked={busy} width={640}
      footer={<><Btn kind="ghost" icon={X} disabled={busy} onClick={onClose}>{t("Cancel")}</Btn><Btn kind="primary" icon={Save} busy={busy} onClick={() => void save()}>{t("Save")}</Btn></>}>
      <div className="space-y-3">
        <Banner tone="info" icon={Info} title={t("The first message a new {contact} gets when they give their WhatsApp number", names)}>
          {t("Saving sends nothing: it decides what the next new {contact} receives. Each number gets one welcome, once, and a number that asked to stop never gets it.", names)}
        </Banner>
        {WELCOME_LANGS.map(({ lang, label, who, flag, builtin }) => {
          const c = welcome.find((x) => x.lang === lang), own = templates.find((x) => x.name === builtin), language = t(label);
          // Only approved Utility templates of this language; the built-in welcome is the first choice, not a second row.
          const utility = templates.filter((x) => x.category === "UTILITY" && x.status === "APPROVED" && x.source !== "flow" && welcomeLangOf(x) === lang && x.name !== builtin);
          const usable = utility.filter((x) => !welcomeProblem(x, lang)), refused = utility.filter((x) => welcomeProblem(x, lang));
          // A saved choice that can't be sent any more stays visible, so it can be seen and replaced.
          const stale = c?.picked && !usable.some((x) => x.id === c.picked!.id) ? c.picked : null;
          const options: SelectOption[] = [
            { value: OWN, label: t("The built-in welcome"), hint: own?.status === "APPROVED" ? t("{name} · as until now", { name: builtin }) : t("{name} isn't approved now: the older welcome goes · as until now", { name: builtin }), icon: <Lock size={14} /> },
            ...usable.map((x) => { const Icon = headerIcon(x); return { value: x.id, label: x.name, hint: headerWords(x, t), icon: <Icon size={14} /> }; }),
            ...(stale ? [{ value: stale.id, label: stale.name, hint: t("Can't be sent now"), icon: <AlertTriangle size={14} /> }] : []),
          ];
          const cur = choice[lang], tpl = cur ? templates.find((x) => x.id === cur) : own, problem = cur && cur === stale?.id ? stale.problem : null;
          const blank = (n: number) => <span dir="ltr" className="rounded px-1 font-medium" style={{ background: C.chip, color: C.teal }}>{`{{${n}}}`}</span>;
          return (
            <Card key={lang} title={t("{language} welcome", { language })} icon={Hand} right={<span className="flex items-center gap-1.5 text-[12.5px]" style={{ color: C.sub }}><Flag code={flag} size={16} />{cur !== saved[lang] ? t("Not saved yet") : c?.picked ? t("Chosen {when}", { when: when(c.picked.at) }) : t("Built-in")}</span>}>
              <p className="mb-2 text-[12.5px] leading-snug" style={{ color: C.sub }}>{tc(who)}.</p>
              <Select value={cur ?? OWN} onChange={(v) => setChoice((x) => ({ ...x, [lang]: v === OWN ? null : v }))} options={options} searchable={options.length > 6} aria-label={t("{language} welcome template", { language })} className={`${selectCls} w-full`} />
              {problem && <p className="mt-2 flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px] leading-snug" style={{ background: TONE.warn.bg, color: TONE.warn.ink }}><AlertTriangle size={14} className="mt-0.5 shrink-0" />{tc(problem)} {t("Until that changes, new {contacts} get the built-in welcome. Pick another template, or go back to the built-in one.", names)}</p>}
              {usable.length === 0 && !stale && <p className="mt-2 text-[12.5px] leading-snug" style={{ color: C.sub }}>{t("No other approved Utility template in {language} can be the welcome yet. Write one in New template with two blanks, the first name then the email: it shows here once WhatsApp approves it.", { language })}</p>}
              {refused.length > 0 && (
                <div className="mt-2">
                  <button type="button" onClick={() => setWhy(why === lang ? null : lang)} aria-expanded={why === lang} className="inline-flex cursor-pointer items-center gap-1 text-[12.5px] hover:underline" style={{ color: C.teal }}>
                    {why === lang ? <ChevronUp size={13} /> : <ChevronDown size={13} />}{refused.length === 1 ? t("Why 1 other template can't be chosen") : t("Why {n} other templates can't be chosen", { n: refused.length })}
                  </button>
                  {why === lang && <ul className="mt-1.5 space-y-1.5">{refused.map((x) => <li key={x.id} className="rounded-lg px-3 py-2 text-[12.5px] leading-snug" style={{ background: C.panel, color: C.sub }}><span dir="ltr" className="font-mono font-medium" style={{ color: C.ink }}>{x.name}</span> · {tc(welcomeProblem(x, lang) ?? "")}</li>)}</ul>}
                </div>
              )}
              <div className="mt-3 overflow-hidden rounded-xl" style={{ boxShadow: `0 0 0 1px ${C.line}` }}>
                <Wall className="items-start">
                  {tpl ? <Bubble language={tpl.language} header={tpl.header} body={tpl.message} values={WELCOME_EXAMPLES[lang]} footer={tpl.footer} buttons={tpl.buttons} />
                    : <p className="py-6 text-center text-[13px]" style={{ color: C.sub }}>{cur ? t("This template isn't on the number any more.") : t("{name} isn't on the number: the older welcome goes out.", { name: builtin })}</p>}
                </Wall>
                <p className="bg-white px-4 py-2.5 text-[12.5px] leading-snug" style={{ color: C.sub }}>
                  {withMarks(t("As a new {contact} sees it. {one} is {first}, {two} {second}.", { ...names, first: tc(WELCOME_BLANKS[0]), second: tc(WELCOME_BLANKS[1]) }), { one: blank(1), two: blank(2) })}
                  {cur && tpl?.header && ["IMAGE", "VIDEO", "DOCUMENT"].includes(tpl.header.format) ? ` ${tpl.header.voice ? t("Its voice note is sent with it.") : t("Its header file is sent with it.")}` : ""}
                  {cur ? ` ${t("If WhatsApp ever refuses it, the built-in welcome goes out instead.")}` : ""}
                </p>
              </div>
            </Card>
          );
        })}
      </div>
    </Drawer>
  );
}
