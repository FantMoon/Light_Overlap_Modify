// 개선안: 붓마다 물감이 선 반지름 바깥으로 닿는 거리 (px). 표시 화면 렌더러(선분 상자)와 서버(획 상자: 지우기·운영자 골라 지우기 다시 그림)가 같이 쓴다.
// 번짐은 물기가 선 굵기의 몇 배까지 퍼지고(줄기·방울·입자), 가는 선도 최소 8px은 번진다. 스프레이는 반지름 1.25배까지 점이 흩어진다.
// BOX_VERSION: 이 값이 바뀌면 서버가 시작할 때 저장된 획 상자 목록(index.jsonl)을 기록 파일에서 한 번 다시 만든다.
export const BOX_VERSION = 2;
export const BLEED_REACH = (r) => r * 3.4 + 8;
/** @param {string|number} style 붓 이름 또는 렌더러 번호 (spray 4, bleed 5) @param {number} width 선 굵기 px */
export function strokeReach(style, width) {
  const r = (Number(width) || 0) / 2;
  if (style === 'bleed' || style === 5) return BLEED_REACH(r);
  if (style === 'spray' || style === 4) return r * 1.3;
  return r;
}
