# LumiPix v0.3

Ứng dụng chỉnh ảnh chạy hoàn toàn trên trình duyệt (HTML/JS thuần + WebGL2).
Quy trình: **phân tích ảnh → JSON chi tiết → công thức sửa ảnh (recipe)**. Ảnh gốc không bao giờ bị ghi đè.

## Dùng ngay

Bản đầy đủ tính năng: **https://fatken13.github.io/lumipix/** (mở bằng Chrome, Edge hoặc Safari, kể cả trên điện thoại).
Ảnh được xử lý ngay trên máy bạn, không tải lên đâu cả. Lần đầu mở trang sẽ tải khoảng 50 MB model, những lần sau trình duyệt đã lưu sẵn.

## Chạy thử

```bash
cd lumipix
python3 -m http.server 8000      # hoặc bất kỳ web server tĩnh nào
# mở http://localhost:8000
```

Cần trình duyệt có WebGL2 (Chrome/Edge/Firefox, Safari 15+). Không cần build, không cần npm.

## Tính năng

| Nhóm | Nội dung |
|---|---|
| **Chế độ đơn giản (v0.3, mặc định)** | Mở ảnh là tự sửa xong · ô **"Bạn muốn sửa gì?"** gõ tiếng Việt có dấu hoặc không dấu: *sáng hơn chút, ấm hơn, bớt rực, ảnh tối quá, mịn da, nét hơn, đen trắng, làm hoạt hình dễ thương, truyện tranh, làm icon, hoàn tác, về ảnh gốc, lưu ảnh*… (hiểu ngay trên máy, miễn phí) · nút bấm nhanh · chỉ 2 nút chính **Giữ xem gốc** và **Lưu ảnh** · câu khó máy không hiểu thì nhờ Claude dịch (chỉ gửi chữ, không gửi ảnh; cần khóa API hoặc chạy trong claude.ai; ghi vào sổ chi phí) · nút **Nâng cao** mở giao diện đầy đủ |
| **Chân dung (v0.3)** | Làm đẹp theo từng vùng trên mặt (478 điểm mốc): **mịn da** (xóa mụn, đốm thâm, giữ vân da), **sáng da**, **bớt quầng thâm**, **mắt sáng rõ**, **lông mày đậm**, **răng trắng** (chỉ phần răng, không đụng môi/lợi), **son môi** 6 màu, **má hồng** · 3 mức có sẵn: Tự nhiên / Nhẹ nhàng / Trang điểm · chọn từng người khi ảnh có nhiều người · gõ lệnh: *làm đẹp, xóa mụn, trắng răng, son đỏ, má hồng, bớt quầng thâm…* |
| **Đổi phông (v0.3)** | Tách người khỏi nền (mép tóc tinh chỉnh bằng guided filter) rồi: **làm mờ phông** như máy ảnh ống kính lớn (lấp chỗ người trước khi làm mờ nên không bị quầng) · **nền màu** kiểu phòng chụp · **tách người** ra nền trong suốt, lưu PNG cắt sát người · ảnh nhiều người: chọn lấy ai (*lấy người bên trái*, *người bên phải*, *người thứ 2*, *cả hai người*, hoặc bấm nút Trái/Phải) · **ghép vào ảnh nền của bạn**: kéo người để đổi chỗ, chỉnh cỡ, tự **hòa màu & độ sáng** người với cảnh, viền "bọc sáng" và bóng đổ nhẹ · lưu tới 4096 px · gõ lệnh: *xóa phông, nền trắng, đổi phông, cho tôi vào bãi biển…* |
| **Bộ nhớ & thói quen (v0.3)** | Tự nhớ chỉnh sửa của từng ảnh (mở lại đúng ảnh đó là thấy như lần trước) · **Kiểu của tôi**: lưu bộ chỉnh đang ưng thành nút ⭐, dùng lại cho ảnh khác (*lưu kiểu Ấm áp*, *dùng kiểu Ấm áp*) · **tự học thói quen**: mỗi lần Lưu ảnh ghi lại bạn chỉnh thêm gì, từ lần lưu thứ 3 tự áp sẵn cho ảnh mới cùng loại (có người / không có người); có nút tắt và quên. Tất cả chỉ nằm trong trình duyệt (localStorage), không gửi đi đâu. |
| Phân tích | Histogram R/G/B/độ sáng · cháy sáng & mất chi tiết vùng tối · dải sáng (stop) · tương phản tổng thể (RMS, độ trải) và cục bộ · ám màu / cân bằng trắng (OKLab, điểm gần trung tính, bỏ qua trời & cây) · độ rực Hasler–Süsstrunk · bảng màu k-means++ trong OKLab có % và tên màu tiếng Việt · kiểu phối màu · độ nét (phương sai Laplacian theo khối, đã trừ nhiễu) · độ nhiễu (Immerkær theo khối, ở độ phân giải gốc và khi xem) · độ nghiêng (Hough cho đường ngang/dọc) · chủ thể + gợi ý cắt theo 1/3 · ngược sáng · bản đồ sáng 3×3 và 8×8 · tỉ lệ da/trời/cây · đoán loại ảnh |
| Khuôn mặt | MediaPipe Face Landmarker (478 điểm, blendshapes, hướng đầu), chạy offline, quét thêm theo ô cho ảnh lớn / nhiều người |
| Chấm điểm | 6–7 mặt (phơi sáng, tương phản, màu, nét, nhiễu, bố cục, khuôn mặt) + điểm tổng + **điểm ước tính sau khi sửa** (dựng ảnh kết quả rồi phân tích lại) |
| Sửa ảnh | Danh sách lỗi bật/tắt từng mục · thanh "Mức độ" 0–150% · tinh chỉnh tay cộng thêm · giữ để xem ảnh gốc (nút, chạm giữ ảnh, hoặc phím `\`) |
| Lớp phủ | Lưới 1/3, chủ thể, khung cắt gợi ý, đường chân trời, khuôn mặt + điểm mốc, vùng cháy/mất tối, bản đồ sáng, da/trời/cây, bản đồ độ nét |
| JSON | Xuất `analysis + issues + recipe`; áp lại cho cùng ảnh (khôi phục đầy đủ) hoặc ảnh khác (dùng như preset màu & sáng) |
| Xuất ảnh | Full-res, dựng theo ô 2048px có lề chồng (không lộ đường nối), giữ định dạng JPEG/PNG |
| Hoạt hình (v0.2) | 7 kiểu: **Dễ thương** (pastel, nét nâu, má hồng theo điểm mốc khuôn mặt), **Truyện tranh**, **Anime**, **Màu nước**, **Phẳng / Vector**, **Pixel art**, **Phác thảo chì** · bộ sưu tập ảnh thử dựng từ chính ảnh của bạn (phóng vào khuôn mặt / chủ thể) · nút **Thử biến thể** (ngẫu nhiên quanh kiểu đang chọn) · **lưu bảng so sánh** mọi kiểu · thông số tự chọn theo phân tích và chỉnh tay được (pastel, màu nét, má hồng, vân giấy, cỡ ô pixel…) · làm mịn da mặt mà vẫn giữ mắt, mày, môi · lưu full-res |
| Icon (v0.2) | Bấm vào chủ thể để tách nền (MediaPipe Interactive Segmenter, offline), Shift + bấm để thêm vùng · tự chọn điểm (khuôn mặt hoặc chủ thể) · vùng lấy **Cận mặt** / **Toàn bộ chủ thể** · kiểu vẽ: ảnh thật hoặc mọi kiểu hoạt hình · khung Tròn / Bo góc / Vuông mềm / Sticker không nền · nền tự gợi ý (pastel tương phản với chủ thể) hoặc trong suốt · viền sticker trắng, bóng đổ, vòng viền · xem trước 64/32/16px · lưu PNG 1024 hoặc bộ .zip 9 cỡ (1024→16) kèm `icon.json` |
| AI & chi phí | Nhận xét ảnh bằng Claude (tùy chọn) · sổ ghi token vào/ra · quy đổi USD (và VND) theo bảng giá sửa được · xuất CSV |

## Bộ dựng ảnh (js/renderer.js)

Chuỗi xử lý trên GPU, theo ánh sáng tuyến tính:

1. **Hình học**: xoay + tự cắt viền trống + cắt bố cục (nội suy Catmull-Rom khi xuất, mipmap khi xem).
2. **Giảm nhiễu**: song phương cho độ sáng, làm mịn có hướng dẫn cho nhiễu màu.
3. **Tông màu**: cân bằng trắng → phơi sáng có "vai mềm" chống cháy → vùng sáng/vùng tối trên **lớp nền song phương** (giữ chi tiết, ít quầng) → clarity tầm trung → điểm đen/trắng + đường cong S → độ tươi/bão hòa trong OKLab (bảo vệ màu da) → đưa về gam màu bằng giảm bão hòa (giữ sắc độ).
4. **Làm nét** có ngưỡng theo mức nhiễu và chặn quầng.
5. **Hoạt hình** (thay cho bước làm nét khi bật):
   - **Làm mịn giữ cạnh**: lọc song phương tách lớp 2–3 lượt. Trên mặt, khoảng màu được thu hẹp để làm mịn da mà giữ nét mắt, môi.
   - **Gom màu**: (Màu nước thêm vệt loang theo nhiễu mượt, mép đậm và vân giấy; Pixel art lấy mẫu theo lưới ô cố định của ảnh xuất) theo mức sáng OKLab trong dải sáng thật của ảnh (p2–p98, có giãn nhẹ), hoặc theo bảng màu k-means (lấy mẫu dày hơn ở khuôn mặt, chọn màu theo đa số 3×3 để bỏ đốm lẻ), hoặc giấy + bóng chì.
   - **Nét viền**: hiệu hai lớp Gauss (DoG), ngưỡng hạ theo độ tương phản của ảnh.
   - Kích thước tính theo 1/1000 cạnh dài và lề ô xuất tăng theo bán kính lọc, nên bản xem trước khớp bản full-res. Xuất theo ô khớp với xuất một ô (lệch tối đa 4–6/255 ở vài điểm ảnh).

Lớp nền độ sáng tính một lần cho toàn ảnh ở độ phân giải thấp, nên bản xem trước và bản xuất full-res cho cùng kết quả.

## Cấu trúc

```
index.html            giao diện
css/style.css
js/app.js             điều phối, UI, JSON, lưu ảnh, AI, chế độ đơn giản
js/prompt.js          hiểu câu lệnh tiếng Việt (có/không dấu) → thao tác chỉnh ảnh
js/beauty.js          làm đẹp chân dung: mặt nạ từng vùng mặt từ điểm mốc
js/background.js      đổi phông: tinh chỉnh mép, làm mờ, hòa màu, ghép
js/memory.js          bộ nhớ trên máy: nhớ từng ảnh, kiểu của tôi, học thói quen
js/analyze.js         toàn bộ phép đo (chỉ đo, không phán xét)
js/issues.js          chấm điểm, phát hiện lỗi, sinh recipe
js/renderer.js        WebGL2
js/overlay.js         lớp phủ phân tích
js/cartoon.js         kiểu hoạt hình, thông số tự động, bảng màu k-means
js/segment.js         tách chủ thể (model hoặc loang theo màu nền)
js/icon.js            ghép icon, thu nhỏ nhiều bước, ghi file .zip
js/face.js            MediaPipe Face Landmarker
js/ai.js              gọi Claude + sổ chi phí
js/colornames.js      ~70 tên màu tiếng Việt
js/util.js            màu (sRGB, OKLab), thống kê
vendor/mediapipe/     @mediapipe/tasks-vision 1.4.0 (Apache-2.0)
models/face_landmarker.task   model chính thức của Google (float16, v1)
models/interactive_segmentation.task   model tách nền chính thức của Google (int8, 30 MB)
models/selfie_segmenter.tflite   model nhận dạng người chính thức của Google (float16, 250 KB) — tìm từng người để chọn trái/phải
assets/sample.jpg     ảnh mẫu (ảnh NASA, phạm vi công cộng)
```

## An toàn & quyền riêng tư

- Không có thư viện bên thứ ba ngoài MediaPipe chính thức của Google:
  - Tải bằng `npm pack`, đã kiểm tra mã băm `sha512` với registry, không có script cài đặt.
  - Model tải từ `storage.googleapis.com/mediapipe-models`, sha256 `64184e22…0bc9ff`.
  - Model tách nền: đường dẫn lấy từ README của gói npm, sha256 `38431bc6…309b03`. Bên trong chỉ có 2 file TFLite (encoder/decoder) và 2 file cấu hình nhỏ.
- MediaPipe có gửi số liệu sử dụng (không gửi ảnh) về `odml.pa.googleapis.com` và không có tùy chọn tắt.
  LumiPix chặn việc này bằng Content-Security-Policy (`connect-src 'self' https://api.anthropic.com`).
- Ảnh chỉ xử lý trên máy. Chỉ khi người dùng bấm "AI nhận xét ảnh" mới có một bản xem trước 1024px gửi tới Claude.
- Khóa API chỉ lưu trong trình duyệt: mặc định sessionStorage, localStorage nếu chọn "ghi nhớ".

## Định dạng JSON (rút gọn)

```jsonc
{
  "lumipix": "0.2", "kind": "lumipix.edit",
  "source": { "name": "...", "width": 6000, "height": 4000 },
  "analysis": { "exposure": {...}, "clipping": {...}, "whiteBalance": {...}, "palette": [...], "faces": [...], ... },
  "scores": { "total": 87, "grade": "Tốt", "aspects": [...] },
  "issues": [ { "id": "underexposed", "enabled": true, "severity": 0.37, "fix": { "exposure": 0.6 }, ... } ],
  "recipe": {
    "strength": 1, "manual": { "contrast": 5 },
    "final": { "params": { "exposure": 0.6, "contrast": 5, ... }, "wbGains": [0.93, 1.0, 1.11], "rotate": 0, "crop": null,
               "cartoon": { "style": "comic", "mode": "levels", "smooth": 55, "levels": 4, "lineStrength": 80, "lineWidth": 1.4, "range": [0.14, 0.85] } }
  }
}
```

## Hạn chế đã biết

- Nhiễu ở độ phân giải gốc chỉ đo trên vùng giữa ảnh (768×768).
- Cân bằng trắng tự động có thể nhầm với cảnh chủ yếu một màu (biển, tường màu). Đã giảm mức sửa cho phong cảnh.
- Ảnh mờ nặng do rung / lệch nét chỉ cải thiện được một phần (chưa có khử nhòe).
- Safari trên iOS giới hạn canvas khoảng 16,7MP, nên ảnh lớn hơn có thể không xuất được trên iPhone.
- "Đoán loại ảnh" dựa trên luật, chưa dùng mô hình học máy.
- Hoạt hình là bộ lọc theo thuật toán (không phải AI sinh ảnh): giữ đúng bố cục và chi tiết ảnh thật, không vẽ lại khuôn mặt theo nét anime. Kiểu Phẳng có thể còn mảng loang ở vùng chuyển màu mịn (trời, tường).
- Tách nền mất khoảng 8–10 giây mỗi lần bấm khi chạy bằng CPU (máy thử). Khi bấm vào một phần của vật (ví dụ mặt nước trong cốc), model có thể chỉ lấy phần đó: bấm vào thân vật hoặc Shift + bấm để thêm vùng.
- Bản trên claude.ai không kèm model tách nền: dùng cách loang theo màu nền (tốt với nền trơn). Nếu không tách được thì giữ nguyên khung ảnh.
- Ảnh 24MP bật hoạt hình cần GPU thật: chạy giả lập trên CPU mất khoảng 30–80 giây.
- Làm đẹp & tách người dựa vào nhận diện khuôn mặt: người bị cắt mất nửa mặt ở mép ảnh có thể không được nhận ra (bấm "Thiếu một phần?" rồi chạm vào người đó để thêm khi đổi phông).
- Đổi phông: mép tóc xoăn / tóc bay chưa hoàn hảo; vật nhiều phần (cốc + đĩa) có thể cần chạm thêm vài lần. Ảnh ghép lưu tối đa 4096 px.
- Bộ nhớ nằm trong trình duyệt đang dùng: đổi máy / đổi trình duyệt / xóa dữ liệu duyệt web là mất (muốn mang đi thì vẫn dùng Xuất JSON). Ảnh nền tự chọn khi đổi phông không được nhớ lại.
- Chưa xóa được vật thể / người thừa trong ảnh.
- Bản trên claude.ai không có model khuôn mặt & tách nền: làm đẹp chỉ còn mịn/sáng da theo màu da, đổi phông dùng cách loang theo màu nền.

## Hướng phát triển

Xuất icon dạng SVG (vector) · tạo nhân vật từ JSON · nét mắt/miệng theo landmark cho kiểu Anime · chỉnh chân dung theo khuôn mặt (làm mịn da, sáng mắt, theo landmark) · tạo nhân vật từ JSON · phân vùng trời/người bằng mô hình (thay cho luật màu) · khử nhòe · thêm định dạng HEIC/RAW.
