// Screenshots of the demo at 1440 and 390 px (docs/screenshots). The demo must be running: npm run build:demo && npm run start -w demo
//   node scripts/shots.mjs [base url] [out dir]
// Needs puppeteer-core and a Chromium: PUPPETEER_CORE=<path to puppeteer-core.js> CHROME=<path to chrome> (not dependencies of the package).
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.argv[2] ?? "http://127.0.0.1:3477", OUT = process.argv[3] ?? path.join(here, "../docs/screenshots");
const { default: puppeteer } = await import(process.env.PUPPETEER_CORE ?? "puppeteer-core");
mkdirSync(OUT, { recursive: true });
const b = await puppeteer.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox", "--font-render-hinting=none"] });
const p = await b.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text().slice(0, 300)}`); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// The demo's second factor was "passed" for this browser, so confirm dialogs go straight through.
await p.setCookie({ name: "wa_demo_stepup", value: "1", url: BASE });

/** Clicks the first visible button / link / tab whose text or label matches. */
async function click(text, nth = 0) {
  const ok = await p.evaluate((text, nth) => {
    const re = new RegExp(text, "i");
    const all = [...document.querySelectorAll("button, a, [role=button], [role=tab], [role=option], [role=menuitem]")].filter((e) => e.offsetParent !== null && (re.test(e.textContent ?? "") || re.test(e.getAttribute("aria-label") ?? "") || re.test(e.getAttribute("title") ?? "")));
    let el = all[nth];
    // A row that is not a button (a list item): the smallest visible element with exactly this text.
    if (!el) el = [...document.querySelectorAll("li, div, span, p")].filter((e) => e.offsetParent !== null && re.test((e.textContent ?? "").trim()) && (e.textContent ?? "").trim().length < 40)[nth];
    if (!el) return false; el.click(); return true;
  }, text, nth);
  if (!ok) errors.push(`no button "${text}"`);
  await wait(700);
  return ok;
}
const shots = [
  // name, query, steps
  ["01-chats", "", []],
  ["02-chat-window-open", "chat=12025550143", []],
  ["03-chat-window-closed-template-only", "chat=33655550193", []],
  ["04-chat-stopped", "chat=447700900118", []],
  ["05-chat-arabic", "chat=966555550118", []],
  ["06-templates", "wa=templates", []],
  ["07-template-form", "wa=templates", [["New template"]]],
  ["08-welcome-message", "wa=templates", [["^Change$"]]],
  ["09-ai-agent", "wa=ai", []],
  ["11-campaigns", "wa=campaigns", []],
  ["12-campaign-new", "wa=campaigns", [["New campaign"]]],
  ["13-limits", "wa=limits", []],
  ["14-arabic-chats", "lang=ar&chat=966555550118", []],
  ["15-arabic-templates", "lang=ar&wa=templates", []],
  ["16-arabic-campaigns", "lang=ar&wa=campaigns", []],
];
const only = process.env.ONLY ? process.env.ONLY.split(",") : null;
for (const [dev, vp] of [["d", { width: 1440, height: 900, deviceScaleFactor: 1 }], ["p", { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }]]) {
  await p.setViewport(vp);
  for (const [name, query, steps] of shots) {
    if (only && !only.some((o) => name.includes(o))) continue;
    await p.goto(`${BASE}/?${query}`, { waitUntil: "networkidle0" });
    await wait(900);
    for (const [text, nth] of steps) await click(text, nth ?? 0);
    await wait(600);
    await p.screenshot({ path: path.join(OUT, `${dev}-${name}.png`) });
    console.log(`${dev}-${name}`);
  }
}
await b.close();
if (errors.length) { console.log("\nProblems:\n" + [...new Set(errors)].join("\n")); process.exitCode = 1; }
