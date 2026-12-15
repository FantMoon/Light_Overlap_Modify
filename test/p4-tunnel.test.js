// P4 AL-2: 터널 스크립트 (scripts/tunnel.mjs). 주소 찾기, 재시작 간격, 실행 파일 찾기, 재시작 흐름,
// cloudflared가 없을 때 설치 안내, 켜져 있는 서버에 붙어 공개 주소 바꾸기(가짜 cloudflared).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findTunnelUrl, lineSplitter, restartDelayMs, parseRegistered, findExecutable, installHelp,
  lanAddresses, diagnose, infoLines, runTunnel,
} from '../scripts/tunnel.mjs';
import { config } from '../server/config.js';
import { start, outcome, until, DISPLAY_TOKEN, ADMIN_PASSWORD } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'tunnel.mjs');
const FAKE = path.join(ROOT, 'test', 'helpers', 'fake-cloudflared.mjs');

// ── 주소 찾기 ──
const TS = '2026-12-15T09:00:00Z';
const BOX = [
  `${TS} INF Thank you for trying Cloudflare Tunnel. ... https://www.cloudflare.com/website-terms/ ... https://developers.cloudflare.com/x`,
  `${TS} INF Requesting new quick Tunnel on trycloudflare.com...`,
  `${TS} INF +--------------------------------------------------------------------------------------------+`,
  `${TS} INF |  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |`,
  `${TS} INF |  https://gentle-river-maple-ocean.trycloudflare.com                                         |`,
  `${TS} INF +--------------------------------------------------------------------------------------------+`,
].join('\n');

test('findTunnelUrl: 상자 출력, 색 코드, 잡음 줄', () => {
  assert.equal(findTunnelUrl(BOX), 'https://gentle-river-maple-ocean.trycloudflare.com');
  assert.equal(findTunnelUrl('\x1b[90m2026\x1b[0m \x1b[32mINF\x1b[0m |  https://\x1b[1mabc-def-123\x1b[0m.trycloudflare.com  |'), 'https://abc-def-123.trycloudflare.com');
  assert.equal(findTunnelUrl('… HTTPS://Loud-Words.TryCloudflare.com/ …'), 'https://loud-words.trycloudflare.com', '대소문자 → 소문자');
  // 주소를 받아 오는 API는 주소가 아니다 (오류 줄)
  assert.equal(findTunnelUrl(`${TS} ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: lookup api.trycloudflare.com: no such host`), null);
  assert.equal(findTunnelUrl(`${TS} INF Requesting new quick Tunnel on trycloudflare.com...`), null);
  assert.equal(findTunnelUrl('http://plain.trycloudflare.com'), null, 'http는 아님');
  assert.equal(findTunnelUrl(''), null);
  assert.equal(findTunnelUrl(null), null);
  // 오류 줄 다음에 진짜 주소가 오면 진짜 주소
  assert.equal(findTunnelUrl('https://api.trycloudflare.com/tunnel 429\n|  https://second-try.trycloudflare.com  |'), 'https://second-try.trycloudflare.com');
});

test('lineSplitter: 주소가 두 조각으로 와도 줄로 모아 찾는다', () => {
  const found = [];
  const sp = lineSplitter((l) => { const u = findTunnelUrl(l); if (u) found.push(u); });
  const line = `${TS} INF |  https://split-chunk-words.trycloudflare.com   |\r\n`;
  sp.push(line.slice(0, 33));
  assert.deepEqual(found, [], '반쪽으로는 찾지 않음');
  sp.push(line.slice(33));
  sp.push('tail without newline https://last-line.trycloudflare.com');
  assert.deepEqual(found, ['https://split-chunk-words.trycloudflare.com']);
  sp.flush();
  assert.deepEqual(found, ['https://split-chunk-words.trycloudflare.com', 'https://last-line.trycloudflare.com']);
});

test('restartDelayMs: 2초부터 두 배씩, 30초에서 멈춤', () => {
  const t = config.tunnel;
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => restartDelayMs(n, t)), [2000, 4000, 8000, 16000, 30000, 30000]);
  assert.equal(restartDelayMs(0, t), 2000, '0 이하는 1번째로');
  assert.equal(restartDelayMs(3, { baseDelayMs: 100, maxDelayMs: 250 }), 250);
  assert.equal(t.maxRestarts, 5);
  assert.equal(t.urlWaitMs, 30000);
});

test('parseRegistered: 연결됨 줄에서 위치·프로토콜', () => {
  assert.deepEqual(parseRegistered(`${TS} INF Registered tunnel connection connIndex=0 connection=ab event=0 ip=198.41.192.7 location=icn06 protocol=quic`), { location: 'icn06', protocol: 'quic' });
  assert.deepEqual(parseRegistered('Registered tunnel connection connIndex=1'), { location: null, protocol: null });
  assert.equal(parseRegistered(`${TS} INF Starting metrics server`), null);
});

test('findExecutable: PATH·PATHEXT, 설치 폴더, 환경변수 CLOUDFLARED', () => {
  const has = (set) => (p) => set.has(p);
  // Windows: PATH에는 없고 winget이 설치한 폴더에만 있을 때 (새 터미널을 안 연 경우)
  const winDir = 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';
  assert.deepEqual(findExecutable('cloudflared', { platform: 'win32', env: { Path: 'C:\\Windows;C:\\Tools', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }, exists: has(new Set([winDir])) }), { path: winDir, from: 'dir' });
  // Windows PATH + PATHEXT (.EXE)
  assert.deepEqual(findExecutable('cloudflared', { platform: 'win32', env: { PATH: 'C:\\Windows;"C:\\Tools"', PATHEXT: '.COM;.EXE' }, exists: has(new Set(['C:\\Tools\\cloudflared.exe'])) }), { path: 'C:\\Tools\\cloudflared.exe', from: 'path' });
  // macOS: brew 위치는 PATH에 없어도 본다
  assert.deepEqual(findExecutable('cloudflared', { platform: 'darwin', env: { PATH: '/usr/bin:/bin' }, exists: has(new Set(['/opt/homebrew/bin/cloudflared'])) }), { path: '/opt/homebrew/bin/cloudflared', from: 'dir' });
  assert.deepEqual(findExecutable('cloudflared', { platform: 'linux', env: { PATH: '/x:/y' }, exists: has(new Set(['/y/cloudflared'])) }), { path: '/y/cloudflared', from: 'path' });
  // 없음
  assert.deepEqual(findExecutable('cloudflared', { platform: 'linux', env: { PATH: '/x' }, exists: () => false }), { path: null, from: null });
  // 환경변수: 있으면 그것, 없는 파일이면 알린다
  assert.deepEqual(findExecutable('cloudflared', { platform: 'win32', env: { CLOUDFLARED: 'D:\\cf.exe' }, exists: has(new Set(['D:\\cf.exe'])) }), { path: 'D:\\cf.exe', from: 'env' });
  assert.deepEqual(findExecutable('cloudflared', { platform: 'win32', env: { CLOUDFLARED: 'D:\\none.exe' }, exists: () => false }), { path: null, from: null, envMissing: 'D:\\none.exe' });
});

test('installHelp: Windows는 winget, macOS는 brew', () => {
  assert.match(installHelp('win32'), /winget install --id Cloudflare\.cloudflared/);
  assert.match(installHelp('win32'), /새로 연 다음/);
  assert.match(installHelp('darwin'), /brew install cloudflared/);
  assert.match(installHelp('linux'), /winget install --id Cloudflare\.cloudflared/);
  assert.match(installHelp('linux'), /brew install cloudflared/);
});

test('lanAddresses: 사설 IPv4만, 가상 어댑터·내부·IPv6 빼고 192.168 먼저', () => {
  const ifaces = {
    'vEthernet (WSL)': [{ family: 'IPv4', address: '172.20.0.1', internal: false }],
    'Loopback Pseudo-Interface 1': [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    Ethernet: [{ family: 'IPv4', address: '10.0.0.5', internal: false }, { family: 'IPv6', address: 'fe80::1', internal: false }],
    'Wi-Fi': [{ family: 4, address: '192.168.0.23', internal: false }],
    Public: [{ family: 'IPv4', address: '8.8.8.8', internal: false }],
    'VMware Network Adapter VMnet8': [{ family: 'IPv4', address: '192.168.80.1', internal: false }],
  };
  assert.deepEqual(lanAddresses(ifaces), [{ name: 'Wi-Fi', ip: '192.168.0.23' }, { name: 'Ethernet', ip: '10.0.0.5' }]);
  assert.deepEqual(lanAddresses({}), []);
});

test('diagnose: 출력에 맞는 원인을 앞에, 나머지도 다 보여 준다', () => {
  const rate = diagnose(['ERR failed to request quick Tunnel: 429 Too Many Requests']);
  assert.match(rate[0], /429/);
  assert.equal(rate.length, 5);
  assert.match(diagnose(['ERR Failed to dial a quic connection error="timeout: no recent network activity"'])[0], /--protocol http2/);
  assert.match(diagnose(['Cannot determine default configuration path. No file [config.yml config.yaml]'])[0], /config\.yml/);
  assert.equal(diagnose([]).length, 5);
});

test('infoLines: 폰·표시 화면(토큰)·운영자·LAN(카메라·센서 불가) 주소', () => {
  const L = infoLines({ url: 'https://a-b.trycloudflare.com', displayToken: 'tok en', port: 3000, lan: [{ name: 'Wi-Fi', ip: '192.168.0.23' }] });
  assert.match(L[0], /https:\/\/a-b\.trycloudflare\.com\/$/);
  assert.ok(L.some((l) => l.includes('https://a-b.trycloudflare.com/display?token=tok%20en')));
  assert.ok(L.some((l) => l.includes('https://a-b.trycloudflare.com/admin')));
  assert.ok(L.some((l) => l.includes('http://192.168.0.23:3000/') && l.includes('카메라·센서 불가')));
  const env = infoLines({ url: 'https://a.trycloudflare.com', displayToken: 't', port: 1, envOverride: 'https://fixed.example' });
  assert.ok(env.some((l) => l.includes('PUBLIC_URL')));
});

// ── 재시작 흐름 (가짜 자식 프로세스) ──
function fakeChildFactory() {
  const kids = [];
  const spawnTunnel = (args) => {
    const c = new EventEmitter();
    c.stdout = new PassThrough();
    c.stderr = new PassThrough();
    c.exitCode = null;
    c.killed = false;
    c.args = args;
    c.say = (s) => c.stderr.write(s);
    c.die = (code = 1) => { if (c.exitCode !== null) return; c.exitCode = code; c.emit('exit', code, null); };
    c.kill = () => { c.killed = true; c.die(null); };
    kids.push(c);
    return c;
  };
  return { kids, spawnTunnel };
}
const fastCfg = { urlWaitMs: 300, maxRestarts: 2, baseDelayMs: 20, maxDelayMs: 40, stableMs: 60000, registerWaitMs: 150 };
const urlBox = (label) => `${TS} INF |  https://${label}.trycloudflare.com  |\n`;
const REG = `${TS} INF Registered tunnel connection connIndex=0 location=nrt01 protocol=http2\n`;

test('runTunnel: 주소 → 연결됨 → 공개 주소, 끊기면 다시 띄워 새 주소, stop은 다시 띄우지 않음', async () => {
  const { kids, spawnTunnel } = fakeChildFactory();
  const urls = [], logs = [], fatals = [];
  const tn = runTunnel({ spawnTunnel, tunnelCfg: fastCfg, args: ['tunnel', '--url', 'http://localhost:1'], log: (m) => logs.push(m), onUrl: (u) => urls.push(u), onFatal: (w) => fatals.push(w) });
  assert.deepEqual(kids[0].args, ['tunnel', '--url', 'http://localhost:1']);
  kids[0].say(`${TS} INF Requesting new quick Tunnel on trycloudflare.com...\n`);
  kids[0].say(urlBox('first-words'));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(urls, [], '연결됨 전에는 아직 QR을 바꾸지 않음');
  kids[0].say(REG);
  await until(() => urls.length === 1);
  assert.equal(urls[0], 'https://first-words.trycloudflare.com');
  assert.equal(tn.url, urls[0]);
  assert.ok(logs.some((l) => l.includes('연결됨') && l.includes('nrt01')));
  // 끊김 → 20ms 뒤 다시
  kids[0].die(1);
  assert.equal(tn.url, null);
  await until(() => kids.length === 2);
  assert.ok(logs.some((l) => l.includes('끊겼습니다') && l.includes('1/2')));
  // 연결됨 줄이 안 와도 registerWaitMs 뒤에는 쓴다
  kids[1].say(urlBox('second-words'));
  await until(() => urls.length === 2, 2000);
  assert.equal(urls[1], 'https://second-words.trycloudflare.com');
  assert.equal(tn.attempts, 1);
  tn.stop();
  assert.equal(kids[1].killed, true);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(kids.length, 2, 'stop 뒤에는 다시 띄우지 않음');
  assert.deepEqual(fatals, []);
});

test('runTunnel: 처음에 주소가 안 나오면 시간 초과, 주소 전에 끝나면 바로 실패 (원인 진단용 출력 포함)', async () => {
  {
    const { kids, spawnTunnel } = fakeChildFactory();
    const fatals = [];
    runTunnel({ spawnTunnel, tunnelCfg: fastCfg, args: [], log: () => {}, onUrl: () => {}, onFatal: (w, lines) => fatals.push({ w, lines }) });
    kids[0].say(`${TS} ERR Failed to dial a quic connection error="timeout: no recent network activity"\n`);
    await until(() => fatals.length === 1, 2000);
    assert.match(fatals[0].w, /주소가 나오지 않았습니다/);
    assert.ok(kids[0].killed, '시간 초과면 cloudflared를 끈다');
    assert.match(diagnose(fatals[0].lines)[0], /http2/);
    assert.equal(kids.length, 1, '처음 실패는 다시 띄우지 않음');
  }
  {
    const { kids, spawnTunnel } = fakeChildFactory();
    const fatals = [];
    runTunnel({ spawnTunnel, tunnelCfg: fastCfg, args: [], log: () => {}, onUrl: () => {}, onFatal: (w, lines) => fatals.push({ w, lines }) });
    kids[0].say(`${TS} ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": 429 Too Many Requests\n`);
    await new Promise((r) => setTimeout(r, 10));
    kids[0].die(1);
    assert.equal(fatals.length, 1);
    assert.match(fatals[0].w, /주소를 주기 전에 끝났습니다/);
    assert.match(diagnose(fatals[0].lines)[0], /429/);
  }
});

test('runTunnel: 재시작을 maxRestarts번 넘기면 실패로 끝낸다', async () => {
  const { kids, spawnTunnel } = fakeChildFactory();
  const urls = [], fatals = [];
  runTunnel({ spawnTunnel, tunnelCfg: fastCfg, args: [], log: () => {}, onUrl: (u) => urls.push(u), onFatal: (w) => fatals.push(w) });
  kids[0].say(urlBox('once-up') + REG);
  await until(() => urls.length === 1);
  kids[0].die(1);
  await until(() => kids.length === 2);
  kids[1].die(1); // 주소 전에 끝남 (재시작 중이므로 세기만)
  await until(() => kids.length === 3);
  kids[2].die(1);
  await until(() => fatals.length === 1);
  assert.match(fatals[0], /2번 다시 열어 봤지만/);
  assert.equal(kids.length, 3);
});

// ── 실제 스크립트 실행 ──
function runScript(args, env, { until: untilText, timeoutMs = 15000 } = {}) {
  const child = spawn(process.execPath, [SCRIPT, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const done = new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill(); resolve({ code: 'timeout', out }); }, timeoutMs);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
  return { child, done, get out() { return out; }, untilText };
}

test('cloudflared가 없으면 서버를 켜지 않고 설치 안내 후 끝낸다 (dev:phone)', async () => {
  const r = await runScript(['--serve'], { CLOUDFLARED: path.join(ROOT, 'no-such-cloudflared.exe'), PORT: '0' }).done;
  assert.equal(r.code, 2);
  assert.match(r.out, /CLOUDFLARED에 지정한 파일이 없습니다/);
  assert.match(r.out, /cloudflared\(Cloudflare 터널 프로그램\)가 없습니다/);
  assert.match(r.out, process.platform === 'darwin' ? /brew install cloudflared/ : /winget install --id Cloudflare\.cloudflared/);
  assert.doesNotMatch(r.out, /겹빛 서버 실행 중/, '서버를 켜기 전에 끝남');
});

test('npm run tunnel: 켜져 있는 서버에 붙어 공개 주소를 터널 주소로 바꾸고, 표시 화면 QR이 바로 바뀐다 (가짜 cloudflared)', async (t) => {
  const { srv, connect } = start(t);
  const port = srv.http.address().port;
  const display = connect('/display', { token: DISPLAY_TOKEN });
  const first = await outcome(display, 'config');
  assert.equal(first.payload.publicUrlSource, 'request');
  const pushed = [];
  display.on('config', (c) => pushed.push(c));

  // 비밀번호가 틀리면 안내하고 끝
  const bad = await runScript(['--port', String(port)], { CLOUDFLARED: FAKE, ADMIN_PASSWORD: 'wrong' }).done;
  assert.equal(bad.code, 1);
  assert.match(bad.out, /\$env:ADMIN_PASSWORD="비밀번호"; npm run tunnel/);
  assert.equal(srv.publicUrlState().url, null);

  const run = runScript(['--port', String(port)], { CLOUDFLARED: FAKE, ADMIN_PASSWORD, FAKE_CF_LABEL: 'brave-lantern-coast' });
  t.after(() => run.child.kill());
  try {
    await until(() => srv.publicUrlState().url === 'https://brave-lantern-coast.trycloudflare.com', 12000);
  } catch (e) {
    throw new Error(`${e.message}\n--- 출력 ---\n${run.out}`);
  }
  assert.equal(srv.publicUrlState().source, 'tunnel');
  await until(() => pushed.length >= 1);
  assert.equal(pushed.at(-1).publicUrl, 'https://brave-lantern-coast.trycloudflare.com');
  assert.equal(pushed.at(-1).publicUrlSource, 'tunnel');
  // 터미널 안내: 폰 주소, 표시 화면(토큰), 운영자
  await until(() => run.out.includes('/admin'), 5000);
  assert.match(run.out, /관객 폰 \(HTTPS, 카메라·움직임 센서 가능\): +https:\/\/brave-lantern-coast\.trycloudflare\.com\//);
  assert.ok(run.out.includes(`https://brave-lantern-coast.trycloudflare.com/display?token=${DISPLAY_TOKEN}`));
  assert.match(run.out, /✓ 터널 연결됨 \(icn06, quic\)/);
});

test('cloudflared가 주소 전에 끝나면 (429) 원인 후보를 보여 주고 끝낸다', async (t) => {
  const { srv } = start(t);
  const r = await runScript(['--port', String(srv.http.address().port)], { CLOUDFLARED: FAKE, ADMIN_PASSWORD, FAKE_CF_MODE: 'ratelimit' }).done;
  assert.equal(r.code, 1);
  assert.match(r.out, /주소를 주기 전에 끝났습니다/);
  assert.match(r.out, /원인 후보:\s+- Cloudflare가 임시 터널 요청을 잠시 막았습니다 \(429/);
  assert.equal(srv.publicUrlState().url, null);
});
