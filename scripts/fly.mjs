#!/usr/bin/env node
// Fly.io 운영 도구 (P6). npm run fly:deploy | fly:status | fly:logs | fly:smoke | fly:backup | fly:secrets
//   deploy   fly deploy (npm test는 package.json의 fly:deploy가 먼저 돌린다). 머신 1대(--ha=false)
//   status   fly status + machine list + volumes list
//   logs     fly logs (--no-tail이면 최근만)
//   smoke    배포 주소 점검 (healthz·config·/·/display·소켓·가짜 폰 선 5개). 토큰은 config/fly.secrets.local
//   backup   머신 안에서 백업 → /data/backups를 tar로 묶어 backups/fly-YYYYMMDD-HHMM/에 내려받기
//   secrets  config/fly.secrets.local이 없으면 비밀값을 만들어 Fly에 올린다 (--rotate면 새로 만들어 바꿈). 값은 화면에 안 나온다
// 비밀값은 화면·로그에 쓰지 않는다 (필요하면 앞 2글자만).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRETS_FILE = path.join(ROOT, 'config', 'fly.secrets.local');

export const appName = () => (fs.readFileSync(path.join(ROOT, 'fly.toml'), 'utf8').match(/^app\s*=\s*"([^"]+)"/m) || [])[1];

export function findFly() {
  const names = process.platform === 'win32' ? ['fly.exe', 'flyctl.exe'] : ['fly', 'flyctl'];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) for (const n of names) { const f = path.join(dir, n); if (dir && fs.existsSync(f)) return f; }
  const home = path.join(os.homedir(), '.fly', 'bin', names[0]);
  if (fs.existsSync(home)) return home;
  console.error('flyctl이 없습니다. PowerShell: iwr https://fly.io/install.ps1 -useb | iex');
  process.exit(1);
}

function fly(args, { input, capture = false } = {}) {
  const r = spawnSync(findFly(), args, { cwd: ROOT, input, encoding: 'utf8', stdio: capture ? ['pipe', 'pipe', 'pipe'] : [input != null ? 'pipe' : 'inherit', 'inherit', 'inherit'], maxBuffer: 64e6 });
  return r;
}

/** KEY=VALUE 줄 파일 → 객체 */
export function readSecrets(file = SECRETS_FILE) {
  const o = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m) o[m[1]] = m[2];
  }
  return o;
}

export const randomSecret = (len) => crypto.randomBytes(Math.ceil((len * 3) / 4) + 2).toString('base64url').slice(0, len);

function secrets(rotate) {
  if (fs.existsSync(SECRETS_FILE) && !rotate) { console.log('비밀값 파일이 이미 있습니다 (config/fly.secrets.local). 바꾸려면 npm run fly:secrets -- --rotate'); }
  else {
    fs.mkdirSync(path.dirname(SECRETS_FILE), { recursive: true });
    fs.writeFileSync(SECRETS_FILE, `ADMIN_PASSWORD=${randomSecret(20)}\nDISPLAY_TOKEN=${randomSecret(24)}\n`, { mode: 0o600 });
  }
  const s = readSecrets();
  const r = fly(['secrets', 'import', '--stage', '-a', appName()], { input: `ADMIN_PASSWORD=${s.ADMIN_PASSWORD}\nDISPLAY_TOKEN=${s.DISPLAY_TOKEN}\n`, capture: true });
  if (r.status !== 0) { console.error('비밀값 올리기 실패:', (r.stderr || '').replace(/(PASSWORD|TOKEN)=\S+/g, '$1=***').trim()); process.exit(1); }
  console.log('비밀값 생성됨·Fly에 올림 (다음 배포에 적용). 값은 config/fly.secrets.local에만 있습니다.');
}

function backup() {
  const app = appName();
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/^(\d{8})T(\d{4}).*$/, '$1-$2');
  const out = path.join(ROOT, 'backups', `fly-${stamp}`);
  fs.mkdirSync(out, { recursive: true });
  const remote = '/tmp/fly-backup.tgz';
  const cmd = `cd /app && DATA_DIR=/data BACKUP_DIR=/data/backups node scripts/backup-now.mjs && chown -R node:node /data/backups && tar czf ${remote} -C /data backups`;
  let r = fly(['ssh', 'console', '-a', app, '-C', `sh -c "${cmd}"`]);
  if (r.status !== 0) { console.error('머신 안 백업 실패'); process.exit(1); }
  const local = path.join(out, 'data-backups.tgz');
  fs.rmSync(local, { force: true }); // sftp get은 있는 파일을 덮어쓰지 않는다
  r = fly(['ssh', 'sftp', 'get', '-a', app, remote, local]);
  if (r.status !== 0 || !fs.existsSync(local)) { console.error('내려받기 실패'); process.exit(1); }
  const t = spawnSync('tar', ['-xzf', 'data-backups.tgz'], { cwd: out, stdio: 'inherit' }) // 상대 경로: GNU tar는 'C:'를 원격 호스트로 읽는다;
  if (t.status !== 0) { console.error('풀기 실패 (tar)'); process.exit(1); }
  fly(['ssh', 'console', '-a', app, '-C', `rm -f ${remote}`], { capture: true });
  const folders = fs.readdirSync(path.join(out, 'backups')).filter((n) => /^\d{4}-/.test(n)).sort();
  console.log(`내려받음: ${path.relative(ROOT, out)}  (가장 최근 백업 폴더: backups/${folders.at(-1)})`);
  console.log(`되살리기 시험: node scripts/restore.mjs ${path.relative(ROOT, path.join(out, 'backups', folders.at(-1)))} --data <빈 임시 폴더> --dry-run`);
}

// ─── smoke ───
export async function smoke({ url, displayToken, log = console.log } = {}) {
  const base = (url || `https://${appName()}.fly.dev`).replace(/\/+$/, '');
  const results = [];
  const rec = (name, ok, detail = '') => { results.push({ name, ok, detail }); log(`${ok ? '✔' : '✖'} ${name}${detail ? ` — ${detail}` : ''}`); return ok; };
  const get = async (p, init) => { try { return await fetch(base + p, { redirect: 'manual', signal: AbortSignal.timeout(15000), ...init }); } catch (e) { return { status: 0, error: e.message }; } };
  if (!displayToken) { try { displayToken = readSecrets().DISPLAY_TOKEN; } catch { /* 아래에서 실패 */ } }
  if (!displayToken) { rec('토큰', false, 'config/fly.secrets.local이 없습니다 (npm run fly:secrets)'); return { ok: false, results }; }

  const h = await get('/healthz');
  const hj = h.status === 200 ? await h.json() : null;
  rec('/healthz 200', h.status === 200 && hj?.ok === true, hj ? `strokes ${hj.strokes}, rss ${hj.rssMB}MB` : `status ${h.status} ${h.error || ''}`);
  const c = await get('/api/config');
  const cj = c.status === 200 ? await c.json() : null;
  rec('/api/config publicUrl = 배포 주소', cj?.publicUrl?.replace(/\/+$/, '') === base, `publicUrl ${cj?.publicUrl ?? '없음'}`);
  const root = await get('/');
  rec('/ 200', root.status === 200, `status ${root.status}`);
  const d = await get(`/display?token=${encodeURIComponent(displayToken)}`);
  rec('/display (올바른 토큰) 200', d.status === 200, `status ${d.status}`);

  const { io } = await import('socket.io-client');
  const connect = (nsp, auth) => new Promise((resolve) => {
    const s = io(`${base}${nsp}`, { auth, transports: ['websocket'], reconnection: false, forceNew: true, timeout: 10000 });
    s.once('connect', () => resolve({ ok: true, s }));
    s.once('connect_error', (e) => { s.close(); resolve({ ok: false, error: e.message }); });
  });
  const p = await connect('/phone', {});
  rec('소켓 /phone 접속', p.ok, p.error); p.s?.close();
  const dg = await connect('/display', { token: displayToken });
  rec('소켓 /display 접속 (올바른 토큰)', dg.ok, dg.error); dg.s?.close();
  const db = await connect('/display', { token: `${displayToken.slice(0, 2)}-wrong` });
  rec('소켓 /display 틀린 토큰 거부', !db.ok, db.ok ? '들어와졌습니다!' : db.error); db.s?.close();

  // 가짜 폰 선 5개
  const before = (await (await get('/healthz')).json().catch(() => null))?.strokes;
  let drew = false, after = before;
  if (before != null) {
    const { createLoad } = await import(pathToFileURL(path.join(ROOT, 'scripts/lib/load.mjs')).href);
    const { config } = await import(pathToFileURL(path.join(ROOT, 'server/config.js')).href);
    const load = createLoad({ base, phones: 1, queue: 0, W: config.canvasW, H: config.canvasH, seed: 7, sessionSec: [60, 60], tag: 'smoke' });
    load.start();
    const t0 = Date.now();
    while (Date.now() - t0 < 90000) {
      await new Promise((r) => setTimeout(r, 2000));
      after = (await (await get('/healthz')).json().catch(() => null))?.strokes ?? after;
      if (after - before >= 5) { drew = true; break; }
    }
    await load.stop();
    after = (await (await get('/healthz')).json().catch(() => null))?.strokes ?? after;
    rec('가짜 폰 선 5개 그리기', drew, `서버 기록 ${before} → ${after} (그린 선 ${load.counts.strokes}, 오류 ${load.errors.length})`);
  } else rec('가짜 폰 선 5개 그리기', false, 'healthz를 못 읽음');
  const ok = results.every((r) => r.ok);
  log(ok ? '\nsmoke 통과' : '\nsmoke 실패');
  return { ok, results, strokes: after };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const app = appName();
  switch (cmd) {
    case 'deploy': process.exit(fly(['deploy', '-a', app, '--ha=false']).status ?? 1);
    case 'status': fly(['status', '-a', app]); fly(['machine', 'list', '-a', app]); process.exit(fly(['volumes', 'list', '-a', app]).status ?? 1);
    case 'logs': process.exit(fly(['logs', '-a', app, ...rest]).status ?? 1);
    case 'smoke': { const r = await smoke({ url: rest.find((a) => a.startsWith('http')), displayToken: process.env.FLY_SMOKE_TOKEN }); process.exit(r.ok ? 0 : 1); }
    case 'backup': backup(); break;
    case 'secrets': secrets(rest.includes('--rotate')); break;
    default: console.error('사용: node scripts/fly.mjs deploy|status|logs|smoke|backup|secrets'); process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
