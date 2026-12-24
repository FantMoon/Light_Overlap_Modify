// 개선안(2차 피드백): 관객 색 팔레트 13가지. 얼굴 → 팔레트 한 칸 → 늘 같은 색.
// 색상환(CIE LCh h)을 고르게 13칸으로 나누고, 칸마다 색 이름(colorname.js)이 하나씩 붙는다.
// 밝기(L)도 칸마다 정해 두어(노랑은 밝게, 보라는 깊게) 같은 칸이면 언제나 같은 색이 된다.
// 서버(gallery.js)·폰·표시 화면이 함께 쓴다. DOM 없음.

/** [색상각 h, 밝기 위치 0~1 (밝기 범위 안에서)] — 이웃 칸끼리 비슷한 색이 되도록 색상 순서대로 */
export const PALETTE = [
  [10, 0.45], // 장미
  [33, 0.5], // 산호
  [57, 0.62], // 살구
  [82, 0.78], // 호박
  [103, 0.95], // 레몬
  [128, 0.82], // 연두
  [152, 0.58], // 잎새
  [182, 0.6], // 민트
  [214, 0.55], // 물빛
  [248, 0.5], // 하늘
  [280, 0.35], // 수국
  [310, 0.4], // 라벤더
  [340, 0.45], // 모란
];
// 개선안(2차 피드백 1): 색 방식 판. 예전 얼굴 색(청색 쏠림 버그)으로 받은 색에는 v가 없다 → 폰은 그 색을 한 번 버리고 다시 받고,
// 서버는 새 방식 얼굴 색이 오면 그 사람의 예전 얼굴 색을 한 번 바꾼다 (관객 번호는 그대로). 새 색에는 v: COLOR_V
export const COLOR_V = 2;
export const PALETTE_SIZE = PALETTE.length;

const circ = (a, b) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

/** 0~1 위치 → 팔레트 칸 번호 */
export const slotOf = (t) => Math.min(PALETTE_SIZE - 1, Math.max(0, Math.floor(t * PALETTE_SIZE)));
/** 팔레트 칸의 색상각 */
export const paletteHue = (slot) => PALETTE[((slot % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE][0];
/** 아무 색상각 → 가장 가까운 팔레트 칸 (예전 색·테스트 색도 받는다) */
export function nearestSlot(hue) {
  let best = 0;
  for (let i = 1; i < PALETTE_SIZE; i++) if (circ(PALETTE[i][0], hue) < circ(PALETTE[best][0], hue)) best = i;
  return best;
}
/**
 * 이 색상각의 밝기 L. 팔레트 색이면 칸마다 정한 위치, 아니면 가운데.
 * @param {number} hue @param {[number, number]} range 밝기 범위 (서버 config.lightnessBasic 등)
 */
export function paletteLightness(hue, [lo, hi]) {
  const i = nearestSlot(hue);
  const u = circ(PALETTE[i][0], hue) < 0.5 ? PALETTE[i][1] : 0.5;
  return Math.round(lo + (hi - lo) * u);
}
/** 폰 미리 보기·설명에 쓰는 기본 밝기 범위 (서버 config.lightnessBasic과 같게) */
export const PREVIEW_RANGE = [60, 80];
