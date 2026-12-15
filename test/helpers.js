// 서버를 실제로 켜서 확인하는 테스트(auth, measure)가 함께 쓰는 도우미.
// 이름이 *.test.js가 아니므로 npm test가 따로 실행하지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io } from 'socket.io-client';
import { config } from '../server/config.js';
import { startServer } from '../server/app.js';

export const DISPLAY_TOKEN = 'display-test-token';
export const ADMIN_PASSWORD = 'admin-test-password';

/**
 * 테스트마다 임시 data 폴더와 임의 포트로 서버를 켜고, 끝나면 close()로 끈다.
 * extra.dataDir를 주면 그 폴더를 쓴다 (서버를 두 번 켜서 파일이 남는지 볼 때).
 */
export function start(t, extra = {}) {
  // 서버 안내문·로그를 끈다. `node --test <파일>`로 따로 돌릴 때 실행기는 자식 프로세스의 stdout으로
  // 결과를 주고받는데, 한글로 시작하는 로그가 섞이면 Windows에서 가끔 'Unable to deserialize cloned data'
  // 오류가 난다 (원인은 test/run-all.mjs 머리말. npm test는 한 프로세스에서 돌아서 이 문제가 없다).
  for (const m of ['log', 'warn']) t.mock.method(console, m, () => {});
  const dataDir = extra.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-auth-'));
  const srv = startServer(
    { ...config, displayToken: DISPLAY_TOKEN, adminPassword: ADMIN_PASSWORD, debugToken: '', publicUrl: '', supabaseUrl: '', ...extra, dataDir },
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
  return { srv, base, connect, dataDir };
}

/** 첫 번째로 일어난 일을 돌려준다: 'error:<메시지>' 또는 { event, payload } */
export const outcome = (socket, event) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`시간 초과: ${event}`)), 3000);
  socket.once('connect_error', (e) => { clearTimeout(timer); resolve(`error:${e.message}`); });
  socket.once(event, (payload) => { clearTimeout(timer); resolve({ event, payload }); });
});

/** ack를 받는 emit을 Promise로 */
export const ask = (socket, event, ...args) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`시간 초과: ${event}`)), 3000);
  socket.emit(event, ...args, (res) => { clearTimeout(timer); resolve(res); });
});

/** cond()가 참이 될 때까지 기다린다 (최대 ms) */
export async function until(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('시간 초과: 조건');
    await new Promise((r) => setTimeout(r, 10));
  }
}
