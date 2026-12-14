// 얼굴 특징 → 고유 색상(hue). DOM 의존 없음 (Node 테스트 가능).
//
// 1) 피부 톤의 따뜻함·차가움 → 색 계열(warm/cool)
// 2) 얼굴 비율 4가지 → 계열 안의 세부 위치(0~1)
//
// ⚠ NORMS 값은 일반적인 얼굴을 가정한 초기 추정치다. 교내 시범 운영에서 모은
//   '익명 비율 통계'(얼굴 사진 아님)로 평균·표준편차를 다시 맞춰야 색이 고르게 퍼진다.
import { rgbToLab, familyHue } from '../shared/color.js';

// MediaPipe Face Mesh 랜드마크 번호
export const LM = {
  top: 10, chin: 152, left: 234, right: 454, noseTip: 1,
  eyeOuterL: 33, eyeOuterR: 263, mouthL: 61, mouthR: 291,
  cheeks: [50, 280, 101, 330, 205, 425], forehead: [151, 108, 337],
};

export const NORMS = {
  widthHeight: { mean: 0.86, sd: 0.06 }, // 얼굴 너비 / 길이
  eyeSpan: { mean: 0.66, sd: 0.035 }, // 눈 바깥 끝 사이 / 얼굴 너비
  noseChin: { mean: 0.38, sd: 0.03 }, // 코끝~턱 / 얼굴 길이
  mouthWidth: { mean: 0.40, sd: 0.035 }, // 입 너비 / 얼굴 너비
};

export const WARM_HUE_DEG = 56; // 피부색 Lab 색상각이 이 값 이상이면 따뜻한 톤

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** landmarks: [[x,y] 픽셀 좌표]. 얼굴 비율 4가지와 정면 여부. */
export function faceRatios(lm) {
  const faceW = dist(lm[LM.left], lm[LM.right]);
  const faceH = dist(lm[LM.top], lm[LM.chin]);
  const dl = Math.abs(lm[LM.noseTip][0] - lm[LM.left][0]);
  const dr = Math.abs(lm[LM.right][0] - lm[LM.noseTip][0]);
  return {
    widthHeight: faceW / faceH,
    eyeSpan: dist(lm[LM.eyeOuterL], lm[LM.eyeOuterR]) / faceW,
    noseChin: dist(lm[LM.noseTip], lm[LM.chin]) / faceH,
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

/**
 * samples: [{ skin: [r,g,b], ratios: faceRatios(...) }, ...] (정면 프레임 여러 장)
 * → { hue, family, fine, skinHue }
 */
export function colorFromSamples(samples) {
  if (!samples.length) throw new Error('샘플 없음');
  const skin = [0, 1, 2].map((i) => median(samples.map((s) => s.skin[i])));
  const [, a, b] = rgbToLab(...skin);
  const skinHue = (Math.atan2(b, a) * 180) / Math.PI;
  const family = skinHue >= WARM_HUE_DEG ? 'warm' : 'cool';

  // 비율별 z점수를 더해 하나의 점수로 → Φ로 0~1에 고르게 펼친다.
  // (fract 같은 해시를 쓰면 측정 오차에 너무 민감해져 같은 사람의 색이 흔들린다)
  let z = 0;
  for (const key of Object.keys(NORMS)) {
    const v = median(samples.map((s) => s.ratios[key]));
    z += (v - NORMS[key].mean) / NORMS[key].sd;
  }
  const fine = normCdf(z / 2); // 4개 합의 표준편차 ≈ 2
  return { hue: familyHue(family, fine), family, fine, skinHue };
}

export function randomColor(random = Math.random) {
  const family = random() < 0.5 ? 'warm' : 'cool';
  const fine = random();
  return { hue: familyHue(family, fine), family, fine, skinHue: null };
}
