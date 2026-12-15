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
