// P4 AO: 측정 시험. 시험 전송 규칙(30Hz 고정, 0.5px 생략·하트비트 없음), RMS·흐름·상태 비율 계산,
// 기록 형식(data/measure/날짜.jsonl), 서버 흐름(가짜 폰이 testmode에 답함), 과녁 '옆으로 1m 이동 후'.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSendState, decideSend, period } from '../public/phone/sendrule.js';
import { rmsJitter, driftOf, stateRatios, batteryDelta, minuteRow, measureResult, createMeasure } from '../server/measure.js';
import { measureText, measuresCsv, MEASURE_CSV_HEAD, measureStatus } from '../public/shared/measurefmt.js';
import { Gallery } from '../server/gallery.js';
import { config } from '../server/config.js';
import { start, ask, until, ADMIN_PASSWORD } from './helpers.js';

const G = config.gyro; // sendHzAim 30 · minMovePx 0.5 · heartbeatMs 500 · stopAfterMs 100
const PW = config.paint.w, PH = config.paint.h;

/** 60fps로 ms 동안 frame(t) 메시지를 넣어 보낸 시각들을 돌려준다 */
function simulate(ms, frame, testMode = null) {
  const st = createSendState(0);
  const sent = [];
  for (let t = 0; t <= ms; t += 1000 / 60) {
    if (decideSend(st, { now: t, msg: frame(t), touch: false, PW, PH }, G, testMode)) sent.push(t);
  }
  return sent;
}
const aimAt = (x, y) => ({ x, y, down: false, tool: 'pen', style: 'brush', width: 'm' });

// ───────────── 전송 규칙 ─────────────

test('보통 전송: 가만히 겨누면 0.5px 생략 → 하트비트(500ms)만, 시험 전송: 30Hz 고정', () => {
  const still = () => aimAt(0.5, 0.5);
  const normal = simulate(10_000, still);
  // 처음 1번 + 하트비트 500ms마다 ≈ 21번
  assert.ok(normal.length >= 19 && normal.length <= 22, `보통 ${normal.length}`);
  const test = simulate(10_000, still, { hz: 30 });
  // 60fps 프레임에서 period(30)=28.3ms → 2프레임(33.3ms)마다 = 30Hz
  assert.ok(test.length >= 295 && test.length <= 302, `시험 ${test.length}`);
  const gaps = test.slice(1).map((t, i) => t - test[i]);
  assert.ok(gaps.every((g) => g >= period(30) && g < 34), '간격이 고르게 33ms');
});

test('시험 전송: 0.5px 안쪽의 아주 작은 떨림도 그대로 30Hz로 간다 (보통 규칙은 거의 버림)', () => {
  const jitter = (t) => aimAt(0.5 + (Math.sin(t / 37) * 0.17) / PW, 0.5 + (Math.cos(t / 53) * 0.17) / PH); // ±0.17px: 어느 두 점도 0.5px 안쪽
  const normal = simulate(5000, jitter);
  const test = simulate(5000, jitter, { hz: 30 });
  assert.ok(normal.length <= 12, `보통은 하트비트 정도 (${normal.length})`);
  assert.ok(test.length >= 148, `시험은 30Hz (${test.length})`);
});

test('시험 전송: 누름/뗌은 기다리지 않고 바로 보낸다', () => {
  const st = createSendState(0);
  const tm = { hz: 30 };
  assert.equal(decideSend(st, { now: 40, msg: aimAt(0.5, 0.5), touch: false, PW, PH }, G, tm), true);
  assert.equal(decideSend(st, { now: 45, msg: aimAt(0.5, 0.5), touch: false, PW, PH }, G, tm), false, '5ms 뒤는 아직');
  assert.equal(decideSend(st, { now: 50, msg: { ...aimAt(0.5, 0.5), down: true }, touch: false, PW, PH }, G, tm), true, '누름은 바로');
  assert.equal(decideSend(st, { now: 55, msg: aimAt(0.5, 0.5), touch: false, PW, PH }, G, tm), true, '뗌도 바로');
});

// ───────────── 계산 ─────────────

test('rmsJitter: 평균 위치에서의 RMS (px). 표본이 2개 미만이면 null', () => {
  assert.equal(rmsJitter([]), null);
  assert.equal(rmsJitter([{ x: 1, y: 1 }]), null);
  // (0,0) (2,0) → 평균 (1,0), 거리 1, 1 → RMS 1
  assert.equal(rmsJitter([{ x: 0, y: 0 }, { x: 2, y: 0 }]), 1);
  // 반지름 3인 원 위의 점들 → RMS 3
  const ring = Array.from({ length: 36 }, (_, i) => ({ x: 100 + 3 * Math.cos(i / 36 * 2 * Math.PI), y: 50 + 3 * Math.sin(i / 36 * 2 * Math.PI) }));
  assert.ok(Math.abs(rmsJitter(ring) - 3) < 1e-9);
});

test('driftOf: 처음 1초 평균 → 마지막 1초 평균 거리. 시간이 2초보다 짧으면 null', () => {
  const s = Array.from({ length: 61 * 30 }, (_, i) => ({ t: i * (1000 / 30), x: 500 + i * 0.01, y: 300 })); // 60초 동안 x가 약 18px 흐름
  const d = driftOf(s, 1000);
  const first = s.filter((p) => p.t <= 1000), last = s.filter((p) => p.t >= s.at(-1).t - 1000);
  const expect = last.reduce((a, p) => a + p.x, 0) / last.length - first.reduce((a, p) => a + p.x, 0) / first.length;
  assert.ok(Math.abs(d - expect) < 1e-9);
  assert.ok(d > 17 && d < 18.5);
  assert.equal(driftOf(s.slice(0, 50), 1000), null, '1.6초는 짧음');
});

test('stateRatios: 상태별 시간의 차이 → 비율, lockRatio = LOCKED + COAST', () => {
  const a = { locked: 1000, coast: 0, hold: 0, fallback: 0, search: 500 };
  const b = { locked: 7000, coast: 1000, hold: 1500, fallback: 500, search: 1500 };
  const r = stateRatios(a, b);
  assert.deepEqual(r, { locked: 0.6, coast: 0.1, hold: 0.15, fallback: 0.05, search: 0.1, lockRatio: 0.7, ms: 10000 });
  assert.equal(stateRatios(a, a), null, '시간이 흐르지 않음');
  assert.equal(stateRatios(a, null), null, '융합이 아님');
});

test('batteryDelta·minuteRow: 배터리 API가 없으면 null(–), 분당 카메라 Hz = 처리 횟수 차 / 초', () => {
  assert.equal(batteryDelta({ level: 0.9 }, { level: 0.86 }), -4);
  assert.equal(batteryDelta(null, { level: 0.86 }), null);
  const a = { t: 0, cam: { n: 100, procShort: 480, msMedian: 20 }, battery: { level: 0.9 } };
  const b = { t: 60_000, cam: { n: 1900, procShort: 640, msMedian: 25, msP90: 31 }, battery: { level: 0.88 } };
  assert.deepEqual(minuteRow(1, a, b), { m: 1, camHz: 30, procShort: 640, msMedian: 25, msP90: 31, battery: 88 });
  assert.deepEqual(minuteRow(2, { t: 0 }, { t: 60_000 }), { m: 2, camHz: null, procShort: null, msMedian: null, msP90: null, battery: null });
});

test('measureResult: 정지 떨림 cm = px × (투사면 가로 m × 100 / 그림 영역 가로 px), 10분 재보정 = 자이로 + 융합 재중심', () => {
  const samples = [{ t: 0, x: 0, y: 0 }, { t: 5000, x: 4, y: 0 }, { t: 10_000, x: 2, y: 0 }];
  const cmPerPx = (3 * 100) / 1920;
  const still = measureResult('still', { samples, paintW: 1920, cmPerPx, durationMs: 10_000 });
  assert.equal(still.n, 3);
  assert.equal(still.rmsPx, 1.63);
  assert.equal(still.rmsCm, Math.round(rmsJitter(samples) * cmPerPx * 100) / 100);
  const st = { recenter: 1, fusion: { relocks: 2, recenters: 0, drawMs: { locked: 0, coast: 0, hold: 0, fallback: 0, search: 0 } }, battery: { level: 0.8 } };
  const en = { recenter: 1, fusion: { relocks: 5, recenters: 2, drawMs: { locked: 9000, coast: 300, hold: 500, fallback: 200, search: 0 } }, battery: null };
  const long = measureResult('long', { samples, start: st, end: en, minutes: [], paintW: 1920, cmPerPx, durationMs: 600_000 });
  assert.deepEqual([long.recalib, long.relocks, long.lockRatio, long.batteryStart, long.batteryEnd, long.batteryDeltaPct], [2, 3, 0.93, 80, null, null]);
});

// ───────────── 기록 형식 ─────────────

test('기록 글자·CSV: 결과 한 줄, 상태, CSV 머리와 칸 수가 같다', () => {
  const rec = {
    v: 1, t: 1, date: '2026-12-15 16:05', id: 'm1', kind: 'long', complete: true, reason: 'done', clientId: 'abcdefgh', deviceName: '아이폰 13, 민수',
    engine: 'fused', tier: 'T1', posture: 'portrait', distanceM: 3, physicalWidthM: 3, durationMs: 600_000, enough: true,
    result: { n: 18000, hz: 30, recalib: 0, lockRatio: 0.93, relocks: 1, minutes: [{ m: 1, camHz: 29.8, procShort: 480, msMedian: 12, battery: 88 }], batteryStart: 90, batteryEnd: 86, batteryDeltaPct: -4 },
  };
  assert.equal(measureText(rec), '재보정 0 · 유지 93% · relock 1 · 배터리 -4%p');
  assert.equal(measureStatus(rec), '완료');
  assert.equal(measureStatus({ ...rec, complete: false, reason: 'left' }), '참여가 끝남');
  const csv = measuresCsv([rec]).trim().split('\n');
  assert.equal(csv[0], MEASURE_CSV_HEAD.join(','));
  assert.ok(csv[1].includes('"아이폰 13, 민수"'), '쉼표가 든 기종 이름은 따옴표');
  assert.ok(csv[1].endsWith('1분 29.8Hz 480 12ms 88%,,,'), 'P5 AT-5: 분당 줄 뒤에 운영자 배터리·발열 세 칸 (비어 있음)');
  assert.equal(measureText({ kind: 'occlusion', result: { states: null } }), '융합 상태 없음 (융합 엔진이 아님)');
});

// ───────────── 관리자 (가짜 갤러리·가짜 폰) ─────────────

function fakeHarness({ remainingMs = null, answer = true } = {}) {
  let now = 1_000_000;
  const saved = [], asked = [];
  const p = { clientId: 'client-1234567890', endsAt: remainingMs == null ? null : now + remainingMs, input: { engine: 'gyro', deviceName: '테스트폰' } };
  const gallery = { participants: new Map([[p.clientId, p]]), targetDistanceM: 4, tierOf: () => 'T3' };
  const snap = (extra = {}) => ({ t: now, deviceName: '테스트폰', engine: 'gyro', tier: 'T3', posture: 'portrait', battery: null, recenter: 0, fusion: null, cam: null, ...extra });
  const cfg = { ...config, measure: { ...config.measure, stillMs: 200, driftMs: 300, longMs: 600, minuteMs: 100, ackMs: 50, minSamples: 3 } };
  const m = createMeasure({
    cfg, gallery,
    phoneAsk: async (id, ev, payload) => { asked.push({ id, ev, payload }); return answer ? snap() : null; },
    save: (r) => saved.push(r),
    now: () => now,
    stamp: () => '2026-12-15 16:05',
  });
  return { m, p, saved, asked, tick: (ms) => (now += ms), cfg };
}

test('createMeasure: 시작하면 폰에 testmode on(30Hz)을 묻고, 좌표를 모아, 끝나면 off를 묻고 한 줄 기록', async () => {
  const h = fakeHarness();
  const r = await h.m.start('still', h.p.clientId);
  assert.equal(r.ok, true);
  assert.deepEqual(h.asked[0], { id: h.p.clientId, ev: 'testmode', payload: { kind: 'still', on: true, hz: 30 } });
  assert.equal((await h.m.start('drift', h.p.clientId)).error, 'busy', '한 번에 하나');
  for (const [x, y] of [[0.5, 0.5], [0.5 + 2 / 1920, 0.5], [0.5 + 1 / 1920, 0.5]]) { h.m.onPointer(h.p.clientId, { x, y, down: false }); h.tick(70); }
  h.m.onPointer('someone-else', { x: 0, y: 0, down: false }); // 다른 사람 좌표는 안 모음
  assert.equal(h.m.state().running.n, 3);
  const done = await h.m.finish('stop');
  assert.equal(h.asked.at(-1).payload.on, false);
  assert.equal(h.saved.length, 1);
  const rec = h.saved[0];
  assert.deepEqual(Object.keys(rec), ['v', 't', 'date', 'id', 'kind', 'complete', 'reason', 'clientId', 'deviceName', 'engine', 'tier', 'posture', 'distanceM', 'physicalWidthM', 'durationMs', 'enough', 'result']);
  assert.deepEqual([rec.kind, rec.complete, rec.reason, rec.clientId, rec.deviceName, rec.engine, rec.tier, rec.distanceM, rec.enough], ['still', false, 'stop', 'client-1', '테스트폰', 'gyro', 'T3', 4, true]);
  assert.equal(rec.result.rmsPx, Math.round(rmsJitter([{ x: 960, y: 0 }, { x: 962, y: 0 }, { x: 961, y: 0 }]) * 100) / 100);
  assert.equal(done.record, rec);
  assert.equal(h.m.state().running, null);
  // 사진·영상·좌표 표본은 기록에 없다
  assert.ok(!JSON.stringify(rec).includes('samples'));
});

test('createMeasure: 정한 시간이 되면 스스로 끝나 complete: true, 버리면 기록 안 함', async () => {
  const h = fakeHarness();
  await h.m.start('still', h.p.clientId);
  h.tick(250); // 가짜 시계로 시간 다 채움
  await new Promise((r) => setTimeout(r, 260)); // 실제 타이머 (stillMs 200)
  await until(() => h.saved.length === 1);
  assert.equal(h.saved[0].complete, true);
  assert.equal(h.saved[0].reason, 'done');
  assert.equal(h.saved[0].enough, false, '표본 0개 → 결정 보드가 안 씀');
  await h.m.start('occlusion', h.p.clientId);
  const c = await h.m.finish('cancel');
  assert.equal(c.cancelled, true);
  assert.equal(h.saved.length, 1);
});

test('createMeasure: 10분 시험은 남은 참여 시간이 모자라면 거절, 폰이 대답하지 않으면 시작하지 않음, 참여자가 없으면 거절', async () => {
  const short = fakeHarness({ remainingMs: 500 });
  assert.equal((await short.m.start('long', short.p.clientId)).error, 'not-enough-time');
  assert.equal((await short.m.start('occlusion', short.p.clientId)).ok, true, '가림은 길이가 정해지지 않음');
  await short.m.finish('cancel');
  const silent = fakeHarness({ answer: false });
  assert.equal((await silent.m.start('still', silent.p.clientId)).error, 'no-answer');
  assert.equal(silent.m.state().running, null);
  assert.equal((await silent.m.start('still', 'nobody')).error, 'no-participant');
  assert.equal((await silent.m.start('jump', silent.p.clientId)).error, 'bad-kind');
});

test('createMeasure: 10분 시험은 1분마다 testsnap을 묻고 분당 줄을 쌓는다. 참여가 끝나면 complete: false로 기록', async () => {
  const h = fakeHarness();
  await h.m.start('long', h.p.clientId);
  await until(() => h.asked.filter((a) => a.ev === 'testsnap').length >= 2, 1000);
  h.m.onLeave(h.p.clientId);
  await until(() => h.saved.length === 1);
  const rec = h.saved[0];
  assert.equal(rec.kind, 'long');
  assert.equal(rec.complete, false);
  assert.equal(rec.reason, 'left');
  assert.ok(rec.result.minutes.length >= 2);
  assert.equal(rec.result.minutes[0].m, 1);
});

// ───────────── 과녁 '옆으로 1m 이동 후' (P3-6) ─────────────

test('과녁: 옆으로 1m 이동 후를 켠 동안 시작한 시도는 moved: true로 기록되고 비교표에서 따로 묶인다', () => {
  let now = 1_000_000;
  const g = new Gallery({ ...config, maxActive: 4, targetTest: { ...config.targetTest, distanceM: 3 } }, { now: () => now, emit: () => {}, random: () => 0.5 });
  g.join('a', { hue: 0 });
  g.setInputInfo('a', { engine: 'fused', deviceName: '테스트폰' });
  g.setTargetTest(true);
  const hit = () => {
    const T = g.target;
    g.pointer('a', { x: T.x / config.paint.w, y: T.y / config.paint.h, down: true, src: 'fused' });
    now += 400;
    g.pointer('a', { x: T.x / config.paint.w, y: (T.y + 2) / config.paint.h, down: true, src: 'fused' });
    g.pointer('a', { x: 0, y: 0, down: false, src: 'fused' });
  };
  hit();
  assert.equal(g.setTargetMoved(true), true);
  assert.equal(g.adminState().target.moved, true);
  hit();
  const [r1, r2] = g.targetResults;
  assert.deepEqual([r1.moved, r2.moved], [false, true]);
  assert.equal(r2.deviceName, '테스트폰');
  const rows = g.adminState().target.summary.byMethodDistance;
  assert.deepEqual(rows.map((c) => [c.src, c.distanceM, c.moved, c.attempts]), [['fused', 3, false, 1], ['fused', 3, true, 1]]);
});

// ───────────── 서버 흐름 (진짜 서버 + 가짜 폰) ─────────────

test('서버: 운영자 measureStart → 폰이 testmode를 받고 답함 → 좌표 → measureStop → data/measure/날짜.jsonl, 목록', async (t) => {
  const { connect, dataDir } = start(t);
  const phone = connect('/phone');
  const modes = [];
  phone.on('testmode', (msg, ack) => { modes.push(msg); ack({ t: Date.now(), deviceName: '가짜폰', engine: 'aim', tier: 'T3', posture: 'portrait', battery: { level: 0.5, charging: false }, recenter: 0, fusion: null, cam: null }); });
  await ask(phone, 'hello', { clientId: 'measure-phone-1' });
  const st = await ask(phone, 'join', { hue: 120, source: 'random' });
  assert.equal(st.state, 'active');
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => admin.once('state', r));
  assert.equal((await ask(admin, 'measureStart', { kind: 'still', clientId: 'nobody' })).error, 'no-participant');
  const r = await ask(admin, 'measureStart', { kind: 'still', clientId: 'measure-phone-1' });
  assert.equal(r.ok, true);
  assert.deepEqual(modes[0], { kind: 'still', on: true, hz: 30 });
  for (let i = 0; i < 30; i++) phone.emit('pointer', { x: 0.5 + (i % 2) / 1920, y: 0.5, down: false });
  let state;
  admin.on('state', (s) => { state = s; });
  await until(() => state?.measure?.running?.n >= 30);
  const gotRecord = new Promise((res) => admin.once('measure', res));
  const done = await ask(admin, 'measureStop', null);
  assert.equal(done.ok, true);
  assert.equal(modes[1].on, false);
  const rec = await gotRecord;
  assert.equal(rec.kind, 'still');
  assert.equal(rec.deviceName, '가짜폰');
  assert.equal(rec.result.n, 30);
  assert.equal(rec.result.rmsPx, 0.5);
  const files = fs.readdirSync(path.join(dataDir, 'measure'));
  assert.equal(files.length, 1);
  assert.match(files[0], /^\d{4}-\d{2}-\d{2}\.jsonl$/);
  const line = JSON.parse(fs.readFileSync(path.join(dataDir, 'measure', files[0]), 'utf8').trim());
  assert.equal(line.id, rec.id);
  const list = await ask(admin, 'measureList', null);
  assert.deepEqual(list.list.map((x) => x.id), [rec.id]);
  // 옆으로 1m 이동 후
  const mv = await ask(admin, 'targetMoved', { on: true });
  assert.deepEqual(mv, { ok: true, moved: true });
});

test('서버: 시험 중 폰이 다시 붙으면(hello) testmode를 다시 받는다', async (t) => {
  const { connect } = start(t);
  const reply = (msg, ack) => ack({ t: Date.now(), engine: 'aim', recenter: 0 });
  const phone = connect('/phone');
  phone.on('testmode', reply);
  await ask(phone, 'hello', { clientId: 'measure-phone-2' });
  await ask(phone, 'join', { hue: 10, source: 'random' });
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => admin.once('state', r));
  assert.equal((await ask(admin, 'measureStart', { kind: 'occlusion', clientId: 'measure-phone-2' })).ok, true);
  phone.close();
  const again = connect('/phone');
  const got = new Promise((res) => again.on('testmode', (msg, ack) => { reply(msg, ack); res(msg); }));
  await ask(again, 'hello', { clientId: 'measure-phone-2' });
  assert.deepEqual(await got, { kind: 'occlusion', on: true, hz: 30 });
  await ask(admin, 'measureCancel', null);
});
