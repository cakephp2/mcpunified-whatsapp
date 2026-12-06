"use client";
// The contact panel, inside the chat's Contact info: a big NEXT MOVE card (the one step this contact should take now, why, its
// exact link, and a ready line that goes into the reply box; it never sends by itself), what is set up today, and the dated
// timeline of what they did, newest first. Everything shown comes from the host's contact context (server/contactContext): the AI
// is given the same facts.
import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle, Ban, Blocks, CalendarDays, CircleDot, Coins, Compass, Copy, CreditCard, ExternalLink, Eye, FileText, Globe, Languages, Lightbulb, ListChecks, Lock, Mail, MapPin, MessageCircle, Package, Palette,
  PenLine, Phone, RotateCcw, ShoppingBag, Star, Store, Tag, Target, Truck, UserPlus, UserRound,
  type LucideIcon,
} from "lucide-react";
import type { ContactView } from "../server/contactContext";
import { useWa } from "./config";
import { Btn, C, Flag, LANG_FLAG, Skeleton, TONE, useFmt, type ToastFn } from "./ui";

// The icon of a fact or an event is a key the server chooses; a key this table doesn't know gets the plain dot.
const ICON: Record<string, LucideIcon> = {
  signup: UserPlus, seen: Eye, paid: Coins, store: Store, product: Package, theme: Palette, domain: Globe, delivery: Truck, pixel: Target, app: Blocks, order: ShoppingBag,
  request: Lightbulb, whatsapp: MessageCircle, rule: ListChecks, pay: CreditCard, credits: Coins, locked: Lock, suspended: Ban,
  user: UserRound, email: Mail, phone: Phone, place: MapPin, date: CalendarDays, file: FileText, tag: Tag, star: Star, language: Languages, link: ExternalLink,
};
const FALLBACK_ICON: LucideIcon = CircleDot;
type Data = { view: ContactView; material: { rule: string; text: string } | null };

export function ContactPanel({ load, canWrite, whyNot, onUse, toast }: { load: () => Promise<Data>; /** The reply box is open (24-hour window, not stopped). */ canWrite: boolean; /** Already translated. */ whyNot: string; onUse: (text: string) => void; toast: ToastFn }) {
  const { t, brand } = useWa(), { countryName, dayOf } = useFmt();
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lang, setLang] = useState<string>("en");
  const get = useCallback(async () => { setErr(null); try { const d = await load(); setData(d); setLang(d.view.lang); } catch (e) { setErr((e as Error).message); } }, [load]);
  useEffect(() => { setData(null); void get(); }, [get]);

  if (err) return <div className="mt-2 bg-white px-6 py-4"><p className="flex items-start gap-2 text-[13.5px]" style={{ color: C.red }}><AlertCircle size={16} className="mt-px shrink-0" />{t("The contact's details didn't load.")} {err}</p><div className="mt-2"><Btn small icon={RotateCcw} onClick={() => void get()}>{t("Try again")}</Btn></div></div>;
  if (!data) return <div className="mt-2 bg-white px-6 py-4"><Skeleton rows={6} /></div>;
  const v = data.view, mv = v.move, langs = mv ? Object.keys(mv.say) : [];
  // The line in the chosen language (the contact's own when there is one, else the first written).
  const said = mv ? mv.say[lang] ?? mv.say[langs[0] ?? ""] ?? "" : "", shown = mv && mv.say[lang] !== undefined ? lang : langs[0];
  const line = mv ? [said, data.material && !said.includes(data.material.text.split("\n").pop()!) ? data.material.text : null].filter(Boolean).join("\n") : "";
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); toast(t("Link copied")); } catch { toast(t("Couldn't copy. Select the text and copy it."), "error"); } };

  return <>
    {(v.suspended || mv) && (
      <section className="mt-2 bg-white px-5 py-4" aria-label={t("Next move")}>
        <p className="mb-2 flex items-center gap-1.5 text-[13px]" style={{ color: C.sub }}><Compass size={14} />{t("Next move")}</p>
        {v.suspended ? <div className="rounded-xl p-3.5" style={{ background: TONE.bad.bg, color: TONE.bad.ink }}><p className="flex items-center gap-2 text-[15px] font-semibold"><Ban size={17} />{t("Account suspended")}</p><p className="mt-1 text-[13px] leading-snug">{t("Promise nothing here: check the account first.")}</p></div>
          : mv && <div className="rounded-xl p-3.5" style={{ background: C.chip, boxShadow: `inset 0 0 0 1.5px ${C.green}` }}>
            <p dir="auto" className="text-[16.5px] font-semibold leading-snug" style={{ color: C.teal }}>{t(mv.title)}</p>
            <p dir="auto" className="mt-1 text-[13px] leading-snug" style={{ color: C.icon }}>{t(mv.why)}</p>
            {langs.length > 1 && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1" role="tablist" aria-label={t("Language of the line")}>
                {langs.map((l) => <button key={l} type="button" role="tab" aria-selected={shown === l} onClick={() => setLang(l)} className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12.5px]"
                  style={shown === l ? { background: "#fff", color: C.teal, boxShadow: `inset 0 0 0 1.5px ${C.green}` } : { background: "rgba(255,255,255,0.55)", color: C.sub }}><Flag code={LANG_FLAG[l.slice(0, 2)]} size={14} />{l.toUpperCase()}</button>)}
              </div>
            )}
            <p dir="auto" className="mt-2 whitespace-pre-wrap rounded-lg bg-white px-3 py-2 text-[13.5px] leading-[19px] [overflow-wrap:anywhere]" style={{ color: C.ink }}>{line}</p>
            {data.material && <p className="mt-1.5 flex items-center gap-1.5 text-[12px]" style={{ color: C.sub }}><ListChecks size={12} />{t("With your rule “{rule}”", { rule: data.material.rule })}</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              <Btn kind="primary" icon={PenLine} disabled={!canWrite} title={canWrite ? t("Puts this line in the reply box. You send it.") : whyNot} onClick={() => onUse(line)}>{t("Use in reply")}</Btn>
              {mv.link && <Btn icon={Copy} onClick={() => void copy(mv.link)}>{t("Copy link")}</Btn>}
            </div>
            {!canWrite && <p className="mt-2 text-[12px] leading-snug" style={{ color: C.sub }}>{whyNot}</p>}
          </div>}
      </section>
    )}

    {v.facts.length > 0 && (
      <section className="mt-2 bg-white px-5 py-4" aria-label={t("Their setup today")}>
        <p className="mb-2 flex items-center gap-1.5 text-[13px]" style={{ color: C.sub }}><Store size={14} />{v.name === null ? brand.name : t("Their setup today")}{v.country && <span className="ms-auto inline-flex items-center gap-1.5"><Flag code={v.country} size={15} />{countryName(v.country)}</span>}</p>
        <ul className="space-y-2">
          {v.facts.map((f) => { const Icon = ICON[f.icon] ?? FALLBACK_ICON; return (
            <li key={f.label} className="flex items-start gap-3 text-[13.5px]"><Icon size={16} className="mt-0.5 shrink-0" style={{ color: f.tone === "warn" ? TONE.warn.ink : f.tone === "ok" ? C.teal : C.sub }} />
              <span className="min-w-0 flex-1"><span className="block text-[12px]" style={{ color: C.sub }}>{t(f.label)}</span><span dir="auto" className="block [overflow-wrap:anywhere]" style={{ color: f.tone === "warn" ? TONE.warn.ink : C.ink, fontWeight: f.tone === "warn" ? 600 : 400 }}>{t(f.value)}</span></span></li>
          ); })}
        </ul>
        {v.host && (
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
            <a href={`https://${v.host}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline" style={{ color: C.link }}><ExternalLink size={12} /><bdi dir="ltr">{v.host}</bdi></a>
          </div>
        )}
      </section>
    )}

    {v.events.length > 0 && (
      <section className="mt-2 bg-white px-5 py-4" aria-label={t("Timeline")}>
        <p className="mb-2 flex items-center gap-1.5 text-[13px]" style={{ color: C.sub }}><ListChecks size={14} />{t("What they did, newest first")}</p>
        <ol className="relative space-y-3 before:absolute before:bottom-2 before:start-[11px] before:top-2 before:w-px before:bg-[#E9EDEF]">
          {v.events.map((e, i) => { const Icon = ICON[e.icon] ?? FALLBACK_ICON; return (
            <li key={i}><div className="flex items-start gap-3"><span className="relative z-[1] grid size-[23px] shrink-0 place-items-center rounded-full" style={{ background: C.panel, color: C.icon }}><Icon size={12.5} /></span>
              <span className="min-w-0 flex-1"><span dir="auto" className="block text-[13.5px] leading-[18px] [overflow-wrap:anywhere]" style={{ color: C.ink }}>{t(e.text)}</span><span className="block text-[12px]" style={{ color: C.sub }}>{dayOf(e.at)}</span></span></div></li>
          ); })}
        </ol>
      </section>
    )}
  </>;
}
/** The earlier name of this panel. Same component. */
export const SellerPanel = ContactPanel;
