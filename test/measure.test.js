// 측정(P0-2)과 P0-1 후속 정리를 서버를 실제로 켜서 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start, outcome, ask, until, DISPLAY_TOKEN } from './helpers.js';

/** 폰으로 접속해 hello → join까지 */
async function joinPhone(connect, clientId, hello = {}) {
  const phone = connect('/phone');
  await outcome(phone, 'connect');
  await ask(phone, 'hello', { clientId, ...hello });
  const st = await ask(phone, 'join', { hue: 120, source: 'random' });
  assert.equal(st.state, 'active');
  return phone;
}

test('clock: 폰·표시 화면의 clock 요청에 서버 시각(ms)으로 답한다', async (t) => {
  const { connect } = start(t);
  const phone = connect('/phone');
  await outcome(phone, 'connect');
  const before = Date.now();
  const server = await ask(phone, 'clock', before);
  assert.ok(Number.isFinite(server) && server >= before && server <= Date.now());

  const display = connect('/display', { token: DISPLAY_TOKEN });
  await outcome(display, 'config');
  const s2 = await ask(display, 'clock', Date.now());
  assert.ok(Number.isFinite(s2));
});

test('pointer.t: 손 → 서버 지연을 참여자별로 기록하고, 잘못된 t는 무시한다', async (t) => {
  const { srv, connect } = start(t);
  const phone = await joinPhone(connect, 'measure-lat-0001');
  const send = (x, extra) => phone.emit('pointer', { x, y: 0.5, down: true, src: 'touch', q: 1, ...extra });
  send(0.1, { t: Date.now() - 50 });
  send(0.2, { t: Date.now() - 80 });
  send(0.3, {}); // t 없음
  send(0.4, { t: -1 }); // 음수
  send(0.5, { t: Date.now() + 60_000 }); // 미래 (받은 시각 − t < 0)
  send(0.6, { t: Date.now() - 6000 }); // 5초 초과
  send(0.7, { t: 'abc' });
  await ask(phone, 'clock', 0); // 같은 소켓의 이벤트는 순서대로 처리되므로 앞의 pointer는 모두 처리됨
  const lat = srv.gallery.adminState().latency.server;
  assert.equal(lat.n, 2);
  assert.ok(lat.p50 >= 50 && lat.p95 >= 80 && lat.p95 < 1000, JSON.stringify(lat));
  const p = srv.gallery.participants.get('measure-lat-0001');
  assert.equal(p.pointers, 7);
  assert.deepEqual(p.src, { aim: 0, touch: 7, gyro: 0, cam: 0 }); // P2: cam 추가
});

test('pointer.t: 받아들인 t는 stroke:start / stroke:point에 실려 표시 화면으로 가고, 화면 보고는 운영자 요약에 들어간다', async (t) => {
  const { srv, connect } = start(t);
  const display = connect('/display', { token: DISPLAY_TOKEN });
  await outcome(display, 'config');
  const got = [];
  display.on('stroke:start', (s) => got.push(['start', s.t]));
  display.on('stroke:point', (s) => got.push(['point', s.t]));
  const phone = await joinPhone(connect, 'measure-lat-0002');
  const t0 = Date.now() - 20;
  phone.emit('pointer', { x: 0.1, y: 0.5, down: true, src: 'aim', t: t0 });
  phone.emit('pointer', { x: 0.2, y: 0.5, down: true, src: 'aim' });
  await until(() => got.length === 2);
  assert.deepEqual(got, [['start', t0], ['point', undefined]]);

  display.emit('latency', { p50: 40, p95: 90, n: 12 });
  await ask(display, 'clock', 0);
  assert.deepEqual(srv.gallery.adminState().latency.display, { p50: 40, p95: 90, n: 12 });
});

test('debug-check: 같은 IP에서 1분에 10번을 넘으면 11번째부터 429', async (t) => {
  const { base } = start(t);
  const hit = (headers = {}) => fetch(`${base}/api/debug-check?token=x`, { headers });
  for (let i = 1; i <= 10; i++) assert.equal((await hit()).status, 200, `${i}번째`);
  const res = await hit();
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get('retry-after')) > 0);
  assert.deepEqual(await res.json(), { ok: false, error: 'too-many-requests' });
  // 터널(같은 PC에서 들어옴)일 때는 전달 헤더의 IP별로 센다
  assert.equal((await hit({ 'x-forwarded-for': '203.0.113.7' })).status, 200);
});

test('표시 화면이 다시 접속하면 지금 커서 목록을 바로 받는다', async (t) => {
  const { connect } = start(t);
  const phone = await joinPhone(connect, 'measure-cur-0001');
  phone.emit('pointer', { x: 0.25, y: 0.75, down: false, src: 'aim' });
  await ask(phone, 'clock', 0);

  const first = connect('/display', { token: DISPLAY_TOKEN });
  const a = await outcome(first, 'cursors');
  assert.equal(a.payload.length, 1);
  first.close();
  // 커서가 바뀌지 않았어도 새로 붙은 화면은 목록을 받아야 한다 (예전에는 바뀔 때만 보내서 비어 있었다)
  const second = connect('/display', { token: DISPLAY_TOKEN });
  const b = await outcome(second, 'cursors');
  assert.deepEqual(b.payload.map((c) => [c.id, c.x, c.y]), [['measure-', 0.25, 0.75]]);
});

test('표시 화면 토큰을 정하지 않으면 data/.display-token에 저장하고 다음 실행에도 같은 토큰을 쓴다', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-token-'));
  const one = start(t, { dataDir, displayToken: '' });
  const token = one.srv.cfg.displayToken;
  assert.equal(fs.readFileSync(path.join(dataDir, '.display-token'), 'utf8').trim(), token);
  await one.srv.close();
  const two = start(t, { dataDir, displayToken: '' });
  assert.equal(two.srv.cfg.displayToken, token);
});

test('inputlog: 참여가 끝나면 data/inputlog/YYYY-MM-DD.jsonl에 올바른 필드로 1줄이 생긴다', async (t) => {
  const { srv, connect, dataDir } = start(t);
  const ua = 'Mozilla/5.0 (TestPhone) ' + 'x'.repeat(300);
  const phone = await joinPhone(connect, 'measure-log-0001', { lang: 'en', ua });
  phone.emit('pointer', { x: 0.1, y: 0.5, down: true, src: 'touch', t: Date.now() - 30 });
  phone.emit('pointer', { x: 0.2, y: 0.5, down: true, src: 'touch', t: Date.now() - 30 });
  phone.emit('pointer', { x: 0.2, y: 0.5, down: false, src: 'aim', t: Date.now() - 30 });
  const ended = outcome(phone, 'ended');
  phone.emit('finish');
  assert.equal((await ended).payload.reason, 'finished');

  const file = path.join(dataDir, 'inputlog', `${srv.store.dateKey()}.jsonl`);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const rec = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(rec).sort(), ['durationMs', 'id', 'lang', 'latency', 'pointers', 'reason', 'src', 'strokes', 't', 'ua',
    'engine', 'sensorQ', 'calib', 'recenter', 'lost', 'fallbackFrom', 'qMean', 'unitGuessed', 'fallbackReason', 'cam',
    'procShortFinal', 'procChanges',
    'tier', 'tierReasons', 'tierCamMs', 'posture', 'stateMs', 'lockRatio', 'relocks', 'lagMs', 'lagSource', 'kInit', 'kFinal', 'camHzActual',
    'userOptOut', 'fusion', 'deviceName',
    'overlaps', 'partners', 'firstStrokeMs', 'firstOverlapMs', 'funnel'].sort()); // 개선안: 겹침·관객 흐름. P1에서 7개, P2에서 unitGuessed·fallbackReason·cam, P3 AD-2에서 procShortFinal·procChanges, AI에서 등급·융합 수치, P4 AO에서 deviceName 추가
  assert.equal(rec.id, 'measure-');
  assert.equal(rec.reason, 'finished');
  assert.equal(rec.strokes, 1);
  assert.equal(rec.pointers, 3);
  assert.deepEqual(rec.src, { aim: 1, touch: 2, gyro: 0, cam: 0 }); // P2: cam 추가
  assert.ok(rec.latency.p50 >= 30 && rec.latency.p95 >= rec.latency.p50);
  assert.equal(rec.ua.length, 160);
  assert.equal(rec.lang, 'en');
  assert.ok(rec.durationMs >= 0 && !Number.isNaN(Date.parse(rec.t)));
});
