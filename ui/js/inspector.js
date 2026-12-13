// Pravý panel „Vlastnosti“ – co jde s vybraným klipem udělat.

import {
  DEFAULT_TRANSITION_DUR, SPEEDS, TRANSITION_NAMES, applyLookToAll, applyTransitionEverywhere, deleteSelected, setSpeed,
  setTransition, splitAtPlayhead, updateClip,
} from './actions.js';
import { TRANSITION_HINTS, effectDemo, transitionDemo } from './panels.js';
import { S, dur, findClip, findTransition, on, speedOf, transitionDur } from './store.js';
import { isDucked } from './ducking.js';
import { DEFAULT_LOOK, PRESETS, lookFilter, presetFilter } from './looks.js';
import { EFFECT, EFFECTS } from './effects.js';
import { STICKER_ANIMS, stickerImage } from './stickers.js';
import { $, $$, esc, fmtDur, icon, num, paintRange } from './util.js';

const STYLES = [['classic', 'Titulek'], ['tiktok', 'TikTok'], ['title', 'Nadpis']];
const ANIMS = [['pop', 'Vyskočí'], ['slide', 'Přiletí'], ['fade', 'Objeví se'], ['type', 'Psací stroj'], ['none', 'Žádná']];

let root;
let shownId = null;

export function initInspector() {
  root = $('#inspector');
  on('select', () => render(true));
  on('project', () => render(false));
  on('focus-text', () => {
    const ta = $('textarea', root);
    ta?.focus();
    ta?.select();
  });
  render(true);
}

function render(force) {
  const found = findClip(S.selected);
  const tr = findTransition();
  const id = found || tr ? S.selected : null;
  // Když uživatel zrovna píše nebo táhne posuvníkem, panel nepřekreslujeme (ztratil by kurzor).
  if (!force && id === shownId && root.contains(document.activeElement) && document.activeElement !== document.body) {
    updateLive(found);
    return;
  }
  shownId = id;
  root.classList.remove('swap');
  void root.offsetWidth;
  root.classList.add('swap');
  if (tr) return renderTransition(tr);
  if (!found) return renderEmpty();
  if (found.track === 'text') return renderText(found.clip);
  if (found.track === 'sticker') return renderSticker(found.clip);
  if (found.track === 'effect') return renderEffect(found.clip);
  renderMedia(found.clip, found.track);
}

function updateLive(found) {
  const d = $('[data-dur]', root);
  if (d && found) d.textContent = fmtDur(dur(found.clip));
  const tr = findTransition();
  const eff = $('[data-eff]', root);
  if (tr && eff) eff.innerHTML = effNote(tr);
}

function effNote({ prev, clip }) {
  const want = clip.transition?.duration ?? DEFAULT_TRANSITION_DUR;
  const real = transitionDur(prev, clip) || Math.min(want, dur(prev) / 2, dur(clip) / 2);
  return real < want - 0.05 ? `⚠️ Klipy jsou krátké, přechod potrvá jen ${num(real)} s` : '';
}

function renderTransition(tr) {
  const { clip, prev } = tr;
  const type = clip.transition?.type || 'none';
  const d = clip.transition?.duration ?? DEFAULT_TRANSITION_DUR;
  const name = (c) => esc(S.media.get(c.mediaId)?.name ?? '?');
  const types = [['none', 'Žádný'], ...Object.entries(TRANSITION_NAMES)];
  root.innerHTML = `
    <h2>Přechod</h2>
    <div class="sub">${name(prev)} → ${name(clip)}</div>
    <div class="field">
      <div class="label">Druh</div>
      <div class="tr-grid">
        ${types.map(([k, l]) => `
          <button class="tr-card ${k === type ? 'active' : ''}" data-type="${k}">
            ${transitionDemo(k)}<b>${l}</b><small>${TRANSITION_HINTS[k]}</small>
          </button>`).join('')}
      </div>
    </div>
    ${type !== 'none' ? `
      <div class="field">
        <label>Délka <span class="val" data-trdur>${num(d)} s</span></label>
        <input type="range" min="0.2" max="2.5" step="0.1" value="${d}" data-input="trdur">
        <div class="sub" data-eff style="margin:8px 0 0;color:var(--amber)">${effNote(tr)}</div>
      </div>
      <div class="insp-actions">
        <button class="btn" data-act="all">${icon('sparkles')}Všude</button>
        <button class="btn danger" data-act="remove">${icon('trash')}Odebrat</button>
      </div>` : ''}`;

  $('.tr-grid', root).addEventListener('click', (e) => {
    const card = e.target.closest('.tr-card');
    if (!card) return;
    if (card.dataset.type === 'none') setTransition(clip.id, null);
    else setTransition(clip.id, { type: card.dataset.type });
    render(true); // přepnout zobrazení posuvníku a tlačítek
  });
  const range = $('[data-input="trdur"]', root);
  if (range) {
    paintRange(range);
    range.addEventListener('input', () => {
      paintRange(range);
      $('[data-trdur]', root).textContent = `${num((+range.value))} s`;
      setTransition(clip.id, { duration: +range.value }, `trdur-${clip.id}`);
    });
  }
  $('[data-act="all"]', root)?.addEventListener('click', () => {
    const c = findTransition()?.clip;
    if (c?.transition) applyTransitionEverywhere(c.transition.type, c.transition.duration);
  });
  $('[data-act="remove"]', root)?.addEventListener('click', () => {
    setTransition(clip.id, null);
    render(true);
  });
}

function renderEmpty() {
  root.innerHTML = `
    <div class="insp-empty">
      <div class="cursor-art">${icon('cursor')}</div>
      <p><b style="color:var(--text)">Nic není vybráno</b><br>Klikni na klip v časové ose a tady ho upravíš.</p>
      <div class="shortcuts">
        <kbd>Mezerník</kbd><span>Přehrát / zastavit</span>
        <kbd>S</kbd><span>Rozdělit klip</span>
        <kbd>Delete</kbd><span>Smazat klip</span>
        <kbd>Ctrl+Z</kbd><span>Vrátit zpět</span>
        <kbd>← →</kbd><span>Posun o sekundu</span>
      </div>
    </div>`;
}

function volumeField(clip) {
  const v = Math.round((clip.volume ?? 1) * 100);
  return `
    <div class="field">
      <label>Hlasitost <span class="val" data-vol>${v} %</span></label>
      <input type="range" min="0" max="200" step="5" value="${v}" data-input="volume">
    </div>`;
}

function renderMedia(clip, track) {
  const m = S.media.get(clip.mediaId);
  const kind = m?.kind === 'image' ? 'Fotka' : track === 'audio' ? 'Zvuk' : 'Video';
  root.innerHTML = `
    <h2>${kind}</h2>
    <div class="sub">${esc(m?.name ?? 'Soubor chybí')} · <span data-dur>${fmtDur(dur(clip))}</span></div>
    ${m?.urls.thumb ? `<img class="insp-thumb" src="${m.urls.thumb}" alt="" style="filter:${lookFilter(clip.look)}" data-look-thumb>` : ''}
    ${track === 'video' ? lookFields(clip, m) : ''}
    ${m?.kind === 'image' ? `
      <div class="field">
        <label>Jak dlouho se ukáže <span class="val" data-imgdur>${num(dur(clip))} s</span></label>
        <input type="range" min="1" max="15" step="0.5" value="${dur(clip)}" data-input="imgdur">
      </div>` : ''}
    ${m?.hasAudio || track === 'audio' ? volumeField(clip) : ''}
    ${track === 'audio' ? `
      <label class="switch-row field">
        <span><b>Ztišit, když se mluví</b><small>Nastavení síly je v panelu Zvuky</small></span>
        <input type="checkbox" class="switch" data-input="duck" ${isDucked(clip) ? 'checked' : ''}>
      </label>` : ''}
    ${m && m.kind !== 'image' ? `
      <div class="field">
        <div class="label">Rychlost</div>
        <div class="chips" data-speeds>
          ${SPEEDS.map(([v, l, hint]) => `<button data-speed="${v}" data-tip="${hint}" class="${speedOf(clip) === v ? 'active' : ''}">${l}</button>`).join('')}
        </div>
      </div>` : ''}
    <div class="insp-actions">
      <button class="btn" data-act="split">${icon('scissors')}Rozdělit</button>
      <button class="btn danger" data-act="delete">${icon('trash')}Smazat</button>
    </div>`;
  bind(clip);
  $('.look-grid', root)?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-preset]');
    if (!card) return;
    const look = { ...DEFAULT_LOOK, ...findClip(clip.id)?.clip.look, preset: card.dataset.preset, strength: 1 };
    updateClip(clip.id, { look });
    render(true); // ukázat/schovat posuvník síly
  });
  $('[data-act="look-reset"]', root)?.addEventListener('click', () => { updateClip(clip.id, { look: null }); render(true); });
  $('[data-act="look-all"]', root)?.addEventListener('click', () => applyLookToAll(findClip(clip.id)?.clip.look));
  $('[data-speeds]', root)?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-speed]');
    if (!btn) return;
    $$('[data-speed]', root).forEach((b) => b.classList.toggle('active', b === btn));
    setSpeed(clip.id, +btn.dataset.speed);
  });
}

const ADJUST = [['brightness', 'Jas'], ['contrast', 'Kontrast'], ['saturation', 'Sytost']];

function lookFields(clip, m) {
  const look = { ...DEFAULT_LOOK, ...clip.look };
  const pct = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)} %`;
  const adjusted = ADJUST.some(([k]) => look[k]);
  return `
    <div class="field">
      <div class="label">Filtr <button class="mini-link" data-act="look-all">Použít na všechny</button></div>
      <div class="look-grid">
        ${PRESETS.map((p) => `
          <button class="look-card ${look.preset === p.id ? 'active' : ''}" data-preset="${p.id}">
            <span class="lk-thumb">${m?.urls.thumb ? `<img src="${m.urls.thumb}" alt="" style="filter:${presetFilter(p.id)}">` : ''}</span>
            <span class="lk-name">${p.name}</span>
          </button>`).join('')}
      </div>
    </div>
    ${look.preset !== 'none' ? `
      <div class="field">
        <label>Síla filtru <span class="val" data-val="strength">${Math.round(look.strength * 100)} %</span></label>
        <input type="range" min="0" max="100" step="5" value="${Math.round(look.strength * 100)}" data-input="look" data-key="strength">
      </div>` : ''}
    <details class="adjust" ${adjusted ? 'open' : ''}>
      <summary>Upravit ručně (jas, kontrast, sytost)</summary>
      ${ADJUST.map(([k, l]) => `
        <div class="field">
          <label>${l} <span class="val" data-val="${k}">${pct(look[k])}</span></label>
          <input type="range" min="-100" max="100" step="5" value="${Math.round(look[k] * 100)}" data-input="look" data-key="${k}" class="bipolar">
        </div>`).join('')}
      <button class="btn block" data-act="look-reset">Vrátit původní</button>
    </details>`;
}

function renderEffect(clip) {
  const fx = EFFECT[clip.effect] || EFFECTS[0];
  const amount = Math.round((clip.amount ?? fx.amount) * 100);
  // bod přiblížení ukazujeme na záběru, který je pod efektem
  const under = S.project.tracks.video.find((c) => clip.start >= c.start && clip.start < c.start + dur(c)) || S.project.tracks.video[0];
  const thumb = under && S.media.get(under.mediaId)?.urls.thumb;
  // náhled bodu ve tvaru videa; na výšku užší, ať panel nepřeroste
  const [aspect, width] = { portrait: ['9 / 16', '45%'], square: ['1', '70%'] }[S.project.format] || ['16 / 9', '100%'];
  const near = (v) => [0, 0.5, 1].reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
  root.innerHTML = `
    <h2>Efekt</h2>
    <div class="sub">${fx.emoji} ${fx.name} · <span data-dur>${fmtDur(dur(clip))}</span></div>
    <div class="field">
      <div class="label">Druh</div>
      <div class="tr-grid" data-effects>
        ${EFFECTS.map((e) => `
          <button class="tr-card ${e.id === clip.effect ? 'active' : ''}" data-effect="${e.id}">
            ${effectDemo(e.id, thumb)}<b>${e.name}</b><small>${e.hint}</small>
          </button>`).join('')}
      </div>
    </div>
    <div class="field">
      <label>Síla <span class="val" data-fx-amount>${amount} %</span></label>
      <input type="range" min="${clip.effect === 'shake' ? 2 : 5}" max="${clip.effect === 'shake' ? 20 : 50}" step="1" value="${amount}" data-input="fx-amount">
    </div>
    ${fx.focus ? `
      <div class="field">
        <div class="label">Kam přiblížit</div>
        <div class="fx-focus" data-focus style="aspect-ratio:${aspect};width:${width};${thumb ? `background-image:url('${thumb}')` : ''}">
          ${[0, 0.5, 1].map((fy) => [0, 0.5, 1].map((fx_) => `
            <button data-fx="${fx_}" data-fy="${fy}" aria-label="Bod přiblížení"
              class="${near(clip.x ?? 0.5) === fx_ && near(clip.y ?? 0.5) === fy ? 'active' : ''}"></button>`).join('')).join('')}
        </div>
      </div>` : ''}
    <p class="sub">💡 Délku změníš tažením za kraj efektu na časové ose.</p>
    <div class="insp-actions">
      <button class="btn" data-act="split">${icon('scissors')}Rozdělit</button>
      <button class="btn danger" data-act="delete">${icon('trash')}Smazat</button>
    </div>`;
  bind(clip);
  $('[data-effects]', root).addEventListener('click', (e) => {
    const card = e.target.closest('[data-effect]');
    if (!card || card.dataset.effect === findClip(clip.id)?.clip.effect) return;
    updateClip(clip.id, { effect: card.dataset.effect, amount: EFFECT[card.dataset.effect].amount });
    render(true); // jiná síla a bod přiblížení
  });
  $('[data-focus]', root)?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fx]');
    if (!btn) return;
    $$('[data-fx]', root).forEach((b) => b.classList.toggle('active', b === btn));
    updateClip(clip.id, { x: +btn.dataset.fx, y: +btn.dataset.fy });
  });
}

function renderText(clip) {
  root.innerHTML = `
    <h2>Text</h2>
    <div class="sub">Na obrazovce <span data-dur>${fmtDur(dur(clip))}</span></div>
    <div class="field">
      <label>Co tam má být napsané</label>
      <textarea class="input" rows="3" data-input="text">${esc(clip.text)}</textarea>
    </div>
    <div class="field">
      <div class="label">Vzhled</div>
      <div class="chips" data-group="style">
        ${STYLES.map(([k, l]) => `<button data-val="${k}" class="${clip.style === k ? 'active' : ''}">${l}</button>`).join('')}
      </div>
    </div>
    <div class="field">
      <div class="label">Animace</div>
      <div class="chips" data-group="anim">
        ${ANIMS.map(([k, l]) => `<button data-val="${k}" class="${(clip.anim || 'none') === k ? 'active' : ''}">${l}</button>`).join('')}
      </div>
    </div>
    <div class="insp-actions">
      <button class="btn" data-act="split">${icon('scissors')}Rozdělit</button>
      <button class="btn danger" data-act="delete">${icon('trash')}Smazat</button>
    </div>`;
  bind(clip);
}

function renderSticker(clip) {
  const size = Math.round(clip.size * 100);
  root.innerHTML = `
    <h2>Nálepka</h2>
    <div class="sub">Na obrazovce <span data-dur>${fmtDur(dur(clip))}</span></div>
    <div class="insp-sticker ${clip.anim}"><img src="${stickerImage(clip.sticker)}" alt="${esc(clip.sticker)}"></div>
    <div class="field">
      <div class="label">Animace</div>
      <div class="chips" data-group="anim">
        ${Object.entries(STICKER_ANIMS).map(([k, l]) => `<button data-val="${k}" class="${clip.anim === k ? 'active' : ''}">${l}</button>`).join('')}
      </div>
    </div>
    <div class="field">
      <label>Velikost <span class="val" data-size>${size} %</span></label>
      <input type="range" min="8" max="70" step="1" value="${size}" data-input="size">
    </div>
    <p class="sub">💡 Nálepku posuneš tak, že ji v náhledu chytíš myší.</p>
    <div class="insp-actions">
      <button class="btn" data-act="split">${icon('scissors')}Rozdělit</button>
      <button class="btn danger" data-act="delete">${icon('trash')}Smazat</button>
    </div>`;
  bind(clip);
  $('[data-group="anim"]', root).addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (btn) $('.insp-sticker', root).className = `insp-sticker ${btn.dataset.val}`;
  });
}

function bind(clip) {
  const id = clip.id;
  for (const input of $$('[data-input]', root)) {
    if (input.type === 'range') paintRange(input);
    input.addEventListener('input', () => {
      const kind = input.dataset.input;
      if (kind === 'text') updateClip(id, { text: input.value }, `text-${id}`);
      if (kind === 'volume') {
        paintRange(input);
        $('[data-vol]', root).textContent = `${input.value} %`;
        updateClip(id, { volume: input.value / 100 }, `vol-${id}`);
      }
      if (kind === 'duck') updateClip(id, { duck: input.checked });
      if (kind === 'look') {
        const k = input.dataset.key;
        const v = input.value / 100;
        paintRange(input);
        $(`[data-val="${k}"]`, root).textContent = k === 'strength' ? `${input.value} %` : `${v > 0 ? '+' : ''}${input.value} %`;
        const look = { ...DEFAULT_LOOK, ...findClip(id)?.clip.look, [k]: v };
        updateClip(id, { look }, `look-${k}-${id}`);
        const thumb = $('[data-look-thumb]', root);
        if (thumb) thumb.style.filter = lookFilter(look);
      }
      if (kind === 'fx-amount') {
        paintRange(input);
        $('[data-fx-amount]', root).textContent = `${input.value} %`;
        updateClip(id, { amount: input.value / 100 }, `fx-amount-${id}`);
      }
      if (kind === 'size') {
        paintRange(input);
        $('[data-size]', root).textContent = `${input.value} %`;
        updateClip(id, { size: input.value / 100 }, `size-${id}`);
      }
      if (kind === 'imgdur') {
        paintRange(input);
        $('[data-imgdur]', root).textContent = `${num((+input.value))} s`;
        const c = findClip(id)?.clip;
        if (c) updateClip(id, { out: c.in + +input.value }, `dur-${id}`);
      }
    });
  }
  for (const group of $$('[data-group]', root)) {
    group.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-val]');
      if (!btn) return;
      $$('button', group).forEach((b) => b.classList.toggle('active', b === btn));
      updateClip(id, { [group.dataset.group]: btn.dataset.val });
      if (group.dataset.group === 'style') S.project.textStyle = btn.dataset.val; // příští text bude stejný
    });
  }
  $('[data-act="split"]', root)?.addEventListener('click', splitAtPlayhead);
  $('[data-act="delete"]', root)?.addEventListener('click', deleteSelected);
}
