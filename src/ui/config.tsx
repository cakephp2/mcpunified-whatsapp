"use client";
// What the screens need from the app they are mounted in: where the API is, the language, the brand, the time zone.
// <WhatsAppAdmin config={{…}} /> puts it in context; every screen reads it with useWa().
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { createT, type Dict, type TFn } from "../i18n/index";

export type WaSection = "chats" | "templates" | "ai" | "campaigns" | "limits";

export type WaUiConfig = {
  /** Where createWaHandlers is mounted. Default "/api/wa" → /api/wa/chats, /marketing, /media, /alerts, /file/<name>. */
  basePath?: string;
  /** "en", "ar"… Default "en". Arabic (and he/fa/ur) render right-to-left. */
  locale?: string;
  /** More languages, or other words for some sentences: { ar: { "Chats": "المحادثات" }, en: { "Seller": "Customer" } }. */
  dictionary?: Record<string, Dict>;
  brand?: {
    /** The business name shown in texts. Default "Your business". */
    name?: string;
    /** The brand color (the voice card, brand marks). Default WhatsApp teal #008069. */
    color?: string;
    /** A small mark for the brand card and the empty chat pane (an <img> or an svg). */
    logo?: ReactNode;
    /** What a contact is called: "customer" (default), "seller", "patient", "member"… lower case, singular. */
    contactWord?: string;
    /** Its plural. Default contactWord + "s". */
    contactWordPlural?: string;
  };
  /** IANA zone the team works in (times, schedules). Default: the browser's zone. */
  timezone?: string;
  /** The picture of a country's flag. Default `/flags/${code}.svg` (copy them from the package country-flag-icons). */
  flagUrl?: (code: string) => string;
  /** Which sections the rail shows. Default: all five. */
  sections?: WaSection[];
  /** Audience filters and automation triggers to offer (keys of core FILTERS / TRIGGERS). Default: all. */
  audienceFields?: string[];
  triggers?: string[];
  /** The bell with browser alerts for waiting chats. Default true. */
  alerts?: boolean;
  /** VAPID public key for web push (alerts). */
  pushPublicKey?: string;
  /** Where the section and the open chat are kept. Default: the address (?wa=templates&chat=<number>). */
  navigation?: { read(): { section?: string; chat?: string }; write(next: { section: string; chat?: string | null }, push: boolean): void };
  /** Prefix of what the screens keep in localStorage (an unsent template draft, the side panel's state). Default "wa". */
  storageKey?: string;
  /** Called when the server answers 428 { stepUp: true } (a second factor is needed). Resolve true to send the call again. */
  onStepUp?: () => Promise<boolean>;
  /** Replace fetch (tests, a mock, extra headers). */
  fetch?: typeof fetch;
};

export type WaUi = {
  t: TFn;
  basePath: string;
  brand: { name: string; color: string; logo: ReactNode; contactWord: string; contactWordPlural: string };
  timezone: string;
  flagUrl: (code: string) => string;
  sections: WaSection[];
  audienceFields: string[] | null;
  triggers: string[] | null;
  alerts: boolean;
  pushPublicKey: string | null;
  navigation: WaUiConfig["navigation"] | null;
  storageKey: string;
  /** POST {action,…} to the marketing endpoint (templates, AI agent, campaigns, limits). Throws Error(message) with .data. */
  api: <T>(body: Record<string, unknown>) => Promise<T>;
  /** POST {action,…} to the chats endpoint. */
  call: <T>(body: Record<string, unknown>) => Promise<T>;
  /** POST {action,…} to the alerts endpoint. */
  alertsCall: <T>(body: Record<string, unknown>) => Promise<T>;
  /** Uploads one file (multipart) to the media endpoint. */
  upload: <T>(file: Blob, name?: string) => Promise<T>;
  /** The path of a stored file: `${basePath}/file/<name>`. */
  mediaPath: string;
};

const Ctx = createContext<WaUi | null>(null);

export function buildWaUi(c: WaUiConfig = {}): WaUi {
  const basePath = (c.basePath ?? "/api/wa").replace(/\/$/, "");
  const t = createT(c.locale ?? "en", c.dictionary);
  const doFetch: typeof fetch = (...a) => (c.fetch ?? fetch)(...a);
  const sorry = "Something went wrong. Try again.";
  async function send<T>(path: string, init: RequestInit): Promise<T> {
    let r = await doFetch(`${basePath}/${path}`, init);
    if (r.status === 428 && c.onStepUp) {
      const j = (await r.clone().json().catch(() => ({}))) as { stepUp?: boolean };
      if (j.stepUp && (await c.onStepUp())) r = await doFetch(`${basePath}/${path}`, init);
    }
    const j = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw Object.assign(new Error(t(j.error ?? sorry)), { data: j, status: r.status });
    return j;
  }
  const post = <T,>(path: string) => (body: Record<string, unknown>) => send<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const word = c.brand?.contactWord ?? "customer";
  let zone = c.timezone;
  if (!zone) { try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* old browser */ } }
  return {
    t, basePath,
    brand: { name: c.brand?.name ?? "Your business", color: c.brand?.color ?? "#008069", logo: c.brand?.logo ?? null, contactWord: word, contactWordPlural: c.brand?.contactWordPlural ?? `${word}s` },
    timezone: zone || "UTC",
    flagUrl: c.flagUrl ?? ((code) => `/flags/${code}.svg`),
    sections: c.sections?.length ? c.sections : ["chats", "templates", "ai", "campaigns", "limits"],
    audienceFields: c.audienceFields ?? null, triggers: c.triggers ?? null,
    alerts: c.alerts !== false, pushPublicKey: c.pushPublicKey ?? null,
    navigation: c.navigation ?? null, storageKey: c.storageKey ?? "wa",
    api: (body) => post<never>("marketing")(body), call: (body) => post<never>("chats")(body), alertsCall: (body) => post<never>("alerts")(body),
    upload: (file, name) => { const body = new FormData(); body.append("file", file, name ?? (file instanceof File ? file.name : "file")); return send("media", { method: "POST", body }); },
    mediaPath: `${basePath}/file`,
  };
}

export function WaConfigProvider({ config, children }: { config?: WaUiConfig; children: ReactNode }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ui = useMemo(() => buildWaUi(config), [config?.basePath, config?.locale, config?.dictionary, config?.brand, config?.timezone, config?.flagUrl, config?.sections, config?.alerts, config?.navigation, config?.storageKey, config?.onStepUp, config?.fetch, config?.audienceFields, config?.triggers, config?.pushPublicKey]);
  return <Ctx.Provider value={ui}>{children}</Ctx.Provider>;
}
/** The config, the dictionary (`t`) and the API calls of the screen being drawn. */
export function useWa(): WaUi {
  const ui = useContext(Ctx);
  if (!ui) throw new Error("mcpunified-whatsapp: screens must be inside <WhatsAppAdmin> or <WaConfigProvider>.");
  return ui;
}
/** Only the dictionary. */
export const useT = (): TFn => useWa().t;
