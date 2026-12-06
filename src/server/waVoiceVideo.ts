// A voice note as a template header. A WhatsApp template header takes text, an image, a video, a PDF or a location, never
// audio. So a prerecorded voice note travels as a video: the voice over ONE still picture.
//   The picture — the brand card (the brand's mark or name on the brand color, the voice drawn as bars, an optional short
//                 line), or an image the admin uploads. Never a person's face or photo unless the admin uploaded it.
//   The video   — 1280×720. Guides for template headers recommend a wide picture (1.91:1) and say squares and other shapes
//                 are cropped by the phone; 16:9 loses 25 px at the top and bottom at worst, and the card keeps its centre
//                 empty for WhatsApp's play button. H.264 Main without B-frames + AAC-LC 128 kb/s, yuv420p, moov first
//                 (+faststart): what Meta asks for Android phones ("Video messages", Cloud API docs) and what every phone
//                 and browser plays. 24 pictures a second, like any ordinary video: the picture never moves, but fewer
//                 frames save only about 5% of the bytes (an unchanged frame costs about 30 bytes; the voice is nearly all
//                 of the file), and an unusual frame rate is one more thing a phone could refuse. VIDEO.fps is the one
//                 number to change.
//   The voice   — decoded once in full: its real length (VOICE.maxSeconds at most), whether anything is heard at all (a
//                 silent or broken file is refused with a sentence) and its shape for the bars. A quiet recording is made
//                 louder, never past full scale; a normal one is left as it is.
// Stored like a rule's files (storage key "wa/<id>.mp4", served at `${mediaPath}/<id>.mp4`, its still picture beside it as
// .jpg). The https link of the .mp4 is the template's sample, and what a send carries as the header's file.
//
// Needs two things on the server, both optional for the rest of the package: the ffmpeg program, and the package "sharp"
// (loaded when first used). Without one of them the admin gets a sentence saying which is missing.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { brand, storagePut, type WaBrand } from "./host";
import { MEDIA_TYPES, MEDIA_URL, clock } from "../core/agentRules.ts";
import { readMedia } from "./waAgents";
import { VOICE, cardLine, cardLineProblem, voiceSig, type VoicePicture } from "../core/templateRules.ts";

export const VIDEO = { width: 1280, height: 720, fps: 24 } as const;
const W = VIDEO.width, H = VIDEO.height;

/** What the brand card is drawn with (optional fields of WaBrand). */
type CardBrand = WaBrand & {
  /** The card's background, "#RRGGBB". Default WhatsApp teal. */ color?: string;
  /** The brand's mark as an SVG fragment (shapes only, no <svg> tag), drawn around its own 0,0 inside about 100 × 100 units;
   *  it is shown 1.5 times that size. With none, the brand's name is written instead. */ cardMark?: string;
  /** The font of the card's texts: a family name the server knows, and optionally the font file to load it from. It must
   *  have the letters of the languages the card's line is written in. Default: the system's sans-serif. */ cardFont?: { family: string; file?: string };
};
type Look = { color: string; ink: string; soft: string; mark: string | null; name: string; font: { family: string; file?: string } };
function look(): Look {
  const b = brand() as CardBrand, color = /^#[0-9a-f]{6}$/i.test(b.color ?? "") ? b.color! : "#008069";
  // Light text on a dark card, dark text on a light one (relative luminance of the brand color).
  const [r, g, bl] = [1, 3, 5].map((i) => { const v = parseInt(color.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  const dark = 0.2126 * r + 0.7152 * g + 0.0722 * bl < 0.45;
  const file = b.cardFont?.file && existsSync(b.cardFont.file) ? b.cardFont.file : undefined;
  return { color, ink: dark ? "#F4F7F4" : "#111B21", soft: dark ? "#FFFFFF" : "#111B21", mark: b.cardMark?.trim() || null, name: b.name, font: { family: b.cardFont?.family || "sans", ...(file ? { file } : {}) } };
}
const origin = () => brand().origin.replace(/\/$/, "");

type Sharp = typeof import("sharp");
async function loadSharp(): Promise<Sharp> {
  const m = (await import("sharp").catch(() => null)) as null | { default?: Sharp };
  const sharp = m?.default ?? (m as unknown as Sharp | null);
  if (typeof sharp !== "function") throw new Error("Making this video needs the package \"sharp\" on the server, and it isn't installed.");
  return sharp;
}
const NO_FFMPEG = "Making this video needs ffmpeg on the server, and it isn't installed.";
const missing = (e: unknown) => (e as Error | null)?.message === NO_FFMPEG;

function ffmpeg(args: string[], timeout: number, maxBuffer = 1024 * 1024): Promise<Buffer> {
  return new Promise((ok, ko) => execFile("ffmpeg", ["-hide_banner", "-nostdin", "-loglevel", "error", ...args], { timeout, maxBuffer, encoding: "buffer" },
    (e, out) => (e ? ko((e as { code?: unknown }).code === "ENOENT" ? new Error(NO_FFMPEG) : e) : ok(out))));
}

// ── The voice ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const RATE = 8000, BARS = 44;
type Heard = { seconds: number; /** The loudest sample, 0 to 1. */ peak: number; /** Loudness along the recording, each 0 to 1. */ bars: number[] };
/** Decodes the whole recording (mono, 8 kHz). At most 620 s are read: enough to say how long a too-long file is. */
async function listen(file: string): Promise<Heard> {
  const pcm = await ffmpeg(["-i", file, "-vn", "-map", "0:a:0", "-t", "620", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"], 60_000, 12 * 1024 * 1024).catch((e) => { if (missing(e)) throw e; return null; });
  const n = pcm ? Math.floor(pcm.length / 2) : 0, seconds = n / RATE;
  if (!pcm || seconds < 0.05) throw new Error("This file couldn't be read as a voice note. Record it again, or upload an .m4a, .mp3 or .ogg file.");
  if (seconds < 1) throw new Error("This voice note is shorter than a second. Record it again.");
  if (seconds > VOICE.maxSeconds + 0.5) throw new Error(`This voice note is ${seconds >= 600 ? "over 10 minutes" : clock(Math.floor(seconds))} long. A template header takes ${VOICE.maxSeconds / 60} minutes at most: record a shorter one.`);
  let peak = 0, sum = 0;
  for (let i = 0; i < n; i++) { const v = pcm.readInt16LE(i * 2) / 32768, a = v < 0 ? -v : v; sum += v * v; if (a > peak) peak = a; }
  // A muted or unplugged microphone records nothing, or only its own hiss (far under -40 dB).
  if (peak < 0.01 || Math.sqrt(sum / n) < 0.001) throw new Error("Nothing can be heard in this recording: it is silent. Check the microphone, then record it again.");
  // The bars: how loud the voice is at BARS moments spread over the recording (80 ms each), so words and pauses show.
  const per = n / BARS, win = Math.max(1, Math.min(Math.floor(per), Math.round(RATE * 0.08))), bars: number[] = [];
  for (let b = 0; b < BARS; b++) {
    const from = Math.max(0, Math.min(n - win, Math.round((b + 0.5) * per - win / 2)));
    let s = 0;
    for (let i = from; i < from + win; i++) { const v = pcm.readInt16LE(i * 2) / 32768; s += v * v; }
    bars.push(Math.sqrt(s / win));
  }
  const loud = Math.max(...bars, 1e-6);
  return { seconds, peak, bars: bars.map((x) => x / loud) };
}

// ── The picture ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** A text as a picture layer, in the card's font (Pango joins Arabic letters and orders right-to-left text). The first size
 *  that fits on one line is used; two lines at the smallest size. */
async function textLayer(sharp: Sharp, text: string, l: Look, weight: string, sizes: readonly number[]) {
  const last = sizes[sizes.length - 1]!;
  for (const size of sizes) {
    const { data, info } = await sharp({ text: { text: `<span foreground="${l.ink}">${esc(text)}</span>`, font: `${l.font.family} ${weight} ${size}`, ...(l.font.file ? { fontfile: l.font.file } : {}), width: 1040, align: "centre", rgba: true, wrap: "word", dpi: 72, spacing: Math.round(size * -0.3) } })
      .png().toBuffer({ resolveWithObject: true });
    if (info.height <= size * 2 || size === last) return { input: data, width: info.width, height: info.height };
  }
  return null;
}
/** The brand card: the mark (or the brand's name) above, then under the middle the optional line and the voice as bars. Two
 *  places stay empty, because WhatsApp draws over them: the middle (its play button and, before the download, the file's
 *  size) and the bottom left corner (the video's length). */
async function cardStill(sharp: Sharp, line: string, bars: number[]): Promise<Buffer> {
  const l = look();
  const text = line ? await textLayer(sharp, line, l, "SemiBold", [52, 44, 36, 30]) : null;
  // No mark: the brand's name, written where the mark would be.
  const title = l.mark ? null : await textLayer(sharp, l.name.slice(0, 40), l, "Bold", [76, 64, 52, 42]);
  // WhatsApp's play button covers about 115 px around the middle (640, 360): the mark ends above it, the line starts under it,
  // the bars follow the line. 16:9 can lose 25 px at the top and bottom in the chat, so nothing sits in the outer 60 px. The
  // bars are 610 px wide in the middle of the card: the length written in the corner never covers a bar or the line.
  const tall = 72, markY = text ? 142 : 152, lineTop = 484, barsY = text ? lineTop + text.height + 18 + tall / 2 : 548;
  const bw = 8, gap = 6, x0 = (W - (bars.length * (bw + gap) - gap)) / 2;
  const rects = bars.map((v, i) => { const h = Math.round(10 + Math.pow(v, 0.8) * (tall - 10)); return `<rect x="${x0 + i * (bw + gap)}" y="${barsY - h / 2}" width="${bw}" height="${h}" rx="4" fill="${l.soft}" fill-opacity="0.6"/>`; }).join("");
  const mark = l.mark ? `<g transform="translate(${W / 2} ${markY}) scale(1.5)">${l.mark}</g>` : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${l.color}"/>${mark}${rects}</svg>`;
  const layers = [
    ...(title ? [{ input: title.input, left: Math.round((W - title.width) / 2), top: Math.max(60, Math.round(markY - title.height / 2)) }] : []),
    ...(text ? [{ input: text.input, left: Math.round((W - text.width) / 2), top: lineTop }] : []),
  ];
  const base = sharp(Buffer.from(svg));
  return (layers.length ? base.composite(layers) : base).png().toBuffer();
}
/** The admin's own image, as a 1280×720 picture: filled when it is close to 16:9 (a sliver is cut), otherwise shown whole over a
 *  blurred, darker copy of itself, so nothing of a square or tall image is lost. A transparent PNG sits on the brand color. */
async function imageStill(sharp: Sharp, bytes: Buffer): Promise<Buffer> {
  try {
    const flat = await sharp(bytes, { failOn: "none" }).rotate().flatten({ background: look().color }).png().toBuffer({ resolveWithObject: true });
    const ratio = flat.info.width / flat.info.height / (W / H);
    if (ratio > 0.89 && ratio < 1.12) return await sharp(flat.data).resize(W, H, { fit: "cover" }).png().toBuffer();
    const [back, front] = await Promise.all([
      sharp(flat.data).resize(W, H, { fit: "cover" }).blur(30).modulate({ brightness: 0.7 }).toBuffer(),
      sharp(flat.data).resize(W, H, { fit: "inside" }).toBuffer({ resolveWithObject: true }),
    ]);
    return await sharp(back).composite([{ input: front.data, left: Math.round((W - front.info.width) / 2), top: Math.round((H - front.info.height) / 2) }]).png().toBuffer();
  } catch { throw new Error("This picture couldn't be read. Upload a .jpg or .png."); }
}

// ── The video ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function encode(dir: string, still: Buffer, audio: string, heard: Heard): Promise<Buffer> {
  const png = path.join(dir, "still.png"), out = path.join(dir, "out.mp4"), fps = String(VIDEO.fps);
  await writeFile(png, still);
  // A quiet recording is brought up to just under full scale (8 times at most); a normal one is left alone.
  const gain = heard.peak < 0.6 ? Math.min(0.89 / heard.peak, 8) : 1;
  await ffmpeg(["-y", "-i", png, "-i", audio, "-map", "0:v:0", "-map", "1:a:0",
    // BT.709, the colours of HD video, converted and said in the file: the brand color stays the brand color on every player. The
    // picture is read once and repeated by the filter (reading the file again for every frame costs three times the CPU).
    "-vf", `scale=${W}:${H}:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,loop=loop=-1:size=1:start=0,fps=${fps}`,
    // Main profile, no B-frames (Meta: High profile and B-frames don't play on Android), a keyframe every 10 seconds.
    "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-profile:v", "main", "-level:v", "3.1", "-bf", "0", "-crf", "20", "-r", fps, "-g", String(VIDEO.fps * 10),
    "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2", ...(gain > 1.05 ? ["-af", `volume=${(20 * Math.log10(gain)).toFixed(1)}dB`] : []),
    "-t", heard.seconds.toFixed(3), "-shortest", "-map_metadata", "-1", "-movflags", "+faststart", "-threads", "2", out], 120_000);
  const mp4 = await readFile(out);
  if (mp4.length < 2000 || mp4.subarray(4, 8).toString("latin1") !== "ftyp") throw new Error("ffmpeg wrote no video");
  return mp4;
}

export type VoiceVideoPicture = { kind: "card"; line: string } | { kind: "image"; bytes: Buffer };
/** The video of a voice note, from the voice's bytes (`ext` = what they are: m4a, mp3…) and the picture. Nothing is stored.
 *  Throws a sentence for the admin when the voice is silent, broken, too short or too long, or the picture can't be read. */
export async function voiceVideo(voice: Buffer, ext: string, picture: VoiceVideoPicture): Promise<{ mp4: Buffer; poster: Buffer; seconds: number }> {
  const dir = await mkdtemp(path.join(tmpdir(), "wa-voice-video-"));
  try {
    const sharp = await loadSharp();
    const audio = path.join(dir, `voice.${/^[a-z0-9]{2,4}$/.test(ext) ? ext : "bin"}`);
    await writeFile(audio, voice);
    const heard = await listen(audio);
    const still = picture.kind === "card"
      ? await cardStill(sharp, cardLine(picture.line), heard.bars).catch((e) => { console.error("[wa voice video] card", String((e as Error).message).slice(0, 300)); throw new Error("The card couldn't be drawn. Try again, or use your own image."); })
      : await imageStill(sharp, picture.bytes);
    const mp4 = await encode(dir, still, audio, heard).catch((e) => { if (missing(e)) throw e; console.error("[wa voice video]", String((e as Error).message).slice(0, 600)); throw new Error("The video couldn't be made from this voice note. Try another file, or record it here."); });
    // Two minutes come to about 2 MB; WhatsApp's limit for a video is 16 MB.
    if (mp4.length > 15 * 1024 * 1024) throw new Error("The video came out too big for WhatsApp (16 MB at most). Use a shorter voice note.");
    return { mp4, poster: await sharp(still).jpeg({ quality: 88 }).toBuffer(), seconds: Math.round(heard.seconds * 10) / 10 };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

export type VoiceVideo = { /** `${mediaPath}/<id>.mp4` */ url: string; /** The same file as a public https link: the template's sample. */ link: string; /** Its still picture, `${mediaPath}/<id>.jpg` */ poster: string;
  size: number; seconds: number; width: number; height: number; /** voiceSig() of what it was made from. */ of: string };
/** Makes and stores the video for a template header. `raw` comes from the form; only files of this package's own storage are read. */
export async function makeVoiceVideo(raw: { voice?: unknown; picture?: unknown }): Promise<VoiceVideo> {
  const kindOf = (u: string) => (MEDIA_URL.test(u) ? MEDIA_TYPES[u.split(".").pop() ?? ""]?.media : undefined);
  const voice = String(raw.voice ?? ""), p = (raw.picture && typeof raw.picture === "object" ? raw.picture : {}) as Record<string, unknown>;
  if (kindOf(voice) !== "voice") throw new Error("Upload or record the voice note first.");
  const picture: VoicePicture = p.kind === "image" ? { kind: "image", url: String(p.url ?? ""), name: "" } : { kind: "card", line: cardLine(String(p.line ?? "")) };
  if (picture.kind === "image" && kindOf(picture.url) !== "image") throw new Error("Upload the picture first, or use the brand card.");
  const unwritable = picture.kind === "card" ? cardLineProblem(picture.line) : null;
  if (unwritable) throw new Error(unwritable);
  const file = (u: string) => u.slice(u.lastIndexOf("/") + 1);
  const audio = await readMedia(file(voice));
  if (!audio) throw new Error("The voice note isn't in storage any more. Upload it again.");
  const image = picture.kind === "image" ? await readMedia(file(picture.url)) : null;
  if (picture.kind === "image" && !image) throw new Error("The picture isn't in storage any more. Upload it again.");
  const made = await voiceVideo(audio.data, voice.split(".").pop()!, picture.kind === "card" ? picture : { kind: "image", bytes: image!.data });
  const id = randomBytes(16).toString("hex");
  try {
    await storagePut(`wa/${id}.mp4`, made.mp4, "video/mp4");
    await storagePut(`wa/${id}.jpg`, made.poster, "image/jpeg");
  } catch (e) { console.error("[wa voice video] storage", e); throw new Error("The video couldn't be stored. Try again."); }
  const at = brand().mediaPath;
  return { url: `${at}/${id}.mp4`, link: `${origin()}${at}/${id}.mp4`, poster: `${at}/${id}.jpg`, size: made.mp4.length, seconds: made.seconds, width: W, height: H,
    of: voiceSig({ audio: { url: voice, name: "", size: 0 }, picture }) };
}
