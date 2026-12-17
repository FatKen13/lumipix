// LumiPix — tách chủ thể khỏi nền.
// 1) MediaPipe Interactive Segmenter (model chính thức, chạy offline): bấm vào chủ thể là ra mặt nạ.
// 2) Dự phòng khi không có model: loang từ viền ảnh theo màu nền (hợp với nền trơn).
import { linToOklab, SRGB_TO_LIN, boxBlur } from './util.js';


let segmenter = null, segFailed = null, lastImage = null;

async function getSegmenter(onStatus) {
  if (segmenter) return segmenter;
  if (segFailed) throw segFailed;
  try {
    onStatus && onStatus('Đang tải model tách nền (lần đầu)…');
    const { FilesetResolver, InteractiveSegmenter } = await import('../vendor/mediapipe/vision_bundle.mjs');
    const fs = await FilesetResolver.forVisionTasks(new URL('../vendor/mediapipe/wasm', import.meta.url).href);
    segmenter = await InteractiveSegmenter.createFromOptions(fs, {
      baseOptions: { modelAssetPath: new URL('../models/interactive_segmentation.task', import.meta.url).href, delegate: 'CPU' },
    });
    return segmenter;
  } catch (e) {
    segFailed = e;
    throw e;
  }
}

// img: ImageData (đã thu nhỏ, cạnh dài ≤ 1024). points: [{x,y}] chuẩn hóa theo ảnh gốc.
// Trả về { alpha: Float32Array (0..1), w, h, method }.
export async function segmentSubject(img, points, onStatus) {
  try {
    const seg = await getSegmenter(onStatus);
    onStatus && onStatus('Đang tách chủ thể…');
    if (lastImage !== img) { seg.setImage(img); lastImage = img; }
    const m = seg.segment([{ isCompleted: true, brushMode: 1, point: points.map((p) => ({ x: p.x, y: p.y })) }]);
    const a = new Float32Array(m.getAsFloat32Array());
    const out = { alpha: a, w: m.width, h: m.height, method: 'model' };
    m.close && m.close();
    return cleanMask(out, points);
  } catch (e) {
    console.warn('Segmenter', e);
    onStatus && onStatus('Đang tách nền theo màu…');
    const r = fallbackMask(img, points);
    r.note = 'Không có model tách nền nên dùng cách loang theo màu nền (hợp với nền trơn).';
    return r;
  }
}

// Giữ vùng liền khối chứa điểm bấm (bỏ mảnh vụn rời), lấp lỗ nhỏ.
function cleanMask(m, points) {
  const { w, h, alpha } = m;
  const n = w * h;
  const on = new Uint8Array(n);
  for (let i = 0; i < n; i++) on[i] = alpha[i] > 0.5 ? 1 : 0;
  const lab = new Int32Array(n).fill(-1);
  const keep = new Uint8Array(n);
  const stack = [];
  const seeds = points.map((p) => Math.min(h - 1, Math.max(0, Math.round(p.y * h - 0.5))) * w + Math.min(w - 1, Math.max(0, Math.round(p.x * w - 0.5))));
  // nếu điểm bấm rơi đúng mép ngoài mặt nạ: chọn thành phần lớn nhất
  let comps = 0;
  const sizes = [];
  for (let i = 0; i < n; i++) {
    if (!on[i] || lab[i] >= 0) continue;
    let sz = 0;
    stack.push(i); lab[i] = comps;
    while (stack.length) {
      const k = stack.pop(); sz++;
      const x = k % w, y = (k / w) | 0;
      if (x > 0 && on[k - 1] && lab[k - 1] < 0) { lab[k - 1] = comps; stack.push(k - 1); }
      if (x < w - 1 && on[k + 1] && lab[k + 1] < 0) { lab[k + 1] = comps; stack.push(k + 1); }
      if (y > 0 && on[k - w] && lab[k - w] < 0) { lab[k - w] = comps; stack.push(k - w); }
      if (y < h - 1 && on[k + w] && lab[k + w] < 0) { lab[k + w] = comps; stack.push(k + w); }
    }
    sizes.push(sz); comps++;
  }
  if (!comps) return m;
  const want = new Set(seeds.map((s) => lab[s]).filter((c) => c >= 0));
  const biggest = sizes.indexOf(Math.max(...sizes));
  if (!want.size) want.add(biggest);
  // giữ cả các mảnh lớn (≥ 15% mảnh chính), ví dụ tay rời khỏi thân trong ảnh
  const main = Math.max(...[...want].map((c) => sizes[c]));
  sizes.forEach((s, c) => { if (s >= main * 0.15) want.add(c); });
  for (let i = 0; i < n; i++) if (lab[i] >= 0 && want.has(lab[i])) keep[i] = 1;
  // lấp lỗ: nền = phần ngoài keep nối với viền
  const bg = new Uint8Array(n);
  for (let x = 0; x < w; x++) { stack.push(x, (h - 1) * w + x); }
  for (let y = 0; y < h; y++) { stack.push(y * w, y * w + w - 1); }
  while (stack.length) {
    const k = stack.pop();
    if (bg[k] || keep[k]) continue;
    bg[k] = 1;
    const x = k % w, y = (k / w) | 0;
    if (x > 0) stack.push(k - 1);
    if (x < w - 1) stack.push(k + 1);
    if (y > 0) stack.push(k - w);
    if (y < h - 1) stack.push(k + w);
  }
  const a = new Float32Array(n);
  // trong mảnh giữ lại: giữ mép mềm của model (cả dải 2px quanh mảnh); lỗ kín bên trong: lấp đầy; nền xa: 0
  const kf = new Float32Array(n);
  for (let i = 0; i < n; i++) kf[i] = keep[i];
  const near = boxBlur(kf, w, h, 2);
  for (let i = 0; i < n; i++) a[i] = keep[i] ? alpha[i] : bg[i] ? (near[i] > 0 ? alpha[i] : 0) : 1;
  return { ...m, alpha: a };
}

// Dự phòng: nền = điểm giống màu viền và nối với viền.
export function fallbackMask(img, points) {
  // thu về ~320px cho nhanh
  const s = Math.min(1, 320 / Math.max(img.width, img.height));
  const w = Math.max(8, Math.round(img.width * s)), h = Math.max(8, Math.round(img.height * s));
  const L = new Float32Array(w * h * 3);
  const lab = [0, 0, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = Math.min(img.width - 1, Math.floor((x + 0.5) / s)), sy = Math.min(img.height - 1, Math.floor((y + 0.5) / s));
    const j = (sy * img.width + sx) * 4;
    linToOklab(SRGB_TO_LIN[img.data[j]], SRGB_TO_LIN[img.data[j + 1]], SRGB_TO_LIN[img.data[j + 2]], lab);
    L.set(lab, (y * w + x) * 3);
  }
  const border = [];
  for (let x = 0; x < w; x += 2) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y += 2) border.push(y * w, y * w + w - 1);
  const dist = (i, k) => {
    const a = i * 3, b = k * 3;
    return Math.hypot(L[a] - L[b], (L[a + 1] - L[b + 1]) * 1.5, (L[a + 2] - L[b + 2]) * 1.5);
  };
  // độ biến thiên của nền: trung vị khoảng cách giữa các điểm viền kề nhau
  const dd = [];
  for (let i = 2; i < border.length; i += 2) dd.push(dist(border[i], border[i - 2]));
  dd.sort((a, b) => a - b);
  const thr = Math.min(0.12, 0.035 + (dd[dd.length >> 1] || 0) * 2.5);
  const bg = new Uint8Array(w * h);
  const stack = [...border];
  const seedOf = new Int32Array(w * h).fill(-1);
  for (const b of border) seedOf[b] = b;
  while (stack.length) {
    const k = stack.pop();
    if (bg[k]) continue;
    bg[k] = 1;
    const x = k % w, y = (k / w) | 0;
    for (const q of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, y > 0 ? k - w : -1, y < h - 1 ? k + w : -1]) {
      if (q < 0 || bg[q]) continue;
      // so với điểm kề (cho nền chuyển màu từ từ) và với điểm viền gốc (chặn trôi màu)
      if (dist(q, k) < thr * 0.6 && dist(q, seedOf[k]) < thr * 3) { seedOf[q] = seedOf[k]; stack.push(q); }
    }
  }
  const alpha = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) alpha[i] = bg[i] ? 0 : 1;
  const sm = boxBlur(alpha, w, h, 1);
  return cleanMask({ alpha: sm, w, h, method: 'màu nền' }, points);
}

// Hộp bao (chuẩn hóa) của mặt nạ.
export function maskBox(m, t = 0.5) {
  let x0 = m.w, y0 = m.h, x1 = -1, y1 = -1;
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
    if (m.alpha[y * m.w + x] > t) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  return { x: x0 / m.w, y: y0 / m.h, w: (x1 - x0 + 1) / m.w, h: (y1 - y0 + 1) / m.h };
}

// Hợp hai mặt nạ (cùng kích thước): lấy max từng điểm.
export function unionMask(a, b) {
  if (!a) return b;
  if (!b || a.w !== b.w || a.h !== b.h) return b || a;
  const al = new Float32Array(a.alpha.length);
  for (let i = 0; i < al.length; i++) al[i] = Math.max(a.alpha[i], b.alpha[i]);
  return { ...a, alpha: al, method: a.method === b.method ? a.method : a.method + '+' + b.method };
}
