// Texty a titulky pro export.
//
// FFmpeg umí text vypálit jen filtrem drawtext, který v mnoha sestaveních chybí
// (a ani tak neumí barevné emoji). Proto každý text nakreslíme tady do průhledného
// PNG – stejným písmem, velikostí a obrysem jako v náhledu (.tx ve style.css) –
// a export ho jen přeloží přes video (klipko/export.py, část „texty a titulky“).

const FORMATS = { landscape: [1920, 1080], portrait: [1080, 1920], square: [1080, 1080] };

/** Rozlišení exportu – stejné jako resolution() v klipko/export.py. */
export function exportSize(format, quality) {
  const [w, h] = FORMATS[format] || FORMATS.landscape;
  if (quality !== 'fast') return [w, h];
  const even = (v) => { const r = Math.round(v); return r - (r % 2); };
  return [even(w * 2 / 3), even(h * 2 / 3)];
}

// Velikosti jsou části kratší strany videa – v CSS je to jednotka cqmin (1 cqmin = 0,01).
// shadows: [posun x, posun y, rozmazání, barva] jako text-shadow.
const STYLES = {
  classic: { size: 0.055, color: '#fff', shadows: [[0, 0, 0.005, '#000'], [0, 0, 0.005, '#000'], [0, 0.002, 0.006, '#000']] },
  tiktok: { size: 0.075, color: '#FFE14D', stroke: 0.005, spacing: -0.01 },
  title: { size: 0.10, color: '#fff', shadows: [[0, 0.005, 0.02, 'rgba(0,0,0,.8)']], spacing: -0.03 },
};

/** Zalomí text na řádky do šířky max – jako white-space: pre-wrap v náhledu. */
function wrap(g, text, max) {
  const lines = [];
  for (const par of text.split('\n')) {
    let line = '';
    for (const word of par.split(/ +/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && g.measureText(next).width > max) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

function renderText(c, W, H) {
  const st = STYLES[c.style] || STYLES.classic;
  const u = Math.min(W, H);
  const px = st.size * u;
  const lh = px * 1.15; // line-height
  const pad = Math.ceil(u * 0.03); // místo pro obrys a stín
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d');
  const setup = () => {
    g.font = `800 ${px}px ${getComputedStyle(document.body).fontFamily}`;
    if ('letterSpacing' in g) g.letterSpacing = `${(st.spacing || 0) * px}px`;
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
  };
  setup();
  const lines = wrap(g, c.text.trim(), W * 0.9); // .tx má left/right 5 %
  const m = g.measureText('ÁHgy');
  const asc = m.fontBoundingBoxAscent ?? px * 0.92;
  const desc = m.fontBoundingBoxDescent ?? px * 0.24;
  const width = Math.max(...lines.map((l) => g.measureText(l).width));
  canvas.width = Math.ceil(width + 2 * pad);
  canvas.height = Math.ceil(lines.length * lh + 2 * pad);
  setup(); // změna velikosti plátna kontext vynuluje

  const x = canvas.width / 2;
  // řádek je vycentrovaný ve své výšce stejně jako v prohlížeči
  const ys = lines.map((_, i) => pad + i * lh + (lh - asc - desc) / 2 + asc);
  g.fillStyle = st.color;
  if (st.stroke) {
    // -webkit-text-stroke + paint-order: stroke fill → obrys pod písmem
    g.lineWidth = st.stroke * u;
    g.lineJoin = 'round';
    g.strokeStyle = '#000';
    lines.forEach((l, i) => g.strokeText(l, x, ys[i]));
  }
  for (const [dx, dy, blur, color] of st.shadows || []) {
    Object.assign(g, { shadowOffsetX: dx * u, shadowOffsetY: dy * u, shadowBlur: blur * u, shadowColor: color });
    lines.forEach((l, i) => g.fillText(l, x, ys[i]));
  }
  g.shadowColor = 'transparent';
  lines.forEach((l, i) => g.fillText(l, x, ys[i]));
  return canvas;
}

/** Obrázky všech textů na ose v rozlišení exportu: { id klipu: PNG v base64 }. */
export async function textImages(project, quality) {
  const [W, H] = exportSize(project.format, quality);
  await document.fonts?.ready;
  const out = {};
  for (const c of project.tracks.text) {
    if (!c.text?.trim()) continue;
    const url = renderText(c, W, H).toDataURL('image/png');
    out[c.id] = url.slice(url.indexOf(',') + 1);
  }
  return out;
}
