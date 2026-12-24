import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gallery } from '../server/gallery.js';
import { rgbToLab, lchToHex, hexToRgb, maxChroma } from '../public/shared/color.js';
import { colorFromSamples, normCdf, NORMS, randomColor } from '../public/phone/face-color.js';
import { PALETTE, PALETTE_SIZE, nearestSlot, paletteLightness, COLOR_V } from '../public/shared/palette.js';
import { pointingAngles } from '../public/phone/aim.js';
import { markerLayout, config } from '../server/config.js';

// 캔버스 = 그림 영역 1920×800 (P0-3)
const baseCfg = {
  canvasW: 1920, canvasH: 800, physicalWidthM: 3, maxActive: 2, sessionMs: 10_000, graceMs: 1_000,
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

test('같은 기기(clientId)는 다음 참여에도 색상·밝기·색이 그대로 (캔버스 모드가 바뀌어도)', () => {
  const { g } = setup();
  const first = g.join('a', { hue: PALETTE[4][0], source: 'face' });
  assert.equal(first.L, paletteLightness(PALETTE[4][0], [60, 80]));
  g.finish('a');
  g.setBrightness({ mean: 40, median: 40 }); // 회복 모드로 바뀜
  const again = g.join('a', { hue: PALETTE[10][0], source: 'face' }); // 다시 재서 다른 색이 와도
  assert.deepEqual([again.hue, again.L, again.color], [first.hue, first.L, first.color]);
  assert.equal(g.statusOf('a').L, first.L);
  // 처음 오는 사람은 그때 모드(회복)로 밝게
  assert.ok(g.join('b', { hue: PALETTE[10][0], source: 'face' }).L >= 85);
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

test('예전 얼굴 색(청색 쏠림 버그, v 없음)은 새 방식 얼굴 색이 오면 한 번만 바뀐다 (번호는 그대로)', () => {
  const { g } = setup();
  g.join('old', { hue: 285, family: 'cool', source: 'face' }); // 예전 폰: v 없음
  const no = g.statusOf('old').no;
  const L0 = g.colors.get('old').L;
  g.finish('old');
  assert.equal(g.join('old', { hue: 285, family: 'cool', source: 'face' }).hue, 285, '예전 폰이 다시 와도 그대로');
  g.finish('old');
  const st = g.join('old', { hue: 57, slot: 2, source: 'face', v: COLOR_V }); // 새 폰: 얼굴을 다시 보고 새 방식 색
  assert.equal(st.hue, 57);
  assert.equal(st.no, no, '관객 번호 그대로');
  assert.equal(g.colors.get('old').v, COLOR_V);
  assert.notEqual(g.colors.get('old').L, L0, '밝기도 새 색상으로');
  g.finish('old');
  assert.equal(g.join('old', { hue: 182, slot: 7, source: 'face', v: COLOR_V }).hue, 57, '그 뒤로는 바뀌지 않음 (같은 기기 = 같은 색)');
  g.finish('old');
  // 무작위 색·새 방식 색은 바뀌지 않는다
  g.join('rnd', { hue: 200, source: 'random' }); g.finish('rnd');
  assert.equal(g.join('rnd', { hue: 57, source: 'face', v: COLOR_V }).hue, 200);
  g.join('new', { hue: 10, source: 'face', v: COLOR_V }); g.finish('new');
  assert.equal(g.join('new', { hue: 57, source: 'face', v: COLOR_V }).hue, 10);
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

test('얼굴 색: 같은 측정이면 같은 색, 비율이 평균이면 팔레트 가운데 칸, 피부색은 쓰지 않는다', () => {
  const ratios = Object.fromEntries(Object.entries(NORMS).map(([k, v]) => [k, v.mean]));
  const a = colorFromSamples([{ ratios }, { ratios }]);
  assert.ok(Math.abs(a.t - 0.5) < 0.01);
  assert.equal(a.slot, Math.floor(PALETTE_SIZE / 2));
  assert.equal(a.hue, PALETTE[a.slot][0]);
  assert.deepEqual(colorFromSamples([{ ratios }]), a);
  // 피부색(예전 방식)을 넣어도 결과가 같다 — 조명·화이트밸런스에 흔들리지 않게
  assert.deepEqual(colorFromSamples([{ ratios, skin: [224, 172, 140] }]).hue, colorFromSamples([{ ratios, skin: [120, 140, 210] }]).hue);
  // 이유 설명: 비율 6가지, 기여도 합 1, 평균이면 '보통'
  assert.equal(a.why.length, 6);
  assert.ok(a.why.every((w) => w.level === 0));
  assert.ok(Math.abs(normCdf(0) - 0.5) < 1e-6 && normCdf(3) > 0.99);
});

test('얼굴 색: 비율이 달라지면 색상환 전체로 퍼진다 (한 계열에 몰리지 않음)', () => {
  // 비율마다 평균 ± 표준편차 안에서 고르게 흩은 얼굴 2000개 → 13칸이 모두 쓰이고, 한 칸이 20%를 넘지 않는다
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const bins = Array(PALETTE_SIZE).fill(0);
  for (let i = 0; i < 2000; i++) {
    const ratios = Object.fromEntries(Object.entries(NORMS).map(([k, v]) => [k, v.mean + v.sd * gauss()]));
    bins[colorFromSamples([{ ratios }]).slot]++;
  }
  assert.ok(bins.every((n) => n > 0), bins.join(','));
  assert.ok(Math.max(...bins) / 2000 < 0.2, bins.join(','));
  const blue = bins.slice(8, 11).reduce((s, n) => s + n, 0) / 2000; // 물빛·하늘·수국
  assert.ok(blue < 0.35, `파랑 계열 ${blue}`);
  // 같은 얼굴을 조금 다르게 재도(비율마다 ±0.1 표준편차) 대부분 같은 칸
  let same = 0;
  for (let i = 0; i < 500; i++) {
    const base = Object.fromEntries(Object.entries(NORMS).map(([k, v]) => [k, v.mean + v.sd * gauss()]));
    const jit = Object.fromEntries(Object.entries(base).map(([k, v]) => [k, v + NORMS[k].sd * 0.1 * gauss()]));
    if (colorFromSamples([{ ratios: base }]).slot === colorFromSamples([{ ratios: jit }]).slot) same++;
  }
  assert.ok(same / 500 > 0.65, `같은 칸 ${same / 500}`); // 비율마다 따로 흔든 최악의 경우. 실제 재측정(합성 얼굴)은 62% 같은 칸, 97% 같은 칸이나 바로 옆
});

test('팔레트: 칸마다 색상·밝기가 정해져 있고, 아무 색상각도 가장 가까운 칸으로', () => {
  assert.equal(PALETTE_SIZE, 13);
  assert.equal(nearestSlot(PALETTE[3][0] + 2), 3);
  assert.equal(nearestSlot(359), nearestSlot(PALETTE[0][0] - 9 + 360));
  const lemon = paletteLightness(PALETTE[4][0], [60, 80]), violet = paletteLightness(PALETTE[10][0], [60, 80]);
  assert.ok(lemon > violet, '노랑은 밝게, 보라는 깊게');
  assert.equal(paletteLightness(PALETTE[4][0], [60, 80]), paletteLightness(PALETTE[4][0], [60, 80]));
  assert.equal(paletteLightness(123.4, [60, 80]), 70); // 팔레트 밖 색상각은 가운데
  const r = randomColor(() => 0.99);
  assert.equal(r.slot, PALETTE_SIZE - 1);
  assert.equal(r.hue, PALETTE[PALETTE_SIZE - 1][0]);
});

test('겨누기: 오른쪽으로 돌리면 yaw 증가, 위로 들면 pitch 증가', () => {
  const center = pointingAngles(0, 10);
  assert.ok(pointingAngles(-10, 10).yaw > center.yaw);
  assert.ok(pointingAngles(0, 20).pitch > center.pitch);
});

// ───────────── 그림 영역 1920×800 (P0-3) ─────────────

test('그림 영역 1920×800: 점 간격은 세로 800px 기준으로 거른다', () => {
  const { g } = setup();
  g.join('a', { hue: 0 });
  // 세로 0.002 = 1.6px(< 2px, 버림), 0.005 = 4px(남김). 1080 기준이었다면 0.002도 2.16px로 남았을 것
  draw(g, 'a', [[0.5, 0.5], [0.5, 0.502], [0.5, 0.505]]);
  assert.deepEqual(g.canvasState().wet[0].points, [[0.5, 0.5], [0.5, 0.505]]);
});

test('그림 영역 1920×800: 지우개 반지름(36px + 선 굵기/2)은 px 기준이다', () => {
  const { g } = setup();
  g.join('a', { hue: 0 });
  draw(g, 'a', [[0.3, 0.5], [0.7, 0.5]]); // 굵기 m=18 → 닿는 거리 45px
  g.pointer('a', { x: 0.5, y: 0.5 + 48 / 800, down: true, tool: 'eraser' });
  assert.equal(g.canvasState().wet.length, 1, '48px 떨어지면 지워지지 않는다');
  g.pointer('a', { x: 0.5, y: 0.5 + 44 / 800, down: true, tool: 'eraser' });
  assert.equal(g.canvasState().wet.length, 0, '44px면 지워진다');
});

test('markerLayout: 위 8개·아래 6개 표식의 흰 사각형이 띠 안에 있고, 서로 20px 이상 떨어지며 안내·QR 자리와 겹치지 않는다', () => {
  const { layout, size, quiet } = config.markers;
  assert.deepEqual([size, quiet], [112, 14], 'Q4 답 전 기본값 112/14 (P2)');
  assert.deepEqual(layout.map(([id]) => id), [...Array(14).keys()]);
  const bottom = layout.filter(([id]) => id >= 8);
  for (const [, , y] of layout) {
    const inTop = y - quiet >= 0 && y + size + quiet <= config.paint.y;
    const inBottom = y - quiet >= config.paint.y + config.paint.h && y + size + quiet <= config.stage.h;
    assert.ok(inTop || inBottom, '띠 안');
  }
  for (const [, x] of bottom) {
    assert.ok(x - quiet >= config.band.guideW && x + size + quiet <= config.stage.w - config.band.qrW, '안내·QR 자리 밖');
  }
  for (const row of [layout.slice(0, 8), bottom]) {
    for (let i = 1; i < row.length; i++) assert.ok(row[i][1] - quiet - (row[i - 1][1] + size + quiet) >= 20);
  }
  // 위 띠에 14개를 넣으면 흰 사각형 사이가 20px보다 좁아지므로 계산 단계에서 거절한다
  assert.throws(() => markerLayout({ stage: config.stage, paint: config.paint, band: config.band, size: 112, quiet: 14, minGap: 20, top: 14, bottom: 6 }));
});

// ───────────── 지연 (P0-2) ─────────────

test('손 → 서버 지연: t가 맞으면 기록하고 선 이벤트에 t를 싣는다. 잘못된 t는 무시한다', () => {
  const { g, events } = setup();
  g.join('a', { hue: 0 });
  const now = g.now();
  g.pointer('a', { x: 0.1, y: 0.1, down: true, t: now - 40, src: 'touch' });
  for (const t of [undefined, -5, now + 10, now - 5001, '100', NaN]) g.pointer('a', { x: 0.5, y: 0.5, down: true, t, src: 'aim' });
  g.pointer('a', { x: 0.9, y: 0.9, down: true, t: now - 100, src: 'touch' });
  const lat = g.adminState().latency.server;
  assert.deepEqual(lat, { p50: 40, p95: 100, n: 2 });
  const strokeEvents = events.filter((e) => e.type.startsWith('stroke:'));
  assert.equal(strokeEvents[0].payload.t, now - 40);
  assert.equal(strokeEvents[1].payload.t, undefined, '잘못된 t는 넘기지 않는다');
  assert.equal(strokeEvents.at(-1).payload.t, now - 100);
  assert.deepEqual(g.participants.get('a').src, { aim: 6, touch: 2, gyro: 0, cam: 0 }); // P2: cam 추가
});

test('손 → 화면 지연: 표시 화면 보고는 staleMs 안에서만 요약에 들어가고, 이상한 값은 버린다', () => {
  const { g, advance } = setup({ latency: { staleMs: 15000 } });
  assert.equal(g.setDisplayLatency('d1', { p50: 30, p95: -1, n: 3 }), false);
  assert.equal(g.setDisplayLatency('d1', { p50: 30, p95: 70, n: 3 }), true);
  g.setDisplayLatency('d2', { p50: 35, p95: 120, n: 5 });
  assert.deepEqual(g.latencySummary().display, { p50: 35, p95: 120, n: 5 }, '여러 화면이면 p95가 가장 나쁜 화면');
  advance(16000);
  assert.equal(g.latencySummary().display, null);
});

// ───────────── 입력 기록·과녁 테스트 (J) ─────────────

/** ms 동안 누르고 있다가 놓는다 (점마다 시간을 나눠 흘려 보냄) */
function hold(g, advance, id, pts, ms, extra = {}) {
  for (const [x, y] of pts) {
    g.pointer(id, { x, y, down: true, ...extra });
    advance(ms / pts.length);
  }
  g.pointer(id, { x: 0, y: 0, down: false, ...extra });
}

test('inputlog: 참여가 끝나면 요약 1건을 내보낸다 (사진·얼굴 정보 없음)', () => {
  const { g, events, advance } = setup();
  g.setClientInfo('abcdefgh-1234', { ua: 'u'.repeat(300), lang: 'ko' });
  g.join('abcdefgh-1234', { hue: 0 });
  hold(g, advance, 'abcdefgh-1234', [[0.1, 0.1], [0.2, 0.2]], 1000, { src: 'touch', t: g.now() });
  advance(500);
  g.finish('abcdefgh-1234', 'timeout');
  const rec = events.find((e) => e.type === 'inputlog').payload;
  assert.deepEqual(Object.keys(rec), ['t', 'id', 'reason', 'durationMs', 'strokes', 'pointers', 'src', 'latency', 'ua', 'lang',
    'engine', 'sensorQ', 'calib', 'recenter', 'lost', 'fallbackFrom', 'qMean', 'unitGuessed', 'fallbackReason', 'cam',
    'procShortFinal', 'procChanges',
    'tier', 'tierReasons', 'tierCamMs', 'posture', 'stateMs', 'lockRatio', 'relocks', 'lagMs', 'lagSource', 'kInit', 'kFinal', 'camHzActual',
    'userOptOut', 'fusion', 'deviceName',
    'overlaps', 'partners', 'firstStrokeMs', 'firstOverlapMs', 'funnel']); // 개선안: 겹침·관객 흐름. P1에서 7개, P2에서 unitGuessed·fallbackReason·cam, P3 AD-2에서 procShortFinal·procChanges, AI에서 등급·융합 수치, P4 AO에서 deviceName 추가
  assert.equal(rec.id, 'abcdefgh');
  assert.equal(rec.reason, 'timeout');
  assert.equal(rec.durationMs, 1500);
  assert.equal(rec.strokes, 1);
  assert.equal(rec.pointers, 3);
  assert.deepEqual(rec.src, { aim: 0, touch: 3, gyro: 0, cam: 0 }); // P2: cam 추가
  assert.equal(rec.ua.length, 160);
});

test('과녁: 지름 = 0.2m × 1920px / 3m = 128px, 가장자리에서 지름만큼 안쪽에 놓인다', () => {
  const { g, events } = setup();
  assert.deepEqual(g.setTargetTest(true), { on: true, id: 1, x: 960, y: 400, d: 128 });
  assert.ok(events.some((e) => e.type === 'target' && e.payload.on));
  const lo = setup();
  lo.g.random = () => 0;
  assert.deepEqual(lo.g.setTargetTest(true), { on: true, id: 1, x: 128, y: 128, d: 128 });
  const hi = setup();
  hi.g.random = () => 1;
  assert.deepEqual(hi.g.setTargetTest(true), { on: true, id: 1, x: 1920 - 128, y: 800 - 128, d: 128 });
  assert.deepEqual(g.setTargetTest(false), { on: false });
});

test('과녁: 점들의 x·y 중앙값이 원 안이면 성공, 밖이면 실패. 기록 후 과녁을 옮긴다', () => {
  const { g, events, advance } = setup();
  g.join('a', { hue: 0 });
  g.setTargetTest(true); // (960, 400), 반지름 64px
  // 한 점이 멀리 튀어도 중앙값은 과녁 안
  hold(g, advance, 'a', [[0.5, 0.5], [0.502, 0.5], [0.504, 0.5], [0.9, 0.9], [0.5, 0.505]], 400, { src: 'aim' });
  let r = g.targetResults[0];
  assert.equal(r.success, true);
  assert.equal(r.src, 'aim');
  assert.equal(r.points, 5);
  assert.ok(r.distancePx < 5);
  assert.equal(g.target.id, 2, '과녁이 옮겨졌다');

  // 중심에서 오른쪽으로 96px (> 64px) → 실패, 96px × 300cm/1920px = 15cm
  hold(g, advance, 'a', [[0.55, 0.5], [0.55, 0.505], [0.55, 0.495]], 400, { src: 'touch' });
  r = g.targetResults[1];
  assert.equal(r.success, false);
  assert.equal(r.distancePx, 96);
  assert.equal(r.distanceCm, 15);
  assert.equal(events.filter((e) => e.type === 'targettest').length, 2);
  const sum = g.adminState().target.summary;
  assert.deepEqual([sum.aim.attempts, sum.aim.successes, sum.touch.attempts, sum.touch.successes], [1, 1, 1, 0]);
  assert.equal(sum.all.rate, 0.5);
  g.resetTargetResults();
  assert.equal(g.adminState().target.summary.all.attempts, 0);
});

test('과녁: 0.3초 미만으로 누른 획은 시도로 세지 않고 과녁도 그대로다', () => {
  const { g, advance } = setup();
  g.join('a', { hue: 0 });
  g.setTargetTest(true);
  hold(g, advance, 'a', [[0.5, 0.5], [0.51, 0.5]], 200);
  assert.equal(g.targetResults.length, 0);
  assert.equal(g.target.id, 1);
  advance(500);
  g.sweep();
  assert.equal(g.canvasState().wet.length, 0, '짧은 시험 획도 지운다');
});

test('과녁: 시험 획은 놓은 뒤 0.5초에 지워지고, 완료·저장해도 고정되지 않는다', () => {
  const { g, events, advance } = setup();
  g.join('a', { hue: 0 });
  draw(g, 'a', [[0.1, 0.1], [0.2, 0.1]]); // 테스트 전 보통 선
  g.setTargetTest(true);
  hold(g, advance, 'a', [[0.5, 0.5], [0.51, 0.5]], 400);
  advance(499);
  g.sweep();
  assert.equal(g.canvasState().wet.length, 2, '0.5초 전에는 남아 있다');
  advance(1);
  const removed = g.sweep();
  assert.equal(removed.length, 1);
  assert.ok(events.some((e) => e.type === 'strokes:remove' && e.payload.ids[0] === removed[0]));

  // 누른 채로 완료해도 시험 획은 고정되지 않고 바로 지워진다
  g.pointer('a', { x: 0.3, y: 0.3, down: true });
  advance(400);
  g.pointer('a', { x: 0.35, y: 0.3, down: true });
  assert.equal(g.serialize().strokes.length, 1, '저장에는 시험 획이 빠진다');
  const ids = g.finish('a');
  assert.equal(ids.length, 1, '보통 선만 고정');
  assert.equal(g.canvasState().dry.length, 1);
  assert.equal(g.canvasState().wet.length, 0);
  assert.equal(g.targetResults.length, 2, '누르고 있던 획도 시도로 판정');
  assert.equal(g.adminState().recent[0].strokeCount, 1, '최근 참여자 선 수에 시험 획은 넣지 않는다');
});
