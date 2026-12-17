// LumiPix — làm đẹp chân dung: mặt nạ từng vùng trên khuôn mặt từ 478 điểm mốc MediaPipe.
import { OffscreenCanvasOr } from './util.js';
// Mặt nạ vẽ bằng canvas 2D theo toạ độ ảnh nguồn rồi đưa vào WebGL (renderer.setBeautyMasks).

export const BEAUTY_PARAMS = {
  skin: { label: 'Mịn da', hint: 'xóa mụn, đốm thâm, giữ lại vân da tự nhiên' },
  bright: { label: 'Sáng da', hint: '' },
  under: { label: 'Bớt quầng thâm mắt', hint: '', lm: true },
  eyes: { label: 'Mắt sáng, rõ', hint: '', lm: true },
  brows: { label: 'Lông mày đậm', hint: '', lm: true },
  teeth: { label: 'Răng trắng', hint: 'chỉ khi đang cười hở răng', lm: true },
  lips: { label: 'Son môi', hint: '', lm: true },
  blush: { label: 'Má hồng', hint: '', lm: true },
};

// Màu son (OKLab a, b). null = tự nhiên: tăng sắc màu môi sẵn có.
export const LIP_COLORS = {
  natural: { label: 'Tự nhiên', lab: null, css: 'linear-gradient(135deg,#c9737a,#e8a3a0)' },
  rose: { label: 'Hồng', lab: [0.17, 0.025, 0.58], css: '#d4607a' },
  coral: { label: 'Cam san hô', lab: [0.13, 0.075, 0.66], css: '#e3735e' },
  red: { label: 'Đỏ', lab: [0.19, 0.09, 0.5], css: '#c0262d' },
  berry: { label: 'Mận', lab: [0.14, -0.005, 0.44], css: '#8e2f55' },
  nude: { label: 'Nude', lab: [0.095, 0.055, 0.6], css: '#b98073' },
};

// Mức "tự nhiên" khi bấm Làm đẹp nhanh.
export const BEAUTY_PRESETS = {
  natural: { skin: 60, bright: 30, under: 50, eyes: 40, brows: 20, teeth: 45, lips: 35, blush: 20 },
  soft: { skin: 75, bright: 40, under: 60, eyes: 45, brows: 25, teeth: 55, lips: 50, blush: 40 },
  makeup: { skin: 70, bright: 35, under: 60, eyes: 55, brows: 40, teeth: 55, lips: 75, blush: 55 },
};
export const BEAUTY_ZERO = { skin: 0, bright: 0, under: 0, eyes: 0, brows: 0, teeth: 0, lips: 0, blush: 0 };

const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const EYE_R = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7];
const EYE_L = [263, 466, 388, 387, 386, 385, 384, 398, 362, 382, 381, 380, 374, 373, 390, 249];
const LOWER_R = [33, 7, 163, 144, 145, 153, 154, 155, 133];
const LOWER_L = [263, 249, 390, 373, 374, 380, 381, 382, 362];
const BROW_R = [70, 63, 105, 66, 107, 55, 65, 52, 53, 46];
const BROW_L = [300, 293, 334, 296, 336, 285, 295, 282, 283, 276];
const LIP_OUT = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
const LIP_IN = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];
const NOSE_HOLES = [[20, 60, 75, 59, 166, 79, 239, 238, 241, 125, 19], [250, 290, 305, 289, 392, 309, 459, 458, 461, 354, 19]];

// faces: A.faces; sel: mảng boolean (người được chọn); W,H: kích thước ảnh nguồn.
export function buildBeautyMasks(faces, sel, W, H) {
  const chosen = faces.filter((f, i) => sel[i] !== false);
  const long = Math.max(W, H);
  if (!chosen.length) {
    // Không có điểm mốc: mịn & sáng da theo màu da trên toàn ảnh.
    const m = new Uint8Array(4 * 4 * 4).fill(0);
    for (let i = 0; i < 16; i++) m[i * 4] = 255;
    return { key: 'nolm', w: 4, h: 4, rect: [0, 0, 1, 1], m1: m, m2: new Uint8Array(64), noLm: true, maxFace: 0.25 };
  }
  // Khung chứa mọi khuôn mặt được chọn (nới rộng)
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const f of chosen) {
    const b = f.box;
    x0 = Math.min(x0, b.x - b.w * 0.35); y0 = Math.min(y0, b.y - b.h * 0.45);
    x1 = Math.max(x1, b.x + b.w * 1.35); y1 = Math.max(y1, b.y + b.h * 1.25);
  }
  x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(1, x1); y1 = Math.min(1, y1);
  const rw = (x1 - x0) * W, rh = (y1 - y0) * H;
  const k = Math.min(1, 1024 / Math.max(rw, rh));
  const mw = Math.max(8, Math.round(rw * k)), mh = Math.max(8, Math.round(rh * k));
  const P = (lm, i) => [((lm[i][0] - x0) / (x1 - x0)) * mw, ((lm[i][1] - y0) / (y1 - y0)) * mh];
  const mk = () => { const c = OffscreenCanvasOr(mw, mh); const x = c.getContext('2d', { willReadFrequently: true }); return [c, x]; };
  const poly = (ctx, lm, idx) => { ctx.beginPath(); idx.forEach((i, j) => { const [x, y] = P(lm, i); if (j) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.closePath(); };
  const layer = (draw, blurPx) => {
    const [c, x] = mk();
    x.fillStyle = '#fff'; x.strokeStyle = '#fff'; x.lineJoin = 'round';
    for (const f of chosen) if (f.landmarks && f.landmarks.length >= 468) draw(x, f.landmarks, faceScale(f));
    const d = x.getImageData(0, 0, mw, mh).data;
    const a = new Float32Array(mw * mh);
    for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
    // Gauss ≈ 3 lần làm mờ hộp (không phụ thuộc ctx.filter, Safari cũ không có)
    const r = Math.max(0, Math.round(blurPx * 0.9));
    if (r) for (let it = 0; it < 3; it++) { boxBlur(a, mw, mh, r, true); boxBlur(a, mw, mh, r, false); }
    return a;
  };
  const fsAvg = chosen.reduce((a, f) => a + f.box.w * W * k, 0) / chosen.length;
  // cỡ mặt (px của mặt nạ) cho từng mặt → độ dày nét/làm nhòe tương ứng
  const faceScale = (f) => f.box.w * W * k;
  const cut = (ctx, fn) => { ctx.save(); ctx.globalCompositeOperation = 'destination-out'; fn(); ctx.restore(); };

  const skin = layer((x, lm, fs) => {
    poly(x, lm, FACE_OVAL); x.fill();
    cut(x, () => {
      x.lineWidth = fs * 0.03;
      for (const e of [EYE_R, EYE_L]) { poly(x, lm, e); x.fill(); x.stroke(); }
      x.lineWidth = fs * 0.02;
      for (const e of [BROW_R, BROW_L]) { poly(x, lm, e); x.fill(); x.stroke(); }
      x.lineWidth = fs * 0.015;
      poly(x, lm, LIP_OUT); x.fill(); x.stroke();
      x.lineWidth = 1;
      for (const n of NOSE_HOLES) { poly(x, lm, n.slice(0, 10)); x.fill(); }
    });
    // co mép ngoài để không làm mịn tóc / nền sát má
    cut(x, () => { x.lineWidth = fs * 0.05; poly(x, lm, FACE_OVAL); x.stroke(); });
  }, fsAvg * 0.025);
  const eyes = layer((x, lm, fs) => {
    x.lineWidth = fs * 0.012;
    for (const e of [EYE_R, EYE_L]) { poly(x, lm, e); x.fill(); x.stroke(); }
  }, fsAvg * 0.006);
  const lips = layer((x, lm, fs) => {
    poly(x, lm, LIP_OUT); x.fill();
    cut(x, () => { poly(x, lm, LIP_IN); x.fill(); });
  }, fsAvg * 0.008);
  const teeth = layer((x, lm, fs) => {
    poly(x, lm, LIP_IN); x.fill();
    cut(x, () => { x.lineWidth = fs * 0.012; poly(x, lm, LIP_IN); x.stroke(); });
  }, fsAvg * 0.004);
  const under = layer((x, lm, fs) => {
    for (const lid of [LOWER_R, LOWER_L]) {
      const top = lid.map((i) => P(lm, i));
      const drop = fs * 0.075;
      x.beginPath();
      top.forEach(([px, py], j) => (j ? x.lineTo(px, py + fs * 0.012) : x.moveTo(px, py + fs * 0.012)));
      for (let j = top.length - 1; j >= 0; j--) {
        const t = j / (top.length - 1);
        const sag = Math.sin(Math.PI * t);
        x.lineTo(top[j][0], top[j][1] + fs * 0.012 + drop * (0.35 + 0.65 * sag));
      }
      x.closePath(); x.fill();
    }
  }, fsAvg * 0.022);
  const blush = layer((x, lm, fs) => {
    for (const i of [50, 280]) {
      const [cx, cy] = P(lm, i);
      const r = fs * 0.13;
      const g = x.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.55, 'rgba(255,255,255,0.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g; x.beginPath(); x.ellipse(cx, cy, r, r * 0.8, 0, 0, Math.PI * 2); x.fill();
    }
    x.fillStyle = '#fff';
  }, fsAvg * 0.01);
  const brows = layer((x, lm, fs) => {
    x.lineWidth = fs * 0.02;
    for (const e of [BROW_R, BROW_L]) { poly(x, lm, e); x.fill(); x.stroke(); }
  }, fsAvg * 0.008);
  // Cỡ mặt (chuẩn hóa theo cạnh dài ảnh) cho bán kính làm mịn; phủ rộng hơn mặt, không làm nhòe.
  const [sc, sx] = mk();
  for (const f of [...chosen].sort((a, b) => a.box.w - b.box.w).reverse()) {
    const v = Math.min(255, Math.round((f.box.w * W / long) * 255));
    sx.fillStyle = `rgb(${v},${v},${v})`;
    const b = f.box;
    sx.beginPath();
    sx.ellipse(((b.x + b.w / 2 - x0) / (x1 - x0)) * mw, ((b.y + b.h / 2 - y0) / (y1 - y0)) * mh, (b.w * 0.8 / (x1 - x0)) * mw, (b.h * 0.95 / (y1 - y0)) * mh, 0, 0, Math.PI * 2);
    sx.fill();
  }
  const size = sx.getImageData(0, 0, mw, mh).data;
  const n = mw * mh, m1 = new Uint8Array(n * 4), m2 = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    m1[i * 4] = skin[i]; m1[i * 4 + 1] = eyes[i]; m1[i * 4 + 2] = lips[i]; m1[i * 4 + 3] = teeth[i];
    m2[i * 4] = under[i]; m2[i * 4 + 1] = blush[i]; m2[i * 4 + 2] = brows[i]; m2[i * 4 + 3] = size[i * 4];
  }
  const maxFace = Math.max(...chosen.map((f) => (f.box.w * W) / long));
  return { key: 'lm:' + faces.map((f, i) => (sel[i] !== false ? 1 : 0)).join('') + ':' + mw + 'x' + mh, w: mw, h: mh, rect: [x0, y0, x1 - x0, y1 - y0], m1, m2, noLm: false, maxFace };
}

// Gợi ý mức làm đẹp theo ảnh: da nhiều nhiễu/ảnh nhỏ thì mịn nhẹ hơn để tránh bệt.
export function autoBeauty(A, preset = 'natural') {
  const b = { ...BEAUTY_PRESETS[preset] };
  const faces = (A && A.faces) || [];
  const big = faces.length ? faces[0].box.w * A.width : 0;
  if (big && big < 160) { b.skin = Math.round(b.skin * 0.6); b.under = Math.round(b.under * 0.7); }
  // Miệng khép → không cần làm trắng răng
  const f = faces[0];
  if (f && f.landmarks && f.landmarks.length >= 468) {
    const gap = Math.abs(f.landmarks[14][1] - f.landmarks[13][1]) / f.box.h;
    if (gap < 0.012) b.teeth = 0;
  }
  return b;
}

// Làm mờ hộp 1 chiều (tổng trượt), tại chỗ.
function boxBlur(a, w, h, r, horiz) {
  const n = horiz ? w : h, lines = horiz ? h : w, st = horiz ? 1 : w, ls = horiz ? w : 1;
  const tmp = new Float32Array(n), inv = 1 / (2 * r + 1);
  for (let l = 0; l < lines; l++) {
    const o = l * ls;
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += a[o + Math.min(n - 1, Math.max(0, i)) * st];
    for (let i = 0; i < n; i++) {
      tmp[i] = sum * inv;
      sum += a[o + Math.min(n - 1, i + r + 1) * st] - a[o + Math.max(0, i - r) * st];
    }
    for (let i = 0; i < n; i++) a[o + i * st] = tmp[i];
  }
}
