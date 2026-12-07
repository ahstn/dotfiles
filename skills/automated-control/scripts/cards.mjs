#!/usr/bin/env node
// Renders video cards from a JSON spec: the window frame, a banner per section, keycaps and an optional title card.
// Usage: node cards.mjs SPEC.json OUT_DIR   (writes PNGs plus cards.json for compose.py)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { loadPlaywright } from "./playwright.mjs";

const [specPath, outArg] = process.argv.slice(2);

if (!specPath || !outArg) {
  console.error("Usage: node cards.mjs SPEC.json OUT_DIR");
  process.exit(2);
}

const spec = JSON.parse(readFileSync(specPath, "utf8"));
const out = resolve(outArg);

mkdirSync(out, { recursive: true });

const canvas = { width: 1920, height: 1080, ...spec.canvas };
const win = { x: 160, y: 130, width: 1600, height: 900, radius: 14, ...spec.window };
// Banners span at least the default window width, so a narrow window (a phone or a calculator) still fits a title and its chips.
const header = { x: Math.min(win.x, 160), width: Math.max(win.width, canvas.width - 320) };
const theme = {
  background: "#0d1117",
  glow: "#1b2a3a",
  foreground: "#f0f3f6",
  muted: "#9aa4b2",
  accent: "#3fb950",
  chip: "rgb(240 243 246 / 6%)",
  hairline: "rgb(240 243 246 / 14%)",
  font: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif",
  mono: "ui-monospace, SFMono-Regular, Menlo, monospace",
  ...spec.theme,
};

const mime = { ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg" };
const dataUrl = (file) => `data:${mime[extname(file).toLowerCase()] ?? "application/octet-stream"};base64,${readFileSync(file).toString("base64")}`;
const escape = (text) => String(text).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

const faces = [
  theme.fontFile && `@font-face { font-family: CardSans; src: url(${dataUrl(theme.fontFile)}); font-weight: 100 900; }`,
  theme.monoFile && `@font-face { font-family: CardMono; src: url(${dataUrl(theme.monoFile)}); }`,
].filter(Boolean).join("\n");
const sans = theme.fontFile ? `CardSans, ${theme.font}` : theme.font;
const mono = theme.monoFile ? `CardMono, ${theme.mono}` : theme.mono;
const logo = (size) => (spec.logo ? `<img src="${dataUrl(spec.logo)}" style="width:${size}px;height:${size}px;object-fit:contain;flex:none">` : "");
const check = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${theme.accent}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`;
const glow = `radial-gradient(${Math.round(canvas.width * 0.73)}px ${Math.round(canvas.height * 0.7)}px at 50% -8%, ${theme.glow}, ${theme.background} 72%)`;

const html = (body, transparent) => `<!doctype html><html><head><style>
${faces}
html, body { margin: 0; width: ${canvas.width}px; height: ${canvas.height}px; overflow: hidden; }
body { font-family: ${sans}; color: ${theme.foreground}; -webkit-font-smoothing: antialiased; position: relative; background: ${transparent ? "transparent" : glow}; }
.mono { font-family: ${mono}; }
.chip { display: inline-flex; align-items: center; gap: 10px; padding: 9px 16px; border-radius: 10px; background: ${theme.chip}; box-shadow: inset 0 0 0 1px ${theme.hairline}; font-weight: 500; }
</style></head><body>${body}</body></html>`;

// Everything outside the window is opaque; the window is a transparent hole the clip shows through.
const frameSvg = `<svg width="${canvas.width}" height="${canvas.height}" style="position:absolute;inset:0">
  <defs>
    <radialGradient id="g" cx="50%" cy="-8%" r="78%"><stop offset="0" stop-color="${theme.glow}"/><stop offset="1" stop-color="${theme.background}"/></radialGradient>
    <mask id="m"><rect width="100%" height="100%" fill="#fff"/><rect x="${win.x}" y="${win.y}" width="${win.width}" height="${win.height}" rx="${win.radius}" fill="#000"/></mask>
    <filter id="s" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="16"/></filter>
  </defs>
  <g mask="url(#m)">
    <rect width="100%" height="100%" fill="url(#g)"/>
    <rect x="${win.x}" y="${win.y + 10}" width="${win.width}" height="${win.height}" rx="${win.radius}" fill="#000" opacity="0.6" filter="url(#s)"/>
  </g>
  <rect x="${win.x - 0.5}" y="${win.y - 0.5}" width="${win.width + 1}" height="${win.height + 1}" rx="${win.radius + 0.5}" fill="none" stroke="${theme.hairline}"/>
</svg>`;

const banner = (section) => html(`${frameSvg}
<div style="position:absolute;left:${header.x}px;top:0;width:${header.width}px;height:${win.y}px;display:flex;align-items:center;gap:18px;padding-top:4px;box-sizing:border-box">
  ${logo(46)}
  <div style="display:flex;flex-direction:column;gap:3px">
    ${section.eyebrow ? `<div style="font-size:16px;line-height:20px;color:${theme.muted}">${escape(section.eyebrow)}</div>` : ""}
    <div style="font-size:30px;line-height:36px;font-weight:600;letter-spacing:-0.01em">${escape(section.title)}</div>
  </div>
  <div style="margin-left:auto;display:flex;gap:10px;font-size:17px">
    ${(section.checks ?? []).map((text) => `<span class="chip">${check(18)}${escape(text)}</span>`).join("")}
  </div>
</div>`, true);

const titleCard = (title) => html(`<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">
  ${logo(92)}
  ${title.eyebrow ? `<div style="margin-top:36px;font-size:26px;color:${theme.muted}">${escape(title.eyebrow)}</div>` : ""}
  <div style="margin-top:10px;font-size:92px;line-height:1.05;font-weight:600;letter-spacing:-0.025em">${escape(title.text)}</div>
  ${title.subtitle ? `<div style="margin-top:22px;font-size:28px;color:${theme.muted}">${escape(title.subtitle)}</div>` : ""}
  ${title.chips?.length ? `<div style="margin-top:54px;display:flex;gap:12px;font-size:20px">${title.chips.map((text) => `<span class="chip">${escape(text)}</span>`).join("")}</div>` : ""}
</div>
${title.footer ? `<div class="mono" style="position:absolute;left:0;right:0;bottom:56px;text-align:center;font-size:18px;color:${theme.muted}">${escape(title.footer)}</div>` : ""}`, false);

const keycap = (labels) => html(`<div style="position:absolute;left:0;top:0;display:inline-flex;gap:10px;padding:14px 18px;border-radius:16px;background:rgb(0 0 0 / 72%);box-shadow:inset 0 0 0 1px ${theme.hairline}">
  ${labels.map((label) => `<span style="min-width:58px;height:58px;padding:0 14px;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;border-radius:11px;background:rgb(255 255 255 / 10%);box-shadow:inset 0 0 0 1px ${theme.hairline}, inset 0 -3px 0 rgb(0 0 0 / 35%);font-size:28px;font-weight:600">${escape(label)}</span>`).join("")}
</div>`, true);

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: canvas.width, height: canvas.height }, deviceScaleFactor: 1 });
const render = async (name, markup, { transparent = false, element = false } = {}) => {
  const htmlFile = join(out, `${name}.html`);

  writeFileSync(htmlFile, markup);
  await page.goto(`file://${htmlFile}`);
  await page.evaluate(() => document.fonts.ready);
  await (element ? page.locator("body > div").first() : page).screenshot({ path: join(out, `${name}.png`), omitBackground: transparent });

  return `${name}.png`;
};

const manifest = { canvas, window: win, background: theme.background, frame: await render("frame", html(frameSvg, true), { transparent: true }), banners: {}, keys: {}, title: null };

for (const section of spec.sections ?? []) manifest.banners[section.id] = await render(`banner-${section.id}`, banner(section), { transparent: true });
for (const [name, labels] of Object.entries(spec.keys ?? {})) manifest.keys[name] = await render(`key-${name}`, keycap(labels), { transparent: true, element: true });
if (spec.title) manifest.title = await render("title", titleCard(spec.title));

await browser.close();
writeFileSync(join(out, "cards.json"), JSON.stringify(manifest, null, 1));
console.log(`cards: frame, ${Object.keys(manifest.banners).length} banners, ${Object.keys(manifest.keys).length} keycaps${manifest.title ? ", title" : ""} -> ${out}`);
