// 저장 데이터의 화면 구조 버전. 선 좌표(0~1)가 어떤 그림 영역을 기준으로 하는지 나타낸다.
//   1 (또는 표시 없음): 무대 전체 1920×1080
//   2: 그림 영역 1920×800 (위아래 140px는 띠)
export const LAYOUT_VERSION = 2;

/** 이 데이터가 지금 화면 구조보다 예전 것인가 */
export const needsLayoutUpgrade = (data) => !!data && (Number(data.layoutVersion) || 1) < LAYOUT_VERSION;

/**
 * 예전 구조 데이터를 지금 구조로 바꾼다.
 * 결정(Q2, 2026-12-14): 아직 시험 데이터이고 실제 누적은 도쿄부터이므로, 선은 비우고 빈 캔버스로 시작한다.
 * 관객별 색(colors)은 캔버스와 별개이므로 그대로 둔다. 원본 보관은 호출하는 쪽(store)이 먼저 한다.
 */
export function upgradeLayout(data) {
  return {
    ...data,
    layoutVersion: LAYOUT_VERSION,
    mode: 'basic', // 빈 캔버스이므로 회복 모드일 이유가 없다
    strokes: [],
    upgradedFrom: { layoutVersion: Number(data.layoutVersion) || 1, strokes: (data.strokes || []).length },
  };
}
