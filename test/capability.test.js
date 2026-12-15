// 기기 등급 판단 (P3 AH, public/phone/capability.js): 조합별 등급, 강제 엔진은 판단을 건너뜀, camMode off면 카메라를 시도하지 않음
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideTier, judgeCamera, pickEngine, engineAllowed, tierOf, ENGINES, CAM_ENGINES } from '../public/phone/capability.js';
import { config, ENGINES as SERVER_ENGINES } from '../server/config.js';

const cfg = config.fusion;
const later = (v, ms = 5) => new Promise((r) => setTimeout(() => r(v), ms));
const fail = (name, ms = 5) => new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error(name), { name })), ms));
const GYRO_OK = { hz: 60, ok: true, failReason: null };
const GYRO_BAD = { hz: 12, ok: false, failReason: 'hz' };
const fast = Array.from({ length: 10 }, (_, i) => 30 + i); // 중앙값 34.5ms
const slow = Array.from({ length: 10 }, () => 140);

/** 판단 한 번. aimProbe를 몇 번 불렀는지도 센다 */
async function run({ cam, gyro, aim = false }) {
  let aimCalls = 0;
  const r = await decideTier({
    cfg,
    cameraTest: () => (cam instanceof Error ? fail(cam.name) : later(cam)),
    sensorCheck: () => later(gyro),
    aimProbe: async () => { aimCalls++; return aim; },
  });
  return { ...r, aimCalls };
}

test('capability: 엔진 → 등급 (fused T1, cam T2, gyro·aim T3, touch T4), 엔진 이름은 서버와 같다', () => {
  assert.deepEqual(ENGINES.map(tierOf), ['T3', 'T3', 'T4', 'T2', 'T1']);
  assert.deepEqual(ENGINES, SERVER_ENGINES);
  assert.deepEqual(CAM_ENGINES, ['cam', 'fused']);
  assert.equal(tierOf('auto'), null);
});

test('capability: 조합별 등급 — 카메라 빠름 + 자이로 → T1 fused, 자이로 실패 → T2 cam', async () => {
  const t1 = await run({ cam: fast, gyro: GYRO_OK });
  assert.equal(t1.tier, 'T1');
  assert.equal(t1.engine, 'fused');
  assert.equal(t1.camMs, 34.5);
  assert.equal(t1.camFrames, 10);
  assert.deepEqual(t1.reasons, ['cam:34.5ms', 'gyro:ok']);
  assert.equal(t1.aimCalls, 0);
  const t2 = await run({ cam: fast, gyro: GYRO_BAD });
  assert.equal(t2.tier, 'T2');
  assert.equal(t2.engine, 'cam');
  assert.deepEqual(t2.reasons, ['cam:34.5ms', 'gyro:hz']);
  assert.equal(t2.aimCalls, 0);
});

test('capability: 조합별 등급 — 카메라를 못 씀(권한·없음·느림·결과 없음) + 자이로 → T3 gyro', async () => {
  for (const [cam, reason] of [[new Error('NotAllowedError'), 'cam:NotAllowedError'], [new Error('NotFoundError'), 'cam:NotFoundError'], [slow, 'cam:slow 140ms'], [[], 'cam:no-frames']]) {
    if (cam instanceof Error) cam.name = cam.message;
    const r = await run({ cam, gyro: GYRO_OK });
    assert.equal(r.tier, 'T3', reason);
    assert.equal(r.engine, 'gyro', reason);
    assert.deepEqual(r.reasons, [reason, 'gyro:ok']);
    assert.equal(r.camOk, false);
    assert.equal(r.aimCalls, 0);
  }
  const denied = await run({ cam: Object.assign(new Error('x'), { name: 'NotAllowedError' }), gyro: GYRO_OK });
  assert.equal(denied.camError, 'NotAllowedError');
});

test('capability: 조합별 등급 — 카메라·자이로 모두 안 되면 aim (T3), aim도 안 되면 T4 touch', async () => {
  const a = await run({ cam: slow, gyro: GYRO_BAD, aim: true });
  assert.equal(a.engine, 'aim');
  assert.equal(a.tier, 'T3');
  assert.deepEqual(a.reasons, ['cam:slow 140ms', 'gyro:hz', 'aim:ok']);
  assert.equal(a.aimCalls, 1);
  const t4 = await run({ cam: Object.assign(new Error('x'), { name: 'NotFoundError' }), gyro: { ok: false, failReason: 'permission' }, aim: false });
  assert.equal(t4.engine, 'touch');
  assert.equal(t4.tier, 'T4');
  assert.deepEqual(t4.reasons, ['cam:NotFoundError', 'gyro:permission', 'aim:fail']);
  // aim 확인이 예외를 내도 터치로
  const t4b = await decideTier({ cfg, cameraTest: () => later([]), sensorCheck: () => later(GYRO_BAD), aimProbe: async () => { throw new Error('boom'); } });
  assert.equal(t4b.engine, 'touch');
  // 센서 점검이 예외를 내면 실패로 본다
  const t2 = await decideTier({ cfg, cameraTest: () => later(fast), sensorCheck: () => fail('TypeError'), aimProbe: async () => true });
  assert.equal(t2.engine, 'cam');
  assert.deepEqual(t2.reasons, ['cam:34.5ms', 'gyro:TypeError']);
});

test('capability: 카메라 판정 경계 — 처리 ms 중앙값 ≤ tierMaxMs(100), 표식이 없는 프레임도 속도로 센다', () => {
  assert.equal(cfg.tierMaxMs, 100);
  assert.equal(cfg.tierFrames, 10);
  assert.equal(cfg.tierWaitMs, 2000);
  assert.equal(judgeCamera([100, 100, 100], cfg).ok, true);
  assert.equal(judgeCamera([100.2, 100.2, 99], cfg).ok, false);
  assert.equal(judgeCamera([20, 300, 25, 400, 30], cfg).camMs, 30); // 중앙값이라 가끔 느린 프레임은 괜찮다
  assert.equal(judgeCamera([NaN, null, 40], cfg).n, 1);
  assert.deepEqual(judgeCamera([], cfg), { ok: false, camMs: null, n: 0, reason: 'cam:no-frames' });
  // 강제 fused: 속도 시험 없음 (열리면 됨)
  assert.deepEqual(judgeCamera(null, cfg), { ok: true, camMs: null, n: 0, reason: 'cam:open' });
});

test('capability: 카메라 시험과 자이로 점검을 함께 돌린다 (판단 시간 ≈ 둘 중 긴 쪽)', async () => {
  const started = [];
  const t0 = Date.now();
  const r = await decideTier({
    cfg,
    cameraTest: () => { started.push(['cam', Date.now() - t0]); return later(fast, 120); },
    sensorCheck: () => { started.push(['gyro', Date.now() - t0]); return later(GYRO_OK, 150); },
    aimProbe: async () => true,
  });
  assert.equal(r.engine, 'fused');
  assert.deepEqual(started.map((s) => s[0]), ['cam', 'gyro']);
  assert.ok(started.every((s) => s[1] < 20), JSON.stringify(started));
  assert.ok(r.ms >= 140 && r.ms < 250, `판단 ${r.ms}ms`);
});

test('capability: 강제 엔진은 등급 판단을 건너뛴다 (주소 ?engine=, 운영자가 고른 엔진)', () => {
  const auto = { serverEngine: 'auto', camMode: 'auto' };
  assert.equal(pickEngine(auto), 'auto'); // 판단
  for (const e of ['aim', 'gyro', 'touch', 'cam', 'fused']) {
    assert.equal(pickEngine({ ...auto, urlEngine: e }), e, `?engine=${e}`);
    assert.equal(pickEngine({ serverEngine: e, camMode: 'auto' }), e, `운영자 ${e}`);
  }
  assert.equal(pickEngine({ ...auto, urlEngine: 'auto', serverEngine: 'gyro' }), 'auto'); // ?engine=auto는 운영자 강제보다 먼저
  assert.equal(pickEngine({ ...auto, touchPref: true }), 'touch'); // 이 기기에서 터치를 고른 적이 있다
  assert.equal(pickEngine({ ...auto, urlEngine: 'gyro', touchPref: true }), 'gyro');
});

test('capability: camMode off면 카메라를 쓰는 엔진·등급 판단이 나오지 않는다 (카메라 시도 없음, P2와 같음)', () => {
  for (const camMode of ['off', null]) {
    for (const urlEngine of [null, 'auto', 'cam', 'fused', 'gyro']) {
      for (const serverEngine of [null, 'auto', 'cam', 'fused', 'aim', 'gyro', 'touch']) {
        const e = pickEngine({ urlEngine, serverEngine, camMode });
        assert.ok(!['auto', 'cam', 'fused'].includes(e), `${camMode} ${urlEngine} ${serverEngine} → ${e}`);
      }
    }
    assert.equal(engineAllowed('auto', camMode), false);
    assert.equal(engineAllowed('fused', camMode), false);
    assert.equal(engineAllowed('cam', camMode), false);
    assert.equal(engineAllowed('gyro', camMode), true);
  }
  assert.equal(pickEngine({ urlEngine: 'cam', serverEngine: 'gyro', camMode: 'off' }), 'gyro');
  assert.equal(pickEngine({ urlEngine: 'fused', camMode: 'off' }), 'aim');
  assert.equal(engineAllowed('nope', 'auto'), false);
});
