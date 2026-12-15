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
