// Průvodce „Krok za krokem“ – jednoduchý režim pro úplné začátečníky.
//
// Místo celého editoru ukáže vlevo vždy jen jeden krok (materiál → pořadí → stříhání →
// přechody → titulky → efekty → hudba a nálepky → hotovo) a vpravo náhled videa.
// Kroky, kde se pracuje v čase (stříhání, efekty, hudba), ukážou dole zjednodušenou
// časovou osu jen s potřebnými stopami (tracks) – klipy se na ní zkracují a posouvají
// a efekty se na ni přetahují stejně jako v plném editoru. Ostatní kroky osu nemají.
// Používá stejné akce jako editor, takže na konci jde video otevřít v plném editoru
// a pokračovat tam. Krok, kde uživatel skončil, si pamatuje (localStorage).

import {
  DEFAULT_TRANSITION_DUR, addEffect, addSfx, addSticker, appendClips, generateSubtitles, pickFiles, updateClip,
} from './actions.js';
import { clipVoice, stillAnalyzing } from './ducking.js';
import { EFFECTS } from './effects.js';
import { openExport } from './exporter.js';
import { applyEffectPlan, effectPlan, isMusic, motionNote, setBackgroundMusic } from './magic.js';
import { TRANSITION_HINTS, effectDemo, transitionDemo } from './panels.js';
import { pause, play } from './player.js';
import { applySilenceRemoval, planSilenceRemoval } from './silence.js';
import { S, commit, dur, end, findClip, on, setTime, uid } from './store.js';
import { EFFECT_DRAG_TYPE } from './timeline.js';
import { $, $$, confetti, esc, fmtDur, fmtTime, icon, num, paintRange, plural, toast } from './util.js';

const KEY = 'klipko-guide';
const STICKERS = ['😂', '😍', '😮', '😎', '🤯', '🥳', '👍', '👏', '🔥', '💥', '✨', '❤️', '💯', '🎉', '⭐', '🚀'];
const TRANSITIONS = [['none', 'Žádný'], ['fade', 'Prolnutí'], ['black', 'Zatmění'], ['slide', 'Posun']];
const TEXT_STYLES = [['classic', 'Titulek dole'], ['tiktok', 'TikTok'], ['title', 'Velký nadpis']];

let root;
let step = 0;
let cutMode = null; // 'auto' | 'manual' – jak chce uživatel stříhat
let cutDone = ''; // výsledek automatického stříhání
let trimId = null; // který záběr se zrovna ručně zkracuje
let subs = { busy: false, msg: '' }; // stav přepisu řeči

const video = () => S.project.tracks.video;
const videoEnd = () => (video().length ? end(video().at(-1)) : 0);
const thumbOf = (c) => S.media.get(c.mediaId)?.urls.thumb;
const remember = (v) => { try { if (v === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, v); } catch { /* nevadí */ } };

/** Uložený krok průvodce, nebo null (rozdělaný projekt byl v plném editoru). */
export function savedStep() {
  try {
    const v = localStorage.getItem(KEY);
    return v === null ? null : Math.max(0, Math.min(+v || 0, STEPS.length - 1));
  } catch { return null; }
}

// ------------------------------------------------------------ kroky

const STEPS = [
  {
    emoji: '📥', title: 'Nahraj svůj materiál', short: 'Materiál', tracks: [],
    lead: 'Přidej všechna videa a fotky, ze kterých chceš video poskládat. Hudbu si vybereš až na konci.',
    render() {
      const items = [...S.media.values()].filter((m) => !m.builtin && m.status !== 'missing' && m.kind !== 'audio');
      const used = new Set(video().map((c) => c.mediaId));
      return `
        <button class="dropzone" data-act="pick">
          <span class="dz-icon">${icon('upload')}</span>
          <span><b>Přidat videa a fotky</b><br>nebo je sem prostě přetáhni</span>
        </button>
        ${items.length ? `
          <p class="g-hint">Co má <b>✓</b>, bude ve videu. Kliknutím ho přidáš nebo odebereš.</p>
          <div class="g-media">
            ${items.map((m) => {
              const busy = m.status === 'queued' || m.status === 'processing';
              return `
                <button class="g-card ${used.has(m.id) ? 'on' : ''}" data-media="${m.id}" ${m.status === 'error' ? 'disabled' : ''}>
                  ${m.urls.thumb ? `<img src="${m.urls.thumb}" alt="" draggable="false">` : '<span class="g-ph">🎬</span>'}
                  <span class="g-check">${icon('check')}</span>
                  <span class="g-name">${m.kind === 'image' ? '📷 ' : ''}${esc(m.name)}</span>
                  ${busy ? '<span class="g-busy">Připravuji…</span>' : m.kind === 'video' ? `<span class="g-dur">${fmtDur(m.duration)}</span>` : ''}
                </button>`;
            }).join('')}
          </div>` : ''}`;
    },
    ready: () => video().length > 0 || 'Nejdřív přidej aspoň jedno video nebo fotku',
  },
  {
    emoji: '🔀', title: 'Poskládej záběry za sebe', short: 'Pořadí', tracks: [],
    lead: 'Takhle půjdou záběry ve videu po sobě. Chyť záběr myší a přetáhni ho jinam, nebo použij šipky.',
    render() {
      return `
        <ol class="g-order">
          ${video().map((c, i) => `
            <li class="g-row" draggable="true" data-index="${i}" data-id="${c.id}">
              <span class="g-grip">⋮⋮</span>
              <span class="g-num">${i + 1}</span>
              <span class="g-thumb" style="${thumbOf(c) ? `background-image:url('${thumbOf(c)}')` : ''}"></span>
              <span class="g-row-name">${esc(S.media.get(c.mediaId)?.name ?? '?')}<small>${fmtDur(dur(c))}</small></span>
              <button class="icon-btn sm" data-up ${i === 0 ? 'disabled' : ''} aria-label="Dřív">↑</button>
              <button class="icon-btn sm" data-down ${i === video().length - 1 ? 'disabled' : ''} aria-label="Později">↓</button>
              <button class="icon-btn sm" data-remove aria-label="Odebrat">${icon('x')}</button>
            </li>`).join('')}
        </ol>
        <p class="g-hint">💡 Kliknutím na záběr ho uvidíš vpravo v náhledu.</p>`;
    },
    ready: () => video().length > 0 || 'Ve videu nezůstal žádný záběr – vrať se o krok zpět',
  },
  {
    emoji: '✂️', title: 'Vystřihni, co tam nechceš', short: 'Stříhání', tracks: ['video'],
    lead: 'Hluché chvíle, kdy nikdo nemluví, umím vystřihnout za tebe. Nebo si každý záběr zkrátíš sám.',
    render() {
      return `
        <div class="g-choices">
          <button class="g-choice ${cutMode === 'auto' ? 'active' : ''}" data-cut="auto">
            <span class="g-choice-emoji">✨</span><b>Vystřihni ticho za mě</b><small>Najdu pauzy v řeči a vystřihnu je</small>
          </button>
          <button class="g-choice ${cutMode === 'manual' ? 'active' : ''}" data-cut="manual">
            <span class="g-choice-emoji">✋</span><b>Udělám si to sám</b><small>Zkrátím začátek a konec záběrů</small>
          </button>
        </div>
        ${cutMode === 'auto' ? autoCut() : cutMode === 'manual' ? manualCut() : '<p class="g-hint">Nechceš nic stříhat? Klidně pokračuj dál.</p>'}`;
    },
    ready: () => true,
  },
  {
    emoji: '🌫️', title: 'Vyber přechody mezi záběry', short: 'Přechody', tracks: [],
    lead: 'Přechod spojí dva záběry, aby video netrhalo. Vyber jeden a dám ho všude.',
    render() {
      if (video().length < 2) return '<p class="g-note">Máš jen jeden záběr, takže přechody nejsou potřeba. Klidně pokračuj dál. 👍</p>';
      const types = video().slice(1).map((c) => c.transition?.type || 'none');
      const current = types.every((t) => t === types[0]) ? types[0] : null;
      return `
        <div class="tr-grid g-grid">
          ${TRANSITIONS.map(([k, l]) => `
            <button class="tr-card ${k === current ? 'active' : ''}" data-transition="${k}">
              ${transitionDemo(k)}<b>${l}</b><small>${TRANSITION_HINTS[k]}</small>
            </button>`).join('')}
        </div>
        <p class="g-hint">💡 Po kliknutí ti přechod hned přehraju v náhledu.</p>`;
    },
    ready: () => true,
  },
  {
    emoji: '💬', title: 'Přidej titulky', short: 'Titulky', tracks: [],
    lead: 'Hodně lidí si video pouští bez zvuku. Klipko si ho poslechne a titulky napíše samo.',
    render() {
      const auto = S.project.tracks.text.filter((c) => c.auto).length;
      const title = S.project.tracks.text.find((c) => c.guideTitle);
      const talking = video().some((c) => clipVoice(c)?.length);
      return `
        <div class="g-block">
          <div class="label">Jak mají vypadat</div>
          <div class="chips" data-textstyle>
            ${TEXT_STYLES.map(([k, l]) => `<button data-val="${k}" class="${S.project.textStyle === k ? 'active' : ''}">${l}</button>`).join('')}
          </div>
        </div>
        <div class="g-block">
          ${!S.features.whisper ? '<p class="g-note">🎙️ Přepis řeči zatím není nainstalovaný (návod je v README). Nadpis ale přidat můžeš.</p>'
            : !talking ? '<p class="g-note">Ve videích jsem nenašel žádnou řeč, titulky z ní tedy nebudou. Nadpis ale přidat můžeš.</p>'
            : `
              <button class="btn primary block" data-act="subs" ${subs.busy ? 'disabled' : ''}>
                ${icon('sparkles')}${subs.busy ? 'Poslouchám…' : auto ? 'Napsat titulky znovu' : 'Napsat titulky z řeči'}
              </button>
              <p class="g-status">${esc(subs.msg || (auto ? `Ve videu je ${auto} ${plural(auto, 'titulek', 'titulky', 'titulků')} ✓` : 'Trvá to chvilku, záleží na délce videa.'))}</p>
              ${auto && !subs.busy ? '<button class="mini-link" data-act="subs-clear">Smazat titulky</button>' : ''}`}
        </div>
        <div class="g-block">
          <div class="label">Nadpis na začátek videa <small>(nepovinné)</small></div>
          <input class="input" data-title placeholder="Třeba: Můj výlet do Prahy" value="${esc(title?.text ?? '')}">
        </div>`;
    },
    ready: () => !subs.busy || 'Počkej, ještě píšu titulky',
  },
  {
    emoji: '🔍', title: 'Rozpohybuj obraz', short: 'Efekty', tracks: ['video', 'effect'],
    lead: 'Přiblížení, rychlý zoom nebo otřes udělají video živější. Můžu je přidat za tebe, nebo si vyber sám.',
    render() {
      const { plan, n } = effectPlan(video());
      const count = S.project.tracks.effect.length;
      return `
        <div class="g-block">
          <button class="btn primary block" data-act="fx-auto" ${plan.length ? '' : 'disabled'}>
            ${icon('sparkles')}${plan.length ? 'Přidej zoomy za mě' : 'Zoomy už jsou všude, kde se hodí'}
          </button>
          ${plan.length ? `<p class="g-status">${esc(motionNote(n))}</p>` : ''}
        </div>
        <div class="g-block">
          <div class="label">Nebo si vyber sám</div>
          <p class="g-hint">Přetáhni efekt dolů na stopu <b>Efekty</b>, nebo na něj klikni a přidá se tam, kde je přehrávací hlava. Jak dlouho bude trvat, změníš tažením za jeho kraj.</p>
          <div class="tr-grid g-grid">
            ${EFFECTS.map((fx) => `
              <button class="tr-card" data-effect="${fx.id}" draggable="true">${effectDemo(fx.id)}<b>${fx.emoji} ${fx.name}</b><small>${fx.hint}</small></button>`).join('')}
          </div>
          ${count ? `<p class="g-status">Ve videu ${plural(count, 'je', 'jsou', 'je')} ${count} ${plural(count, 'efekt', 'efekty', 'efektů')}
            · <button class="mini-link" data-act="fx-clear">smazat všechny</button></p>` : ''}
        </div>`;
    },
    ready: () => true,
  },
  {
    emoji: '🎵', title: 'Hudba, nálepky a zvuky', short: 'Hudba', tracks: ['video', 'sticker', 'audio'],
    lead: 'Hudba se sama ztiší, když se ve videu mluví. Nálepky a zvuky se přidají tam, kde je přehrávací hlava na časové ose – pak je tam můžeš posunout.',
    render() {
      const current = S.project.tracks.audio.find(isMusic);
      const curMedia = current && S.media.get(current.mediaId);
      const own = [...S.media.values()].filter((m) => m.kind === 'audio' && !m.builtin && m.status === 'ready');
      const opts = [
        { key: 'none', label: '🔇 Bez hudby', on: !current },
        ...S.music.map((m) => ({ key: `b:${m.file}`, label: `🎵 ${m.name}`, on: curMedia?.name === `🎵 ${m.name}` })),
        ...own.map((m) => ({ key: `o:${m.id}`, label: `🎧 ${m.name}`, on: curMedia?.id === m.id })),
      ];
      return `
        <div class="g-block">
          <div class="label">Hudba do pozadí</div>
          <div class="chips g-wrap" data-music>
            ${opts.map((o) => `<button data-val="${esc(o.key)}" class="${o.on ? 'active' : ''}">${esc(o.label)}</button>`).join('')}
            <button data-act="pick">${icon('plus')}Vlastní hudba</button>
          </div>
        </div>
        <div class="g-block">
          <div class="label">Nálepky</div>
          <div class="g-emoji">${STICKERS.map((e) => `<button data-sticker="${e}">${e}</button>`).join('')}</div>
        </div>
        ${S.sfx.length ? `
          <div class="g-block">
            <div class="label">Zvukové efekty</div>
            <div class="chips g-wrap">${S.sfx.map((s) => `<button data-sfx="${esc(s.file)}">${s.emoji} ${esc(s.name)}</button>`).join('')}</div>
          </div>` : ''}`;
    },
    ready: () => true,
  },
  {
    emoji: '🎉', title: 'Hotovo!', short: 'Hotovo', tracks: [],
    lead: 'Pusť si video celé. Když se ti líbí, ulož ho. Kdo chce víc, může pokračovat v plném editoru.',
    render() {
      const t = S.project.tracks;
      const music = t.audio.find(isMusic);
      const line = (ok, text) => `<li class="${ok ? 'ok' : ''}">${ok ? '✓' : '–'} ${text}</li>`;
      return `
        <ul class="g-summary">
          ${line(true, `${video().length} ${plural(video().length, 'záběr', 'záběry', 'záběrů')}, celkem ${fmtDur(videoEnd())}`)}
          ${line(t.text.length, t.text.length ? `${t.text.length} ${plural(t.text.length, 'text', 'texty', 'textů')} a titulků` : 'bez titulků')}
          ${line(t.effect.length, t.effect.length ? `${t.effect.length} ${plural(t.effect.length, 'efekt', 'efekty', 'efektů')}` : 'bez efektů')}
          ${line(t.sticker.length, t.sticker.length ? `${t.sticker.length} ${plural(t.sticker.length, 'nálepka', 'nálepky', 'nálepek')}` : 'bez nálepek')}
          ${line(music, music ? `hudba ${esc(S.media.get(music.mediaId)?.name ?? '')}` : 'bez hudby')}
        </ul>
        <div class="g-final">
          <button class="btn big block" data-act="play-all">${icon('play')}Pustit celé video</button>
          <button class="btn primary big block shine" data-act="export">${icon('download')}Uložit video</button>
          <button class="btn block" data-act="editor">🎛️ Pokračovat v plném editoru</button>
        </div>`;
    },
    ready: () => true,
  },
];

// ------------------------------------------------------------ stříhání

function autoCut() {
  if (cutDone) return `<p class="g-note ok">${esc(cutDone)}</p>`;
  if (video().some((c) => stillAnalyzing(S.media.get(c.mediaId)))) return '<p class="g-note">Ještě hledám ve videích řeč… ⏳</p>';
  if (!video().some((c) => clipVoice(c)?.length)) return '<p class="g-note">Ve videích nikdo nemluví, takže není co vystřihnout. Zkus to raději sám. ✋</p>';
  const plan = planSilenceRemoval();
  if (!plan) return '<p class="g-note ok">Žádné dlouhé pauzy jsem nenašel, video je pěkně svižné 👌</p>';
  return `
    <button class="btn primary block" data-act="silence">✂️ Vystřihnout ${plan.cuts} ${plural(plan.cuts, 'pauzu', 'pauzy', 'pauz')}</button>
    <p class="g-status">Video bude o ${num(plan.removed)} s kratší.</p>`;
}

function manualCut() {
  const list = video();
  if (!list.some((c) => c.id === trimId)) trimId = list[0]?.id;
  const c = list.find((x) => x.id === trimId);
  if (!c) return '';
  const m = S.media.get(c.mediaId);
  const image = m?.kind === 'image';
  return `
    <div class="g-strip">
      ${list.map((x, i) => `
        <button class="g-strip-item ${x.id === trimId ? 'active' : ''}" data-trim="${x.id}"
          style="${thumbOf(x) ? `background-image:url('${thumbOf(x)}')` : ''}"><span>${i + 1}</span></button>`).join('')}
    </div>
    ${image ? `
      <div class="field">
        <label>Jak dlouho se fotka ukáže <span class="val" data-v="len">${num(dur(c))} s</span></label>
        <input type="range" min="1" max="15" step="0.5" value="${dur(c)}" data-range="len">
      </div>` : `
      <div class="field">
        <label>Začátek záběru <span class="val" data-v="in">${fmtTime(c.in)}</span></label>
        <input type="range" min="0" max="${m.duration}" step="0.1" value="${c.in}" data-range="in">
      </div>
      <div class="field">
        <label>Konec záběru <span class="val" data-v="out">${fmtTime(c.out)}</span></label>
        <input type="range" min="0" max="${m.duration}" step="0.1" value="${c.out}" data-range="out">
      </div>
      <p class="g-status" data-v="len">Záběr bude mít ${fmtDur(dur(c))} z ${fmtDur(m.duration)}.</p>`}
    <p class="g-hint">💡 Zkrátit jde záběr i dole na časové ose – chyť jeho kraj a táhni. Kus uprostřed vystřihneš tak,
      že ho na obou koncích rozdělíš (tlačítko Rozdělit nebo klávesa S) a smažeš (Delete).</p>`;
}

function onTrim(input) {
  const c = findClip(trimId)?.clip;
  if (!c) return;
  const kind = input.dataset.range;
  let v = +input.value;
  paintRange(input);
  if (kind === 'len') {
    updateClip(c.id, { out: c.in + v }, `g-len-${c.id}`);
    $('[data-v="len"]', root).textContent = `${num(v)} s`;
    return;
  }
  // Mezi začátkem a koncem musí zůstat aspoň půl sekundy.
  if (kind === 'in') v = Math.min(v, c.out - 0.5);
  else v = Math.max(v, c.in + 0.5);
  input.value = v;
  updateClip(c.id, { [kind]: v }, `g-${kind}-${c.id}`);
  const after = findClip(c.id).clip;
  $(`[data-v="${kind}"]`, root).textContent = fmtTime(v);
  $('p[data-v="len"]', root).textContent = `Záběr bude mít ${fmtDur(dur(after))} z ${fmtDur(S.media.get(after.mediaId).duration)}.`;
  // v náhledu ukázat právě to místo, kde se stříhá
  setTime(kind === 'in' ? after.start : Math.max(after.start, end(after) - 0.05));
}

// ------------------------------------------------------------ vykreslení

export function initGuide() {
  root = $('#guide');
  root.addEventListener('click', onClick);
  root.addEventListener('input', (e) => { if (e.target.matches('[data-range]')) onTrim(e.target); });
  root.addEventListener('change', (e) => { if (e.target.matches('[data-title]')) setTitle(e.target.value); });
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-title]')) e.target.blur(); });
  setupOrderDrag();

  on('project', () => S.guided && refresh());
  on('media', () => S.guided && refresh());
  on('imported', addImported);
  $('#full-editor-btn').addEventListener('click', () => leaveGuide());
}

/** Zapne průvodce na daném kroku. */
export function startGuide(i = 0) {
  S.guided = true;
  $('#app').classList.add('guided');
  $('#full-editor-btn').hidden = false;
  cutMode = null;
  cutDone = '';
  subs = { busy: false, msg: '' };
  show(i);
}

/** Vypne průvodce – zůstane plný editor. */
export function leaveGuide(announce = true) {
  const was = S.guided;
  S.guided = false;
  remember(null);
  $('#app').classList.remove('guided');
  $('#full-editor-btn').hidden = true;
  if (was && announce) toast('Jsi v plném editoru. Všechno, co jsi udělal, tu zůstalo. 🎛️', { type: 'success', timeout: 4000 });
}

function show(i) {
  step = Math.max(0, Math.min(i, STEPS.length - 1));
  remember(step);
  pause();
  const s = STEPS[step];
  $('#app').dataset.gtracks = s.tracks.join(' '); // které stopy časové osy ukázat (style.css)
  root.innerHTML = `
    <ol class="g-steps">
      ${STEPS.map((x, k) => `
        <li class="${k < step ? 'done' : k === step ? 'now' : ''}" ${k < step ? `data-goto="${k}"` : ''}>
          <span class="g-dot">${k < step ? '✓' : x.emoji}</span><span class="g-step-name">${x.short}</span>
        </li>`).join('')}
    </ol>
    <div class="g-body">
      <div class="g-count">Krok ${step + 1} z ${STEPS.length}</div>
      <h2>${s.emoji} ${s.title}</h2>
      <p class="lead">${s.lead}</p>
      <div class="g-content"></div>
    </div>
    <div class="g-foot">
      <button class="btn" data-act="back" ${step === 0 ? 'hidden' : ''}>← Zpět</button>
      <span class="g-why"></span>
      <button class="btn primary" data-act="next" ${step === STEPS.length - 1 ? 'hidden' : ''}>Další krok →</button>
    </div>`;
  root.classList.remove('swap');
  void root.offsetWidth; // restart animace
  root.classList.add('swap');
  refresh(true);
}

/** Překreslí obsah kroku. Když uživatel zrovna píše nebo táhne posuvníkem, nesahá na něj. */
function refresh(force = false) {
  if (!root || !S.guided) return;
  const content = $('.g-content', root);
  const busy = root.contains(document.activeElement) && document.activeElement.matches('input, textarea');
  if (force || !busy) {
    content.innerHTML = STEPS[step].render();
    for (const r of $$('input[type=range]', content)) paintRange(r);
  }
  const ok = STEPS[step].ready();
  const next = $('[data-act="next"]', root);
  next.disabled = ok !== true;
  $('.g-why', root).textContent = ok === true ? '' : ok;
}

// ------------------------------------------------------------ kliknutí

async function onClick(e) {
  const el = e.target.closest('button, [data-goto]');
  if (!el || el.disabled) return;
  const act = el.dataset.act;
  if (act === 'next' && STEPS[step].ready() === true) return show(step + 1);
  if (act === 'back') return show(step - 1);
  if (el.dataset.goto) return show(+el.dataset.goto);
  if (act === 'pick') return pickFiles();

  // 1) materiál
  if (el.dataset.media) return toggleMedia(el.dataset.media);

  // 2) pořadí
  const row = el.closest('.g-row');
  if (row) {
    const i = +row.dataset.index;
    if (el.matches('[data-up]')) return moveClip(i, i - 1);
    if (el.matches('[data-down]')) return moveClip(i, i + 1);
    if (el.matches('[data-remove]')) return commit((p) => p.tracks.video.splice(i, 1));
    return;
  }

  // 3) stříhání
  if (el.dataset.cut) {
    cutMode = el.dataset.cut;
    return refresh(true);
  }
  if (act === 'silence') {
    const plan = planSilenceRemoval();
    if (!plan) return refresh(true);
    applySilenceRemoval(plan);
    cutDone = `Hotovo! Vystřihl jsem ${plan.cuts} ${plural(plan.cuts, 'pauzu', 'pauzy', 'pauz')}, video je o ${num(plan.removed)} s kratší. ✨`;
    setTime(0);
    play();
    return refresh(true);
  }
  if (el.dataset.trim) {
    trimId = el.dataset.trim;
    const c = findClip(trimId)?.clip;
    if (c) setTime(c.start);
    return refresh(true);
  }

  // 4) přechody
  if (el.dataset.transition) return setTransitions(el.dataset.transition);

  // 5) titulky
  if (el.closest('[data-textstyle]')) return setTextStyle(el.dataset.val);
  if (act === 'subs') return makeSubtitles();
  if (act === 'subs-clear') return commit((p) => { p.tracks.text = p.tracks.text.filter((c) => !c.auto); });

  // 6) efekty
  if (act === 'fx-auto') {
    const { plan, n } = effectPlan(video());
    applyEffectPlan(plan);
    toast(`Hotovo: ${motionNote(n)} ✨`, { type: 'success' });
    setTime(0);
    return play();
  }
  if (act === 'fx-clear') return commit((p) => { p.tracks.effect = []; });
  if (el.dataset.effect) {
    addEffect(el.dataset.effect);
    return play();
  }

  // 7) hudba, nálepky, zvuky
  if (el.closest('[data-music]') && el.dataset.val) return chooseMusic(el.dataset.val);
  if (el.dataset.sticker) return addSticker(el.dataset.sticker);
  if (el.dataset.sfx) return addSfx(el.dataset.sfx);

  // 8) hotovo
  if (act === 'play-all') { setTime(0); return play(); }
  if (act === 'export') return openExport();
  if (act === 'editor') return leaveGuide();
}

function toggleMedia(id) {
  const m = S.media.get(id);
  if (!m) return;
  if (video().some((c) => c.mediaId === id)) {
    commit((p) => { p.tracks.video = p.tracks.video.filter((c) => c.mediaId !== id); });
    return;
  }
  appendClips([m]);
}

/** Nově nahraná videa a fotky rovnou zařadí na konec videa. */
function addImported(items) {
  const visual = items.filter((m) => m.kind !== 'audio' && !video().some((c) => c.mediaId === m.id));
  appendClips(visual);
  const audio = items.length - visual.length;
  toast(visual.length ? `Přidáno: ${visual.length} ${plural(visual.length, 'soubor', 'soubory', 'souborů')} ✨`
    : audio ? 'Hudba je připravená, vybereš ji v kroku Hudba 🎵' : 'Tyhle soubory už ve videu jsou 👍', { type: 'success' });
}

function moveClip(from, to) {
  if (to < 0 || to >= video().length || from === to) return;
  commit((p) => {
    const [c] = p.tracks.video.splice(from, 1);
    p.tracks.video.splice(to, 0, c);
  });
}

/** Přetahování řádků v kroku Pořadí. */
function setupOrderDrag() {
  let from = null;
  root.addEventListener('dragstart', (e) => {
    // efekt jde přetáhnout dolů na stopu Efekty (stejně jako v plném editoru)
    const card = e.target.closest('[data-effect]');
    if (card) {
      e.dataTransfer.setData(EFFECT_DRAG_TYPE, card.dataset.effect);
      e.dataTransfer.effectAllowed = 'copy';
      return;
    }
    const row = e.target.closest('.g-row');
    if (!row) return;
    from = +row.dataset.index;
    row.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', row.dataset.id);
  });
  root.addEventListener('dragover', (e) => {
    const row = e.target.closest('.g-row');
    if (from === null || !row) return;
    e.preventDefault();
    const r = row.getBoundingClientRect();
    $$('.g-row', root).forEach((x) => x.classList.remove('drop-before', 'drop-after'));
    row.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
  });
  root.addEventListener('drop', (e) => {
    const row = e.target.closest('.g-row');
    if (from === null || !row) return;
    e.preventDefault();
    let to = +row.dataset.index + (row.classList.contains('drop-after') ? 1 : 0);
    if (to > from) to--;
    const f = from;
    from = null;
    moveClip(f, to);
  });
  root.addEventListener('dragend', () => {
    from = null;
    $$('.g-row', root).forEach((x) => x.classList.remove('dragging', 'drop-before', 'drop-after'));
  });
  root.addEventListener('click', (e) => {
    const row = e.target.closest('.g-row');
    if (row && !e.target.closest('button')) {
      const c = findClip(row.dataset.id)?.clip;
      if (c) setTime(c.start);
    }
  });
}

function setTransitions(type) {
  commit((p) => p.tracks.video.forEach((c, i) => {
    if (i === 0) return;
    if (type === 'none') delete c.transition;
    else c.transition = { type, duration: DEFAULT_TRANSITION_DUR };
  }));
  // ukázat první přechod
  const second = video()[1];
  setTime(Math.max(0, second.start - 1));
  play();
}

/** Styl titulků: platí pro příští i pro už napsané automatické titulky. */
function setTextStyle(style) {
  commit((p) => {
    p.textStyle = style;
    for (const c of p.tracks.text) if (c.auto) Object.assign(c, { style, anim: style === 'tiktok' ? 'pop' : 'fade' });
  });
}

async function makeSubtitles() {
  subs = { busy: true, msg: 'Poslouchám video… 🎧' };
  refresh(true);
  try {
    const n = await generateSubtitles((msg) => {
      subs.msg = msg;
      const status = $('.g-status', root);
      if (status) status.textContent = msg;
    });
    subs = { busy: false, msg: n ? `Hotovo! Napsal jsem ${n} ${plural(n, 'titulek', 'titulky', 'titulků')} ✨` : 'V záznamu jsem nenašel žádnou řeč 🤷' };
    if (n) { setTime(0); play(); }
  } catch (e) {
    subs = { busy: false, msg: e.message };
  }
  refresh(true);
}

function setTitle(text) {
  text = text.trim();
  commit((p) => {
    const old = p.tracks.text.find((c) => c.guideTitle);
    if (!text) { p.tracks.text = p.tracks.text.filter((c) => !c.guideTitle); return; }
    if (old) { old.text = text; return; }
    p.tracks.text.push({
      id: uid(), start: 0, in: 0, out: Math.min(2.5, videoEnd() || 2.5), text, style: 'title', anim: 'pop', guideTitle: true,
    });
  });
  if (text) { setTime(0); play(); }
}

async function chooseMusic(key) {
  let pick = null;
  if (key.startsWith('b:')) pick = { builtin: S.music.find((m) => m.file === key.slice(2)) };
  if (key.startsWith('o:')) pick = { own: S.media.get(key.slice(2)) };
  try {
    await setBackgroundMusic(pick?.builtin || pick?.own ? pick : null);
    if (pick) { setTime(0); play(); }
  } catch (e) {
    toast(e.message, { type: 'error' });
  }
}
