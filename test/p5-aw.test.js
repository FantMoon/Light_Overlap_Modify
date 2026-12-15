// P5 AW 장애 복구 시험: 강제 종료(kill -9) 뒤 다시 켜기, 공유기 재시작(모든 폰이 한꺼번에 끊김),
// 투사 보정을 settings.json에도 (표시 화면 저장·운영자 내보내기·불러오기·변경 이력), 표시 화면 상태 보고,
// 키오스크 도우미(브라우저 찾기·명령줄·프로필). 표시 화면의 WebGL 잃음·멈춤 감시·오래 끊김은 E2E(test/e2e/p5-tokyo.e2e.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io } from 'socket.io-client';
import { config } from '../server/config.js';
import { checkWarp, createSettings } from '../server/settings.js';
import { spawnServer } from '../scripts/lib/server-child.mjs';
import { findBrowser, kioskArgs, prepareProfile, BROWSERS } from '../scripts/display-kiosk.mjs';
import { start, ask, until, ADMIN_PASSWORD, DISPLAY_TOKEN } from './helpers.js';

const tmp = (t, tag) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `gyeopbit-aw-${tag}-`));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 실제 폰처럼: 연결될 때마다 hello (phone.js와 같음) */
function phone(base, clientId, opts = {}) {
  const s = io(`${base}/phone`, { transports: ['websocket'], reconnection: true, reconnectionDelay: 200, reconnectionDelayMax: 400, forceNew: true, ...opts });
  const st = { connects: 0, hello: null, hellos: [] };
  s.on('connect', () => {
    st.connects++;
    s.emit('hello', { clientId, lang: 'ko', ua: 'p5-aw' }, (r) => { st.hello = r; st.hellos.push(r); });
  });
  return { s, st };
}
/** 획 하나: 누르고 몇 점 움직이고 뗌 */
function strokeOn(s, x, y, up = true) {
  for (let k = 0; k < 4; k++) s.emit('pointer', { x: x + k * 0.01, y, down: true, tool: 'pen', style: 'brush', width: 'm', src: 'touch', t: Date.now() });
  if (up) s.emit('pointer', { x, y, down: false, tool: 'pen', style: 'brush', width: 'm', src: 'touch', t: Date.now() });
}
const displayFull = (base) => new Promise((resolve, reject) => {
  const d = io(`${base}/display`, { auth: { token: DISPLAY_TOKEN }, transports: ['websocket'], reconnection: false, forceNew: true });
  const timer = setTimeout(() => { d.close(); reject(new Error('canvas:full 안 옴')); }, 10000);
  d.once('canvas:full', (full) => { clearTimeout(timer); d.close(); resolve(full); });
});

test('AW kill -9: 마른 획은 모두, 그리던 획은 wetSaveMs 안의 것만 잃음, 폰은 저절로 다시 붙고 같은 색', async (t) => {
  const dataDir = tmp(t, 'kill');
  const overrides = { bake: { ...config.bake, wetSaveMs: 300 } };
  const o = { dataDir, overrides, displayToken: DISPLAY_TOKEN, adminPassword: ADMIN_PASSWORD };
  let srv = spawnServer(o);
  t.after(() => { try { srv.child.kill('SIGKILL'); } catch { /* 이미 꺼짐 */ } });
  const { port } = await srv.wait('ready');
  const base = `http://127.0.0.1:${port}`;

  const A = phone(base, 'aw-A');
  const B = phone(base, 'aw-B');
  t.after(() => { A.s.close(); B.s.close(); });
  await until(() => A.st.hello && B.st.hello, 10000);
  const ja = await ask(A.s, 'join', { hue: 123, family: 'warm', source: 'face' });
  const jb = await ask(B.s, 'join', { hue: 250, family: 'cool', source: 'face' });
  assert.equal(ja.state, 'active');
  assert.equal(jb.state, 'active');
  // A: 두 획 그리고 끝 → 마른 획 2 (기록 파일에 바로)
  strokeOn(A.s, 0.2, 0.3);
  strokeOn(A.s, 0.25, 0.35);
  const ended = new Promise((r) => A.s.once('ended', r));
  A.s.emit('finish');
  await ended;
  // B: 두 획 그리고 그리는 중 (젖은 획) → wet.json·색(2초 안 상태 저장)이 디스크에 닿을 때까지
  strokeOn(B.s, 0.6, 0.5);
  strokeOn(B.s, 0.65, 0.55);
  await sleep(2600);
  // 강제 종료 직전에 그은 획은 잃어도 된다 (wetSaveMs 안)
  strokeOn(B.s, 0.7, 0.6);
  srv.child.kill('SIGKILL'); // Windows: TerminateProcess (= kill -9, 저장할 틈 없음)
  await srv.exited;
  await until(() => !A.s.connected && !B.s.connected, 5000);

  // 같은 포트로 다시 켬 (현장: 작업 스케줄러·npm start). 폰은 저절로 다시 붙는다
  srv = spawnServer({ ...o, port });
  await srv.wait('ready');
  const full = await displayFull(base);
  const owners = full.dry.map((s) => s.clientId);
  assert.equal(owners.filter((c) => c === 'aw-A').length, 2, 'A의 마른 획 2개 그대로');
  const bCount = owners.filter((c) => c === 'aw-B').length;
  assert.ok(bCount >= 2 && bCount <= 3, `B의 그리던 획은 마른 획으로 (저장된 2개, 마지막은 잃어도 됨): ${bCount}`);
  assert.deepEqual(full.dry.map((s) => s.n), full.dry.map((_, i) => i + 1), '번호가 이어짐');
  await until(() => A.st.hellos.length >= 2 && B.st.hellos.length >= 2, 10000);
  assert.equal(B.st.hello.status.hue, 250, 'B: 다시 붙으면 서버가 기억한 색');
  assert.equal(A.st.hello.status.hue, 123);
  const again = await ask(B.s, 'join', { hue: 10, family: 'warm', source: 'face' });
  assert.equal(again.state, 'active');
  assert.equal(again.hue, 250, '다시 참여해도 같은 색 (새 값은 무시)');
  const stats = await srv.ask('stats');
  assert.equal(stats.errors, 0, JSON.stringify(stats.lastErrors));
  await srv.ask('exit');
});

test('AW 공유기 재시작: 모든 폰이 한꺼번에 끊겨도 graceMs 안에 다시 붙으면 그리던 자리·대기 순서 그대로', async (t) => {
  const { srv, base } = start(t, { maxActive: 1, graceMs: 5000 });
  const ps = ['r1', 'r2', 'r3'].map((id) => phone(base, id));
  t.after(() => ps.forEach((p) => p.s.close()));
  await until(() => ps.every((p) => p.st.hello));
  const js = [];
  for (const p of ps) js.push(await ask(p.s, 'join', { hue: 30 + js.length * 100, family: 'warm', source: 'face' }));
  assert.deepEqual(js.map((j) => j.state), ['active', 'queued', 'queued']);
  // 공유기가 꺼짐: 소켓이 모두 끊김 (서버 쪽에서 끊어 폰은 저절로 다시 붙는다)
  for (const s of srv.io.of('/phone').sockets.values()) s.disconnect(true);
  // 서버가 끊은 소켓은 socket.io가 다시 붙지 않으므로, 폰이 새로 붙는 것처럼 connect()
  await until(() => ps.every((p) => !p.s.connected));
  const g = srv.gallery;
  assert.equal(g.participants.get('r1').connected, false, '끊겼어도 자리는 지킴');
  assert.equal(g.queue.length, 2);
  for (const p of ps) { p.st.hello = null; p.s.connect(); }
  await until(() => ps.every((p) => p.st.hello));
  assert.deepEqual(ps.map((p) => p.st.hello.status.state), ['active', 'queued', 'queued']);
  assert.deepEqual(ps.slice(1).map((p) => p.st.hello.status.position), [1, 2], '대기 순서 그대로');
  assert.equal(g.participants.get('r1').connected, true);
});

test('AW 투사 보정 값 확인: 네 모서리(또는 null)·화면 크기', () => {
  const corners = [[0, 0], [100, 0], [100, 50], [0, 50]];
  assert.equal(checkWarp({ corners, viewport: { w: 1920, h: 1080 } }), null);
  assert.equal(checkWarp({ corners: null, viewport: null }), null);
  assert.equal(checkWarp(null), 'not-object');
  assert.equal(checkWarp({ corners: corners.slice(0, 3) }), 'bad-corners');
  assert.equal(checkWarp({ corners: [[0, 0], [1, 'x'], [1, 1], [0, 1]] }), 'bad-corners');
  assert.equal(checkWarp({ corners: [[0, 0], [1, 0], [1, NaN], [0, 1]] }), 'bad-corners');
  assert.equal(checkWarp({ corners, viewport: { w: 0, h: 10 } }), 'bad-viewport');
});

test('AW 투사 보정 settings.json: 같은 값이면 이력 없음, 다시 켜도 남음, 고급 설정 일괄 적용으로는 바뀌지 않음', (t) => {
  const dataDir = tmp(t, 'set');
  const cfg = { ...config, dataDir };
  const logs = [];
  const s = createSettings(cfg, { log: (m) => logs.push(m) });
  assert.equal(s.warp, null);
  const w = { corners: [[10.04, 20], [1900, 15], [1910, 1070], [5, 1075]], viewport: { w: 1920, h: 1080 } };
  assert.deepEqual(s.setWarp(w, 'display'), { ok: true, changed: true });
  assert.deepEqual(s.setWarp(w, 'display'), { ok: true, changed: false });
  assert.deepEqual(s.setWarp({ corners: 'x' }), { ok: false, error: 'bad-corners' });
  assert.deepEqual(s.warp.corners[0], [10, 20], '0.1px로 반올림');
  assert.equal(s.set({ warp: { corners: null, viewport: null } }), false, '설정 일괄 저장으로는 안 바뀜');
  assert.deepEqual(s.warp.corners[0], [10, 20]);
  const hist = fs.readFileSync(s.historyFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(hist.length, 1);
  assert.equal(hist[0].key, 'warp');
  assert.equal(hist[0].by, 'display');
  assert.equal(hist[0].old, null);
  const s2 = createSettings(cfg, { log: (m) => logs.push(m) });
  s2.load();
  assert.deepEqual(s2.warp.corners, s.warp.corners);
  assert.deepEqual(logs, []);
});

test('AW 투사 보정 서버: 표시 화면이 보내면 저장 → 새 표시 화면 config에, 운영자 내보내기·불러오기 → 표시 화면에 warp', async (t) => {
  const { connect, dataDir } = start(t);
  const d1 = connect('/display', { token: DISPLAY_TOKEN });
  await new Promise((r) => d1.once('config', r));
  const corners = [[12, 8], [1890, 4], [1900, 1060], [3, 1072]];
  d1.emit('warp:save', { corners, viewport: { w: 1920, h: 1080 } });
  const warpOnDisk = () => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).warp; } catch { return null; } };
  await until(() => warpOnDisk());
  const onDisk = warpOnDisk();
  assert.deepEqual(onDisk.corners, corners);
  // 새 프로필(키오스크)로 붙은 표시 화면은 config로 받는다
  const d2 = connect('/display', { token: DISPLAY_TOKEN });
  const c2 = await new Promise((r) => d2.once('config', r));
  assert.deepEqual(c2.warp.corners, corners);
  assert.equal(c2.watchdog.noFrameMs, config.display.watchdog.noFrameMs);
  // 운영자 내보내기
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => admin.once('state', r));
  const got = await ask(admin, 'warp:get', null);
  assert.deepEqual(got.warp.corners, corners);
  // 불러오기: 내보낸 파일 모양 { kind, warp } → 모든 표시 화면에 'warp'
  const pushed = [];
  d1.on('warp', (w) => pushed.push(w));
  d2.on('warp', (w) => pushed.push(w));
  const other = [[0, 0], [1920, 0], [1920, 1080], [0, 1080]];
  const r = await ask(admin, 'warp:import', { kind: 'gyeopbit-warp', warp: { corners: other, viewport: { w: 1920, h: 1080 } } });
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  await until(() => pushed.length === 2);
  assert.deepEqual(pushed[0].corners, other);
  const bad = await ask(admin, 'warp:import', { kind: 'gyeopbit-warp', warp: { corners: [[0, 0]] } });
  assert.deepEqual(bad, { ok: false, error: 'bad-corners' });
  const hist = fs.readFileSync(path.join(dataDir, 'settings-history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(hist.map((h) => [h.key, h.by]), [['warp', 'display'], ['warp', 'import']]);
});

test('AW 표시 화면 상태: display:health → /api/display/health (토큰 필요), 끊기면 빠짐', async (t) => {
  const { base, connect } = start(t);
  assert.equal((await fetch(`${base}/api/display/health`)).status, 401);
  const d = connect('/display', { token: DISPLAY_TOKEN });
  await new Promise((r) => d.once('config', r));
  d.emit('display:health', { fps: 59.8, frames: 299, glLost: false, glRestores: 1, webgl: 'ANGLE (NVIDIA)', baseN: 12, reloads: 2, lastReload: 'freeze', wakeLock: 'on', warp: true, junk: 'x'.repeat(5000), heapMB: 'big' });
  const H = { 'X-Display-Token': DISPLAY_TOKEN };
  let h;
  for (let i = 0; i < 100; i++) {
    h = await (await fetch(`${base}/api/display/health`, { headers: H })).json();
    if (h.displays.length) break;
    await sleep(20);
  }
  assert.equal(h.displays.length, 1);
  const x = h.displays[0];
  assert.equal(x.fps, 59.8);
  assert.equal(x.reloads, 2);
  assert.equal(x.lastReload, 'freeze');
  assert.equal(x.heapMB, null, '숫자가 아니면 null');
  assert.equal(x.junk, undefined, '정해진 칸만');
  assert.ok(x.ageMs >= 0 && x.ageMs < 5000);
  d.close();
  for (let i = 0; i < 100; i++) {
    h = await (await fetch(`${base}/api/display/health`, { headers: H })).json();
    if (!h.displays.length) break;
    await sleep(20);
  }
  assert.equal(h.displays.length, 0);
});

test('AW 폰: 오래 끊김 안내 시간(lostLongMs)을 /api/config로', async (t) => {
  const { base } = start(t);
  const c = await (await fetch(`${base}/api/config`)).json();
  assert.equal(c.lostLongMs, config.phone.lostLongMs);
});

test('AW 키오스크: 크롬 → 엣지 순서, 경로 지정, 명령줄(번역·복원 팝업 끔, 자동 재생, 따로 둔 프로필, 키오스크)', (t) => {
  const has = (list) => (p) => list.includes(p);
  const chrome = BROWSERS.chrome[0], edge = BROWSERS.edge[0];
  assert.deepEqual(findBrowser(null, has([chrome, edge])), { kind: 'chrome', exe: chrome });
  assert.deepEqual(findBrowser(null, has([edge])), { kind: 'edge', exe: edge });
  assert.equal(findBrowser(null, has([])), null);
  assert.deepEqual(findBrowser('edge', has([chrome, edge])), { kind: 'edge', exe: edge });
  assert.deepEqual(findBrowser('D:\\x\\msedge.exe', has(['D:\\x\\msedge.exe'])), { kind: 'edge', exe: 'D:\\x\\msedge.exe' });
  assert.equal(findBrowser('D:\\none.exe', has([])), null);
  const a = kioskArgs({ url: 'http://localhost:3000/display?token=t', profile: 'P', kind: 'edge', position: { x: -2560, y: 5 } });
  for (const want of ['--user-data-dir=P', '--kiosk', '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--hide-crash-restore-bubble', '--edge-kiosk-type=fullscreen', '--window-position=-2560,5']) assert.ok(a.includes(want), want);
  assert.ok(a.some((x) => x.startsWith('--disable-features=') && x.includes('Translate')));
  assert.equal(a.at(-1), 'http://localhost:3000/display?token=t', '주소는 맨 끝');
  assert.ok(!kioskArgs({ url: 'u', profile: 'P', kind: 'chrome' }).some((x) => x.startsWith('--edge-')));
  // 프로필: 비정상 종료 표시를 지우고 번역을 끔 (다른 설정은 그대로)
  const prof = tmp(t, 'kiosk');
  fs.mkdirSync(path.join(prof, 'Default'));
  fs.writeFileSync(path.join(prof, 'Default', 'Preferences'), JSON.stringify({ profile: { exit_type: 'Crashed', name: 'x' }, keep: 1 }));
  prepareProfile(prof);
  const p = JSON.parse(fs.readFileSync(path.join(prof, 'Default', 'Preferences'), 'utf8'));
  assert.equal(p.profile.exit_type, 'Normal');
  assert.equal(p.profile.name, 'x');
  assert.equal(p.translate.enabled, false);
  assert.equal(p.keep, 1);
});
