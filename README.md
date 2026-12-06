# mcpunified-whatsapp

**A complete WhatsApp Business admin — chats, templates, AI agents per country, campaigns, automations — with Meta's rules built in.**

One React component and one route file give any Next.js app a WhatsApp space for its team:

- **Chats** that look and work like WhatsApp Web: two panes, unread badges, ticks, replies, reactions, links, a contact side panel, a phone layout.
- **Templates**: write, preview on a phone, check against Meta's rules as you type, submit for review, pair languages, voice note → video header, choose the welcome message.
- **AI Agent**: one agent per group of countries, plain-English instructions, office hours, hand-over to the team, reply rules (text, link, voice, image, video, PDF), a test chat.
- **Campaigns** and **automations**: audience builder, variables, schedule, cost estimate, "who is left out and why", a test to yourself, a rehearsal run, results.
- **Limits**: quiet hours, per-person caps, daily cap, number health, one switch that pauses everything.

It is not a thin UI kit. The part that matters is that it **will not let your team break WhatsApp's rules by accident**: see [Safeguards](#safeguards).

Text goes through a small dictionary (English and Arabic are bundled, right-to-left works). Brand name, color, logo, the word for a contact ("customer", "member", "patient"…) and the time zone are config.

| Chats | 24-hour window closed: templates only |
|---|---|
| ![Chats](docs/screenshots/d-02-chat-window-open.png) | ![Window closed](docs/screenshots/d-03-chat-window-closed-template-only.png) |

| Templates | Template editor |
|---|---|
| ![Templates](docs/screenshots/d-06-templates.png) | ![Template editor](docs/screenshots/d-07-template-form.png) |

| AI agents per country | Campaigns |
|---|---|
| ![AI Agent](docs/screenshots/d-09-ai-agent.png) | ![Campaigns](docs/screenshots/d-11-campaigns.png) |

| Limits | Arabic (RTL) |
|---|---|
| ![Limits](docs/screenshots/d-13-limits.png) | ![Arabic](docs/screenshots/d-14-arabic-chats.png) |

Phone (390 px): <img src="docs/screenshots/p-01-chats.png" width="180"> <img src="docs/screenshots/p-02-chat-window-open.png" width="180"> <img src="docs/screenshots/p-06-templates.png" width="180"> <img src="docs/screenshots/p-09-ai-agent.png" width="180">

All screenshots are in [docs/screenshots](docs/screenshots) (`d-*` = 1440 px, `p-*` = 390 px). They show the demo: every name, number and message is invented.

## Safeguards

Each rule lives once, as a pure function in [`src/core/safeguards.ts`](src/core/safeguards.ts), is unit-tested, and is called by the engine. The HTTP handlers apply the first four again for **any** backend, so a custom backend cannot skip them by accident.

| Rule | What it means | Where it is enforced |
|---|---|---|
| **24-hour customer-service window** | Free text and reactions leave only within 24 hours of the person's last message (closed 2 minutes early, to be safe). Outside it, only an approved template. The composer turns into a template picker and says why. | `canSendFreeForm`, `assertMaySend` · handlers (`409 window_closed` / `never_wrote`) · the AI checks before planning and before sending |
| **Stop = total silence** | A number that tapped "Stop messages", wrote a stop word (en / fr / ar) or was stopped by the team gets nothing: no reply, no template, no campaign, no welcome, no AI answer, no confirmation of the stop. Re-checked right before each send, including a live read of the chat's last message. | `isStopText`, `canSendAnything`, `lastMessageStop` · handlers (`409 stopped`) · table `wa_optouts` |
| **Meta's template rules** | Name, length limits, numbered blanks in order and each with an example, header / footer / button limits, a stop button on marketing templates, duplicates. Errors block the submit; the editor shows them in red. | `validateTemplate`, `mustPassTemplateRules` · handlers (`400 template_rules`) |
| **Second factor for mass actions** | Confirming a campaign, switching an automation or the AI **on**, changing the AI's instructions or the limits can ask for a code (your `auth.stepUp`). Switching **off**, pausing and stopping never ask. | `needsStepUp` in handlers |
| **One welcome per number** | A number gets the welcome once, ever; plus a daily cap (200) and a per-network cap (5 a day). | `mayWelcome` · unique row in `wa_welcomes` |
| **Send limits** | Quiet hours and weekdays in the recipient's own time zone, at most N templates per person per day and per week (campaigns, automations, the welcome and notices all count), a daily cap of people, a throttle between sends, max per day per campaign. | `sendingHours`, `overFrequencyCap`, `alreadyGot`, `sendDecision` · `wa_mkt_settings` |
| **Number health** | When WhatsApp refuses templates for an account reason (payment, eligibility, quality drop) or too many sends fail, everything pauses by itself and the team is told. | `classifyError`, `blockingProblem`, `healthPause`, `afterFailureDecision` |
| **Rehearsal (dry) runs** | A campaign or automation can run "for real" without sending: every row is written with the exact text each person would get and why others are skipped. | `confirmDecision`, `isRehearsalRun` |
| **Reviewed count** | A campaign leaves only after an explicit confirm that carries the number of people the admin saw; if the audience grew meanwhile, it is refused. Tests go to the admin's own number only. | `confirmDecision`, `assertMayConfirm` |
| **Never twice** | One row per campaign + run + number, and per automation + moment + number, enforced by unique indexes: a crash, a retry or two servers cannot send the same message twice. | `sendKey`, `SEND_UNIQUE_INDEXES` · indexes on `wa_sends` |
| **Who may be written to** | Never: no number, a duplicate number, the team (unless asked), a suspended contact, a stopped number, US numbers for marketing, someone who already got it, someone contacted recently. The preview lists each group. | `whyNot` |

Tests: `npm test` runs 98 unit tests of the core (`src/core/*.test.ts`), the handler tests (`test/handlers.test.mts`) and an end-to-end run of the engine on an in-memory Postgres with a fake provider (`test/engine.test.mts`). Nothing real is contacted.

## Try it

```bash
npm install
npm run demo        # http://localhost:3477  (add ?lang=ar for Arabic)
```

The demo ([demo/](demo)) is a small Next.js app on an in-memory mock backend: no keys, no database, nothing is sent.

## Install in a Next.js app

The package ships TypeScript source (React 19, Next.js 15+, Tailwind CSS v4).

```bash
npm install github:<owner>/mcpunified-whatsapp lucide-react
# for the default engine: pg   ·   optional: @anthropic-ai/sdk (AI agent), sharp + ffmpeg (voice → video), web-push (alert bell)
```

`next.config`:

```js
export default { transpilePackages: ["mcpunified-whatsapp"] };
```

Styles — with Tailwind v4, in your global CSS:

```css
@import "tailwindcss";
@import "mcpunified-whatsapp/tailwind.css";
```

Without Tailwind: `import "mcpunified-whatsapp/styles.css"` (prebuilt). Flags are read from `/flags/<CC>.svg` by default: copy them from the `country-flag-icons` package (`3x2/*.svg`) or pass `flagUrl`.

### 1. The page

```tsx
"use client";
import { WhatsAppAdmin } from "mcpunified-whatsapp/ui";

export default function Page() {
  return (
    <div style={{ height: "100dvh" }}>
      <WhatsAppAdmin config={{
        basePath: "/api/wa",
        locale: "en",                       // "ar" renders right-to-left
        timezone: "Europe/London",
        brand: { name: "Acme", color: "#1F4E79", contactWord: "customer" },
      }} />
    </div>
  );
}
```

`WaUiConfig` (all optional): `basePath`, `locale`, `dictionary` (more languages or other words), `brand { name, color, logo, contactWord, contactWordPlural }`, `timezone`, `flagUrl`, `sections` (which of chats / templates / ai / campaigns / limits), `audienceFields` and `triggers` (hide filters and triggers that mean nothing in your business), `alerts`, `pushPublicKey`, `navigation`, `storageKey`, `onStepUp`, `fetch`.

### 2. The route — `app/api/wa/[...wa]/route.ts`

```ts
import { Pool } from "pg";
import { createWa, hostFromEnv, createPostgresDatabase, postgresContacts, postgresStorage } from "mcpunified-whatsapp/server";

const db = createPostgresDatabase(new Pool({ connectionString: process.env.DATABASE_URL }));
const wa = createWa(hostFromEnv({
  db,
  storage: postgresStorage(db),            // or fsStorage("/var/wa-files"), or your S3 / R2
  contacts: postgresContacts(db),          // or your own: see "Contacts"
  auth: { admin: async (req) => myAdminOf(req) /* → { id, email, tenantId? } | null */ },
  brand: { name: "Acme", timezone: "Europe/London", adminPath: "/admin/whatsapp" },
}));
export const { GET, POST } = wa.handlers;
```

That mounts `POST /api/wa/chats`, `/marketing`, `/media`, `/alerts` and `GET /api/wa/file/<name>`.

### 3. The schema

Apply [`schema/schema.sql`](schema/schema.sql) once (idempotent: `CREATE TABLE IF NOT EXISTS`, additive), or `await applySchema(db)`.

### 4. The timers

The engine polls: run them from a long-lived Node process (`startWaTicker(host)`) or call `tickWa(host, "sends" | "tracking" | "ai" | "alerts")` from a cron or a worker (sends every second, AI every 8 s, alerts every 15 s, tracking every 20 s). A provider webhook can call `onInbound(host, { phone, text, buttonId })` to answer at once.

New contact gave a number → `sendWelcome({ contactId, phone, locale, ip })` (inside `runWithHost`). A transactional notice → `sendNotice({ phone, template, text })`.

## Environment variables

Read only by `hostFromEnv` (names only; pass values by hand if you prefer):

| Name | For |
|---|---|
| `WHATSSY_API_KEY` | the WhatsApp provider key (none = "not connected", nothing is sent) |
| `WHATSSY_BASE_URL` | optional, another provider origin |
| `ANTHROPIC_API_KEY` | the AI agent (none = "not set up", it never answers) |
| `WA_AI_MODEL_SMART` | optional, default `claude-sonnet-5-5` |
| `WA_AI_MODEL_FAST` | optional, default `claude-haiku-5-5` |
| `WA_PUBLIC_ORIGIN` | your app's public origin (links in messages, stored files) |
| `WA_VAPID_PUBLIC_KEY`, `WA_VAPID_PRIVATE_KEY`, `WA_VAPID_SUBJECT` | optional, web push for the alert bell |

Your `DATABASE_URL` (or however you build the `pg` Pool) is yours.

## The adapter interfaces

Three levels, from the least to the most work:

**`WaHost`** ([src/server/host.ts](src/server/host.ts)) — keep the engine, plug your app in:

```ts
interface WaHost {
  db: WaDatabase;          // query(sql, params, tenantId?) + transaction(fn, tenantId?)   → createPostgresDatabase(pool)
  storage: WaStorage;      // put(key, data, contentType, tenantId?) / get(key, tenantId?)
  provider: WaProvider;    // the WhatsApp service                                         → createWhatssyProvider({ apiKey })
  contacts: WaContacts;    // who your customers are
  auth: WaAuth;            // admin(req) → { id, email, tenantId? } | null ; stepUp?(req, admin, action)
  brand: WaBrand;          // name, origin, mediaPath, timezone, adminPath, teamEmails?, color?, cardMark?
  ai?: WaAiConfig;         // apiKey, models { smart, fast }, baseURL, knowledge, onUsage
  notify?, audit?, rateLimit?, onRequest?, welcome?, systemTemplates?, sender?, push?
}
```

**`WaContacts`** ([src/server/contacts.ts](src/server/contacts.ts)) — the engine knows WhatsApp, you know your customers:

```ts
interface WaContacts {
  list(tenantId?): Promise<ContactRecord[]>;                    // audiences and automations filter on these facts
  cards(phones, tenantId?): Promise<Map<string, WaContactCard>>; // name / email / photo beside a chat
  view?(phone, card, tenantId?): Promise<ContactView | null>;    // the side panel + the AI's context: facts, timeline, next move
  moves?: { key, title }[];                                      // "next steps" reply rules can be tied to
}
```

`ContactRecord` needs `id, phone, name, email, locale, createdAt`; everything else (country, source, last seen, and commerce facts such as orders or balance) is optional. `postgresContacts(db)` reads the bundled `wa_people` table.

**`WaProvider`** ([src/server/provider.ts](src/server/provider.ts)) — the service that talks to WhatsApp. Whatssy is the first implementation ([src/server/whatssy.ts](src/server/whatssy.ts)); the Meta Cloud API or another BSP can be added by implementing the same 12 methods (`listConversations`, `getMessages`, `sendMessage`, `sendTemplate`, `sendReaction`, `listTemplates`, `createTemplate`, `deleteTemplate`, `refreshTemplates`, `getAccount`, `getMessageStatus`, `triggerFlow?`).

**`WaBackend`** ([src/server/backend.ts](src/server/backend.ts)) — replace the engine entirely (another database, a remote service, a mock). The handlers take any `WaBackend`:

```ts
import { createWaHandlers } from "mcpunified-whatsapp/server";
export const { GET, POST } = createWaHandlers({ backend: myBackend, auth });
```

It has one typed method per thing the screens do, grouped as `status`, `chatState`, `chats`, `settings`, `templates`, `audience`, `automations`, `campaigns`, `ai`, `media`, `alerts?`. `createEngineBackend(host)` is the default one; [demo/lib/mockBackend.ts](demo/lib/mockBackend.ts) is an in-memory one. If you write your own, call the functions of `mcpunified-whatsapp/core` for every decision about sending.

**Multi-tenant**: every adapter method takes an optional `tenantId` last. It comes from `auth.admin(req).tenantId`, flows through the engine, and reaches your `db.query` / `storage` / `provider` / `contacts`. With the Postgres adapter, `createPostgresDatabase(pool, { schemaFor: (tenantId) => "tenant_" + tenantId })` gives each tenant its own schema. In-memory caches are kept per tenant.

## Schema

[`schema/schema.sql`](schema/schema.sql), 23 tables, all prefixed `wa_`, no foreign key to your tables:

- people and consent: `wa_people` (default contact directory), `wa_contacts` (last in / out per number), `wa_optouts`
- welcome: `wa_welcomes`, `wa_welcome_templates`, `wa_template_media`
- AI: `wa_ai_settings`, `wa_ai_agents`, `wa_ai_rules`, `wa_ai_rule_uses`, `wa_ai_chats`, `wa_ai_replies`
- sending: `wa_mkt_settings`, `wa_campaigns`, `wa_automations`, `wa_automation_state`, `wa_sends`, `wa_notices`
- alerts: `wa_alerts`, `wa_alert_log`, `wa_admin_push`, `wa_admin_presence`
- files: `wa_files` (for `postgresStorage`)

The unique constraints that enforce a safeguard are commented in the file. On a fresh install the AI's master switch is **off**.

## Languages

`t("English sentence", { blanks })` — the key is the English text. Arabic is in [src/i18n/ar](src/i18n/ar). Add a language or change words through config:

```ts
config={{ locale: "fr", dictionary: { fr: { "Chats": "Discussions", "New template": "Nouveau modèle" } } }}
```

Sentences the server composes with names or numbers inside (some validation messages, pause reasons) are English.

## Package layout

```
src/core/      pure rules, no IO: safeguards, templateRules, rules (audience, triggers, limits), agentRules, welcomeRules  (+ tests)
src/server/    host.ts · provider.ts · contacts.ts · backend.ts · handlers.ts · engine.ts · postgres.ts · whatssy.ts · env.ts
               chats.ts · waMarketing.ts · waAudience.ts · waWelcome.ts · waAgents.ts · whatsappAi.ts · notices.ts · alerts.ts · waVoiceVideo.ts
src/ui/        WhatsAppAdmin.tsx (rail + chats) · Templates · TemplateForm · VoiceHeader · Welcome · AiAgent · AgentRules
               Campaigns · Audience · AutomationEditor · Limits · Results · Rules · ContactPanel · Alerts · StepUp · ui.tsx · kit/ (Select, Confirm)
src/i18n/      createT + Arabic
schema/        schema.sql
demo/          Next.js app with an in-memory mock backend
test/          handler and engine tests
```

Imports: `mcpunified-whatsapp` (core, safe everywhere) · `mcpunified-whatsapp/ui` (client) · `mcpunified-whatsapp/server` (Node only) · `mcpunified-whatsapp/core`.

## Scripts

`npm run typecheck` · `npm test` · `npm run demo` · `npm run build:demo` · `npm run build:css` (the prebuilt stylesheet) · `npm run scan` (secret / personal-data scan, run before every commit).

## Good to know

- The alert bell's web push needs a service worker at your site root (default `/wa-sw.js`) that shows a notification on `push` (payload `{ title, body, tag, url }`) and opens `url` on click. Without `pushPublicKey` the bell is hidden and only in-page alerts show.
- Voice note → video header needs `ffmpeg` on the server and the `sharp` package; without them the action answers with a clear sentence.
- The audience model carries commerce facts (stores, products, orders, revenue, credits). They are optional: leave them out of `ContactRecord` and hide their filters with `audienceFields` / `triggers`.
- The team's free-text replies are checked against the 24-hour window on the server with one extra read of the chat per send.

## License

MIT. See [LICENSE](LICENSE).
