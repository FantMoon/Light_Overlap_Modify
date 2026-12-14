// 투사 보정: 캔버스(W×H)의 네 모서리를 화면 위 임의의 네 점으로 옮기는 CSS matrix3d
const KEY = 'gyeopbit.warp';

function adj(m) {
  return [m[4] * m[8] - m[5] * m[7], m[2] * m[7] - m[1] * m[8], m[1] * m[5] - m[2] * m[4],
    m[5] * m[6] - m[3] * m[8], m[0] * m[8] - m[2] * m[6], m[2] * m[3] - m[0] * m[5],
    m[3] * m[7] - m[4] * m[6], m[1] * m[6] - m[0] * m[7], m[0] * m[4] - m[1] * m[3]];
}
function mulMM(a, b) {
  const c = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    let s = 0;
    for (let k = 0; k < 3; k++) s += a[3 * i + k] * b[3 * k + j];
    c[3 * i + j] = s;
  }
  return c;
}
const mulMV = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
function basis(p) {
  const m = [p[0][0], p[1][0], p[2][0], p[0][1], p[1][1], p[2][1], 1, 1, 1];
  const v = mulMV(adj(m), [p[3][0], p[3][1], 1]);
  return mulMM(m, [v[0], 0, 0, 0, v[1], 0, 0, 0, v[2]]);
}
/** src, dst: [[x,y]×4] (좌상, 우상, 좌하, 우하) */
export function matrix3d(src, dst) {
  const t = mulMM(basis(dst), adj(basis(src)));
  const n = t.map((v) => v / t[8]);
  return `matrix3d(${[n[0], n[3], 0, n[6], n[1], n[4], 0, n[7], 0, 0, 1, 0, n[2], n[5], 0, n[8]].join(',')})`;
}

export function createWarp(stage, W, H) {
  const src = [[0, 0], [W, 0], [0, H], [W, H]];
  let corners = null;
  try { corners = JSON.parse(localStorage.getItem(KEY)); } catch { /* 저장소 없음 */ }
  let editing = false;
  const handles = [];

  const fit = () => {
    const s = Math.min(innerWidth / W, innerHeight / H);
    const ox = (innerWidth - W * s) / 2, oy = (innerHeight - H * s) / 2;
    return [[ox, oy], [ox + W * s, oy], [ox, oy + H * s], [ox + W * s, oy + H * s]];
  };
  const current = () => corners || fit();

  const apply = () => {
    stage.style.transform = matrix3d(src, current());
    current().forEach((c, i) => handles[i] && (handles[i].style.transform = `translate(${c[0]}px, ${c[1]}px)`));
  };

  current().forEach((_, i) => {
    const h = document.createElement('div');
    h.className = 'warp-handle';
    h.hidden = true;
    h.addEventListener('pointerdown', (e) => {
      h.setPointerCapture(e.pointerId);
      corners = corners || fit();
      const move = (ev) => { corners[i] = [ev.clientX, ev.clientY]; apply(); };
      const up = () => {
        h.removeEventListener('pointermove', move);
        try { localStorage.setItem(KEY, JSON.stringify(corners)); } catch { /* 무시 */ }
      };
      h.addEventListener('pointermove', move);
      h.addEventListener('pointerup', up, { once: true });
    });
    document.body.appendChild(h);
    handles.push(h);
  });

  addEventListener('resize', apply);
  apply();

  return {
    toggle() {
      editing = !editing;
      handles.forEach((h) => (h.hidden = !editing));
      document.body.classList.toggle('warp-editing', editing);
      return editing;
    },
    reset() {
      corners = null;
      try { localStorage.removeItem(KEY); } catch { /* 무시 */ }
      apply();
    },
  };
}
