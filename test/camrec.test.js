// 카메라 녹화 파일·디버그 계산 (P2 Z): public/phone/camrec.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../server/config.js';
import { packGray, unpackGray, recordMeta, safeName, rowMeans, bandingStats, fovFromH, markerPxTable } from '../public/phone/camrec.js';
import { renderStage, cameraPose, renderFrame, seededRandom } from './helpers/synth-cam.js';

const { stage, paint, markers } = config;
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

test('녹화 파일: 헤더(JSON 길이 + JSON) + 프레임 연속, 되읽으면 같다', () => {
  const frames = [new Uint8Array(12).fill(7), Uint8Array.from({ length: 12 }, (_, i) => i)];
  const bytes = concat(packGray({ w: 4, h: 3, frames, times: [0, 167], fps: 6 }));
  const n = new DataView(bytes.buffer).getUint32(0, true);
  assert.equal(bytes.length, 4 + n + 24);
  const { header, frames: back } = unpackGray(bytes);
  assert.deepEqual(header, { v: 1, w: 4, h: 3, frames: 2, fps: 6, t: [0, 167] });
  assert.deepEqual([...back[1]], [...frames[1]]);
  assert.throws(() => packGray({ w: 4, h: 3, frames: [new Uint8Array(11)] }), /프레임 크기/);
  assert.throws(() => unpackGray(bytes.subarray(0, bytes.length - 12)), /프레임 수/);
});

test('녹화 메타데이터: 작업 지시의 필드(UA 120자, 보정 점 9개 등)와 파일 이름', () => {
  const m = recordMeta({ name: 'x', w: 480, h: 853, fps: 6, frames: 60, ua: 'U'.repeat(200), lens: 'Back Camera', procShort: 480, cfg: config, note: '4m 정면', gzip: true });
  for (const k of ['w', 'h', 'fps', 'frames', 'device', 'lens', 'procShort', 'markers', 'paint', 'calibDots', 'note']) assert.ok(k in m, k);
  assert.equal(m.device.length, 120);
  assert.equal(m.calibDots.length, 9);
  assert.equal(m.file, 'x.gray.gz');
  assert.deepEqual(m.markers, config.markers);
  assert.equal(safeName('iPhone 12 / 4m 30°'), 'iPhone_12_4m_30');
  assert.equal(safeName('  '), 'cam');
});

test('줄무늬 검사: 그림·표식이 있어도 줄무늬가 없으면 작고, 사인 줄무늬는 크기와 주기를 맞춘다', () => {
  const img = renderStage({ stage, paint, markers, rnd: seededRandom(3) });
  const cam = cameraPose({ stage, paint, d: 2.6, yaw: 5, pitch: 2, roll: 3, aim: [0.42, 0.55], short: 480 });
  const run = (banding, phaseStep) => bandingStats(
    [0, 1, 2, 3, 4, 5].map((i) => rowMeans(renderFrame(img, stage, cam, { blur: 1, noise: 2, banding, bandPeriod: 40, bandPhase: i * phaseStep, rnd: seededRandom(9 + i) }), cam.w, cam.h)),
    { warn: config.cam.bandingWarn },
  );
  const none = run(0, 0);
  assert.ok(none.ratio < 0.02, `줄무늬 없음 ${none.ratio}`);
  assert.equal(none.warn, false);
  assert.ok(none.rawRatio > 0.2, '행 그대로의 비율은 그림·표식 때문에 크다 (그래서 주기 성분을 쓴다)');
  for (const phaseStep of [0, 0.9]) { // 멈춘 줄무늬, 흐르는 줄무늬
    const b = run(0.08, phaseStep); // 진폭 8% → (최대 − 최소)/평균 ≈ 16%
    assert.ok(b.ratio > 0.13 && b.ratio < 0.17, `ratio ${b.ratio}`);
    assert.ok(Math.abs(b.periodPx - 40) <= 2, `주기 ${b.periodPx}`);
    assert.equal(b.warn, true);
  }
  assert.ok(run(0.08, 0.9).moving > 0.12, '흐르는 성분');
});

test('시야각 측정: H와 벽까지 수직 거리로 짧은 변 시야각을 찾는다 (비스듬해도)', () => {
  for (const [d, yaw, pitch, roll, fov] of [[3, 0, 0, 0, 50], [2, 0, 0, 0, 30], [3, 20, 5, 8, 50], [4, -30, -12, 15, 55], [2.5, 35, 20, -15, 68]]) {
    const cam = cameraPose({ stage, paint, d, yaw, pitch, roll, aim: [0.4, 0.5], fovShort: fov });
    const perp = d * Math.cos((yaw * Math.PI) / 180) * Math.cos((pitch * Math.PI) / 180); // cameraPose의 d는 광축 방향 거리
    const r = fovFromH(cam.H, cam.w, cam.h, { stageW: stage.w, widthM: 3, distanceM: perp });
    assert.ok(r, `${[d, yaw, pitch, roll]}`);
    assert.ok(Math.abs(r.shortDeg - fov) <= 0.2, `${[d, yaw, pitch, roll]}: ${r.shortDeg} ≠ ${fov}`);
    assert.ok(Math.abs(r.fShortPx - cam.f) <= 1);
  }
  const front = fovFromH(cameraPose({ stage, paint, d: 2, aim: [0.5, 0.5] }).H, 480, 853, { stageW: 1920, widthM: 3, distanceM: 2 });
  assert.deepEqual(front.center, [960, 540]);
  assert.ok(front.left[0] < 960 && front.right[0] > 960);
  assert.equal(fovFromH(null, 480, 853, { stageW: 1920, widthM: 3, distanceM: 2 }), null);
});

test('표식px 표 (Y-5): 처리 짧은 변 × 표식 크기 / (2 × 거리 × tan(시야각/2))', () => {
  const rows = markerPxTable({ procShort: 480, fovDeg: 50, widthM: 3 });
  assert.deepEqual(rows.map((r) => r.distanceM), [2, 3, 4, 5, 6]);
  const expect = (480 * ((112 / 1920) * 3)) / (2 * 2 * Math.tan((25 * Math.PI) / 180));
  assert.ok(Math.abs(rows[0].markerPx - expect) < 0.06);
  assert.equal(rows[0].cellPx, Math.round((expect / 8) * 10) / 10);
  const wide = markerPxTable({ procShort: 720, fovDeg: 50, widthM: 4 });
  assert.ok(Math.abs(wide[4].markerPx - rows[4].markerPx * 1.5 * (4 / 3)) < 0.1);
});
