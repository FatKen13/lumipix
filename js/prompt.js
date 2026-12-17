// LumiPix — hiểu câu lệnh chỉnh ảnh tiếng Việt (có dấu hoặc không dấu), chạy ngay trên máy.
// parsePrompt("sáng hơn chút, ấm hơn") → { actions:[...], understood:[nhãn...], unknown:boolean }
//
// Các loại action:
//   {type:'adjust', key, delta}        cộng dồn vào chỉnh tay (PARAMS trong issues.js)
//   {type:'set', key, value}           đặt giá trị tuyệt đối (ví dụ đen trắng)
//   {type:'strength', delta}           mức độ sửa tự động
//   {type:'issue', id, on}             bật/tắt một cách sửa (tilt, composition)
//   {type:'auto'} {type:'original'} {type:'undo'} {type:'save'} {type:'icon'}
//   {type:'cartoon', style}            'none' để tắt

const LIPS = { do: 'red', hong: 'rose', cam: 'coral', man: 'berry', tim: 'berry', nude: 'nude', nau: 'nude' };
function lipColorOf(m) { const w = m && (m[1] || m[2]); return w ? LIPS[stripVN(w)] || null : null; }

const BGC = { trang: '#ffffff', den: '#15181d', xam: '#8a9099', 'xanh la': '#a9cdb0', xanh: '#9db8dc', hong: '#f6d9de', kem: '#f4f1ec', be: '#efe4d2' };
function bgColorOf(m) { const w = m && m[1]; return w ? BGC[stripVN(w)] || '#ffffff' : '#ffffff'; }

const WHO_N = { nhat: 1, dau: 1, '1': 1, hai: 2, '2': 2, ba: 3, '3': 3, bon: 4, '4': 4 };
function whoOf(g) {
  if (!g) return 'all';
  const side = g[1] && stripVN(g[1]), nth = g[2] && stripVN(g[2]);
  if (side) return side === 'trai' ? 'left' : side === 'phai' ? 'right' : 'middle';
  if (nth) return nth === 'cuoi' ? 'right' : WHO_N[nth] || 1;
  return 'all';
}
export const stripVN = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');

// Từ khóa viết có dấu; bản không dấu được sinh tự động. ascii: mẫu riêng khi người dùng gõ không dấu
// (để "tôi"/"sang" không bị hiểu nhầm thành "tối"/"sáng").
// sign: 'flip' = đảo chiều khi có "bớt/giảm" hoặc khi là câu chê ("ảnh tối quá" → làm sáng);
//       'neg' = chỉ đảo khi có "bớt/giảm"; 'fixed' = không bao giờ đảo.
const RULES = [
  { re: 'ok|oke|okay|được rồi|đẹp rồi|ổn rồi|tốt rồi|xong rồi|xong|cảm ơn|cám ơn|thank|thanks|tuyệt|hay quá|thích quá|ưng rồi|good', act: () => [{ type: 'chat', kind: 'thanks' }], label: 'Cảm ơn', sign: 'fixed', only: true, whole: true },
  { re: 'xin chào|chào bạn|chào|hello|hi|alo|hey', act: () => [{ type: 'chat', kind: 'hello' }], label: 'Chào', sign: 'fixed', only: true, whole: true },
  { re: 'làm được gì|làm gì được|giúp gì|hướng dẫn|cách dùng|help|trợ giúp|có những lệnh gì|gõ gì', act: () => [{ type: 'chat', kind: 'help' }], label: 'Hướng dẫn', sign: 'fixed', only: true },
  { re: 'hoàn tác|quay lại|trở lại|lùi lại|undo|bước trước', act: () => [{ type: 'undo' }], label: 'Hoàn tác', sign: 'fixed', only: true },
  { re: 'ảnh gốc|về gốc|bỏ hết|xóa hết|như cũ|không sửa|reset|nguyên bản|ban đầu|lúc đầu|như lúc trước', act: () => [{ type: 'original' }], label: 'Về ảnh gốc', sign: 'fixed', only: true },
  { re: 'tắt hoạt hình|bỏ hoạt hình|tắt hoạt họa|bỏ hoạt họa|ảnh thật|bỏ vẽ|tắt vẽ', act: () => [{ type: 'cartoon', style: 'none' }], label: 'Tắt hoạt hình', sign: 'fixed' },
  { re: 'bỏ đổi phông|tắt đổi phông|nền cũ|phông cũ|nền gốc|phông gốc|giữ nền', act: () => [{ type: 'bg', mode: 'off' }], label: 'Bỏ đổi phông', sign: 'fixed', only: true },
  { re: 'xóa phông|xoá phông|(?:làm )?mờ (?:hậu cảnh|phía sau|đằng sau|background|cảnh sau)|blur (?:nền|phông)|làm mờ phông|mờ phông|phông mờ|làm mờ nền|mờ nền|nền mờ|bokeh|chụp chân dung', act: () => [{ type: 'bg', mode: 'blur' }], label: 'Làm mờ phông', sign: 'fixed' },
  { re: '(?:bên|phía|ở|đứng) (trái|phải|giữa)|(?:cả hai|cả 2|hai|2|cả ba|cả 3|tất cả|mọi|cả nhóm)(?: (?:mọi|cái))? người|mọi người|cả nhóm|người (?:thứ )?(nhất|đầu|hai|ba|bốn|1|2|3|4|cuối)',
    act: (m, g) => [{ type: 'who', who: whoOf(g), add: !!(g && g.input && /(?:^|[^\p{L}])(?:thêm|them|cả|ca)(?![\p{L}])/u.test(g.input)) }], label: '', sign: 'fixed' },
  { re: 'tách (?:người|chủ thể|vật|hình người|riêng người|ra)|cắt (?:người|chủ thể|lấy người)|lấy (?:người|riêng người)|tách khỏi (?:nền|hình|ảnh|phông)|xóa nền|xoá nền|bỏ nền|tách nền|nền trong suốt|trong suốt|png|cắt ghép',
    act: () => [{ type: 'bg', mode: 'cut' }], label: 'Tách người (nền trong suốt)', sign: 'fixed' },
  { re: '(?:phông|nền|phong nền)(?: (?:sang|thành|qua|là))?(?: màu)? (trắng|đen|xám|xanh lá|xanh|hồng|kem|be)',
    act: (m, g) => [{ type: 'bg', mode: 'color', color: bgColorOf(g) }], label: 'Nền màu', sign: 'fixed' },
  { re: 'đổi phông|thay phông|đổi nền|thay nền|ghép|phong cảnh|nền khác|phông khác|đưa vào|cho vào|đẩy vào|(?:vào|ra|lên|ở) (?:bãi biển|biển|núi|rừng|phố|thành phố|công viên|cánh đồng|vũ trụ)',
    act: () => [{ type: 'bg', mode: 'image' }], label: 'Đổi phông (chọn ảnh nền)', sign: 'fixed' },
  { re: 'icon|avatar|ảnh đại diện|sticker|biểu tượng|hình đại diện|logo', act: () => [{ type: 'icon' }], label: 'Làm icon', sign: 'fixed' },
  { re: 'truyện tranh|comic|manga|tranh truyện', act: () => [{ type: 'cartoon', style: 'comic' }], label: 'Truyện tranh', sign: 'fixed' },
  { re: 'anime|hoạt hình nhật', act: () => [{ type: 'cartoon', style: 'anime' }], label: 'Anime', sign: 'fixed' },
  { re: 'màu nước|watercolor|thủy mặc', act: () => [{ type: 'cartoon', style: 'watercolor' }], label: 'Màu nước', sign: 'fixed' },
  { re: 'phẳng|vector|flat|tối giản', act: () => [{ type: 'cartoon', style: 'flat' }], label: 'Màu phẳng', sign: 'fixed' },
  { re: 'pixel|8 ?bit|điện tử|ô vuông', act: () => [{ type: 'cartoon', style: 'pixel' }], label: 'Pixel', sign: 'fixed' },
  { re: 'phác thảo|bút chì|vẽ chì|sketch|vẽ tay|chì', act: () => [{ type: 'cartoon', style: 'sketch' }], label: 'Phác thảo', sign: 'fixed' },
  { re: 'dễ thương|cute|chibi|đáng yêu|hoạt hình|hoạt họa|cartoon|vẽ', ascii: 'de thuong|cute|chibi|dang yeu|hoat hinh|hoat hoa|cartoon|ve tranh|ve hoat hinh', act: () => [{ type: 'cartoon', style: 'cute' }], label: 'Hoạt hình dễ thương', sign: 'fixed' },
  { re: 'tắt làm đẹp|bỏ làm đẹp|bỏ trang điểm|tắt trang điểm', act: () => [{ type: 'beautyPreset', preset: 'off' }], label: 'Tắt làm đẹp', sign: 'fixed', only: true },
  { re: 'trang điểm|makeup|make up|đánh phấn', act: (m) => [{ type: 'beautyPreset', preset: m < 1 ? 'soft' : 'makeup' }], label: 'Trang điểm', sign: 'fixed' },
  { re: 'làm đẹp|đẹp da|chân dung|beauty|đẹp trai|xinh', act: () => [{ type: 'beautyPreset', preset: 'natural' }], label: 'Làm đẹp chân dung', sign: 'fixed' },
  { re: 'son(?: môi)?(?: màu)?(?: (đỏ|hồng|cam|mận|tím|nude|nâu))?|môi(?: (đỏ|hồng|cam|mận|tím|nude|nâu|tươi|căng))?',
    act: (m, g) => [{ type: 'beauty', key: 'lips', delta: 45 * m, color: lipColorOf(g) }], label: 'Son môi', labelNeg: 'Bớt son', sign: 'neg' },
  { re: 'má hồng|hồng má|má', act: (m) => [{ type: 'beauty', key: 'blush', delta: 35 * m }], label: 'Má hồng', labelNeg: 'Bớt má hồng', sign: 'neg' },
  { re: 'quầng thâm|thâm mắt|bọng mắt|mắt thâm', act: (m) => [{ type: 'beauty', key: 'under', delta: 35 * m }], label: 'Bớt quầng thâm', sign: 'fixed' },
  { re: 'lông mày|chân mày', act: (m) => [{ type: 'beauty', key: 'brows', delta: 25 * m }], label: 'Lông mày đậm', labelNeg: 'Bớt đậm lông mày', sign: 'neg' },
  { re: 'bóng dầu|bóng nhờn|đổ dầu|da dầu|nhờn', act: () => [{ type: 'beauty', key: 'skin', delta: 20 }, { type: 'adjust', key: 'highlights', delta: -15 }], label: 'Bớt bóng dầu', sign: 'fixed' },
  { re: 'răng (?:vàng|ố|xỉn|đen|trắng|sáng)|răng', act: (m) => [{ type: 'beauty', key: 'teeth', delta: 35 * m }], label: 'Răng trắng', labelNeg: 'Bớt trắng răng', sign: 'neg', noFlipWords: 'răng (?:vàng|ố|xỉn|đen)' },
  { re: 'mắt', ascii: 'doi mat|mat to|mat long lanh|mat ro|mat sang hon', act: (m) => [{ type: 'beauty', key: 'eyes', delta: 30 * m }], label: 'Mắt sáng', labelNeg: 'Bớt chỉnh mắt', sign: 'neg' },
  { re: 'mịn da|da mịn|xóa mụn|mụn|tàn nhang|nám|đốm|nếp nhăn|nhăn|lỗ chân lông', act: (m) => [{ type: 'beauty', key: 'skin', delta: 25 * m }], label: 'Mịn da', labelNeg: 'Bớt mịn da', sign: 'neg', noFlipWords: 'mụn|tàn nhang|nám|đốm|nếp nhăn|nhăn|lỗ chân lông' },
  { re: '(?:sáng|trắng) da|da (?:sáng|trắng)|(?:mặt|khuôn mặt) trắng|trắng (?:mặt|hồng|sáng)', act: (m) => [{ type: 'beauty', key: 'bright', delta: 20 * m }], label: 'Sáng da', labelNeg: 'Bớt sáng da', sign: 'neg' },
  { re: '(?:sửa|chỉnh|hiệu ứng|mức) (?:mạnh|nhiều|đậm)(?: hơn)?', act: (m) => [{ type: 'strength', delta: 0.25 * m }], label: 'Sửa mạnh hơn', labelNeg: 'Sửa nhẹ hơn', sign: 'neg' },
  { re: '(?:sửa|chỉnh|hiệu ứng|mức) (?:nhẹ|ít)(?: hơn)?|tự nhiên', act: (m) => [{ type: 'strength', delta: -0.25 * m }], label: 'Sửa nhẹ hơn', labelNeg: 'Sửa mạnh hơn', sign: 'neg' },
  { re: 'tự động|tự sửa|auto|sửa giúp|sửa đi|chuẩn|làm lại|đẹp', act: () => [{ type: 'auto' }], label: 'Tự động sửa', sign: 'fixed' },
  { re: 'buồn|u ám|ảm đạm|thiếu sức sống|nhợt nhạt|tẻ nhạt|chán', act: () => [{ type: 'adjust', key: 'exposure', delta: 0.15 }, { type: 'adjust', key: 'vibrance', delta: 15 }, { type: 'adjust', key: 'temperature', delta: 5 }], label: 'Tươi sáng hơn', sign: 'fixed' },
  { re: 'lung linh|rạng rỡ|tươi sáng|trong trẻo|có hồn', act: () => [{ type: 'adjust', key: 'vibrance', delta: 15 }, { type: 'adjust', key: 'clarity', delta: 8 }, { type: 'adjust', key: 'exposure', delta: 0.1 }], label: 'Tươi sáng hơn', sign: 'fixed' },
  { re: '(?:cỏ|cây|lá|cây cối|bầu trời|trời|biển|nước|núi)(?: (?:cho|thêm|được|trông))? xanh(?: (?:hơn|lên|thêm))?', act: () => [{ type: 'adjust', key: 'vibrance', delta: 20 }], label: 'Màu cảnh tươi hơn', sign: 'fixed' },
  { re: 'cân bằng trắng|white balance|ám màu|sai màu|lệch màu', act: () => [{ type: 'issue', id: 'colorCast', on: true }], label: 'Cân bằng trắng', sign: 'fixed' },
  { re: 'ngược sáng|ngược nắng', act: (m) => [{ type: 'adjust', key: 'shadows', delta: 30 * m }, { type: 'adjust', key: 'faceLight', delta: 20 * m }], label: 'Sửa ngược sáng', sign: 'fixed' },
  { re: 'làm mịn|mịn|mượt', ascii: 'lam min|min|muot', act: (m) => [{ type: 'smooth', delta: 30 * m }], label: 'Làm mịn', labelNeg: 'Bớt mịn', sign: 'neg' },
  { re: 'nhiễu|noise|hạt|sạn', act: (m) => [{ type: 'adjust', key: 'denoise', delta: 30 * m }], label: 'Mịn hơn / giảm nhiễu', labelNeg: 'Bớt làm mịn', sign: 'neg',
    ascii: '(?:giam|bot|khu|loc|chong|bi|het|nhieu) nhieu|noise|hat|san', noFlipWords: 'nhiễu|noise|hạt|sạn' },
  { re: '(?:sáng) (?:mặt|khuôn mặt)|(?:mặt|khuôn mặt) (?:sáng|tối|đen|thiếu sáng)|làm sáng mặt', act: (m) => [{ type: 'adjust', key: 'faceLight', delta: 30 * m }], label: 'Sáng mặt', labelNeg: 'Bớt sáng mặt', sign: 'neg' },
  { re: 'vùng sáng|chỗ sáng|cháy sáng|bị cháy|chỗ cháy|cháy|bầu trời|trời', act: (m) => [{ type: 'adjust', key: 'highlights', delta: -30 * m }], label: 'Giữ chi tiết vùng sáng', sign: 'fixed' },
  { re: 'vùng tối|chỗ tối|bóng tối|vùng bóng|chi tiết tối|bóng', act: (m) => [{ type: 'adjust', key: 'shadows', delta: 30 * m }], label: 'Mở vùng tối', sign: 'fixed' },
  { re: 'có màu lại|bỏ đen trắng|tắt đen trắng|màu lại', act: () => [{ type: 'set', key: 'saturation', value: 0 }], label: 'Có màu lại', sign: 'fixed' },
  { re: 'đen trắng|trắng đen|xám|grayscale|black ?white', act: () => [{ type: 'set', key: 'saturation', value: -100 }], label: 'Đen trắng', sign: 'fixed' },
  { re: 'sắc nét|nét|rõ|sharp|mờ|nhòe|nhoè|rung|lắc|out nét', act: (m) => [{ type: 'adjust', key: 'sharpen', delta: 25 * m }, { type: 'adjust', key: 'clarity', delta: 10 * m }], label: 'Nét hơn', labelNeg: 'Bớt nét', sign: 'neg', noFlipWords: 'mờ|nhòe|nhoè|rung|lắc|out nét' },
  { re: 'tương phản|contrast|đậm nhạt|có khối|bật|gắt', act: (m) => [{ type: 'adjust', key: 'contrast', delta: 15 * m }], label: 'Tăng tương phản', labelNeg: 'Giảm tương phản', sign: 'flip' },
  { re: 'ấm|vàng|warm|nắng', act: (m) => [{ type: 'adjust', key: 'temperature', delta: 15 * m }], label: 'Ấm hơn', labelNeg: 'Mát hơn', sign: 'flip' },
  { re: 'mát|lạnh|cool|xanh', act: (m) => [{ type: 'adjust', key: 'temperature', delta: -15 * m }], label: 'Mát hơn', labelNeg: 'Ấm hơn', sign: 'flip' },
  { re: 'hồng hào|hồng', act: (m) => [{ type: 'adjust', key: 'tint', delta: 8 * m }, { type: 'adjust', key: 'vibrance', delta: 6 * m }], label: 'Hồng hào', labelNeg: 'Bớt hồng', sign: 'flip' },
  { re: 'rực|tươi|sặc sỡ|màu mè|rực rỡ|vivid|màu đậm|đậm màu|nhiều màu|rõ màu|chói màu|màu chói|chói|bão hòa|độ bão hòa|saturation', act: (m) => [{ type: 'adjust', key: 'vibrance', delta: 20 * m }], label: 'Màu tươi hơn', labelNeg: 'Màu dịu hơn', sign: 'flip' },
  { re: 'nhạt màu|bớt màu|giảm màu|màu dịu|màu trầm|nhạt|dịu|nhẹ nhàng|trầm|phai', act: (m) => [{ type: 'adjust', key: 'saturation', delta: -18 * m }], label: 'Màu dịu hơn', labelNeg: 'Màu tươi hơn', sign: 'flip' },
  { re: 'vintage|cổ điển|film|phim|retro|hoài cổ|xưa', act: () => [{ type: 'adjust', key: 'saturation', delta: -18 }, { type: 'adjust', key: 'temperature', delta: 6 }, { type: 'adjust', key: 'contrast', delta: -6 }], label: 'Màu cổ điển', sign: 'fixed' },
  { re: 'thiếu sáng', act: (m) => [{ type: 'adjust', key: 'exposure', delta: 0.35 * m }], label: 'Sáng hơn', sign: 'fixed' },
  { re: 'sáng|bright|tỏa sáng',
    ascii: '(?:lam|tang|do|them|cho) sang|sang (?:hon|len|lai|ra|chut|mot|them|nua|qua|ti|xiu)|bright|^sang$',
    act: (m) => [{ type: 'adjust', key: 'exposure', delta: 0.3 * m }], label: 'Sáng hơn', labelNeg: 'Tối hơn', sign: 'flip' },
  { re: 'tối|dark|u ám',
    ascii: '(?:lam|cho|giam|hoi|qua|bi|anh|hinh) toi|toi (?:hon|lai|di|xuong|chut|mot|qua|ti|xiu|nua)|dark|^toi$',
    act: (m) => [{ type: 'adjust', key: 'exposure', delta: -0.3 * m }], label: 'Tối hơn', labelNeg: 'Sáng hơn', sign: 'flip' },
  { re: 'thẳng|nghiêng|lệch|xoay|chéo', act: (m) => [{ type: 'issue', id: 'tilt', on: m > 0 }], label: 'Chỉnh thẳng', labelNeg: 'Bỏ chỉnh thẳng', sign: 'neg' },
  { re: 'cắt|bố cục|crop|khung|cân đối', act: (m) => [{ type: 'issue', id: 'composition', on: m > 0 }], label: 'Cắt bố cục', labelNeg: 'Bỏ cắt', sign: 'neg' },
  { re: 'lưu|tải(?: ảnh)? về|tải(?: ảnh)? xuống|tải ảnh|download|xuất ảnh|save', act: () => [{ type: 'save' }], label: 'Lưu ảnh', sign: 'fixed' },
];

const L = '\\p{L}\\p{N}';
// Không dùng lookbehind (Safari cũ không hỗ trợ): bắt cả ký tự đứng trước rồi bỏ qua nó.
const wrap = (src) => new RegExp(`(?:^|[^${L}])(?:${src})(?![${L}])`, 'u');
for (const r of RULES) {
  r.reVN = wrap(r.re);
  r.reAS = wrap(r.ascii || stripVN(r.re));
  if (r.noFlipWords) { r.nfVN = wrap(r.noFlipWords); r.nfAS = wrap(stripVN(r.noFlipWords)); }
}
const CARTOON_WORDS = { vn: new RegExp(`(?:^|[^${L}])(?:hoạt hình|hoạt họa|vẽ)(?![${L}])`, 'gu'), as: new RegExp(`(?:^|[^${L}])(?:hoat hinh|hoat hoa)(?![${L}])`, 'gu') };
// Lệnh bật một hiệu ứng mà có "bỏ/tắt/không…" đứng ngay trước thì hiểu là tắt hiệu ứng đó.
const OFF = {
  bg: { act: () => [{ type: 'bg', mode: 'off' }], label: 'Bỏ đổi phông' },
  cartoon: { act: () => [{ type: 'cartoon', style: 'none' }], label: 'Tắt hoạt hình' },
  beautyPreset: { act: () => [{ type: 'beautyPreset', preset: 'off' }], label: 'Tắt làm đẹp' },
  set: { act: () => [{ type: 'set', key: 'saturation', value: 0 }], label: 'Có màu lại' },
};
const FILLER = new Set(['nhe', 'nha', 'a', 'nhá', 'ban', 'minh', 'lumipix', 'nhieu', 'lam', 'qua', 'roi', 'nhe', 'luon', 'nhi', 'day', 'oi', 'em', 'anh', 'chi', 'nhung', 'that', 'thi']);
const W = (vn) => ({ vn: wrap(vn), as: wrap(stripVN(vn)) });
const NEG = W('bớt|giảm|đỡ|hạ|bỏ|không|tắt|đừng|kém');
const LESS = W('hơi|chút|chút xíu|nhẹ|một tí|tí|xíu|tí xíu|1 chút|một chút|nhẹ nhàng thôi');
const MORE = W('nhiều|rất|hẳn|thật|cực|siêu|mạnh|hơn nữa|nữa|thật nhiều|hẳn lên');
const COMPLAIN = W('quá|bị|dư|thừa|chói');
const COMPLAIN_VN = wrap('ám'); // chỉ khi gõ có dấu ("am" không dấu là "ấm")
const REQUEST = W('hơn|lên|lại|đi|thêm|làm|tăng|cho|nữa|chỉnh|sửa|muốn');
const SUBJECT = W('ảnh|hình|màu|da|mặt|nền');

function split(text) {
  return text.split(/[,;.!?\n+]|\s(?:và|với|rồi|thêm nữa|sau đó|nhưng|nhưng mà|mà vẫn|va|voi|roi|sau do|nhung)\s/u).map((s) => s.trim()).filter(Boolean);
}

export function parsePrompt(input) {
  const raw = String(input || '').toLowerCase().normalize('NFC').replace(/\s+/g, ' ').trim();
  const out = { actions: [], understood: [], unknown: true };
  if (!raw) return out;
  const hasAccent = /[^\x00-\x7f]/.test(raw);
  const key = hasAccent ? 'vn' : 'as';
  const clauses = split(hasAccent ? raw : stripVN(raw));
  for (const cl of clauses) {
    const neg = NEG[key].test(cl);
    const clM = key === 'as' ? cl.replace(/(?:giam|bot|khu|loc|chong|bi) nhieu/g, '') : cl;
    const mult = LESS[key].test(clM) ? 0.5 : MORE[key].test(clM) ? 1.6 : 1;
    const complainWord = COMPLAIN[key].test(cl) || (hasAccent && COMPLAIN_VN.test(cl));
    let rest = ' ' + cl + ' ';
    let hit = false;
    for (const r of RULES) {
      const re = hasAccent ? r.reVN : r.reAS;
      const m = rest.match(re);
      if (!m) continue;
      if (r.whole && rest.replace(re, ' ').split(/[^\p{L}\p{N}]+/u).some((w) => w && !FILLER.has(stripVN(w)))) continue;
      let s = 1;
      if (r.sign === 'fixed' && !r.only) {
        const kind = r.act(1, [])[0];
        const off = kind && OFF[kind.type];
        if (off && (kind.type !== 'set' || kind.value === -100)) {
          const before = rest.slice(0, m.index + 1).trim().split(/\s+/).slice(-3).join(' ');
          if (before && NEG[key].test(' ' + before + ' ')) {
            out.actions.push(...off.act());
            out.understood.push(off.label);
            rest = rest.replace(re, ' · ');
            hit = true;
            if (kind.type === 'cartoon') rest = rest.replace(CARTOON_WORDS[key], ' · ');
            continue;
          }
        }
      }
      if (r.sign === 'flip') {
        // từ khóa tự mang nghĩa "bớt" (VD "bớt màu") thì không đảo thêm lần nữa
        const negIn = NEG[key].test(' ' + m[0] + ' ');
        // câu chê: có "quá/bị…", hoặc nói về ảnh/màu/da… mà không phải câu đề nghị ("ảnh tối" → làm sáng).
        // Bỏ chính từ khóa ra trước khi xét ("nhạt màu", "màu dịu" là lệnh, không phải câu chê).
        const others = cl.replace(m[0].trim(), ' ');
        const complaint = complainWord || (SUBJECT[key].test(' ' + others + ' ') && !REQUEST[key].test(cl) && !neg);
        s = negIn ? 1 : (neg ? -1 : 1) * (complaint ? -1 : 1);
      }
      else if (r.sign === 'neg') {
        const nf = r.noFlipWords && (hasAccent ? r.nfVN : r.nfAS).test(m[0]);
        s = neg && !nf ? -1 : 1;
      }
      out.actions.push(...r.act(s * mult, m));
      out.understood.push((s < 0 ? r.labelNeg || r.label : r.label) + (r.sign === 'fixed' && r.only ? '' : mult < 1 ? ' (nhẹ)' : mult > 1 ? ' (mạnh)' : ''));
      rest = rest.replace(re, ' · ');
      hit = true;
      if (r.only) break;
      // "hoạt hình" đã khớp kiểu cụ thể (truyện tranh, anime…) thì không thêm kiểu "dễ thương" mặc định
      if (r.act(1)[0].type === 'cartoon') rest = rest.replace(CARTOON_WORDS[key], ' · ');
    }
    if (hit) out.unknown = false;
  }
  // Chỉ giữ một kiểu hoạt hình (cái cuối cùng), gộp các chỉnh cùng khóa.
  const merged = [];
  for (const a of out.actions) {
    if (a.type === 'cartoon') { const i = merged.findIndex((x) => x.type === 'cartoon'); if (i >= 0) merged.splice(i, 1); }
    if (a.type === 'auto' && merged.some((x) => x.type === 'auto')) continue;
    // cùng một chỉnh nói hai lần ("ảnh hơi tối, làm sáng lên"): lấy mức lớn hơn, không cộng dồn
    if (a.type === 'adjust') {
      const j = merged.findIndex((x) => x.type === 'adjust' && x.key === a.key);
      if (j >= 0) {
        const b = merged[j];
        if (Math.sign(b.delta) === Math.sign(a.delta)) { if (Math.abs(a.delta) > Math.abs(b.delta)) merged[j] = a; }
        else merged[j] = { ...b, delta: b.delta + a.delta };
        continue;
      }
    }
    merged.push(a);
  }
  out.actions = merged;
  out.understood = [...new Set(out.understood)].filter(Boolean);
  return out;
}

// Nút bấm nhanh: nhãn hiển thị → câu lệnh tương ứng.
// Nút bấm nhanh: [nhãn, câu lệnh, nhóm]. Nhóm 'p' = hiện sẵn cho ảnh có người, 'g' = ảnh khác, 'pg' = cả hai;
// còn lại nằm trong "Thêm…".
export const CHIPS = [
  ['✨ Tự động', 'tự động', 'pg'],
  ['💄 Làm đẹp', 'làm đẹp', 'p'],
  ['💋 Tô son', 'tô son', 'p'],
  ['🧴 Mịn da', 'làm mịn', 'p'],
  ['☀️ Sáng hơn', 'sáng hơn', 'pg'],
  ['🌈 Màu tươi', 'rực hơn', 'g'],
  ['🔍 Nét hơn', 'nét hơn', 'g'],
  ['📷 Xóa phông', 'xóa phông', 'pg'],
  ['↩️ Hoàn tác', 'hoàn tác', 'pg'],
  ['🌙 Tối hơn', 'tối hơn', ''],
  ['🔥 Ấm hơn', 'ấm hơn', ''],
  ['❄️ Mát hơn', 'mát hơn', ''],
  ['🌈 Màu tươi', 'rực hơn', 'x'],
  ['🍃 Màu dịu', 'màu dịu hơn', ''],
  ['💄 Làm đẹp', 'làm đẹp', 'x'],
  ['💋 Son đỏ', 'son đỏ', ''],
  ['🎀 Trang điểm', 'trang điểm', ''],
  ['🔍 Nét hơn', 'nét hơn', 'x'],
  ['⚫ Đen trắng', 'đen trắng', ''],
  ['✂️ Tách người', 'tách người', ''],
  ['🏞️ Đổi phông', 'đổi phông', ''],
  ['🧸 Hoạt hình', 'hoạt hình dễ thương', ''],
  ['💥 Truyện tranh', 'truyện tranh', ''],
  ['✏️ Phác thảo', 'phác thảo', ''],
  ['🎨 Màu nước', 'màu nước', ''],
  ['🙂 Làm icon', 'làm icon', ''],
];
