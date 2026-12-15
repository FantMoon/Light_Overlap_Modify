// 자이로 엔진 코어 (P1-O): DOM 없이 합성 devicemotion·deviceorientation으로 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGyroCore, solveTwoPoint, quickCalibration, defaultK, frameFrom, evaluateSensorCheck, createLostDetector,
  qmul, qconj, qrot, qlen, qnormalize, qFromAxisAngle, normalize, angleDeg, GYRO_DEFAULTS, AIM_AXES, postureFor,
} from '../public/phone/gyro-core.js';
import { config } from '../server/config.js';

const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const W = 1920, H = 800;
const K = defaultK(W, 40); // 기본 감도 (px / tan) ≈ 2637.7

/** 결정적 난수 (mulberry32) */
function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 참 자세: 오른쪽으로 yaw도, 위로 pitch도 (폰 윗변 기준). 처음 자세 = 화면이 위, 윗변이 벽(세계 +y) */
const pose = (yaw, pitch = 0) => qmul(qFromAxisAngle([0, 0, 1], -yaw * D2R), qFromAxisAngle([1, 0, 0], pitch * D2R));

function slerp(a, b, k) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (d < 0) { b = b.map((v) => -v); d = -d; }
  if (d > 0.9995) return qnormalize(a.map((v, i) => v + (b[i] - v) * k));
  const th = Math.acos(d);
  const s = Math.sin(th);
  return a.map((v, i) => (v * Math.sin((1 - k) * th) + b[i] * Math.sin(k * th)) / s);
}

/**
 * 합성 폰: 참 자세 q(기기 → 세계)를 따라가며 devicemotion(+ deviceorientation)을 core에 넣는다.
 *  unit: 'deg' | 'rad' (rotationRate 단위), sign: 가속도 부호 (+1 = W3C 표준, −1 = 반대로 주는 브라우저),
 *  biasDegS: 기기 x·y·z축 자이로 바이어스(deg/s), noiseDegS: 회전 속도 잡음 표준편차, orientation: deviceorientation도 보내는가
 */
function makePhone(core, { hz = 60, unit = 'deg', sign = 1, biasDegS = [0, 0, 0], noiseDegS = 0, orientation = true, seed = 7, q0 = [1, 0, 0, 0] } = {}) {
  const rand = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
  const dtMs = 1000 / hz;
  let q = q0;
  let t = 1000;
  function emit(next, { dt = dtMs, accMag = 9.81 } = {}) {
    const dq = qmul(qconj(q), next); // 기기 좌표에서 본 이번 구간의 회전
    const v = [dq[1], dq[2], dq[3]];
    const vl = Math.hypot(...v);
    const ang = 2 * Math.atan2(vl, dq[0]);
    const omega = vl > 1e-15 ? v.map((c) => (c / vl) * (ang / (dt / 1000))) : [0, 0, 0]; // rad/s
    const degS = omega.map((w, i) => w * R2D + biasDegS[i] + noiseDegS * gauss());
    const rate = unit === 'deg' ? degS : degS.map((d) => d * D2R);
    t += dt;
    q = next;
    const up = qrot(qconj(q), [0, 0, 1]); // 기기 좌표의 '위'
    const acc = up.map((c) => c * accMag * sign);
    core.pushMotion({ t, rr: { alpha: rate[2], beta: rate[0], gamma: rate[1] }, acc: { x: acc[0], y: acc[1], z: acc[2] } });
    if (orientation) core.pushOrientation({ beta: Math.asin(up[1]) * R2D, gamma: Math.atan2(-up[0], up[2]) * R2D });
  }
  return {
    get t() { return t; },
    get q() { return q; },
    hold(ms, opts) { for (let k = 0; k < Math.round(ms / dtMs); k++) emit(q, opts); },
    moveTo(target, ms, opts) {
      const from = q, n = Math.max(1, Math.round(ms / dtMs));
      for (let k = 1; k <= n; k++) emit(slerp(from, target, k / n), opts);
    },
    emit,
  };
}

/** 자세를 잡을 때까지 가만히 → 지금 방향을 가운데로 빨리 시작 보정 */
function readyAndQuickCalibrate(core, phone) {
  phone.hold(1200);
  assert.ok(core.stats.ready, '1.2초 안에 중력 부호를 정하고 자세를 잡는다');
  core.setCalibration(quickCalibration(core.captureDir(), { W, H }));
}
const pxOf = (core, phone) => {
  const r = core.read(phone.t);
  return { px: r.rawX * W, py: r.rawY * H, r };
};

test('config.js의 gyro 값과 gyro-core.js 기본값이 같다', () => {
  assert.deepEqual(config.gyro, GYRO_DEFAULTS);
});

test('1. 정지 상태에서 yaw를 10° 돌리면 x가 탄젠트 사영식(cx + K·tan10°)에 맞게 움직인다', () => {
  const core = createGyroCore({ W, H });
  const phone = makePhone(core);
  readyAndQuickCalibrate(core, phone);
  assert.ok(Math.abs(pxOf(core, phone).px - W / 2) < 0.01);
  phone.moveTo(pose(10), 500);
  phone.hold(1000);
  const { px, py } = pxOf(core, phone);
  const want = W / 2 + K * Math.tan(10 * D2R); // ≈ 1425.1 (각도 선형 매핑이면 1440)
  assert.ok(Math.abs(px - want) < 0.5, `px=${px.toFixed(2)} want=${want.toFixed(2)}`);
  assert.ok(Math.abs(py - H / 2) < 0.5, `py=${py}`);
  phone.moveTo(pose(-20), 800);
  phone.hold(1000);
  assert.ok(Math.abs(pxOf(core, phone).px - (W / 2 - K * Math.tan(20 * D2R))) < 0.5, '왼쪽 20° = 왼쪽 끝');
});

test('2. pitch를 5° 들면 y도 탄젠트 사영식(cy − K·tan5°)에 맞게 움직인다', () => {
  const core = createGyroCore({ W, H });
  const phone = makePhone(core);
  readyAndQuickCalibrate(core, phone);
  phone.moveTo(pose(0, 5), 400);
  phone.hold(1000);
  const { px, py } = pxOf(core, phone);
  assert.ok(Math.abs(py - (H / 2 - K * Math.tan(5 * D2R))) < 0.5, `py=${py}`);
  assert.ok(Math.abs(px - W / 2) < 0.5);
  // yaw와 pitch를 함께: 평면 사영이므로 x = tan(yaw)/cos(pitch)… 가 아니라 d·r / d·d0 그대로
  phone.moveTo(pose(15, -6), 600);
  phone.hold(1000);
  const d = qrot(pose(15, -6), [0, 1, 0]);
  const p = pxOf(core, phone);
  assert.ok(Math.abs(p.px - (W / 2 + (K * d[0]) / d[1])) < 0.5);
  assert.ok(Math.abs(p.py - (H / 2 - (K * d[2]) / d[1])) < 0.5);
});

test('3. 자이로 바이어스 0.8°/s를 넣고 가만히 두면 바이어스를 추정해 5초 안에 표류가 0에 가까워진다', () => {
  const core = createGyroCore({ W, H });
  const phone = makePhone(core, { biasDegS: [0, 0, 0.8] }); // 화면이 위를 볼 때 z축 = yaw
  phone.hold(1200);
  const d0 = core.direction;
  phone.hold(800); // 2초
  const early = angleDeg(d0, core.direction);
  phone.hold(2000); // 4초
  const d4 = core.direction;
  phone.hold(1000); // 5초
  const late = angleDeg(d4, core.direction);
  assert.ok(Math.abs(core.stats.biasDegS[2] - 0.8) < 0.01, `bias=${core.stats.biasDegS}`);
  assert.ok(late < 0.01, `4~5초 표류 ${late.toFixed(4)}° (처음 0.8초 ${early.toFixed(3)}°)`);
  // 그리는 중(버튼 누름)에는 바이어스를 갱신하지 않는다
  const core2 = createGyroCore({ W, H });
  const phone2 = makePhone(core2, { biasDegS: [0, 0, 0.8] });
  core2.setDrawing(true);
  phone2.hold(3000);
  assert.deepEqual(core2.stats.biasDegS, [0, 0, 0]);
});

/** 자세 추정이 참 '위'에서 벗어난 각도 */
const tiltErr = (core, phone) => angleDeg(qrot(qconj(core._q), [0, 0, 1]), qrot(qconj(phone.q), [0, 0, 1]));

test('4. 처음 기울기가 5° 틀려 있어도 중력 보정(Mahony)으로 줄어든다', () => {
  const core = createGyroCore({ W, H });
  const phone = makePhone(core);
  phone.hold(1200);
  core._setOrientation(qmul(phone.q, qFromAxisAngle([1, 0, 0], 5 * D2R)));
  const e0 = tiltErr(core, phone);
  phone.hold(1000);
  const e1 = tiltErr(core, phone);
  phone.hold(2000);
  const e3 = tiltErr(core, phone);
  assert.ok(Math.abs(e0 - 5) < 0.01);
  assert.ok(e1 < e0 && e3 < e1, `${e0} → ${e1} → ${e3}`);
  assert.ok(e3 < 0.5, `3초 뒤 ${e3.toFixed(3)}° (kp=1/s면 약 5·e⁻³ ≈ 0.25°)`);
  assert.equal(core.stats.gravityCorrection, true);
});

test('5. 동적 가속 구간(가속도 크기 12m/s²)에서는 중력 보정이 꺼진다', () => {
  const core = createGyroCore({ W, H });
  const phone = makePhone(core);
  phone.hold(1200);
  core._setOrientation(qmul(phone.q, qFromAxisAngle([1, 0, 0], 5 * D2R)));
  phone.hold(3000, { accMag: 12 });
  assert.ok(Math.abs(tiltErr(core, phone) - 5) < 0.01, `${tiltErr(core, phone)}`);
  assert.equal(core.stats.gravityCorrection, false);
  phone.hold(500, { accMag: 10.5 }); // 9.81 ± 1.5 안이면 다시 켜진다
  assert.equal(core.stats.gravityCorrection, true);
  assert.ok(tiltErr(core, phone) < 5);
});

test('6. 단위 판별: rotationRate가 deg/s든 rad/s든 움직임 구간에서 판별해 같은 결과를 낸다', () => {
  const run = (unit) => {
    const logs = [];
    const core = createGyroCore({ W, H, log: (m) => logs.push(m) });
    const phone = makePhone(core, { unit });
    phone.hold(1200);
    phone.moveTo(pose(0, 30), 800); // 위로 30° 들었다가
    phone.hold(800);
    phone.moveTo(pose(0, 0), 800); // 다시 내림
    phone.hold(800);
    core.setCalibration(quickCalibration(core.captureDir(), { W, H }));
    phone.moveTo(pose(10, 0), 500);
    phone.hold(1000);
    return { px: pxOf(core, phone).px, py: pxOf(core, phone).py, stats: core.stats, logs };
  };
  const deg = run('deg');
  const rad = run('rad');
  assert.deepEqual([deg.stats.unit, deg.stats.unitSource], ['deg', 'motion']);
  assert.deepEqual([rad.stats.unit, rad.stats.unitSource], ['rad', 'motion']);
  assert.ok(rad.stats.unitRatio > 0.01 && rad.stats.unitRatio < 0.025, `비율 ${rad.stats.unitRatio}`);
  assert.ok(rad.logs.some((m) => m.includes('rad/s')), '판별 결과는 로그에 남긴다');
  assert.ok(Math.abs(deg.px - rad.px) < 0.5 && Math.abs(deg.py - rad.py) < 0.5, `${deg.px},${deg.py} vs ${rad.px},${rad.py}`);
  assert.ok(Math.abs(rad.px - (W / 2 + K * Math.tan(10 * D2R))) < 0.5);

  // 보정 두 탭 사이에서도 판별한다 (왼쪽 위 → 오른쪽 아래, 중력 방향 변화가 5° 이상)
  const core = createGyroCore({ W, H });
  const phone = makePhone(core, { unit: 'rad' });
  phone.hold(1200);
  phone.moveTo(pose(-20, 8), 300);
  phone.hold(300);
  const cp = core.unitCheckpoint();
  phone.moveTo(pose(20, -8), 300);
  phone.hold(300);
  const res = core.unitCompare(cp);
  assert.equal(res.decided, true);
  assert.deepEqual([core.stats.unit, core.stats.unitSource], ['rad', 'calib']);
  assert.notEqual(core.stats.unitVersion, cp.unitVersion, '단위가 바뀌면 보정을 다시 받아야 한다');
});

test('7. 가속도 부호가 반대인 브라우저도 deviceorientation과 비교해 부호를 정하고 같은 결과를 낸다', () => {
  const results = [1, -1].map((sign) => {
    const core = createGyroCore({ W, H });
    const phone = makePhone(core, { sign });
    phone.moveTo(pose(0, 12), 200); // 살짝 든 자세에서 시작
    readyAndQuickCalibrate(core, phone);
    phone.moveTo(pose(10, 17), 500);
    phone.hold(1000);
    return { sign: core.stats.sign, source: core.stats.signSource, ...pxOf(core, phone), tilt: tiltErr(core, phone) };
  });
  assert.deepEqual(results.map((r) => [r.sign, r.source]), [[1, 'orientation'], [-1, 'orientation']]);
  assert.ok(Math.abs(results[0].px - results[1].px) < 0.5 && Math.abs(results[0].py - results[1].py) < 0.5);
  assert.ok(results.every((r) => r.tilt < 0.1), '부호를 잘못 잡으면 자세가 180° 뒤집힌다');

  // 방향 센서가 없으면 쥐는 자세로 정한다 (화면이 위쪽이면 +)
  const core = createGyroCore({ W, H });
  const phone = makePhone(core, { sign: -1, orientation: false });
  phone.hold(3100);
  assert.deepEqual([core.stats.sign, core.stats.signSource], [-1, 'posture']);
});

test('8. solveTwoPoint()가 합성 입력의 Kx, Ky(와 중심)를 복원하고, 잘못된 탭은 거절한다', () => {
  const d0 = qrot(pose(12, 4), [0, 1, 0]);
  const { r, u } = frameFrom(d0);
  const truth = { Kx: 2000, Ky: 2300, cx: W / 2, cy: H / 2 };
  const dirAt = (px, py, T = truth) => normalize([0, 1, 2].map((i) => d0[i] + ((px - T.cx) / T.Kx) * r[i] + ((T.cy - py) / T.Ky) * u[i]));
  const res = solveTwoPoint(dirAt(0, 0), dirAt(W, H), { W, H });
  assert.equal(res.ok, true);
  for (const k of ['Kx', 'Ky', 'cx', 'cy']) assert.ok(Math.abs(res[k] - truth[k]) < 1e-6, `${k}=${res[k]}`);
  assert.equal(res.mode, '2pt');
  // 다른 점도 제자리로 사영된다
  const cal = res;
  for (const [px, py] of [[500, 300], [1800, 50], [W / 2, H / 2]]) {
    const d = dirAt(px, py);
    const z = d[0] * cal.d0[0] + d[1] * cal.d0[1] + d[2] * cal.d0[2];
    const gx = cal.cx + (cal.Kx * (d[0] * cal.r[0] + d[1] * cal.r[1] + d[2] * cal.r[2])) / z;
    const gy = cal.cy - (cal.Ky * (d[0] * cal.u[0] + d[1] * cal.u[1] + d[2] * cal.u[2])) / z;
    assert.ok(Math.abs(gx - px) < 1e-6 && Math.abs(gy - py) < 1e-6);
  }
  // 두 점이 5° 미만, 순서가 반대(오른쪽 아래를 먼저), 감도가 기본값의 0.3~3배 밖이면 다시
  assert.equal(solveTwoPoint(dirAt(900, 380), dirAt(1000, 420), { W, H }).reason, 'too-close');
  assert.equal(solveTwoPoint(dirAt(W, H), dirAt(0, 0), { W, H }).reason, 'order');
  const tiny = { ...truth, Kx: K * 0.2, Ky: K * 0.2 };
  assert.equal(solveTwoPoint(dirAt(0, 0, tiny), dirAt(W, H, tiny), { W, H }).reason, 'k-range');
  const big = { ...truth, Kx: K * 3.5, Ky: K * 3.5 };
  assert.equal(solveTwoPoint(dirAt(0, 0, big), dirAt(W, H, big), { W, H }).reason, 'k-range');
});

test('9. yaw가 ±180°를 넘어도 연속이다', () => {
  const core = createGyroCore({ W, H });
  const phone = makePhone(core);
  phone.hold(1200);
  phone.moveTo(pose(90), 1000);
  phone.moveTo(pose(175), 1000);
  phone.hold(800);
  core.setCalibration(quickCalibration(core.captureDir(), { W, H }));
  phone.hold(500);
  const xs = [];
  for (let k = 1; k <= 60; k++) {
    phone.emit(pose(175 + (10 * k) / 60)); // 175° → 185°(= −175°)
    xs.push(pxOf(core, phone).px);
  }
  phone.hold(1000);
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i] > xs[i - 1] && xs[i] - xs[i - 1] < 20, `${i}: ${xs[i - 1]} → ${xs[i]}`);
  assert.ok(Math.abs(pxOf(core, phone).px - (W / 2 + K * Math.tan(10 * D2R))) < 0.5, '175° → 185°는 오른쪽으로 10°');
});

test('10. dt가 끊긴(150ms) 샘플과 0 이하인 샘플은 적분하지 않는다', () => {
  const core = createGyroCore({ W, H });
  const phone = makePhone(core);
  phone.hold(1200);
  const q0 = core._q;
  const t = phone.t;
  core.pushMotion({ t: t + 150, rr: { alpha: 90, beta: 40, gamma: -30 }, acc: { x: 0, y: 0, z: 9.81 } });
  assert.deepEqual(core._q, q0);
  core.pushMotion({ t: t + 150, rr: { alpha: 90, beta: 40, gamma: -30 }, acc: { x: 0, y: 0, z: 9.81 } }); // dt = 0
  core.pushMotion({ t: t + 140, rr: { alpha: 90, beta: 40, gamma: -30 }, acc: { x: 0, y: 0, z: 9.81 } }); // dt < 0
  assert.deepEqual(core._q, q0);
  core.pushMotion({ t: t + 156, rr: { alpha: 90, beta: 0, gamma: 0 }, acc: { x: 0, y: 0, z: 9.81 } }); // 정상 16ms
  assert.ok(Math.abs(angleDeg(qrot(q0, [0, 1, 0]), core.direction) - 90 * 0.016) < 0.05);
});

test('11. 10만 스텝 적분 뒤에도 쿼터니언 크기가 1 ± 1e-6이다', () => {
  const core = createGyroCore({ W, H });
  core._setOrientation([1, 0, 0, 0]);
  const rand = rng(42);
  let t = 0;
  for (let i = 0; i < 100_000; i++) {
    t += 8 + rand() * 9;
    const w = () => (rand() - 0.5) * 600;
    core.pushMotion({ t, rr: { alpha: w(), beta: w(), gamma: w() }, acc: null });
    if (i % 10_000 === 0) assert.ok(Math.abs(qlen(core._q) - 1) < 1e-6);
  }
  assert.ok(Math.abs(qlen(core._q) - 1) < 1e-6, `${qlen(core._q)}`);
});

test('12. 어긋남 감지는 버튼을 안 누른 채 범위 [−0.25, 1.25] 밖에 1.5초 이상 머물 때만 켜진다', () => {
  const det = createLostDetector();
  assert.equal(det.update(1.3, 0.5, 0).lost, false);
  assert.equal(det.update(1.3, 0.5, 1499).lost, false);
  assert.deepEqual(det.update(1.3, 0.5, 1500), { lost: true, lostFor: 1500, out: true });
  assert.equal(det.update(1.2, 0.5, 1600).lost, false, '범위 안(1.2)으로 돌아오면 꺼짐');
  assert.equal(det.update(0.5, -0.3, 1700).lost, false, '다시 처음부터 센다');
  assert.equal(det.update(0.5, -0.3, 3100).lost, false);
  assert.equal(det.update(0.5, -0.3, 3200).lost, true);
  assert.equal(det.update(0.5, -0.3, 3300, { pressed: true }).lost, false, '누르고 있으면 꺼짐');
  assert.equal(det.update(0.5, -0.3, 4700).lost, false, '누름에서 떼면 다시 처음부터');
  assert.equal(det.update(0.5, 0.5, 5000, { outside: true }).lost, false);
  assert.equal(det.update(0.5, 0.5, 6500, { outside: true }).lost, true, '뒤쪽을 향함(outside)도 범위 밖');

  // 코어에서: 오른쪽 40°(x ≈ 1.65)로 옮긴 뒤 샘플마다 확인
  const core = createGyroCore({ W, H });
  const phone = makePhone(core);
  readyAndQuickCalibrate(core, phone);
  phone.moveTo(pose(40), 300);
  let outAt = null;
  for (let k = 0; k < 120; k++) {
    phone.hold(1000 / 60);
    const r = core.read(phone.t);
    if (r.out && outAt == null) outAt = phone.t;
    if (outAt != null) assert.equal(r.lost, phone.t - outAt >= 1500, `범위 밖 ${phone.t - outAt}ms`);
  }
  assert.ok(outAt != null && core.read(phone.t).lost, '2초 동안 범위 밖');
  core.setDrawing(true);
  assert.equal(core.read(phone.t).lost, false, '누르면 꺼짐');
});

test('뒤쪽을 향하면(d·d0 ≤ 0.05) 위치를 갱신하지 않고 outside로 표시한다', () => {
  const core = createGyroCore({ W, H });
  const phone = makePhone(core);
  readyAndQuickCalibrate(core, phone);
  phone.moveTo(pose(100), 1000); // cos 100° < 0.05
  phone.hold(300);
  const a = core.read(phone.t);
  assert.equal(a.outside, true);
  phone.moveTo(pose(150), 500);
  const b = core.read(phone.t);
  assert.equal(b.outside, true);
  assert.equal(b.rawX, a.rawX, '뒤쪽에 있는 동안은 마지막 위치 그대로');
  phone.moveTo(pose(5), 1500);
  phone.hold(1000);
  const c = core.read(phone.t);
  assert.equal(c.outside, false);
  assert.ok(Math.abs(c.rawX * W - (W / 2 + K * Math.tan(5 * D2R))) < 0.5, '앞으로 돌아오면 다시 따라간다');
});

test('13. 센서 점검: rotationRate null, 낮은 Hz, 큰 잡음, 중력 이상이면 실패 이유를 돌려준다', () => {
  const rand = rng(3);
  const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
  const make = ({ hz = 60, ms = 1500, noise = 0.2, nullRate = false, g = 9.81 } = {}) => Array.from({ length: Math.round((ms * hz) / 1000) }, (_, i) => ({
    t: (i * 1000) / hz,
    r: nullRate ? null : [noise * gauss(), noise * gauss(), noise * gauss()],
    a: [0, 0.4, Math.sqrt(g * g - 0.16)],
  }));
  const ok = evaluateSensorCheck(make());
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.ok(ok.hz > 59 && ok.hz < 61 && Math.abs(ok.gravity - 9.81) < 0.01 && ok.noiseDegS < 0.5);
  assert.deepEqual(Object.keys(ok).sort(), ['failReason', 'gravity', 'hz', 'noiseDegS', 'ok', 'unit']);
  assert.equal(evaluateSensorCheck(make({ nullRate: true })).failReason, 'no-rotation-rate');
  assert.equal(evaluateSensorCheck(make({ hz: 20 })).failReason, 'low-hz');
  assert.equal(evaluateSensorCheck(make({ noise: 5 })).failReason, 'noisy');
  assert.equal(evaluateSensorCheck(make({ g: 7 })).failReason, 'bad-gravity');
  assert.equal(evaluateSensorCheck([]).failReason, 'no-events');
  // 점검 중 잠깐 흔들어도 가장 조용한 구간으로 잡음을 잰다
  const shaky = make();
  for (let i = 0; i < 40; i++) shaky[i].r = shaky[i].r.map((v) => v + 40 * gauss());
  assert.equal(evaluateSensorCheck(shaky).ok, true);
  // rad/s로 판별된 기기: 0.1 rad/s ≈ 5.7°/s 잡음은 실패, 0.005 rad/s ≈ 0.3°/s는 통과
  assert.equal(evaluateSensorCheck(make({ noise: 0.1 }), {}, 'rad').failReason, 'noisy');
  assert.equal(evaluateSensorCheck(make({ noise: 0.005 }), {}, 'rad').ok, true);
});

// ───────────────── P3 AE-1: 조준 축 'back' (사진 자세) ─────────────────

/**
 * 사진 자세의 참 자세: 폰을 세워 들고(윗변이 위) 뒷면 카메라가 벽(세계 +y)을 본다.
 * 기기 x → 세계 +x(오른쪽), 기기 y → 세계 +z(위), 기기 z → 세계 −y(사용자 쪽) = 세계 x축으로 +90°.
 * yaw는 오른쪽으로, pitch는 위로(도), roll은 카메라 축(기기 z) 둘레로 시계 방향(도).
 */
const photoPose = (yaw, pitch = 0, roll = 0) => qmul(
  qmul(qFromAxisAngle([0, 0, 1], -yaw * D2R), qFromAxisAngle([1, 0, 0], (90 + pitch) * D2R)),
  qFromAxisAngle([0, 0, 1], -roll * D2R),
);

test('AE-1 사진 자세 합성 폰: 뒷면 카메라(기기 −z)가 벽(+y)을, 윗변(기기 +y)이 위(+z)를 향한다', () => {
  const q = photoPose(0);
  assert.ok(angleDeg(qrot(q, AIM_AXES.back), [0, 1, 0]) < 1e-9);
  assert.ok(angleDeg(qrot(q, AIM_AXES.top), [0, 0, 1]) < 1e-9);
  assert.ok(angleDeg(qrot(q, [1, 0, 0]), [1, 0, 0]) < 1e-9, '화면 오른쪽 = 세계 오른쪽');
  // roll은 카메라 축 둘레라 조준 방향이 그대로다
  assert.ok(angleDeg(qrot(photoPose(0, 0, 30), AIM_AXES.back), [0, 1, 0]) < 1e-9);
});

test("AE-1 aimAxis 'back': yaw 10°·pitch 5°가 탄젠트 사영식에 맞고 부호가 'top'과 같다 (오른쪽 +x, 위 −y)", () => {
  const core = createGyroCore({ W, H, aimAxis: 'back' });
  assert.equal(core.aimAxis, 'back');
  const phone = makePhone(core, { q0: photoPose(0) });
  readyAndQuickCalibrate(core, phone);
  assert.ok(angleDeg(core.direction, [0, 1, 0]) < 0.05, '처음 조준 = 벽 쪽');
  phone.moveTo(photoPose(10), 500);
  phone.hold(1000);
  let p = pxOf(core, phone);
  assert.ok(Math.abs(p.px - (W / 2 + K * Math.tan(10 * D2R))) < 0.5, `오른쪽 10° px=${p.px.toFixed(2)}`);
  assert.ok(Math.abs(p.py - H / 2) < 0.5, `py=${p.py.toFixed(2)}`);
  phone.moveTo(photoPose(0, 5), 500);
  phone.hold(1000);
  p = pxOf(core, phone);
  assert.ok(Math.abs(p.py - (H / 2 - K * Math.tan(5 * D2R))) < 0.5, `위로 5° py=${p.py.toFixed(2)}`);
  assert.ok(Math.abs(p.px - W / 2) < 0.5);
  // 둘을 함께: d·r / d·d0 그대로
  phone.moveTo(photoPose(-12, 4), 600);
  phone.hold(1000);
  const d = qrot(photoPose(-12, 4), AIM_AXES.back);
  p = pxOf(core, phone);
  assert.ok(Math.abs(p.px - (W / 2 + (K * d[0]) / d[1])) < 0.5);
  assert.ok(Math.abs(p.py - (H / 2 - (K * d[2]) / d[1])) < 0.5);
});

test("AE-1 aimAxis 'back': 폰을 카메라 축으로 30° 돌려도(roll) 오른쪽·위쪽이 그대로다", () => {
  const core = createGyroCore({ W, H, aimAxis: 'back' });
  const phone = makePhone(core, { q0: photoPose(0) });
  readyAndQuickCalibrate(core, phone);
  phone.moveTo(photoPose(0, 0, 30), 500);
  phone.hold(800);
  let p = pxOf(core, phone);
  assert.ok(Math.hypot(p.px - W / 2, p.py - H / 2) < 0.5, `roll만 하면 커서가 가운데에 남는다 (${p.px.toFixed(2)}, ${p.py.toFixed(2)})`);
  // roll 30°인 채로 오른쪽 10°·위 5°: 화면이 기울어 있어도 벽의 오른쪽·위쪽으로 간다
  phone.moveTo(photoPose(10, 5, 30), 600);
  phone.hold(1000);
  p = pxOf(core, phone);
  const d = qrot(photoPose(10, 5, 30), AIM_AXES.back);
  assert.ok(Math.abs(p.px - (W / 2 + (K * d[0]) / d[1])) < 0.5 && p.px > W / 2 + 400, `px=${p.px.toFixed(2)}`);
  assert.ok(Math.abs(p.py - (H / 2 - (K * d[2]) / d[1])) < 0.5 && p.py < H / 2 - 150, `py=${p.py.toFixed(2)}`);
  // 같은 움직임을 roll −30°로 해도 같은 자리
  phone.moveTo(photoPose(10, 5, -30), 600);
  phone.hold(1000);
  const p2 = pxOf(core, phone);
  assert.ok(Math.hypot(p2.px - p.px, p2.py - p.py) < 0.5, 'roll 방향과 무관');
  // 보정할 때 이미 roll 30°였어도 오른쪽·위쪽은 세계 기준이다 (frameFrom은 d0와 세계 위쪽만 쓴다)
  const core2 = createGyroCore({ W, H, aimAxis: 'back' });
  const phone2 = makePhone(core2, { q0: photoPose(0, 0, 30) });
  readyAndQuickCalibrate(core2, phone2);
  phone2.moveTo(photoPose(10, 0, 30), 500);
  phone2.hold(800);
  const p3 = pxOf(core2, phone2);
  assert.ok(Math.abs(p3.px - (W / 2 + K * Math.tan(10 * D2R))) < 0.5 && Math.abs(p3.py - H / 2) < 0.5, `(${p3.px.toFixed(2)}, ${p3.py.toFixed(2)})`);
});

test("AE-1 aimAxis 'back': 사진 자세에서도 중력 보정이 기울기 오차를 줄이고, 바이어스를 추정한다", () => {
  const core = createGyroCore({ W, H, aimAxis: 'back' });
  const phone = makePhone(core, { q0: photoPose(0), biasDegS: [0, 0.8, 0] }); // 사진 자세에서 yaw = 기기 y축
  phone.hold(1200);
  assert.equal(core.stats.sign, 1, '부호는 deviceorientation과 비교해 정한다');
  core._setOrientation(qmul(phone.q, qFromAxisAngle([1, 0, 0], 5 * D2R)));
  const e0 = tiltErr(core, phone);
  phone.hold(3000);
  const e3 = tiltErr(core, phone);
  assert.ok(Math.abs(e0 - 5) < 0.01 && e3 < 0.5, `${e0.toFixed(3)}° → ${e3.toFixed(3)}°`);
  assert.equal(core.stats.gravityCorrection, true);
  assert.ok(Math.abs(core.stats.biasDegS[1] - 0.8) < 0.02, `bias=${core.stats.biasDegS}`);
  // 방향 센서가 없는 브라우저도 사진 자세에서 부호를 맞게 정한다 (윗변이 위 → 기기 +y가 '위')
  const core3 = createGyroCore({ W, H, aimAxis: 'back' });
  const phone3 = makePhone(core3, { q0: photoPose(0, 10), orientation: false });
  phone3.hold(3200);
  assert.deepEqual([core3.stats.sign, core3.stats.signSource], [1, 'posture']);
});

test("AE-1 기본 조준 축은 'top'(P1)이고, setAimAxis로 바꾸면 보정을 지운다", () => {
  const core = createGyroCore({ W, H });
  assert.equal(core.aimAxis, 'top');
  assert.equal(core.stats.aimAxis, 'top');
  const phone = makePhone(core);
  readyAndQuickCalibrate(core, phone);
  assert.ok(core.calibration);
  assert.equal(core.setAimAxis('top'), false, '같은 축이면 아무것도 안 한다');
  assert.ok(core.calibration);
  assert.equal(core.setAimAxis('side'), false, '모르는 축은 무시');
  assert.equal(core.setAimAxis('back'), true);
  assert.equal(core.calibration, null);
  assert.equal(core.aimAxis, 'back');
  // 화면이 위를 보는 P1 자세에서 뒷면 카메라는 바닥(−z)을 본다
  assert.ok(angleDeg(core.direction, [0, 0, -1]) < 0.05);
});

test('AE-2 postureFor: camMode가 자세를 정한다 (Q1 답 (가)), 간단 모드는 윗변, 터치는 자세 없음', () => {
  for (const tier of ['T1', 'T2', 'T3', null]) {
    assert.deepEqual(postureFor('auto', tier, tier === 'T2' ? 'cam' : tier === 'T3' ? 'gyro' : 'fused'), { posture: 'back', aimAxis: 'back' }, `auto ${tier}`);
    assert.deepEqual(postureFor('off', tier, 'gyro'), { posture: 'top', aimAxis: 'top' }, `off ${tier}`);
  }
  assert.deepEqual(postureFor('auto', 'T3', 'aim'), { posture: 'top', aimAxis: 'top' }, 'aim.js는 윗변 자세만 계산한다');
  assert.deepEqual(postureFor('auto', 'T4', 'touch'), { posture: null, aimAxis: null });
  assert.deepEqual(postureFor('off', null, 'touch'), { posture: null, aimAxis: null });
});
