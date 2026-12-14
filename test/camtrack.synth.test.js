// 카메라 추적 핵심 (P2 Y·AB): 합성 프레임으로 인식률·조준 오차를 잰다 (시드 고정 = 매번 같은 결과).
// 통과 기준 (깨끗한 장면 2~4m): 인식률 ≥ 98%, 조준 오차 중앙값 ≤ 3px, p95 ≤ 8px (그림 영역 px, 1920×800 기준).
// 어려운 장면(5~6m, 줄무늬 25%, 검은 수준 0.3, 가림 50%)과 Q4(112/14 대 120/10)는 표만 낸다 (t.diagnostic).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, markerLayout } from '../server/config.js';
import { createCamTracker, CAM_DEFAULTS, quantile } from '../public/phone/camtrack-core.js';
import { renderStage, cameraPose, renderFrame, randomScene, seededRandom, uniform, aimErrorPx } from './helpers/synth-cam.js';
import { markerSvg, parseMarkerSvg } from '../public/display/markers.js';

const { stage, paint, markers, band } = config;

/** 장면 N개를 만들어 처리하고 요약 */
function run({ preset, N, seed, short = 480, markersCfg = markers, stageOpts = {}, sceneOver = null, cam = {} }) {
  const rnd = seededRandom(seed);
  const stages = [0, 1, 2].map((k) => renderStage({ stage, paint, markers: markersCfg, rnd: seededRandom(seed * 10 + k), ...stageOpts }));
  const tracker = createCamTracker({ markers: markersCfg, paint, cam });
  let ok = 0;
  const errs = [], ms = [], reasons = {};
  let nMarkers = 0;
  for (let i = 0; i < N; i++) {
    const sc = randomScene(rnd, preset);
    if (sceneOver) sceneOver(sc, rnd);
    const st = sc.occlusion > 0 ? renderStage({ stage, paint, markers: markersCfg, rnd: seededRandom(seed * 1000 + i), occlusion: sc.occlusion, ...stageOpts }) : stages[i % 3];
    const pose = cameraPose({ stage, paint, ...sc.pose, short });
    const g = renderFrame(st, stage, pose, { ...sc.quality, rnd: seededRandom(seed * 7919 + i) });
    const r = tracker.process({ data: g, width: pose.w, height: pose.h });
    ms.push(r.ms);
    nMarkers += r.ids.length;
    if (r.ok) { ok++; errs.push(aimErrorPx(r, pose.truth, paint)); } else reasons[r.reason] = (reasons[r.reason] || 0) + 1;
  }
  const f = (v, k = 2) => (v == null ? '–' : v.toFixed(k));
  return {
    rate: ok / N, median: quantile(errs, 0.5), p95: quantile(errs, 0.95), max: errs.length ? Math.max(...errs) : null,
    msMedian: quantile(ms, 0.5), msP90: quantile(ms, 0.9), markers: nMarkers / N, reasons,
    line: `인식 ${(100 * ok / N).toFixed(0)}% · 오차 중앙값 ${f(quantile(errs, 0.5))} p95 ${f(quantile(errs, 0.95))} 최대 ${f(errs.length ? Math.max(...errs) : null, 1)}px · 표식 ${(nMarkers / N).toFixed(1)}개/프레임 · 처리 ${f(quantile(ms, 0.5), 1)}/${f(quantile(ms, 0.9), 1)}ms (중앙값/p90, 이 PC) · 실패 ${JSON.stringify(reasons)}`,
  };
}

test('camtrack-core 기본 수치 = server/config.js cam (같은 이름의 값)', () => {
  for (const [k, v] of Object.entries(CAM_DEFAULTS)) assert.deepEqual(config.cam[k], v, k);
});

test('깨끗한 장면 (2~4m, 흐림 0.5~1.2px, 잡음 ≤ 2): 인식률 ≥ 98%, 조준 오차 중앙값 ≤ 3px, p95 ≤ 8px', (t) => {
  const r = run({ preset: 'clean', N: 60, seed: 11 });
  t.diagnostic(`깨끗한 장면 60프레임 (짧은 변 480): ${r.line}`);
  assert.ok(r.rate >= 0.98, `인식률 ${r.rate}`);
  assert.ok(r.median <= 3, `중앙값 ${r.median}`);
  assert.ok(r.p95 <= 8, `p95 ${r.p95}`);
});

test('어려운 장면 (5~6m, 줄무늬 25%, 검은 수준 0.3, 가림 50%, 흐림 1~3px, 잡음 2~6): 표만 (짧은 변 480·720)', (t) => {
  for (const short of [480, 720]) {
    const r = run({ preset: 'hard', N: 16, seed: 23, short });
    t.diagnostic(`어려운 장면 16프레임 (짧은 변 ${short}): ${r.line}`);
    // 받아들인 프레임은 크게 틀리지 않는다 (불확실하면 버리므로)
    if (r.max != null) assert.ok(r.max < 40, `받아들인 프레임의 최대 오차 ${r.max}`);
  }
});

test('Q4 비교 (4~5m, 띠에 닿는 어두운 획 위·아래 8개): 112/14 대 120/10, 표만', (t) => {
  const variants = {
    '112/14': markers,
    '120/10': { ...markers, size: 120, quiet: 10, layout: markerLayout({ stage, paint, band, size: 120, quiet: 10, minGap: 20, top: 8, bottom: 6 }) },
  };
  for (const [name, m] of Object.entries(variants)) {
    const r = run({
      preset: 'any', N: 16, seed: 31, markersCfg: m, stageOpts: { darkTouch: 8, strokes: 14 },
      sceneOver: (sc, rnd) => { sc.pose.d = uniform(rnd, 4, 5); Object.assign(sc.quality, { blur: uniform(rnd, 0.8, 1.5), noise: uniform(rnd, 1, 4), black: uniform(rnd, 0.15, 0.25), banding: uniform(rnd, 0, 0.15) }); },
    });
    t.diagnostic(`Q4 ${name}: ${r.line}`);
  }
});

/** 무대에 표식 하나를 (x, y)에 더 그린다 */
function drawMarker(img, id, x, y, { size = markers.size, quiet = markers.quiet } = {}) {
  const p = parseMarkerSvg(markerSvg(id, { size, quiet }), { size, quiet });
  for (const r of p.rects) {
    const v = r.fill === '#000' ? 0 : 1;
    for (let yy = y - quiet + r.y; yy < y - quiet + r.y + r.h; yy++) img.fill(v, yy * stage.w + x - quiet + r.x, yy * stage.w + x - quiet + r.x + r.w);
  }
}

test('배치에 없는 ID(100)와 한 프레임에 두 번 나온 ID(3)는 버리고, 나머지로 조준점을 낸다', () => {
  const img = renderStage({ stage, paint, markers, strokes: 0, darkTouch: 0, rnd: seededRandom(5) });
  drawMarker(img, 100, 700, 400); // 사전에는 있지만 배치에 없음
  drawMarker(img, 3, 1100, 500); // 3번이 하나 더
  const pose = cameraPose({ stage, paint, d: 3, yaw: 5, pitch: -3, roll: 2, aim: [0.5, 0.5] });
  const g = renderFrame(img, stage, pose, { blur: 0.8, noise: 1, rnd: seededRandom(6) });
  const r = createCamTracker({ markers, paint }).process({ data: g, width: pose.w, height: pose.h }, { debug: true });
  assert.equal(r.ok, true, r.reason);
  assert.ok(!r.ids.includes(3) && !r.ids.includes(100), `쓴 표식 ${r.ids}`);
  const why = Object.fromEntries(r.debug.rejected.map((m) => [m.id, m.why]));
  assert.equal(why[100], 'unknown');
  assert.equal(why[3], 'dup');
  assert.equal(r.debug.rejected.filter((m) => m.id === 3).length, 2, '3번 두 개 모두 버림');
  assert.ok(aimErrorPx(r, pose.truth, paint) < 3);
});

test('표식이 하나만 보이면 solve4로 푼다 (RMS 0), 가까이에서 오차가 작다', () => {
  const one = { ...markers, layout: markers.layout.filter(([id]) => id === 0) };
  const img = renderStage({ stage, paint, markers: one, strokes: 0, darkTouch: 0, rnd: seededRandom(7) });
  const pose = cameraPose({ stage, paint, d: 1.2, yaw: 3, pitch: 2, roll: 0, aim: [0.06, 0.04] });
  const g = renderFrame(img, stage, pose, { blur: 0.7, noise: 1, rnd: seededRandom(8) });
  const r = createCamTracker({ markers, paint }).process({ data: g, width: pose.w, height: pose.h });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.ids, [0]);
  assert.equal(r.rms, 0);
  assert.ok(r.aimStd != null && r.aimStd < 10, `aimStd ${r.aimStd}`);
  assert.ok(aimErrorPx(r, pose.truth, paint) < 5, `오차 ${aimErrorPx(r, pose.truth, paint)}`);
});

test('표식 하나로 멀리 외삽하면(작은 표식, 먼 조준점) 불확실하다고 버린다', () => {
  const one = { ...markers, layout: markers.layout.filter(([id]) => id === 0) };
  const img = renderStage({ stage, paint, markers: one, strokes: 0, darkTouch: 0, rnd: seededRandom(7) });
  const pose = cameraPose({ stage, paint, d: 4.5, yaw: 0, pitch: 0, roll: 0, aim: [0.3, 0.6] });
  const g = renderFrame(img, stage, pose, { blur: 0.8, noise: 1, rnd: seededRandom(9) });
  const r = createCamTracker({ markers, paint }).process({ data: g, width: pose.w, height: pose.h });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'uncertain');
});

test('maxHamming: 비트 하나가 틀린 표식은 기본(0)이면 버리고, 1이면 받는다', () => {
  const img = renderStage({ stage, paint, markers, strokes: 0, darkTouch: 0, rnd: seededRandom(12) });
  // 5번 표식의 (2, 3)번 데이터 칸을 뒤집는다 (칸 14px, 데이터는 테두리 다음 칸부터)
  const [, x5, y5] = markers.layout.find(([id]) => id === 5);
  const cx = x5 + 14 * 3, cy = y5 + 14 * 4;
  const v = img[(cy + 7) * stage.w + cx + 7] > 0.5 ? 0 : 1;
  for (let yy = cy; yy < cy + 14; yy++) img.fill(v, yy * stage.w + cx, yy * stage.w + cx + 14);
  const pose = cameraPose({ stage, paint, d: 2.2, yaw: 0, pitch: 0, roll: 0, aim: [0.62, 0.3] });
  const g = renderFrame(img, stage, pose, { blur: 0.6, noise: 0.5, rnd: seededRandom(13) });
  const r0 = createCamTracker({ markers, paint }).process({ data: g, width: pose.w, height: pose.h });
  const r1 = createCamTracker({ markers, paint, cam: { maxHamming: 1 } }).process({ data: g, width: pose.w, height: pose.h });
  assert.equal(r0.ok, true);
  assert.ok(!r0.ids.includes(5), '기본값이면 5번을 버림');
  assert.ok(r1.ids.includes(5), 'maxHamming 1이면 5번도 씀');
});

test('ROI: 처리 시간이 roiSlowMs를 넘으면 이전 표식 영역부터 찾고, 결과는 같다', () => {
  const img = renderStage({ stage, paint, markers, rnd: seededRandom(15) });
  const pose = cameraPose({ stage, paint, d: 3, yaw: -10, pitch: 5, roll: 3, aim: [0.4, 0.55] });
  const g = renderFrame(img, stage, pose, { blur: 0.8, noise: 1, rnd: seededRandom(16) });
  const slow = createCamTracker({ markers, paint, cam: { roiSlowMs: -1 } }); // 늘 느리다고 보게
  const full = createCamTracker({ markers, paint, cam: { roi: false } });
  const out = [];
  for (let i = 0; i < 7; i++) out.push(slow.process({ data: g, width: pose.w, height: pose.h }));
  const ref = full.process({ data: g, width: pose.w, height: pose.h });
  assert.equal(out[0].roi, false, '처음엔 전체');
  assert.equal(out[6].roi, true, '다섯 프레임 뒤부터 영역');
  assert.equal(out[6].ok, true);
  assert.ok(Math.abs(out[6].x - ref.x) < 1e-3 && Math.abs(out[6].y - ref.y) < 1e-3);
  assert.ok(slow.stats().msMedian != null && slow.stats().msP90 != null);
});
