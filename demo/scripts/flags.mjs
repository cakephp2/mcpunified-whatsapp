// Copies the country flags (package country-flag-icons, 3x2 SVG) to public/flags, where <Flag> looks for them by default.
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url)), to = path.join(here, "../public/flags");
try {
  const from = path.join(path.dirname(createRequire(import.meta.url).resolve("country-flag-icons/package.json")), "3x2");
  if (!existsSync(path.join(to, "US.svg"))) { mkdirSync(to, { recursive: true }); cpSync(from, to, { recursive: true, filter: (f) => !/\.(js|ts|cjs|mjs)$/.test(f) }); }
} catch { console.warn("country-flag-icons is not installed: flags will be missing"); }
