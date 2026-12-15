// P5 AY 현장 점검·비상 스위치·백업: 점검 판정(통과·주의·실패)과 마크다운, 비상 스위치 네 개의 동작·이력·다시 켜도 유지,
// 백업(바뀐 파일만·목록으로 전체)·실패는 경고만·되살리기(scripts/restore.mjs: 지금 data는 archive로).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { siteChecks, overallStatus, siteCheckMarkdown, estimateDataBytes } from '../public/shared/sitecheck.js';
import { createBackup, listBackups, readManifest, backupStamp, listDataFiles } from '../server/backup.js';
import { planRestore, applyRestore } from '../scripts/restore.mjs';
import { STRINGS } from '../public/phone/i18n.js';
import { DISPLAY_TEXT } from '../public/display/text.js';
import { config } from '../server/config.js';
import { parseEnv } from '../server/envfile.js';
import { start, ask, until, ADMIN_PASSWORD, DISPLAY_TOKEN } from './helpers.js';

const tmp = (t, tag) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `gyeopbit-ay-${tag}-`));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const NOW = Date.parse('2027-01-09T10:00:00+09:00');
/** 모두 통과하는 값 */
const good = () => ({
  now: NOW,
  publicUrl: { url: 'https://calm-sea.trycloudflare.com', source: 'tunnel' },
  displays: [{ ageMs: 2000, fps: 59.9, glLost: false, webgl: 'ANGLE (NVIDIA GeForce RTX)', reloads: 0, warp: true }],
  warp: { corners: [[0, 0], [1, 0], [1, 1], [0, 1]], viewport: { w: 1920, h: 1080 }, at: '2027-01-08T09:00:00Z' },
  camMode: 'auto', aimEngine: 'auto', markersShown: true, physicalWidthM: 4.2, physicalWidthTuned: true,
  adminPasswordDefault: false, adminPasswordLength: 14, displayTokenSource: 'env', displayTokenLength: 24,
  disk: { free: 50e9, total: 500e9 }, need: estimateDataBytes({ scale: config.scale }), dataBytes: 30e6,
  canvas: { lastSaveAt: NOW - 20000, lastBakeAt: NOW - 600e3, latestBake: { n: 4000 }, sinceBake: 300, bakeEvery: 2000 }, autosaveMs: 60000,
  timezone: 'Asia/Tokyo', serverTime: '2027-01-09 10:00', serverOffsetMin: 540, browserOffsetMin: 540, clockDiffMs: 1200,
  latency: { server: { p50: 8, p95: 30, n: 400 } },
  backup: { enabled: true, dir: 'E:\\gyeopbit-backup', lastOk: new Date(NOW - 20 * 60e3).toISOString(), lastAt: new Date(NOW - 20 * 60e3).toISOString(), lastFolder: '2027-01-09_094000', lastFiles: 40, lastCopied: 3 },
  backupEveryMs: 3600e3,
});
const byId = (checks) => Object.fromEntries(checks.map((c) => [c.id, c]));

test('AY-1 현장 점검: 10항목, 모두 맞으면 통과', () => {
  const c = siteChecks(good());
  assert.deepEqual(c.map((x) => x.id), ['https', 'display', 'warp', 'camera', 'secrets', 'disk', 'saved', 'clock', 'latency', 'backup']);
  assert.deepEqual(c.filter((x) => x.status !== 'pass').map((x) => [x.id, x.detail]), []);
  assert.equal(overallStatus(c), 'pass');
});

test('AY-1 현장 점검: 실패·주의 판정', () => {
  const v = (patch) => byId(siteChecks({ ...good(), ...patch }));
  assert.equal(v({ publicUrl: { url: null, source: 'request' } }).https.status, 'fail');
  assert.equal(v({ publicUrl: { url: 'http://localhost:3000', source: 'admin' } }).https.status, 'fail');
  assert.equal(v({ publicUrl: { url: 'http://192.168.0.10:3000', source: 'admin' } }).https.status, 'fail', 'http면 카메라·센서가 막힘');
  assert.equal(v({ displays: [] }).display.status, 'fail');
  assert.equal(v({ displays: [{ ...good().displays[0], glLost: true }] }).display.status, 'fail');
  assert.equal(v({ displays: [{ ...good().displays[0], fps: 31 }] }).display.status, 'warn');
  assert.equal(v({ displays: [{ ...good().displays[0], webgl: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))' }] }).display.status, 'warn');
  const rl = v({ displays: [{ ...good().displays[0], reloads: 2, lastReload: '2027-01-09T00:10:00Z no-frames' }] }).display;
  assert.equal(rl.status, 'warn');
  assert.match(rl.detail, /새로고침 2번.*no-frames/);
  assert.equal(v({ warp: null }).warp.status, 'warn');
  assert.equal(v({ markersShown: false }).camera.status, 'warn');
  assert.equal(v({ physicalWidthTuned: false }).camera.status, 'warn');
  assert.equal(v({ camMode: 'off', physicalWidthTuned: false }).camera.status, 'pass', '카메라를 안 쓰면 투사면 가로는 상관없음');
  assert.equal(v({ adminPasswordDefault: true }).secrets.status, 'fail');
  assert.equal(v({ adminPasswordLength: 5 }).secrets.status, 'warn');
  assert.equal(v({ displayTokenLength: 6 }).secrets.status, 'warn');
  assert.equal(v({ disk: { free: 0.1e9 } }).disk.status, 'fail');
  assert.equal(v({ disk: null }).disk.status, 'warn');
  assert.equal(v({ canvas: { ...good().canvas, appendError: 'ENOSPC' } }).saved.status, 'fail');
  assert.equal(v({ canvas: { ...good().canvas, sinceBake: 4500 } }).saved.status, 'warn');
  assert.equal(v({ canvas: { ...good().canvas, lastSaveAt: NOW - 10 * 60e3 } }).saved.status, 'warn');
  assert.equal(v({ browserOffsetMin: 60 }).clock.status, 'warn');
  assert.equal(v({ clockDiffMs: 120e3 }).clock.status, 'warn');
  assert.equal(v({ latency: { server: { n: 0 } } }).latency.status, 'warn');
  assert.equal(v({ latency: { server: { p50: 80, p95: 150, n: 10 } } }).latency.status, 'warn');
  assert.equal(v({ latency: { server: { p50: 180, p95: 260, n: 10 } } }).latency.status, 'fail');
  assert.equal(v({ backup: { enabled: false } }).backup.status, 'warn');
  assert.equal(v({ backup: { ...good().backup, lastOk: null } }).backup.status, 'warn');
  assert.equal(v({ backup: { ...good().backup, lastOk: new Date(NOW - 3 * 3600e3).toISOString(), lastAt: new Date(NOW - 3 * 3600e3).toISOString() } }).backup.status, 'warn');
  assert.equal(v({ backup: { ...good().backup, lastError: 'ENOSPC no space', lastAt: new Date(NOW).toISOString() } }).backup.status, 'fail');
  assert.equal(overallStatus(siteChecks({ ...good(), warp: null })), 'warn');
  assert.equal(overallStatus(siteChecks({ ...good(), warp: null, displays: [] })), 'fail');
});

test('AY-1 점검 결과 복사: 마크다운 표 (| 는 이스케이프)', () => {
  const c = siteChecks({ ...good(), warp: null });
  const md = siteCheckMarkdown(c, { at: '2027-01-09 10:00' });
  const lines = md.split('\n');
  assert.equal(lines[0], '## 겹빛 현장 점검 2027-01-09 10:00');
  assert.match(md, /전체: ⚠️ 주의/);
  assert.equal(lines.filter((l) => l.startsWith('| ') && !l.startsWith('| 항목')).length, 10);
  assert.match(md, /\| 투사 보정 저장 \| ⚠️ 주의 \|/);
  assert.ok(siteCheckMarkdown([{ id: 'x', title: 'a|b', status: 'pass', detail: 'c|d' }]).includes('c\\|d'));
});

test('AY-1 디스크 예상: 5일 캔버스(P5 AU-2 1× 근처) + 스냅샷', () => {
  const e = estimateDataBytes({ scale: { peoplePerDay: 300, strokesPerPerson: 40, days: 5, hoursPerDay: 8 }, bakeEvery: 2000, snapshotMs: 10000, snapshotBytes: 300e3 });
  assert.ok(e.canvas > 150e6 && e.canvas < 400e6, `캔버스 ${e.canvas}`);
  assert.equal(e.snapshots, 360 * 8 * 5 * 300e3);
  assert.equal(e.total, e.canvas + e.snapshots);
});

test('AY-2 새 글: 폰 joinPaused·표시 화면 점검 중 (세 언어·두 언어)', () => {
  assert.equal(STRINGS.ko.joinPaused, '잠시 참여를 멈췄어요. 곧 다시 열려요.');
  for (const l of ['en', 'ja']) assert.ok(STRINGS[l].joinPaused);
  for (const l of ['ko', 'ja']) assert.ok(DISPLAY_TEXT[l].maintMain && DISPLAY_TEXT[l].maintSub);
});

test('AY-2 비상 스위치: 새 참여 멈춤(그리는 사람·줄은 그대로) → 폰 알림, 이력, 다시 켜도 멈춘 채', async (t) => {
  const dataDir = tmp(t, 'em');
  const s1 = start(t, { dataDir, maxActive: 1 });
  const admin = s1.connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => admin.once('state', r));
  const g = s1.srv.gallery;
  g.join('drawing', { hue: 10 });
  g.join('waiting', { hue: 20 });
  const phone = s1.connect('/phone', {});
  await new Promise((r) => phone.once('connect', r));
  const heard = [];
  phone.on('joinPaused', (m) => heard.push(m));
  await ask(phone, 'hello', { clientId: 'newcomer' });
  const r = await ask(admin, 'emergency', { key: 'joinPaused', on: true });
  assert.equal(r.ok, true);
  assert.equal(r.emergency.joinPaused, true);
  await until(() => heard.length === 1);
  assert.deepEqual(heard[0], { paused: true });
  const j = await ask(phone, 'join', { hue: 200, family: 'cool', source: 'face' });
  assert.deepEqual([j.state, j.paused, j.hue], ['idle', true, 200], '새 참여는 받지 않음 (색은 정해 둠)');
  assert.equal(g.queue.length, 1, '줄 선 사람은 그대로');
  assert.ok(g.participants.has('drawing'));
  assert.equal((await ask(phone, 'hello', { clientId: 'newcomer' })).status.paused, true, '다시 붙어도 알 수 있음');
  // 그리던 사람이 끝나면 줄 선 사람은 들어간다
  g.finish('drawing');
  assert.ok(g.participants.has('waiting'));
  s1.srv.saveNow();
  await s1.srv.close();
  // 다시 켜도 멈춘 채
  const s2 = start(t, { dataDir, maxActive: 1 });
  assert.equal(s2.srv.gallery.joinPaused, true);
  const a2 = s2.connect('/admin', { password: ADMIN_PASSWORD });
  const st = await new Promise((res) => a2.once('state', res));
  assert.equal(st.emergency.joinPaused, true);
  assert.equal(st.joinPaused, true);
  assert.equal((await ask(a2, 'emergency', { key: 'joinPaused', on: false })).emergency.joinPaused, false);
  const later = s2.srv.gallery.join('later', { hue: 50 });
  assert.equal(later.state, 'active', '끄면 새 참여를 다시 받음');
  assert.equal(later.paused, undefined);
  const hist = fs.readFileSync(path.join(dataDir, 'settings-history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(hist.filter((h) => h.key === 'emergency.joinPaused').map((h) => [h.old, h.new, h.by]), [[false, true, 'emergency'], [true, false, 'emergency']]);
});

test('AY-2 비상 스위치: 터치 전용(끄면 원래 엔진), 카메라 끄기(camMode off·표식), 표시 화면 점검 중 — 모두 이력', async (t) => {
  const dataDir = tmp(t, 'em2');
  const { srv, connect } = start(t, { dataDir, camMode: 'auto' });
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => admin.once('state', r));
  const disp = connect('/display', { token: DISPLAY_TOKEN });
  const c0 = await new Promise((r) => disp.once('config', r));
  assert.equal(c0.maintenance, false);
  const got = { maint: [], cam: [] };
  disp.on('maintenance', (m) => got.maint.push(m));
  disp.on('camMode', (m) => got.cam.push(m));
  const g = srv.gallery;
  assert.equal((await ask(admin, 'setEngine', { engine: 'gyro' })).ok, true);
  // 터치 전용
  let r = await ask(admin, 'emergency', { key: 'touchOnly', on: true });
  assert.equal(r.engine, 'touch');
  assert.equal(r.emergency.touchOnly, true);
  r = await ask(admin, 'emergency', { key: 'touchOnly', on: false });
  assert.equal(r.engine, 'gyro', '끄면 켜기 전 엔진');
  // 카메라 끄기 → camMode off, 다시 켜기 → auto
  r = await ask(admin, 'emergency', { key: 'camOff', on: true });
  assert.deepEqual([r.camMode, r.emergency.camOff, r.emergency.camOffBySwitch], ['off', true, true]);
  await until(() => got.cam.length === 1);
  r = await ask(admin, 'emergency', { key: 'camOff', on: false });
  assert.deepEqual([r.camMode, r.emergency.camOff, r.emergency.camOffBySwitch], ['auto', false, false]);
  // 점검 중
  r = await ask(admin, 'emergency', { key: 'maintenance', on: true });
  assert.equal(r.emergency.maintenance, true);
  await until(() => got.maint.length === 1);
  assert.deepEqual(got.maint[0], { on: true });
  const d2 = connect('/display', { token: DISPLAY_TOKEN });
  assert.equal((await new Promise((res) => d2.once('config', res))).maintenance, true, '새로 연 표시 화면도');
  assert.deepEqual((await ask(admin, 'emergency', { key: 'nope', on: true })).ok, false);
  assert.deepEqual((await ask(admin, 'emergency', { key: 'maintenance', on: 'yes' })).ok, false);
  assert.equal(g.camMode, 'auto');
  const hist = fs.readFileSync(path.join(dataDir, 'settings-history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const em = hist.filter((h) => h.by === 'emergency').map((h) => `${h.key}:${h.old}→${h.new}`);
  assert.deepEqual(em, ['emergency.touchOnly:false→true', 'aimEngine:gyro→touch', 'emergency.touchOnly:true→false', 'aimEngine:touch→gyro', 'camMode:auto→off', 'emergency.camOff:false→true', 'camMode:off→auto', 'emergency.camOff:true→false', 'emergency.maintenance:false→true']);
  // 스위치로 끈 뒤 운영자가 카메라 모드를 직접 바꾸면 '스위치로 껐음' 표시는 지움
  r = await ask(admin, 'emergency', { key: 'camOff', on: true });
  assert.equal(r.emergency.camOffBySwitch, true);
  await ask(admin, 'setCamMode', { camMode: 'off' });
  const st2 = await new Promise((res) => admin.once('state', res));
  assert.deepEqual([st2.emergency.camOff, st2.emergency.camOffBySwitch], [true, false], '평소 설정 off는 경고가 아님');
});

/** 작은 data 폴더 */
function seedData(dir) {
  const w = (rel, text) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  w('canvas/strokes-2027-01-08.jsonl', '{"n":1}\n{"n":2}\n');
  w('canvas/current.json', '{"version":3,"head":2}');
  w('canvas/bake/bake-2.png', Buffer.alloc(1000, 7));
  w('inputlog/2027-01-08.jsonl', '{"id":"a"}\n');
  w('measure/2027-01-08.jsonl', '{"m":1}\n');
  w('settings.json', '{"camMode":"auto"}');
  w('settings-history.jsonl', '{"key":"camMode"}\n');
  w('snapshots/2027-01-08/000001.jpg', 'jpg'); // 백업하지 않음
  w('devicetests.jsonl', '{}\n'); // 백업하지 않음
}
const tree = (dir, keep) => Object.fromEntries(Object.entries(listDataFiles(dir)).filter(([k]) => !keep || keep(k)).map(([k]) => [k, fs.readFileSync(path.join(dir, k)).toString('base64')]));

test('AY-3 백업: 처음은 전부, 다음은 바뀐 파일만 (목록은 전체), 폴더 이름은 서버 시간대', async (t) => {
  const root = tmp(t, 'bk');
  const dataDir = path.join(root, 'data'), dir = path.join(root, 'usb');
  seedData(dataDir);
  let now = Date.parse('2027-01-08T10:00:00+09:00');
  const logs = [];
  const b = createBackup({ dataDir, timezone: 'Asia/Tokyo', backup: { dir, everyMs: 3600e3 } }, { now: () => now, log: (m) => logs.push(m), warn: (m) => logs.push(m) });
  assert.equal(backupStamp(now, 'Asia/Tokyo'), '2027-01-08_100000');
  const r1 = await b.run('test');
  assert.equal(r1.lastFolder, '2027-01-08_100000');
  assert.equal(r1.lastFiles, 7, 'canvas·inputlog·measure·settings 두 파일 (스냅샷·기기 시험 기록은 빼고)');
  assert.equal(r1.lastCopied, 7);
  // 한 시간 뒤: 기록 파일 하나에 덧붙이고 새 파일 하나
  now += 3600e3;
  fs.appendFileSync(path.join(dataDir, 'canvas/strokes-2027-01-08.jsonl'), '{"n":3}\n');
  fs.writeFileSync(path.join(dataDir, 'inputlog/2027-01-08.jsonl'), '{"id":"a"}\n{"id":"b"}\n');
  const r2 = await b.run('test');
  assert.equal(r2.lastFolder, '2027-01-08_110000');
  assert.equal(r2.lastFiles, 7);
  assert.equal(r2.lastCopied, 2, '바뀐 2개만');
  assert.deepEqual(fs.readdirSync(path.join(dir, '2027-01-08_110000')).sort(), ['backup.json', 'canvas', 'inputlog']);
  const m = readManifest(path.join(dir, '2027-01-08_110000'));
  assert.equal(m.files['canvas/current.json'].in, '2027-01-08_100000');
  assert.equal(m.files['canvas/strokes-2027-01-08.jsonl'].in, '2027-01-08_110000');
  assert.deepEqual(listBackups(dir), ['2027-01-08_100000', '2027-01-08_110000']);
  // 서버를 다시 켜도 마지막 백업을 안다
  const b2 = createBackup({ dataDir, timezone: 'Asia/Tokyo', backup: { dir } }, { now: () => now, log: () => {} });
  assert.equal(b2.status().lastFolder, '2027-01-08_110000');
  assert.equal(b2.status().lastOk, m.at);
});

test('AY-3 백업 실패: 경고만 남기고 던지지 않음, 상태에 오류. BACKUP_DIR 없으면 꺼짐', async (t) => {
  const root = tmp(t, 'bkf');
  const dataDir = path.join(root, 'data');
  seedData(dataDir);
  const notDir = path.join(root, 'file-not-dir');
  fs.writeFileSync(notDir, 'x');
  const warns = [];
  const b = createBackup({ dataDir, timezone: 'Asia/Tokyo', backup: { dir: notDir } }, { log: () => {}, warn: (m) => warns.push(m) });
  const r = await b.run();
  assert.ok(r.lastError);
  assert.equal(r.lastOk, null);
  assert.match(warns[0], /⚠ 백업 실패/);
  const off = createBackup({ dataDir, timezone: 'Asia/Tokyo', backup: { dir: '' } });
  assert.equal(off.enabled, false);
  assert.equal((await off.run()).error, 'disabled');
});

test('AY-3 되살리기: 지금 data는 archive로 옮기고, 백업 시각의 전체 파일 (앞 폴더 파일 포함), 빠진 파일이면 아무것도 안 바꿈', async (t) => {
  const root = tmp(t, 'rs');
  const dataDir = path.join(root, 'data'), dir = path.join(root, 'usb');
  seedData(dataDir);
  let now = Date.parse('2027-01-08T10:00:00+09:00');
  const b = createBackup({ dataDir, timezone: 'Asia/Tokyo', backup: { dir } }, { now: () => now, log: () => {} });
  await b.run();
  now += 3600e3;
  fs.appendFileSync(path.join(dataDir, 'canvas/strokes-2027-01-08.jsonl'), '{"n":3}\n');
  await b.run();
  const atBackup = tree(dataDir);
  // 그 뒤 data가 망가짐
  fs.writeFileSync(path.join(dataDir, 'canvas/current.json'), 'broken');
  fs.rmSync(path.join(dataDir, 'inputlog'), { recursive: true });
  const plan = planRestore(path.join(dir, '2027-01-08_110000'));
  assert.deepEqual(plan.missing, []);
  assert.equal(plan.files.length, 7);
  const r = applyRestore(plan, dataDir, { stamp: 'T1' });
  assert.deepEqual(r.moved.sort(), ['canvas', 'measure', 'settings-history.jsonl', 'settings.json'].sort());
  assert.equal(fs.readFileSync(path.join(dataDir, 'archive/T1_before-restore/canvas/current.json'), 'utf8'), 'broken', '망가진 것도 지우지 않고 보관');
  const keep = (k) => !k.startsWith('archive/');
  assert.deepEqual(tree(dataDir, keep), atBackup, '백업 시각과 같은 파일');
  // 앞 폴더가 없으면 (USB에 마지막 폴더만 복사함) 빠진 파일을 알려 준다
  fs.rmSync(path.join(dir, '2027-01-08_100000'), { recursive: true });
  const p2 = planRestore(path.join(dir, '2027-01-08_110000'));
  assert.ok(p2.missing.length >= 5);
  assert.throws(() => planRestore(root), /backup\.json|ENOENT/);
});

test('AY 운영자 소켓: 현장 점검 10항목, 지금 백업 (BACKUP_DIR 없음 → 꺼짐 / 있음 → 폴더)', async (t) => {
  const root = tmp(t, 'sock');
  const off = start(t, {});
  const a1 = off.connect('/admin', { password: ADMIN_PASSWORD });
  const st = await new Promise((r) => a1.once('state', r));
  assert.equal(st.backup.enabled, false);
  assert.deepEqual(st.emergency, { joinPaused: false, touchOnly: false, camOff: true, camOffBySwitch: false, maintenance: false }, '평소 camMode off: 눌림이지만 경고 아님');
  assert.equal((await ask(a1, 'backupNow', null)).error, 'disabled');
  const sc = await ask(a1, 'siteCheck', { now: Date.now(), offsetMin: -new Date().getTimezoneOffset() });
  assert.equal(sc.checks.length, 10);
  const ids = byId(sc.checks);
  assert.equal(ids.secrets.status, 'pass', `시험 비밀번호는 기본값이 아님: ${ids.secrets.detail}`);
  assert.equal(ids.display.status, 'fail', '표시 화면 없음');
  assert.equal(ids.backup.status, 'warn');
  const on = start(t, { backup: { dir: path.join(root, 'usb'), everyMs: 3600e3, firstDelayMs: 3600e3 } });
  const a2 = on.connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => a2.once('state', r));
  const r = await ask(a2, 'backupNow', null);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(listBackups(path.join(root, 'usb')).length, 1);
  assert.ok(r.backup.lastFiles >= 1);
});

test('AY-3 현장 설정 묶음에 BACKUP_DIR(비우면 꺼짐), npm run restore', () => {
  const ex = Object.fromEntries(parseEnv(fs.readFileSync(new URL('../config/tokyo.env.example', import.meta.url), 'utf8')));
  assert.equal(ex.BACKUP_DIR, '');
  assert.equal(config.backup.everyMs, 60 * 60 * 1000);
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts.restore, 'node scripts/restore.mjs');
});
