// 개선안(2차 피드백 '특정 획만 골라 지우기'): 운영자 화면의 캔버스 미리 보기에서
// 누르면 그 자리를 지나는 획, 끌면 그 네모를 지나는 획을 위에 그려진 것부터 보여 주고, 고른 획만 지운다.
// 건전하지 않은 그림 하나만 지울 때 쓴다 (그 관객의 다른 선·다른 관객의 선은 그대로).
// 서버: 'strokesIn' { box: [x0,y0,x1,y1] (0~1) } → { items, more }, 'deleteStrokes' { items: [{ id, n }] } → { deleted }
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const STYLE = { brush: '붓', marker: '마커', crayon: '크레용', watercolor: '수채', spray: '스프레이', bleed: '번짐' };
const CLICK_PX = 12; // 누른 자리로 볼 범위 (미리 보기 화면 px)

/** @param {{ socket: any }} ctx  @param {{ img: HTMLImageElement, overlay: HTMLCanvasElement, panel: HTMLElement }} el */
export function mountStrokePick(ctx, el) {
  const $ = (id) => document.getElementById(id);
  const { img, overlay, panel } = el;
  const oc = overlay.getContext('2d');
  let items = [];
  let checked = new Set(); // 고른 획 key
  let hover = null;
  let drag = null; // { x0, y0, x1, y1 } (0~1)
  let lastBox = null;
  let gone = []; // 방금 지운 획 (스냅샷에 반영될 때까지 90초 동안 점선으로)
  const keyOf = (it) => it.id || `n${it.n}`;

  function fit() {
    const r = img.getBoundingClientRect();
    overlay.style.width = `${r.width}px`;
    overlay.style.height = `${r.height}px`;
    overlay.width = Math.round(r.width * devicePixelRatio);
    overlay.height = Math.round(r.height * devicePixelRatio);
    draw();
  }
  const norm = (e) => {
    const r = img.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)), r };
  };

  function strokePath(it, w, h) {
    oc.beginPath();
    it.points.forEach((p, i) => (i ? oc.lineTo(p[0] * w, p[1] * h) : oc.moveTo(p[0] * w, p[1] * h)));
    if (it.points.length === 1) oc.lineTo(it.points[0][0] * w + 0.5, it.points[0][1] * h);
  }
  function draw() {
    const w = overlay.width, h = overlay.height;
    oc.clearRect(0, 0, w, h);
    const sc = w / (img.naturalWidth || 1920); // 그림 영역 px → 미리 보기 px (굵기). 스냅샷 = 그림 영역 크기
    oc.lineCap = oc.lineJoin = 'round';
    gone = gone.filter((it) => Date.now() - it.at < 90000);
    for (const it of gone) { // 지운 획: 회색 점선
      strokePath(it, w, h);
      oc.setLineDash([6 * devicePixelRatio, 5 * devicePixelRatio]);
      oc.strokeStyle = 'rgba(120,120,120,.9)';
      oc.lineWidth = 2 * devicePixelRatio;
      oc.stroke();
      oc.setLineDash([]);
    }
    for (const it of items) {
      const on = checked.has(keyOf(it)), hv = hover === keyOf(it);
      if (!on && !hv) continue;
      strokePath(it, w, h);
      oc.strokeStyle = hv ? 'rgba(255,255,255,.95)' : 'rgba(236,58,109,.95)';
      oc.lineWidth = Math.max(3 * devicePixelRatio, (it.width || 18) * sc + 6 * devicePixelRatio);
      oc.stroke();
      strokePath(it, w, h);
      oc.strokeStyle = hv ? '#111' : it.color;
      oc.lineWidth = Math.max(1.5 * devicePixelRatio, (it.width || 18) * sc);
      oc.stroke();
    }
    if (drag) {
      oc.strokeStyle = '#ec3a6d';
      oc.lineWidth = 2 * devicePixelRatio;
      oc.setLineDash([5 * devicePixelRatio, 4 * devicePixelRatio]);
      oc.strokeRect(drag.x0 * w, drag.y0 * h, (drag.x1 - drag.x0) * w, (drag.y1 - drag.y0) * h);
      oc.setLineDash([]);
    }
  }

  function render(more = 0) {
    panel.hidden = false;
    $('pick-title').textContent = items.length ? `고른 자리의 획 ${items.length}개${more ? ` (+${more}개 더 — 더 좁게 골라 주세요)` : ''} · 위에 그려진 것부터` : '이 자리에는 지울 획이 없어요';
    $('pick-list').innerHTML = items.map((it) => {
      const k = keyOf(it);
      return `<label class="pick-row" data-k="${esc(k)}"><input type="checkbox" data-k="${esc(k)}" ${checked.has(k) ? 'checked' : ''}>
        <i class="sw" style="background:${esc(it.color)}"></i>
        <b>${it.name ? `${esc(it.name)} · ` : ''}${it.no != null ? `No.${it.no}` : esc(String(it.clientId || '').slice(0, 8))}</b>
        <span>${esc(STYLE[it.style] || it.style)} · ${it.dry ? '고정됨' : '그리는 중'} · 점 ${it.points.length}${it.inside >= 0.9 ? ' · 네모 안' : it.inside > 0 ? ` · 네모 안 ${Math.round(it.inside * 100)}%` : ''}</span></label>`;
    }).join('');
    $('pick-delete').disabled = !checked.size;
    $('pick-delete').textContent = `선택한 획 지우기 (${checked.size}개)`;
    draw();
  }

  function ask(box, isClick) {
    lastBox = box;
    ctx.socket?.emit('strokesIn', { box }, (r) => {
      items = r?.items || [];
      // 누름: 맨 위 획 하나만 미리 고름. 끌기: 네모 안에 거의 다 든 획만 미리 고름 (가로지르는 남의 선은 빼 둠)
      checked = new Set(isClick ? items.slice(0, 1).map(keyOf) : items.filter((it) => it.inside >= 0.9).map(keyOf));
      render(r?.more || 0);
    });
  }

  overlay.addEventListener('pointerdown', (e) => {
    if (img.hidden) return;
    const p = norm(e);
    overlay.setPointerCapture(e.pointerId);
    drag = { sx: p.x, sy: p.y, x0: p.x, y0: p.y, x1: p.x, y1: p.y, px: e.clientX, py: e.clientY };
  });
  overlay.addEventListener('pointermove', (e) => {
    if (drag) {
      const p = norm(e);
      Object.assign(drag, { x0: Math.min(drag.sx, p.x), y0: Math.min(drag.sy, p.y), x1: Math.max(drag.sx, p.x), y1: Math.max(drag.sy, p.y) });
      draw();
    }
  });
  overlay.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    const { r } = norm(e);
    const moved = Math.hypot(e.clientX - d.px, e.clientY - d.py) > 6;
    if (moved) ask([d.x0, d.y0, d.x1, d.y1], false);
    else {
      const ex = CLICK_PX / r.width, ey = CLICK_PX / r.height;
      ask([d.sx - ex, d.sy - ey, d.sx + ex, d.sy + ey], true);
    }
  });
  overlay.addEventListener('pointercancel', () => { drag = null; draw(); });

  $('pick-list').addEventListener('change', (e) => {
    const k = e.target?.dataset?.k;
    if (!k) return;
    if (e.target.checked) checked.add(k); else checked.delete(k);
    render();
  });
  $('pick-list').addEventListener('pointerover', (e) => { const k = e.target.closest('.pick-row')?.dataset.k ?? null; if (k !== hover) { hover = k; draw(); } });
  $('pick-list').addEventListener('pointerleave', () => { hover = null; draw(); });
  $('pick-all').onclick = () => { checked = new Set(items.map(keyOf)); render(); };
  $('pick-none').onclick = () => { checked.clear(); render(); };
  $('pick-close').onclick = () => { items = []; checked.clear(); panel.hidden = true; draw(); };
  $('pick-delete').onclick = () => {
    const sel = items.filter((it) => checked.has(keyOf(it)));
    if (!sel.length || !confirm(`고른 획 ${sel.length}개를 지울까요? (큰 화면에서 바로 사라지고 되돌릴 수 없어요)`)) return;
    ctx.socket?.emit('deleteStrokes', { items: sel.map((it) => ({ id: it.id, n: it.n })) }, (r) => {
      gone = [...gone, ...sel.map((it) => ({ ...it, at: Date.now() }))].slice(-200);
      $('pick-result').textContent = r?.error ? `지우기 실패: ${r.error}` : `획 ${r?.deleted ?? 0}개를 지웠어요${r?.rebake ? ' (큰 화면이 그 자리를 다시 그려요)' : ''}. 미리 보기 그림은 다음 스냅샷 때 바뀌어요 (점선 = 지운 획).`;
      if (lastBox) ask(lastBox, false); else render();
    });
  };
  img.addEventListener('load', fit); // 스냅샷이 바뀌면(10초마다) 덮개 크기를 다시 맞추고 다시 그린다
  addEventListener('resize', fit);
  return { fit };
}
