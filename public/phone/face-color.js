// 얼굴 생김새 비율 → 팔레트 색 (13가지 중 하나). DOM 의존 없음 (Node 테스트 가능).
//
// 개선안(2차 피드백 '모두 청색', '같은 얼굴이면 같은 색'):
//  - 예전에는 피부 톤(따뜻함/차가움)으로 색상환의 반쪽을 고르고 비율 4가지로 그 안의 위치를 정했다.
//    합성 얼굴 80장으로 재 보니 ① 피부 기준값이 실제 피부와 안 맞아 72/80이 '차가운 계열',
//    ② 비율 기준값 하나(코~턱)가 평균에서 2표준편차 어긋나 거의 모두 파랑~보라로 몰렸다.
//    ③ 조명·화이트밸런스를 조금만 바꿔도 68/80이 계열을 오가 같은 얼굴의 색이 평균 183° 바뀌었다.
//  - 이제는 조명에 흔들리지 않는 생김새 비율 6가지만 쓴다 (피부색·밝기는 쓰지 않는다).
//    비율마다 평균·표준편차로 z점수를 내고, 가중합 → Φ로 0~1에 고르게 펼쳐 → 13칸 팔레트의 한 칸.
//    같은 얼굴을 거리·각도·조명을 크게 바꿔 다시 재도 색상 차이 중앙값 약 9°, 같은 칸 약 2/3 (나머지는 이웃 칸).
//  - 기준값(NORMS)은 합성 얼굴 300장(thispersondoesnotexist, 실존 인물 아님) 가운데 앱이 받아 주는 정면 얼굴 144장의
//    MediaPipe 2D 랜드마크로 맞췄다 (가중치는 같은 얼굴을 여러 조건으로 다시 잰 흔들림이 가장 작아지게 골랐다).
//    전시장 관객 분포가 달라도 Φ 덕분에 색상환 전체에 퍼진다 (한쪽으로 몰리지 않는다).
import { slotOf, paletteHue, PALETTE_SIZE } from '../shared/palette.js';

// MediaPipe Face Mesh 랜드마크 번호
export const LM = {
  top: 10, chin: 152, left: 234, right: 454, noseTip: 1,
  eyeOuterL: 33, eyeOuterR: 263, mouthL: 61, mouthR: 291,
  noseL: 98, noseR: 327, jawL: 172, jawR: 397, chinL: 149, chinR: 378,
};

/** 비율 6가지: 평균·표준편차(정면 합성 얼굴 144장)와 가중치. w의 부호는 색상환 방향일 뿐 좋고 나쁨이 아니다 */
export const NORMS = {
  widthHeight: { mean: 0.8469, sd: 0.0337, w: -0.4 }, // 얼굴 너비 / 길이
  eyeSpan: { mean: 0.6265, sd: 0.0219, w: -1.0 }, // 눈 바깥 끝 사이 / 얼굴 너비
  noseWidth: { mean: 0.2576, sd: 0.0207, w: 0.85 }, // 콧볼 너비 / 얼굴 너비
  jawWidth: { mean: 0.7967, sd: 0.0187, w: 0.4 }, // 턱(아래턱 모서리) 너비 / 얼굴 너비
  chinWidth: { mean: 0.4397, sd: 0.0184, w: 0.25 }, // 턱끝 너비 / 얼굴 너비
  mouthWidth: { mean: 0.4333, sd: 0.0489, w: 0.4 }, // 입 너비 / 얼굴 너비 (입을 다문 얼굴 기준)
};
/** 가중합의 표준편차 (같은 144장). 가중합 / 이 값 → 표준정규 */
export const SCORE_SD = 1.8981;

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** landmarks: [[x,y] 픽셀 좌표]. 비율 6가지 + 정면 여부(yawBalance) + 얼굴 너비(px). */
export function faceRatios(lm) {
  const faceW = dist(lm[LM.left], lm[LM.right]);
  const faceH = dist(lm[LM.top], lm[LM.chin]);
  const dl = Math.abs(lm[LM.noseTip][0] - lm[LM.left][0]);
  const dr = Math.abs(lm[LM.right][0] - lm[LM.noseTip][0]);
  return {
    widthHeight: faceW / faceH,
    eyeSpan: dist(lm[LM.eyeOuterL], lm[LM.eyeOuterR]) / faceW,
    noseWidth: dist(lm[LM.noseL], lm[LM.noseR]) / faceW,
    jawWidth: dist(lm[LM.jawL], lm[LM.jawR]) / faceW,
    chinWidth: dist(lm[LM.chinL], lm[LM.chinR]) / faceW,
    mouthWidth: dist(lm[LM.mouthL], lm[LM.mouthR]) / faceW,
    yawBalance: Math.abs(dl - dr) / (dl + dr), // 0이면 정면
    faceW,
  };
}

/** 표준정규 누적분포 Φ(z) (Abramowitz–Stegun 근사) */
export function normCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}

const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** z점수 → 설명용 3단계 (-1 작은 편 / 0 보통 / 1 큰 편). 경계 ±0.6 표준편차 */
export const levelOf = (z) => (z <= -0.6 ? -1 : z >= 0.6 ? 1 : 0);

/**
 * samples: [{ ratios: faceRatios(...) }, ...] (정면 프레임 여러 장, 중앙값을 쓴다)
 * → { hue, slot, t, why: [{ key, z, level, share }] }
 *   why: 비율마다 평균에서 얼마나 떨어졌는지(z)와, 색 위치에 얼마나 기여했는지(share, 합 1). 화면 설명용이며 저장하지 않는다.
 */
export function colorFromSamples(samples) {
  if (!samples.length) throw new Error('샘플 없음');
  let score = 0;
  const why = [];
  for (const [key, n] of Object.entries(NORMS)) {
    const v = median(samples.map((s) => s.ratios[key]));
    const z = (v - n.mean) / n.sd;
    score += n.w * z;
    why.push({ key, z, level: levelOf(z), c: n.w * z });
  }
  const t = normCdf(score / SCORE_SD);
  const slot = slotOf(t);
  const total = why.reduce((s, x) => s + Math.abs(x.c), 0) || 1;
  for (const x of why) { x.share = Math.abs(x.c) / total; delete x.c; }
  return { hue: paletteHue(slot), slot, t, family: null, why };
}

/** 얼굴을 못 쓸 때: 팔레트에서 무작위 한 칸 */
export function randomColor(random = Math.random) {
  const slot = Math.min(PALETTE_SIZE - 1, Math.floor(random() * PALETTE_SIZE));
  return { hue: paletteHue(slot), slot, t: null, family: null, why: null };
}
