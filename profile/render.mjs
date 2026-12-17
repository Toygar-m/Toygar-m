// Draws every profile card as an animated SVG (light + dark) into profile/cards/
// and writes README.md. No JavaScript in the cards: animation is CSS keyframes only.
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';
import subsetFont from 'subset-font';
import * as icons from 'simple-icons';
import { pixels } from './pixfont.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(dir);
const cfg = JSON.parse(await readFile(path.join(dir, 'config.json'), 'utf8'));
let data;
try { data = JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8')); } catch { data = sampleData(); }

const THEMES = {
  // Palette from arclude.com (dark site); light theme derived from its cream foreground.
  light: {
    card: '#F7F2EC', border: '#E6DACD', text: '#1A120C', muted: '#7D6E61', empty: '#ECE3D8',
    lv: ['#ECE3D8', '#FFD2BC', '#FF9A6B', '#FF6A33', '#C73E12'], accent: '#D9481A', onAccent: '#F4EFE9',
    langs: ['#D9481A', '#FF9A6B', '#FFD2BC', '#7A2E10', '#A89A8C', '#DDD0C2'],
  },
  dark: {
    card: '#0D0A08', border: '#2A1810', text: '#F4EFE9', muted: '#A89A8C', empty: '#18120E',
    lv: ['#18120E', '#3D1E0F', '#7A2E10', '#C73E12', '#FF6A33'], accent: '#FF6A33', onAccent: '#060504',
    langs: ['#FF6A33', '#C73E12', '#FFB089', '#7A2E10', '#A89A8C', '#3A2A20'],
  },
};

// ---------- primitives ----------
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f = n => +n.toFixed(2);
const CW = 0.6; // JetBrains Mono advance width per em
const fit = (s, size, width) => {
  const max = Math.floor(width / (size * CW));
  return s.length <= max ? s : s.slice(0, Math.max(1, max - 1)) + '…';
};
const sq = (x, y, s, fill, d = 0, rx = Math.max(2, s * 0.18)) =>
  `<rect class="q" x="${f(x)}" y="${f(y)}" width="${f(s)}" height="${f(s)}" rx="${f(rx)}" fill="${fill}" style="animation-delay:${f(d)}s"/>`;
const tx = (x, y, s, { size = 16, fill, weight = 400, anchor = 'start', d = 0 } = {}) =>
  `<text class="t" x="${f(x)}" y="${f(y)}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" fill="${fill}" style="animation-delay:${f(d)}s">${esc(s)}</text>`;
const pixText = (str, x, y, pitch, fill, delay = c => c * 0.03) => {
  const { cells } = pixels(str);
  return cells.map(c => sq(x + c.col * pitch, y + c.row * pitch, pitch * 0.84, typeof fill === 'function' ? fill(c) : fill, delay(c.col, c.row))).join('');
};
const pixWidth = (str, pitch) => pixels(str).cols * pitch;
const hash = s => createHash('sha1').update(s).digest();

function icon(slug, x, y, size, fill, d) {
  const key = 'si' + slug[0].toUpperCase() + slug.slice(1);
  const ic = icons[key];
  if (!ic) return null;
  return `<g transform="translate(${f(x)} ${f(y)}) scale(${f(size / 24)})"><g class="q" style="animation-delay:${f(d)}s"><path d="${ic.path}" fill="${fill}"/></g></g>`;
}

function frame(t, w, h, title, d = 0) {
  let s = `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="18" fill="${t.card}" stroke="${t.border}"/>`;
  if (title) {
    s += [0, 1, 2].map(i => sq(28 + i * 14, 26, 9, i === 0 ? t.accent : t.lv[i + 1], d + i * 0.08, 2)).join('');
    s += tx(80, 35, title, { size: 14, fill: t.muted, d: d + 0.2 });
  }
  if (data.sample) s += tx(w - 28, 35, 'Sample data', { size: 13, fill: t.accent, anchor: 'end', weight: 700 });
  return s;
}

// ---------- fonts (subset + embedded, so text looks the same everywhere) ----------
const fontDir = path.join(root, 'node_modules/@fontsource/jetbrains-mono/files');
const fontFiles = {};
for (const w of [400, 700]) for (const sub of ['latin', 'latin-ext'])
  fontFiles[`${w}-${sub}`] = await readFile(path.join(fontDir, `jetbrains-mono-${sub}-${w}-normal.woff2`));
const RANGES = { latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD', 'latin-ext': 'U+0100-02AF,U+0304,U+0308,U+0329,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF' };

async function fontFaces(svgBody) {
  const texts = { 400: '', 700: '' };
  for (const m of svgBody.matchAll(/<text[^>]*font-weight="(\d+)"[^>]*>([^<]*)<\/text>/g)) {
    const s = m[2].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    texts[m[1] >= 600 ? 700 : 400] += s;
  }
  let css = '';
  for (const w of [400, 700]) {
    const chars = [...new Set(texts[w])].join('');
    if (!chars) continue;
    for (const sub of ['latin', 'latin-ext']) {
      const buf = await subsetFont(fontFiles[`${w}-${sub}`], chars, { targetFormat: 'woff2' });
      if (buf.length < 600) continue; // nothing of this subset used
      css += `@font-face{font-family:JBM;font-weight:${w};src:url(data:font/woff2;base64,${buf.toString('base64')}) format('woff2');unicode-range:${RANGES[sub]}}`;
    }
  }
  return css;
}

async function svg(w, h, T, body) {
  const css = (await fontFaces(body)) +
    `text{font-family:JBM,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre}` +
    `.q{transform-box:fill-box;transform-origin:center;animation:q ${T}s cubic-bezier(.2,.8,.3,1) infinite both}` +
    `.t{animation:t ${T}s ease infinite both}` +
    `@keyframes q{0%{opacity:0;transform:scale(.25)}5%{opacity:1;transform:scale(1)}80%{opacity:1;transform:scale(1)}86%,100%{opacity:0;transform:scale(.25)}}` +
    `@keyframes t{0%{opacity:0}6%,80%{opacity:1}86%,100%{opacity:0}}` +
    `@media (prefers-reduced-motion:reduce){.q,.t{animation:none}}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><style>${css}</style>${body}</svg>\n`;
}

// ---------- data helpers ----------
const fmt = n => n >= 10000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, '') + 'k' : n.toLocaleString('en-US');
const monthYear = iso => new Date(iso).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

function streaks(days) {
  let longest = 0, run = 0;
  for (const d of days) { run = d.count > 0 ? run + 1 : 0; longest = Math.max(longest, run); }
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i--; // today not over yet
  let current = 0;
  for (; i >= 0 && days[i].count > 0; i--) current++;
  return { current, longest };
}

function levels(counts) {
  const nz = counts.filter(c => c > 0).sort((a, b) => a - b);
  const q = p => nz[Math.min(nz.length - 1, Math.floor(p * nz.length))] ?? 1;
  const [a, b, c] = [q(0.25), q(0.5), q(0.75)];
  return n => n <= 0 ? 0 : n <= a ? 1 : n <= b ? 2 : n <= c ? 3 : 4;
}

// ---------- cards ----------
async function avatarCells() {
  const { file, crop } = cfg.avatar;
  const N = 32;
  const { data: px } = await sharp(path.join(root, file))
    .extract({ left: crop.left, top: crop.top, width: crop.size, height: crop.size })
    .resize(N, N, { fit: 'cover' }).greyscale().normalise().raw().toBuffer({ resolveWithObject: true });
  return { N, px };
}

async function header(t, mode, av) {
  const W = 1280, H = 420, P = 12;
  let b = frame(t, W, H, null);
  // avatar: photo brightness -> contribution levels
  for (let r = 0; r < av.N; r++) for (let c = 0; c < av.N; c++) {
    const v = av.px[r * av.N + c] / 255;
    const k = mode === 'dark' ? v : 1 - v;
    const lv = Math.min(4, Math.floor(k * 5));
    b += sq(18 + c * P, 18 + r * P, 10, t.lv[lv], (c + r) * 0.034, 2);
  }
  const x0 = 452;
  let pitch = 20;
  while (pixWidth(cfg.name, pitch) > W - x0 - 40 && pitch > 8) pitch--;
  b += pixText(cfg.name, x0, 62, pitch, ({ row }) => (row < 2 ? t.lv[3] : t.accent), (c, r) => 0.4 + c * 0.04 + r * 0.02);
  const nameBottom = 62 + 7 * pitch;
  b += tx(x0, nameBottom + 64, fit(cfg.role, 34, W - x0 - 40), { size: 34, weight: 700, fill: t.text, d: 1.8 });
  b += tx(x0, nameBottom + 104, fit(cfg.tagline, 20, W - x0 - 40), { size: 20, fill: t.muted, d: 2.0 });
  const meta = [cfg.location, `github.com/${cfg.username}`, data.joined ? `on GitHub since ${new Date(data.joined).getUTCFullYear()}` : null].filter(Boolean);
  let mx = x0;
  meta.forEach((m, i) => {
    b += sq(mx, nameBottom + 136, 10, t.accent, 2.2 + i * 0.1, 2);
    b += tx(mx + 18, nameBottom + 146, m, { size: 16, fill: t.muted, d: 2.2 + i * 0.1 });
    mx += 18 + m.length * 16 * CW + 28;
  });
  return svg(W, H, 12, b);
}

async function about(t) {
  const W = 630, H = 360;
  let b = frame(t, W, H, 'git log --graph');
  const rows = [...cfg.about];
  if (data.joined) rows.push({ msg: `init: joined GitHub in ${new Date(data.joined).getUTCFullYear()}` });
  const n = Math.min(rows.length, 6), y0 = 86, step = Math.min(44, (H - y0 - 30) / Math.max(1, n - 1));
  const laneX = side => (side ? 74 : 46);
  for (let i = 0; i < n; i++) {
    const r = rows[i], y = y0 + i * step, d = 0.3 + i * 0.35;
    const x = laneX(r.side);
    // connector to next commit, drawn as small squares
    if (i < n - 1) {
      const nx = laneX(rows[i + 1].side), ny = y + step;
      const steps = Math.round(step / 9);
      for (let k = 1; k < steps; k++) {
        const p = k / steps;
        b += sq(x + (nx - x) * p + 3, y + (ny - y) * p + 3, 6, t.lv[2], d + 0.05 * k, 1.5);
      }
      if (r.side || rows[i + 1].side) { // keep main lane running past a side commit
        for (let k = 1; k < steps; k++) b += sq(46 + 3, y + step * k / steps + 3, 6, t.lv[2], d + 0.05 * k, 1.5);
      }
    }
    b += sq(x - 1, y - 1, 14, i === 0 ? t.accent : t.lv[3], d, 3);
    const sha = hash(r.msg).toString('hex').slice(0, 7);
    let tx0 = 110;
    b += tx(tx0, y + 11, sha, { size: 14, fill: t.muted, d: d + 0.1 });
    tx0 += 8 * 14 * CW;
    if (i === 0) {
      b += tx(tx0, y + 11, '(HEAD -> main)', { size: 14, fill: t.accent, weight: 700, d: d + 0.1 });
      tx0 += 15 * 14 * CW;
    }
    b += tx(tx0, y + 11, fit(r.msg, 14, W - 28 - tx0), { size: 14, fill: t.text, d: d + 0.15 });
  }
  return svg(W, H, 12, b);
}

async function stack(t) {
  const W = 630, H = 360;
  let b = frame(t, W, H, 'stack');
  const items = cfg.stack.slice(0, 12), cols = 4, gap = 12, tw = (W - 56 - gap * (cols - 1)) / cols, th = 72;
  items.forEach((it, i) => {
    const c = i % cols, r = Math.floor(i / cols), x = 28 + c * (tw + gap), y = 70 + r * (th + gap);
    const d = 0.3 + (c + r) * 0.18;
    b += `<rect class="q" x="${f(x)}" y="${f(y)}" width="${f(tw)}" height="${th}" rx="10" fill="${t.empty}" style="animation-delay:${f(d)}s"/>`;
    const ic = icon(it.icon || '', x + 12, y + th / 2 - 12, 24, t.accent, d + 0.15)
      ?? sq(x + 12, y + th / 2 - 12, 24, t.accent, d + 0.15, 5);
    b += ic;
    b += tx(x + 46, y + th / 2 + 5, fit(it.name, 13, tw - 54), { size: 13, fill: t.text, weight: 700, d: d + 0.2 });
  });
  return svg(W, H, 12, b);
}

async function stats(t) {
  const W = 1280, H = 360;
  let b = frame(t, W, H, 'stats · last 12 months');
  const s = data.stats;
  const m = [
    ['contributions', s.contributions], ['commits', s.commits], ['pull requests', s.pullRequests],
    ['issues', s.issues], ['public repos', s.repos], ['stars', s.stars],
  ];
  const maxV = Math.max(...m.map(x => x[1]), 1), MAXR = 10, P = 16, slot = (W - 56) / m.length, bottom = 276;
  m.forEach(([label, v], i) => {
    const rows = v > 0 ? Math.max(1, Math.round(MAXR * Math.log10(v + 1) / Math.log10(maxV + 1))) : 0;
    const cx = 28 + slot * i + slot / 2, x0 = cx - (5 * P) / 2;
    for (let r = 0; r < rows; r++) for (let c = 0; c < 5; c++) {
      const lv = r === rows - 1 ? 4 : 1 + Math.floor((r / Math.max(1, rows - 1)) * 3);
      b += sq(x0 + c * P + 1.5, bottom - (r + 1) * P + 1.5, 13, t.lv[lv], 0.3 + i * 0.15 + r * 0.12 + c * 0.02, 2.5);
    }
    if (!rows) for (let c = 0; c < 5; c++) b += sq(x0 + c * P + 1.5, bottom - P + 1.5, 13, t.empty, 0.3 + i * 0.15, 2.5);
    const top = bottom - Math.max(rows, 1) * P;
    b += tx(cx, top - 16, fmt(v), { size: 30, weight: 700, fill: t.text, anchor: 'middle', d: 0.5 + i * 0.15 + rows * 0.12 });
    b += tx(cx, bottom + 34, label, { size: 15, fill: t.muted, anchor: 'middle', d: 0.5 + i * 0.15 });
  });
  b += `<rect x="28" y="${bottom + 6}" width="${W - 56}" height="2" fill="${t.border}"/>`;
  b += tx(W - 28, H - 22, 'tower height: log scale', { size: 12, fill: t.muted, anchor: 'end', d: 2.5 });
  return svg(W, H, 12, b);
}

async function languages(t) {
  const W = 630, H = 380;
  let b = frame(t, W, H, 'languages · by bytes');
  let langs = data.languages.slice(0, 5);
  const rest = data.languages.slice(5).reduce((a, l) => a + l.pct, 0);
  if (rest > 0.005) langs.push({ name: 'Other', pct: rest });
  // 100 cells by largest remainder, at least 1 for each listed language
  const raw = langs.map(l => l.pct * 100);
  const cells = raw.map(v => Math.max(1, Math.floor(v)));
  let left = 100 - cells.reduce((a, c) => a + c, 0);
  const order = raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0; k++, left--) cells[order[k % order.length][1]]++;
  for (let k = cells.length - 1; left < 0; k = (k - 1 + cells.length) % cells.length) if (cells[k] > 1) { cells[k]--; left++; }
  const owner = cells.flatMap((c, i) => Array(c).fill(i));
  owner.forEach((li, i) => {
    const r = Math.floor(i / 10), c = i % 10;
    b += sq(28 + c * 26, 70 + r * 26, 22, t.langs[li], 0.3 + (((i * 37) % 100) / 100) * 2.2, 4);
  });
  langs.forEach((l, i) => {
    const y = 92 + i * 40, d = 0.6 + i * 0.2;
    b += sq(330, y - 13, 16, t.langs[i], d, 3);
    b += tx(356, y, fit(l.name, 16, 170), { size: 16, fill: t.text, weight: 700, d });
    b += tx(W - 28, y, `${(l.pct * 100).toFixed(1)}%`, { size: 16, fill: t.muted, anchor: 'end', d });
  });
  b += tx(330, H - 26, '1 square = 1%', { size: 12, fill: t.muted, d: 1.5 });
  return svg(W, H, 12, b);
}

async function streak(t) {
  const W = 630, H = 380;
  let b = frame(t, W, H, 'streak');
  const days = data.days, WEEKS = 21, P = 16;
  const toDate = s => Date.parse(s + 'T00:00:00Z'), DAY = 864e5;
  const last = toDate(days.at(-1).date), lastWeekStart = last - new Date(last).getUTCDay() * DAY;
  const start = lastWeekStart - (WEEKS - 1) * 7 * DAY;
  const win = days.filter(d => toDate(d.date) >= start);
  const lv = levels(win.map(d => d.count));
  for (const d of win) {
    const ts = toDate(d.date), col = Math.floor((ts - start) / (7 * DAY)), row = new Date(ts).getUTCDay();
    b += sq(28 + col * P, 70 + row * P, 13, t.lv[lv(d.count)], 0.2 + col * 0.09 + row * 0.015, 2.5);
  }
  const { current, longest } = streaks(days);
  const rx = 28 + WEEKS * P + 24;
  b += tx(rx, 98, fmt(data.stats.contributions), { size: 30, weight: 700, fill: t.text, d: 1.6 });
  b += tx(rx, 122, 'contributions / year', { size: 13, fill: t.muted, d: 1.6 });
  b += tx(rx, 166, `${longest} days`, { size: 22, weight: 700, fill: t.text, d: 1.8 });
  b += tx(rx, 188, 'longest streak', { size: 13, fill: t.muted, d: 1.8 });
  const num = String(current);
  b += pixText(num, 28, 206, 13, t.accent, (c, r) => 2.0 + c * 0.04 + r * 0.03);
  const nx = 28 + pixWidth(num, 13) + 30;
  b += tx(nx, 262, current === 1 ? 'day' : 'days', { size: 22, weight: 700, fill: t.text, d: 2.3 });
  b += tx(nx, 286, 'current streak', { size: 13, fill: t.muted, d: 2.3 });
  b += tx(28, H - 26, `last ${WEEKS} weeks · less`, { size: 12, fill: t.muted, d: 2.4 });
  const lx = 28 + (`last ${WEEKS} weeks · less`.length + 1) * 12 * CW;
  t.lv.forEach((c, i) => (b += sq(lx + i * 15, H - 37, 11, c, 2.4 + i * 0.05, 2)));
  b += tx(lx + 5 * 15 + 6, H - 26, 'more', { size: 12, fill: t.muted, d: 2.4 });
  return svg(W, H, 12, b);
}

async function project(t, p) {
  const W = 630, H = 200;
  let b = frame(t, W, H, null);
  // GitHub-style identicon from the repo name
  const h = hash(p.name);
  for (let r = 0; r < 5; r++) for (let c = 0; c < 3; c++) {
    const on = (h[r * 3 + c] & 1) === 1;
    const lvl = on ? 2 + (h[15 + r] % 3) : 0;
    for (const cc of c === 2 ? [2] : [c, 4 - c]) b += sq(28 + cc * 24, 40 + r * 24, 20, t.lv[lvl], 0.2 + (cc + r) * 0.08, 3.5);
  }
  const x = 176;
  b += tx(x, 66, fit(p.name, 26, W - x - 28), { size: 26, weight: 700, fill: t.text, d: 0.9 });
  const desc = p.description || 'Public repository';
  const words = desc.split(/\s+/), lines = [''];
  const maxC = Math.floor((W - x - 28) / (15 * CW));
  for (const w of words) {
    if ((lines.at(-1) + ' ' + w).trim().length > maxC) lines.push(w); else lines[lines.length - 1] = (lines.at(-1) + ' ' + w).trim();
  }
  lines.slice(0, 2).forEach((l, i) => (b += tx(x, 100 + i * 22, i === 1 && lines.length > 2 ? fit(l + '…', 15, W - x - 28) : l, { size: 15, fill: t.muted, d: 1.0 })));
  let fx = x;
  const meta = [p.language, `${p.stars} star${p.stars === 1 ? '' : 's'}`, p.pushedAt ? `updated ${monthYear(p.pushedAt)}` : null].filter(Boolean);
  meta.forEach((m, i) => {
    b += sq(fx, 157, 11, i === 0 ? t.accent : t.lv[2], 1.2 + i * 0.1, 2.5);
    b += tx(fx + 18, 167, m, { size: 14, fill: t.text, d: 1.2 + i * 0.1 });
    fx += 18 + m.length * 14 * CW + 24;
  });
  return svg(W, H, 12, b);
}

async function link(t, l, i) {
  const W = 410, H = 110;
  let b = frame(t, W, H, null);
  const d = 0.2 + i * 0.2;
  b += `<rect class="q" x="24" y="28" width="54" height="54" rx="12" fill="${t.accent}" style="animation-delay:${f(d)}s"/>`;
  b += icon(l.icon || '', 37, 41, 28, t.onAccent, d + 0.1)
    ?? tx(51, 63, l.label.slice(0, 2).toLowerCase(), { size: 22, weight: 700, fill: t.onAccent, anchor: 'middle', d: d + 0.1 });
  b += tx(96, 52, l.label, { size: 20, weight: 700, fill: t.text, d: d + 0.2 });
  b += tx(96, 78, fit(l.handle, 14, W - 96 - 20), { size: 14, fill: t.muted, d: d + 0.25 });
  return svg(W, H, 12, b);
}

async function footer(t) {
  const W = 1280, H = 140, P = 16, cols = Math.floor((W - 56) / P);
  let b = frame(t, W, H, null);
  for (let c = 0; c < cols; c++) {
    const hgt = Math.round(2.5 + 2 * Math.sin(c / 4.5));
    for (let r = 0; r < 5; r++) {
      const lit = 4 - r < hgt;
      b += sq(28 + c * P + 2, 22 + r * P, 12, lit ? t.lv[Math.min(4, 1 + (4 - r))] : t.empty, 0.2 + c * 0.03, 2.5);
    }
  }
  const updated = (data.fetchedAt || new Date().toISOString()).slice(0, 10);
  b += tx(W / 2, 122, `made of contribution squares · refreshed daily · updated ${updated}`, { size: 13, fill: t.muted, anchor: 'middle', d: 1.5 });
  return svg(W, H, 12, b);
}

// ---------- build ----------
const out = path.join(dir, 'cards');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const av = await avatarCells();
const cards = [];
const put = async (name, fn) => {
  for (const mode of ['light', 'dark']) {
    await writeFile(path.join(out, `${name}-${mode}.svg`), await fn(THEMES[mode], mode));
  }
  cards.push(name);
};
await put('header', (t, m) => header(t, m, av));
await put('about', about);
await put('stack', stack);
await put('stats', stats);
await put('languages', languages);
await put('streak', streak);
for (const p of data.projects) await put(`project-${p.name.replace('/', '-')}`, t => project(t, p));
for (const [i, l] of cfg.links.entries()) await put(`link-${i}`, t => link(t, l, i));
await put('footer', footer);

const pic = (name, alt, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" alt="${esc(alt)}" width="${width}"></picture>`;
const linked = (url, inner) => `<a href="${esc(url)}">${inner}</a>`;
const pairs = (arr, fn) => arr.reduce((rows, x, i) => (i % 2 ? rows[rows.length - 1].push(x) : rows.push([x]), rows), []).map(r => r.map(fn).join('\n')).join('\n<br>\n');

const readme = `<!-- Generated by profile/render.mjs. Edit profile/config.json instead, then push. -->
<div align="center">

${pic('header', `${cfg.name} · ${cfg.role}`, '100%')}

${pic('about', 'About', '49%')}
${pic('stack', 'Stack: ' + cfg.stack.map(s => s.name).join(', '), '49%')}

${pic('stats', `Stats: ${data.stats.contributions} contributions, ${data.stats.commits} commits in the last 12 months`, '100%')}

${pic('languages', 'Languages: ' + data.languages.slice(0, 5).map(l => `${l.name} ${(l.pct * 100).toFixed(0)}%`).join(', '), '49%')}
${pic('streak', 'Contribution streak', '49%')}

${pairs(data.projects, p => linked(p.url, pic(`project-${p.name.replace('/', '-')}`, p.name, '49%')))}

${cfg.links.map((l, i) => linked(l.url, pic(`link-${i}`, l.label, '32%'))).join('\n')}

${pic('footer', 'Made of contribution squares', '100%')}

</div>
`;
await writeFile(path.join(root, 'README.md'), readme);

// local preview of both themes side by side
const prev = ['light', 'dark'].map(m => `<div style="background:${m === 'dark' ? '#0d1117' : '#fff'};padding:24px;flex:1"><div style="max-width:900px;margin:auto">` +
  readme.replace(/<source[^>]*>/g, '').replace(/-light\.svg/g, `-${m}.svg`).replace(/profile\//g, '').replace(/<br>/g, '').replace(/\n\n/g, '<br>') + '</div></div>').join('');
await writeFile(path.join(dir, 'preview.html'), `<!doctype html><meta charset="utf-8"><body style="margin:0;display:flex;flex-wrap:wrap">${prev}</body>`);
console.log(`render: ${cards.length} cards × 2 themes, README.md written`);

function sampleData() {
  const days = Array.from({ length: 365 }, (_, i) => ({ date: new Date(Date.now() - (364 - i) * 864e5).toISOString().slice(0, 10), count: (i * 7) % 5 }));
  return { sample: true, joined: null, stats: { contributions: 0, commits: 0, pullRequests: 0, issues: 0, repos: 0, stars: 0 }, days, languages: [{ name: 'Sample', pct: 1 }], projects: [] };
}
