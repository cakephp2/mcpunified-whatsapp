"use client";
// Templates › New template › Header › "A voice note (plays as a video)". WhatsApp takes text, an image, a video or a PDF as a
// template header, never a sound file. So the person uploads or records the voice (the same uploader and recorder as the reply
// rules), picks the picture people see while it plays (the brand card, or their own image), and the server makes the MP4.
// The video shows in the WhatsApp preview with its length and size, and its public link becomes the template's sample.
// Nothing here goes to WhatsApp: that is the form's Submit button.
import { useEffect, useRef, useState, type Dispatch, type DragEvent, type SetStateAction } from "react";
import { AlertCircle, AlertTriangle, AudioLines, Check, CircleCheck, Eye, ImageIcon, Info, Languages, Loader2, Mic, RefreshCw, Upload, type LucideIcon } from "lucide-react";
import { VOICE, cardLine, cardLineProblem, voiceSig, type TplDraft, type VoiceHeader } from "../core/templateRules.ts";
import { Recorder } from "./AgentRules";
import { useWa } from "./config";
import { Btn, C, Field, IconBtn, TONE, fileSize, inputCls, mmss, ownFile, type ToastFn } from "./ui";

type Made = { url: string; link: string; poster: string; size: number; seconds: number; width: number; height: number };
const voiceOf = (d: TplDraft) => (d.header.format === "VIDEO" ? d.header.voice : undefined);
/** Everything the video needs is there: the voice, and a picture the server can draw. */
const complete = (v: VoiceHeader) => !!v.audio && (v.picture.kind === "image" ? !!v.picture.url : !cardLineProblem(v.picture.line));

export type VoiceVideoState = { /** The server is making it now. */ making: boolean; /** Why it couldn't be made, as a sentence. */ failed: string | null; /** Makes it again. */ again: () => void };
/** Makes the video of every voice-note header in the form, by itself: a moment after the voice or the picture changed (so typing
 *  the card's line doesn't make one per letter), once per voice + picture even when both languages share them. */
export function useVoiceVideos(drafts: TplDraft[], setDrafts: Dispatch<SetStateAction<TplDraft[]>>): (v: VoiceHeader) => VoiceVideoState {
  const { api } = useWa();
  const [making, setMaking] = useState<string[]>([]);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const latest = useRef(drafts), flying = useRef(new Set<string>());
  latest.current = drafts;
  const wanted = [...new Set(drafts.flatMap((d) => { const v = voiceOf(d); return v && complete(v) && v.video?.of !== voiceSig(v) ? [voiceSig(v)] : []; }))].join("\n");

  useEffect(() => {
    const todo = wanted.split("\n").filter((sig) => sig && !flying.current.has(sig) && !failed[sig]);
    if (!todo.length) return;
    const t = setTimeout(() => { for (const sig of todo) void make(sig); }, 800);
    return () => clearTimeout(t);
  }, [wanted, failed]); // eslint-disable-line react-hooks/exhaustive-deps

  async function make(sig: string) {
    const v = latest.current.map(voiceOf).find((x) => x && voiceSig(x) === sig);
    if (!v?.audio || flying.current.has(sig)) return;
    flying.current.add(sig); setMaking((m) => [...m, sig]);
    try {
      const j = await api<{ video: Made }>({ action: "voiceVideo", voice: v.audio.url, picture: v.picture.kind === "card" ? { kind: "card", line: cardLine(v.picture.line) } : { kind: "image", url: v.picture.url } });
      const video = { url: j.video.url, poster: j.video.poster, size: j.video.size, seconds: j.video.seconds, width: j.video.width, height: j.video.height, of: sig };
      // Every version still made of this voice and this picture gets it; one that changed meanwhile waits for its own.
      setDrafts((all) => all.map((d) => { const x = voiceOf(d); return x && voiceSig(x) === sig ? { ...d, header: { ...d.header, mediaUrl: j.video.link, voice: { ...x, video } } } : d; }));
    } catch (e) { setFailed((f) => ({ ...f, [sig]: (e as Error).message })); }
    finally { flying.current.delete(sig); setMaking((m) => m.filter((s) => s !== sig)); }
  }

  return (v) => {
    const sig = voiceSig(v);
    return {
      making: making.includes(sig) || (complete(v) && v.video?.of !== sig && !failed[sig]), failed: failed[sig] ?? null,
      again: () => {
        setFailed((f) => { const { [sig]: _gone, ...rest } = f; return rest; });
        setDrafts((all) => all.map((d) => { const x = voiceOf(d); return x && voiceSig(x) === sig && x.video ? { ...d, header: { ...d.header, mediaUrl: "", voice: { ...x, video: null } } } : d; }));
      },
    };
  };
}

const PICTURES: readonly (readonly ["card" | "image", string, string, LucideIcon])[] = [
  ["card", "Brand card", "The {brand} mark on the brand color, with the voice drawn as bars.", AudioLines],
  ["image", "Your own image", "A .jpg or .png you upload. It is shown whole.", ImageIcon],
];
const zone = (hot: boolean) => ({ background: hot ? C.chip : "#fff", boxShadow: `inset 0 0 0 1.5px ${hot ? C.green : "#C9D2D7"}` });

export function VoiceHeaderEditor({ value, onChange, video, error, warn, sameAs, toast }: {
  value: VoiceHeader; /** Changes the header from what it is at that moment (an upload may finish after other edits). */ onChange: (change: (v: VoiceHeader) => VoiceHeader) => void;
  video: VoiceVideoState; error?: string | null; warn?: string; /** The other language whose voice note this still is. */ sameAs?: string | null; toast: ToastFn;
}) {
  const { t, upload, brand } = useWa();
  const [busy, setBusy] = useState<"voice" | "image" | null>(null), [hot, setHot] = useState<"voice" | "image" | null>(null);
  const voiceFile = useRef<HTMLInputElement>(null), imageFile = useRef<HTMLInputElement>(null);
  // What the other picture choice held, so going back and forth loses nothing.
  const kept = useRef<{ line: string; image: { url: string; name: string } | null }>({ line: "", image: null });
  const pic = value.picture, line = pic.kind === "card" ? pic.line : kept.current.line;
  const ready = !!value.video && value.video.of === voiceSig(value), lineProblem = pic.kind === "card" ? cardLineProblem(pic.line) : null;

  async function take(kind: "voice" | "image", f: File | null | undefined) {
    if (!f) return;
    setBusy(kind);
    try {
      const up = await upload<{ url?: string; media?: string; size?: number; name?: string }>(f, f.name);
      if (!up.url || !up.media) throw new Error(t("The upload didn't work. Try again."));
      if (up.media !== kind) return toast(kind === "voice" ? t("That file isn't a sound. Use an .m4a, .mp3, .ogg or .opus file, or record the voice note here.") : t("That file isn't a picture. Use a .jpg or .png."), "error");
      const url = up.url, name = up.name ?? f.name, size = up.size ?? f.size;
      onChange((v) => (kind === "voice" ? { ...v, audio: { url, name, size } } : { ...v, picture: { kind: "image", url, name } }));
    } catch (e) { toast((e as Error).message, "error"); }
    finally { setBusy(null); if (voiceFile.current) voiceFile.current.value = ""; if (imageFile.current) imageFile.current.value = ""; }
  }
  function choose(kind: "card" | "image") {
    if (kind === pic.kind) return;
    if (pic.kind === "card") kept.current.line = pic.line; else kept.current.image = pic.url ? { url: pic.url, name: pic.name } : null;
    onChange((v) => ({ ...v, picture: kind === "card" ? { kind: "card", line: kept.current.line } : { kind: "image", url: kept.current.image?.url ?? "", name: kept.current.image?.name ?? "" } }));
  }
  const drop = (kind: "voice" | "image") => ({
    onDragOver: (e: DragEvent) => { e.preventDefault(); setHot(kind); }, onDragLeave: () => setHot(null),
    onDrop: (e: DragEvent) => { e.preventDefault(); setHot(null); void take(kind, e.dataTransfer.files?.[0]); },
  });

  return (
    <div className="mt-3 space-y-4">
      <input ref={voiceFile} type="file" accept=".ogg,.oga,.opus,.mp3,.m4a,.aac,audio/*" className="hidden" onChange={(e) => void take("voice", e.target.files?.[0])} aria-label={t("Choose the voice note")} />
      <input ref={imageFile} type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png" className="hidden" onChange={(e) => void take("image", e.target.files?.[0])} aria-label={t("Choose the picture")} />

      <Field label={t("The voice note")} error={error ? t(error) : error} hint={t("Two minutes at most. Under a minute is heard to the end.")}>
        {value.audio ? (
          <div className="rounded-lg bg-white p-2.5" style={{ boxShadow: `inset 0 0 0 1px ${C.line}` }}>
            <audio controls preload="metadata" src={ownFile(value.audio.url) ?? undefined} className="h-10 w-full" aria-label={t("Play {name}", { name: value.audio.name })} />
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px]" style={{ color: C.sub }}>
              <span className="min-w-[120px] flex-1 truncate"><bdi>{value.audio.name}</bdi> · <span dir="ltr">{fileSize(value.audio.size)}</span></span>
              <span className="flex flex-wrap items-center gap-2">
                <Btn small icon={Upload} busy={busy === "voice"} onClick={() => voiceFile.current?.click()}>{t("Replace")}</Btn>
                <Recorder small toast={toast} maxSeconds={VOICE.maxSeconds} label={t("Record again")} onDone={(up) => onChange((v) => ({ ...v, audio: { url: up.url, name: up.name, size: up.size } }))} />
              </span>
            </div>
          </div>
        ) : (
          <div {...drop("voice")} className="flex flex-col items-center gap-2 rounded-xl px-4 py-5 text-center" style={zone(hot === "voice")}>
            <Mic size={24} style={{ color: C.teal }} />
            <p className="text-[13.5px]" style={{ color: C.ink }}>{t("Drop the voice note here")}</p>
            <p className="text-[12px]" style={{ color: C.sub }}>{t(".m4a, .mp3, .ogg or .opus (a voice note saved from WhatsApp works)")}</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Btn icon={Upload} busy={busy === "voice"} onClick={() => voiceFile.current?.click()}>{t("Choose a file")}</Btn>
              <Recorder toast={toast} maxSeconds={VOICE.maxSeconds} onDone={(up) => onChange((v) => ({ ...v, audio: { url: up.url, name: up.name, size: up.size } }))} />
            </div>
          </div>
        )}
      </Field>
      {sameAs && value.audio && (
        <p className="flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px] leading-snug" style={{ background: TONE.info.bg, color: TONE.info.ink }}>
          <Languages size={14} className="mt-0.5 shrink-0" />{t("This is still the {language} version's voice note. Record or upload this language's own, or keep it for both.", { language: sameAs })}
        </p>
      )}

      <div>
        <p className="mb-1.5 text-[13px] font-medium" style={{ color: C.ink }}>{t("The picture people see while it plays")}</p>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("Picture")}>
          {PICTURES.map(([id, title, what, Icon]) => { const on = pic.kind === id; return (
            <button key={id} type="button" role="radio" aria-checked={on} onClick={() => choose(id)} className="cursor-pointer rounded-xl p-3 text-start transition"
              style={on ? { background: C.chip, boxShadow: `inset 0 0 0 1.5px ${C.green}` } : { background: "#fff", boxShadow: `inset 0 0 0 1px ${C.line}` }}>
              <span className="flex items-center gap-2 text-[14px] font-medium" style={{ color: on ? C.teal : C.ink }}><Icon size={16} />{t(title)}{on && <Check size={15} className="ms-auto" />}</span>
              <span className="mt-1 block text-[12.5px] leading-snug" style={{ color: C.sub }}>{t(what, { brand: brand.name })}</span>
            </button>
          ); })}
        </div>
        {pic.kind === "card" ? (
          <div className="mt-3">
            <Field label={t("A short line on the card")} right={`${line.length}/${VOICE.line}`} error={lineProblem ? t(lineProblem) : lineProblem} hint={t("Optional. Latin or Arabic letters; emoji are left out.")}>
              <input dir="auto" value={line} maxLength={VOICE.line} onChange={(e) => { const text = e.target.value; onChange((v) => ({ ...v, picture: { kind: "card", line: text } })); }}
                placeholder={t("A voice note from your account manager")} aria-label={t("A short line on the card")} className={inputCls} style={{ color: C.ink }} />
            </Field>
          </div>
        ) : pic.url ? (
          <div className="mt-3 flex items-center gap-3 rounded-lg bg-white p-2.5" style={{ boxShadow: `inset 0 0 0 1px ${C.line}` }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={ownFile(pic.url) ?? undefined} alt="" className="h-[54px] w-[96px] shrink-0 rounded object-cover" style={{ background: C.panel }} />
            <span className="min-w-0 flex-1 truncate text-[12.5px]" style={{ color: C.sub }}>{pic.name || t("Your image")}</span>
            <Btn small icon={Upload} busy={busy === "image"} onClick={() => imageFile.current?.click()}>{t("Replace")}</Btn>
          </div>
        ) : (
          <div {...drop("image")} className="mt-3 flex flex-col items-center gap-2 rounded-xl px-4 py-5 text-center" style={zone(hot === "image")}>
            <ImageIcon size={24} style={{ color: C.teal }} />
            <p className="text-[13.5px]" style={{ color: C.ink }}>{t("Drop the picture here")}</p>
            <p className="text-[12px]" style={{ color: C.sub }}>{t(".jpg or .png, 5 MB at most. A wide picture (16:9) fills the video; a square or tall one sits on a blurred copy of itself.")}</p>
            <Btn icon={Upload} busy={busy === "image"} onClick={() => imageFile.current?.click()}>{t("Choose a picture")}</Btn>
          </div>
        )}
      </div>

      <div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg px-3 py-2.5 text-[13px] leading-snug" style={{ background: video.failed ? TONE.bad.bg : C.panel, color: video.failed ? TONE.bad.ink : C.ink }}>
        {video.failed ? <>
          <AlertCircle size={15} className="shrink-0" /><span className="min-w-[160px] flex-1">{t(video.failed)}</span>
          <Btn small icon={RefreshCw} onClick={video.again}>{t("Try again")}</Btn>
        </> : ready && value.video ? <>
          <CircleCheck size={15} className="shrink-0" style={{ color: C.teal }} />
          {/* A phone keeps what matters on two whole lines beside the buttons: the length and the size. The frame and the format show from 640 px. */}
          <span className="min-w-[130px] flex-1">
            <span className="whitespace-nowrap">{t("The video is ready:")}</span>{" "}
            <span dir="ltr" className="whitespace-nowrap"><strong className="font-semibold tabular-nums">{mmss(value.video.seconds)}</strong> · <span className="tabular-nums">{fileSize(value.video.size)}</span></span>
            <span dir="ltr" className="hidden whitespace-nowrap sm:inline"> · <span className="tabular-nums">{value.video.width} × {value.video.height}</span> MP4</span>
          </span>
          <span className="flex shrink-0 items-center gap-1">
            <Btn small icon={Eye} className="lg:hidden" onClick={() => document.getElementById("tf-preview")?.scrollIntoView({ block: "center", behavior: "smooth" })}>{t("See it")}</Btn>
            <IconBtn icon={RefreshCw} label={t("Make it again")} onClick={video.again} className="-my-1" />
          </span>
        </> : video.making ? <>
          <Loader2 size={15} className="shrink-0 animate-spin" style={{ color: C.teal }} /><span className="flex-1">{t("Making the video… a few seconds.")}</span>
        </> : <>
          <Info size={15} className="shrink-0" style={{ color: C.teal }} />
          <span className="flex-1" style={{ color: C.sub }}>{t("WhatsApp takes no sound file as a template header. So the video is made here once the voice note is in: your voice over this picture, as an MP4.")}</span>
        </>}
      </div>
      {warn && <p className="flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px] leading-snug" style={{ background: TONE.warn.bg, color: TONE.warn.ink }}><AlertTriangle size={14} className="mt-0.5 shrink-0" />{t(warn)}</p>}
    </div>
  );
}
