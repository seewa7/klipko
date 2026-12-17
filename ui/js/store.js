// Stav aplikace + historie (Zpět/Znovu) + automatické ukládání.
//
// Projekt je obyčejný JSON:
// { name, format, textStyle, tracks: { video: [...], effect: [...], text: [...], sticker: [...], audio: [...] } }
// Klip:  { id, mediaId?, start, in, out, volume?, speed?, text?, style?, anim?, transition?, sticker?, x?, y?, size? }
//   start = kde klip začíná na časové ose, in/out = jaký kus zdroje se použije.
//   speed = rychlost (2 = dvakrát rychleji) – na ose pak klip zabere (out − in) / speed.
//   Stopa „video“ je magnetická – klipy jdou za sebou bez mezer (jako v iMovie),
//   takže start se u ní dopočítává sám. Magnet jde v plném editoru vypnout
//   (magnet: false v projektu): klipy pak leží, kam je uživatel dal, a v mezerách
//   je černá. Průvodce má magnet vždy zapnutý.
//   transition = { type, duration } – přechod Z předchozího klipu DO tohoto.
//   Stopa „effect“ = efekty kamery nad videem (effect, amount, x, y – viz effects.js).
//   Při přechodu se klipy o jeho délku překrývají (stejně jako filtr xfade v FFmpegu).

import { api } from './api.js';
import { debounce } from './util.js';

export const S = {
  project: null,
  media: new Map(),
  sfx: [],
  music: [],
  features: {},
  selected: null,
  time: 0,
  playing: false,
  guided: false, // jednoduchý režim „Krok za krokem“ (guide.js)
  zoom: 60, // pixelů na sekundu
};

// ------------------------------------------------------------ události

const listeners = {};
export function on(evt, fn) { (listeners[evt] ||= new Set()).add(fn); }
export function emit(evt, data) { listeners[evt]?.forEach((fn) => fn(data)); }

export const uid = () => Math.random().toString(36).slice(2, 10);
export const speedOf = (c) => c.speed || 1;
/** Délka klipu na časové ose (ne ve zdrojovém souboru!). */
export const dur = (c) => (c.out - c.in) / speedOf(c);
/** Čas ve zdrojovém souboru, který se ukazuje v čase t na ose. */
export const srcTime = (c, t) => c.in + (t - c.start) * speedOf(c);
export const end = (c) => c.start + dur(c);
export const TRACKS = ['video', 'effect', 'text', 'sticker', 'audio'];
export const TRANSITION_TYPES = ['fade', 'black', 'slide'];
export const TR_PREFIX = 'tr:'; // výběr přechodu = „tr:<id klipu, do kterého se přechází>“

/** Menší mezera než tohle se bere jako „klipy na sebe navazují“ (zaokrouhlení, přichycení). */
export const GAP_EPS = 0.02;

/** Drží stopa Video klipy u sebe? Průvodce počítá s navazujícími klipy, tam je magnet vždy. */
export const isMagnetic = (p = S.project) => p?.magnet !== false || S.guided;

/** Navazuje klip c na předchozí klip prev (dá se mezi nimi dát přechod)? */
export const touches = (prev, c) => !!prev && c.start <= end(prev) + GAP_EPS;

/** Kde končí stopa Video – sem se přidávají nové klipy. */
export const videoEnd = (p = S.project) => p.tracks.video.reduce((m, c) => Math.max(m, end(c)), 0);

/**
 * Stopa Video bez magnetu: nejbližší začátek k `start`, kde se klip délky `length`
 * nepřekryje s ostatními klipy (s `selfId` se nepočítá – to je ten, kterým se hýbe).
 */
export function fitVideo(start, length, selfId = null, p = S.project) {
  const others = p.tracks.video.filter((c) => c.id !== selfId).sort((a, b) => a.start - b.start);
  let best = Math.max(0, start);
  let bestDist = Infinity;
  let from = 0; // začátek aktuální volné mezery
  for (const gapEnd of [...others.map((c) => c.start), Infinity]) {
    if (gapEnd - from >= length - GAP_EPS) {
      const s = Math.min(Math.max(start, from), gapEnd - length);
      const d = Math.abs(s - start);
      if (d < bestDist) { bestDist = d; best = Math.max(from, s); }
    }
    const c = others.find((x) => x.start === gapEnd);
    if (c) from = Math.max(from, end(c));
  }
  return best;
}

/** Skutečná délka přechodu – nikdy nesmí sníst víc než půlku kratšího z klipů. */
export function transitionDur(prev, c) {
  const tr = c?.transition;
  if (!prev || !tr || !TRANSITION_TYPES.includes(tr.type)) return 0;
  return Math.max(0, Math.min(tr.duration, dur(prev) / 2, dur(c) / 2));
}

// ------------------------------------------------------------ projekt

/** Prázdný projekt. Formát se nastaví sám podle prvního záběru (appendClips v actions.js). */
export function newProject() {
  return {
    version: 1,
    name: 'Moje video',
    format: 'landscape',
    textStyle: 'classic',
    tracks: { video: [], effect: [], text: [], sticker: [], audio: [] },
  };
}

export function normalize(p) {
  p.ducking = { enabled: true, amount: 0.25, ...p.ducking }; // ztišení hudby při řeči (ducking.js)
  p.tracks ||= {};
  for (const t of TRACKS) p.tracks[t] ||= [];
  if (isMagnetic(p)) {
    let t = 0;
    p.tracks.video.forEach((c, i, list) => {
      if (i === 0) delete c.transition; // první klip nemá z čeho přecházet
      c.start = t - transitionDur(list[i - 1], c);
      t = c.start + dur(c);
    });
  } else {
    // Bez magnetu: klipy zůstanou, kde jsou, jen se nesmí překrývat (pozdější se odsune).
    // Přechod jde jen mezi klipy, které na sebe navazují – roztažením od sebe zmizí.
    const list = p.tracks.video.sort((a, b) => a.start - b.start);
    list.forEach((c, i) => {
      const prev = list[i - 1];
      if (!prev) { delete c.transition; c.start = Math.max(0, c.start); return; }
      const prevEnd = end(prev);
      if (c.transition && c.start <= prevEnd + GAP_EPS) c.start = prevEnd - transitionDur(prev, c);
      else { delete c.transition; c.start = Math.max(c.start, prevEnd); }
    });
  }
  for (const name of ['effect', 'text', 'sticker', 'audio']) {
    for (const c of p.tracks[name]) c.start = Math.max(0, c.start);
    p.tracks[name].sort((a, b) => a.start - b.start);
  }
  return p;
}

export function projectDuration(p = S.project) {
  if (!p) return 0;
  let max = 0;
  for (const t of TRACKS) for (const c of p.tracks[t]) max = Math.max(max, end(c));
  return max;
}

export function hasContent(p = S.project) {
  return !!p && TRACKS.some((t) => p.tracks[t]?.length);
}

export function findClip(id, p = S.project) {
  if (!p || !id || id.startsWith(TR_PREFIX)) return null;
  for (const track of TRACKS) {
    const index = p.tracks[track].findIndex((c) => c.id === id);
    if (index >= 0) return { clip: p.tracks[track][index], track, index };
  }
  return null;
}

/** Vybraný přechod: { clip (do kterého se přechází), prev, index } nebo null. */
export function findTransition(sel = S.selected, p = S.project) {
  if (!p || !sel?.startsWith(TR_PREFIX)) return null;
  const list = p.tracks.video;
  const index = list.findIndex((c) => c.id === sel.slice(TR_PREFIX.length));
  return index > 0 ? { clip: list[index], prev: list[index - 1], index } : null;
}

/** Klip na stopě v daném čase. */
export function clipAt(track, t, p = S.project) {
  return p?.tracks[track].find((c) => t >= c.start && t < end(c)) || null;
}

// ------------------------------------------------------------ historie

const past = [];
const future = [];
const LIMIT = 150;
let lastKey = null;
let lastTime = 0;

/**
 * Každá změna projektu jde přes commit(), aby šla vrátit.
 * `key` sloučí rychlé po sobě jdoucí změny (psaní textu, posuvník) do jednoho kroku.
 */
export function commit(fn, { key = null } = {}) {
  const now = Date.now();
  if (!(key && key === lastKey && now - lastTime < 1500)) {
    past.push(JSON.stringify(S.project));
    if (past.length > LIMIT) past.shift();
  }
  lastKey = key;
  lastTime = now;
  future.length = 0;
  fn(S.project);
  normalize(S.project);
  changed();
}

function restore(json) {
  S.project = normalize(JSON.parse(json));
  if (!findClip(S.selected) && !findTransition(S.selected)) S.selected = null;
  lastKey = null;
  changed();
  emit('select');
}

export function undo() {
  if (!past.length) return false;
  future.push(JSON.stringify(S.project));
  restore(past.pop());
  return true;
}

export function redo() {
  if (!future.length) return false;
  past.push(JSON.stringify(S.project));
  restore(future.pop());
  return true;
}

export const canUndo = () => past.length > 0;
export const canRedo = () => future.length > 0;

export function setProject(p) {
  S.project = normalize(p);
  S.selected = null;
  S.time = 0;
  past.length = 0;
  future.length = 0;
  changed();
  emit('select');
  emit('time');
}

let dirty = false; // je v projektu změna, která ještě není na disku?

function changed() {
  dirty = true;
  emit('project');
  emit('history');
  emit('saving');
  save();
}

const save = debounce(async () => {
  dirty = false;
  try {
    await api.saveProject(S.project);
    emit('saved', true);
  } catch {
    dirty = true;
    emit('saved', false);
  }
}, 700);

// Zavření okna hned po změně (dřív, než uběhne 0,7 s): uložit ihned.
// keepalive = prohlížeč požadavek dokončí, i když stránka už zmizela.
window.addEventListener('pagehide', () => {
  if (!dirty || !S.project) return;
  fetch('/api/project', {
    method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(S.project),
  }).catch(() => {});
});

// ------------------------------------------------------------ výběr a čas

export function select(id) {
  if (S.selected === id) return;
  S.selected = id;
  emit('select');
}

export function setTime(t) {
  S.time = Math.max(0, Math.min(t, projectDuration()));
  emit('time');
}

export function setMedia(list) {
  for (const m of list) S.media.set(m.id, m);
  emit('media');
}
