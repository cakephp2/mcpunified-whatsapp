"use client";
// WhatsApp › Templates › New template. The form on the start side, the message as WhatsApp will show it on the end side, and
// WhatsApp's own rules checked while typing (core/templateRules.ts): nothing with an error can be submitted, so a template isn't
// lost to a rejection the rules could foresee. "Also create the Arabic version" writes the second language beside the first (AI
// translation on request, read by a person before it goes).
// Header › "A voice note (plays as a video)": VoiceHeader.tsx; for WhatsApp it is a VIDEO header.
import { useEffect, useMemo, useRef, useState } from "react";
import { askConfirm } from "./kit/Confirm";
import { Select } from "./kit/Select";
import {
  AlertCircle, AlertTriangle, Ban, Check, CircleCheck, Copy, ExternalLink, FileText, ImageIcon, KeyRound, Languages, Megaphone, Mic, Phone, Plus, Reply, Send, Sparkles, Trash2, Type, Video, Wrench, X,
  type LucideIcon,
} from "lucide-react";
import type { WaTpl } from "../server/waMarketing";
import { baseName } from "../core/rules.ts";
import {
  CATEGORIES, LIMITS, TPL_LANGS, blocking, emptyDraft, emptyVoice, isStopButton, langFlag, langLabel, slugName, stopLabel, validateTemplate, varsOf, voiceSig, type Issue, type IssueField, type TplButton, type TplCategory,
  type TplDraft,
} from "../core/templateRules.ts";
import { VoiceHeaderEditor, useVoiceVideos } from "./VoiceHeader";
import { useWa } from "./config";
import { Btn, Bubble, C, Card, Field, Flag, IconBtn, Num, SectionHead, Switch, TONE, Wall, inputCls, selectCls, type ToastFn } from "./ui";

const CAT_ICON: Record<TplCategory, LucideIcon> = { UTILITY: Wrench, MARKETING: Megaphone, AUTHENTICATION: KeyRound };
const ARABIC = [{ value: "standard", label: "Arabic for every Arab country" }, { value: "egyptian", label: "Egyptian Arabic" }, { value: "darija", label: "Moroccan Darija" }, { value: "gulf", label: "Saudi and Gulf Arabic" }];
const BUTTON_KIND: { value: TplButton["type"]; label: string; hint: string; Icon: LucideIcon }[] = [
  { value: "QUICK_REPLY", label: "Quick reply", hint: "A tap sends its text back to us", Icon: Reply }, { value: "URL", label: "Link", hint: "Opens a web page (2 at most)", Icon: ExternalLink },
  { value: "PHONE_NUMBER", label: "Call", hint: "Dials a number (1 at most)", Icon: Phone }, { value: "COPY_CODE", label: "Offer code", hint: "Copies a code (Marketing only)", Icon: Copy },
];
const otherLang = (lang: string) => (lang.startsWith("ar") ? "en" : "ar");
/** A template that exists, as a draft to start a new one from. */
export const draftFrom = (t: WaTpl): TplDraft => ({
  name: "", language: t.language, category: (CATEGORIES.find((c) => c.id === t.category)?.id ?? "UTILITY"),
  header: t.header?.format === "TEXT" ? { format: "TEXT", text: t.header.text ?? "", example: "" } : t.header && ["IMAGE", "VIDEO", "DOCUMENT"].includes(t.header.format) ? { format: t.header.format as "IMAGE", mediaUrl: t.header.mediaUrl ?? "" } : { format: "NONE" },
  body: t.message, examples: [...t.examples], footer: t.footer ?? "",
  buttons: t.buttons.map((b) => ({ type: (BUTTON_KIND.find((k) => k.value === b.type)?.value ?? "QUICK_REPLY"), label: b.label, id: b.id ?? undefined, url: b.url ?? undefined, phone: b.phone ?? undefined })),
});

export function TemplateForm({ existing, initial, onClose, onDone, toast }: { existing: WaTpl[]; initial?: TplDraft | null; onClose: () => void; onDone: () => void; toast: ToastFn }) {
  const { t, api, brand, storageKey } = useWa();
  const KEY = `${storageKey}:template-draft`;
  const lang = (code: string) => t(langLabel(code));
  const [drafts, setDrafts] = useState<TplDraft[]>(() => [initial ?? emptyDraft()]);
  const [tab, setTab] = useState(0);
  const [busy, setBusy] = useState<"submit" | "translate" | null>(null);
  const [arabic, setArabic] = useState("standard");
  const [touched, setTouched] = useState(false);
  const body = useRef<HTMLTextAreaElement>(null);
  // What was being written survives a reload (this browser only).
  useEffect(() => {
    if (initial) return;
    try { const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as TplDraft[] | null; if (Array.isArray(s) && s[0]?.header) setDrafts(s.slice(0, 2)); } catch { /* nothing saved */ }
  }, [initial, KEY]);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(drafts)); } catch { /* private mode */ } }, [drafts, KEY]);

  const d = drafts[tab] ?? drafts[0]!, also = drafts.length > 1;
  const known = useMemo(() => existing.map((x) => ({ id: x.id, name: x.name, language: x.language, category: x.category, message: x.message, footer: x.footer })), [existing]);
  const issues = useMemo(() => drafts.map((x, i) => validateTemplate(x, [...known, ...drafts.filter((_, j) => j !== i).map((y) => ({ name: y.name, language: y.language, category: y.category, message: y.body, footer: y.footer }))])), [drafts, known]);
  const mine = issues[tab] ?? [], errors = blocking(mine), warns = mine.filter((i) => i.level === "warn");
  // The rules speak English (core); the dictionary translates the sentences it knows.
  const said = (m: string | undefined) => (m ? t(m) : undefined);
  const errOf = (f: IssueField, index?: number) => (touched ? said(errors.find((i) => i.field === f && (index === undefined || i.index === index))?.message) ?? null : null);
  // One category for every language of a template: a change of category goes to both versions.
  const set = (patch: Partial<TplDraft>) => setDrafts((all) => all.map((x, i) => ({ ...x, ...(patch.category ? { category: patch.category, ...(patch.auth ? { auth: patch.auth } : {}) } : {}), ...(i === tab ? patch : {}) })));
  const vars = varsOf(d.body), auth = d.category === "AUTHENTICATION";
  // A voice note as the header: the server makes its video by itself, a moment after the voice or the picture changed.
  const videoOf = useVoiceVideos(drafts, setDrafts);
  const voice = d.header.format === "VIDEO" ? d.header.voice : undefined, voiceReady = !!voice?.video && voice.video.of === voiceSig(voice);

  function toggleAlso(on: boolean) {
    if (!on) { setDrafts((all) => all.slice(0, 1)); setTab(0); return; }
    const first = drafts[0]!, other = otherLang(first.language), base = baseName(first.name, first.language);
    setDrafts([first, { ...first, language: other, name: base ? `${base}_${other}` : "", body: "", footer: "", examples: first.examples.map(() => ""), header: first.header.format === "TEXT" ? { format: "TEXT", text: "", example: "" } : first.header,
      buttons: first.buttons.map((b) => ({ ...b, label: isStopButton(b) ? stopLabel(other) : "" })) }]);
    setTab(1);
  }
  async function translate() {
    const from = drafts[0]!, to = drafts[1]!;
    if (!from.body.trim()) return toast(t("Write the {language} version first.", { language: lang(from.language) }), "error");
    setBusy("translate");
    try {
      const j = await api<{ draft: TplDraft }>({ action: "translate", draft: from, to: to.language, arabic });
      setDrafts([from, { ...j.draft, name: to.name || j.draft.name, category: from.category }]);
      toast(t("Translated. Read it before you submit: you know your {contacts}' words best.", { contacts: brand.contactWordPlural }));
    } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  function addBlank() {
    const el = body.current, n = vars.length + 1, at = el?.selectionStart ?? d.body.length;
    const text = `${d.body.slice(0, at)}{{${n}}}${d.body.slice(el?.selectionEnd ?? at)}`;
    set({ body: text, examples: [...d.examples, ""].slice(0, n) });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + `{{${n}}}`.length, at + `{{${n}}}`.length); });
  }
  const setButton = (i: number, patch: Partial<TplButton>) => set({ buttons: d.buttons.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
  const addButton = (type: TplButton["type"]) => set({ buttons: [...d.buttons, { type, label: "" }] });
  const hasStop = d.buttons.some(isStopButton);

  async function submit() {
    setTouched(true);
    const bad = issues.findIndex((x) => blocking(x).length);
    if (bad >= 0) {
      setTab(bad);
      const first = blocking(issues[bad]!)[0]!;
      requestAnimationFrame(() => document.getElementById(`tf-${first.field}`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
      return toast(t(first.message), "error");
    }
    const each = drafts.map((x) => `${x.name} (${lang(x.language)})`), names = each.length > 1 ? t("{a} and {b}", { a: each[0]!, b: each[1]! }) : each[0]!;
    if (!(await askConfirm({ title: also ? t("Submit both templates to WhatsApp?") : t("Submit this template to WhatsApp?"), tone: "neutral", confirm: t("Submit for review"), cancel: t("Cancel"),
      body: t("{names} go to WhatsApp for review: usually minutes, 24 hours at most. A template can't be changed while it is in review, and a deleted name can't be reused for 30 days.", { names }) }))) return;
    setBusy("submit");
    try {
      await api({ action: "templateCreate", drafts });
      try { localStorage.removeItem(KEY); } catch { /* private mode */ }
      toast(also ? t("Both templates are in review at WhatsApp.") : t("The template is in review at WhatsApp."));
      onDone();
    } catch (e) {
      const data = (e as { data?: { issues?: Issue[][] } }).data;
      toast(said(data?.issues?.flat().find((i) => i.level === "error")?.message) ?? (e as Error).message, "error");
    } finally { setBusy(null); }
  }
  async function discard() {
    const dirty = drafts.some((x) => x.body.trim() || x.name || x.header.voice?.audio);
    if (dirty && !(await askConfirm({ title: t("Discard this template?"), body: t("What you wrote here is removed. Nothing was sent to WhatsApp."), confirm: t("Discard"), cancel: t("Cancel") }))) return;
    try { localStorage.removeItem(KEY); } catch { /* private mode */ }
    onClose();
  }

  const preview = (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-xl" style={{ boxShadow: `0 0 0 1px ${C.line}` }}>
        <Wall className="min-h-[220px] items-start">
          {auth
            ? <Bubble language={d.language} body={`${t("*123456* is your verification code.")}${d.auth?.security !== false ? ` ${t("For your security, do not share this code.")}` : ""}`} footer={t("This code expires in {n} minutes.", { n: d.auth?.expiry ?? 10 })} buttons={[{ type: "COPY_CODE", label: d.auth?.buttonText || t("Copy code") }]} />
            : <Bubble language={d.language} headerValue={d.header.example} body={d.body} values={d.examples} footer={d.footer}
                header={d.header.format === "NONE" ? null : !voice ? { format: d.header.format, text: d.header.text, mediaUrl: d.header.mediaUrl }
                  : { format: "VIDEO", mediaUrl: voiceReady ? d.header.mediaUrl : null, voice: voiceReady && voice.video ? { seconds: voice.video.seconds, size: voice.video.size, poster: voice.video.poster } : null,
                      pending: !voiceReady && videoOf(voice).making ? t("Making the video…") : null }}
                buttons={d.buttons.map((b) => ({ type: b.type, label: b.type === "COPY_CODE" ? t("Copy offer code") : b.label }))} />}
        </Wall>
      </div>
      <Card title={errors.length ? (errors.length > 1 ? t("{n} things to fix", { n: errors.length }) : t("1 thing to fix")) : warns.length ? t("Ready, with a remark") : t("Ready for WhatsApp's review")} icon={errors.length ? AlertCircle : warns.length ? AlertTriangle : CircleCheck}>
        {!errors.length && !warns.length && <p className="text-[13.5px]" style={{ color: C.sub }}>{t("Nothing here breaks WhatsApp's template rules. WhatsApp still reviews the content itself.")}</p>}
        <ul className="space-y-2">
          {[...errors, ...warns].map((i, k) => (
            <li key={k} className="flex items-start gap-2 text-[13px] leading-snug" style={{ color: i.level === "error" ? TONE.bad.ink : TONE.warn.ink }}>
              {i.level === "error" ? <AlertCircle size={14} className="mt-0.5 shrink-0" /> : <AlertTriangle size={14} className="mt-0.5 shrink-0" />}
              <button type="button" className="cursor-pointer text-start hover:underline" onClick={() => document.getElementById(`tf-${i.field}`)?.scrollIntoView({ block: "center", behavior: "smooth" })}>{t(i.message)}</button>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={t("New template")}>
      <SectionHead icon={FileText} title={t("New template")} sub={also ? t("Two languages, reviewed by WhatsApp one by one") : t("Reviewed by WhatsApp before it can be sent")} onBack={() => void discard()}>
        <Btn kind="primary" icon={Send} busy={busy === "submit"} onClick={() => void submit()}>{t("Submit to WhatsApp")}</Btn>
      </SectionHead>
      <div className="min-h-0 flex-1 overflow-y-auto" style={{ background: C.panel }}>
        <div className="mx-auto grid max-w-[1180px] gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-w-0 space-y-4">
            {/* The choice that decides everything else comes first. */}
            <Card title={t("What kind of message is it?")} icon={Megaphone} id="tf-category">
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t("Category")}>
                {CATEGORIES.map((c) => { const Icon = CAT_ICON[c.id], on = d.category === c.id; return (
                  <button key={c.id} type="button" role="radio" aria-checked={on} onClick={() => set({ category: c.id, ...(c.id === "AUTHENTICATION" ? { auth: d.auth ?? { expiry: 10, security: true, buttonText: "" } } : {}) })}
                    className="cursor-pointer rounded-xl p-3 text-start transition" style={on ? { background: C.chip, boxShadow: `inset 0 0 0 1.5px ${C.green}` } : { background: "#fff", boxShadow: `inset 0 0 0 1px ${C.line}` }}>
                    <span className="flex items-center gap-2 text-[14px] font-medium" style={{ color: on ? C.teal : C.ink }}><Icon size={16} />{t(c.label)}{on && <Check size={15} className="ms-auto" />}</span>
                    <span className="mt-1 block text-[12.5px] leading-snug" style={{ color: C.sub }}>{t(c.what)}</span>
                  </button>
                ); })}
              </div>
              <p className="mt-3 flex items-start gap-2 text-[12.5px] leading-snug" style={{ color: C.sub }}><AlertCircle size={14} className="mt-0.5 shrink-0" style={{ color: C.teal }} />{said(CATEGORIES.find((c) => c.id === d.category)?.price)}</p>
              {warns.filter((w) => w.field === "category").map((w, i) => <p key={i} className="mt-2 flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px] leading-snug" style={{ background: TONE.warn.bg, color: TONE.warn.ink }}><AlertTriangle size={14} className="mt-0.5 shrink-0" />{t(w.message)}</p>)}
            </Card>

            <Card title={t("Name and language")} icon={Type}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="tf-name" label={t("Name")} right={`${d.name.length}/${LIMITS.name}`} error={errOf("name")} hint={t("Only you see it. Lowercase letters, digits and underscores: spaces become underscores as you type.")}>
                  <input dir="ltr" value={d.name} onChange={(e) => set({ name: slugName(e.target.value) })} placeholder="order_reminder" aria-label={t("Template name")} spellCheck={false} className={`${inputCls} font-mono text-[13.5px]`} style={{ color: C.ink }} />
                </Field>
                <Field id="tf-language" label={t("Language")} error={errOf("language")} hint={said(warns.find((w) => w.field === "language")?.message)}>
                  <Select value={d.language} onChange={(v) => set({ language: v })} aria-label={t("Language")} className={`${selectCls} w-full`} options={TPL_LANGS.map((l) => ({ value: l.code, label: t(l.label), icon: <Flag code={l.flag} /> }))} />
                </Field>
              </div>
              <div className="mt-4 flex items-start gap-3 rounded-lg p-3" style={{ background: C.panel }}>
                <Languages size={17} className="mt-0.5 shrink-0" style={{ color: C.teal }} />
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-medium" style={{ color: C.ink }}>{t("Also create the {language} version", { language: lang(otherLang(drafts[0]!.language)) })}</p>
                  <p className="text-[12.5px] leading-snug" style={{ color: C.sub }}>{t("Each person then gets the template in {theirs}. Both are submitted together.", { theirs: t("their language") })}</p>
                </div>
                <Switch on={also} onChange={toggleAlso} label={t("Also create another language")} />
              </div>
              {also && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <div className="flex rounded-full p-0.5" style={{ background: C.panel }} role="tablist" aria-label={t("Language version")}>
                    {drafts.map((x, i) => (
                      <button key={i} type="button" role="tab" aria-selected={tab === i} onClick={() => setTab(i)} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px]"
                        style={tab === i ? { background: "#fff", color: C.teal, fontWeight: 600, boxShadow: "0 1px 2px rgba(11,20,26,.15)" } : { color: C.sub }}>
                        <Flag code={langFlag(x.language)} size={16} />{lang(x.language)}{blocking(issues[i] ?? []).length > 0 && touched && <AlertCircle size={13} style={{ color: TONE.bad.ink }} />}
                      </button>
                    ))}
                  </div>
                  {tab === 1 && <>
                    {d.language.startsWith("ar") && <Select value={arabic} onChange={setArabic} options={ARABIC.map((a) => ({ value: a.value, label: t(a.label), icon: <Flag code="SA" size={16} /> }))} aria-label={t("Which Arabic")} searchable={false} className={`${selectCls} h-8 w-60 text-[13px]`} />}
                    <Btn small icon={Sparkles} busy={busy === "translate"} onClick={() => void translate()}>{t("Translate from {language} with AI", { language: lang(drafts[0]!.language) })}</Btn>
                  </>}
                </div>
              )}
            </Card>

            {auth ? (
              <Card title={t("The code message")} icon={KeyRound} id="tf-auth">
                <p className="mb-3 text-[13.5px] leading-snug" style={{ color: C.sub }}>{t("WhatsApp writes authentication messages itself, in the template's language. You choose the options. One-tap autofill needs an Android app, so only the Copy code button is offered here.")}</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label={t("The code expires after")} error={errOf("auth")}><Num label={t("Minutes")} suffix={t("minutes")} min={1} max={90} value={d.auth?.expiry} onChange={(v) => set({ auth: { expiry: v ?? 10, security: d.auth?.security !== false, buttonText: d.auth?.buttonText ?? "" } })} className="w-full" /></Field>
                  <Field label={t("Button text")} right={`${(d.auth?.buttonText ?? "").length}/${LIMITS.button}`} hint={t("Empty = WhatsApp's own “Copy code”.")}>
                    <input dir="auto" value={d.auth?.buttonText ?? ""} maxLength={LIMITS.button} onChange={(e) => set({ auth: { expiry: d.auth?.expiry ?? 10, security: d.auth?.security !== false, buttonText: e.target.value } })} placeholder={t("Copy code")} aria-label={t("Button text")} className={inputCls} style={{ color: C.ink }} />
                  </Field>
                </div>
                <label className="mt-4 flex items-center gap-3 text-[13.5px]" style={{ color: C.ink }}><Switch on={d.auth?.security !== false} onChange={(v) => set({ auth: { expiry: d.auth?.expiry ?? 10, security: v, buttonText: d.auth?.buttonText ?? "" } })} label={t("Security advice")} />{t("Add “For your security, do not share this code.”")}</label>
              </Card>
            ) : <>
              <Card title={t("Header")} icon={ImageIcon} id="tf-header" right={<span className="text-[12.5px]" style={{ color: C.sub }}>{t("Optional")}</span>}>
                <div className="flex flex-wrap gap-2">
                  <Select value={voice ? "VOICE" : d.header.format} aria-label={t("Header kind")} searchable={false} className={`${selectCls} w-72 max-w-full`}
                    onChange={(v) => set({ header: v === "NONE" ? { format: "NONE" } : v === "TEXT" ? { format: "TEXT", text: "", example: "" } : v === "VOICE" ? { format: "VIDEO", mediaUrl: "", voice: emptyVoice() } : { format: v as "IMAGE", mediaUrl: "" } })}
                    options={[{ value: "NONE", label: t("No header"), icon: <X size={14} /> }, { value: "TEXT", label: t("A line of text"), icon: <Type size={14} /> }, { value: "IMAGE", label: t("An image"), icon: <ImageIcon size={14} /> },
                      { value: "VIDEO", label: t("A video"), icon: <Video size={14} /> }, { value: "VOICE", label: t("A voice note (plays as a video)"), icon: <Mic size={14} /> }, { value: "DOCUMENT", label: t("A PDF"), icon: <FileText size={14} /> }]} />
                </div>
                {d.header.format === "TEXT" && (
                  <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px]">
                    <Field label={t("Header text")} right={`${(d.header.text ?? "").length}/${LIMITS.header}`} error={errOf("header")} hint={t("One line, no emoji, no * or _. One blank {{1}} at most.")}>
                      <input dir="auto" value={d.header.text ?? ""} onChange={(e) => set({ header: { ...d.header, text: e.target.value } })} aria-label={t("Header text")} className={inputCls} style={{ color: C.ink }} />
                    </Field>
                    {varsOf(d.header.text ?? "").length > 0 && <Field label={t("Example for {{1}}")}><input dir="auto" value={d.header.example ?? ""} onChange={(e) => set({ header: { ...d.header, example: e.target.value } })} aria-label={t("Header example")} className={inputCls} style={{ color: C.ink }} /></Field>}
                  </div>
                )}
                {voice && (
                  <VoiceHeaderEditor value={voice} video={videoOf(voice)} error={errOf("header")} warn={said(warns.find((w) => w.field === "header")?.message)} toast={toast}
                    sameAs={tab === 1 && voice.audio && drafts[0]!.header.voice?.audio?.url === voice.audio.url ? lang(drafts[0]!.language) : null}
                    onChange={(change) => { const at = tab; setDrafts((all) => all.map((x, i) => (i === at && x.header.format === "VIDEO" && x.header.voice ? { ...x, header: { ...x.header, voice: change(x.header.voice) } } : x))); }} />
                )}
                {!voice && ["IMAGE", "VIDEO", "DOCUMENT"].includes(d.header.format) && (
                  <div className="mt-3">
                    <Field label={t("Link to a sample file")} error={errOf("header")} hint={said(warns.find((w) => w.field === "header")?.message) ?? (d.header.format === "IMAGE" ? t("A public https link to a JPG or PNG, 5 MB at most. WhatsApp reviews this sample; each send can carry its own file.") : d.header.format === "VIDEO" ? t("A public https link to an MP4, 16 MB at most.") : t("A public https link to a PDF."))}>
                      <input dir="ltr" value={d.header.mediaUrl ?? ""} onChange={(e) => set({ header: { ...d.header, mediaUrl: e.target.value.trim() } })} placeholder="https://" aria-label={t("Sample file link")} inputMode="url" className={inputCls} style={{ color: C.ink }} />
                    </Field>
                  </div>
                )}
              </Card>

              <Card title={t("Message")} icon={FileText} id="tf-body" right={<Btn small icon={Plus} onClick={addBlank} title={t("A blank is filled with each person's own value (their name, their order…)")}>{t("Add a blank")}</Btn>}>
                <Field label={t("Text")} right={<span style={d.body.length > LIMITS.body ? { color: TONE.bad.ink, fontWeight: 600 } : undefined}>{d.body.length}/{LIMITS.body}</span>} error={errOf("body")}
                  hint={t("Blanks are written {{1}}, {{2}}… in order. *bold*, _italic_ and links work. Never start or end with a blank.")}>
                  <textarea ref={body} dir="auto" value={d.body} onChange={(e) => set({ body: e.target.value })} rows={8} aria-label={t("Message text")} placeholder={t("Hi {{1}}, your order {{2}} is ready…")}
                    className="w-full resize-y rounded-lg bg-white px-3 py-2.5 text-[14.5px] leading-[21px] outline-none shadow-[inset_0_0_0_1px_#DDE2E5] placeholder:text-[#8696A0] focus:shadow-[inset_0_0_0_1.5px_#00A884]" style={{ color: C.ink, minHeight: 150 }} />
                </Field>
                {vars.length > 0 && (
                  <div className="mt-4" id="tf-examples">
                    <p className="mb-1.5 text-[13px] font-medium" style={{ color: C.ink }}>{t("An example for each blank")} <span className="font-normal" style={{ color: C.sub }}>{t("(WhatsApp's reviewers need a real-looking value)")}</span></p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {vars.map((n, i) => (
                        <label key={i} className="block">
                          <span className="flex items-center gap-2">
                            <span dir="ltr" className="inline-flex h-10 shrink-0 items-center rounded-lg px-2.5 text-[13px] font-medium" style={{ background: C.chip, color: C.teal }}>{`{{${n}}}`}</span>
                            <input dir="auto" value={d.examples[i] ?? ""} onChange={(e) => set({ examples: vars.map((_, j) => (j === i ? e.target.value : d.examples[j] ?? "")) })} placeholder={i === 0 ? t("Sara") : t("A real example")} aria-label={t("Example for blank {n}", { n })} className={inputCls} style={{ color: C.ink }} />
                          </span>
                          {errOf("examples", i) && <span className="mt-1 block text-[12.5px]" style={{ color: TONE.bad.ink }}>{errOf("examples", i)}</span>}
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </Card>

              <Card title={t("Footer")} icon={Type} id="tf-footer" right={<span className="text-[12.5px]" style={{ color: C.sub }}>{t("Optional")}</span>}>
                <Field label={t("A short grey line under the message")} right={`${d.footer.length}/${LIMITS.footer}`} error={errOf("footer")} hint={said(warns.find((w) => w.field === "footer")?.message)}>
                  <input dir="auto" value={d.footer} onChange={(e) => set({ footer: e.target.value })} placeholder={t("{brand} · a short line", { brand: brand.name })} aria-label={t("Footer")} className={inputCls} style={{ color: C.ink }} />
                </Field>
              </Card>

              <Card title={t("Buttons")} icon={Reply} id="tf-buttons" right={<span className="text-[12.5px] tabular-nums" style={{ color: C.sub }}>{d.buttons.length}/{LIMITS.buttons}</span>}>
                {d.category === "MARKETING" && !hasStop && (
                  <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg px-3 py-2.5" style={{ background: TONE.warn.bg, color: TONE.warn.ink }}>
                    <Ban size={16} className="shrink-0" /><p className="min-w-0 flex-1 text-[12.5px] leading-snug">{t("Marketing without a way to stop gets the number blocked and reported. With this button a tap is enough, and {brand} never writes to them again.", { brand: brand.name })}</p>
                    <Btn small icon={Plus} onClick={() => set({ buttons: [{ type: "QUICK_REPLY", id: "stop", label: stopLabel(d.language) }, ...d.buttons] })}>{t("Add “{label}”", { label: stopLabel(d.language) })}</Btn>
                  </div>
                )}
                <div className="space-y-2">
                  {d.buttons.map((b, i) => { const kind = BUTTON_KIND.find((k) => k.value === b.type)!, stop = isStopButton(b); return (
                    <div key={i} className="rounded-lg p-3" style={{ background: C.panel }}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-white px-3 text-[13px] font-medium" style={{ color: C.teal }}><kind.Icon size={14} />{stop ? t("Stop button") : t(kind.label)}</span>
                        {b.type !== "COPY_CODE" && <input dir="auto" value={b.label} readOnly={stop} onChange={(e) => setButton(i, { label: e.target.value })} placeholder={t("Button text")} aria-label={t("Text of button {n}", { n: i + 1 })} maxLength={40} className={`${inputCls} min-w-[140px] flex-1 ${stop ? "opacity-70" : ""}`} style={{ color: C.ink }} />}
                        {b.type === "COPY_CODE" && <input dir="ltr" value={b.example ?? ""} onChange={(e) => setButton(i, { example: e.target.value.replace(/\s/g, "") })} placeholder={t("Example code, e.g. WELCOME10")} aria-label={t("Example offer code")} maxLength={LIMITS.code} className={`${inputCls} min-w-[140px] flex-1 font-mono`} style={{ color: C.ink }} />}
                        <span dir="ltr" className="text-[12px] tabular-nums" style={{ color: b.label.length > LIMITS.button ? TONE.bad.ink : C.sub }}>{b.type === "COPY_CODE" ? "" : `${b.label.length}/${LIMITS.button}`}</span>
                        <IconBtn icon={Trash2} label={t("Remove this button")} onClick={() => set({ buttons: d.buttons.filter((_, j) => j !== i) })} />
                      </div>
                      {b.type === "URL" && (
                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                          <input dir="ltr" value={b.url ?? ""} onChange={(e) => setButton(i, { url: e.target.value.trim() })} placeholder="https://example.com/…" aria-label={t("Link")} inputMode="url" className={inputCls} style={{ color: C.ink }} />
                          {/\{\{1\}\}$/.test(b.url ?? "") && <input dir="ltr" value={b.urlExample ?? ""} onChange={(e) => setButton(i, { urlExample: e.target.value.trim() })} placeholder={t("A full example of that link")} aria-label={t("Example link")} inputMode="url" className={inputCls} style={{ color: C.ink }} />}
                        </div>
                      )}
                      {b.type === "PHONE_NUMBER" && <input dir="ltr" value={b.phone ?? ""} onChange={(e) => setButton(i, { phone: e.target.value })} placeholder="+1 555 010 0199" aria-label={t("Phone number")} inputMode="tel" className={`${inputCls} mt-2`} style={{ color: C.ink }} />}
                      {stop && <p className="mt-1.5 text-[12px]" style={{ color: C.sub }}>{t("Its text is the one {brand} recognises as “stop”: a tap and that number is never written to again.", { brand: brand.name })}</p>}
                      {errOf("buttons", i) && <p className="mt-1.5 flex items-start gap-1 text-[12.5px]" style={{ color: TONE.bad.ink }}><AlertCircle size={13} className="mt-px shrink-0" />{errOf("buttons", i)}</p>}
                    </div>
                  ); })}
                </div>
                {errOf("buttons") && !errors.find((e) => e.field === "buttons" && e.index !== undefined) && <p className="mt-2 flex items-start gap-1 text-[12.5px]" style={{ color: TONE.bad.ink }}><AlertCircle size={13} className="mt-px shrink-0" />{errOf("buttons")}</p>}
                {d.buttons.length < LIMITS.buttons && (
                  <div className="mt-3">
                    <Select value={null} onChange={(v) => addButton(v as TplButton["type"])} placeholder={t("Add a button")} aria-label={t("Add a button")} searchable={false} menuWidth={300} className={`${selectCls} w-56 cursor-pointer font-medium text-[#008069]`}
                      options={BUTTON_KIND.map((k) => ({ value: k.value, label: t(k.label), hint: t(k.hint), icon: <k.Icon size={15} />, disabled: k.value === "COPY_CODE" && d.category !== "MARKETING" }))} />
                  </div>
                )}
                <p className="mt-3 text-[12.5px] leading-snug" style={{ color: C.sub }}>{t("With more than three buttons, or a quick reply mixed with another kind, WhatsApp on a computer asks people to open the message on their phone.")}</p>
              </Card>
            </>}
            <div className="scroll-mt-4 lg:hidden" id="tf-preview">{preview}</div>
          </div>
          <aside className="hidden min-w-0 lg:block"><div className="sticky top-4">{preview}</div></aside>
        </div>
      </div>
    </section>
  );
}
