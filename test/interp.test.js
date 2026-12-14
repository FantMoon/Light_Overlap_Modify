// 표시 화면 커서 보간 (P1-N)과 시계 재동기 (P1-M)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleAt, createTrack, INTERP_DEFAULTS } from '../public/shared/interp.js';
import { createClock } from '../public/shared/clock.js';
import { config } from '../server/config.js';

test('interp: 기본값이 config.js cursorInterp와 같다', () => {
  assert.deepEqual(config.cursorInterp, INTERP_DEFAULTS);
});

test('interp: 샘플 사이는 직선 보간이고, 단조로운 입력이면 출력도 단조롭다 (외삽 구간 포함)', () => {
  const s = [{ t: 0, x: 0, y: 0 }, { t: 33, x: 10, y: 5 }, { t: 66, x: 30, y: 6 }, { t: 100, x: 31, y: 20 }];
  assert.deepEqual(sampleAt(s, 16.5), { x: 5, y: 2.5 });
  assert.deepEqual(sampleAt(s, 66), { x: 30, y: 6 });
  let prev = sampleAt(s, -50);
  // 외삽이 끝나는 last.t + 50ms까지 (그 뒤로는 마지막 샘플로 되돌아온다: P2 V-2, 아래 시험)
  for (let T = -50; T <= 150; T += 1) {
    const p = sampleAt(s, T);
    assert.ok(p.x >= prev.x - 1e-9 && p.y >= prev.y - 1e-9, `T=${T}`);
    prev = p;
  }
});

test('interp: 최신 샘플 뒤로는 마지막 속도로 최대 50ms만 외삽하고, 그 뒤 80ms에 걸쳐 마지막 샘플로 되돌아온다', () => {
  const s = [{ t: 0, x: 0, y: 0 }, { t: 33, x: 33, y: 0 }]; // 1px/ms
  assert.deepEqual(sampleAt(s, 53), { x: 53, y: 0 });
  assert.deepEqual(sampleAt(s, 83), { x: 83, y: 0 }, '외삽 최대 50ms');
  assert.ok(Math.abs(sampleAt(s, 123).x - 58) < 1e-9, '되돌아오는 중간 (smoothstep 절반)');
  assert.deepEqual(sampleAt(s, 163), { x: 33, y: 0 }, '50 + 80ms 뒤에는 마지막 샘플');
  assert.deepEqual(sampleAt(s, 500), { x: 33, y: 0 }, '그 뒤로도 마지막 샘플에 머문다');
  assert.deepEqual(sampleAt(s, -100), { x: 0, y: 0 }, '가장 오래된 샘플 앞으로도 외삽하지 않는다');
  // 되돌아오는 동안 프레임(16ms)마다 크게 튀지 않는다
  let prev = sampleAt(s, 83).x;
  for (let T = 83; T <= 170; T += 16) {
    const x = sampleAt(s, T).x;
    assert.ok(x <= prev + 1e-9 && prev - x < 20, `T=${T}: ${prev} → ${x}`);
    prev = x;
  }
});

test('interp: 폰이 멈춘 뒤 커서의 최종 위치는 마지막 샘플과 같다 (정지 패킷이 있든 없든)', () => {
  // 30Hz로 오른쪽으로 움직이다 멈춤: 마지막 전송은 움직이는 도중의 위치
  const moving = createTrack();
  for (let i = 0; i <= 10; i++) moving.push({ t: i * 33, x: i * 10, y: 50 }, i * 33);
  const end = 10 * 33;
  const settle = moving.at(end + moving.delay() + 50 + 80 + 1);
  assert.deepEqual(settle, { x: 100, y: 50 }, '하트비트를 기다리지 않아도 마지막 샘플로 돌아온다');
  // 정지 패킷(100ms 뒤, 같은 자리 근처)이 오면 그 위치에서 멈춘다
  moving.push({ t: end + 100, x: 100.3, y: 50 }, end + 100);
  const stop = moving.at(end + 100 + moving.delay() + 200);
  assert.deepEqual(stop, { x: 100.3, y: 50 });
});

test('interp: 샘플 간격이 300ms를 넘으면 보간 없이 새 위치로 바로 옮기고, 그 뒤로 외삽하지 않는다', () => {
  const s = [{ t: 0, x: 0, y: 0 }, { t: 400, x: 100, y: 50 }];
  assert.deepEqual(sampleAt(s, 1), { x: 100, y: 50 });
  assert.deepEqual(sampleAt(s, 200), { x: 100, y: 50 });
  assert.deepEqual(sampleAt(s, 450), { x: 100, y: 50 });
  const t = createTrack();
  t.push({ t: 0, x: 0, y: 0 }, 0);
  t.push({ t: 300, x: 10, y: 0 }, 300); // 정확히 300ms는 보간
  assert.equal(t.at(150 + t.delay()).x, 5);
});

test('interp: 샘플이 하나뿐이면 그 위치, 없으면 null', () => {
  assert.equal(sampleAt([], 0), null);
  assert.deepEqual(sampleAt([{ t: 10, x: 3, y: 4 }], -100), { x: 3, y: 4 });
  assert.deepEqual(sampleAt([{ t: 10, x: 3, y: 4 }], 100), { x: 3, y: 4 });
  const t = createTrack();
  assert.equal(t.at(0), null);
  t.push({ t: 10, x: 3, y: 4 }, 10);
  assert.deepEqual(t.at(1000), { x: 3, y: 4 });
});

test('interp: 최근 4개만 두고, 같은·뒤바뀐 시각 샘플은 버린다. 지연은 기본 70ms, 도착 간격이 크면 1.5배(40~120ms)', () => {
  const t = createTrack();
  for (let i = 0; i < 10; i++) t.push({ t: i * 33, x: i, y: 0 }, i * 33);
  assert.deepEqual(t.samples.map((s) => s.x), [6, 7, 8, 9]);
  assert.equal(t.push({ t: 33, x: 99, y: 0 }, 400), false);
  assert.equal(t.samples.length, 4);
  assert.equal(t.delay(), 70, '33ms 간격 × 1.5 = 50 < 70');
  const slow = createTrack();
  for (let i = 0; i < 20; i++) slow.push({ t: i * 70, x: i, y: 0 }, i * 70);
  assert.ok(Math.abs(slow.delay() - 105) < 1, `${slow.delay()}`);
  const slower = createTrack();
  for (let i = 0; i < 20; i++) slower.push({ t: i * 200, x: i, y: 0 }, i * 200);
  assert.equal(slower.delay(), 120, '최대 120ms');
  const fast = createTrack({ delayMs: 20 });
  for (let i = 0; i < 20; i++) fast.push({ t: i * 10, x: i, y: 0 }, i * 10);
  assert.equal(fast.delay(), 40, '최소 40ms');
});

// ── 시계 재동기 (P1-M) ──

/** clock 요청에 서버 시각 = Date.now() + skew로 답하는 가짜 소켓 */
function fakeSocket() {
  const handlers = {};
  const sock = {
    connected: true,
    skew: 0,
    calls: 0,
    on(ev, fn) { (handlers[ev] ||= []).push(fn); },
    timeout() { return sock; },
    emit(ev, t0, cb) {
      sock.calls++;
      queueMicrotask(() => cb(null, Date.now() + sock.skew));
    },
  };
  return sock;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('시간 초과');
    await sleep(5);
  }
}

test('clock: 주기적으로 3회 왕복으로 다시 맞추고, offset이 100ms 넘게 바뀌면 한 줄 남긴다. 탭이 숨으면 쉰다', async () => {
  const sock = fakeSocket();
  const logs = [];
  const listeners = {};
  const doc = { visibilityState: 'visible', addEventListener: (ev, fn) => (listeners[ev] = fn) };
  const clock = createClock(sock, { resyncMs: 60, log: (m) => logs.push(m), doc });
  try {
    await until(() => clock.synced);
    assert.equal(sock.calls, 5, '접속할 때 5회');
    assert.ok(Math.abs(clock.offset) <= 2);
    sock.skew = 500;
    await until(() => clock.syncs >= 2);
    assert.equal(sock.calls, 8, '주기 동기는 3회');
    assert.ok(Math.abs(clock.offset - 500) <= 2);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /\+(49\d|50\d)ms/);
    // 보이지 않는 동안은 맞추지 않는다 → 다시 보이면 한 번
    doc.visibilityState = 'hidden';
    await sleep(20);
    const n = sock.calls;
    await sleep(200);
    assert.equal(sock.calls, n, '숨은 동안 쉰다');
    clock.stop(); // 아래는 visibilitychange만 본다
    sock.skew = 520; // 20ms 차이는 로그 없음
    doc.visibilityState = 'visible';
    listeners.visibilitychange();
    await until(() => sock.calls === n + 3 && Math.abs(clock.offset - 520) <= 2);
    assert.equal(logs.length, 1);
  } finally {
    clock.stop();
  }
});

test('clock: 기본값이 config.js clock과 같다', () => {
  const sock = fakeSocket();
  sock.connected = false;
  const clock = createClock(sock, { doc: null });
  clock.stop();
  assert.deepEqual(config.clock, { rounds: 5, resyncMs: 60_000, resyncRounds: 3, jumpLogMs: 100 });
});
