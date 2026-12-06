// Secret / personal-data scan, run before every commit: `npm run scan`. Exit code 1 = something to look at.
// It looks for key-shaped strings, private keys, emails outside example.com, phone-like numbers outside the fictional ranges
// used by the demo and the tests, IP addresses, provider record ids, and names of the product this package was extracted from.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIR = new Set(["node_modules", ".next", ".git", "dist", "flags", "screenshots"]);
const SKIP_FILE = new Set(["package-lock.json", "scan.mjs"]);
const TEXT = /\.(ts|tsx|mts|mjs|js|json|sql|md|css|html|txt|yml|yaml|example)$|^\.[a-z]+$/i;

const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name), st = statSync(full);
    if (st.isDirectory()) { if (!SKIP_DIR.has(name)) walk(full); }
    else if (!SKIP_FILE.has(name) && TEXT.test(name)) files.push(full);
  }
})(root);

// Numbers that are fictional on purpose: +1 202 555 01xx, +44 7700 900xxx, and the "…555 01…" / "…5550 1…" / "10000000xx" patterns.
const fakePhone = (d) => /555\d?0?1\d{0,3}/.test(d) || /5550?1/.test(d) || /^447700900/.test(d) || /^1202555/.test(d) || /^20100000/.test(d) || /0{6,}/.test(d) || /^(\d)\1+$/.test(d) || /1234567|234567|3456789/.test(d) || d === "4294967296";
const RULES = [
  ["secret key", /\b(sk-[A-Za-z0-9_-]{16,}|sk_live_[A-Za-z0-9]{10,}|rk_live_[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|EAA[A-Za-z0-9]{30,})\b/g],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ["bearer token", /Bearer\s+[A-Za-z0-9._-]{24,}/g],
  ["assigned secret", /\b(api[_-]?key|secret|token|password|passwd)\b\s*[:=]\s*["'][A-Za-z0-9+/_=-]{20,}["']/gi],
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => /@example\.(com|org|net)$/i.test(m) || /\.example$/i.test(m) || /^(noreply@anthropic\.com|git@github\.com)$/i.test(m) || /@(\d|types\/|tailwindcss|fontsource|electric-sql|anthropic-ai)/.test(m) || /\.(png|svg|css|js|ts)$/i.test(m)],
  ["phone number", /(?<![\w.#/-])\+?\d[\d ()-]{8,18}\d(?![\w.-])/g, (m, line) => { const d = m.replace(/\D/g, ""); return d.length < 9 || d.length > 15 || fakePhone(d) || /^(19|20)\d{6,}$/.test(d) && d.length <= 8 || /\d{4}-\d{2}-\d{2}/.test(m) || /rgb|rgba|shadow|duration|viewBox|[MLCQZ]\s*\d|d="|points=|0 0 \d/.test(line) && !/\+/.test(m) || !/\+/.test(m) && !/\d{9,}/.test(m); }],
  ["ip address", /\b(?!(?:127\.0\.0\.1|0\.0\.0\.0|192\.0\.2\.\d+)\b)(?:\d{1,3}\.){3}\d{1,3}\b/g, (m, line) => /version|"\^|~\d|@\d|<path|d="| d=/.test(line) || m.split(".").some((x) => Number(x) > 255)],
  ["record id", /\bc[a-z0-9]{24}\b/g, (m) => !/\d/.test(m) || !/[a-z]{2}/.test(m)],
  ["source product name", /ostorya|whatssy\.com\/(?!mcp|api)|web-univers|orra apps|cakephp2|flashmanager|adhub/gi],
];

let found = 0;
for (const f of files) {
  const rel = path.relative(root, f), lines = readFileSync(f, "utf8").split("\n");
  lines.forEach((line, i) => {
    for (const [label, re, allow] of RULES) {
      for (const m of line.matchAll(re)) {
        if (allow?.(m[0], line)) continue;
        found += 1;
        console.log(`${rel}:${i + 1}  [${label}]  ${m[0].slice(0, 80)}`);
      }
    }
  });
}
console.log(found ? `\n${found} thing(s) to look at.` : `Clean: ${files.length} files scanned.`);
process.exitCode = found ? 1 : 0;
