// 겨누기 입력 개선 (P1)의 서버 쪽: pointer 상한, calib·pulse 전달, 엔진 토글, 과녁 거리·엔진 기록, 입력 기록 확장
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Gallery } from '../server/gallery.js';
import { start, outcome, ask, until, DISPLAY_TOKEN, ADMIN_PASSWORD } from './helpers.js';

const baseCfg = {
  canvasW: 1920, canvasH: 800, physicalWidthM: 3, maxActive: 4, sessionMs: 600_000, graceMs: 1_000,
  recoveryEnter: 45, recoveryExit: 60, lightnessBasic: [60, 80], lightnessRecovery: [85, 95], maxChroma: 75,
  brightnessStat: 'mean', minPointDistPx: 2, eraserRadiusPx: 36, widths: { s: 8, m: 18, l: 34 }, styles: ['brush', 'marker', 'crayon'],
  pulse: { minIntervalMs: 2000 }, targetTest: { distanceM: 3 },
};
function setup(cfg = {}) {
  let now = 1_000_000;
  const events = [];
  const g = new Gallery({ ...baseCfg, ...cfg }, { now: () => now, emit: (type, payload, id) => events.push({ type, payload, id }), random: () => 0.5 });
  return { g, events, advance: (ms) => (now += ms), of: (type) => events.filter((e) => e.type === type).map((e) => e.payload) };
}
function hold(g, advance, id, pts, ms, extra = {}) {
  for (const [x, y] of pts) {
    g.pointer(id, { x, y, down: true, ...extra });
    advance(ms / pts.length);
  }
  g.pointer(id, { x: 0, y: 0, down: false, ...extra });
}

// ───────────── 규칙 엔진 (gallery.js) ─────────────

test('커서 payload에 보낸 쪽 시각 t가 실린다 (받아들인 t만)', () => {
  const { g } = setup();
  g.join('aaaaaaaa-1', { hue: 0 });
  const t = g.now() - 30;
  g.pointer('aaaaaaaa-1', { x: 0.25, y: 0.5, down: false, src: 'gyro', q: 1, t });
  assert.deepEqual(g.cursors(), [{ id: 'aaaaaaaa', color: g.participants.get('aaaaaaaa-1').color, no: 1, x: 0.25, y: 0.5, down: false, tool: 'pen', width: 18, t }]);
  g.pointer('aaaaaaaa-1', { x: 0.3, y: 0.5, down: false, src: 'gyro', t: -5 });
  assert.equal('t' in g.cursors()[0], false);
});

test("src 'gyro'를 따로 세고, q 평균을 낸다", () => {
  const { g } = setup();
  g.join('a', { hue: 0 });
  for (const q of [1, 1, 0.5, 0.3]) g.pointer('a', { x: 0.5, y: 0.5, down: false, src: 'gyro', q });
  g.pointer('a', { x: 0.5, y: 0.5, down: false, src: 'touch', q: 'x' }); // 이상한 q는 평균에서 뺀다
  assert.deepEqual(g.participants.get('a').src, { aim: 0, touch: 1, gyro: 4, cam: 0 }); // P2: cam 추가
  assert.equal(g.adminState().participants[0].qMean, 0.7);
});

test('calib: 보정 단계를 표시 화면에 알리고, 보정 중에는 커서를 숨기며, 끝나면(완료 포함) 링을 지운다', () => {
  const { g, of } = setup();
  g.join('cccccccc-1', { hue: 0 });
  g.pointer('cccccccc-1', { x: 0.5, y: 0.5, down: false, src: 'gyro' });
  assert.equal(g.cursors().length, 1);
  g.setCalib('cccccccc-1', 0);
  g.setCalib('cccccccc-1', 0); // 같은 단계는 다시 보내지 않는다
  assert.equal(g.cursors().length, 0, '보정 중에는 커서를 숨긴다');
  assert.deepEqual(g.calibState().map((c) => [c.id, c.step]), [['cccccccc', 0]]);
  g.setCalib('cccccccc-1', 1);
  g.setCalib('cccccccc-1', null);
  assert.equal(g.cursors().length, 1);
  assert.deepEqual(of('calib').map((c) => c.step), [0, 1, null]);
  assert.ok(of('calib').every((c) => c.id === 'cccccccc' && /^#/.test(c.color)));
  g.setCalib('cccccccc-1', 2);
  g.setCalib('cccccccc-1', 'x'); // 이상한 값 = 끝
  assert.deepEqual(of('calib').slice(-2).map((c) => c.step), [2, null]);
  g.setCalib('cccccccc-1', 0);
  g.finish('cccccccc-1');
  assert.equal(of('calib').at(-1).step, null, '참여가 끝나면 링을 지운다');
  assert.equal(g.setCalib('nobody', 0), false);
});

test('pulse: 사람당 2초에 1번만 표시 화면으로 보낸다 (커서 위치 포함)', () => {
  const { g, of, advance } = setup();
  g.join('pppppppp-1', { hue: 0 });
  g.pointer('pppppppp-1', { x: 0.2, y: 0.7, down: false });
  assert.equal(g.pulse('pppppppp-1'), true);
  advance(1999);
  assert.equal(g.pulse('pppppppp-1'), false);
  advance(1);
  assert.equal(g.pulse('pppppppp-1'), true);
  assert.equal(of('pulse').length, 2);
  assert.deepEqual(of('pulse')[0], { id: 'pppppppp', color: g.participants.get('pppppppp-1').color, x: 0.2, y: 0.7 });
  assert.equal(g.pulse('nobody'), false);
});

test('엔진 토글: 바뀌면 폰에 알리고 운영자 상태에 보인다. 모르는 이름은 거절', () => {
  const { g, of } = setup({ aimEngine: 'aim' });
  assert.equal(g.adminState().aimEngine, 'aim');
  assert.equal(g.setAimEngine('gyro'), true);
  assert.equal(g.setAimEngine('gyro'), true);
  assert.equal(g.setAimEngine('compass'), false);
  assert.deepEqual(of('engine'), [{ engine: 'gyro' }]);
  assert.equal(g.adminState().aimEngine, 'gyro');
  assert.equal(setup({ aimEngine: 'nope' }).g.aimEngine, 'aim');
});

test('과녁: 시도마다 측정 거리(m)·엔진을 기록하고, 입력 방식 × 거리 비교표를 낸다', () => {
  const { g, advance } = setup();
  g.join('a', { hue: 0 });
  g.join('b', { hue: 180 });
  g.setInputInfo('a', { engine: 'gyro' });
  g.setTargetTest(true); // (960, 400)
  assert.equal(g.adminState().target.distanceM, 3);
  hold(g, advance, 'a', [[0.5, 0.5], [0.501, 0.5]], 400, { src: 'gyro' }); // 성공
  assert.equal(g.setTargetDistance('5'), true);
  assert.equal(g.setTargetDistance(-1), false);
  assert.equal(g.adminState().target.distanceM, 5);
  const T = g.target;
  hold(g, advance, 'a', [[(T.x + 96) / 1920, T.y / 800], [(T.x + 96) / 1920, (T.y + 4) / 800]], 400, { src: 'gyro' }); // 실패 15cm
  hold(g, advance, 'b', [[g.target.x / 1920, g.target.y / 800], [g.target.x / 1920, (g.target.y + 4) / 800]], 400, { src: 'aim' });
  const [r1, r2, r3] = g.targetResults;
  assert.deepEqual([r1.distanceM, r1.engine, r1.src], [3, 'gyro', 'gyro']);
  assert.deepEqual([r2.distanceM, r2.engine, r2.success], [5, 'gyro', false]);
  assert.deepEqual([r3.distanceM, r3.engine, r3.src], [5, null, 'aim'], '엔진을 알려 주지 않은 폰은 null');
  const sum = g.adminState().target.summary;
  assert.deepEqual(sum.gyro.attempts, 2);
  assert.deepEqual(sum.byMethodDistance.map((c) => [c.src, c.distanceM, c.attempts, c.successes, c.avgCm]), [
    ['aim', 5, 1, 1, r3.distanceCm],
    ['gyro', 3, 1, 1, r1.distanceCm],
    ['gyro', 5, 1, 0, 15],
  ]);
});

test('inputlog: 엔진·센서 점검·보정·재보정·어긋남·폴백·q 평균이 들어간다 (이상한 값은 걸러서)', () => {
  const { g, of, advance } = setup();
  g.join('iiiiiiii-1', { hue: 0 });
  const at = g.now();
  assert.equal(g.setInputInfo('iiiiiiii-1', {
    engine: 'aim', fallbackFrom: 'gyro',
    sensorQ: { hz: 24.5, noiseDegS: 1.2, gravity: 9.8, unit: 'deg', ok: false, failReason: 'low-hz', extra: 'drop' },
    calib: { kx: 2637.71, ky: 2600.04, count: 2, mode: 'quick', at },
    recenter: 1, lost: 3, photo: 'data:image/png;base64,AAAA',
  }), true);
  g.pointer('iiiiiiii-1', { x: 0.5, y: 0.5, down: false, src: 'aim', q: 1 });
  g.pointer('iiiiiiii-1', { x: 0.5, y: 0.5, down: false, src: 'aim', q: 0.5 });
  advance(42_000);
  g.finish('iiiiiiii-1');
  const rec = of('inputlog')[0];
  assert.equal(rec.engine, 'aim');
  assert.equal(rec.fallbackFrom, 'gyro');
  assert.deepEqual(rec.sensorQ, { hz: 24.5, noiseDegS: 1.2, gravity: 9.8, unit: 'deg', ok: false, failReason: 'low-hz' });
  assert.deepEqual(rec.calib, { kx: 2637.7, ky: 2600, count: 2, lastAgeS: 42, mode: 'quick' });
  assert.deepEqual([rec.recenter, rec.lost, rec.qMean], [1, 3, 0.75]);
  assert.ok(!JSON.stringify(rec).includes('data:image'), '모르는 필드는 남기지 않는다');

  // 아무것도 알려 주지 않은 폰(터치 등)
  g.join('jjjjjjjj-1', { hue: 0 });
  g.setInputInfo('jjjjjjjj-1', { engine: 'warp', calib: { kx: -1, count: 1.5 }, recenter: -2 });
  g.finish('jjjjjjjj-1');
  const r2 = of('inputlog')[1];
  assert.deepEqual([r2.engine, r2.sensorQ, r2.recenter, r2.lost, r2.fallbackFrom, r2.qMean], [null, null, 0, 0, null, null]);
  assert.deepEqual(r2.calib, { kx: null, ky: null, count: 0, lastAgeS: null, mode: null });
  assert.equal(g.setInputInfo('nobody', { engine: 'gyro' }), false, '참여 중이 아니면 받지 않는다');
});

test('손 → 화면 지연: 최근 10초에 값이 없는 화면은 n: 0으로 보고하고, 운영자 요약은 –(null)이 된다', () => {
  const { g } = setup();
  assert.equal(g.setDisplayLatency('d1', { p50: 40, p95: 90, n: 30 }), true);
  assert.deepEqual(g.latencySummary().display, { p50: 40, p95: 90, n: 30 });
  assert.equal(g.setDisplayLatency('d1', { p50: null, p95: null, n: 0 }), true);
  assert.equal(g.latencySummary().display, null);
  assert.equal(g.latencySummary().displays, 1);
  g.setDisplayLatency('d2', { p50: 20, p95: 50, n: 3 });
  assert.deepEqual(g.latencySummary().display, { p50: 20, p95: 50, n: 3 }, '값이 있는 화면만 고른다');
});

// ───────────── 실제 서버 (소켓) ─────────────

async function joinPhone(connect, clientId) {
  const phone = connect('/phone');
  await outcome(phone, 'connect');
  const hello = await ask(phone, 'hello', { clientId });
  const st = await ask(phone, 'join', { hue: 120, source: 'random' });
  assert.equal(st.state, 'active');
  return { phone, hello };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('pointer 상한: 초당 30개는 모두 통과하고, 한꺼번에 200개는 약 45개로 제한된다', async (t) => {
  const { srv, connect } = start(t);
  const { phone } = await joinPhone(connect, 'limit-ok-0001');
  for (let i = 0; i < 60; i++) { // 2초 동안 30Hz
    phone.emit('pointer', { x: (i % 50) / 50, y: 0.5, down: false, src: 'gyro' });
    await sleep(33);
  }
  await ask(phone, 'clock', 0);
  assert.equal(srv.gallery.participants.get('limit-ok-0001').pointers, 60);

  const { phone: flood } = await joinPhone(connect, 'limit-flood-01');
  for (let i = 0; i < 200; i++) flood.emit('pointer', { x: 0.5, y: 0.5, down: false });
  await ask(flood, 'clock', 0);
  const n = srv.gallery.participants.get('limit-flood-01').pointers;
  assert.ok(n >= 45 && n <= 50, `통과 ${n}개`);
  assert.equal(srv.cfg.pointerLimit.perSec, 45);
});

test('calib·pulse가 표시 화면으로 전달되고, pulse를 2초 안에 두 번 보내면 한 번만 간다. 새로 붙은 화면도 보정 링을 받는다', async (t) => {
  const { connect } = start(t);
  const display = connect('/display', { token: DISPLAY_TOKEN });
  await outcome(display, 'config');
  const calibs = [], pulses = [];
  display.on('calib', (c) => calibs.push(c));
  display.on('pulse', (p) => pulses.push(p));
  const { phone } = await joinPhone(connect, 'calibpls-0001');
  phone.emit('calib', { step: 0 });
  phone.emit('calib', { step: 1 });
  await until(() => calibs.length === 2);
  assert.deepEqual(calibs.map((c) => [c.id, c.step]), [['calibpls', 0], ['calibpls', 1]]);
  const late = connect('/display', { token: DISPLAY_TOKEN });
  const got = await outcome(late, 'calib');
  assert.deepEqual([got.payload.id, got.payload.step], ['calibpls', 1]);
  phone.emit('calib', { step: null });
  phone.emit('pointer', { x: 0.4, y: 0.6, down: false, src: 'gyro' });
  phone.emit('pulse');
  phone.emit('pulse');
  await until(() => calibs.length === 3 && pulses.length === 1);
  await sleep(100);
  assert.equal(pulses.length, 1);
  assert.deepEqual([pulses[0].id, pulses[0].x, pulses[0].y], ['calibpls', 0.4, 0.6]);
  assert.equal(calibs[2].step, null);
});

test('엔진: hello 응답에 지금 기본 엔진이 오고, 운영자가 바꾸면 폰에 engine 알림이 간다. /api/config에도 실린다', async (t) => {
  const { connect, base } = start(t);
  const cfg = await fetch(`${base}/api/config`).then((r) => r.json());
  assert.equal(cfg.aimEngine, 'aim', '기본은 aim (P1 Q0 = 나)');
  assert.equal(cfg.gyro.sendHzAim, 30);
  assert.deepEqual(cfg.clock, { rounds: 5, resyncMs: 60000, resyncRounds: 3, jumpLogMs: 100 });
  const { phone, hello } = await joinPhone(connect, 'engine-0001');
  assert.equal(hello.engine, 'aim');
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await outcome(admin, 'state');
  const note = outcome(phone, 'engine');
  assert.deepEqual(await ask(admin, 'setEngine', { engine: 'gyro' }), { ok: true, engine: 'gyro' });
  assert.deepEqual((await note).payload, { engine: 'gyro' });
  assert.deepEqual(await ask(admin, 'setEngine', { engine: 'x' }), { ok: false, engine: 'gyro' });
  assert.equal((await fetch(`${base}/api/config`).then((r) => r.json())).aimEngine, 'gyro');
});

test('표시 화면 config에 보간·지연 창·pulse 시간이 실리고, 커서에는 t가 실린다', async (t) => {
  const { connect } = start(t);
  const display = connect('/display', { token: DISPLAY_TOKEN });
  const cfg = (await outcome(display, 'config')).payload;
  assert.equal(cfg.latencyWindowMs, 10000);
  assert.equal(cfg.cursorInterp.delayMs, 70);
  assert.equal(cfg.pulseMs, 1200);
  const { phone } = await joinPhone(connect, 'cursor-t-0001');
  const sent = Date.now() - 10;
  const got = new Promise((resolve) => display.on('cursors', (list) => list.length && resolve(list)));
  phone.emit('pointer', { x: 0.1, y: 0.2, down: false, src: 'gyro', q: 1, t: sent });
  const [c] = await got;
  assert.equal(c.t, sent);
});

test('과녁 기록 파일과 CSV용 결과에 distanceM·engine이 들어가고, 입력 기록 파일에 새 필드가 들어간다', async (t) => {
  const { srv, connect, dataDir } = start(t);
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await outcome(admin, 'state');
  assert.deepEqual(await ask(admin, 'targetDistance', { m: 5 }), { ok: true, distanceM: 5 });
  await ask(admin, 'targetTest', { on: true });
  const { phone } = await joinPhone(connect, 'tgtlog-00001');
  phone.emit('inputinfo', { engine: 'gyro', sensorQ: { hz: 60, noiseDegS: 0.4, gravity: 9.8, unit: 'deg', ok: true, failReason: null }, calib: { kx: 2600, ky: 2580, count: 1, mode: '2pt', at: Date.now() }, recenter: 0, lost: 1 });
  const T = srv.gallery.target;
  phone.emit('pointer', { x: T.x / 1920, y: T.y / 800, down: true, src: 'gyro', q: 1 });
  await sleep(350);
  phone.emit('pointer', { x: T.x / 1920, y: (T.y + 4) / 800, down: true, src: 'gyro', q: 1 });
  phone.emit('pointer', { x: T.x / 1920, y: (T.y + 4) / 800, down: false, src: 'gyro', q: 0.5 });
  const rows = await (async () => {
    for (;;) {
      const r = await ask(admin, 'targetResults', null);
      if (r.length) return r;
      await sleep(20);
    }
  })();
  assert.deepEqual([rows[0].distanceM, rows[0].engine, rows[0].src, rows[0].success], [5, 'gyro', 'gyro', true]);
  const day = srv.store.dateKey();
  const tt = JSON.parse(fs.readFileSync(path.join(dataDir, 'targettest', `${day}.jsonl`), 'utf8').trim());
  assert.deepEqual([tt.distanceM, tt.engine], [5, 'gyro']);

  const ended = outcome(phone, 'ended');
  phone.emit('finish');
  await ended;
  const rec = JSON.parse(fs.readFileSync(path.join(dataDir, 'inputlog', `${day}.jsonl`), 'utf8').trim());
  assert.equal(rec.engine, 'gyro');
  assert.equal(rec.sensorQ.ok, true);
  assert.deepEqual([rec.calib.mode, rec.calib.count, rec.lost, rec.recenter, rec.fallbackFrom], ['2pt', 1, 1, 0, null]);
  assert.ok(rec.calib.lastAgeS >= 0 && rec.calib.lastAgeS < 5);
  assert.equal(rec.qMean, 0.83);
  assert.deepEqual(rec.src, { aim: 0, touch: 0, gyro: 3, cam: 0 }); // P2: cam 추가
});
