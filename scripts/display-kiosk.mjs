#!/usr/bin/env node
// 표시 화면 키오스크 (P5 AW): Windows에서 크롬(없으면 엣지)을 키오스크(전체 화면, 주소창·탭 없음)로 표시 화면 주소에 띄우고,
// 꺼지면 다시 띄운다. 표시 화면이 멈춰 서버에 상태 보고가 끊기면(kioskStaleMs) 브라우저를 끄고 다시 띄운다.
//
//   npm run kiosk                       (= node scripts/display-kiosk.mjs, 같은 PC의 서버 http://localhost:PORT/display)
//   node scripts/display-kiosk.mjs --screen 2        두 번째 모니터(프로젝터)에 띄움. 번호는 --list-screens로
//   옵션: --url <표시 화면 주소(토큰 포함)>  --browser chrome|edge|<exe 경로>  --profile <폴더>  --config config/tokyo.env
//         --no-watch (멈춤 감시 끔)  --dry-run (찾은 브라우저·옵션만 보여 주고 띄우지 않음)  --list-screens
//   끝내기: 이 창에서 Ctrl+C (브라우저도 같이 닫음). 키오스크 창은 Alt+F4로 닫아도 다시 뜬다 (감시 중이므로).
//
// 브라우저 옵션 (크롬·엣지 같음, 이 PC에서 경로 확인: docs/현장설치.md):
//   --kiosk 주소 · --user-data-dir=<따로 둔 프로필> (평소 브라우저와 섞이지 않음, 투사 보정은 서버에서 되살림)
//   번역 팝업 끄기(--disable-features=Translate + 프로필 설정) · 자동 재생 허용(--autoplay-policy=no-user-gesture-required)
//   '페이지 복원' 팝업 끄기(--hide-crash-restore-bubble + 프로필 exit_type=Normal) · 첫 실행 안내 끄기 · 가려져도 느려지지 않게
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { envFileArg, loadEnvFile, configFileHelp } from '../server/envfile.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const BROWSERS = {
  chrome: [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ],
  edge: [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ],
};

/** 크롬 → 엣지 순서로 있는 것. want가 경로면 그것 */
export function findBrowser(want = null, exists = fs.existsSync) {
  if (want && !BROWSERS[want]) return exists(want) ? { kind: /edge/i.test(want) ? 'edge' : 'chrome', exe: want } : null;
  for (const kind of want ? [want] : ['chrome', 'edge']) {
    const exe = BROWSERS[kind].find((p) => p && exists(p));
    if (exe) return { kind, exe };
  }
  return null;
}

/** 키오스크 명령줄 */
export function kioskArgs({ url, profile, kind, position = null }) {
  return [
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,TranslateUI,MediaRouter',
    '--autoplay-policy=no-user-gesture-required',
    '--hide-crash-restore-bubble',
    '--disable-session-crashed-bubble',
    '--noerrdialogs',
    '--disable-infobars',
    '--disable-pinch',
    '--overscroll-history-navigation=0',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    ...(kind === 'edge' ? ['--edge-kiosk-type=fullscreen', '--no-service-autorun'] : []),
    ...(position ? [`--window-position=${position.x},${position.y}`] : []),
    '--kiosk',
    url,
  ];
}

/** 프로필 설정: 지난번이 비정상 종료였어도 '복원' 팝업이 안 뜨게, 번역 끔 */
export function prepareProfile(profile) {
  const dir = path.join(profile, 'Default');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'Preferences');
  let prefs = {};
  try { prefs = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 처음 */ }
  prefs.profile = { ...(prefs.profile || {}), exit_type: 'Normal', exited_cleanly: true };
  prefs.translate = { ...(prefs.translate || {}), enabled: false };
  prefs.browser = { ...(prefs.browser || {}), has_seen_welcome_page: true };
  fs.writeFileSync(file, JSON.stringify(prefs));
}

/** Windows 모니터 목록 (PowerShell). [{ n, name, primary, x, y, w, h }] */
export function listScreens() {
  const ps = 'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::AllScreens | ForEach-Object { "{0}|{1}|{2}|{3}|{4}|{5}" -f $_.DeviceName, $_.Primary, $_.Bounds.X, $_.Bounds.Y, $_.Bounds.Width, $_.Bounds.Height }';
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
  return out.trim().split(/\r?\n/).filter(Boolean).map((l, i) => {
    const [name, primary, x, y, w, h] = l.trim().split('|');
    return { n: i + 1, name, primary: primary === 'True', x: Number(x), y: Number(y), w: Number(w), h: Number(h) };
  });
}

function args(argv = process.argv.slice(2)) {
  const o = { url: null, browser: null, profile: null, watch: true, dryRun: false, listScreens: false, screen: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => argv[++i];
    if (a === '--url') o.url = v();
    else if (a === '--browser') o.browser = v();
    else if (a === '--profile') o.profile = v();
    else if (a === '--no-watch') o.watch = false;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--list-screens') o.listScreens = true;
    else if (a === '--screen') o.screen = Number(v());
  }
  return o;
}

/** 같은 PC 서버의 표시 화면 주소: 환경변수 DISPLAY_TOKEN → data/.display-token */
async function defaultUrl() {
  const { config } = await import(pathToFileURL(path.join(ROOT, 'server/config.js')).href);
  let token = config.displayToken;
  if (!token) { try { token = fs.readFileSync(path.join(config.dataDir, '.display-token'), 'utf8').trim(); } catch { /* 없음 */ } }
  if (!token) return { error: '표시 화면 토큰을 찾지 못했습니다. 서버를 먼저 한 번 켜거나(npm start) --url로 주소를 주세요.' };
  const scheme = config.https?.cert ? 'https' : 'http';
  return { url: `${scheme}://localhost:${config.port}/display?token=${encodeURIComponent(token)}`, staleMs: config.display?.watchdog?.kioskStaleMs ?? 45000 };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toLocaleTimeString();

async function main() {
  // --config 파일 (P4): 환경변수로 읽은 뒤 config.js를 불러야 한다
  //   (서버와 같은 envfile.js: Node의 --env-file·process.loadEnvFile에 기대지 않는다)
  const cfgFile = envFileArg(process.argv.slice(2));
  if (cfgFile != null) {
    const abs = cfgFile ? path.resolve(cfgFile) : '';
    try {
      if (!cfgFile) throw Object.assign(new Error('no path'), { code: 'NOPATH' });
      loadEnvFile(abs);
    } catch (e) { console.error(configFileHelp(cfgFile, abs, e)); process.exit(1); }
  }
  const o = args();
  if (o.listScreens) {
    for (const s of listScreens()) console.log(`${s.n}. ${s.name} ${s.w}×${s.h} @ (${s.x}, ${s.y})${s.primary ? ' (주 모니터)' : ''}`);
    return;
  }
  const b = findBrowser(o.browser);
  if (!b) { console.error('⚠ 크롬도 엣지도 찾지 못했습니다. --browser <chrome.exe 경로>로 알려 주세요.'); process.exit(1); }
  const d = o.url ? { url: o.url, staleMs: 45000 } : await defaultUrl();
  if (d.error) { console.error(`⚠ ${d.error}`); process.exit(1); }
  const profile = path.resolve(o.profile || path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'gyeopbit-kiosk', b.kind));
  let position = null;
  if (o.screen) {
    const s = listScreens().find((x) => x.n === o.screen);
    if (!s) { console.error(`⚠ ${o.screen}번 모니터가 없습니다 (--list-screens)`); process.exit(1); }
    position = { x: s.x, y: s.y };
  }
  const argv = kioskArgs({ url: d.url, profile, kind: b.kind, position });
  const shown = argv.map((a) => a.replace(/token=[^&\s]+/, 'token=…'));
  console.log(`브라우저: ${b.kind} ${b.exe}`);
  console.log(`프로필: ${profile}`);
  console.log(`옵션: ${shown.join(' ')}`);
  if (o.dryRun) return;
  const origin = new URL(d.url).origin;
  const token = new URL(d.url).searchParams.get('token');
  let child = null, startedAt = 0, stopping = false, quickExits = 0;
  const launch = () => {
    prepareProfile(profile);
    startedAt = Date.now();
    child = spawn(b.exe, argv, { stdio: 'ignore', windowsHide: false });
    console.log(`[${now()}] 띄움 (pid ${child.pid})`);
    child.once('exit', async (code) => {
      const lived = Date.now() - startedAt;
      child = null;
      if (stopping) return;
      quickExits = lived < 5000 ? quickExits + 1 : 0;
      if (quickExits >= 5) console.log(`⚠ 브라우저가 곧바로 꺼지기를 ${quickExits}번 했습니다. 같은 프로필로 이미 떠 있는 창이 있는지 확인하세요 (${profile}).`);
      console.log(`[${now()}] 브라우저가 꺼짐 (코드 ${code}, ${Math.round(lived / 1000)}초) → 3초 뒤 다시 띄움`);
      await sleep(3000);
      if (!stopping) launch();
    });
  };
  const kill = () => {
    if (!child?.pid) return;
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* 이미 꺼짐 */ }
  };
  process.on('SIGINT', () => { stopping = true; kill(); console.log('\n키오스크 끝'); process.exit(0); });
  launch();
  if (!o.watch) return;
  // 멈춤 감시: 서버가 응답하는데 표시 화면 상태 보고가 staleMs 넘게 없으면 (브라우저를 띄우고 1분 뒤부터) 다시 띄운다
  for (;;) {
    await sleep(10000);
    if (stopping || !child || Date.now() - startedAt < 60000) continue;
    let health = null;
    try {
      const r = await fetch(`${origin}/api/display/health`, { headers: { 'X-Display-Token': token } });
      if (r.ok) health = await r.json();
    } catch { /* 서버가 꺼짐: 브라우저 탓이 아니므로 그대로 둔다 */ }
    if (!health) continue;
    const newest = Math.min(...health.displays.map((x) => x.ageMs), Infinity);
    if (newest > d.staleMs) {
      console.log(`[${now()}] ⚠ 표시 화면 상태 보고가 ${Number.isFinite(newest) ? `${Math.round(newest / 1000)}초` : '없음'} → 브라우저를 다시 띄움`);
      kill(); // exit 핸들러가 다시 띄운다
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) main().catch((e) => { console.error(e); process.exit(1); });
