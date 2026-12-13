// Filtry obrazu („vzhled“ klipu): předvolby jako na Instagramu + jas, kontrast, sytost.
//
// Všechno se složí do JEDNÉ barevné matice 3×4 (nové R/G/B = kombinace starých + posun):
//   [ rr rg rb ro ]
//   [ gr gg gb go ]
//   [ br bg bb bo ]
// Náhled ji použije jako SVG filtr feColorMatrix, export jako FFmpeg colorchannelmixer
// (posun přes alfa kanál). Stejná čísla na obou místech = náhled vypadá jako výsledek.
// Proto nepoužíváme CSS brightness() a FFmpeg eq – každý z nich počítá jas jinak.

import { clamp } from './util.js';

// ------------------------------------------------------------ matice

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** Nejdřív se použije `first`, potom `then`. */
function compose(then, first) {
  const out = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      let v = c === 3 ? then[r * 4 + 3] : 0;
      for (let k = 0; k < 3; k++) v += then[r * 4 + k] * first[k * 4 + c];
      out.push(v);
    }
  }
  return out;
}

const scale = (r, g, b) => [r, 0, 0, 0, 0, g, 0, 0, 0, 0, b, 0];
const offset = (r, g, b) => [1, 0, 0, r, 0, 1, 0, g, 0, 0, 1, b];
const brightness = (v) => scale(v, v, v);
const contrast = (c) => [c, 0, 0, 0.5 * (1 - c), 0, c, 0, 0.5 * (1 - c), 0, 0, c, 0.5 * (1 - c)];
/** Vybledlé černé a bílé (jako stará fotka). */
const fade = (f) => [1 - f, 0, 0, f / 2, 0, 1 - f, 0, f / 2, 0, 0, 1 - f, f / 2];
/** Sytost – stejné koeficienty jako CSS saturate() (vnímaný jas barev). */
const saturate = (s) => [
  0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0,
  0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0,
  0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s, 0,
];
const sepia = (a) => {
  const k = 1 - a;
  return [
    0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k, 0,
    0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k, 0,
    0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k, 0,
  ];
};
const chain = (...ops) => ops.reduce((m, op) => compose(op, m), I);

// ------------------------------------------------------------ předvolby

export const PRESETS = [
  { id: 'none', name: 'Bez filtru', m: I },
  { id: 'warm', name: 'Teplý', m: chain(scale(1.08, 1.01, 0.86), offset(0.02, 0.01, 0), saturate(1.1)) },
  { id: 'cool', name: 'Studený', m: chain(scale(0.9, 1, 1.08), offset(0, 0.01, 0.03)) },
  { id: 'vivid', name: 'Živý', m: chain(saturate(1.45), contrast(1.12)) },
  { id: 'retro', name: 'Retro', m: chain(sepia(0.35), saturate(0.85), fade(0.16)) },
  { id: 'film', name: 'Film', m: chain(contrast(1.12), scale(1.05, 0.98, 0.95), offset(0, 0.01, 0.03), saturate(0.9)) },
  { id: 'dream', name: 'Sen', m: chain(brightness(1.06), contrast(0.88), offset(0.03, 0, 0.02), fade(0.08)) },
  { id: 'mono', name: 'Černobílý', m: chain(saturate(0), contrast(1.15)) },
  { id: 'noir', name: 'Noir', m: chain(saturate(0), contrast(1.45), brightness(0.94)) },
];
const PRESET = Object.fromEntries(PRESETS.map((p) => [p.id, p]));

export const DEFAULT_LOOK = { preset: 'none', strength: 1, brightness: 0, contrast: 0, saturation: 0 };

/**
 * Výsledná matice vzhledu klipu.
 * look = { preset, strength 0–1, brightness/contrast/saturation −1…1 (0 = beze změny) }
 */
export function lookMatrix(look) {
  const l = { ...DEFAULT_LOOK, ...look };
  const p = PRESET[l.preset] || PRESET.none;
  const t = clamp(l.strength, 0, 1);
  const base = I.map((v, i) => v + t * (p.m[i] - v)); // síla filtru = mezi „nic“ a předvolbou
  return chain(
    base,
    brightness(1 + 0.4 * l.brightness), // ±40 %
    contrast(1 + 0.5 * l.contrast), //     ±50 %
    saturate(1 + l.saturation), //         0 = černobílé, 2 = dvojnásobná sytost
  );
}

export const isIdentity = (m) => m.every((v, i) => Math.abs(v - I[i]) < 1e-4);
export const hasLook = (clip) => !!clip.look && !isIdentity(lookMatrix(clip.look));

// ------------------------------------------------------------ SVG filtry pro náhled

const defs = new Map(); // klíč matice → id filtru

/** CSS hodnota `filter` pro danou matici (SVG filtr se vytvoří jen jednou). */
export function matrixFilter(m) {
  if (isIdentity(m)) return 'none';
  const key = m.map((v) => v.toFixed(4)).join(' ');
  if (!defs.has(key)) {
    const id = `look-${defs.size}`;
    const [rr, rg, rb, ro, gr, gg, gb, go, br, bg, bb, bo] = m.map((v) => +v.toFixed(5));
    const svg = document.getElementById('look-defs');
    svg.insertAdjacentHTML('beforeend', `
      <filter id="${id}" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%">
        <feColorMatrix type="matrix" values="${rr} ${rg} ${rb} 0 ${ro}  ${gr} ${gg} ${gb} 0 ${go}  ${br} ${bg} ${bb} 0 ${bo}  0 0 0 1 0"/>
      </filter>`);
    defs.set(key, id);
  }
  return `url(#${defs.get(key)})`;
}

export const lookFilter = (look) => (look ? matrixFilter(lookMatrix(look)) : 'none');
export const presetFilter = (id) => matrixFilter(PRESET[id]?.m || I);
export const presetName = (id) => PRESET[id]?.name || '';

/** Co dostane export: { id klipu: matice } jen pro klipy, které nějaký vzhled mají. */
export function looksForExport(project) {
  const out = {};
  for (const c of project.tracks.video) if (hasLook(c)) out[c.id] = lookMatrix(c.look);
  return out;
}
