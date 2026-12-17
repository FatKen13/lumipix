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

// ---------------------------------------------------------------- tìm từng người trong ảnh
// MediaPipe Selfie Segmenter (model chính thức, 250 KB): xác suất "là người" cho mọi điểm ảnh,
// tìm được cả người không thấy rõ mặt (bị khung cắt, quay lưng). Sau đó tách từng người theo đỉnh đầu.
let peopleSeg = null, peopleFailed = null;
async function getPeopleSegmenter(onStatus) {
  if (peopleSeg) return peopleSeg;
  if (peopleFailed) throw peopleFailed;
  try {
    onStatus && onStatus('Đang tải model nhận dạng người…');
    const { FilesetResolver, ImageSegmenter } = await import('../vendor/mediapipe/vision_bundle.mjs');
    const fs = await FilesetResolver.forVisionTasks(new URL('../vendor/mediapipe/wasm', import.meta.url).href);
    peopleSeg = await ImageSegmenter.createFromOptions(fs, {
      baseOptions: { modelAssetPath: new URL('../models/selfie_segmenter.tflite', import.meta.url).href, delegate: 'CPU' },
      runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false,
    });
    return peopleSeg;
  } catch (e) { peopleFailed = e; throw e; }
}

// img: ImageData. faces: [{box}] (chuẩn hóa). Trả về danh sách người xếp trái → phải:
// [{ x, box:{x,y,w,h}, pts:[{x,y}], lo, hi, comp }] cùng lưới nhãn để cắt ranh giới.
export async function findPeople(img, faces = [], onStatus) {
  const seg = await getPeopleSegmenter(onStatus);
  onStatus && onStatus('Đang tìm người trong ảnh…');
  const res = seg.segment(img);
  const mm = res.confidenceMasks[0];
  const full = mm.getAsFloat32Array(), FW = mm.width, FH = mm.height;
  // lưới phân tích nhỏ (cạnh dài 256)
  const k = Math.max(1, Math.max(FW, FH) / 256), w = Math.round(FW / k), h = Math.round(FH / k);
  const conf = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) conf[y * w + x] = full[Math.min(FH - 1, Math.round((y + 0.5) * k - 0.5)) * FW + Math.min(FW - 1, Math.round((x + 0.5) * k - 0.5))];
  res.close && res.close();
  // thành phần liền khối
  const n = w * h, lab = new Int32Array(n).fill(-1), comps = [];
  const stack = [];
  for (let i = 0; i < n; i++) {
    if (conf[i] < 0.5 || lab[i] >= 0) continue;
    const id = comps.length; let sz = 0;
    stack.push(i); lab[i] = id;
    while (stack.length) {
      const q = stack.pop(); sz++;
      const x = q % w, y = (q / w) | 0;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (conf[j] >= 0.5 && lab[j] < 0) { lab[j] = id; stack.push(j); }
      }
    }
    comps.push(sz);
  }
  const people = [];
  comps.forEach((sz, id) => {
    if (sz < n * 0.025) return; // mảnh nhỏ: bỏ
    // đường viền trên: điểm người cao nhất ở mỗi cột
    const top = new Float32Array(w).fill(h);
    let cx0 = w, cx1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (lab[y * w + x] === id && top[x] === h) { top[x] = y; if (x < cx0) cx0 = x; if (x > cx1) cx1 = x; }
    // làm mượt rồi tìm các đỉnh đầu (cực tiểu của top), cách nhau ≥ 12% bề ngang ảnh
    const sm = new Float32Array(w);
    const R = Math.max(2, Math.round(w * 0.03));
    for (let x = cx0; x <= cx1; x++) { let s = 0, c = 0; for (let j = Math.max(cx0, x - R); j <= Math.min(cx1, x + R); j++) { s += top[j]; c++; } sm[x] = s / c; }
    const minSep = w * 0.12, peaks = [];
    const order = []; for (let x = cx0; x <= cx1; x++) order.push(x);
    order.sort((a, b) => sm[a] - sm[b]);
    for (const x of order) {
      if (peaks.some((p) => Math.abs(p - x) < minSep)) continue;
      // giữa đỉnh này và các đỉnh đã có phải có chỗ trũng rõ (vai) ≥ 7% chiều cao
      const ok = peaks.every((p) => { let mx = 0; for (let j = Math.min(p, x); j <= Math.max(p, x); j++) mx = Math.max(mx, sm[j]); return mx - Math.max(sm[p], sm[x]) > h * 0.07; });
      if (!ok) continue;
      // đỉnh phẳng (đầu chạm mép trên ảnh): lấy giữa đoạn phẳng
      let a0 = x, a1 = x;
      while (a0 > cx0 && sm[a0 - 1] <= sm[x] + 0.5) a0--;
      while (a1 < cx1 && sm[a1 + 1] <= sm[x] + 0.5) a1++;
      const mid = Math.round((a0 + a1) / 2);
      if (peaks.some((p) => Math.abs(p - mid) < minSep)) continue;
      peaks.push(mid);
      if (peaks.length >= 6) break;
    }
    peaks.sort((a, b) => a - b);
    // ranh giới giữa hai người cạnh nhau: chỗ trũng sâu nhất
    const cuts = [];
    for (let i = 0; i + 1 < peaks.length; i++) { let bx = peaks[i], by = -1; for (let j = peaks[i]; j <= peaks[i + 1]; j++) if (sm[j] > by) { by = sm[j]; bx = j; } cuts.push(bx); }
    peaks.forEach((px, i) => {
      const lo = i ? cuts[i - 1] : cx0, hi = i < cuts.length ? cuts[i] : cx1;
      // hộp bao & điểm hạt giống nằm trong người
      let y0 = h, y1 = -1;
      for (let y = 0; y < h; y++) for (let x = lo; x <= hi; x++) if (lab[y * w + x] === id) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
      const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h && lab[Math.round(y) * w + Math.round(x)] === id;
      const pts = [];
      const hy = sm[px] + Math.max(3, (y1 - sm[px]) * 0.12);
      if (inside(px, hy)) pts.push({ x: (px + 0.5) / w, y: (hy + 0.5) / h });
      const by = sm[px] + (y1 - sm[px]) * 0.55;
      if (inside(px, by)) pts.push({ x: (px + 0.5) / w, y: (by + 0.5) / h });
      // có khuôn mặt nằm trong vùng người này: dùng tâm mặt làm hạt giống chính
      for (const f of faces) { const fx = (f.box.x + f.box.w / 2) * w; if (fx >= lo && fx <= hi) pts.unshift({ x: f.box.x + f.box.w / 2, y: f.box.y + f.box.h / 2 }); }
      if (!pts.length) return;
      people.push({ x: (px + 0.5) / w, comp: id, lo: lo / w, hi: (hi + 1) / w, split: peaks.length > 1, box: { x: lo / w, y: y0 / h, w: (hi - lo + 1) / w, h: (y1 - y0 + 1) / h }, pts });
    });
  });
  people.sort((a, b) => a.x - b.x);
  return { people, lab, w, h };
}

// Mặt nạ của những người được chọn (chỉ số trong danh sách findPeople), dùng model tách nền tương tác cho mép đẹp.
export async function peopleMask(img, P, which, onStatus) {
  const seg = await getSegmenter(onStatus);
  if (lastImage !== img) { seg.setImage(img); lastImage = img; }
  let out = null;
  for (const i of which) {
    const p = P.people[i]; if (!p) continue;
    onStatus && onStatus(`Đang tách người ${i + 1}…`);
    const m = seg.segment([{ isCompleted: true, brushMode: 1, point: p.pts }]);
    const a = new Float32Array(m.getAsFloat32Array()), mw = m.width, mh = m.height;
    m.close && m.close();
    // không lấn sang người khác: bỏ phần thuộc người khác (khác khối, hoặc bên kia ranh giới khi đứng sát nhau)
    const others = P.people.filter((q, j) => j !== i && !which.includes(j));
    if (others.length) {
      const soft = Math.max(1, mw * 0.012);
      for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
        const k2 = y * mw + x; if (a[k2] <= 0) continue;
        const lx = Math.min(P.w - 1, Math.floor((x / mw) * P.w)), ly = Math.min(P.h - 1, Math.floor((y / mh) * P.h));
        const l = P.lab[ly * P.w + lx];
        let keep = 1;
        for (const q of others) {
          if (q.comp === p.comp && p.split) {
            // cùng khối: cắt theo ranh giới dọc, mép mềm
            const ux = x / mw;
            if (q.x < p.x) keep = Math.min(keep, Math.max(0, Math.min(1, (ux - p.lo) * mw / soft + 0.5)));
            else keep = Math.min(keep, Math.max(0, Math.min(1, (p.hi - ux) * mw / soft + 0.5)));
          } else if (l === q.comp) keep = 0;
        }
        a[k2] *= keep;
      }
    }
    const mk = cleanMask({ alpha: a, w: mw, h: mh, method: 'model' }, p.pts);
    out = unionMask(out, mk);
  }
  return out;
}
