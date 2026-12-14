import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gallery } from '../server/gallery.js';
import { rgbToLab, lchToHex, hexToRgb, maxChroma } from '../public/shared/color.js';
import { colorFromSamples, normCdf, NORMS } from '../public/phone/face-color.js';
import { pointingAngles } from '../public/phone/aim.js';

const baseCfg = {
  canvasW: 1920, canvasH: 1080, maxActive: 2, sessionMs: 10_000, graceMs: 1_000,
  recoveryEnter: 45, recoveryExit: 60, lightnessBasic: [60, 80], lightnessRecovery: [85, 95], maxChroma: 75,
  brightnessStat: 'mean', minPointDistPx: 2, eraserRadiusPx: 36, widths: { s: 8, m: 18, l: 34 }, styles: ['brush', 'marker', 'crayon'],
};

function setup(cfg = {}) {
  let now = 1_000_000;
  const events = [];
  const g = new Gallery({ ...baseCfg, ...cfg }, { now: () => now, emit: (type, payload, id) => events.push({ type, payload, id }), random: () => 0.5 });
  return { g, events, advance: (ms) => (now += ms) };
}

const draw = (g, id, pts, extra = {}) => {
  for (const [x, y] of pts) g.pointer(id, { x, y, down: true, ...extra });
  g.pointer(id, { x: 0, y: 0, down: false });
};

test('최대 인원을 넘으면 대기열에 들어가고, 한 명이 끝나면 다음 사람이 자동으로 시작한다', () => {
  const { g, events } = setup();
  assert.equal(g.join('a', { hue: 10 }).state, 'active');
  assert.equal(g.join('b', { hue: 200 }).state, 'active');
  const c = g.join('c', { hue: 100 });
  assert.deepEqual([c.state, c.position], ['queued', 1]);
  g.finish('a');
  assert.equal(g.statusOf('c').state, 'active');
  assert.ok(events.some((e) => e.type === 'ended' && e.id === 'a'));
});

test('명도는 참여 시점의 모드로 정해진다 (기본 60~80, 회복 85~95)', () => {
  const { g } = setup();
  assert.equal(g.join('a', { hue: 0 }).L, 70);
  g.setBrightness({ mean: 40, median: 40 });
  assert.equal(g.mode, 'recovery');
  assert.equal(g.join('b', { hue: 0 }).L, 90);
});

test('밝기 모드: 45 미만이면 회복, 60 이상이 되어야 기본으로 돌아온다 (히스테리시스)', () => {
  const { g } = setup();
  assert.equal(g.setBrightness({ mean: 50 }), 'basic');
  assert.equal(g.setBrightness({ mean: 44.9 }), 'recovery');
  assert.equal(g.setBrightness({ mean: 55 }), 'recovery');
  assert.equal(g.setBrightness({ mean: 60 }), 'basic');
});

test('중앙값 기준으로도 판단할 수 있다', () => {
  const { g } = setup({ brightnessStat: 'median' });
  assert.equal(g.setBrightness({ mean: 80, median: 30 }), 'recovery');
});

test('선은 눌렀을 때 시작되고, 너무 가까운 점은 버린다', () => {
  const { g, events } = setup();
  g.join('a', { hue: 0 });
  draw(g, 'a', [[0.1, 0.1], [0.1, 0.1001], [0.2, 0.2], [0.3, 0.3]]);
  const st = g.canvasState();
  assert.equal(st.wet.length, 1);
  assert.equal(st.wet[0].points.length, 3);
  assert.equal(events.filter((e) => e.type === 'stroke:point').length, 2);
});

test('지우개는 자기 선만, 고정 전까지만 지운다', () => {
  const { g } = setup();
  g.join('a', { hue: 0 });
  g.join('b', { hue: 180 });
  draw(g, 'a', [[0.4, 0.5], [0.6, 0.5]]);
  draw(g, 'b', [[0.5, 0.4], [0.5, 0.6]]);
  g.pointer('a', { x: 0.5, y: 0.5, down: true, tool: 'eraser' });
  const st = g.canvasState();
  assert.deepEqual(st.wet.map((s) => s.clientId), ['b']);

  draw(g, 'b', [[0.1, 0.1], [0.2, 0.1]]);
  g.finish('b');
  g.join('b', { hue: 180 });
  g.pointer('b', { x: 0.15, y: 0.1, down: true, tool: 'eraser' });
  assert.equal(g.canvasState().dry.length, 2, '고정된 선은 지워지지 않는다');
});

test('완료하면 젖은 선이 고정된 선 뒤에 순서대로 붙는다', () => {
  const { g, events } = setup();
  g.join('a', { hue: 0 });
  draw(g, 'a', [[0.1, 0.1], [0.2, 0.2]]);
  draw(g, 'a', [[0.3, 0.3], [0.4, 0.4]]);
  const ids = g.finish('a');
  assert.equal(ids.length, 2);
  assert.deepEqual(g.dryOrder, ids);
  assert.ok(events.some((e) => e.type === 'strokes:commit'));
});

test('10분이 지나거나 연결이 끊긴 채 유예 시간이 지나면 자동으로 고정된다', () => {
  const { g, advance } = setup();
  g.join('a', { hue: 0 });
  g.join('b', { hue: 0 });
  g.setConnected('b', false);
  advance(1_500);
  g.tick();
  assert.equal(g.statusOf('b').state, 'idle');
  advance(9_000);
  g.tick();
  assert.equal(g.statusOf('a').state, 'idle');
});

test('작가로 지정하면 시간 제한이 없다', () => {
  const { g, advance } = setup();
  g.join('a', { hue: 0 });
  g.setArtist('a', true);
  advance(60_000);
  g.tick();
  assert.equal(g.statusOf('a').state, 'active');
});

test('운영자는 특정 관객의 선을 고정 여부와 관계없이 모두 지울 수 있다', () => {
  const { g } = setup();
  g.join('a', { hue: 0 });
  draw(g, 'a', [[0.1, 0.1], [0.2, 0.2]]);
  g.finish('a');
  g.join('a', { hue: 0 });
  draw(g, 'a', [[0.3, 0.3], [0.4, 0.4]]);
  assert.equal(g.deleteUser('a'), 2);
  assert.equal(g.canvasState().dry.length + g.canvasState().wet.length, 0);
});

test('저장 후 불러오면 모든 선이 고정된 선으로 복구된다', () => {
  const { g } = setup();
  g.join('a', { hue: 0 });
  draw(g, 'a', [[0.1, 0.1], [0.2, 0.2]]);
  const { g: g2 } = setup();
  g2.load(JSON.parse(JSON.stringify(g.serialize())));
  assert.equal(g2.canvasState().dry.length, 1);
});

test('한 사람에게 한 색: 완료 후 다른 hue로 다시 참여해도 처음 hue가 유지된다', () => {
  const { g } = setup();
  assert.equal(g.join('a', { hue: 30, family: 'warm', source: 'face' }).hue, 30);
  g.finish('a');
  assert.deepEqual([g.statusOf('a').state, g.statusOf('a').hue], ['idle', 30], 'idle 상태에도 저장된 색을 알려 준다');
  const again = g.join('a', { hue: 250, family: 'cool', source: 'random' });
  assert.equal(again.state, 'active');
  assert.equal(again.hue, 30);
  assert.equal(again.family, 'warm');
  assert.equal(g.participants.get('a').source, 'face');
});

test('한 사람에게 한 색: 대기 중에 다른 hue로 다시 join해도 처음 hue가 유지된다', () => {
  const { g } = setup();
  g.join('a', { hue: 0 });
  g.join('b', { hue: 0 });
  assert.equal(g.join('c', { hue: 100, family: 'warm', source: 'face' }).state, 'queued');
  const re = g.join('c', { hue: 200, family: 'cool', source: 'random' });
  assert.deepEqual([re.state, re.hue, re.family], ['queued', 100, 'warm']);
  g.finish('a');
  const st = g.statusOf('c');
  assert.equal(st.state, 'active');
  assert.equal(st.hue, 100);
});

test("색 직접 지정(source 'test')은 디버그 토큰이 맞을 때만 허용된다", () => {
  const noToken = setup().g; // cfg.debugToken 없음
  assert.deepEqual(noToken.join('a', { hue: 10, source: 'test' }), { state: 'idle', error: 'debug-only' });
  assert.deepEqual(noToken.join('a', { hue: 10, source: 'test', debugToken: '' }), { state: 'idle', error: 'debug-only' });
  assert.equal(noToken.colors.has('a'), false, '거절하면 색을 저장하지 않는다');

  const { g } = setup({ debugToken: 'secret' });
  assert.deepEqual(g.join('a', { hue: 10, source: 'test' }), { state: 'idle', error: 'debug-only' });
  assert.deepEqual(g.join('a', { hue: 10, source: 'test', debugToken: 'wrong' }), { state: 'idle', error: 'debug-only' });
  assert.equal(g.colors.has('a'), false);
  const ok = g.join('a', { hue: 10, source: 'test', debugToken: 'secret' });
  assert.deepEqual([ok.state, ok.hue], ['active', 10]);
  assert.equal(g.colors.get('a').source, 'test');
});

test('저장 후 불러오면 관객별 색 목록도 유지되고, version 1 데이터도 읽힌다', () => {
  const { g } = setup();
  g.join('a', { hue: 30, family: 'warm', source: 'face' });
  draw(g, 'a', [[0.1, 0.1], [0.2, 0.2]]);
  g.finish('a');
  const data = JSON.parse(JSON.stringify(g.serialize()));
  assert.equal(data.version, 2);

  const { g: g2 } = setup();
  g2.load(data);
  assert.equal(g2.canvasState().dry.length, 1);
  assert.deepEqual(g2.colors.get('a'), g.colors.get('a'));
  assert.equal(g2.join('a', { hue: 300, family: 'cool' }).hue, 30, '재시작 뒤에도 처음 색');

  const { g: g3 } = setup();
  const v1 = { version: 1, mode: 'recovery', strokes: data.strokes };
  g3.load(v1);
  assert.equal(g3.canvasState().dry.length, 1);
  assert.equal(g3.mode, 'recovery');
  assert.equal(g3.colors.size, 0);
});

test('캔버스 초기화(clearCanvas) 후에도 색 목록은 남는다', () => {
  const { g } = setup();
  g.join('a', { hue: 30, family: 'warm', source: 'face' });
  draw(g, 'a', [[0.1, 0.1], [0.2, 0.2]]);
  g.finish('a');
  g.clearCanvas();
  assert.equal(g.canvasState().dry.length, 0);
  assert.equal(g.colors.get('a').hue, 30);
  assert.equal(g.join('a', { hue: 200 }).hue, 30);
});

test('색 변환: 흰색 L*=100, 검정 L*=0, 지정 명도대로 색이 나온다', () => {
  assert.ok(Math.abs(rgbToLab(255, 255, 255)[0] - 100) < 0.01);
  assert.ok(Math.abs(rgbToLab(0, 0, 0)[0]) < 0.01);
  for (const L of [60, 70, 80, 90]) {
    for (const h of [0, 90, 180, 270]) {
      const got = rgbToLab(...hexToRgb(lchToHex(L, h)))[0];
      assert.ok(Math.abs(got - L) < 1, `L=${L} h=${h} → ${got}`);
    }
  }
  assert.ok(maxChroma(90, 300) < maxChroma(60, 300) + 1);
});

test('얼굴 색: 같은 측정이면 같은 색, 비율이 평균이면 계열의 가운데', () => {
  const ratios = Object.fromEntries(Object.entries(NORMS).map(([k, v]) => [k, v.mean]));
  const warmSkin = { skin: [224, 172, 140], ratios };
  const coolSkin = { skin: [205, 170, 175], ratios };
  const a = colorFromSamples([warmSkin, warmSkin]);
  assert.equal(a.family, 'warm');
  assert.ok(Math.abs(a.fine - 0.5) < 0.01);
  assert.deepEqual(colorFromSamples([warmSkin]), a);
  assert.equal(colorFromSamples([coolSkin]).family, 'cool');
  assert.ok(Math.abs(normCdf(0) - 0.5) < 1e-6 && normCdf(3) > 0.99);
});

test('겨누기: 오른쪽으로 돌리면 yaw 증가, 위로 들면 pitch 증가', () => {
  const center = pointingAngles(0, 10);
  assert.ok(pointingAngles(-10, 10).yaw > center.yaw);
  assert.ok(pointingAngles(0, 20).pitch > center.pitch);
});
