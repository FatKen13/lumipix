// LumiPix — bộ dựng ảnh WebGL2 không phá hủy.
// Chuỗi xử lý: Hình học (xoay/cắt) → Giảm nhiễu → Tông màu & màu sắc (tuyến tính) → Làm nét.
// Lớp nền độ sáng (cho vùng sáng/tối cục bộ & clarity) tính ở độ phân giải thấp trên toàn ảnh,
// nhờ vậy xem trước và xuất full-res (theo từng ô) cho cùng kết quả.

const VS = `#version 300 es
void main(){
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const COMMON = `#version 300 es
precision highp float;
precision highp int;
out vec4 o;
uniform vec2 u_size;      // kích thước đích (px)
uniform bool u_flip;      // true khi vẽ ra canvas (gốc toạ độ dưới-trái)
vec2 fragPx(){ return vec2(gl_FragCoord.x, u_flip ? u_size.y - gl_FragCoord.y : gl_FragCoord.y); }
float s2l(float c){ return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4); }
vec3 s2l(vec3 c){ return vec3(s2l(c.r), s2l(c.g), s2l(c.b)); }
float l2s(float c){ c = max(c, 0.0); return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1.0/2.4) - 0.055; }
vec3 l2s(vec3 c){ return vec3(l2s(c.r), l2s(c.g), l2s(c.b)); }
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float encL(float lg){ return clamp((lg + 12.0) / 14.0, 0.0, 1.0); }
float decL(float v){ return v * 14.0 - 12.0; }
`;

// 1) Hình học: điểm ảnh đích -> điểm ảnh nguồn qua phép affine.
const FS_GEO = COMMON + `
uniform sampler2D u_src;
uniform vec2 u_tileOrigin; uniform float u_scale;
uniform vec3 u_m0; uniform vec3 u_m1;     // s = [m0; m1] * (p,1)
uniform vec2 u_regionOrigin; uniform vec2 u_regionSize;
uniform bool u_bicubic;
// Catmull-Rom 16 điểm: chính xác tại tâm điểm ảnh (không làm mềm khi tỉ lệ 1:1).
vec4 crw(float t){
  float t2 = t * t, t3 = t2 * t;
  return vec4(-0.5*t3 + t2 - 0.5*t, 1.5*t3 - 2.5*t2 + 1.0, -1.5*t3 + 2.0*t2 + 0.5*t, 0.5*t3 - 0.5*t2);
}
vec4 bicubic(sampler2D t, vec2 uv){
  ivec2 ts = textureSize(t, 0);
  vec2 p = uv * vec2(ts) - 0.5; vec2 i0 = floor(p); vec2 f = p - i0;
  vec4 wx = crw(f.x), wy = crw(f.y);
  vec4 acc = vec4(0.0);
  for (int j = 0; j < 4; j++){
    vec4 row = vec4(0.0);
    for (int i = 0; i < 4; i++){
      ivec2 q = clamp(ivec2(i0) + ivec2(i - 1, j - 1), ivec2(0), ts - 1);
      row += texelFetch(t, q, 0) * wx[i];
    }
    acc += row * wy[j];
  }
  return acc;
}
void main(){
  vec2 p = u_tileOrigin + fragPx() / u_scale;
  vec2 s = vec2(dot(u_m0, vec3(p, 1.0)), dot(u_m1, vec3(p, 1.0)));
  vec2 uv = (s - u_regionOrigin) / u_regionSize;
  vec4 c = u_bicubic ? bicubic(u_src, uv) : texture(u_src, uv);
  o = vec4(clamp(c.rgb, 0.0, 1.0), 1.0);
}`;

// 2) Log độ sáng (mã hóa 0..1) để làm lớp nền.
const FS_LUM = COMMON + `
uniform sampler2D u_src;
void main(){
  vec3 c = s2l(texelFetch(u_src, ivec2(fragPx()), 0).rgb);
  float y = max(dot(c, LUMA), 1e-5);
  o = vec4(encL(log2(y)), 0.0, 0.0, 1.0);
}`;

// 3) Lọc song phương tách lớp (giữ cạnh) cho lớp nền vùng sáng/tối.
const FS_BILAT = COMMON + `
uniform sampler2D u_src; uniform vec2 u_dir; uniform float u_sigmaS; uniform float u_sigmaR;
void main(){
  ivec2 p = ivec2(fragPx()); ivec2 ts = textureSize(u_src, 0);
  float c = decL(texelFetch(u_src, p, 0).r);
  float acc = 0.0, ws = 0.0;
  int R = int(ceil(u_sigmaS * 2.5));
  for (int i = -R; i <= R; i++){
    ivec2 q = clamp(p + ivec2(u_dir) * i, ivec2(0), ts - 1);
    float v = decL(texelFetch(u_src, q, 0).r);
    float w = exp(-float(i*i) / (2.0 * u_sigmaS * u_sigmaS) - (v - c) * (v - c) / (2.0 * u_sigmaR * u_sigmaR));
    acc += v * w; ws += w;
  }
  o = vec4(encL(acc / ws), 0.0, 0.0, 1.0);
}`;

// 4) Gauss tách lớp cho lớp nền tầm trung (clarity).
const FS_GAUSS = COMMON + `
uniform sampler2D u_src; uniform vec2 u_dir; uniform float u_sigma;
void main(){
  ivec2 p = ivec2(fragPx()); ivec2 ts = textureSize(u_src, 0);
  float acc = 0.0, ws = 0.0;
  int R = int(ceil(u_sigma * 3.0));
  for (int i = -R; i <= R; i++){
    ivec2 q = clamp(p + ivec2(u_dir) * i, ivec2(0), ts - 1);
    float w = exp(-float(i*i) / (2.0 * u_sigma * u_sigma));
    acc += decL(texelFetch(u_src, q, 0).r) * w; ws += w;
  }
  o = vec4(encL(acc / ws), 0.0, 0.0, 1.0);
}`;

// 5) Giảm nhiễu: song phương cho độ sáng, làm mịn có hướng dẫn cho nhiễu màu.
const FS_DENOISE = COMMON + `
uniform sampler2D u_src; uniform float u_amount; uniform float u_sigma;
void main(){
  ivec2 p = ivec2(fragPx()); ivec2 ts = textureSize(u_src, 0);
  vec3 c0 = texelFetch(u_src, p, 0).rgb;
  float y0 = dot(c0, LUMA);
  float sr = max(2.5 * u_sigma, 0.004), srC = max(4.0 * u_sigma, 0.01) + 0.02;
  float ay = 0.0, wy = 0.0; vec3 ac = vec3(0.0); float wc = 0.0;
  for (int j = -3; j <= 3; j++) for (int i = -3; i <= 3; i++){
    vec3 c = texelFetch(u_src, clamp(p + ivec2(i, j), ivec2(0), ts - 1), 0).rgb;
    float y = dot(c, LUMA);
    float d2 = float(i*i + j*j);
    float dy = y - y0;
    if (abs(i) <= 2 && abs(j) <= 2){
      float w = exp(-d2 / 4.5 - dy * dy / (2.0 * sr * sr));
      ay += y * w; wy += w;
    }
    float w2 = exp(-d2 / 8.0 - dy * dy / (2.0 * srC * srC));
    ac += (c - y) * w2; wc += w2;
  }
  float yN = mix(y0, ay / wy, clamp(u_amount * 0.85, 0.0, 1.0));
  vec3 cN = mix(c0 - y0, ac / wc, clamp(u_amount * 1.6, 0.0, 1.0));
  o = vec4(clamp(yN + cN, 0.0, 1.0), 1.0);
}`;

// 6) Tông màu & màu sắc.
const FS_MAIN = COMMON + `
uniform sampler2D u_img; uniform sampler2D u_base; uniform sampler2D u_guide; uniform sampler2D u_mid;
uniform vec2 u_tileOrigin; uniform float u_scale; uniform vec2 u_outSize;
uniform vec3 u_gains;
uniform float u_ev, u_contrast, u_hl, u_sh, u_wh, u_bk, u_vib, u_sat, u_clar, u_face;
uniform vec4 u_faces[6]; uniform int u_nFaces;

vec3 toOklab(vec3 c){
  float l = 0.4122214708*c.r + 0.5363325363*c.g + 0.0514459929*c.b;
  float m = 0.2119034982*c.r + 0.6806995451*c.g + 0.1073969566*c.b;
  float s = 0.0883024619*c.r + 0.2817188376*c.g + 0.6299787005*c.b;
  l = sign(l)*pow(abs(l), 1.0/3.0); m = sign(m)*pow(abs(m), 1.0/3.0); s = sign(s)*pow(abs(s), 1.0/3.0);
  return vec3(0.2104542553*l + 0.7936177850*m - 0.0040720468*s,
              1.9779984951*l - 2.4285922050*m + 0.4505937099*s,
              0.0259040371*l + 0.7827717662*m - 0.8086757660*s);
}
vec3 fromOklab(vec3 c){
  float l = c.x + 0.3963377774*c.y + 0.2158037573*c.z;
  float m = c.x - 0.1055613458*c.y - 0.0638541728*c.z;
  float s = c.x - 0.0894841775*c.y - 1.2914855480*c.z;
  l = l*l*l; m = m*m*m; s = s*s*s;
  return vec3( 4.0767416621*l - 3.3077115913*m + 0.2309699292*s,
              -1.2684380046*l + 2.6097574011*m - 0.3413193965*s,
              -0.0041960863*l - 0.7034186147*m + 1.7076147010*s);
}
// Đưa màu về trong gam [0,1] bằng cách giảm bão hòa về phía độ sáng (giữ sắc độ).
vec3 fitGamut(vec3 c){
  float y = clamp(dot(c, LUMA), 0.0, 1.0);
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
  float t = 1.0;
  if (mx > 1.0) t = min(t, (1.0 - y) / max(mx - y, 1e-6));
  if (mn < 0.0) t = min(t, y / max(y - mn, 1e-6));
  return clamp(y + (c - y) * clamp(t, 0.0, 1.0), 0.0, 1.0);
}
// Lớp nền lấy mẫu song phương có hướng dẫn (giảm quầng sáng ở biên).
float baseAt(vec2 q, float lgY){
  vec2 bs = vec2(textureSize(u_base, 0));
  vec2 bp = q * bs - 0.5; vec2 f = floor(bp);
  float acc = 0.0, ws = 0.0;
  for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++){
    vec2 t = f + vec2(i, j);
    ivec2 ti = ivec2(clamp(t, vec2(0.0), bs - 1.0));
    float g = decL(texelFetch(u_guide, ti, 0).r);
    float b = decL(texelFetch(u_base, ti, 0).r);
    vec2 d = t - bp;
    float w = exp(-dot(d, d) / 1.4 - (g - lgY) * (g - lgY) / (2.0 * 0.6 * 0.6)) + 1e-4;
    acc += b * w; ws += w;
  }
  return acc / ws;
}
float sCurve(float x, float k){
  const float p = 0.5;
  if (k >= 0.0){
    float a = 1.0 + k * 1.3;
    float y = x < p ? p * pow(x / p, a) : 1.0 - (1.0 - p) * pow((1.0 - x) / (1.0 - p), a);
    return y;
  }
  return p + (x - p) * (1.0 + k * 0.6);
}
void main(){
  vec2 tp = fragPx();
  vec2 q = (u_tileOrigin + tp / u_scale) / u_outSize;    // toạ độ chuẩn hóa trên ảnh xuất
  vec3 srgb = texelFetch(u_img, ivec2(tp), 0).rgb;
  vec3 c = s2l(srgb) * u_gains;
  float Y = max(dot(c, LUMA), 1e-6);
  float lgY = log2(Y);
  float b = baseAt(q, lgY) + log2(max(dot(u_gains, LUMA), 1e-3)) + u_ev;

  // Vùng tối / vùng sáng trên lớp nền (giữ chi tiết)
  float wS = 1.0 - smoothstep(-6.5, -1.8, b);
  float wH = smoothstep(-3.2, -0.4, b);
  float delta = u_sh * 1.6 * wS + u_hl * 1.5 * wH;
  // Làm sáng khuôn mặt (mặt nạ elip mềm)
  if (u_face > 0.0){
    float m = 0.0;
    for (int k = 0; k < 6; k++){
      if (k >= u_nFaces) break;
      vec4 f = u_faces[k];
      vec2 d = (q - f.xy) / f.zw;
      m = max(m, 1.0 - smoothstep(0.55, 1.25, length(d)));
    }
    delta += u_face * 1.1 * m * (1.0 - smoothstep(-2.2, -0.3, b));
  }
  // Clarity: tương phản cục bộ tầm trung
  float mid = decL(texture(u_mid, q).r) + log2(max(dot(u_gains, LUMA), 1e-3));
  float d2 = clamp(lgY - mid, -1.5, 1.5);
  float midMask = smoothstep(-9.0, -5.5, b) * (1.0 - smoothstep(-1.0, 0.3, b));
  float clar = u_clar * 0.55 * d2 * midMask;

  float Yn = exp2(lgY + u_ev + delta + clar);
  // Vai mềm cho vùng được làm sáng để không cháy
  float ratio = Yn / Y;
  if (ratio > 1.0 && Yn > 0.6){
    float sh = 0.6 + 0.4 * (1.0 - exp(-(Yn - 0.6) / 0.4));
    Yn = mix(Yn, min(Yn, sh), smoothstep(1.0, 1.25, ratio));
  }
  c *= Yn / Y;
  c = fitGamut(c);

  // Điểm đen/trắng & tương phản (trên không gian gamma, theo độ sáng)
  vec3 g = l2s(c);
  float L = dot(g, LUMA);
  float bp = u_bk < 0.0 ? -u_bk * 0.07 : 0.0;
  float lift = u_bk > 0.0 ? u_bk * 0.05 : 0.0;
  float wp = u_wh > 0.0 ? 1.0 - u_wh * 0.12 : 1.0;
  float ceilV = u_wh < 0.0 ? 1.0 + u_wh * 0.08 : 1.0;
  float Ln = clamp((L - bp) / (wp - bp), 0.0, 1.0);
  Ln = lift + Ln * (ceilV - lift);
  Ln = sCurve(Ln, u_contrast);
  g = L > 1e-4 ? g * (Ln / L) : vec3(Ln);
  c = s2l(clamp(g, 0.0, 2.0));
  c = fitGamut(c);

  // Độ tươi & bão hòa trong OKLab (bảo vệ màu da khi tăng độ tươi)
  if (u_vib != 0.0 || u_sat != 0.0){
    vec3 lab = toOklab(c);
    float C = length(lab.yz);
    float h = atan(lab.z, lab.y);
    float skin = smoothstep(0.35, 0.15, abs(h - 0.85)) * smoothstep(0.02, 0.05, C) * (1.0 - smoothstep(0.12, 0.18, C));
    float vib = u_vib > 0.0 ? u_vib * (1.0 - smoothstep(0.0, 0.22, C)) * (1.0 - 0.6 * skin) : u_vib;
    float k = max(0.0, (1.0 + vib) * (1.0 + u_sat));
    lab.yz *= k;
    c = fitGamut(fromOklab(lab));
  }
  o = vec4(l2s(c), 1.0);
}`;

// 7) Làm nét có ngưỡng + chặn quầng.
const FS_SHARP = COMMON + `
uniform sampler2D u_src; uniform float u_amount; uniform float u_thr;
void main(){
  ivec2 p = ivec2(fragPx()); ivec2 ts = textureSize(u_src, 0);
  vec3 c = texelFetch(u_src, p, 0).rgb;
  if (u_amount <= 0.0){ o = vec4(c, 1.0); return; }
  float L = dot(c, LUMA), acc = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
    float w = (i == 0 ? 2.0 : 1.0) * (j == 0 ? 2.0 : 1.0);
    acc += w * dot(texelFetch(u_src, clamp(p + ivec2(i, j), ivec2(0), ts - 1), 0).rgb, LUMA);
  }
  float d = L - acc / 16.0;
  d *= smoothstep(u_thr, 2.0 * u_thr, abs(d));
  d = clamp(d * u_amount, -0.07, 0.07);
  o = vec4(clamp(c + d, 0.0, 1.0), 1.0);
}`;


// ---------------------------------------------------------------- Hoạt hình
// Mặt nạ khuôn mặt dùng chung (toạ độ xuất chuẩn hóa).
const FACE_MASK = `
uniform vec4 u_faces[6]; uniform int u_nFaces;
uniform vec2 u_tileOrigin; uniform float u_scale; uniform vec2 u_outSize;
// Da người theo màu (không cần model): sắc cam-hồng, độ bão hòa vừa, không quá tối/sáng.
float skinMask(vec3 c){
  vec3 lc = s2l(c);
  float l = pow(max(0.4122214708*lc.r + 0.5363325363*lc.g + 0.0514459929*lc.b, 0.0), 1.0/3.0);
  float m = pow(max(0.2119034982*lc.r + 0.6806995451*lc.g + 0.1073969566*lc.b, 0.0), 1.0/3.0);
  float s = pow(max(0.0883024619*lc.r + 0.2817188376*lc.g + 0.6299787005*lc.b, 0.0), 1.0/3.0);
  float L = 0.2104542553*l + 0.7936177850*m - 0.0040720468*s;
  float A = 1.9779984951*l - 2.4285922050*m + 0.4505937099*s;
  float B = 0.0259040371*l + 0.7827717662*m - 0.8086757660*s;
  float C = length(vec2(A, B));
  float h = degrees(atan(B, A));
  float hueOk = smoothstep(5.0, 22.0, h) * (1.0 - smoothstep(80.0, 100.0, h));
  return hueOk * smoothstep(0.018, 0.04, C) * (1.0 - smoothstep(0.17, 0.22, C)) * smoothstep(0.3, 0.42, L) * (1.0 - smoothstep(0.9, 0.97, L));
}
float faceMask(vec2 tp){
  vec2 q = (u_tileOrigin + tp / u_scale) / u_outSize;
  float m = 0.0;
  for (int k = 0; k < 6; k++){
    if (k >= u_nFaces) break;
    vec4 f = u_faces[k];
    m = max(m, 1.0 - smoothstep(0.6, 1.15, length((q - f.xy) / f.zw)));
  }
  return m;
}`;

// Làm mịn song phương tách lớp trên RGB, bước lấy mẫu giãn theo bán kính (giữ số mẫu ≤ 25).
const FS_CBILAT = COMMON + FACE_MASK + `
uniform sampler2D u_src; uniform vec2 u_dir; uniform float u_sigma; uniform float u_sr; uniform float u_step; uniform float u_faceSoft;
void main(){
  vec2 tp = fragPx(); ivec2 p = ivec2(tp); ivec2 ts = textureSize(u_src, 0);
  vec3 c = texelFetch(u_src, p, 0).rgb;
  // Trên mặt: thu hẹp khoảng màu để làm mịn da (tương phản thấp) mà giữ mắt, mày, môi (tương phản cao).
  float prot = max(faceMask(tp), 0.85 * skinMask(c));
  float sr = mix(u_sr, min(u_sr, 0.04 + 0.05 * u_faceSoft), prot);
  int R = min(12, int(ceil(2.5 * u_sigma / u_step)));
  vec3 acc = vec3(0.0); float ws = 0.0;
  for (int i = -R; i <= R; i++){
    float d = float(i) * u_step;
    ivec2 q = clamp(p + ivec2(round(u_dir * d)), ivec2(0), ts - 1);
    vec3 v = texelFetch(u_src, q, 0).rgb;
    vec3 dc = v - c;
    float w = exp(-d * d / (2.0 * u_sigma * u_sigma) - dot(dc, dc) / (2.0 * sr * sr));
    acc += v * w; ws += w;
  }
  o = vec4(acc / ws, 1.0);
}`;

// Hai lớp Gauss của độ sáng (σ và 1.6σ) cho nét viền DoG. Lượt ngang đọc RGB, lượt dọc đọc RG.
const FS_DOG = COMMON + `
uniform sampler2D u_src; uniform vec2 u_dir; uniform float u_s1; uniform float u_s2; uniform bool u_fromRGB; uniform float u_step;
void main(){
  ivec2 p = ivec2(fragPx()); ivec2 ts = textureSize(u_src, 0);
  int R = min(16, int(ceil(3.0 * u_s2 / u_step)));
  vec2 acc = vec2(0.0), ws = vec2(0.0);
  for (int i = -R; i <= R; i++){
    float d = float(i) * u_step;
    vec4 t = texelFetch(u_src, clamp(p + ivec2(round(u_dir * d)), ivec2(0), ts - 1), 0);
    vec2 v = u_fromRGB ? vec2(dot(t.rgb, LUMA)) : t.rg;
    vec2 w = vec2(exp(-d * d / (2.0 * u_s1 * u_s1)), exp(-d * d / (2.0 * u_s2 * u_s2)));
    acc += v * w; ws += w;
  }
  o = vec4(acc / ws, 0.0, 1.0);
}`;

// Ghép: gom màu (mức sáng / bảng màu / chì) + nét viền + hòa với ảnh thật.
const FS_TOON = COMMON + FACE_MASK + `
uniform sampler2D u_sm; uniform sampler2D u_dog; uniform sampler2D u_orig;
uniform int u_mode; uniform float u_levels; uniform float u_soft; uniform float u_sat;
uniform float u_lineStr; uniform float u_thr; uniform float u_mix; uniform float u_faceSoft; uniform float u_unit;
uniform vec3 u_pal[16]; uniform int u_nPal; uniform vec2 u_Lr; uniform float u_vote;
uniform float u_pastel; uniform float u_lineTone; uniform float u_blush; uniform float u_texture; uniform float u_pixel;
uniform vec3 u_cheeks[12]; uniform int u_nCheeks;
vec3 toOklab(vec3 c){
  float l = 0.4122214708*c.r + 0.5363325363*c.g + 0.0514459929*c.b;
  float m = 0.2119034982*c.r + 0.6806995451*c.g + 0.1073969566*c.b;
  float s = 0.0883024619*c.r + 0.2817188376*c.g + 0.6299787005*c.b;
  l = pow(max(l, 0.0), 1.0/3.0); m = pow(max(m, 0.0), 1.0/3.0); s = pow(max(s, 0.0), 1.0/3.0);
  return vec3(0.2104542553*l + 0.7936177850*m - 0.0040720468*s,
              1.9779984951*l - 2.4285922050*m + 0.4505937099*s,
              0.0259040371*l + 0.7827717662*m - 0.8086757660*s);
}
vec3 fromOklab(vec3 c){
  float l = c.x + 0.3963377774*c.y + 0.2158037573*c.z;
  float m = c.x - 0.1055613458*c.y - 0.0638541728*c.z;
  float s = c.x - 0.0894841775*c.y - 1.2914855480*c.z;
  l = l*l*l; m = m*m*m; s = s*s*s;
  return vec3( 4.0767416621*l - 3.3077115913*m + 0.2309699292*s,
              -1.2684380046*l + 2.6097574011*m - 0.3413193965*s,
              -0.0041960863*l - 0.7034186147*m + 1.7076147010*s);
}
// Lượng tử hóa mềm: bậc thang với chuyển tiếp rộng 'soft'
float quant(float x, float n, float soft){
  float f = x * n - 0.5; float i = floor(f); float t = f - i;
  float w = 0.04 + soft * 0.42;
  return (i + smoothstep(0.5 - w, 0.5 + w, t) + 0.5) / n;
}
// Mức sáng tính trong dải sáng thật của ảnh (u_Lr = p2..p98), rồi giãn nhẹ ra cho tươi.
float stretchL(float L){
  float lo = u_Lr.x, hi = max(u_Lr.y, u_Lr.x + 0.05);
  float t = clamp((L - lo) / (hi - lo), 0.0, 1.0);
  return mix(L, mix(min(lo, 0.12), max(hi, 0.95), t), 0.6);
}
float levelL(float L){
  float lo = u_Lr.x, hi = max(u_Lr.y, u_Lr.x + 0.05);
  float t = quant(clamp((L - lo) / (hi - lo), 0.0, 1.0), u_levels, u_soft);
  return mix(lo + t * (hi - lo), mix(min(lo, 0.12), max(hi, 0.95), t), 0.6);
}
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// nhiễu giá trị mượt (dùng cho vệt loang màu nước)
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
int nearestPal(vec3 lq){
  float bd = 1e9; int bi = 0;
  for (int k = 0; k < 16; k++){
    if (k >= u_nPal) break;
    vec3 d = (lq - u_pal[k]) * vec3(1.0, 2.0, 2.0);
    float dd = dot(d, d);
    if (dd < bd){ bd = dd; bi = k; }
  }
  return bi;
}
vec3 palColor(int k){
  vec3 b = u_pal[k];
  b.x = stretchL(b.x); b.yz *= 1.0 + u_sat;
  return b;
}
void main(){
  vec2 tp = fragPx(); ivec2 p = ivec2(tp);
  ivec2 ts = textureSize(u_sm, 0);
  vec2 gp = u_tileOrigin + tp / u_scale;              // toạ độ trong ảnh xuất (px)
  float unitOut = max(u_unit / u_scale, 1e-3);        // 1 đơn vị (1/1000 cạnh dài) tính bằng px ảnh xuất
  vec2 gu = gp / unitOut;                             // toạ độ theo đơn vị
  vec3 orig = texelFetch(u_orig, p, 0).rgb;
  vec2 g;
  vec3 sm;
  if (u_mode == 4){
    // pixel art: lấy mẫu tại ô lưới cố định theo ảnh xuất (khớp giữa xem trước và xuất theo ô)
    float B = u_pixel * unitOut;
    vec2 c0 = (floor(gp / B) + 0.5) * B;
    sm = vec3(0.0);
    for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++){
      vec2 q = c0 + (vec2(i, j) - 0.5) * B * 0.5;
      ivec2 qt = clamp(ivec2((q - u_tileOrigin) * u_scale), ivec2(0), ts - 1);
      sm += texelFetch(u_sm, qt, 0).rgb * 0.25;
    }
    ivec2 ct = clamp(ivec2((c0 - u_tileOrigin) * u_scale), ivec2(0), ts - 1);
    g = texelFetch(u_dog, ct, 0).rg;
  } else {
    sm = texelFetch(u_sm, p, 0).rgb;
    g = texelFetch(u_dog, p, 0).rg;
  }
  float fm = faceMask(tp);
  vec3 lab = toOklab(s2l(sm));
  float sk = max(skinMask(sm), fm * 0.7);              // vùng da / mặt
  float detail = toOklab(s2l(orig)).x - lab.x;          // chi tiết nhỏ bị làm mịn mất (mắt, kính, miệng)
  vec3 L3;      // màu kết quả trong OKLab
  bool isLab = true;
  vec3 col;
  if (u_mode == 1){
    // bảng màu: chọn màu theo đa số trong lưới 3×3 (bỏ các đốm lẻ), hòa thì lấy tâm
    int votes[16];
    for (int k = 0; k < 16; k++) votes[k] = 0;
    int ci = 0;
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
      ivec2 q = clamp(p + ivec2(round(vec2(i, j) * u_vote)), ivec2(0), ts - 1);
      int bi = nearestPal(toOklab(s2l(texelFetch(u_sm, q, 0).rgb)));
      votes[bi] += (i == 0 && j == 0) ? 2 : 1;
      if (i == 0 && j == 0) ci = bi;
    }
    int bk = ci;
    for (int k = 0; k < 16; k++){ if (k >= u_nPal) break; if (votes[k] > votes[bk]) bk = k; }
    L3 = palColor(bk);
    // da giữ màu của chính nó (chỉ gom nhẹ độ sáng) để không vỡ thành mảng nâu
    vec3 own = vec3(mix(levelL(lab.x), stretchL(lab.x), 0.55), lab.yz * (1.0 + u_sat));
    L3 = mix(L3, own, sk * 0.85);
  } else if (u_mode == 4){
    L3 = u_nPal > 0 ? palColor(nearestPal(lab)) : vec3(levelL(lab.x), lab.yz * (1.0 + u_sat));
    L3 = mix(L3, vec3(levelL(lab.x), lab.yz * (1.0 + u_sat)), sk * 0.8);
  } else if (u_mode == 2){
    // chì: giấy + bóng nhẹ theo mức sáng + hạt giấy
    isLab = false;
    float L = levelL(lab.x);
    float grain = (hash(floor(gu)) - 0.5) * 0.035 * (0.4 + u_texture);
    vec3 paper = vec3(0.965, 0.95, 0.92);
    col = paper * mix(1.0, 0.55 + 0.45 * L, 0.55) + grain;
  } else if (u_mode == 3){
    // màu nước: mảng màu mềm + vệt loang + mép đậm (sắc tố đọng ở biên) + giấy
    float L = mix(levelL(lab.x), stretchL(lab.x), 0.35);
    float wash = vnoise(gu / 45.0) * 0.55 + vnoise(gu / 14.0) * 0.3 + vnoise(gu / 4.0) * 0.15;
    L += (wash - 0.5) * 0.13;
    vec2 ab = lab.yz * (1.0 + u_sat) * (0.75 + 0.45 * wash);
    float edge = smoothstep(0.003, 0.025, abs(g.y - g.x));
    L -= edge * 0.09;
    ab *= 1.0 + edge * 0.3;
    L = mix(L, 1.0, 0.2);                        // sắc tố trong, thấy giấy
    L3 = vec3(L, ab);
  } else {
    // giữ một chút biến thiên trong mảng để không bị bệt
    float L = mix(levelL(lab.x), stretchL(lab.x), mix(0.15, 0.6, sk));
    L3 = vec3(L, lab.yz * (1.0 + u_sat));
  }
  if (isLab){
    // trả lại một phần chi tiết nhỏ trên da/mặt để giữ nét mắt, kính, miệng
    if (u_mode != 4) L3.x += detail * mix(0.12, 0.55, sk);
    // pastel: nâng tối, giảm gắt, hơi ấm (giữ độ tương phản ở nét mặt)
    float pa = u_pastel * (1.0 - 0.35 * sk);
    L3.x = mix(L3.x, 0.5 + 0.47 * L3.x, pa * 0.85);
    L3.yz *= 1.0 - 0.35 * pa;
    L3.y += 0.006 * pa; L3.z += 0.008 * pa;
    // má hồng (theo điểm mốc khuôn mặt)
    float bl = 0.0;
    for (int k = 0; k < 12; k++){
      if (k >= u_nCheeks) break;
      vec3 ck = u_cheeks[k];
      float d = length(gp - ck.xy * u_outSize) / max(ck.z * max(u_outSize.x, u_outSize.y), 1.0);
      bl = max(bl, exp(-d * d * 2.2));
    }
    if (u_blush > 0.0 && bl > 0.001){
      vec3 pink = vec3(max(L3.x - 0.02, 0.62), 0.085, 0.035);
      L3 = mix(L3, pink, bl * u_blush * 0.55);
    }
    col = l2s(clamp(fromOklab(L3), 0.0, 1.0));
  }
  // giấy cho màu nước
  if (u_mode == 3){
    float fib = vnoise(gu * 0.9) * 0.5 + hash(floor(gu * 1.7)) * 0.5;
    col *= 1.0 - (fib - 0.5) * 0.12 * (0.3 + u_texture);
  }
  // Nét viền: phía tối của cạnh (lớp rộng sáng hơn lớp hẹp)
  float e = max(0.0, g.y - g.x);
  float thr = u_thr * (1.0 + 0.5 * u_faceSoft * fm);
  float line = smoothstep(thr, thr * 2.6, e) * u_lineStr;
  // màu nét: đen (0) → màu của mảng, đậm hơn (1)
  vec3 dark = u_mode == 2 ? vec3(0.18, 0.17, 0.16) : vec3(0.06, 0.05, 0.07);
  vec3 cl = toOklab(s2l(clamp(col, 0.0, 1.0)));
  vec3 tinted = l2s(clamp(fromOklab(vec3(cl.x * 0.42, cl.yz * 1.25 + vec2(0.012, 0.018) * (1.0 - length(cl.yz) * 6.0))), 0.0, 1.0));
  vec3 ink = mix(dark, tinted, u_lineTone);
  col = mix(col, ink, clamp(line, 0.0, 1.0));
  o = vec4(mix(orig, clamp(col, 0.0, 1.0), u_mix), 1.0);
}`;


// ---------------------------------------------------------------- làm đẹp chân dung
// Mặt nạ (theo toạ độ ảnh nguồn, trong khung u_mRect): tex1 = da, mắt, môi, răng; tex2 = quầng thâm, má, mày, cỡ mặt.
const BEAUTY_COMMON = FACE_MASK + `
uniform sampler2D u_mask1; uniform sampler2D u_mask2;
uniform vec3 u_m0; uniform vec3 u_m1; uniform vec2 u_srcSize; uniform vec4 u_mRect; uniform float u_noLm;
vec2 maskUV(vec2 tp){
  vec2 p = u_tileOrigin + tp / u_scale;
  vec2 sp = vec2(dot(u_m0, vec3(p, 1.0)), dot(u_m1, vec3(p, 1.0))) / u_srcSize;
  return (sp - u_mRect.xy) / u_mRect.zw;
}
float inRect(vec2 uv){ return step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0); }
vec3 bOk(vec3 c){
  float l = 0.4122214708*c.r + 0.5363325363*c.g + 0.0514459929*c.b;
  float m = 0.2119034982*c.r + 0.6806995451*c.g + 0.1073969566*c.b;
  float s = 0.0883024619*c.r + 0.2817188376*c.g + 0.6299787005*c.b;
  l = sign(l)*pow(abs(l), 1.0/3.0); m = sign(m)*pow(abs(m), 1.0/3.0); s = sign(s)*pow(abs(s), 1.0/3.0);
  return vec3(0.2104542553*l + 0.7936177850*m - 0.0040720468*s, 1.9779984951*l - 2.4285922050*m + 0.4505937099*s, 0.0259040371*l + 0.7827717662*m - 0.8086757660*s);
}
vec3 bLin(vec3 c){
  float l = c.x + 0.3963377774*c.y + 0.2158037573*c.z, m = c.x - 0.1055613458*c.y - 0.0638541728*c.z, s = c.x - 0.0894841775*c.y - 1.2914855480*c.z;
  l = l*l*l; m = m*m*m; s = s*s*s;
  return vec3(4.0767416621*l - 3.3077115913*m + 0.2309699292*s, -1.2684380046*l + 2.6097574011*m - 0.3413193965*s, -0.0041960863*l - 0.7034186147*m + 1.7076147010*s);
}`;

// Làm mịn song phương tách lớp, chỉ chạy trong vùng mặt; bán kính theo cỡ khuôn mặt tại điểm đó.
const FS_BSMOOTH = COMMON + BEAUTY_COMMON + `
uniform sampler2D u_src; uniform vec2 u_dir; uniform float u_sr; uniform float u_long; uniform float u_fallbackFace;
void main(){
  vec2 tp = fragPx(); ivec2 p = ivec2(tp); ivec2 ts = textureSize(u_src, 0);
  vec3 c = texelFetch(u_src, p, 0).rgb;
  vec2 uv = maskUV(tp);
  float ir = inRect(uv);
  vec4 a = texture(u_mask1, uv) * ir, b = texture(u_mask2, uv) * ir;
  float act = max(max(a.r, a.g), b.b);
  float fs = u_noLm > 0.5 ? u_fallbackFace : b.a;
  if (act < 0.004 || fs <= 0.0){ o = vec4(c, 1.0); return; }
  float sigma = max(0.8, 0.018 * fs * u_long * u_scale);
  float stp = max(1.0, 2.5 * sigma / 12.0);
  int R = min(12, int(ceil(2.5 * sigma / stp)));
  vec3 acc = vec3(0.0); float ws = 0.0;
  for (int i = -R; i <= R; i++){
    float d = float(i) * stp;
    ivec2 q = clamp(p + ivec2(round(u_dir * d)), ivec2(0), ts - 1);
    vec3 v = texelFetch(u_src, q, 0).rgb;
    vec3 dc = v - c;
    float w = exp(-d * d / (2.0 * sigma * sigma) - dot(dc, dc) / (2.0 * u_sr * u_sr));
    acc += v * w; ws += w;
  }
  o = vec4(acc / ws, 1.0);
}`;

const FS_BEAUTY = COMMON + BEAUTY_COMMON + `
uniform sampler2D u_src; uniform sampler2D u_sm;
uniform float u_skin, u_bright, u_eyes, u_teeth, u_lips, u_blush, u_under, u_brows;
uniform vec3 u_lip; // (a, b, tự nhiên?)
uniform float u_lipL; // độ sáng son (OKLab L), 0 = giữ
void main(){
  vec2 tp = fragPx(); ivec2 p = ivec2(tp);
  vec3 c = texelFetch(u_src, p, 0).rgb;
  vec2 uv = maskUV(tp);
  float ir = inRect(uv);
  vec4 a = texture(u_mask1, uv) * ir, b = texture(u_mask2, uv) * ir;
  if (max(max(max(a.r, a.g), max(a.b, a.a)), max(max(b.r, b.g), b.b)) < 0.004){ o = vec4(c, 1.0); return; }
  vec3 sm = texelFetch(u_sm, p, 0).rgb;
  vec3 L0 = bOk(s2l(c)), Ls = bOk(s2l(sm));
  vec3 L = L0;
  float d = L0.x - Ls.x;                       // chi tiết (lỗ chân lông, mụn, nếp)
  float sk = a.r * mix(0.35, 1.0, skinMask(c));
  // Da: giữ một phần chi tiết để không bị "nhựa"; đốm tối (mụn, thâm) bị xóa mạnh hơn.
  float keep = mix(0.5, 0.1, u_skin);
  if (d < 0.0) keep *= mix(1.0, 0.35, smoothstep(0.012, 0.05, -d));
  float k = sk * smoothstep(0.0, 0.2, u_skin);
  L.x = mix(L0.x, Ls.x + d * keep, k);
  L.yz = mix(L0.yz, Ls.yz, k * 0.85 * u_skin);
  float roll = 1.0 - smoothstep(0.78, 0.96, L.x);
  L.x += (u_bright * 0.07 * sk + u_under * 0.08 * b.r) * roll;
  L.yz *= 1.0 - 0.3 * u_under * b.r;
  // Mắt: tăng tương phản cục bộ, làm trắng lòng trắng (bớt đỏ)
  float e = a.g * u_eyes;
  L.x += e * (0.9 * d + 0.035 * smoothstep(0.5, 0.78, L0.x));
  L.y -= e * max(L.y, 0.0) * 0.5 * smoothstep(0.55, 0.78, L0.x);
  // Lông mày: đậm và rõ hơn ở sợi lông (tối hơn nền)
  float br = b.b * u_brows;
  L.x -= br * (0.05 * smoothstep(0.0, 0.03, -d) + 0.6 * max(-d, 0.0));
  // Răng: chỉ phần sáng, không đỏ (tránh lợi, môi)
  float t = a.a * u_teeth * smoothstep(0.5, 0.68, L0.x) * (1.0 - smoothstep(0.035, 0.08, L0.y));
  L.z = mix(L.z, min(L.z, 0.004), t * 0.85);
  L.y *= 1.0 - 0.45 * t;
  L.x += t * 0.035 * roll;
  // Môi
  float lp = a.b * u_lips;
  if (lp > 0.001){
    float C = length(L.yz);
    vec2 tgt = u_lip.z > 0.5 ? normalize(L.yz + vec2(1e-4)) * max(C * 1.35, 0.09) : u_lip.xy;
    L.yz = mix(L.yz, tgt, min(1.0, lp * (u_lip.z > 0.5 ? 0.95 : 0.9)));
    // son màu: kéo độ sáng về độ sáng của màu son (giữ vân môi qua phần chi tiết d)
    if (u_lip.z < 0.5 && u_lipL > 0.0) L.x = mix(L.x, u_lipL + d, min(1.0, lp * 0.75));
  }
  // Má hồng (chỉ trên da)
  float bl = b.g * u_blush * sk;
  L.yz += vec2(0.085, 0.02) * bl;
  L.x -= 0.015 * bl;
  o = vec4(l2s(clamp(bLin(L), 0.0, 1.0)), 1.0);
}`;

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false });
    if (!gl) throw new Error('Trình duyệt không hỗ trợ WebGL2.');
    this.gl = gl;
    this.floatOK = !!gl.getExtension('EXT_color_buffer_float');
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.vao = gl.createVertexArray();
    this.progs = {
      geo: this._prog(FS_GEO), lum: this._prog(FS_LUM), bilat: this._prog(FS_BILAT), gauss: this._prog(FS_GAUSS),
      denoise: this._prog(FS_DENOISE), main: this._prog(FS_MAIN), sharp: this._prog(FS_SHARP),
      cbilat: this._prog(FS_CBILAT), dog: this._prog(FS_DOG), toon: this._prog(FS_TOON),
      bsmooth: this._prog(FS_BSMOOTH), beauty: this._prog(FS_BEAUTY),
    };
    this.targets = new Map();
    this.baseKey = null;
  }

  _prog(fs) {
    const gl = this.gl;
    const mk = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    p.loc = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const u = gl.getActiveUniform(p, i);
      const name = u.name.replace(/\[0\]$/, '');
      p.loc[name] = gl.getUniformLocation(p, u.name);
    }
    return p;
  }

  _tex(w, h, float = true, filter = null) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE15); // đơn vị riêng: không đè lên texture đang gắn cho lượt vẽ
    gl.bindTexture(gl.TEXTURE_2D, t);
    if (float && this.floatOK) gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    else gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    const f = filter || gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  _target(name, w, h) {
    const k = name;
    let t = this.targets.get(k);
    if (t && t.w === w && t.h === h) return t;
    const gl = this.gl;
    if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    const tex = this._tex(w, h);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    t = { tex, fb, w, h };
    this.targets.set(k, t);
    return t;
  }

  _uploadImage(img, mipmap) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE15); // đơn vị riêng: không đè lên texture đang gắn cho lượt vẽ
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (mipmap) gl.generateMipmap(gl.TEXTURE_2D);
    return t;
  }

  // Mặt nạ làm đẹp: {key, w, h, rect:[x,y,w,h] chuẩn hóa theo ảnh nguồn, m1, m2: Uint8Array RGBA, noLm, maxFace}.
  setBeautyMasks(M) {
    const gl = this.gl;
    if (this.beauty && this.beauty.key === M.key) return;
    if (this.beauty) { gl.deleteTexture(this.beauty.t1); gl.deleteTexture(this.beauty.t2); }
    const up = (data) => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE15);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, M.w, M.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.beauty = { key: M.key, t1: up(M.m1), t2: up(M.m2), rect: M.rect, noLm: !!M.noLm, maxFace: M.maxFace || 0.25 };
  }
  static beautyOn(recipe) {
    const b = recipe.beauty;
    return !!(b && b.maskKey && ['skin', 'bright', 'eyes', 'teeth', 'lips', 'blush', 'under', 'brows'].some((k) => b[k] > 0));
  }
  beautyMargin(recipe) {
    if (!Renderer.beautyOn(recipe) || !this.beauty) return 0;
    return Math.ceil(2.5 * 0.018 * this.beauty.maxFace * Math.max(this.W, this.H)) + 4;
  }

  _beautyUniforms(p, geo, tileOrigin, scale) {
    const gl = this.gl, B = this.beauty;
    gl.uniform2f(p.loc.u_tileOrigin, tileOrigin[0], tileOrigin[1]);
    gl.uniform1f(p.loc.u_scale, scale);
    gl.uniform2f(p.loc.u_outSize, geo.outW, geo.outH);
    gl.uniform3fv(p.loc.u_m0, geo.m0); gl.uniform3fv(p.loc.u_m1, geo.m1);
    gl.uniform2f(p.loc.u_srcSize, this.W, this.H);
    gl.uniform4fv(p.loc.u_mRect, B.rect);
    gl.uniform1f(p.loc.u_noLm, B.noLm ? 1 : 0);
    if (p.loc.u_nFaces) gl.uniform1i(p.loc.u_nFaces, 0);
    this._bind(p, 'u_mask1', B.t1, 6);
    this._bind(p, 'u_mask2', B.t2, 7);
  }

  // Làm đẹp: srcT → target (null = canvas).
  _beauty(b, geo, srcT, tw, th, tileOrigin, scale, final, flip) {
    const gl = this.gl;
    const ps = this.progs.bsmooth;
    const t1 = this._target('bsm1', tw, th), t2 = this._target('bsm2', tw, th);
    const sr = 0.045 + 0.06 * (b.skin || 0) / 100;
    for (const [src, dst, dir] of [[srcT, t1, [1, 0]], [t1, t2, [0, 1]]]) {
      gl.useProgram(ps);
      this._bind(ps, 'u_src', src.tex, 0);
      this._beautyUniforms(ps, geo, tileOrigin, scale);
      gl.uniform2f(ps.loc.u_dir, dir[0], dir[1]);
      gl.uniform1f(ps.loc.u_sr, sr);
      gl.uniform1f(ps.loc.u_long, Math.max(this.W, this.H));
      gl.uniform1f(ps.loc.u_fallbackFace, this.beauty.maxFace);
      this._draw(ps, dst, tw, th);
    }
    const pb = this.progs.beauty;
    gl.useProgram(pb);
    this._bind(pb, 'u_src', srcT.tex, 0);
    this._bind(pb, 'u_sm', t2.tex, 1);
    this._beautyUniforms(pb, geo, tileOrigin, scale);
    const f = (k) => Math.max(0, (b[k] || 0) / 100);
    for (const k of ['skin', 'bright', 'eyes', 'teeth', 'lips', 'blush', 'under', 'brows']) gl.uniform1f(pb.loc['u_' + k], this.beauty.noLm && !['skin', 'bright'].includes(k) ? 0 : f(k));
    const lc = b.lipLab || null;
    gl.uniform3f(pb.loc.u_lip, lc ? lc[0] : 0, lc ? lc[1] : 0, lc ? 0 : 1);
    gl.uniform1f(pb.loc.u_lipL, lc && lc[2] ? lc[2] : 0);
    this._draw(pb, final, tw, th, flip);
  }

  // source: ImageBitmap gốc (full-res). preview: ImageBitmap đã thu nhỏ để xem trước.
  setSource(source, preview) {
    const gl = this.gl;
    if (this.srcTex) gl.deleteTexture(this.srcTex);
    this.source = source;
    this.W = source.width; this.H = source.height;
    this.srcTex = this._uploadImage(preview, true);
    this.previewScale = preview.width / source.width;
    this.baseKey = null;
    if (this.beauty) { this.gl.deleteTexture(this.beauty.t1); this.gl.deleteTexture(this.beauty.t2); this.beauty = null; }
  }

  // Hình học: trả về kích thước ảnh xuất và ma trận affine (điểm ảnh xuất -> điểm ảnh nguồn).
  geometry(recipe) {
    const W = this.W, H = this.H;
    const th = ((recipe.rotate || 0) * Math.PI) / 180;
    const ca = Math.abs(Math.cos(th)), sa = Math.abs(Math.sin(th));
    const k = Math.min(W / (W * ca + H * sa), H / (W * sa + H * ca));
    const aw = W * k, ah = H * k;
    const crop = recipe.crop || { x: 0, y: 0, w: 1, h: 1 };
    const x0 = (W - aw) / 2 + crop.x * aw, y0 = (H - ah) / 2 + crop.y * ah;
    const outW = Math.max(1, Math.round(crop.w * aw)), outH = Math.max(1, Math.round(crop.h * ah));
    const cx = W / 2, cy = H / 2;
    const c = Math.cos(-th), s = Math.sin(-th);
    // s = R(-θ) (p + (x0,y0) - c) + c
    const tx = c * (x0 - cx) - s * (y0 - cy) + cx;
    const ty = s * (x0 - cx) + c * (y0 - cy) + cy;
    const m0 = [c, -s, tx], m1 = [s, c, ty];
    // điểm nguồn (chuẩn hóa) -> điểm xuất (chuẩn hóa)
    const toOut = (nx, ny) => {
      const sx = nx * W - cx, sy = ny * H - cy;
      const cc = Math.cos(th), ss = Math.sin(th);
      const qx = cc * sx - ss * sy + cx - x0, qy = ss * sx + cc * sy + cy - y0;
      return [qx / outW, qy / outH];
    };
    return { outW, outH, m0, m1, toOut, key: `${recipe.rotate || 0}|${JSON.stringify(recipe.crop || null)}|${W}x${H}` };
  }

  _draw(prog, target, w, h, flip = false) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(prog);
    gl.uniform2f(prog.loc.u_size, w, h);
    gl.uniform1i(prog.loc.u_flip, flip ? 1 : 0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  _bind(prog, name, tex, unit) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(prog.loc[name], unit);
  }

  _geoPass(target, w, h, geo, tileOrigin, scale, srcTex, regionOrigin, regionSize, bicubic) {
    const gl = this.gl, p = this.progs.geo;
    gl.useProgram(p);
    this._bind(p, 'u_src', srcTex, 0);
    gl.uniform2f(p.loc.u_tileOrigin, tileOrigin[0], tileOrigin[1]);
    gl.uniform1f(p.loc.u_scale, scale);
    gl.uniform3fv(p.loc.u_m0, geo.m0);
    gl.uniform3fv(p.loc.u_m1, geo.m1);
    gl.uniform2f(p.loc.u_regionOrigin, regionOrigin[0], regionOrigin[1]);
    gl.uniform2f(p.loc.u_regionSize, regionSize[0], regionSize[1]);
    gl.uniform1i(p.loc.u_bicubic, bicubic ? 1 : 0);
    this._draw(p, target, w, h);
  }

  // Lớp nền độ sáng cho toàn ảnh xuất (chỉ tính lại khi hình học thay đổi).
  _ensureBase(geo) {
    if (this.baseKey === geo.key) return;
    const gl = this.gl;
    const fit = (maxSide) => {
      const s = maxSide / Math.max(geo.outW, geo.outH);
      return [Math.max(4, Math.round(geo.outW * s)), Math.max(4, Math.round(geo.outH * s))];
    };
    const [w2, h2] = fit(512), [w1, h1] = fit(256);
    const lowRGB2 = this._target('lowRGB2', w2, h2), lowRGB1 = this._target('lowRGB1', w1, h1);
    this._geoPass(lowRGB2, w2, h2, geo, [0, 0], w2 / geo.outW, this.srcTex, [0, 0], [this.W, this.H], false);
    this._geoPass(lowRGB1, w1, h1, geo, [0, 0], w1 / geo.outW, this.srcTex, [0, 0], [this.W, this.H], false);
    const lum2 = this._target('lum2', w2, h2), lum1 = this._target('guide', w1, h1);
    const pl = this.progs.lum;
    gl.useProgram(pl); this._bind(pl, 'u_src', lowRGB2.tex, 0); this._draw(pl, lum2, w2, h2);
    gl.useProgram(pl); this._bind(pl, 'u_src', lowRGB1.tex, 0); this._draw(pl, lum1, w1, h1);
    // Nền song phương (256)
    const pb = this.progs.bilat, tmp1 = this._target('tmp1', w1, h1), base = this._target('base', w1, h1);
    gl.useProgram(pb); this._bind(pb, 'u_src', lum1.tex, 0);
    gl.uniform2f(pb.loc.u_dir, 1, 0); gl.uniform1f(pb.loc.u_sigmaS, 7); gl.uniform1f(pb.loc.u_sigmaR, 1.0);
    this._draw(pb, tmp1, w1, h1);
    gl.useProgram(pb); this._bind(pb, 'u_src', tmp1.tex, 0);
    gl.uniform2f(pb.loc.u_dir, 0, 1); gl.uniform1f(pb.loc.u_sigmaS, 7); gl.uniform1f(pb.loc.u_sigmaR, 1.0);
    this._draw(pb, base, w1, h1);
    // Nền tầm trung (512)
    const pg = this.progs.gauss, tmp2 = this._target('tmp2', w2, h2), mid = this._target('mid', w2, h2);
    gl.useProgram(pg); this._bind(pg, 'u_src', lum2.tex, 0);
    gl.uniform2f(pg.loc.u_dir, 1, 0); gl.uniform1f(pg.loc.u_sigma, 4);
    this._draw(pg, tmp2, w2, h2);
    gl.useProgram(pg); this._bind(pg, 'u_src', tmp2.tex, 0);
    gl.uniform2f(pg.loc.u_dir, 0, 1); gl.uniform1f(pg.loc.u_sigma, 4);
    this._draw(pg, mid, w2, h2);
    this.baseKey = geo.key;
  }

  static gainsFor(recipe) {
    const p = recipe.params;
    const t = (p.temperature || 0) / 100, m = (p.tint || 0) / 100;
    let g = [recipe.wbGains[0] * (1 + 0.28 * t), recipe.wbGains[1] * (1 - 0.18 * m), recipe.wbGains[2] * (1 - 0.28 * t)];
    const k = 1 / (0.2126 * g[0] + 0.7152 * g[1] + 0.0722 * g[2]);
    return g.map((x) => x * k);
  }

  // Dựng một ô: srcTex/region là ảnh nguồn; kết quả vẽ vào `final` (null = canvas).
  _renderTile(recipe, geo, opts) {
    const gl = this.gl;
    const { tw, th, tileOrigin, scale, srcTex, regionOrigin, regionSize, bicubic, final, flip, noiseSigma } = opts;
    const P = recipe.params;
    const geoT = this._target('geoT', tw, th);
    this._geoPass(geoT, tw, th, geo, tileOrigin, scale, srcTex, regionOrigin, regionSize, bicubic);
    let cur = geoT;
    if (P.denoise > 0) {
      const dn = this._target('dnT', tw, th), pd = this.progs.denoise;
      gl.useProgram(pd); this._bind(pd, 'u_src', geoT.tex, 0);
      gl.uniform1f(pd.loc.u_amount, P.denoise / 100);
      gl.uniform1f(pd.loc.u_sigma, Math.max(0.002, noiseSigma * Math.min(1, scale * 1.2)));
      this._draw(pd, dn, tw, th);
      cur = dn;
    }
    const mainT = this._target('mainT', tw, th), pm = this.progs.main;
    gl.useProgram(pm);
    this._bind(pm, 'u_img', cur.tex, 0);
    this._bind(pm, 'u_base', this.targets.get('base').tex, 1);
    this._bind(pm, 'u_guide', this.targets.get('guide').tex, 2);
    this._bind(pm, 'u_mid', this.targets.get('mid').tex, 3);
    gl.uniform2f(pm.loc.u_tileOrigin, tileOrigin[0], tileOrigin[1]);
    gl.uniform1f(pm.loc.u_scale, scale);
    gl.uniform2f(pm.loc.u_outSize, geo.outW, geo.outH);
    gl.uniform3fv(pm.loc.u_gains, Renderer.gainsFor(recipe));
    gl.uniform1f(pm.loc.u_ev, P.exposure);
    gl.uniform1f(pm.loc.u_contrast, P.contrast / 100);
    gl.uniform1f(pm.loc.u_hl, P.highlights / 100);
    gl.uniform1f(pm.loc.u_sh, P.shadows / 100);
    gl.uniform1f(pm.loc.u_wh, P.whites / 100);
    gl.uniform1f(pm.loc.u_bk, P.blacks / 100);
    gl.uniform1f(pm.loc.u_vib, P.vibrance / 100);
    gl.uniform1f(pm.loc.u_sat, P.saturation / 100);
    gl.uniform1f(pm.loc.u_clar, P.clarity / 100);
    gl.uniform1f(pm.loc.u_face, P.faceLight / 100);
    const faces = (recipe.faces || []).slice(0, 6);
    const fv = new Float32Array(24);
    faces.forEach((f, i) => {
      const c = geo.toOut(f.x + f.w / 2, f.y + f.h / 2);
      // bán kính theo toạ độ xuất chuẩn hóa (mở rộng để phủ cả trán, cằm)
      fv.set([c[0], c[1], (f.w * this.W * 0.75) / geo.outW, (f.h * this.H * 0.8) / geo.outH], i * 4);
    });
    gl.uniform4fv(pm.loc.u_faces, fv);
    gl.uniform1i(pm.loc.u_nFaces, faces.length);
    this._draw(pm, mainT, tw, th);
    const beauty = Renderer.beautyOn(recipe) && this.beauty && this.beauty.key === recipe.beauty.maskKey;
    if (recipe.cartoon && recipe.cartoon.style && recipe.cartoon.style !== 'none') {
      let src = mainT;
      if (beauty) { src = this._target('beautyT', tw, th); this._beauty(recipe.beauty, geo, mainT, tw, th, tileOrigin, scale, src, false); }
      this._cartoon(recipe.cartoon, geo, src, tw, th, tileOrigin, scale, fv, faces.length, final, flip);
      return;
    }
    const ps = this.progs.sharp;
    gl.useProgram(ps); this._bind(ps, 'u_src', mainT.tex, 0);
    const sAmt = (P.sharpen / 100) * 1.8 * (scale < 1 ? Math.min(1, Math.max(0.45, scale * 1.5)) : 1);
    gl.uniform1f(ps.loc.u_amount, sAmt);
    gl.uniform1f(ps.loc.u_thr, 0.006 + 1.5 * noiseSigma * Math.min(1, scale) * (1 - P.denoise / 150));
    if (beauty) {
      const sh = this._target('sharpT', tw, th);
      this._draw(ps, sh, tw, th, false);
      this._beauty(recipe.beauty, geo, sh, tw, th, tileOrigin, scale, final, flip);
      return;
    }
    this._draw(ps, final, tw, th, flip);
  }


  // Kích thước (px của ô) của các bước hoạt hình; đơn vị = 1/1000 cạnh dài ảnh xuất.
  static cartoonSizes(c, geo, scale) {
    const unit = (Math.max(geo.outW, geo.outH) / 1000) * scale;
    const sm = (c.smooth || 0) / 100;
    const sigma = Math.max(0.5, (0.6 + sm * (c.mode === 'palette' ? 7 : 4.6)) * unit);
    const iters = sm > 0.01 ? (sm > 0.6 ? 3 : 2) : 0;
    const s1 = Math.max(0.7, (c.lineWidth || 1) * unit * 0.9);
    return { unit, sigma, iters, s1, s2: s1 * 1.6, sr: 0.04 + sm * (c.mode === 'palette' ? 0.17 : 0.09) };
  }
  // Lề cần thêm cho mỗi ô khi xuất full-res (để kết quả giữa các ô liền mạch).
  static cartoonMargin(c, geo) {
    if (!c || !c.style || c.style === 'none') return 0;
    const z = Renderer.cartoonSizes(c, geo, 1);
    const px = c.mode === 'pixel' ? (c.pixelSize || 8) * z.unit : 0;
    return Math.ceil(z.iters * Math.min(2.5 * z.sigma, 12 * Math.max(1, z.sigma / 4)) + 3 * z.s2 + px + 6);
  }

  _cartoon(c, geo, srcT, tw, th, tileOrigin, scale, fv, nFaces, final, flip) {
    const gl = this.gl;
    const z = Renderer.cartoonSizes(c, geo, scale);
    const setFace = (p) => {
      gl.uniform4fv(p.loc.u_faces, fv); gl.uniform1i(p.loc.u_nFaces, nFaces);
      gl.uniform2f(p.loc.u_tileOrigin, tileOrigin[0], tileOrigin[1]);
      gl.uniform1f(p.loc.u_scale, scale); gl.uniform2f(p.loc.u_outSize, geo.outW, geo.outH);
    };
    // 1) làm mịn giữ cạnh nhiều lượt
    const A = this._target('cA', tw, th), B = this._target('cB', tw, th);
    const pb = this.progs.cbilat;
    let cur = srcT;
    const step = Math.max(1, z.sigma / 4);
    for (let i = 0; i < z.iters; i++) {
      for (const [dir, dst] of [[[1, 0], A], [[0, 1], B]]) {
        gl.useProgram(pb); this._bind(pb, 'u_src', cur.tex, 0); setFace(pb);
        gl.uniform2f(pb.loc.u_dir, dir[0], dir[1]);
        gl.uniform1f(pb.loc.u_sigma, z.sigma); gl.uniform1f(pb.loc.u_sr, z.sr); gl.uniform1f(pb.loc.u_step, step);
        gl.uniform1f(pb.loc.u_faceSoft, (c.faceSoft || 0) / 100);
        this._draw(pb, dst, tw, th);
        cur = dst;
      }
    }
    // 2) DoG cho nét viền (trên ảnh đã làm mịn)
    const D1 = this._target('dA', tw, th), D2 = this._target('dB', tw, th);
    const pd = this.progs.dog;
    const dstep = Math.max(1, z.s2 / 5);
    gl.useProgram(pd); this._bind(pd, 'u_src', cur.tex, 0);
    gl.uniform2f(pd.loc.u_dir, 1, 0); gl.uniform1f(pd.loc.u_s1, z.s1); gl.uniform1f(pd.loc.u_s2, z.s2);
    gl.uniform1i(pd.loc.u_fromRGB, 1); gl.uniform1f(pd.loc.u_step, dstep);
    this._draw(pd, D1, tw, th);
    gl.useProgram(pd); this._bind(pd, 'u_src', D1.tex, 0);
    gl.uniform2f(pd.loc.u_dir, 0, 1); gl.uniform1i(pd.loc.u_fromRGB, 0);
    this._draw(pd, D2, tw, th);
    // 3) ghép
    const pt = this.progs.toon;
    gl.useProgram(pt);
    this._bind(pt, 'u_sm', cur.tex, 0); this._bind(pt, 'u_dog', D2.tex, 1); this._bind(pt, 'u_orig', srcT.tex, 2);
    setFace(pt);
    const mode = { palette: 1, sketch: 2, watercolor: 3, pixel: 4 }[c.mode] || 0;
    gl.uniform1i(pt.loc.u_mode, mode);
    gl.uniform1f(pt.loc.u_levels, c.levels || 4);
    gl.uniform1f(pt.loc.u_soft, (c.shadeSoft || 0) / 100);
    gl.uniform1f(pt.loc.u_sat, (c.saturation || 0) / 100);
    const ls = (c.lineStrength || 0) / 100;
    gl.uniform1f(pt.loc.u_lineStr, Math.min(1, ls * 1.25));
    // Ảnh dải sáng hẹp (ít tương phản) thì hạ ngưỡng nét tương ứng.
    const adapt = c.range ? Math.min(1, Math.max(0.35, (c.range[1] - c.range[0]) / 0.6)) : 1;
    gl.uniform1f(pt.loc.u_thr, (0.004 + 0.05 * Math.pow(1 - ls, 1.6)) * adapt);
    gl.uniform1f(pt.loc.u_mix, (c.mix ?? 100) / 100);
    gl.uniform1f(pt.loc.u_faceSoft, (c.faceSoft || 0) / 100);
    gl.uniform1f(pt.loc.u_unit, z.unit);
    const pal = new Float32Array(48);
    (c.palette || []).slice(0, 16).forEach((p, i) => pal.set(p, i * 3));
    gl.uniform3fv(pt.loc.u_pal, pal);
    gl.uniform1i(pt.loc.u_nPal, Math.min(16, (c.palette || []).length));
    const Lr = c.range || [0.15, 0.9];
    gl.uniform2f(pt.loc.u_Lr, Lr[0], Lr[1]);
    gl.uniform1f(pt.loc.u_vote, Math.max(1, z.unit * 1.5));
    gl.uniform1f(pt.loc.u_pastel, (c.pastel || 0) / 100);
    gl.uniform1f(pt.loc.u_lineTone, c.lineTone != null ? c.lineTone / 100 : (mode === 1 ? 0.8 : 0));
    gl.uniform1f(pt.loc.u_blush, (c.blush || 0) / 100);
    gl.uniform1f(pt.loc.u_texture, (c.texture ?? 50) / 100);
    gl.uniform1f(pt.loc.u_pixel, c.pixelSize || 8);
    const ch = new Float32Array(36);
    (c.cheeks || []).slice(0, 12).forEach((v, i) => ch.set(v, i * 3));
    gl.uniform3fv(pt.loc.u_cheeks, ch);
    gl.uniform1i(pt.loc.u_nCheeks, Math.min(12, (c.cheeks || []).length));
    this._draw(pt, final, tw, th, flip);
  }

  // Vẽ xem trước lên canvas. Trả về {w,h} điểm ảnh của canvas.
  renderPreview(recipe, maxW, maxH, noiseSigma = 0) {
    const geo = this.geometry(recipe);
    this._ensureBase(geo);
    const s = Math.min(maxW / geo.outW, maxH / geo.outH, 1);
    const w = Math.max(1, Math.round(geo.outW * s)), h = Math.max(1, Math.round(geo.outH * s));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this._renderTile(recipe, geo, {
      tw: w, th: h, tileOrigin: [0, 0], scale: w / geo.outW, srcTex: this.srcTex,
      regionOrigin: [0, 0], regionSize: [this.W, this.H], bicubic: w / geo.outW > this.previewScale * 0.9,
      final: null, flip: true, noiseSigma,
    });
    return { w, h, geo };
  }

  // Dựng ảnh nhỏ và đọc ra ImageData (dùng để phân tích lại "sau khi sửa").
  renderToImageData(recipe, maxSide, noiseSigma = 0) {
    const gl = this.gl;
    const geo = this.geometry(recipe);
    this._ensureBase(geo);
    const s = Math.min(1, maxSide / Math.max(geo.outW, geo.outH));
    const w = Math.max(1, Math.round(geo.outW * s)), h = Math.max(1, Math.round(geo.outH * s));
    const out = this._target8('readT', w, h);
    this._renderTile(recipe, geo, {
      tw: w, th: h, tileOrigin: [0, 0], scale: w / geo.outW, srcTex: this.srcTex,
      regionOrigin: [0, 0], regionSize: [this.W, this.H], bicubic: false, final: out, flip: false, noiseSigma,
    });
    const px = new Uint8ClampedArray(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return new ImageData(px, w, h);
  }

  _target8(name, w, h) {
    let t = this.targets.get(name);
    if (t && t.w === w && t.h === h) return t;
    const gl = this.gl;
    if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    const tex = this._tex(w, h, false);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    t = { tex, fb, w, h };
    this.targets.set(name, t);
    return t;
  }

  // Xuất full-res theo từng ô. Trả về canvas 2D chứa ảnh kết quả.
  async exportFull(recipe, noiseSigma = 0, onProgress = () => {}) {
    const gl = this.gl;
    const geo = this.geometry(recipe);
    this._ensureBase(geo);
    const OW = geo.outW, OH = geo.outH;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = OW; outCanvas.height = OH;
    const ctx = outCanvas.getContext('2d');
    const M = 8 + Renderer.cartoonMargin(recipe.cartoon, geo) + this.beautyMargin(recipe);
    const T = Math.min(2048, this.maxTex - 2 * M - 64);
    const cols = Math.ceil(OW / T), rows = Math.ceil(OH / T);
    let done = 0;
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        const ox = tx * T, oy = ty * T;
        const iw = Math.min(T, OW - ox), ih = Math.min(T, OH - oy);
        const ex = ox - M, ey = oy - M, ew = iw + 2 * M, eh = ih + 2 * M;
        // vùng nguồn cần cho ô này
        let sx0 = Infinity, sy0 = Infinity, sx1 = -Infinity, sy1 = -Infinity;
        for (const [px, py] of [[ex, ey], [ex + ew, ey], [ex, ey + eh], [ex + ew, ey + eh]]) {
          const sx = geo.m0[0] * px + geo.m0[1] * py + geo.m0[2];
          const sy = geo.m1[0] * px + geo.m1[1] * py + geo.m1[2];
          sx0 = Math.min(sx0, sx); sy0 = Math.min(sy0, sy); sx1 = Math.max(sx1, sx); sy1 = Math.max(sy1, sy);
        }
        const rx = Math.max(0, Math.floor(sx0) - 4), ry = Math.max(0, Math.floor(sy0) - 4);
        const rw = Math.min(this.W, Math.ceil(sx1) + 4) - rx, rh = Math.min(this.H, Math.ceil(sy1) + 4) - ry;
        const region = await createImageBitmap(this.source, rx, ry, rw, rh, { imageOrientation: 'none' });
        const rTex = this._uploadImage(region, false);
        region.close && region.close();
        const out = this._target8('exportT', ew, eh);
        this._renderTile(recipe, geo, {
          tw: ew, th: eh, tileOrigin: [ex, ey], scale: 1, srcTex: rTex,
          regionOrigin: [rx, ry], regionSize: [rw, rh], bicubic: true, final: out, flip: false, noiseSigma,
        });
        const px = new Uint8ClampedArray(iw * ih * 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
        gl.readPixels(M, M, iw, ih, gl.RGBA, gl.UNSIGNED_BYTE, px);
        gl.deleteTexture(rTex);
        ctx.putImageData(new ImageData(px, iw, ih), ox, oy);
        done++;
        onProgress(done / (cols * rows));
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    return outCanvas;
  }
}
