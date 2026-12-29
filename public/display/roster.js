// 위 띠의 명단 (3차 피드백 '각 색·그림별로 누가 그렸는지'): 국기 · 이름(색 코드) · 색.
//   적을 때는 가운데에 가만히 있고, 두 줄에 다 들어가지 않으면 두 줄이 천천히 흐른다 (기다리면 누구나 자기 이름을 본다).
//   방금 온 사람은 맨 먼저 나오고, 지금 그리는 사람은 셋에 한 번꼴로 더 자주 나온다.
// 끊김이 없도록:
//   · 움직임은 모두 브라우저 합성기가 맡는 애니메이션(translate3d)이라 그림 그리기·좌표 처리와 다투지 않는다. 매 프레임 도는 코드가 없다.
//   · 흐를 때 화면에 있는 이름표(20개 안팎)만 DOM에 둔다. 100명이 넘어도 일이 늘지 않는다.
//   · 서버는 명단이 바뀐 때만 보낸다 (server/app.js 'roster').
import { flagUrl } from '/shared/countries.js';

const GAP = 16; // 이름표 사이 px
const EDGE = 40; // 가만히 있을 때 양쪽 여백 px
const SPEED = [104, 92]; // 줄마다 흐르는 속도 px/초 (조금 다르게)
const AHEAD_MS = 2500; // 이만큼 앞서 다음 이름표를 올려 둔다
const TICK_MS = 500;
const FONT = '600 20px Pretendard';

/** @param {{ el: HTMLElement, band: HTMLElement, noLabel?: (no: number) => string, onChange?: () => void }} o */
export function createRoster({ el, band, noLabel = (no) => `No.${no}`, onChange }) {
  const lanes = [0, 1].map((i) => {
    const d = document.createElement('div');
    d.className = 'lane';
    el.appendChild(d);
    return { el: d, i, next: 0 };
  });
  const items = new Map(); // id → { id, name, cc, color, no, on, el, w, shown(마지막으로 나온 순서), anim }
  let mode = 'empty'; // 'empty' | 'static' | 'flow'
  let seq = 0, picks = 0, version = 0;
  const label = (r) => r.name || (r.no != null ? noLabel(r.no) : '');
  const now = () => document.timeline.currentTime ?? performance.now();

  function build(it) {
    const d = document.createElement('div');
    d.className = 'who';
    d.innerHTML = '<img class="flag" alt=""><span class="txt"><b></b><small></small></span><i class="dot"></i>';
    it.el = d;
    paint(it);
  }
  function paint(it) {
    const d = it.el;
    const flag = d.firstChild;
    flag.hidden = !it.cc;
    if (it.cc && flag.dataset.cc !== it.cc) { flag.dataset.cc = it.cc; flag.src = flagUrl(it.cc); }
    d.querySelector('b').textContent = label(it);
    d.querySelector('small').textContent = it.color.toUpperCase();
    d.style.setProperty('--c', it.color);
    d.classList.toggle('on', it.on);
  }
  /** 이름표 너비 (한 번만 재고 기억). 화면 밖에서 잰다 */
  function measure(list) {
    const need = list.filter((it) => !it.w);
    if (!need.length) return;
    const box = document.createElement('div');
    box.className = 'lane measure';
    for (const it of need) { it.keep = it.el.parentElement; if (!it.keep) box.appendChild(it.el); }
    el.appendChild(box);
    for (const it of need) it.w = Math.ceil(it.el.offsetWidth);
    for (const it of need) if (!it.keep) it.el.remove();
    box.remove();
  }

  // ── 적을 때: 가운데 한 줄 또는 두 줄 ──
  function fitRows(list, W) {
    const max = W - EDGE * 2;
    const width = (row) => row.reduce((s, it) => s + it.w + GAP, -GAP);
    if (width(list) <= max) return [list];
    // 먼저 온 순서대로 첫 줄을 채우고 나머지는 둘째 줄 (길이를 비슷하게)
    const half = width(list) / 2;
    const a = [];
    let s = 0, i = 0;
    for (; i < list.length && (s + list[i].w / 2 <= half || !a.length); i++) { a.push(list[i]); s += list[i].w + GAP; }
    const b = list.slice(i);
    return width(a) <= max && width(b) <= max ? [a, b] : null;
  }
  function layoutStatic(rows, W) {
    el.classList.toggle('one', rows.length === 1);
    rows.forEach((row, r) => {
      let x = (W - row.reduce((s, it) => s + it.w + GAP, -GAP)) / 2;
      for (const it of row) {
        const isNew = it.el.parentElement !== lanes[r].el;
        if (isNew) { lanes[r].el.appendChild(it.el); it.el.classList.add('still'); it.el.style.transform = `translate3d(${x}px, 0, 0)`; it.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: 'ease-out' }); }
        else it.el.style.transform = `translate3d(${x}px, 0, 0)`; // CSS transition으로 자리를 옮긴다
        it.x = x;
        it.shown = ++seq;
        x += it.w + GAP;
      }
    });
  }

  // ── 많을 때: 두 줄이 오른쪽에서 왼쪽으로 흐른다 ──
  function run(it, lane, from, startTime) {
    const v = SPEED[lane.i];
    if (it.el.parentElement !== lane.el) lane.el.appendChild(it.el);
    it.el.classList.remove('still');
    it.el.style.transform = '';
    const a = it.el.animate([{ transform: `translate3d(${from}px, 0, 0)` }, { transform: `translate3d(${-it.w - 4}px, 0, 0)` }],
      { duration: ((from + it.w + 4) / v) * 1000, easing: 'linear', fill: 'both' });
    a.startTime = startTime;
    it.anim = a;
    it.shown = ++seq;
    a.onfinish = () => { if (it.anim === a) { it.anim = null; it.el.remove(); a.cancel(); } };
    return a;
  }
  /** 다음에 나올 사람: 화면에 없는 사람 중 가장 오래 안 나온 사람 (아직 한 번도 안 나온 사람이 먼저). 세 번에 한 번은 그리는 사람 중에서 */
  function pick() {
    const free = [...items.values()].filter((it) => !it.anim);
    const oldest = (list) => list.reduce((m, it) => (!m || it.shown < m.shown ? it : m), null);
    const fresh = free.findLast((it) => !it.shown); // 방금 온 사람부터
    if (fresh) return fresh;
    return (picks++ % 3 === 2 && oldest(free.filter((it) => it.on))) || oldest(free);
  }
  function feed() {
    if (mode !== 'flow') return;
    const W = el.clientWidth, t = now();
    for (;;) {
      const lane = lanes[0].next <= lanes[1].next ? lanes[0] : lanes[1];
      if (lane.next < t) lane.next = t; // 탭이 가려져 있었거나 처음
      if (lane.next > t + AHEAD_MS) return;
      const it = pick();
      if (!it) return; // 모두 화면에 있다: 다음 차례에
      run(it, lane, W, lane.next);
      lane.next += ((it.w + GAP) / SPEED[lane.i]) * 1000;
    }
  }
  function toFlow() {
    // 가만히 있던 이름표는 그 자리에서부터 흘러 나간다. 새 이름표는 그 뒤에 이어 붙는다
    const W = el.clientWidth, t = now();
    el.classList.remove('one');
    for (const lane of lanes) {
      let right = 0;
      for (const it of items.values()) {
        if (it.el.parentElement !== lane.el) continue;
        run(it, lane, it.x ?? 0, t);
        right = Math.max(right, (it.x ?? 0) + it.w);
      }
      lane.next = t + (Math.max(0, right + GAP - W) / SPEED[lane.i]) * 1000;
    }
    mode = 'flow';
  }
  function stopFlow() {
    for (const it of items.values()) { it.anim?.cancel(); it.anim = null; it.el.remove(); }
  }
  function layout() {
    arrange();
    el.classList.toggle('flow', mode === 'flow');
  }
  function arrange() {
    const list = [...items.values()];
    const W = el.clientWidth;
    band.classList.toggle('has-roster', list.length > 0);
    if (!list.length) { stopFlow(); mode = 'empty'; return; }
    measure(list);
    const rows = fitRows(list, W);
    if (rows) {
      if (mode === 'flow') stopFlow();
      mode = 'static';
      layoutStatic(rows, W);
    } else {
      if (mode !== 'flow') toFlow();
      feed();
    }
  }

  function apply(list) {
    const seen = new Set();
    // 가만히 있을 때의 순서 = 온 순서 (명단은 최근 순으로 온다)
    for (const r of [...list].reverse()) {
      if (typeof r?.id !== 'string' || !r.color) continue;
      seen.add(r.id);
      const it = items.get(r.id);
      if (!it) {
        const n = { ...r, shown: 0, w: 0, anim: null };
        items.set(r.id, n);
        build(n);
        continue;
      }
      if (label(it) !== label(r) || it.cc !== r.cc) it.w = 0;
      if (it.w && it.color === r.color && it.on === r.on) continue;
      Object.assign(it, r);
      paint(it);
    }
    for (const [id, it] of items) {
      if (seen.has(id)) continue;
      items.delete(id);
      it.anim?.pause();
      const el2 = it.el;
      if (el2.parentElement) el2.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: 'forwards' }).onfinish = () => el2.remove();
    }
    layout();
    onChange?.();
  }
  setInterval(feed, TICK_MS);

  return {
    /** 서버 'roster': 이름에 쓰인 글꼴 조각을 먼저 받고(너비가 맞게) 배치한다. 글꼴이 늦으면 1.5초까지만 기다린다 */
    async set(list) {
      if (!Array.isArray(list)) return;
      const v = ++version;
      const text = list.map((r) => label(r)).join('') + '#0123456789ABCDEFNo.';
      await Promise.race([document.fonts?.load(FONT, text).catch(() => null), new Promise((r) => setTimeout(r, 1500))]);
      if (v === version) apply(list);
    },
    /** 커서·완료 이름표에 쓸 이름 (이름이 없거나 숨긴 사람은 null) */
    nameOf: (id) => items.get(id)?.name || null,
    relayout: () => { if (mode !== 'empty') layout(); },
    debug: () => ({ mode, count: items.size, dom: el.querySelectorAll('.who').length, lanes: lanes.map((l) => [...l.el.children].map((c) => ({ text: c.querySelector('b').textContent, x: Math.round(c.getBoundingClientRect().left), w: Math.round(c.getBoundingClientRect().width) })).sort((a, b) => a.x - b.x)) }),
  };
}
