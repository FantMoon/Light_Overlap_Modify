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
