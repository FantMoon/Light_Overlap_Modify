// 터치 패드의 창 (3차 피드백 '특정 영역을 확대하면 그 부분에 더 디테일하게'). DOM 없음: phone.js와 Node 시험이 함께 쓴다.
//   창 = 그림 영역에서 지금 패드가 맡은 네모 { x0, y0, ww, hh } (그림 영역 너비·높이 기준 0~1).
//   확대하지 않았을 때(z = 1) 창 높이는 그림 영역 전체, 너비는 패드 비율로 정해지는 baseW (전체 보기·가로 폰이면 1).
//   확대 배율 z배면 창이 가로·세로 1/z로 줄어 같은 손가락 움직임이 더 작은 자리를 그린다.
import { ZOOM_MAX } from '../shared/zoomwidth.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** ＋/－ 단추가 멈추는 배율 */
export const ZOOM_STEPS = [1, 1.5, 2, 3, 4, ZOOM_MAX];

export function createPadView() {
  let baseW = 1, z = 1, x0 = 0, y0 = 0;
  const ww = () => baseW / z, hh = () => 1 / z;
  /** 창이 그림 영역 밖으로 나가지 않게 */
  const place = (x, y) => { x0 = clamp(x, 0, 1 - ww()); y0 = clamp(y, 0, 1 - hh()); };
  const view = {
    get x0() { return x0; }, get y0() { return y0; }, get ww() { return ww(); }, get hh() { return hh(); }, get z() { return z; },
    get center() { return { x: x0 + ww() / 2, y: y0 + hh() / 2 }; },
    /** 창이 그림 영역 전체인가 (미니맵이 필요 없음) */
    get whole() { return ww() >= 1 && hh() >= 1; },
    /** 패드 모양이 바뀜 (화면 돌리기·크게/전체): 보고 있던 가운데를 지킨다. 처음이면 그림 영역 가운데 */
    setBase(w, first = false) {
      const c = first ? { x: 0.5, y: 0.5 } : view.center;
      baseW = clamp(w, 0.05, 1);
      view.moveTo(c.x, c.y);
    },
    /** 창 가운데를 (x, y)로 */
    moveTo(x, y) { place(x - ww() / 2, y - hh() / 2); },
    /** 배율을 바꾼다. 패드의 (u, v) 자리(0~1)에 있던 그림이 그 자리에 그대로 있게 */
    zoomTo(z2, u = 0.5, v = 0.5) {
      const p = view.toPaint(u, v);
      z = clamp(z2, 1, ZOOM_MAX);
      if (z < 1.02) z = 1;
      place(p.x - u * ww(), p.y - v * hh());
    },
    /** 단추 한 번: 다음 배율로 */
    step(dir) {
      const next = dir > 0 ? ZOOM_STEPS.find((s) => s > z + 0.05) ?? ZOOM_MAX : ZOOM_STEPS.findLast((s) => s < z - 0.05) ?? 1;
      view.zoomTo(next);
    },
    /** 두 손가락: 시작할 때 { d(손가락 사이 px), u, v(가운데 자리) } → 손가락 아래 그림이 손가락을 따라다닌다 */
    pinchStart(d, u, v) { return { d: Math.max(d, 1), z, p: view.toPaint(u, v) }; },
    pinchMove(g, d, u, v) {
      z = clamp(g.z * (d / g.d), 1, ZOOM_MAX);
      place(g.p.x - u * ww(), g.p.y - v * hh());
    },
    /** 패드 자리(0~1) ↔ 그림 영역 자리(0~1) */
    toPaint(u, v) { return { x: x0 + u * ww(), y: y0 + v * hh() }; },
  };
  return view;
}
