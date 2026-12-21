// 겹침 감지 (개선안): '다른 사람의 선과 겹친 순간'을 서버가 알아차린다.
//
// 그림 영역(px)을 cell px 칸으로 나누고, 칸마다 최근에 칠한 사람(최대 keep명)을 기억한다.
// 새 선분이 칠하는 칸에 다른 사람이 이미 있으면 '겹침'이다. 렌더러의 혼색 계산과는 별개인 근사값이다
// (칸 단위라 실제 픽셀이 닿기 직전·직후에 몇 px 차이가 날 수 있다). 화면 연출·폰 알림·기록에만 쓰고,
// 캔버스 그림 자체에는 영향을 주지 않는다.
//
// 메모리: 1920×800 / 12px = 160×67칸 × 최대 4명. 칸 하나에 같은 사람은 한 번만 (가장 최근으로 옮김).

/**
 * @param {{ W: number, H: number, cell?: number, keep?: number }} o
 */
export function createOverlapGrid({ W, H, cell = 12, keep = 4 }) {
  const cols = Math.ceil(W / cell), rows = Math.ceil(H / cell);
  /** @type {Array<Array<{ o: string, c: string, no: number|null }>|undefined>} */
  let cells = new Array(cols * rows);

  /** 선분 a→b(px)와 반지름 r(px)이 덮는 칸 번호들 */
  function cellsOf(ax, ay, bx, by, r) {
    const out = new Set();
    const len = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.ceil(len / (cell / 2)));
    const reach = r + cell * 0.5; // 칸 가운데까지 거리 기준 (칸 반만큼 여유)
    const span = Math.ceil(reach / cell);
    for (let i = 0; i <= steps; i++) {
      const x = ax + ((bx - ax) * i) / steps, y = ay + ((by - ay) * i) / steps;
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
      for (let dy = -span; dy <= span; dy++) {
        const yy = cy + dy;
        if (yy < 0 || yy >= rows) continue;
        for (let dx = -span; dx <= span; dx++) {
          const xx = cx + dx;
          if (xx < 0 || xx >= cols) continue;
          const mx = (xx + 0.5) * cell, my = (yy + 0.5) * cell;
          if ((mx - x) ** 2 + (my - y) ** 2 <= reach * reach) out.add(yy * cols + xx);
        }
      }
    }
    return out;
  }

  return {
    cols, rows, cell,
    /**
     * owner가 선분을 칠함. 그 자리에 있던 '다른 사람' 목록을 돌려준다 (사람마다 처음 닿은 칸의 가운데 px).
     * @returns {Array<{ owner: string, color: string, no: number|null, x: number, y: number }>}
     */
    mark(owner, color, no, ax, ay, bx, by, r) {
      const hits = new Map();
      for (const k of cellsOf(ax, ay, bx, by, r)) {
        let list = cells[k];
        if (list) {
          for (const e of list) {
            if (e.o !== owner && !hits.has(e.o)) {
              hits.set(e.o, { owner: e.o, color: e.c, no: e.no, x: ((k % cols) + 0.5) * cell, y: (Math.floor(k / cols) + 0.5) * cell });
            }
          }
          const i = list.findIndex((e) => e.o === owner);
          if (i >= 0) list.splice(i, 1);
        } else list = cells[k] = [];
        list.push({ o: owner, c: color, no: no ?? null });
        if (list.length > keep) list.shift();
      }
      return [...hits.values()];
    },
    /**
     * 지우개로 선을 지움: 그 선이 칠했던 칸에서 owner를 뺀다 (선분 a→b, 반지름 r).
     * 같은 사람의 남은 선이 같은 칸에 있으면 부르는 쪽이 mark로 다시 채운다 (gallery.eraseAt).
     */
    unmark(owner, ax, ay, bx, by, r) {
      for (const k of cellsOf(ax, ay, bx, by, r)) {
        const list = cells[k];
        if (!list) continue;
        const i = list.findIndex((e) => e.o === owner);
        if (i < 0) continue;
        list.splice(i, 1);
        if (!list.length) cells[k] = undefined;
      }
    },
    /** 칸 하나에 있는 사람들 (시험용) */
    ownersAt(x, y) {
      const xx = Math.floor(x / cell), yy = Math.floor(y / cell);
      if (xx < 0 || yy < 0 || xx >= cols || yy >= rows) return [];
      return (cells[yy * cols + xx] || []).map((e) => e.o);
    },
    /** 운영자 '선 삭제': 그 사람을 모든 칸에서 뺀다 */
    removeOwner(owner) {
      for (let k = 0; k < cells.length; k++) {
        const list = cells[k];
        if (!list) continue;
        const kept = list.filter((e) => e.o !== owner);
        cells[k] = kept.length ? kept : undefined;
      }
    },
    clear() { cells = new Array(cols * rows); },
    /** 시험용: 칠해진 칸 수 */
    size() { return cells.reduce((n, l) => n + (l ? 1 : 0), 0); },
  };
}
