// Bảng tên màu tiếng Việt. Màu gần nhất được tìm theo khoảng cách trong không gian OKLab.
import { hexToRgb, SRGB_TO_LIN, linToOklab } from './util.js';

const NAMES = [
  ['Trắng', '#FAFAFA'], ['Trắng ngà', '#F2ECDD'], ['Bạc', '#C4C7CB'], ['Xám nhạt', '#B4B4B4'],
  ['Xám', '#8A8A8A'], ['Xám đậm', '#555555'], ['Xám than', '#333536'], ['Đen', '#121212'],
  ['Xám ấm', '#9C9288'], ['Xám xanh', '#86989F'], ['Xám nâu', '#6E6259'],
  ['Đỏ', '#D32F2F'], ['Đỏ tươi', '#F2222B'], ['Đỏ đô', '#7A1F2B'], ['Đỏ gạch', '#B4533C'],
  ['Đỏ hồng', '#E2456B'], ['Hồng', '#F48FB1'], ['Hồng phấn', '#F6C9D4'], ['Hồng đào', '#F7A889'],
  ['Hồng cánh sen', '#E0218A'], ['Hồng nude', '#DDB8A4'], ['Hồng tím', '#B03A82'],
  ['Tím', '#7B3FA0'], ['Tím nhạt', '#C9B3E3'], ['Tím oải hương', '#A58FD0'], ['Tím than', '#3A2C55'],
  ['Cam', '#F58A07'], ['Cam đất', '#C2652E'], ['Cam nhạt', '#FFBF86'], ['Cam cháy', '#D9480F'],
  ['Vàng', '#F9D71C'], ['Vàng chanh', '#DCE63A'], ['Vàng nghệ', '#DDA21E'], ['Vàng nhạt', '#FBF0A0'],
  ['Vàng kem', '#F1E3B9'], ['Vàng cát', '#D6BE89'], ['Vàng đồng', '#B88A3A'], ['Vàng mù tạt', '#B5992A'],
  ['Be', '#D7C2A3'], ['Nâu nhạt', '#B08B6A'], ['Nâu', '#7A553E'], ['Nâu đất', '#8B5A2B'],
  ['Nâu cà phê', '#5E4030'], ['Nâu sẫm', '#3D2B22'], ['Màu da sáng', '#EBC2A4'], ['Màu da', '#D39E7C'],
  ['Da ngăm', '#A8714E'], ['Đồng', '#B87333'],
  ['Xanh lá', '#43A047'], ['Xanh lá tươi', '#73C934'], ['Xanh lá đậm', '#1E5A26'], ['Xanh lá nhạt', '#A9D99A'],
  ['Xanh rêu', '#5A6630'], ['Xanh ô liu', '#7E7C38'], ['Xanh bạc hà', '#9FE3C8'], ['Xanh ngọc', '#1ABC9C'],
  ['Xanh lục bảo', '#00876A'], ['Xanh cổ vịt', '#00707A'], ['Xanh lá cây rừng', '#2F4B2A'],
  ['Xanh lơ', '#4CC2EE'], ['Xanh da trời', '#86C5EA'], ['Xanh da trời nhạt', '#C4E1F4'],
  ['Xanh dương', '#1E62D0'], ['Xanh nước biển', '#165FA8'], ['Xanh lam', '#3F51B5'], ['Xanh coban', '#0A47A8'],
  ['Xanh navy', '#1A2A52'], ['Xanh than', '#26323A'], ['Xanh pastel', '#BCD4E6'], ['Xanh thép', '#4A6A86'],
];

const TABLE = NAMES.map(([name, hex]) => {
  const [r, g, b] = hexToRgb(hex);
  const lab = linToOklab(SRGB_TO_LIN[r], SRGB_TO_LIN[g], SRGB_TO_LIN[b]);
  return { name, hex, L: lab[0], a: lab[1], b: lab[2] };
});

// Trả về tên màu gần nhất cho một màu OKLab.
export function nameColor(L, a, b) {
  let best = TABLE[0], bd = Infinity;
  for (const t of TABLE) {
    // tăng trọng số độ sáng một chút cho ổn định với màu trung tính
    const d = 1.2 * (t.L - L) ** 2 + (t.a - a) ** 2 + (t.b - b) ** 2;
    if (d < bd) { bd = d; best = t; }
  }
  return best.name;
}

// Tên ám màu theo góc màu OKLab (độ).
export function castName(hueDeg) {
  const h = ((hueDeg % 360) + 360) % 360;
  if (h < 15 || h >= 345) return 'ám hồng đỏ';
  if (h < 60) return 'ám đỏ cam';
  if (h < 85) return 'ám cam';
  if (h < 125) return 'ám vàng';
  if (h < 170) return 'ám xanh lá';
  if (h < 225) return 'ám xanh lơ';
  if (h < 290) return 'ám xanh dương';
  return 'ám tím hồng';
}

// Nhóm màu ấm/lạnh theo góc màu OKLab.
export function isWarmHue(hueDeg) {
  const h = ((hueDeg % 360) + 360) % 360;
  return h < 125 || h >= 330;
}
