// Drobnosti: formátování času, toasty, tooltipy, konfety, modální okno.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const icon = (name) => `<svg><use href="#i-${name}"/></svg>`;

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 75.3 → „1:15.3“ */
export function fmtTime(t, decimals = 1) {
  const f = 10 ** decimals;
  t = Math.round(Math.max(0, t || 0) * f) / f; // zaokrouhlit dřív, jinak by 59,96 s bylo „0:60.0“
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  const ss = s.toFixed(decimals).padStart(decimals ? 3 + decimals : 2, '0');
  return `${m}:${ss}`;
}

/** Číslo s desetinnou čárkou, jak se píše česky: 3.5 → „3,5“. */
export const num = (v, decimals = 1) => v.toFixed(decimals).replace('.', ',');

/** Český tvar podle počtu: plural(1, 'pauza', 'pauzy', 'pauz') → „pauza“, 3 → „pauzy“, 5 → „pauz“. */
export const plural = (n, one, few, many) => (n === 1 ? one : n >= 2 && n <= 4 ? few : many);

export function fmtDur(t) {
  if (t < 60) return `${num(t)} s`;
  return fmtTime(t, 0);
}

export function debounce(fn, ms) {
  let id;
  return (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), ms); };
}

export const isEco = () => document.body.classList.contains('eco');

// ------------------------------------------------------------ toasty

export function toast(message, { type = 'info', icon: ico = null, timeout = 3800 } = {}) {
  const icons = { info: '💡', success: '✅', error: '😬', busy: '⏳' };
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span class="t-ico">${ico || icons[type]}</span><span class="t-msg"></span>`;
  el.querySelector('.t-msg').textContent = message;
  $('#toasts').append(el);
  let timer;
  const handle = {
    update(msg) { el.querySelector('.t-msg').textContent = msg; return handle; },
    close() {
      clearTimeout(timer);
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 350);
    },
  };
  if (timeout) timer = setTimeout(handle.close, timeout);
  return handle;
}

// ------------------------------------------------------------ tooltipy

export function initTooltips() {
  const tip = $('#tooltip');
  let current = null;
  document.addEventListener('mouseover', (e) => {
    const target = e.target.closest('[data-tip]');
    if (target === current) return;
    current = target;
    if (!target) return tip.classList.remove('show');
    tip.textContent = target.dataset.tip;
    const r = target.getBoundingClientRect();
    const w = tip.offsetWidth;
    const left = clamp(r.left + r.width / 2 - w / 2, 8, innerWidth - w - 8);
    const above = r.top > 50;
    tip.style.left = `${left}px`;
    tip.style.top = `${above ? r.top - 36 : r.bottom + 8}px`;
    tip.classList.add('show');
  });
  document.addEventListener('pointerdown', () => { tip.classList.remove('show'); current = null; });
}

// ------------------------------------------------------------ modální okno

let closeCurrent = null;

export function openModal(html, { onClose } = {}) {
  closeCurrent?.(); // okno přes okno: to staré pořádně zavřít (jinak by v něm zůstaly posluchače)
  const modal = $('#modal');
  // Každé okno má vlastní vnitřní prvek: posluchače z minulého okna na něm nezůstanou
  // a po zavření je body.isConnected === false (podle toho běžící úloha pozná, že okno zmizelo).
  const body = document.createElement('div');
  body.innerHTML = html;
  $('#modal-body').replaceChildren(body);
  modal.hidden = false;
  const close = () => {
    if (closeCurrent !== close) return;
    closeCurrent = null;
    modal.hidden = true;
    body.remove();
    modal.removeEventListener('click', clickHandler);
    document.removeEventListener('keydown', keyHandler);
    onClose?.();
  };
  closeCurrent = close;
  const clickHandler = (e) => {
    if (e.target === modal || e.target.closest('[data-close]')) close();
  };
  const keyHandler = (e) => { if (e.key === 'Escape') close(); };
  modal.addEventListener('click', clickHandler);
  document.addEventListener('keydown', keyHandler);
  return { body, close };
}

export function confirmDialog({ title, text, ok = 'Ano', cancel = 'Zrušit', emoji = '🤔' }) {
  return new Promise((resolve) => {
    let answer = false;
    const m = openModal(`
      <div class="center">
        <div style="font-size:46px;margin:4px 0 10px">${emoji}</div>
        <h2>${esc(title)}</h2>
        <p class="lead">${esc(text)}</p>
        <div class="btn-row">
          <button class="btn" data-close>${esc(cancel)}</button>
          <button class="btn primary" data-ok>${esc(ok)}</button>
        </div>
      </div>`, { onClose: () => resolve(answer) });
    m.body.querySelector('[data-ok]').addEventListener('click', () => { answer = true; m.close(); });
  });
}

// ------------------------------------------------------------ konfety 🎉

export function confetti() {
  if (isEco()) return;
  const canvas = $('#confetti');
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = innerWidth * dpr;
  canvas.height = innerHeight * dpr;
  ctx.scale(dpr, dpr);
  const colors = ['#8B6CFF', '#FF4FA3', '#FFB547', '#3DDCD0', '#4ADE80', '#FFFFFF'];
  const parts = Array.from({ length: 170 }, () => ({
    x: innerWidth / 2 + (Math.random() - .5) * 200,
    y: innerHeight * .45,
    vx: (Math.random() - .5) * 18,
    vy: -Math.random() * 16 - 6,
    r: Math.random() * Math.PI,
    vr: (Math.random() - .5) * .4,
    w: 6 + Math.random() * 6,
    h: 8 + Math.random() * 8,
    c: colors[(Math.random() * colors.length) | 0],
  }));
  const start = performance.now();
  (function frame(now) {
    const age = (now - start) / 1000;
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of parts) {
      p.vy += .45; p.vx *= .985; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - age / 3);
      ctx.translate(p.x, p.y); ctx.rotate(p.r);
      ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (age < 3) requestAnimationFrame(frame);
    else ctx.clearRect(0, 0, innerWidth, innerHeight);
  })(start);
}

/** Posuvník s barevnou výplní – CSS potřebuje znát procento. */
export function paintRange(input) {
  const p = ((input.value - input.min) / (input.max - input.min)) * 100;
  input.style.setProperty('--p', `${p}%`);
}
