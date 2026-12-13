// Nálepky (emoji) – obrázek a animace.
//
// Emoji vykreslíme do PNG přes <canvas>. Stejný obrázek pak ukazuje náhled
// i dostane FFmpeg při exportu, takže nálepka vypadá všude stejně
// (FFmpeg sám barevné emoji kreslit neumí).
//
// Animace je čistá funkce času → { k (zvětšení), dx (posun v šířkách videa), rot (radiány) }.
// Úplně stejné vzorce jsou v klipko/export.py (sticker_anim), aby export odpovídal náhledu.

import { dur } from './store.js';
import { clamp } from './util.js';

export const STICKER_ANIMS = { pop: 'Vyskočí', shake: 'Třese se', fly: 'Přiletí', none: 'Žádná' };
export const STICKER_HINTS = { pop: 'vyskočí a zmizí', shake: 'pořád se klepe', fly: 'přiletí a odletí', none: 'jen se ukáže' };
export const DEFAULT_STICKER = { x: 0.5, y: 0.42, size: 0.24, anim: 'pop' };

const PNG_SIZE = 256;
const cache = new Map();

/** „🔥“ → „1f525“, „👍🏽“ → „1f44d-1f3fd“ – stejné jako sticker_key() v Pythonu. */
export const stickerKey = (emoji) => [...emoji].map((ch) => ch.codePointAt(0).toString(16)).join('-');

function renderCanvas(emoji) {
  const c = document.createElement('canvas');
  c.width = c.height = PNG_SIZE;
  const g = c.getContext('2d');
  g.font = `${PNG_SIZE * 0.72}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.shadowColor = 'rgba(0, 0, 0, .35)';
  g.shadowBlur = PNG_SIZE * 0.04;
  g.shadowOffsetY = PNG_SIZE * 0.02;
  // vycentrovat podle skutečného obrysu znaku, ne podle účaří
  const m = g.measureText(emoji);
  const x = PNG_SIZE / 2 + (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2;
  const y = PNG_SIZE / 2 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
  g.fillText(emoji, x, y);
  return c;
}

/** Data URL obrázku nálepky (kešované). */
export function stickerImage(emoji) {
  if (!cache.has(emoji)) cache.set(emoji, renderCanvas(emoji).toDataURL('image/png'));
  return cache.get(emoji);
}

/** Před exportem pošle obrázky všech použitých nálepek do Pythonu. */
export async function uploadStickers(project) {
  const emojis = [...new Set(project.tracks.sticker.map((c) => c.sticker))];
  await Promise.all(emojis.map(async (emoji) => {
    const blob = await new Promise((r) => renderCanvas(emoji).toBlob(r, 'image/png'));
    const res = await fetch(`/api/sticker-image?key=${stickerKey(emoji)}`, { method: 'POST', body: blob });
    if (!res.ok) throw new Error('Nepodařilo se připravit nálepky.');
  }));
}

/** Stav animace v čase u (sekundy od začátku nálepky). */
export function stickerState(c, u) {
  const D = dur(c);
  if (c.anim === 'pop') {
    const tin = Math.min(0.45, D * 0.4);
    const tout = Math.min(0.25, D * 0.3);
    const q = Math.min(1, u / tin) - 1;
    const kin = 1 + 2.70158 * q ** 3 + 1.70158 * q ** 2; // „easeOutBack“ – kousek přestřelí a vrátí se
    return { k: kin * clamp((D - u) / tout, 0, 1), dx: 0, rot: 0 };
  }
  if (c.anim === 'shake') {
    return { k: Math.min(1, u / 0.15), dx: 0, rot: 0.2 * Math.sin(2 * Math.PI * 5 * u) };
  }
  if (c.anim === 'fly') {
    const tin = Math.min(0.6, D * 0.4);
    const tout = Math.min(0.4, D * 0.3);
    let dx = 0;
    if (u < tin) dx = -(c.x + 0.3) * (1 - u / tin) ** 3; // přilétá zleva
    else if (u > D - tout) dx = (1.3 - c.x) * ((u - (D - tout)) / tout) ** 3; // odlétá doprava
    return { k: 1, dx, rot: 0 };
  }
  return { k: 1, dx: 0, rot: 0 };
}
