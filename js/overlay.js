// LumiPix — vẽ lớp phủ phân tích lên ảnh gốc.
import { OffscreenCanvasOr } from './util.js';

export const LAYERS = [
  ['thirds', 'Lưới 1/3'],
  ['subject', 'Chủ thể'],
  ['crop', 'Khung cắt gợi ý'],
  ['horizon', 'Đường chân trời'],
  ['faces', 'Khuôn mặt'],
  ['clipping', 'Cháy sáng / mất chi tiết tối'],
  ['zones', 'Bản đồ sáng theo vùng'],
  ['regions', 'Da / trời / cây'],
  ['sharpness', 'Bản đồ độ nét'],
];

// Tạo các ảnh mặt nạ một lần cho mỗi ảnh (dùng lại khi bật/tắt lớp).
export function buildMasks(A, big) {
  const m = {};
  // Cháy sáng (đỏ) và mất chi tiết tối (xanh)
  {
    const w = big.width, h = big.height, d = big.data;
    const c = new OffscreenCanvasOr(w, h), ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      const j = i * 4, r = d[j], g = d[j + 1], b = d[j + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mx >= 254) { img.data[j] = 255; img.data[j + 1] = 30; img.data[j + 2] = 60; img.data[j + 3] = 200; }
      else if (mx <= 6 && mn <= 2) { img.data[j] = 30; img.data[j + 1] = 120; img.data[j + 2] = 255; img.data[j + 3] = 200; }
    }
    ctx.putImageData(img, 0, 0);
    m.clipping = c;
  }
  if (A._maps) {
    const { w, h, skin, sky, veg } = A._maps;
    const c = new OffscreenCanvasOr(w, h), ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      const j = i * 4;
      if (skin[i]) { img.data[j] = 255; img.data[j + 1] = 150; img.data[j + 2] = 90; img.data[j + 3] = 150; }
      else if (sky[i]) { img.data[j] = 60; img.data[j + 1] = 150; img.data[j + 2] = 255; img.data[j + 3] = 140; }
      else if (veg[i]) { img.data[j] = 60; img.data[j + 1] = 220; img.data[j + 2] = 80; img.data[j + 3] = 140; }
    }
    ctx.putImageData(img, 0, 0);
    m.regions = c;
  }
  {
    const g = A.sharpness.grid;
    const c = new OffscreenCanvasOr(g.w, g.h), ctx = c.getContext('2d');
    const img = ctx.createImageData(g.w, g.h);
    const mx = Math.max(1, ...g.values);
    g.values.forEach((v, i) => {
      const t = Math.sqrt(v / mx);
      const j = i * 4;
      img.data[j] = 255 * (1 - t); img.data[j + 1] = 220 * t; img.data[j + 2] = 40; img.data[j + 3] = 120;
    });
    ctx.putImageData(img, 0, 0);
    m.sharpness = c;
  }
  return m;
}

export function drawOverlay(canvas, A, masks, layers, cssW, cssH) {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
  canvas.style.width = cssW + 'px'; canvas.style.height = cssH + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  if (!A) return;
  const W = cssW, H = cssH;
  const X = (x) => x * W, Y = (y) => y * H;
  const label = (text, x, y, color = '#fff') => {
    ctx.font = '600 12px system-ui, sans-serif';
    const tw = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(0,0,0,.65)';
    ctx.fillRect(x - 3, y - 13, tw + 6, 17);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  };

  if (layers.clipping && masks.clipping) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(masks.clipping, 0, 0, W, H);
  }
  if (layers.regions && masks.regions) {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(masks.regions, 0, 0, W, H);
  }
  if (layers.sharpness && masks.sharpness) {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(masks.sharpness, 0, 0, W, H);
  }
  if (layers.zones) {
    const g = A.zones.grid3;
    ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1;
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const v = g[r * 3 + c];
      ctx.strokeRect(X(c / 3), Y(r / 3), W / 3, H / 3);
      label(`${Math.round(v * 100)}% · ${A.zones.labels3[r * 3 + c]}`, X(c / 3) + 8, Y(r / 3) + 20, v > 0.88 || v < 0.12 ? '#ffb020' : '#fff');
    }
  }
  if (layers.thirds) {
    ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1;
    ctx.setLineDash([6, 5]);
    for (const t of [1 / 3, 2 / 3]) {
      ctx.beginPath(); ctx.moveTo(X(t), 0); ctx.lineTo(X(t), H); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, Y(t)); ctx.lineTo(W, Y(t)); ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  if (layers.horizon && A.horizon && A.horizon.confidence > 0.15) {
    const l = A.horizon.line;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
    ctx.strokeStyle = '#ffd400'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(X(l.x1), Y(l.y1)); ctx.lineTo(X(l.x2), Y(l.y2)); ctx.stroke();
    ctx.restore();
    const mx = Math.min(W - 160, Math.max(8, X((l.x1 + l.x2) / 2)));
    const my = Math.min(H - 8, Math.max(20, Y((l.y1 + l.y2) / 2) - 8));
    label(`Nghiêng ${A.horizon.tiltDeg.toFixed(1).replace('.', ',')}°`, mx, my, '#ffd400');
  }
  if (layers.crop && A.cropSuggestion && A.cropSuggestion.worthIt) {
    const c = A.cropSuggestion;
    ctx.fillStyle = 'rgba(0,0,0,.45)';
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.rect(X(c.x), Y(c.y), X(c.w), Y(c.h));
    ctx.fill('evenodd');
    ctx.strokeStyle = '#38e1ff'; ctx.lineWidth = 2;
    ctx.strokeRect(X(c.x), Y(c.y), X(c.w), Y(c.h));
    label('Khung cắt gợi ý', X(c.x) + 6, Y(c.y) + 18, '#38e1ff');
  }
  if (layers.subject && A.subject) {
    const s = A.subject, b = s.box;
    ctx.strokeStyle = '#ff5ccd'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]);
    ctx.strokeRect(X(b.x), Y(b.y), X(b.w), Y(b.h));
    ctx.setLineDash([]);
    ctx.fillStyle = '#ff5ccd';
    ctx.beginPath(); ctx.arc(X(s.x), Y(s.y), 7, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
    label('Chủ thể', X(s.x) + 10, Y(s.y) - 8, '#ff9ae2');
  }
  if (layers.faces && A.faces) {
    A.faces.forEach((f, k) => {
      const b = f.box;
      ctx.strokeStyle = '#4dff88'; ctx.lineWidth = 2;
      ctx.strokeRect(X(b.x), Y(b.y), X(b.w), Y(b.h));
      ctx.fillStyle = 'rgba(77,255,136,.85)';
      const step = W * b.w > 140 ? 1 : 3;
      for (let i = 0; i < f.landmarks.length; i += step) {
        const p = f.landmarks[i];
        ctx.fillRect(X(p[0]) - 0.75, Y(p[1]) - 0.75, 1.5, 1.5);
      }
      const extra = f.eyesClosed ? ' · nhắm mắt' : '';
      label(`Mặt ${k + 1} · sáng ${Math.round(f.luma * 100)}%${extra}`, X(b.x), Y(b.y) - 6, '#4dff88');
    });
  }
}
