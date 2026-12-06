// A small dictionary. The key of a text IS its English sentence: t("Send test to me"), t("{n} chats", { n: 3 }).
// A language is a map from the English sentence to its translation; a missing entry shows the English.
// Brand words are blanks: t("{brand} never writes to this number again", { brand }) — never a hard-coded company name.
import { ar } from "./ar/index";

export type Dict = Record<string, string>;
export type Vars = Record<string, string | number>;
export type TFn = ((text: string, vars?: Vars) => string) & { locale: string; rtl: boolean };

export const DICTS: Record<string, Dict> = { en: {}, ar };
const RTL = /^(ar|he|fa|ur)/;
const fill = (s: string, vars?: Vars) => (vars ? s.replace(/\{(\w+)\}/g, (all, k: string) => (k in vars ? String(vars[k]) : all)) : s);

/** `extra`: the host's own entries (more languages, or other words for some sentences, English included). */
export function createT(locale = "en", extra?: Record<string, Dict>): TFn {
  const base = locale.toLowerCase().split(/[-_]/)[0]!;
  const dict: Dict = { ...(DICTS[base] ?? {}), ...(extra?.[base] ?? {}), ...(extra?.[locale] ?? {}) };
  const t = ((text: string, vars?: Vars) => fill(dict[text] ?? text, vars)) as TFn;
  t.locale = locale; t.rtl = RTL.test(base);
  return t;
}
