// Everything pure: the rules the screens and the server share. No IO, no React, no node-only API.
export * from "./rules.ts";
export * from "./templateRules.ts";
export * from "./agentRules.ts";
export * from "./welcomeRules.ts";
export * from "./countries.ts";
export * from "./safeguards.ts";
// period.ts has short, common names (today, before, label, Day…): it comes as one object, so nothing clashes.
export * as period from "./period.ts";
export { PRESETS, dayRange, instantRange, tzOffset, type DateFilter, type Preset } from "./period.ts";
