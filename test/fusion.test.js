// 융합 코어 (P3 AF·AJ-2): 합성 움직임(test/helpers/synth-motion.js)으로 지시서의 기준을 잰다. 시드 고정 = 매번 같은 결과.
// 오차 = 융합 출력과 실제 조준점(카메라 축과 벽의 교점) 사이 거리 (그림 영역 px, 1920×800, 그림 영역 가로 3m, 벽에서 3m).
// 카메라 결과는 표식 점 영상 좌표에 잡음(σ 1.8 영상 px → 조준점 σ ≈ 3px)을 넣어 호모그래피를 푼 값, 지연 60ms (따로 적은 것 말고).
// 실제 값은 t.diagnostic으로 낸다 (보고서 AJ-2 표).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../server/config.js';
import { FUSION_DEFAULTS, createFusionCore, steadyGain, wallFromHomography } from '../public/phone/fusion-core.js';
import { simulate, createScene, errors, quantile, jitterRms, lissajous } from './helpers/synth-motion.js';

const W = 1920, H = 800;
const K_TRUE = 3 * (W / 3); // 벽까지 3m × (1920px / 3m)
const SEEDS = [1, 2, 3];
const aim = lissajous();
const ramp = (t, a, b) => (t <= a ? 0 : t >= b ? 1 : (1 - Math.cos((Math.PI * (t - a)) / (b - a))) / 2);
const f1 = (v) => (v == null ? '–' : v.toFixed(1));
/** 첫 카메라 결과(기준 잡기) 시각 (시작부터 ms) */
const tInit = (sim) => sim.events.find((e) => e.type === 'init').t;
const rowsIn = (sim, from, to = Infinity) => sim.rows.filter((r) => r.t >= from && r.t < to);
const p95 = (rows) => quantile(errors(rows), 0.95);
const BIAS = [0.3, 1, 0.2]; // 기기 축 (°/s): 사진 자세에서 y = 위 → 수평 흐름 1°/s, 나머지는 중력 보정이 잡는 축

test('config.js의 fusion 값과 fusion-core.js 기본값이 같다', () => {
  assert.deepEqual(config.fusion, FUSION_DEFAULTS);
});

test('o 필터의 정상상태 게인: q = 1·12Hz에서 지시서 α 0.3 근처, q가 낮으면 작아진다', (t) => {
  const g1 = steadyGain({ accNoise: FUSION_DEFAULTS.accNoise, measSigmaPx: FUSION_DEFAULTS.measSigmaPx, hz: FUSION_DEFAULTS.camHz });
  const g5 = steadyGain({ accNoise: FUSION_DEFAULTS.accNoise, measSigmaPx: FUSION_DEFAULTS.measSigmaPx, hz: FUSION_DEFAULTS.camHz, q: 0.5 });
  t.diagnostic(`게인 q=1 ${g1.toFixed(3)}, q=0.5 ${g5.toFixed(3)}`);
  assert.ok(g1 > 0.25 && g1 < 0.35, `q=1 게인 ${g1}`);
  assert.ok(g5 < g1);
});

test('wallFromHomography: 호모그래피와 초점 거리로 벽 법선과 거리를 되찾는다', () => {
  const sc = createScene();
  for (const [pos, aimPt] of [[[0, -3, 1.4], [960, 400]], [[0.8, -4, 1.6], [300, 650]], [[-1, -2.5, 1.2], [1700, 100]]]) {
    const q = sc.poseFor(pos, aimPt, 20);
    const wl = wallFromHomography(sc.homography(q, pos), sc.imgW, sc.imgH, sc.f);
    assert.ok(wl, '풀림');
    assert.ok(Math.abs(wl.dist - -pos[1] * 640) < 1, `거리 ${wl.dist} (정답 ${-pos[1] * 640})`);
  }
});

test('수렴: 초기 감도 ×1.3, 카메라 12Hz, 잡음 3px → 첫 결과 2초 뒤부터 오차 p95 ≤ 8px', (t) => {
  for (const seed of SEEDS) {
    // 가정한 시야각 39.5° (실제 50°) → f가 1.3배 → 초기 K ≈ 1.3 × 정답
    const sim = simulate({ durationMs: 8000, aim, seed, fusion: { fovDeg: 39.5 } });
    const st = sim.fusion.stats;
    const ratio = st.kInit.kx / K_TRUE;
    const e = p95(rowsIn(sim, tInit(sim) + 2000));
    t.diagnostic(`시드 ${seed}: 초기 K ${st.kInit.kx} (정답의 ×${ratio.toFixed(2)}) → ${st.kFinal.kx}/${st.kFinal.ky}, p95 ${f1(e)}px, 카메라 ${st.camHzActual}Hz`);
    assert.ok(ratio > 1.25 && ratio < 1.35, `초기 K 비율 ${ratio}`);
    assert.ok(e <= 8, `p95 ${e}`);
    assert.ok(Math.abs(st.kFinal.kx / K_TRUE - 1) < 0.03 && Math.abs(st.kFinal.ky / K_TRUE - 1) < 0.03, 'K가 정답 ±3%');
    assert.ok(st.camHzActual > 11 && st.camHzActual <= 12.5, `카메라 처리 ${st.camHzActual}Hz`);
  }
});

test('흐름: 자이로 바이어스 1°/s로 60초 → 오차 p95 ≤ 8px, 같은 조건 자이로 단독은 크게 흐른다', (t) => {
  for (const seed of SEEDS) {
    const sim = simulate({ durationMs: 60000, aim, seed, gyro: { biasDegS: BIAS } });
    const e = p95(rowsIn(sim, tInit(sim) + 2000));
    // 자이로 단독: 기준을 잡은 뒤(2.5초) 카메라가 끊긴 것 — o가 그대로라 바이어스만큼 흐른다
    const solo = simulate({ durationMs: 60000, aim, seed, gyro: { biasDegS: BIAS }, cam: { gaps: [[2500, Infinity]] } });
    const at = (s, from, to) => quantile(errors(rowsIn(s, from, to)), 0.5);
    t.diagnostic(`시드 ${seed}: 융합 p95 ${f1(e)}px (기준 다시 잡기 ${sim.fusion.stats.reanchors}번) | 자이로 단독 오차 중앙값 10~20초 ${f1(at(solo, 10000, 20000))}px, 30~40초 ${f1(at(solo, 30000, 40000))}px`);
    assert.ok(e <= 8, `p95 ${e}`);
    assert.ok(at(solo, 10000, 20000) > 100, '자이로 단독은 10초 넘으면 100px 넘게 흐른다');
  }
});

test('끊김: 1.2초 카메라 없음(COAST) → 오차 증가 ≤ 15px, HOLD로 가지 않는다', (t) => {
  for (const seed of SEEDS) {
    const sim = simulate({ durationMs: 9000, aim, seed, gyro: { biasDegS: BIAS }, cam: { gaps: [[5000, 6200]] } });
    const before = p95(rowsIn(sim, 3000, 5000));
    const during = Math.max(...errors(rowsIn(sim, 5000, 6400)));
    const states = new Set(rowsIn(sim, 5000, 6400).map((r) => r.state));
    t.diagnostic(`시드 ${seed}: 끊기기 전 p95 ${f1(before)}px, 끊긴 동안 최대 ${f1(during)}px (증가 ${f1(during - before)}), 상태 ${[...states].join('·')}`);
    assert.ok(during - before <= 15, `증가 ${during - before}`);
    assert.ok(states.has('COAST') && !states.has('HOLD'), [...states].join(','));
  }
});

test('튀는 값: 결과 20%를 먼 곳으로 → 오차 중앙값 변화 ≤ 1px, relock 없음', (t) => {
  for (const seed of SEEDS) {
    const clean = simulate({ durationMs: 10000, aim, seed });
    const dirty = simulate({ durationMs: 10000, aim, seed, cam: { outlier: 0.2 } });
    const m0 = quantile(errors(rowsIn(clean, tInit(clean) + 2000)), 0.5), m1 = quantile(errors(rowsIn(dirty, tInit(dirty) + 2000)), 0.5);
    const st = dirty.fusion.stats;
    const injected = dirty.camResults.filter((c) => c.isOutlier).length;
    t.diagnostic(`시드 ${seed}: 중앙값 ${f1(m0)} → ${f1(m1)}px, 넣은 튀는 값 ${injected}/${st.results}, 버림 ${st.outliers}, relock ${st.relocks}`);
    assert.ok(Math.abs(m1 - m0) <= 1, `${m0} → ${m1}`);
    assert.equal(st.relocks, 0);
    assert.ok(st.outliers >= injected * 0.8, '튀는 값 대부분을 버림');
  }
});

test('자리 이동: 3초 동안 옆으로 1m → 오차 p95 ≤ 15px, 감도가 새 자리 값 ±15%', (t) => {
  for (const seed of SEEDS) {
    const sim = simulate({ durationMs: 12000, aim, seed, pos: (tt) => [ramp(tt, 4000, 7000), -3, 1.4] });
    const st = sim.fusion.stats;
    const e = p95(rowsIn(sim, tInit(sim) + 2000)), ew = p95(rowsIn(sim, 4000, 7500));
    t.diagnostic(`시드 ${seed}: p95 ${f1(e)}px (걷는 동안 ${f1(ew)}), K ${st.kFinal.kx}/${st.kFinal.ky} (정답 ${K_TRUE}: 벽까지 거리는 같다)`);
    assert.ok(e <= 15, `p95 ${e}`);
    for (const k of [st.kFinal.kx, st.kFinal.ky]) assert.ok(Math.abs(k / K_TRUE - 1) <= 0.15, `K ${k}`);
  }
});

test('자리 이동 (추가): 3초 동안 1m 뒤로 → 감도가 새 거리(4m) 값 ±15%를 따라간다', (t) => {
  const K4 = 4 * (W / 3);
  for (const seed of SEEDS) {
    const sim = simulate({ durationMs: 12000, aim, seed, pos: (tt) => [0, -3 - ramp(tt, 4000, 7000), 1.4] });
    const st = sim.fusion.stats;
    const e = p95(rowsIn(sim, tInit(sim) + 2000)), eAfter = p95(rowsIn(sim, 9000));
    t.diagnostic(`시드 ${seed}: p95 ${f1(e)}px, 멈추고 2초 뒤부터 ${f1(eAfter)}px, K ${st.kInit.kx} → ${st.kFinal.kx}/${st.kFinal.ky} (정답 ${K4})`);
    for (const k of [st.kFinal.kx, st.kFinal.ky]) assert.ok(Math.abs(k / K4 - 1) <= 0.15, `K ${k}`);
    assert.ok(eAfter <= 8, `멈춘 뒤 p95 ${eAfter}`);
  }
});

test('재잠금: 보정값이 300px 어긋나는 사건 → 3번째 결과에서 맞춰지고 relock 1회', (t) => {
  for (const seed of SEEDS) {
    // 4초에 자이로 자세가 수평으로 8.9° 뛴다 (가운데에서 약 300px)
    const sim = simulate({ durationMs: 8000, aim, seed, gyro: { jump: { at: 4000, yawDeg: 8.9 } } });
    const after = sim.camResults.filter((c) => c.tc >= 4000 && c.res.ok);
    const how = after.slice(0, 4).map((c) => c.how);
    const third = after[2];
    const tFix = third.tArrive - sim.T0;
    const eBefore = Math.max(...errors(rowsIn(sim, 4000, tFix)));
    const eFix = p95(rowsIn(sim, tFix + 20, tFix + 1000));
    const relocks = sim.events.filter((e) => e.type === 'relock');
    t.diagnostic(`시드 ${seed}: 뒤 결과 ${how.join(', ')} | 어긋난 동안 최대 ${f1(eBefore)}px, 3번째 결과 뒤 1초 p95 ${f1(eFix)}px, relock ${relocks.length} (${relocks.map((r) => r.jumpPx + 'px').join(',')})`);
    assert.deepEqual(how.slice(0, 3), ['outlier', 'outlier', 'relock']);
    assert.ok(eBefore > 250, '사건 뒤 크게 어긋났었다');
    assert.ok(eFix <= 10, `맞춘 뒤 p95 ${eFix}`);
    assert.equal(relocks.length, 1);
    assert.equal(sim.fusion.stats.relocks, 1);
  }
});

test('지연 추정: 촬영 시각 없이 실제 지연 90ms → 추정 70~110ms, 촬영 시각이 있으면 그것을 쓴다', (t) => {
  for (const seed of SEEDS) {
    const est = simulate({ durationMs: 10000, aim, seed, cam: { lagMs: 90, withCapture: false } });
    const cap = simulate({ durationMs: 10000, aim, seed, cam: { lagMs: 90 } });
    const se = est.fusion.stats, sc = cap.fusion.stats;
    t.diagnostic(`시드 ${seed}: 촬영 시각 없음 → ${se.lagMs}ms (${se.lagSource}), p95 ${f1(p95(rowsIn(est, tInit(est) + 4000)))}px | 촬영 시각 있음 → ${sc.lagMs}ms (${sc.lagSource}), 검증 추정 ${sc.lagEstimated}ms`);
    assert.equal(se.lagSource, 'estimated');
    assert.ok(se.lagMs >= 70 && se.lagMs <= 110, `추정 ${se.lagMs}`);
    assert.equal(sc.lagSource, 'capture');
    assert.ok(Math.abs(sc.lagMs - 90) < 1);
  }
});

// 떨림 = 오차에서 ±125ms 이동 평균을 뺀 나머지의 RMS. 지시서 기준(50% 이하)은 그리는 중(리사주, 초당 수백 px)에 잰다.
// 가만히 있을 때는 카메라 단독(One Euro, 1Hz)이 늦는 대신 아주 매끄러워서 비율이 50% 근처다 — 값만 내고, 융합 자체는
// P1 정지 떨림 기준(커서 RMS ≤ 4px)보다 훨씬 작은지만 본다. 그 떨림의 절반은 자이로 잡음(σ 0.3°/s)이다.
test('떨림: 그리는 중 융합 출력의 고주파 떨림(RMS)이 카메라 단독(P2 One Euro)의 50% 이하, 가만히는 1px 이하', (t) => {
  for (const seed of SEEDS) {
    const draw = simulate({ durationMs: 8000, aim, seed, camOnly: true });
    const still = simulate({ durationMs: 6000, aim: () => [W / 2, H / 2], seed, camOnly: true });
    const rd = rowsIn(draw, tInit(draw) + 2000), rs = rowsIn(still, tInit(still) + 2000);
    const jd = jitterRms(rd), jdc = jitterRms(rd, 'cam'), js = jitterRms(rs), jsc = jitterRms(rs, 'cam');
    const camP95 = quantile(rd.filter((r) => r.cam).map((r) => Math.hypot(r.cam[0] - r.truth[0], r.cam[1] - r.truth[1])), 0.95);
    t.diagnostic(`시드 ${seed}: 그리는 중 융합 ${jd.toFixed(2)} / 카메라 단독 ${jdc.toFixed(2)}px (${(100 * jd / jdc).toFixed(0)}%), 오차 p95 ${f1(p95(rd))} / ${f1(camP95)}px | 가만히 ${js.toFixed(2)} / ${jsc.toFixed(2)}px (${(100 * js / jsc).toFixed(0)}%)`);
    assert.ok(jd <= 0.5 * jdc, `그리는 중 ${jd} / ${jdc}`);
    assert.ok(js <= 1, `가만히 ${js}`);
  }
});

test('출력 One Euro (설정 oneEuro, 기본 끔): 켜면 가만히 있을 때 떨림이 준다', () => {
  const run = (cfg) => { const s = simulate({ durationMs: 6000, aim: () => [W / 2, H / 2], seed: 1, fusion: { cfg } }); return jitterRms(rowsIn(s, tInit(s) + 2000)); };
  assert.ok(run({ oneEuro: { minCutoff: 1.2, beta: 0.03, dCutoff: 1 } }) < 0.8 * run({}));
});

test('그리는 중 제한: 누르는 동안 화면 o 변화 속도 ≤ 그림 가로 × 0.04/s, relock은 제한 없이 즉시', (t) => {
  const lim = W * FUSION_DEFAULTS.maxCorrDrawFrac;
  for (const seed of SEEDS) {
    // 4초에 자이로가 3° 뛴다 (≈ 100px, 튀는 값 문턱 154px 안): 누르는 중이라 천천히 고친다
    const sim = simulate({ durationMs: 9000, aim, seed, drawing: () => true, sampleMs: 1000 / 60, gyro: { jump: { at: 4000, yawDeg: 3 } } });
    // 화면 o의 움직임 중 보이는 것(corrPx 누적: 기준·K를 바꿀 때 p가 그대로이게 옮긴 것은 빠짐)의 속도
    let vmax = 0;
    const rs = rowsIn(sim, tInit(sim) + 100);
    for (let i = 1; i < rs.length; i++) {
      const a = rs[i - 1].read.corrPx, b = rs[i].read.corrPx;
      vmax = Math.max(vmax, Math.hypot(b[0] - a[0], b[1] - a[1]) / ((rs[i].t - rs[i - 1].t) / 1000));
    }
    const eAt = (from, to) => quantile(errors(rowsIn(sim, from, to)), 0.5);
    // 떼면 제한이 풀린다: 같은 사건을 누르지 않고
    const free = simulate({ durationMs: 9000, aim, seed, gyro: { jump: { at: 4000, yawDeg: 3 } } });
    t.diagnostic(`시드 ${seed}: o 속도 최대 ${vmax.toFixed(1)}px/s (상한 ${lim}) | 사건 뒤 오차 중앙값 0.5~1초 ${f1(eAt(4500, 5000))}px, 2~3초 ${f1(eAt(6000, 7000))}px | 누르지 않으면 0.5~1초 ${f1(quantile(errors(rowsIn(free, 4500, 5000)), 0.5))}px`);
    assert.ok(vmax <= lim * 1.001, `o 속도 ${vmax}`);
    assert.ok(eAt(4500, 5000) > 30, '누르는 중에는 천천히 고친다');
    assert.ok(eAt(7000, 9000) < 8, '결국 맞춘다');
    assert.ok(quantile(errors(rowsIn(free, 4500, 5000)), 0.5) < 15, '누르지 않으면 바로 맞춘다');
  }
  // relock (300px)은 누르는 중에도 한 번에 옮기고 relock 사건을 낸다 (phone.js가 획을 끝낸다)
  const sim = simulate({ durationMs: 7000, aim, seed: 1, drawing: () => true, gyro: { jump: { at: 4000, yawDeg: 8.9 } } });
  const ev = sim.events.find((e) => e.type === 'relock');
  assert.ok(ev, 'relock 사건');
  const i = sim.rows.findIndex((r) => r.t >= ev.t);
  const err = (r) => Math.hypot(r.fused[0] - r.truth[0], r.fused[1] - r.truth[1]);
  t.diagnostic(`relock (누르는 중): 바로 전 오차 ${f1(err(sim.rows[i - 1]))}px → 바로 뒤 ${f1(err(sim.rows[i]))}px (사건 jumpPx ${ev.jumpPx})`);
  assert.ok(err(sim.rows[i - 1]) > 250 && err(sim.rows[i]) < 20, '한 번에 맞춘다');
});

test('상태 기계: 300ms / 1.5초 / 10초 경계, FALLBACK에서 2초 간격 재시도, 잡히면 LOCKED', (t) => {
  // 3초부터 22초까지 프레임은 처리하지만 표식을 못 찾는다
  const sim = simulate({ durationMs: 24000, aim, seed: 1, sampleMs: 5, cam: { fail: [[3000, 22000]] } });
  const lastOk = sim.camResults.filter((c) => c.tc < 3000 && c.how === 'accept').pop();
  const tA = lastOk.tArrive - sim.T0;
  // 상태가 바뀐 사건 시각 (자이로 샘플 간격 16.7ms 안에 알아챈다)
  const change = (to) => sim.events.find((e) => e.type === 'state' && e.to === to && e.t > tA)?.t - tA;
  const [c1, c2, c3] = [change('COAST'), change('HOLD'), change('FALLBACK')];
  t.diagnostic(`마지막 결과 도착 ${tA.toFixed(0)}ms 뒤 → COAST +${c1.toFixed(0)}, HOLD +${c2.toFixed(0)}, FALLBACK +${c3.toFixed(0)}ms`);
  for (const [v, b] of [[c1, 300], [c2, 1500], [c3, 10000]]) assert.ok(v > b && v <= b + 17, `${v} (경계 ${b})`);
  assert.deepEqual(FUSION_DEFAULTS.states, { lockedMs: 300, coastMs: 1500, holdMs: 10000, retryMs: 2000 });
  // 새 획: LOCKED·COAST는 됨, HOLD는 안 됨, FALLBACK은 가운데 1점 뒤에만
  const canAt = (dt) => sim.rows.find((r) => r.t >= tA + dt).read.canStart;
  assert.equal(canAt(1000), true);
  assert.equal(canAt(5000), false);
  assert.equal(canAt(11000), false);
  // FALLBACK 재시도: 처리한 프레임 간격 ≈ 2초
  const tries = sim.camResults.filter((c) => c.tc > tA + 10000 && c.tc < 22000).map((c) => c.tc);
  const gaps = tries.slice(1).map((v, i) => v - tries[i]);
  t.diagnostic(`FALLBACK 재시도 간격 ${gaps.map((g) => g.toFixed(0)).join(', ')}ms`);
  assert.ok(gaps.length >= 2 && gaps.every((g) => g >= 1999.9 && g < 2100), gaps.join(','));
  // 22초 뒤 잡히면 LOCKED
  const back = sim.camResults.find((c) => c.tc >= 22000 && c.res.ok);
  assert.ok(back && (back.how === 'accept' || back.how === 'relock'), back?.how);
  assert.equal(sim.rows.find((r) => r.t >= back.tArrive - sim.T0 + 20).state, 'LOCKED');
  const st = sim.fusion.stats.stateMs;
  t.diagnostic(`상태 시간 ${JSON.stringify(st)}`);
  assert.ok(st.locked > 0 && st.coast > 1000 && st.hold > 8000 && st.fallback > 7000);
});

test('상태 기계: 카메라가 10초 동안 못 찾으면 SEARCH → FALLBACK, 가운데 1점으로 자이로 단독 시작', () => {
  const sim = simulate({ durationMs: 11000, aim: () => [W / 2, H / 2], seed: 1, cam: { gaps: [[0, Infinity]] } });
  assert.equal(sim.rows.find((r) => r.t >= 9900).state, 'SEARCH');
  assert.equal(sim.rows.find((r) => r.t >= 10100).state, 'FALLBACK');
  const f = sim.fusion, now = sim.T0 + 11000;
  assert.equal(f.read(now).canStart, false);
  assert.equal(f.recenter(now), true);
  const r = f.read(now);
  assert.equal(r.canStart, true);
  assert.ok(Math.abs(r.rawX - 0.5) < 1e-6 && Math.abs(r.rawY - 0.5) < 1e-6, '가운데');
  assert.equal(r.q, FUSION_DEFAULTS.q.fallback);
});

test('상태 기계: 처리가 느리면(중앙값 > 100ms) FALLBACK, q는 LOCKED = 카메라 q, COAST = 0.7 × 카메라 q', () => {
  const slow = simulate({ durationMs: 3000, aim, seed: 1, cam: { ms: 150 } });
  assert.equal(slow.fusion.stats.slow, true);
  assert.equal(slow.rows.at(-1).state, 'FALLBACK');
  const sim = simulate({ durationMs: 5000, aim, seed: 1, cam: { q: 0.8, gaps: [[4000, Infinity]] } });
  assert.equal(sim.rows.find((r) => r.t >= 3500).read.q, 0.8);
  const coast = sim.rows.find((r) => r.t >= 4600);
  assert.equal(coast.state, 'COAST');
  assert.equal(coast.read.q, 0.56);
});

test('카메라 처리 간격: 융합 중 초당 camHz(12)', () => {
  const sim = simulate({ durationMs: 6000, aim, seed: 1, cam: { fps: 30 } });
  const n = sim.camResults.filter((c) => c.tc >= 1000 && c.tc < 5000).length;
  assert.ok(n >= 46 && n <= 50, `4초 동안 ${n}개`);
});

test('축: aimAxis back에서 카메라 축 둘레로 30° 기울여도(고정·그리는 중 바뀜) 오른쪽·위쪽이 맞는다', (t) => {
  for (const [name, roll] of [['30° 고정', () => 30], ['0→30° 바뀜', (tt) => 30 * ramp(tt, 3000, 6000)], ['−30° 고정', () => -30]]) {
    const sim = simulate({ durationMs: 8000, aim, seed: 1, roll });
    const e = p95(rowsIn(sim, tInit(sim) + 2000));
    t.diagnostic(`${name}: p95 ${f1(e)}px`);
    assert.ok(e <= 8, `${name} p95 ${e}`);
  }
  // 오른쪽을 겨누면 x가 커지고, 위를 겨누면 y가 작아진다 (roll 30°)
  const sim = simulate({ durationMs: 6000, aim: (tt) => (tt < 3000 ? [W / 2, H / 2] : [W / 2 + 400, H / 2 - 200]), seed: 2, roll: () => 30 });
  const a = sim.rows.find((r) => r.t >= 2900).fused, b = sim.rows.at(-1).fused;
  assert.ok(b[0] - a[0] > 350 && a[1] - b[1] > 150, `${a} → ${b}`);
});

test('reset: 처음 상태로 돌아간다', () => {
  const f = createFusionCore({ W, H });
  f.pushGyro(1000, [0, 1, 0]);
  f.recenter(1000);
  assert.equal(f.ready, true);
  f.reset();
  assert.equal(f.ready, false);
  assert.equal(f.state, 'SEARCH');
  assert.equal(f.read(2000).ready, false);
});
