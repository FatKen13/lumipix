// LumiPix — chấm điểm, phát hiện lỗi và sinh công thức sửa (recipe) từ kết quả phân tích.
import { clamp, smoothstep, round, srgbToLin, fmtPct, fmtNum } from './util.js';

// Các tham số chỉnh màu/sáng (cộng dồn được). Hình học (xoay/cắt) xử lý riêng.
export const PARAMS = {
  exposure: { label: 'Phơi sáng', min: -3, max: 3, step: 0.05, unit: 'EV' },
  contrast: { label: 'Tương phản', min: -100, max: 100, step: 1 },
  highlights: { label: 'Vùng sáng', min: -100, max: 100, step: 1 },
  shadows: { label: 'Vùng tối', min: -100, max: 100, step: 1 },
  whites: { label: 'Điểm trắng', min: -100, max: 100, step: 1 },
  blacks: { label: 'Điểm đen', min: -100, max: 100, step: 1 },
  temperature: { label: 'Nhiệt độ màu', min: -100, max: 100, step: 1 },
  tint: { label: 'Sắc (xanh lá ↔ tím)', min: -100, max: 100, step: 1 },
  vibrance: { label: 'Độ tươi (thông minh)', min: -100, max: 100, step: 1 },
  saturation: { label: 'Độ bão hòa', min: -100, max: 100, step: 1 },
  clarity: { label: 'Rõ nét (tương phản cục bộ)', min: -100, max: 100, step: 1 },
  sharpen: { label: 'Làm nét', min: 0, max: 100, step: 1 },
  denoise: { label: 'Giảm nhiễu', min: 0, max: 100, step: 1 },
  faceLight: { label: 'Làm sáng khuôn mặt', min: 0, max: 100, step: 1 },
};

export function emptyParams() {
  const p = {};
  for (const k of Object.keys(PARAMS)) p[k] = 0;
  return p;
}

const SEV = (s) => (s >= 0.66 ? 'nặng' : s >= 0.33 ? 'vừa' : 'nhẹ');

// Sinh danh sách lỗi + điểm từ analysis.
export function evaluate(A) {
  const issues = [];
  const scene = (A.sceneType && A.sceneType[0] && A.sceneType[0].type) || 'general';
  const sceneSet = new Set((A.sceneType || []).filter((s) => s.confidence > 0.25).map((s) => s.type));
  const faces = A.faces || [];
  const push = (o) => issues.push({ enabled: true, severityLabel: SEV(o.severity), ...o });

  // ---------- Phơi sáng ----------
  let target = 0.42;
  if (sceneSet.has('night')) target = 0.26;
  else if (sceneSet.has('sunset')) target = 0.4;
  else if (sceneSet.has('document')) target = 0.6;
  // EV cần để đưa độ sáng về mục tiêu (tuyến tính). Kết hợp trung vị và trung bình để ổn định
  // với ảnh có hai mảng sáng/tối rõ rệt (trời + đất), nơi trung vị dễ nhảy.
  const evOf = (v) => Math.log2(srgbToLin(target) / srgbToLin(Math.max(v, 0.01)));
  let ev = 0.5 * evOf(A.exposure.medianLuma) + 0.5 * evOf(A.exposure.meanLuma);
  // Khi có khuôn mặt, ưu tiên độ sáng khuôn mặt (mục tiêu ~0.55)
  if (faces.length) {
    const fl = faces.reduce((a, f) => a + f.luma, 0) / faces.length;
    const evFace = Math.log2(srgbToLin(0.55) / srgbToLin(Math.max(fl, 0.02)));
    ev = 0.4 * ev + 0.6 * evFace;
  }
  // Không đẩy sáng mạnh nếu đã cháy sáng nhiều; không tối đi nếu đã mất chi tiết vùng tối
  if (ev > 0) ev *= 1 - clamp(A.clipping.highlightsAnyChannel * 8, 0, 0.6);
  if (ev < 0) ev *= 1 - clamp(A.clipping.shadows * 6, 0, 0.6);
  ev = clamp(ev, -1.5, 2);
  const evAbs = Math.abs(ev);
  if (evAbs > 0.3) {
    const sev = clamp((evAbs - 0.3) / 1.0, 0, 1);
    const under = ev > 0;
    push({
      id: under ? 'underexposed' : 'overexposed', group: 'exposure', severity: sev,
      title: under ? 'Ảnh thiếu sáng' : 'Ảnh thừa sáng',
      detail: `Độ sáng trung vị ${fmtPct(A.exposure.medianLuma, 0)} (mục tiêu ~${fmtPct(target, 0)}${faces.length ? ', ưu tiên khuôn mặt' : ''}).`,
      fixText: `${under ? 'Tăng' : 'Giảm'} phơi sáng ${fmtNum(evAbs, 2)} EV, có giữ chi tiết vùng sáng.`,
      fix: { exposure: round(ev * 0.9, 2) },
    });
  }

  // ---------- Cháy sáng ----------
  const hi = A.clipping.highlights, hiAny = A.clipping.highlightsAnyChannel;
  if (hiAny > 0.004) {
    const sev = clamp((hiAny - 0.004) / 0.06, 0, 1);
    push({
      id: 'highlightClip', group: 'exposure', severity: sev,
      title: 'Cháy sáng (mất chi tiết vùng sáng)',
      detail: `${fmtPct(hiAny)} điểm ảnh chạm trần ở ít nhất một kênh màu, ${fmtPct(hi)} trắng hoàn toàn.`,
      fixText: 'Kéo vùng sáng xuống để lấy lại phần chi tiết còn sót. Phần đã trắng hoàn toàn thì không khôi phục được.',
      fix: { highlights: round(-clamp(25 + sev * 60, 25, 85), 0), whites: round(-clamp(sev * 30, 0, 30), 0) },
    });
  }
  // ---------- Mất chi tiết vùng tối ----------
  const lo = A.clipping.shadows;
  if (lo > 0.02 && !sceneSet.has('night')) {
    // Vùng đen kịt đã mất dữ liệu (ảnh 8-bit) nên không khôi phục được; chỉ nâng nhẹ vùng tối
    // xung quanh để lộ phần chi tiết còn lại, tránh biến nền đen chủ ý thành màu xám.
    const sev = clamp((lo - 0.02) / 0.35, 0, 1);
    push({
      id: 'shadowClip', group: 'exposure', severity: sev,
      title: 'Mất chi tiết vùng tối',
      detail: `${fmtPct(lo)} điểm ảnh gần như đen kịt.`,
      fixText: 'Nâng nhẹ vùng tối để lộ phần chi tiết còn lại. Phần đã đen hẳn thì không khôi phục được (có thể là nền đen chủ ý).',
      fix: { shadows: round(15 + sev * 25, 0), blacks: round(sev * 8, 0) },
    });
  }

  // ---------- Tương phản ----------
  const rms = A.contrast.rms, spread = A.contrast.spread;
  if ((rms < 0.15 || spread < 0.55) && !sceneSet.has('night')) {
    const sev = clamp(Math.max((0.15 - rms) / 0.08, (0.55 - spread) / 0.3), 0, 1);
    const whitesUp = A.exposure.p95 < 0.85 ? 10 + sev * 30 : 0;
    const blacksDown = A.exposure.p05 > 0.08 ? -(8 + sev * 25) : 0;
    push({
      id: 'lowContrast', group: 'tone', severity: sev,
      title: 'Ảnh bị phẳng, thiếu tương phản',
      detail: `Độ lệch chuẩn độ sáng ${fmtNum(rms, 3)}, dải 2%–98% chỉ ${fmtPct(spread, 0)}.`,
      fixText: 'Tăng tương phản, kéo giãn điểm đen và điểm trắng.',
      fix: { contrast: round(12 + sev * 30, 0), whites: round(whitesUp, 0), blacks: round(blacksDown, 0) },
    });
  } else if (rms > 0.33) {
    const sev = clamp((rms - 0.33) / 0.1, 0, 1);
    push({
      id: 'highContrast', group: 'tone', severity: sev,
      title: 'Tương phản quá gắt',
      detail: `Độ lệch chuẩn độ sáng ${fmtNum(rms, 3)}, vùng sáng và tối tách biệt mạnh.`,
      fixText: 'Giảm tương phản, nâng vùng tối và hạ vùng sáng nhẹ.',
      fix: { contrast: round(-(10 + sev * 20), 0), shadows: round(10 + sev * 25, 0), highlights: round(-(10 + sev * 20), 0) },
    });
  }
  // ---------- Dải sáng rộng (HDR) ----------
  if (A.dynamicRange.stops > 9 && (hiAny > 0.002 || lo > 0.005) && !issues.some((i) => i.id === 'highContrast')) {
    const sev = clamp((A.dynamicRange.stops - 9) / 4, 0, 1);
    push({
      id: 'wideRange', group: 'tone', severity: sev * 0.7,
      title: 'Dải sáng rộng, khó giữ cả vùng sáng lẫn vùng tối',
      detail: `Dải sáng khoảng ${fmtNum(A.dynamicRange.stops, 1)} stop.`,
      fixText: 'Nén dải sáng: hạ vùng sáng, nâng vùng tối (chỉnh cục bộ, không làm phẳng ảnh).',
      fix: { highlights: round(-(15 + sev * 30), 0), shadows: round(15 + sev * 30, 0) },
    });
  }
  // ---------- Tương phản cục bộ ----------
  if (A.contrast.local < 0.022 && !faces.length && !sceneSet.has('night')) {
    const sev = clamp((0.022 - A.contrast.local) / 0.012, 0, 1);
    push({
      id: 'lowLocalContrast', group: 'tone', severity: sev * 0.6,
      title: 'Thiếu chiều sâu chi tiết (mờ đục)',
      detail: `Tương phản cục bộ ${fmtNum(A.contrast.local, 3)} (thấp).`,
      fixText: 'Tăng độ rõ nét cục bộ (clarity).',
      fix: { clarity: round(15 + sev * 25, 0) },
    });
  }

  // ---------- Cân bằng trắng ----------
  const wb = A.whiteBalance;
  if (!A.color.isMonochrome && wb.castStrength > 0.012 && wb.method !== 'không đủ dữ liệu') {
    let keep = 0; // giữ lại một phần ám màu khi có chủ ý (hoàng hôn, trong nhà ấm)
    if (sceneSet.has('sunset')) keep = 0.7;
    else if (sceneSet.has('night')) keep = 0.4;
    else if (sceneSet.has('indoor') && wb.feel === 'ấm') keep = 0.3;
    if (sceneSet.has('landscape')) keep = Math.max(keep, 0.4); // màu cảnh thiên nhiên thường là chủ ý
    const amount = (1 - keep) * wb.confidence;
    const sev = clamp((wb.castStrength - 0.012) / 0.04, 0, 1) * (1 - keep * 0.7);
    if (amount > 0.15 && sev > 0.05) {
      push({
        id: 'colorCast', group: 'color', severity: sev,
        title: `Ám màu (${wb.castName})`,
        detail: `Độ lệch màu ${fmtNum(wb.castStrength, 3)} theo ${wb.method}.${keep ? ' Giữ lại một phần không khí màu của cảnh.' : ''}`,
        fixText: 'Cân bằng trắng tự động, đưa vùng trung tính về đúng màu xám.',
        fix: { wbGains: wb.gainsSuggested.map((g) => round(Math.pow(g, amount), 4)) },
      });
    }
  }
  // ---------- Độ rực ----------
  const cf = A.color.colorfulness;
  if (!A.color.isMonochrome && cf < 28 && A.color.meanChroma > 0.012) {
    const sev = clamp((28 - cf) / 18, 0, 1);
    push({
      id: 'dullColors', group: 'color', severity: sev * 0.7,
      title: 'Màu sắc nhợt nhạt',
      detail: `Chỉ số độ rực ${fmtNum(cf, 1)} (${A.color.level}).`,
      fixText: 'Tăng độ tươi thông minh (ưu tiên màu nhạt, bảo vệ màu da).',
      fix: { vibrance: round(15 + sev * 30, 0) },
    });
  } else if (cf > 95) {
    const sev = clamp((cf - 95) / 40, 0, 1);
    push({
      id: 'oversaturated', group: 'color', severity: sev,
      title: 'Màu quá rực, có thể bị bệt',
      detail: `Chỉ số độ rực ${fmtNum(cf, 1)} (${A.color.level}).`,
      fixText: 'Giảm độ bão hòa nhẹ.',
      fix: { saturation: round(-(8 + sev * 20), 0) },
    });
  }

  // ---------- Độ nét ----------
  const sh = A.sharpness.corrected;
  if (sh < 120) {
    const sev = clamp((120 - sh) / 100, 0, 1);
    push({
      id: 'soft', group: 'detail', severity: sev,
      title: sh < 40 ? 'Ảnh bị mờ / rung' : 'Ảnh hơi mềm, thiếu nét',
      detail: `Phương sai Laplacian (vùng nét nhất, đã trừ nhiễu): ${fmtNum(sh, 0)}.`,
      fixText: 'Làm nét có ngưỡng (không làm nét nhiễu). Ảnh mờ nặng do rung/lệch nét thì chỉ cải thiện được một phần.',
      fix: { sharpen: round(25 + sev * 40, 0) },
    });
  }
  // ---------- Nhiễu ----------
  const sv = A.noise.sigmaView, sn = A.noise.sigmaNative;
  if (sv > 1.3 || sn > 3.5) {
    const sev = clamp(Math.max((sv - 1.3) / 4, (sn - 3.5) / 8), 0, 1);
    push({
      id: 'noise', group: 'detail', severity: sev,
      title: 'Ảnh bị nhiễu hạt',
      detail: `Độ nhiễu ước lượng σ≈${fmtNum(sn, 1)} ở độ phân giải gốc (σ≈${fmtNum(sv, 1)} khi xem thu nhỏ), vùng tối σ≈${fmtNum(A.noise.sigmaShadows, 1)}.`,
      fixText: 'Giảm nhiễu có giữ cạnh (nhiễu màu giảm mạnh hơn nhiễu sáng).',
      fix: { denoise: round(20 + sev * 60, 0) },
    });
  }

  // ---------- Nghiêng ----------
  const hz = A.horizon;
  const horiz = hz && hz.reference.startsWith('đường ngang');
  const minTilt = horiz ? 0.5 : 1.0; // đường dọc dễ lệch do phối cảnh nên cần ngưỡng cao hơn
  if (hz && Math.abs(hz.tiltDeg) > minTilt && Math.abs(hz.tiltDeg) < 15 && hz.confidence > 0.25) {
    const sev = clamp((Math.abs(hz.tiltDeg) - 0.4) / 3, 0, 1) * hz.confidence;
    push({
      id: 'tilt', group: 'composition', severity: Math.max(0.15, sev),
      title: 'Ảnh bị nghiêng',
      detail: `Lệch ${fmtNum(Math.abs(hz.tiltDeg), 1)}° theo ${hz.reference} (độ tin cậy ${fmtPct(hz.confidence, 0)}).`,
      fixText: `Xoay ${fmtNum(Math.abs(hz.tiltDeg), 1)}° ${hz.tiltDeg > 0 ? 'ngược' : 'cùng'} chiều kim đồng hồ và cắt viền trống.`,
      fix: { rotate: round(-hz.tiltDeg, 2) },
      enabled: hz.confidence > (horiz ? 0.45 : 0.6),
    });
  }
  // ---------- Bố cục ----------
  const cs = A.cropSuggestion;
  if (cs && cs.worthIt) {
    push({
      id: 'composition', group: 'composition', severity: clamp(cs.gain * 3, 0.15, 0.6),
      title: 'Bố cục: có thể đặt chủ thể theo quy tắc 1/3',
      detail: `Chủ thể (${A.subject.source}) đang cách điểm 1/3 gần nhất ${fmtPct(A.subject.thirdsDistance, 0)} chiều ảnh.`,
      fixText: `Gợi ý cắt giữ ${fmtPct(cs.w, 0)} khung, đưa chủ thể về điểm mạnh. Mặc định tắt, bật lên nếu muốn.`,
      fix: { crop: { x: cs.x, y: cs.y, w: cs.w, h: cs.h } },
      enabled: false,
    });
  }

  // ---------- Ngược sáng & khuôn mặt ----------
  const bl = A.backlight;
  if (bl && bl.isBacklit) {
    const sev = bl.score;
    push({
      id: 'backlit', group: 'exposure', severity: sev,
      title: 'Ngược sáng: chủ thể tối hơn nền',
      detail: `Độ sáng ${bl.basedOn} ${fmtPct(bl.subjectLuma, 0)} so với nền ${fmtPct(bl.backgroundLuma, 0)}.`,
      fixText: faces.length ? 'Nâng vùng tối, hạ vùng sáng và làm sáng riêng khuôn mặt.' : 'Nâng vùng tối và hạ vùng sáng.',
      fix: faces.length
        ? { shadows: round(20 + sev * 35, 0), highlights: round(-(10 + sev * 30), 0), faceLight: round(30 + sev * 50, 0) }
        : { shadows: round(20 + sev * 40, 0), highlights: round(-(10 + sev * 30), 0) },
    });
  } else if (faces.length) {
    const fl = faces.reduce((a, f) => a + f.luma, 0) / faces.length;
    if (fl < 0.4) {
      const sev = clamp((0.4 - fl) / 0.25, 0, 1);
      push({
        id: 'faceDark', group: 'face', severity: sev,
        title: 'Khuôn mặt hơi tối',
        detail: `Độ sáng khuôn mặt ${fmtPct(fl, 0)}.`,
        fixText: 'Làm sáng riêng vùng khuôn mặt (mềm, tự nhiên).',
        fix: { faceLight: round(25 + sev * 50, 0) },
      });
    }
  }
  for (const [k, f] of faces.entries()) {
    if (f.eyesClosed) {
      push({
        id: `eyesClosed${k}`, group: 'face', severity: 0.4,
        title: `Khuôn mặt ${k + 1}: có vẻ đang nhắm mắt`,
        detail: `Mức nhắm mắt ${fmtPct(f.blink, 0)}.`,
        fixText: 'Không sửa tự động được. Nên chọn ảnh khác trong loạt chụp.',
        fix: {}, infoOnly: true, enabled: false,
      });
    }
  }

  issues.sort((a, b) => b.severity - a.severity);
  const scores = score(A, issues);
  return { scene, issues, scores };
}

function score(A, issues) {
  const pen = (ids) => issues.filter((i) => ids.some((id) => i.id.startsWith(id))).reduce((a, i) => a + i.severity, 0);
  const s = (p) => Math.round(clamp(100 - p * 45, 0, 100));
  const faces = A.faces || [];
  const aspects = [
    { key: 'exposure', label: 'Phơi sáng', score: s(pen(['underexposed', 'overexposed', 'highlightClip', 'shadowClip', 'backlit'])) },
    { key: 'tone', label: 'Tương phản & dải sáng', score: s(pen(['lowContrast', 'highContrast', 'wideRange', 'lowLocalContrast'])) },
    { key: 'color', label: 'Màu sắc & cân bằng trắng', score: s(pen(['colorCast', 'dullColors', 'oversaturated'])) },
    { key: 'sharpness', label: 'Độ nét', score: s(pen(['soft']) * 1.2) },
    { key: 'noise', label: 'Độ nhiễu', score: s(pen(['noise'])) },
    { key: 'composition', label: 'Bố cục & độ thẳng', score: s(pen(['tilt', 'composition'])) },
  ];
  if (faces.length) aspects.push({ key: 'face', label: 'Khuôn mặt', score: s(pen(['faceDark', 'eyesClosed', 'backlit'])) });
  const W = { exposure: 1.3, tone: 1, color: 1, sharpness: 1.2, noise: 0.8, composition: 0.7, face: 1 };
  let tw = 0, ts = 0;
  for (const a of aspects) { tw += W[a.key]; ts += W[a.key] * a.score; }
  const total = Math.round(ts / tw);
  const grade = total >= 90 ? 'Rất tốt' : total >= 78 ? 'Tốt' : total >= 62 ? 'Khá' : total >= 45 ? 'Trung bình' : 'Cần sửa nhiều';
  return { total, grade, aspects };
}

// Ghép recipe từ các lỗi đang bật + mức độ + chỉnh tay.
export function buildRecipe(issues, strength, manual, faces) {
  const auto = emptyParams();
  let wbGains = [1, 1, 1], rotate = 0, crop = null;
  for (const it of issues) {
    if (!it.enabled || it.infoOnly) continue;
    for (const [k, v] of Object.entries(it.fix)) {
      if (k === 'wbGains') wbGains = v;
      else if (k === 'rotate') rotate = v;
      else if (k === 'crop') crop = v;
      else auto[k] = (auto[k] || 0) + v;
    }
  }
  const params = emptyParams();
  for (const k of Object.keys(params)) {
    const def = PARAMS[k];
    params[k] = round(clamp(auto[k] * strength + (manual[k] || 0), def.min, def.max), 3);
  }
  const g = wbGains.map((x) => Math.pow(x, clamp(strength, 0, 2)));
  return {
    params,
    wbGains: g.map((x) => round(x, 4)),
    rotate: round(rotate + (manual.rotate || 0), 2),
    crop: manual.crop !== undefined ? manual.crop : crop,
    faces: (faces || []).map((f) => ({ x: f.box.x, y: f.box.y, w: f.box.w, h: f.box.h })),
    strength,
  };
}

export function isIdentity(recipe) {
  const p = recipe.params;
  return Object.values(p).every((v) => v === 0) && recipe.wbGains.every((g) => Math.abs(g - 1) < 1e-4) &&
    !recipe.rotate && !recipe.crop;
}

export const IDENTITY = { params: emptyParams(), wbGains: [1, 1, 1], rotate: 0, crop: null, faces: [], strength: 1 };
