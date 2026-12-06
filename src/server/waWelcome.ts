// Templates › Used for › Welcome message. Server only.
// An admin chooses which approved Utility template a new contact gets as the welcome, per language (the languages of
// core/welcomeRules.ts: Arabic for people who use the product in Arabic, English for everyone else). Nothing chosen = the built-in
// welcome (core/welcomeRules.ts says which calls are made; whatssy.ts makes them, after the same checks as always: stop =
// silence, one welcome per number). Saving a choice sends nothing: it only decides what the next new contact receives.
import { query } from "./host";
import { forgetTemplates, listTemplates, ownHeaderLink } from "./waMarketing";
import { WELCOME_LANGS, welcomeProblem, type WelcomeLang } from "../core/welcomeRules.ts";

export type WelcomeChoice = {
  lang: WelcomeLang;
  /** The chosen template; null = the built-in welcome. `problem` = why it isn't sent right now (the built-in one goes instead). */
  picked: { id: string; name: string; language: string; headerFormat: string | null; mediaUrl: string | null; problem: string | null; by: string | null; at: string } | null;
  /** The built-in welcome for this language, and whether WhatsApp approves it now. */
  builtin: { name: string; id: string | null; approved: boolean };
};
type Row = { lang: WelcomeLang; template_id: string; template_name: string; template_lang: string; header_format: string | null; media_url: string | null; updated_by: string | null; updated_at: Date };

/** Both languages, with what is chosen now. */
export async function welcomeView(): Promise<WelcomeChoice[]> {
  const [all, rows] = await Promise.all([
    listTemplates(),
    query<Row>("SELECT lang, template_id, template_name, template_lang, header_format, media_url, updated_by, updated_at FROM wa_welcome_templates WHERE template_id IS NOT NULL").then((r) => r.rows),
  ]);
  return WELCOME_LANGS.map(({ lang, builtin }): WelcomeChoice => {
    const r = rows.find((x) => x.lang === lang), live = r ? all.find((t) => t.id === r.template_id) : undefined, own = all.find((t) => t.name === builtin);
    return {
      lang,
      picked: r ? { id: r.template_id, name: r.template_name, language: r.template_lang, headerFormat: r.header_format, mediaUrl: r.media_url, by: r.updated_by, at: r.updated_at.toISOString(),
        problem: live ? welcomeProblem(live, lang) : "It isn't on the number any more: it was deleted." } : null,
      builtin: { name: builtin, id: own?.id ?? null, approved: own?.status === "APPROVED" },
    };
  });
}

/** Saves the choice. `raw.en` / `raw.ar`: a template id, null (back to the built-in welcome), or absent (not touched). Both are
 *  checked before anything is written, so a refused choice changes nothing. */
export async function saveWelcome(raw: Record<string, unknown>, by: string): Promise<WelcomeChoice[]> {
  const all = await listTemplates(0);
  const rows: { lang: WelcomeLang; template_id: string | null; template_name: string | null; template_lang: string | null; header_format: string | null; media_url: string | null }[] = [];
  for (const { lang, label, builtin } of WELCOME_LANGS) {
    const v = raw[lang];
    if (v === undefined) continue;
    const t = v === null || v === "" ? null : all.find((x) => x.id === String(v));
    if (t === undefined) throw new Error(`The template chosen for the ${label} welcome isn't on the number any more. Pick another one.`);
    // The built-in template chosen by hand is the same as choosing nothing.
    if (!t || t.name === builtin) { rows.push({ lang, template_id: null, template_name: null, template_lang: null, header_format: null, media_url: null }); continue; }
    const problem = welcomeProblem(t, lang);
    if (problem) throw new Error(`${t.name} can't be the ${label} welcome. ${problem}`);
    const file = !!t.header && ["IMAGE", "VIDEO", "DOCUMENT"].includes(t.header.format);
    // Only a link recorded here at submit is sent as header_media_url; for a template made elsewhere the provider uses its sample.
    rows.push({ lang, template_id: t.id, template_name: t.name, template_lang: t.language, header_format: t.header?.format ?? null, media_url: file ? await ownHeaderLink(t) : null });
  }
  if (!rows.length) throw new Error("Nothing to save.");
  await query(
    `INSERT INTO wa_welcome_templates (lang, template_id, template_name, template_lang, header_format, media_url, updated_by)
     SELECT x.lang, x.template_id, x.template_name, x.template_lang, x.header_format, x.media_url, $2
       FROM jsonb_to_recordset($1::jsonb) AS x(lang text, template_id text, template_name text, template_lang text, header_format text, media_url text)
     ON CONFLICT (lang) DO UPDATE SET template_id = EXCLUDED.template_id, template_name = EXCLUDED.template_name, template_lang = EXCLUDED.template_lang,
       header_format = EXCLUDED.header_format, media_url = EXCLUDED.media_url, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [JSON.stringify(rows), by]);
  forgetTemplates();
  return welcomeView();
}
