// LumiPix — phân tích ảnh. Chỉ đo đạc, không phán xét (phán xét nằm ở issues.js).
// Đầu vào: big (ImageData, cạnh dài ≤ 1024), small (ImageData, cạnh dài ≤ 320),
//          native (ImageData, vùng cắt ở độ phân giải gốc để đo nhiễu), faces (từ face.js).
import {
  clamp, smoothstep, SRGB_TO_LIN, linToOklab, oklabToHex, boxBlur, percentileFromHist, round,
} from './util.js';
import { nameColor, castName, isWarmHue } from './colornames.js';

export const ANALYSIS_VERSION = '0.1';

export function analyzeImage({ big, small, native, faces = [], width, height, lite = false }) {
  const t0 = performance.now();
  const A = { version: ANALYSIS_VERSION };
  A.image = {
    width, height,
    megapixels: round((width * height) / 1e6, 1),
    aspect: round(width / height, 3),
    analyzedSize: [big.width, big.height],
  };

  const bw = big.width, bh = big.height, bd = big.data, bn = bw * bh;
  // ---- Độ sáng (luma) & histogram ----
  const gray = new Float32Array(bn);
  const hR = new Uint32Array(256), hG = new Uint32Array(256), hB = new Uint32Array(256), hL = new Uint32Array(256);
  let hiAny = 0, loAny = 0, sumLogY = 0, sumL = 0, sumL2 = 0;
  for (let i = 0, j = 0; i < bn; i++, j += 4) {
    const r = bd[j], g = bd[j + 1], b = bd[j + 2];
    const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    gray[i] = L;
    hR[r]++; hG[g]++; hB[b]++; hL[L + 0.5 | 0]++;
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    if (mx >= 254) hiAny++;
    if (mn <= 2 && mx <= 6) loAny++;
    const Y = 0.2126 * SRGB_TO_LIN[r] + 0.7152 * SRGB_TO_LIN[g] + 0.0722 * SRGB_TO_LIN[b];
    sumLogY += Math.log(Y + 1e-4);
    sumL += L; sumL2 += L * L;
  }
  A.histogram = { r: Array.from(hR), g: Array.from(hG), b: Array.from(hB), luma: Array.from(hL) };
  const P = (p) => percentileFromHist(hL, bn, p) / 255;
  const meanL = sumL / bn / 255;
  const stdL = Math.sqrt(Math.max(0, sumL2 / bn - (sumL / bn) ** 2)) / 255;
  let hiL = 0, loL = 0;
  for (let i = 250; i < 256; i++) hiL += hL[i];
  for (let i = 0; i <= 6; i++) loL += hL[i];

  A.exposure = {
    meanLuma: round(meanL, 3),
    medianLuma: round(P(0.5), 3),
    p05: round(P(0.05), 3),
    p95: round(P(0.95), 3),
    keyLinear: round(Math.exp(sumLogY / bn), 4),
  };
  A.clipping = {
    highlights: round(hiL / bn, 4),
    highlightsAnyChannel: round(hiAny / bn, 4),
    shadows: round(loL / bn, 4),
    shadowsAllChannels: round(loAny / bn, 4),
  };
  const lo = Math.max(P(0.005), 1 / 255), hi = Math.max(P(0.995), lo);
  const linLo = Math.max(srgbToLinF(lo), 1 / 2048), linHi = srgbToLinF(hi);
  A.dynamicRange = { stops: round(Math.log2(linHi / linLo), 1), p005: round(lo, 3), p995: round(hi, 3) };

  // ---- Tương phản tổng thể & cục bộ ----
  const rLocal = Math.max(2, Math.round(Math.max(bw, bh) / 60));
  const blurL = boxBlur(gray, bw, bh, rLocal);
  let localSum = 0;
  for (let i = 0; i < bn; i++) localSum += Math.abs(gray[i] - blurL[i]);
  A.contrast = {
    rms: round(stdL, 3),
    spread: round(P(0.98) - P(0.02), 3),
    local: round(localSum / bn / 255, 4),
  };

  // ---- Sobel (dùng cho nhiễu, chủ thể) ----
  const grad = sobelMag(gray, bw, bh);

  // ---- Độ nét (Laplacian) ----
  const sharp = sharpness(gray, bw, bh);
  // ---- Nhiễu ----
  const sigmaView = noiseSigma(gray, bw, bh, blurL);
  let sigmaNative = sigmaView, sigmaShadow = 0;
  if (native) {
    const ng = grayOf(native);
    const nb = boxBlur(ng, native.width, native.height, 3);
    sigmaNative = noiseSigma(ng, native.width, native.height, nb);
    sigmaShadow = noiseSigma(ng, native.width, native.height, nb, [8, 70]);
  } else {
    sigmaShadow = noiseSigma(gray, bw, bh, blurL, [8, 70]);
  }
  const lapCorr = Math.max(0, sharp.p90Block - 20 * sigmaView * sigmaView);
  A.sharpness = {
    laplacianVar: round(sharp.global, 1),
    p90Block: round(sharp.p90Block, 1),
    corrected: round(lapCorr, 1),
    grid: sharp.grid, // {w,h,values}
    level: lapCorr < 40 ? 'mờ' : lapCorr < 120 ? 'hơi mềm' : lapCorr < 400 ? 'nét' : 'rất nét',
  };
  A.noise = {
    sigmaView: round(sigmaView, 2),
    sigmaNative: round(sigmaNative, 2),
    sigmaShadows: round(sigmaShadow, 2),
    level: sigmaView < 1.2 && sigmaNative < 3 ? 'sạch' : sigmaView < 2.5 && sigmaNative < 6 ? 'nhẹ' : sigmaView < 5 ? 'rõ' : 'nặng',
  };

  // ---- Phần màu trên ảnh nhỏ ----
  const sw = small.width, sh = small.height, sd = small.data, sn = sw * sh;
  const labL = new Float32Array(sn), labA = new Float32Array(sn), labB = new Float32Array(sn);
  const lab = [0, 0, 0];
  let rgS = 0, ybS = 0, rg2 = 0, yb2 = 0, chromaSum = 0, satSum = 0;
  const chromaHist = new Uint32Array(100);
  let warm = 0, chromatic = 0;
  for (let i = 0, j = 0; i < sn; i++, j += 4) {
    const r = sd[j], g = sd[j + 1], b = sd[j + 2];
    const lr = SRGB_TO_LIN[r], lg = SRGB_TO_LIN[g], lb = SRGB_TO_LIN[b];
    linToOklab(lr, lg, lb, lab);
    labL[i] = lab[0]; labA[i] = lab[1]; labB[i] = lab[2];
    const C = Math.hypot(lab[1], lab[2]);
    chromaSum += C;
    chromaHist[Math.min(99, (C * 250) | 0)]++;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    satSum += mx > 0 ? (mx - mn) / mx : 0;
    const rg = r - g, yb = 0.5 * (r + g) - b;
    rgS += rg; ybS += yb; rg2 += rg * rg; yb2 += yb * yb;
    if (C > 0.04) {
      chromatic++;
      if (isWarmHue(Math.atan2(lab[2], lab[1]) * 180 / Math.PI)) warm++;
    }
  }
  const muRg = rgS / sn, muYb = ybS / sn;
  const sdRg = Math.sqrt(Math.max(0, rg2 / sn - muRg * muRg)), sdYb = Math.sqrt(Math.max(0, yb2 / sn - muYb * muYb));
  const colorfulness = Math.sqrt(sdRg ** 2 + sdYb ** 2) + 0.3 * Math.sqrt(muRg ** 2 + muYb ** 2);
  const meanChroma = chromaSum / sn;
  const p95Chroma = percentileFromHist(chromaHist, sn, 0.95) / 250;
  const isMono = meanChroma < 0.012 && p95Chroma < 0.035;
  A.color = {
    colorfulness: round(colorfulness, 1),
    level: colorfulness < 15 ? 'gần như không màu' : colorfulness < 33 ? 'nhạt' : colorfulness < 45 ? 'vừa phải'
      : colorfulness < 59 ? 'khá rực' : colorfulness < 82 ? 'rực rỡ' : 'cực rực',
    meanChroma: round(meanChroma, 4),
    p95Chroma: round(p95Chroma, 4),
    meanSaturation: round(satSum / sn, 3),
    isMonochrome: isMono,
    warmRatio: chromatic > 0 ? round(warm / chromatic, 2) : 0.5,
  };

  // ---- Bảng màu k-means (OKLab) ----
  A.palette = lite ? [] : palette(labL, labA, labB, sn);
  A.colorScheme = lite ? null : colorScheme(A.palette, isMono);

  // ---- Vùng da / trời / cây ----
  const sGray = new Float32Array(sn);
  for (let i = 0; i < sn; i++) sGray[i] = labL[i];
  const sGrad = sobelMag(sGray, sw, sh);
  const sTex = boxBlur(sGrad, sw, sh, 2);
  const masks = regions(sd, sw, sh, sTex);
  A.regions = { skin: round(masks.skinFrac, 3), sky: round(masks.skyFrac, 3), vegetation: round(masks.vegFrac, 3), warmSky: round(masks.warmSkyFrac, 3) };

  // ---- Cân bằng trắng (bỏ qua trời và cây vì chúng vốn có màu) ----
  let nR = 0, nG = 0, nB = 0, nW = 0, nA = 0, nBb = 0, nCount = 0, mR = 0, mG = 0, mB = 0, mCount = 0;
  for (let i = 0, j = 0; i < sn; i++, j += 4) {
    if (masks.sky[i] || masks.veg[i]) continue;
    const r = sd[j], g = sd[j + 1], b = sd[j + 2];
    const mx = Math.max(r, g, b);
    if (labL[i] <= 0.25 || labL[i] >= 0.97 || mx >= 250) continue;
    const lr = SRGB_TO_LIN[r], lg = SRGB_TO_LIN[g], lb = SRGB_TO_LIN[b];
    mR += lr; mG += lg; mB += lb; mCount++;
    const C = Math.hypot(labA[i], labB[i]);
    if (C < 0.06) {
      const w = 1 - C / 0.06;
      nR += lr * w; nG += lg * w; nB += lb * w; nA += labA[i] * w; nBb += labB[i] * w; nW += w; nCount++;
    }
  }
  const neutralFrac = nCount / sn;
  let gains = [1, 1, 1], castA = 0, castB = 0, method = 'không đủ dữ liệu', confidence = 0;
  if (nW > 0 && neutralFrac > 0.03) {
    gains = [nG / nR, 1, nG / nB];
    castA = nA / nW; castB = nBb / nW; method = 'điểm gần trung tính';
    confidence = clamp(neutralFrac / 0.15, 0.3, 1);
  } else if (mCount > sn * 0.1) {
    gains = [mG / mR, 1, mG / mB];
    // ám màu theo gray-world (kém tin cậy)
    const gw = linToOklab(mR / mCount, mG / mCount, mB / mCount);
    castA = gw[1]; castB = gw[2]; method = 'trung bình xám (gray-world)';
    confidence = 0.3;
  }
  gains = gains.map((g) => clamp(g, 0.55, 1.8));
  const kY = 1 / (0.2126 * gains[0] + 0.7152 * gains[1] + 0.0722 * gains[2]);
  gains = gains.map((g) => round(g * kY, 4));
  const castStrength = Math.hypot(castA, castB);
  const castHue = (Math.atan2(castB, castA) * 180 / Math.PI + 360) % 360;
  A.whiteBalance = {
    castA: round(castA, 4), castB: round(castB, 4),
    castStrength: round(castStrength, 4),
    castHue: round(castHue, 0),
    castName: castStrength < 0.008 ? 'trung tính' : castName(castHue),
    neutralFraction: round(neutralFrac, 3),
    method, confidence: round(confidence, 2),
    gainsSuggested: gains,
    feel: castB > 0.012 ? 'ấm' : castB < -0.012 ? 'lạnh' : 'trung tính',
  };


  // ---- Bản đồ sáng theo vùng ----
  A.zones = zoneMap(gray, bw, bh);

  // ---- Khuôn mặt (đo độ sáng/độ nét trên ảnh lớn) ----
  A.faces = faces.map((f) => faceMetrics(f, gray, bw, bh));

  if (!lite) {
    // ---- Độ nghiêng chân trời ----
    A.horizon = horizon(gray, bw, bh);
    // ---- Chủ thể & gợi ý cắt ----
    const sal = saliency(labL, labA, labB, sw, sh, sTex, masks.skin, sharp.grid, A.faces);
    A.subject = sal.subject;
    A.cropSuggestion = cropSuggest(sal.map, sw, sh, A.subject, width / height, A.faces);
    // ---- Ngược sáng ----
    A.backlight = backlight(gray, bw, bh, A.subject, A.faces, A.clipping);
    // ---- Đoán loại ảnh ----
    A.sceneType = guessScene(A);
    A._maps = { skin: masks.skin, sky: masks.sky, veg: masks.veg, w: sw, h: sh, saliency: sal.map };
  }
  A.timingMs = Math.round(performance.now() - t0);
  return A;
}

function srgbToLinF(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }

function grayOf(img) {
  const n = img.width * img.height, d = img.data, g = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = 0.2126 * d[j] + 0.7152 * d[j + 1] + 0.0722 * d[j + 2];
  return g;
}

function sobelMag(g, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
      const gy = g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
      out[i] = Math.hypot(gx, gy);
    }
  }
  return out;
}

function sharpness(g, w, h) {
  const bs = Math.max(24, Math.round(Math.max(w, h) / 16));
  const gw = Math.ceil(w / bs), gh = Math.ceil(h / bs);
  const s1 = new Float64Array(gw * gh), s2 = new Float64Array(gw * gh), cnt = new Uint32Array(gw * gh);
  let a1 = 0, a2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) {
    const by = (y / bs) | 0;
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = g[i - 1] + g[i + 1] + g[i - w] + g[i + w] - 4 * g[i];
      const k = by * gw + ((x / bs) | 0);
      s1[k] += lap; s2[k] += lap * lap; cnt[k]++;
      a1 += lap; a2 += lap * lap; n++;
    }
  }
  const values = [];
  for (let k = 0; k < gw * gh; k++) {
    const c = Math.max(1, cnt[k]);
    values.push(round(Math.max(0, s2[k] / c - (s1[k] / c) ** 2), 1));
  }
  const sorted = values.filter((v, k) => cnt[k] > bs * bs * 0.3).sort((a, b) => a - b);
  const p90 = sorted.length ? sorted[Math.floor(sorted.length * 0.9)] : 0;
  return { global: a2 / n - (a1 / n) ** 2, p90Block: p90, grid: { w: gw, h: gh, values } };
}

// Ước lượng nhiễu theo Immerkær (1996) trên từng khối 16×16, lấy phân vị 25% của các khối
// (khối phẳng nhất) để vân/chi tiết thật của ảnh không bị tính nhầm là nhiễu.
function noiseSigma(g, w, h, blur, range = [6, 249]) {
  const B = 16;
  const sig = [];
  for (let by = 1; by + B < h - 1; by += B) {
    for (let bx = 1; bx + B < w - 1; bx += B) {
      let sum = 0, cnt = 0;
      for (let y = by; y < by + B; y++) {
        for (let x = bx; x < bx + B; x++) {
          const i = y * w + x;
          const v = g[i];
          if (v < range[0] || v > range[1]) continue;
          const c = g[i - w - 1] - 2 * g[i - w] + g[i - w + 1] - 2 * g[i - 1] + 4 * v - 2 * g[i + 1]
            + g[i + w - 1] - 2 * g[i + w] + g[i + w + 1];
          sum += Math.abs(c); cnt++;
        }
      }
      if (cnt > B * B * 0.7) sig.push(Math.sqrt(Math.PI / 2) * (sum / cnt) / 6);
    }
  }
  if (sig.length < 4) return 0;
  sig.sort((a, b) => a - b);
  return sig[Math.floor(sig.length * 0.25)];
}

function palette(L, a, b, n) {
  const K = 8, ITER = 14;
  const step = Math.max(1, Math.floor(n / 6000));
  const idx = [];
  for (let i = 0; i < n; i += step) idx.push(i);
  const m = idx.length;
  // k-means++ khởi tạo (giả ngẫu nhiên có hạt giống để kết quả ổn định)
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const C = [];
  const pick = idx[Math.floor(rnd() * m)];
  C.push([L[pick], a[pick], b[pick]]);
  const d2 = new Float64Array(m).fill(Infinity);
  while (C.length < K) {
    const c = C[C.length - 1];
    let tot = 0;
    for (let t = 0; t < m; t++) {
      const i = idx[t];
      const d = (L[i] - c[0]) ** 2 + (a[i] - c[1]) ** 2 + (b[i] - c[2]) ** 2;
      if (d < d2[t]) d2[t] = d;
      tot += d2[t];
    }
    let r = rnd() * tot, t = 0;
    for (; t < m - 1; t++) { r -= d2[t]; if (r <= 0) break; }
    const i = idx[t];
    C.push([L[i], a[i], b[i]]);
  }
  const assign = new Int32Array(m);
  for (let it = 0; it < ITER; it++) {
    const acc = C.map(() => [0, 0, 0, 0]);
    for (let t = 0; t < m; t++) {
      const i = idx[t];
      let bk = 0, bd = Infinity;
      for (let k = 0; k < C.length; k++) {
        const d = (L[i] - C[k][0]) ** 2 + (a[i] - C[k][1]) ** 2 + (b[i] - C[k][2]) ** 2;
        if (d < bd) { bd = d; bk = k; }
      }
      assign[t] = bk;
      acc[bk][0] += L[i]; acc[bk][1] += a[i]; acc[bk][2] += b[i]; acc[bk][3]++;
    }
    for (let k = 0; k < C.length; k++) if (acc[k][3]) C[k] = [acc[k][0] / acc[k][3], acc[k][1] / acc[k][3], acc[k][2] / acc[k][3]];
  }
  // Đếm tỉ lệ trên toàn ảnh nhỏ
  let clusters = C.map((c) => ({ c, n: 0 }));
  const recount = () => {
    clusters.forEach((q) => { q.n = 0; q.s = [0, 0, 0]; });
    for (let i = 0; i < n; i++) {
      let bk = 0, bd = Infinity;
      for (let k = 0; k < clusters.length; k++) {
        const c = clusters[k].c;
        const d = (L[i] - c[0]) ** 2 + (a[i] - c[1]) ** 2 + (b[i] - c[2]) ** 2;
        if (d < bd) { bd = d; bk = k; }
      }
      const q = clusters[bk];
      q.n++; q.s[0] += L[i]; q.s[1] += a[i]; q.s[2] += b[i];
    }
    clusters.forEach((q) => { if (q.n) q.c = [q.s[0] / q.n, q.s[1] / q.n, q.s[2] / q.n]; });
  };
  recount();
  // Gộp cụm gần nhau và bỏ cụm quá nhỏ
  let changed = true;
  while (changed) {
    changed = false;
    clusters = clusters.filter((q) => q.n > 0);
    outer: for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const p = clusters[i].c, q = clusters[j].c;
        if (Math.sqrt((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2) < 0.055) {
          clusters.splice(j, 1); changed = true; break outer;
        }
      }
    }
    if (changed) recount();
  }
  const small = clusters.filter((q) => q.n / n < 0.015);
  if (small.length && small.length < clusters.length) {
    clusters = clusters.filter((q) => q.n / n >= 0.015);
    recount();
  }
  const out = clusters
    .sort((p, q) => q.n - p.n)
    .slice(0, 7)
    .map((q) => {
      const [l, aa, bb] = q.c;
      const chroma = Math.hypot(aa, bb);
      return {
        hex: oklabToHex(l, aa, bb),
        name: nameColor(l, aa, bb),
        pct: round(q.n / n, 3),
        oklab: [round(l, 3), round(aa, 3), round(bb, 3)],
        chroma: round(chroma, 3),
        hue: round((Math.atan2(bb, aa) * 180 / Math.PI + 360) % 360, 0),
      };
    });
  const byName = {};
  out.forEach((p) => (byName[p.name] = byName[p.name] || []).push(p));
  for (const list of Object.values(byName)) {
    if (list.length < 2) continue;
    list.sort((a, b) => b.oklab[0] - a.oklab[0]);
    list.forEach((p, k) => { p.name += k === 0 ? ' (sáng)' : k === list.length - 1 ? ' (đậm)' : ' (vừa)'; });
  }
  return out;
}

function hueDiff(a, b) { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }

function colorScheme(pal, isMono) {
  if (isMono) return { type: 'monochrome', label: 'Đen trắng / đơn sắc trung tính', detail: 'Ảnh gần như không có màu.' };
  const chroma = pal.filter((p) => p.chroma > 0.045 && p.pct > 0.03);
  if (chroma.length === 0) return { type: 'neutral', label: 'Trung tính', detail: 'Chủ yếu là màu xám, be, trắng, đen; màu nhấn rất ít.' };
  // Gom các màu theo góc màu (cách nhau < 35°)
  const groups = [];
  for (const p of chroma.sort((x, y) => y.pct - x.pct)) {
    const g = groups.find((q) => hueDiff(q.hue, p.hue) < 35);
    if (g) g.pct += p.pct; else groups.push({ hue: p.hue, pct: p.pct });
  }
  const spread = Math.max(0, ...chroma.flatMap((p) => chroma.map((q) => hueDiff(p.hue, q.hue))));
  let type, label, detail;
  if (groups.length === 1) {
    type = 'monochromatic'; label = 'Đơn sắc';
    detail = 'Các màu có cùng một sắc độ, khác nhau ở độ sáng/độ đậm.';
  } else if (spread <= 75) {
    type = 'analogous'; label = 'Tương đồng';
    detail = 'Các màu nằm cạnh nhau trên vòng màu, tạo cảm giác hài hòa.';
  } else if (groups.length === 2 && hueDiff(groups[0].hue, groups[1].hue) > 145) {
    type = 'complementary'; label = 'Bổ túc';
    detail = 'Hai nhóm màu đối diện nhau trên vòng màu, tương phản mạnh.';
  } else if (groups.length >= 3) {
    const g = groups.slice(0, 3).map((q) => q.hue).sort((x, y) => x - y);
    const d1 = g[1] - g[0], d2 = g[2] - g[1], d3 = 360 - g[2] + g[0];
    const isTriad = [d1, d2, d3].every((d) => d > 85 && d < 155);
    const comp = groups.slice(1).some((q) => hueDiff(q.hue, groups[0].hue) > 145);
    if (isTriad) { type = 'triadic'; label = 'Bộ ba'; detail = 'Ba nhóm màu cách đều nhau trên vòng màu.'; }
    else if (comp) { type = 'split'; label = 'Bổ túc xen kẽ'; detail = 'Một màu chính và các màu gần với màu đối diện của nó.'; }
    else { type = 'multi'; label = 'Đa sắc'; detail = 'Nhiều nhóm màu khác nhau.'; }
  } else {
    type = 'contrast'; label = 'Tương phản màu';
    detail = 'Hai nhóm màu cách nhau khá xa trên vòng màu.';
  }
  return { type, label, detail, groups: groups.map((g) => ({ hue: g.hue, pct: round(g.pct, 3) })) };
}

function regions(d, w, h, tex) {
  const n = w * h;
  const skin = new Uint8Array(n), sky = new Uint8Array(n), veg = new Uint8Array(n);
  let ns = 0, nk = 0, nv = 0, nws = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, j = i * 4;
      const r = d[j], g = d[j + 1], b = d[j + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const v = mx / 255, s = mx ? (mx - mn) / mx : 0;
      let hue = 0;
      if (mx !== mn) {
        if (mx === r) hue = 60 * (((g - b) / (mx - mn)) % 6);
        else if (mx === g) hue = 60 * ((b - r) / (mx - mn) + 2);
        else hue = 60 * ((r - g) / (mx - mn) + 4);
        if (hue < 0) hue += 360;
      }
      // Da: luật Kovac + YCbCr
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      if (r > 95 && g > 40 && b > 20 && mx - mn > 15 && r - g > 12 && r > b && cr > 135 && cr < 180 && cb > 80 && cb < 130) {
        skin[i] = 1; ns++;
      }
      const yf = y / h, lowTex = tex[i] < 0.06;
      // Trời: xanh (hoặc trắng đục khi trời âm u) ở nửa trên, ít chi tiết
      if (yf < 0.75 && lowTex && ((hue >= 185 && hue <= 255 && s > 0.12 && v > 0.42 && b > r) ||
          (yf < 0.45 && v > 0.86 && s < 0.12))) {
        sky[i] = 1; nk++;
      } else if (yf < 0.5 && tex[i] < 0.04 && (hue < 55 || hue > 330) && s > 0.25 && v > 0.55) {
        // trời lúc hoàng hôn: cam/hồng, sáng, rất mịn, ở nửa trên
        sky[i] = 1; nk++; nws++;
      }
      // Cây: xanh lá / vàng xanh, đủ độ bão hòa
      if (hue >= 62 && hue <= 165 && s > 0.2 && v > 0.1 && g >= r * 0.95) { veg[i] = 1; nv++; }
    }
  }
  return { skin, sky, veg, skinFrac: ns / n, skyFrac: nk / n, vegFrac: nv / n, warmSkyFrac: nws / n };
}

function zoneMap(g, w, h) {
  const grid = (cols, rows) => {
    const s = new Float64Array(cols * rows), c = new Uint32Array(cols * rows);
    for (let y = 0; y < h; y++) {
      const ry = Math.min(rows - 1, (y * rows / h) | 0);
      for (let x = 0; x < w; x++) {
        const k = ry * cols + Math.min(cols - 1, (x * cols / w) | 0);
        s[k] += g[y * w + x]; c[k]++;
      }
    }
    return Array.from(s, (v, k) => round(v / Math.max(1, c[k]) / 255, 3));
  };
  const g3 = grid(3, 3);
  const label = (v) => (v < 0.12 ? 'rất tối' : v < 0.3 ? 'tối' : v < 0.65 ? 'vừa' : v < 0.88 ? 'sáng' : 'rất sáng');
  return {
    grid3: g3,
    labels3: g3.map(label),
    grid8: grid(8, 8),
    topBottom: round((g3[0] + g3[1] + g3[2] - g3[6] - g3[7] - g3[8]) / 3, 3),
    leftRight: round((g3[0] + g3[3] + g3[6] - g3[2] - g3[5] - g3[8]) / 3, 3),
  };
}

function faceMetrics(f, g, w, h) {
  const bx = f.box;
  const x0 = clamp(Math.floor((bx.x + bx.w * 0.2) * w), 0, w - 1), x1 = clamp(Math.ceil((bx.x + bx.w * 0.8) * w), 1, w);
  const y0 = clamp(Math.floor((bx.y + bx.h * 0.2) * h), 0, h - 1), y1 = clamp(Math.ceil((bx.y + bx.h * 0.8) * h), 1, h);
  let s = 0, n = 0, l1 = 0, l2 = 0, ln = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * w + x;
    s += g[i]; n++;
    if (x > 0 && y > 0 && x < w - 1 && y < h - 1) {
      const lap = g[i - 1] + g[i + 1] + g[i - w] + g[i + w] - 4 * g[i];
      l1 += lap; l2 += lap * lap; ln++;
    }
  }
  const faceSizePx = Math.max(1, (x1 - x0));
  return {
    ...f,
    luma: round(n ? s / n / 255 : 0, 3),
    sharpness: round(ln ? l2 / ln - (l1 / ln) ** 2 : 0, 1),
    sizeOnAnalysis: faceSizePx,
  };
}

// Biến đổi Hough giới hạn cho các đường gần ngang và gần dọc.
function horizon(gFull, wFull, hFull) {
  // giảm còn ~512 cạnh dài
  let g = gFull, w = wFull, h = hFull;
  if (Math.max(w, h) > 640) {
    const nw = w >> 1, nh = h >> 1, out = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      const i = 2 * y * w + 2 * x;
      out[y * nw + x] = 0.25 * (g[i] + g[i + 1] + g[i + w] + g[i + w + 1]);
    }
    g = out; w = nw; h = nh;
  }
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h), mag = new Float32Array(w * h);
  const hist = new Uint32Array(1024);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const a = g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
    const b = g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
    gx[i] = a; gy[i] = b;
    const m = Math.hypot(a, b);
    mag[i] = m; hist[Math.min(1023, m | 0)]++;
  }
  const thr = Math.max(40, percentileFromHist(hist, w * h, 0.9));
  const pts = [];
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x;
    if (mag[i] < thr) continue;
    // hướng đường = hướng gradient + 90°, quy về [-90, 90)
    let dir = Math.atan2(gy[i], gx[i]) * 180 / Math.PI + 90;
    while (dir >= 90) dir -= 180;
    while (dir < -90) dir += 180;
    pts.push(x, y, dir);
  }
  const RANGE = 20, STEP = 0.25, NA = Math.round((2 * RANGE) / STEP) + 1, TOL = 10;
  const diag = Math.ceil(Math.hypot(w, h));
  const NR = 2 * diag + 1;
  const run = (base) => {
    const acc = new Uint16Array(NA * NR);
    for (let p = 0; p < pts.length; p += 3) {
      const x = pts[p], y = pts[p + 1];
      let dd = pts[p + 2] - base;
      while (dd >= 90) dd -= 180;
      while (dd < -90) dd += 180;
      if (Math.abs(dd) > RANGE + TOL) continue;
      const lo = Math.max(0, Math.ceil((dd - TOL + RANGE) / STEP)), hi = Math.min(NA - 1, Math.floor((dd + TOL + RANGE) / STEP));
      for (let k = lo; k <= hi; k++) {
        const ang = (base + k * STEP - RANGE) * Math.PI / 180;
        const rho = Math.round(-x * Math.sin(ang) + y * Math.cos(ang)) + diag;
        acc[k * NR + rho]++;
      }
    }
    let best = 0, bk = 0, br = 0;
    const perAngle = new Float32Array(NA);
    for (let k = 0; k < NA; k++) {
      let m = 0, mr = 0;
      for (let r = 0; r < NR; r++) {
        // làm mượt nhẹ theo rho để đường dày 2px vẫn được tính đủ
        const v = acc[k * NR + r] + (r + 1 < NR ? acc[k * NR + r + 1] : 0);
        if (v > m) { m = v; mr = r; }
      }
      perAngle[k] = m;
      if (m > best) { best = m; bk = k; br = mr; }
    }
    // tinh chỉnh dưới bước bằng parabol
    let off = 0;
    if (bk > 0 && bk < NA - 1) {
      const a = perAngle[bk - 1], b = perAngle[bk], c = perAngle[bk + 1];
      const den = a - 2 * b + c;
      if (den < 0) off = clamp(0.5 * (a - c) / den, -0.5, 0.5);
    }
    const angle = (bk + off) * STEP - RANGE;
    return { votes: best, angle, rho: br - diag, base };
  };
  const hz = run(0), vt = run(90);
  const hzConf = clamp((hz.votes / w - 0.18) / 0.35, 0, 1);
  const vtConf = clamp((vt.votes / h - 0.25) / 0.4, 0, 1) * 0.8;
  const useH = hzConf >= vtConf;
  const sel = useH ? hz : vt;
  const conf = useH ? hzConf : vtConf;
  const ang = sel.angle;
  // đoạn thẳng tìm được (chuẩn hóa) để vẽ lớp phủ
  const a = (sel.base + ang) * Math.PI / 180;
  const dx = Math.cos(a), dy = Math.sin(a), nx = -Math.sin(a), ny = Math.cos(a);
  const cx = nx * sel.rho, cy = ny * sel.rho;
  const L = Math.hypot(w, h);
  const line = {
    x1: round((cx - dx * L) / w, 4), y1: round((cy - dy * L) / h, 4),
    x2: round((cx + dx * L) / w, 4), y2: round((cy + dy * L) / h, 4),
  };
  return {
    tiltDeg: round(ang, 2),
    confidence: round(conf, 2),
    reference: useH ? 'đường ngang (chân trời)' : 'đường dọc',
    line,
  };
}

function saliency(L, A, B, w, h, tex, skin, sharpGrid, faces) {
  const n = w * h;
  let mL = 0, mA = 0, mB = 0;
  for (let i = 0; i < n; i++) { mL += L[i]; mA += A[i]; mB += B[i]; }
  mL /= n; mA /= n; mB /= n;
  const bL = boxBlur(L, w, h, 1), bA = boxBlur(A, w, h, 1), bB = boxBlur(B, w, h, 1);
  const ft = new Float32Array(n);
  let ftMax = 1e-6, texMax = 1e-6;
  for (let i = 0; i < n; i++) {
    ft[i] = Math.sqrt((bL[i] - mL) ** 2 + 2 * (bA[i] - mA) ** 2 + 2 * (bB[i] - mB) ** 2);
    if (ft[i] > ftMax) ftMax = ft[i];
    if (tex[i] > texMax) texMax = tex[i];
  }
  const tex2 = boxBlur(tex, w, h, 3);
  let t2Max = 1e-6;
  for (let i = 0; i < n; i++) if (tex2[i] > t2Max) t2Max = tex2[i];
  const sv = sharpGrid.values, sgMax = Math.max(1e-6, ...sv);
  const S = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const cx = (x + 0.5) / w - 0.5, cy = (y + 0.5) / h - 0.5;
    const center = Math.exp(-(cx * cx + cy * cy) / (2 * 0.28 * 0.28));
    const gk = Math.min(sharpGrid.h - 1, (y / h * sharpGrid.h) | 0) * sharpGrid.w + Math.min(sharpGrid.w - 1, (x / w * sharpGrid.w) | 0);
    const focus = Math.sqrt(sv[gk] / sgMax);
    let s = 0.45 * ft[i] / ftMax + 0.2 * tex2[i] / t2Max + 0.12 * skin[i] + 0.15 * focus;
    s *= 0.55 + 0.45 * center;
    S[i] = s;
  }
  for (const f of faces) {
    const b = f.box;
    for (let y = Math.max(0, Math.floor(b.y * h)); y < Math.min(h, Math.ceil((b.y + b.h) * h)); y++)
      for (let x = Math.max(0, Math.floor(b.x * w)); x < Math.min(w, Math.ceil((b.x + b.w) * w)); x++) S[y * w + x] += 1;
  }
  // chủ thể = trọng tâm của 12% điểm nổi bật nhất
  const sorted = Float32Array.from(S).sort();
  const thr = sorted[Math.floor(n * 0.88)];
  let sx = 0, sy = 0, sw = 0;
  const xs = [], ys = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = S[y * w + x];
    if (v >= thr) { const wt = v - thr + 1e-3; sx += x * wt; sy += y * wt; sw += wt; xs.push(x); ys.push(y); }
  }
  xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
  const q = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
  let subject = {
    x: round((sx / sw + 0.5) / w, 3), y: round((sy / sw + 0.5) / h, 3),
    box: {
      x: round(q(xs, 0.05) / w, 3), y: round(q(ys, 0.05) / h, 3),
      w: round((q(xs, 0.95) - q(xs, 0.05) + 1) / w, 3), h: round((q(ys, 0.95) - q(ys, 0.05) + 1) / h, 3),
    },
    source: 'độ nổi bật (màu, chi tiết, vùng nét)',
  };
  if (faces.length) {
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0, ex = 0, ey = 0;
    for (const f of faces) {
      x0 = Math.min(x0, f.box.x); y0 = Math.min(y0, f.box.y);
      x1 = Math.max(x1, f.box.x + f.box.w); y1 = Math.max(y1, f.box.y + f.box.h);
      ex += f.eyeCenter ? f.eyeCenter.x : f.box.x + f.box.w / 2;
      ey += f.eyeCenter ? f.eyeCenter.y : f.box.y + f.box.h * 0.4;
    }
    subject = {
      x: round(ex / faces.length, 3), y: round(ey / faces.length, 3),
      box: { x: round(x0, 3), y: round(y0, 3), w: round(x1 - x0, 3), h: round(y1 - y0, 3) },
      source: faces.length > 1 ? 'nhóm khuôn mặt (tầm mắt)' : 'khuôn mặt (tầm mắt)',
    };
  }
  subject.thirdsDistance = round(thirdsDist(subject.x, subject.y), 3);
  return { subject, map: S };
}

function thirdsDist(x, y) {
  let d = Infinity;
  for (const px of [1 / 3, 2 / 3]) for (const py of [1 / 3, 2 / 3]) d = Math.min(d, Math.hypot(x - px, y - py));
  return d;
}

function cropSuggest(S, w, h, subject, aspect, faces) {
  let total = 0;
  for (let i = 0; i < S.length; i++) total += S[i];
  // tích phân 2D để tính tổng nhanh
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += S[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  }
  const sum = (x0, y0, x1, y1) => {
    const a = (v, lim) => clamp(Math.round(v), 0, lim);
    const X0 = a(x0 * w, w), X1 = a(x1 * w, w), Y0 = a(y0 * h, h), Y1 = a(y1 * h, h);
    return I[Y1 * (w + 1) + X1] - I[Y0 * (w + 1) + X1] - I[Y1 * (w + 1) + X0] + I[Y0 * (w + 1) + X0];
  };
  const sb = subject.box;
  const score = (x, y, s) => {
    const px = (subject.x - x) / s, py = (subject.y - y) / s;
    const d = thirdsDist(px, py);
    const T = Math.exp(-(d * d) / (2 * 0.075 * 0.075));
    const cov = sum(x, y, x + s, y + s) / total;
    // không được cắt vào chủ thể (đặc biệt khuôn mặt)
    const m = faces.length ? 0.03 : 0.0;
    const inside = sb.x - m >= x && sb.y - m >= y && sb.x + sb.w + m <= x + s && sb.y + sb.h + m <= y + s;
    const pen = inside ? 0 : faces.length ? 1 : 0.25;
    return 0.5 * T + 0.38 * cov + 0.12 * s - pen;
  };
  const base = score(0, 0, 1);
  let best = { x: 0, y: 0, s: 1, v: base };
  for (const s of [0.94, 0.88, 0.82, 0.76, 0.7]) {
    for (let x = 0; x <= 1 - s + 1e-6; x += 0.01) {
      for (let y = 0; y <= 1 - s + 1e-6; y += 0.01) {
        const v = score(x, y, s);
        if (v > best.v) best = { x, y, s, v };
      }
    }
  }
  const gain = best.v - base;
  return {
    x: round(best.x, 3), y: round(best.y, 3), w: round(best.s, 3), h: round(best.s, 3),
    keepsAspect: true, aspect: round(aspect, 3),
    gain: round(gain, 3),
    worthIt: gain > 0.08 && best.s < 1,
    subjectInCrop: { x: round((subject.x - best.x) / best.s, 3), y: round((subject.y - best.y) / best.s, 3) },
  };
}

function backlight(g, w, h, subject, faces, clip) {
  const meanIn = (bx, inside) => {
    let s = 0, n = 0;
    const x0 = bx.x * w, x1 = (bx.x + bx.w) * w, y0 = bx.y * h, y1 = (bx.y + bx.h) * h;
    for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
      const ins = x >= x0 && x < x1 && y >= y0 && y < y1;
      if (ins === inside) { s += g[y * w + x]; n++; }
    }
    return n ? s / n / 255 : 0;
  };
  let subj, bg, source;
  if (faces.length) {
    subj = faces.reduce((a, f) => a + f.luma, 0) / faces.length;
    const b = subject.box;
    bg = meanIn({ x: b.x - b.w * 0.5, y: b.y - b.h * 0.5, w: b.w * 2, h: b.h * 2 }, false);
    source = 'khuôn mặt';
  } else {
    const b = subject.box;
    subj = meanIn(b, true); bg = meanIn(b, false); source = 'chủ thể';
  }
  const diff = bg - subj;
  let score = clamp((diff - 0.12) / 0.3, 0, 1) * clamp((0.6 - subj) / 0.3, 0, 1);
  score = Math.min(1, score + (score > 0 ? clamp(clip.highlightsAnyChannel * 5, 0, 0.25) : 0));
  if (!faces.length) score *= 0.75;
  return { score: round(score, 2), isBacklit: score > 0.35, subjectLuma: round(subj, 3), backgroundLuma: round(bg, 3), basedOn: source };
}

function guessScene(A) {
  const s = {};
  const add = (k, v) => { s[k] = (s[k] || 0) + v; };
  const faces = A.faces || [];
  const faceArea = faces.reduce((a, f) => a + f.box.w * f.box.h, 0);
  if (faces.length >= 3) add('group', 0.6 + Math.min(0.3, faceArea * 3));
  if (faces.length >= 1) add('portrait', 0.35 + Math.min(0.6, faceArea * 6));
  const nature = A.regions.sky + A.regions.vegetation;
  add('landscape', smoothstep(0.15, 0.55, nature) * (faces.length ? 0.4 : 0.9));
  const med = A.exposure.medianLuma;
  if (med < 0.2) add('night', smoothstep(0.2, 0.06, med) * 0.9 + (A.clipping.highlights > 0.002 ? 0.1 : 0));
  const warmPal = (A.palette || []).filter((p) => p.chroma > 0.06 && (p.hue < 85 || p.hue > 345)).reduce((a, p) => a + p.pct, 0);
  // Hoàng hôn: phần trên sáng hơn, nhiều màu cam/đỏ và có bầu trời (hoặc nửa trên rất ấm), không phải chân dung cận
  const bigFace = faceArea > 0.012;
  if (A.zones.topBottom > 0.05 && warmPal > 0.2 && !bigFace && A.regions.warmSky > 0.06)
    add('sunset', smoothstep(0.25, 0.55, warmPal) * 0.85);
  if (A.color.isMonochrome) add('bw', 0.9);
  if (A.color.meanSaturation < 0.12 && A.contrast.spread > 0.6 && A.contrast.local > 0.04 && !faces.length) add('document', 0.5);
  if (A.horizon && A.horizon.reference === 'đường dọc' && A.horizon.confidence > 0.4 && A.regions.vegetation < 0.15 && !bigFace && A.regions.skin < 0.15)
    add('architecture', 0.55);
  if (A.color.colorfulness > 45 && !faces.length && A.subject && A.subject.box.w * A.subject.box.h < 0.35 && nature < 0.2) add('closeup', 0.4);
  if (A.whiteBalance.feel === 'ấm' && A.regions.sky < 0.03 && med > 0.12 && med < 0.5 && !s.sunset) add('indoor', 0.35);
  add('general', 0.25);
  const LABELS = {
    portrait: 'Chân dung', group: 'Ảnh nhóm', landscape: 'Phong cảnh', night: 'Đêm / thiếu sáng',
    sunset: 'Hoàng hôn / bình minh', bw: 'Đen trắng', document: 'Tài liệu / chữ', architecture: 'Kiến trúc / đường phố',
    closeup: 'Cận cảnh / sản phẩm / đồ ăn', indoor: 'Trong nhà', general: 'Ảnh thường ngày',
  };
  const tot = Object.values(s).reduce((a, b) => a + b, 0);
  return Object.entries(s)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, v]) => ({ type: k, label: LABELS[k], confidence: round(v / tot, 2) }));
}
