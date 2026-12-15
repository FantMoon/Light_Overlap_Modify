// P3 서버 쪽: 운영자 엔진 'fused'·'auto'(기기 등급 판단)와 카메라 모드
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, ENGINES, ENGINE_CHOICES, CAM_ONLY_ENGINES } from '../server/config.js';
import { createSettings } from '../server/settings.js';
import { start, outcome, ask, ADMIN_PASSWORD } from './helpers.js';

const tmpDir = (t, name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `gyeopbit-${name}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
async function adminOf(connect) {
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  const st = (await outcome(admin, 'state')).payload;
  return { admin, st };
}
const DEFAULT_SOURCES = { aimEngine: 'default', camMode: 'default', targetDistanceM: 'default' };

test('config: 엔진에 fused, 운영자 선택에 auto. 카메라 모드 auto일 때만 고르는 것은 cam·fused·auto', () => {
  assert.deepEqual(ENGINES, ['aim', 'gyro', 'touch', 'cam', 'fused']);
  assert.deepEqual(ENGINE_CHOICES, [...ENGINES, 'auto']);
  assert.deepEqual(CAM_ONLY_ENGINES, ['cam', 'fused', 'auto']);
});

test('settings: 엔진을 아무도 정하지 않았고(기본값) 카메라 모드가 auto면 엔진 기본은 auto. 환경변수·파일 값은 그대로', (t) => {
  const dataDir = tmpDir(t, 'p3-settings');
  // 기본값 + 카메라 off → aim (P2와 같음)
  const off = createSettings({ dataDir, aimEngine: 'aim', camMode: 'off', targetTest: { distanceM: 3 }, settingSources: DEFAULT_SOURCES }, { log: () => {} });
  assert.equal(off.load().aimEngine, 'aim');
  // 기본값 + 카메라 auto(환경변수) → auto
  const auto = createSettings({ dataDir, aimEngine: 'aim', camMode: 'auto', targetTest: { distanceM: 3 }, settingSources: { ...DEFAULT_SOURCES, camMode: 'env' } }, { log: () => {} });
  assert.equal(auto.load().aimEngine, 'auto');
  assert.equal(auto.describe().aimEngine.base, 'auto');
  // 파일에 카메라 auto만 남아 있어도 → auto
  auto.set({ camMode: 'auto' });
  const fileAuto = createSettings({ dataDir, aimEngine: 'aim', camMode: 'off', targetTest: { distanceM: 3 }, settingSources: DEFAULT_SOURCES }, { log: () => {} });
  assert.deepEqual([fileAuto.load().aimEngine, fileAuto.source('aimEngine')], ['auto', 'default']);
  // 환경변수로 정한 엔진은 그대로 (강제)
  const env = createSettings({ dataDir, aimEngine: 'gyro', camMode: 'auto', targetTest: { distanceM: 3 }, settingSources: { ...DEFAULT_SOURCES, aimEngine: 'env' } }, { log: () => {} });
  assert.equal(env.load().aimEngine, 'gyro');
  // fused·auto는 파일에 남길 수 있다
  assert.equal(env.set({ aimEngine: 'fused' }), true);
  assert.equal(env.get('aimEngine'), 'fused');
  assert.equal(env.set({ aimEngine: 'auto' }), true);
  assert.equal(env.set({ aimEngine: 'nope' }), false);
});

test('운영자 엔진: 카메라 off면 fused·auto를 거절 (reason camMode), auto면 고를 수 있다', async (t) => {
  const { connect, srv } = start(t, { camMode: 'off', aimEngine: 'gyro', settingSources: { ...DEFAULT_SOURCES, aimEngine: 'env' } });
  const { admin } = await adminOf(connect);
  for (const engine of ['fused', 'auto', 'cam']) {
    assert.deepEqual(await ask(admin, 'setEngine', { engine }), { ok: false, engine: 'gyro', reason: 'camMode' }, engine);
  }
  assert.deepEqual(await ask(admin, 'setCamMode', { camMode: 'auto' }), { ok: true, camMode: 'auto', engine: 'gyro' }, '환경변수로 정한 엔진은 카메라를 켜도 그대로');
  assert.deepEqual(await ask(admin, 'setEngine', { engine: 'fused' }), { ok: true, engine: 'fused' });
  assert.deepEqual(await ask(admin, 'setEngine', { engine: 'auto' }), { ok: true, engine: 'auto' });
  assert.equal(srv.gallery.lastNonCamEngine, 'gyro');
  // 카메라를 끄면 카메라 엔진(auto)은 그 전 엔진으로
  assert.deepEqual(await ask(admin, 'setCamMode', { camMode: 'off' }), { ok: true, camMode: 'off', engine: 'gyro' });
  assert.equal((await ask(admin, 'setEngine', { engine: 'nope' })).ok, false);
});

test('운영자 엔진: 엔진을 정한 적이 없으면 카메라 auto → 자동(auto), off → 원래 기본값. 그 값은 파일에 남기지 않는다', async (t) => {
  const { connect, srv, dataDir, base } = start(t, { camMode: 'off', aimEngine: 'aim', settingSources: DEFAULT_SOURCES });
  const { admin } = await adminOf(connect);
  const phone = connect('/phone');
  await outcome(phone, 'connect');
  assert.equal((await ask(phone, 'hello', { clientId: 'p3-engine-phone' })).engine, 'aim');
  const engineEvent = outcome(phone, 'engine');
  assert.deepEqual(await ask(admin, 'setCamMode', { camMode: 'auto' }), { ok: true, camMode: 'auto', engine: 'auto' });
  assert.deepEqual((await engineEvent).payload, { engine: 'auto' }, '폰에 엔진 알림');
  assert.equal((await fetch(`${base}/api/config`).then((r) => r.json())).aimEngine, 'auto');
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
  assert.equal(saved.camMode, 'auto');
  assert.equal('aimEngine' in saved, false);
  assert.deepEqual(await ask(admin, 'setCamMode', { camMode: 'off' }), { ok: true, camMode: 'off', engine: 'aim' });
  assert.equal('aimEngine' in JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')), false);
  // 운영자가 강제로 고르면 그때부터는 파일에 남고 카메라를 켜도 그대로
  await ask(admin, 'setCamMode', { camMode: 'auto' });
  assert.deepEqual(await ask(admin, 'setEngine', { engine: 'fused' }), { ok: true, engine: 'fused' });
  await ask(admin, 'setCamMode', { camMode: 'off' });
  assert.equal(srv.gallery.aimEngine, 'aim');
  assert.deepEqual(await ask(admin, 'setCamMode', { camMode: 'auto' }), { ok: true, camMode: 'auto', engine: 'aim' });
});

test('서버 시작: 기본 엔진이 카메라 엔진(fused·auto)인데 카메라 모드가 off면 카메라 없는 엔진으로 시작한다', async (t) => {
  for (const aimEngine of ['fused', 'auto']) {
    const { srv } = start(t, { camMode: 'off', aimEngine, settingSources: { ...DEFAULT_SOURCES, aimEngine: 'env' } });
    assert.equal(srv.gallery.aimEngine, 'aim', aimEngine);
    assert.equal(srv.gallery.engineDemoted, aimEngine);
  }
  const { srv } = start(t, { camMode: 'auto', aimEngine: 'aim', settingSources: { ...DEFAULT_SOURCES, camMode: 'env' } });
  assert.equal(srv.gallery.aimEngine, 'auto', '카메라 auto + 엔진 기본값 → 자동');
  assert.equal(config.fusion.tierMaxMs, 100);
});

test('/api/config: 폰이 쓰는 융합 수치(config.fusion)를 함께 보낸다', async (t) => {
  const { base } = start(t, { camMode: 'auto' });
  const body = await fetch(`${base}/api/config`).then((r) => r.json());
  assert.deepEqual(body.fusion, JSON.parse(JSON.stringify(config.fusion)));
});

// ── AI: 조준 상태 알림(aimstate)·등급·입력 기록 ──
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function joinPhone(connect, clientId) {
  const phone = connect('/phone');
  await outcome(phone, 'connect');
  await ask(phone, 'hello', { clientId });
  const st = await ask(phone, 'join', { hue: 200, source: 'random' });
  assert.equal(st.state, 'active');
  return phone;
}
const FUSION = {
  stateMs: { locked: 20000, coast: 1500, hold: 800, fallback: 0, search: 1200, extra: 5 },
  drawMs: { locked: 9000, coast: 600, hold: 400, fallback: 0, search: 0 },
  lockRatio: 0.96, relocks: 2, recenters: 1, results: 400, accepted: 380, outliers: 12,
  lagMs: 62, lagSource: 'capture', lagCapture: 62, lagEstimated: 70,
  kInit: { kx: 1450.2, ky: 1450.2 }, kFinal: { kx: 1388.7, ky: 1402.1, extra: 1 }, camHzActual: 11.8, fovDeg: 63, wallAnchored: true, reanchors: 0,
  secret: 'x',
};

test('aimstate: 등급·조준 상태·조준 유지 비율을 운영자 화면 상태로. 1초 안에 또 오면 버린다. 이상한 값은 null', async (t) => {
  const { connect, srv } = start(t, { camMode: 'auto' });
  const phone = await joinPhone(connect, 'p3-aim-01');
  phone.emit('aimstate', { tier: 'T1', state: 'LOCKED', lockRatio: 0.9 });
  await sleep(60);
  phone.emit('aimstate', { tier: 'T1', state: 'HOLD', lockRatio: 0.5 }); // 1초 안: 버림
  await sleep(60);
  const p = srv.gallery.participants.get('p3-aim-01');
  assert.deepEqual([p.aim.tier, p.aim.state, p.aim.lockRatio], ['T1', 'LOCKED', 0.9]);
  const { st } = await adminOf(connect);
  const row = st.participants.find((x) => x.clientId === 'p3-aim-01') ?? st.participants[0];
  assert.deepEqual([row.tier, row.aimState, row.lockRatio], ['T1', 'LOCKED', 0.9]);
  assert.deepEqual(st.tiers, { T1: 1, T2: 0, T3: 0, T4: 0, none: 0 });
  // 이상한 값
  p.aim.at -= 2000;
  phone.emit('aimstate', { tier: 'T9', state: 'DANCE', lockRatio: 3 });
  await sleep(60);
  assert.deepEqual([p.aim.tier, p.aim.state, p.aim.lockRatio], [null, null, null]);
  // 참여하지 않은 폰은 무시
  const other = connect('/phone');
  await outcome(other, 'connect');
  await ask(other, 'hello', { clientId: 'p3-aim-02' });
  other.emit('aimstate', { tier: 'T2', state: null, lockRatio: null });
  await sleep(60);
  assert.equal(srv.gallery.participants.has('p3-aim-02'), false);
});

test('등급 분포: aimstate와 inputinfo의 tier 중 나중 값, 둘 다 없으면 엔진으로 (fused T1 · cam T2 · gyro·aim T3 · touch T4)', async (t) => {
  const { connect, srv } = start(t, { camMode: 'auto' });
  const phones = [];
  for (const [id, info] of [['tier-a', { engine: 'fused', tier: 'T1' }], ['tier-b', { engine: 'cam' }], ['tier-c', { engine: 'gyro' }], ['tier-d', { engine: 'aim' }], ['tier-e', { engine: 'touch' }], ['tier-f', null]]) {
    const phone = await joinPhone(connect, id);
    if (info) phone.emit('inputinfo', info);
    phones.push(phone);
  }
  await sleep(80);
  assert.deepEqual(srv.gallery.tierCounts(), { T1: 1, T2: 1, T3: 2, T4: 1, none: 1 });
  // 등급 판단 결과(aimstate)가 엔진보다 먼저
  phones[1].emit('aimstate', { tier: 'T3', state: null, lockRatio: null });
  await sleep(60);
  assert.deepEqual(srv.gallery.tierCounts(), { T1: 1, T2: 0, T3: 3, T4: 1, none: 1 });
  // 나중에 온 inputinfo가 앞선 aimstate보다 먼저 (예: '카메라 없이 그리기'로 엔진이 바뀐 직후)
  await sleep(5);
  phones[0].emit('inputinfo', { engine: 'gyro', tier: 'T3', userOptOut: true });
  await sleep(60);
  assert.deepEqual(srv.gallery.tierCounts(), { T1: 0, T2: 0, T3: 4, T4: 1, none: 1 });
});

test("fused: 과녁 기록 src 'fused'·비교표 fused 줄, 입력 기록에 등급·자세·조준 상태 시간·조준 유지 비율·relock·지연·감도·카메라 Hz", async (t) => {
  const { srv, connect, dataDir } = start(t, { camMode: 'auto' });
  const { admin } = await adminOf(connect);
  assert.deepEqual(await ask(admin, 'targetDistance', { m: 3 }), { ok: true, distanceM: 3 });
  await ask(admin, 'targetTest', { on: true });
  const phone = await joinPhone(connect, 'p3-fused-01');
  phone.emit('inputinfo', {
    engine: 'fused', fallbackFrom: null, fallbackReason: null, posture: 'back', tier: 'T1',
    tierReasons: ['cam:7.9ms', 'gyro:ok', 'y'.repeat(80), 3, 'a', 'b', 'c', 'd', 'e', 'f'], tierCamMs: 7.9, userOptOut: false, fusion: FUSION,
  });
  const T = srv.gallery.target;
  phone.emit('pointer', { x: T.x / 1920, y: T.y / 800, down: true, src: 'fused', q: 0.95 });
  await sleep(350);
  phone.emit('pointer', { x: (T.x + 2) / 1920, y: T.y / 800, down: true, src: 'fused', q: 0.95 });
  phone.emit('pointer', { x: (T.x + 2) / 1920, y: T.y / 800, down: false, src: 'fused', q: 0.95 });
  let rows;
  for (let i = 0; i < 100 && !(rows = await ask(admin, 'targetResults', null)).length; i++) await sleep(20);
  assert.deepEqual([rows[0].src, rows[0].engine, rows[0].success], ['fused', 'fused', true]);
  const s = srv.gallery.targetSummary();
  assert.deepEqual([s.fused.attempts, s.fused.successes], [1, 1]);
  assert.deepEqual(s.byMethodDistance.map((g) => g.src), ['fused'], '비교표에 fused 줄');

  const ended = outcome(phone, 'ended');
  phone.emit('finish');
  await ended;
  const rec = JSON.parse(fs.readFileSync(path.join(dataDir, 'inputlog', `${srv.store.dateKey()}.jsonl`), 'utf8').trim());
  assert.equal(rec.engine, 'fused');
  assert.deepEqual(rec.src, { aim: 0, touch: 0, gyro: 0, cam: 0, fused: 3 });
  assert.deepEqual([rec.tier, rec.posture, rec.userOptOut, rec.tierCamMs], ['T1', 'back', false, 7.9]);
  assert.equal(rec.tierReasons.length, 8, '8개까지');
  assert.deepEqual(rec.tierReasons.slice(0, 2), ['cam:7.9ms', 'gyro:ok']);
  assert.equal(rec.tierReasons[2].length, 40, '40자까지');
  assert.deepEqual(rec.stateMs, { locked: 20000, coast: 1500, hold: 800, fallback: 0, search: 1200 }, '알려진 상태만');
  assert.deepEqual([rec.lockRatio, rec.relocks, rec.lagMs, rec.lagSource, rec.camHzActual], [0.96, 2, 62, 'capture', 11.8]);
  assert.deepEqual([rec.kInit, rec.kFinal], [{ kx: 1450, ky: 1450 }, { kx: 1389, ky: 1402 }]);
  assert.equal(rec.fusion.secret, undefined, '이름이 맞는 값만');
  assert.deepEqual([rec.fusion.outliers, rec.fusion.fovDeg, rec.fusion.wallAnchored, rec.fusion.drawMs.hold], [12, 63, true, 400]);
});

test('입력 기록: 융합을 쓰지 않은 폰(P2와 같은 입력)은 새 칸이 비어 있고 src에 fused가 없다', async (t) => {
  const { srv, connect, dataDir } = start(t, { camMode: 'off' });
  const phone = await joinPhone(connect, 'p3-plain-01');
  phone.emit('inputinfo', { engine: 'gyro', sensorQ: { hz: 60, ok: true, unit: 'deg' }, recenter: 0, lost: 0 });
  phone.emit('pointer', { x: 0.5, y: 0.5, down: true, src: 'gyro', q: 0.9 });
  phone.emit('pointer', { x: 0.5, y: 0.5, down: false, src: 'gyro', q: 0.9 });
  await sleep(60);
  const ended = outcome(phone, 'ended');
  phone.emit('finish');
  await ended;
  const rec = JSON.parse(fs.readFileSync(path.join(dataDir, 'inputlog', `${srv.store.dateKey()}.jsonl`), 'utf8').trim());
  assert.deepEqual(rec.src, { aim: 0, touch: 0, gyro: 2, cam: 0 });
  assert.deepEqual([rec.tier, rec.posture, rec.stateMs, rec.lockRatio, rec.relocks, rec.lagMs, rec.kInit, rec.fusion, rec.userOptOut], ['T3', null, null, null, null, null, null, null, false]);
});
