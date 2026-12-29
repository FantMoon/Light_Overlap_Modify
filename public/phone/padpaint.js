// 터치 패드 그리기 (3차 피드백). 끊김이 없도록:
//   · 끝난 획은 한 번만 층(layer)에 그려 두고, 매 프레임에는 층 + 지금 긋는 획 하나만 그린다 (바뀐 것이 없으면 아무것도 안 그림).
//   · 확대·이동하는 동안에는 이미 그린 층을 늘이고 옮겨 보여 주고, 손이 멈추면(SETTLE_MS) 새 배율로 또렷하게 다시 그린다.
//   · 긴 획은 CHUNK 점마다 앞부분을 층에 넘겨, 오래 그어도 한 프레임의 일이 늘지 않는다.
// 다른 관객의 그림은 받지 않는다 (내 획만). 붓 느낌은 큰 화면의 간단한 흉내이고, 자리와 굵기는 같다.
const CHUNK = 240, CHUNK_SOFT = 1500; // 점. 비치는 붓(수채·크레용·번짐)은 이어 붙인 자리가 진해 보이므로 훨씬 드물게
const SETTLE_MS = 110;
const MINI_W = 960; // 그림 영역 전체를 담은 작은 층: 미니맵 + 확대·이동 중 빈 자리 채우기
const FULL = { x0: 0, y0: 0, ww: 1, hh: 1 };
const TAU = Math.PI * 2;

/** 크레용·스프레이 결: 내 색 점이 흩어진 작은 무늬 (한 번 만들어 두고 선 색으로 쓴다) */
function grain(color, size, cover, dot) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  g.fillStyle = color;
  for (let i = 0, n = (size * size * cover) / (dot * dot); i < n; i++) g.fillRect(rnd() * size, rnd() * size, dot, dot);
  return c;
}

/** @param {{ PW: number, PH: number }} size 그림 영역 px (서버 config) */
export function createPadPainter(size) {
  let color = '#888';
  let tiles = null; // { crayon, spray }
  const make = () => { const cv = document.createElement('canvas'); return { cv, g: cv.getContext('2d'), n: 0, livePts: 0, epoch: -1, view: null }; };
  const layer = make(), mini = make();
  let changedAt = -Infinity; // 창이 마지막으로 바뀐 시각
  let lastView = '';

  function patternOf(g, style) {
    tiles ??= { crayon: grain(color, 96, 1.5, 2), spray: grain(color, 96, 0.35, 2) };
    return g.createPattern(tiles[style], 'repeat');
  }
  /** 획 하나 (점 from부터). view = 이 그림판이 맡은 창 */
  function stroke(g, w, h, s, view, from = 0, tail = null) {
    const { pts } = s;
    const sx = w / view.ww, sy = h / view.hh;
    const X = (i) => (pts[i] - view.x0) * sx, Y = (i) => (pts[i + 1] - view.y0) * sy;
    if (!pts.length) return;
    g.beginPath();
    g.moveTo(X(from), Y(from));
    for (let i = from + 2; i < pts.length; i += 2) g.lineTo(X(i), Y(i));
    if (tail) g.lineTo((tail.x - view.x0) * sx, (tail.y - view.y0) * sy);
    if (from + 2 >= pts.length && !tail) g.lineTo(X(from) + 0.01, Y(from)); // 점 하나
    const lw = Math.max(1, (s.w / size.PW) * sx);
    const pass = (k, alpha, style = color) => { g.lineWidth = lw * k; g.globalAlpha = alpha; g.strokeStyle = style; g.stroke(); };
    g.lineCap = g.lineJoin = 'round';
    if (s.style === 'watercolor') pass(1, 0.5);
    else if (s.style === 'crayon') { pass(1, 0.28); pass(1, 0.9, patternOf(g, 'crayon')); }
    else if (s.style === 'spray') pass(1.25, 0.95, patternOf(g, 'spray'));
    else if (s.style === 'bleed') { pass(2.6, 0.13); pass(1.8, 0.16); pass(1, 0.85); }
    else pass(1, s.style === 'marker' ? 0.86 : 1);
    g.globalAlpha = 1;
  }
  /** 층을 최신으로: 새로 끝난 획만 덧그린다. 획이 빠졌거나 창이 바뀌었으면 처음부터 */
  function refresh(L, drawing, view, { redraw = false } = {}) {
    const { list, live } = drawing;
    const w = L.cv.width, h = L.cv.height;
    if (redraw || L.epoch !== drawing.epoch) {
      L.g.clearRect(0, 0, w, h);
      Object.assign(L, { n: 0, livePts: 0, epoch: drawing.epoch, view: { x0: view.x0, y0: view.y0, ww: view.ww, hh: view.hh } });
    }
    const done = live ? list.length - 1 : list.length;
    for (; L.n < done; L.n++) { stroke(L.g, w, h, list[L.n], L.view, L.livePts); L.livePts = 0; }
    // 긋는 중인 긴 획: 앞부분을 층에 넘긴다 (마지막 점은 겹치게 두어 이어 그린다)
    if (live && (live.pts.length - L.livePts) / 2 > (['watercolor', 'crayon', 'bleed'].includes(live.style) ? CHUNK_SOFT : CHUNK)) {
      stroke(L.g, w, h, live, L.view, L.livePts);
      L.livePts = live.pts.length - 2;
    }
  }
  const same = (a, b) => a && a.x0 === b.x0 && a.y0 === b.y0 && a.ww === b.ww && a.hh === b.hh;

  return {
    setColor(c) { if (c && c !== color) { color = c; tiles = null; layer.epoch = mini.epoch = -1; } },
    resize(w, h) {
      if (layer.cv.width !== w || layer.cv.height !== h) { layer.cv.width = w; layer.cv.height = h; layer.epoch = -1; }
      const mh = Math.round((MINI_W * size.PH) / size.PW);
      if (mini.cv.width !== MINI_W || mini.cv.height !== mh) { mini.cv.width = MINI_W; mini.cv.height = mh; mini.epoch = -1; }
    },
    /**
     * 패드 한 장을 그린다. tail = 손가락의 지금 자리 (아직 보내지 않은 끝부분)
     * @returns {boolean} 조금 뒤에 한 번 더 그려야 하는가 (확대·이동이 멈춘 뒤 또렷하게)
     */
    draw(ctx, drawing, view, now, { tail = null, eraser = null } = {}) {
      const w = ctx.canvas.width, h = ctx.canvas.height;
      const key = `${view.x0}|${view.y0}|${view.ww}|${view.hh}`;
      if (key !== lastView) { lastView = key; changedAt = now; }
      let waiting = false;
      if (layer.epoch === -1 || layer.epoch !== drawing.epoch) refresh(layer, drawing, view, { redraw: true });
      else if (!same(layer.view, view)) {
        waiting = now - changedAt < SETTLE_MS;
        refresh(layer, drawing, view, { redraw: !waiting });
      } else refresh(layer, drawing, view);
      refresh(mini, drawing, FULL);

      ctx.clearRect(0, 0, w, h);
      if (same(layer.view, view)) ctx.drawImage(layer.cv, 0, 0);
      else {
        // 확대·이동 중: 작은 층을 깔고, 전에 그린 또렷한 층을 늘이고 옮겨 그 위에
        const v = layer.view;
        ctx.drawImage(mini.cv, view.x0 * mini.cv.width, view.y0 * mini.cv.height, view.ww * mini.cv.width, view.hh * mini.cv.height, 0, 0, w, h);
        const dx = ((v.x0 - view.x0) / view.ww) * w, dy = ((v.y0 - view.y0) / view.hh) * h, dw = (v.ww / view.ww) * w, dh = (v.hh / view.hh) * h;
        ctx.clearRect(dx, dy, dw, dh);
        ctx.drawImage(layer.cv, dx, dy, dw, dh);
      }
      if (drawing.live) stroke(ctx, w, h, drawing.live, view, same(layer.view, view) ? layer.livePts : 0, tail);
      if (eraser) { // 지우개가 닿는 크기
        ctx.beginPath();
        ctx.ellipse(((eraser.x - view.x0) / view.ww) * w, ((eraser.y - view.y0) / view.hh) * h, (eraser.r / size.PW / view.ww) * w, (eraser.r / size.PH / view.hh) * h, 0, 0, TAU);
        ctx.fillStyle = 'rgba(28,27,33,.06)';
        ctx.fill();
        ctx.lineWidth = w / 300;
        ctx.strokeStyle = 'rgba(28,27,33,.45)';
        ctx.stroke();
      }
      return waiting;
    },
    /** 미니맵: 그림 영역 전체의 내 그림 + 지금 자리 */
    drawMap(ctx, drawing, at) {
      const w = ctx.canvas.width, h = ctx.canvas.height;
      ctx.clearRect(0, 0, w, h);
      if (!w || !h) return;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(mini.cv, 0, 0, w, h);
      if (drawing.live) stroke(ctx, w, h, drawing.live, FULL, mini.livePts);
      if (!at) return;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(at.x * w, at.y * h, h / 15, 0, TAU);
      ctx.fill();
    },
    /** 시험용: 지금 층에 그려진 획 수 */
    get painted() { return layer.n; },
  };
}
