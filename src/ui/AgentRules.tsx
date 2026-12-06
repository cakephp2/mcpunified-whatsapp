"use client";
// WhatsApp › AI Agent › Rules. One rule per row, read as a sentence: WHEN the contact asks about a topic (the AI decides, any
// language) / the message contains words / a real event holds when they write → REPLY with the team's own messages in order
// (text, link, voice note, image, video, PDF), or the AI's answer followed by them. Rows: on/off, drag to reorder (the first
// matching rule from the top wins), edit, delete. The drawer builds a rule and shows exactly what the contact will get.
// Said plainly on screen: free messages leave as text only, so a voice note or file reaches the contact as a link.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { askConfirm } from "./kit/Confirm";
import { Select } from "./kit/Select";
import {
  AlertCircle, ArrowDown, ArrowUp, Compass, FileText, GripVertical, Handshake, ImageIcon, Info, Languages, Link2, ListChecks, MessageSquare, Mic, Pencil, Play, Plus, Repeat, Save, Search, Sparkles, Square,
  Trash2, Upload, Users, Video, X, Zap, type LucideIcon,
} from "lucide-react";
import { MEDIA_LABEL, MESSAGE_MAX, clock, partMessages, youtubeId, type MediaKind, type Rule, type RuleDraft, type RulePart, type RuleReply, type RuleWhen } from "../core/agentRules.ts";
import type { TFn } from "../i18n/index";
import { useWa } from "./config";
import { Banner, Btn, C, Card, Chips, Drawer, Empty, Field, Flag, IconBtn, LANG_FLAG, Num, Pill, Rich, Switch, fileSize as size, inputCls, selectCls, useFmt, type Fmt, type ToastFn } from "./ui";

/** A "next move" a rule can belong to. The list comes from the server (the "ai" answer, `defaults.moves`); none = the picker is hidden. */
export type MoveOption = { key: string; title: string };
type Media = Extract<RulePart, { kind: "media" }>;
const LANGS = ["ar", "en", "fr", "es", "pt", "de", "it", "tr", "nl", "id", "hi", "ru"];
const ACCEPT: Record<MediaKind, string> = { voice: ".ogg,.oga,.opus,.mp3,.m4a,.aac,audio/*", image: ".jpg,.jpeg,.png,image/jpeg,image/png", video: ".mp4,video/mp4", file: ".pdf,application/pdf" };
const MEDIA_ICON: Record<MediaKind, LucideIcon> = { voice: Mic, image: ImageIcon, video: Video, file: FileText };
const MEDIA_HINT: Record<MediaKind, string> = { voice: ".opus, .ogg, .mp3 or .m4a, 16 MB at most. Turned into .m4a so it plays on every phone", image: ".jpg or .png, 5 MB at most", video: ".mp4, 16 MB at most", file: "A PDF, 16 MB at most" };
const partIcon = (p: RulePart | undefined): LucideIcon => (!p ? MessageSquare : p.kind === "text" ? MessageSquare : p.kind === "link" ? (youtubeId(p.url) ? Play : Link2) : MEDIA_ICON[p.media]);
// Whole sentences per kind of file, so a translation can agree with the noun.
const OPENS: Record<MediaKind, string> = { voice: "The link opens this voice note", image: "The link opens this image", video: "The link opens this video", file: "The link opens this PDF" };
const DROP: Record<MediaKind, string> = { voice: "Drop the voice note here", image: "Drop the image here", video: "Drop the video here", file: "Drop the PDF here" };
const CHOOSE: Record<MediaKind, string> = { voice: "Choose the voice note", image: "Choose the image", video: "Choose the video", file: "Choose the PDF" };
const A_KIND: Record<MediaKind, string> = { voice: "a voice note", image: "an image", video: "a video", file: "a PDF" };
const origin = () => (typeof window === "undefined" ? "" : window.location.origin);

// ── A rule as a sentence (the rows), in the screen's language ────────────────────────────────────────────────────────────────
const quote = (s: string, max = 44) => `“${s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s}”`;
function whenLine(w: RuleWhen, t: TFn, fmt: Pick<Fmt, "plural">, contact: string): string {
  switch (w.kind) {
    case "asks": return t("{contact} asks about {topic}", { contact, topic: quote(w.topic) });
    case "contains": return t("message contains {words}", { words: `${w.words.slice(0, 3).map((x) => quote(x, 20)).join(", ")}${w.words.length > 3 ? ` +${w.words.length - 3}` : ""}` });
    case "first_message": return t("a new number writes for the first time");
    case "signed_up": return t("they write within {days} of signing up", { days: fmt.plural(w.days, "day") });
    case "store_created": return t("they write within {days} of creating a store", { days: fmt.plural(w.days, "day") });
  }
}
function partLine(p: RulePart, t: TFn): string {
  if (p.kind === "text") return `${t("text")} ${quote(p.text)}`;
  if (p.kind === "link") return `${youtubeId(p.url) ? t("YouTube link") : t("link")} ${quote(p.title || p.text || p.url.replace(/^https?:\/\/(www\.)?/, ""))}`;
  return `${p.media === "file" ? "PDF" : t(MEDIA_LABEL[p.media]).toLowerCase()}${p.seconds ? ` (${clock(p.seconds)})` : ""}${p.caption ? ` ${quote(p.caption, 30)}` : ""}`;
}
const replyLine = (r: RuleReply, t: TFn) => `${r.mode === "ai" ? `${t("AI answer")} + ` : ""}${r.parts.map((p) => partLine(p, t)).join(t(", then "))}`;

/** Sends one file to the host's storage (the media endpoint) and gives it back as a rule's media part. */
function useUpload(): (file: File) => Promise<Media> {
  const { t, upload } = useWa();
  return useCallback(async (file: File) => {
    const j = await upload<{ url?: string; media?: MediaKind; mime?: string; size?: number; name?: string }>(file, file.name);
    if (!j.url || !j.media) throw new Error(t("The upload didn't work. Try again."));
    return { kind: "media", media: j.media, url: j.url, mime: j.mime ?? "", size: j.size ?? file.size, name: j.name ?? file.name, caption: "" };
  }, [t, upload]);
}

/** What the link of a media part opens: a player, the picture, or the file's name. */
function MediaPeek({ p }: { p: Media }) {
  const { t } = useWa();
  if (p.media === "voice") return <audio controls preload="metadata" src={p.url} className="h-10 w-full min-w-[200px]" aria-label={t("Play {name}", { name: p.name })} />;
  // eslint-disable-next-line @next/next/no-img-element
  if (p.media === "image") return <img src={p.url} alt="" className="max-h-[180px] w-full rounded-[5px] object-cover" />;
  if (p.media === "video") return <video controls preload="metadata" src={p.url} className="max-h-[200px] w-full rounded-[5px] bg-black" aria-label={t("Play {name}", { name: p.name })} />;
  return <span className="flex items-center gap-2 text-[13px]" style={{ color: C.ink }}><FileText size={22} style={{ color: C.red }} className="shrink-0" /><span dir="auto" className="min-w-0 flex-1 truncate">{p.name}</span><span dir="ltr" style={{ color: C.sub }}>{size(p.size)}</span></span>;
}

/** The rule's messages exactly as they leave: one WhatsApp bubble each. `side` out = ours (green, the end side), in = as the
 *  contact sees them (white, the start side). A media part shows its text + link, and under it what the link opens. */
export function ReplyBubbles({ parts, side = "out" }: { parts: RulePart[]; side?: "in" | "out" }) {
  const { t } = useWa();
  const texts = partMessages(parts, origin());
  return <>{parts.map((p, i) => (
    <div key={i} className={`flex ${side === "out" ? "justify-end" : ""}`}>
      <div className="max-w-[88%] rounded-[7.5px] px-[9px] py-[6px] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]" style={{ background: side === "out" ? C.out : "#fff", color: C.ink }}>
        <p dir="auto" className="whitespace-pre-wrap text-[14px] leading-[19px] [overflow-wrap:anywhere]"><Rich text={texts[i] ?? ""} /></p>
        {p.kind === "media" && <div className="mt-1.5 rounded-[5px] p-2" style={{ background: "rgba(11,20,26,0.05)" }}>
          <p className="mb-1 flex items-center gap-1 text-[11.5px]" style={{ color: C.sub }}><Info size={11} />{t(OPENS[p.media])}</p>
          <MediaPeek p={p} />
        </div>}
      </div>
    </div>
  ))}</>;
}

// ── The card of rows ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function RulesCard({ agent, rules, moves, toast, reload }: { agent: { id: number | null; name: string }; rules: Rule[]; /** The host's "next moves", if it has any. */ moves?: MoveOption[]; toast: ToastFn; reload: () => Promise<void> }) {
  const { t, api, brand } = useWa();
  const fmt = useFmt();
  const contact = brand.contactWord;
  const whenText = (w: RuleWhen) => whenLine(w, t, fmt, contact), replyText = (r: RuleReply) => replyLine(r, t);
  const [editing, setEditing] = useState<RuleDraft | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const mine = useMemo(() => rules.filter((r) => r.agentId === null || r.agentId === agent.id), [rules, agent.id]);

  async function toggle(r: Rule) {
    const on = !r.enabled;
    if (on && !(await askConfirm({ title: t("Turn “{name}” on?", { name: r.name }), tone: "neutral", confirm: t("Turn on"), cancel: t("Cancel"), body: t("From now on, when {when}, {who} replies with: {reply}.", { when: whenText(r.when), who: r.agentId === null ? t("every agent") : agent.name, reply: replyText(r.reply) }) }))) return;
    setBusy(r.id);
    try { await api({ action: "aiRuleToggle", id: r.id, on }); toast(on ? t("“{name}” is on", { name: r.name }) : t("“{name}” is off", { name: r.name })); await reload(); } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  async function remove(r: Rule) {
    if (!(await askConfirm({ title: t("Delete “{name}”?", { name: r.name }), body: t("The rule stops at once. Messages it already sent stay in the chats."), confirm: t("Delete rule"), cancel: t("Cancel") }))) return;
    setBusy(r.id);
    try { await api({ action: "aiRuleDelete", id: r.id }); toast(t("Rule deleted")); await reload(); } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(null); }
  }
  /** Moves one of this agent's rows; the other agents' rules keep their places in the overall order. */
  async function move(from: number, to: number) {
    if (from === to || to < 0 || to >= mine.length) return;
    const next = [...mine], [x] = next.splice(from, 1);
    next.splice(to, 0, x!);
    const queue = next.map((r) => r.id), ids = rules.map((r) => (r.agentId === null || r.agentId === agent.id ? queue.shift()! : r.id));
    try { await api({ action: "aiRuleOrder", ids }); await reload(); } catch (e) { toast((e as Error).message, "error"); }
  }
  const blank = (): RuleDraft => ({ agentId: agent.id, name: "", when: { kind: "asks", topic: "", examples: [] }, reply: { mode: "fixed", parts: [] }, once: true, handover: false, move: null });

  return (
    <Card title={t("Rules")} icon={ListChecks} id="ai-rules" right={agent.id !== null ? <Btn small kind="primary" icon={Plus} onClick={() => setEditing(blank())}>{t("Add a rule")}</Btn> : undefined}>
      <p className="mb-3 text-[13.5px] leading-snug" style={{ color: C.sub }}>{t("Your own replies for the questions you know. Checked from the top: the first rule that matches answers, the AI answers the rest.")}</p>
      {agent.id === null ? <Empty icon={ListChecks} title={t("Save the agent first")} text={t("Then add its rules: a voice note for a new {contact}, a video link when they ask how something works…", { contact })} />
        : mine.length === 0 ? <Empty icon={ListChecks} title={t("No rule yet")} text={t("Example: when a {contact} asks how something works, reply with your YouTube video.", { contact })} action={<Btn icon={Plus} onClick={() => setEditing(blank())}>{t("Add a rule")}</Btn>} />
        : <ul className="space-y-2">
          {mine.map((r, i) => { const Icon = r.reply.mode === "ai" ? Sparkles : partIcon(r.reply.parts[0]), langs = Object.keys(r.reply.variants ?? {});
            const actions = <><IconBtn icon={Pencil} label={t("Edit {name}", { name: r.name })} onClick={() => setEditing({ id: r.id, agentId: r.agentId, name: r.name, when: r.when, reply: r.reply, once: r.once, handover: r.handover, move: r.move })} />
              <IconBtn icon={Trash2} tone="red" label={t("Delete {name}", { name: r.name })} onClick={() => void remove(r)} /></>;
            return (
            <li key={r.id} onDragOver={(e) => { if (drag !== null) { e.preventDefault(); setOver(i); } }} onDrop={(e) => { e.preventDefault(); if (drag !== null) void move(drag, i); setDrag(null); setOver(null); }}
              className="rounded-xl bg-white p-3 transition-shadow" style={{ boxShadow: over === i && drag !== null && drag !== i ? `inset 0 0 0 1.5px ${C.green}` : `inset 0 0 0 1px ${C.line}`, opacity: r.enabled ? 1 : 0.72 }}>
             <div className="flex items-start gap-2.5 sm:gap-3">
              <span draggable onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => { setDrag(null); setOver(null); }} title={t("Drag to reorder")} aria-hidden
                className="mt-1 hidden shrink-0 cursor-grab active:cursor-grabbing sm:block" style={{ color: "#AEBAC1" }}><GripVertical size={18} /></span>
              <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-full" style={{ background: r.enabled ? C.chip : C.panel, color: r.enabled ? C.teal : C.sub }}><Icon size={17} /></span>
              <div className="min-w-0 flex-1">
                <p className="text-[14px] leading-[20px] [overflow-wrap:anywhere]" style={{ color: C.ink }}><b className="font-semibold">{t("When")}</b> <span dir="auto">{whenText(r.when)}</span> <span aria-hidden style={{ color: C.sub }}>{t.rtl ? "←" : "→"}</span> <b className="font-semibold">{t("Reply")}</b> <span dir="auto">{replyText(r.reply)}</span></p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px]" style={{ color: C.sub }}>
                  <span dir="auto" className="font-medium" style={{ color: C.icon }}>{r.name}</span>
                  {r.agentId === null && <Pill tone="info" icon={Users}>{t("All agents")}</Pill>}
                  <Pill tone="neutral" icon={Repeat}>{r.once ? t("Once per chat") : t("Every time")}</Pill>
                  {r.handover && <Pill tone="warn" icon={Handshake}>{t("Hands over")}</Pill>}
                  {langs.length > 0 && <Pill tone="neutral" icon={Languages}>{[t("main"), ...langs].join(" · ")}</Pill>}
                  <span>{r.uses ? t("Used {times} · last {when}", { times: fmt.plural(r.uses, "time"), when: fmt.when(r.lastUsedAt) }) : t("Not used yet")}</span>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Switch on={r.enabled} busy={busy === r.id} onChange={() => void toggle(r)} label={r.enabled ? t("Turn {name} off", { name: r.name }) : t("Turn {name} on", { name: r.name })} />
                <span className="hidden items-center sm:flex">{actions}</span>
              </div>
             </div>
             <div className="mt-1.5 flex items-center justify-end border-t pt-1.5 sm:hidden" style={{ borderColor: C.line }}>
               <IconBtn icon={ArrowUp} label={t("Move up")} disabled={i === 0} onClick={() => void move(i, i - 1)} /><IconBtn icon={ArrowDown} label={t("Move down")} disabled={i === mine.length - 1} onClick={() => void move(i, i + 1)} />{actions}
             </div>
            </li>
          ); })}
        </ul>}
      <p className="mt-3 flex items-start gap-2 text-[12.5px] leading-snug" style={{ color: C.sub }}><Info size={14} className="mt-px shrink-0" style={{ color: C.teal }} />
        <span>{t("Free messages leave as text only for now. A voice note, image, video or PDF reaches the {contact} as a link that opens it, not as a WhatsApp media bubble. A rule never writes to a number that asked to stop, and it waits for the same human-like pause as the AI.", { contact })}</span></p>
      {editing && <RuleEditor draft={editing} agent={agent} moves={moves ?? []} onClose={() => setEditing(null)} toast={toast} onSaved={async () => { setEditing(null); await reload(); }} />}
    </Card>
  );
}

// ── The drawer ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
function Words({ value, onChange, placeholder, label, max = 60 }: { value: string[]; onChange: (v: string[]) => void; placeholder: string; label: string; max?: number }) {
  const { t } = useWa();
  const [word, setWord] = useState("");
  const add = () => { const s = word.trim().slice(0, max); if (s.length >= 2 && !value.includes(s)) onChange([...value, s]); setWord(""); };
  return (
    <div>
      {value.length > 0 && <div className="mb-1.5 flex flex-wrap gap-1.5">{value.map((w) => (
        <span key={w} dir="auto" className="inline-flex min-h-7 items-center gap-1.5 rounded-full py-0.5 ps-2.5 pe-1 text-[13px]" style={{ background: C.chip, color: C.teal }}>{w}
          <button type="button" onClick={() => onChange(value.filter((x) => x !== w))} aria-label={t("Remove {name}", { name: w })} className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-full hover:bg-black/10"><X size={12} /></button></span>))}</div>}
      <div className="flex gap-2">
        <input dir="auto" value={word} onChange={(e) => setWord(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }} onBlur={add} maxLength={max} placeholder={placeholder} aria-label={label} className={inputCls} style={{ color: C.ink }} />
        <Btn icon={Plus} onClick={add} disabled={word.trim().length < 2}>{t("Add")}</Btn>
      </div>
    </div>
  );
}
function Choice<T extends string>({ items, value, onChange, label }: { items: readonly (readonly [T, string, string, LucideIcon])[]; value: T; onChange: (v: T) => void; label: string }) {
  const { t } = useWa();
  return (
    <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={label}>
      {items.map(([id, title, hint, Icon]) => { const on = value === id; return (
        <button key={id} type="button" role="radio" aria-checked={on} onClick={() => onChange(id)} className="cursor-pointer rounded-xl p-3 text-start" style={on ? { background: C.chip, boxShadow: `inset 0 0 0 1.5px ${C.green}` } : { background: "#fff", boxShadow: `inset 0 0 0 1px ${C.line}` }}>
          <span className="flex items-center gap-2 text-[13.5px] font-medium" style={{ color: on ? C.teal : C.ink }}><Icon size={16} className="shrink-0" />{t(title)}</span><span className="mt-0.5 block text-[12px] leading-snug" style={{ color: C.sub }}>{t(hint)}</span>
        </button>
      ); })}
    </div>
  );
}

/** Records a voice note with the browser's microphone, then uploads it. mp4 first: every phone plays it and WhatsApp takes it.
 *  `maxSeconds` stops the recording by itself at that length (the template form's voice-note header: two minutes). */
export function Recorder({ onDone, toast, maxSeconds, label, small }: { onDone: (p: Media) => void; toast: ToastFn; maxSeconds?: number; /** Already translated; default "Record". */ label?: string; small?: boolean }) {
  const { t } = useWa();
  const upload = useUpload();
  const [state, setState] = useState<"idle" | "rec" | "up">("idle");
  const [secs, setSecs] = useState(0);
  const rec = useRef<MediaRecorder | null>(null), started = useRef(0);
  useEffect(() => {
    if (state !== "rec") return;
    const tick = setInterval(() => { const s = Math.round((Date.now() - started.current) / 1000); setSecs(s); if (maxSeconds && s >= maxSeconds && rec.current?.state === "recording") rec.current.stop(); }, 250);
    return () => clearInterval(tick);
  }, [state, maxSeconds]);
  useEffect(() => () => { try { rec.current?.stream.getTracks().forEach((track) => track.stop()); } catch { /* already stopped */ } }, []);
  async function start() {
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return toast(t("This browser can't record. Upload an audio file instead."), "error");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ["audio/mp4", "audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/webm"].find((x) => MediaRecorder.isTypeSupported(x));
      const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined), chunks: Blob[] = [];
      r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      r.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        const seconds = Math.max(1, Math.round((Date.now() - started.current) / 1000)), mime = (r.mimeType || type || "audio/webm").split(";")[0]!;
        setState("up");
        try { const p = await upload(new File([new Blob(chunks, { type: mime })], `voice-note.${mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm"}`, { type: mime })); onDone({ ...p, seconds }); }
        catch (e) { toast((e as Error).message, "error"); } finally { setState("idle"); setSecs(0); }
      };
      rec.current = r; started.current = Date.now(); setSecs(0); r.start(); setState("rec");
    } catch { toast(t("The microphone isn't allowed. Allow it for this page, or upload an audio file."), "error"); }
  }
  if (state === "rec") return <Btn kind="danger" small={small} icon={Square} onClick={() => rec.current?.stop()}>{t("Stop")} · <span dir="ltr">{clock(secs)}{maxSeconds ? ` / ${clock(maxSeconds)}` : ""}</span></Btn>;
  return <Btn small={small} icon={Mic} busy={state === "up"} onClick={() => void start()}>{state === "up" ? t("Saving…") : label ?? t("Record")}</Btn>;
}

function PartEditor({ p, onChange, toast }: { p: RulePart; onChange: (p: RulePart) => void; toast: ToastFn }) {
  const { t, api, brand } = useWa();
  const upload = useUpload();
  const [busy, setBusy] = useState(false), [hot, setHot] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const yt = p.kind === "link" ? youtubeId(p.url) : null;
  // A YouTube link shows its title and picture (asked from YouTube by the server).
  useEffect(() => {
    if (p.kind !== "link" || !yt || p.title) return;
    let live = true;
    void api<{ title: string | null }>({ action: "aiLink", url: p.url }).then((j) => { if (live && j.title) onChange({ ...p, title: j.title }); }).catch(() => {});
    return () => { live = false; };
  }, [yt]); // eslint-disable-line react-hooks/exhaustive-deps
  async function take(f: File | undefined | null) {
    if (!f || p.kind !== "media") return;
    setBusy(true);
    try {
      const up = await upload(f);
      if (up.media !== p.media) { toast(t("That file is {got}, not {wanted}. Pick another file, or remove this message and add the right kind.", { got: t(A_KIND[up.media]), wanted: t(A_KIND[p.media]) }), "error"); return; }
      onChange({ ...up, caption: p.caption });
    } catch (e) { toast((e as Error).message, "error"); } finally { setBusy(false); if (file.current) file.current.value = ""; }
  }
  if (p.kind === "text") return (
    <Field label={t("Text")} right={<span style={p.text.length > MESSAGE_MAX ? { color: C.red, fontWeight: 600 } : undefined}>{p.text.length}/{MESSAGE_MAX}</span>}>
      <textarea dir="auto" value={p.text} onChange={(e) => onChange({ ...p, text: e.target.value })} rows={3} aria-label={t("Text")} placeholder={t("What the {contact} reads", { contact: brand.contactWord })}
        className="w-full resize-y rounded-lg bg-white px-3 py-2 text-[14px] leading-[20px] outline-none shadow-[inset_0_0_0_1px_#DDE2E5] placeholder:text-[#8696A0] focus:shadow-[inset_0_0_0_1.5px_#00A884]" style={{ color: C.ink }} />
    </Field>
  );
  if (p.kind === "link") return (
    <div className="space-y-3">
      <Field label={t("Link")} hint={yt ? undefined : t("A YouTube link shows its picture and title here.")}>
        <input dir="ltr" value={p.url} onChange={(e) => onChange({ kind: "link", url: e.target.value.trim(), text: p.text })} placeholder="https://youtu.be/…" aria-label={t("Link")} inputMode="url" className={inputCls} style={{ color: C.ink }} />
      </Field>
      {yt && <div className="flex items-center gap-3 rounded-lg bg-white p-2" style={{ boxShadow: `inset 0 0 0 1px ${C.line}` }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`https://i.ytimg.com/vi/${yt}/mqdefault.jpg`} alt="" className="h-[54px] w-[96px] shrink-0 rounded object-cover" style={{ background: C.panel }} />
        <span className="min-w-0 flex-1"><span dir="auto" className="line-clamp-2 text-[13.5px] font-medium" style={{ color: C.ink }}>{p.title || t("YouTube video")}</span><span dir="ltr" className="block text-[12px]" style={{ color: C.sub }}>youtube.com</span></span>
      </div>}
      <Field label={t("A short line before the link")} hint={t("Optional.")}>
        <input dir="auto" value={p.text} onChange={(e) => onChange({ ...p, text: e.target.value })} maxLength={600} placeholder={t("Here is the video, step by step 👇")} aria-label={t("A short line before the link")} className={inputCls} style={{ color: C.ink }} />
      </Field>
    </div>
  );
  const Icon = MEDIA_ICON[p.media];
  return (
    <div className="space-y-3">
      <input ref={file} type="file" accept={ACCEPT[p.media]} className="hidden" onChange={(e) => void take(e.target.files?.[0])} aria-label={t(CHOOSE[p.media])} />
      {p.url ? (
        <div className="rounded-lg bg-white p-2.5" style={{ boxShadow: `inset 0 0 0 1px ${C.line}` }}>
          <MediaPeek p={p} />
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px]" style={{ color: C.sub }}>
            <span dir="auto" className="min-w-0 flex-1 truncate">{p.name} · {size(p.size)}{p.seconds ? ` · ${clock(p.seconds)}` : ""}</span>
            <Btn small icon={Upload} busy={busy} onClick={() => file.current?.click()}>{t("Replace")}</Btn>
          </div>
        </div>
      ) : (
        <div onDragOver={(e) => { e.preventDefault(); setHot(true); }} onDragLeave={() => setHot(false)} onDrop={(e) => { e.preventDefault(); setHot(false); void take(e.dataTransfer.files?.[0]); }}
          className="flex flex-col items-center gap-2 rounded-xl px-4 py-5 text-center" style={{ background: hot ? C.chip : "#fff", boxShadow: `inset 0 0 0 1.5px ${hot ? C.green : "#C9D2D7"}`, borderRadius: 12 }}>
          <Icon size={24} style={{ color: C.teal }} />
          <p className="text-[13.5px]" style={{ color: C.ink }}>{t(DROP[p.media])}</p>
          <p className="text-[12px]" style={{ color: C.sub }}>{t(MEDIA_HINT[p.media])}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Btn icon={Upload} busy={busy} onClick={() => file.current?.click()}>{t("Choose a file")}</Btn>
            {p.media === "voice" && <Recorder toast={toast} onDone={(up) => onChange({ ...up, caption: p.caption })} />}
          </div>
        </div>
      )}
      <Field label={t("A line with it")} hint={t("Optional. It is sent above the link.")}>
        <input dir="auto" value={p.caption} onChange={(e) => onChange({ ...p, caption: e.target.value })} maxLength={700} placeholder={p.media === "voice" ? t("A quick voice note for you 🎧") : ""} aria-label={t("A line with it")} className={inputCls} style={{ color: C.ink }} />
      </Field>
    </div>
  );
}

const ADD: readonly (readonly [string, string, LucideIcon, () => RulePart])[] = [
  ["text", "Text", MessageSquare, () => ({ kind: "text", text: "" })], ["link", "Link", Link2, () => ({ kind: "link", url: "", text: "" })],
  ...(["voice", "image", "video", "file"] as const).map((m) => [m, MEDIA_LABEL[m], MEDIA_ICON[m], (): RulePart => ({ kind: "media", media: m, url: "", name: "", mime: "", size: 0, caption: "" })] as const),
];
function PartsEditor({ parts, onChange, toast }: { parts: RulePart[]; onChange: (p: RulePart[]) => void; toast: ToastFn }) {
  const { t } = useWa();
  const swap = (i: number, j: number) => { const n = [...parts]; [n[i], n[j]] = [n[j]!, n[i]!]; onChange(n); };
  return (
    <div className="space-y-2.5">
      {parts.map((p, i) => { const Icon = partIcon(p); return (
        <div key={i} className="rounded-xl p-3" style={{ background: C.panel }}>
          <div className="mb-2 flex items-center gap-2">
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-white text-[12px] font-semibold tabular-nums" style={{ color: C.teal }}>{i + 1}</span>
            <Icon size={15} style={{ color: C.icon }} /><span className="flex-1 text-[13px] font-medium" style={{ color: C.ink }}>{p.kind === "text" ? t("Text") : p.kind === "link" ? t("Link") : t(MEDIA_LABEL[p.media])}</span>
            {parts.length > 1 && <><IconBtn icon={ArrowUp} label={t("Send it earlier")} disabled={i === 0} onClick={() => swap(i, i - 1)} /><IconBtn icon={ArrowDown} label={t("Send it later")} disabled={i === parts.length - 1} onClick={() => swap(i, i + 1)} /></>}
            <IconBtn icon={Trash2} tone="red" label={t("Remove this message")} onClick={() => onChange(parts.filter((_, j) => j !== i))} />
          </div>
          <PartEditor p={p} toast={toast} onChange={(n) => onChange(parts.map((x, j) => (j === i ? n : x)))} />
        </div>
      ); })}
      {parts.length < 6 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12.5px]" style={{ color: C.sub }}>{parts.length ? t("Then send") : t("Send")}</span>
          {ADD.map(([id, label, Icon, make]) => <button key={id} type="button" onClick={() => onChange([...parts, make()])} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-white px-3 text-[13px]" style={{ color: C.teal, boxShadow: `inset 0 0 0 1px ${C.line}` }}><Icon size={14} />{t(label)}</button>)}
        </div>
      )}
    </div>
  );
}

const WHEN_KINDS = [["asks", "They ask about…", "The AI decides, in any language or wording.", Sparkles], ["contains", "Message contains words", "Exact words or phrases you list.", Search], ["event", "An event", "A new number, a new sign-up, a new store.", Zap]] as const;
const EVENTS = [{ value: "first_message", label: "A new number writes for the first time" }, { value: "signed_up", label: "They signed up in the last … days" }, { value: "store_created", label: "They created a store in the last … days" }];
const filled = (p: RulePart) => (p.kind === "text" ? p.text.trim().length > 0 : p.kind === "link" ? p.url.trim().length > 0 : p.url.length > 0);

function RuleEditor({ draft, agent, moves, onClose, onSaved, toast }: { draft: RuleDraft; agent: { id: number | null; name: string }; moves: MoveOption[]; onClose: () => void; onSaved: () => Promise<void>; toast: ToastFn }) {
  const { t, api, brand } = useWa();
  const { languageName } = useFmt();
  const contact = brand.contactWord;
  const [d, setD] = useState<RuleDraft>(draft);
  const [lang, setLang] = useState<string>("main");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (patch: Partial<RuleDraft>) => { setErr(null); setD((x) => ({ ...x, ...patch })); };
  const setWhen = (w: RuleWhen) => set({ when: w });
  const group = d.when.kind === "asks" || d.when.kind === "contains" ? d.when.kind : "event";
  const variants = d.reply.variants ?? {}, langs = Object.keys(variants);
  const parts = lang === "main" ? d.reply.parts : variants[lang] ?? [];
  const setParts = (p: RulePart[]) => set({ reply: lang === "main" ? { ...d.reply, parts: p } : { ...d.reply, variants: { ...variants, [lang]: p } } });
  const dirty = JSON.stringify(d) !== JSON.stringify(draft);
  const shown = parts.filter(filled);

  async function save() {
    setBusy(true); setErr(null);
    try {
      const v = Object.fromEntries(Object.entries(variants).map(([k, p]) => [k, p.filter(filled)]).filter(([, p]) => (p as RulePart[]).length));
      await api({ action: "aiRuleSave", ...d, reply: { mode: d.reply.mode, parts: d.reply.parts.filter(filled), variants: v } });
      toast(draft.id ? t("Rule saved") : t("Rule saved, switched off. Turn it on from its row when it's ready."));
      await onSaved();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  async function close() { if (!dirty || (await askConfirm({ title: t("Leave without saving?"), body: t("The changes to this rule will be lost."), confirm: t("Leave"), cancel: t("Cancel"), tone: "neutral" }))) onClose(); }

  return (
    <Drawer title={draft.id ? t("Edit the rule") : t("Add a rule")} icon={ListChecks} onClose={() => void close()} width={680} locked={busy}
      footer={<>{err && <p role="alert" className="me-auto flex min-w-0 flex-1 items-start gap-1.5 text-[13px]" style={{ color: C.red }}><AlertCircle size={15} className="mt-px shrink-0" />{err}</p>}<Btn icon={X} onClick={() => void close()}>{t("Cancel")}</Btn><Btn kind="primary" icon={Save} busy={busy} onClick={() => void save()}>{t("Save rule")}</Btn></>}>
      <div className="space-y-4">
        <Card>
          <Field label={t("Name")} hint={t("For you: it shows on the row and on the messages it sends in Chats.")}>
            <input dir="auto" value={d.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} placeholder={t("Delivery times")} aria-label={t("Rule name")} className={inputCls} style={{ color: C.ink }} />
          </Field>
        </Card>

        <Card title={t("When")} icon={Zap}>
          <Choice label={t("When")} items={WHEN_KINDS} value={group} onChange={(g) => setWhen(g === "asks" ? { kind: "asks", topic: "", examples: [] } : g === "contains" ? { kind: "contains", words: [] } : { kind: "first_message" })} />
          <div className="mt-3 space-y-3">
            {d.when.kind === "asks" && <>
              <Field label={t("They ask about")} hint={t("In plain words. The AI recognises it in Arabic, French, English… whatever the wording.")}>
                <input dir="auto" value={d.when.topic} onChange={(e) => setWhen({ ...(d.when as Extract<RuleWhen, { kind: "asks" }>), topic: e.target.value })} maxLength={200} placeholder={t("delivery times (how long an order takes, where it is)")} aria-label={t("They ask about")} className={inputCls} style={{ color: C.ink }} />
              </Field>
              <Field label={t("Ways they may write it")} hint={t("Optional, any language. Examples help the AI; it doesn't need the exact words.")}>
                <Words label={t("An example")} max={160} placeholder={t("When does my order arrive?")} value={d.when.examples} onChange={(v) => setWhen({ ...(d.when as Extract<RuleWhen, { kind: "asks" }>), examples: v.slice(0, 8) })} />
              </Field>
            </>}
            {d.when.kind === "contains" && (
              <Field label={t("Words or phrases")} hint={t("Any language, upper or lower case. A Latin word matches whole (“pix” doesn't match “pixel”); an Arabic one also matches with a prefix (وبالبكسل).")}>
                <Words label={t("A word or phrase")} placeholder={t("delivery")} value={d.when.words} onChange={(v) => setWhen({ kind: "contains", words: v.slice(0, 30) })} />
              </Field>
            )}
            {group === "event" && <>
              <div className="flex flex-wrap items-center gap-2">
                <Select value={d.when.kind} onChange={(k) => setWhen(k === "first_message" ? { kind: "first_message" } : { kind: k as "signed_up" | "store_created", days: "days" in d.when ? d.when.days : 7 })} options={EVENTS.map((e) => ({ value: e.value, label: t(e.label), icon: <Zap size={14} /> }))} aria-label={t("Which event")} searchable={false} className={`${selectCls} min-w-[240px] flex-1`} />
                {"days" in d.when && <Num label={t("Days")} suffix={t("days")} min={1} max={90} value={d.when.days} onChange={(v) => setWhen({ ...(d.when as Extract<RuleWhen, { kind: "signed_up" }>), days: v ?? 7 })} className="w-32" />}
              </div>
              <p className="flex items-start gap-2 rounded-lg px-3 py-2.5 text-[12.5px] leading-snug" style={{ background: C.panel, color: C.sub }}><Info size={14} className="mt-px shrink-0" style={{ color: C.teal }} />
                <span>{t("It is checked when they write to us. WhatsApp lets a business send a voice note or any free message only in the 24 hours after the person's own message, so nothing can leave before they write. To reach a new {contact} first, use Templates › Automations (a template can carry an image, a video or a PDF, never a voice note).", { contact })}</span></p>
            </>}
          </div>
        </Card>

        <Card title={t("Reply")} icon={MessageSquare}>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("How it replies")}>
            {([["fixed", "Send exactly this", "Your messages are the whole answer.", MessageSquare], ["ai", "Let the AI answer, and always add this", "The AI writes; your link or file follows.", Sparkles]] as const).map(([id, title, hint, Icon]) => { const on = d.reply.mode === id; return (
              <button key={id} type="button" role="radio" aria-checked={on} onClick={() => set({ reply: { ...d.reply, mode: id } })} className="cursor-pointer rounded-xl p-3 text-start" style={on ? { background: C.chip, boxShadow: `inset 0 0 0 1.5px ${C.green}` } : { background: "#fff", boxShadow: `inset 0 0 0 1px ${C.line}` }}>
                <span className="flex items-center gap-2 text-[13.5px] font-medium" style={{ color: on ? C.teal : C.ink }}><Icon size={16} className="shrink-0" />{t(title)}</span><span className="mt-0.5 block text-[12px] leading-snug" style={{ color: C.sub }}>{t(hint)}</span>
              </button>
            ); })}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-1.5" role="tablist" aria-label={t("Language of the reply")}>
            {["main", ...langs].map((l) => { const on = lang === l; return (
              <span key={l} className="inline-flex h-8 items-center rounded-full text-[13px]" style={on ? { background: C.chip, color: C.teal, boxShadow: `inset 0 0 0 1.5px ${C.green}` } : { background: "#fff", color: C.sub, boxShadow: `inset 0 0 0 1px ${C.line}` }}>
                <button type="button" role="tab" aria-selected={on} onClick={() => setLang(l)} className="flex h-full cursor-pointer items-center gap-1.5 ps-3 pe-2">{l === "main" ? <><MessageSquare size={13} />{t("Main reply")}</> : <><Flag code={LANG_FLAG[l]} size={15} />{languageName(l)}</>}</button>
                {l !== "main" && <button type="button" onClick={() => { const { [l]: _gone, ...rest } = variants; void _gone; set({ reply: { ...d.reply, variants: rest } }); setLang("main"); }} aria-label={t("Remove the {language} reply", { language: languageName(l) })} className="me-1 grid size-5 cursor-pointer place-items-center rounded-full hover:bg-black/10"><X size={12} /></button>}
              </span>
            ); })}
            {langs.length < 6 && <Select value={null} placeholder={t("Add a language")} aria-label={t("Add a language")} className={`${selectCls} !h-8 w-44 text-[13px]`} searchable={false}
              options={LANGS.filter((l) => !langs.includes(l)).map((l) => ({ value: l, label: languageName(l), icon: <Flag code={LANG_FLAG[l]} /> }))} onChange={(l) => { set({ reply: { ...d.reply, variants: { ...variants, [l]: [] } } }); setLang(l); }} />}
          </div>
          <p className="mb-3 mt-1.5 text-[12.5px] leading-snug" style={{ color: C.sub }}>{lang === "main" ? (langs.length ? t("Sent in every language that has no reply of its own.") : t("Add a language to send, for example, an Arabic voice note to Arabic chats and an English one to the others.")) : t("Sent when they write in {language}.", { language: languageName(lang) })}</p>
          <PartsEditor parts={parts} onChange={setParts} toast={toast} />
        </Card>

        <Card title={t("What the {contact} gets", { contact })} icon={Play}>
          <div className="space-y-1.5 rounded-lg px-3 py-3" style={{ backgroundColor: C.wall, backgroundImage: "radial-gradient(rgba(11,20,26,0.045) 1px, transparent 1px)", backgroundSize: "18px 18px" }}>
            {d.reply.mode === "ai" && <div className="flex"><p className="max-w-[88%] rounded-[7.5px] bg-white px-[9px] py-[6px] text-[13.5px] italic leading-[19px] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]" style={{ color: C.sub }}><Sparkles size={12} className="me-1 inline -translate-y-px" />{t("The AI's own answer to their question comes first.")}</p></div>}
            {shown.length ? <ReplyBubbles parts={shown} side="in" /> : <p className="mx-auto w-fit rounded-lg px-3 py-1.5 text-center text-[12.5px]" style={{ background: "#FFEECD", color: C.icon }}>{t("Add a message to see it here.")}</p>}
          </div>
          {shown.some((p) => p.kind === "media") && <div className="mt-3"><Banner tone="warn" icon={AlertCircle} title={t("Sent as a link, not as a WhatsApp media bubble")}>{t("Only text can be sent for now. The {contact} taps the link and the file opens. The same rule sends real media the day the connection can.", { contact })}</Banner></div>}
        </Card>

        <Card title={t("Options")} icon={ListChecks}>
          <div className="space-y-4">
            <Field label={t("How often")}>
              <Chips label={t("How often")} value={d.once ? "once" : "every"} onChange={(v) => set({ once: v === "once" })} items={[{ id: "once", label: t("Once per chat"), icon: Repeat }, { id: "every", label: t("Every time it matches"), icon: Repeat }]} />
            </Field>
            <label className="flex items-start gap-3">
              <Switch on={d.handover} onChange={(v) => set({ handover: v })} label={t("Also hand over to the team")} />
              <span><span className="block text-[14px]" style={{ color: C.ink }}>{t("Also hand over to the team")}</span><span className="block text-[12.5px] leading-snug" style={{ color: C.sub }}>{t("After the reply the team is emailed and the AI stays out of that chat until a teammate answers.")}</span></span>
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t("Who follows it")}>
                <Select value={d.agentId === null ? "all" : "one"} onChange={(v) => set({ agentId: v === "all" ? null : agent.id })} aria-label={t("Who follows it")} searchable={false} className={`${selectCls} w-full`}
                  options={[{ value: "one", label: t("Only {name}", { name: agent.name }), icon: <Sparkles size={14} /> }, { value: "all", label: t("All agents"), hint: t("Every country"), icon: <Users size={14} /> }]} />
              </Field>
              {moves.length > 0 && (
                <Field label={t("Use it for a next move")} hint={t("Its link or file is then offered with that step in the chat's side panel, and given to the AI for it.")}>
                  <Select value={d.move ?? "none"} onChange={(v) => set({ move: v === "none" ? null : v })} aria-label={t("Next move")} className={`${selectCls} w-full`}
                    options={[{ value: "none", label: t("No next move"), icon: <X size={14} /> }, ...moves.map((m) => ({ value: m.key, label: t(m.title), icon: <Compass size={14} /> }))]} />
                </Field>
              )}
            </div>
            <p className="flex items-start gap-2 text-[12.5px] leading-snug" style={{ color: C.sub }}><Info size={14} className="mt-px shrink-0" style={{ color: C.teal }} />
              <span>{t("If the answer can't leave within WhatsApp's 24 hours after their message, nothing is sent: the chat is left to the team, who are alerted.")}</span></p>
          </div>
        </Card>
      </div>
    </Drawer>
  );
}
