// 터치 패드에 남는 내 그림 (3차 피드백 '본인이 그린 그림이 지워지지 않고 남았으면'). DOM 없음: phone.js와 Node 시험이 함께 쓴다.
//   서버로 보낸 좌표를 그대로 적어 두므로 패드의 그림 = 큰 화면에 실제로 그려진 내 획이다 (겨누기로 그린 획도 함께).
//   획마다 번호 k를 매겨 좌표와 함께 보내면 서버가 { id, k }로 답한다 → 되돌리기·지우개·운영자 삭제('own:remove' ids)를 짝지어 지운다.
//   새로고침·재접속하면 서버가 가진 내 획(sync)으로 다시 채운다. 완료하면 비운다 (고정된 그림은 큰 화면에).
import { zoomedWidth } from '../shared/zoomwidth.js';

/** @param {{ PW: number, PH: number, minDistPx: number, widths: Record<string, number> }} cfg 서버 config와 같은 값 */
export function createMyDrawing(cfg, { firstK = Math.floor(Math.random() * 1e6) * 1e5 } = {}) {
  let list = []; // [{ k, id, style, w(그림 영역 px), pts: [x0, y0, x1, y1, …] 0~1 }]
  let seq = firstK;
  let live = null; // 지금 긋는 획 (list의 마지막)
  let epoch = 0; // 있던 획이 빠지거나 통째로 바뀔 때마다 +1 → 그린 것을 처음부터 다시
  const api = {
    get list() { return list; }, get live() { return live; }, get epoch() { return epoch; },
    /**
     * 서버로 보내는 좌표 하나. 펜으로 누르고 있으면 그 획의 번호 k를, 아니면 null을 돌려준다.
     * @returns {{ k: number|null, started: boolean }}
     */
    add({ x, y, down, tool, style, width, z = 1 }) {
      if (!down || tool !== 'pen') { live = null; return { k: null, started: false }; }
      if (!live) {
        live = { k: ++seq, id: null, style, w: zoomedWidth(cfg.widths[width] ?? cfg.widths.m, z), pts: [x, y] };
        list.push(live);
        return { k: live.k, started: true };
      }
      const p = live.pts, n = p.length;
      const near = n && Math.hypot((x - p[n - 2]) * cfg.PW, (y - p[n - 1]) * cfg.PH) < cfg.minDistPx / z; // 서버가 버리는 점은 여기서도 버린다
      if (!near) p.push(x, y);
      return { k: live.k, started: false };
    },
    /** 다음 좌표는 새 획으로 (끊긴 사이·손을 뗐다 바로 다시 댐). @returns 지금까지의 마지막 번호 */
    breakStroke() { live = null; return seq; },
    /** 서버가 획 번호를 알려 줌 */
    onStart({ id, k } = {}) { const s = list.findLast((q) => q.k === k); if (s && typeof id === 'string') s.id = id; },
    /** 서버가 지운 내 획. 긋는 중이던 획이면 지금 자리부터 새로 */
    remove({ ids = [], all = false } = {}) {
      const gone = new Set(ids);
      const before = list.length;
      list = list.filter((s) => s === live || !(all || (s.id && gone.has(s.id))));
      const cut = live && (all || (live.id && gone.has(live.id)));
      if (cut) { live.pts = live.pts.slice(-2); live.id = null; }
      if (cut || list.length !== before) epoch++;
    },
    /** 아직 서버가 답하기 전이라도 지금 긋는 획을 거둔다 (확대하려다 그어진 획). @returns 거둔 획 번호 또는 null */
    cancelLive() {
      if (!live) return null;
      const { k } = live;
      list = list.filter((s) => s !== live);
      live = null;
      epoch++;
      return k;
    },
    clear() { list = []; live = null; epoch++; },
    /** 서버가 가진 내 획으로 바꾼다. 물어본 뒤(번호 afterK 다음)에 그은 획은 그대로 둔다 */
    sync(strokes, afterK) {
      if (!Array.isArray(strokes)) return;
      const kept = list.filter((s) => s.k > afterK);
      list = [...strokes.map((s) => ({ k: -1, id: s.id, style: s.style, w: s.width, pts: s.pts.map((v) => v / 1e4) })), ...kept];
      epoch++;
    },
  };
  return api;
}
