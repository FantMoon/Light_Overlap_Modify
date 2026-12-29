// P4 AM: 직접 HTTPS (HTTPS_CERT·HTTPS_KEY). 자체 서명 인증서를 시험 안에서 만들어 https 서버·Socket.io(wss)·
// http → https 넘기기(HTTP_REDIRECT_PORT)를 확인한다. 인증서는 openssl 없이 Node로 만든다 (test/helpers/selfsigned.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import https from 'node:https';
import tls from 'node:tls';
import crypto from 'node:crypto';
import http from 'node:http';
import { io } from 'socket.io-client';
import { makeSelfSigned } from './helpers/selfsigned.js';
import { start, outcome, DISPLAY_TOKEN } from './helpers.js';
import { loadTls } from '../server/app.js';
import { httpsProblems } from '../server/boot.js';

function certFiles(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-tls-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { cert, key } = makeSelfSigned();
  const certPath = path.join(dir, 'cert.pem'), keyPath = path.join(dir, 'key.pem');
  fs.writeFileSync(certPath, cert);
  fs.writeFileSync(keyPath, key);
  return { cert, certPath, keyPath, dir };
}

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});

/** 인증서를 믿을 만한 것(ca)으로 넘겨 진짜로 검증하며 요청 */
const get = (mod, url, opts = {}) => new Promise((resolve, reject) => {
  const req = mod.get(url, opts, (res) => {
    const encrypted = !!res.socket?.encrypted;
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { body += c; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body, encrypted }));
  });
  req.on('error', reject);
});

test('loadTls·httpsProblems: 둘 다 비면 http, 하나만 있거나 파일이 없으면 이유', (t) => {
  const { certPath, keyPath, dir } = certFiles(t);
  assert.equal(loadTls({ cert: '', key: '' }), null);
  assert.equal(loadTls(undefined), null);
  assert.throws(() => loadTls({ cert: certPath, key: '' }), /둘 다 주어야 합니다 \(지금: HTTPS_CERT만\)/);
  const missing = path.join(dir, 'none.pem');
  assert.throws(() => loadTls({ cert: certPath, key: missing }), (e) => e.message.includes('HTTPS_KEY 파일을 읽지 못했습니다') && e.message.includes(missing));
  assert.deepEqual(httpsProblems({ https: { cert: certPath, key: keyPath } }), []);
  assert.equal(httpsProblems({ https: { cert: '', key: keyPath } }).length, 1);
  assert.ok(loadTls({ cert: certPath, key: keyPath }).cert.length > 100);
});

test('시험용 인증서: 무작위 일련번호가 0으로 시작해도 읽힌다 (illegal padding 방지)', (t) => {
  for (const first of [0x00, 0x80, 0xff]) {
    const m = t.mock.method(crypto, 'randomBytes', (n) => { const b = Buffer.alloc(n, 1); b[0] = first; return b; });
    const pair = makeSelfSigned();
    m.mock.restore();
    assert.ok(tls.createSecureContext(pair));
  }
});

test('직접 HTTPS: 같은 포트에서 페이지·API·Socket.io(wss), 공개 주소는 https, http 넘기기는 HTTP_REDIRECT_PORT가 있을 때만', async (t) => {
  const { cert, certPath, keyPath } = certFiles(t);
  const redirectPort = await freePort();
  const { srv } = start(t, { https: { cert: certPath, key: keyPath, redirectPort } });
  assert.equal(srv.https, true);
  await new Promise((r) => (srv.http.listening ? r() : srv.http.once('listening', r)));
  const port = srv.http.address().port;
  const base = `https://127.0.0.1:${port}`;

  // 인증서를 ca로 넘겨 검증까지 (이름 IP:127.0.0.1)
  const page = await get(https, `${base}/`, { ca: cert });
  assert.equal(page.status, 200);
  assert.ok(page.encrypted);
  const cfgRes = await get(https, `${base}/api/config`, { ca: cert });
  assert.equal(JSON.parse(cfgRes.body).publicUrl, base, '요청 주소가 https로 잡힘');
  // 검증 없이 믿지 않는 클라이언트는 거부 (자체 서명)
  await assert.rejects(get(https, `${base}/api/config`), /self[- ]signed|unable to verify|certificate/i);
  // 같은 포트에 평문 http는 안 됨
  await assert.rejects(get(http, `http://127.0.0.1:${port}/api/config`));

  // Socket.io가 같은 https 서버에 붙어 있음
  const s = io(`${base}/display`, { auth: { token: DISPLAY_TOKEN }, transports: ['websocket'], reconnection: false, forceNew: true, ca: cert });
  t.after(() => s.close());
  const c = await outcome(s, 'config');
  assert.equal(c.event, 'config');
  assert.equal(c.payload.publicUrl, base);

  // 운영자 API도 https라고 알려 준다 (터널 스크립트가 --no-tls-verify를 붙임)
  const info = await new Promise((resolve, reject) => {
    https.get(`${base}/api/admin/public-url`, { ca: cert, headers: { 'x-admin-password': 'admin-test-password' } }, (res) => {
      let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve(JSON.parse(b)));
    }).on('error', reject);
  });
  assert.equal(info.https, true);

  // http → https 넘기기: 경로·물음표 뒤 그대로, 포트만 https 포트로
  await until(() => srv.redirect?.listening);
  const r = await get(http, `http://127.0.0.1:${redirectPort}/display?token=a%20b`);
  assert.equal(r.status, 308);
  assert.equal(r.headers.location, `https://127.0.0.1:${port}/display?token=a%20b`);
});

test('직접 HTTPS: HTTP_REDIRECT_PORT가 없으면 넘기기 서버를 열지 않는다 · 인증서가 없으면 지금처럼 http', async (t) => {
  const { certPath, keyPath } = certFiles(t);
  const a = start(t, { https: { cert: certPath, key: keyPath, redirectPort: 0 } });
  assert.equal(a.srv.https, true);
  assert.equal(a.srv.redirect, null);
  const b = start(t, { https: { cert: '', key: '', redirectPort: 8080 } });
  assert.equal(b.srv.https, false);
  assert.equal(b.srv.redirect, null, '인증서 없이 넘기기만 있으면 무시');
  const res = await fetch(`${b.base}/api/config`);
  assert.equal((await res.json()).publicUrl, b.base);
});

async function until(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('시간 초과');
    await new Promise((r) => setTimeout(r, 10));
  }
}
