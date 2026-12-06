"use client";
// Alerts for chats that wait for an answer.
//   <WaPresence/> — on every page of the team's space: pings every 20 s while the page is visible (so this person gets no push), and
//                   shows a toast + a soft sound for an unanswered message instead. Clicking the toast opens that chat.
//   <WaBell/>     — the ring button in the screen's header: this device gets a push for unanswered messages (Web Push, through the
//                   service worker at `swPath`). Off (Bell) · on (BellRing, green) · blocked by the browser (BellOff, how to
//                   unblock). On iPhone it works only from the Home Screen app, so Safari tabs get that hint instead.
//                   Without a `pushPublicKey` in the config there is no bell: only the in-page alerts work.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { askConfirm } from "./kit/Confirm";
import { Bell, BellOff, BellRing, Loader2, X } from "lucide-react";
import { useWa, type WaUiConfig } from "./config";

/** Fired on window with the number as `detail`: the screen opens that chat. */
export const OPEN_CHAT_EVENT = "wa:open-chat";
/** Where the service worker that shows the pushes is served, unless <WaBell swPath> says otherwise. */
export const DEFAULT_SW_PATH = "/wa-sw.js";
const digits = (phone: string) => String(phone ?? "").replace(/\D/g, "");
/** The address of a chat on the page being shown: the same page with ?wa=chats&chat=<number>. */
export function chatHref(phone: string): string {
  const u = new URL(location.href);
  u.searchParams.set("wa", "chats"); u.searchParams.set("chat", digits(phone));
  return `${u.pathname}${u.search}${u.hash}`;
}
// The config's own way of keeping the section and the chat, when it has one (set by the bell and the presence while mounted).
let navigation: WaUiConfig["navigation"] | null = null;
function useNavigation() {
  const { navigation: nav } = useWa();
  useEffect(() => { navigation = nav; return () => { if (navigation === nav) navigation = null; }; }, [nav]);
}

/** Opens a chat in the screen on this page: tells the screen, and keeps the chat in the address (or in the config's navigation). */
export function openChat(phone: string) {
  const n = digits(phone);
  if (!n) return;
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_EVENT, { detail: n }));
  if (navigation) navigation.write({ section: "chats", chat: n }, false);
  else history.replaceState(history.state, "", chatHref(n));
}

/** WhatsApp's mark, drawn here so no picture file is needed. */
export function WaMark({ className }: { className?: string }) {
  return <svg viewBox="0 0 24 24" aria-hidden className={className} fill="#25D366"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" /></svg>;
}

/** A soft two-note chime, quiet (the page is open, the person is there). */
function chime() {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    [[880, 0], [1318.5, 0.16]].forEach(([f, d]) => {
      const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + d!;
      o.type = "sine"; o.frequency.value = f!;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.07, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.5);
    });
    setTimeout(() => void ctx.close(), 1200);
  } catch { /* no audio */ }
}

type Alert = { id: string; phone: string; name: string | null; body: string | null };

export function WaPresence({ onOpen = openChat }: {
  /** What a click on a toast does. Default: opens the chat in the screen on this page. On a page without the screen, go to it:
   *  `onOpen={(phone) => location.assign("/whatsapp?wa=chats&chat=" + phone)}`. */ onOpen?: (phone: string) => void;
}) {
  const { t, alertsCall } = useWa();
  useNavigation();
  const since = useRef<string | null>(null);
  const [shown, setShown] = useState<Alert[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const drop = useCallback((id: string) => { setShown((s) => s.filter((a) => a.id !== id)); clearTimeout(timers.current.get(id)); }, []);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const j = await alertsCall<{ now: string; alerts: Alert[] }>({ action: "ping", since: since.current });
        since.current = j.now;
        if (stop || !j.alerts.length) return;
        chime();
        setShown((s) => [...s, ...j.alerts.filter((a) => !s.some((x) => x.id === a.id))].slice(-3));
        for (const a of j.alerts) timers.current.set(a.id, setTimeout(() => drop(a.id), 12_000));
      } catch { /* offline or not set up: try again next tick */ }
    };
    void tick();
    const every = setInterval(() => void tick(), 20_000);
    const vis = () => { if (document.visibilityState === "visible") void tick(); };
    document.addEventListener("visibilitychange", vis);
    return () => { stop = true; clearInterval(every); document.removeEventListener("visibilitychange", vis); };
  }, [drop, alertsCall]);

  if (!shown.length || typeof document === "undefined") return null;
  return createPortal(
    <div dir={t.rtl ? "rtl" : "ltr"} className="wa-root fixed bottom-5 end-5 z-[70] flex w-[min(92vw,360px)] flex-col gap-2 max-md:bottom-24" aria-live="polite">
      {shown.map((a) => (
        <div key={a.id} role="status" className="flex items-start gap-3 rounded-xl bg-[#111B21] p-3 text-white shadow-[0_8px_24px_rgba(11,20,26,0.35)]">
          <button type="button" onClick={() => { drop(a.id); onOpen(digits(a.phone)); }} className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 text-start">
            <WaMark className="mt-0.5 size-8 shrink-0" />
            <span className="min-w-0">
              <span className="block truncate text-[13.5px] font-semibold">{a.name ? <bdi>{a.name}</bdi> : <span dir="ltr">+{a.phone}</span>}</span>
              <span dir="auto" className="line-clamp-2 block text-[13px] text-white/75">{a.body || t("New message")}</span>
              <span className="mt-1 block text-[12px] font-medium text-[#25D366]">{t("Waiting for a reply · Open chat")}</span>
            </span>
          </button>
          <button type="button" onClick={() => drop(a.id)} aria-label={t("Close")} className="shrink-0 cursor-pointer text-white/55 hover:text-white"><X size={15} /></button>
        </div>
      ))}
    </div>, document.body);
}

type BellState = "loading" | "off" | "on" | "blocked" | "unsupported" | "ios";
const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
const vapidKey = (key: string) => {
  const raw = atob(key.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (key.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

export function WaBell({ onToast, swPath = DEFAULT_SW_PATH }: {
  onToast: (text: string, tone?: "ok" | "error") => void;
  /** The service worker that shows the pushes. An app that already has a service worker passes its own (two workers can't share a scope). */ swPath?: string;
}) {
  const { t, alertsCall, pushPublicKey, brand } = useWa();
  useNavigation();
  const [state, setState] = useState<BellState>("loading");
  const [busy, setBusy] = useState(false);

  const read = useCallback(async () => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) { setState(isIos() && !standalone() ? "ios" : "unsupported"); return; }
    if (Notification.permission === "denied") { setState("blocked"); return; }
    try {
      const reg = await navigator.serviceWorker.getRegistration(swPath);
      const sub = await reg?.pushManager.getSubscription();
      if (!sub || Notification.permission !== "granted") { setState("off"); return; }
      const j = await alertsCall<{ on: boolean }>({ action: "status", endpoint: sub.endpoint });
      setState(j.on ? "on" : "off");
    } catch { setState("off"); }
  }, [alertsCall, swPath]);
  useEffect(() => { if (pushPublicKey) void read(); }, [read, pushPublicKey]);
  // No push key in the config: the server can't push, so there is nothing to opt in to. The in-page alerts still work.
  if (!pushPublicKey) return null;
  const key = pushPublicKey;

  async function toggle() {
    if (busy) return;
    if (state === "ios") {
      await askConfirm({ title: t("Alerts on iPhone"), body: t("iPhone shows notifications only from the Home Screen app. In Safari tap Share › Add to Home Screen, open {brand} from there, come back to this screen and tap the bell.", { brand: brand.name }), confirm: t("Got it"), tone: "neutral" });
      return;
    }
    if (state === "unsupported") { onToast(t("This browser can't show notifications. Try Chrome, Edge or Safari."), "error"); return; }
    if (state === "blocked") {
      await askConfirm({ title: t("Notifications are blocked"), body: t("This browser blocks notifications from {site}. Click the icon at the start of the address bar › Site settings › Notifications › Allow, reload the page, then tap the bell again.", { site: location.host }), confirm: t("Got it"), tone: "neutral" });
      await read();
      return;
    }
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.register(swPath);
      await navigator.serviceWorker.ready;
      if (state === "on") {
        const sub = await reg.pushManager.getSubscription();
        // The subscription stays (the app's other notifications may use it); only these alerts stop for this device.
        if (sub) await alertsCall({ action: "off", endpoint: sub.endpoint });
        setState("off"); onToast(t("WhatsApp alerts off on this device"));
        return;
      }
      const perm = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      if (perm !== "granted") { setState(perm === "denied" ? "blocked" : "off"); if (perm === "denied") onToast(t("Notifications were blocked in this browser"), "error"); return; }
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKey(key) }));
      await alertsCall({ action: "on", ...sub.toJSON() });
      setState("on"); onToast(t("WhatsApp alerts on: this device rings for messages nobody answers"));
    } catch (e) { onToast((e as Error).message || t("Couldn't turn alerts on"), "error"); }
    finally { setBusy(false); }
  }

  const label = state === "on" ? t("Alerts on for this device. Messages nobody answers ring here (not while you have this page open). Click to turn off.")
    : state === "blocked" ? t("Notifications are blocked in this browser. Click to see how to allow them.")
    : state === "ios" ? t("Get alerts on this iPhone (from the Home Screen app)") : t("Ring this device for WhatsApp messages nobody answers");
  const on = state === "on";
  return (
    <button type="button" onClick={() => void toggle()} disabled={state === "loading"} aria-pressed={on} aria-label={label} title={label}
      className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-full transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-50"
      style={on ? { background: "#E7FCE3", color: "#008069" } : { color: state === "blocked" ? "#EA0038" : "#54656F" }}>
      {busy || state === "loading" ? <Loader2 size={18} className="animate-spin" /> : on ? <BellRing size={18} /> : state === "blocked" ? <BellOff size={18} /> : <Bell size={18} />}
    </button>
  );
}
