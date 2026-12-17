// LumiPix — bộ nhớ trên máy: nhớ chỉnh sửa từng ảnh, "Kiểu của tôi", và học thói quen chỉnh ảnh.
// Tất cả lưu trong localStorage của trình duyệt; không gửi đi đâu.

const K_EDITS = 'lumipix.edits.v1';
const K_PRESETS = 'lumipix.presets.v1';
const K_HABITS = 'lumipix.habits.v1';
const K_LEARN = 'lumipix.learn.v1';
const MAX_EDITS = 150;

const read = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch (e) { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };

// Dấu vân tay ảnh: kích thước gốc + băm trung bình 16×8 độ sáng (từ ảnh phân tích 1024px).
export function fingerprint(img, W, H) {
  const gw = 16, gh = 8, cells = new Float32Array(gw * gh), cnt = new Float32Array(gw * gh);
  const d = img.data, w = img.width, h = img.height;
  const step = Math.max(1, Math.floor(Math.min(w, h) / 64));
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const i = (y * w + x) * 4, c = Math.min(gh - 1, Math.floor((y / h) * gh)) * gw + Math.min(gw - 1, Math.floor((x / w) * gw));
    cells[c] += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114; cnt[c]++;
  }
  let mean = 0; for (let i = 0; i < cells.length; i++) { cells[i] /= cnt[i] || 1; mean += cells[i]; }
  mean /= cells.length;
  let bits = '';
  for (let i = 0; i < cells.length; i += 4) {
    let v = 0; for (let j = 0; j < 4; j++) v = (v << 1) | (cells[i + j] > mean ? 1 : 0);
    bits += v.toString(16);
  }
  return `${W}x${H}:${bits}`;
}

// ---- chỉnh sửa từng ảnh
export function loadEdit(fp) { const E = read(K_EDITS, {}); return E[fp] || null; }
export function saveEdit(fp, state) {
  const E = read(K_EDITS, {});
  E[fp] = { ...state, at: Date.now() };
  const keys = Object.keys(E);
  if (keys.length > MAX_EDITS) keys.sort((a, b) => E[a].at - E[b].at).slice(0, keys.length - MAX_EDITS).forEach((k) => delete E[k]);
  write(K_EDITS, E);
}
export function forgetEdit(fp) { const E = read(K_EDITS, {}); delete E[fp]; write(K_EDITS, E); }

// ---- Kiểu của tôi
export function loadPresets() { return read(K_PRESETS, []); }
export function savePreset(name, state) {
  const P = loadPresets().filter((p) => p.name.toLowerCase() !== name.toLowerCase());
  P.push({ name, ...state, at: Date.now() });
  write(K_PRESETS, P.slice(-12));
  return P;
}
export function deletePreset(name) { write(K_PRESETS, loadPresets().filter((p) => p.name !== name)); }

// ---- học thói quen
// Mỗi lần lưu ảnh: ghi lại phần chỉnh tay (ngoài tự động) theo nhóm ảnh: "chan_dung" (có mặt người) hoặc "khac".
const LEARN_KEYS = { exposure: 0.04, contrast: 4, highlights: 6, shadows: 6, temperature: 4, tint: 3, vibrance: 5, saturation: 5, clarity: 5, sharpen: 6, denoise: 6, faceLight: 6 };
export const HABIT_LABELS = {
  exposure: ['sáng hơn', 'tối hơn'], contrast: ['tương phản hơn', 'dịu tương phản'], highlights: ['giữ vùng sáng', 'vùng sáng tươi hơn'],
  shadows: ['mở vùng tối', 'vùng tối sâu hơn'], temperature: ['ấm hơn', 'mát hơn'], tint: ['hồng hơn', 'xanh lá hơn'],
  vibrance: ['màu tươi hơn', 'màu dịu hơn'], saturation: ['đậm màu hơn', 'nhạt màu hơn'], clarity: ['rõ khối hơn', 'mềm hơn'],
  sharpen: ['nét hơn', ''], denoise: ['mịn hơn', ''], faceLight: ['sáng mặt hơn', ''],
};

export function learnEnabled() { return read(K_LEARN, true) !== false; }
export function setLearn(on) { write(K_LEARN, !!on); }

export function recordHabit(group, manual, beauty) {
  const H = read(K_HABITS, {});
  const list = H[group] || [];
  const m = {};
  for (const k of Object.keys(LEARN_KEYS)) m[k] = +manual[k] || 0;
  list.push({ m, beauty: beauty || null, at: Date.now() });
  H[group] = list.slice(-20);
  write(K_HABITS, H);
}
export function forgetHabits() { write(K_HABITS, {}); }

const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };

// Thói quen của một nhóm: cần ≥3 lần lưu; chỉ giữ mục chỉnh cùng chiều ở ≥ 60% số lần.
export function habitsFor(group) {
  const list = read(K_HABITS, {})[group] || [];
  const out = { n: list.length, manual: {}, beauty: null, labels: [] };
  if (list.length < 3) return out;
  for (const [k, thr] of Object.entries(LEARN_KEYS)) {
    const vals = list.map((e) => e.m[k] || 0);
    const med = median(vals);
    if (Math.abs(med) < thr) continue;
    const same = vals.filter((v) => Math.sign(v) === Math.sign(med) && Math.abs(v) >= thr).length;
    if (same / vals.length < 0.6) continue;
    out.manual[k] = Math.round(med * (k === 'exposure' ? 100 : 1)) / (k === 'exposure' ? 100 : 1);
    const lb = HABIT_LABELS[k][med > 0 ? 0 : 1];
    if (lb) out.labels.push(lb);
  }
  const withB = list.filter((e) => e.beauty);
  if (group === 'chan_dung' && withB.length / list.length >= 0.6) {
    const keys = Object.keys(withB[0].beauty).filter((k) => typeof withB[0].beauty[k] === 'number');
    out.beauty = Object.fromEntries(keys.map((k) => [k, Math.round(median(withB.map((e) => e.beauty[k] || 0)))]));
    const lip = withB.map((e) => e.beauty.lipColor).filter(Boolean);
    out.beauty.lipColor = lip.length ? lip.sort((a, b) => lip.filter((x) => x === a).length - lip.filter((x) => x === b).length).pop() : 'natural';
    out.labels.push('làm đẹp chân dung');
  }
  return out;
}

export function habitSummary() {
  const H = read(K_HABITS, {});
  return Object.fromEntries(Object.keys(H).map((g) => [g, habitsFor(g)]));
}
