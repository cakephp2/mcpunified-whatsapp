-- mcpunified-whatsapp: every table the engine uses (Postgres 13+).
--
-- Safe to run again and again: it only creates what is missing (CREATE … IF NOT EXISTS) and never drops, renames or rewrites
-- anything. applySchema(db) (src/server/postgres.ts) runs it; so does `psql -f schema.sql`.
--
-- Conventions
--   • Phone numbers are digits only, with the country code and no "+" (201001234567).
--   • A contact, an admin or a request is the HOST's: its id is kept as plain text, with no foreign key to the host's tables.
--   • With one Postgres schema per tenant, run this file once in each schema (search_path set to it).
--   • Nothing sends because a row exists here: every automation is created off, every campaign as a draft, the AI off.
--
-- The constraints marked SAFEGUARD are what makes a rule impossible to break even when two requests race or a process
-- restarts mid-send. Do not drop them.

-- ══ 1. Stop = silence ══════════════════════════════════════════════════════════════════════════════════════════════════════════
-- Numbers that asked to stop (tapped the Stop button of a template, wrote a stop word, or the team marked them).
-- The engine reads this table before EVERY send, of any kind.
CREATE TABLE IF NOT EXISTS wa_optouts (
  -- SAFEGUARD (stop = silence): one row per number. A second stop is a no-op, and "is this number stopped?" is one key look-up.
  phone      text PRIMARY KEY CHECK (phone ~ '^[1-9][0-9]{6,14}$'),
  how        text NOT NULL CHECK (how IN ('button', 'text', 'team')),
  by_email   text,                                  -- the teammate who marked it (how = 'team')
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ══ 2. Chats ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- Per chat: when they last wrote and when we last wrote (read from the provider's chat list by the tracking tick).
CREATE TABLE IF NOT EXISTS wa_contacts (
  phone       text PRIMARY KEY CHECK (phone ~ '^[1-9][0-9]{6,14}$'),
  name        text CHECK (name IS NULL OR length(name) <= 200),
  first_in_at timestamptz,
  last_in_at  timestamptz,                          -- their last message
  last_out_at timestamptz,                          -- our last message (team, AI, template)
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ══ 3. The welcome ═════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- A number typed at sign-up isn't proven to belong to the person who typed it. Each number gets the welcome once, ever, and the
-- daily cap is counted on this table: new accounts can't be used to make the business number write to many strangers.
CREATE TABLE IF NOT EXISTS wa_welcomes (
  -- SAFEGUARD (one welcome per number, ever): the insert of a number that already has a row is refused, so the welcome
  -- is not sent a second time whatever the number of sign-ups or retries.
  phone      text PRIMARY KEY CHECK (phone ~ '^[1-9][0-9]{6,14}$'),
  account_id text,                                  -- the host's id of the contact that got it
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_welcomes_created_idx ON wa_welcomes (created_at);

-- The template an admin chose as the welcome, per language. No row, or template_id NULL, = the built-in welcome.
CREATE TABLE IF NOT EXISTS wa_welcome_templates (
  lang          text PRIMARY KEY CHECK (lang IN ('en', 'ar')),
  template_id   text,                               -- the provider's id of the chosen template
  template_name text,
  template_lang text,
  header_format text,                               -- TEXT, IMAGE, VIDEO, DOCUMENT
  -- For a file header submitted from here: the link a send carries as header_media_url.
  media_url     text CHECK (media_url IS NULL OR (media_url ~ '^https://' AND char_length(media_url) <= 2100)),
  updated_by    text,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (template_id IS NULL OR (template_name IS NOT NULL AND template_lang IS NOT NULL))
);

-- ══ 4. Templates ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- The header file of a template submitted from here (a voice note played as a video, an image, a video, a PDF): its public
-- https link, kept here instead of relying on what the provider's template list returns. One row per name + language; a name
-- created again later replaces its row.
CREATE TABLE IF NOT EXISTS wa_template_media (
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 512),
  language    text NOT NULL CHECK (char_length(language) BETWEEN 2 AND 10),
  template_id text,                                 -- the provider's id, when the submit returned one
  format      text NOT NULL CHECK (format IN ('IMAGE', 'VIDEO', 'DOCUMENT')),
  media_url   text NOT NULL CHECK (media_url ~ '^https://' AND char_length(media_url) <= 2100),
  -- A voice note played as a video: {seconds, size, poster, audio, picture: {kind, line | url}}. NULL for any other header.
  voice       jsonb,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (name, language)
);

-- ══ 5. The AI agent ════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- One row: the master switch of all agents, and the moment it was switched on (older messages are the team's).
CREATE TABLE IF NOT EXISTS wa_ai_settings (
  id             int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled        boolean NOT NULL DEFAULT false,    -- off until an admin turns the AI on
  since          timestamptz NOT NULL DEFAULT now(),
  -- The four columns below belong to the single agent of older installs; the Default agent (wa_ai_agents) has them now.
  instructions   text CHECK (instructions IS NULL OR length(instructions) <= 12000),
  filters        jsonb NOT NULL DEFAULT '{}'::jsonb,
  team_pause_min int NOT NULL DEFAULT 30 CHECK (team_pause_min BETWEEN 0 AND 1440),
  max_per_hour   int NOT NULL DEFAULT 4 CHECK (max_per_hour BETWEEN 1 AND 30),
  agents_at      timestamptz,                       -- when those four were handed to the Default agent (NULL = not yet)
  updated_by     text,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
INSERT INTO wa_ai_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- One agent per group of countries; the Default agent answers every country no other agent has.
CREATE TABLE IF NOT EXISTS wa_ai_agents (
  id             bigserial PRIMARY KEY,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  emoji          text CHECK (emoji IS NULL OR char_length(emoji) BETWEEN 1 AND 16),
  is_default     boolean NOT NULL DEFAULT false,
  -- ISO 3166-1 alpha-2, upper case. Empty for the Default agent.
  countries      text[] NOT NULL DEFAULT '{}' CHECK (array_to_string(countries, ',') ~ '^([A-Z]{2}(,[A-Z]{2})*)?$'),
  instructions   text CHECK (instructions IS NULL OR char_length(instructions) <= 12000),   -- NULL = the built-in text
  filters        jsonb NOT NULL DEFAULT '{}',       -- {who, languages, hours: {mode, from, to, days, tz}, handover: [topics]}
  team_pause_min int NOT NULL DEFAULT 30 CHECK (team_pause_min BETWEEN 0 AND 1440),          -- steps back after a teammate's reply
  max_per_hour   int NOT NULL DEFAULT 4 CHECK (max_per_hour BETWEEN 1 AND 30),               -- answers a chat gets an hour
  enabled        boolean NOT NULL DEFAULT false,
  created_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     text,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  archived_at    timestamptz,                       -- "deleted" in the UI: the row stays, its answers keep their name
  CHECK (NOT is_default OR (countries = '{}' AND archived_at IS NULL))
);
-- At most one Default agent.
CREATE UNIQUE INDEX IF NOT EXISTS wa_ai_agents_one_default ON wa_ai_agents ((true)) WHERE is_default;

-- A country belongs to one agent at most (two agents answering the same chat would both write).
CREATE OR REPLACE FUNCTION wa_ai_agents_one_owner() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE other text; taken text;
BEGIN
  IF NEW.archived_at IS NOT NULL OR NEW.countries = '{}' THEN RETURN NEW; END IF;
  -- Two saves at once must not both pass the check.
  PERFORM pg_advisory_xact_lock(hashtext('wa_ai_agents.countries'));
  SELECT a.name, (SELECT c FROM unnest(a.countries) c WHERE c = ANY (NEW.countries) LIMIT 1) INTO other, taken
    FROM wa_ai_agents a WHERE a.id <> NEW.id AND a.archived_at IS NULL AND a.countries && NEW.countries LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'wa_ai_agents: % already belongs to the agent "%"', taken, other USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS wa_ai_agents_one_owner ON wa_ai_agents;
CREATE TRIGGER wa_ai_agents_one_owner BEFORE INSERT OR UPDATE OF countries, archived_at ON wa_ai_agents
  FOR EACH ROW EXECUTE FUNCTION wa_ai_agents_one_owner();

-- The Default agent always exists. It is on, and answers nothing until the master switch (wa_ai_settings.enabled) is on.
INSERT INTO wa_ai_agents (name, is_default, enabled, created_by)
SELECT 'Default agent', true, true, 'schema' WHERE NOT EXISTS (SELECT 1 FROM wa_ai_agents WHERE is_default);

-- Reply rules: "when they ask about X, answer with this text / link / file".
CREATE TABLE IF NOT EXISTS wa_ai_rules (
  id          bigserial PRIMARY KEY,
  agent_id    bigint REFERENCES wa_ai_agents(id),   -- NULL = shared by all agents
  position    int NOT NULL DEFAULT 0,
  enabled     boolean NOT NULL DEFAULT false,       -- a new rule is saved off; an admin switches it on
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  -- asks: the AI decides whether the message is about the topic · contains: exact words · the rest: an event of the contact
  when_kind   text NOT NULL CHECK (when_kind IN ('asks', 'contains', 'first_message', 'signed_up', 'store_created')),
  when_data   jsonb NOT NULL DEFAULT '{}',          -- asks {topic, examples[]} · contains {words[]} · signed_up / store_created {days}
  reply       jsonb NOT NULL DEFAULT '{}',          -- {mode: "fixed" | "ai", parts: [{kind: "text" | "link" | "media", …}], variants: {<language>: parts}}
  once        boolean NOT NULL DEFAULT true,
  handover    boolean NOT NULL DEFAULT false,
  move        text CHECK (move IS NULL OR move ~ '^[a-z_]{2,30}$'),   -- the contact's "next step" this rule belongs to, or NULL
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX IF NOT EXISTS wa_ai_rules_agent ON wa_ai_rules (agent_id, position) WHERE archived_at IS NULL;

-- Which rule fired in which chat, and when ("once" rules are checked here).
CREATE TABLE IF NOT EXISTS wa_ai_rule_uses (
  id         bigserial PRIMARY KEY,
  rule_id    bigint NOT NULL REFERENCES wa_ai_rules(id),
  agent_id   bigint REFERENCES wa_ai_agents(id),
  phone      text NOT NULL,
  -- sent: its messages left · team: it matched but was left to the team (the 24-hour window had closed, or the send failed)
  outcome    text NOT NULL CHECK (outcome IN ('sent', 'team')),
  note       text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_ai_rule_uses_rule ON wa_ai_rule_uses (rule_id, created_at DESC);
CREATE INDEX IF NOT EXISTS wa_ai_rule_uses_phone ON wa_ai_rule_uses (phone, rule_id);

-- Per chat: AI off, the last message handled, the team's last reply (the AI steps back for a while), the answer waiting for
-- its human-like pause, the hand-over to the team, and when the team last opened the chat (the unread badge counts from there).
CREATE TABLE IF NOT EXISTS wa_ai_chats (
  phone          text PRIMARY KEY CHECK (phone ~ '^[1-9][0-9]{6,14}$'),
  ai_off         boolean NOT NULL DEFAULT false,
  handled_at     timestamptz,
  human_at       timestamptz,
  pending_text   text,
  pending_for    timestamptz,
  due_at         timestamptz,
  read_at        timestamptz,
  handover_at    timestamptz,
  handover_topic text CHECK (handover_topic IS NULL OR length(handover_topic) <= 200),
  skip_reason    text CHECK (skip_reason IS NULL OR length(skip_reason) <= 40),
  agent_id       bigint REFERENCES wa_ai_agents(id),
  pending_parts  jsonb,                             -- what a matched rule adds to the pending answer
  pending_rule   bigint,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_ai_chats_due ON wa_ai_chats (due_at) WHERE pending_text IS NOT NULL;

-- What the AI sent (the chat labels those messages "AI"; the hourly limit counts the rows with seq = 0).
CREATE TABLE IF NOT EXISTS wa_ai_replies (
  id         bigserial PRIMARY KEY,
  phone      text NOT NULL,
  body       text NOT NULL,
  agent_id   bigint REFERENCES wa_ai_agents(id),
  rule_id    bigint,
  seq        smallint NOT NULL DEFAULT 0,           -- 0 = the first message of an answer
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_ai_replies_phone ON wa_ai_replies (phone, created_at DESC);
CREATE INDEX IF NOT EXISTS wa_ai_replies_agent ON wa_ai_replies (agent_id, created_at DESC);

-- ══ 6. Sending: limits, automations, campaigns ═════════════════════════════════════════════════════════════════════════════════
-- One row: the big pause switch, the throttle, the frequency cap, sending hours, the failure-rate stop, Meta's prices per
-- message (typed by the team, for cost estimates) and the last number-health check.
CREATE TABLE IF NOT EXISTS wa_mkt_settings (
  id            int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  paused        boolean NOT NULL DEFAULT false,     -- true: no campaign or automation message leaves
  paused_reason text,
  paused_at     timestamptz,
  paused_by     text,                               -- an admin's email, or 'system' (failure spike, Meta limit, quality drop)
  throttle_ms   int NOT NULL DEFAULT 3000 CHECK (throttle_ms BETWEEN 1000 AND 600000),
  daily_cap     int NOT NULL DEFAULT 250 CHECK (daily_cap BETWEEN 1 AND 100000),       -- different people a day (Meta's messaging limit)
  cap_day       int NOT NULL DEFAULT 1 CHECK (cap_day BETWEEN 1 AND 20),               -- our messages to one person per 24 h
  cap_week      int NOT NULL DEFAULT 2 CHECK (cap_week BETWEEN 1 AND 50),              -- … and per 7 days
  quiet_from    smallint NOT NULL DEFAULT 540 CHECK (quiet_from BETWEEN 0 AND 1439),   -- sending hours: minutes after midnight, the recipient's time
  quiet_to      smallint NOT NULL DEFAULT 1200 CHECK (quiet_to BETWEEN 1 AND 1440),
  fail_stop_pct int NOT NULL DEFAULT 20 CHECK (fail_stop_pct BETWEEN 1 AND 100),
  fail_window   int NOT NULL DEFAULT 50 CHECK (fail_window BETWEEN 10 AND 500),
  rates         jsonb NOT NULL DEFAULT '{}'::jsonb, -- {"EG": {"MARKETING": 0.1, "UTILITY": 0.005}, …} USD per delivered message
  rates_at      timestamptz,
  -- SAFEGUARD (pacing): the throttle's clock. A sender takes its slot with one UPDATE … WHERE last_send_at is old enough, so
  -- only one message leaves per throttle period, whatever the number of processes.
  last_send_at  timestamptz,
  health        jsonb,                              -- last number-health check (quality, recent delivery errors)
  health_at     timestamptz,
  updated_by    text,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO wa_mkt_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- "Send this template X after <trigger>, to <audience>". Created off.
CREATE TABLE IF NOT EXISTS wa_automations (
  id                bigserial PRIMARY KEY,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  template_id       text NOT NULL CHECK (length(template_id) <= 60),
  template_name     text NOT NULL CHECK (length(template_name) <= 512),
  template_lang     text NOT NULL CHECK (length(template_lang) <= 10),
  template_category text NOT NULL CHECK (template_category IN ('MARKETING', 'UTILITY')),
  alt_templates     jsonb NOT NULL DEFAULT '{}'::jsonb,   -- the same template in other languages: {"ar": {"id": "…", "name": "…"}}
  trigger           jsonb NOT NULL,                       -- {"type": "signup", "delay": 120} (delay in minutes)
  audience          jsonb NOT NULL DEFAULT '{}'::jsonb,
  variables         jsonb NOT NULL DEFAULT '[]'::jsonb,   -- one per {{n}}: {"field": "first_name", "fallback": {"en": "there"}}
  limits            jsonb NOT NULL DEFAULT '{}'::jsonb,   -- sending hours, weekdays, max a day, repeatable
  enabled           boolean NOT NULL DEFAULT false,
  rehearsal         boolean NOT NULL DEFAULT false,       -- on + rehearsal: written to wa_sends (run > 0), never sent
  run               int NOT NULL DEFAULT 0,               -- the rehearsal's number
  enabled_at        timestamptz,                          -- only trigger moments after this count: turning on never messages the backlog
  enabled_by        text,
  seeded_at         timestamptz,                          -- state triggers: people already in the state when it was turned on were noted
  paused_reason     text,                                 -- why the system turned it off
  last_run_at       timestamptz,
  last_error        text,
  created_by        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  archived_at       timestamptz                           -- "deleted" in the UI; its sends stay as history
);
CREATE INDEX IF NOT EXISTS wa_automations_template_idx ON wa_automations (template_name) WHERE archived_at IS NULL;

-- For triggers that are a state (credits low…): since when each person is in it.
CREATE TABLE IF NOT EXISTS wa_automation_state (
  automation_id bigint NOT NULL REFERENCES wa_automations(id) ON DELETE CASCADE,
  phone         text NOT NULL CHECK (phone ~ '^[1-9][0-9]{6,14}$'),
  since         timestamptz NOT NULL DEFAULT now(),
  -- SAFEGUARD (no backlog): already in the state when the automation was turned on = never messaged for it.
  backlog       boolean NOT NULL DEFAULT false,
  PRIMARY KEY (automation_id, phone)
);

-- A template to an audience, once: draft → scheduled / sending → done (or paused / cancelled). Created as a draft.
CREATE TABLE IF NOT EXISTS wa_campaigns (
  id                bigserial PRIMARY KEY,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  -- SAFEGUARD (confirm once): confirming is one UPDATE … WHERE status = 'draft' in the transaction that writes the recipients,
  -- so a second click finds no draft and writes nothing.
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'sending', 'paused', 'done', 'cancelled')),
  template_id       text CHECK (template_id IS NULL OR length(template_id) <= 60),
  template_name     text CHECK (template_name IS NULL OR length(template_name) <= 512),
  template_lang     text CHECK (template_lang IS NULL OR length(template_lang) <= 10),
  template_category text CHECK (template_category IS NULL OR template_category IN ('MARKETING', 'UTILITY')),
  alt_templates     jsonb NOT NULL DEFAULT '{}'::jsonb,
  audience          jsonb NOT NULL DEFAULT '{}'::jsonb,
  variables         jsonb NOT NULL DEFAULT '[]'::jsonb,
  schedule          jsonb NOT NULL DEFAULT '{}'::jsonb,   -- {"mode": "now" | "at" | "spread", "at": "…", "hours": 6}
  limits            jsonb NOT NULL DEFAULT '{}'::jsonb,
  rehearsal         boolean NOT NULL DEFAULT false,       -- the run in progress is a rehearsal (nothing is sent)
  run               int NOT NULL DEFAULT 0,               -- rehearsals done so far; wa_sends.run = this number during one
  rehearsed_at      timestamptz,
  start_at          timestamptz,
  excluded          jsonb,                                -- who was left out when it was confirmed: {"stopped": 7, "duplicate": 2, …}
  test_sent_at      timestamptz,
  test_sent_by      text,
  confirmed_at      timestamptz,
  confirmed_by      text,
  started_at        timestamptz,
  finished_at       timestamptz,
  paused_reason     text,
  paused_at         timestamptz,
  created_by        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  archived_at       timestamptz
);
CREATE INDEX IF NOT EXISTS wa_campaigns_live_idx ON wa_campaigns (status) WHERE status IN ('scheduled', 'sending', 'paused');

-- One row per person per campaign (or per automation occurrence), claimed before it is sent. run = 0 is real; run > 0 is a
-- rehearsal (written, never sent). Rows are never deleted: campaigns, automations and sends are archived, the history stays.
CREATE TABLE IF NOT EXISTS wa_sends (
  id            bigserial PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('campaign', 'automation', 'test')),
  campaign_id   bigint REFERENCES wa_campaigns(id),
  automation_id bigint REFERENCES wa_automations(id),
  occurrence    text NOT NULL DEFAULT '' CHECK (length(occurrence) <= 80),   -- automations: which trigger moment ('once' when not repeatable)
  run           int NOT NULL DEFAULT 0,             -- 0 = real; > 0 = that rehearsal
  phone         text NOT NULL CHECK (phone ~ '^[1-9][0-9]{6,14}$'),
  account_id    text,                               -- the host's id of the contact
  template_id   text NOT NULL CHECK (length(template_id) <= 60),
  template_name text NOT NULL CHECK (length(template_name) <= 512),
  language      text NOT NULL CHECK (length(language) <= 10),
  category      text NOT NULL CHECK (category IN ('MARKETING', 'UTILITY')),
  variables     jsonb NOT NULL DEFAULT '[]'::jsonb,
  body          text CHECK (body IS NULL OR length(body) <= 4000),           -- what was sent (or would be)
  -- SAFEGUARD (never twice): a row is claimed with UPDATE … SET status = 'sending' WHERE status = 'queued' before anything is
  -- sent, and a claimed row never goes back to 'queued' once the message was handed to the provider.
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'skipped', 'cancelled')),
  reason        text CHECK (reason IS NULL OR length(reason) <= 40),         -- why skipped / failed, as a short code
  error         text CHECK (error IS NULL OR length(error) <= 500),          -- the provider's own words
  due_at        timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz,                        -- automations: a trigger this old is skipped, not sent late
  claimed_at    timestamptz,
  sent_at       timestamptz,
  delivered_at  timestamptz,
  read_at       timestamptz,
  failed_at     timestamptz,
  next_check_at timestamptz,                        -- next delivery-status look-up
  checks        int NOT NULL DEFAULT 0,
  message_id    text CHECK (message_id IS NULL OR length(message_id) <= 120),
  wa_message_id text CHECK (wa_message_id IS NULL OR length(wa_message_id) <= 200),
  replied_at    timestamptz,                        -- their first message after it (within 3 days)
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'campaign') = (campaign_id IS NOT NULL)),
  CHECK ((kind = 'automation') = (automation_id IS NOT NULL))
);
-- SAFEGUARD (unique send per campaign + run + number): confirming a campaign twice, or two confirms racing, can't write a
-- second row for the same person, so nobody gets a campaign twice. (run separates each rehearsal from the real run.)
CREATE UNIQUE INDEX IF NOT EXISTS wa_sends_campaign_uq ON wa_sends (campaign_id, phone, run) WHERE campaign_id IS NOT NULL;
-- SAFEGUARD (unique send per automation + trigger moment + run + number): two evaluations of the same trigger moment (two
-- processes, a restart) queue one message, and a non-repeatable automation ('once') reaches a person a single time.
CREATE UNIQUE INDEX IF NOT EXISTS wa_sends_automation_uq ON wa_sends (automation_id, phone, occurrence, run) WHERE automation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS wa_sends_queue_idx ON wa_sends (due_at, id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS wa_sends_phone_idx ON wa_sends (phone, sent_at);
CREATE INDEX IF NOT EXISTS wa_sends_check_idx ON wa_sends (next_check_at) WHERE next_check_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS wa_sends_campaign_status_idx ON wa_sends (campaign_id, run, status) WHERE campaign_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS wa_sends_automation_idx ON wa_sends (automation_id, run, created_at) WHERE automation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS wa_sends_sent_idx ON wa_sends (sent_at) WHERE run = 0 AND sent_at IS NOT NULL;

-- ══ 7. Notices ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- Every notice that left (notices.ts: a message about something of the contact's, sent as a template or, inside the 24-hour
-- window, as plain text). Kept so a notice counts in the frequency cap like any other message of ours.
CREATE TABLE IF NOT EXISTS wa_notices (
  id            bigserial PRIMARY KEY,
  phone         text NOT NULL CHECK (phone ~ '^[1-9][0-9]{6,14}$'),
  how           text NOT NULL CHECK (how IN ('text', 'template')),
  template_name text,
  sent_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_notices_phone_idx ON wa_notices (phone, sent_at);

-- ══ 8. Alerts for the team ═════════════════════════════════════════════════════════════════════════════════════════════════════
-- Admin devices that turned the bell on (a Web Push subscription), one row per device.
CREATE TABLE IF NOT EXISTS wa_admin_push (
  endpoint   text PRIMARY KEY CHECK (endpoint LIKE 'https://%' AND length(endpoint) <= 1000),
  account_id text NOT NULL,                         -- the host's id of the admin
  p256dh     text NOT NULL CHECK (length(p256dh) <= 200),
  auth       text NOT NULL CHECK (length(auth) <= 100),
  user_agent text CHECK (length(user_agent) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  ok_at      timestamptz
);
CREATE INDEX IF NOT EXISTS wa_admin_push_account_idx ON wa_admin_push (account_id);

-- When each admin last had the admin page open and visible: present admins get a toast, no push.
CREATE TABLE IF NOT EXISTS wa_admin_presence (
  account_id text PRIMARY KEY,                      -- the host's id of the admin
  seen_at    timestamptz NOT NULL DEFAULT now()
);

-- Per chat: the last incoming message alerted, since when it waits for an answer, the stretch already emailed.
CREATE TABLE IF NOT EXISTS wa_alerts (
  phone         text PRIMARY KEY CHECK (phone ~ '^[1-9][0-9]{6,14}$'),
  alerted_at    timestamptz,                        -- the incoming message (its time) that was last pushed
  waiting_since timestamptz,                        -- first unanswered message of the current stretch; NULL once we answered
  emailed_for   timestamptz,                        -- the waiting_since already emailed (one email per stretch)
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Every push / email sent (the toast feed for admins on the page, and a record).
CREATE TABLE IF NOT EXISTS wa_alert_log (
  id         bigserial PRIMARY KEY,
  phone      text NOT NULL,
  name       text,
  body       text,
  kind       text NOT NULL CHECK (kind IN ('push', 'email')),
  sent_to    int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_alert_log_created_idx ON wa_alert_log (created_at);

-- ══ 9. The bundled Postgres adapters (optional) ════════════════════════════════════════════════════════════════════════════════
-- The default contact directory (postgresContacts): one row per person the business may write to. The host writes the rows;
-- a host that answers WaContacts from its own tables leaves this one empty.
CREATE TABLE IF NOT EXISTS wa_people (
  id           text PRIMARY KEY,                    -- the host's id of the contact
  phone        text,                                -- any common format; the engine keeps the digits
  name         text,
  email        text,
  locale       text,                                -- "en", "ar", "fr-FR"
  country      text,                                -- ISO 3166-1 alpha-2
  timezone     text,                                -- IANA zone
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  team         boolean NOT NULL DEFAULT false,      -- the business's own people and test contacts
  suspended    boolean NOT NULL DEFAULT false,
  source       text,                                -- where they came from (a UTM source, a referrer)
  -- Anything else: {"firstName": "Sara", "partnerId": "…", "orders": 12, "balance": 40, "photo": "https://…", …}
  attrs        jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS wa_people_phone_idx ON wa_people ((regexp_replace(phone, '\D', '', 'g')));

-- The default file store (postgresStorage): rule attachments, template headers, voice-note videos. Keys look like "wa/<file>".
CREATE TABLE IF NOT EXISTS wa_files (
  key          text PRIMARY KEY,
  content_type text NOT NULL,
  data         bytea NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
