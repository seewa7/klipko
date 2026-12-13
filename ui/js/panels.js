// Levý panel: Média, Text, Zvuky, Přechody, Efekty a Nálepky.

import {
  TRANSITION_NAMES, addEffect, addMediaClip, addSfx, addSticker, addText, applyTransition, applyTransitionEverywhere,
  autoSubtitles, pickFiles,
} from './actions.js';
import { EFFECTS } from './effects.js';
import { ducking, stillAnalyzing, voiceRegions } from './ducking.js';
import { DEFAULT_STICKER, STICKER_ANIMS, STICKER_HINTS } from './stickers.js';
import { S, commit, on } from './store.js';
import { DRAG_TYPE, EFFECT_DRAG_TYPE, TRANSITION_DRAG_TYPE } from './timeline.js';
import { $, $$, esc, fmtDur, icon } from './util.js';

let current = 'media';
let panel;

const PANELS = {
  media: renderMedia, text: renderText, sounds: renderSounds, transitions: renderTransitions, effects: renderEffects, stickers: renderStickers,
};

export function initPanels() {
  panel = $('#panel');
  const rail = $('#rail');
  rail.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-panel]');
    if (btn) show(btn.dataset.panel);
  });
  panel.addEventListener('click', (e) => {
    if (current === 'text') {
      const preset = e.target.closest('.preset');
      if (preset) addText(preset.dataset.style);
      if (e.target.closest('#auto-sub')) autoSubtitles();
    }
    if (current === 'stickers') {
      const anim = e.target.closest('[data-anim]');
      if (anim) {
        nextAnim = anim.dataset.anim;
        $$('[data-anim]', panel).forEach((b) => b.classList.toggle('active', b === anim));
      }
      const emo = e.target.closest('[data-emoji]');
      if (emo) addSticker(emo.dataset.emoji, nextAnim);
    }
    if (current === 'transitions') {
      const card = e.target.closest('.tr-card');
      if (card) applyTransition(card.dataset.type);
      if (e.target.closest('#tr-all')) applyTransitionEverywhere('fade');
    }
    if (current === 'effects') {
      const card = e.target.closest('[data-effect]');
      if (card) addEffect(card.dataset.effect);
    }
  });
  panel.addEventListener('dragstart', (e) => {
    const card = e.target.closest('.tr-card');
    if (!card) return;
    if (card.dataset.effect) e.dataTransfer.setData(EFFECT_DRAG_TYPE, card.dataset.effect);
    else e.dataTransfer.setData(TRANSITION_DRAG_TYPE, card.dataset.type);
    e.dataTransfer.effectAllowed = 'copy';
  });
  on('media', () => current === 'media' && updateMediaGrid());
  on('project', () => current === 'sounds' && updateDuckCard());
  on('media', () => current === 'sounds' && updateDuckCard());
  show('media');
}

export function show(name) {
  current = name;
  const buttons = $$('#rail button');
  buttons.forEach((b) => b.classList.toggle('active', b.dataset.panel === name));
  const active = buttons.find((b) => b.dataset.panel === name);
  $('.rail-indicator').style.transform = `translateY(${active.offsetTop - 6}px)`;
  $('.rail-indicator').style.height = `${active.offsetHeight}px`;
  panel.classList.remove('swap');
  void panel.offsetWidth; // restart animace
  panel.classList.add('swap');
  PANELS[name]();
}

// ------------------------------------------------------------ Média

function renderMedia() {
  panel.innerHTML = `
    <h2>Tvoje média</h2>
    <p class="hint">Videa, fotky a hudba. Přetáhni je dolů na časovou osu nebo klikni na <b>+</b>.</p>
    <button class="dropzone" id="dz">
      <span class="dz-icon">${icon('upload')}</span>
      <span><b>Přidat soubory</b><br>nebo je sem prostě přetáhni</span>
    </button>
    <div class="media-grid" id="media-grid"></div>`;
  $('#dz').addEventListener('click', pickFiles);
  updateMediaGrid();
}

function updateMediaGrid() {
  const grid = $('#media-grid');
  if (!grid) return;
  const items = [...S.media.values()].filter((m) => !m.builtin && m.status !== 'missing');
  if (!items.length) {
    grid.innerHTML = '<div class="empty-note" style="grid-column:1/-1">Zatím tu nic není.<br>Začni přidáním videa 🎬</div>';
    return;
  }
  grid.querySelector('.empty-note')?.remove();
  const existing = new Map($$('.media-card', grid).map((n) => [n.dataset.id, n]));
  items.forEach((m, i) => {
    let card = existing.get(m.id);
    existing.delete(m.id);
    if (!card) {
      card = document.createElement('div');
      card.className = 'media-card';
      card.dataset.id = m.id;
      card.draggable = true;
      card.style.setProperty('--i', i);
      card.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData(DRAG_TYPE, m.id);
        e.dataTransfer.effectAllowed = 'copy';
      });
      card.addEventListener('click', (e) => { if (e.target.closest('.add')) addMediaClip(m.id); });
      card.addEventListener('dblclick', () => addMediaClip(m.id));
      grid.append(card);
    }
    fillCard(card, m);
  });
  existing.forEach((n) => n.remove());
}

function fillCard(card, m) {
  const sig = `${m.status}|${m.urls.thumb}|${m.urls.wave}|${Math.round(m.progress * 20)}`;
  if (card.dataset.sig === sig) return;
  card.dataset.sig = sig;
  const kind = { video: 'VIDEO', image: 'FOTKA', audio: 'ZVUK' }[m.kind];
  const art = m.kind === 'audio'
    ? `<div class="audio-art">${m.urls.wave ? `<img src="${m.urls.wave}" alt="">` : ''}${icon('music')}</div>`
    : (m.urls.thumb ? `<img class="thumb" src="${m.urls.thumb}" alt="" draggable="false">` : '<div class="audio-art"></div>');
  const busy = m.status === 'queued' || m.status === 'processing';
  const pct = Math.round((m.progress || 0) * 100);
  card.innerHTML = `
    ${art}
    <span class="kind">${kind}</span>
    <button class="add" data-tip="Přidat na časovou osu">${icon('plus')}</button>
    <div class="meta"><span class="name">${esc(m.name)}</span><span class="dur">${m.kind === 'image' ? '' : fmtDur(m.duration)}</span></div>
    ${busy ? `<div class="busy ${pct ? '' : 'indet'}">Připravuji${pct ? ` ${pct} %` : '…'}<div class="bar"><i style="width:${pct}%"></i></div></div>` : ''}
    ${m.status === 'error' ? `<div class="busy">😬 ${esc(m.error || 'Chyba')}</div>` : ''}`;
}

// ------------------------------------------------------------ Text

const TEXT_PRESETS = [
  { style: 'classic', label: 'Titulek dole', sample: 'Ahoj, vítejte!', css: 'font-size:17px;color:#fff;text-shadow:0 0 4px #000,0 0 4px #000;align-self:end;margin-bottom:12px' },
  { style: 'tiktok', label: 'TikTok styl', sample: 'TOHLE MUSÍŠ VIDĚT', css: 'font-size:19px;color:#FFE14D;-webkit-text-stroke:4px #000;paint-order:stroke fill' },
  { style: 'title', label: 'Velký nadpis', sample: 'Můj výlet', css: 'font-size:30px;color:#fff;letter-spacing:-.03em;text-shadow:0 4px 18px rgba(0,0,0,.7)' },
];

function renderText() {
  panel.innerHTML = `
    <h2>Text a titulky</h2>
    <p class="hint">Klikni na styl a text se objeví na místě přehrávací hlavy.</p>
    <div class="preset-list">
      ${TEXT_PRESETS.map((p) => `
        <button class="preset" data-style="${p.style}">
          <span class="preset-label">${p.label}</span>
          <span class="sample" style="${p.css}">${p.sample}</span>
        </button>`).join('')}
    </div>
    <div class="magic-card">
      <b>✨ Automatické titulky</b>
      <p>Program si video poslechne a sám napíše titulky. Funguje i bez internetu.</p>
      <button class="btn primary block" id="auto-sub">${icon('sparkles')}Vytvořit titulky</button>
    </div>`;
}

// ------------------------------------------------------------ Zvuky

let previewAudio = null;

export const DUCK_LEVELS = [[0.5, 'Trochu'], [0.25, 'Hodně'], [0.08, 'Skoro úplně']];

function renderSounds() {
  panel.innerHTML = `
    <div class="duck-card" id="duck-card">
      <label class="switch-row">
        <span><b>🎚️ Ztišit hudbu, když se mluví</b><small id="duck-info"></small></span>
        <input type="checkbox" class="switch" id="duck-on">
      </label>
      <div class="chips" id="duck-levels">
        ${DUCK_LEVELS.map(([v, l]) => `<button data-amount="${v}">${l}</button>`).join('')}
      </div>
    </div>
    <h2>Zvukové efekty</h2>
    <p class="hint">Klikni a efekt se přidá tam, kde je přehrávací hlava. Vlastní hudbu přidáš v Médiích.</p>
    <div class="sfx-list">
      ${S.sfx.map((s) => `
        <button class="sfx" data-file="${esc(s.file)}">
          <span class="emo">${s.emoji}</span>
          <span><div class="nm">${esc(s.name)}</div><div class="sub">přidat</div></span>
        </button>`).join('') || '<div class="empty-note">Žádné efekty nenalezeny.</div>'}
    </div>`;
  for (const btn of $$('.sfx', panel)) {
    btn.addEventListener('click', () => { preview(btn); addSfx(btn.dataset.file); });
  }
  $('#duck-on').addEventListener('change', (e) => commit((p) => { p.ducking.enabled = e.target.checked; }));
  $('#duck-levels').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-amount]');
    if (btn) commit((p) => { p.ducking.amount = +btn.dataset.amount; p.ducking.enabled = true; });
  });
  updateDuckCard();
}

function updateDuckCard() {
  const card = $('#duck-card');
  if (!card) return;
  const { enabled, amount } = ducking();
  $('#duck-on').checked = enabled;
  card.classList.toggle('off', !enabled);
  $$('#duck-levels button').forEach((b) => b.classList.toggle('active', +b.dataset.amount === amount));
  const n = voiceRegions().length;
  const analyzing = [...S.media.values()].some(stillAnalyzing);
  $('#duck-info').textContent = analyzing ? 'Hledám ve videích řeč…'
    : n ? `Našel jsem ${n}× řeč na časové ose. Zvukové efekty se neztišují.`
      : 'Na časové ose zatím nikdo nemluví.';
}

function preview(btn) {
  previewAudio?.pause();
  $$('.sfx.playing').forEach((b) => b.classList.remove('playing'));
  previewAudio = new Audio(`/sfx/${btn.dataset.file}`);
  previewAudio.volume = 0.6;
  btn.classList.add('playing');
  previewAudio.addEventListener('ended', () => btn.classList.remove('playing'));
  previewAudio.play().catch(() => btn.classList.remove('playing'));
}

// ------------------------------------------------------------ přechody a nálepky

export const TRANSITION_HINTS = {
  none: 'ostrý střih',
  fade: 'jemně do sebe',
  black: 'přes černou',
  slide: 'odjede doleva',
};

/** Malá animovaná ukázka přechodu (modrý klip A → růžový klip B). */
export function transitionDemo(type) {
  return `<span class="tr-demo ${type}"><i class="a">A</i><i class="b">B</i></span>`;
}

function renderTransitions() {
  panel.innerHTML = `
    <h2>Přechody</h2>
    <p class="hint">Přetáhni přechod na kosočtvereček mezi dvěma klipy, nebo na něj prostě klikni.</p>
    <div class="tr-grid">
      ${Object.entries(TRANSITION_NAMES).map(([type, name]) => `
        <button class="tr-card" data-type="${type}" draggable="true">
          ${transitionDemo(type)}
          <b>${name}</b><small>${TRANSITION_HINTS[type]}</small>
        </button>`).join('')}
    </div>
    <button class="btn block" id="tr-all" style="margin-top:14px">${icon('sparkles')}Prolnutí mezi všechny klipy</button>
    <div class="tr-tip"><span class="jd"></span>
      <span>Kliknutím na přechod přidáš ho ke spoji, který je nejblíž přehrávací hlavě. Délku a druh změníš vpravo ve Vlastnostech.</span>
    </div>`;
}

/** Malá animovaná ukázka efektu – na obrázku z projektu, jinak na barevném pozadí. */
export function effectDemo(id, thumb = sampleThumb()) {
  return `<span class="fx-demo fx-${id}"><i${thumb ? ` style="background-image:url('${thumb}')"` : ''}>${thumb ? '' : '🙂'}</i></span>`;
}

function sampleThumb() {
  const c = S.project?.tracks.video.find((v) => S.media.get(v.mediaId)?.urls.thumb);
  return c ? S.media.get(c.mediaId).urls.thumb : null;
}

function renderEffects() {
  panel.innerHTML = `
    <h2>Efekty kamery</h2>
    <p class="hint">Přetáhni efekt dolů na stopu <b>Efekty</b>, nebo na něj klikni a přidá se na místo přehrávací hlavy. Jak dlouho bude trvat, změníš tažením za jeho kraj.</p>
    <div class="tr-grid">
      ${EFFECTS.map((fx) => `
        <button class="tr-card" data-effect="${fx.id}" draggable="true">
          ${effectDemo(fx.id)}
          <b>${fx.emoji} ${fx.name}</b><small>${fx.hint}</small>
        </button>`).join('')}
    </div>`;
}

const STICKER_SETS = [
  ['Reakce', ['😂', '😍', '😮', '😎', '🤯', '😭', '🥳', '🤔', '😡', '🙈', '💀', '🫡']],
  ['Ruce', ['👍', '👎', '👏', '🙌', '👋', '✌️', '🤞', '💪', '👉', '👈', '👆', '👇']],
  ['Efekty', ['🔥', '💥', '✨', '⭐', '💯', '❤️', '🎉', '⚡', '💨', '💫', '❗', '❓']],
  ['Věci', ['🎬', '📸', '🎵', '🏆', '🎁', '⏰', '📍', '✅', '❌', '🚀', '🍕', '⚽']],
];
let nextAnim = DEFAULT_STICKER.anim;

function renderStickers() {
  panel.innerHTML = `
    <h2>Nálepky a emoji</h2>
    <p class="hint">Vyber animaci a klikni na nálepku. Objeví se na místě přehrávací hlavy.</p>
    <div class="chips anim-pick">
      ${Object.entries(STICKER_ANIMS).map(([k, l]) => `
        <button data-anim="${k}" class="${k === nextAnim ? 'active' : ''}" data-tip="${STICKER_HINTS[k]}">${l}</button>`).join('')}
    </div>
    ${STICKER_SETS.map(([title, list]) => `
      <div class="stk-set">
        <div class="stk-title">${title}</div>
        <div class="stk-grid">${list.map((e) => `<button data-emoji="${e}">${e}</button>`).join('')}</div>
      </div>`).join('')}`;
}
