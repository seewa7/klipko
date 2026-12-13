// „Udělej to za mě“ – jedním kliknutím odstraní ticho, přidá přechody, titulky,
// hudbu a úvodní nadpis. Každý krok jde vypnout a celé se to vrací jedním Ctrl+Z.
//
// Na pořadí záleží:
//   1. ticho      – mění celou osu, proto první
//   2. přechody   – jen mezi RŮZNÝMI záběry (ne mezi kousky po vystřižení ticha –
//                   prolnutí uprostřed věty by „snědlo“ slova); posouvají klipy
//   3. efekty     – kousky po vystřižení ticha střídavě přiblíží (skryje to střih),
//                   fotky rozpohybuje; přidává je na stopu Efekty, časy nemění
//   4. titulky    – až po přechodech, jinak by se rozjely s řečí
//   5. hudba      – podle výsledné délky videa
//   6. nadpis

import { generateSubtitles, pollMedia } from './actions.js';
import { api } from './api.js';
import { clipVoice, stillAnalyzing } from './ducking.js';
import { play } from './player.js';
import { S, beginBatch, commit, dur, end, endBatch, normalize, setMedia, setTime, uid } from './store.js';
import { applySilenceRemoval, planSilenceRemoval } from './silence.js';
import { confetti, esc, icon, num, openModal, plural, toast } from './util.js';

const MAGIC_TRANSITION = { type: 'fade', duration: 0.6 };
const MUSIC_VOLUME = 0.5;
const PUSH_CUT = { effect: 'push', amount: 0.2, x: 0.5, y: 0.4 }; // y 0.4: obličej bývá v horní půlce
const TALK_ZOOM = { effect: 'zoom-in', amount: 0.08, x: 0.5, y: 0.4 }; // nenápadné přiblížení na mluvení
const PHOTO = [{ effect: 'zoom-in', amount: 0.12, x: 0.5, y: 0.5 }, { effect: 'zoom-out', amount: 0.12, x: 0.5, y: 0.5 }];
const TITLE_DUR = 2.5;

const videoEnd = () => (S.project.tracks.video.length ? end(S.project.tracks.video.at(-1)) : 0);
const isTalking = (c) => !!clipVoice(c)?.length;

/** Spoje mezi dvěma různými záběry, které ještě nemají přechod. */
function sceneJunctions(p = S.project) {
  const list = p.tracks.video;
  return list.filter((c, i) => i > 0 && c.mediaId !== list[i - 1].mediaId && !c.transition);
}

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

function pickMusic() {
  const own = [...S.media.values()].find((m) => m.kind === 'audio' && !m.builtin && m.status === 'ready');
  if (own) return { own, name: own.name, loop: own.duration };
  const builtin = S.music[0];
  return builtin && { builtin, name: builtin.name, loop: builtin.loop };
}

/** Je klip hudba? (vlastní zvuk nebo vestavěná hudba – zvukové efekty mají builtin === true) */
export const isMusic = (c) => {
  const m = S.media.get(c.mediaId);
  return !!m && m.builtin !== true;
};
const hasMusic = () => S.project.tracks.audio.some(isMusic);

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

// ------------------------------------------------------------ kroky

const STEPS = [
  {
    id: 'silence', emoji: '✂️', title: 'Odstranit ticho',
    check() {
      if (S.project.tracks.video.some((c) => stillAnalyzing(S.media.get(c.mediaId)))) {
        return { ok: false, note: 'Ještě hledám ve videích řeč, zkus to za chvilku' };
      }
      if (!S.project.tracks.video.some(isTalking)) return { ok: false, note: 'Ve videích nikdo nemluví' };
      const plan = planSilenceRemoval();
      return plan
        ? { ok: true, note: `Vystřihnu ${plan.cuts} ${plural(plan.cuts, 'pauzu', 'pauzy', 'pauz')}, video bude o ${num(plan.removed)} s kratší` }
        : { ok: false, note: 'Žádné dlouhé pauzy jsem nenašel 👌' };
    },
    async run() {
      const plan = planSilenceRemoval();
      if (!plan) return 'Nebylo co stříhat';
      applySilenceRemoval(plan);
      return `Vystřiženo ${plan.cuts}× ticho (−${num(plan.removed)} s)`;
    },
  },
  {
    id: 'transitions', emoji: '🌫️', title: 'Přechody mezi záběry',
    check() {
      const n = sceneJunctions().length;
      return n
        ? { ok: true, note: n === 1 ? 'Prolnutí mezi dvěma záběry' : `Prolnutí na ${n} ${plural(n, 'místě', 'místech', 'místech')}` }
        : { ok: false, note: S.project.tracks.video.length > 1 ? 'Přechody už tam jsou' : 'Potřebuju aspoň dva různé záběry' };
    },
    async run() {
      let n = 0;
      commit((p) => {
        // Přechody posunou klipy dopředu – texty, nálepky a zvuky posuneme s nimi.
        const before = new Map(p.tracks.video.map((c) => [c.id, { start: c.start, end: end(c) }]));
        for (const c of sceneJunctions(p)) { c.transition = { ...MAGIC_TRANSITION }; n++; }
        normalize(p);
        const shiftAt = (t) => {
          for (const c of p.tracks.video) {
            const old = before.get(c.id);
            if (old && t >= old.start && t < old.end) return c.start - old.start;
          }
          return 0;
        };
        for (const name of ['effect', 'text', 'sticker', 'audio']) for (const c of p.tracks[name]) c.start += shiftAt(c.start);
      });
      return `${n}× prolnutí`;
    },
  },
  {
    id: 'effects', emoji: '🔍', title: 'Zoomy a pohyb kamery',
    check() {
      // když se bude stříhat ticho, počítáme už s kousky, které po něm zbydou
      const { n } = effectPlan(planSilenceRemoval()?.video ?? S.project.tracks.video);
      const note = motionNote(n);
      if (note) return { ok: true, note: note[0].toUpperCase() + note.slice(1) };
      return { ok: false, note: S.project.tracks.effect.length ? 'Efekty už tam jsou' : 'Tady by pohyb nepomohl' };
    },
    async run() {
      const { plan, n } = effectPlan(S.project.tracks.video);
      if (!plan.length) return 'Nebylo co rozpohybovat';
      applyEffectPlan(plan);
      return motionNote(n);
    },
  },
  {
    id: 'subtitles', emoji: '💬', title: 'Titulky z řeči',
    check() {
      if (!S.features.whisper) return { ok: false, note: 'Přepis řeči není nainstalovaný (návod je v README)' };
      if (!S.project.tracks.video.some(isTalking)) return { ok: false, note: 'Ve videích nikdo nemluví' };
      return { ok: true, note: 'Poslechnu si video a napíšu titulky (chvíli to trvá)' };
    },
    async run(update) {
      const n = await generateSubtitles((msg) => update(msg));
      return n ? `${n} ${plural(n, 'titulek', 'titulky', 'titulků')}` : 'Žádné řeči jsem nerozuměl';
    },
  },
  {
    id: 'music', emoji: '🎵', title: 'Hudba do pozadí',
    check() {
      if (hasMusic()) return { ok: false, note: 'Hudba už tam je' };
      const pick = pickMusic();
      if (!pick) return { ok: false, note: 'Nemám žádnou hudbu' };
      return { ok: true, note: `${pick.own ? 'Tvoje hudba' : 'Vestavěná hudba'} „${pick.name}“, ztiší se, když se mluví` };
    },
    async run() {
      const pick = pickMusic();
      const total = await setBackgroundMusic(pick);
      return `„${pick.name}“ na ${num(total)} s`;
    },
  },
  {
    id: 'title', emoji: '🎬', title: 'Úvodní nadpis',
    check() {
      if (S.project.tracks.text.some((c) => c.start < 0.5 && !c.auto)) return { ok: false, note: 'Na začátku už nějaký text je' };
      return { ok: true, note: `„${S.project.name}“ na začátku videa` };
    },
    async run() {
      commit((p) => p.tracks.text.push({
        id: uid(), start: 0, in: 0, out: Math.min(TITLE_DUR, videoEnd()), text: p.name, style: 'title', anim: 'pop',
      }));
      return 'Přidán';
    },
  },
];

// ------------------------------------------------------------ okno

export function openMagic() {
  if (!S.project.tracks.video.length) {
    toast('Nejdřív přidej nějaké video nebo fotky 🎬, pak to za tebe udělám.');
    return;
  }
  const checks = STEPS.map((s) => ({ step: s, ...s.check() }));
  const anything = checks.some((c) => c.ok);
  const m = openModal(`
    <div class="magic">
      <div class="magic-hero">🪄</div>
      <h2>Udělej to za mě</h2>
      <p class="lead">${anything ? 'Tohle všechno udělám. Co nechceš, vypni.' : 'Tady už není co vylepšovat 😎'}</p>
      <div class="magic-steps">
        ${checks.map(({ step, ok, note }) => `
          <label class="magic-step ${ok ? '' : 'na'}" data-step="${step.id}">
            <span class="ms-icon">${step.emoji}</span>
            <span class="ms-text"><b>${step.title}</b><small>${esc(note)}</small></span>
            <span class="ms-state"></span>
            <input type="checkbox" class="switch" ${ok ? 'checked' : 'disabled'}>
          </label>`).join('')}
      </div>
      <div class="magic-foot">
        <button class="btn primary big block shine" data-go ${anything ? '' : 'disabled'}>${icon('sparkles')}Udělej to!</button>
      </div>
    </div>`);
  m.body.querySelector('[data-go]').addEventListener('click', () => {
    const chosen = checks.filter((c) => c.ok && m.body.querySelector(`[data-step="${c.step.id}"] input`).checked);
    if (chosen.length) run(m, chosen.map((c) => c.step));
  });
}

async function run(m, steps) {
  const body = m.body;
  body.classList.add('running');
  body.querySelector('.lead').textContent = 'Pracuju… klidně se dívej 👀';
  body.querySelector('[data-go]').disabled = true;
  for (const row of body.querySelectorAll('.magic-step')) {
    const chosen = steps.some((s) => s.id === row.dataset.step);
    row.classList.add(chosen ? 'waiting' : 'skipped');
  }

  const startLen = videoEnd();
  let failed = 0;
  beginBatch();
  try {
    for (const step of steps) {
      const row = body.querySelector(`[data-step="${step.id}"]`);
      const note = row.querySelector('small');
      row.classList.replace('waiting', 'busy');
      try {
        note.textContent = await step.run((msg) => { note.textContent = msg; });
        row.classList.replace('busy', 'done');
      } catch (e) {
        failed++;
        note.textContent = e.message || 'Nepovedlo se';
        row.classList.replace('busy', 'failed');
      }
      await new Promise((r) => setTimeout(r, 350)); // ať je vidět, jak se kroky odškrtávají
    }
  } finally {
    endBatch();
  }
  if (!body.isConnected) return;

  const diff = startLen - videoEnd();
  body.classList.remove('running');
  body.querySelector('h2').textContent = failed ? 'Skoro hotovo' : 'Hotovo! 🎉';
  body.querySelector('.lead').textContent = `${diff > 0.05 ? `Video je o ${num(diff)} s kratší. ` : ''}`
    + 'Nelíbí se ti to? Ctrl+Z vrátí všechno najednou.';
  body.querySelector('.magic-foot').innerHTML = `
    <div class="btn-row">
      <button class="btn" data-close>Zavřít</button>
      <button class="btn primary" data-play>${icon('play')}Pusť si to</button>
    </div>`;
  body.querySelector('[data-play]').addEventListener('click', () => {
    m.close();
    setTime(0);
    play();
  });
  if (!failed) confetti();
}

