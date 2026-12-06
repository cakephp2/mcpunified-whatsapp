"use client";
// EVERY delete or remove asks first, in this modal: never on the first click, never "click again", never the browser's
// confirm(). Other actions that need an OK (turning something on, a rehearsal, a help text…) use it too, with tone "neutral"
// (dark button, no bin). `await askConfirm({ title, body, confirm, tone })` resolves true only when the person presses the
// action button; the strings are passed already translated. <ConfirmHost /> is mounted once (the root screen does it).
// Self-contained: colors are CSS variables with light fallbacks (--wa-surface, --wa-ink, --wa-muted).
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { CircleAlert, Trash2 } from "lucide-react";
import { useOptionalT } from "./Select";

export type ConfirmAsk = { title: string; body?: string; confirm?: string; cancel?: string; /** "danger" (default): deletes; "neutral": any other action. */ tone?: "danger" | "neutral" };
type Pending = ConfirmAsk & { resolve: (ok: boolean) => void };
let show: ((p: Pending) => void) | null = null;

/** Asks before a delete. True = confirmed. */
export function askConfirm(ask: ConfirmAsk): Promise<boolean> {
  return new Promise((resolve) => {
    if (show) show({ ...ask, resolve });
    else resolve(window.confirm(ask.title)); // no host mounted (should not happen): still never delete silently
  });
}

export function ConfirmHost({ cancel, confirm }: { cancel?: string; confirm?: string }) {
  const t = useOptionalT();
  const [p, setP] = useState<Pending | null>(null);
  const [mounted, setMounted] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => { setMounted(true); show = (x) => setP(x); return () => { show = null; }; }, []);
  const done = (ok: boolean) => { p?.resolve(ok); setP(null); };
  useEffect(() => {
    if (!p) return;
    keep.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); done(false); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p]);
  if (!mounted) return null;
  return createPortal(
    <AnimatePresence>
      {p && (
        <motion.div key="confirm" dir={t.inside ? (t.rtl ? "rtl" : "ltr") : undefined} className="wa-root fixed inset-0 z-[1250] grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => done(false)}>
          <motion.div role="alertdialog" aria-modal aria-labelledby="confirm-title" onClick={(e) => e.stopPropagation()}
            initial={{ scale: 0.95, y: 8 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.97, opacity: 0 }} transition={{ type: "spring", stiffness: 420, damping: 32 }}
            style={{ background: "var(--wa-surface, #ffffff)", color: "var(--wa-ink, #0b0b12)" }}
            className="w-full max-w-[380px] rounded-[20px] p-5 shadow-[0_30px_80px_-20px_rgb(0_0_0/0.5)]">
            {p.tone === "neutral"
              ? <span className="grid size-11 place-items-center rounded-full bg-black/[0.06]"><CircleAlert size={20} /></span>
              : <span className="grid size-11 place-items-center rounded-full bg-[#dc2626]/12 text-[#dc2626]"><Trash2 size={20} /></span>}
            <h2 id="confirm-title" className="mt-3 text-[16.5px] leading-snug font-semibold">{p.title}</h2>
            {p.body && <p className="mt-1.5 text-[13.5px] leading-relaxed" style={{ color: "var(--wa-muted, rgb(11 11 18 / 0.58))" }}>{p.body}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button ref={keep} type="button" onClick={() => done(false)} className="h-10 rounded-full px-4 text-[14px] font-medium hover:bg-black/5">{p.cancel ?? cancel ?? t("Cancel")}</button>
              <button type="button" onClick={() => done(true)} style={p.tone === "neutral" ? { background: "var(--wa-ink, #0b0b12)", color: "var(--wa-surface, #ffffff)" } : undefined} className={p.tone === "neutral"
                ? "h-10 rounded-full px-4 text-[14px] font-semibold hover:opacity-90"
                : "h-10 rounded-full bg-[#dc2626] px-4 text-[14px] font-semibold text-white shadow-[0_8px_20px_-10px_rgb(220_38_38/0.8)] hover:bg-[#b91c1c]"}>{p.confirm ?? confirm ?? t("Delete")}</button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
