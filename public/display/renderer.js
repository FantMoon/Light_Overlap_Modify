// 물감식 혼색 렌더러 (WebGL2 + Mixbox)
//
// 텍스처 3장 + 보조 2장:
//   base : 고정된(dry) 선만 그린 캔버스
//   wet  : base + 아직 지울 수 있는(wet) 선 → 화면에 보이는 것
//   tmp  : 읽기용 복사본 (같은 텍스처를 읽으면서 쓸 수 없어서)
//   mask : 선 하나의 덮임 정도(재생용)
//
// 알파 채널 = '물감이 묻었는지'. 빈 종이(α=0)에 칠하면 그 색 그대로,
// 이미 물감이 있는 곳(α=1)에 칠하면 Mixbox로 mixT 비율만큼 섞이고 glaze만큼 깊어진다.
// (Mixbox 반반 섞기만으로는 명도가 두 색의 중간에 머물러 '겹칠수록 어두워짐'이 생기지 않는다.
//  그래서 물감층 효과(glaze)를 더하고, 밝은 색은 덮는 힘을 키워 다시 밝아질 수 있게 했다.)
import mixbox from '/vendor/mixbox/mixbox.esm.js';
import { strokeReach } from '/shared/brushreach.js';

export const STYLE_ID = { brush: 0, marker: 1, crayon: 2, watercolor: 3, spray: 4, bleed: 5 }; // 개선안: 수채·스프레이·번짐
export const PAPER = [0.965, 0.949, 0.918]; // 따뜻한 흰 종이

// 번짐 (개선안, 2차 피드백 '선 굵기에 비해 너무 안 퍼져 다른 붓과 구분이 안 된다 · 수묵화에 더 가깝게, 특정 나라 화풍은 아니게'):
// 물 먹은 종이에 먹이 스미는 모습. 붓결 줄무늬(특정 나라 붓글씨처럼 보이는 것)는 넣지 않는다. 다섯 겹:
//   ① 몸통: 털처럼 일어난 가장자리 + 먹의 농담(진하고 옅은 큰 얼룩) + 가장자리에 고인 먹
//   ② 번진 물기: 선 바깥으로 굵기의 0.5~2배 + 최소 몇 px까지 옅게 퍼지고, 퍼짐이 멈춘 곳에 물 자국 테두리
//   ③ 줄기: 선 가장자리에서 바깥으로 뻗는 가는 스밈 자국 (종이 섬유를 따라 휘어짐)
//   ④ 입자: 번진 물기 속에 걸린 먹 알갱이 (선에서 멀수록 드묾)
//   ⑤ 방울: 드문드문 튄 먹 방울 + 둘레의 옅은 물기
// 모양은 모두 '화면 좌표'의 해시로 정해진다 → 선분을 나눠 그려도(실시간), 처음부터 다시 그려도(재생) 같은 자리에 같은 모양이 나고,
// 물리 계산 없이 셰이더 한 번으로 끝난다. 테두리·고임은 '선에 수직인 거리'(side)로 재서 선분 이음매마다 둥근 자국이 생기지 않는다.
// 번짐이 닿는 거리 = BLEED_REACH (public/shared/brushreach.js. 렌더러 선분 상자·서버 획 상자가 같이 씀)
const BLEED = /* glsl */ `
float fbm3(vec2 p){ return vnoise2(p) * 0.5 + vnoise2(p * 2.07 + 11.3) * 0.3 + vnoise2(p * 4.3 + 5.1) * 0.2; }
float bleedCover(vec2 p, vec2 a, vec2 b, float r, float seed, float d, float side){
  float reach = r * 3.4 + 8.;          // = BLEED_REACH
  if (d > reach) return 0.;
  float S = max(1., r / 10.);          // 굵기에 비례하는 크기 (가는 선에서도 줄기·입자가 보이는 최소 크기 1px)
  // 종이 섬유: 세 방향(0°·60°·120°)으로 늘린 노이즈의 평균 → 선 방향과 상관없이 고르게
  vec2 q1 = vec2(-0.5 * p.x - 0.866 * p.y, 0.866 * p.x - 0.5 * p.y), q2 = vec2(-0.5 * p.x + 0.866 * p.y, -0.866 * p.x - 0.5 * p.y);
  float fib = (vnoise2(vec2(p.x * 0.07, p.y * 0.3) + seed * 7.) + vnoise2(vec2(q1.x * 0.07, q1.y * 0.3) + seed * 3.)
             + vnoise2(vec2(q2.x * 0.07, q2.y * 0.3) + seed * 5.)) / 3.;
  fib = clamp((fib - 0.5) * 1.8 + 0.5, 0., 1.);
  float blot = fbm3(p * 0.03 + seed * 19.);       // 물기가 많고 적은 큰 얼룩
  // ① 몸통
  float edge = r * (0.8 + 0.22 * fib + 0.18 * blot) + (vnoise2(p * 0.22 + seed * 23.) - 0.5) * 2.2 * S;
  float body = 1. - smoothstep(edge - 0.3 * r - 1., edge + 1., d);  // 몸통 가장자리는 번진 물기 쪽으로 부드럽게 풀린다 (윤곽선 없이)
  float tone = mix(0.6, 0.97, smoothstep(0.25, 0.8, fbm3(p * 0.012 + seed * 11.)));
  float pool = smoothstep(edge * 0.55, edge * 0.95, abs(side));
  float c = body * mix(tone, 1., pool * 0.45);
  if (d < edge * 0.75) return c;
  // ② 번진 물기 + 물 자국 테두리
  float hr = min(edge + r * (0.45 + 1.35 * smoothstep(0.25, 0.85, blot)) * (0.8 + 0.4 * fib) + 3. * S, reach - 1.5);
  float u = clamp((d - edge) / max(hr - edge, 1.), 0., 1.);
  float gran = mix(0.8, 1., vnoise2(p * 0.7 + seed * 29.)) * mix(0.85, 1.1, vnoise2(p * 0.08 + seed * 31.));
  float tide = smoothstep(hr - 3. * S - r * 0.15, hr - 0.8, abs(side)) * (1. - smoothstep(hr - 0.8, hr + 0.6, abs(side)));
  float halo = (mix(0.5, 0.12, smoothstep(0., 1., u)) * gran + 0.13 * tide) * (1. - smoothstep(hr - 1.5, hr + 0.6, d));
  c = max(c, halo);
  // ③ 줄기: 칸마다 후보 둘(반만 씀). 뿌리가 선 가장자리에 있는 것만 바깥쪽(± 크게 흔들림)으로 뻗는 머리카락처럼 가는 스밈 자국.
  //    (굵기를 끝까지 거의 같게: 뿌리가 굵고 끝이 뾰족하면 풀잎처럼 보인다.) 길이 ≤ 칸 크기라 이웃 칸만 보면 된다
  float C = r * 1.2 + 6.;
  vec2 ci = floor(p / C);
  vec2 ab = b - a; float l2 = dot(ab, ab);
  // 줄기 끝은 선에서 1.05r + C까지만 닿는다 → 그보다 먼 픽셀은 건너뜀 (번짐 다시 그리기 비용의 대부분이 바깥 물기 자리)
  if (d < r * 1.05 + C * 1.1 + 1.) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) for (int k = 0; k < 2; k++) {
    vec2 cell = ci + vec2(float(i), float(j));
    vec2 cc = cell + float(k) * vec2(0.37, 0.71);
    float h0 = hash21(cc + seed * 37.);
    if (h0 > 0.6) continue;
    vec2 s = (cell + vec2(hash21(cc + 4.1), hash21(cc + 8.3))) * C;
    vec2 cp = a + ab * (l2 > 1e-6 ? clamp(dot(s - a, ab) / l2, 0., 1.) : 0.);
    float ds = length(s - cp);
    if (ds > r * 1.05 || ds < r * 0.4) continue;
    vec2 o = (s - cp) / ds;
    float ang = (hash21(cc + 2.7) - 0.5) * 2.;
    vec2 dir = vec2(o.x * cos(ang) - o.y * sin(ang), o.x * sin(ang) + o.y * cos(ang)), nrm = vec2(-dir.y, dir.x);
    float hl = hash21(cc + 6.9);
    float L = C * (0.4 + 0.5 * hl);
    vec2 v = p - s;
    float t = dot(v, dir) / L;
    if (t < 0. || t > 1.) continue;
    float bend = (vnoise1(t * 4. + h0 * 40.) - 0.5) * L * 0.35 * t;
    float off = abs(dot(v, nrm) - bend);
    float w = mix(0.95, 0.55, t) * S * (0.7 + 0.5 * hash21(cc + 1.3));
    c = max(c, (1. - smoothstep(w * 0.5, w * 0.5 + 0.7, off)) * (1. - t * t) * mix(0.55, 0.85, hash21(cc + 9.7)));
  }
  // ④ 입자: 선에서 멀수록 드물다. 알갱이는 제 칸 안에만 놓는다(가장자리 여유) → 이 픽셀의 칸 하나만 보면 된다
  float C3 = 3.2 * S + 2.;
  vec2 gc = floor(p / C3);
  {
    float rr = (0.45 + 0.7 * hash21(gc + 27.1)) * S;
    vec2 s = (gc + (rr + 0.6) / C3 + vec2(hash21(gc + 21.3), hash21(gc + 25.9)) * (1. - 2. * (rr + 0.6) / C3)) * C3;
    float sd; float tt = (capsule(s, a, b, sd) - r) / (reach - r);
    if (tt >= 0. && tt <= 0.92 && hash21(gc + seed * 61. + 0.25) <= 0.16 * (1. - tt) * (1. - tt))
      c = max(c, (1. - smoothstep(rr - 0.5, rr + 0.5, length(p - s))) * mix(0.35, 0.8, hash21(gc + 29.3)));
  }
  // ⑤ 방울 + 둘레 물기 (입자처럼 제 칸 안에만)
  float C2 = max(r * 1.6, 12.);
  vec2 dc = floor(p / C2);
  if (hash21(dc + seed * 53. + 0.5) <= 0.2) {
    float rr = max(1.2, r * (0.06 + 0.16 * hash21(dc + 17.7)));
    float m = (rr * 2.2 + 1.5) / C2;
    vec2 s = (dc + m + vec2(hash21(dc + 12.3), hash21(dc + 15.1)) * (1. - 2. * m)) * C2;
    float sd; float ds = capsule(s, a, b, sd);
    if (ds >= r * 1.2 && ds <= reach - rr * 2.2 - 1.) {
      float dl = length(p - s);
      c = max(c, max((1. - smoothstep(rr - 0.8, rr + 0.5, dl)) * mix(0.55, 0.9, hash21(dc + 19.9)), (1. - smoothstep(rr, rr * 2.2 + 1., dl)) * 0.2));
    }
  }
  return c;
}
`;

const COMMON = /* glsl */ `
float hash11(float n){ return fract(sin(n) * 43758.5453); }
float hash21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise1(float x){ float i = floor(x), f = fract(x); f = f*f*(3.-2.*f); return mix(hash11(i), hash11(i+1.), f); }
float vnoise2(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash21(i), hash21(i+vec2(1,0)), f.x), mix(hash21(i+vec2(0,1)), hash21(i+vec2(1,1)), f.x), f.y);
}
// 캡슐(선분+반지름)까지 거리, side = 선에 수직 방향 좌표
float capsule(vec2 p, vec2 a, vec2 b, out float side){
  vec2 ab = b - a; float l2 = dot(ab, ab);
  float h = l2 > 1e-6 ? clamp(dot(p - a, ab) / l2, 0., 1.) : 0.;
  vec2 n = l2 > 1e-6 ? vec2(-ab.y, ab.x) / sqrt(l2) : vec2(0., 1.);
  side = dot(p - a, n);
  return length(p - (a + ab * h));
}
${BLEED}
// 펜 스타일별 덮임 정도 (0~1)
float cover(vec2 p, vec2 a, vec2 b, float r, float style, float seed){
  float side; float d = capsule(p, a, b, side);
  if (style < 0.5) {            // 붓: 부드러운 가장자리 + 붓결
    float c = 1. - smoothstep(r * 0.78, r, d);
    float br = vnoise1(side / r * 14. + seed * 13.) * 0.6 + vnoise1(side / r * 31. + seed * 7.) * 0.4;
    float edge = smoothstep(0.5, 1.0, d / r);          // 가장자리로 갈수록 붓결이 더 드러남
    return c * mix(1.0, mix(0.55, 1.0, br), 0.35 + 0.65 * edge);
  } else if (style < 1.5) {     // 마커: 또렷한 가장자리
    return 1. - smoothstep(r - 1.2, r + 0.3, d);
  } else if (style < 2.5) {     // 크레용: 거친 입자
    float c = 1. - smoothstep(r - 1.5, r + 0.5, d);
    float g = vnoise2(p * 0.45 + seed * 31.) * 0.6 + hash21(floor(p)) * 0.4;
    return c * smoothstep(0.28, 0.55, g);
  } else if (style < 3.5) {     // 수채 (개선안): 안쪽은 옅게 번지고 가장자리에 물감이 고인다 + 큰 얼룩·종이결
    // 고임(rim)은 선분 끝 원이 아니라 '선에 수직인 거리'(side)로 잰다 → 선분 이음매마다 동그란 자국이 생기지 않는다
    float body = 1. - smoothstep(r * 0.72, r * 1.02, d);
    float rim = smoothstep(r * 0.45, r * 0.9, abs(side)) * (1. - smoothstep(r * 0.9, r * 1.02, d));
    float bloom = vnoise2(p * 0.03 + seed * 17.);
    float grain = vnoise2(p * 0.55 + seed * 5.);
    return body * clamp(0.38 + 0.32 * bloom + 0.55 * rim + 0.1 * grain, 0., 1.);
  }
  if (style < 4.5) {            // 스프레이 (개선안): 가운데가 진하고 바깥(반지름 1.25배)으로 갈수록 점이 듬성듬성. 점 자리는 픽셀 해시라 다시 그려도 같다
    float k = clamp(1. - d / (r * 1.25), 0., 1.);
    float dens = k * k * (3. - 2. * k);
    vec2 cell = floor(p * 0.75);
    float dots = step(hash21(cell + seed * 91.), dens * 0.8);
    return max(dots * (0.65 + 0.35 * hash21(cell + 7.3)), dens * 0.2);
  }
  return bleedCover(p, a, b, r, seed, d, side); // 번짐 (개선안)
}
`;


const PAINT = /* glsl */ `
uniform sampler2D mixbox_lut;
${mixbox.glsl()}
uniform float u_mixT;   // 이미 칠해진 곳에서 새 물감 비율 (0.5 = 반반)
uniform float u_glaze;  // 한 번 겹칠 때마다 어두워지는 정도
uniform float u_vivid;  // 개선안: '다른 색' 위에 겹칠 때 새로 생긴 색의 채도를 올리는 정도 (0 = 예전과 같음)
uniform float u_distinct; // 개선안(2차): 겹친 새 색이 두 색과 떨어질 최소 거리 (Oklab, 0.15). 0이면 채도만 올림 (u_vivid)
uniform vec3 u_paper;
float lumOf(vec3 c){ return dot(pow(c, vec3(2.2)), vec3(0.2126, 0.7152, 0.0722)); }
// ── 개선안(2차 피드백 '겹치면 구분이 확 가는 색'): public/shared/overlapcolor.js distinctMix와 같은 계산 (둘을 함께 고친다) ──
vec3 srgb2lin(vec3 c){ return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 lin2srgb(vec3 c){ c = max(c, 0.); return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 toLab(vec3 c){
  vec3 l = srgb2lin(c);
  vec3 q = pow(max(vec3(dot(l, vec3(0.4122214708, 0.5363325363, 0.0514459929)), dot(l, vec3(0.2119034982, 0.6806995451, 0.1073969566)),
                        dot(l, vec3(0.0883024619, 0.2817188376, 0.6299787005))), 0.), vec3(1. / 3.));
  return vec3(dot(q, vec3(0.2104542553, 0.7936177850, -0.0040720468)), dot(q, vec3(1.9779984951, -2.4285922050, 0.4505937099)), dot(q, vec3(0.0259040371, 0.7827717662, -0.8086757660)));
}
vec3 labToLin(vec3 L){
  vec3 q = vec3(L.x + 0.3963377774 * L.y + 0.2158037573 * L.z, L.x - 0.1055613458 * L.y - 0.0638541728 * L.z, L.x - 0.0894841775 * L.y - 1.2914855480 * L.z);
  q = q * q * q;
  return vec3(dot(q, vec3(4.0767416621, -3.3077115913, 0.2309699292)), dot(q, vec3(-1.2684380046, 2.6097574011, -0.3413193965)), dot(q, vec3(-0.0041960863, -0.7034186147, 1.7076147010)));
}
bool inGamut(vec3 lab){ vec3 r = labToLin(lab); return all(greaterThanEqual(r, vec3(-0.002))) && all(lessThanEqual(r, vec3(1.002))); }
vec3 distinctMix(vec3 a, vec3 b, vec3 m, float bright){
  vec3 A = toLab(a), B = toLab(b), M = toLab(m);
  float cA = length(A.yz), cB = length(B.yz), cM = length(M.yz);
  float L = mix(min(M.x, min(A.x, B.x)) - 0.05, max(M.x, max(A.x, B.x)) + 0.03, bright);
  float C = max(cM * 1.5, max(cA, cB) * 1.05);
  vec3 H0 = cM > 1e-4 ? M : (cA > cB ? A : B);
  float h = atan(H0.z, H0.y);
  float sep = abs(atan(sin(atan(A.z, A.y) - atan(B.z, B.y)), cos(atan(A.z, A.y) - atan(B.z, B.y))));
  float D = u_distinct * smoothstep(0.1, 0.3, sep) * smoothstep(0.015, 0.04, min(cA, cB)); // 색상이 거의 같으면(내 색끼리) 돌리지 않음
  vec3 X = M;
  for (int it = 0; it < 4; it++) {
    L = clamp(L, 0.3, 0.97);
    float lo = 1.;
    if (!inGamut(vec3(L, C * cos(h), C * sin(h)))) {
      lo = 0.; float hi = 1.;
      for (int i = 0; i < 7; i++) { float mid = (lo + hi) * .5; if (inGamut(vec3(L, C * mid * cos(h), C * mid * sin(h)))) lo = mid; else hi = mid; }
    }
    X = vec3(L, C * lo * cos(h), C * lo * sin(h));
    float dA = distance(X, A), dB = distance(X, B);
    float gap = D - min(dA, dB);
    if (gap <= 0.) break;
    vec3 N = dA < dB ? A : B;
    float dh = atan(sin(h - atan(N.z, N.y)), cos(h - atan(N.z, N.y)));
    h += (abs(dh) < 1e-3 ? 1. : sign(dh)) * min(0.5, gap / max(C * lo, 0.06) * 0.6);
    L += (bright * 1.4 - 0.7) * gap;
  }
  return clamp(lin2srgb(labToLin(X)), 0., 1.);
}
// 밝기(휘도)는 두고 채도만 k배 더 (물감 혼색은 채도가 떨어져 '그냥 덮인 것'처럼 보이기 쉽다)
vec3 vividen(vec3 c, float k){ float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); return clamp(mix(vec3(l), c, 1.0 + k), 0., 1.); }
// over = 그 자리에 '이 획 전에' 있던 물감의 정도 (보통 dst.a. 실시간으로 이어 칠할 때는 이 획이 닿기 전 값)
vec4 paintO(vec4 dst, vec3 col, float c, float over){
  if (c <= 0.002) return dst;
  float bright = smoothstep(0.55, 0.72, lumOf(col));   // 회복 모드의 밝은 색(L* 85~)은 덮는 힘이 세다
  float t = c * mix(1.0, mix(u_mixT, 0.8, bright), over);
  vec3 rgb = mixbox_lerp(dst.rgb, col, t);
  // 개선안: 아래 물감이 '다른 색'일 때만(= 다른 사람 선과 겹친 자리) 새 색을 또렷하게. 같은 색(내 선끼리)은 그대로.
  // 2차: 아래 색은 종이와 섞인 만큼 걷어 낸 물감 색(un)으로 비교한다 → 내 선 가장자리끼리 겹쳐도 '다른 색'으로 오인하지 않는다
  float a = max(dst.a, 1e-3);
  vec3 un = clamp((dst.rgb - u_paper * (1. - a)) / max(a, 0.35), 0., 1.);
  float other = smoothstep(0.04, 0.12, distance(un, col)) * over;
  float k = other * c;
  if (u_distinct > 0. && k > 0.002) rgb = mix(rgb, distinctMix(un, col, mixbox_lerp(un, col, mix(u_mixT, 0.8, bright)), bright), k);
  else rgb = vividen(rgb, u_vivid * k);
  // 같은 색 물감층이 쌓일수록 깊어진다. 다른 색 겹침은 distinctMix가 이미 깊게 하므로 그만큼 뺀다 (u_distinct = 0이면 예전 그대로)
  rgb *= 1.0 - u_glaze * (1.0 - bright) * c * over * (u_distinct > 0. ? 1. - other : 1.);
  return vec4(rgb, max(dst.a, c));
}
vec4 paint(vec4 dst, vec3 col, float c){ return paintO(dst, col, c, dst.a); }
// 개선안: 획 자국 텍스처(own) = (이 획이 지금까지 덮은 정도, 획 표지 2바이트, 이 획이 닿기 전 알파).
// 실시간으로 선분을 하나씩 칠할 때 '같은 획이 이미 칠한 만큼'을 빼고 모자란 만큼만 더 칠한다 → 재생(한 번에 칠함)과 같아진다.
// (예전에는 바로 앞 선분 하나만 뺐다. 점 간격이 좁으면 그보다 앞 선분과도 겹쳐서 초승달 모양 자국이 생겼다)
uniform float u_tag;
vec2 tagEnc(){ return vec2(floor(u_tag / 256.), mod(u_tag, 256.)) / 255.; }
bool isMine(vec4 own){ return abs(floor(own.g * 255. + .5) * 256. + floor(own.b * 255. + .5) - u_tag) < .5; }
`;

const SEG_VS = /* glsl */ `#version 300 es
in vec2 a_pos; in vec4 a_seg; in vec2 a_prev; in vec4 a_params;
uniform vec2 u_size;
out vec2 v_px; flat out vec4 v_seg; flat out vec2 v_prev; flat out vec4 v_params;
void main(){
  v_px = a_pos; v_seg = a_seg; v_prev = a_prev; v_params = a_params;
  gl_Position = vec4(a_pos.x / u_size.x * 2. - 1., 1. - a_pos.y / u_size.y * 2., 0., 1.);
}`;

const MASK_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_px; flat in vec4 v_seg; flat in vec2 v_prev; flat in vec4 v_params;
out vec4 o;
${COMMON}
void main(){ o = vec4(cover(v_px, v_seg.xy, v_seg.zw, v_params.x, v_params.y, v_params.z), 0., 0., 1.); }`;

const DAB_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_px; flat in vec4 v_seg; flat in vec2 v_prev; flat in vec4 v_params;
uniform sampler2D u_src; uniform sampler2D u_own; uniform vec2 u_size; uniform vec3 u_color;
layout(location = 0) out vec4 o;
layout(location = 1) out vec4 o2;
${COMMON}
${PAINT}
void main(){
  vec2 uv = gl_FragCoord.xy / u_size;
  vec4 dst = texture(u_src, uv), own = texture(u_own, uv);
  float c = cover(v_px, v_seg.xy, v_seg.zw, v_params.x, v_params.y, v_params.z);
  bool mine = isMine(own);
  float cp = mine ? own.r : 0.;
  if (c <= cp + 0.002) { o = dst; o2 = own; return; }
  // 이 획이 이미 칠한 만큼(cp)은 빼고 모자란 만큼만 → 두 번 칠해 진해지거나(겹 바르기) 자국이 남지 않는다
  float before = mine ? own.a : dst.a;
  o = paintO(dst, u_color, (c - cp) / max(1e-3, 1. - cp), before);
  o.a = max(o.a, c);
  o2 = vec4(c, tagEnc(), before);
}`;

const QUAD_VS = /* glsl */ `#version 300 es
in vec2 a_pos; uniform vec2 u_size;
void main(){ gl_Position = vec4(a_pos.x / u_size.x * 2. - 1., 1. - a_pos.y / u_size.y * 2., 0., 1.); }`;

const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_src; uniform sampler2D u_mask; uniform sampler2D u_own; uniform vec2 u_size; uniform vec3 u_color;
layout(location = 0) out vec4 o;
layout(location = 1) out vec4 o2; // wet에 칠할 때만 획 자국(own)에 남는다 (base에 칠할 때는 버려짐)
${PAINT}
void main(){
  vec2 uv = gl_FragCoord.xy / u_size;
  vec4 dst = texture(u_src, uv);
  float m = texture(u_mask, uv).r;
  o = paint(dst, u_color, m);
  o2 = m > 0.002 ? vec4(m, tagEnc(), dst.a) : texture(u_own, uv);
}`;

// 화면에 내보내기. 개선안: u_bgMix = 1이면 빈 종이(α=0) 자리를 u_bg(어두운 배경 등)로 보여 준다.
// 화면에만 적용하고 텍스처(명도 측정·스냅샷·구운 층)는 그대로 종이색이다.
const PRESENT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_src; uniform vec2 u_size; uniform vec3 u_bg; uniform float u_bgMix; uniform vec3 u_paper;
out vec4 o;
void main(){
  vec4 s = texture(u_src, gl_FragCoord.xy / u_size);
  // 종이와 섞여 옅어진 가장자리·붓결은 종이색을 걷어 내고(근사) 물감 색만 어두운 바탕 위에 올린다 → 빛처럼 보이게
  float a = max(s.a, 1e-3);
  vec3 un = clamp((s.rgb - u_paper * (1. - a)) / max(a, 0.35), 0., 1.);
  vec3 onBg = mix(u_bg, un, smoothstep(0.0, 0.55, s.a));
  o = vec4(mix(s.rgb, onBg, u_bgMix), 1.);
}`;

const FLOATS_PER_VERTEX = 12;

export class PaintRenderer {
  /** lutTexture: mixbox LUT 텍스처를 만드는 함수 (WebGL 컨텍스트를 되살린 뒤에는 새 mixbox 모듈의 것, P5 AW). 계산은 같다 */
  constructor(canvas, { w, h, mixT = 0.5, glaze = 0.22, vivid = 0.6, distinct = 0.15, lutTexture = (gl) => mixbox.lutTexture(gl) }) {
    this.W = w; this.H = h; this.mixT = mixT; this.glaze = glaze; this.vivid = vivid; this.distinct = distinct;
    this.bg = null; // 개선안: 화면 배경 (null = 종이 그대로)
    canvas.width = w; canvas.height = h;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2를 지원하지 않는 브라우저입니다');
    this.gl = gl;
    this.lut = lutTexture(gl);

    this.progMask = this.program(SEG_VS, MASK_FS);
    this.progDab = this.program(SEG_VS, DAB_FS);
    this.progComposite = this.program(QUAD_VS, COMPOSITE_FS);
    this.progPresent = this.program(QUAD_VS, PRESENT_FS);

    this.base = this.target();
    this.wet = this.target();
    this.tmp = this.target();
    this.mask = this.target();
    // 개선안: 획 자국(own)과 그 읽기용 복사본. wet과 own에 한 번에 쓰는 프레임버퍼(MRT)
    this.own = this.target();
    this.ownTmp = this.target();
    this.wetMrt = this.mrt(this.wet, this.own);

    this.segBuf = gl.createBuffer();
    this.quadBuf = gl.createBuffer();
    this.segVao = this.makeSegVao();
    this.quadVao = this.makeQuadVao();

    this.clear(this.base);
    this.copyAll(this.base, this.wet);
    this.resetOwn();
  }

  // ── WebGL 준비 ──
  program(vsSrc, fsSrc) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fsSrc));
    // 모든 프로그램이 같은 속성 위치를 쓰도록 고정 (VAO 공유)
    ['a_pos', 'a_seg', 'a_prev', 'a_params'].forEach((name, i) => gl.bindAttribLocation(p, i, name));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const uniforms = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i).name;
      uniforms[name] = gl.getUniformLocation(p, name);
    }
    return { p, u: uniforms };
  }

  target() {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.W, this.H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb };
  }

  /** 텍스처 두 장에 한 번에 쓰는 프레임버퍼 (location 0 → a, 1 → b) */
  mrt(a, b) {
    const gl = this.gl;
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, a.tex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, b.tex, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    return { fb };
  }

  /** 획 자국을 비운다 (wet을 base에서 다시 만들 때) */
  resetOwn() {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.own.fb);
    gl.viewport(0, 0, this.W, this.H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  makeSegVao() {
    const gl = this.gl, vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.segBuf);
    const stride = FLOATS_PER_VERTEX * 4;
    const attrs = [['a_pos', 2, 0], ['a_seg', 4, 2], ['a_prev', 2, 6], ['a_params', 4, 8]];
    for (const prog of [this.progMask, this.progDab]) {
      for (const [name, size, off] of attrs) {
        const loc = gl.getAttribLocation(prog.p, name);
        if (loc < 0) continue;
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off * 4);
      }
    }
    gl.bindVertexArray(null);
    return vao;
  }

  makeQuadVao() {
    const gl = this.gl, vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    for (const prog of [this.progComposite, this.progPresent]) {
      const loc = gl.getAttribLocation(prog.p, 'a_pos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    }
    gl.bindVertexArray(null);
    return vao;
  }

  // ── 기본 연산 ──
  clear(t) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.viewport(0, 0, this.W, this.H);
    gl.clearColor(PAPER[0], PAPER[1], PAPER[2], 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** 픽셀 좌표(위가 0) 사각형을 프레임버퍼 좌표(아래가 0)로 복사 */
  blit(src, dst, box) {
    const gl = this.gl;
    const [x0, y0, x1, y1] = box ? [box[0], this.H - box[3], box[2], this.H - box[1]] : [0, 0, this.W, this.H];
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst.fb);
    gl.blitFramebuffer(x0, y0, x1, y1, x0, y0, x1, y1, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
  }
  copyAll(src, dst) { this.blit(src, dst, null); }

  clipBox(x0, y0, x1, y1) {
    const b = [Math.floor(Math.max(0, x0)), Math.floor(Math.max(0, y0)), Math.ceil(Math.min(this.W, x1)), Math.ceil(Math.min(this.H, y1))];
    return b[2] > b[0] && b[3] > b[1] ? b : null;
  }

  setSize(prog) { this.gl.uniform2f(prog.u.u_size, this.W, this.H); }

  /** 선분 하나 → 정점 6개 (선분 경계 상자) */
  pushSegment(arr, a, b, prev, r, style, seed) {
    // 스프레이는 반지름 1.25배, 번짐은 물기·줄기·방울이 BLEED_REACH까지 퍼진다 (서버 획 상자와 같은 strokeReach)
    const pad = strokeReach(style, r * 2) + 2;
    const x0 = Math.min(a[0], b[0]) - pad, x1 = Math.max(a[0], b[0]) + pad;
    const y0 = Math.min(a[1], b[1]) - pad, y1 = Math.max(a[1], b[1]) + pad;
    const pv = prev || a;
    const rest = [a[0], a[1], b[0], b[1], pv[0], pv[1], r, style, seed, prev ? 1 : 0];
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x0, y1], [x1, y0], [x1, y1]]) arr.push(x, y, ...rest);
    return [x0, y0, x1, y1];
  }

  /** 실시간: 새 선분 하나를 wet 캔버스에 바로 칠한다 */
  dab(stroke, a, b, prev) {
    const gl = this.gl;
    const r = stroke.width / 2;
    const data = [];
    const bb = this.pushSegment(data, a, b, prev, r, STYLE_ID[stroke.style] ?? 0, stroke.seed);
    const box = this.clipBox(...bb);
    if (!box) return;
    this.blit(this.wet, this.tmp, box);
    this.blit(this.own, this.ownTmp, box);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.wetMrt.fb);
    gl.viewport(0, 0, this.W, this.H);
    gl.useProgram(this.progDab.p);
    this.setSize(this.progDab);
    this.bindPaintUniforms(this.progDab, stroke.rgb, stroke.seed);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tmp.tex);
    gl.uniform1i(this.progDab.u.u_src, 1);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.ownTmp.tex);
    gl.uniform1i(this.progDab.u.u_own, 3);
    gl.bindVertexArray(this.segVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.segBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  bindPaintUniforms(prog, rgb, seed = 0) {
    const gl = this.gl;
    gl.uniform1f(prog.u.u_tag, 1 + Math.floor((seed || 0) * 10000) % 65535); // 획 표지 (0 = 없음)
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lut);
    gl.uniform1i(prog.u.mixbox_lut, 0);
    gl.uniform1f(prog.u.u_mixT, this.mixT);
    gl.uniform1f(prog.u.u_glaze, this.glaze);
    gl.uniform1f(prog.u.u_vivid, this.vivid);
    gl.uniform1f(prog.u.u_distinct, this.distinct);
    gl.uniform3f(prog.u.u_paper, PAPER[0], PAPER[1], PAPER[2]);
    gl.uniform3f(prog.u.u_color, rgb[0], rgb[1], rgb[2]);
  }

  /** 재생: 선 하나를 통째로 target에 칠한다 (mask에 모은 뒤 한 번에 섞음) */
  replayStroke(target, stroke) {
    const gl = this.gl;
    const pts = stroke.px;
    const r = stroke.width / 2;
    const style = STYLE_ID[stroke.style] ?? 0;
    const data = [];
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    const n = pts.length;
    for (let i = 0; i < Math.max(1, n - 1); i++) {
      const a = pts[i], b = pts[Math.min(i + 1, n - 1)];
      const bb = this.pushSegment(data, a, b, null, r, style, stroke.seed);
      bx0 = Math.min(bx0, bb[0]); by0 = Math.min(by0, bb[1]); bx1 = Math.max(bx1, bb[2]); by1 = Math.max(by1, bb[3]);
    }
    const box = this.clipBox(bx0, by0, bx1, by1);
    if (!box) return;
    const sc = [box[0], this.H - box[3], box[2] - box[0], box[3] - box[1]];

    // 1) mask에 덮임 정도를 MAX로 모은다
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.mask.fb);
    gl.viewport(0, 0, this.W, this.H);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(...sc);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    gl.useProgram(this.progMask.p);
    this.setSize(this.progMask);
    gl.bindVertexArray(this.segVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.segBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, data.length / FLOATS_PER_VERTEX);
    gl.disable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.SCISSOR_TEST);

    // 2) target 복사본을 읽으며 mask만큼 섞는다. wet이면 획 자국(own)도 남겨서, 이 획을 이어 그릴 때 겹 바르지 않게
    this.blit(target, this.tmp, box);
    const toWet = target === this.wet;
    if (toWet) this.blit(this.own, this.ownTmp, box);
    gl.bindFramebuffer(gl.FRAMEBUFFER, toWet ? this.wetMrt.fb : target.fb);
    gl.viewport(0, 0, this.W, this.H);
    gl.useProgram(this.progComposite.p);
    this.setSize(this.progComposite);
    this.bindPaintUniforms(this.progComposite, stroke.rgb, stroke.seed);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.ownTmp.tex);
    gl.uniform1i(this.progComposite.u.u_own, 3);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tmp.tex);
    gl.uniform1i(this.progComposite.u.u_src, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.mask.tex);
    gl.uniform1i(this.progComposite.u.u_mask, 2);
    this.drawQuad(box);
  }

  drawQuad([x0, y0, x1, y1]) {
    const gl = this.gl;
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([x0, y0, x1, y0, x0, y1, x0, y1, x1, y0, x1, y1]), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  rebuildBase(dryStrokes) {
    this.clear(this.base);
    for (const s of dryStrokes) this.replayStroke(this.base, s);
  }

  rebuildWet(wetStrokes) {
    this.copyAll(this.base, this.wet);
    this.resetOwn();
    for (const s of wetStrokes) this.replayStroke(this.wet, s);
  }

  commit(strokes) {
    for (const s of strokes) this.replayStroke(this.base, s);
  }

  present() {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.W, this.H);
    gl.useProgram(this.progPresent.p);
    this.setSize(this.progPresent);
    const bg = this.bg || PAPER;
    gl.uniform3f(this.progPresent.u.u_bg, bg[0], bg[1], bg[2]);
    gl.uniform1f(this.progPresent.u.u_bgMix, this.bg ? 1 : 0);
    gl.uniform3f(this.progPresent.u.u_paper, PAPER[0], PAPER[1], PAPER[2]);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.wet.tex);
    gl.uniform1i(this.progPresent.u.u_src, 1);
    this.drawQuad([0, 0, this.W, this.H]);
  }

  // ── P5 AU-3: 구운 층·나눠 다시 그리기 (셰이더·혼색 계산은 그대로. 텍스처를 만들고 읽고 쓰고 바꿔 끼우기만) ──
  /** 빈 종이로 채운 새 캔버스 텍스처 */
  makeTarget() {
    const t = this.target();
    this.clear(t);
    return t;
  }
  freeTarget(t) {
    if (!t || t === this.base || t === this.wet) return;
    this.gl.deleteTexture(t.tex);
    this.gl.deleteFramebuffer(t.fb);
  }
  /** 텍스처 픽셀 그대로 (RGBA8, 아래 행부터) */
  readTarget(t) {
    const gl = this.gl;
    const buf = new Uint8Array(this.W * this.H * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.readPixels(0, 0, this.W, this.H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  }
  /** 픽셀(RGBA8, 아래 행부터)을 텍스처에 그대로 (미리 곱하기·색 공간 바꾸기 없음) */
  writeTarget(t, px) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.W, this.H, gl.RGBA, gl.UNSIGNED_BYTE, px);
  }
  /** 마른 획 캔버스를 t로 바꿔 끼운다. 예전 것을 돌려준다 */
  swapBase(t) {
    const old = this.base;
    this.base = t;
    return old;
  }
  /** src의 상자(px, 위가 0) 안만 dst로 */
  copyBox(src, dst, box) { this.blit(src, dst, box); }

  /** 현재 보이는 캔버스 픽셀 (RGBA, 아래 행부터) */
  readPixels() {
    const gl = this.gl;
    const buf = new Uint8Array(this.W * this.H * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.wet.fb);
    gl.readPixels(0, 0, this.W, this.H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  }
}
