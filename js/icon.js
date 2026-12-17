// LumiPix — ghép icon: chủ thể (đã tách nền, có thể đã hoạt hình hóa) + khung + nền + viền sticker + bóng.
import { linToOklab, oklabToHex, SRGB_TO_LIN } from './util.js';

export const ICON_SIZES = [1024, 512, 256, 192, 128, 64, 48, 32, 16];

export const SHAPES = {
  circle: 'Tròn',
  rounded: 'Bo góc',
  squircle: 'Vuông mềm',
  sticker: 'Sticker (không nền)',
};

export const DEFAULT_ICON = { shape: 'circle', bg: 'auto', outline: 35, shadow: true, padding: 14, style: 'same', ring: 0, frame: 'auto' };

// Màu nền gợi ý: pastel tương phản sắc độ với chủ thể (OKLab).
export function suggestBackgrounds(subjectLab) {
  const [L, a, b] = subjectLab;
  const hue = Math.atan2(b, a);
  const out = [];
  for (const dh of [Math.PI, Math.PI * 0.75, -Math.PI * 0.75, Math.PI * 0.5]) {
    const h = hue + dh;
    out.push(oklabToHex(0.88, 0.06 * Math.cos(h), 0.06 * Math.sin(h)));
  }
  out.push(oklabToHex(L > 0.6 ? 0.32 : 0.95, 0.01, 0.02)); // tối hoặc kem, tương phản độ sáng
  return out;
}

// Màu trung bình (OKLab) của chủ thể theo mặt nạ.
export function subjectColor(imgData, alphaAt) {
  const d = imgData.data, w = imgData.width, h = imgData.height;
  let sL = 0, sa = 0, sb = 0, n = 0;
  const lab = [0, 0, 0];
  const st = Math.max(1, Math.floor(Math.sqrt((w * h) / 20000)));
  for (let y = 0; y < h; y += st) for (let x = 0; x < w; x += st) {
    const al = alphaAt(x / w, y / h);
    if (al < 0.5) continue;
    const j = (y * w + x) * 4;
    linToOklab(SRGB_TO_LIN[d[j]], SRGB_TO_LIN[d[j + 1]], SRGB_TO_LIN[d[j + 2]], lab);
    sL += lab[0]; sa += lab[1]; sb += lab[2]; n++;
  }
  return n ? [sL / n, sa / n, sb / n] : [0.6, 0, 0];
}

function shapePath(ctx, shape, S) {
  ctx.beginPath();
  if (shape === 'circle') ctx.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2);
  else if (shape === 'rounded') roundRect(ctx, 0, 0, S, S, S * 0.22);
  else if (shape === 'squircle') {
    // siêu elip n=5 (kiểu icon ứng dụng)
    const n = 5, r = S / 2;
    for (let i = 0; i <= 128; i++) {
      const t = (i / 128) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t);
      const x = r + r * Math.sign(c) * Math.pow(Math.abs(c), 2 / n), y = r + r * Math.sign(s) * Math.pow(Math.abs(s), 2 / n);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.closePath();
  } else ctx.rect(0, 0, S, S);
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

// art: canvas ảnh đã dựng (cùng khung với mặt nạ), maskCanvas: canvas có alpha = mặt nạ (cùng tỉ lệ).
// crop: vùng vuông (chuẩn hóa theo art) chứa chủ thể. Trả về canvas S×S.
export function composeIcon({ art, maskCanvas, crop, opts, bgColor, S = 1024 }) {
  const out = mk(S, S);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  const sticker = opts.shape === 'sticker';
  const transparentBg = sticker || opts.bg === 'transparent';
  // 1) chủ thể đã cắt nền, cỡ S
  const subj = mk(S, S);
  const sc = subj.getContext('2d');
  sc.imageSmoothingQuality = 'high';
  const sx = crop.x * art.width, sy = crop.y * art.height, sw = crop.w * art.width, sh = crop.h * art.height;
  sc.drawImage(art, sx, sy, sw, sh, 0, 0, S, S);
  sc.globalCompositeOperation = 'destination-in';
  sc.drawImage(maskCanvas, crop.x * maskCanvas.width, crop.y * maskCanvas.height, crop.w * maskCanvas.width, crop.h * maskCanvas.height, 0, 0, S, S);
  // 2) bóng dáng trắng (viền sticker) bằng cách vẽ chồng theo vòng tròn
  const ol = (opts.outline / 100) * S * 0.035;
  let silhouette = null;
  if (ol > 0.5) {
    silhouette = mk(S, S);
    const s2 = silhouette.getContext('2d');
    const k = Math.max(16, Math.round(ol * 1.5));
    for (let i = 0; i < k; i++) {
      const t = (i / k) * Math.PI * 2;
      s2.drawImage(subj, Math.cos(t) * ol, Math.sin(t) * ol);
    }
    s2.drawImage(subj, 0, 0);
    s2.globalCompositeOperation = 'source-in';
    s2.fillStyle = '#ffffff';
    s2.fillRect(0, 0, S, S);
  }
  // 3) khung + nền
  ctx.save();
  if (!sticker) {
    shapePath(ctx, opts.shape, S);
    ctx.clip();
    if (!transparentBg) {
      const g = ctx.createRadialGradient(S * 0.5, S * 0.38, S * 0.05, S * 0.5, S * 0.5, S * 0.72);
      g.addColorStop(0, lighten(bgColor, 0.08));
      g.addColorStop(1, lighten(bgColor, -0.06));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, S, S);
    }
  }
  // 4) bóng đổ mềm dưới chủ thể
  const base = silhouette || subj;
  if (opts.shadow) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.28)';
    ctx.shadowBlur = S * 0.03;
    ctx.shadowOffsetY = S * 0.012;
    ctx.drawImage(base, 0, 0);
    ctx.restore();
  } else if (silhouette) ctx.drawImage(silhouette, 0, 0);
  ctx.drawImage(subj, 0, 0);
  ctx.restore();
  // 5) vòng viền khung (tùy chọn)
  if (!sticker && opts.ring > 0) {
    ctx.save();
    ctx.lineWidth = (opts.ring / 100) * S * 0.04;
    ctx.strokeStyle = '#ffffff';
    ctx.translate(ctx.lineWidth / 2, ctx.lineWidth / 2);
    ctx.scale((S - ctx.lineWidth) / S, (S - ctx.lineWidth) / S);
    shapePath(ctx, opts.shape, S);
    ctx.stroke();
    ctx.restore();
  }
  return out;
}

function lighten(hex, d) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(v + d * 255)));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

// Thu nhỏ nhiều bước (mỗi bước ≤ 2 lần) cho ảnh nhỏ sắc nét, không răng cưa.
export function downscale(src, size) {
  let cur = src;
  while (cur.width / 2 > size) {
    const c = mk(Math.round(cur.width / 2), Math.round(cur.height / 2));
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
    x.drawImage(cur, 0, 0, c.width, c.height);
    cur = c;
  }
  const c = mk(size, size);
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
  x.drawImage(cur, 0, 0, size, size);
  return c;
}

// ---------------------------------------------------------------- ZIP (lưu nguyên, không nén: PNG đã nén sẵn)
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

export async function makeZip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let off = 0;
  const now = new Date();
  const dosT = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosD = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer());
    const name = enc.encode(f.name);
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosT, true); lh.setUint16(12, dosD, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(lh.buffer, name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true); ch.setUint16(12, dosT, true); ch.setUint16(14, dosD, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
    ch.setUint32(42, off, true);
    central.push(ch.buffer, name);
    off += 30 + name.length + data.length;
  }
  const csize = central.reduce((s, p) => s + (p.byteLength ?? p.length), 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, csize, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}
