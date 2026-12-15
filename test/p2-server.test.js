// P2 서버 쪽: 운영자 설정 저장(data/settings.json), 과녁 표 다시 채우기, 단위 추정(unitGuessed) 기록
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../server/config.js';
import { createSettings } from '../server/settings.js';
import { createStore } from '../server/store.js';
import { start, outcome, ask, ADMIN_PASSWORD, DISPLAY_TOKEN } from './helpers.js';

const tmpDir = (t, name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `gyeopbit-${name}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function joinPhone(connect, clientId) {
  const phone = connect('/phone');
  await outcome(phone, 'connect');
  const hello = await ask(phone, 'hello', { clientId });
  const st = await ask(phone, 'join', { hue: 120, source: 'random' });
  assert.equal(st.state, 'active');
  return { phone, hello };
}
async function adminOf(connect) {
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  const st = (await outcome(admin, 'state')).payload;
  return { admin, st };
}

// ───────────── settings.js ─────────────

test('settings: 파일 → 환경변수 → 기본값 순서. 바꾼 값만 파일에 남고, 되돌리기는 그 키를 지운다 (targetResetAt은 남김)', (t) => {
  const dataDir = tmpDir(t, 'settings');
  const cfg = { dataDir, aimEngine: 'gyro', camMode: 'off', targetTest: { distanceM: 3 }, settingSources: { aimEngine: 'env', camMode: 'default', targetDistanceM: 'default' } };
  let now = Date.parse('2026-12-15T01:02:03Z');
  const s = createSettings(cfg, { now: () => now, log: () => {} });
  assert.deepEqual(s.load(), { aimEngine: 'gyro', targetDistanceM: 3, camMode: 'off' });
  assert.deepEqual([s.source('aimEngine'), s.source('camMode')], ['env', 'default']);
  assert.equal(fs.existsSync(s.file), false, '바꾸기 전에는 파일을 만들지 않는다');

  assert.equal(s.set({ aimEngine: 'touch', camMode: 'auto', targetDistanceM: 5, junk: 1 }), true);
  assert.equal(s.set({ aimEngine: 'warp', targetDistanceM: -1 }), false, '잘못된 값은 무시');
  assert.equal(s.set({ targetResetAt: now }), true);
  const file = JSON.parse(fs.readFileSync(s.file, 'utf8'));
  assert.deepEqual(file, { aimEngine: 'touch', camMode: 'auto', targetDistanceM: 5, targetResetAt: now, updatedAt: '2026-12-15T01:02:03.000Z' });
  assert.equal(fs.existsSync(s.file + '.tmp'), false, '임시 파일은 이름을 바꿔서 남지 않는다');

  // 다시 켜기: 파일 값이 환경변수보다 먼저 (Q2 = 가)
  const s2 = createSettings(cfg, { log: () => {} });
  assert.deepEqual(s2.load(), { aimEngine: 'touch', targetDistanceM: 5, camMode: 'auto' });
  assert.equal(s2.source('aimEngine'), 'file');
  assert.equal(s2.targetResetAt, now);
  assert.deepEqual(s2.describe().aimEngine, { value: 'touch', source: 'file', base: 'gyro', baseSource: 'env' });

  // 되돌리기
  now += 1000;
  assert.deepEqual(s2.revert(), { aimEngine: 'gyro', targetDistanceM: 3, camMode: 'off' });
  assert.equal(s2.source('aimEngine'), 'env');
  const after = JSON.parse(fs.readFileSync(s.file, 'utf8'));
  assert.deepEqual(Object.keys(after).sort(), ['targetResetAt', 'updatedAt']);
});

test('settings: 깨진 settings.json은 따로 남기고 환경변수·기본값으로 시작한다', (t) => {
  const dataDir = tmpDir(t, 'settings-broken');
  fs.writeFileSync(path.join(dataDir, 'settings.json'), '{"aimEngine": "gy');
  const logs = [];
  const s = createSettings({ dataDir, aimEngine: 'aim', camMode: 'off', targetTest: { distanceM: 3 } }, { log: (m) => logs.push(m) });
  assert.deepEqual(s.load(), { aimEngine: 'aim', targetDistanceM: 3, camMode: 'off' });
  assert.equal(fs.existsSync(path.join(dataDir, 'settings.json')), false);
  assert.equal(fs.readdirSync(dataDir).filter((f) => f.startsWith('settings.broken-')).length, 1);
  assert.match(logs[0], /깨졌습니다/);
});

// ───────────── 서버를 다시 켜도 남는가 ─────────────

test('운영자가 바꾼 엔진·측정 거리·카메라 모드는 서버를 다시 켜도 남고, 운영자 화면에 출처가 보인다. 되돌리기는 환경변수 값으로', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-restart-'));
  const env = { dataDir, aimEngine: 'gyro', settingSources: { aimEngine: 'env', camMode: 'default', targetDistanceM: 'default' } };
  const one = start(t, env);
  {
    const { admin, st } = await adminOf(one.connect);
    assert.deepEqual([st.settings.aimEngine.value, st.settings.aimEngine.source], ['gyro', 'env']);
    assert.equal(st.camMode, 'off');
    assert.deepEqual(await ask(admin, 'setEngine', { engine: 'touch' }), { ok: true, engine: 'touch' });
    assert.deepEqual(await ask(admin, 'targetDistance', { m: 4.5 }), { ok: true, distanceM: 4.5 });
    assert.deepEqual(await ask(admin, 'setCamMode', { camMode: 'auto' }), { ok: true, camMode: 'auto', engine: 'touch' });
    assert.equal((await ask(admin, 'setCamMode', { camMode: 'on' })).ok, false, '모르는 모드는 거절');
  }
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
  assert.deepEqual([saved.aimEngine, saved.targetDistanceM, saved.camMode], ['touch', 4.5, 'auto']);
  await one.srv.close();

  const two = start(t, env);
  assert.deepEqual([two.srv.gallery.aimEngine, two.srv.gallery.targetDistanceM, two.srv.gallery.camMode], ['touch', 4.5, 'auto']);
  assert.equal((await fetch(`${two.base}/api/config`).then((r) => r.json())).aimEngine, 'touch');
  const { admin, st } = await adminOf(two.connect);
  assert.deepEqual([st.settings.aimEngine.source, st.settings.camMode.source, st.settings.targetDistanceM.source], ['file', 'file', 'file']);
  assert.ok(st.settings.updatedAt);
  const r = await ask(admin, 'revertSettings', null);
  assert.equal(r.ok, true);
  assert.deepEqual([r.settings.aimEngine.value, r.settings.aimEngine.source, r.settings.camMode.value, r.settings.targetDistanceM.value], ['gyro', 'env', 'off', 3]);
  assert.deepEqual([two.srv.gallery.aimEngine, two.srv.gallery.camMode, two.srv.gallery.targetDistanceM], ['gyro', 'off', 3]);
});

test("서버를 켜면 오늘 과녁 기록으로 운영자 표를 다시 채운다 ('결과 초기화' 전 시도와 깨진 줄은 빼고)", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-ttrestore-'));
  const store = createStore({ ...config, dataDir });
  const resetAt = Date.now() - 60_000;
  const rec = (dtMs, src, success, cm) => ({ t: new Date(resetAt + dtMs).toISOString(), src, success, distanceCm: cm, distancePx: cm, distanceM: 3, engine: src });
  fs.mkdirSync(path.join(dataDir, 'targettest'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'targettest', `${store.dateKey()}.jsonl`), [
    JSON.stringify(rec(-5000, 'aim', true, 4)), // 초기화 전
    JSON.stringify(rec(1000, 'aim', true, 5)),
    '{"t": "깨진 줄',
    JSON.stringify(rec(2000, 'gyro', false, 30)),
    JSON.stringify({ t: new Date(resetAt + 3000).toISOString(), note: '형식이 다른 줄' }),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ targetResetAt: resetAt }));
  const { connect } = start(t, { dataDir });
  const { admin } = await adminOf(connect);
  const rows = await ask(admin, 'targetResults', null);
  assert.deepEqual(rows.map((r) => [r.src, r.success, r.distanceCm]), [['aim', true, 5], ['gyro', false, 30]]);

  // 초기화하면 시각이 settings.json에 남는다 (다음에 켤 때 지금까지의 시도는 채우지 않음)
  await ask(admin, 'targetReset', null);
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
  assert.ok(saved.targetResetAt >= resetAt + 59_000);
  assert.deepEqual(await ask(admin, 'targetResults', null), []);
});

// ───────────── 단위 추정 (V-4) ─────────────

test('inputlog: 폰이 rotationRate 단위를 추정으로 정했으면 unitGuessed: true가 남는다 (아니면 false)', async (t) => {
  const { srv, connect, dataDir } = start(t);
  const finish = async (id, info) => {
    const { phone } = await joinPhone(connect, id);
    phone.emit('inputinfo', info);
    await sleep(30);
    const ended = outcome(phone, 'ended');
    phone.emit('finish');
    await ended;
  };
  await finish('guess-00001', { engine: 'gyro', calib: { kx: 2600, ky: 2600, count: 1, mode: 'quick', at: Date.now() }, unitGuessed: true });
  await finish('guess-00002', { engine: 'gyro', unitGuessed: 'yes' });
  const lines = fs.readFileSync(path.join(dataDir, 'inputlog', `${srv.store.dateKey()}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((r) => [r.id, r.unitGuessed]), [['guess-00', true], ['guess-00', false]]);
  assert.equal(lines[0].calib.mode, 'quick');
});

// ───────────── 카메라 모드·보정 점 전달 (X-3, X-4) ─────────────

test('camMode: /api/config·표시 화면 config에 실리고, 운영자가 바꾸면 표시 화면과 폰에 camMode 알림. 보정 점도 표시 화면에 간다', async (t) => {
  const { connect, base } = start(t, { camMode: 'off' });
  const api = await fetch(`${base}/api/config`).then((r) => r.json());
  assert.equal(api.camMode, 'off');
  assert.deepEqual(api.markers.layout[0], [0, 64, 14]);
  assert.deepEqual([api.markers.size, api.markers.quiet], [112, 14]);
  assert.equal(api.calibDots.points.length, 9);
  const display = connect('/display', { token: DISPLAY_TOKEN });
  const cfg = (await outcome(display, 'config')).payload;
  assert.deepEqual([cfg.camMode, cfg.calibDotsOn, cfg.calibDots.points[4]], ['off', false, [960, 540]]);
  const { phone } = await joinPhone(connect, 'cammode-0001');
  const { admin } = await adminOf(connect);

  const toDisplay = outcome(display, 'camMode'), toPhone = outcome(phone, 'camMode');
  assert.equal((await ask(admin, 'setCamMode', { camMode: 'auto' })).ok, true);
  assert.deepEqual((await toDisplay).payload, { camMode: 'auto' });
  assert.deepEqual((await toPhone).payload, { camMode: 'auto' });
  assert.equal((await fetch(`${base}/api/config`).then((r) => r.json())).camMode, 'auto');

  const dots = outcome(display, 'calibDots');
  assert.deepEqual(await ask(admin, 'setCalibDots', { on: true }), { ok: true, on: true });
  assert.deepEqual((await dots).payload, { on: true });
  const st = (await outcome(admin, 'state')).payload;
  assert.deepEqual([st.camMode, st.calibDots], ['auto', true]);
  // 새로 붙은 표시 화면은 config로 지금 상태를 받는다
  const d2 = connect('/display', { token: DISPLAY_TOKEN });
  const cfg2 = (await outcome(d2, 'config')).payload;
  assert.deepEqual([cfg2.camMode, cfg2.calibDotsOn], ['auto', true]);
});

// ───────────── 실험 엔진 cam (P2 AA) ─────────────

test('cam 엔진: 카메라 모드 auto일 때만 고를 수 있고, 카메라를 끄면 그 전 엔진으로 내려가 저장된다', async (t) => {
  const dataDir = tmpDir(t, 'cam-engine');
  const env = { dataDir, aimEngine: 'gyro', settingSources: { aimEngine: 'env', camMode: 'default', targetDistanceM: 'default' } };
  const one = start(t, env);
  const { admin } = await adminOf(one.connect);
  const { phone, hello } = await joinPhone(one.connect, 'camengine-01');
  assert.deepEqual([hello.engine, hello.camMode], ['gyro', 'off'], 'hello에 camMode');
  assert.deepEqual(await ask(admin, 'setEngine', { engine: 'cam' }), { ok: false, engine: 'gyro', reason: 'camMode' });
  assert.deepEqual(await ask(admin, 'setEngine', { engine: 'touch' }), { ok: true, engine: 'touch' });
  await ask(admin, 'setCamMode', { camMode: 'auto' });
  const engineEv = outcome(phone, 'engine');
  assert.deepEqual(await ask(admin, 'setEngine', { engine: 'cam' }), { ok: true, engine: 'cam' });
  assert.deepEqual((await engineEv).payload, { engine: 'cam' });
  assert.equal((await fetch(`${one.base}/api/config`).then((r) => r.json())).aimEngine, 'cam');
  // 카메라 off → 기본 엔진 cam은 cam을 고르기 전 엔진(touch)으로. 폰은 camMode·engine 알림을 받는다
  const camEv = outcome(phone, 'camMode');
  const back = outcome(phone, 'engine');
  assert.deepEqual(await ask(admin, 'setCamMode', { camMode: 'off' }), { ok: true, camMode: 'off', engine: 'touch' });
  assert.deepEqual([(await camEv).payload, (await back).payload], [{ camMode: 'off' }, { engine: 'touch' }]);
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
  assert.deepEqual([saved.aimEngine, saved.camMode], ['touch', 'off']);
  await one.srv.close();

  // settings.json에 cam이 있는데 카메라 모드가 off (손으로 고친 파일 등): 환경변수 엔진으로 시작하고 알린다
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ aimEngine: 'cam', camMode: 'off' }));
  const two = start(t, env);
  assert.deepEqual([two.srv.gallery.aimEngine, two.srv.gallery.engineDemoted], ['gyro', 'cam']);
  assert.equal((await fetch(`${two.base}/api/config`).then((r) => r.json())).aimEngine, 'gyro');
  // 같은 파일에 camMode auto면 cam 그대로
  await two.srv.close();
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ aimEngine: 'cam', camMode: 'auto' }));
  const three = start(t, env);
  assert.deepEqual([three.srv.gallery.aimEngine, three.srv.gallery.camMode], ['cam', 'auto']);
});

test("cam 엔진: 과녁 기록에 engine 'cam'·src 'cam', 비교표에 cam 줄이 생기고, 입력 기록에 cam 수치·fallbackReason이 남는다", async (t) => {
  const { srv, connect, dataDir } = start(t, { camMode: 'auto' });
  const { admin } = await adminOf(connect);
  assert.deepEqual(await ask(admin, 'targetDistance', { m: 3 }), { ok: true, distanceM: 3 });
  await ask(admin, 'targetTest', { on: true });
  const { phone } = await joinPhone(connect, 'camtarget-01');
  const camStats = { procShort: 640, procAuto: true, procChanges: 1, worker: true, lens: 'Back Camera', msMedian: 6.2, msP90: 9.8, fps: 28.5, okRatio: 0.97, rmsMedian: 0.42, maxMarkerPxMedian: 31.5, lagMs: 48, lost: 1, extra: 'x' };
  phone.emit('inputinfo', { engine: 'cam', fallbackFrom: null, fallbackReason: null, cam: camStats, recenter: 0, lost: 0 });
  const T = srv.gallery.target;
  phone.emit('pointer', { x: T.x / 1920, y: T.y / 800, down: true, src: 'cam', q: 0.92 });
  await sleep(350);
  phone.emit('pointer', { x: (T.x + 3) / 1920, y: T.y / 800, down: true, src: 'cam', q: 0.92 });
  phone.emit('pointer', { x: (T.x + 3) / 1920, y: T.y / 800, down: false, src: 'cam', q: 0.92 });
  let rows;
  for (let i = 0; i < 100 && !(rows = await ask(admin, 'targetResults', null)).length; i++) await sleep(20);
  assert.deepEqual([rows[0].src, rows[0].engine, rows[0].distanceM, rows[0].success], ['cam', 'cam', 3, true]);
  const day = srv.store.dateKey();
  const tt = JSON.parse(fs.readFileSync(path.join(dataDir, 'targettest', `${day}.jsonl`), 'utf8').trim());
  assert.deepEqual([tt.engine, tt.src], ['cam', 'cam']);
  const s = srv.gallery.targetSummary();
  assert.deepEqual([s.cam.attempts, s.cam.successes], [1, 1]);
  assert.deepEqual(s.byMethodDistance.map((g) => [g.src, g.distanceM]), [['cam', 3]], '비교표에 cam 줄');

  const ended = outcome(phone, 'ended');
  phone.emit('finish');
  await ended;
  const rec = JSON.parse(fs.readFileSync(path.join(dataDir, 'inputlog', `${day}.jsonl`), 'utf8').trim());
  assert.equal(rec.engine, 'cam');
  assert.deepEqual(rec.src, { aim: 0, touch: 0, gyro: 0, cam: 3 });
  const { extra, ...expectCam } = camStats;
  void extra;
  assert.deepEqual(rec.cam, expectCam, '이름·범위가 맞는 값만');
  assert.equal(rec.fallbackReason, null);
  assert.deepEqual([rec.procShortFinal, rec.procChanges], [640, 1], 'P3 AD-2: 끝날 때 처리 해상도와 바꾼 횟수');
});

test("cam을 못 써서 내려간 폰: inputlog에 fallbackFrom 'cam'과 이유(40자까지). 카메라 수치가 없으면 null, 있으면 이름·범위가 맞는 값만", async (t) => {
  const { connect, dataDir, srv } = start(t, { camMode: 'auto' });
  const { phone } = await joinPhone(connect, 'camfail-0001');
  phone.emit('inputinfo', { engine: 'gyro', fallbackFrom: 'cam', fallbackReason: 'NotAllowedError', cam: null, sensorQ: { hz: 60, ok: true, unit: 'deg' } });
  assert.equal(srv.gallery.participants.get('camfail-0001') == null, false);
  await sleep(30);
  assert.deepEqual(srv.gallery.participants.get('camfail-0001').input.cam, null);
  assert.equal(srv.gallery.participants.get('camfail-0001').input.fallbackReason, 'NotAllowedError');
  phone.emit('inputinfo', { engine: 'gyro', fallbackFrom: 'cam', fallbackReason: 'x'.repeat(100), cam: { okRatio: 7, lens: 5 } });
  const ended = outcome(phone, 'ended');
  phone.emit('finish');
  await ended;
  const rec = JSON.parse(fs.readFileSync(path.join(dataDir, 'inputlog', `${srv.store.dateKey()}.jsonl`), 'utf8').trim());
  assert.deepEqual([rec.engine, rec.fallbackFrom, rec.fallbackReason.length], ['gyro', 'cam', 40]);
  assert.equal(rec.cam.okRatio, null, '범위 밖 값은 버린다');
  assert.equal(rec.cam.lens, null);
});
