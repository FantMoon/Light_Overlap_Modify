// P6 Fly 배포 대응: 운영 안전장치(비밀값 길이)·HOST·Fly-Client-IP·/healthz·종료 순서.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productionProblems } from '../server/boot.js';
import { createShutdown } from '../server/shutdown.js';
import { clientIp } from '../server/app.js';
import { start } from './helpers.js';

const PROD = { NODE_ENV: 'production' };
const ok = { adminPassword: 'a'.repeat(20), displayToken: 'b'.repeat(24) };

test('운영 모드 안전장치: 비밀번호·토큰이 없거나 짧으면 거부, 개발 모드는 통과', () => {
  assert.deepEqual(productionProblems(ok, PROD), []);
  assert.equal(productionProblems({ ...ok, adminPassword: '' }, PROD).length, 1);
  assert.equal(productionProblems({ ...ok, adminPassword: 'gyeopbit' }, PROD).length, 1);
  assert.match(productionProblems({ ...ok, adminPassword: 'x'.repeat(11) }, PROD)[0], /12자/);
  assert.deepEqual(productionProblems({ ...ok, adminPassword: 'x'.repeat(12) }, PROD), []);
  assert.equal(productionProblems({ ...ok, displayToken: '' }, PROD).length, 1);
  assert.match(productionProblems({ ...ok, displayToken: 'y'.repeat(15) }, PROD)[0], /16자/);
  assert.deepEqual(productionProblems({ ...ok, displayToken: 'y'.repeat(16) }, PROD), []);
  assert.deepEqual(productionProblems({ adminPassword: 'gyeopbit', displayToken: '' }, {}), []);
});

test('clientIp: 운영 모드는 Fly-Client-IP 우선 (Express·handshake 모두), 개발은 loopback일 때만 전달 헤더', () => {
  const req = (remote, headers) => ({ socket: { remoteAddress: remote }, get: (k) => headers[k.toLowerCase()] });
  const hs = (remote, headers) => ({ address: remote, headers });
  const h = { 'fly-client-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1, 172.16.0.1' };
  assert.equal(clientIp(req('172.16.3.2', h), PROD), '203.0.113.7');
  assert.equal(clientIp(hs('172.16.3.2', h), PROD), '203.0.113.7');
  assert.equal(clientIp(req('172.16.3.2', {}), PROD), '172.16.3.2'); // 헤더 없으면 소켓 주소
  assert.equal(clientIp(req('172.16.3.2', h), {}), '172.16.3.2'); // 개발: 바깥에서 온 요청의 헤더는 믿지 않음
  assert.equal(clientIp(req('::1', { 'x-forwarded-for': '198.51.100.1' }), {}), '198.51.100.1'); // 개발: 터널
});

test('종료: 새 접속 차단 → 저장 → 소켓 닫기 순서, 한 번만 실행', async () => {
  const calls = [];
  const srv = { http: { listening: true, close: () => calls.push('block') }, saveNow: () => calls.push('save'), close: async () => calls.push('close') };
  const codes = [];
  const sd = createShutdown(srv, { exit: (c) => codes.push(c), log: () => {} });
  await sd('SIGTERM');
  await sd('SIGTERM');
  assert.deepEqual(calls, ['block', 'save', 'close']);
  assert.deepEqual(codes, [0]);
});

test('종료: 닫기가 한도를 넘기면 강제 종료(1)', async () => {
  const srv = { http: { listening: false }, saveNow: () => {}, close: () => new Promise(() => {}) };
  const codes = [];
  const sd = createShutdown(srv, { timeoutMs: 50, exit: (c) => codes.push(c), log: () => {} });
  sd('SIGINT');
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(codes, [1]);
});

test('/healthz: 인증 없이 200, 정해진 칸만, 비밀값 없음', async (t) => {
  const s = await start(t);
  const res = await fetch(`${s.base}/healthz`);
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.deepEqual(Object.keys(j).sort(), ['displays', 'heapMB', 'ok', 'phones', 'rssMB', 'strokes', 'uptimeS']);
  assert.equal(j.ok, true);
  assert.ok(j.rssMB > 0 && j.heapMB > 0 && j.strokes >= 0 && j.displays === 0 && j.phones === 0);
  const text = JSON.stringify(j);
  for (const secret of ['admin-test-password', 'display-test-token']) assert.ok(!text.includes(secret));
});

// 개선안: 처음 배포 한 번에 (npm run fly:setup). fly.toml 읽기·이름 바꾸기·flyctl --json 목록
test('fly.toml: 앱 이름과 PUBLIC_URL(QR 주소)이 같은 앱을 가리키고, 볼륨·지역이 있다', async () => {
  const fs = await import('node:fs');
  const { flyTomlInfo } = await import('../scripts/fly.mjs');
  const info = flyTomlInfo(fs.readFileSync(new URL('../fly.toml', import.meta.url), 'utf8'));
  assert.equal(info.publicUrl, `https://${info.app}.fly.dev`);
  assert.equal(info.region, 'nrt');
  assert.equal(info.volume, 'gyeopbit_data');
  assert.notEqual(info.app, 'light-overlap', 'fork는 팀 원본 앱(light-overlap)에 올리지 않는다');
});

test('fly:setup --name: app과 PUBLIC_URL을 함께 바꾸고, 규칙에 안 맞는 이름은 거부', async () => {
  const { flyTomlInfo, renameApp, validAppName } = await import('../scripts/fly.mjs');
  const toml = 'app = "a-b"\nprimary_region = "nrt"\n[env]\n  PUBLIC_URL = "https://a-b.fly.dev"\n[mounts]\n  source = "gyeopbit_data"\n  destination = "/data"\n';
  const out = flyTomlInfo(renameApp(toml, 'gyeopbit-moon'));
  assert.deepEqual(out, { app: 'gyeopbit-moon', region: 'nrt', publicUrl: 'https://gyeopbit-moon.fly.dev', volume: 'gyeopbit_data' });
  for (const ok of ['a', 'gyeopbit-moon', 'x2']) assert.ok(validAppName(ok), ok);
  for (const bad of ['', 'Bad_Name', '-a', 'a-', 'a b', 'ㄱ', undefined]) assert.ok(!validAppName(bad), String(bad));
  assert.throws(() => renameApp(toml, 'Bad_Name'));
});

test('flyctl --json 목록: Name/name·Region/region 둘 다 읽고, JSON이 아니면 null', async () => {
  const { listFromJson } = await import('../scripts/fly.mjs');
  assert.deepEqual(listFromJson('[{"Name":"app1","Status":"deployed"},{"name":"app2"}]'), [{ name: 'app1', region: undefined }, { name: 'app2', region: undefined }]);
  assert.deepEqual(listFromJson('[{"name":"gyeopbit_data","region":"nrt"}]'), [{ name: 'gyeopbit_data', region: 'nrt' }]);
  assert.deepEqual(listFromJson('[]'), []);
  assert.equal(listFromJson('Error: not logged in'), null);
  assert.equal(listFromJson('{"a":1}'), null);
});
