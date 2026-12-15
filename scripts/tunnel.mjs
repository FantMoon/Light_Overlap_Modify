#!/usr/bin/env node
// 겹빛 폰 시험용 HTTPS 터널 (P4 AL-2). 폰의 카메라·움직임 센서는 HTTPS 주소에서만 열리므로
// Cloudflare 임시 터널(https://….trycloudflare.com)을 띄우고 그 주소를 QR(공개 주소)로 쓴다.
//
//   npm run dev:phone   서버를 이 프로세스 안에서 켜고(startServer) 터널까지 한 번에
//   npm run tunnel      이미 켜져 있는 서버(npm start)에 터널만 붙인다. 공개 주소는 운영자 비밀번호로 바꾼다
//                       (환경변수 ADMIN_PASSWORD, 없으면 기본값 gyeopbit)
//
// 옵션: --port <번호>  (서버 포트, 기본 PORT 환경변수 또는 config.js)
//       --verbose      (cloudflared 출력을 그대로 보여 준다)
//       --config <파일>  (AQ·P5 AT-3: 설정 파일. 이미 있는 환경변수가 이긴다. 예전 이름 --env-file도 받음)
//       그 밖의 인자는 cloudflared에 그대로 넘긴다 (예: --protocol http2)
// 시험용: 환경변수 CLOUDFLARED에 실행 파일(또는 .mjs/.js 가짜 스크립트) 경로를 주면 그것을 쓴다.
//
// Windows PowerShell·macOS·Linux 모두에서 돈다 (의존성 추가 없음, qrcode는 이미 있는 것).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';

// ───────────────────────── 순수 함수 (test/p4-tunnel.test.js) ─────────────────────────

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;
const TRY_RE = /https:\/\/([a-z0-9][a-z0-9-]*)\.trycloudflare\.com/gi;

/**
 * cloudflared 출력에서 임시 터널 주소를 찾는다. 색 코드·상자 글자·앞뒤 잡음은 무시하고,
 * 오류 줄에 나오는 api.trycloudflare.com(주소를 받아 오는 API)은 주소가 아니므로 건너뛴다.
 * @returns {string|null} 'https://이름.trycloudflare.com' (소문자, 끝 / 없음)
 */
export function findTunnelUrl(text) {
  const s = String(text ?? '').replace(ANSI_RE, '');
  for (const m of s.matchAll(TRY_RE)) {
    const label = m[1].toLowerCase();
    if (label === 'api' || label === 'www') continue;
    return `https://${label}.trycloudflare.com`;
  }
  return null;
}

/** 출력이 조각조각 와도 줄 단위로 넘겨준다 (주소가 두 조각에 걸쳐 와도 찾도록) */
export function lineSplitter(onLine) {
  let rest = '';
  return {
    push(chunk) {
      rest += String(chunk);
      const parts = rest.split(/\r?\n/);
      rest = parts.pop();
      for (const p of parts) onLine(p);
      if (rest.length > 8192) { onLine(rest); rest = ''; } // 줄바꿈 없이 너무 길면 끊어서
    },
    flush() { if (rest) onLine(rest); rest = ''; },
  };
}

/** n번째(1부터) 재시작 전 기다릴 시간: min(maxMs, baseMs × 2^(n−1)) */
export function restartDelayMs(n, { baseDelayMs = 2000, maxDelayMs = 30000 } = {}) {
  const k = Math.max(1, Math.floor(n));
  return Math.min(maxDelayMs, baseDelayMs * 2 ** (k - 1));
}

/** '연결됨' 줄 (cloudflared: "Registered tunnel connection connIndex=0 … location=icn06 protocol=quic") */
export function parseRegistered(line) {
  const s = String(line ?? '').replace(ANSI_RE, '');
  if (!/Registered tunnel connection/i.test(s)) return null;
  return { location: s.match(/location=([A-Za-z0-9-]+)/)?.[1] ?? null, protocol: s.match(/protocol=([A-Za-z0-9]+)/)?.[1] ?? null };
}

const fileExists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/**
 * 실행 파일 찾기: 환경변수 CLOUDFLARED → PATH(Windows는 PATHEXT) → 흔한 설치 위치.
 * winget으로 막 설치하면 지금 열린 터미널의 PATH에는 아직 없으므로 설치 폴더도 본다.
 * @returns {{ path: string|null, from: 'env'|'path'|'dir'|null, envMissing?: string }}
 */
export function findExecutable(name, { env = process.env, platform = process.platform, exists = fileExists } = {}) {
  const pj = platform === 'win32' ? path.win32.join : path.posix.join;
  if (env.CLOUDFLARED) return exists(env.CLOUDFLARED) ? { path: env.CLOUDFLARED, from: 'env' } : { path: null, from: null, envMissing: env.CLOUDFLARED };
  const win = platform === 'win32';
  const exts = win ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e) => e.toLowerCase()) : [''];
  const pathVar = env.PATH ?? env.Path ?? '';
  const dirs = pathVar.split(win ? ';' : ':').map((d) => d.replace(/^"|"$/g, '')).filter(Boolean);
  for (const d of dirs) {
    for (const e of exts) {
      const p = pj(d, name + e);
      if (exists(p)) return { path: p, from: 'path' };
    }
  }
  const extra = win
    ? [
        pj(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'cloudflared', `${name}.exe`),
        pj(env.ProgramFiles || 'C:\\Program Files', 'cloudflared', `${name}.exe`),
        env.LOCALAPPDATA && pj(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', `${name}.exe`),
      ]
    : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].map((d) => pj(d, name));
  for (const p of extra) if (p && exists(p)) return { path: p, from: 'dir' };
  return { path: null, from: null };
}

/** 설치 안내 (없을 때) */
export function installHelp(platform = process.platform) {
  const lines = ['cloudflared(Cloudflare 터널 프로그램)가 없습니다. 한 번만 설치하면 됩니다:'];
  if (platform === 'win32') {
    lines.push('  Windows (PowerShell):  winget install --id Cloudflare.cloudflared');
    lines.push('  설치가 끝나면 이 터미널을 닫고 새로 연 다음 다시 실행하세요 (PATH 반영).');
  } else if (platform === 'darwin') {
    lines.push('  macOS:  brew install cloudflared');
  } else {
    lines.push('  Linux:  https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ 에서 받거나');
    lines.push('          패키지 관리자로 설치 (예: Debian/Ubuntu는 위 주소의 apt 저장소 안내)');
  }
  if (platform !== 'win32') lines.push('  (Windows: winget install --id Cloudflare.cloudflared · macOS: brew install cloudflared)');
  else lines.push('  (macOS: brew install cloudflared)');
  lines.push('설치하지 않고 같은 Wi-Fi 주소(http://192.168…)로도 열 수는 있지만, 그 주소에서는 카메라·움직임 센서가 막혀 터치로만 그립니다.');
  return lines.join('\n');
}

const VIRTUAL_NIC = /vEthernet|virtual|vmware|vbox|hyper-v|wsl|docker|br-|veth|utun|tailscale|zerotier|loopback|bluetooth/i;

/** 같은 Wi-Fi에서 열 수 있는 주소 후보 (사설 IPv4, 가상 어댑터 제외, 192.168 먼저) */
export function lanAddresses(ifaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(ifaces || {})) {
    if (VIRTUAL_NIC.test(name)) continue;
    for (const a of list || []) {
      const fam = a.family === 4 ? 'IPv4' : a.family;
      if (fam !== 'IPv4' || a.internal) continue;
      const ip = a.address;
      if (/^192\.168\./.test(ip) || /^10\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)) out.push({ name, ip });
    }
  }
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);
  return out.sort((a, b) => rank(a.ip) - rank(b.ip));
}

/** 주소를 못 받았을 때 원인 후보 (출력 줄을 보고 맞는 것을 앞에) */
export function diagnose(lines = []) {
  const all = lines.join('\n');
  // [종류, 출력에 이런 말이 있으면 앞으로, 안내]
  const causes = [
    ['rate', /429|Too Many Requests|rate.?limit/i, 'Cloudflare가 임시 터널 요청을 잠시 막았습니다 (429, 짧은 시간에 여러 번 만듦) → 몇 분 뒤 다시 실행'],
    ['config', /config(uration)? file|config\.ya?ml/i, '~/.cloudflared/config.yml(사용자 폴더의 .cloudflared 안 설정 파일)이 있으면 임시 터널이 안 열립니다 → 잠시 이름을 바꿔 두기'],
    ['quic', /quic|udp|no recent network activity/i, 'QUIC(UDP 7844)이 막힌 네트워크 → npm run dev:phone -- --protocol http2'],
    ['net', /failed to request quick Tunnel|dial tcp|no such host|lookup .* on|connection refused/i, '인터넷·DNS 문제 → 이 PC 브라우저에서 https://api.trycloudflare.com 이 열리는지 (회사·학교망, 프록시, 공용 Wi-Fi 로그인 화면)'],
    ['fw', /access is denied|permission denied|EACCES/i, '방화벽·백신이 cloudflared의 바깥 연결을 막음 → Windows 보안 알림·백신 기록 확인'],
  ];
  const hit = causes.filter(([, re]) => re.test(all));
  return [...hit, ...causes.filter((c) => !hit.includes(c))].map(([, , text]) => text);
}

/** 터미널에 찍을 안내 묶음 (QR은 따로) */
export function infoLines({ url, displayToken, port, lan = [], https = false, envOverride = null }) {
  const L = [];
  L.push(`관객 폰 (HTTPS, 카메라·움직임 센서 가능):  ${url}/`);
  L.push(`표시 화면 (프로젝터):  ${url}/display?token=${encodeURIComponent(displayToken || '')}`);
  L.push(`운영자:               ${url}/admin`);
  for (const a of lan.slice(0, 3)) {
    L.push(https
      ? `같은 Wi-Fi (인증서가 이 IP용이 아니면 폰에 경고가 뜸):  https://${a.ip}:${port}/   (${a.name})`
      : `같은 Wi-Fi (터치 시험용, 카메라·센서 불가):  http://${a.ip}:${port}/   (${a.name})`);
  }
  if (envOverride) L.push(`⚠ 환경변수 PUBLIC_URL(${envOverride})이 있어 표시 화면 QR은 그 주소를 씁니다. 터널 주소를 QR에 쓰려면 PUBLIC_URL을 지우고 다시 실행하세요.`);
  return L;
}

// ───────────────────────── 터널 실행 (프로세스 관리) ─────────────────────────

/**
 * cloudflared를 띄우고 주소를 찾아 공개 주소로 넣는다. 끊기면 다시 띄운다.
 * 바깥 일(공개 주소 바꾸기, 출력, 실행)은 모두 넘겨받으므로 테스트에서 가짜로 바꿀 수 있다.
 * @param {object} o
 * @param {(args: string[]) => import('node:child_process').ChildProcess} o.spawnTunnel
 * @param {(url: string) => Promise<void>|void} o.onUrl   새 주소가 쓸 수 있게 됐을 때 (공개 주소 바꾸기 + 안내 출력)
 * @param {(why: string, lines: string[]) => void} o.onFatal   처음 주소를 못 받았거나 재시작을 다 썼을 때
 * @param {(msg: string) => void} [o.log]
 * @param {object} o.tunnelCfg  config.tunnel
 * @param {string[]} o.args     cloudflared 인자
 * @param {boolean} [o.verbose]
 */
export function runTunnel({ spawnTunnel, onUrl, onFatal, log = console.log, tunnelCfg, args, verbose = false }) {
  const tail = []; // 최근 출력 (원인 진단용)
  let child = null, stopped = false, attempts = 0, everUp = false;
  let urlTimer = null, regTimer = null, restartTimer = null;
  let current = null; // 지금 쓰는 주소
  let upSince = 0;

  const clearTimers = () => { clearTimeout(urlTimer); clearTimeout(regTimer); clearTimeout(restartTimer); };
  /** 다시 하지 않고 끝낼 때 (한 번만) */
  const fatal = (why) => {
    if (stopped) return;
    stopped = true;
    clearTimers();
    kill();
    onFatal(why, tail.slice());
  };

  function start() {
    if (stopped) return;
    let pending = null, announced = false, gotUrl = false;
    const announce = async (reg) => {
      if (announced || stopped) return;
      announced = true;
      clearTimeout(regTimer);
      current = pending;
      everUp = true;
      upSince = Date.now();
      if (reg) log(`✓ 터널 연결됨${reg.location ? ` (${reg.location}${reg.protocol ? `, ${reg.protocol}` : ''})` : ''}`);
      else log(`ℹ '연결됨' 소식 없이 ${Math.round(tunnelCfg.registerWaitMs / 1000)}초가 지나 주소를 그대로 씁니다`);
      try { await onUrl(current); } catch (e) { log(`⚠ 공개 주소를 넣지 못했습니다: ${e.message}`); }
    };
    const onLine = (line) => {
      tail.push(line.replace(ANSI_RE, ''));
      if (tail.length > 40) tail.shift();
      if (verbose) log(`[cloudflared] ${line}`);
      if (!gotUrl) {
        const u = findTunnelUrl(line);
        if (u) {
          gotUrl = true;
          pending = u;
          clearTimeout(urlTimer);
          log(`ℹ 터널 주소 받음: ${u} (연결 확인 중…)`);
          regTimer = setTimeout(() => announce(null), tunnelCfg.registerWaitMs);
        }
      }
      const reg = parseRegistered(line);
      if (reg && gotUrl) announce(reg);
    };
    const out = lineSplitter(onLine), err = lineSplitter(onLine);
    try {
      child = spawnTunnel(args);
    } catch (e) {
      return fatal(`cloudflared를 실행하지 못했습니다: ${e.message}`);
    }
    child.stdout?.on('data', (d) => out.push(d));
    child.stderr?.on('data', (d) => err.push(d));
    child.on('error', (e) => {
      tail.push(`(실행 오류) ${e.message}`);
      if (!everUp) fatal(`cloudflared를 실행하지 못했습니다: ${e.message}`);
    });
    urlTimer = setTimeout(() => {
      if (gotUrl || stopped) return;
      tail.push(`(${tunnelCfg.urlWaitMs / 1000}초 안에 주소가 나오지 않음)`);
      if (!everUp) fatal(`${tunnelCfg.urlWaitMs / 1000}초 안에 터널 주소가 나오지 않았습니다`);
      else kill(); // 재시작 중이면 이번 시도를 실패로 세고 다시
    }, tunnelCfg.urlWaitMs);
    const thisChild = child;
    child.on('exit', (code, signal) => {
      out.flush(); err.flush();
      clearTimeout(urlTimer); clearTimeout(regTimer);
      if (thisChild !== child) return;
      child = null;
      if (stopped) return;
      if (!everUp) return fatal(`cloudflared가 주소를 주기 전에 끝났습니다 (코드 ${code ?? signal})`);
      if (current && Date.now() - upSince >= tunnelCfg.stableMs) attempts = 0; // 오래 살아 있었으면 횟수를 다시 센다
      attempts += 1;
      if (attempts > tunnelCfg.maxRestarts) return fatal(`터널이 끊겨 ${tunnelCfg.maxRestarts}번 다시 열어 봤지만 실패했습니다`);
      const wait = restartDelayMs(attempts, tunnelCfg);
      log(`⚠ 터널이 끊겼습니다 (코드 ${code ?? signal}). ${Math.round(wait / 1000)}초 뒤 다시 엽니다 (${attempts}/${tunnelCfg.maxRestarts}) — 새 주소가 나오면 QR이 바뀝니다`);
      current = null;
      restartTimer = setTimeout(start, wait);
    });
  }

  function kill() {
    if (child && child.exitCode === null && !child.killed) {
      try { child.kill(); } catch { /* 이미 끝남 */ }
    }
  }

  start();
  return {
    get url() { return current; },
    get attempts() { return attempts; },
    get child() { return child; },
    /** 터널을 끈다 (재시작하지 않음) */
    stop() { stopped = true; clearTimers(); kill(); },
  };
}

// ───────────────────────── 명령줄 ─────────────────────────

function parseArgs(argv) {
  const o = { serve: false, port: null, verbose: false, envFile: null, pass: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--serve') o.serve = true;
    else if (a === '--verbose') o.verbose = true;
    else if (a === '--port') o.port = Number(argv[++i]);
    else if (a.startsWith('--port=')) o.port = Number(a.slice(7));
    else if (a === '--config' || a === '--env-file') o.envFile = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : '';
    else if (a.startsWith('--config=')) o.envFile = a.slice(9);
    else if (a.startsWith('--env-file=')) o.envFile = a.slice(11);
    else o.pass.push(a);
  }
  return o;
}

/** 로컬 서버에 JSON 요청 (https 자체 서명 인증서도 받는다: 이 PC 안의 localhost만) */
async function localJson(method, url, { body, headers = {} } = {}) {
  const u = new URL(url);
  const mod = u.protocol === 'https:' ? await import('node:https') : await import('node:http');
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = mod.request(u, {
      method,
      headers: { ...headers, ...(data && { 'content-type': 'application/json', 'content-length': data.length }) },
      rejectUnauthorized: false,
      timeout: 5000,
    }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { s += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* JSON 아님 */ } resolve({ status: res.statusCode, json: j }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const rule = (s = '') => console.log(s ? `── ${s} ${'─'.repeat(Math.max(4, 60 - s.length))}` : '─'.repeat(66));

async function printBlock(info) {
  console.log('');
  rule('겹빛 폰 시험 준비 완료 (Cloudflare 임시 터널)');
  const lines = infoLines(info);
  console.log(lines[0]);
  try {
    process.stdout.write(await QRCode.toString(`${info.url}/`, { type: 'terminal', small: true, errorCorrectionLevel: 'M' }));
  } catch (e) {
    console.log(`(QR을 그리지 못했습니다: ${e.message})`);
  }
  for (const l of lines.slice(1)) console.log(l);
  console.log('표시 화면은 이 PC의 http://localhost 로 열어도 QR은 위 터널 주소를 보여 줍니다.');
  console.log('임시 터널 주소는 실행할 때마다 바뀝니다. 끝내려면 Ctrl+C (캔버스 저장 → 터널·공개 주소 정리)');
  rule();
}

async function main() {
  // P6: 운영 모드(Fly 등)는 PUBLIC_URL로 정해진 주소를 쓴다. 터널은 로컬 시험 전용
  if (process.env.NODE_ENV === 'production') {
    console.error('[터널] 운영 모드(NODE_ENV=production)에서는 터널을 켜지 않습니다. 주소는 PUBLIC_URL로 정합니다.');
    process.exit(1);
  }
  const opt = parseArgs(process.argv.slice(2));
  const serverUrl = (p) => new URL(`../server/${p}`, import.meta.url).href;

  // 1) cloudflared 찾기 (없으면 서버를 켜기 전에 안내하고 끝)
  const exe = findExecutable('cloudflared');
  if (!exe.path) {
    if (exe.envMissing) console.error(`환경변수 CLOUDFLARED에 지정한 파일이 없습니다: ${exe.envMissing}\n`);
    console.error(installHelp());
    process.exit(2);
  }

  // 2) 설정 읽기 (env 파일 → config.js). config.js는 읽을 때 환경변수를 보므로 동적으로 부른다.
  if (opt.envFile != null) {
    const { loadEnvFile, configFileHelp } = await import(serverUrl('envfile.js'));
    const abs = opt.envFile ? path.resolve(opt.envFile) : '';
    try {
      if (!opt.envFile) throw Object.assign(new Error('no path'), { code: 'NOPATH' });
      loadEnvFile(abs);
    } catch (e) {
      console.error(configFileHelp(opt.envFile, abs, e).replaceAll('npm start --', 'npm run dev:phone --'));
      process.exit(1);
    }
  }
  const { config } = await import(serverUrl('config.js'));
  const tunnelCfg = config.tunnel;
  if (Number.isFinite(opt.port) && opt.port > 0) config.port = opt.port;

  // 3) 서버: --serve면 여기서 켜고, 아니면 켜져 있는 서버에 붙는다
  let srv = null, port = config.port, https = false, displayToken = config.displayToken, envOverride = null;
  let setUrl, restore = async () => {};
  if (opt.serve) {
    const { bootServer } = await import(serverUrl('boot.js'));
    srv = bootServer(config);
    try {
      await new Promise((resolve, reject) => {
        if (srv.http.listening) return resolve();
        srv.http.once('listening', resolve);
        srv.http.once('error', reject);
      });
    } catch (e) {
      if (e.code === 'EADDRINUSE') {
        console.error(`\n포트 ${config.port}을(를) 이미 쓰고 있습니다. 서버가 이미 켜져 있다면 터널만 붙이세요:  npm run tunnel`);
        console.error('다른 포트로 켜려면:  npm run dev:phone -- --port 3001');
      } else console.error(`\n서버를 켜지 못했습니다: ${e.message}`);
      process.exit(1);
    }
    port = srv.http.address().port;
    https = !!srv.https;
    displayToken = srv.cfg.displayToken;
    const before = srv.publicUrlState();
    envOverride = before.envOverride ? before.url : null;
    setUrl = (url) => srv.setPublicUrl(url, 'tunnel');
    restore = async () => { srv.setPublicUrl(before.savedBy === 'admin' ? before.saved || '' : '', 'admin'); };
  } else {
    const pw = process.env.ADMIN_PASSWORD || 'gyeopbit';
    const headers = { 'x-admin-password': pw };
    let base = null, info = null;
    for (const proto of ['http', 'https']) {
      try {
        const r = await localJson('GET', `${proto}://127.0.0.1:${port}/api/admin/public-url`, { headers });
        base = `${proto}://127.0.0.1:${port}`;
        info = r;
        break;
      } catch { /* 다음 */ }
    }
    if (!info) {
      console.error(`포트 ${port}에 겹빛 서버가 없습니다. 다른 터미널에서 npm start 를 먼저 하거나, 서버와 터널을 한 번에: npm run dev:phone`);
      process.exit(1);
    }
    if (info.status === 401) {
      console.error('운영자 비밀번호가 맞지 않습니다. 서버와 같은 ADMIN_PASSWORD를 주세요:');
      console.error('  PowerShell:  $env:ADMIN_PASSWORD="비밀번호"; npm run tunnel');
      console.error('  macOS/Linux: ADMIN_PASSWORD=비밀번호 npm run tunnel');
      process.exit(1);
    }
    if (info.status !== 200 || !info.json?.ok) {
      console.error(`서버 응답이 이상합니다 (${info.status}). 이 서버가 P4 이후 버전인지 확인하세요.`);
      process.exit(1);
    }
    const before = info.json;
    https = !!before.https;
    displayToken = before.displayToken;
    envOverride = before.envOverride ? before.url : null;
    setUrl = async (url) => {
      const r = await localJson('POST', `${base}/api/admin/public-url`, { headers, body: { url, by: 'tunnel' } });
      if (!r.json?.ok) throw new Error(r.json?.error || `HTTP ${r.status}`);
    };
    restore = async () => {
      await localJson('POST', `${base}/api/admin/public-url`, { headers, body: { url: before.savedBy === 'admin' ? before.saved || '' : '', by: 'admin' } });
    };
  }

  // 4) cloudflared 실행
  const local = `${https ? 'https' : 'http'}://localhost:${port}`;
  const args = ['tunnel', '--no-autoupdate', '--url', local, ...(https ? ['--no-tls-verify'] : []), ...opt.pass];
  const spawnTunnel = (a) => {
    const isScript = /\.(m?js|cjs)$/i.test(exe.path); // 시험용 가짜 cloudflared
    return spawn(isScript ? process.execPath : exe.path, isScript ? [exe.path, ...a] : a, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  };
  console.log(`\n터널 여는 중… (${path.basename(exe.path)} ${args.join(' ')})`);

  let shuttingDown = false;
  let tunnel = null;
  async function shutdown(code, why) {
    if (shuttingDown) { process.exit(code); return; } // 두 번째 Ctrl+C: 바로 끝
    shuttingDown = true;
    if (why) console.log(`\n${why}`);
    setTimeout(() => process.exit(code), 8000).unref(); // 정리가 멈춰도 끝나게
    tunnel?.stop();
    try { await restore(); console.log('공개 주소를 원래대로 돌렸습니다'); } catch (e) { console.log(`공개 주소를 돌리지 못했습니다: ${e.message}`); }
    if (srv) {
      const f = srv.saveNow();
      console.log(f ? `[store] 저장: ${f}` : '[store] 저장하지 못했습니다');
      await srv.close().catch(() => {});
    }
    process.exit(code);
  }

  tunnel = runTunnel({
    spawnTunnel,
    tunnelCfg,
    args,
    verbose: opt.verbose,
    onUrl: async (url) => {
      await setUrl(url);
      await printBlock({ url, displayToken, port, lan: lanAddresses(), https, envOverride });
    },
    onFatal: (why, lines) => {
      console.error(`\n✗ ${why}`);
      if (lines.length) {
        console.error('cloudflared 마지막 출력:');
        for (const l of lines.slice(-12)) console.error(`  | ${l}`);
      }
      console.error('원인 후보:');
      for (const c of diagnose(lines)) console.error(`  - ${c}`);
      shutdown(1);
    },
  });

  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    try { process.on(sig, () => shutdown(0, '끝내는 중…')); } catch { /* 이 OS에 없는 신호 */ }
  }
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  const a = path.resolve(process.argv[1]), b = fileURLToPath(import.meta.url);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
})();
if (isMain) main().catch((e) => { console.error(e); process.exit(1); });
