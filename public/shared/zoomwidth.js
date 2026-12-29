// 터치 패드 확대 (3차 피드백 '특정 영역을 확대해 더 디테일하게'): 확대할수록 붓·지우개가 가늘어진다.
//   확대 배율 z = 1 / (패드가 맡은 창의 높이 비율). 확대하지 않으면 1 → 굵기는 예전 그대로다.
// 폰 패드에 보이는 굵기와 서버가 큰 화면에 그리는 굵기가 같도록 둘이 함께 쓴다. DOM 없음.
export const ZOOM_MAX = 5;
/** 가장 가는 선 (그림 영역 px. 너비 3m 투사면에서 약 5mm) */
export const WIDTH_MIN = 3;
export const ERASER_MIN = 8;

/** 붓 굵기 px. 화면에 보이는 굵기를 똑같이 두면 5배에서 너무 가늘어 안 보이므로 z^0.6만큼만 줄인다 */
export const zoomedWidth = (base, z = 1) => (z > 1 ? Math.min(base, Math.max(WIDTH_MIN, Math.round((base / z ** 0.6) * 10) / 10)) : base);
/** 지우개 반지름 px: 확대한 만큼 작게 (좁은 자리에서 옆 선까지 지워지지 않게) */
export const zoomedEraser = (r, z = 1) => (z > 1 ? Math.min(r, Math.max(ERASER_MIN, Math.round(r / z))) : r);
