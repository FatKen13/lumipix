// LumiPix v0.3 — giao diện & điều phối.
import { toImageData, OffscreenCanvasOr, fmtPct, fmtNum, round, nextFrame, clamp, linToOklab, SRGB_TO_LIN } from './util.js';
import { analyzeImage } from './analyze.js';
import { detectFaces } from './face.js';
import { evaluate, buildRecipe, PARAMS, IDENTITY } from './issues.js';
import { Renderer } from './renderer.js';
import { LAYERS, buildMasks, drawOverlay } from './overlay.js';
import * as AI from './ai.js';
import { STYLES, CARTOON_PARAMS, autoCartoon, kmeansPalette, paletteHex, randomVariant } from './cartoon.js';
import { segmentSubject, maskBox, unionMask, findPeople, peopleMask } from './segment.js';
import { parsePrompt, CHIPS, stripVN } from './prompt.js';
import * as Mem from './memory.js';
import { BG_COLORS, personPoints, blurCanvas, refineMask, upsampleAlpha, shrinkImageData, meanLinear, matchGains, personLayer, fillBehind, composite, colorBackdrop, makeCanvas } from './background.js';
import { BEAUTY_PARAMS, LIP_COLORS, BEAUTY_ZERO, buildBeautyMasks, autoBeauty } from './beauty.js';
import { composeIcon, downscale, makeZip, suggestBackgrounds, subjectColor, SHAPES, DEFAULT_ICON, ICON_SIZES } from './icon.js';

const $ = (id) => document.getElementById(id);
const S = {
  name: 'anh', type: 'image/jpeg', bitmap: null, A: null, big: null, masks: null,
  issues: [], scores: null, strength: 1, manual: {}, recipe: null,
  showOriginal: false, analysisMode: false,
  layers: { thirds: true, subject: true, crop: true, horizon: true, faces: true, clipping: false, zones: false, regions: false, sharpness: false },
  after: null, aiLast: null,
  bg: null, // đổi phông {mode, blur, color, img, scale, x, y, match}
  beauty: null, // {skin, bright, ..., lipColor, sel:[bool]}
  cartoon: null, // {style, mode, smooth, ..., palette}
  tab: 'overview',
  icon: { points: [], mask: null, opts: { ...DEFAULT_ICON }, bgColor: null, bgList: [], canvas: null },
};
let renderer = null;

// ---------------------------------------------------------------- tiện ích UI
function toast(msg, ms = 3500) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}
function busy(on, text = 'Đang xử lý…') { $('busy').hidden = !on; $('busyText').textContent = text; }
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
// Khả năng của nền tảng khi chạy như trang artifact trên claude.ai (null nếu chạy bình thường).
const cap = (name) => (window.claude && typeof window.claude.use === 'function' ? window.claude.use(name).catch(() => null) : Promise.resolve(null));
async function download(blob, name) {
  const dl = await cap('downloads');
  if (dl) {
    try { await dl.save({ filename: name, data: blob }); } catch (e) { toast('Không lưu được file: ' + (e.message || e.code || e)); }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const scoreColor = (v) => (v >= 78 ? 'var(--good)' : v >= 55 ? 'var(--warn)' : 'var(--bad)');

// ---------------------------------------------------------------- khởi tạo
function init() {
  try { renderer = new Renderer($('view')); }
  catch (e) {
    $('drop').innerHTML = `<div class="drop-inner"><p><b>Không khởi động được bộ dựng ảnh.</b></p><p class="muted">${esc(e.message)}<br>LumiPix cần trình duyệt hỗ trợ WebGL2 (Chrome, Edge, Firefox, Safari 15+).</p></div>`;
    return;
  }
  $('fileInput').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openFile(f); });
  $('jsonInput').addEventListener('change', (e) => { if (e.target.files[0]) applyJsonFile(e.target.files[0]); e.target.value = ''; });
  $('btnSample').addEventListener('click', async () => {
    const r = await fetch('assets/sample.jpg');
    openFile(new File([await r.blob()], 'anh-mau.jpg', { type: 'image/jpeg' }));
  });
  const drop = $('viewer');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
  drop.addEventListener('dragleave', () => $('drop').classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault(); $('drop').classList.remove('over');
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
    const j = [...e.dataTransfer.files].find((x) => x.name.endsWith('.json'));
    if (f) openFile(f); else if (j) applyJsonFile(j);
  });
  window.addEventListener('paste', (e) => {
    const it = [...(e.clipboardData || {}).items || []].find((x) => x.type.startsWith('image/'));
    if (it) openFile(it.getAsFile());
  });
  // Giữ để xem gốc
  const hold = (on) => { if (!S.bitmap || S.showOriginal === on) return; S.showOriginal = on; $('badge').hidden = !on; render(); };
  for (const el of [$('btnHold'), $('canvasWrap'), $('btnSimpleHold')]) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (el.id === 'canvasWrap' && S.tab === 'icon' && !document.body.classList.contains('simple')) { iconPick(e); return; }
      if (el.id === 'canvasWrap' && S.bgPick) { bgAddPoint(e); return; }
      if (el.id === 'canvasWrap' && bgDraggable()) { bgDragStart(e); return; }
      hold(true);
    });
    el.addEventListener('pointerup', () => hold(false));
    el.addEventListener('pointerleave', () => hold(false));
    el.addEventListener('pointercancel', () => hold(false));
  }
  window.addEventListener('keydown', (e) => { if (e.key === '\\' && !e.repeat) hold(true); });
  window.addEventListener('keyup', (e) => { if (e.key === '\\') hold(false); });
  $('chkAnalysis').addEventListener('change', (e) => { S.analysisMode = e.target.checked; $('layers').hidden = !S.analysisMode; render(); });
  $('layers').innerHTML = LAYERS.map(([k, l]) => `<label><input type="checkbox" data-layer="${k}" ${S.layers[k] ? 'checked' : ''}> ${l}</label>`).join('');
  $('layers').addEventListener('change', (e) => { S.layers[e.target.dataset.layer] = e.target.checked; render(); });
  $('strength').addEventListener('input', (e) => {
    S.strength = e.target.value / 100;
    $('strengthVal').textContent = e.target.value + '%';
    update();
  });
  document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tabpane').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + b.dataset.tab));
    S.tab = b.dataset.tab;
    document.body.classList.toggle('pick-mode', S.tab === 'icon');
    if (S.tab === 'icon') onIconTab();
    render();
  }));
  $('btnExportJson').addEventListener('click', exportJson);
  $('btnSave').addEventListener('click', saveImage);
  $('btnResetManual').addEventListener('click', () => { S.manual = {}; buildSliders(); update(); });
  window.addEventListener('resize', () => S.bitmap && render());
  buildSliders();
  initCartoon();
  initIcon();
  initBeauty();
  initBg();
  initAI();
  initSimple();
  initMemory();
  initWho();
}

// ---------------------------------------------------------------- mở & phân tích ảnh
async function openFile(file) {
  if (!file) return;
  busy(true, 'Đang đọc ảnh…');
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    S.name = (file.name || 'anh').replace(/\.[^.]+$/, '');
    S.type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    if (S.bitmap && S.bitmap.close) S.bitmap.close();
    S.bitmap = bitmap;
    const maxPrev = Math.min(4096, renderer.maxTex);
    const s = Math.min(1, maxPrev / Math.max(bitmap.width, bitmap.height));
    const preview = s < 1
      ? await createImageBitmap(bitmap, { resizeWidth: Math.round(bitmap.width * s), resizeHeight: Math.round(bitmap.height * s), resizeQuality: 'high' })
      : bitmap;
    renderer.setSource(bitmap, preview);
    S.manual = {}; S.strength = 1; $('strength').value = 100; $('strengthVal').textContent = '100%';
    $('drop').hidden = true; $('canvasWrap').hidden = false; $('toolbar').hidden = false;
    S.A = null; S.issues = []; S.recipe = { ...IDENTITY }; S.cartoon = null; S.beauty = null; S._bm = null; S.bg = null; S.bgMask = null; S.bgMaskWho = null; S.people = null; S.bgMaskGeo = null; S.bgCache = {}; S.bgWantImage = false; bgShow(); S._palKey = null; S._galleryKey = null;
    S.icon.points = []; S.icon.mask = null; S.icon.bgColor = null; S.icon.art = null;
    $('simpleIcon').hidden = true;
    render();
    await analyze();
  } catch (e) {
    console.error(e);
    toast('Không mở được ảnh: ' + e.message, 6000);
  } finally { busy(false); }
}

async function analyze() {
  const bmp = S.bitmap;
  busy(true, 'Đang phân tích ảnh…');
  await nextFrame();
  const big = await toImageData(bmp, 1024);
  const small = await toImageData(bmp, 320);
  let native = null;
  if (Math.max(bmp.width, bmp.height) > 1100) {
    const cw = Math.min(768, bmp.width), ch = Math.min(768, bmp.height);
    const crop = await createImageBitmap(bmp, Math.round((bmp.width - cw) / 2), Math.round((bmp.height - ch) / 2), cw, ch);
    native = await toImageData(crop, 4096);
    crop.close && crop.close();
  }
  let faces = [];
  let faceNote = '';
  try {
    faces = await detectFaces(bmp, (t) => busy(true, t));
  } catch (e) {
    console.warn('Face model', e);
    faceNote = window.claude
      ? 'Bản xem trên claude.ai chưa kèm model khuôn mặt. Chạy bản đầy đủ trên máy để có nhận diện khuôn mặt.'
      : 'Không chạy được nhận diện khuôn mặt: ' + e.message;
  }
  busy(true, 'Đang tính các chỉ số…');
  await nextFrame();
  const A = analyzeImage({ big, small, native, faces, width: bmp.width, height: bmp.height });
  if (faceNote) A.faceNote = faceNote;
  S.A = A; S.big = big;
  S.masks = buildMasks(A, big);
  const ev = evaluate(A);
  S.issues = ev.issues; S.scores = ev.scores; S.scene = ev.scene;
  S.defaultEnabled = S.issues.map((i) => i.enabled);
  S.history = [];
  const memNote = memOnOpen(bmp);
  simpleReady(memNote);
  $('btnExportJson').disabled = false; $('btnSave').disabled = false; $('btnAI').disabled = false;
  renderAnalysisTab();
  renderCartoonTab();
  renderBeautyTab();
  update();
  busy(false);
  $('iconEmpty').hidden = true; $('iconBody').hidden = false;
  if (S.tab === 'icon') onIconTab();
  if (faceNote) toast(faceNote, 6000);
}

// ---------------------------------------------------------------- recipe & dựng ảnh
function currentRecipe() {
  const r = buildRecipe(S.issues, S.strength, S.manual, S.A ? S.A.faces : []);
  if (S.manual.wbGains) r.wbGains = r.wbGains.map((g, i) => round(g * S.manual.wbGains[i], 4));
  const b = beautyFor();
  if (b) r.beauty = b;
  if (S.cartoon && S.cartoon.style !== 'none') r.cartoon = withCartoon(r, S.cartoon);
  return r;
}

function update() {
  if (!S.bitmap) return;
  S.recipe = currentRecipe();
  renderOverview();
  updateSliderInfo();
  showCartoonPalette();
  render();
  scheduleGallery();
  scheduleAfter();
  if (S.bg) bgSoon();
  memSaveSoon();
}

function render() {
  if (!S.bitmap || !renderer) return;
  const viewer = $('viewer');
  const pad = 24;
  const cssW = viewer.clientWidth - pad * 2, cssH = viewer.clientHeight - pad * 2;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const original = S.showOriginal || S.analysisMode;
  const recipe = original ? IDENTITY : S.recipe || IDENTITY;
  const noise = S.A ? S.A.noise.sigmaNative / 255 : 0;
  const maxSide = 2560;
  const { w, h } = renderer.renderPreview(recipe, Math.min(cssW * dpr, maxSide), Math.min(cssH * dpr, maxSide), noise);
  const scale = Math.min(cssW / (w / dpr), cssH / (h / dpr), 1);
  const dw = Math.round((w / dpr) * scale), dh = Math.round((h / dpr) * scale);
  const v = $('view');
  v.style.width = dw + 'px'; v.style.height = dh + 'px';
  drawOverlay($('overlay'), S.analysisMode ? S.A : null, S.masks || {}, S.layers, dw, dh);
  if (S.tab === 'icon' && !original && S.icon.points.length && !document.body.classList.contains('simple')) drawIconPoints(dw, dh);
  $('badge').hidden = !S.showOriginal;
  const showComp = !!(S.bg && S.bg.canvas) && !original;
  document.body.classList.toggle('bg-mode', showComp);
  $('comp').hidden = !showComp;
  if (showComp) {
    const C = S.bg.canvas, k = Math.min(cssW / C.width, cssH / C.height, 1);
    const cw = Math.round(C.width * k), ch = Math.round(C.height * k);
    const comp = $('comp');
    comp.width = Math.round(cw * dpr); comp.height = Math.round(ch * dpr);
    comp.style.width = cw + 'px'; comp.style.height = ch + 'px';
    const cx = comp.getContext('2d'); cx.imageSmoothingQuality = 'high';
    cx.drawImage(C, 0, 0, comp.width, comp.height);
    drawOverlay($('overlay'), null, {}, S.layers, cw, ch);
  }
}

// "Điểm sau khi sửa": dựng ảnh kết quả cỡ nhỏ rồi phân tích lại.
function scheduleAfter() {
  clearTimeout(scheduleAfter._t);
  scheduleAfter._t = setTimeout(computeAfter, 450);
}
async function computeAfter() {
  if (!S.A || !S.recipe) return;
  const r = S.recipe;
  if (r.cartoon) {
    $('afterLine').innerHTML = '<span class="muted">Đang bật hoạt hình: điểm chất lượng chỉ tính cho ảnh thật.</span>';
    $('simpleScore').textContent = `Đang ở kiểu ${STYLES[r.cartoon.style].label}.`;
    return;
  }
  const A0 = S.A;
  const geo = renderer.geometry(r);
  const img = renderer.renderToImageData(r, 1024, A0.noise.sigmaNative / 255);
  const c = new OffscreenCanvasOr(img.width, img.height);
  c.getContext('2d').putImageData(img, 0, 0);
  const small = await toImageData(c, 320);
  const faces = A0.faces.map((f) => {
    const p0 = geo.toOut(f.box.x, f.box.y), p1 = geo.toOut(f.box.x + f.box.w, f.box.y + f.box.h);
    return { ...f, box: { x: p0[0], y: p0[1], w: p1[0] - p0[0], h: p1[1] - p0[1] }, landmarks: [] };
  });
  const B = analyzeImage({ big: img, small, native: null, faces, width: geo.outW, height: geo.outH, lite: true });
  B.sceneType = A0.sceneType;
  B.palette = A0.palette;
  // Quy đổi nhiễu về độ phân giải gốc theo tỉ lệ thay đổi khi xem thu nhỏ
  const k = A0.noise.sigmaView > 0.05 ? B.noise.sigmaView / A0.noise.sigmaView : 1;
  B.noise.sigmaNative = round(A0.noise.sigmaNative * k, 2);
  B.horizon = A0.horizon ? { ...A0.horizon, tiltDeg: round(A0.horizon.tiltDeg + (r.rotate || 0), 2) } : null;
  B.cropSuggestion = r.crop ? null : A0.cropSuggestion;
  B.subject = A0.subject;
  B.backlight = A0.backlight && A0.backlight.isBacklit
    ? { ...A0.backlight, isBacklit: (r.params.shadows + r.params.faceLight) < 25, score: A0.backlight.score * 0.5 }
    : A0.backlight;
  const ev = evaluate(B);
  S.after = ev.scores;
  const d = ev.scores.total - S.scores.total;
  $('afterLine').innerHTML = `Sau khi sửa (ước tính): <b>${ev.scores.total}</b> ${d >= 0 ? '▲ +' + d : '▼ ' + d}`;
  $('simpleScore').textContent = `Điểm chất lượng: ${S.scores.total} → ${ev.scores.total} (ước tính, thang 100).`;
}

// ---------------------------------------------------------------- tab Tổng quan
function renderOverview() {
  if (!S.A) return;
  $('emptyNote').hidden = true; $('overview').hidden = false;
  const sc = S.scores;
  const ring = $('scoreRing');
  ring.style.setProperty('--v', sc.total);
  ring.style.setProperty('--c', scoreColor(sc.total));
  $('scoreTotal').textContent = sc.total;
  $('scoreGrade').textContent = sc.grade;
  const st = S.A.sceneType || [];
  $('sceneLine').textContent = st.length ? 'Loại ảnh: ' + st.map((s) => `${s.label} (${Math.round(s.confidence * 100)}%)`).join(', ') : '';
  $('aspects').innerHTML = sc.aspects.map((a) =>
    `<div class="aspect"><span>${a.label}</span><div class="bar"><i style="width:${a.score}%;background:${scoreColor(a.score)}"></i></div><b>${a.score}</b></div>`).join('');
  const box = $('issues');
  if (!S.issues.length) {
    box.innerHTML = '<div class="ok-note">Không phát hiện lỗi đáng kể. Ảnh đã khá tốt, bạn có thể tinh chỉnh thêm theo ý thích.</div>';
    return;
  }
  box.innerHTML = S.issues.map((it, i) => `
    <div class="issue sev-${it.severityLabel} ${it.enabled ? '' : 'off'}">
      <div class="head">
        <input type="checkbox" data-i="${i}" ${it.enabled ? 'checked' : ''} ${it.infoOnly ? 'disabled' : ''} title="Bật/tắt cách sửa">
        <div class="title">${esc(it.title)}</div><span class="sev">${it.infoOnly ? 'thông tin' : it.severityLabel}</span>
      </div>
      <div class="detail">${esc(it.detail)}</div>
      <div class="fix">${esc(it.fixText)}</div>
    </div>`).join('');
  box.querySelectorAll('input[type=checkbox]').forEach((cb) => cb.addEventListener('change', () => {
    S.issues[+cb.dataset.i].enabled = cb.checked;
    update();
  }));
}

// ---------------------------------------------------------------- tab Tinh chỉnh
function buildSliders() {
  const defs = { ...PARAMS, rotate: { label: 'Xoay (độ)', min: -15, max: 15, step: 0.1 } };
  $('sliders').innerHTML = Object.entries(defs).map(([k, d]) => `
    <div class="slider">
      <div class="row"><b>${d.label}</b><span id="sv-${k}">0</span></div>
      <input type="range" data-k="${k}" min="${d.min}" max="${d.max}" step="${d.step}" value="${S.manual[k] || 0}">
      <div class="auto" id="sa-${k}"></div>
    </div>`).join('');
  $('sliders').querySelectorAll('input').forEach((el) => {
    el.addEventListener('input', () => { S.manual[el.dataset.k] = +el.value; update(); });
    el.addEventListener('dblclick', () => { el.value = 0; S.manual[el.dataset.k] = 0; update(); });
  });
  updateSliderInfo();
}
function updateSliderInfo() {
  if (!S.recipe) return;
  for (const k of [...Object.keys(PARAMS), 'rotate']) {
    const m = S.manual[k] || 0;
    const total = k === 'rotate' ? S.recipe.rotate : S.recipe.params[k];
    const auto = round(total - m, 2);
    const fmt = (v) => (v > 0 ? '+' : '') + fmtNum(v, k === 'exposure' || k === 'rotate' ? 2 : 0);
    const sv = $('sv-' + k), sa = $('sa-' + k);
    if (sv) sv.textContent = 'chỉnh tay ' + fmt(m);
    if (sa) sa.textContent = `tự động ${fmt(auto)} · tổng ${fmt(total)}`;
    const inp = document.querySelector(`#sliders input[data-k="${k}"]`);
    if (inp && +inp.value !== m) inp.value = m;
  }
}


// ---------------------------------------------------------------- tab Hoạt hình
// Số liệu cho hoạt hình, đo trên ảnh đã sửa (chưa hoạt hình) cỡ 256px:
// dải sáng OKLab (p2..p98) và bảng màu k-means cho kiểu "Phẳng".
// Chỉ tính lại khi công thức sáng/màu/hình học hoặc số màu thay đổi.
function cartoonStats(r, k, wantPalette) {
  const base = { ...r };
  delete base.cartoon;
  const key = JSON.stringify([base.params, base.wbGains, base.rotate, base.crop, wantPalette ? k : 0]);
  if (S._palKey === key && S._stats) return S._stats;
  const img = renderer.renderToImageData(base, 256, S.A ? S.A.noise.sigmaNative / 255 : 0);
  const d = img.data, H = new Uint32Array(256), lab = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    linToOklab(SRGB_TO_LIN[d[i]], SRGB_TO_LIN[d[i + 1]], SRGB_TO_LIN[d[i + 2]], lab);
    H[Math.min(255, Math.max(0, Math.round(lab[0] * 255)))]++; n++;
  }
  const pct = (q) => { let acc = 0; for (let i = 0; i < 256; i++) { acc += H[i]; if (acc >= q * n) return i / 255; } return 1; };
  const out = { range: [round(pct(0.02), 3), round(pct(0.98), 3)], palette: null };
  if (wantPalette) {
    const geo = renderer.geometry(base);
    const focus = (S.A && S.A.faces || []).map((f) => {
      const p0 = geo.toOut(f.box.x, f.box.y), p1 = geo.toOut(f.box.x + f.box.w, f.box.y + f.box.h);
      return [p0[0], p0[1], p1[0] - p0[0], p1[1] - p0[1]];
    });
    out.palette = kmeansPalette(img, k, focus);
  }
  S._stats = out; S._palKey = key;
  return out;
}

// Gắn thông số hoạt hình (đã kèm số liệu đo trên ảnh) vào công thức r.
function withCartoon(r, cs) {
  const c = { ...cs };
  delete c.autoNotes;
  const wantPal = c.mode === 'palette' || c.mode === 'pixel';
  const st = cartoonStats(r, c.colors, wantPal);
  c.range = st.range;
  if (wantPal) c.palette = st.palette; else delete c.palette;
  if (c.blush > 0) c.cheeks = cheeksFor(r); else delete c.cheeks;
  return c;
}

// Vị trí 2 má (chuẩn hóa theo ảnh xuất) + bán kính (theo cạnh dài), từ điểm mốc MediaPipe 50 / 280.
function cheeksFor(r) {
  const faces = (S.A && S.A.faces) || [];
  if (!faces.length) return [];
  const geo = renderer.geometry(r);
  const long = Math.max(geo.outW, geo.outH);
  const out = [];
  for (const f of faces.slice(0, 6)) {
    const lm = f.landmarks || [];
    const pts = lm.length >= 468 ? [lm[50], lm[280]] : [[f.box.x + f.box.w * 0.27, f.box.y + f.box.h * 0.64], [f.box.x + f.box.w * 0.73, f.box.y + f.box.h * 0.64]];
    const rad = (0.12 * f.box.w * renderer.W) / long;
    for (const pt of pts) {
      const q = geo.toOut(pt[0], pt[1]);
      out.push([round(q[0], 4), round(q[1], 4), round(rad, 4)]);
    }
  }
  return out;
}

// Bộ sưu tập: dựng thử mọi kiểu trên ảnh hiện tại (ảnh nhỏ) để chọn bằng mắt.
function scheduleGallery() {
  clearTimeout(scheduleGallery._t);
  scheduleGallery._t = setTimeout(buildGallery, 300);
}
async function buildGallery() {
  if (!S.A || !$('tab-cartoon').classList.contains('active')) { S._galleryDirty = true; return; }
  const base = currentRecipe();
  delete base.cartoon;
  const key = JSON.stringify([S.name, S.bitmap.width, base.params, base.wbGains, base.rotate, base.crop]);
  if (key === S._galleryKey) return;
  S._galleryKey = key; S._galleryDirty = false;
  const ns = S.A.noise.sigmaNative / 255;
  const fr = galleryFocus(base);
  const tmp = document.createElement('canvas');
  const c = document.createElement('canvas');
  c.width = 320; c.height = 240;
  for (const [style] of Object.entries(STYLES)) {
    const img = document.querySelector(`.style-btn[data-style="${style}"] img`);
    if (!img) continue;
    const r = { ...base };
    if (style !== 'none') r.cartoon = withCartoon(base, autoCartoon(S.A, style));
    // dựng đủ lớn để vùng cắt (mặt / chủ thể) vẫn nét ở 320×240
    const data = renderer.renderToImageData(r, Math.min(1400, Math.round(320 / fr[2])), ns);
    tmp.width = data.width; tmp.height = data.height;
    tmp.getContext('2d').putImageData(data, 0, 0);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tmp, fr[0] * data.width, fr[1] * data.height, fr[2] * data.width, fr[3] * data.height, 0, 0, 320, 240);
    img.src = c.toDataURL('image/jpeg', 0.85);
    await nextFrame();
    if (S._galleryKey !== key) return;
  }
  render();
}

// Vùng xem thử (chuẩn hóa theo ảnh xuất, tỉ lệ 4:3): quanh khuôn mặt lớn nhất, không có thì quanh chủ thể.
function galleryFocus(r) {
  const geo = renderer.geometry(r);
  const ar = geo.outW / geo.outH;
  let cx = 0.5, cy = 0.5, w = 1;
  const f = S.A.faces && S.A.faces[0];
  if (f) {
    const p0 = geo.toOut(f.box.x, f.box.y), p1 = geo.toOut(f.box.x + f.box.w, f.box.y + f.box.h);
    cx = (p0[0] + p1[0]) / 2; cy = (p0[1] + p1[1]) / 2 + (p1[1] - p0[1]) * 0.1;
    w = (p1[0] - p0[0]) * 2.6;
  } else if (S.A.subject) {
    const sb = S.A.subject;
    const q = geo.toOut(sb.x, sb.y);
    cx = q[0]; cy = q[1];
    w = sb.box ? Math.max(0.45, sb.box.w * 1.1) : 0.6;
  }
  w = Math.min(1, Math.max(0.3, w));
  let h = (w * ar * 3) / 4;               // chiều cao chuẩn hóa để giữ khung 4:3
  if (h > 1) { w /= h; h = 1; }
  const x = Math.min(1 - w, Math.max(0, cx - w / 2)), y = Math.min(1 - h, Math.max(0, cy - h / 2));
  return [x, y, w, h];
}

// Bảng so sánh mọi kiểu: một ảnh JPG lưới, mỗi ô có tên kiểu.
async function saveCompareSheet() {
  busy(true, 'Đang tạo bảng so sánh…');
  try {
    await nextFrame();
    const base = currentRecipe();
    delete base.cartoon;
    const ns = S.A.noise.sigmaNative / 255;
    const styles = Object.keys(STYLES);
    const cells = [];
    for (const st of styles) {
      const r = { ...base };
      if (st !== 'none') r.cartoon = withCartoon(base, st === (S.cartoon && S.cartoon.style) ? S.cartoon : autoCartoon(S.A, st));
      cells.push([st, renderer.renderToImageData(r, 900, ns)]);
      $('busyText').textContent = `Đang tạo bảng so sánh… ${cells.length}/${styles.length}`;
      await nextFrame();
    }
    const cw = cells[0][1].width, chh = cells[0][1].height, lab = 44, cols = 4, rows = Math.ceil(cells.length / cols);
    const cv = document.createElement('canvas');
    cv.width = cols * cw; cv.height = rows * (chh + lab);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#15181d'; ctx.fillRect(0, 0, cv.width, cv.height);
    cells.forEach(([st, d], i) => {
      const x = (i % cols) * cw, y = Math.floor(i / cols) * (chh + lab);
      const t = document.createElement('canvas'); t.width = d.width; t.height = d.height;
      t.getContext('2d').putImageData(d, 0, 0);
      ctx.drawImage(t, x, y);
      ctx.fillStyle = '#e8eaed'; ctx.font = '600 24px system-ui, sans-serif';
      ctx.fillText(STYLES[st].label, x + 14, y + chh + 31);
    });
    const blob = await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.9));
    download(blob, `${S.name}_so-sanh-hoat-hinh.jpg`);
    toast('Đã lưu bảng so sánh các kiểu.');
  } catch (e) {
    console.error(e); toast('Lỗi khi tạo bảng so sánh: ' + e.message, 6000);
  } finally { busy(false); render(); }
}

function initCartoon() {
  $('cartoonStyles').innerHTML = Object.entries(STYLES).map(([k, st]) =>
    `<button class="style-btn${k === 'none' ? ' active' : ''}" data-style="${k}" disabled><img alt=""><span>${st.label}</span><small>${st.hint || ''}</small></button>`).join('');
  $('cartoonStyles').addEventListener('click', (e) => {
    const b = e.target.closest('.style-btn');
    if (!b || !S.A) return;
    setCartoonStyle(b.dataset.style);
  });
  $('btnCartoonAuto').addEventListener('click', () => S.cartoon && setCartoonStyle(S.cartoon.style));
  $('btnCartoonVariant').addEventListener('click', () => {
    if (!S.cartoon) return;
    S.cartoon = randomVariant(autoCartoon(S.A, S.cartoon.style));
    renderCartoonTab(); update();
  });
  $('btnCompare').addEventListener('click', () => S.A && saveCompareSheet());
  document.querySelector('.tab[data-tab="cartoon"]').addEventListener('click', () => { if (S._galleryDirty || !S._galleryKey) scheduleGallery(); });
  $('cartoonSliders').addEventListener('input', (e) => {
    const k = e.target.dataset.k;
    if (!k || !S.cartoon) return;
    S.cartoon[k] = +e.target.value;
    updateCartoonValues();
    update();
  });
}

function setCartoonStyle(style) {
  S.cartoon = style === 'none' ? null : autoCartoon(S.A, style);
  renderCartoonTab();
  update();
}

function renderCartoonTab() {
  const style = S.cartoon ? S.cartoon.style : 'none';
  document.querySelectorAll('.style-btn').forEach((b) => {
    b.disabled = !S.A;
    b.classList.toggle('active', b.dataset.style === style);
  });
  $('cartoonBody').hidden = !S.cartoon;
  $('btnCompare').disabled = !S.A;
  if (!S.cartoon) return;
  const c = S.cartoon;
  const notes = c.autoNotes || [];
  $('cartoonNotes').innerHTML = `<b>${esc(STYLES[c.style].label)}</b> · ` +
    (notes.length ? 'Tự điều chỉnh: ' + esc(notes.join('; ')) + '.' : 'Dùng thông số chuẩn của kiểu này.');
  $('cartoonSliders').innerHTML = Object.entries(CARTOON_PARAMS)
    .filter(([, d]) => (!d.modes || d.modes.includes(c.mode)) && (!d.needFace || (S.A && S.A.faces.length)))
    .map(([k, d]) => `
    <div class="slider">
      <div class="row"><b>${d.label}</b><span id="cv-${k}"></span></div>
      <input type="range" data-k="${k}" min="${d.min}" max="${d.max}" step="${d.step}" value="${c[k] ?? 0}">
    </div>`).join('');
  updateCartoonValues();
}

function updateCartoonValues() {
  const c = S.cartoon;
  if (!c) return;
  for (const k of Object.keys(CARTOON_PARAMS)) {
    const el = $('cv-' + k);
    if (!el) continue;
    const v = c[k] ?? 0;
    el.textContent = k === 'lineWidth' ? fmtNum(v, 1) : k === 'mix' ? v + '%' : (k === 'saturation' && v > 0 ? '+' : '') + v;
  }
}

function showCartoonPalette() {
  const box = $('cartoonPalette');
  const pal = S.recipe && S.recipe.cartoon && S.recipe.cartoon.palette;
  box.hidden = !pal;
  if (pal) box.innerHTML = paletteHex(pal).map((h) => `<i style="background:${h}" title="${h}"></i>`).join('');
}


// ---------------------------------------------------------------- tab Icon
function initIcon() {
  const st = $('iconStyle');
  st.innerHTML = `<option value="same">Giống tab Hoạt hình</option>` +
    Object.entries(STYLES).map(([k, v]) => `<option value="${k}">${k === 'none' ? 'Ảnh thật (không hoạt hình)' : v.label}</option>`).join('');
  $('iconShape').innerHTML = Object.entries(SHAPES).map(([k, v]) => `<button data-shape="${k}">${v}</button>`).join('');
  const O = S.icon.opts;
  st.value = O.style;
  $('iconOutline').value = O.outline; $('iconPadding').value = O.padding; $('iconRing').value = O.ring; $('iconShadow').checked = O.shadow;
  st.addEventListener('change', () => { O.style = st.value; S.icon.art = null; iconCompose(); });
  $('iconFrame').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { O.frame = b.dataset.frame; S.icon.bgColor = null; iconCompose(); } });
  $('iconShape').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { O.shape = b.dataset.shape; iconCompose(); } });
  $('iconBg').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    O.bg = b.dataset.bg; iconCompose();
  });
  for (const [id, k] of [['iconOutline', 'outline'], ['iconPadding', 'padding'], ['iconRing', 'ring']]) {
    $(id).addEventListener('input', () => { O[k] = +$(id).value; iconComposeSoon(); });
  }
  $('iconShadow').addEventListener('change', () => { O.shadow = $('iconShadow').checked; iconCompose(); });
  $('btnIconAuto').addEventListener('click', () => { S.icon.points = autoIconPoints(); iconSegment(); });
  $('btnIconPng').addEventListener('click', saveIconPng);
  $('btnIconZip').addEventListener('click', saveIconZip);
}

function onIconTab() {
  if (!S.A) return;
  if (!S.icon.mask) { S.icon.points = autoIconPoints(); iconSegment(); }
  else iconCompose();
}

// Điểm tự chọn: tâm khuôn mặt lớn nhất; không có mặt thì điểm nổi bật nhất + tâm hộp chủ thể
// (2 điểm để lấy trọn vật, ví dụ cả cái cốc chứ không chỉ mặt nước trong cốc).
function autoIconPoints() {
  const f = S.A.faces && S.A.faces[0];
  if (f) return [{ x: f.box.x + f.box.w / 2, y: f.box.y + f.box.h / 2 }];
  const sb = S.A.subject;
  if (!sb) return [{ x: 0.5, y: 0.5 }];
  const pts = [{ x: sb.x, y: sb.y }];
  if (sb.box) {
    const c = { x: sb.box.x + sb.box.w / 2, y: sb.box.y + sb.box.h / 2 };
    if (Math.hypot(c.x - sb.x, c.y - sb.y) > 0.05) pts.push(c);
  }
  return pts;
}

// Chủ thể chạm ≥ 2 cạnh ảnh hoặc chiếm quá nửa ảnh: cắt nền không đẹp, dùng nguyên khung ảnh.
function iconFullFrame() {
  const b = maskBox(S.icon.mask);
  if (!b) return false;
  const e = 0.01;
  const touches = (b.x < e) + (b.y < e) + (b.x + b.w > 1 - e) + (b.y + b.h > 1 - e);
  let area = 0;
  const a = S.icon.mask.alpha;
  for (let i = 0; i < a.length; i += 7) area += a[i] > 0.5;
  area /= a.length / 7;
  // mặt nạ quá nhỏ (tách hỏng, thường gặp với cách loang màu): cũng dùng nguyên khung
  const tiny = area < (S.icon.mask.method === 'model' ? 0.004 : 0.04);
  return tiny || touches >= 3 || (touches >= 2 && area > 0.45) || area > 0.7;
}

// Bấm lên ảnh: đổi toạ độ hiển thị -> toạ độ ảnh gốc (qua phép xoay/cắt đang áp).
function iconPick(e) {
  if (!S.A) return;
  const r = $('view').getBoundingClientRect();
  const nx = (e.clientX - r.left) / r.width, ny = (e.clientY - r.top) / r.height;
  if (nx < 0 || ny < 0 || nx > 1 || ny > 1) return;
  const geo = renderer.geometry(S.recipe);
  const ox = nx * geo.outW, oy = ny * geo.outH;
  const sx = (geo.m0[0] * ox + geo.m0[1] * oy + geo.m0[2]) / renderer.W;
  const sy = (geo.m1[0] * ox + geo.m1[1] * oy + geo.m1[2]) / renderer.H;
  const p = { x: Math.min(1, Math.max(0, sx)), y: Math.min(1, Math.max(0, sy)) };
  if (e.shiftKey && S.icon.mask) { S.icon.points = [...S.icon.points, p].slice(-8); iconSegment(p); }
  else { S.icon.points = [p]; iconSegment(); }
}

function drawIconPoints(dw, dh) {
  const c = $('overlay'), ctx = c.getContext('2d');
  const dpr = c.width / dw;
  const geo = renderer.geometry(S.recipe);
  ctx.save(); ctx.scale(dpr, dpr);
  for (const p of S.icon.points) {
    const q = geo.toOut(p.x, p.y);
    const x = q[0] * dw, y = q[1] * dh;
    ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(80,200,120,.9)'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
  }
  ctx.restore();
}

// addPoint: thêm vùng (Shift + bấm) — tách riêng điểm mới rồi hợp với mặt nạ đang có.
async function iconSegment(addPoint) {
  busy(true, 'Đang tách chủ thể…');
  try {
    await nextFrame();
    const m0 = await segmentSubject(S.big, addPoint ? [addPoint] : S.icon.points, (t) => busy(true, t));
    const m = addPoint ? unionMask(S.icon.mask, m0) : m0;
    S.icon.mask = m;
    S.icon.note = m.note || '';
    S.icon.maskCanvas = null; S.icon.bgColor = null;
    if (!maskBox(m)) { toast('Không tách được chủ thể ở điểm này. Hãy bấm vào giữa chủ thể.'); }
    if (m.note) toast(m.note, 6000);
    render();
    iconCompose();
  } catch (e) {
    console.error(e); toast('Lỗi tách nền: ' + e.message, 6000);
  } finally { busy(false); }
}

// Khuôn mặt nằm trong vùng chủ thể đã chọn (nếu có).
function iconFace() {
  const m = S.icon.mask;
  if (!m) return null;
  return (S.A.faces || []).find((f) => {
    const x = Math.min(m.w - 1, Math.floor((f.box.x + f.box.w / 2) * m.w)), y = Math.min(m.h - 1, Math.floor((f.box.y + f.box.h / 2) * m.h));
    return m.alpha[y * m.w + x] > 0.5;
  }) || null;
}
function iconFrame() {
  const fr = S.icon.opts.frame;
  return fr === 'auto' ? (iconFace() ? 'face' : 'full') : fr;
}

function iconStyleRecipe(cp) {
  const base = currentRecipe();
  base.rotate = 0; base.crop = null;          // icon dựng theo khung ảnh gốc (khớp với mặt nạ)
  delete base.cartoon;
  const st = S.icon.opts.style;
  const c = st === 'same' ? S.cartoon : st === 'none' ? null : autoCartoon(S.A, st);
  if (c && c.style !== 'none') {
    const cc = { ...c };
    // pixel art cho icon: ~40 ô theo chiều ngang icon (không theo cả ảnh)
    if (cc.mode === 'pixel' && cp) cc.pixelSize = Math.max(2, Math.round((cp.s / 40) / (Math.max(renderer.W, renderer.H) / 1000) * 10) / 10);
    base.cartoon = withCartoon(base, cc);
  }
  return base;
}

// Vùng vuông (px ảnh gốc) quanh chủ thể.
function iconCropPx() {
  const b = maskBox(S.icon.mask) || { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
  const W = renderer.W, H = renderer.H;
  const f = iconFace();
  if (iconFullFrame() && !(iconFrame() === 'face' && f)) {
    const side = Math.min(W, H);
    const sb = S.A.subject || { x: 0.5, y: 0.5 };
    const cx = Math.min(W - side / 2, Math.max(side / 2, sb.x * W)), cy = Math.min(H - side / 2, Math.max(side / 2, sb.y * H));
    return { x: cx - side / 2, y: cy - side / 2, s: side, full: true };
  }
  if (iconFrame() === 'face' && f) {
    // cận mặt: lấy đầu + vai, mặt hơi cao hơn tâm
    const fs = Math.max(f.box.w * W, f.box.h * H);
    const side = fs * 2.7 * (1 + S.icon.opts.padding / 100);
    const cx = (f.box.x + f.box.w / 2) * W, cy = (f.box.y + f.box.h / 2) * H + fs * 0.22;
    return { x: cx - side / 2, y: cy - side / 2, s: side };
  }
  const pad = 1 + (2 * S.icon.opts.padding) / 100;
  const side = Math.max(b.w * W, b.h * H) * pad;
  const cx = (b.x + b.w / 2) * W;
  // chân dung: chủ thể thường bị cắt ở đáy ảnh — đặt sát đáy thay vì giữa
  const touchesBottom = b.y + b.h > 0.985;
  const cy = touchesBottom ? (b.y + b.h) * H - side / 2 + side * 0.02 : (b.y + b.h / 2) * H;
  return { x: cx - side / 2, y: cy - side / 2, s: side };
}

// Cắt vùng (có thể tràn ra ngoài ảnh: phần tràn để trong suốt) ra canvas size×size.
function cropCanvas(src, srcW, srcH, cp, size) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const kx = src.width / srcW, ky = src.height / srcH;   // tỉ lệ từ px ảnh gốc sang px của src
  const x0 = Math.max(0, cp.x), y0 = Math.max(0, cp.y);
  const x1 = Math.min(srcW, cp.x + cp.s), y1 = Math.min(srcH, cp.y + cp.s);
  if (x1 > x0 && y1 > y0) {
    const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high';
    const f = size / cp.s;
    ctx.drawImage(src, x0 * kx, y0 * ky, (x1 - x0) * kx, (y1 - y0) * ky, (x0 - cp.x) * f, (y0 - cp.y) * f, (x1 - x0) * f, (y1 - y0) * f);
  }
  return c;
}

function maskToCanvas(m) {
  const c = document.createElement('canvas'); c.width = m.w; c.height = m.h;
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(m.w, m.h);
  for (let i = 0; i < m.alpha.length; i++) { const j = i * 4; id.data[j] = id.data[j + 1] = id.data[j + 2] = 255; id.data[j + 3] = Math.round(Math.min(1, Math.max(0, m.alpha[i])) * 255); }
  ctx.putImageData(id, 0, 0);
  return c;
}

let iconTimer = 0;
function iconComposeSoon() { clearTimeout(iconTimer); iconTimer = setTimeout(iconCompose, 60); }

// Dựng ảnh nghệ thuật cho vùng icon (chỉ dựng lại khi kiểu vẽ / công thức / vùng cắt đổi).
function iconArt(cp) {
  const r = iconStyleRecipe(cp);
  const key = JSON.stringify([r.params, r.wbGains, r.cartoon, cp]);
  if (S.icon.art && S.icon.artKey === key) return S.icon.art;
  const W = renderer.W, H = renderer.H;
  // độ phân giải dựng sao cho vùng cắt ≈ 1024px
  const N = Math.min(renderer.maxTex, 4096, Math.round((1024 * Math.max(W, H)) / Math.min(cp.s, Math.max(W, H))));
  const img = renderer.renderToImageData(r, N, S.A.noise.sigmaNative / 255);
  const full = document.createElement('canvas'); full.width = img.width; full.height = img.height;
  full.getContext('2d').putImageData(img, 0, 0);
  S.icon.art = cropCanvas(full, W, H, cp, 1024);
  S.icon.artKey = key;
  return S.icon.art;
}

function iconCompose() {
  if (!S.icon.mask || !S.A) return;
  const O = S.icon.opts;
  const cp = iconCropPx();
  const art = iconArt(cp);
  const m = S.icon.mask;
  if (!S.icon.maskCanvas) S.icon.maskCanvas = maskToCanvas(m);
  let maskC;
  if (cp.full) {
    maskC = document.createElement('canvas'); maskC.width = maskC.height = 1024;
    const mx = maskC.getContext('2d'); mx.fillStyle = '#fff'; mx.fillRect(0, 0, 1024, 1024);
  } else maskC = cropCanvas(S.icon.maskCanvas, renderer.W, renderer.H, cp, 1024);
  if (!S.icon.bgColor) {
    const mctx = maskC.getContext('2d').getImageData(0, 0, 1024, 1024).data;
    const lab = subjectColor(art.getContext('2d').getImageData(0, 0, 1024, 1024), (x, y) => mctx[(Math.floor(y * 1024) * 1024 + Math.floor(x * 1024)) * 4 + 3] / 255);
    S.icon.bgList = suggestBackgrounds(lab);
    S.icon.bgColor = S.icon.bgList[0];
  }
  const bgColor = O.bg === 'auto' || O.bg === 'transparent' ? S.icon.bgColor : O.bg;
  const out = composeIcon({ art, maskCanvas: maskC, crop: { x: 0, y: 0, w: 1, h: 1 }, opts: O, bgColor, S: 1024 });
  S.icon.canvas = out;
  const ctx = $('iconCanvas').getContext('2d');
  ctx.clearRect(0, 0, 1024, 1024); ctx.drawImage(out, 0, 0);
  $('iconSmall').innerHTML = '';
  for (const sz of [64, 32, 16]) {
    const c = downscale(out, sz);
    c.title = sz + '×' + sz;
    $('iconSmall').appendChild(c);
  }
  // nút
  document.querySelectorAll('#iconShape button').forEach((b) => b.classList.toggle('active', b.dataset.shape === O.shape));
  const fr = iconFrame(), hasFace = !!iconFace();
  document.querySelectorAll('#iconFrame button').forEach((b) => { b.classList.toggle('active', b.dataset.frame === fr); b.disabled = b.dataset.frame === 'face' && !hasFace; });
  $('iconBg').innerHTML = `<button class="auto${O.bg === 'auto' ? ' active' : ''}" data-bg="auto" title="Tự động">A</button>` +
    S.icon.bgList.map((h) => `<button data-bg="${h}" style="background:${h}" class="${O.bg === h ? 'active' : ''}" title="${h}"></button>`).join('') +
    ['#ffffff', '#1f2430', '#ffd6e0', '#d6f0ff', '#fff1c1'].map((h) => `<button data-bg="${h}" style="background:${h}" class="${O.bg === h ? 'active' : ''}" title="${h}"></button>`).join('') +
    `<button class="none${O.bg === 'transparent' ? ' active' : ''}" data-bg="transparent" title="Trong suốt"></button>`;
  $('iv-outline').textContent = O.outline; $('iv-padding').textContent = O.padding + '%'; $('iv-ring').textContent = O.ring;
  const how = m.method === 'model' ? 'tách bằng model' : 'tách theo màu nền';
  if (!$('simpleIcon').hidden) drawSimpleIcon();
  $('iconNote').textContent = `Chủ thể: ${how} · ${S.icon.points.length} điểm chọn. ` +
    (cp.full ? 'Giữ nguyên nền ảnh (chủ thể chiếm gần hết ảnh hoặc không tách được nền rõ ràng). ' : '') + (S.icon.note || '');
}

async function saveIconPng() {
  if (!S.icon.canvas) return;
  const blob = await new Promise((r) => S.icon.canvas.toBlob(r, 'image/png'));
  download(blob, `${S.name}_icon_1024.png`);
}

async function saveIconZip() {
  if (!S.icon.canvas) return;
  busy(true, 'Đang tạo bộ icon…');
  try {
    const files = [];
    for (const sz of ICON_SIZES) {
      const c = sz === 1024 ? S.icon.canvas : downscale(S.icon.canvas, sz);
      files.push({ name: `icon_${sz}.png`, blob: await new Promise((r) => c.toBlob(r, 'image/png')) });
    }
    files.push({ name: 'icon.json', blob: new Blob([JSON.stringify({ lumipix: '0.2', kind: 'lumipix.icon', source: S.name, points: S.icon.points, options: S.icon.opts, background: S.icon.bgColor, recipe: iconStyleRecipe(iconCropPx()) }, null, 2)], { type: 'application/json' }) });
    download(await makeZip(files), `${S.name}_icon.zip`);
    toast(`Đã lưu ${ICON_SIZES.length} cỡ icon: ${ICON_SIZES.join(', ')} px.`);
  } finally { busy(false); }
}

// ---------------------------------------------------------------- tab Phân tích
function renderAnalysisTab() {
  const A = S.A;
  const kv = (rows) => `<div class="kv">${rows.map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join('')}</div>`;
  const card = (title, body) => `<div class="card"><h4>${title}</h4>${body}</div>`;
  const zoneCells = A.zones.grid3.map((v, i) => {
    const g = Math.round(v * 255);
    return `<div style="background:rgb(${g},${g},${g});color:${v > 0.55 ? '#000' : '#fff'}">${Math.round(v * 100)}%<br>${A.zones.labels3[i]}</div>`;
  }).join('');
  const pal = (A.palette || []).map((p) =>
    `<div class="swatch"><i style="background:${p.hex}"></i><span>${esc(p.name)} <span class="muted small">${p.hex}</span></span><b>${fmtPct(p.pct, 1)}</b></div>`).join('');
  const faces = A.faces.length
    ? A.faces.map((f, k) => kv([
      [`Mặt ${k + 1}`, `${Math.round(f.box.w * A.image.width)}×${Math.round(f.box.h * A.image.height)} px`],
      ['Độ sáng mặt', fmtPct(f.luma, 0)],
      ['Độ nét mặt (Laplacian)', fmtNum(f.sharpness, 0)],
      ['Hướng đầu (yaw/pitch/roll)', f.pose ? `${fmtNum(f.pose.yaw, 0)}° / ${fmtNum(f.pose.pitch, 0)}° / ${fmtNum(f.pose.roll, 0)}°` : '–'],
      ['Mắt', f.eyesClosed ? 'nhắm' : 'mở'], ['Mức cười', fmtPct(f.smile, 0)],
      ['Điểm mốc', `${f.landmarks.length} điểm`],
    ])).join('<hr style="border-color:#2a2f38">')
    : `<div class="muted">${A.faceNote ? esc(A.faceNote) : 'Không phát hiện khuôn mặt.'}</div>`;
  $('analysisBody').innerHTML = [
    card('Histogram (R, G, B, độ sáng)', '<canvas class="hist" id="histCanvas" width="512" height="220"></canvas>'),
    card('Phơi sáng & cắt sáng', kv([
      ['Độ sáng trung bình / trung vị', `${fmtPct(A.exposure.meanLuma, 0)} / ${fmtPct(A.exposure.medianLuma, 0)}`],
      ['Phân vị 5% – 95%', `${fmtPct(A.exposure.p05, 0)} – ${fmtPct(A.exposure.p95, 0)}`],
      ['Cháy sáng (trắng hẳn)', fmtPct(A.clipping.highlights, 2)],
      ['Chạm trần ở 1 kênh màu', fmtPct(A.clipping.highlightsAnyChannel, 2)],
      ['Mất chi tiết vùng tối', fmtPct(A.clipping.shadows, 2)],
    ])),
    card('Dải sáng & tương phản', kv([
      ['Dải sáng', `${fmtNum(A.dynamicRange.stops, 1)} stop`],
      ['Tương phản tổng thể (RMS)', fmtNum(A.contrast.rms, 3)],
      ['Độ trải 2%–98%', fmtPct(A.contrast.spread, 0)],
      ['Tương phản cục bộ', fmtNum(A.contrast.local, 4)],
    ])),
    card('Cân bằng trắng', kv([
      ['Kết luận', `${A.whiteBalance.castName} (cảm giác ${A.whiteBalance.feel})`],
      ['Độ lệch màu (OKLab)', `${fmtNum(A.whiteBalance.castStrength, 4)} · góc ${A.whiteBalance.castHue}°`],
      ['Phương pháp', `${A.whiteBalance.method} · tin cậy ${fmtPct(A.whiteBalance.confidence, 0)}`],
      ['Hệ số R/G/B gợi ý', A.whiteBalance.gainsSuggested.map((g) => fmtNum(g, 3)).join(' / ')],
    ])),
    card('Màu sắc', kv([
      ['Độ rực (Hasler–Süsstrunk)', `${fmtNum(A.color.colorfulness, 1)} · ${A.color.level}`],
      ['Độ bão hòa trung bình', fmtPct(A.color.meanSaturation, 0)],
      ['Tỉ lệ màu ấm', fmtPct(A.color.warmRatio, 0)],
      ['Kiểu phối màu', A.colorScheme ? `${A.colorScheme.label}` : '–'],
    ]) + (A.colorScheme ? `<p class="muted small">${esc(A.colorScheme.detail)}</p>` : '') + `<div class="palette">${pal}</div>`),
    card('Độ nét & nhiễu', kv([
      ['Laplacian toàn ảnh', fmtNum(A.sharpness.laplacianVar, 0)],
      ['Laplacian vùng nét nhất (p90)', `${fmtNum(A.sharpness.p90Block, 0)} → ${A.sharpness.level}`],
      ['Nhiễu σ (gốc / xem / vùng tối)', `${fmtNum(A.noise.sigmaNative, 1)} / ${fmtNum(A.noise.sigmaView, 1)} / ${fmtNum(A.noise.sigmaShadows, 1)}`],
      ['Mức nhiễu', A.noise.level],
    ])),
    card('Bố cục', kv([
      ['Độ nghiêng', A.horizon ? `${fmtNum(A.horizon.tiltDeg, 2)}° (${A.horizon.reference}, tin cậy ${fmtPct(A.horizon.confidence, 0)})` : '–'],
      ['Chủ thể', `${A.subject.source}`],
      ['Vị trí chủ thể', `x ${fmtPct(A.subject.x, 0)}, y ${fmtPct(A.subject.y, 0)}`],
      ['Cách điểm 1/3 gần nhất', fmtPct(A.subject.thirdsDistance, 0)],
      ['Gợi ý cắt', A.cropSuggestion.worthIt ? `giữ ${fmtPct(A.cropSuggestion.w, 0)} khung` : 'không cần'],
    ])),
    card('Ngược sáng', kv([
      ['Kết luận', A.backlight.isBacklit ? 'Có ngược sáng' : 'Không'],
      ['Điểm ngược sáng', fmtNum(A.backlight.score, 2)],
      [`Sáng ${A.backlight.basedOn} / nền`, `${fmtPct(A.backlight.subjectLuma, 0)} / ${fmtPct(A.backlight.backgroundLuma, 0)}`],
    ])),
    card('Bản đồ sáng theo vùng', `<div class="zonegrid">${zoneCells}</div>`),
    card('Thành phần ảnh & loại ảnh', kv([
      ['Da người', fmtPct(A.regions.skin, 1)], ['Bầu trời', fmtPct(A.regions.sky, 1)], ['Cây cỏ', fmtPct(A.regions.vegetation, 1)],
      ...A.sceneType.map((s, i) => [i === 0 ? 'Đoán loại ảnh' : '', `${s.label} (${fmtPct(s.confidence, 0)})`]),
    ])),
    card(`Khuôn mặt (${A.faces.length})`, faces),
    `<p class="muted small">Ảnh ${A.image.width}×${A.image.height} (${fmtNum(A.image.megapixels, 1)} MP) · phân tích trong ${A.timingMs} ms.</p>`,
  ].join('');
  drawHistogram($('histCanvas'), A.histogram);
}

function drawHistogram(c, H) {
  const ctx = c.getContext('2d');
  const w = c.width, h = c.height;
  ctx.clearRect(0, 0, w, h);
  const sm = (arr) => arr.map((_, i) => (arr[Math.max(0, i - 1)] + 2 * arr[i] + arr[Math.min(255, i + 1)]) / 4);
  const chans = [[sm(H.r), 'rgba(255,70,70,.55)'], [sm(H.g), 'rgba(70,220,90,.55)'], [sm(H.b), 'rgba(80,140,255,.55)']];
  const L = sm(H.luma);
  const all = [...chans.map((x) => x[0]), L];
  // thang căn bậc hai để vùng nhỏ vẫn thấy
  const mx = Math.max(...all.map((a) => Math.max(...a.slice(2, 254))));
  ctx.globalCompositeOperation = 'lighter';
  for (const [arr, col] of chans) {
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.moveTo(0, h);
    arr.forEach((v, i) => ctx.lineTo((i / 255) * w, h - Math.min(1, Math.sqrt(v / mx)) * (h - 4)));
    ctx.lineTo(w, h); ctx.closePath(); ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.5;
  ctx.beginPath();
  L.forEach((v, i) => { const x = (i / 255) * w, y = h - Math.min(1, Math.sqrt(v / mx)) * (h - 4); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.stroke();
}

// ---------------------------------------------------------------- JSON
function exportPayload() {
  const A = { ...S.A };
  delete A._maps;
  return {
    lumipix: '0.3',
    kind: 'lumipix.edit',
    exportedAt: new Date().toISOString(),
    source: { name: S.name, width: S.bitmap.width, height: S.bitmap.height },
    analysis: A,
    scores: S.scores,
    scoresAfterEstimate: S.after,
    issues: S.issues.map(({ id, group, title, detail, severity, severityLabel, fixText, fix, enabled, infoOnly }) =>
      ({ id, group, title, detail, severity: round(severity, 3), severityLabel, fixText, fix, enabled, infoOnly: !!infoOnly })),
    recipe: { strength: S.strength, manual: S.manual, final: S.recipe },
    aiLast: S.aiLast,
  };
}
function exportJson() {
  const blob = new Blob([JSON.stringify(exportPayload(), null, 2)], { type: 'application/json' });
  download(blob, `${S.name}.lumipix.json`);
}
async function applyJsonFile(file) {
  if (!S.bitmap) { toast('Hãy mở ảnh trước, rồi áp JSON.'); return; }
  let J;
  try { J = JSON.parse(await file.text()); } catch (e) { toast('File JSON không hợp lệ.'); return; }
  const rec = J.recipe || (J.params ? { final: J } : null);
  if (!rec || !rec.final || !rec.final.params) { toast('JSON không có công thức (recipe) của LumiPix.'); return; }
  const sameImage = J.source && J.source.width === S.bitmap.width && J.source.height === S.bitmap.height && Array.isArray(J.issues);
  if (sameImage) {
    // Cùng ảnh: khôi phục đầy đủ trạng thái bật/tắt, mức độ, chỉnh tay (kể cả xoay/cắt).
    const map = new Map(J.issues.map((i) => [i.id, i.enabled]));
    S.issues.forEach((i) => { if (map.has(i.id)) i.enabled = map.get(i.id); });
    S.strength = rec.strength ?? 1;
    S.manual = { ...(rec.manual || {}) };
    toast('Đã khôi phục công thức cho ảnh này.');
  } else {
    // Ảnh khác: dùng như "preset" màu/sáng, không áp xoay/cắt và làm sáng khuôn mặt.
    S.issues.forEach((i) => { i.enabled = false; });
    S.strength = 1;
    const p = { ...rec.final.params };
    delete p.faceLight;
    S.manual = { ...p, wbGains: rec.final.wbGains || [1, 1, 1] };
    toast('Đã áp công thức như preset màu & sáng (ảnh khác kích thước nên bỏ qua xoay/cắt).', 5000);
  }
  // Hoạt hình: áp lại thông số kiểu (bảng màu sẽ tính lại theo ảnh hiện tại).
  const c = rec.final.cartoon;
  S.cartoon = c && STYLES[c.style] ? { ...c, autoNotes: ['thông số lấy từ file JSON'] } : null;
  S._palKey = null;
  const bj = rec.final.beauty;
  S.beauty = bj ? { ...BEAUTY_ZERO, ...Object.fromEntries(Object.keys(BEAUTY_ZERO).map((k) => [k, bj[k] || 0])), lipColor: LIP_COLORS[bj.lipColor] ? bj.lipColor : 'natural',
    sel: sameImage && Array.isArray(bj.faces) ? bj.faces : beautySel() } : null;
  renderCartoonTab();
  renderBeautyTab();
  $('strength').value = Math.round(S.strength * 100); $('strengthVal').textContent = Math.round(S.strength * 100) + '%';
  buildSliders();
  update();
}

// ---------------------------------------------------------------- lưu ảnh full-res
async function saveImage() {
  if (S.bg && S.bg.canvas) { await saveBgImage(); return; }
  busy(true, 'Đang xuất ảnh độ phân giải gốc…');
  try {
    await nextFrame();
    const canvas = await renderer.exportFull(S.recipe, S.A.noise.sigmaNative / 255,
      (p) => { $('busyText').textContent = `Đang xuất ảnh… ${Math.round(p * 100)}%`; });
    const type = S.type;
    const blob = await new Promise((res) => canvas.toBlob(res, type, 0.95));
    if (!blob) throw new Error('Trình duyệt không mã hóa được ảnh kích thước này.');
    memRecordHabit();
    download(blob, `${S.name}_${S.recipe.cartoon ? 'hoathinh_' + S.recipe.cartoon.style : 'lumipix'}.${type === 'image/png' ? 'png' : 'jpg'}`);
    toast(`Đã lưu ${canvas.width}×${canvas.height} px.`);
  } catch (e) {
    console.error(e);
    toast('Lỗi khi xuất ảnh: ' + e.message, 6000);
  } finally { busy(false); }
}

// ---------------------------------------------------------------- AI & chi phí
let samplePromise = Promise.resolve(null);
function logAI(usage, purpose) {
  const L = AI.loadLedger();
  L.push({ time: new Date().toISOString(), ...usage, purpose });
  AI.saveLedger(L);
  if (S._renderLedger) S._renderLedger();
}
function initAI() {
  const st = AI.loadSettings();
  let prices = AI.loadPrices();
  $('apiKey').value = AI.getKey();
  $('rememberKey').checked = !!localStorage.getItem('lumipix.apikey');
  $('aiEffort').value = st.effort;
  $('usdVnd').value = st.usdToVnd;
  const fillModels = () => {
    $('aiModel').innerHTML = prices.map((p) => `<option value="${esc(p.model)}">${esc(p.label || p.model)}</option>`).join('');
    $('aiModel').value = prices.some((p) => p.model === st.model) ? st.model : prices[0].model;
  };
  const renderPrices = () => {
    $('priceBody').innerHTML = prices.map((p, i) => `<tr><td>${esc(p.label || p.model)}</td>${['input', 'output', 'cacheRead', 'cacheWrite']
      .map((k) => `<td><input type="number" step="0.01" min="0" data-i="${i}" data-k="${k}" value="${p[k] ?? 0}"></td>`).join('')}</tr>`).join('');
    $('priceBody').querySelectorAll('input').forEach((el) => el.addEventListener('change', () => {
      prices[+el.dataset.i][el.dataset.k] = +el.value;
      AI.savePrices(prices); renderLedger();
    }));
  };
  const renderLedger = () => {
    const L = AI.loadLedger();
    const rate = +$('usdVnd').value || 0;
    let tin = 0, tout = 0, usd = 0;
    $('ledgerBody').innerHTML = L.slice().reverse().map((e) => {
      // Gọi trong trang claude.ai: không tính tiền theo token; quy đổi theo giá model đang chọn để tham khảo.
      const priceModel = e.estimated ? { ...e, model: $('aiModel').value } : e;
      const c = AI.costOf(priceModel, prices);
      tin += e.inputTokens; tout += e.outputTokens; if (!e.estimated) usd += c || 0;
      const est = e.estimated ? '≈' : '';
      const cost = c == null ? '?' : e.estimated ? `≈$${c.toFixed(4)}*` : '$' + c.toFixed(4);
      return `<tr><td>${new Date(e.time).toLocaleString('vi-VN')}</td><td>${esc(e.model)}</td><td>${est}${e.inputTokens.toLocaleString('vi-VN')}</td><td>${est}${e.outputTokens.toLocaleString('vi-VN')}</td><td>${cost}</td></tr>`;
    }).join('') || '<tr><td colspan="5" class="muted">Chưa có lần gọi AI nào.</td></tr>';
    $('costSum').innerHTML = `<div>Số lần gọi<b>${L.length}</b></div><div>Token vào / ra<b>${tin.toLocaleString('vi-VN')} / ${tout.toLocaleString('vi-VN')}</b></div>` +
      `<div>Chi phí API<b>$${usd.toFixed(4)}</b>${rate ? `≈ ${Math.round(usd * rate).toLocaleString('vi-VN')} ₫` : ''}</div>`;
    $('ledgerNote').hidden = !L.some((e) => e.estimated);
  };
  fillModels(); renderPrices(); renderLedger();
  S._renderLedger = renderLedger;
  const saveSt = () => { st.model = $('aiModel').value; st.effort = $('aiEffort').value; st.usdToVnd = +$('usdVnd').value || 0; AI.saveSettings(st); renderLedger(); };
  $('aiModel').addEventListener('change', saveSt);
  $('aiEffort').addEventListener('change', saveSt);
  $('usdVnd').addEventListener('change', saveSt);
  $('apiKey').addEventListener('change', () => AI.setKey($('apiKey').value.trim(), $('rememberKey').checked));
  $('rememberKey').addEventListener('change', () => AI.setKey($('apiKey').value.trim(), $('rememberKey').checked));
  $('btnResetPrices').addEventListener('click', () => { prices = AI.DEFAULT_PRICES.map((x) => ({ ...x })); AI.savePrices(prices); fillModels(); renderPrices(); renderLedger(); });
  $('btnClearLedger').addEventListener('click', (e) => {
    const b = e.currentTarget;
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Bấm lần nữa để xóa'; setTimeout(() => { delete b.dataset.armed; b.textContent = 'Xóa sổ'; }, 3000); return; }
    delete b.dataset.armed; b.textContent = 'Xóa sổ';
    AI.saveLedger([]); renderLedger();
  });
  $('btnExportLedger').addEventListener('click', () => {
    const rows = [['thoi_diem', 'model', 'token_vao', 'token_ra', 'cache_doc', 'cache_ghi', 'usd', 'uoc_tinh'].join(',')];
    for (const e of AI.loadLedger()) rows.push([e.time, '"' + e.model + '"', e.inputTokens, e.outputTokens, e.cacheReadTokens || 0, e.cacheWriteTokens || 0, (AI.costOf(e.estimated ? { ...e, model: $('aiModel').value } : e, prices) || 0).toFixed(6), e.estimated ? 1 : 0].join(','));
    download(new Blob([rows.join('\n')], { type: 'text/csv' }), 'lumipix-chi-phi-ai.csv');
  });
  $('aiProvider').value = 'api';
  samplePromise = cap('sample');
  samplePromise.then((smp) => {
    if (!smp) return;
    $('aiProviderRow').hidden = false;
    $('aiProvider').value = 'sample';
    syncProvider();
  });
  const syncProvider = () => {
    const viaSample = $('aiProvider').value === 'sample';
    $('apiKeyBox').hidden = viaSample;
  };
  $('aiProvider').addEventListener('change', syncProvider);
  $('btnAI').addEventListener('click', async () => {
    const viaSample = $('aiProvider').value === 'sample';
    const key = $('apiKey').value.trim();
    if (!viaSample && !key) { toast('Nhập khóa API Anthropic trước.'); return; }
    if (!viaSample) AI.setKey(key, $('rememberKey').checked);
    const btn = $('btnAI');
    btn.disabled = true; btn.textContent = 'Đang chờ AI…';
    try {
      const img = renderer.renderToImageData(S.recipe, 1024, S.A.noise.sigmaNative / 255);
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      c.getContext('2d').putImageData(img, 0, 0);
      const b64 = c.toDataURL('image/jpeg', 0.85).split(',')[1];
      const A = S.A;
      const summary = {
        loai_anh: A.sceneType, diem: S.scores, diem_sau_khi_sua: S.after,
        loi: S.issues.map((i) => ({ id: i.id, title: i.title, enabled: i.enabled, severity: round(i.severity, 2) })),
        phoi_sang: A.exposure, cat_sang: A.clipping, tuong_phan: A.contrast, can_bang_trang: A.whiteBalance,
        mau: A.color, bang_mau: A.palette, do_net: { level: A.sharpness.level, corrected: A.sharpness.corrected },
        nhieu: A.noise, nghieng: A.horizon && { tiltDeg: A.horizon.tiltDeg, confidence: A.horizon.confidence },
        nguoc_sang: A.backlight, so_khuon_mat: A.faces.length, cong_thuc_hien_tai: S.recipe.params,
      };
      let r;
      if (viaSample) {
        const smp = await samplePromise;
        if (!smp) throw new Error('Không dùng được Claude trong trang này.');
        const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
        r = await AI.critiqueViaSample({ sample: smp, jpegBlob: blob, imgW: c.width, imgH: c.height, summary });
        r.refused = false;
      } else {
        r = await AI.critique({ apiKey: key, model: $('aiModel').value, effort: $('aiEffort').value, jpegBase64: b64, summary });
      }
      logAI(r.usage, 'nhan_xet_anh');
      if (r.refused) { $('aiResult').innerHTML = '<div class="ai-box">AI từ chối yêu cầu này.</div>'; return; }
      S.aiLast = { at: new Date().toISOString(), usage: r.usage, result: r.result };
      showAI(r.result);
    } catch (e) {
      console.error(e);
      $('aiResult').innerHTML = `<div class="ai-box">Lỗi khi gọi AI: ${esc(e.message)}</div>`;
    } finally { btn.disabled = false; btn.textContent = 'AI nhận xét ảnh'; }
  });
}

function showAI(res) {
  const li = (a) => (a && a.length ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="muted">–</p>');
  const adj = res.dieu_chinh ? Object.entries(res.dieu_chinh).filter(([, v]) => v) : [];
  $('aiResult').innerHTML = `<div class="ai-box">
    <p>${esc(res.nhan_xet || '')}</p>
    <b>Điểm mạnh</b>${li(res.diem_manh)}
    <b>Nên cải thiện</b>${li(res.can_cai_thien)}
    ${adj.length ? `<b>Gợi ý chỉnh thêm</b><p class="small">${adj.map(([k, v]) => `${esc(PARAMS[k] ? PARAMS[k].label : k)}: ${v > 0 ? '+' : ''}${v}`).join(' · ')}</p>
    <button class="btn" id="btnApplyAI">Áp gợi ý AI vào chỉnh tay</button>` : ''}
  </div>`;
  const b = $('btnApplyAI');
  if (b) b.addEventListener('click', () => {
    for (const [k, v] of adj) if (PARAMS[k]) S.manual[k] = clamp((S.manual[k] || 0) + v, PARAMS[k].min, PARAMS[k].max);
    buildSliders(); update();
    toast('Đã cộng gợi ý của AI vào phần chỉnh tay.');
  });
}

init();
// Hook nhỏ để kiểm thử tự động / gỡ lỗi trong console.
window.LumiPix = { state: S, get renderer() { return renderer; } };

// ---------------------------------------------------------------- chế độ đơn giản
const NOT_YET = [
  [/(?:^|[^\p{L}])(chữ|chu|text|viết|viet|caption)(?![\p{L}])/u, 'Chèn / xóa chữ trên ảnh: LumiPix <b>chưa làm được</b>.'],
  [/(?:^|[^\p{L}])(thon|gầy|béo|mập|nâng mũi|nang mui|cằm|cao hơn|cao hon|chân dài|chan dai|eo thon|bóp eo|bop eo|nắn|mặt nhỏ|mat nho|mặt v line|v line|vline)(?![\p{L}])/u, 'Chỉnh dáng / khuôn mặt (thon mặt, nâng mũi, kéo chân…): LumiPix <b>chưa làm</b> vì dễ làm méo ảnh. Có thể gõ <i>làm đẹp</i>, <i>mịn da</i>, <i>mắt sáng</i>, <i>son đỏ</i>.'],
  [/(?:^|[^\p{L}])(lật|lat anh|lộn ngược|lon nguoc|đối xứng|soi gương|mirror|flip)(?![\p{L}])/u, 'Lật ảnh (soi gương): LumiPix <b>chưa có</b>. Xoay cho thẳng thì gõ <i>chỉnh thẳng</i>.'],
  [/(?:^|[^\p{L}])(xóa|xoá|xoa|tẩy|tay|thêm người|them nguoi|bỏ người|bo nguoi)(?![\p{L}])/u, 'Xóa vật thể / xóa người: LumiPix <b>chưa làm được</b> (đang có trong kế hoạch). Muốn thay cả nền thì gõ <i>đổi phông</i>, <i>xóa phông</i>, <i>tách người</i> hoặc <i>nền trắng</i>.'],
];
// Phần lệnh cần AI tạo ảnh (vẽ thêm nội dung mới): báo rõ, kể cả khi phần còn lại của câu đã làm được
const GEN_ONLY = /(?:^|[^\p{L}])(mặc(?! ?(?:định|dù|kệ|kê))|mac ao|thay áo|thay ao|thay đồ|thay do|đổi áo|doi ao|đổi đồ|doi do|quần áo|quan ao|trang phục|trang phuc|áo (?:bác sĩ|blouse|dài|vest|cưới|sơ mi)|vest|váy|vay cuoi|đội mũ|doi mu|đeo kính|deo kinh|kiểu tóc|kieu toc|đổi tóc|doi toc|nhuộm tóc|nhuom toc|râu|rau quai non)(?![\p{L}])/u;
const GEN_MSG = 'Thay quần áo / đội mũ / đổi tóc là <b>vẽ thêm nội dung mới</b>, cần AI tạo ảnh. LumiPix hiện chỉ chỉnh và tách ảnh có sẵn, nên <b>chưa làm được</b> phần này.';
const CHAT = {
  thanks: '😊 Ưng rồi thì bấm <b>💾 Lưu ảnh</b> để tải về. Muốn lần sau tự làm y vậy: gõ <i>lưu kiểu</i>.',
  hello: '👋 Chào bạn! Gõ điều bạn muốn, ví dụ: <i>sáng hơn chút</i>, <i>ấm hơn</i>, <i>làm đẹp</i>, <i>xóa phông</i>, <i>tách người</i>, <i>làm hoạt hình</i>.',
  help: 'LumiPix hiểu các câu như: <i>sáng/tối hơn, ấm/mát hơn, màu tươi/dịu, nét hơn, giảm nhiễu, chỉnh thẳng, cắt bố cục</i> · <i>làm đẹp, mịn da, son đỏ, má hồng, trắng răng, bớt quầng thâm</i> · <i>xóa phông, nền trắng, tách người, đổi phông</i> · <i>hoạt hình, truyện tranh, màu nước, phác thảo, đen trắng, vintage</i> · <i>làm icon, hoàn tác, ảnh gốc, lưu ảnh, lưu kiểu …</i>. Gõ nhiều ý một lúc cũng được: <i>sáng hơn, ấm hơn và mịn da</i>.',
};

function initSimple() {
  const advanced = localStorage.getItem('lumipix.mode') === 'advanced';
  setMode(advanced);
  $('btnMode').addEventListener('click', () => setMode(document.body.classList.contains('simple')));
  renderChips(false);
  $('chips').addEventListener('click', (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    if (b.dataset.more) { $('chips').classList.toggle('show-more'); b.textContent = $('chips').classList.contains('show-more') ? 'Bớt ▴' : 'Thêm… ▾'; return; }
    runPrompt(b.dataset.cmd, b.textContent);
  });
  $('simpleLips').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || !S.beauty) return;
    S.history.push(snapshot());
    S.beauty.lipColor = b.dataset.lip;
    if ((S.beauty.lips || 0) < 40) S.beauty.lips = 60;
    syncControls();
    say(`✓ Son ${esc(LIP_COLORS[b.dataset.lip].label.toLowerCase())}.`, 'ok');
  });
  $('askForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = $('askInput').value.trim();
    if (!t) return;
    runPrompt(t);
  });
  $('btnSimpleSave').addEventListener('click', saveImage);
  $('btnSimpleIconPng').addEventListener('click', saveIconPng);
  $('btnSimpleIconZip').addEventListener('click', saveIconZip);
  $('btnSimpleIconClose').addEventListener('click', () => { $('simpleIcon').hidden = true; });
}

function setMode(advanced) {
  document.body.classList.toggle('simple', !advanced);
  localStorage.setItem('lumipix.mode', advanced ? 'advanced' : 'simple');
  $('btnMode').textContent = advanced ? '◂ Đơn giản' : 'Nâng cao ▸';
  if (advanced && S.tab === 'icon') onIconTab();
  if (S.bitmap) requestAnimationFrame(render);
}

// Nút nhanh theo loại ảnh: ảnh có người hiện nút làm đẹp; các nút khác gom vào "Thêm…".
function renderChips(portrait) {
  const kind = portrait ? 'p' : 'g';
  const main = CHIPS.filter((c) => c[2].includes(kind));
  const mainCmd = new Set(main.map((c) => c[1]));
  const seen = new Set();
  const extra = CHIPS.filter((c) => !mainCmd.has(c[1]) && !seen.has(c[1]) && seen.add(c[1]));
  const btn = ([l, cmd], cls) => `<button class="chip${cls}" type="button" data-cmd="${esc(cmd)}"${S.A ? '' : ' disabled'}>${esc(l)}</button>`;
  $('chips').classList.remove('show-more');
  $('chips').innerHTML = main.map((c) => btn(c, '')).join('') + `<button class="chip ghost" type="button" data-more="1"${S.A ? '' : ' disabled'}>Thêm… ▾</button>` + extra.map((c) => btn(c, ' extra')).join('');
}
function renderSimpleLips() {
  const on = !!(S.beauty && S.beauty.lips > 0 && S.A && S.A.faces.length);
  $('simpleLips').hidden = !on;
  if (!on) return;
  $('simpleLips').innerHTML = '<span class="muted small">Màu son:</span>' + Object.entries(LIP_COLORS).map(([k, v]) => `<button type="button" data-lip="${k}" title="${v.label}" class="${S.beauty.lipColor === k ? 'active' : ''}" style="background:${v.css}"></button>`).join('');
}

function simpleReady(memNote) {
  renderChips(!!(S.A && S.A.faces.length));
  renderSimpleLips();
  for (const el of [$('askInput'), $('askBtn'), $('btnSimpleSave'), $('btnSimpleHold'), $('btnStyleSave'), ...document.querySelectorAll('.chip')]) el.disabled = false;
  if (memNote) { say(memNote, 'ok'); return; }
  const n = S.issues.filter((i) => i.enabled).length;
  say(n ? `✓ Đã tự sửa ${n} điểm: ${S.issues.filter((i) => i.enabled).slice(0, 4).map((i) => i.title.toLowerCase()).join(' · ')}${n > 4 ? '…' : ''}.` : '✓ Ảnh đã khá đẹp, không cần sửa nhiều.', 'ok');
}

function say(html, cls = '') { $('said').innerHTML = `<span class="${cls}">${html}</span>`; }

function snapshot() {
  return { en: S.issues.map((i) => i.enabled), strength: S.strength, manual: JSON.parse(JSON.stringify(S.manual)), cartoon: S.cartoon ? JSON.parse(JSON.stringify(S.cartoon)) : null, beauty: S.beauty ? JSON.parse(JSON.stringify(S.beauty)) : null, bg: S.bg ? bgState() : null };
}
function restore(sn) {
  sn.en.forEach((e, i) => { if (S.issues[i]) S.issues[i].enabled = e; });
  S.strength = sn.strength; S.manual = sn.manual; S.cartoon = sn.cartoon; S.beauty = sn.beauty; S.bg = sn.bg ? { ...sn.bg } : null; bgShow();
}
function syncControls() {
  renderSimpleLips();
  $('strength').value = Math.round(S.strength * 100); $('strengthVal').textContent = Math.round(S.strength * 100) + '%';
  renderCartoonTab();
  renderBeautyTab();
  update();
}

async function runPrompt(text, label) {
  if (!S.A) { toast('Mở một ảnh trước đã.'); return; }
  if (await memCommand(text)) { if (!label) $('askInput').value = ''; return; }
  const p = parsePrompt(text);
  const gen = GEN_ONLY.test(text.toLowerCase());
  if (p.unknown) {
    const lo = text.toLowerCase();
    if (gen) { say(GEN_MSG, 'warn'); return; }
    const ny = NOT_YET.find(([re]) => re.test(lo));
    if (ny) { say(ny[1], 'warn'); return; }
    await askAI(text);
    return;
  }
  const chat = p.actions.find((a) => a.type === 'chat');
  if (chat) { say(CHAT[chat.kind], 'ok'); if (!label) $('askInput').value = ''; return; }
  const notes = await applyActions(p.actions);
  say('✓ ' + (p.understood.length ? esc(p.understood.join(' · ')) + (notes.length ? ` <span class="muted">(${esc(notes.join('; '))})</span>` : '') : esc(notes.join('; ') || 'Xong')) + (gen ? '<br><span class="warn">⚠ ' + GEN_MSG + '</span>' : ''), 'ok');
  if (!label) $('askInput').value = '';
}

async function applyActions(actions) {
  const notes = [];
  const before = snapshot();
  let changed = false, doSave = false, doIcon = false, doBg = null, doWho = null;
  for (const a of actions) {
    if (a.type === 'undo') {
      const sn = S.history.pop();
      if (!sn) { notes.push('không còn gì để hoàn tác'); continue; }
      restore(sn); syncControls();
      return notes;
    }
    if (a.type === 'adjust' && PARAMS[a.key]) {
      const d = PARAMS[a.key];
      // đang đen trắng mà xin thêm màu: bỏ đen trắng trước, nếu không ảnh vẫn xám
      if ((a.key === 'vibrance' || a.key === 'saturation') && a.delta > 0 && S.manual.saturation <= -100) { S.manual.saturation = 0; notes.push('đã bỏ đen trắng'); }
      const v = clamp((S.manual[a.key] || 0) + a.delta, d.min, d.max);
      S.manual[a.key] = round(v, a.key === 'exposure' ? 2 : 0); changed = true;
    } else if (a.type === 'set' && PARAMS[a.key]) {
      S.manual[a.key] = a.value; changed = true;
    } else if (a.type === 'strength') {
      S.strength = clamp(round(S.strength + a.delta, 2), 0, 1.5); changed = true;
    } else if (a.type === 'issue') {
      const it = S.issues.find((i) => i.id === a.id);
      if (!it) notes.push(a.id === 'tilt' ? 'ảnh không bị nghiêng' : 'không có gợi ý cắt cho ảnh này');
      else { it.enabled = a.on; changed = true; }
    } else if (a.type === 'auto') {
      S.manual = {}; S.strength = 1; S.cartoon = null; S.beauty = null;
      S.issues.forEach((i, k) => { i.enabled = S.defaultEnabled[k]; });
      changed = true;
    } else if (a.type === 'original') {
      S.manual = {}; S.cartoon = null; S.beauty = null; S.bg = null; bgShow();
      S.issues.forEach((i) => { i.enabled = false; });
      notes.push('gõ "tự động" để sửa lại'); changed = true;
    } else if (a.type === 'cartoon') {
      S.cartoon = a.style === 'none' ? null : autoCartoon(S.A, a.style); changed = true;
      if (S.cartoon && S.cartoon.mode !== 'sketch' && S.manual.saturation <= -100) { S.manual.saturation = 0; notes.push('đã bỏ đen trắng để có màu'); }
    } else if (a.type === 'beautyPreset') {
      if (a.preset === 'off') S.beauty = null;
      else {
        const nb = { ...autoBeauty(S.A, a.preset), lipColor: (S.beauty && S.beauty.lipColor) || 'natural', sel: (S.beauty && S.beauty.sel) || beautySel(), preset: a.preset };
        // giữ những mục bạn đã chỉnh mạnh hơn (VD đã tô son rồi mới bấm Làm đẹp)
        if (S.beauty) for (const k of Object.keys(BEAUTY_ZERO)) nb[k] = Math.max(nb[k] || 0, S.beauty[k] || 0);
        S.beauty = nb;
      }
      if (a.preset !== 'off' && !S.A.faces.length) notes.push(window.claude ? 'bản trên claude.ai chưa có model khuôn mặt: chỉ làm mịn & sáng da theo màu da' : 'không thấy khuôn mặt: chỉ làm mịn & sáng da theo màu da');
      changed = true;
    } else if (a.type === 'smooth') {
      // "làm mịn": ảnh có người → mịn da; không có → giảm nhiễu
      if (S.A.faces.length && a.delta > 0) {
        if (!S.beauty) S.beauty = { ...BEAUTY_ZERO, lipColor: 'natural', sel: beautySel() };
        const cur = S.beauty.skin || 0;
        S.beauty.skin = clamp(cur < 35 ? 60 : cur + 15, 0, 100);
        notes.push('mịn da');
      } else if (S.A.faces.length) { if (S.beauty) S.beauty.skin = Math.max(0, (S.beauty.skin || 0) - 20); }
      else S.manual.denoise = clamp((S.manual.denoise || 0) + a.delta, PARAMS.denoise.min, PARAMS.denoise.max);
      changed = true;
    } else if (a.type === 'beauty') {
      if (!S.beauty) S.beauty = { ...BEAUTY_ZERO, lipColor: 'natural', sel: beautySel() };
      if (a.color) S.beauty.lipColor = a.color;
      // "tô son" không nói màu: dùng son hồng (son "tự nhiên" gần như không thấy)
      if (a.key === 'lips' && a.delta > 0 && !a.color && (!S.beauty.lipColor || S.beauty.lipColor === 'natural')) S.beauty.lipColor = 'rose';
      const cur = S.beauty[a.key] || 0;
      // lần đầu bật một mục: vào thẳng mức nhìn thấy rõ; lần sau mới cộng thêm
      if (a.key === 'lips' && a.color && a.delta > 0 && cur >= 50) S.beauty.lips = cur;
      else if (a.delta > 0 && cur < 35) S.beauty[a.key] = clamp(Math.round(Math.max(a.delta * 1.6, 40)), 0, 100);
      else S.beauty[a.key] = clamp(Math.round(cur + a.delta), 0, 100);
      if (BEAUTY_PARAMS[a.key].lm && !S.A.faces.length) notes.push('cần nhận diện khuôn mặt cho mục này');
      changed = true;
    } else if (a.type === 'who') {
      doWho = a;
    } else if (a.type === 'bg') {
      if (a.mode === 'off') { S.bgWantImage = false; S.bg = null; bgShow(); changed = true; }
      else if (a.mode === 'image') { if (S.bg && S.bg.img) doBg = a; else { bgAskImage(false); notes.push('bấm nút 📁 Chọn ảnh nền rồi chọn một ảnh phong cảnh'); } }
      else { doBg = a; }
    } else if (a.type === 'icon') doIcon = true;
    else if (a.type === 'save') doSave = true;
  }
  if (changed) {
    S.history.push(before);
    if (S.history.length > 40) S.history.shift();
    syncControls();
  }
  if (doWho) {
    busy(true, 'Đang tìm người trong ảnh…');
    let P = null;
    try { P = await getPeople(true); } finally { busy(false); }
    if (!P) notes.push('không tìm thấy người nào trong ảnh');
    else {
      const n = P.people.length, cur = (S.bg && S.bg.who) || [];
      let pick;
      if (doWho.who === 'all') pick = null;
      else if (doWho.who === 'left') pick = [0];
      else if (doWho.who === 'right') pick = [n - 1];
      else if (doWho.who === 'middle') pick = [P.people.reduce((bi, p, i) => (Math.abs(p.x - 0.5) < Math.abs(P.people[bi].x - 0.5) ? i : bi), 0)];
      else pick = [Math.min(n, doWho.who) - 1];
      if (typeof doWho.who === 'number' && doWho.who > n) notes.push(`ảnh chỉ có ${n} người`);
      if (n === 1 && doWho.who !== 'all') notes.push('chỉ thấy 1 người trong ảnh');
      if (pick && doWho.add && cur.length) pick = [...new Set([...cur, ...pick])].sort();
      if (pick && pick.length === n) pick = null;
      if (n > 1) notes.push(pick ? 'lấy ' + pick.map((i) => peopleName(i, n)).join(' + ') : `lấy cả ${n} người`);
      const mode = doBg ? doBg.mode : S.bg ? S.bg.mode : 'cut';
      const extra = doBg && doBg.color ? { color: doBg.color } : {};
      S.history.push(before);
      if (!S.bg) S.bg = { mode, blur: 55, color: BG_COLORS[0], img: null, scale: null, x: 0.5, y: null, match: 60 };
      S.bg.who = pick; S.bg.scale = null; S.bg.y = null;
      await setBg(mode === 'image' && !S.bg.img ? 'cut' : mode, extra);
      doBg = null;
    }
  }
  if (doBg) { S.history.push(before); await setBg(doBg.mode, doBg.color ? { color: doBg.color } : {}); }
  if (doIcon) await simpleIcon();
  if (doSave) await saveImage();
  return notes;
}

async function simpleIcon() {
  $('simpleIcon').hidden = false;
  if (!S.icon.mask) { S.icon.points = autoIconPoints(); await iconSegment(); }
  else { S.icon.art = null; iconCompose(); }
  drawSimpleIcon();
}
function drawSimpleIcon() {
  if (!S.icon.canvas) return;
  const c = $('simpleIconCanvas').getContext('2d');
  c.clearRect(0, 0, 320, 320); c.drawImage(S.icon.canvas, 0, 0, 320, 320);
}

async function askAI(text) {
  const smp = await samplePromise;
  const key = AI.getKey();
  if (!smp && !key) {
    say(`Chưa hiểu “${esc(text)}”. Thử các câu như: <i>sáng hơn chút, ấm hơn, bớt rực, làm đẹp, mịn da, nét hơn, xóa phông, tách người, làm hoạt hình, hoàn tác</i> (gõ <i>hướng dẫn</i> để xem hết). ` +
      'Muốn Claude hiểu cả câu khó: Nâng cao → AI &amp; Chi phí → nhập khóa API.', 'warn');
    return;
  }
  say('Đang nhờ Claude hiểu câu này…', 'muted');
  $('askBtn').disabled = true;
  try {
    const p = S.recipe.params;
    const context = {
      loai_anh: (S.A.sceneType || []).map((x) => x.label), so_khuon_mat: S.A.faces.length,
      dang_hoat_hinh: S.cartoon ? S.cartoon.style : 'none',
      chinh_hien_tai: Object.fromEntries(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, round(v, 2)])),
    };
    const r = smp
      ? await AI.interpretViaSample({ sample: smp, text, context })
      : await AI.interpretPrompt({ apiKey: key, model: AI.loadSettings().model, effort: 'low', text, context });
    logAI(r.usage, 'hieu_cau_lenh');
    const res = r.result || {};
    const actions = AI.aiResultToActions(res);
    if (!res.hieu_duoc || !actions.length) { say('Claude: ' + esc(res.tra_loi || 'Không làm được yêu cầu này.'), 'warn'); return; }
    const notes = await applyActions(actions);
    say('✓ Claude: ' + esc(res.tra_loi || 'đã chỉnh.') + (notes.length ? ` <span class="muted">(${esc(notes.join('; '))})</span>` : ''), 'ok');
    $('askInput').value = '';
  } catch (e) {
    console.error(e);
    say('Lỗi khi nhờ Claude: ' + esc(e.message), 'warn');
  } finally { $('askBtn').disabled = false; }
}

// ---------------------------------------------------------------- tab Chân dung (làm đẹp)
function beautySel() { return (S.A ? S.A.faces : []).map(() => true); }

// Thông số làm đẹp cho công thức + đảm bảo mặt nạ đã nạp vào bộ dựng.
function beautyFor() {
  const B = S.beauty;
  if (!B || !S.A || !Object.keys(BEAUTY_ZERO).some((k) => B[k] > 0)) return null;
  const faces = S.A.faces || [];
  const sel = faces.map((f, i) => B.sel[i] !== false);
  const want = faces.length ? 'lm:' + sel.map((x) => (x ? 1 : 0)).join('') : 'nolm';
  if (!S._bm || (S._bm.key !== want && !S._bm.key.startsWith(want + ':'))) S._bm = buildBeautyMasks(faces, sel, renderer.W, renderer.H);
  renderer.setBeautyMasks(S._bm);
  const out = { maskKey: S._bm.key, faces: sel, lipColor: B.lipColor };
  for (const k of Object.keys(BEAUTY_ZERO)) out[k] = B[k] || 0;
  const lc = LIP_COLORS[B.lipColor];
  if (lc && lc.lab) out.lipLab = lc.lab;
  return out;
}

function initBeauty() {
  $('beautySliders').innerHTML = Object.entries(BEAUTY_PARAMS).map(([k, d]) => `
    <div class="slider" data-bk="${k}">
      <div class="row"><b>${d.label}</b><span id="bv-${k}">0</span></div>
      <input type="range" data-k="${k}" min="0" max="100" step="1" value="0">
      ${d.hint ? `<div class="auto">${d.hint}</div>` : ''}
    </div>`).join('');
  $('beautySliders').addEventListener('input', (e) => {
    const k = e.target.dataset.k; if (!k || !S.A) return;
    if (!S.beauty) S.beauty = { ...BEAUTY_ZERO, lipColor: 'natural', sel: beautySel() };
    S.beauty[k] = +e.target.value; S.beauty._edited = true;
    $('bv-' + k).textContent = e.target.value;
    markPreset(); update();
  });
  $('beautyPresets').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || !S.A) return;
    const p = b.dataset.preset;
    S.beauty = p === 'off' ? null : { ...autoBeauty(S.A, p), lipColor: (S.beauty && S.beauty.lipColor) || 'natural', sel: (S.beauty && S.beauty.sel) || beautySel() };
    if (S.beauty) { S.beauty.preset = p; S.beauty._edited = false; }
    renderBeautyTab(); update();
  });
  $('lipColors').innerHTML = Object.entries(LIP_COLORS).map(([k, v]) => `<button type="button" data-lip="${k}" title="${v.label}" style="background:${v.css}"></button>`).join('');
  $('lipColors').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || !S.A) return;
    if (!S.beauty) S.beauty = { ...BEAUTY_ZERO, lipColor: 'natural', sel: beautySel() };
    S.beauty.lipColor = b.dataset.lip;
    if (!S.beauty.lips) S.beauty.lips = 45;
    renderBeautyTab(); update();
  });
  $('beautyFaces').addEventListener('click', (e) => {
    const b = e.target.closest('.face-chip'); if (!b || !S.A) return;
    if (!S.beauty) S.beauty = { ...autoBeauty(S.A, 'natural'), lipColor: 'natural', sel: beautySel() };
    const i = +b.dataset.i;
    S.beauty.sel[i] = S.beauty.sel[i] === false;
    if (!S.beauty.sel.some((x) => x !== false)) { S.beauty.sel[i] = true; toast('Cần chọn ít nhất một người.'); }
    renderBeautyTab(); update();
  });
}
function markPreset() {
  document.querySelectorAll('#beautyPresets button').forEach((b) => b.classList.toggle('active', !!S.beauty && S.beauty.preset === b.dataset.preset && !S.beauty._edited));
}

function renderBeautyTab() {
  if (!S.A) { $('beautyEmpty').hidden = false; $('beautyBody').hidden = true; return; }
  $('beautyEmpty').hidden = true; $('beautyBody').hidden = false;
  const faces = S.A.faces || [];
  const B = S.beauty;
  const hasLm = faces.some((f) => f.landmarks && f.landmarks.length >= 468);
  $('beautyNote').textContent = faces.length
    ? `Thấy ${faces.length} khuôn mặt.${faces.length > 1 ? ' Bấm vào từng người để chọn ai được làm đẹp.' : ''} Mỗi mục chỉ tác động đúng vùng của nó (da, mắt, môi, răng…).`
    : (window.claude ? 'Bản trên claude.ai chưa có model khuôn mặt nên chỉ làm mịn & sáng da theo màu da. Bản đầy đủ (GitHub) có đủ mắt, môi, răng, má.' : 'Không thấy khuôn mặt nào: chỉ làm mịn & sáng da theo màu da.');
  // ảnh nhỏ từng khuôn mặt
  const box = $('beautyFaces');
  if (box.dataset.key !== S.name + faces.length) {
    box.dataset.key = S.name + faces.length;
    box.innerHTML = '';
    faces.slice(0, 8).forEach((f, i) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'face-chip'; b.dataset.i = i;
      const c = document.createElement('canvas'); c.width = c.height = 112;
      const big = S.big, side = Math.max(f.box.w * big.width, f.box.h * big.height) * 1.3;
      const cx = (f.box.x + f.box.w / 2) * big.width, cy = (f.box.y + f.box.h / 2) * big.height;
      const tmp = new OffscreenCanvasOr(big.width, big.height); tmp.getContext('2d').putImageData(big, 0, 0);
      c.getContext('2d').drawImage(tmp, cx - side / 2, cy - side / 2, side, side, 0, 0, 112, 112);
      b.append(c, document.createTextNode('Người ' + (i + 1)));
      box.appendChild(b);
    });
  }
  box.querySelectorAll('.face-chip').forEach((b) => b.classList.toggle('on', !B || B.sel[+b.dataset.i] !== false));
  box.hidden = faces.length < 2;
  for (const [k, d] of Object.entries(BEAUTY_PARAMS)) {
    const el = document.querySelector(`#beautySliders [data-bk="${k}"]`);
    el.hidden = d.lm && !hasLm;
    const v = B ? B[k] || 0 : 0;
    el.querySelector('input').value = v; $('bv-' + k).textContent = v;
  }
  $('lipBox').hidden = !hasLm;
  document.querySelectorAll('#lipColors button').forEach((b) => b.classList.toggle('active', (B ? B.lipColor : 'natural') === b.dataset.lip));
  markPreset();
}

// ---------------------------------------------------------------- đổi phông
const BG_FIELDS = ['mode', 'blur', 'color', 'img', 'imgName', 'scale', 'x', 'y', 'match', 'who'];
function bgState() { return Object.fromEntries(BG_FIELDS.map((k) => [k, S.bg[k]])); }
function bgDraggable() { return !!(S.bg && S.bg.mode === 'image' && S.bg.canvas && !S.showOriginal); }

function initBg() {
  S.bgCache = {};
  $('bgColors').innerHTML = BG_COLORS.map((c) => `<button type="button" data-c="${c}" style="background:${c}" title="${c}"></button>`).join('');
  $('bgColors').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setBg('color', { color: b.dataset.c }); });
  $('bgModes').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.mode === 'image') { if (S.bg && S.bg.img) setBg('image'); else bgAskImage(true); return; }
    setBg(b.dataset.mode);
  });
  $('bgFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f || !S.A) return;
    try {
      const img = await createImageBitmap(f, { imageOrientation: 'from-image' });
      if (S.history) S.history.push(snapshot());
      S.bgWantImage = false;
      await setBg('image', { img, imgName: f.name + ':' + f.size, scale: null, x: 0.5, y: null, blur: 0 });
      say('✓ Đã ghép vào ảnh nền mới. Kéo người trên ảnh để đổi chỗ, chỉnh "Cỡ người" cho vừa.', 'ok');
    } catch (err) { toast('Không mở được ảnh nền: ' + err.message); }
  });
  $('btnBgAdd').addEventListener('click', () => {
    S.bgPick = !S.bgPick;
    document.body.classList.toggle('pick-mode', S.bgPick);
    $('btnBgAdd').classList.toggle('active', S.bgPick);
    if (S.bgPick) say('Chạm vào phần người/vật bị thiếu trên ảnh.', 'muted');
  });
  $('btnBgOff').addEventListener('click', () => { if (S.history) S.history.push(snapshot()); S.bgWantImage = false; S.bg = null; bgShow(); render(); memSaveSoon(); });
  for (const [id, k] of [['bgScale', 'scale'], ['bgBlur', 'blur'], ['bgMatch', 'match']]) {
    $(id).addEventListener('input', () => { if (!S.bg) return; S.bg[k] = k === 'scale' ? +$(id).value / 100 : +$(id).value; bgShow(); bgSoon(); });
  }
}

function bgShow() {
  const B = S.bg;
  $('bgCard').hidden = !B && !S.bgWantImage;
  $('bgPickBtn').hidden = !S.bgWantImage;
  document.body.classList.toggle('cut-mode', !!(B && B.mode === 'cut'));
  document.body.classList.toggle('bg-drag', !!(B && B.mode === 'image'));
  if (!B) { $('btnSimpleSave').textContent = '💾 Lưu ảnh'; document.body.classList.remove('bg-mode'); $('comp').hidden = true; return; }
  document.querySelectorAll('#bgModes button').forEach((b) => b.classList.toggle('active', b.dataset.mode === B.mode));
  bgWhoShow();
  $('bgColors').hidden = B.mode !== 'color';
  $('bgBlurRow').hidden = B.mode === 'cut' || B.mode === 'color';
  document.querySelectorAll('#bgColors button').forEach((b) => b.classList.toggle('active', b.dataset.c === B.color));
  $('bgScaleRow').hidden = B.mode !== 'image';
  $('bgMatchRow').hidden = B.mode !== 'image';
  $('btnBgAdd').hidden = B.mode === 'image';
  $('btnSimpleSave').textContent = B.mode === 'cut' ? '💾 Lưu PNG' : '💾 Lưu ảnh';
  if (B.scale != null) { $('bgScale').value = Math.round(B.scale * 100); $('bgScaleV').textContent = Math.round(B.scale * 100) + '%'; }
  $('bgBlur').value = B.blur; $('bgBlurV').textContent = B.blur;
  $('bgMatch').value = B.match; $('bgMatchV').textContent = B.match;
  $('bgNote').textContent = B.mode === 'image' ? 'Kéo người trên ảnh để đổi vị trí. Giữ nút "Giữ xem gốc" để so với ảnh gốc.'
    : B.mode === 'cut' ? 'Người đã được tách khỏi nền (ô caro = trong suốt). Lưu ra PNG để dán vào chỗ khác, hoặc bấm "Ảnh nền…" để ghép vào cảnh khác.'
    : B.mode === 'blur' ? 'Phông phía sau được làm mờ như chụp bằng máy ảnh ống kính lớn.' : 'Nền màu kiểu phòng chụp, sáng nhẹ ở giữa.';
}

async function setBg(mode, extra = {}) {
  if (!S.A) return;
  if (!S.bg) S.bg = { mode, blur: 55, color: BG_COLORS[0], img: null, scale: null, x: 0.5, y: null, match: 60 };
  S.bg.mode = mode;
  if (mode === 'blur' && !('blur' in extra) && S.bg.blur < 25) S.bg.blur = 55;
  Object.assign(S.bg, extra);
  if (mode === 'image' && !S.bg.img) { bgAskImage(true); return; }
  if (!(await ensurePersonMask())) { S.bg = null; bgShow(); return; }
  bgShow();
  memSaveSoon();
  await bgCompose();
}

const whoKey = () => JSON.stringify(S.bg && S.bg.who ? S.bg.who : null);

// Danh sách người trong ảnh (trái → phải). Chỉ tin khi ảnh có khuôn mặt, hoặc người dùng chỉ rõ người cần lấy.
async function getPeople(force) {
  if (!S.people) {
    try { S.people = await findPeople(S.big, S.A.faces, (t) => busy(true, t)); }
    catch (e) { console.warn('People', e); S.people = { people: [], failed: true }; }
  }
  return S.people.people.length && (force || S.A.faces.length) ? S.people : null;
}

async function ensurePersonMask() {
  if (S.bgMask && S.bgMaskWho === whoKey()) return true;
  busy(true, 'Đang tách người khỏi nền…');
  try {
    await nextFrame();
    const who = S.bg && S.bg.who;
    const P = await getPeople(!!who);
    if (P) {
      const which = who ? who.filter((i) => i < P.people.length) : P.people.map((_, i) => i);
      const m = await peopleMask(S.big, P, which.length ? which : [0], (t) => busy(true, t));
      const b = m && maskBox(m);
      if (b) {
        S.bgMask = m; S.bgBox = b; S.bgMaskGeo = null; S.bgCache.pKey = null; S.bgMaskWho = whoKey();
        bgWhoShow();
        return true;
      }
    }
    let pts = personPoints(S.A);
    if (!pts.length) pts = autoIconPoints();
    const m = await segmentSubject(S.big, pts, (t) => busy(true, t));
    const b = maskBox(m);
    if (!b) { toast('Không tách được người/chủ thể trong ảnh này.'); return false; }
    S.bgMask = m; S.bgBox = b; S.bgMaskGeo = null; S.bgCache.pKey = null; S.bgMaskWho = whoKey();
    bgWhoShow();
    if (!S.A.faces.length) toast('Không thấy người: đã tách vật chính giữa ảnh. Nếu thiếu phần nào, bấm "Thiếu một phần?" rồi chạm vào chỗ đó.', 7000);
    if (m.note) toast(m.note, 6000);
    return true;
  } catch (e) { console.error(e); toast('Lỗi tách nền: ' + e.message, 6000); return false; }
  finally { busy(false); }
}

// Mặt nạ người chuyển sang khung ảnh xuất (theo xoay/cắt hiện tại).
function bgMaskFor(geo) {
  const m = S.bgMask;
  if (S.bgMaskGeo && S.bgMaskGeo.key === geo.key) return S.bgMaskGeo;
  const k = m.w / renderer.W;
  const ow = Math.max(8, Math.round(geo.outW * k)), oh = Math.max(8, Math.round(geo.outH * k));
  const c = makeCanvas(ow, oh), x = c.getContext('2d', { willReadFrequently: true });
  const [m00, m01, t0] = geo.m0, [m10, m11, t1] = geo.m1;
  // điểm mặt nạ nguồn u → điểm mặt nạ xuất q = Mᵀ(u − k·t)
  x.setTransform(m00, m01, m10, m11, -(m00 * k * t0 + m10 * k * t1), -(m01 * k * t0 + m11 * k * t1));
  x.imageSmoothingEnabled = true;
  x.drawImage(maskToCanvas(m), 0, 0);
  const d = x.getImageData(0, 0, ow, oh).data, alpha = new Float32Array(ow * oh);
  for (let i = 0; i < alpha.length; i++) alpha[i] = d[i * 4 + 3] / 255;
  const out = { w: ow, h: oh, alpha, key: geo.key };
  out.box = maskBox(out) || { x: 0, y: 0, w: 1, h: 1 };
  S.bgMaskGeo = out;
  return out;
}

let bgTimer = 0;
function bgSoon(ms = 120) { memSaveSoon(); clearTimeout(bgTimer); bgTimer = setTimeout(() => bgCompose().catch((e) => console.error(e)), ms); }

// Dựng ảnh ghép. maxSide: cạnh dài ảnh kết quả. Trả về canvas.
async function bgBuild(maxSide, fast = false) {
  const B = S.bg, C = S.bgCache;
  const pr = currentRecipe();
  const geo = renderer.geometry(pr);
  const W0 = geo.outW, H0 = geo.outH;
  const pmask = bgMaskFor(geo), box = pmask.box;
  let FW, FH;
  if (B.mode === 'image') { const k = Math.min(1, maxSide / Math.max(B.img.width, B.img.height)); FW = Math.round(B.img.width * k); FH = Math.round(B.img.height * k); }
  else { const k = Math.min(1, maxSide / Math.max(W0, H0)); FW = Math.round(W0 * k); FH = Math.round(H0 * k); }
  // vị trí & cỡ người mặc định
  const touchesBottom = box.y + box.h > 0.97;
  if (B.mode === 'image') {
    if (B.scale == null) B.scale = clamp(touchesBottom ? Math.max(box.h, 0.7) : box.h * 0.9, 0.35, 0.95);
    if (B.y == null) B.y = touchesBottom ? 1 : 0.94;
    bgShow();
  }
  // độ phân giải cần cho lớp người
  let PL;
  if (B.mode === 'image') {
    const needH = (B.scale * FH) / box.h;
    PL = Math.ceil((needH * Math.max(W0, H0)) / H0);
  } else PL = Math.max(FW, FH);
  PL = Math.max(64, Math.min(PL, maxSide * 2, Math.max(W0, H0), renderer.maxTex));
  // bậc thang kích thước để kéo/thu phóng không phải dựng lại liên tục
  PL = Math.min(Math.max(W0, H0), renderer.maxTex, Math.ceil(PL / 256) * 256);
  const pKey = JSON.stringify(pr) + '|' + PL;
  if (C.pKey !== pKey) {
    const img = renderer.renderToImageData(pr, PL, S.A.noise.sigmaNative / 255);
    const small = shrinkImageData(img, 1280);
    const aSmall = refineMask(pmask, small);
    C.person = img; C.alpha = upsampleAlpha(aSmall, small.width, small.height, img.width, img.height);
    C.pKey = pKey; C.layerKey = null; C.bKey = null;
    C.pMean = meanLinear(img, C.alpha);
  }
  // nền
  const bKey = [B.mode, B.blur, B.color, B.imgName, FW, FH].join('|');
  if (C.bKey !== bKey) {
    let bg;
    const rad = (B.blur / 100) * 0.03 * Math.max(FW, FH);
    if (B.mode === 'blur') {
      const filled = fillBehind(C.person, C.alpha, rad * (C.person.width / FW));
      bg = blurCanvas(filled, rad * (C.person.width / FW));
    } else if (B.mode === 'color') bg = colorBackdrop(FW, FH, B.color);
    else if (B.mode === 'cut') bg = makeCanvas(FW, FH);
    else {
      bg = makeCanvas(FW, FH);
      const bx = bg.getContext('2d'); bx.imageSmoothingQuality = 'high';
      bx.drawImage(B.img, 0, 0, FW, FH);
      if (rad >= 1) bg = blurCanvas(bg, rad);
    }
    C.bg = bg; C.bKey = bKey; C.layerKey = null;
    C.sMean = meanLinear(bg.getContext('2d').getImageData(0, 0, bg.width, bg.height), null);
  }
  const lKey = C.pKey + '|' + C.bKey + '|' + B.match;
  if (C.layerKey !== lKey) {
    const k = B.mode === 'image' ? B.match / 100 : B.mode === 'color' ? (0.15 * B.match) / 100 : 0;
    C.layer = personLayer(C.person, C.alpha, k > 0 ? matchGains(C.pMean, C.sMean, k) : null);
    C.layerKey = lKey;
  }
  const PW = C.person.width, PH = C.person.height;
  let dest;
  if (B.mode === 'image') {
    const sx = box.x * PW, sy = box.y * PH, sw = box.w * PW, sh = box.h * PH;
    const dh = B.scale * FH, dw = (sw / sh) * dh;
    dest = { sx, sy, sw, sh, w: dw, h: dh, x: B.x * FW - dw / 2, y: B.y * FH - dh };
  } else dest = { sx: 0, sy: 0, sw: PW, sh: PH, x: 0, y: 0, w: FW, h: FH };
  const shadow = B.mode === 'image' && dest.y + dest.h < FH - 2 ? 0.8 : 0;
  const wrap = fast || B.mode === 'cut' ? 0 : B.mode === 'image' ? 0.45 : B.mode === 'color' ? 0.15 : 0.25;
  return composite({ bg: C.bg, person: C.layer, dest, wrap, shadow, W: FW, H: FH });
}

async function bgCompose() {
  if (!S.bg) return;
  if (!S.bgMask || S.bgMaskWho !== whoKey()) { if (!(await ensurePersonMask())) return; }
  if (S.bg.mode === 'image' && !S.bg.img) return;
  const v = $('viewer'), dpr = Math.min(window.devicePixelRatio || 1, 2);
  const side = Math.min(1600, Math.round(Math.max(v.clientWidth, v.clientHeight) * dpr));
  S.bg.canvas = await bgBuild(side, !!drag);
  render();
}

let drag = null;
function bgDragStart(e) {
  const r = $('comp').getBoundingClientRect();
  drag = { x0: e.clientX, y0: e.clientY, bx: S.bg.x, by: S.bg.y, w: r.width, h: r.height };
  const move = (ev) => {
    if (!drag) return;
    S.bg.x = clamp(drag.bx + (ev.clientX - drag.x0) / drag.w, 0, 1);
    S.bg.y = clamp(drag.by + (ev.clientY - drag.y0) / drag.h, 0.1, 1.6);
    bgSoon(16);
  };
  const up = () => { drag = null; window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); bgSoon(0); };
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
}

async function saveBgImage() {
  busy(true, 'Đang ghép ảnh độ phân giải cao…');
  try {
    await nextFrame();
    let c = await bgBuild(4096);
    const cut = S.bg.mode === 'cut';
    if (cut) c = cropToAlpha(c);
    const blob = await new Promise((res) => c.toBlob(res, cut ? 'image/png' : 'image/jpeg', 0.94));
    memRecordHabit();
    download(blob, cut ? `${S.name}_tachnguoi.png` : `${S.name}_doiphong.jpg`);
    toast(`Đã lưu ${c.width}×${c.height} px.`);
    S.bgCache.pKey = null; S.bgCache.bKey = null; // trả bộ nhớ đệm về cỡ xem trước
    bgSoon(50);
  } catch (e) { console.error(e); toast('Lỗi khi lưu: ' + e.message, 6000); }
  finally { busy(false); }
}

// Chạm thêm vùng bị thiếu (chế độ làm mờ / nền màu: ảnh ghép trùng khung ảnh đã sửa).
async function bgAddPoint(e) {
  S.bgPick = false; document.body.classList.remove('pick-mode'); $('btnBgAdd').classList.remove('active');
  const r = $('comp').getBoundingClientRect();
  const u = (e.clientX - r.left) / r.width, v = (e.clientY - r.top) / r.height;
  if (u < 0 || u > 1 || v < 0 || v > 1) return;
  const geo = renderer.geometry(currentRecipe());
  const px = u * geo.outW, py = v * geo.outH;
  const sx = geo.m0[0] * px + geo.m0[1] * py + geo.m0[2], sy = geo.m1[0] * px + geo.m1[1] * py + geo.m1[2];
  const pt = { x: clamp(sx / renderer.W, 0, 1), y: clamp(sy / renderer.H, 0, 1) };
  busy(true, 'Đang thêm vùng…');
  try {
    await nextFrame();
    const m = await segmentSubject(S.big, [pt], (t) => busy(true, t));
    S.bgMask = unionMask(S.bgMask, m); S.bgBox = maskBox(S.bgMask); S.bgMaskGeo = null; S.bgCache.pKey = null;
    say('✓ Đã thêm vùng.', 'ok');
    await bgCompose();
  } catch (err) { console.error(err); toast('Lỗi tách nền: ' + err.message); }
  finally { busy(false); }
}

// ---------------------------------------------------------------- bộ nhớ: nhớ từng ảnh, kiểu của tôi, thói quen
const GEO_ISSUES = new Set(['tilt', 'composition']);
function memGroup() { return S.A && S.A.faces && S.A.faces.length ? 'chan_dung' : 'khac'; }
const plainBeauty = (B) => B ? Object.fromEntries(Object.entries(B).filter(([k, v]) => k !== 'sel' && !k.startsWith('_') && (typeof v === 'number' || k === 'lipColor' || k === 'preset'))) : null;
const plainCartoon = (C) => C ? Object.fromEntries(Object.entries(C).filter(([k]) => k !== 'palette' && k !== 'autoNotes')) : null;

// Trạng thái chỉnh của ảnh hiện tại (đủ để dựng lại khi mở lại đúng ảnh này).
function memState() {
  return {
    en: Object.fromEntries(S.issues.map((i) => [i.id, i.enabled])),
    strength: S.strength,
    manual: JSON.parse(JSON.stringify(S.manual)),
    cartoon: plainCartoon(S.cartoon),
    beauty: plainBeauty(S.beauty), sel: S.beauty ? S.beauty.sel : null,
    bg: S.bg && S.bg.mode !== 'image' ? { mode: S.bg.mode, blur: S.bg.blur, color: S.bg.color, who: S.bg.who || null } : null,
  };
}
// Áp một trạng thái (đã lưu của ảnh này, hoặc một "kiểu"). Kiểu: không đụng xoay/cắt và cân bằng trắng riêng của ảnh.
function memApply(st, asStyle) {
  for (const it of S.issues) if (st.en && it.id in st.en && !(asStyle && GEO_ISSUES.has(it.id))) it.enabled = st.en[it.id];
  if (st.strength != null) S.strength = st.strength;
  const man = { ...(st.manual || {}) };
  if (asStyle) { delete man.wbGains; if (S.manual.wbGains) man.wbGains = S.manual.wbGains; }
  S.manual = man;
  S.cartoon = st.cartoon && st.cartoon.style ? { ...autoCartoon(S.A, st.cartoon.style), ...st.cartoon } : null;
  if (st.beauty) {
    const sel = !asStyle && st.sel && st.sel.length === S.A.faces.length ? st.sel : beautySel();
    S.beauty = { ...BEAUTY_ZERO, lipColor: 'natural', ...st.beauty, sel, _edited: true };
  } else S.beauty = null;
}

function memOnOpen(bmp) {
  S.fp = null; S._memKey = null;
  try { S.fp = Mem.fingerprint(S.big, bmp.width, bmp.height); } catch (e) { console.warn(e); return ''; }
  let note = '';
  const saved = Mem.loadEdit(S.fp);
  if (saved) {
    memApply(saved, false);
    if (saved.bg) setTimeout(() => setBg(saved.bg.mode, { blur: saved.bg.blur, color: saved.bg.color, who: saved.bg.who || null }), 0);
    note = '✓ Đã mở lại chỉnh sửa lần trước của ảnh này. <span class="muted">Gõ <i>tự động</i> để làm lại từ đầu.</span>';
  } else if (Mem.learnEnabled()) {
    const h = Mem.habitsFor(memGroup());
    if (h.labels.length) {
      S.manual = { ...h.manual };
      if (h.beauty && S.A.faces.length) S.beauty = { ...BEAUTY_ZERO, lipColor: 'natural', ...h.beauty, sel: beautySel(), _edited: true };
      const n = S.issues.filter((i) => i.enabled).length;
      note = `✓ Đã tự sửa ${n} điểm, <b>+ theo thói quen của bạn</b>: ${esc(h.labels.join(' · '))} <span class="muted">(học từ ${h.n} ảnh đã lưu; gõ <i>tự động</i> để bỏ)</span>.`;
    }
  }
  S._memKey = JSON.stringify(memState());
  renderMemory();
  return note;
}

let memTimer = 0;
function memSaveSoon() {
  if (!S.fp || !S.issues) return;
  clearTimeout(memTimer);
  memTimer = setTimeout(() => {
    const st = memState(), key = JSON.stringify(st);
    if (key === S._memKey && !Mem.loadEdit(S.fp)) return; // chưa đổi gì so với lúc mở
    Mem.saveEdit(S.fp, st);
  }, 700);
}

function memRecordHabit() {
  if (!S.A || !Mem.learnEnabled()) return;
  const m = { ...S.manual }; delete m.wbGains;
  const b = S.beauty && Object.keys(BEAUTY_ZERO).some((k) => S.beauty[k] > 0) ? plainBeauty(S.beauty) : null;
  Mem.recordHabit(memGroup(), m, b);
  renderMemory();
}

// Lệnh gõ liên quan bộ nhớ. Trả về true nếu đã xử lý.
async function memCommand(text) {
  const t = stripVN(text.toLowerCase()).replace(/\s+/g, ' ').trim();
  let m;
  if ((m = t.match(/^(?:luu|ghi nho|nho) (?:kieu|phong cach|style)(?: (?:nay|nay lai))?(?: (?:la|ten la|ten|thanh))? ?(.*)$/))) {
    const raw = text.trim().split(/\s+/).slice(t.split(' ').length - (m[1] ? m[1].split(' ').length : 0)).join(' ');
    memSaveStyle(m[1] ? raw : '');
    return true;
  }
  const presets = Mem.loadPresets();
  const byName = (n) => presets.find((p) => stripVN(p.name.toLowerCase()) === n.trim());
  m = t.match(/^(?:dung|ap|ap dung|chon) (?:kieu|phong cach|style) (.+)$/);
  const want = m ? m[1].replace(/^⭐\s*/, '') : byName(t.replace(/^⭐\s*/, '')) ? t.replace(/^⭐\s*/, '') : null;
  if (want != null) {
    const p = byName(want);
    m = [0, want];
    if (!p) { say(`Chưa có kiểu "${esc(m[1])}". Các kiểu đã lưu: ${presets.length ? esc(presets.map((x) => x.name).join(', ')) : 'chưa có'}.`, 'warn'); return true; }
    memUseStyle(p);
    return true;
  }
  if (/^(?:quen|xoa|bo) (?:het )?thoi quen/.test(t)) { Mem.forgetHabits(); renderMemory(); say('✓ Đã quên hết thói quen đã học.', 'ok'); return true; }
  if (/^(?:tat|dung|ngung|khong) (?:tu )?hoc/.test(t)) { Mem.setLearn(false); renderMemory(); say('✓ Đã tắt tự học thói quen.', 'ok'); return true; }
  if (/^(?:bat|mo) (?:tu )?hoc/.test(t)) { Mem.setLearn(true); renderMemory(); say('✓ Đã bật tự học thói quen.', 'ok'); return true; }
  if (/^(?:quen|xoa) (?:chinh sua|lan truoc)/.test(t)) { memForgetThis(); return true; }
  if (/^(?:hoc duoc gi|thoi quen|xem thoi quen|ban hoc duoc gi)/.test(t)) { $('memBox').open = true; renderMemory(); say('Xem phần <b>🧠 Bộ nhớ</b> ngay dưới.', 'ok'); return true; }
  return false;
}

function memSaveStyle(name) {
  if (!S.A) return;
  const presets = Mem.loadPresets();
  name = (name || '').trim().slice(0, 24) || `Kiểu ${presets.length + 1}`;
  const st = memState();
  delete st.bg; delete st.sel; delete st.manual.wbGains;
  for (const id of GEO_ISSUES) delete st.en[id];
  Mem.savePreset(name, st);
  renderMemory();
  say(`✓ Đã lưu kiểu <b>⭐ ${esc(name)}</b>. Mở ảnh khác rồi bấm nút đó (hoặc gõ <i>dùng kiểu ${esc(name)}</i>) để áp y như vậy.`, 'ok');
}

function memUseStyle(p) {
  if (!S.A) { toast('Mở một ảnh trước đã.'); return; }
  S.history.push(snapshot());
  memApply(p, true);
  syncControls();
  const extra = p.beauty && !S.A.faces.length ? ' <span class="muted">(ảnh không có khuôn mặt nên phần làm đẹp chỉ tác động theo màu da)</span>' : '';
  say(`✓ Đã áp kiểu <b>⭐ ${esc(p.name)}</b>. <span class="muted">Gõ <i>hoàn tác</i> để bỏ.</span>${extra}`, 'ok');
}

function memForgetThis() {
  if (S.fp) Mem.forgetEdit(S.fp);
  S._memKey = JSON.stringify(memState());
  say('✓ Đã quên chỉnh sửa đã lưu của ảnh này (lần sau mở lại sẽ tự sửa từ đầu).', 'ok');
}

function initMemory() {
  $('btnStyleSave').addEventListener('click', () => {
    const f = $('styleForm');
    f.hidden = !f.hidden;
    if (!f.hidden) { $('styleName').value = ''; $('styleName').placeholder = `Kiểu ${Mem.loadPresets().length + 1}`; $('styleName').focus(); }
  });
  $('styleForm').addEventListener('submit', (e) => { e.preventDefault(); $('styleForm').hidden = true; memSaveStyle($('styleName').value); });
  $('myStyles').addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { Mem.deletePreset(del.dataset.del); renderMemory(); return; }
    const b = e.target.closest('[data-style]');
    if (!b) return;
    const p = Mem.loadPresets().find((x) => x.name === b.dataset.style);
    if (p) memUseStyle(p);
  });
  $('memLearn').addEventListener('change', (e) => { Mem.setLearn(e.target.checked); renderMemory(); });
  $('btnForgetHabits').addEventListener('click', () => { Mem.forgetHabits(); renderMemory(); toast('Đã quên hết thói quen đã học.'); });
  $('btnForgetEdit').addEventListener('click', () => { memForgetThis(); renderMemory(); });
  renderMemory();
}

function renderMemory() {
  const presets = Mem.loadPresets();
  $('myStyles').innerHTML = presets.map((p) => `<span class="style-chip"><button type="button" class="chip" data-style="${esc(p.name)}"${S.A ? '' : ' disabled'}>⭐ ${esc(p.name)}</button><button type="button" class="x" data-del="${esc(p.name)}" title="Xóa kiểu này" aria-label="Xóa kiểu ${esc(p.name)}">×</button></span>`).join('');
  $('myStylesRow').hidden = !presets.length;
  const on = Mem.learnEnabled();
  $('memLearn').checked = on;
  const H = Mem.habitSummary();
  const line = (g, label) => {
    const h = H[g];
    if (!h || !h.n) return `<li>${label}: chưa có lần lưu nào.</li>`;
    if (h.n < 3) return `<li>${label}: đã ghi ${h.n} lần lưu, cần ${3 - h.n} lần nữa mới bắt đầu áp.</li>`;
    return `<li>${label} (${h.n} lần lưu): ${h.labels.length ? '<b>' + esc(h.labels.join(' · ')) + '</b>' : 'chưa thấy thói quen rõ ràng (bạn ít chỉnh thêm, hoặc mỗi ảnh chỉnh một kiểu)'}.</li>`;
  };
  $('memHabits').innerHTML = on ? line('chan_dung', 'Ảnh có người') + line('khac', 'Ảnh khác') : '<li>Đang tắt: không ghi nhận, không tự áp.</li>';
  $('btnForgetEdit').hidden = !S.fp;
}

// Hiện nút chọn ảnh nền (bấm trực tiếp nên điện thoại không chặn hộp chọn ảnh).
function bgAskImage(tryOpen) {
  S.bgWantImage = true;
  bgShow();
  $('bgCard').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  if (tryOpen) $('bgFile').click();
}

// Cắt sát vùng có người (alpha > 0) và chừa lề 2%.
function cropToAlpha(c) {
  const W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return c;
  const pad = Math.round(Math.max(W, H) * 0.02);
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
  const o = makeCanvas(x1 - x0 + 1, y1 - y0 + 1);
  o.getContext('2d').drawImage(c, -x0, -y0);
  return o;
}

// ---------------------------------------------------------------- chọn người (trái → phải)
function peopleName(i, n) {
  if (n === 2) return i === 0 ? 'người bên trái' : 'người bên phải';
  if (n === 3) return ['người bên trái', 'người ở giữa', 'người bên phải'][i];
  return 'người ' + (i + 1);
}
function bgWhoShow() {
  const box = $('bgWho');
  const P = S.people && S.people.people.length > 1 && (S.A.faces.length || (S.bg && S.bg.who)) ? S.people.people : null;
  box.hidden = !S.bg || !P;
  if (box.hidden) return;
  const n = P.length, who = S.bg.who;
  box.innerHTML = '<span class="muted small">Lấy ai:</span>' +
    `<button type="button" data-who="all" class="${!who ? 'active' : ''}">Tất cả</button>` +
    P.map((_, i) => `<button type="button" data-who="${i}" class="${!who || who.includes(i) ? (who ? 'active' : '') : ''}">${esc(peopleName(i, n).replace(/^người /, '').replace(/^bên /, '').replace(/^ở /, '').replace(/^\w/, (c) => c.toUpperCase()))}</button>`).join('');
}
function initWho() {
  $('bgWho').addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b || !S.bg || !S.people) return;
    const n = S.people.people.length;
    S.history.push(snapshot());
    if (b.dataset.who === 'all') S.bg.who = null;
    else {
      const i = +b.dataset.who;
      let cur = S.bg.who ? [...S.bg.who] : [];
      cur = cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i].sort();
      S.bg.who = !cur.length || cur.length === n ? null : cur;
    }
    S.bg.scale = null; S.bg.y = null;
    bgWhoShow();
    memSaveSoon();
    await bgCompose();
    say('✓ ' + (S.bg.who ? 'Lấy ' + S.bg.who.map((i) => peopleName(i, n)).join(' + ') : `Lấy cả ${n} người`) + '.', 'ok');
  });
}
