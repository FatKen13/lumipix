// LumiPix — nhận diện khuôn mặt + 478 điểm mốc bằng MediaPipe Face Landmarker (chạy offline).
// Thư viện và model nằm trong thư mục vendor/ và models/ của dự án, không tải từ mạng.
import { OffscreenCanvasOr, round } from './util.js';

let landmarkerPromise = null;

async function getLandmarker() {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const { FilesetResolver, FaceLandmarker } = await import('../vendor/mediapipe/vision_bundle.mjs');
      const base = new URL('../vendor/mediapipe/wasm', import.meta.url).href;
      const fileset = await FilesetResolver.forVisionTasks(base);
      return FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: new URL('../models/face_landmarker.task', import.meta.url).href, delegate: 'CPU' },
        runningMode: 'IMAGE',
        numFaces: 8,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      });
    })();
    landmarkerPromise.catch(() => { landmarkerPromise = null; });
  }
  return landmarkerPromise;
}

// Chỉ số điểm mốc dùng nhiều (theo lưới 478 điểm của MediaPipe).
const IDX = { leftEyeOuter: 33, leftEyeInner: 133, rightEyeInner: 362, rightEyeOuter: 263, noseTip: 1, mouthLeft: 61, mouthRight: 291, chin: 152, forehead: 10 };

function toFace(lms, blend, matrix, ox, oy, sx, sy) {
  // lms: điểm chuẩn hóa trong ảnh con -> đổi về toạ độ chuẩn hóa của ảnh gốc
  const pts = lms.map((p) => ({ x: ox + p.x * sx, y: oy + p.y * sy, z: p.z * sx }));
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const p of pts) { if (p.x < x0) x0 = p.x; if (p.y < y0) y0 = p.y; if (p.x > x1) x1 = p.x; if (p.y > y1) y1 = p.y; }
  const e1 = pts[IDX.leftEyeOuter], e2 = pts[IDX.rightEyeOuter];
  const bs = {};
  if (blend) for (const c of blend.categories) bs[c.categoryName] = c.score;
  let pose = null;
  if (matrix && matrix.data) {
    const m = matrix.data; // ma trận 4x4 cột-chính
    const yaw = Math.atan2(-m[2], Math.hypot(m[0], m[1])) * 180 / Math.PI;
    const pitch = Math.atan2(m[6], m[10]) * 180 / Math.PI;
    const roll = Math.atan2(m[1], m[0]) * 180 / Math.PI;
    pose = { yaw: round(yaw, 1), pitch: round(pitch, 1), roll: round(roll, 1) };
  }
  const blink = Math.max(bs.eyeBlinkLeft || 0, bs.eyeBlinkRight || 0);
  return {
    box: { x: round(x0, 4), y: round(y0, 4), w: round(x1 - x0, 4), h: round(y1 - y0, 4) },
    eyeCenter: { x: round((e1.x + e2.x) / 2, 4), y: round((e1.y + e2.y) / 2, 4) },
    eyesClosed: (bs.eyeBlinkLeft || 0) > 0.55 && (bs.eyeBlinkRight || 0) > 0.55,
    blink: round(blink, 2),
    smile: round(((bs.mouthSmileLeft || 0) + (bs.mouthSmileRight || 0)) / 2, 2),
    pose,
    landmarks: pts.map((p) => [round(p.x, 4), round(p.y, 4), round(p.z, 4)]),
  };
}

function iou(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return inter / (a.w * a.h + b.w * b.h - inter + 1e-9);
}

// Phát hiện khuôn mặt trên ảnh nguồn (ImageBitmap). Trả về mảng face (toạ độ chuẩn hóa 0..1).
export async function detectFaces(bitmap, onStatus = () => {}) {
  onStatus('Đang tải model khuôn mặt…');
  const lm = await getLandmarker();
  onStatus('Đang tìm khuôn mặt…');
  const W = bitmap.width, H = bitmap.height;
  const run = (sx, sy, sw, sh, maxSide) => {
    const s = Math.min(1, maxSide / Math.max(sw, sh));
    const cw = Math.max(1, Math.round(sw * s)), ch = Math.max(1, Math.round(sh * s));
    const c = new OffscreenCanvasOr(cw, ch);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, cw, ch);
    const res = lm.detect(c);
    return (res.faceLandmarks || []).map((l, k) => toFace(
      l, res.faceBlendshapes && res.faceBlendshapes[k], res.facialTransformationMatrixes && res.facialTransformationMatrixes[k],
      sx / W, sy / H, sw / W, sh / H));
  };
  let faces = run(0, 0, W, H, 1280);
  // Ảnh lớn / nhiều người: quét thêm theo ô chồng lấn để bắt mặt nhỏ
  if (Math.max(W, H) > 1400) {
    const cols = W >= H ? 3 : 2, rows = W >= H ? 2 : 3;
    const tw = W / cols * 1.35, th = H / rows * 1.35;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const sx = Math.max(0, Math.min(W - tw, (c + 0.5) * W / cols - tw / 2));
      const sy = Math.max(0, Math.min(H - th, (r + 0.5) * H / rows - th / 2));
      for (const f of run(sx, sy, tw, th, 1024)) {
        // bỏ mặt bị cắt ở mép ô (sẽ có ở ô khác hoặc ở lượt toàn ảnh)
        const b = f.box;
        const m = 0.01;
        const atEdge = (b.x * W < sx + m * W && sx > 0) || (b.y * H < sy + m * H && sy > 0) ||
          ((b.x + b.w) * W > sx + tw - m * W && sx + tw < W) || ((b.y + b.h) * H > sy + th - m * H && sy + th < H);
        if (atEdge) continue;
        if (!faces.some((g) => iou(g.box, b) > 0.3)) faces.push(f);
      }
    }
  }
  faces.sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h);
  return faces;
}

export async function preloadFaceModel() {
  try { await getLandmarker(); return true; } catch (e) { return false; }
}
