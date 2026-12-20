'use strict';
/* ThumbZauber — editor de miniaturas por capas.
   Capas (de abajo hacia arriba): 1 fondo · 2 sujeto · 3 marco · 4 logo · 5 texto
   Todo vive en el navegador: autosave en IndexedDB, logo y preferencias en localStorage. */

const W = 1280, H = 720;
const DEFAULT_LOGO = 'assets/tk-logo.png';
const FONT_STACK = '"TZ Custom", "TZ Cooper", "Corben", Georgia, serif';
const TEXT_SIZE = 0.25;          // altura máxima del texto: 25% de la composición
const TEXT_SIDE_PAD = 40;        // aire a los costados del texto (además del marco)
const DEFAULT_FRAME = { thickness: 16, radius: 26, angle: 180, colorA: '#ff5a00', colorB: '#ffc400' };
const DEFAULT_LOGO_BOX = { x: 44, y: 36, w: 130, h: 130 };
const DEFAULT_LIVE_BOX = { x: 44, h: 110 }; // abajo a la izquierda, donde suele ir el texto
const liveDefaultY = () => H - 44 - DEFAULT_LIVE_BOX.h;
const FILE_FORMAT = 'thumbzauber';

const $ = (id) => document.getElementById(id);
const cv = $('canvas');
const ctx = cv.getContext('2d');
const mini = $('mini');

/* ---------------- storage ---------------- */
const db = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('thumbzauber', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const run = async (mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const tx = d.transaction('kv', mode);
      const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => res(req && req.result);
      tx.onerror = () => rej(tx.error);
    });
  };
  return {
    get: (k) => run('readonly', (s) => s.get(k)),
    set: (k, v) => run('readwrite', (s) => s.put(v, k)),
    del: (k) => run('readwrite', (s) => s.delete(k)),
  };
})();

const prefs = {
  load() { try { return JSON.parse(localStorage.getItem('tz.prefs')) || {}; } catch { return {}; } },
  save(p) { try { localStorage.setItem('tz.prefs', JSON.stringify({ ...prefs.load(), ...p })); } catch {} },
};

async function saveLogoPref(src) {
  if (src === DEFAULT_LOGO) { localStorage.removeItem('tz.logo'); await db.del('logo').catch(() => {}); return; }
  try { localStorage.setItem('tz.logo', src); }
  catch { await db.set('logo', src); localStorage.setItem('tz.logo', 'idb'); }
}
async function loadLogoPref() {
  const v = localStorage.getItem('tz.logo');
  if (!v) return DEFAULT_LOGO;
  if (v === 'idb') return (await db.get('logo').catch(() => null)) || DEFAULT_LOGO;
  return v;
}

/* ---------------- state ---------------- */
let userLogo = DEFAULT_LOGO;
let state = freshState();
let selected = null; // 'bg' | 'subject' | 'logo' | null

function freshState() {
  return {
    v: 1,
    bg: null,
    subject: null,
    logo: { visible: true, src: userLogo, nw: 1, nh: 1, ...DEFAULT_LOGO_BOX },
    text: { value: '', outline: true, baseline: 0.9 },
    live: { visible: false, style: 'tk', label: 'LIVE', x: DEFAULT_LIVE_BOX.x, y: liveDefaultY(), w: 300, h: DEFAULT_LIVE_BOX.h },
    frame: { ...DEFAULT_FRAME, ...(prefs.load().frame || {}) },
  };
}

function normalize(s) {
  const base = freshState();
  const img = (L) => (L && L.src && isFinite(L.x) && isFinite(L.w) && L.w > 0 && L.h > 0
    ? { flip: false, ...L } : null);
  return {
    v: 1,
    bg: img(s.bg),
    subject: img(s.subject),
    logo: { ...base.logo, ...(s.logo || {}) },
    text: { ...base.text, ...(s.text || {}) },
    live: { ...base.live, ...(s.live || {}) },
    frame: { ...base.frame, ...(s.frame || {}) },
  };
}

// copia superficial: comparte los strings de imagen (no duplica memoria)
const snapshot = (s) => ({
  v: 1,
  bg: s.bg && { ...s.bg },
  subject: s.subject && { ...s.subject },
  logo: { ...s.logo },
  text: { ...s.text },
  live: { ...s.live },
  frame: { ...s.frame },
});

/* ---------------- hist + autosave ---------------- */
const hist = { stack: [], index: -1 };
let commitTimer = null, saveTimer = null;

function commit() {
  clearTimeout(commitTimer);
  hist.stack = hist.stack.slice(0, hist.index + 1);
  hist.stack.push(snapshot(state));
  if (hist.stack.length > 80) hist.stack.shift();
  hist.index = hist.stack.length - 1;
  updateUndoButtons();
  scheduleSave();
}
function commitSoon() { clearTimeout(commitTimer); commitTimer = setTimeout(commit, 350); }
function undo() {
  if (commitTimer) { clearTimeout(commitTimer); commit(); }
  if (hist.index <= 0) return;
  hist.index--; restore();
}
function redo() {
  if (hist.index >= hist.stack.length - 1) return;
  hist.index++; restore();
}
function restore() {
  state = snapshot(hist.stack[hist.index]);
  if (selected && !layerObj(selected)) selected = null;
  syncUI(); requestRender(); updateUndoButtons(); scheduleSave();
}
function updateUndoButtons() {
  $('btnUndo').disabled = hist.index <= 0;
  $('btnRedo').disabled = hist.index >= hist.stack.length - 1;
}
function resetHistory() { hist.stack = []; hist.index = -1; commit(); }

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => db.set('current', snapshot(state)).catch((e) => console.warn('autosave', e)), 400);
}

/* ---------------- images ---------------- */
const imgCache = new Map();
function getImg(src) {
  if (!src) return null;
  let e = imgCache.get(src);
  if (!e) {
    const im = new Image();
    e = { im, ready: false };
    im.onload = () => { e.ready = true; requestRender(); };
    im.onerror = () => console.warn('No se pudo cargar una imagen');
    im.src = src;
    imgCache.set(src, e);
  }
  return e.ready ? e.im : null;
}
function loadImg(src) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('Imagen inválida'));
    im.src = src;
  });
}
const readAsDataURL = (blob) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(r.result);
  r.onerror = () => rej(r.error);
  r.readAsDataURL(blob);
});

// Normaliza una imagen entrante: limita el tamaño para que el proyecto no pese de más.
async function fileToSrc(file, kind) {
  const url = URL.createObjectURL(file);
  try {
    const im = await loadImg(url);
    const max = kind === 'logo' ? 600 : 2600;
    const nw = im.naturalWidth, nh = im.naturalHeight;
    const k = Math.min(1, max / Math.max(nw, nh));
    if (k === 1 && file.size < 2.5e6) {
      return { src: await readAsDataURL(file), nw, nh };
    }
    const c = document.createElement('canvas');
    c.width = Math.round(nw * k); c.height = Math.round(nh * k);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(im, 0, 0, c.width, c.height);
    const src = kind === 'bg' ? c.toDataURL('image/jpeg', 0.92) : c.toDataURL('image/webp', 0.95);
    return { src, nw: c.width, nh: c.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function coverBox(nw, nh) {
  const k = Math.max(W / nw, H / nh);
  const w = nw * k, h = nh * k;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}
function subjectBox(nw, nh) {
  let h = H, w = nw * (h / nh);
  if (w > W * 0.9) { w = W * 0.9; h = nh * (w / nw); }
  return { x: (W - w) / 2, y: H - h, w, h };
}

async function setImageLayer(kind, file) {
  if (!file || !file.type.startsWith('image/')) return toast('Ese archivo no es una imagen', true);
  try {
    const { src, nw, nh } = await fileToSrc(file, kind);
    if (kind === 'logo') {
      userLogo = src;
      await saveLogoPref(src);
      const L = state.logo;
      state.logo = { ...L, src, nw, nh, visible: true, h: L.w * (nh / nw) };
      toast('Logo guardado en este navegador');
    } else {
      const box = kind === 'bg' ? coverBox(nw, nh) : subjectBox(nw, nh);
      state[kind] = { src, nw, nh, flip: false, ...box };
    }
    selected = kind;
    syncUI(); requestRender(); commit();
  } catch (e) {
    console.error(e);
    toast('No se pudo abrir la imagen', true);
  }
}

/* ---------------- fonts ---------------- */
let fontLabel = 'Corben (alternativa libre)';
async function setupFonts() {
  try {
    const ff = new FontFace('TZ Cooper', 'local("Cooper Black"), local("CooperBlack"), local("Cooper Std Black"), local("CooperBlackStd")');
    await ff.load();
    document.fonts.add(ff);
    fontLabel = 'Cooper Black (instalada)';
  } catch { /* no está instalada: queda Corben */ }
  try {
    const custom = await db.get('font');
    if (custom && custom.data) {
      const ff = new FontFace('TZ Custom', custom.data);
      await ff.load();
      document.fonts.add(ff);
      fontLabel = custom.name;
      $('btnFontReset').hidden = false;
    }
  } catch (e) { console.warn('fuente personalizada', e); }
  await document.fonts.load(`100px Corben`).catch(() => {});
  $('fontStatus').textContent = 'Fuente: ' + fontLabel;
  requestRender();
}
async function useCustomFont(file) {
  try {
    const data = await file.arrayBuffer();
    const ff = new FontFace('TZ Custom', data);
    await ff.load();
    for (const f of [...document.fonts]) if (f.family.replace(/"/g, '') === 'TZ Custom') document.fonts.delete(f);
    document.fonts.add(ff);
    const name = file.name.replace(/\.[^.]+$/, '');
    await db.set('font', { name, data });
    fontLabel = name;
    $('fontStatus').textContent = 'Fuente: ' + name;
    $('btnFontReset').hidden = false;
    requestRender();
    toast('Fuente guardada en este navegador');
  } catch (e) {
    console.error(e);
    toast('No se pudo leer esa fuente', true);
  }
}

/* ---------------- drawing ---------------- */
function roundRectPath(g, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function drawImageLayer(g, L, flip) {
  if (!L || !L.src) return;
  const im = getImg(L.src);
  if (!im) return;
  g.save();
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  if (flip) {
    g.translate(L.x + L.w, L.y);
    g.scale(-1, 1);
    g.drawImage(im, 0, 0, L.w, L.h);
  } else {
    g.drawImage(im, L.x, L.y, L.w, L.h);
  }
  g.restore();
}

function drawFrame(g) {
  const f = state.frame, t = f.thickness;
  if (t <= 0) return;
  // ángulo estilo CSS: 180° = de arriba (inicio) hacia abajo (fin)
  const a = (f.angle * Math.PI) / 180, dx = Math.sin(a), dy = -Math.cos(a);
  const len = Math.abs((W / 2) * dx) + Math.abs((H / 2) * dy);
  const grad = g.createLinearGradient(W / 2 - dx * len, H / 2 - dy * len, W / 2 + dx * len, H / 2 + dy * len);
  grad.addColorStop(0, f.colorA);
  grad.addColorStop(1, f.colorB);
  g.save();
  g.beginPath();
  g.rect(0, 0, W, H);
  roundRectPath(g, t, t, W - 2 * t, H - 2 * t, f.radius);
  g.fillStyle = grad;
  g.fill('evenodd');
  g.restore();
}

/* ---- indicador EN VIVO ----
   Diseño "tk": pastilla negra con aro degradado (como el logo), ícono de transmisión
   con el mismo degradado y el texto en la fuente del canal. "red": la pastilla clásica. */
const LIVE_H = 100; // alto de referencia del diseño
const measureCtx = document.createElement('canvas').getContext('2d');
function liveFont(style) {
  return style === 'red' ? '800 60px system-ui, "Segoe UI", Roboto, sans-serif' : `60px ${FONT_STACK}`;
}
function liveLayout(L) {
  measureCtx.font = liveFont(L.style);
  const tw = measureCtx.measureText(L.label).width;
  const iconCx = 70, textX = 128;
  return { iconCx, textX, width: textX + tw + 44 };
}
function syncLiveBox() {
  const L = state.live;
  L.w = L.h * (liveLayout(L).width / LIVE_H);
}
function broadcastIcon(g, cx, cy, paint, lw) {
  g.fillStyle = paint; g.strokeStyle = paint;
  g.lineWidth = lw; g.lineCap = 'round';
  g.beginPath(); g.arc(cx, cy, 11, 0, Math.PI * 2); g.fill();
  for (const r of [24, 37]) {
    const a = r === 24 ? 0.85 : 0.75;
    g.beginPath(); g.arc(cx, cy, r, -a, a); g.stroke();
    g.beginPath(); g.arc(cx, cy, r, Math.PI - a, Math.PI + a); g.stroke();
  }
}
function drawLive(g) {
  const L = state.live;
  if (!L.visible) return;
  syncLiveBox();
  const { iconCx, textX, width } = liveLayout(L);
  const k = L.h / LIVE_H, cy = LIVE_H / 2;
  g.save();
  g.translate(L.x, L.y);
  g.scale(k, k);
  const pill = () => { g.beginPath(); roundRectPath(g, 0, 0, width, LIVE_H, LIVE_H / 2); };
  g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 18; g.shadowOffsetY = 4;
  if (L.style === 'red') {
    pill(); g.fillStyle = '#e1001a'; g.fill();
    g.shadowColor = 'transparent';
    broadcastIcon(g, iconCx, cy, '#fff', 7);
    g.fillStyle = '#fff';
  } else {
    const grad = g.createLinearGradient(0, 0, 0, LIVE_H);
    grad.addColorStop(0, state.frame.colorA);
    grad.addColorStop(1, state.frame.colorB);
    pill(); g.fillStyle = '#0d0d0d'; g.fill();
    g.shadowColor = 'transparent';
    g.beginPath(); roundRectPath(g, 4, 4, width - 8, LIVE_H - 8, (LIVE_H - 8) / 2);
    g.strokeStyle = grad; g.lineWidth = 8; g.stroke();
    broadcastIcon(g, iconCx, cy, grad, 7);
    g.fillStyle = '#fff';
  }
  g.font = liveFont(L.style);
  g.textBaseline = 'middle';
  g.fillText(L.label, textX, cy + (L.style === 'red' ? 3 : 4));
  g.restore();
}

function textLayout(g) {
  const value = state.text.value.trim();
  if (!value) return null;
  let size = H * TEXT_SIZE;
  g.font = `${size}px ${FONT_STACK}`;
  const maxW = W - 2 * (state.frame.thickness + TEXT_SIDE_PAD);
  const m = g.measureText(value).width;
  if (m > maxW) size = (size * maxW) / m;
  return { value, size, y: H * state.text.baseline };
}

function drawText(g) {
  const L = textLayout(g);
  if (!L) return;
  g.save();
  g.font = `${L.size}px ${FONT_STACK}`;
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  if (state.text.outline) {
    g.lineJoin = 'round';
    g.miterLimit = 2;
    g.shadowColor = 'rgba(0,0,0,.6)';
    g.shadowBlur = L.size * 0.09;
    g.shadowOffsetY = L.size * 0.035;
    g.strokeStyle = '#000';
    g.lineWidth = L.size * 0.075;
    g.strokeText(L.value, W / 2, L.y);
    g.shadowColor = 'transparent';
  }
  g.fillStyle = '#fff';
  g.fillText(L.value, W / 2, L.y);
  g.restore();
}

function drawComposition(g) {
  g.save();
  g.fillStyle = '#111';
  g.fillRect(0, 0, W, H);
  drawImageLayer(g, state.bg);
  drawImageLayer(g, state.subject, state.subject && state.subject.flip);
  drawFrame(g);
  if (state.logo.visible) drawImageLayer(g, state.logo);
  drawLive(g);
  drawText(g);
  g.restore();
}

function drawEmptyHint(g) {
  if (state.bg) return;
  g.save();
  g.fillStyle = 'rgba(255,255,255,.55)';
  g.font = '600 30px system-ui, sans-serif';
  g.textAlign = 'center';
  g.fillText('Soltá, pegá (Ctrl+V) o cargá un fondo', W / 2, H / 2 - 10);
  g.font = '20px system-ui, sans-serif';
  g.fillStyle = 'rgba(255,255,255,.35)';
  g.fillText('después el sujeto, el título y listo', W / 2, H / 2 + 26);
  g.restore();
}

function drawSelection(g, k) {
  const L = layerObj(selected);
  if (!L) return;
  g.save();
  g.lineWidth = 2 * k;
  g.strokeStyle = '#fff';
  g.setLineDash([8 * k, 6 * k]);
  g.strokeRect(L.x, L.y, L.w, L.h);
  g.strokeStyle = '#ff8a00';
  g.lineDashOffset = 7 * k;
  g.strokeRect(L.x, L.y, L.w, L.h);
  g.setLineDash([]);
  const s = 9 * k;
  for (const [x, y] of corners(L)) {
    g.fillStyle = '#fff';
    g.fillRect(x - s, y - s, 2 * s, 2 * s);
    g.strokeStyle = '#ff8a00';
    g.lineWidth = 2 * k;
    g.strokeRect(x - s, y - s, 2 * s, 2 * s);
  }
  g.restore();
}

function drawMini() {
  const mw = mini.width, mh = mini.height;
  const g = mini.getContext('2d');
  g.clearRect(0, 0, mw, mh);
  g.save();
  g.beginPath();
  roundRectPath(g, 0, 0, mw, mh, 12);
  g.clip();
  g.imageSmoothingQuality = 'high';
  g.drawImage(cv, 0, 0, mw, mh);
  // barra de progreso roja de YouTube (videos ya vistos)
  g.fillStyle = 'rgba(120,120,120,.6)';
  g.fillRect(0, mh - 4, mw, 4);
  g.fillStyle = '#f00';
  g.fillRect(0, mh - 4, mw * 0.35, 4);
  // duración
  g.font = '600 12px system-ui, sans-serif';
  const label = '8:50';
  const tw = g.measureText(label).width + 8;
  g.fillStyle = 'rgba(0,0,0,.8)';
  g.beginPath();
  roundRectPath(g, mw - tw - 8, mh - 26, tw, 17, 4);
  g.fill();
  g.fillStyle = '#fff';
  g.fillText(label, mw - tw - 4, mh - 13);
  g.restore();
}

let rafPending = false;
function requestRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(render);
}
function render() {
  rafPending = false;
  ctx.clearRect(0, 0, W, H);
  drawComposition(ctx);
  drawMini();
  syncSubjectSlider();
  drawEmptyHint(ctx);
  drawSelection(ctx, W / cv.getBoundingClientRect().width || 1);
}

/* ---------------- interaction ---------------- */
function layerObj(id) {
  if (id === 'bg') return state.bg;
  if (id === 'subject') return state.subject;
  if (id === 'logo') return state.logo.visible && state.logo.src ? state.logo : null;
  if (id === 'live') { if (!state.live.visible) return null; syncLiveBox(); return state.live; }
  return null;
}
const corners = (L) => [[L.x, L.y], [L.x + L.w, L.y], [L.x, L.y + L.h], [L.x + L.w, L.y + L.h]];
const inside = (L, p) => L && p.x >= L.x && p.x <= L.x + L.w && p.y >= L.y && p.y <= L.y + L.h;

function toComp(e) {
  const r = cv.getBoundingClientRect();
  return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height, k: W / r.width };
}
function handleAt(L, p) {
  if (!L) return -1;
  const s = 14 * p.k;
  const cs = corners(L);
  for (let i = 0; i < 4; i++) if (Math.abs(p.x - cs[i][0]) <= s && Math.abs(p.y - cs[i][1]) <= s) return i;
  return -1;
}
function pickLayer(p) {
  for (const id of ['live', 'logo', 'subject', 'bg']) if (inside(layerObj(id), p)) return id;
  return null;
}

let drag = null;
cv.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const p = toComp(e);
  let L = layerObj(selected);
  const h = handleAt(L, p);
  if (h >= 0) {
    const [ax, ay] = corners(L)[3 - h];
    drag = { mode: 'resize', corner: h, ax, ay, ratio: L.w / L.h };
  } else {
    if (!inside(L, p)) {
      selected = pickLayer(p);
      syncSelection();
      L = layerObj(selected);
    }
    if (L) drag = { mode: 'move', p0: p, x0: L.x, y0: L.y };
  }
  if (drag) cv.setPointerCapture(e.pointerId);
  requestRender();
});

cv.addEventListener('pointermove', (e) => {
  const p = toComp(e);
  if (!drag) {
    const L = layerObj(selected);
    const h = handleAt(L, p);
    cv.style.cursor = h === 0 || h === 3 ? 'nwse-resize' : h === 1 || h === 2 ? 'nesw-resize'
      : inside(L, p) || pickLayer(p) ? 'move' : 'default';
    return;
  }
  const L = layerObj(selected);
  if (!L) return;
  if (drag.mode === 'move') {
    L.x = drag.x0 + (p.x - drag.p0.x);
    L.y = drag.y0 + (p.y - drag.p0.y);
  } else {
    const w = Math.max(16, Math.abs(p.x - drag.ax), Math.abs(p.y - drag.ay) * drag.ratio);
    const h = w / drag.ratio;
    const right = drag.corner % 2 === 1, bottom = drag.corner >= 2;
    L.w = w; L.h = h;
    L.x = right ? drag.ax : drag.ax - w;
    L.y = bottom ? drag.ay : drag.ay - h;
  }
  requestRender();
});

const endDrag = () => { if (drag) { drag = null; commit(); } };
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', endDrag);

cv.addEventListener('wheel', (e) => {
  const L = layerObj(selected);
  if (!L) return;
  e.preventDefault();
  const p = toComp(e);
  const f = Math.exp(-e.deltaY * 0.0015);
  if (L.w * f < 16) return;
  L.x = p.x - (p.x - L.x) * f;
  L.y = p.y - (p.y - L.y) * f;
  L.w *= f; L.h *= f;
  requestRender();
  commitSoon();
}, { passive: false });

const typing = () => {
  const a = document.activeElement;
  return a && (a.tagName === 'INPUT' && a.type === 'text' || a.tagName === 'TEXTAREA');
};

window.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !typing()) {
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); return; }
  }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(); return; }
  if (typing()) return;
  const L = layerObj(selected);
  const step = e.shiftKey ? 10 : 1;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (L && moves[e.key]) {
    e.preventDefault();
    L.x += moves[e.key][0]; L.y += moves[e.key][1];
    requestRender(); commitSoon();
  } else if (e.key === 'Escape') {
    selected = null; syncSelection(); requestRender();
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected === 'subject') {
    state.subject = null; selected = null; syncUI(); requestRender(); commit();
  }
});

// Ctrl+V: pegar imagen en la capa seleccionada
window.addEventListener('paste', (e) => {
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
  if (!item) return;
  e.preventDefault();
  const target = selected === 'bg' || selected === 'subject' || selected === 'logo' ? selected
    : state.bg ? 'subject' : 'bg';
  setImageLayer(target, item.getAsFile());
});

/* ---------------- drag & drop de archivos ---------------- */
function defaultDropTarget() {
  if (!state.bg) return 'bg';
  return selected === 'bg' || selected === 'logo' ? selected : 'subject';
}
async function handleFiles(files, target) {
  const file = files && files[0];
  if (!file) return;
  if (/\.thumbz$/i.test(file.name) || file.type === 'application/json') return openProjectFile(file);
  setImageLayer(target || defaultDropTarget(), file);
}
let dragDepth = 0;
const stage = $('stage');
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  stage.classList.remove('dragover');
  document.querySelectorAll('.layer.dragover').forEach((n) => n.classList.remove('dragover'));
  const zone = e.target.closest && e.target.closest('[data-drop]');
  handleFiles(e.dataTransfer.files, zone ? zone.dataset.drop : null);
});
stage.addEventListener('dragenter', () => { dragDepth++; stage.classList.add('dragover'); });
stage.addEventListener('dragleave', () => { if (--dragDepth <= 0) stage.classList.remove('dragover'); });
document.querySelectorAll('[data-drop]').forEach((zone) => {
  zone.addEventListener('dragenter', () => zone.classList.add('dragover'));
  zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('dragover'); });
});

/* ---------------- project files ---------------- */
function slug(s) {
  return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w]+/g, '-')
    .replace(/^-+|-+$/g, '').toLowerCase().slice(0, 50) || 'miniatura';
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function saveProject() {
  const s = snapshot(state);
  // incrustar el logo por defecto para que el archivo sea autosuficiente
  if (s.logo.src === DEFAULT_LOGO) {
    try { s.logo.src = await readAsDataURL(await (await fetch(DEFAULT_LOGO)).blob()); } catch {}
  }
  const data = { format: FILE_FORMAT, version: 1, app: 'ThumbZauber', savedAt: new Date().toISOString(), state: s };
  download(new Blob([JSON.stringify(data)], { type: 'application/json' }), slug(state.text.value) + '.thumbz');
  toast('Proyecto guardado (.thumbz)');
}
async function openProjectFile(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data || data.format !== FILE_FORMAT || !data.state) throw new Error('formato');
    state = normalize(data.state);
    selected = null;
    syncUI(); requestRender(); resetHistory();
    toast('Proyecto abierto: ' + file.name);
  } catch (e) {
    console.error(e);
    toast('Ese archivo no es un proyecto de ThumbZauber', true);
  }
}

function exportImage(type) {
  if (!state.bg) toast('Ojo: todavía no hay fondo', true);
  const k = parseFloat($('exportSize').value) || 1;
  const c = document.createElement('canvas');
  c.width = Math.round(W * k); c.height = Math.round(H * k);
  const g = c.getContext('2d');
  g.scale(k, k);
  drawComposition(g);
  const ext = type === 'image/png' ? 'png' : 'jpg';
  c.toBlob((blob) => {
    if (!blob) return toast('No se pudo exportar', true);
    download(blob, `${slug(state.text.value)}.${ext}`);
    const mb = blob.size / 1048576;
    if (mb > 2) toast(`Exportado (${mb.toFixed(2)} MB). YouTube acepta hasta 2 MB: probá JPG o 1280×720.`, true);
    else toast(`Exportado ${ext.toUpperCase()} · ${c.width}×${c.height} · ${mb.toFixed(2)} MB`);
  }, type, 0.92);
}

/* ---------------- UI wiring ---------------- */
let pendingImageTarget = null;
function pickImage(target) { pendingImageTarget = target; $('fileImage').value = ''; $('fileImage').click(); }
$('fileImage').addEventListener('change', (e) => { if (e.target.files[0]) setImageLayer(pendingImageTarget, e.target.files[0]); });

$('btnBg').onclick = () => pickImage('bg');
$('btnSubject').onclick = () => pickImage('subject');
$('btnLogo').onclick = () => pickImage('logo');

$('btnBgCover').onclick = () => {
  const L = state.bg; if (!L) return;
  Object.assign(L, coverBox(L.nw, L.nh)); selected = 'bg'; syncSelection(); requestRender(); commit();
};
$('btnSubjectFit').onclick = () => {
  const L = state.subject; if (!L) return;
  Object.assign(L, subjectBox(L.nw, L.nh)); selected = 'subject'; syncSelection(); requestRender(); commit();
};
// posición horizontal del sujeto: el slider maneja el centro del sujeto (0 = borde izq., 1280 = borde der.)
const subjectInput = $('subjectX');
subjectInput.addEventListener('input', () => {
  const L = state.subject; if (!L) return;
  let cx = +subjectInput.value;
  if (Math.abs(cx - W / 2) < 14) { cx = W / 2; subjectInput.value = cx; } // imán al centro
  L.x = cx - L.w / 2;
  requestRender(); commitSoon();
});
function centerSubject() {
  const L = state.subject; if (!L) return;
  L.x = (W - L.w) / 2;
  requestRender(); commit();
}
subjectInput.addEventListener('dblclick', centerSubject);
let sliding = false;
subjectInput.addEventListener('pointerdown', () => { sliding = true; });
window.addEventListener('pointerup', () => { sliding = false; });
$('btnSubjectCenter').onclick = centerSubject;
function syncSubjectSlider() {
  const L = state.subject;
  if (L && !sliding) subjectInput.value = Math.round(L.x + L.w / 2);
  $('btnSubjectCenter').classList.toggle('dim', !L || Math.abs(L.x + L.w / 2 - W / 2) < 0.5);
}

$('btnSubjectFlip').onclick = () => {
  if (!state.subject) return;
  state.subject.flip = !state.subject.flip; requestRender(); commit();
};
$('btnSubjectRemove').onclick = () => {
  state.subject = null; if (selected === 'subject') selected = null; syncUI(); requestRender(); commit();
};

$('logoVisible').onchange = (e) => {
  state.logo.visible = e.target.checked;
  if (!e.target.checked && selected === 'logo') selected = null;
  syncSelection(); requestRender(); commit();
};
$('btnLogoReset').onclick = async () => {
  userLogo = DEFAULT_LOGO;
  await saveLogoPref(DEFAULT_LOGO);
  state.logo = { ...state.logo, src: DEFAULT_LOGO, visible: true, h: state.logo.w };
  syncUI(); requestRender(); commit();
};
$('btnLogoPos').onclick = () => {
  const L = state.logo;
  const ratio = L.nh && L.nw ? L.nh / L.nw : 1;
  Object.assign(L, DEFAULT_LOGO_BOX, { h: DEFAULT_LOGO_BOX.w * ratio, visible: true });
  syncUI(); requestRender(); commit();
};

$('liveVisible').onchange = (e) => {
  state.live.visible = e.target.checked;
  selected = e.target.checked ? 'live' : selected === 'live' ? null : selected;
  syncSelection(); requestRender(); commit();
};
$('liveStyle').onchange = (e) => { state.live.style = e.target.value; requestRender(); commit(); };
$('liveLabel').onchange = (e) => { state.live.label = e.target.value; requestRender(); commit(); };
$('btnLivePos').onclick = () => {
  Object.assign(state.live, { x: DEFAULT_LIVE_BOX.x, y: liveDefaultY(), h: DEFAULT_LIVE_BOX.h, visible: true });
  selected = 'live'; syncUI(); requestRender(); commit();
};

$('textInput').addEventListener('input', (e) => { state.text.value = e.target.value; requestRender(); commitSoon(); });
$('textOutline').onchange = (e) => { state.text.outline = e.target.checked; requestRender(); commit(); };
$('textBaseline').addEventListener('input', (e) => { state.text.baseline = +e.target.value; requestRender(); commitSoon(); });

$('btnFont').onclick = () => { $('fileFont').value = ''; $('fileFont').click(); };
$('fileFont').addEventListener('change', (e) => { if (e.target.files[0]) useCustomFont(e.target.files[0]); });
$('btnFontReset').onclick = async () => {
  await db.del('font');
  for (const f of [...document.fonts]) if (f.family.replace(/"/g, '') === 'TZ Custom') document.fonts.delete(f);
  $('btnFontReset').hidden = true;
  fontLabel = document.fonts.check('20px "TZ Cooper"') ? 'Cooper Black (instalada)' : 'Corben (alternativa libre)';
  $('fontStatus').textContent = 'Fuente: ' + fontLabel;
  requestRender();
};

const frameInputs = {
  frameThickness: ['thickness', Number],
  frameRadius: ['radius', Number],
  frameAngle: ['angle', Number],
  frameColorA: ['colorA', String],
  frameColorB: ['colorB', String],
};
for (const [id, [key, cast]] of Object.entries(frameInputs)) {
  $(id).addEventListener('input', (e) => {
    state.frame[key] = cast(e.target.value);
    prefs.save({ frame: state.frame });
    requestRender(); commitSoon();
  });
}
$('btnFrameReset').onclick = () => {
  state.frame = { ...DEFAULT_FRAME };
  prefs.save({ frame: state.frame });
  syncUI(); requestRender(); commit();
};

document.querySelectorAll('.layer.selectable > header').forEach((h) => {
  h.addEventListener('click', () => {
    const id = h.parentElement.dataset.layer;
    if (!layerObj(id)) {
      if (id === 'bg') return pickImage('bg');
      if (id === 'subject') return pickImage('subject');
      return;
    }
    selected = selected === id ? null : id;
    syncSelection(); requestRender();
  });
});

$('btnNew').onclick = () => {
  const hasContent = state.bg || state.subject || state.text.value;
  if (hasContent && !confirm('¿Empezar una miniatura nueva? Lo que no guardaste como proyecto se pierde.')) return;
  state = freshState(); selected = null;
  syncUI(); requestRender(); resetHistory();
};
$('btnOpen').onclick = () => { $('fileProject').value = ''; $('fileProject').click(); };
$('fileProject').addEventListener('change', (e) => { if (e.target.files[0]) openProjectFile(e.target.files[0]); });
$('btnSave').onclick = saveProject;
$('btnPng').onclick = () => exportImage('image/png');
$('btnJpg').onclick = () => exportImage('image/jpeg');
$('btnUndo').onclick = undo;
$('btnRedo').onclick = redo;
$('exportSize').onchange = (e) => prefs.save({ exportSize: e.target.value });

function syncSelection() {
  document.querySelectorAll('.layer').forEach((n) => n.classList.toggle('active', n.dataset.layer === selected));
}
function syncUI() {
  if (document.activeElement !== $('textInput')) $('textInput').value = state.text.value;
  $('textOutline').checked = state.text.outline;
  $('textBaseline').value = state.text.baseline;
  $('logoVisible').checked = state.logo.visible;
  $('liveVisible').checked = state.live.visible;
  $('liveStyle').value = state.live.style;
  $('liveLabel').value = state.live.label;
  $('frameThickness').value = state.frame.thickness;
  $('frameRadius').value = state.frame.radius;
  $('frameAngle').value = state.frame.angle;
  $('frameColorA').value = state.frame.colorA;
  $('frameColorB').value = state.frame.colorB;
  document.querySelectorAll('[data-needs]').forEach((b) => { b.disabled = !state[b.dataset.needs]; });
  $('btnSubject').textContent = state.subject ? 'Reemplazar…' : 'Cargar sujeto…';
  $('btnBg').textContent = state.bg ? 'Reemplazar…' : 'Cargar fondo…';
  syncSelection();
}

let toastTimer;
function toast(msg, warn) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('warn', !!warn);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), warn ? 4500 : 2600);
}

window.addEventListener('resize', requestRender);

/* ---------------- boot ---------------- */
(async function boot() {
  const p = prefs.load();
  if (p.exportSize) $('exportSize').value = p.exportSize;
  userLogo = await loadLogoPref();
  state = freshState();
  try {
    const saved = await db.get('current');
    if (saved) state = normalize(saved);
  } catch (e) { console.warn('sin autosave', e); }
  // tamaño natural del logo (para mantener su proporción)
  try {
    const im = await loadImg(state.logo.src);
    state.logo.nw = im.naturalWidth; state.logo.nh = im.naturalHeight;
  } catch {}
  syncUI();
  resetHistory();
  requestRender();
  setupFonts();
})();
