// LumiPix — hoạt hình hóa: kiểu sẵn, tự điều chỉnh theo phân tích, bảng màu k-means.
import { SRGB_TO_LIN, linToOklab, oklabToHex, clamp, round } from './util.js';

// Các thông số không gian tính theo "đơn vị" = 1/1000 cạnh dài ảnh xuất,
// nhờ vậy bản xem trước và bản full-res cho cùng hình dạng nét/mảng màu.
export const STYLES = {
  none: { label: 'Tắt', hint: 'ảnh thật' },
  cute: {
    label: 'Dễ thương', hint: 'pastel, nét nâu, má hồng', mode: 'levels',
    smooth: 62, levels: 4, colors: 8, lineStrength: 76, lineWidth: 1.1, saturation: 10, shadeSoft: 65, faceSoft: 60,
    pastel: 42, lineTone: 75, blush: 45,
  },
  comic: {
    label: 'Truyện tranh', hint: 'nét đen, mảng sáng tối', mode: 'levels',
    smooth: 55, levels: 4, colors: 8, lineStrength: 80, lineWidth: 1.4, saturation: 25, shadeSoft: 25, faceSoft: 40,
    pastel: 0, lineTone: 0, blush: 0,
  },
  anime: {
    label: 'Anime', hint: 'mịn, ít mức sáng', mode: 'levels',
    smooth: 70, levels: 3, colors: 8, lineStrength: 72, lineWidth: 0.9, saturation: 18, shadeSoft: 40, faceSoft: 55,
    pastel: 10, lineTone: 20, blush: 15,
  },
  watercolor: {
    label: 'Màu nước', hint: 'loang mềm, vân giấy', mode: 'watercolor',
    smooth: 70, levels: 4, colors: 8, lineStrength: 52, lineWidth: 0.8, saturation: 0, shadeSoft: 75, faceSoft: 50,
    pastel: 20, lineTone: 85, blush: 25, texture: 60,
  },
  flat: {
    label: 'Phẳng / Vector', hint: 'ít màu, kiểu poster', mode: 'palette',
    smooth: 85, levels: 4, colors: 8, lineStrength: 45, lineWidth: 1.1, saturation: 10, shadeSoft: 15, faceSoft: 60,
    pastel: 0, lineTone: 80, blush: 0,
  },
  pixel: {
    label: 'Pixel art', hint: 'ô vuông kiểu game cũ', mode: 'pixel',
    smooth: 45, levels: 4, colors: 12, lineStrength: 40, lineWidth: 1.6, saturation: 15, shadeSoft: 0, faceSoft: 30,
    pastel: 0, lineTone: 30, blush: 0, pixelSize: 8,
  },
  sketch: {
    label: 'Phác thảo chì', hint: 'bút chì trên giấy', mode: 'sketch',
    smooth: 40, levels: 4, colors: 8, lineStrength: 85, lineWidth: 0.9, saturation: 0, shadeSoft: 60, faceSoft: 50,
    pastel: 0, lineTone: 0, blush: 0, texture: 50,
  },
};

const COLOR_MODES = ['levels', 'palette', 'watercolor', 'pixel'];
export const CARTOON_PARAMS = {
  smooth: { label: 'Độ mịn mảng màu', min: 0, max: 100, step: 1 },
  pixelSize: { label: 'Cỡ ô pixel', min: 3, max: 30, step: 1, modes: ['pixel'] },
  levels: { label: 'Số mức sáng (cel-shading)', min: 2, max: 8, step: 1, modes: ['levels', 'sketch', 'watercolor'] },
  colors: { label: 'Số màu', min: 3, max: 16, step: 1, modes: ['palette', 'pixel'] },
  shadeSoft: { label: 'Độ mềm chuyển mảng', min: 0, max: 100, step: 1, modes: ['levels', 'sketch', 'watercolor'] },
  lineStrength: { label: 'Độ đậm nét viền', min: 0, max: 100, step: 1 },
  lineWidth: { label: 'Độ dày nét', min: 0.4, max: 3, step: 0.1 },
  lineTone: { label: 'Màu nét (đen → theo màu)', min: 0, max: 100, step: 1, modes: COLOR_MODES },
  saturation: { label: 'Độ rực màu', min: -50, max: 60, step: 1, modes: COLOR_MODES },
  pastel: { label: 'Pastel (sáng & dịu)', min: 0, max: 100, step: 1, modes: COLOR_MODES },
  blush: { label: 'Má hồng', min: 0, max: 100, step: 1, modes: COLOR_MODES, needFace: true },
  texture: { label: 'Vân giấy', min: 0, max: 100, step: 1, modes: ['watercolor', 'sketch'] },
  faceSoft: { label: 'Làm mịn da mặt', min: 0, max: 100, step: 1, needFace: true },
  mix: { label: 'Hòa với ảnh thật', min: 0, max: 100, step: 1 },
};

// Biến thể ngẫu nhiên quanh một kiểu: để người dùng thử nhanh khi chưa biết mình thích gì.
export function randomVariant(c, rnd = Math.random) {
  const v = { ...c };
  const j = (k, amt, lo, hi, step = 1) => {
    if (v[k] == null) return;
    v[k] = clamp(Math.round((v[k] + (rnd() * 2 - 1) * amt) / step) * step, lo, hi);
  };
  j('smooth', 18, 0, 100); j('lineStrength', 22, 0, 100); j('lineWidth', 0.5, 0.4, 3, 0.1);
  j('saturation', 18, -50, 60); j('shadeSoft', 25, 0, 100); j('lineTone', 35, 0, 100);
  j('pastel', 30, 0, 100); j('levels', 1.4, 2, 8); j('colors', 3, 3, 16);
  if (v.blush != null && v.blush > 0) j('blush', 25, 0, 100);
  if (v.pixelSize) j('pixelSize', 4, 3, 30);
  v.lineWidth = round(v.lineWidth, 1);
  v.autoNotes = ['biến thể ngẫu nhiên, bấm lại để thử kiểu khác'];
  return v;
}

// Thông số tự động: kiểu sẵn + điều chỉnh theo kết quả phân tích ảnh.
export function autoCartoon(A, style) {
  const base = STYLES[style];
  if (!base || style === 'none') return null;
  const c = { style, mode: base.mode, mix: 100 };
  for (const k of Object.keys(base)) if (k !== 'label' && k !== 'hint' && k !== 'mode') c[k] = base[k];
  const notes = [];
  if (A) {
    // Ảnh nhiễu: làm mịn thêm để nhiễu không thành nét lấm tấm
    const nz = A.noise ? A.noise.sigmaView : 0;
    if (nz > 1.2) { c.smooth = clamp(c.smooth + nz * 6, 0, 100); notes.push('ảnh có nhiễu nên tăng độ mịn'); }
    // Tương phản cục bộ thấp: hạ ngưỡng nét (tăng độ đậm) để vẫn có viền
    const lc = A.contrast ? A.contrast.local : 0.04;
    if (lc < 0.03) { c.lineStrength = clamp(c.lineStrength + 10, 0, 100); notes.push('ảnh ít chi tiết nên đậm nét hơn'); }
    else if (lc > 0.07) { c.lineStrength = clamp(c.lineStrength - 12, 0, 100); notes.push('ảnh nhiều chi tiết nên bớt nét để không rối'); }
    // Dải sáng rộng: thêm một mức sáng
    if (A.dynamicRange && A.dynamicRange.stops > 9 && c.mode !== 'palette') { c.levels = Math.min(8, c.levels + 1); notes.push('dải sáng rộng nên thêm một mức sáng'); }
    // Ảnh nhiều màu: thêm màu cho kiểu phẳng
    if (c.mode === 'palette' && A.color && A.color.colorfulness > 60) { c.colors = Math.min(16, c.colors + 3); notes.push('ảnh rực rỡ nên dùng nhiều màu hơn'); }
    // Ảnh vốn đã rực: bớt tăng độ rực
    if (A.color && A.color.colorfulness > 80) c.saturation = Math.round(c.saturation / 2);
    // Không có khuôn mặt: bỏ làm mịn da
    if (!A.faces || !A.faces.length) { c.faceSoft = 0; c.blush = 0; }
    else notes.push(c.blush ? 'có khuôn mặt nên làm mịn da và thêm má hồng' : 'có khuôn mặt nên làm mịn da và bớt nét nhăn');
    // Pixel art: ô to hơn với ảnh nhỏ
    if (c.mode === 'pixel' && Math.max(A.image ? A.image.width : 2000, A.image ? A.image.height : 2000) < 800) c.pixelSize = 10;
  }
  c.smooth = Math.round(c.smooth);
  c.autoNotes = notes;
  return c;
}

// k-means++ trong OKLab trên ImageData nhỏ. Trả về mảng [L,a,b] sắp theo độ sáng.
// Khoảng cách nhân a,b ×2 (giống shader) để giữ các sắc độ khác nhau (da, trời) dù chiếm ít diện tích.
// focus: các hộp [x,y,w,h] (chuẩn hóa) như khuôn mặt — lấy mẫu dày hơn ở đó để bảng màu có màu da.
export function kmeansPalette(img, k, focus = []) {
  const d = img.data, W = img.width, H = img.height, n = W * H;
  const step = Math.max(1, Math.floor(n / 8000));
  const pts = [];
  const lab = [0, 0, 0];
  const push = (i) => {
    const j = i * 4;
    linToOklab(SRGB_TO_LIN[d[j]], SRGB_TO_LIN[d[j + 1]], SRGB_TO_LIN[d[j + 2]], lab);
    pts.push(lab[0], lab[1] * 2, lab[2] * 2);
  };
  for (let i = 0; i < n; i += step) push(i);
  // vùng trọng tâm: thêm ~20% số mẫu cho mỗi hộp
  for (const f of focus) {
    const x0 = Math.max(0, Math.floor(f[0] * W)), y0 = Math.max(0, Math.floor(f[1] * H));
    const x1 = Math.min(W, Math.ceil((f[0] + f[2]) * W)), y1 = Math.min(H, Math.ceil((f[1] + f[3]) * H));
    const area = (x1 - x0) * (y1 - y0);
    if (area < 4) continue;
    const st = Math.max(1, Math.round(Math.sqrt(area / 1600)));
    for (let y = y0; y < y1; y += st) for (let x = x0; x < x1; x += st) push(y * W + x);
  }
  const m = pts.length / 3;
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const C = [];
  let p = Math.floor(rnd() * m) * 3;
  C.push([pts[p], pts[p + 1], pts[p + 2]]);
  const d2 = new Float64Array(m).fill(Infinity);
  while (C.length < k) {
    const c = C[C.length - 1];
    let tot = 0;
    for (let t = 0; t < m; t++) {
      const q = t * 3;
      const dd = (pts[q] - c[0]) ** 2 + (pts[q + 1] - c[1]) ** 2 + (pts[q + 2] - c[2]) ** 2;
      if (dd < d2[t]) d2[t] = dd;
      tot += d2[t];
    }
    if (tot <= 0) break;
    let r = rnd() * tot, t = 0;
    for (; t < m - 1; t++) { r -= d2[t]; if (r <= 0) break; }
    p = t * 3;
    C.push([pts[p], pts[p + 1], pts[p + 2]]);
  }
  for (let it = 0; it < 16; it++) {
    const acc = C.map(() => [0, 0, 0, 0]);
    for (let t = 0; t < m; t++) {
      const q = t * 3;
      let bk = 0, bd = Infinity;
      for (let c = 0; c < C.length; c++) {
        const dd = (pts[q] - C[c][0]) ** 2 + (pts[q + 1] - C[c][1]) ** 2 + (pts[q + 2] - C[c][2]) ** 2;
        if (dd < bd) { bd = dd; bk = c; }
      }
      const a = acc[bk];
      a[0] += pts[q]; a[1] += pts[q + 1]; a[2] += pts[q + 2]; a[3]++;
    }
    for (let c = 0; c < C.length; c++) if (acc[c][3]) C[c] = [acc[c][0] / acc[c][3], acc[c][1] / acc[c][3], acc[c][2] / acc[c][3]];
  }
  return C.sort((x, y) => x[0] - y[0]).map((c) => [round(c[0], 4), round(c[1] / 2, 4), round(c[2] / 2, 4)]);
}

export const paletteHex = (pal) => (pal || []).map((c) => oklabToHex(c[0], c[1], c[2]));
