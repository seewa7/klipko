// Efekty kamery – pomalé přiblížení a oddálení, rychlý zoom („push in“ tam a zpátky),
// posun do strany a otřes. Mají vlastní stopu „Efekty“ na časové ose: efekt platí pro to,
// co je zrovna ve videu pod ním, a jeho délku určuje délka klipu efektu.
//
// Klip efektu: { id, start, in: 0, out, effect, amount, x, y }.
// Obraz se zvětší z-krát kolem bodu (fx, fy) v rozsahu 0–1 – ten bod zůstává na místě
// (v CSS transform-origin). Když se efekty překrývají, platí ten, který začal později.
// Stejné vzorce jsou v klipko/export.py (effect_expr), aby export vypadal jako náhled.

import { dur, end } from './store.js';
import { clamp } from './util.js';

export const EFFECTS = [
  { id: 'zoom-in', emoji: '🔍', name: 'Přiblížit', hint: 'pomalu najíždí blíž', amount: 0.15, len: 3, focus: true },
  { id: 'zoom-out', emoji: '🔭', name: 'Oddálit', hint: 'pomalu odjíždí', amount: 0.15, len: 3, focus: true },
  { id: 'push', emoji: '⚡', name: 'Rychlý zoom', hint: 'plynule najede blíž, na konci zpátky', amount: 0.25, len: 2, focus: true },
  { id: 'pan-left', emoji: '⬅️', name: 'Posun doleva', hint: 'kamera jede doleva', amount: 0.2, len: 4 },
  { id: 'pan-right', emoji: '➡️', name: 'Posun doprava', hint: 'kamera jede doprava', amount: 0.2, len: 4 },
  { id: 'shake', emoji: '💥', name: 'Otřes', hint: 'obraz se zatřese', amount: 0.06, len: 0.8 },
];
export const EFFECT = Object.fromEntries(EFFECTS.map((e) => [e.id, e]));

/** Nový klip efektu (bez id a začátku). */
export const newEffect = (id) => ({ in: 0, out: EFFECT[id].len, effect: id, amount: EFFECT[id].amount, x: 0.5, y: 0.5 });

const PUSH_RAMP = 0.35; // s – jak rychle rychlý zoom najede a odjede

/** Plynulý rozjezd i dojezd (smoothstep): 0 → 1 pro q z 0 do 1. */
const ease = (q) => q * q * (3 - 2 * q);

/** Stav efektu v čase u (sekundy od začátku efektu) → { z, fx, fy }. */
export function effectState(c, u) {
  const a = c.amount ?? EFFECT[c.effect]?.amount ?? 0;
  const D = Math.max(dur(c), 0.001);
  const p = clamp(u / D, 0, 1);
  const x = c.x ?? 0.5;
  const y = c.y ?? 0.5;
  switch (c.effect) {
    case 'zoom-in': return { z: 1 + a * p, fx: x, fy: y };
    case 'zoom-out': return { z: 1 + a * (1 - p), fx: x, fy: y };
    case 'pan-left': return { z: 1 + a, fx: 1 - p, fy: y };
    case 'pan-right': return { z: 1 + a, fx: p, fy: y };
    case 'shake': return { z: 1 + a, fx: 0.5 + 0.5 * Math.sin(2 * Math.PI * 7 * u), fy: 0.5 + 0.5 * Math.sin(2 * Math.PI * 9 * u + 1) };
    case 'push': {
      // rychle najede, drží, na konci rychle odjede; u krátkého efektu na třetiny
      const T = Math.min(PUSH_RAMP, D / 3);
      return { z: 1 + a * ease(clamp(u / T, 0, 1)) * ease(clamp((D - u) / T, 0, 1)), fx: x, fy: y };
    }
    default: return null;
  }
}

/** Který efekt platí v čase t (při překryvu ten později začatý) a jak vypadá. */
export function effectAt(p, t) {
  const list = p.tracks.effect;
  for (let i = list.length - 1; i >= 0; i--) { // seřazené podle začátku (normalize)
    const c = list[i];
    const st = EFFECT[c.effect] && t >= c.start && t < end(c) && effectState(c, t - c.start);
    if (st) return st;
  }
  return null;
}
