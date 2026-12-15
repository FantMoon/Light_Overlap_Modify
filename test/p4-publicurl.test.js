// P4 AL-1·AL-3: 공개 주소(QR) 우선순위·실행 중 변경과 표시 화면 경고 조건.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isLoopbackHost, isPrivateIPv4, qrWarning, normalizePublicUrl } from '../public/shared/publicurl.js';
import { start, outcome, ask, until, DISPLAY_TOKEN, ADMIN_PASSWORD } from './helpers.js';

test('qrWarning: localhost류는 QR 대신 경고(block), http는 작은 경고(note), https는 없음', () => {
  for (const u of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000', 'https://localhost', 'http://0.0.0.0:3000', 'http://app.localhost:3000', 'http://127.1.2.3']) {
    assert.equal(qrWarning(u)?.level, 'block', u);
    assert.equal(qrWarning(u)?.kind, 'localhost', u);
  }
  for (const u of ['http://192.168.0.23:3000', 'http://10.0.0.5:3000', 'http://172.16.1.1', 'http://169.254.1.1', 'http://my-laptop.local:3000', 'http://example.com']) {
    assert.deepEqual([qrWarning(u)?.level, qrWarning(u)?.kind], ['note', 'insecure'], u);
  }
  for (const u of ['https://a-b.trycloudflare.com', 'https://192.168.0.23:3443', 'https://gyeopbit.example.jp']) assert.equal(qrWarning(u), null, u);
  assert.equal(qrWarning(''), null);
  assert.equal(qrWarning('not a url'), null);
});

test('isLoopbackHost·isPrivateIPv4', () => {
  assert.ok(isLoopbackHost('LOCALHOST'));
  assert.ok(isLoopbackHost('[::1]'));
  assert.ok(!isLoopbackHost('192.168.0.1'));
  assert.ok(isPrivateIPv4('172.31.255.1'));
  assert.ok(!isPrivateIPv4('172.32.0.1'));
  assert.ok(!isPrivateIPv4('8.8.8.8'));
  assert.ok(!isPrivateIPv4('192.168.0'));
});

test('normalizePublicUrl: 끝 / 정리, 이상한 값은 null', () => {
  assert.equal(normalizePublicUrl('https://a-b.trycloudflare.com/'), 'https://a-b.trycloudflare.com');
  assert.equal(normalizePublicUrl('  https://x.example/sub/  '), 'https://x.example/sub');
  assert.equal(normalizePublicUrl('http://192.168.0.2:3000'), 'http://192.168.0.2:3000');
  for (const bad of ['', 'ftp://x', 'https://', 'https://u:p@x.example', 'https://x.example/?a=1', 'https://x.example/#h', 'https://x .example', 'javascript:alert(1)', 42, null, `https://x.example/${'a'.repeat(400)}`]) {
    assert.equal(normalizePublicUrl(bad), null, String(bad).slice(0, 30));
  }
});

const post = (base, body, pw = ADMIN_PASSWORD) => fetch(`${base}/api/admin/public-url`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(pw !== null && { 'x-admin-password': pw }) },
  body: JSON.stringify(body),
});

test('공개 주소: 운영자 비밀번호가 있어야 바꾸고, 바꾸면 표시 화면에 config를 다시 보내 QR이 바로 바뀐다', async (t) => {
  const { srv, base, connect } = start(t);
  const display = connect('/display', { token: DISPLAY_TOKEN });
  const first = (await outcome(display, 'config')).payload;
  assert.equal(first.publicUrl, base, '정해 둔 주소가 없으면 표시 화면을 연 주소');
  assert.equal(first.publicUrlSource, 'request');
  assert.equal(qrWarning(first.publicUrl).kind, 'localhost', '127.0.0.1로 연 표시 화면은 경고 대상');
  const got = [];
  display.on('config', (c) => got.push(c));

  // 인증
  assert.equal((await post(base, { url: 'https://evil.example' }, null)).status, 401);
  assert.equal((await post(base, { url: 'https://evil.example' }, 'wrong')).status, 401);
  assert.equal((await fetch(`${base}/api/admin/public-url`)).status, 401);
  assert.equal(srv.publicUrlState().url, null);
  // 잘못된 주소
  const bad = await post(base, { url: 'ftp://x' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'bad-url');

  const ok = await post(base, { url: 'https://calm-sea-words.trycloudflare.com/', by: 'tunnel' });
  assert.equal(ok.status, 200);
  const j = await ok.json();
  assert.equal(j.url, 'https://calm-sea-words.trycloudflare.com');
  assert.equal(j.source, 'tunnel');
  assert.equal(j.displayToken, DISPLAY_TOKEN);
  assert.equal(j.https, false);
  assert.equal(typeof j.port, 'number');
  await until(() => got.length === 1);
  assert.equal(got[0].publicUrl, 'https://calm-sea-words.trycloudflare.com');
  assert.equal(got[0].publicUrlSource, 'tunnel');
  assert.equal(qrWarning(got[0].publicUrl), null);
  // 폰 /api/config와 /qr.svg도 같은 주소
  assert.equal((await (await fetch(`${base}/api/config`)).json()).publicUrl, 'https://calm-sea-words.trycloudflare.com');
  const svg = await (await fetch(`${base}/qr.svg?u=x`)).text();
  assert.match(svg, /^<svg/);

  // 운영자 화면 상태에도 보이고, 운영자 소켓으로도 바꾼다 (by는 늘 admin)
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  const st = (await outcome(admin, 'state')).payload;
  assert.equal(st.publicUrl.url, 'https://calm-sea-words.trycloudflare.com');
  const r = await ask(admin, 'setPublicUrl', { url: 'https://gyeopbit.example.jp' });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'admin');
  await until(() => got.length === 2);
  assert.equal(got[1].publicUrlSource, 'admin');
  assert.equal((await ask(admin, 'setPublicUrl', { url: 'nope' })).error, 'bad-url');
  // 지우면 다시 요청 주소
  assert.equal((await ask(admin, 'setPublicUrl', { url: '' })).ok, true);
  await until(() => got.length === 3);
  assert.equal(got[2].publicUrl, base);
  assert.equal(got[2].publicUrlSource, 'request');
});

test('공개 주소 우선순위: 환경변수 PUBLIC_URL → settings → 요청 주소. 환경변수가 있으면 저장만 하고 경고', async (t) => {
  const { srv, base, connect } = start(t, { publicUrl: 'https://fixed.example/' });
  const display = connect('/display', { token: DISPLAY_TOKEN });
  const first = (await outcome(display, 'config')).payload;
  assert.equal(first.publicUrl, 'https://fixed.example');
  assert.equal(first.publicUrlSource, 'env');
  const r = await (await post(base, { url: 'https://other.trycloudflare.com', by: 'tunnel' })).json();
  assert.equal(r.ok, true);
  assert.equal(r.warning, 'env');
  assert.equal(r.url, 'https://fixed.example', 'QR은 환경변수 그대로');
  assert.equal(r.saved, 'https://other.trycloudflare.com');
  assert.equal(r.envOverride, true);
  assert.equal(srv.publicUrlState().source, 'env');
  assert.equal((await (await fetch(`${base}/api/config`)).json()).publicUrl, 'https://fixed.example');
});

test('운영자가 넣은 주소는 다시 켜도 남고, 터널이 넣은 임시 주소는 다음 실행에서 버린다', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-pub-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  {
    const { srv } = start(t, { dataDir });
    assert.equal(srv.setPublicUrl('https://gyeopbit.example.jp', 'admin').ok, true);
    await srv.close();
  }
  {
    const { srv } = start(t, { dataDir });
    assert.deepEqual([srv.publicUrlState().url, srv.publicUrlState().source], ['https://gyeopbit.example.jp', 'admin']);
    assert.equal(srv.setPublicUrl('https://short-lived.trycloudflare.com', 'tunnel').ok, true);
    await srv.close();
  }
  {
    const { srv } = start(t, { dataDir });
    assert.equal(srv.publicUrlState().url, null, '지난 터널 주소는 이미 죽었으므로 버림');
    assert.equal(srv.publicUrlState().source, 'request');
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
    assert.equal(saved.publicUrl, undefined);
  }
});

test('운영 모드(NODE_ENV=production)에서도 표시 화면은 같은 주소를 받는다 (경고는 표시 화면이 주소로 정함)', async (t) => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  t.after(() => { if (prev === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prev; });
  const { base, connect } = start(t);
  const c = (await outcome(connect('/display', { token: DISPLAY_TOKEN }), 'config')).payload;
  assert.equal(c.publicUrl, base);
  assert.equal(qrWarning(c.publicUrl).level, 'block');
  // 표시 화면 코드에 운영 모드로 경고를 끄는 분기가 없는지
  const js = fs.readFileSync(new URL('../public/display/display.js', import.meta.url), 'utf8');
  const qrPart = js.slice(js.indexOf('function renderQr'), js.indexOf('function renderQr') + 1200);
  assert.doesNotMatch(qrPart, /production|NODE_ENV|debug/);
  assert.match(qrPart, /npm run dev:phone/);
  assert.match(qrPart, /카메라·움직임 센서를 쓸 수 없어요 \(HTTPS 아님\)/);
});
