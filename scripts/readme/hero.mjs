#!/usr/bin/env node
// The README's hero: the tools on the left, dario in the middle, what answers on the right, and a
// key's budget under it. Drawn here and not illustrated, so a change to the routing story is an edit
// to a list. Self-contained (embedded font), one file per theme, no JavaScript. Regenerate:
//
//   node scripts/readme/hero.mjs

import { mkdirSync, writeFileSync } from 'node:fs';
import { CHAR_W, OUT_DIR, esc, svgDoc, writeThemed } from './lib.mjs';

const W = 1280, H = 640;
const TOOLS = ['Claude Code', 'Codex CLI', 'Cline', 'Aider', 'the SDKs', 'your scripts'];
const BACKENDS = [
  ['Your Claude plan', 'Pro, Max or Ultra'],
  ['Your ChatGPT plan', 'Plus or Pro'],
  ['Any API key', 'OpenAI, OpenRouter, Groq'],
  ['Your own models', 'Ollama, vLLM, llama.cpp'],
];
const TITLE = 'Any AI tool. Any model. One URL.';

const TOOL = { x: 56, w: 230, h: 50, gap: 14, top: 176 };
const BACK = { w: 330, h: 78, gap: 20, top: 172 };
BACK.x = W - 56 - BACK.w;
const HUB = { w: 300, h: 190 };
HUB.x = (TOOL.x + TOOL.w + BACK.x) / 2 - HUB.w / 2;
HUB.y = 364 - HUB.h / 2 - 24;
const hubMid = HUB.y + HUB.h / 2;

const text = (x, y, size, fill, s, more = '') => `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" ${more}>${esc(s)}</text>`;
/** A line from one side to the other that leaves and arrives level. */
const wire = (x1, y1, x2, y2) => `M${x1} ${y1}C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`;

function render(th) {
  const out = [];
  out.push(`<defs>
<linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="${th.accent}"/><stop offset="1" stop-color="${th.magenta}"/></linearGradient>
<radialGradient id="a"><stop offset="0" stop-color="${th.glowA}"/><stop offset="1" stop-color="${th.glowA}" stop-opacity="0"/></radialGradient>
<radialGradient id="b"><stop offset="0" stop-color="${th.glowB}"/><stop offset="1" stop-color="${th.glowB}" stop-opacity="0"/></radialGradient>
</defs>
<rect width="${W}" height="${H}" rx="18" fill="${th.bg}"/>
<ellipse cx="${W / 2}" cy="${hubMid}" rx="430" ry="260" fill="url(#a)"/>
<ellipse cx="${W - 180}" cy="${H - 60}" rx="360" ry="220" fill="url(#b)"/>
<rect x="0.75" y="0.75" width="${W - 1.5}" height="${H - 1.5}" rx="18" fill="none" stroke="${th.border}" stroke-width="1.5"/>`);
  out.push(text(W / 2, 92, 40, th.text, TITLE, 'font-weight="700" text-anchor="middle"'));

  // The wires first, so the boxes sit on them. A dot runs along each, a little later on every next one.
  const wires = [
    ...TOOLS.map((_, i) => wire(TOOL.x + TOOL.w, TOOL.top + i * (TOOL.h + TOOL.gap) + TOOL.h / 2, HUB.x, hubMid + (i - (TOOLS.length - 1) / 2) * 12)),
    ...BACKENDS.map((_, i) => wire(HUB.x + HUB.w, hubMid + (i - (BACKENDS.length - 1) / 2) * 18, BACK.x, BACK.top + i * (BACK.h + BACK.gap) + BACK.h / 2)),
  ];
  wires.forEach((d, i) => {
    out.push(`<path id="w${i}" d="${d}" fill="none" stroke="url(#g)" stroke-width="1.75" opacity="0.5"/>`);
    out.push(`<circle class="dot" r="3.5" fill="${th.bright}"><animateMotion dur="3.2s" begin="${(-i * 0.47).toFixed(2)}s" repeatCount="indefinite" path="${d}"/></circle>`);
  });

  TOOLS.forEach((name, i) => {
    const y = TOOL.top + i * (TOOL.h + TOOL.gap);
    out.push(`<rect x="${TOOL.x}" y="${y}" width="${TOOL.w}" height="${TOOL.h}" rx="10" fill="${th.panel}" stroke="${th.border}" stroke-width="1.5"/>`);
    out.push(text(TOOL.x + 20, y + TOOL.h / 2 + 6, 18, th.text, name));
  });
  BACKENDS.forEach(([name, detail], i) => {
    const y = BACK.top + i * (BACK.h + BACK.gap);
    out.push(`<rect x="${BACK.x}" y="${y}" width="${BACK.w}" height="${BACK.h}" rx="12" fill="${th.panel}" stroke="${th.border}" stroke-width="1.5"/>`);
    out.push(text(BACK.x + 22, y + 34, 19, th.text, name, 'font-weight="700"'));
    out.push(text(BACK.x + 22, y + 58, 15, th.dim, detail));
  });

  out.push(`<rect x="${HUB.x}" y="${HUB.y}" width="${HUB.w}" height="${HUB.h}" rx="20" fill="${th.panel2}" stroke="url(#g)" stroke-width="2.5"/>`);
  out.push(text(W_HUB, HUB.y + 72, 54, th.text, 'dario', 'font-weight="700" text-anchor="middle"'));
  out.push(text(W_HUB, HUB.y + 102, 17, th.bright, 'localhost:3456', 'text-anchor="middle"'));
  // A key and what it has used today, the numbers a made-up example.
  const bar = { x: HUB.x + 28, y: HUB.y + 156, w: HUB.w - 56 };
  const money = '$1.92 of $5';
  out.push(text(bar.x, bar.y - 14, 15, th.dim, 'aider, today'));
  out.push(text((bar.x + bar.w - money.length * 15 * CHAR_W).toFixed(1), bar.y - 14, 15, th.text, money));
  out.push(`<rect x="${bar.x}" y="${bar.y}" width="${bar.w}" height="8" rx="4" fill="${th.track}"/><rect x="${bar.x}" y="${bar.y}" width="${(bar.w * 1.92 / 5).toFixed(1)}" height="8" rx="4" fill="url(#g)"/>`);

  out.push(text(W / 2, H - 34, 17, th.dim, 'on your machine  ·  0 dependencies  ·  nothing phones home', 'text-anchor="middle"'));
  return svgDoc({
    w: W, h: H, title: TITLE,
    desc: `${TOOLS.join(', ')} send their requests to dario at localhost:3456. It answers from ${BACKENDS.map(([n, d]) => `${n.replace('Your', 'your')} (${d})`).join(', ')}, and shows what the key named aider has used of its $5 today.`,
    style: '@media (prefers-reduced-motion:reduce){.dot{display:none}}', body: out.join('\n'),
  });
}
const W_HUB = HUB.x + HUB.w / 2;

mkdirSync(OUT_DIR, { recursive: true });
writeThemed(writeFileSync, 'hero', render);
