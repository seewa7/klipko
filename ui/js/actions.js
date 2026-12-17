// Akce, které dělá uživatel: přidat klip, rozdělit, smazat, importovat, titulky…

import { api, native, waitForJob } from './api.js';
import {
  S, TR_PREFIX, clipAt, commit, dur, emit, end, findClip, findTransition, fitVideo, isMagnetic, select, setMedia, speedOf,
  srcTime, touches, transitionDur, uid, videoEnd,
} from './store.js';
import { clipVoice } from './ducking.js';
import { EFFECT, newEffect } from './effects.js';
import { DEFAULT_STICKER, STICKER_ANIMS } from './stickers.js';
import { num, plural, toast } from './util.js';

export const MIN_DUR = 0.2;

// ------------------------------------------------------------ klipy

export function addMediaClip(mediaId, { track = null, index = null, at = null } = {}) {
  const media = S.media.get(mediaId);
  if (!media || media.status === 'error' || media.status === 'missing') {
    toast('Tenhle soubor nejde použít.', { type: 'error' });
    return null;
  }
  const wanted = track;
  track = media.kind === 'audio' ? 'audio' : (wanted === 'audio' ? 'audio' : 'video');
  if (wanted === 'video' && media.kind === 'audio') toast('Hudba a zvuky patří do stopy Zvuk 🎵');

  const clip = { id: uid(), mediaId, in: 0, out: media.kind === 'image' ? 4 : media.duration, start: 0, volume: 1 };
  // bez magnetu leží klip tam, kam ho uživatel pustil (jinak na konci stopy)
  if (track === 'video') clip.start = isMagnetic() ? 0 : fitVideo(at ?? videoEnd(), dur(clip));
  const fmt = track === 'video' && !S.project.tracks.video.length && formatOf(media);
  commit((p) => {
    if (track === 'video') {
      const list = p.tracks.video;
      list.splice(isMagnetic(p) ? (index ?? list.length) : list.length, 0, clip); // bez magnetu seřadí normalize()
      if (fmt) p.format = fmt;
    } else {
      clip.start = at ?? S.time;
      p.tracks.audio.push(clip);
    }
  });
  select(clip.id);
  if (fmt) formatToast(fmt);
  return clip;
}

const FORMAT_NAMES = { portrait: 'na výšku 📱', landscape: 'na šířku 🖥️', square: 'čtverec ⬛' };

/** Formát videa podle rozměrů záběru (rozměry už počítají s otočením z mobilu). */
function formatOf(media) {
  const { width: w, height: h } = media;
  if (!w || !h) return null;
  return h > w * 1.15 ? 'portrait' : w > h * 1.15 ? 'landscape' : 'square';
}

/**
 * Dá videa a fotky na konec video stopy. Když byla stopa prázdná, nastaví formát
 * projektu podle prvního záběru – začátečník tak nemusí řešit „na výšku / na šířku“.
 */
export function appendClips(items) {
  if (!items.length) return;
  const fmt = !S.project.tracks.video.length && formatOf(items[0]);
  commit((p) => {
    let t = videoEnd(p); // nové klipy jdou za sebe na konec stopy (s magnetem i bez něj)
    for (const m of items) {
      const c = { id: uid(), mediaId: m.id, in: 0, out: m.kind === 'image' ? 4 : m.duration, start: t, volume: 1 };
      p.tracks.video.push(c);
      t = end(c);
    }
    if (fmt) p.format = fmt;
  });
  if (fmt) formatToast(fmt);
}

function formatToast(fmt) {
  toast(`Video bude ${FORMAT_NAMES[fmt]}, stejně jako tvůj první záběr. Změnit to jde nahoře.`, { timeout: 4500 });
}

export function addText(style = S.project.textStyle, text = 'Sem napiš text') {
  const anim = { classic: 'fade', tiktok: 'pop', title: 'slide' }[style] || 'pop';
  const clip = { id: uid(), start: S.time, in: 0, out: 3, text, style, anim };
  commit((p) => p.tracks.text.push(clip));
  select(clip.id);
  emit('focus-text');
  return clip;
}

export function addSticker(emoji, anim = DEFAULT_STICKER.anim) {
  // Každá další nálepka ve stejný čas trochu jinde, ať se nepřekrývají.
  const near = S.project.tracks.sticker.filter((c) => S.time >= c.start && S.time < end(c)).length;
  const clip = {
    id: uid(), start: S.time, in: 0, out: 3, sticker: emoji, anim,
    x: DEFAULT_STICKER.x + [0, 0.24, -0.24][near % 3],
    y: DEFAULT_STICKER.y + (Math.floor(near / 3) % 2) * 0.24,
    size: DEFAULT_STICKER.size,
  };
  commit((p) => p.tracks.sticker.push(clip));
  select(clip.id);
  toast(`${emoji} ${STICKER_ANIMS[anim]}! Posunout ji můžeš myší v náhledu.`, { icon: '✨', timeout: 2200 });
  return clip;
}

/** Přidá efekt kamery na stopu Efekty (at = čas na ose, jinak přehrávací hlava). */
export function addEffect(effect, at = S.time) {
  const clip = { id: uid(), start: Math.max(0, at), ...newEffect(effect) };
  commit((p) => p.tracks.effect.push(clip));
  select(clip.id);
  toast(`${EFFECT[effect].emoji} ${EFFECT[effect].name}! Délku změníš tažením za kraj efektu.`, { icon: '✨', timeout: 2200 });
  return clip;
}

/** Rozdělí vybraný klip (nebo ten pod přehrávací hlavou) na dva. */
export function splitAtPlayhead() {
  const t = S.time;
  let found = findClip(S.selected);
  if (!found || !(t > found.clip.start && t < end(found.clip))) {
    const clip = clipAt('video', t) || clipAt('text', t) || clipAt('sticker', t) || clipAt('audio', t);
    found = clip ? findClip(clip.id) : null;
  }
  if (!found) return toast('Najeď přehrávací hlavou doprostřed klipu, který chceš rozdělit.');
  const { clip, track, index } = found;
  const cut = srcTime(clip, t);
  const sp = speedOf(clip);
  if ((cut - clip.in) / sp < MIN_DUR || (clip.out - cut) / sp < MIN_DUR) return toast('Tady je to moc blízko kraje klipu.');

  const right = { ...clip, id: uid(), in: cut, start: t };
  delete right.transition; // přechod patří jen na začátek původního klipu
  commit((p) => {
    const c = p.tracks[track][index];
    c.out = cut;
    p.tracks[track].splice(index + 1, 0, right);
  });
  select(right.id);
}

export function deleteSelected() {
  if (findTransition()) return setTransition(S.selected.slice(TR_PREFIX.length), null);
  const found = findClip(S.selected);
  if (!found) return toast('Nejdřív klikni na klip, který chceš smazat.');
  const id = found.clip.id;
  const el = document.querySelector(`.clip[data-id="${id}"]`);
  const run = () => {
    // klip hledáme znovu – během animace mohl uživatel třeba dát Ctrl+Z a pořadí se změnilo
    commit((p) => {
      const f = findClip(id, p);
      if (f) p.tracks[f.track].splice(f.index, 1);
    });
    if (S.selected === id) select(null);
  };
  if (el) { el.classList.add('removing'); setTimeout(run, 220); } else run();
}

export const SPEEDS = [[0.5, '0,5×', 'zpomaleně'], [1, '1×', 'normálně'], [1.5, '1,5×', 'svižně'], [2, '2×', 'rychle'], [4, '4×', 'časosběr']];

export function setSpeed(id, speed) {
  const f = findClip(id);
  if (!f) return;
  const before = dur(f.clip);
  updateClip(id, { speed });
  const after = dur(findClip(id).clip);
  if (Math.abs(after - before) > 0.05) {
    toast(`Klip teď trvá ${num(after)} s místo ${num(before)} s`, { icon: speed < 1 ? '🐢' : '🐇', timeout: 2200 });
  }
}

/** Stejný filtr obrazu na všechna videa a fotky. */
export function applyLookToAll(look) {
  const n = S.project.tracks.video.length;
  commit((p) => p.tracks.video.forEach((c) => {
    if (look) c.look = { ...look };
    else delete c.look;
  }));
  toast(look ? `Filtr je teď na ${n === 1 ? 'jediném klipu' : `všech ${n} klipech`} 🎨` : 'Filtry jsou pryč ze všech klipů', { type: 'success', timeout: 2200 });
}

export function updateClip(id, patch, key = null) {
  commit((p) => {
    const f = findClip(id, p);
    if (f) Object.assign(f.clip, patch);
  }, { key });
}

// ------------------------------------------------------------ přechody

export const DEFAULT_TRANSITION_DUR = 0.8;
export const TRANSITION_NAMES = { fade: 'Prolnutí', black: 'Zatmění', slide: 'Posun' };

/** Nastaví (nebo s null odebere) přechod do klipu `clipId`. */
export function setTransition(clipId, patch, key = null) {
  commit((p) => {
    const c = p.tracks.video.find((x) => x.id === clipId);
    if (!c) return;
    if (patch === null) delete c.transition;
    else c.transition = { type: 'fade', duration: DEFAULT_TRANSITION_DUR, ...c.transition, ...patch };
  }, { key });
}

/** Spoj mezi klipy nejblíž času t (vrací id klipu, do kterého se přechází). */
export function nearestJunction(t) {
  const list = S.project.tracks.video;
  let best = null;
  let bestDist = Infinity;
  for (let i = 1; i < list.length; i++) {
    if (!touches(list[i - 1], list[i])) continue; // přes mezeru se přecházet nedá
    const mid = list[i].start + transitionDur(list[i - 1], list[i]) / 2;
    const dist = Math.abs(mid - t);
    if (dist < bestDist) { bestDist = dist; best = list[i].id; }
  }
  return best;
}

/** Kliknutí na přechod v panelu – kam ho dát? Vybraný spoj → vybraný klip → nejbližší spoj. */
export function applyTransition(type) {
  const list = S.project.tracks.video;
  if (list.length < 2) return toast('Přechod potřebuje aspoň dva klipy za sebou ve stopě Video 🎬');
  let target = findTransition()?.clip.id;
  if (!target) {
    const idx = list.findIndex((c) => c.id === S.selected);
    if (idx > 0) target = list[idx].id;
  }
  target ||= nearestJunction(S.time);
  if (!target) return toast('Přechod jde jen mezi klipy, které na sebe navazují. Přisuň je k sobě 🧲');
  setTransition(target, { type });
  select(TR_PREFIX + target);
  toast(`${TRANSITION_NAMES[type]} přidáno ✨`, { type: 'success', timeout: 1600 });
}

export function applyTransitionEverywhere(type = 'fade', duration = DEFAULT_TRANSITION_DUR) {
  const list = S.project.tracks.video;
  if (list.length < 2) return toast('Přechod potřebuje aspoň dva klipy za sebou ve stopě Video 🎬');
  const n = list.filter((c, i) => touches(list[i - 1], c)).length;
  if (!n) return toast('Přechod jde jen mezi klipy, které na sebe navazují. Přisuň je k sobě 🧲');
  commit((p) => p.tracks.video.forEach((c, i, all) => { if (touches(all[i - 1], c)) c.transition = { type, duration }; }));
  toast(`${TRANSITION_NAMES[type]} je teď mezi všemi navazujícími klipy (${n}×) ✨`, { type: 'success' });
}

// ------------------------------------------------------------ import

export async function pickFiles() {
  const nat = native();
  if (nat) {
    const paths = await nat.pick_files();
    if (!paths?.length) return;
    const t = toast(`Přidávám ${paths.length} soubor(ů)…`, { type: 'busy', timeout: 0 });
    try {
      const { items, errors } = await api.importPaths(paths);
      t.close();
      for (const err of errors) toast(`${err.name}: ${err.error}`, { type: 'error', timeout: 6000 });
      if (items.length) afterImport(items);
    } catch (e) {
      t.close();
      toast(e.message, { type: 'error' });
    }
    return;
  }
  document.getElementById('file-input').click();
}

export async function uploadFiles(files) {
  const items = [];
  for (const file of files) {
    const t = toast(`Nahrávám ${file.name}…`, { type: 'busy', timeout: 0 });
    try {
      items.push(await api.upload(file, (p) => t.update(`Nahrávám ${file.name}… ${Math.round(p * 100)} %`)));
      t.close();
    } catch (e) {
      t.close();
      toast(`${file.name}: ${e.message}`, { type: 'error', timeout: 6000 });
    }
  }
  if (items.length) afterImport(items);
}

function afterImport(items) {
  setMedia(items);
  pollMedia();
  if (S.guided) return emit('imported', items); // průvodce si nová videa zařadí sám
  // Začátečník nemusí nic přetahovat: když je osa prázdná, rovnou tam videa dáme.
  if (!S.project.tracks.video.length) {
    const visual = items.filter((m) => m.kind !== 'audio');
    if (visual.length) {
      appendClips(visual);
      toast('Video je na časové ose 👇', { type: 'success' });
      return;
    }
  }
  toast(`Přidáno do knihovny: ${items.length} ✨`, { type: 'success' });
}

let polling = false;
export async function pollMedia() {
  if (polling) return;
  polling = true;
  try {
    for (;;) {
      const list = await api.media();
      setMedia(list);
      if (!list.some((m) => m.status === 'queued' || m.status === 'processing')) break;
      await new Promise((r) => setTimeout(r, 800));
    }
  } finally {
    polling = false;
  }
}

export async function addSfx(file) {
  try {
    const item = await api.importSfx(file);
    setMedia([item]);
    pollMedia();
    addMediaClip(item.id, { track: 'audio', at: S.time });
    toast(`Přidáno: ${item.name}`, { type: 'success', timeout: 1800 });
  } catch (e) {
    toast(e.message, { type: 'error' });
  }
}

// ------------------------------------------------------------ automatické titulky

/**
 * Přepíše řeč z videí na časové ose a vytvoří z ní titulky (nahradí dřívější automatické).
 * Vrací počet titulků, při chybě vyhodí Error s hláškou pro uživatele. Sám nic nehlásí.
 */
export async function generateSubtitles(onProgress) {
  // Ztlumená videa a videa, ve kterých podle detekce řeči nikdo nemluví, nepřepisujeme –
  // trvalo by to zbytečně a whisper by si v hudbě nebo tichu „vymýšlel“.
  const clips = S.project.tracks.video.filter((c) => {
    const voice = clipVoice(c); // null = ztlumené, undefined = ještě se nehledalo, [] = nikdo nemluví
    return S.media.get(c.mediaId)?.hasAudio && voice !== null && voice?.length !== 0;
  });
  if (!clips.length) throw new Error('Na časové ose není žádné video, ve kterém se mluví.');

  const mediaIds = [...new Set(clips.map((c) => c.mediaId))];
  const segmentsByMedia = {};
  for (const [i, id] of mediaIds.entries()) {
    const job = await waitForJob(await api.transcribe(id), (j) =>
      onProgress?.(`Přepisuji ${i + 1}/${mediaIds.length}… ${Math.round(j.progress * 100)} %`, (i + j.progress) / mediaIds.length));
    if (job.status === 'error') throw new Error(job.message);
    segmentsByMedia[id] = job.result.segments;
  }

  // Časy ze zdrojového videa přepočítáme na časy na ose (podle ořezu a rychlosti klipu).
  const style = S.project.textStyle;
  const added = [];
  for (const clip of clips) {
    for (const seg of segmentsByMedia[clip.mediaId] || []) {
      const s = Math.max(seg.start, clip.in);
      const e = Math.min(seg.end, clip.out);
      if (e - s < 0.15) continue;
      added.push({
        id: uid(), start: clip.start + (s - clip.in) / speedOf(clip), in: 0, out: (e - s) / speedOf(clip),
        text: seg.text, style, anim: style === 'tiktok' ? 'pop' : 'fade', auto: true,
      });
    }
  }
  if (added.length) {
    commit((p) => {
      p.tracks.text = p.tracks.text.filter((c) => !c.auto);
      p.tracks.text.push(...added);
    });
  }
  return added.length;
}

export async function autoSubtitles() {
  if (!S.features.whisper) {
    toast('Přepis řeči zatím není nainstalovaný. Návod je v README v sekci „Přepis řeči“.', { type: 'info', icon: '🎙️', timeout: 7000 });
    return;
  }
  const t = toast('Poslouchám video… 🎧', { type: 'busy', timeout: 0 });
  try {
    const n = await generateSubtitles((msg) => t.update(msg));
    t.close();
    if (n) toast(`Hotovo! Vytvořil jsem ${n} ${plural(n, 'titulek', 'titulky', 'titulků')} ✨`, { type: 'success' });
    else toast('V záznamu jsem nenašel žádnou řeč 🤷');
  } catch (e) {
    t.close();
    toast(e.message, { type: 'error', timeout: 7000 });
  }
}
