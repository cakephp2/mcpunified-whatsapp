"use client";
// The select of these screens: never the browser's own select element, always this component.
// Accessible listbox (button + role="listbox"), keyboard (arrows, Home/End, Enter, Esc, type to jump), search box for long
// lists, opens upward when there's no room below, rendered in a portal so cards never clip it. `name` adds a hidden input for forms.
// Self-contained: its colors are CSS variables with light fallbacks (--wa-popover, --wa-popover-line, --wa-ink, --wa-accent), and
// its own words ("Choose…", "Search…", "Nothing found") come from the dictionary of the screen it is in, English outside one.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, Search } from "lucide-react";
import { cn } from "./cn";
import { createT, type TFn } from "../../i18n/index";
import { useWa } from "../config";

const english = createT("en");
/** The dictionary of the screen around, or English (reading left to right) when there is no <WaConfigProvider> above. */
export function useOptionalT(): TFn & { inside: boolean } {
  let t: TFn | null = null;
  try { t = useWa().t; } catch { /* mounted outside the screens */ }
  return useMemo(() => Object.assign(((text, vars) => (t ?? english)(text, vars)) as TFn, { locale: (t ?? english).locale, rtl: (t ?? english).rtl, inside: !!t }), [t]);
}

export type SelectOption<V extends string = string> = { value: V; label: string; hint?: string; icon?: ReactNode; disabled?: boolean;
  /** Extra words the search finds (not shown); an exact word ranks the option first, e.g. "USD" on the United States. */ keywords?: string };

type Props<V extends string> = {
  value: V | null | undefined;
  onChange: (value: V) => void;
  options: readonly SelectOption<V>[];
  /** Shown when nothing is selected (also for "action" menus like "Update…" that keep no value). */
  placeholder?: string;
  id?: string;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
  /** Classes for the trigger: pass the page's field style so it lines up with inputs. */
  className?: string;
  /** Show a search box (default: more than 8 options). */
  searchable?: boolean;
  /** Minimum menu width in px (default: the trigger's width). */
  menuWidth?: number;
};

export function Select<V extends string>({ value, onChange, options, placeholder, id, name, required, disabled, className, searchable, menuWidth, ...rest }: Props<V>) {
  const t = useOptionalT(), rtl = t.rtl;
  const auto = useId();
  const listId = `${id ?? auto}-list`;
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number; maxH: number } | null>(null);
  const typed = useRef({ s: "", t: 0 });
  const withSearch = searchable ?? options.length > 8;
  // Search ranks: an exact code or keyword first ("us", "usd" → United States, not another country whose name holds the
  // letters), then labels that start with the words, then the rest in their usual order.
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return options;
    const score = (o: SelectOption<V>) => {
      const l = o.label.toLowerCase(), k = o.keywords?.toLowerCase() ?? "";
      if (o.value.toLowerCase() === s || (k && k.split(/\s+/).includes(s))) return 0;
      if (l.startsWith(s)) return 1;
      return l.includes(s) || k.includes(s) ? 2 : -1;
    };
    return options.map((o) => [o, score(o)] as const).filter((x) => x[1] >= 0).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
  }, [options, q]);
  const current = options.find((o) => o.value === value);

  // Position under (or above) the trigger; follow scroll/resize while open.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = trigger.current!.getBoundingClientRect();
      const below = innerHeight - r.bottom - 12, above = r.top - 12;
      const up = below < 220 && above > below;
      const width = Math.max(r.width, menuWidth ?? 0);
      const left = Math.max(8, Math.min(rtl ? r.right - width : r.left, innerWidth - width - 8));
      setPos(up ? { left, bottom: innerHeight - r.top + 6, width, maxH: Math.min(320, above) } : { left, top: r.bottom + 6, width, maxH: Math.min(320, below) });
    };
    place();
    addEventListener("resize", place);
    addEventListener("scroll", place, true);
    return () => { removeEventListener("resize", place); removeEventListener("scroll", place, true); };
  }, [open, menuWidth, rtl]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!trigger.current?.contains(e.target as Node) && !list.current?.parentElement?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active, open]);

  function show() {
    if (disabled) return;
    setQ("");
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  }
  function pick(o: SelectOption<V> | undefined) {
    if (!o || o.disabled) return;
    setOpen(false);
    trigger.current?.focus();
    if (o.value !== value) onChange(o.value);
  }
  function move(step: number) {
    if (!shown.length) return;
    let i = active;
    for (let n = 0; n < shown.length; n++) { i = (i + step + shown.length) % shown.length; if (!shown[i]!.disabled) break; }
    setActive(i);
  }
  function onKey(e: React.KeyboardEvent) {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) { e.preventDefault(); show(); }
      return;
    }
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Home") { e.preventDefault(); setActive(0); }
    else if (e.key === "End") { e.preventDefault(); setActive(shown.length - 1); }
    else if (e.key === "Enter" || (e.key === " " && !withSearch)) { e.preventDefault(); pick(shown[active]); }
    else if (e.key === "Escape" || e.key === "Tab") { if (e.key === "Escape") e.preventDefault(); setOpen(false); trigger.current?.focus(); }
    else if (!withSearch && e.key.length === 1) {
      // Type to jump, like the native control.
      const now = Date.now();
      typed.current = { s: (now - typed.current.t < 700 ? typed.current.s : "") + e.key.toLowerCase(), t: now };
      const i = shown.findIndex((o) => o.label.toLowerCase().startsWith(typed.current.s));
      if (i >= 0) setActive(i);
    }
  }

  return (
    <>
      <button
        ref={trigger}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={rest["aria-label"]}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKey}
        className={cn("flex items-center gap-2 text-start disabled:opacity-50", className)}
      >
        {current?.icon}
        <span className={cn("min-w-0 flex-1 truncate", !current && "opacity-60")}>{current?.label ?? placeholder ?? t("Choose…")}</span>
        <ChevronDown size={15} className={cn("shrink-0 opacity-60 transition-transform", open && "rotate-180")} />
      </button>
      {name && <input type="hidden" name={name} value={value ?? ""} required={required} />}
      {typeof document !== "undefined" && createPortal(
        <AnimatePresence>
          {open && pos && (
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: pos.top !== undefined ? -4 : 4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97 }}
              transition={{ duration: 0.14 }}
              dir={t.inside ? (rtl ? "rtl" : "ltr") : undefined}
              style={{ position: "fixed", left: pos.left, top: pos.top, bottom: pos.bottom, width: pos.width, maxHeight: pos.maxH,
                background: "var(--wa-popover, rgb(255 255 255 / 0.95))", backdropFilter: "blur(20px) saturate(1.4)", WebkitBackdropFilter: "blur(20px) saturate(1.4)",
                border: "0.5px solid var(--wa-popover-line, rgb(0 0 0 / 0.08))", color: "var(--wa-ink, #0b0b12)" }}
              className="wa-root z-[1000] flex flex-col overflow-hidden rounded-2xl p-1 text-[14px] shadow-[0_20px_50px_-15px_rgb(0_0_0/0.45)]"
            >
              {withSearch && (
                <label className="mb-1 flex h-9 shrink-0 items-center gap-2 rounded-xl bg-black/5 px-3">
                  <Search size={14} className="opacity-60" />
                  <input autoFocus value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onKey} aria-label={t("Search")} placeholder={t("Search…")} className="min-w-0 flex-1 bg-transparent outline-none placeholder:opacity-60" />
                </label>
              )}
              <ul ref={list} id={listId} role="listbox" aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined} tabIndex={-1} onKeyDown={onKey} className="min-h-0 overflow-y-auto">
                {shown.map((o, i) => {
                  const sel = o.value === value;
                  return (
                    <li
                      key={o.value}
                      id={`${listId}-${i}`}
                      data-i={i}
                      role="option"
                      aria-selected={sel}
                      aria-disabled={o.disabled}
                      onMouseEnter={() => setActive(i)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(o)}
                      className={cn("flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2", i === active && "bg-black/[0.06]", o.disabled && "cursor-default opacity-40", sel && "font-semibold")}
                    >
                      {o.icon}
                      <span className="min-w-0 flex-1 truncate">{o.label}{o.hint && <span className="block truncate text-[12px] font-normal opacity-60">{o.hint}</span>}</span>
                      {sel && <Check size={15} className="shrink-0" style={{ color: "var(--wa-accent, #627a66)" }} />}
                    </li>
                  );
                })}
                {!shown.length && <li className="px-3 py-3 text-center opacity-60">{t("Nothing found")}</li>}
              </ul>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
