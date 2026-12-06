"use client";
// The second-factor dialog. Some actions ask the person to prove it is them: the server answers 428 { stepUp: true }, the
// config's `onStepUp` is called, and the call is sent again when it resolves true. This file is a ready dialog for that:
//   <StepUpHost send={…} verify={…} /> mounted once, and `onStepUp: askStepUp` in the config.
// `send` makes the host app send a 6-digit code (an email, a text…) and may say where it went (`to`); `verify` checks the code.
// How the code travels and how long the proof lasts are the host's own.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { KeyRound, Loader2, Mail, ShieldCheck, X } from "lucide-react";
import { useWa } from "./config";
import { useOptionalT } from "./kit/Select";

let ask: ((resolve: (ok: boolean) => void) => void) | null = null;

/** Opens the dialog and resolves true once the code is confirmed. False when it is closed, or when no <StepUpHost /> is mounted. */
export function askStepUp(): Promise<boolean> {
  return new Promise<boolean>((resolve) => { if (ask) ask(resolve); else resolve(false); });
}

type Answer = { ok: boolean; to?: string; error?: string };
const tint = (pct: number) => `color-mix(in srgb, var(--wa-stepup) ${pct}%, transparent)`;

export function StepUpHost({ send: sendCode, verify: verifyCode, hint }: {
  /** Sends a new code. `to`: where it went (shown in the dialog). */ send: () => Promise<{ ok: boolean; to?: string; error?: string }>;
  /** Checks the code the person typed. */ verify: (code: string) => Promise<{ ok: boolean; error?: string }>;
  /** A sentence after "We sent a 6-digit code to …" (how long it works, how long the proof lasts), already translated. */ hint?: string;
}) {
  const t = useOptionalT();
  let color = "#008069";
  try { color = useWa().brand.color; } catch { /* mounted outside the screens: WhatsApp teal */ }
  const [open, setOpen] = useState<((ok: boolean) => void) | null>(null);
  const [mounted, setMounted] = useState(false);
  const [code, setCode] = useState("");
  const [to, setTo] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState<"send" | "verify" | null>(null);
  const [err, setErr] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const calls = useRef({ sendCode, verifyCode });
  calls.current = { sendCode, verifyCode };
  const safe = (p: Promise<Answer>): Promise<Answer> => p.catch(() => ({ ok: false, error: "No connection" }));
  async function send() {
    setBusy("send"); setErr("");
    const r = await safe(Promise.resolve().then(() => calls.current.sendCode()));
    setBusy(null);
    if (!r.ok) return setErr(r.error ?? "Failed");
    setTo(r.to ?? ""); setSent(true); setTimeout(() => input.current?.focus(), 50);
  }
  useEffect(() => { setMounted(true); ask = (resolve) => { setCode(""); setErr(""); setTo(""); setSent(false); setOpen(() => resolve); void send(); }; return () => { ask = null; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const close = (ok: boolean) => { open?.(ok); setOpen(null); };
  async function verify() {
    setBusy("verify"); setErr("");
    const r = await safe(Promise.resolve().then(() => calls.current.verifyCode(code)));
    setBusy(null);
    if (!r.ok) { setErr(r.error ?? "Failed"); setCode(""); return input.current?.focus(); }
    close(true);
  }
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(false); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (!mounted || !open) return null;
  return createPortal(
    <div dir={t.inside ? (t.rtl ? "rtl" : "ltr") : undefined} className="wa-root fixed inset-0 z-[300] grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]" style={{ "--wa-stepup": color } as CSSProperties} onClick={() => close(false)}>
      <div role="dialog" aria-modal aria-labelledby="wa-stepup-title" onClick={(e) => e.stopPropagation()} className="w-full max-w-[380px] rounded-[20px] bg-white p-5 text-[#111113] shadow-[0_30px_80px_-20px_rgb(0_0_0/0.5)]">
        <div className="flex items-start justify-between">
          <span className="grid size-11 place-items-center rounded-full" style={{ background: tint(10), color }}><ShieldCheck size={20} /></span>
          <button type="button" onClick={() => close(false)} aria-label={t("Cancel")} className="grid size-8 cursor-pointer place-items-center rounded-full text-[#111113]/50 hover:bg-black/5"><X size={16} /></button>
        </div>
        <h2 id="wa-stepup-title" className="mt-3 text-[16.5px] font-semibold">{t("Confirm it's you")}</h2>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#111113]/60">
          {busy === "send" && !sent ? t("Sending you a code…")
            : to ? <>{t("We sent a 6-digit code to")} <b dir="ltr" className="text-[#111113]">{to}</b>.{hint ? ` ${hint}` : ""}</>
            : sent ? <>{t("We sent you a 6-digit code.")}{hint ? ` ${hint}` : ""}</>
            : t("This action needs a 6-digit code first.")}
        </p>
        <form onSubmit={(e) => { e.preventDefault(); if (code.replace(/\D/g, "").length === 6) void verify(); }} className="mt-4 space-y-3">
          <label className="relative block">
            <KeyRound size={16} className="pointer-events-none absolute start-3.5 top-1/2 -translate-y-1/2 text-[#111113]/40" />
            <input ref={input} dir="ltr" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" aria-label={t("Code")}
              className="h-12 w-full rounded-full bg-[#F4F7F4] ps-10 pe-4 text-[20px] font-semibold tracking-[0.4em] tabular-nums outline-none ring-1 ring-[color-mix(in_srgb,var(--wa-stepup)_10%,transparent)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--wa-stepup)_35%,transparent)]" />
          </label>
          {err && <p role="alert" className="text-[13px] text-[#8a2a1f]">{t(err)}</p>}
          <div className="flex items-center justify-between gap-2">
            <button type="button" onClick={() => void send()} disabled={busy !== null} className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13.5px] font-medium hover:bg-[color-mix(in_srgb,var(--wa-stepup)_8%,transparent)] disabled:cursor-not-allowed disabled:opacity-50" style={{ color }}>
              {busy === "send" ? <Loader2 size={15} className="animate-spin" /> : <Mail size={15} />}{t("Send a new code")}</button>
            <button type="submit" disabled={busy !== null || code.length !== 6} className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full px-5 text-[14px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50" style={{ background: color }}>
              {busy === "verify" ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />}{t("Confirm")}</button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
