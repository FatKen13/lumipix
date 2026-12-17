// LumiPix — đổi phông: tách người, ghép vào ảnh nền khác / nền màu / làm mờ phông.
// Mọi bước chạy trên máy bằng canvas 2D + JS (không cần WebGL cho phần này).
import { OffscreenCanvasOr, clamp } from './util.js';

export const BG_COLORS = ['#f4f1ec', '#ffffff', '#dfe7f1', '#cfe3d4', '#f6d9de', '#2a2f38', '#0d1b2a', '#6b8fbf'];

// Điểm chạm để tách người: tâm mỗi khuôn mặt + một điểm ở thân (dưới cằm).
export function personPoints(A) {
  const faces = (A && A.faces) || [];
  const pts = [];
  for (const f of faces.slice(0, 6)) {
    const cx = f.box.x + f.box.w / 2;
    pts.push({ x: cx, y: f.box.y + f.box.h / 2 });
    const ty = f.box.y + f.box.h * 1.7;
    if (ty < 0.97) pts.push({ x: cx, y: ty });
  }
  return pts;
}

export function makeCanvas(w, h) {
  const c = typeof document !== 'undefined' ? document.createElement('canvas') : OffscreenCanvasOr(w, h);
  c.width = w; c.height = h;
  return c;
}

// Làm mờ nhanh bằng thu nhỏ nhiều bước rồi phóng lại (gần Gauss), giữ đúng alpha (premultiplied).
export function blurCanvas(src, radius) {
  const w = src.width, h = src.height;
  if (radius < 1) { const c = makeCanvas(w, h); c.getContext('2d').drawImage(src, 0, 0); return c; }
  // thu nhỏ đúng tỉ lệ F ≈ radius/1.5 (các bước giảm một nửa cho mượt, bước cuối lẻ)
  const F = Math.max(1, radius / 1.5);
  const tw = Math.max(2, Math.round(w / F)), th = Math.max(2, Math.round(h / F));
  let cur = src, cw = w, ch = h;
  const step = (nw, nh) => {
    const c = makeCanvas(nw, nh), x = c.getContext('2d');
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(cur, 0, 0, nw, nh);
    cur = c; cw = nw; ch = nh;
  };
  while (cw / 2 >= tw && ch / 2 >= th) step(Math.round(cw / 2), Math.round(ch / 2));
  if (cw !== tw || ch !== th) step(tw, th);
  // hai lượt hộp 3×3 ở độ phân giải nhỏ ≈ Gauss
  for (let k = 0; k < 2; k++) {
    const s2 = makeCanvas(cw, ch), sx = s2.getContext('2d');
    sx.globalAlpha = 1 / 9; sx.globalCompositeOperation = 'lighter'; // cộng dồn đúng (source-over sẽ làm tối)
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sx.drawImage(cur, dx, dy);
    cur = s2;
  }
  // phóng lại từng bước
  let up = cur, uw = cw, uh = ch;
  while (uw * 2 < w) {
    const c = makeCanvas(uw * 2, uh * 2), x = c.getContext('2d');
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(up, 0, 0, uw * 2, uh * 2);
    up = c; uw *= 2; uh *= 2;
  }
  const out = makeCanvas(w, h), ox = out.getContext('2d');
  ox.imageSmoothingEnabled = true; ox.imageSmoothingQuality = 'high';
  ox.drawImage(up, 0, 0, w, h);
  return out;
}

// Phóng mặt nạ {w,h,alpha} lên kích thước ảnh rồi tinh chỉnh mép theo ảnh (guided filter) → Float32Array.
export function refineMask(m, img) {
  const W = img.width, H = img.height, d = img.data, n = W * H;
  const p = new Float32Array(n), I = new Float32Array(n);
  const sx = m.w / W, sy = m.h / H;
  for (let y = 0; y < H; y++) {
    const fy = Math.min(m.h - 1, Math.max(0, (y + 0.5) * sy - 0.5)), y0 = Math.floor(fy), y1 = Math.min(m.h - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(m.w - 1, Math.max(0, (x + 0.5) * sx - 0.5)), x0 = Math.floor(fx), x1 = Math.min(m.w - 1, x0 + 1), tx = fx - x0;
      const a = m.alpha;
      p[y * W + x] = (a[y0 * m.w + x0] * (1 - tx) + a[y0 * m.w + x1] * tx) * (1 - ty) + (a[y1 * m.w + x0] * (1 - tx) + a[y1 * m.w + x1] * tx) * ty;
      const k = (y * W + x) * 4;
      I[y * W + x] = (0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2]) / 255;
    }
  }
  // Guided filter (He et al.): mép mặt nạ bám theo biên thật của tóc, vai.
  const r = Math.max(2, Math.round(Math.max(W, H) * 0.006));
  const eps = 0.0008;
  const mI = boxMean(I, W, H, r), mp = boxMean(p, W, H, r);
  const Ip = new Float32Array(n), II = new Float32Array(n);
  for (let i = 0; i < n; i++) { Ip[i] = I[i] * p[i]; II[i] = I[i] * I[i]; }
  const mIp = boxMean(Ip, W, H, r), mII = boxMean(II, W, H, r);
  const a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = mII[i] - mI[i] * mI[i];
    a[i] = (mIp[i] - mI[i] * mp[i]) / (v + eps);
    b[i] = mp[i] - a[i] * mI[i];
  }
  const ma = boxMean(a, W, H, r), mb = boxMean(b, W, H, r);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const q = ma[i] * I[i] + mb[i];
    // chỉ cho phép guided filter sửa gần mép; xa mép giữ theo mặt nạ gốc
    const near = p[i] > 0.02 && p[i] < 0.98 ? 1 : 0.25;
    const v = p[i] + (q - p[i]) * near;
    const t = clamp((v - 0.08) / 0.84, 0, 1);
    out[i] = t * t * (3 - 2 * t);
  }
  return out;
}

function boxMean(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w; let s = 0, cnt = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) { s += src[o + x]; cnt++; }
    for (let x = 0; x < w; x++) {
      tmp[o + x] = s / cnt;
      const add = x + r + 1, rem = x - r;
      if (add < w) { s += src[o + add]; cnt++; }
      if (rem >= 0) { s -= src[o + rem]; cnt--; }
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0, cnt = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) { s += tmp[y * w + x]; cnt++; }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / cnt;
      const add = y + r + 1, rem = y - r;
      if (add < h) { s += tmp[add * w + x]; cnt++; }
      if (rem >= 0) { s -= tmp[rem * w + x]; cnt--; }
    }
  }
  return out;
}

const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
const toS = (v) => { v = v <= 0 ? 0 : v >= 1 ? 1 : v; return 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055); };

// Trung bình màu tuyến tính (có trọng số alpha nếu có).
export function meanLinear(img, alpha, inv = false) {
  const d = img.data; let r = 0, g = 0, b = 0, ws = 0;
  const step = Math.max(1, Math.floor(Math.sqrt((img.width * img.height) / 60000)));
  for (let y = 0; y < img.height; y += step) for (let x = 0; x < img.width; x += step) {
    const i = y * img.width + x;
    let w = alpha ? alpha[i] : 1;
    if (inv) w = 1 - w;
    if (w < 0.05) continue;
    r += LIN[d[i * 4]] * w; g += LIN[d[i * 4 + 1]] * w; b += LIN[d[i * 4 + 2]] * w; ws += w;
  }
  return ws ? [r / ws, g / ws, b / ws] : [0.2, 0.2, 0.2];
}

// Hệ số nhân (tuyến tính) để màu & độ sáng người hợp với cảnh. k: 0..1
export function matchGains(person, scene, k) {
  const Y = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const yp = Math.max(1e-3, Y(person)), ys = Math.max(1e-3, Y(scene));
  const lum = clamp((ys / yp) ** (0.3 * k), 0.8, 1.25);
  return [0, 1, 2].map((i) => {
    const cast = ((scene[i] / ys) / Math.max(1e-3, person[i] / yp)) ** (0.3 * k);
    return lum * clamp(cast, 0.92, 1.09);
  });
}

// Lớp người: ImageData ảnh đã sửa + alpha → canvas RGBA (có áp hệ số màu).
export function personLayer(img, alpha, gains) {
  const W = img.width, H = img.height, d = img.data;
  const out = new ImageData(W, H), o = out.data;
  for (let i = 0, n = W * H; i < n; i++) {
    const k = i * 4;
    if (gains) {
      o[k] = toS(LIN[d[k]] * gains[0]); o[k + 1] = toS(LIN[d[k + 1]] * gains[1]); o[k + 2] = toS(LIN[d[k + 2]] * gains[2]);
    } else { o[k] = d[k]; o[k + 1] = d[k + 1]; o[k + 2] = d[k + 2]; }
    o[k + 3] = Math.round(alpha[i] * 255);
  }
  const c = makeCanvas(W, H);
  c.getContext('2d').putImageData(out, 0, 0);
  return c;
}

// Nền cũ đã "xóa" người (lấp bằng màu xung quanh) để làm mờ phông không bị quầng.
export function fillBehind(img, alpha, radius) {
  const W = img.width, H = img.height, d = img.data;
  const hole = new ImageData(W, H), h = hole.data;
  for (let i = 0, n = W * H; i < n; i++) {
    const k = i * 4, a = alpha[i];
    // mở rộng vùng người một chút để không lấy màu viền tóc
    h[k] = d[k]; h[k + 1] = d[k + 1]; h[k + 2] = d[k + 2]; h[k + 3] = a > 0.03 ? 0 : 255;
  }
  const c = makeCanvas(W, H); c.getContext('2d').putImageData(hole, 0, 0);
  // chuẩn hóa: làm mờ cả màu & alpha rồi chia (getImageData trả màu đã bỏ premultiply)
  const big = blurCanvas(c, Math.max(radius, Math.max(W, H) * 0.06));
  const bd = big.getContext('2d').getImageData(0, 0, W, H).data;
  const out = new ImageData(W, H), o = out.data;
  for (let i = 0, n = W * H; i < n; i++) {
    const k = i * 4;
    if (h[k + 3]) { o[k] = d[k]; o[k + 1] = d[k + 1]; o[k + 2] = d[k + 2]; }
    else { o[k] = bd[k]; o[k + 1] = bd[k + 1]; o[k + 2] = bd[k + 2]; }
    o[k + 3] = 255;
  }
  const r = makeCanvas(W, H); r.getContext('2d').putImageData(out, 0, 0);
  return r;
}

// Ghép cuối: nền + người (đã đặt vào khung) + "bọc sáng" mép (màu nền loang nhẹ vào viền người) + bóng.
export function composite({ bg, person, dest, wrap = 0.4, shadow = 0, W, H }) {
  const frame = makeCanvas(W, H), fx = frame.getContext('2d');
  fx.drawImage(bg, 0, 0, W, H);
  const pl = makeCanvas(W, H), px = pl.getContext('2d');
  px.imageSmoothingEnabled = true; px.imageSmoothingQuality = 'high';
  px.drawImage(person, dest.sx, dest.sy, dest.sw, dest.sh, dest.x, dest.y, dest.w, dest.h);
  if (shadow > 0) {
    // bóng mềm dưới chân/thân khi người không chạm đáy khung
    const g = fx.createRadialGradient(dest.x + dest.w / 2, dest.y + dest.h, 0, dest.x + dest.w / 2, dest.y + dest.h, dest.w * 0.45);
    g.addColorStop(0, `rgba(0,0,0,${0.35 * shadow})`); g.addColorStop(1, 'rgba(0,0,0,0)');
    fx.save(); fx.translate(dest.x + dest.w / 2, dest.y + dest.h); fx.scale(1, 0.18); fx.translate(-(dest.x + dest.w / 2), -(dest.y + dest.h));
    fx.fillStyle = g; fx.fillRect(dest.x - dest.w, dest.y, dest.w * 3, dest.h * 2); fx.restore();
  }
  if (wrap <= 0) { fx.drawImage(pl, 0, 0); return frame; }
  const rad = Math.max(2, Math.max(W, H) * 0.008);
  const bgBlur = blurCanvas(frame, rad * 2.5);
  const aBlur = blurCanvas(pl, rad);
  const F = fx.getImageData(0, 0, W, H), f = F.data;
  const P = px.getImageData(0, 0, W, H).data;
  const Bb = bgBlur.getContext('2d').getImageData(0, 0, W, H).data;
  const Ab = aBlur.getContext('2d').getImageData(0, 0, W, H).data;
  for (let i = 0, n = W * H; i < n; i++) {
    const k = i * 4, a = P[k + 3] / 255;
    if (a <= 0) continue;
    const e = clamp(1 - Ab[k + 3] / 255, 0, 1) * wrap * 1.6;
    const w = Math.min(0.6, e);
    for (let c = 0; c < 3; c++) {
      const pc = P[k + c] * (1 - w) + Bb[k + c] * w;
      f[k + c] = f[k + c] * (1 - a) + pc * a;
    }
  }
  fx.putImageData(F, 0, 0);
  return frame;
}

// Phóng alpha (Float32Array w×h) lên W×H (song tuyến).
export function upsampleAlpha(a, w, h, W, H) {
  if (w === W && h === H) return a;
  const out = new Float32Array(W * H), sx = w / W, sy = h / H;
  for (let y = 0; y < H; y++) {
    const fy = Math.min(h - 1, Math.max(0, (y + 0.5) * sy - 0.5)), y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(w - 1, Math.max(0, (x + 0.5) * sx - 0.5)), x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), tx = fx - x0;
      out[y * W + x] = (a[y0 * w + x0] * (1 - tx) + a[y0 * w + x1] * tx) * (1 - ty) + (a[y1 * w + x0] * (1 - tx) + a[y1 * w + x1] * tx) * ty;
    }
  }
  return out;
}

// Ảnh nhỏ (cạnh dài ≤ maxSide) từ ImageData để tinh chỉnh mặt nạ nhanh và ít bộ nhớ.
export function shrinkImageData(img, maxSide) {
  const k = Math.min(1, maxSide / Math.max(img.width, img.height));
  if (k >= 1) return img;
  const c = makeCanvas(img.width, img.height); c.getContext('2d').putImageData(img, 0, 0);
  const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
  const d = makeCanvas(w, h), x = d.getContext('2d');
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
  x.drawImage(c, 0, 0, w, h);
  return x.getImageData(0, 0, w, h);
}

// Nền màu: chuyển sắc nhẹ (sáng ở giữa) cho giống phông studio.
export function colorBackdrop(W, H, hex) {
  const c = makeCanvas(W, H), x = c.getContext('2d');
  const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  const lite = (v) => Math.round(v + (255 - v) * 0.22), dark = (v) => Math.round(v * 0.82);
  const gr = x.createRadialGradient(W * 0.5, H * 0.42, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
  gr.addColorStop(0, `rgb(${lite(r)},${lite(g)},${lite(b)})`); gr.addColorStop(1, `rgb(${dark(r)},${dark(g)},${dark(b)})`);
  x.fillStyle = gr; x.fillRect(0, 0, W, H);
  return c;
}
