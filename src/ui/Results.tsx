"use client";
// Who got a campaign's or an automation's message, one row per person, with what happened (sent, delivered, read,
// failed and why, skipped and why, replied, stopped). The same list shows a rehearsal: what would have been sent.
import { useCallback, useEffect, useRef, useState } from "react";
import { Ban, Check, CheckCheck, CircleSlash, Clock, FlaskConical, MessageCircle, MessageSquareReply, Send, TriangleAlert, Users, type LucideIcon } from "lucide-react";
import type { RecipientRow, Stats } from "../server/waMarketing";
import { REASON_LABEL, type Reason } from "../core/rules.ts";
import { openChat } from "./Alerts";
import { useWa } from "./config";
import { Btn, C, Chips, Empty, Pill, Skeleton, TONE, useFmt, type Tone, type ToastFn } from "./ui";

const STATUS: Record<string, { label: string; tone: Tone; Icon: LucideIcon }> = {
  queued: { label: "Waiting", tone: "neutral", Icon: Clock }, sending: { label: "Sending", tone: "info", Icon: Send }, sent: { label: "Sent", tone: "info", Icon: Check },
  delivered: { label: "Delivered", tone: "good", Icon: CheckCheck }, read: { label: "Read", tone: "good", Icon: CheckCheck }, failed: { label: "Failed", tone: "bad", Icon: TriangleAlert },
  skipped: { label: "Skipped", tone: "warn", Icon: CircleSlash }, cancelled: { label: "Cancelled", tone: "neutral", Icon: CircleSlash },
};
type Tab = "all" | "queued" | "sent" | "delivered" | "read" | "failed" | "skipped";

export function StatTiles({ stats, rehearsal }: { stats: Stats; rehearsal?: boolean }) {
  const { t } = useWa();
  const pct = (n: number) => (stats.sent ? ` · ${Math.round((n / stats.sent) * 100)}%` : "");
  const tiles: { label: string; value: number; sub?: string; tone?: Tone }[] = rehearsal
    ? [{ label: "Would be sent", value: stats.sent, tone: "good" }, { label: "Would be skipped", value: stats.skipped, tone: stats.skipped ? "warn" : undefined }, { label: "Still checking", value: stats.queued }]
    : [{ label: "Recipients", value: stats.total }, { label: "Sent", value: stats.sent }, { label: "Delivered", value: stats.delivered, sub: pct(stats.delivered) }, { label: "Read", value: stats.read, sub: pct(stats.read) },
      { label: "Replies", value: stats.replies, sub: pct(stats.replies), tone: stats.replies ? "good" : undefined }, { label: "Failed", value: stats.failed, tone: stats.failed ? "bad" : undefined },
      { label: "Skipped", value: stats.skipped + stats.cancelled }, { label: "Stops", value: stats.stops, tone: stats.stops ? "warn" : undefined }];
  return (
    <div className={`grid gap-2 ${rehearsal ? "grid-cols-3" : "grid-cols-2 sm:grid-cols-4"}`}>
      {tiles.map((x) => (
        <div key={x.label} className="rounded-lg bg-white px-3 py-2.5" style={{ boxShadow: `inset 0 0 0 1px ${C.line}` }}>
          <p className="truncate text-[12px]" style={{ color: C.sub }}>{t(x.label)}</p>
          <p className="text-[20px] font-semibold leading-tight tabular-nums" style={{ color: x.tone ? TONE[x.tone].ink : C.ink }}>{x.value.toLocaleString("en-US")}<span className="text-[12px] font-normal" style={{ color: C.sub }}>{x.sub}</span></p>
        </div>
      ))}
    </div>
  );
}

export function Results({ of, run, stats, toast }: { of: { campaignId: number } | { automationId: number }; run: number; stats: Stats; toast: ToastFn }) {
  const { t, api } = useWa(), { when } = useFmt();
  const [tab, setTab] = useState<Tab>("all");
  const [rows, setRows] = useState<RecipientRow[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const key = "campaignId" in of ? `c${of.campaignId}` : `a${of.automationId}`;
  const load = useCallback(async (offset: number) => {
    setBusy(true);
    try {
      const j = await api<{ rows: RecipientRow[]; more: boolean }>({ action: "recipients", ...of, run, status: tab === "all" ? null : tab, offset });
      setRows((r) => (offset ? [...(r ?? []), ...j.rows] : j.rows)); setMore(j.more);
    } catch (e) { setRows((r) => r ?? []); toast((e as Error).message, "error"); } finally { setBusy(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, run, tab, toast, api]);
  useEffect(() => { setRows(null); void load(0); }, [load]);
  // While it runs the numbers move: the first page follows them quietly (pages loaded after it stay as they are).
  const pulse = `${stats.total}/${stats.sent}/${stats.delivered}/${stats.read}/${stats.failed}/${stats.skipped}`, seen = useRef(pulse), count = useRef(0);
  count.current = rows?.length ?? 0;
  useEffect(() => { if (seen.current === pulse) return; seen.current = pulse; if (count.current <= 50) void load(0); }, [pulse, load]);
  const dry = run > 0;
  return (
    <div className="space-y-3">
      <Chips<Tab> label={t("Filter the recipients")} value={tab} onChange={setTab} items={[
        { id: "all", label: t("All"), icon: Users, count: stats.total }, { id: "queued", label: t("Waiting"), icon: Clock, count: stats.queued }, { id: "sent", label: dry ? t("Would send") : t("Sent"), icon: Check, count: stats.sent },
        ...(dry ? [] : [{ id: "delivered" as Tab, label: t("Delivered"), icon: CheckCheck, count: stats.delivered }, { id: "read" as Tab, label: t("Read"), icon: CheckCheck, count: stats.read }, { id: "failed" as Tab, label: t("Failed"), icon: TriangleAlert, count: stats.failed }]),
        { id: "skipped", label: t("Skipped"), icon: CircleSlash, count: stats.skipped + stats.cancelled }]} />
      <div className="overflow-hidden rounded-xl bg-white" style={{ boxShadow: `0 0 0 1px ${C.line}` }}>
        {rows === null ? <Skeleton rows={6} className="p-4" /> : rows.length === 0 ? <Empty icon={MessageCircle} title={t("Nobody here")} text={tab === "all" ? t("No recipient yet.") : t("No recipient in this state.")} /> : (
          <ul>
            {rows.map((r) => {
              const s = STATUS[r.status] ?? STATUS.queued!, why = r.reason ? t(REASON_LABEL[r.reason as Reason] ?? r.reason) : null, error = r.error ? t(r.error) : null;
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 last:border-b-0" style={{ borderColor: C.line }}>
                  <button type="button" onClick={() => openChat(r.phone)} title={t("Open this chat")} className="min-w-0 flex-1 cursor-pointer text-start hover:underline">
                    <span className="block truncate text-[14px]" style={{ color: C.ink }}><bdi>{r.name ?? `+${r.phone}`}</bdi></span>
                    <bdi dir="ltr" className="block truncate text-[12px]" style={{ color: C.sub }}>+{r.phone} · {r.template}</bdi>
                  </button>
                  {r.repliedAt && <Pill tone="good" icon={MessageSquareReply} title={t("Replied {when}", { when: when(r.repliedAt) })}>{t("Replied")}</Pill>}
                  {r.stopped && <Pill tone="warn" icon={Ban}>{t("Stopped")}</Pill>}
                  <Pill tone={dry && r.status === "sent" ? "good" : s.tone} icon={dry && r.status === "sent" ? FlaskConical : s.Icon}>{dry && r.status === "sent" ? t("Would send") : t(s.label)}</Pill>
                  <span className="w-[104px] shrink-0 text-end text-[12px] tabular-nums" style={{ color: C.sub }}>{when(r.readAt ?? r.deliveredAt ?? r.sentAt ?? r.dueAt)}</span>
                  {(why || error) && <p dir="auto" className="w-full text-[12.5px] leading-snug" style={{ color: r.status === "failed" ? TONE.bad.ink : C.sub }}>{why}{error && error !== why ? `${why ? ": " : ""}${error}` : ""}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {more && <div className="flex justify-center"><Btn icon={Clock} busy={busy} onClick={() => void load(rows?.length ?? 0)}>{t("Show 50 more")}</Btn></div>}
    </div>
  );
}
