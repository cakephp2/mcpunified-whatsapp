// The only place that reads environment variables: a ready-made host for the common case (one Postgres database, Whatssy, the
// AI key in the environment). Everything here can also be passed by hand to the pieces it calls.
//
//   WHATSSY_API_KEY          the Whatssy key of the business number          (no key = "not connected", nothing is sent)
//   WHATSSY_BASE_URL         optional, another Whatssy origin
//   ANTHROPIC_API_KEY        the AI agent's key                              (no key = the AI is "not set up")
//   WA_AI_MODEL_SMART        optional, default claude-sonnet-5-5
//   WA_AI_MODEL_FAST         optional, default claude-haiku-5-5
//   WA_PUBLIC_ORIGIN         the app's public origin, https://app.example.com
//   WA_VAPID_PUBLIC_KEY / WA_VAPID_PRIVATE_KEY / WA_VAPID_SUBJECT   optional, web push for the alert bell
import type { WaAuth, WaBrand, WaDatabase, WaHost, WaStorage } from "./host";
import type { WaContacts } from "./contacts";
import { createWhatssyProvider } from "./whatssy";

export function hostFromEnv(o: { db: WaDatabase; storage: WaStorage; contacts: WaContacts; auth: WaAuth; brand: Partial<WaBrand> & { name: string } } & Partial<Omit<WaHost, "db" | "storage" | "contacts" | "auth" | "brand">>, env: Record<string, string | undefined> = process.env): WaHost {
  const { db, storage, contacts, auth, brand, ...rest } = o;
  const vapid = env.WA_VAPID_PUBLIC_KEY && env.WA_VAPID_PRIVATE_KEY ? { publicKey: env.WA_VAPID_PUBLIC_KEY, privateKey: env.WA_VAPID_PRIVATE_KEY, subject: env.WA_VAPID_SUBJECT ?? "mailto:admin@example.com" } : undefined;
  return {
    db, storage, contacts, auth,
    provider: createWhatssyProvider({ apiKey: () => env.WHATSSY_API_KEY ?? "", baseUrl: env.WHATSSY_BASE_URL }),
    ai: { apiKey: env.ANTHROPIC_API_KEY, models: { ...(env.WA_AI_MODEL_SMART ? { smart: env.WA_AI_MODEL_SMART } : {}), ...(env.WA_AI_MODEL_FAST ? { fast: env.WA_AI_MODEL_FAST } : {}) } },
    push: vapid,
    ...rest,
    brand: { origin: (env.WA_PUBLIC_ORIGIN ?? "").replace(/\/$/, ""), mediaPath: "/api/wa/file", timezone: "UTC", adminPath: "/admin/whatsapp", ...brand },
  };
}
