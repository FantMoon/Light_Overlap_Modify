// P4 AN: 기기 시험 (폰 ?test=device). 결과 모양·정리(사진·영상 없음), docs/기기시험.md 열 순서, 서버 저장·운영자 목록.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DOC_COLUMNS, DOC_P3_COLUMNS, uaSummary, sanitizeDeviceTest, summarizeCamSamples, markdownRow, markdownRowP3,
  devtestsCsv, percentile, sensorText, fallbackText,
} from '../public/shared/devicetest.js';
import { start, ask, until, ADMIN_PASSWORD } from './helpers.js';
import { config } from '../server/config.js';

const DOC = fs.readFileSync(new URL('../docs/기기시험.md', import.meta.url), 'utf8');
/** 표 머리 줄들 (| 기종 | … |) → 칸 목록 */
const headers = DOC.split(/\r?\n/).filter((l) => l.startsWith('| 기종 |')).map((l) => l.slice(1, -1).split('|').map((c) => c.trim()));
/** 마크다운 행 → 칸 (\| 는 칸 안의 글자) */
const cells = (row) => row.slice(2, -2).split(/(?<!\\) \| /).map((c) => c.replace(/\\\|/g, '|'));

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1';
const SAMSUNG = 'Mozilla/5.0 (Linux; Android 13; SM-A546N) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-S911N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const KAKAO = 'Mozilla/5.0 (Linux; Android 12; SM-G973N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0 Mobile Safari/537.36 KAKAOTALK 10.4.5';

/** 폰이 보내는 결과 하나 (T1, 표식 보임) */
const sample = (over = {}) => ({
  deviceName: '갤럭시 A54 (민수 폰)',
  ua: SAMSUNG,
  lang: 'ko-KR',
  camMode: 'auto',
  oneTap: true,
  durationMs: 14320,
  sensor: { ok: true, failReason: null, hz: 61.8, noiseDegS: 0.72, gravity: 9.79, unit: 'deg', unitSource: 'motion', sign: -1, signSource: 'orientation', permission: true },
  cam: {
    opened: true, error: null, lens: 'camera2 0, facing back', lensCandidates: 3, facing: 'environment', videoW: 1280, videoH: 720,
    videoOrientation: 'landscape', screenOrientation: 'portrait-primary', worker: true, rvfc: true, measureMs: 10000,
    frames: 182, fps: 18.2, msMedian: 31.4, msP90: 44.9, procAuto: true, procStart: 480, procEnd: 640, procChanges: 1,
    okFrames: 150, okRatio: 0.824, markersSeen: true, lagSource: 'capture', lagMsMedian: 52.3,
  },
  tier: { tier: 'T1', engine: 'fused', reasons: ['cam:31.4ms', 'gyro:ok'], camMs: 31.4, camFrames: 10, ms: 2140 },
  clock: { synced: true, offsetMs: -1234, rttMs: 38 },
  ...over,
});

test('DOC_COLUMNS·DOC_P3_COLUMNS = docs/기기시험.md 두 결과 표의 머리 (열 순서 그대로)', () => {
  assert.equal(headers.length, 2, '기기시험.md에 결과 표가 두 개');
  assert.deepEqual(DOC_COLUMNS, headers[0]);
  assert.deepEqual(DOC_P3_COLUMNS, headers[1]);
});

test('markdownRow: 열 수·순서가 결과 표와 같고, 재지 않는 칸은 ?', () => {
  const rec = { t: Date.UTC(2026, 11, 15, 7, 5), date: '2026-12-15 16:05', id: 'abc', ...sanitizeDeviceTest(sample()) };
  const c = cells(markdownRow(rec));
  assert.equal(c.length, DOC_COLUMNS.length);
  const col = (name) => c[DOC_COLUMNS.indexOf(name)];
  assert.equal(col('기종'), '갤럭시 A54 (민수 폰)');
  assert.equal(col('OS·브라우저'), '안드로이드 13 · 삼성인터넷');
  assert.equal(col('날짜'), '2026-12-15 16:05');
  assert.equal(col('센서 점검 (Hz / 잡음 °/s / 단위 / 부호)'), '61.8 / 0.72 / deg / −');
  assert.equal(col('폴백 결과'), '없음');
  for (const k of ['정지 1분 흐름 (px)', '과녁 3m aim / gyro (%)', '과녁 5m aim / gyro (%)', '보정 시간 (2점 / 빨리, 초)']) assert.equal(col(k), '?', k);
  assert.equal(col('카메라 (인식 ms 중앙값 / 초당 처리 / 선택된 렌즈)'), '31.4 / 18.2 / camera2 0, facing back');
  const note = col('비고');
  for (const s of ['T1 fused', 'p90 44.9ms', '해상도 480→640 자동', '렌즈 후보 3', '영상 1280×720', '인식 82%', '워커 예', 'lag capture', '왕복 38ms']) assert.ok(note.includes(s), s);

  const p3 = cells(markdownRowP3(rec));
  assert.equal(p3.length, DOC_P3_COLUMNS.length);
  const c3 = (name) => p3[DOC_P3_COLUMNS.indexOf(name)];
  assert.equal(c3('등급 (판단 근거, 카메라 ms)'), 'T1 fused (cam:31.4ms, gyro:ok; 카메라 31.4ms)');
  assert.equal(c3('자세'), '사진 (뒷면)');
  assert.equal(c3('탭 한 번 권한 (예/아니오)'), '예');
  assert.equal(c3('lagMs (출처)'), '? (capture)');
  assert.equal(c3('첫 LOCKED까지 (초)'), '?');
});

test('markdownRow: 센서 실패·카메라 모드 off·카메라 못 엶·칸 안의 | 처리', () => {
  const failed = sanitizeDeviceTest(sample({
    deviceName: '아이폰 8 | 테스트',
    ua: IPHONE,
    camMode: 'off',
    cam: null,
    sensor: { ok: false, failReason: 'permission', hz: 0, noiseDegS: null, gravity: null, unit: 'unknown', sign: null },
    tier: { tier: 'T3', engine: 'aim', reasons: ['cam:camMode-off', 'gyro:permission', 'aim:ok'], camMs: null },
  }));
  const c = cells(markdownRow({ ...failed, date: '2026-12-15 10:00' }));
  assert.equal(c.length, DOC_COLUMNS.length, '| 가 들어 있어도 칸 수는 그대로');
  assert.equal(c[0], '아이폰 8 | 테스트');
  assert.equal(c[1], 'iOS 17.4 · 사파리');
  assert.equal(c[3], '0 / ? / ? / ? (FAIL permission)');
  assert.equal(c[4], 'aim (FAIL permission)');
  assert.equal(c[9], '–', '카메라 모드 off면 해당 없음');
  assert.ok(c[10].includes('카메라 모드 off'));
  const noCam = sanitizeDeviceTest(sample({ cam: { opened: false, error: 'NotAllowedError' }, oneTap: false }));
  assert.equal(cells(markdownRow(noCam))[9], '못 엶 (NotAllowedError)');
  assert.equal(cells(markdownRowP3(noCam))[5], '아니오');
  assert.equal(sensorText(null), '?');
  assert.equal(fallbackText({ sensor: { ok: false, failReason: 'low-hz' }, tier: { engine: 'touch' } }), 'touch (FAIL low-hz)');
});

test('uaSummary: OS 버전과 브라우저 (기기시험.md 꼴)', () => {
  assert.deepEqual(uaSummary(IPHONE), { os: 'iOS', osVersion: '17.4', browser: '사파리', label: 'iOS 17.4 · 사파리' });
  assert.equal(uaSummary(IPHONE_CHROME).label, 'iOS 16.6 · 크롬');
  assert.equal(uaSummary(SAMSUNG).label, '안드로이드 13 · 삼성인터넷');
  assert.equal(uaSummary(ANDROID_CHROME).label, '안드로이드 14 · 크롬');
  assert.equal(uaSummary(KAKAO).label, '안드로이드 12 · 카카오톡');
  assert.equal(uaSummary('').label, '? · ?');
  assert.equal(uaSummary('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0').label, 'Windows · 엣지');
});

test('sanitizeDeviceTest: 정해진 칸만 남기고 사진·영상 같은 것은 버린다, 이름 없으면 거부', () => {
  assert.equal(sanitizeDeviceTest(null), null);
  assert.equal(sanitizeDeviceTest({ ...sample(), deviceName: '   ' }), null);
  const dirty = sample({
    photo: 'data:image/jpeg;base64,AAAA',
    face: { landmarks: [1, 2, 3] },
    cam: { ...sample().cam, frame: 'data:image/png;base64,BBBB', gray: [1, 2, 3], lens: 'x'.repeat(500) },
    sensor: { ...sample().sensor, raw: [1, 2, 3], hz: Infinity },
    tier: { ...sample().tier, reasons: Array.from({ length: 20 }, (_, i) => `r${i}`), tier: 'T9' },
  });
  const r = sanitizeDeviceTest(dirty);
  const json = JSON.stringify(r);
  assert.doesNotMatch(json, /data:image|"photo"|"face"|"gray"|"raw"|"frame"|landmarks/);
  assert.equal(r.cam.lens.length, 60);
  assert.equal(r.sensor.hz, null);
  assert.equal(r.tier.reasons.length, 8);
  assert.equal(r.tier.tier, null);
  assert.deepEqual(Object.keys(r).sort(), ['cam', 'camMode', 'clock', 'deviceName', 'durationMs', 'lang', 'oneTap', 'sensor', 'tier', 'ua', 'v'].sort());
});

test('summarizeCamSamples: 처리 ms 중앙값·p90, 초당 처리, 인식률, lagSource', () => {
  const s = Array.from({ length: 11 }, (_, i) => ({ t: i * 100, ms: 10 + i, ok: i % 2 === 0, tCaptureLocal: null, lagMs: i % 2 === 0 ? 40 + i : null }));
  const r = summarizeCamSamples(s, 1000);
  assert.equal(r.frames, 11);
  assert.equal(r.fps, 10);
  assert.equal(r.msMedian, 15);
  assert.equal(r.msP90, 19, '가장 가까운 순위: ceil(0.9×11) = 10번째');
  assert.equal(r.okFrames, 6);
  assert.equal(r.okRatio, 0.545);
  assert.equal(r.markersSeen, true);
  assert.equal(r.lagSource, 'estimated');
  assert.equal(r.lagMsMedian, 45);
  assert.equal(summarizeCamSamples([{ t: 0, ms: 5, ok: false, tCaptureLocal: 123.4 }], 1000).lagSource, 'capture');
  const none = summarizeCamSamples([], 10000);
  assert.deepEqual([none.frames, none.msMedian, none.okRatio, none.markersSeen, none.lagSource], [0, null, null, false, null]);
  assert.equal(percentile([5, 1, 3, 2, 4], 0.9), 5);
});

test('devtestsCsv: 머리 + 한 건 한 줄, 쉼표·따옴표 처리', () => {
  const csv = devtestsCsv([{ date: '2026-12-15 16:05', ...sanitizeDeviceTest(sample({ deviceName: 'A, "B"' })) }]);
  const [head, line] = csv.trim().split('\n');
  assert.ok(head.startsWith('date,device,os,os_version,browser,cam_mode,tier,engine'));
  assert.ok(line.startsWith('2026-12-15 16:05,"A, ""B""",안드로이드,13,삼성인터넷,auto,T1,fused'));
  assert.equal(head.split(',').length, 46);
});

test('서버: devtest를 data/devicetests.jsonl에 덧붙이고 운영자에게 알림, 같은 이름은 새 줄, 목록은 최신부터', async (t) => {
  const { connect, dataDir, base } = start(t);
  assert.equal((await (await fetch(`${base}/api/config`)).json()).devtest.camMeasureMs, config.devtest.camMeasureMs);
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  const pushed = [];
  admin.on('devtest', (r) => pushed.push(r));
  await until(() => admin.connected);
  const phone = connect('/phone');
  await until(() => phone.connected);

  const r1 = await ask(phone, 'devtest', sample());
  assert.equal(r1.ok, true);
  assert.match(r1.date, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  const r2 = await ask(phone, 'devtest', sample({ tier: { tier: 'T2', engine: 'cam', reasons: ['cam:40ms', 'gyro:noisy'] } }));
  assert.equal(r2.ok, true);
  assert.notEqual(r1.id, r2.id);
  assert.equal((await ask(phone, 'devtest', { ...sample(), deviceName: '' })).error, 'bad-format');
  assert.equal((await ask(phone, 'devtest', 'nope')).error, 'bad-format');

  const file = path.join(dataDir, 'devicetests.jsonl');
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map((l) => l.tier.tier), ['T1', 'T2']);
  assert.ok(lines.every((l) => Number.isFinite(l.t) && l.id && l.date && l.v === 1));
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /data:image/);

  await until(() => pushed.length === 2);
  assert.equal(pushed[1].id, r2.id);
  const list = await ask(admin, 'devtests', null);
  assert.equal(list.ok, true);
  assert.deepEqual(list.list.map((l) => l.id), [r2.id, r1.id], '최신부터');
  assert.equal(list.list.filter((l) => l.deviceName === '갤럭시 A54 (민수 폰)').length, 2, '같은 이름도 두 줄');
});

test('서버: 접속 하나당 devtest 건수 제한', async (t) => {
  const { connect } = start(t, { devtest: { ...config.devtest, maxPerSocket: 2 } });
  const phone = connect('/phone');
  await until(() => phone.connected);
  assert.equal((await ask(phone, 'devtest', sample())).ok, true);
  assert.equal((await ask(phone, 'devtest', sample())).ok, true);
  assert.equal((await ask(phone, 'devtest', sample())).error, 'too-many');
});
