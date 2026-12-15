// 실제 녹화 시험 (P2 AB-4, 계획서 P2-5): test/fixtures/cam/의 ?debug=cam 녹화(<이름>.gray(.gz) + <이름>.json)를
// 폰과 같은 코어로 돌려 보정 점 9개로 정확도를 잰다 (방법은 scripts/cam-eval.mjs 머리말).
// 기준: 띠가 하나 이상 보이는 프레임에서 인식률 ≥ 95%, 보정 점 오차 중앙값 ≤ 6px, p95 ≤ 15px. 메타데이터 "criteria": false면 표만.
// 녹화 파일은 저장소에 없다 (P2 Q3). 없으면 이유를 적고 건너뛴다.
// 평가 경로 자체는 합성 녹화(폰과 같은 파일 형식)로 매번 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { config } from '../server/config.js';
import { packGray, recordMeta } from '../public/phone/camrec.js';
import { createCamTracker } from '../public/phone/camtrack-core.js';
import { listRecordings, loadRecording, evaluateRecording, bandLooksVisible, formatSummary, FIXTURE_DIR, CRITERIA } from '../scripts/cam-eval.mjs';
import { renderStage, cameraPose, renderFrame, seededRandom, gauss, uniform } from './helpers/synth-cam.js';

const { stage, paint } = config;

/** 합성 녹화: 표식이 안 보이는 프레임(폰을 딴 데로) 4장 + 손떨림 정도로 흔들리는 자세 8장, 짧은 변 480 세로 */
function writeSynthRecording(dir, name) {
  const rnd = seededRandom(77);
  const img = renderStage({ stage, paint, markers: config.markers, dots: config.calibDots.points, rnd: seededRandom(5) });
  const frames = [];
  let w = 0, h = 0;
  for (let k = 0; k < 4; k++) frames.push(null); // 크기를 안 뒤 채운다
  for (let k = 0; k < 8; k++) {
    const pose = cameraPose({ stage, paint, widthM: config.physicalWidthM, d: 3.5 + uniform(rnd, -0.1, 0.1), yaw: 12 + uniform(rnd, -2, 2), pitch: -6 + uniform(rnd, -2, 2), roll: uniform(rnd, -3, 3), aim: [0.45 + uniform(rnd, -0.02, 0.02), 0.5], short: 480 });
    w = pose.w; h = pose.h;
    frames.push(renderFrame(img, stage, pose, { blur: 0.9, noise: 2, black: 0.15, rnd: seededRandom(900 + k) }));
  }
  for (let k = 0; k < 4; k++) {
    const g = new Uint8Array(w * h);
    for (let i = 0; i < g.length; i++) g[i] = Math.max(0, Math.min(255, Math.round(60 + 3 * gauss(rnd))));
    frames[k] = g;
  }
  const fps = config.cam.recFps;
  const times = frames.map((_, i) => Math.round((i * 1000) / fps));
  const parts = packGray({ w, h, frames, times, fps });
  fs.writeFileSync(path.join(dir, `${name}.gray.gz`), zlib.gzipSync(Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength)))));
  const meta = recordMeta({ name, w, h, fps, frames: frames.length, ua: 'synthetic', lens: 'synthetic', procShort: 480, cfg: config, note: '합성: 3.5m, 오른쪽 12°, 4장은 딴 데', gzip: true, times });
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(meta));
}

test('평가 경로: 합성 녹화(.gray.gz + .json)를 읽어 띠 보임 추정·인식률·보정 점 오차를 낸다', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-camfix-'));
  try {
    writeSynthRecording(dir, 'synthetic_3.5m_12deg');
    fs.writeFileSync(path.join(dir, 'lonely.json'), '{}'); // 짝 파일 없음
    const recs = listRecordings(dir);
    assert.deepEqual(recs.map((r) => [r.name, r.error ?? null]), [['lonely', '짝 파일(.gray 또는 .gray.gz) 없음'], ['synthetic_3.5m_12deg', null]]);
    const { summary: s, frames } = evaluateRecording(loadRecording(recs[1]), { frames: true });
    t.diagnostic(formatSummary(s));
    assert.equal(s.frames, 12);
    assert.equal(s.visible, 8, '딴 데를 찍은 4장은 띠 보임에서 빠진다');
    assert.deepEqual(frames.slice(0, 4).map((f) => f.visible), [null, null, null, null]);
    assert.equal(s.rate, 1);
    assert.ok(s.dots >= 8 * 5, `잰 보정 점 ${s.dots}개`);
    assert.ok(s.errMedian <= 1.5 && s.errP95 <= 3, `오차 중앙값 ${s.errMedian} p95 ${s.errP95}`);
    assert.ok(s.pass && s.criteria);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('띠 보임 추정: 표식 자리에 검은 테두리·흰 여백 대비가 있으면 보임, 띠를 다 가리거나 딴 데를 찍으면 안 보임', () => {
  const pose = cameraPose({ stage, paint, widthM: config.physicalWidthM, d: 3.5, yaw: 10, aim: [0.5, 0.5], short: 480 });
  const shot = (o) => renderFrame(renderStage({ stage, paint, markers: config.markers, rnd: seededRandom(3), ...o }), stage, pose, { blur: 1, noise: 2, rnd: seededRandom(4) });
  assert.equal(bandLooksVisible(shot({}), pose.w, pose.h, pose.H, config.markers), true);
  // 흐림이 커서 코어는 못 읽어도 띠는 보이는 프레임 (분모에 들어가야 함)
  const blurry = renderFrame(renderStage({ stage, paint, markers: config.markers, rnd: seededRandom(3) }), stage, pose, { blur: 2.5, noise: 3, rnd: seededRandom(4) });
  const r = createCamTracker({ markers: config.markers, paint, cam: config.cam }).process({ data: blurry, width: pose.w, height: pose.h });
  assert.equal(r.ok, false, '이 흐림에서는 코어가 못 읽는다 (시험 전제)');
  assert.equal(bandLooksVisible(blurry, pose.w, pose.h, pose.H, config.markers), true);
  assert.equal(bandLooksVisible(shot({ occlusion: 1 }), pose.w, pose.h, pose.H, config.markers), false, '사람이 띠를 다 가림');
  assert.equal(bandLooksVisible(new Uint8Array(pose.w * pose.h).fill(60), pose.w, pose.h, pose.H, config.markers), false, '딴 데를 찍음');
});

const recs = listRecordings(FIXTURE_DIR);
if (!recs.length) {
  test('실제 녹화 (계획서 P2-5)', { skip: 'test/fixtures/cam/에 녹화가 없음 — ?debug=cam "10초 녹화" 파일을 넣으면 돈다 (docs/카메라_녹화_방법.md). 녹화는 저장소에 넣지 않는다 (Q3)' }, () => {});
}
for (const r of recs) {
  test(`실제 녹화 ${r.name}: 인식률 ≥ ${CRITERIA.rate * 100}%, 보정 점 오차 중앙값 ≤ ${CRITERIA.median}px, p95 ≤ ${CRITERIA.p95}px`, (t) => {
    assert.ok(!r.error, r.error);
    const { summary: s } = evaluateRecording(loadRecording(r));
    t.diagnostic(formatSummary(s));
    if (!s.criteria) return; // 표만 (손에 들고 흔들기 등)
    assert.deepEqual(s.failures, []);
  });
}
