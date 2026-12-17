// Pomocné funkce pro průvodce (guide.js): zoomy a pohyb kamery na stopě Efekty
// a hudba do pozadí přes celé video.
//
// (Dřív tu bylo i okno „Udělej to za mě“, které všechno udělalo jedním kliknutím –
// odebrali jsme ho, průvodce krok za krokem dělá totéž a člověk ví, co se děje.)

import { pollMedia } from './actions.js';
import { api } from './api.js';
import { clipVoice } from './ducking.js';
import { S, commit, dur, end, setMedia, uid } from './store.js';
import { plural } from './util.js';

const MUSIC_VOLUME = 0.5;
const PUSH_CUT = { effect: 'push', amount: 0.2, x: 0.5, y: 0.4 }; // y 0.4: obličej bývá v horní půlce
const TALK_ZOOM = { effect: 'zoom-in', amount: 0.08, x: 0.5, y: 0.4 }; // nenápadné přiblížení na mluvení
const PHOTO = [{ effect: 'zoom-in', amount: 0.12, x: 0.5, y: 0.5 }, { effect: 'zoom-out', amount: 0.12, x: 0.5, y: 0.5 }];

const videoEnd = () => (S.project.tracks.video.length ? end(S.project.tracks.video.at(-1)) : 0);
const isTalking = (c) => !!clipVoice(c)?.length;

/**
 * Jaké efekty kamery přidat: [{ clip, fx }] a počty pro popisek.
 * Kousky stejného videa za sebou (po vystřižení ticha): každý druhý dostane rychlý zoom,
 * fotky se střídavě přibližují a oddalují, delší samostatné mluvení se pomalu přiblíží.
 * Kde už nějaký efekt je, nic nepřidá.
 */
export function effectPlan(list, effects = S.project.tracks.effect) {
  const plan = [];
  const n = { cuts: 0, photos: 0, push: 0 };
  const covered = (c) => effects.some((e) => e.start < end(c) && end(e) > c.start);
  const add = (c, fx, key) => { if (!covered(c)) { plan.push({ clip: c, fx }); n[key]++; } };
  let photo = 0;
  list.forEach((c, i) => {
    if (S.media.get(c.mediaId)?.kind === 'image') {
      add(c, PHOTO[photo++ % 2], 'photos');
      return;
    }
    const jump = (k) => list[k] && list[k + 1] && list[k].mediaId === list[k + 1].mediaId && !list[k + 1].transition;
    if (jump(i - 1) || jump(i)) {
      // pořadí v řadě kousků téhož videa: 0, 1, 2… – liché dostanou rychlý zoom
      let k = 0;
      while (jump(i - 1 - k)) k++;
      if (k % 2) add(c, PUSH_CUT, 'cuts');
    } else if (isTalking(c) && dur(c) > 2.5) add(c, TALK_ZOOM, 'push');
  });
  return { plan, n };
}

export function motionNote({ cuts, photos, push }) {
  const parts = [
    cuts && `${cuts} ${plural(cuts, 'střih oživím', 'střihy oživím', 'střihů oživím')} rychlým zoomem`,
    photos && `${photos} ${plural(photos, 'fotku rozpohybuju', 'fotky rozpohybuju', 'fotek rozpohybuju')}`,
    push && `${push} ${plural(push, 'záběr', 'záběry', 'záběrů')} pomalu přiblížím`,
  ].filter(Boolean);
  return parts.join(', ');
}

/** Přidá efekty z effectPlan() na stopu Efekty. */
export function applyEffectPlan(plan) {
  commit((p) => {
    for (const { clip, fx } of plan) p.tracks.effect.push({ id: uid(), start: clip.start, in: 0, out: dur(clip), ...fx });
  });
}

/** Je klip hudba? (vlastní zvuk nebo vestavěná hudba – zvukové efekty mají builtin === true) */
export const isMusic = (c) => {
  const m = S.media.get(c.mediaId);
  return !!m && m.builtin !== true;
};

/**
 * Hudba do pozadí přes celé video – pick = { own: médium } nebo { builtin: položka S.music },
 * null hudbu jen odebere. Dřívější hudbu nahradí, zvukové efekty nechá.
 * Hudba se opakuje, dokud nepokryje celé video (vestavěná je smyčka 16 s).
 */
export async function setBackgroundMusic(pick) {
  let media = pick?.own;
  if (pick && !media) {
    media = await api.importMusic(pick.builtin.file);
    setMedia([media]);
    pollMedia();
  }
  const loop = pick?.own ? media.duration : pick?.builtin.loop;
  const total = videoEnd();
  const clips = [];
  for (let t = 0; pick && t < total - 0.3; t += loop) {
    const len = Math.min(loop, total - t, media.duration);
    clips.push({ id: uid(), mediaId: media.id, start: t, in: 0, out: len, volume: MUSIC_VOLUME, duck: true });
  }
  commit((p) => {
    p.tracks.audio = p.tracks.audio.filter((c) => !isMusic(c));
    p.tracks.audio.push(...clips);
    if (clips.length) p.ducking.enabled = true;
  });
  return total;
}
