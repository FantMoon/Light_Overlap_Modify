// 서버·폰·표시 화면이 함께 쓰는 색 계산 (CIE L*a*b*, D65)
// '명도'는 모두 CIE L*(0~100) 기준이다.

const Xn = 0.95047, Yn = 1.0, Zn = 1.08883;

export const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const linearToSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
const finv = (t) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));

/** r,g,b: 0~255 → [L, a, b] */
export function rgbToLab(r, g, b) {
  const R = srgbToLinear(r / 255), G = srgbToLinear(g / 255), B = srgbToLinear(b / 255);
  const X = 0.4124564 * R + 0.3575761 * G + 0.1804375 * B;
  const Y = 0.2126729 * R + 0.7151522 * G + 0.0721750 * B;
  const Z = 0.0193339 * R + 0.1191920 * G + 0.9503041 * B;
  const fx = f(X / Xn), fy = f(Y / Yn), fz = f(Z / Zn);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** 선형 휘도 Y(0~1) → L* */
export const yToL = (Y) => 116 * f(Y) - 16;

/** L, C, h(도) → 선형이 아닌 sRGB 0~1 (범위 밖일 수 있음) */
function lchToRgbRaw(L, C, h) {
  const hr = (h * Math.PI) / 180;
  const a = C * Math.cos(hr), b = C * Math.sin(hr);
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const X = Xn * finv(fx), Y = Yn * finv(fy), Z = Zn * finv(fz);
  const R = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  const G = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
  const B = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
  return [R, G, B];
}

const inGamut = ([r, g, b]) => [r, g, b].every((v) => v >= -1e-4 && v <= 1 + 1e-4);

/** 해당 L, h에서 sRGB 안에 들어가는 최대 채도 */
export function maxChroma(L, h) {
  let lo = 0, hi = 150;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut(lchToRgbRaw(L, mid, h))) lo = mid; else hi = mid;
  }
  return lo;
}

/** L, h로 관객 색을 만든다. 채도는 범위 안에서 최대(상한 maxC). → '#rrggbb' */
export function lchToHex(L, h, maxC = 75) {
  const C = Math.min(maxC, maxChroma(L, h));
  const rgb = lchToRgbRaw(L, C, h).map((v) => Math.round(linearToSrgb(Math.min(1, Math.max(0, v))) * 255));
  return '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
}

export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// 색 계열: 따뜻한 피부 톤 → 따뜻한 계열, 차가운 피부 톤 → 차가운 계열 (각 180°)
export const FAMILIES = {
  warm: { start: -60, span: 180 }, // 자홍~빨강~주황~노랑~연두
  cool: { start: 120, span: 180 }, // 초록~청록~파랑~보라
};

/** family + 세부 위치 t(0~1) → 색상각 h(0~360) */
export function familyHue(family, t) {
  const fam = FAMILIES[family] || FAMILIES.warm;
  return (((fam.start + fam.span * Math.min(0.999, Math.max(0, t))) % 360) + 360) % 360;
}
