// „Odstranit ticho“ – vystřihne z videí pauzy, kde nikdo nemluví.
//
// Používá úseky řeči, které Python najde při importu (media.voice, ve zdrojovém čase,
// stejné jako pro ztišení hudby). Z každého video klipu nechá jen kousky s řečí
// (s malou rezervou, aby slova nebyla useknutá) a texty, nálepky a zvuky posune tak,
// aby seděly na stejné místo ve videu. Všechno je jeden krok – Ctrl+Z ho vrátí celý.

import { clipVoice, stillAnalyzing } from './ducking.js';
import { S, commit, end, normalize, speedOf, uid } from './store.js';
import { confirmDialog, num, plural, toast } from './util.js';

export const SILENCE = {
  padBefore: 0.15, // s ponechaná před slovem
  padAfter: 0.25, //  s ponechaná po slově (konce vět doznívají)
  minGap: 0.6, //     kratší pauzy nevystřihujeme – střih by byl moc „trhaný“
};

/**
 * Spočítá, jak by časová osa vypadala bez ticha. Nic nemění.
 * Vrací { video, map, removed, cuts } nebo null, když není co stříhat.
 */
export function planSilenceRemoval(p = S.project) {
  const pieces = []; // { clip, oldStart, oldEnd } – kousky v původním čase osy
  let cuts = 0;

  for (const c of p.tracks.video) {
    const voice = clipVoice(c);
    // Bez nalezené řeči (fotka, záběr bez mluvení, ztlumené video) klip necháme být.
    if (!voice?.length) {
      pieces.push({ clip: c, oldStart: c.start, oldEnd: end(c) });
      continue;
    }
    const sp = speedOf(c);
    const keep = [];
    for (const [a, b] of voice) {
      const s = Math.max(c.in, a - SILENCE.padBefore);
      const e = Math.min(c.out, b + SILENCE.padAfter);
      if (e - s < 0.05) continue;
      const last = keep.at(-1);
      if (last && (s - last[1]) / sp < SILENCE.minGap) last[1] = Math.max(last[1], e);
      else keep.push([s, e]);
    }
    const kept = keep.reduce((sum, [s, e]) => sum + (e - s), 0);
    if (kept >= c.out - c.in - 0.05) { // nic k vystřižení
      pieces.push({ clip: c, oldStart: c.start, oldEnd: end(c) });
      continue;
    }
    cuts += keep.length + 1 - (keep[0]?.[0] <= c.in + 0.01) - (keep.at(-1)?.[1] >= c.out - 0.01);
    keep.forEach(([s, e], i) => {
      // první kousek si nechá id a přechod, další jsou nové klipy bez přechodu
      const piece = { ...c, id: i === 0 ? c.id : uid(), in: s, out: e };
      if (i > 0) delete piece.transition;
      pieces.push({ clip: piece, oldStart: c.start + (s - c.in) / sp, oldEnd: c.start + (e - c.in) / sp });
    });
  }
  if (!cuts) return null;

  // nové pozice kousků: naskládáme je za sebe jako magnetická stopa (i když je magnet vypnutý –
  // černé mezery jsou taky ticho, takže zmizí s ním)
  const video = pieces.map((x) => ({ ...x.clip }));
  normalize({ tracks: { video, text: [], sticker: [], audio: [] } });
  pieces.forEach((x, i) => { x.newStart = video[i].start; });

  /** Přepočet času ze staré osy na novou. Čas uvnitř vystřižené pauzy skočí na další kousek. */
  const map = (t) => {
    for (const x of pieces) {
      if (t < x.oldStart) return x.newStart;
      if (t <= x.oldEnd) return x.newStart + (t - x.oldStart);
    }
    const last = pieces.at(-1);
    return last ? last.newStart + (last.oldEnd - last.oldStart) : t;
  };

  const oldLen = p.tracks.video.length ? end(p.tracks.video.at(-1)) : 0;
  const newLen = video.length ? end(video.at(-1)) : 0;
  return { video, map, cuts, removed: oldLen - newLen };
}

export function applySilenceRemoval(plan) {
  commit((p) => {
    p.tracks.video = plan.video;
    // texty, nálepky a efekty: posunout začátek i konec (titulek v pauze zmizí)
    for (const name of ['effect', 'text', 'sticker']) {
      p.tracks[name] = p.tracks[name].filter((c) => {
        const s = plan.map(c.start);
        const e = plan.map(end(c));
        if (e - s < 0.2) return false;
        c.start = s;
        c.out = c.in + (e - s) * speedOf(c);
        return true;
      });
    }
    // hudba a efekty: posunout jen začátek, délka zůstane (hudba se nestříhá)
    for (const c of p.tracks.audio) c.start = plan.map(c.start);
  });
}

export async function removeSilence() {
  const talking = S.project.tracks.video.some((c) => clipVoice(c)?.length);
  const analyzing = S.project.tracks.video.some((c) => stillAnalyzing(S.media.get(c.mediaId)));
  if (analyzing) return toast('Ještě hledám ve videích řeč, zkus to za chvilku ⏳');
  if (!talking) return toast('Na časové ose není žádné video, ve kterém se mluví 🤷');

  const plan = planSilenceRemoval();
  if (!plan) return toast('Žádné pauzy jsem nenašel, video je pěkně svižné 👌', { type: 'success' });

  const ok = await confirmDialog({
    emoji: '✂️',
    title: `Vystřihnout ${plan.cuts} ${plural(plan.cuts, 'pauzu', 'pauzy', 'pauz')}?`,
    text: `Video bude o ${num(plan.removed)} s kratší. Titulky, nálepky, efekty a zvuky posunu, aby seděly. Když se ti to nebude líbit, Ctrl+Z vrátí všechno zpátky.`,
    ok: 'Vystřihnout',
  });
  if (!ok) return;
  applySilenceRemoval(plan);
  toast(`Hotovo! Vystřiženo ${plan.cuts}× ticho, video je o ${num(plan.removed)} s kratší ✨`, { type: 'success' });
}

