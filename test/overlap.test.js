// 개선안: 겹침 감지·관객 번호·참여 요약
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gallery } from '../server/gallery.js';
import { createOverlapGrid } from '../server/overlap.js';

const baseCfg = {
  canvasW: 1920, canvasH: 800, physicalWidthM: 3, maxActive: 4, sessionMs: 600_000, graceMs: 1_000,
  recoveryEnter: 45, recoveryExit: 60, lightnessBasic: [60, 80], lightnessRecovery: [85, 95], maxChroma: 75,
  brightnessStat: 'mean', minPointDistPx: 2, eraserRadiusPx: 36, widths: { s: 8, m: 18, l: 34 },
  styles: ['brush', 'marker', 'crayon', 'watercolor', 'spray', 'bleed'],
};

function setup(cfg = {}) {
  let now = 1_000_000;
  const events = [];
  const g = new Gallery({ ...baseCfg, ...cfg }, { now: () => now, emit: (type, payload, id) => events.push({ type, payload, id }), random: () => 0.5 });
  return { g, events, advance: (ms) => (now += ms) };
}
const line = (g, id, pts, extra = {}) => {
  for (const [x, y] of pts) g.pointer(id, { x, y, down: true, ...extra });
  g.pointer(id, { x: 0, y: 0, down: false });
};
const hline = (y, x0 = 0.2, x1 = 0.8, n = 30) => Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y]);
const vline = (x, y0 = 0.1, y1 = 0.9, n = 30) => Array.from({ length: n + 1 }, (_, i) => [x, y0 + ((y1 - y0) * i) / n]);

test('겹침 칸: 다른 사람이 칠한 칸을 지나면 그 사람을 돌려주고, 자기 칸은 세지 않는다', () => {
  const grid = createOverlapGrid({ W: 1920, H: 800, cell: 12 });
  assert.deepEqual(grid.mark('a', '#ff0000', 1, 100, 400, 900, 400, 9), []);
  assert.deepEqual(grid.mark('a', '#ff0000', 1, 100, 410, 900, 410, 9), [], '자기 선끼리는 겹침이 아니다');
  const hits = grid.mark('b', '#0000ff', 2, 500, 100, 500, 700, 9);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].owner, 'a');
  assert.equal(hits[0].no, 1);
  assert.ok(Math.abs(hits[0].y - 400) < 30, `겹친 자리 y ${hits[0].y}`);
  assert.deepEqual(grid.mark('c', '#00ff00', 3, 100, 760, 900, 760, 9), [], '떨어진 선은 겹침이 아니다');
  grid.removeOwner('a');
  assert.deepEqual(grid.mark('d', '#00ffff', 4, 500, 390, 520, 410, 9).map((h) => h.owner), ['b'], '지운 사람은 빠진다');
});

test('관객 번호: 처음 색을 받을 때 1부터 매기고, 다시 와도 같은 번호. 참여 상태·커서에 실린다', () => {
  const { g } = setup();
  assert.equal(g.join('a', { hue: 10 }).no, 1);
  assert.equal(g.join('b', { hue: 200 }).no, 2);
  g.finish('a');
  assert.equal(g.statusOf('a').no, 1, 'idle이어도 번호를 알려 준다');
  assert.equal(g.join('a', { hue: 99 }).no, 1, '다시 와도 같은 번호');
  g.pointer('b', { x: 0.5, y: 0.5, down: false });
  assert.equal(g.cursors().find((c) => c.id === 'b')?.no, 2);
  assert.equal(g.publicState().visitors, 2);
});

test('다른 사람 선과 겹치면 overlap 알림 (두 사람 폰 + 표시 화면), 자기 선끼리는 알리지 않는다', () => {
  const { g, events, advance } = setup();
  g.join('alice', { hue: 20 });
  g.join('bob', { hue: 220 });
  line(g, 'alice', hline(0.5));
  line(g, 'alice', hline(0.52));
  assert.equal(events.filter((e) => e.type === 'overlap').length, 0);
  advance(1000);
  line(g, 'bob', vline(0.5));
  const ov = events.filter((e) => e.type === 'overlap');
  assert.ok(ov.length >= 1, '겹침 알림이 있어야 한다');
  const first = ov[0].payload;
  assert.equal(first.a.id, 'bob'.slice(0, 8));
  assert.equal(first.b.id, 'alice'.slice(0, 8));
  assert.equal(first.first, true);
  assert.deepEqual(first.to.sort(), ['alice', 'bob']);
  assert.ok(Math.abs(first.x - 0.5) < 0.02 && Math.abs(first.y - 0.51) < 0.04, `자리 ${first.x},${first.y}`);
  assert.equal(g.statusOf('bob').partners, 1);
  assert.equal(g.statusOf('alice').partners, 1, '겹침을 당한 사람도 함께한 사람으로 센다');
});

test('같은 자리에서 계속 겹쳐도 알림은 몇 번만 (minIntervalMs)', () => {
  const { g, events } = setup();
  g.join('a', { hue: 20 });
  g.join('b', { hue: 220 });
  line(g, 'a', hline(0.5));
  // b가 같은 자리에서 왔다 갔다 (시간이 거의 흐르지 않음)
  const zig = Array.from({ length: 40 }, (_, i) => [0.5 + (i % 2 ? 0.004 : -0.004), 0.5 + (i % 2 ? 0.01 : -0.01)]);
  line(g, 'b', zig);
  assert.equal(events.filter((e) => e.type === 'overlap').length, 1);
});

test('끝나면 ended에 요약(번호·선 수·겹침·함께한 사람 색), 표시 화면에 signature', () => {
  const { g, events, advance } = setup();
  g.join('a', { hue: 20 });
  g.join('b', { hue: 220 });
  line(g, 'a', hline(0.5));
  advance(1000);
  line(g, 'b', vline(0.5));
  advance(1000);
  g.finish('b');
  const ended = events.find((e) => e.type === 'ended' && e.id === 'b').payload;
  assert.equal(ended.summary.no, 2);
  assert.equal(ended.summary.strokes, 1);
  assert.ok(ended.summary.overlaps >= 1);
  assert.deepEqual(ended.summary.partners.map((p) => p.no), [1]);
  assert.equal(ended.summary.partners[0].color, g.participants.get('a').color);
  const sig = events.find((e) => e.type === 'signature').payload;
  assert.equal(sig.no, 2);
  assert.equal(sig.ids.length, 1);
  const log = events.find((e) => e.type === 'inputlog' && e.id === 'b').payload;
  assert.ok(log.overlaps >= 1 && log.partners === 1 && log.firstOverlapMs != null && log.firstStrokeMs != null);
});

test('지난 관객의 마른 선과도 겹친다 (불러온 캔버스 포함), 시험 획은 세지 않는다', () => {
  const { g, events } = setup();
  g.loadTail({
    tail: [{ id: 's1', n: 1, clientId: 'old', color: '#c1ac00', style: 'brush', width: 18, points: hline(0.3) }],
    colors: [['old', { hue: 60, family: 'warm', no: 7 }]],
    head: 1, dryTotal: 1,
  });
  assert.equal(g.join('new', { hue: 200 }).no, 8, '불러온 번호 뒤부터');
  line(g, 'new', vline(0.5));
  const ov = events.find((e) => e.type === 'overlap')?.payload;
  assert.ok(ov, '마른 선과의 겹침');
  assert.equal(ov.b.no, 7);
  assert.equal(ov.b.live, false);
  assert.deepEqual(ov.to, ['new'], '지난 관객 폰에는 보내지 않는다');

  // 과녁 테스트 시험 획은 겹침 칸에 넣지 않는다
  const { g: g2, events: ev2 } = setup();
  g2.join('a', { hue: 20 });
  g2.join('b', { hue: 220 });
  g2.setTargetTest(true);
  line(g2, 'a', hline(0.5));
  line(g2, 'b', vline(0.5));
  assert.equal(ev2.filter((e) => e.type === 'overlap').length, 0);
});

test('운영자 삭제·캔버스 비우기 뒤에는 그 선과 겹치지 않는다', () => {
  const { g, events } = setup();
  g.join('a', { hue: 20 });
  g.join('b', { hue: 220 });
  line(g, 'a', hline(0.5));
  g.deleteUser('a');
  line(g, 'b', vline(0.5));
  assert.equal(events.filter((e) => e.type === 'overlap').length, 0);
  line(g, 'b', hline(0.2));
  g.clearCanvas();
  line(g, 'a', vline(0.3));
  assert.equal(events.filter((e) => e.type === 'overlap').length, 0);
});

test('입력 정보의 관객 흐름 시간(funnel)은 이름·범위가 맞는 값만 기록한다', () => {
  const { g, events } = setup();
  g.join('a', { hue: 20 });
  g.setInputInfo('a', { engine: 'touch', funnel: { faceMs: 4200.4, colorMs: 9000, joinMs: 'x', evil: 5, drawMs: -3 } });
  g.finish('a');
  const log = events.find((e) => e.type === 'inputlog').payload;
  assert.deepEqual(log.funnel, { faceMs: 4200, colorMs: 9000 });
});

test('리허설 요약: 겹친 비율·망설인 단계·터치 전환을 센다', async () => {
  const { summarize, toMarkdown } = await import('../scripts/rehearsal.mjs');
  const recs = [
    { reason: 'finished', engine: 'gyro', lang: 'ja', strokes: 4, overlaps: 3, partners: 2, durationMs: 120000, firstStrokeMs: 5000, firstOverlapMs: 30000, funnel: { faceMs: 9000, touchSwitches: 1 } },
    { reason: 'timeout', engine: 'touch', lang: 'ko', strokes: 9, overlaps: 0, partners: 0, durationMs: 600000, firstStrokeMs: 3000, funnel: { faceMs: 15000, faceRetries: 2 } },
    { reason: 'finished', engine: 'gyro', lang: 'ja', strokes: 0, overlaps: 0, partners: 0, durationMs: 20000 },
  ];
  const s = summarize(recs);
  assert.equal(s.n, 3);
  assert.equal(s.drew, 2);
  assert.equal(s.overlapped, 1);
  assert.equal(s.touchSwitched, 1);
  assert.equal(s.faceRetried, 1);
  assert.equal(s.funnel.faceMs, 12000);
  assert.equal(s.reasons.get('finished'), 2);
  const md = toMarkdown(s, 'test');
  assert.match(md, /다른 사람과 겹친 사람 1명\(33%\)/);
  assert.match(toMarkdown(summarize([]), 'x'), /참여 기록이 없습니다/);
});

// ── UX 점검에서 찾은 버그 ──
test('겹침 칸 unmark: 지운 선의 칸에서 그 사람만 빠진다', () => {
  const grid = createOverlapGrid({ W: 1920, H: 800, cell: 12 });
  grid.mark('a', '#ff0000', 1, 100, 400, 900, 400, 9);
  grid.mark('c', '#00ff00', 3, 500, 100, 500, 700, 9); // a와 (500,400)에서 겹침
  grid.unmark('a', 100, 400, 900, 400, 9);
  assert.deepEqual(grid.ownersAt(300, 400), [], 'a만 있던 칸은 비었다');
  assert.deepEqual(grid.ownersAt(500, 400), ['c'], '같은 칸의 다른 사람은 그대로');
  assert.deepEqual(grid.mark('b', '#0000ff', 2, 300, 100, 300, 700, 9), [], '지운 자리를 지나도 겹침 아님');
});

test('지우개로 지운 선과는 더 겹치지 않는다 (보이지 않는 선과 겹쳤다는 알림 방지), 남은 내 선과는 겹친다', () => {
  const { g, events, advance } = setup();
  g.join('alice', { hue: 20 });
  g.join('bob', { hue: 220 });
  line(g, 'alice', hline(0.3)); // 지울 선
  line(g, 'alice', hline(0.6)); // 남길 선
  advance(500);
  g.pointer('alice', { x: 0.5, y: 0.3, down: true, tool: 'eraser' });
  g.pointer('alice', { x: 0.5, y: 0.3, down: false, tool: 'eraser' });
  assert.ok(events.some((e) => e.type === 'strokes:remove'), '선이 지워졌다');
  advance(1000);
  line(g, 'bob', vline(0.5, 0.2, 0.4)); // 지운 선 자리만 지남
  assert.equal(events.filter((e) => e.type === 'overlap').length, 0, '지운 선과는 겹침 알림 없음');
  advance(3000);
  line(g, 'bob', vline(0.45, 0.5, 0.7)); // 남은 선을 지남
  assert.equal(events.filter((e) => e.type === 'overlap').length, 1, '남은 선과는 겹친다');
});

test('한 선분이 두 사람 선을 한꺼번에 지나도 두 사람 모두 처음 겹침 알림·함께한 사람에 남는다', () => {
  const { g, events, advance } = setup();
  g.join('alice', { hue: 20 });
  g.join('carol', { hue: 120 });
  g.join('bob', { hue: 220 });
  line(g, 'alice', hline(0.45));
  line(g, 'carol', hline(0.55));
  advance(1000);
  line(g, 'bob', [[0.5, 0.3], [0.5, 0.7]]); // 긴 선분 하나가 두 선을 동시에 지난다
  const ov = events.filter((e) => e.type === 'overlap').map((e) => e.payload);
  const firsts = ov.filter((o) => o.first).map((o) => o.b.id).sort();
  assert.deepEqual(firsts, ['alice', 'carol'], `처음 겹침 알림 둘 다 (${JSON.stringify(ov.map((o) => [o.b.id, o.first]))})`);
  g.finish('alice');
  g.finish('carol');
  const ended = events.filter((e) => e.type === 'ended').map((e) => [e.id, e.payload.summary.partners.length]);
  assert.deepEqual(Object.fromEntries(ended), { alice: 1, carol: 1 }, '두 사람 요약에 bob이 함께한 사람으로');
});

test('되돌리기: 내 가장 최근 한 획만 지우고, 다른 사람 선·고정된 선은 건드리지 않는다', () => {
  const { g, events, advance } = setup({ minUndoMs: 150 });
  g.join('alice', { hue: 20 });
  g.join('bob', { hue: 220 });
  line(g, 'alice', hline(0.3));
  line(g, 'bob', hline(0.5));
  line(g, 'alice', hline(0.7));
  const [a1, b1, a2] = g.wetOrder;
  assert.equal(g.statusOf('alice').undoable, 2);
  const r = g.undo('alice');
  assert.deepEqual(r, { ok: true, id: a2, left: 1 }, '가장 최근 내 획');
  assert.deepEqual(events.filter((e) => e.type === 'strokes:remove').at(-1).payload, { ids: [a2] });
  assert.deepEqual(g.wetOrder, [a1, b1], '밥의 선은 그대로');
  assert.equal(g.undo('alice').busy, true, '너무 빨리 연달아 누르면 무시');
  advance(200);
  assert.equal(g.undo('alice').id, a1);
  advance(200);
  assert.deepEqual(g.undo('alice'), { ok: false, left: 0 }, '더 되돌릴 것이 없다');
  assert.deepEqual(g.wetOrder, [b1]);
  // 끝낸(고정된) 선은 되돌릴 수 없다
  g.finish('bob');
  g.join('bob', { hue: 220 });
  advance(200);
  assert.deepEqual(g.undo('bob'), { ok: false, left: 0 });
  assert.ok(g.strokes.get(b1)?.dry, '고정된 선은 남는다');
  assert.deepEqual(g.undo('nobody'), { ok: false, left: 0 }, '참여 중이 아니면 아무 일도 없다');
});

test('되돌리기: 누르고 있던 획을 되돌리면 그 획을 놓고 지운다. 되돌린 자리에서는 겹침이 생기지 않는다', () => {
  const { g, events, advance } = setup();
  g.join('alice', { hue: 20 });
  g.join('bob', { hue: 220 });
  for (const [x, y] of hline(0.5)) g.pointer('alice', { x, y, down: true }); // 아직 누르는 중
  const id = g.wetOrder[0];
  assert.equal(g.participants.get('alice').current, id);
  assert.equal(g.undo('alice').id, id);
  assert.equal(g.participants.get('alice').current, null, '누르던 획은 놓은 것으로');
  advance(1000);
  line(g, 'bob', vline(0.5));
  assert.equal(events.filter((e) => e.type === 'overlap').length, 0, '되돌린 선과는 겹치지 않는다');
});
