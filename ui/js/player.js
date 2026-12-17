// Náhled: přehrává časovou osu pomocí dvou vrstev (každá má <video> a <img>)
// a několika <audio> (hudba, efekty). Řídí se hodinami prohlížeče a média
// jen dorovnává, když se rozjedou – to je spolehlivé i na slabém PC.
//
// Klipy se střídají ve vrstvách (sudé ve vrstvě 0, liché ve vrstvě 1). Díky tomu
// při přechodu hrají oba klipy zároveň a další klip se dopředu načte,
// takže i obyčejný střih je plynulejší.

import {
  S, commit, emit, end, findClip, on, projectDuration, select, setTime, speedOf, srcTime, transitionDur,
} from './store.js';
import { duckGain, isDucked } from './ducking.js';
import { lookFilter } from './looks.js';
import { effectAt } from './effects.js';
import { stickerImage, stickerState } from './stickers.js';
import { $, clamp, fmtTime, icon } from './util.js';

const ASPECT = { landscape: 16 / 9, portrait: 9 / 16, square: 1 };
const DRIFT = 0.25; // s (v čase osy) – větší odchylku opravíme skokem

let stage, layer, stickerLayer, vlayers;
let layers = [];
let raf = 0;
let lastTs = 0;
const audioPool = new Map(); // clipId → HTMLAudioElement

const mediaUrl = (m) => m.urls.proxy || m.urls.original;

// Hlasitost nad 100 % (zesílení tichého videa): <video>.volume umí jen 0–1, zbytek
// dorovná Web Audio. Zapne se, až když ho nějaký klip potřebuje – na slabém PC nic navíc.
let actx = null;
const boosts = new WeakMap(); // prvek → GainNode

function setVolume(el, v) {
  el.volume = clamp(v, 0, 1);
  let g = boosts.get(el);
  if (!g && (v <= 1 || !actx)) return;
  if (!g) {
    g = actx.createGain();
    actx.createMediaElementSource(el).connect(g).connect(actx.destination);
    boosts.set(el, g);
  }
  g.gain.value = Math.max(1, v);
}

const needsBoost = () => ['video', 'audio'].some((t) => S.project.tracks[t].some((c) => (c.volume ?? 1) > 1));

export function initPlayer() {
  stage = $('#stage');
  layer = $('#text-layer');
  stickerLayer = $('#sticker-layer');
  vlayers = $('#vlayers');
  stickerLayer.addEventListener('pointerdown', onStickerDown);
  layers = [0, 1].map((i) => {
    const el = $(`#layer${i}`);
    const video = el.querySelector('video');
    video.addEventListener('loadedmetadata', () => sync());
    return { el, video, img: el.querySelector('img') };
  });
  new ResizeObserver(fitStage).observe($('#stage-wrap'));

  $('#play-btn').addEventListener('click', toggle);
  $('#to-start').addEventListener('click', () => { pause(); setTime(0); });
  $('#to-end').addEventListener('click', () => { pause(); setTime(projectDuration()); });

  on('time', () => { if (!S.playing) sync(); updateClock(); });
  on('project', () => { fitStage(); sync(); updateClock(); });
  on('media', () => sync());
  on('select', () => sync());
}

function fitStage() {
  if (!S.project) return;
  const wrap = $('#stage-wrap');
  const a = ASPECT[S.project.format] || ASPECT.landscape;
  const W = wrap.clientWidth - 36;
  const H = wrap.clientHeight - 36;
  const w = Math.max(50, Math.min(W, H * a));
  stage.style.width = `${w}px`;
  stage.style.height = `${w / a}px`;
  stage.dataset.format = S.project.format;
}

function updateClock() {
  $('#tc-now').textContent = fmtTime(S.time);
  $('#tc-total').textContent = fmtTime(projectDuration());
}

// ------------------------------------------------------------ ovládání

export function play() {
  const total = projectDuration();
  if (!total) return;
  if (S.time >= total - 0.05) setTime(0);
  // AudioContext jde spustit jen po kliknutí/klávese – play() se volá právě z nich
  if (!actx && needsBoost()) actx = new AudioContext();
  actx?.resume();
  S.playing = true;
  lastTs = performance.now();
  raf = requestAnimationFrame(loop);
  playUI();
}

export function pause() {
  if (!S.playing) return;
  S.playing = false;
  cancelAnimationFrame(raf);
  layers.forEach((L) => L.video.pause());
  audioPool.forEach((a) => a.pause());
  playUI();
  sync();
}

export const toggle = () => (S.playing ? pause() : play());

function playUI() {
  const btn = $('#play-btn');
  btn.innerHTML = icon(S.playing ? 'pause' : 'play');
  btn.classList.toggle('playing', S.playing);
  btn.setAttribute('aria-label', S.playing ? 'Pozastavit' : 'Přehrát');
  emit('play');
}

function loop(ts) {
  const dt = Math.min(0.1, (ts - lastTs) / 1000);
  lastTs = ts;
  const total = projectDuration();
  const t = S.time + dt;
  if (t >= total) {
    setTime(total);
    pause();
    return;
  }
  S.time = t;
  emit('time');
  sync();
  raf = requestAnimationFrame(loop);
}

// ------------------------------------------------------------ synchronizace

function sync() {
  if (!S.project) return;
  const t = S.time;
  $('#stage-empty').hidden = S.project.tracks.video.length > 0;
  syncVideo(t);
  syncEffect(t);
  syncAudio(t);
  syncStickers(t);
  syncText(t);
}

/** Jak vypadá odcházející (out) a přicházející (in) klip v průběhu přechodu p (0–1). */
function transitionLook(type, role, p) {
  if (type === 'black') return { opacity: role === 'out' ? Math.max(0, 1 - 2 * p) : Math.max(0, 2 * p - 1), x: 0 };
  if (type === 'slide') return { opacity: 1, x: role === 'out' ? -p : 1 - p };
  return { opacity: role === 'in' ? p : 1, x: 0 }; // prolnutí
}

function syncVideo(t) {
  const list = S.project.tracks.video;
  const plan = [null, null];
  let i = list.findLastIndex((c) => c.start <= t);
  if (i < 0 && list.length) {
    plan[0] = { clip: list[0], role: 'preload' }; // před prvním klipem (bez magnetu) je černo
  } else if (i >= 0 && t >= end(list[i]) && i < list.length - 1) {
    // mezera mezi klipy (magnet vypnutý): černo, další klip se zatím připraví
    plan[(i + 1) % 2] = { clip: list[i + 1], role: 'preload' };
  } else if (i >= 0) {
    const cur = list[i];
    const td = transitionDur(list[i - 1], cur);
    if (td > 0 && t < cur.start + td) {
      const p = (t - cur.start) / td;
      plan[i % 2] = { clip: cur, role: 'in', p, type: cur.transition.type };
      plan[(i - 1) % 2] = { clip: list[i - 1], role: 'out', p, type: cur.transition.type };
    } else {
      plan[i % 2] = { clip: cur, role: 'solo' };
      if (list[i + 1]) plan[(i + 1) % 2] = { clip: list[i + 1], role: 'preload' };
    }
  }
  layers.forEach((L, k) => renderLayer(L, plan[k], t));
}

/** Efekt kamery: zvětší obě vrstvy obrazu najednou (i během přechodu), stejně jako export. */
function syncEffect(t) {
  const st = effectAt(S.project, t);
  const tf = st ? `scale(${st.z.toFixed(4)})` : '';
  const origin = st ? `${(st.fx * 100).toFixed(2)}% ${(st.fy * 100).toFixed(2)}%` : '';
  if (vlayers.dataset.tf === tf + origin) return;
  vlayers.dataset.tf = tf + origin;
  Object.assign(vlayers.style, { transform: tf, transformOrigin: origin });
}

function renderLayer(L, entry, t) {
  const { el, video, img } = L;
  const media = entry && S.media.get(entry.clip.mediaId);
  if (!media) {
    video.pause();
    el.style.opacity = 0;
    return;
  }
  const { clip, role } = entry;
  const isImage = media.kind === 'image';
  el.classList.toggle('img', isImage);
  // filtr obrazu jen na video/fotku, ne na černé okraje vrstvy (stejně jako v exportu)
  const filter = lookFilter(clip.look);
  if (el.dataset.filter !== filter) {
    video.style.filter = filter;
    img.style.filter = filter;
    el.dataset.filter = filter;
  }

  // vzhled vrstvy
  let look = { opacity: 1, x: 0 };
  if (role === 'preload') look = { opacity: 0, x: 0 };
  else if (role !== 'solo') look = transitionLook(entry.type, role, entry.p);
  el.style.opacity = look.opacity;
  el.style.transform = look.x ? `translateX(${look.x * 100}%)` : '';
  el.style.zIndex = role === 'in' ? 2 : role === 'preload' ? 0 : 1;

  if (isImage) {
    video.pause();
    const src = media.urls.original;
    if (img.dataset.src !== src) { img.src = src; img.dataset.src = src; }
    return;
  }

  const src = mediaUrl(media);
  if (video.dataset.src !== src) { video.src = src; video.dataset.src = src; }
  if (video.readyState < 1) return;

  if (role === 'preload') {
    // připravíme první snímek dalšího klipu, ať se rozjede bez zaváhání
    if (!video.paused) video.pause();
    if (Math.abs(video.currentTime - clip.in) > 0.05 && !video.seeking) video.currentTime = clip.in;
    return;
  }

  const sp = speedOf(clip);
  const expected = Math.min(Math.max(clip.in, srcTime(clip, t)), clip.out - 0.01);
  // Rychlost: prohlížeč umí video zrychlit i zpomalit sám (a zachová výšku hlasu).
  if (video.playbackRate !== sp) video.playbackRate = sp;
  const fade = role === 'in' ? entry.p : role === 'out' ? 1 - entry.p : 1; // zvuk se při přechodu prolíná taky
  setVolume(video, (clip.volume ?? 1) * fade);
  video.muted = !media.hasAudio;
  if (S.playing) {
    if (video.paused) video.play().catch(() => {});
    if (Math.abs(video.currentTime - expected) > DRIFT * sp) video.currentTime = expected;
  } else {
    if (!video.paused) video.pause();
    if (Math.abs(video.currentTime - expected) > 0.02 && !video.seeking) video.currentTime = expected;
  }
}

function syncAudio(t) {
  const live = new Set();
  for (const clip of S.project.tracks.audio) {
    live.add(clip.id);
    const media = S.media.get(clip.mediaId);
    let a = audioPool.get(clip.id);
    const active = media && t >= clip.start && t < end(clip);
    if (!active || !S.playing) { a?.pause(); continue; }
    if (!a) { a = new Audio(); a.preload = 'auto'; audioPool.set(clip.id, a); }
    const src = mediaUrl(media);
    if (a.dataset.src !== src) { a.src = src; a.dataset.src = src; }
    setVolume(a, (clip.volume ?? 1) * (isDucked(clip) ? duckGain(t) : 1));
    const sp = speedOf(clip);
    if (a.playbackRate !== sp) a.playbackRate = sp;
    const expected = srcTime(clip, t);
    if (a.paused) { a.currentTime = expected; a.play().catch(() => {}); }
    else if (Math.abs(a.currentTime - expected) > DRIFT * sp) a.currentTime = expected;
  }
  for (const [id, a] of audioPool) {
    if (!live.has(id)) { a.pause(); audioPool.delete(id); }
  }
}

function syncText(t) {
  const active = S.project.tracks.text.filter((c) => t >= c.start && t < end(c));
  const ids = new Set(active.map((c) => c.id));
  for (const el of [...layer.children]) if (!ids.has(el.dataset.id)) el.remove();
  for (const c of active) {
    let el = layer.querySelector(`[data-id="${c.id}"]`);
    const cls = `tx ${c.style || 'classic'} anim-${c.anim || 'none'}`;
    if (el && el.dataset.cls !== cls) { el.remove(); el = null; } // změna stylu → přehrát animaci znovu
    if (!el) {
      el = document.createElement('div');
      el.dataset.id = c.id;
      el.dataset.cls = cls;
      el.className = cls;
      layer.append(el);
    }
    if (el.textContent !== c.text) el.textContent = c.text;
  }
}

// ------------------------------------------------------------ nálepky

function syncStickers(t) {
  const active = S.project.tracks.sticker.filter((c) => t >= c.start && t < end(c));
  const ids = new Set(active.map((c) => c.id));
  for (const el of [...stickerLayer.children]) if (!ids.has(el.dataset.id)) el.remove();
  for (const c of active) {
    let el = stickerLayer.querySelector(`[data-id="${c.id}"]`);
    if (!el) {
      el = document.createElement('img');
      el.className = 'stk';
      el.dataset.id = c.id;
      el.draggable = false;
      el.alt = c.sticker;
      stickerLayer.append(el);
    }
    const src = stickerImage(c.sticker);
    if (el.getAttribute('src') !== src) el.src = src;
    const { k, dx, rot } = stickerState(c, t - c.start);
    el.style.left = `${c.x * 100}%`;
    el.style.top = `${c.y * 100}%`;
    el.style.width = `${c.size * 100}cqmin`;
    el.style.transform = `translate(-50%, -50%) translateX(${dx * 100}cqw) rotate(${rot}rad) scale(${Math.max(0, k)})`;
    el.classList.toggle('selected', c.id === S.selected);
  }
}

/** Přetažení nálepky myší v náhledu – změní její pozici x/y (0–1). */
function onStickerDown(e) {
  const el = e.target.closest('.stk');
  if (!el || e.button !== 0) return;
  const found = findClip(el.dataset.id);
  if (!found) return;
  e.preventDefault();
  pause();
  select(found.clip.id);
  const rect = stage.getBoundingClientRect();
  const start = { x: found.clip.x, y: found.clip.y, px: e.clientX, py: e.clientY };
  el.setPointerCapture(e.pointerId);
  el.classList.add('dragging');
  const move = (ev) => {
    const x = clamp(start.x + (ev.clientX - start.px) / rect.width, 0, 1);
    const y = clamp(start.y + (ev.clientY - start.py) / rect.height, 0, 1);
    commit((p) => {
      const c = findClip(found.clip.id, p)?.clip;
      if (c) Object.assign(c, { x, y });
    }, { key: `move-${found.clip.id}` });
  };
  const up = () => {
    el.classList.remove('dragging');
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}
