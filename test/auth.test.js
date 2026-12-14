import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io } from 'socket.io-client';
import { config } from '../server/config.js';
import { startServer } from '../server/app.js';

const DISPLAY_TOKEN = 'display-test-token';
const ADMIN_PASSWORD = 'admin-test-password';

// 테스트마다 임시 data 폴더와 임의 포트로 서버를 켜고, 끝나면 close()로 끈다.
function start(t, extra = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-auth-'));
  const srv = startServer(
    { ...config, dataDir, displayToken: DISPLAY_TOKEN, adminPassword: ADMIN_PASSWORD, debugToken: '', publicUrl: '', supabaseUrl: '', ...extra },
    { port: 0 },
  );
  const sockets = [];
  t.after(async () => {
    sockets.forEach((s) => s.close());
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${srv.http.address().port}`;
  const connect = (nsp, auth) => {
    const s = io(base + nsp, { auth, transports: ['websocket'], reconnection: false, forceNew: true });
    sockets.push(s);
    return s;
  };
  return { srv, base, connect };
}

/** 첫 번째로 일어난 일을 돌려준다: 'error:<메시지>' 또는 '<이벤트>' */
const outcome = (socket, event) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`시간 초과: ${event}`)), 3000);
  socket.once('connect_error', (e) => { clearTimeout(timer); resolve(`error:${e.message}`); });
  socket.once(event, (payload) => { clearTimeout(timer); resolve({ event, payload }); });
});

test('표시 화면: 토큰 없이 또는 틀린 토큰으로 /display에 접속하면 unauthorized로 거절된다', async (t) => {
  const { connect } = start(t);
  assert.equal(await outcome(connect('/display', {}), 'config'), 'error:unauthorized');
  assert.equal(await outcome(connect('/display', { token: 'wrong' }), 'config'), 'error:unauthorized');
});

test('표시 화면: 올바른 토큰으로 접속하면 config 이벤트를 받는다', async (t) => {
  const { connect } = start(t);
  const res = await outcome(connect('/display', { token: DISPLAY_TOKEN }), 'config');
  assert.equal(res.event, 'config');
  assert.equal(res.payload.w, config.canvasW);
});

test('표시 화면 토큰을 주지 않으면 서버가 만들어 쓴다 (빈 토큰은 통과하지 않음)', async (t) => {
  const { srv, connect } = start(t, { displayToken: '' });
  assert.ok(srv.cfg.displayToken.length >= 12);
  assert.equal(await outcome(connect('/display', { token: '' }), 'config'), 'error:unauthorized');
  assert.equal((await outcome(connect('/display', { token: srv.cfg.displayToken }), 'config')).event, 'config');
});

test('스냅샷: 토큰 없는 POST /api/snapshot은 401, 맞는 토큰이면 저장된다', async (t) => {
  const { base, srv } = start(t);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const post = (headers) => fetch(`${base}/api/snapshot`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', ...headers }, body: jpeg });
  assert.equal((await post({})).status, 401);
  assert.equal((await post({ 'X-Display-Token': 'wrong' })).status, 401);
  assert.equal(fs.existsSync(srv.store.latestSnapshotPath()), false, '거절된 이미지는 저장되지 않는다');
  const ok = await post({ 'X-Display-Token': DISPLAY_TOKEN });
  assert.equal(ok.status, 200);
  assert.ok((await ok.json()).file.endsWith('.jpg'));
});

test('스냅샷 미리보기: key가 운영자 비밀번호나 표시 화면 토큰일 때만 받을 수 있다', async (t) => {
  const { base, srv } = start(t);
  srv.store.saveSnapshot(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const get = (q) => fetch(`${base}/api/snapshot/latest.jpg${q}`).then((r) => r.status);
  assert.equal(await get(''), 401);
  assert.equal(await get('?key=wrong'), 401);
  assert.equal(await get(`?key=${encodeURIComponent(ADMIN_PASSWORD)}`), 200);
  assert.equal(await get(`?key=${encodeURIComponent(DISPLAY_TOKEN)}`), 200);
});

test('운영자: 비밀번호가 틀리면 /admin 접속이 거절되고, 맞으면 state를 받는다', async (t) => {
  const { connect } = start(t);
  assert.equal(await outcome(connect('/admin', { password: 'wrong' }), 'state'), 'error:unauthorized');
  assert.equal(await outcome(connect('/admin', {}), 'state'), 'error:unauthorized');
  assert.equal((await outcome(connect('/admin', { password: ADMIN_PASSWORD }), 'state')).event, 'state');
});

test('디버그 확인: DEBUG_TOKEN이 비어 있으면 항상 false, 설정되면 같은 값일 때만 true', async (t) => {
  const off = start(t);
  const check = (base, token) => fetch(`${base}/api/debug-check?token=${encodeURIComponent(token)}`).then((r) => r.json());
  assert.deepEqual(await check(off.base, ''), { ok: false });
  assert.deepEqual(await check(off.base, 'anything'), { ok: false });

  const on = start(t, { debugToken: 'dbg' });
  assert.deepEqual(await check(on.base, 'dbg'), { ok: true });
  assert.deepEqual(await check(on.base, 'dbgx'), { ok: false });
});
