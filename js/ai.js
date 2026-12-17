// LumiPix — gọi AI (Claude API) để nhận xét ảnh + sổ chi phí token.
// Khóa API chỉ lưu trong trình duyệt của người dùng (localStorage, nếu chọn ghi nhớ).

const LS_PRICES = 'lumipix.prices.v1';
const LS_LEDGER = 'lumipix.ledger.v1';
const LS_KEY = 'lumipix.apikey';
const LS_SETTINGS = 'lumipix.ai.settings.v1';

// Giá USD / 1 triệu token (bảng giá công bố, cập nhật 11/2026). Người dùng có thể sửa.
export const DEFAULT_PRICES = [
  { model: 'claude-opus-5-5', label: 'Claude Opus 5.5', input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  { model: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  { model: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  { model: 'claude-fable-5-2', label: 'Claude Fable 5.2', input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
];

export function loadPrices() {
  try {
    const p = JSON.parse(localStorage.getItem(LS_PRICES));
    if (Array.isArray(p) && p.length) return p;
  } catch (e) { /* bỏ qua */ }
  return DEFAULT_PRICES.map((x) => ({ ...x }));
}
export function savePrices(p) { localStorage.setItem(LS_PRICES, JSON.stringify(p)); }

export function loadSettings() {
  try { return { model: 'claude-opus-5-5', usdToVnd: 26000, effort: 'medium', ...JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}') }; }
  catch (e) { return { model: 'claude-opus-5-5', usdToVnd: 26000, effort: 'medium' }; }
}
export function saveSettings(s) { localStorage.setItem(LS_SETTINGS, JSON.stringify(s)); }

export function loadLedger() {
  try { return JSON.parse(localStorage.getItem(LS_LEDGER)) || []; } catch (e) { return []; }
}
export function saveLedger(l) { localStorage.setItem(LS_LEDGER, JSON.stringify(l)); }

export function getKey() { return sessionStorage.getItem(LS_KEY) || localStorage.getItem(LS_KEY) || ''; }
export function setKey(k, remember) {
  sessionStorage.setItem(LS_KEY, k);
  if (remember) localStorage.setItem(LS_KEY, k); else localStorage.removeItem(LS_KEY);
}

// Tính chi phí USD cho một lần gọi theo bảng giá hiện tại.
export function costOf(entry, prices) {
  const p = prices.find((x) => x.model === entry.model) || prices.find((x) => entry.model && entry.model.startsWith(x.model));
  if (!p) return null;
  return (entry.inputTokens * p.input + entry.outputTokens * p.output +
    (entry.cacheReadTokens || 0) * (p.cacheRead || 0) + (entry.cacheWriteTokens || 0) * (p.cacheWrite || 0)) / 1e6;
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['nhan_xet', 'diem_manh', 'can_cai_thien', 'dieu_chinh'],
  properties: {
    nhan_xet: { type: 'string', description: 'Nhận xét tổng quan 2-4 câu, tiếng Việt.' },
    diem_manh: { type: 'array', items: { type: 'string' } },
    can_cai_thien: { type: 'array', items: { type: 'string' } },
    dieu_chinh: {
      type: 'object',
      additionalProperties: false,
      required: ['exposure', 'contrast', 'highlights', 'shadows', 'temperature', 'tint', 'vibrance', 'saturation', 'clarity'],
      properties: {
        exposure: { type: 'number', description: 'EV cộng thêm, -1.5..1.5' },
        contrast: { type: 'number', description: '-100..100' },
        highlights: { type: 'number', description: '-100..100' },
        shadows: { type: 'number', description: '-100..100' },
        temperature: { type: 'number', description: '-100 (lạnh) .. 100 (ấm)' },
        tint: { type: 'number', description: '-100 (xanh lá) .. 100 (tím hồng)' },
        vibrance: { type: 'number', description: '-100..100' },
        saturation: { type: 'number', description: '-100..100' },
        clarity: { type: 'number', description: '-100..100' },
      },
    },
  },
};

// Gửi ảnh (JPEG base64) + tóm tắt phân tích + công thức hiện tại để AI nhận xét.
export async function critique({ apiKey, model, effort, jpegBase64, summary }) {
  const body = {
    model,
    max_tokens: 16000,
    output_config: { effort, format: { type: 'json_schema', schema: SCHEMA } },
    fallbacks: 'default',
    system: 'Bạn là chuyên gia hậu kỳ ảnh. Trả lời bằng tiếng Việt, ngắn gọn, cụ thể. ' +
      'Ảnh gửi kèm là ảnh ĐÃ áp công thức tự động của LumiPix. "dieu_chinh" là phần chỉnh THÊM (cộng dồn) lên công thức hiện tại; ' +
      'để 0 cho mục không cần đổi. Tôn trọng ý đồ nghệ thuật của ảnh (ví dụ ảnh hoàng hôn không cần cân bằng trắng trung tính).',
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpegBase64 } },
        { type: 'text', text: 'Số liệu phân tích và công thức hiện tại (JSON):\n' + JSON.stringify(summary) },
      ],
    }],
  };
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data && data.error && data.error.message) || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  const u = data.usage || {};
  const usage = {
    model: data.model || model,
    inputTokens: u.input_tokens || 0,
    outputTokens: u.output_tokens || 0,
    cacheReadTokens: u.cache_read_input_tokens || 0,
    cacheWriteTokens: u.cache_creation_input_tokens || 0,
  };
  if (data.stop_reason === 'refusal') {
    return { usage, refused: true, result: null };
  }
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let result = null;
  try { result = JSON.parse(text); } catch (e) { result = { nhan_xet: text, diem_manh: [], can_cai_thien: [], dieu_chinh: null }; }
  return { usage, refused: false, result, stopReason: data.stop_reason };
}

// Gọi Claude qua khả năng "sample" của trang artifact trên claude.ai (không cần khóa API,
// dùng gói Claude của người xem). Nền tảng không trả số token nên ước tính:
// ảnh ≈ rộng×cao/750 token, chữ ≈ 1 token / 3 ký tự (tiếng Việt).
export async function critiqueViaSample({ sample, jpegBlob, imgW, imgH, summary }) {
  const prompt = 'Bạn là chuyên gia hậu kỳ ảnh. Ảnh đính kèm là ảnh ĐÃ áp công thức tự động của LumiPix. ' +
    'Trả về DUY NHẤT một đối tượng JSON với các khóa: nhan_xet (chuỗi 2-4 câu tiếng Việt), diem_manh (mảng chuỗi), ' +
    'can_cai_thien (mảng chuỗi), dieu_chinh (đối tượng số: exposure [-1.5..1.5 EV], contrast, highlights, shadows, ' +
    'temperature, tint, vibrance, saturation, clarity [-100..100]) là phần chỉnh THÊM lên công thức hiện tại, 0 nếu không cần. ' +
    'Tôn trọng ý đồ nghệ thuật của ảnh.\nSố liệu phân tích (JSON):\n' + JSON.stringify(summary);
  const result = await sample.json(prompt, { images: [jpegBlob], modelTier: 'default' });
  const outChars = JSON.stringify(result || {}).length;
  return {
    result,
    usage: {
      model: 'claude.ai (trong trang)',
      inputTokens: Math.ceil((imgW * imgH) / 750) + Math.ceil(prompt.length / 3),
      outputTokens: Math.ceil(outChars / 3),
      estimated: true,
    },
  };
}

// ---------------------------------------------------------------- hiểu câu lệnh khó (dự phòng)
// Chỉ gửi CHỮ (câu lệnh + tóm tắt ảnh), không gửi ảnh → rất rẻ.
const STYLE_ENUM = ['giu_nguyen', 'none', 'cute', 'comic', 'anime', 'watercolor', 'flat', 'pixel', 'sketch'];
const PROMPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['hieu_duoc', 'tra_loi', 'dieu_chinh', 'hoat_hinh', 'chinh_thang', 'cat_bo_cuc', 'lam_icon'],
  properties: {
    hieu_duoc: { type: 'boolean', description: 'false nếu yêu cầu không làm được bằng các điều chỉnh có sẵn' },
    tra_loi: { type: 'string', description: 'Một câu tiếng Việt ngắn nói đã làm gì (hoặc vì sao không làm được).' },
    dieu_chinh: {
      type: 'object',
      additionalProperties: false,
      required: ['exposure', 'contrast', 'highlights', 'shadows', 'temperature', 'tint', 'vibrance', 'saturation', 'clarity', 'sharpen', 'denoise', 'faceLight'],
      properties: {
        exposure: { type: 'number', description: 'EV cộng thêm, -1.5..1.5' },
        contrast: { type: 'number' }, highlights: { type: 'number' }, shadows: { type: 'number' },
        temperature: { type: 'number', description: '-100 lạnh .. 100 ấm' }, tint: { type: 'number', description: '-100 xanh lá .. 100 hồng tím' },
        vibrance: { type: 'number' }, saturation: { type: 'number' }, clarity: { type: 'number' },
        sharpen: { type: 'number', description: '0..100' }, denoise: { type: 'number', description: '0..100' }, faceLight: { type: 'number', description: '0..100' },
      },
    },
    hoat_hinh: { type: 'string', enum: STYLE_ENUM },
    chinh_thang: { type: 'string', enum: ['giu_nguyen', 'bat', 'tat'] },
    cat_bo_cuc: { type: 'string', enum: ['giu_nguyen', 'bat', 'tat'] },
    lam_icon: { type: 'boolean' },
  },
};
const PROMPT_SYSTEM = 'Bạn dịch yêu cầu chỉnh ảnh (tiếng Việt, có thể không dấu) thành điều chỉnh của LumiPix. ' +
  '"dieu_chinh" là phần CỘNG THÊM vào chỉnh hiện tại (0 = không đổi), mức vừa phải: thay đổi rõ nhưng tự nhiên ' +
  '(ví dụ "sáng hơn" ≈ exposure 0.3; "ấm hơn" ≈ temperature 15). hoat_hinh: kiểu vẽ lại ảnh (cute = dễ thương, comic = truyện tranh, ' +
  'watercolor = màu nước, flat = màu phẳng, sketch = phác thảo bút chì), "giu_nguyen" nếu không nhắc tới. ' +
  'LumiPix KHÔNG làm được: xóa/thêm vật thể, thay đổi khuôn mặt/dáng người. Khi đó hieu_duoc=false và giải thích ngắn. ' +
  'Làm đẹp da/mắt/môi và đổi phông thì có lệnh riêng: nếu người dùng muốn vậy, hieu_duoc=false và tra_loi gợi ý gõ "làm đẹp" hoặc "đổi phông".';

// Phân tích thành actions giống parsePrompt.
export function aiResultToActions(res) {
  const actions = [];
  if (!res) return actions;
  for (const [k, v] of Object.entries(res.dieu_chinh || {})) if (v) actions.push({ type: 'adjust', key: k, delta: v });
  if (res.hoat_hinh && res.hoat_hinh !== 'giu_nguyen') actions.push({ type: 'cartoon', style: res.hoat_hinh });
  if (res.chinh_thang && res.chinh_thang !== 'giu_nguyen') actions.push({ type: 'issue', id: 'tilt', on: res.chinh_thang === 'bat' });
  if (res.cat_bo_cuc && res.cat_bo_cuc !== 'giu_nguyen') actions.push({ type: 'issue', id: 'composition', on: res.cat_bo_cuc === 'bat' });
  if (res.lam_icon) actions.push({ type: 'icon' });
  return actions;
}

export async function interpretPrompt({ apiKey, model, effort, text, context }) {
  const body = {
    model,
    max_tokens: 4000,
    output_config: { effort: effort === 'high' || effort === 'max' || effort === 'xhigh' ? 'medium' : effort || 'low', format: { type: 'json_schema', schema: PROMPT_SCHEMA } },
    fallbacks: 'default',
    system: PROMPT_SYSTEM,
    messages: [{ role: 'user', content: `Tình trạng ảnh: ${JSON.stringify(context)}\nYêu cầu: ${text}` }],
  };
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
  const u = data.usage || {};
  const usage = { model: data.model || model, inputTokens: u.input_tokens || 0, outputTokens: u.output_tokens || 0, cacheReadTokens: u.cache_read_input_tokens || 0, cacheWriteTokens: u.cache_creation_input_tokens || 0 };
  if (data.stop_reason === 'refusal') return { usage, result: { hieu_duoc: false, tra_loi: 'AI từ chối yêu cầu này.' } };
  const t = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let result = null;
  try { result = JSON.parse(t); } catch (e) { result = { hieu_duoc: false, tra_loi: 'AI trả lời không đúng định dạng.' }; }
  return { usage, result };
}

export async function interpretViaSample({ sample, text, context }) {
  const prompt = PROMPT_SYSTEM + '\nTrả về DUY NHẤT một đối tượng JSON với các khóa: hieu_duoc (boolean), tra_loi (chuỗi), ' +
    'dieu_chinh (đối tượng số: exposure, contrast, highlights, shadows, temperature, tint, vibrance, saturation, clarity, sharpen, denoise, faceLight), ' +
    `hoat_hinh (một trong ${STYLE_ENUM.join(', ')}), chinh_thang và cat_bo_cuc (giu_nguyen | bat | tat), lam_icon (boolean).\n` +
    `Tình trạng ảnh: ${JSON.stringify(context)}\nYêu cầu: ${text}`;
  const result = await sample.json(prompt, { modelTier: 'default' });
  return {
    result,
    usage: { model: 'claude.ai (trong trang)', inputTokens: Math.ceil(prompt.length / 3), outputTokens: Math.ceil(JSON.stringify(result || {}).length / 3), estimated: true },
  };
}
