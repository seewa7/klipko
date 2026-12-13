// Okno „Uložit video“ – výběr kvality, průběh a oslava na konci.

import { api, waitForJob } from './api.js';
import { pause } from './player.js';
import { S } from './store.js';
import { duckingForExport } from './ducking.js';
import { looksForExport } from './looks.js';
import { uploadStickers } from './stickers.js';
import { textImages } from './textimg.js';
import { confetti, esc, icon, openModal, toast } from './util.js';

const QUALITIES = [
  { id: 'fast', emoji: '⚡', title: 'Rychle', text: 'Menší soubor, hotové dřív. Na mobil a sociální sítě úplně stačí.' },
  { id: 'hd', emoji: '💎', title: 'Vysoká kvalita', text: 'Plné HD 1080p. Trvá déle, ale vypadá nejlíp.' },
];
const FORMAT_NAME = { landscape: 'na šířku (YouTube)', portrait: 'na výšku (TikTok, Reels)', square: 'čtverec (Instagram)' };

let quality = 'hd';

export function openExport() {
  pause();
  if (!S.project.tracks.video.length) {
    toast('Nejdřív dej na časovou osu aspoň jedno video nebo fotku 🎬');
    return;
  }
  const m = openModal(`
    <h2 id="export-title">Uložit video</h2>
    <p class="lead">Formát: <b>${FORMAT_NAME[S.project.format]}</b>. Vyber, jak ho chceš uložit:</p>
    <div class="q-options">
      ${QUALITIES.map((q) => `
        <button class="q-opt ${q.id === quality ? 'active' : ''}" data-q="${q.id}">
          <div class="q-emoji">${q.emoji}</div><h4>${q.title}</h4><p>${q.text}</p>
        </button>`).join('')}
    </div>
    <button class="btn primary big block shine" data-start>${icon('download')}Vytvořit video</button>`);

  m.body.addEventListener('click', (e) => {
    const opt = e.target.closest('[data-q]');
    if (opt) {
      quality = opt.dataset.q;
      m.body.querySelectorAll('[data-q]').forEach((b) => b.classList.toggle('active', b === opt));
    }
    if (e.target.closest('[data-start]')) run(m);
  });
}

async function run(m) {
  const C = 2 * Math.PI * 70;
  m.body.innerHTML = `
    <div class="center">
      <h2>Vytvářím tvoje video…</h2>
      <p class="lead">Klidně si zatím dojdi pro pití 🥤</p>
      <div class="progress-ring">
        <svg viewBox="0 0 170 170"><circle class="bgc" cx="85" cy="85" r="70"/>
        <circle class="fgc" cx="85" cy="85" r="70" stroke-dasharray="${C}" stroke-dashoffset="${C}"/></svg>
        <div class="pct">0 %</div>
      </div>
    </div>`;
  const ring = m.body.querySelector('.fgc');
  const pct = m.body.querySelector('.pct');

  let job;
  try {
    await uploadStickers(S.project);
    const texts = await textImages(S.project, quality);
    job = await api.startExport(S.project, quality, duckingForExport(), looksForExport(S.project), texts);
    job = await waitForJob(job, (j) => {
      ring.style.strokeDashoffset = C * (1 - j.progress);
      pct.textContent = `${Math.round(j.progress * 100)} %`;
    });
  } catch (e) {
    job = { status: 'error', message: e.message, detail: e.detail };
  }
  if (!m.body.isConnected) {
    // okno mezitím někdo zavřel – výsledek aspoň oznámíme
    if (job.status === 'done') toast(`Video je hotové: ${job.result.file}`, { type: 'success', timeout: 8000 });
    else toast(job.message, { type: 'error', timeout: 8000 });
    return;
  }

  if (job.status === 'done') {
    const { file, warnings } = job.result;
    m.body.innerHTML = `
      <div class="center">
        <div class="done-badge">${icon('check')}</div>
        <h2>Hotovo! 🎉</h2>
        <p class="lead">Video je uložené jako <b>${esc(file)}</b></p>
        ${warnings.map((w) => `<p class="lead" style="color:var(--amber)">⚠️ ${esc(w)}</p>`).join('')}
        <div class="btn-row">
          <a class="btn" href="/exports/${encodeURIComponent(file)}" download>${icon('download')}Stáhnout</a>
          <button class="btn primary" data-reveal>${icon('folder')}Otevřít složku</button>
        </div>
      </div>`;
    m.body.querySelector('[data-reveal]').addEventListener('click', () => api.reveal(file));
    confetti();
  } else {
    m.body.innerHTML = `
      <div class="center">
        <div style="font-size:50px">😬</div>
        <h2>Tohle se nepovedlo</h2>
        <p class="lead">${esc(job.message)}</p>
        <div class="btn-row"><button class="btn" data-close>Zavřít</button></div>
        ${job.detail ? `<details class="err"><summary>Technické detaily (pro učitele 🤓)</summary><pre>${esc(job.detail)}</pre></details>` : ''}
      </div>`;
  }
}
