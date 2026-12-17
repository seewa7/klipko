// Časová osa: vykreslení klipů, přesouvání, ořezávání, přetahování z knihovny.

import { MIN_DUR, TRANSITION_NAMES, addEffect, addMediaClip, nearestJunction, setTransition } from './actions.js';
import { pause } from './player.js';
import { duckGradient, isDucked, voiceGradient } from './ducking.js';
import { hasLook } from './looks.js';
import { EFFECT } from './effects.js';
import { STICKER_ANIMS } from './stickers.js';
import {
  S, TRACKS, TR_PREFIX, commit, dur, end, findClip, fitVideo, isMagnetic, on, projectDuration, select, setTime, speedOf,
  touches, transitionDur,
} from './store.js';
import { $, clamp, fmtDur, fmtTime, icon, num, paintRange, toast } from './util.js';

export const DRAG_TYPE = 'application/x-klipko-media';
export const TRANSITION_DRAG_TYPE = 'application/x-klipko-transition';
export const EFFECT_DRAG_TYPE = 'application/x-klipko-effect';
const SNAP_PX = 8;
const EMPTY_HINT = {
  video: '🎬 Sem přetáhni video nebo fotku',
  effect: '🔍 Sem přetáhni přiblížení nebo jiný efekt z panelu Efekty',
  text: '🔤 Text přidáš v panelu vlevo',
  sticker: '😎 Nálepky a emoji najdeš v panelu Nálepky',
  audio: '🎵 Sem patří hudba a zvukové efekty',
};

let scroll, content, ruler, playhead, marker;
const trackEl = {};

export function initTimeline() {
  scroll = $('#tl-scroll');
  content = $('#tl-content');
  ruler = $('#ruler');
  playhead = $('#playhead');
  marker = document.createElement('div');
  marker.className = 'insert-marker';
  marker.hidden = true;
  content.append(marker);

  for (const t of TRACKS) {
    trackEl[t] = $(`#track-${t}`);
    trackEl[t].addEventListener('pointerdown', (e) => onTrackDown(e, t));
    setupDrop(t);
  }
  ruler.addEventListener('pointerdown', scrub);
  $('.ph-head', playhead).addEventListener('pointerdown', scrub);

  const zoom = $('#zoom');
  paintRange(zoom);
  zoom.addEventListener('input', () => setZoom(+zoom.value));
  $('#zoom-in').addEventListener('click', () => setZoom(S.zoom * 1.3));
  $('#zoom-out').addEventListener('click', () => setZoom(S.zoom / 1.3));
  scroll.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setZoom(S.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12));
    } else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      scroll.scrollLeft += e.deltaY;
    }
  }, { passive: false });

  $('#magnet-btn').addEventListener('click', toggleMagnet);

  on('project', render);
  on('media', render);
  on('select', renderSelection);
  on('time', movePlayhead);
  new ResizeObserver(render).observe(scroll);
}

/**
 * Magnet stopy Video. Zapnutý: klipy jdou za sebou bez mezer (přisunou se samy).
 * Vypnutý: klip zůstane tam, kam ho pustíš, mezera ve videu bude černá.
 */
function toggleMagnet() {
  const on = !isMagnetic();
  commit((p) => { if (on) delete p.magnet; else p.magnet = false; });
  toast(on ? 'Magnet zapnutý – klipy ve stopě Video se přisunuly k sobě 🧲'
    : 'Magnet vypnutý – klipy zůstanou tam, kam je dáš. Mezera bude ve videu černá.', { timeout: 3500 });
}

function renderMagnet() {
  const btn = $('#magnet-btn');
  const on = isMagnetic();
  btn.setAttribute('aria-pressed', String(on));
  btn.dataset.tip = on ? 'Magnet je zapnutý: klipy ve stopě Video se k sobě přisouvají. Kliknutím vypneš.'
    : 'Magnet je vypnutý: klipy zůstanou, kam je dáš. Kliknutím je zase přisuneš k sobě.';
}

const xToTime = (clientX) => Math.max(0, (clientX - content.getBoundingClientRect().left) / S.zoom);

export function setZoom(z) {
  z = clamp(z, 10, 200);
  const offset = S.time * S.zoom - scroll.scrollLeft;
  S.zoom = z;
  const input = $('#zoom');
  input.value = z;
  paintRange(input);
  render();
  scroll.scrollLeft = S.time * z - offset;
}

// ------------------------------------------------------------ vykreslení

function render() {
  if (!S.project) return;
  const width = Math.max(scroll.clientWidth, (projectDuration() + 15) * S.zoom);
  content.style.width = `${width}px`;
  renderRuler(width);
  for (const t of TRACKS) renderTrack(t);
  renderMagnet();
  renderSelection();
  movePlayhead();
}

function renderRuler(width) {
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const major = steps.find((s) => s * S.zoom >= 70) || 600;
  const minor = major / 5;
  let html = '';
  for (let i = 0; i * minor * S.zoom < width; i++) {
    const t = i * minor;
    const isMajor = i % 5 === 0;
    html += `<div class="tick${isMajor ? ' major' : ''}" style="left:${t * S.zoom}px">${
      isMajor ? `<span>${fmtTime(t, major < 1 ? 1 : 0)}</span>` : ''}</div>`;
  }
  ruler.innerHTML = html;
}

function renderTrack(track) {
  const el = trackEl[track];
  const clips = S.project.tracks[track];
  const existing = new Map([...el.querySelectorAll('.clip')].map((n) => [n.dataset.id, n]));
  for (const c of clips) {
    let node = existing.get(c.id);
    existing.delete(c.id);
    if (!node) {
      node = document.createElement('div');
      node.className = 'clip new';
      node.dataset.id = c.id;
      node.dataset.track = track;
      node.innerHTML = '<div class="strip"></div><div class="wave"></div><div class="duck"></div><div class="voicebar"></div>'
        + '<span class="label"></span>'
        + '<span class="clip-dur"></span><span class="handle l"></span><span class="handle r"></span>';
      node.addEventListener('animationend', () => node.classList.remove('new'), { once: true });
      el.append(node);
    }
    fillClip(node, c, track);
  }
  existing.forEach((n) => n.remove());
  if (track === 'video') renderJunctions(el, clips);
  else stackLanes(el, clips);

  let hint = el.querySelector('.track-empty');
  if (!clips.length && !hint) {
    hint = document.createElement('div');
    hint.className = 'track-empty';
    hint.textContent = EMPTY_HINT[track];
    el.append(hint);
  } else if (clips.length && hint) hint.remove();
}

function fillClip(node, c, track) {
  const media = S.media.get(c.mediaId);
  const w = Math.max(6, dur(c) * S.zoom);
  node.style.left = `${c.start * S.zoom}px`;
  node.style.width = `${w}px`;
  if (track === 'video') {
    // Při přechodu se klipy překrývají – pozdější klip leží navrchu
    // a překryv je vyšrafovaný, aby bylo vidět, kde se prolínají.
    const list = S.project.tracks.video;
    const i = list.indexOf(c);
    node.style.zIndex = i + 1;
    const td = transitionDur(list[i - 1], c);
    node.style.setProperty('--tw', `${td * S.zoom}px`);
    node.classList.toggle('has-in', td > 0);
  }

  const strip = node.querySelector('.strip');
  const thumb = media?.urls.thumb;
  strip.style.backgroundImage = thumb ? `url("${thumb}")` : 'none';

  const wave = node.querySelector('.wave');
  const waveUrl = track !== 'text' && media?.urls.wave;
  wave.style.display = waveUrl ? '' : 'none';
  if (waveUrl) {
    // Vlnovka je pro celý soubor – posuneme ji tak, aby odpovídala ořezu.
    wave.style.backgroundImage = `url("${waveUrl}")`;
    wave.style.backgroundSize = `${(media.duration / speedOf(c)) * S.zoom}px 100%`;
    wave.style.backgroundPosition = `${(-c.in / speedOf(c)) * S.zoom}px 0`;
    wave.style.height = track === 'audio' ? '100%' : '55%';
  }

  // ztišení hudby: tmavé „zářezy“ na zvukovém klipu, zelené proužky řeči pod videem
  node.querySelector('.duck').style.background = track === 'audio' && isDucked(c) ? duckGradient(c.start, dur(c)) : 'none';
  node.querySelector('.voicebar').style.background = track === 'video' ? voiceGradient(c) : 'none';

  const label = track === 'text' ? c.text
    : track === 'sticker' ? `${c.sticker} ${STICKER_ANIMS[c.anim] || ''}`
      : track === 'effect' ? `${EFFECT[c.effect]?.emoji ?? ''} ${EFFECT[c.effect]?.name ?? 'Efekt'}`
      : `${hasLook(c) ? '🎨 ' : ''}${media?.kind === 'image' ? '📷 ' : ''}${media?.name ?? 'Chybí soubor'}`;
  const lab = node.querySelector('.label');
  if (lab.textContent !== label) lab.textContent = label;
  // štítek rychlosti (🐢 0,5× / 🐇 2×)
  const sp = speedOf(c);
  let badge = node.querySelector('.speed-badge');
  if (sp !== 1) {
    if (!badge) { badge = document.createElement('span'); badge.className = 'speed-badge'; node.append(badge); }
    badge.textContent = `${sp < 1 ? '🐢' : '🐇'} ${String(sp).replace('.', ',')}×`;
  } else badge?.remove();
  const d = node.querySelector('.clip-dur');
  d.textContent = fmtDur(dur(c));
  d.hidden = w < 70 || track === 'text' || track === 'effect';
  node.title = label;
}

/**
 * Klipy, které se ve volné stopě časově překrývají, rozdělí do pruhů nad sebou
 * (jako události v kalendáři), aby se navzájem nezakrývaly.
 */
function stackLanes(el, clips) {
  const laneEnds = [];
  const lanes = new Map();
  for (const c of clips) { // klipy jsou seřazené podle začátku (normalize)
    let lane = laneEnds.findIndex((e) => e <= c.start + 1e-6);
    if (lane < 0) lane = laneEnds.length;
    laneEnds[lane] = end(c);
    lanes.set(c.id, lane);
  }
  const n = Math.max(1, laneEnds.length);
  for (const node of el.querySelectorAll('.clip')) {
    const lane = lanes.get(node.dataset.id) ?? 0;
    node.style.top = n > 1 ? `calc(4px + ${lane} * (100% - 6px) / ${n})` : '';
    node.style.bottom = n > 1 ? `calc(100% - 4px - ${lane + 1} * (100% - 6px) / ${n} + 2px)` : '';
    node.classList.toggle('compact', n > 1);
  }
}

/** Kosočtverečky mezi klipy – kliknutím se vybere přechod, dá se na ně pustit přechod z panelu. */
function renderJunctions(el, clips) {
  const existing = new Map([...el.querySelectorAll('.junction')].map((n) => [n.dataset.clip, n]));
  for (let i = 1; i < clips.length; i++) {
    const c = clips[i];
    if (!touches(clips[i - 1], c)) continue; // přes mezeru přechod nejde
    let node = existing.get(c.id);
    existing.delete(c.id);
    if (!node) {
      node = document.createElement('button');
      node.className = 'junction';
      node.dataset.clip = c.id;
      el.append(node);
    }
    const td = transitionDur(clips[i - 1], c);
    const type = td > 0 ? c.transition.type : null;
    node.style.left = `${(c.start + td / 2) * S.zoom}px`;
    node.classList.toggle('has', !!type);
    node.dataset.type = type || '';
    node.dataset.tip = type ? `${TRANSITION_NAMES[type]} · ${num(td)} s` : 'Přidat přechod';
    const html = icon(type ? 'transition' : 'plus');
    if (node.dataset.html !== html) { node.innerHTML = html; node.dataset.html = html; }
  }
  existing.forEach((n) => n.remove());
}

function renderSelection() {
  for (const n of content.querySelectorAll('.clip')) n.classList.toggle('selected', n.dataset.id === S.selected);
  for (const n of content.querySelectorAll('.junction')) n.classList.toggle('selected', TR_PREFIX + n.dataset.clip === S.selected);
  $('#delete-btn').disabled = !S.selected;
}

function movePlayhead() {
  const x = S.time * S.zoom;
  playhead.style.transform = `translateX(${x}px)`;
  if (S.playing) {
    const right = scroll.scrollLeft + scroll.clientWidth;
    if (x > right - 60 || x < scroll.scrollLeft) scroll.scrollLeft = x - 80;
  }
}

// ------------------------------------------------------------ posouvání hlavy

function scrub(e) {
  if (e.button !== 0) return;
  e.preventDefault();
  pause();
  const target = e.currentTarget;
  target.setPointerCapture(e.pointerId);
  setTime(xToTime(e.clientX));
  const move = (ev) => setTime(xToTime(ev.clientX));
  const up = () => {
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', up);
    target.removeEventListener('pointercancel', up);
  };
  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', up);
  target.addEventListener('pointercancel', up);
}

// ------------------------------------------------------------ přesun a ořez klipů

function onTrackDown(e, track) {
  if (e.button !== 0) return;
  const junction = e.target.closest('.junction');
  if (junction) {
    e.preventDefault();
    pause();
    select(TR_PREFIX + junction.dataset.clip);
    return;
  }
  const node = e.target.closest('.clip');
  if (!node) {
    select(null);
    return scrub(e);
  }
  const found = findClip(node.dataset.id);
  if (!found) return;
  e.preventDefault();
  select(found.clip.id);

  const handle = e.target.closest('.handle');
  const mode = handle ? (handle.classList.contains('l') ? 'trim-l' : 'trim-r') : 'move';
  const orig = { ...found.clip };
  const media = S.media.get(orig.mediaId);
  const sourced = media && media.kind !== 'image'; // má zdroj s pevnou délkou
  const maxOut = sourced ? media.duration : Infinity;
  const sp = speedOf(orig); // posun myší je v čase osy, in/out jsou ve zdroji → násobíme rychlostí
  const magnetic = track === 'video' && isMagnetic();
  // bez magnetu se klip nesmí ořezem roztáhnout přes sousední klip
  const free = track === 'video' && !magnetic && freeSpace(orig);
  const x0 = e.clientX;
  let moved = false;
  let result = null;
  node.setPointerCapture(e.pointerId);

  const onMove = (ev) => {
    const dx = ev.clientX - x0;
    if (!moved && Math.abs(dx) < 4) return;
    if (!moved) pause();
    moved = true;
    const d = dx / S.zoom;

    if (mode === 'move' && track === 'video' && !magnetic) {
      // bez magnetu: volný přesun, jen se nesmí překrýt s jiným klipem
      node.classList.add('dragging');
      const start = fitVideo(snap(Math.max(0, orig.start + d), dur(orig), orig.id), dur(orig), orig.id);
      node.style.left = `${start * S.zoom}px`;
      result = { start };
    } else if (mode === 'move' && track === 'video') {
      node.classList.add('dragging');
      node.style.transform = `translateX(${dx}px)`;
      const index = insertIndex(ev.clientX);
      showMarker(track, index);
      result = { index };
    } else if (mode === 'move') {
      node.classList.add('dragging');
      const start = snap(Math.max(0, orig.start + d), dur(orig), orig.id);
      node.style.left = `${start * S.zoom}px`;
      result = { start };
    } else {
      node.classList.add('trimming');
      let patch;
      if (mode === 'trim-r') {
        const hi = free ? Math.min(maxOut, orig.out + Math.max(0, free.after - end(orig)) * sp) : maxOut;
        patch = { out: clamp(orig.out + d * sp, orig.in + MIN_DUR * sp, hi) };
      } else {
        const room = magnetic ? Infinity : free ? orig.start - free.before : orig.start; // kam až jde začátek doleva
        const lo = -Math.min(room, sourced ? orig.in / sp : Infinity);
        const dd = clamp(d, lo, dur(orig) - MIN_DUR);
        patch = sourced ? { in: orig.in + dd * sp } : { out: orig.out - dd };
        if (!magnetic) patch.start = orig.start + dd;
      }
      const c = { ...orig, ...patch };
      node.style.left = `${c.start * S.zoom}px`;
      node.style.width = `${dur(c) * S.zoom}px`;
      node.querySelector('.clip-dur').textContent = fmtDur(dur(c));
      // Video stopa je magnetická: ostatní klipy se přisunou hned při tažení,
      // ne až po puštění – jinak tam chvíli zeje mezera a pak to „cvakne“.
      if (magnetic) previewVideoLayout(orig.id, patch);
      result = patch;
    }
  };

  const onUp = (ev) => {
    node.removeEventListener('pointermove', onMove);
    node.removeEventListener('pointerup', onUp);
    node.removeEventListener('pointercancel', onUp);
    node.classList.remove('dragging', 'trimming');
    node.style.transform = '';
    marker.hidden = true;
    if (!moved) return setTime(xToTime(ev.clientX)); // obyčejné kliknutí = vybrat + skočit sem
    if (!result) return render();
    commit((p) => {
      const f = findClip(orig.id, p);
      if (!f) return;
      if (mode === 'move' && magnetic) {
        const list = p.tracks.video;
        const [c] = list.splice(f.index, 1);
        list.splice(result.index > f.index ? result.index - 1 : result.index, 0, c);
      } else {
        Object.assign(f.clip, result);
      }
    });
  };

  node.addEventListener('pointermove', onMove);
  node.addEventListener('pointerup', onUp);
  node.addEventListener('pointercancel', onUp);
}

/** Rozložení video stopy během ořezu: stejný výpočet jako normalize() ve store.js,
 *  jen nad dočasnou kopií – projekt se mění až po puštění myši (kvůli undo). */
function previewVideoLayout(id, patch) {
  const el = trackEl.video;
  const list = S.project.tracks.video.map((c) => (c.id === id ? { ...c, ...patch } : c));
  let t = 0;
  list.forEach((c, i) => {
    const td = i ? transitionDur(list[i - 1], c) : 0;
    const start = t - td;
    t = start + dur(c);
    const node = el.querySelector(`.clip[data-id="${c.id}"]`);
    if (node) node.style.left = `${start * S.zoom}px`;
    const j = i && el.querySelector(`.junction[data-clip="${c.id}"]`);
    if (j) j.style.left = `${(start + td / 2) * S.zoom}px`;
  });
}

/** Volné místo kolem klipu ve stopě Video bez magnetu: kde končí předchozí a začíná další klip. */
function freeSpace(clip) {
  let before = 0;
  let after = Infinity;
  for (const c of S.project.tracks.video) {
    if (c.id === clip.id) continue;
    if (c.start < clip.start) before = Math.max(before, end(c));
    else after = Math.min(after, c.start);
  }
  // klip s přechodem se s předchozím záměrně překrývá – to není kolize
  if (clip.transition) before = Math.min(before, clip.start);
  return { before, after };
}

/** Pořadí, na které by se klip vložil ve video stopě (podle středů klipů). */
function insertIndex(clientX) {
  const t = xToTime(clientX);
  return S.project.tracks.video.filter((c) => c.start + dur(c) / 2 < t).length;
}

function showMarker(track, indexOrTime, isTime = false) {
  const el = trackEl[track];
  let x;
  if (isTime) x = indexOrTime * S.zoom;
  else {
    const list = S.project.tracks.video;
    x = (indexOrTime < list.length ? list[indexOrTime].start : (list.length ? end(list.at(-1)) : 0)) * S.zoom;
  }
  marker.style.left = `${x}px`;
  marker.style.top = `${el.offsetTop}px`;
  marker.style.height = `${el.offsetHeight}px`;
  marker.style.bottom = 'auto';
  marker.hidden = false;
}

/** Přichytávání k hlavě a krajům ostatních klipů. */
function snap(start, length, selfId) {
  const points = [0, S.time];
  for (const t of TRACKS) for (const c of S.project.tracks[t]) {
    if (c.id !== selfId) points.push(c.start, end(c));
  }
  const tol = SNAP_PX / S.zoom;
  let best = start;
  let bestDist = tol;
  for (const p of points) {
    for (const [edge, shift] of [[start, 0], [start + length, length]]) {
      const dist = Math.abs(edge - p);
      if (dist < bestDist) { bestDist = dist; best = p - shift; }
    }
  }
  return Math.max(0, best);
}

// ------------------------------------------------------------ přetažení z knihovny

function setupDrop(track) {
  const el = trackEl[track];
  if (track === 'video') setupTransitionDrop(el);
  if (track === 'video' || track === 'effect') setupEffectDrop(el);
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    el.classList.add('drag-over');
    if (track === 'video' && isMagnetic()) showMarker(track, insertIndex(e.clientX));
    else showMarker(track, xToTime(e.clientX), true);
  });
  el.addEventListener('dragleave', () => { el.classList.remove('drag-over'); marker.hidden = true; });
  el.addEventListener('drop', (e) => {
    const id = e.dataTransfer.getData(DRAG_TYPE);
    el.classList.remove('drag-over');
    marker.hidden = true;
    if (!id) return;
    e.preventDefault();
    if (track === 'video') addMediaClip(id, { track: 'video', index: insertIndex(e.clientX), at: xToTime(e.clientX) });
    else if (track === 'audio') addMediaClip(id, { track: 'audio', at: xToTime(e.clientX) });
    else addMediaClip(id); // na textovou stopu média nepatří – dáme je tam, kam patří
  });
}

/** Efekt z panelu – na stopu Efekty, nebo rovnou na video (dá se pak na stopu nad ním). */
function setupEffectDrop(el) {
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes(EFFECT_DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    trackEl.effect.classList.add('drag-over');
    showMarker('effect', xToTime(e.clientX), true);
  });
  el.addEventListener('dragleave', () => { trackEl.effect.classList.remove('drag-over'); marker.hidden = true; });
  el.addEventListener('drop', (e) => {
    const effect = e.dataTransfer.getData(EFFECT_DRAG_TYPE);
    trackEl.effect.classList.remove('drag-over');
    marker.hidden = true;
    if (!effect) return;
    e.preventDefault();
    addEffect(effect, xToTime(e.clientX));
  });
}

function setupTransitionDrop(el) {
  const hot = () => el.querySelector('.junction.drop-hot');
  const target = (e) => {
    const id = nearestJunction(xToTime(e.clientX));
    return id && el.querySelector(`.junction[data-clip="${id}"]`);
  };
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes(TRANSITION_DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const j = target(e);
    if (hot() !== j) { hot()?.classList.remove('drop-hot'); j?.classList.add('drop-hot'); }
  });
  el.addEventListener('dragleave', () => hot()?.classList.remove('drop-hot'));
  el.addEventListener('drop', (e) => {
    const type = e.dataTransfer.getData(TRANSITION_DRAG_TYPE);
    hot()?.classList.remove('drop-hot');
    if (!type) return;
    e.preventDefault();
    const id = nearestJunction(xToTime(e.clientX));
    if (!id) return;
    setTransition(id, { type });
    select(TR_PREFIX + id);
  });
}
