// 겹빛 P4 헤드리스 E2E: 크로미움 가짜 카메라(합성 Y4M) + 합성 DeviceMotionEvent로 P4 준비 기능을 확인한다.
//   D  기기 시험 (폰 ?test=device): 대기열에 안 들어감, 기종 이름 기억, 탭 한 번에 권한·카메라, 센서·카메라 10초·등급·시계
//      → 결과 카드 → 서버로 보내기 → data/devicetests.jsonl → 운영자 '기기 시험' 탭 표 + 기기시험.md 형식 복사
//      → device-test.png (폰 결과 카드 + 운영자 표)
//   (AO·AP·AQ 장면은 각 작업에서 덧붙인다)
//
// npm test에는 들어가지 않는다 (playwright는 프로젝트 의존성이 아니다). P1~P3 E2E와 같은 방법으로 돌린다:
//   node <프로젝트>/test/e2e/p4-field.e2e.mjs --playwright <임시폴더>/node_modules/playwright/index.mjs
// 서버는 이 프로세스 안에서 임시 data 폴더·임의 포트로 켜고 끝나면 지운다. 문서용 캡처만 docs/screenshots에.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argPw = process.argv.indexOf('--playwright');
const pwSpec = argPw > 0 ? pathToFileURL(path.resolve(process.argv[argPw + 1])).href : process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(pwSpec);
const HERE = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-e2e-p4-'));
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const { config } = await imp('server/config.js');
const { startServer } = await imp('server/app.js');
const { renderStage, cameraPose, renderFrame, y4mParts, seededRandom } = await imp('test/helpers/synth-cam.js');
const { DOC_COLUMNS } = await imp('public/shared/devicetest.js');

const CHROME = process.env.CHROME || undefined;
const DISPLAY_TOKEN = 'e2e-display';
const ADMIN_PASSWORD = 'e2e-admin';
const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const origLog = console.log;
const out = (...a) => origLog(...a);

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); out(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 50) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return v;
    await sleep(step);
  }
}

// ── 가짜 카메라 영상 (P3 E2E와 같은 무대·자세: 표식이 보임) ──
const VW = 854, VH = 480;
const { stage, paint } = config;
const stageImg = renderStage({ stage, paint, markers: config.markers, dots: config.calibDots.points, strokes: 12, darkTouch: 3, rnd: seededRandom(11) });
const POSE = { d: 3, yaw: 15, pitch: -8, roll: 5, aim: [0.3, 0.62] };
const shot = cameraPose({ stage, paint, widthM: config.physicalWidthM, ...POSE, short: VH, aspect: VW / VH, portrait: false, fovShort: 50 });
const markerFrames = Array.from({ length: 6 }, (_, k) => renderFrame(stageImg, stage, shot, { blur: 0.8, noise: 1.5, black: 0.15, rnd: seededRandom(100 + k) }));
const FIXED_FILE = path.join(HERE, 'fixed.y4m');
fs.writeFileSync(FIXED_FILE, Buffer.concat(y4mParts(markerFrames, VW, VH, 30)));

// ── 폰 센서 흉내 (P3 E2E와 같음, 사진 자세, iOS처럼 requestPermission) ──
const SIM = (opts) => {
  if (!/^https?:$/.test(location.protocol)) return;
  const o = Object.assign({ hz: 60, ios: true }, opts);
  const D = Math.PI / 180;
  const qmul = (a, b) => [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2], a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
  const qconj = (q) => [q[0], -q[1], -q[2], -q[3]];
  const qrot = (q, v) => qmul(qmul(q, [0, ...v]), qconj(q)).slice(1);
  const axis = (ax, ang) => { const h = ang / 2, s = Math.sin(h); return [Math.cos(h), ax[0] * s, ax[1] * s, ax[2] * s]; };
  const pose = (yaw, pitch) => qmul(axis([0, 0, 1], -yaw * D), axis([1, 0, 0], (90 + pitch) * D));
  const sim = { yaw: 0, pitch: 0, sent: 0, calls: [] };
  let inClick = false;
  addEventListener('click', () => { inClick = true; }, true);
  addEventListener('click', () => { inClick = false; });
  if (o.ios) {
    for (const E of [globalThis.DeviceMotionEvent, globalThis.DeviceOrientationEvent]) {
      if (E) E.requestPermission = () => { sim.calls.push({ what: E.name, inClick }); return Promise.resolve('granted'); };
    }
  }
  // 크로미움 가짜 카메라 이름은 Y4M 파일 경로(사용자 폴더 포함)라서, 문서용 캡처에 남지 않게 영상 트랙 이름만 바꾼다
  const labelDesc = Object.getOwnPropertyDescriptor(MediaStreamTrack.prototype, 'label');
  Object.defineProperty(MediaStreamTrack.prototype, 'label', { configurable: true, get() { return this.kind === 'video' ? 'E2E 가짜 카메라 (back)' : labelDesc.get.call(this); } });
  const md = navigator.mediaDevices;
  if (md?.getUserMedia) {
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = (c) => { sim.calls.push({ what: 'getUserMedia', inClick }); return orig(c); };
  }
  let prev = null;
  function tick() {
    const now = performance.now();
    const q = pose(sim.yaw, sim.pitch);
    const up = qrot(qconj(q), [0, 0, 1]);
    dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: (((-sim.yaw) % 360) + 360) % 360, beta: 90 + sim.pitch, gamma: 0, absolute: false }));
    let rr = { alpha: 0, beta: 0, gamma: 0 };
    if (prev) {
      const dt = (now - prev.t) / 1000;
      const dq = qmul(qconj(prev.q), q);
      const s = Math.hypot(dq[1], dq[2], dq[3]);
      const ang = 2 * Math.atan2(s, dq[0]);
      const w = s > 1e-12 && dt > 0 ? [dq[1] / s * ang / dt, dq[2] / s * ang / dt, dq[3] / s * ang / dt] : [0, 0, 0];
      rr = { alpha: w[2] / D, beta: w[0] / D, gamma: w[1] / D };
    }
    const g = 9.81;
    dispatchEvent(new DeviceMotionEvent('devicemotion', {
      acceleration: { x: 0, y: 0, z: 0 },
      accelerationIncludingGravity: { x: up[0] * g, y: up[1] * g, z: up[2] * g },
      rotationRate: rr, interval: 1000 / o.hz,
    }));
    sim.sent++;
    prev = { t: now, q };
  }
  sim.timer = setInterval(tick, 1000 / o.hz);
  window.__sim = sim;
};

// ── 서버: camMode auto ──
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-e2e-'));
const logs = [];
console.log = (...a) => logs.push(a.join(' '));
const srv = startServer({ ...config, displayToken: DISPLAY_TOKEN, adminPassword: ADMIN_PASSWORD, debugToken: '', publicUrl: '', supabaseUrl: '', dataDir, aimEngine: 'aim', camMode: 'auto' }, { port: 0 });
const base = `http://127.0.0.1:${srv.http.address().port}`;

const fakeCam = (file) => ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`, '--use-fake-ui-for-media-stream'];
const browsers = [];
const launch = async (args = []) => { const b = await chromium.launch({ executablePath: CHROME, headless: true, args }); browsers.push(b); return b; };
const pageErrors = [];

async function openPhone(browser, name, { query = '', camera = true, sim = {}, viewport = { width: 390, height: 844 } } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, ...(camera && { permissions: ['camera'] }) });
  await ctx.addInitScript(() => localStorage.setItem('gyeopbit.lang', 'ko'));
  if (sim) await ctx.addInitScript(SIM, sim);
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => pageErrors.push(`${name}: ${e.message}`));
  await page.goto(`${base}/${query}`);
  await page.waitForFunction(() => window.gyeopbit?.socket?.connected);
  return page;
}
async function openAdmin(browser, hash = '') {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => pageErrors.push(`admin: ${e.message}`));
  await page.goto(`${base}/admin${hash}`);
  await page.fill('#pw', ADMIN_PASSWORD);
  await page.click('#login button');
  await page.waitForSelector('#app:not([hidden])');
  return page;
}

try {
  const B1 = await launch(fakeCam(FIXED_FILE));

  // ── D: 기기 시험 ──
  out('\n── D 기기 시험 (?test=device) ──');
  const admin = await openAdmin(B1, '#devtests');
  check('D 운영자 #devtests로 열면 기기 시험 탭', await admin.evaluate(() => !document.querySelector('main[data-tab="devtests"]').hidden && document.querySelector('main[data-tab="ops"]').hidden));
  const phone = await openPhone(B1, 'devtest', { query: '?test=device' });
  await phone.waitForSelector('#devtest');
  const cid = await phone.evaluate(() => window.gyeopbit.clientId);
  check('D 기기 시험 화면 (대기열·참여 없음)', !srv.gallery.participants.has(cid) && !srv.gallery.queue?.includes?.(cid));
  await phone.click('#dt-start');
  check('D 이름 없이 시작하면 안내', /기종 이름/.test(await phone.textContent('#dt-msg')));
  await phone.fill('#dt-name', 'E2E 크로미움 (가짜 카메라)');
  await phone.click('#dt-start');
  const sent = await until(() => phone.evaluate(() => window.gyeopbit.devtest?.phase === 'done'), 30000, 200);
  check('D 자동 측정이 끝나고 결과 카드', sent && await phone.isVisible('#dt-card'));
  const calls = await phone.evaluate(() => window.__sim.calls);
  const inTap = calls.filter((c) => c.inClick).map((c) => c.what);
  check('D 탭 한 번 안에서 동작 센서 두 권한 + 카메라 (AG-2)', ['DeviceMotionEvent', 'DeviceOrientationEvent', 'getUserMedia'].every((w) => inTap.includes(w)), inTap.join(', '));
  const rec = await phone.evaluate(() => window.gyeopbit.devtest.rec);
  check('D 센서 점검 통과 (Hz·잡음·부호)', rec.sensor.ok && rec.sensor.hz > 30 && rec.sensor.noiseDegS != null, `${rec.sensor.hz}Hz, 잡음 ${rec.sensor.noiseDegS}, 부호 ${rec.sensor.sign} (${rec.sensor.signSource})`);
  check('D 카메라 10초 (렌즈·영상·워커·ms·해상도)', rec.cam?.opened && rec.cam.frames > 20 && rec.cam.msMedian > 0 && rec.cam.videoW === VW && rec.cam.worker != null && rec.cam.procStart > 0,
    `${rec.cam?.frames}장, ${rec.cam?.fps}/초, ms ${rec.cam?.msMedian}/${rec.cam?.msP90}, 영상 ${rec.cam?.videoW}×${rec.cam?.videoH} ${rec.cam?.videoOrientation}, 해상도 ${rec.cam?.procStart}→${rec.cam?.procEnd}, 렌즈 "${rec.cam?.lens}" 후보 ${rec.cam?.lensCandidates}`);
  check('D 표식이 보여 인식률을 잼', rec.cam?.markersSeen && rec.cam.okRatio > 0.5, `인식 ${Math.round((rec.cam?.okRatio || 0) * 100)}%, lag ${rec.cam?.lagSource}`);
  check('D 등급 T1 fused와 근거', rec.tier.tier === 'T1' && rec.tier.engine === 'fused' && rec.tier.reasons.length >= 2, rec.tier.reasons.join(', '));
  check('D 서버 시계 차·왕복', rec.clock.synced && Number.isFinite(rec.clock.rttMs), `차 ${rec.clock.offsetMs}ms, 왕복 ${rec.clock.rttMs}ms`);
  check('D 카메라를 끝에 끔', await phone.evaluate(() => !window.gyeopbit.cam?.running));
  await phone.click('#dt-send');
  const ok = await until(() => phone.evaluate(() => window.gyeopbit.devtest?.sent?.ok), 5000);
  check('D 서버로 보내기 → 저장', ok && fs.existsSync(path.join(dataDir, 'devicetests.jsonl')));
  const saved = fs.readFileSync(path.join(dataDir, 'devicetests.jsonl'), 'utf8');
  check('D 저장된 줄에 사진·영상 없음', !/data:image|base64/.test(saved) && saved.length < 4000, `${saved.length}바이트`);
  check('D 기종 이름을 이 폰에 기억', await phone.evaluate(() => JSON.parse(localStorage.getItem('gyeopbit.deviceName')) === 'E2E 크로미움 (가짜 카메라)'));

  // 운영자 표 (새 결과가 바로 들어옴) + 복사
  await admin.waitForFunction(() => document.querySelectorAll('#dt-table tr td input[data-dt]').length === 1, null, { timeout: 5000 });
  const rowText = await admin.textContent('#dt-table tr');
  check('D 운영자 표에 새 줄 (T1·렌즈·인식)', /E2E 크로미움/.test(rowText) && /T1/.test(rowText), rowText.replace(/\s+/g, ' ').slice(0, 160));
  await admin.click('#dt-copy');
  const md = await admin.inputValue('#dt-out');
  const cellsN = md.slice(2, -2).split(/(?<!\\) \| /).length;
  check('D 기기시험.md 형식 복사 (열 수 = 결과 표)', md.startsWith('| E2E 크로미움 (가짜 카메라) |') && cellsN === DOC_COLUMNS.length, md.slice(0, 140));

  // 문서용 캡처: 폰 결과 카드 + 운영자 표 → device-test.png
  await phone.evaluate(() => document.getElementById('dt-card').scrollIntoView());
  const phoneShot = path.join(HERE, 'devtest-phone.png');
  await phone.screenshot({ path: phoneShot });
  const adminShot = path.join(HERE, 'devtest-admin.png');
  await admin.screenshot({ path: adminShot, clip: { x: 0, y: 0, width: 1280, height: 420 } });
  const comb = await (await B1.newContext({ viewport: { width: 1300, height: 900 } })).newPage();
  const b64 = (f) => `data:image/png;base64,${fs.readFileSync(f).toString('base64')}`;
  await comb.setContent(`<body style="margin:0;background:#e9e6f3;display:flex;gap:16px;padding:16px;align-items:flex-start;font-family:sans-serif">
    <img src="${b64(phoneShot)}" style="width:390px;border-radius:18px;box-shadow:0 4px 18px rgba(0,0,0,.15)">
    <img src="${b64(adminShot)}" style="width:860px;border-radius:12px;box-shadow:0 4px 18px rgba(0,0,0,.15)"></body>`);
  await comb.screenshot({ path: path.join(SHOTS, 'device-test.png'), fullPage: true });
  check('D 캡처 docs/screenshots/device-test.png', fs.existsSync(path.join(SHOTS, 'device-test.png')));
} catch (e) {
  check('예외 없이 끝남', false, e.stack);
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(HERE, { recursive: true, force: true });
}
check('페이지 오류 없음', !pageErrors.length, pageErrors.slice(0, 3).join(' | '));
const failed = results.filter((r) => !r.ok);
out(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
