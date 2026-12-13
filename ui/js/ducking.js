// Automatické ztišení hudby, když se ve videu mluví („ducking“).
//
// 1. Python při importu najde ve videu úseky řeči (media.voice, ve zdrojovém čase).
// 2. Tady je přepočítáme na čas časové osy podle ořezu klipů a slijeme blízké úseky,
//    aby hudba mezi dvěma větami „nepumpovala“ nahoru a dolů.
// 3. Z úseků vznikne obálka hlasitosti: před řečí se hudba za ATTACK sekund ztiší,
//    po řeči se za RELEASE sekund vrátí.
// Stejné úseky a vzorec dostane i export (klipko/export.py), takže je to slyšet stejně.

import { S, on, speedOf } from './store.js';
import { clamp } from './util.js';

export const DUCK = { attack: 0.15, release: 0.45, mergeGap: 0.8 };
export const DEFAULT_DUCKING = { enabled: true, amount: 0.25 }; // amount = hlasitost hudby při řeči

let cache = null;
on('project', () => { cache = null; });
on('media', () => { cache = null; });

export const ducking = () => ({ ...DEFAULT_DUCKING, ...S.project?.ducking });

/** Ztišuje se tenhle zvukový klip? Hudba ano, zvukové efekty ne (dá se změnit u klipu).
 *  builtin: true = vestavěný efekt, "music" = vestavěná hudba, false = soubor uživatele. */
export function isDucked(clip) {
  return clip.duck ?? S.media.get(clip.mediaId)?.builtin !== true;
}

/** Úseky řeči video klipu ve zdrojovém čase. Ztlumené video „nemluví“ – platí stejně
 *  pro ztišení hudby, Odstranit ticho i titulky. */
export const clipVoice = (c) => ((c.volume ?? 1) < 0.05 ? null : S.media.get(c.mediaId)?.voice);

/** Hledá Python v tomhle videu ještě řeč? (u chybějícího nebo rozbitého souboru už ne) */
export const stillAnalyzing = (m) => m?.kind === 'video' && m.hasAudio && !m.voice && m.status !== 'error' && m.status !== 'missing';

/** Úseky řeči na časové ose: [[od, do], ...], seřazené a slité. */
export function voiceRegions() {
  if (cache) return cache;
  const raw = [];
  for (const c of S.project?.tracks.video || []) {
    const voice = clipVoice(c);
    if (!voice) continue;
    for (const [a, b] of voice) {
      const s = Math.max(a, c.in);
      const e = Math.min(b, c.out);
      if (e - s > 0.05) raw.push([c.start + (s - c.in) / speedOf(c), c.start + (e - c.in) / speedOf(c)]);
    }
  }
  raw.sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const r of raw) {
    const last = merged.at(-1);
    if (last && r[0] - last[1] < DUCK.mergeGap) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  cache = merged;
  return merged;
}

/** Jak moc je úsek [a, b] „zapnutý“ v čase t (0–1, s náběhem a doběhem). */
const weight = (t, a, b) => clamp((t - (a - DUCK.attack)) / DUCK.attack, 0, 1) * clamp((b + DUCK.release - t) / DUCK.release, 0, 1);

/** Násobič hlasitosti hudby v čase t (1 = normálně, amount = ztišeno). */
export function duckGain(t) {
  const { enabled, amount } = ducking();
  if (!enabled) return 1;
  let w = 0;
  for (const [a, b] of voiceRegions()) {
    if (a - DUCK.attack > t) break;
    w = Math.max(w, weight(t, a, b));
  }
  return 1 - (1 - amount) * w;
}

/** CSS gradient se „zářezy“ pro zvukový klip na časové ose (tmavé = ztišeno). */
export function duckGradient(start, length) {
  const { enabled, amount } = ducking();
  if (!enabled || length <= 0) return 'none';
  const pct = (t) => `${(((t - start) / length) * 100).toFixed(2)}%`;
  const dark = `rgba(6, 6, 14, ${(0.6 * (1 - amount)).toFixed(2)})`;
  const stops = [];
  for (const [a, b] of voiceRegions()) {
    if (b + DUCK.release < start || a - DUCK.attack > start + length) continue;
    stops.push(`transparent ${pct(a - DUCK.attack)}`, `${dark} ${pct(a)}`, `${dark} ${pct(b)}`, `transparent ${pct(b + DUCK.release)}`);
  }
  return stops.length ? `linear-gradient(90deg, transparent, ${stops.join(', ')}, transparent)` : 'none';
}

/** Zelené proužky „tady se mluví“ pod video klipem. */
export function voiceGradient(clip) {
  const m = S.media.get(clip.mediaId);
  const len = clip.out - clip.in;
  if (!m?.voice?.length || len <= 0) return 'none';
  const pct = (t) => `${(((t - clip.in) / len) * 100).toFixed(2)}%`;
  const stops = [];
  for (const [a, b] of m.voice) {
    if (b < clip.in || a > clip.out) continue;
    stops.push(`transparent ${pct(a)}`, `var(--green) ${pct(a)}`, `var(--green) ${pct(b)}`, `transparent ${pct(b)}`);
  }
  return stops.length ? `linear-gradient(90deg, transparent, ${stops.join(', ')}, transparent)` : 'none';
}

/** Co dostane export. */
export function duckingForExport() {
  const { enabled, amount } = ducking();
  return enabled ? { amount, attack: DUCK.attack, release: DUCK.release, regions: voiceRegions() } : null;
}
