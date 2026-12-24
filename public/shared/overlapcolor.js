// 개선안(2차 피드백 '겹치면 구분이 확 가는 색'): 두 관객 색이 겹친 자리의 새 색.
// 물감 섞기(mixbox)만 하면 분홍+초록 = 회갈색, 이웃 색끼리 = 거의 같은 색이 되어 '새 색'이 잘 안 보였다.
// 이제 섞은 색을 Oklab(사람 눈에 고른 색 공간)에서 다듬는다:
//   ① 채도: 두 색 중 진한 쪽보다 흐리지 않게 (탁해지지 않음)
//   ② 밝기: 두 색 중 깊은 쪽보다 조금 더 깊게 (겹친 물감층처럼). 회복 모드의 아주 밝은 색이면 반대로 조금 더 밝게
//   ③ 그래도 두 색 중 하나와 거리 DISTINCT(Oklab 0.15)보다 가까우면, 가까운 색에서 멀어지는 쪽으로 색상을 돌리고 밝기를 더 옮긴다.
//      단 두 색의 색상각 차이가 작으면(6°~17°에서 0→1) 그만큼만: 같은 사람 색이 겹 바르기·종이와 섞여 조금 달라 보이는 것뿐이면
//      색상을 돌리지 않고 '깊고 진한 같은 색'이 된다 (표시 화면은 색만 보고 누가 칠했는지 모르므로, 내 선끼리 겹쳐도 엉뚱한 색이 나지 않게)
//   ④ 화면에 낼 수 있는 색 범위 밖이면 채도만 줄여 맞춘다
// 관객 팔레트 13색의 모든 짝(156)에서 새 색과 가까운 부모색의 거리 (Oklab): 물감 섞기만 하면 최소 0.024·중간 0.090 → 이제 최소 0.145·중간 0.150
// (0.08보다 가까워 구분이 어려운 짝 68 → 0). 회복 모드(아주 밝은 색)는 낼 수 있는 채도가 작아 중간 0.059 → 0.102, 어려운 짝 118 → 12.
// 같은 계산이 표시 화면 셰이더(renderer.js distinctMix)에 GLSL로 들어 있다. 둘을 함께 고친다. DOM 없음.
export const DISTINCT = 0.15;

const toLin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toSrgb = (v) => { v = Math.max(0, v); return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055; };

/** sRGB 0~1 → Oklab [L, a, b] */
export function toLab([R, G, B]) {
  const r = toLin(R), g = toLin(G), b = toLin(B);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
/** Oklab → 선형 sRGB (범위 밖이면 0~1을 벗어남) */
function labToLin([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const inGamut = (lab) => labToLin(lab).every((v) => v >= -0.002 && v <= 1.002);
export const labDist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
/** Oklab → sRGB 0~1 */
export const fromLab = (lab) => labToLin(lab).map((v) => Math.min(1, Math.max(0, toSrgb(v))));

/**
 * @param {number[]} a 아래 색 (sRGB 0~1) @param {number[]} b 새로 칠한 색 @param {number[]} m 둘을 물감으로 섞은 색
 * @param {number} bright 0~1 (새 색이 아주 밝은 회복 모드 색인 정도) @returns {number[]} 겹친 자리의 새 색 (sRGB 0~1)
 */
export function distinctMix(a, b, m, bright = 0, D = DISTINCT) {
  const A = toLab(a), B = toLab(b), M = toLab(m);
  const chroma = (x) => Math.hypot(x[1], x[2]);
  const hueOf = (x) => Math.atan2(x[2], x[1]);
  let L = (Math.min(M[0], A[0], B[0]) - 0.05) * (1 - bright) + (Math.max(M[0], A[0], B[0]) + 0.03) * bright;
  const C = Math.max(chroma(M) * 1.5, Math.max(chroma(A), chroma(B)) * 1.05);
  let h = chroma(M) > 1e-4 ? hueOf(M) : hueOf(chroma(A) > chroma(B) ? A : B);
  const sep = Math.abs(Math.atan2(Math.sin(hueOf(A) - hueOf(B)), Math.cos(hueOf(A) - hueOf(B))));
  D *= smooth(0.1, 0.3, sep) * smooth(0.015, 0.04, Math.min(chroma(A), chroma(B)));
  const at = (L2, k) => [L2, C * k * Math.cos(h), C * k * Math.sin(h)];
  let X = M;
  for (let it = 0; it < 4; it++) {
    L = Math.min(0.97, Math.max(0.3, L));
    let lo = 1;
    if (!inGamut(at(L, 1))) {
      lo = 0; let hi = 1;
      for (let i = 0; i < 7; i++) { const mid = (lo + hi) / 2; if (inGamut(at(L, mid))) lo = mid; else hi = mid; }
    }
    X = at(L, lo);
    const dA = labDist(X, A), dB = labDist(X, B);
    const gap = D - Math.min(dA, dB);
    if (gap <= 0) break;
    const N = dA < dB ? A : B;
    const dh = Math.atan2(Math.sin(h - hueOf(N)), Math.cos(h - hueOf(N)));
    h += (Math.abs(dh) < 1e-3 ? 1 : Math.sign(dh)) * Math.min(0.5, (gap / Math.max(C * lo, 0.06)) * 0.6);
    L += (bright * 1.4 - 0.7) * gap; // 보통 색은 더 깊게, 밝은 색(회복 모드)은 더 밝게
  }
  return fromLab(X);
}
