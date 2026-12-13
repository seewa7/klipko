// Vstupní bod: načte stav, úvodní obrazovku, hlavičku a klávesové zkratky.

import { autoSubtitles, deleteSelected, pollMedia, splitAtPlayhead, uploadFiles } from './actions.js';
import { api } from './api.js';
import { openExport } from './exporter.js';
import { initGuide, leaveGuide, savedStep, startGuide } from './guide.js';
import { openMagic } from './magic.js';
import { removeSilence } from './silence.js';
import { initInspector } from './inspector.js';
import { initPanels } from './panels.js';
import { initPlayer, pause, toggle } from './player.js';
import {
  S, canRedo, canUndo, commit, hasContent, newProject, normalize, on, projectDuration, redo, setMedia, setProject, setTime,
  undo,
} from './store.js';
import { initTimeline, setZoom } from './timeline.js';
import { $, $$, confirmDialog, initTooltips, toast } from './util.js';

// ------------------------------------------------------------ start

async function boot() {
  try {
    if (localStorage.getItem('klipko-eco') === '1') document.body.classList.add('eco');
  } catch { /* soukromé okno apod. */ }

  initTooltips();
  initWelcome();

  let state;
  try {
    state = await api.state();
  } catch {
    toast('Nepodařilo se spojit s programem. Spustil jsi ho přes run.py?', { type: 'error', timeout: 0 });
    return;
  }
  S.features = state.features;
  S.sfx = state.sfx;
  S.music = state.music || [];
  setMedia(state.media);
  if (state.features.ffmpegError) toast(state.features.ffmpegError, { type: 'error', timeout: 0 });
  if (state.media.some((m) => m.status === 'queued' || m.status === 'processing')) pollMedia();

  initPlayer();
  initTimeline();
  initPanels();
  initInspector();
  initGuide();
  initTopbar();
  initKeys();
  initFileDrop();

  if (state.project && hasContent(state.project)) {
    // pro „Pokračovat“, editor se otevře až po kliknutí; normalize doplní stopy z novější verze (efekty)
    S.project = normalize(state.project);
    $('#continue-btn').hidden = false;
  }
}

// ------------------------------------------------------------ úvodní obrazovka

function initWelcome() {
  const modes = $('#modes');
  // světlo karty sleduje myš
  modes.addEventListener('pointermove', (e) => {
    const card = e.target.closest('.tpl');
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${e.clientX - r.left}px`);
    card.style.setProperty('--my', `${e.clientY - r.top}px`);
  });
  modes.addEventListener('click', async (e) => {
    const mode = e.target.closest('[data-mode]');
    if (!mode) return;
    if (hasContent(S.project)) {
      const ok = await confirmDialog({
        title: 'Začít nový projekt?', emoji: '✨',
        text: 'Rozdělaný projekt se nahradí novým. Soubory v knihovně ti zůstanou. '
          + 'Chceš-li v něm pokračovat, klikni dole na „Pokračovat v rozdělaném projektu“.',
        ok: 'Začít znovu',
      });
      if (!ok) return;
    }
    openEditor(newProject(), mode.dataset.mode === 'guide' ? 0 : null);
  });
  // rozdělaný projekt se otevře tam, kde uživatel skončil (v průvodci, nebo v editoru)
  $('#continue-btn').addEventListener('click', () => openEditor(S.project, savedStep()));
}

/** guideStep = krok průvodce, kde začít, nebo null pro plný editor. */
function openEditor(project, guideStep = null) {
  const welcome = $('#welcome');
  const app = $('#app');
  welcome.classList.add('leaving');
  setTimeout(() => {
    welcome.hidden = true;
    welcome.classList.remove('leaving');
    app.hidden = false;
    app.classList.add('entering');
    setTimeout(() => app.classList.remove('entering'), 900);
    setProject(project);
    if (guideStep === null) leaveGuide(false);
    else startGuide(guideStep);
    $('#project-name').value = S.project.name;
    updateFormatSwitch();
  }, 380);
}

function goHome() {
  pause();
  $('#app').hidden = true;
  $('#welcome').hidden = false;
  $('#continue-btn').hidden = !hasContent(S.project);
}

// ------------------------------------------------------------ hlavička

function initTopbar() {
  $('#home-btn').addEventListener('click', goHome);
  $('#undo-btn').addEventListener('click', undo);
  $('#redo-btn').addEventListener('click', redo);
  $('#export-btn').addEventListener('click', openExport);
  $('#split-btn').addEventListener('click', splitAtPlayhead);
  $('#delete-btn').addEventListener('click', deleteSelected);
  $('#autosub-btn').addEventListener('click', autoSubtitles);
  $('#silence-btn').addEventListener('click', removeSilence);
  $('#magic-btn').addEventListener('click', openMagic);

  const name = $('#project-name');
  name.addEventListener('input', () => commit((p) => { p.name = name.value || 'Můj projekt'; }, { key: 'name' }));
  name.addEventListener('keydown', (e) => e.key === 'Enter' && name.blur());

  $('#format-switch').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-format]');
    if (!btn || btn.dataset.format === S.project.format) return;
    commit((p) => { p.format = btn.dataset.format; });
  });
  on('project', updateFormatSwitch);

  const eco = $('#eco-btn');
  const paintEco = () => eco.classList.toggle('on', document.body.classList.contains('eco'));
  paintEco();
  eco.addEventListener('click', () => {
    const onNow = document.body.classList.toggle('eco');
    try { localStorage.setItem('klipko-eco', onNow ? '1' : '0'); } catch { /* nevadí */ }
    paintEco();
    toast(onNow ? 'Úsporný režim zapnutý – méně animací, víc výkonu 🍃' : 'Úsporný režim vypnutý ✨', { timeout: 2200 });
  });

  on('history', () => {
    $('#undo-btn').disabled = !canUndo();
    $('#redo-btn').disabled = !canRedo();
  });
  const saveState = $('#save-state');
  on('saving', () => { saveState.classList.add('saving'); saveState.querySelector('.label').textContent = 'Ukládám…'; });
  on('saved', (ok) => {
    saveState.classList.remove('saving');
    saveState.querySelector('.label').textContent = ok ? 'Uloženo' : 'Neuloženo!';
  });
}

function updateFormatSwitch() {
  if (!S.project) return;
  const buttons = $$('#format-switch button');
  const active = buttons.find((b) => b.dataset.format === S.project.format);
  buttons.forEach((b) => b.classList.toggle('active', b === active));
  if (!active || !active.offsetWidth) return;
  const ind = $('#format-switch .seg-indicator');
  ind.style.width = `${active.offsetWidth}px`;
  ind.style.transform = `translateX(${active.offsetLeft}px)`;
}
window.addEventListener('resize', updateFormatSwitch);

// ------------------------------------------------------------ klávesnice

function initKeys() {
  document.addEventListener('keydown', (e) => {
    if ($('#app').hidden || !$('#modal').hidden) return;
    const typing = e.target.closest?.('input, textarea, [contenteditable]') && e.target.type !== 'range';
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if (mod && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); return redo(); }
    if (mod && e.key.toLowerCase() === 'e') { e.preventDefault(); return openExport(); }
    if (typing || mod) return;
    const step = e.shiftKey ? 5 : 1;
    switch (e.key) {
      case ' ': e.preventDefault(); toggle(); break;
      case 's': case 'S': splitAtPlayhead(); break;
      case 'Delete': case 'Backspace': deleteSelected(); break;
      case 'ArrowLeft': e.preventDefault(); pause(); setTime(S.time - step); break;
      case 'ArrowRight': e.preventDefault(); pause(); setTime(S.time + step); break;
      case 'Home': pause(); setTime(0); break;
      case 'End': pause(); setTime(projectDuration()); break;
      case '+': case '=': setZoom(S.zoom * 1.25); break;
      case '-': setZoom(S.zoom / 1.25); break;
      default:
    }
  });
}

// ------------------------------------------------------------ přetažení souborů do okna

function initFileDrop() {
  const overlay = $('#drop-overlay');
  let depth = 0;
  const isFiles = (e) => e.dataTransfer?.types.includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!isFiles(e) || $('#app').hidden) return;
    depth++;
    overlay.hidden = false;
  });
  window.addEventListener('dragleave', (e) => {
    if (!isFiles(e)) return;
    if (--depth <= 0) { depth = 0; overlay.hidden = true; }
  });
  window.addEventListener('dragover', (e) => { if (isFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    if (!isFiles(e)) return;
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    if (!$('#app').hidden && e.dataTransfer.files.length) uploadFiles([...e.dataTransfer.files]);
  });
  $('#file-input').addEventListener('change', (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (files.length) uploadFiles(files);
  });
}

boot();
