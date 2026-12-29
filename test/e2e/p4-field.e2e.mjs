// 겹빛 P4 헤드리스 E2E: 크로미움 가짜 카메라(합성 Y4M) + 합성 DeviceMotionEvent로 P4 준비 기능을 확인한다.
//   D  기기 시험 (폰 ?test=device): 대기열에 안 들어감, 기종 이름 기억, 탭 한 번에 권한·카메라, 센서·카메라 10초·등급·시계
//      → 결과 카드 → 서버로 보내기 → data/devicetests.jsonl → 운영자 '기기 시험' 탭 표 + 기기시험.md 형식 복사
//      → device-test.png (폰 결과 카드 + 운영자 표)
//   M  측정 시험 (AO): fused로 그리는 폰을 운영자 '측정 시험' 탭에서 골라 정지 떨림 10초 → 폰 30Hz 고정 전송 → data/measure
//   B  결정 보드 (AP): M의 실제 기록 + 합성 자료(과녁·10분·가림·지연, 기종 이름 'E2E 크로미움')로 판정·P4-3 권장·마크다운
//      → decision-board.png (합성 자료가 섞인 화면 예시)
//   T  고급 설정 (AQ): 융합 카메라 처리 상한 12 → 8. 그리는 중인 폰은 그대로, 새로 연 폰은 8, 그리던 폰도 다음 참여부터 8, 이력
//   R  P3 후속 (AR): 카메라 auto + 카메라 못 씀 + 자이로 점검 실패 → aim → 그리기 화면에 '폰 윗부분' 한 줄.
//      운영자 '현재 캔버스'는 스냅샷이 없으면 '표시 화면이 연결되면 나타나요'
//
// npm test에는 들어가지 않는다 (playwright는 프로젝트 의존성이 아니다). P1~P3 E2E와 같은 방법으로 돌린다:
//   node <프로젝트>/test/e2e/p4-field.e2e.mjs --playwright <임시폴더>/node_modules/playwright/index.mjs
// 서버는 이 프로세스 안에서 임시 data 폴더·임의 포트로 켜고 끝나면 지운다. 문서용 캡처는 기본 임시 폴더, --update-screenshots면 docs/screenshots (P5 AT-4).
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
const { docShotsDir } = await import('./shots.mjs');
const SHOTS = docShotsDir('p4'); // P5 AT-4: 기본 임시 폴더, --update-screenshots면 docs/screenshots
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
  const o = Object.assign({ hz: 60, ios: true, motion: true, noCam: false }, opts); // motion false: 회전 속도 없음(자이로 점검 실패), noCam: 카메라 권한 거절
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
    md.getUserMedia = (c) => { sim.calls.push({ what: 'getUserMedia', inClick }); return o.noCam ? Promise.reject(new DOMException('E2E: 카메라 거절', 'NotAllowedError')) : orig(c); };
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
    if (o.motion) dispatchEvent(new DeviceMotionEvent('devicemotion', {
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

async function openPhone(browser, name, { query = '', camera = true, sim = {}, viewport = { width: 390, height: 844 }, hue = null, deviceName = null } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, ...(camera && { permissions: ['camera'] }) });
  await ctx.addInitScript(({ hue, deviceName }) => {
    localStorage.setItem('gyeopbit.lang', 'ko');
    if (hue != null) localStorage.setItem('gyeopbit.color', JSON.stringify({ hue, family: 'warm', source: 'random' })); // 저장된 색으로 바로 참여
    localStorage.setItem('gyeopbit.profile', JSON.stringify({ name: null, country: null })); // 이름 화면(3차 피드백)은 '이름 없이'로 지나간 것으로
    if (deviceName) localStorage.setItem('gyeopbit.deviceName', JSON.stringify(deviceName));
  }, { hue, deviceName });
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
  check('D 캡처 device-test.png', fs.existsSync(path.join(SHOTS, 'device-test.png')));

  // ── R(AR-2): 표시 화면이 한 번도 안 붙어 스냅샷이 없음 → 깨진 그림 대신 안내 ──
  await admin.click('#tabs button[data-tab="ops"]');
  check('R 운영자 현재 캔버스: 스냅샷 없으면 "표시 화면이 연결되면 나타나요"', await until(() => admin.evaluate(() => document.getElementById('preview').hidden && !document.getElementById('preview-empty').hidden && document.getElementById('preview-empty').textContent === '표시 화면이 연결되면 나타나요'), 5000));

  // ── M: 측정 시험 (정지 떨림 10초, fused) ──
  out('\n── M 측정 시험 ──');
  const DEV = 'E2E 크로미움 (가짜 카메라)';
  // 정지 떨림 기준은 4m (P1-7): 운영자가 측정 거리를 4m로 바꾸고 잰다
  await admin.fill('#target-distance', '4');
  await admin.evaluate(() => document.getElementById('target-distance').dispatchEvent(new Event('change')));
  await until(() => srv.gallery.targetDistanceM === 4, 2000);
  const P = await openPhone(B1, 'measure', { query: '?engine=fused', hue: 40, deviceName: DEV });
  const cidP = await P.evaluate(() => window.gyeopbit.clientId);
  await P.click('#btn-join-saved');
  check('M 폰 fused 참여 → 그리기 화면', await until(() => P.evaluate(() => window.gyeopbit.state.current === 'draw'), 15000, 50));
  const ptsP = () => srv.gallery.participants.get(cidP)?.pointers ?? 0;
  await sleep(1500);
  let p0 = ptsP(); await sleep(2000);
  const rateNormal = (ptsP() - p0) / 2;
  await admin.click('#tabs button[data-tab="measure"]');
  await admin.waitForFunction((id) => [...document.querySelectorAll('#ms-who option')].some((o) => o.value === id), cidP);
  await admin.selectOption('#ms-who', cidP);
  check('M 대상 목록에 기종 이름', (await admin.textContent('#ms-who')).includes(DEV));
  await admin.click('#ms-kind button[data-kind="still"]');
  await admin.click('#ms-start');
  const tm = await until(() => P.evaluate(() => window.gyeopbit.testMode), 4000);
  check('M 폰이 testmode를 받음 (30Hz 고정)', tm?.hz === 30 && tm.kind === 'still', JSON.stringify(tm));
  p0 = ptsP(); await sleep(3000);
  const rateTest = (ptsP() - p0) / 3;
  check('M 시험 중 전송 30Hz 고정 (가만히 있어도), 보통은 0.5px 생략·하트비트', rateTest >= 25 && rateTest <= 33 && rateNormal < rateTest / 2, `보통 ${rateNormal.toFixed(1)}/초 → 시험 ${rateTest.toFixed(1)}/초`);
  check('M 운영자 진행 표시', /정지 떨림 .* 표본 \d+/.test(await admin.textContent('#ms-live')));
  await admin.waitForFunction(() => /RMS/.test(document.querySelector('#ms-table')?.textContent || ''), null, { timeout: 15000 });
  const mFile = fs.readdirSync(path.join(dataDir, 'measure'));
  const mRec = JSON.parse(fs.readFileSync(path.join(dataDir, 'measure', mFile[0]), 'utf8').trim().split('\n').at(-1));
  check('M 기록 data/measure/날짜.jsonl (엔진·등급·자세·거리·기종)', mRec.kind === 'still' && mRec.engine === 'fused' && mRec.tier === 'T1' && mRec.posture === 'back' && mRec.distanceM === 4 && mRec.deviceName === DEV && mRec.complete && mRec.enough,
    `${mRec.engine} ${mRec.tier} ${mRec.posture} ${mRec.distanceM}m "${mRec.deviceName}"`);
  check('M 결과: 표본 30Hz·RMS (기준 4px 이하)', mRec.result.hz >= 25 && mRec.result.rmsPx != null && mRec.result.rmsPx <= 4, `${mRec.result.n}개 ${mRec.result.hz}Hz, RMS ${mRec.result.rmsPx}px (${mRec.result.rmsCm}cm)`);
  check('M 기록에 좌표 표본·영상 없음', !/samples|data:image|base64/.test(JSON.stringify(mRec)) && JSON.stringify(mRec).length < 1500);
  check('M 끝나면 폰은 보통 전송으로', await until(() => P.evaluate(() => window.gyeopbit.testMode === null), 3000));

  // ── B: 결정 보드 (M의 실제 기록 + 합성 자료) ──
  out('\n── B 결정 보드 ──');
  let clk = Date.UTC(2026, 11, 14, 5, 0);
  const at = () => new Date((clk += 1000)).toISOString();
  const att = (src, d, n, ok, x = {}) => Array.from({ length: n }, (_, i) => ({ t: at(), id: 'e2e', src, success: i < ok, distanceM: d, moved: false, deviceName: DEV, ...x }));
  const mr = (kind, engine, result, x = {}) => ({ v: 1, t: (clk += 1000), date: '2026-12-14 14:00', id: `e2e-${kind}-${engine}`, kind, engine, complete: true, enough: true, distanceM: 3, deviceName: DEV, durationMs: 1, result, ...x });
  const seed = (dir, rows) => { fs.mkdirSync(path.join(dataDir, dir), { recursive: true }); fs.writeFileSync(path.join(dataDir, dir, '2026-12-14.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); };
  seed('targettest', [...att('fused', 3, 20, 19), ...att('fused', 5, 20, 18), ...att('fused', 3, 20, 17, { moved: true }), ...att('gyro', 3, 20, 18), ...att('gyro', 5, 20, 16), ...att('gyro', 3, 20, 9, { moved: true }), ...att('aim', 3, 20, 18), ...att('aim', 5, 12, 8)]);
  seed('measure', [mr('still', 'cam', { rmsPx: Math.round(mRec.result.rmsPx * 210) / 100, rmsCm: 0.1 }, { distanceM: 4 }), mr('still', 'gyro', { rmsPx: 2.4, rmsCm: 0.38 }, { distanceM: 4 }), mr('drift', 'gyro', { driftPx: 44, driftPct: 2.29 }), mr('drift', 'fused', { driftPx: 5, driftPct: 0.26 }),
    mr('long', 'fused', { recalib: 0, lockRatio: 0.93, relocks: 1 }), mr('occlusion', 'fused', { lockRatio: 0.74, states: { locked: 0.61, coast: 0.13, hold: 0.2, fallback: 0.06, search: 0 } })]);
  seed('inputlog', [{ t: at(), id: 'e2e', engine: 'fused', latency: { p50: 41, p95: 92 }, deviceName: DEV }, { t: at(), id: 'e2e', engine: 'gyro', latency: { p50: 35, p95: 71 }, deviceName: DEV }]);
  await admin.click('#tabs button[data-tab="board"]');
  await admin.waitForFunction(() => document.querySelectorAll('#bd-table tr').length === 8, null, { timeout: 5000 });
  await admin.selectOption('#bd-projector', 'pass');
  const bd = await admin.evaluate(() => {
    const rows = [...document.querySelectorAll('#bd-table tr')].map((tr) => [...tr.children].map((td) => td.textContent.replace(/\s+/g, ' ').trim()));
    // 열 이름 = 머리 칸의 첫 글 (P5 AT-2: gyro는 자세로 나뉘어 gyro·top / gyro·back, 자세 없는 옛 기록이 있으면 gyro·?)
    const cols = [...document.querySelectorAll('#bd-head th')].slice(3).map((th) => th.firstChild.textContent.trim());
    return { rows, cols, p43: document.getElementById('bd-p43').textContent.replace(/\s+/g, ' '), still: document.getElementById('bd-still').textContent, note: document.getElementById('bd-note').textContent };
  });
  const cell = (i, col) => bd.rows[i][3 + bd.cols.indexOf(col)];
  // 위에 넣은 gyro 기록은 자세가 없다 (P5 전 기록) → gyro·? 열에 모이고 판정 근거로 쓰지 않는다
  check('B 표: 8항목 × aim·gyro·top·gyro·back·gyro·?·cam·fused (P5 AT-2 자세 열)', bd.rows.length === 8 && bd.rows.every((r) => r.length === 3 + bd.cols.length)
    && bd.cols.join(',') === 'aim,gyro·top,gyro·back,gyro·?,cam,fused' && bd.note.includes('gyro 자세 기록 없음'), `${bd.cols.join(',')} · ${bd.note}`);
  check('B 정지 떨림 fused = M에서 잰 실제 값으로 통과', cell(0, 'fused').startsWith('통과') && cell(0, 'fused').includes(`${mRec.result.rmsPx}px`), cell(0, 'fused'));
  check('B 과녁 aim 3m 통과 + 5m 12회 → 데이터 부족, fused 3m·5m 20회씩 판정', cell(2, 'aim').startsWith('데이터 부족') && cell(4, 'fused').startsWith('통과'), `${cell(2, 'aim')} / ${cell(4, 'fused')}`);
  check('B 가림 fused 74% → 미달', cell(7, 'fused').startsWith('미달'), cell(7, 'fused'));
  check('B fused ÷ cam 정지 떨림 (AR-3)', /fused ÷ cam: .*= \d+%/.test(bd.still), bd.still);
  check('B P4-3 권장 (참고용) = auto + 현장 대기 (가림 미달)', bd.p43.includes('참고용 — 최종 결정은 팀이') && bd.p43.includes('camMode: auto + 현장 대기') && bd.p43.includes('가림 미달'), bd.p43.slice(0, 120));
  await admin.click('#bd-copy');
  const bmd = await admin.inputValue('#bd-out');
  check('B 결과 마크다운으로 복사', bmd.includes('| 계획 | 항목 | 통과 기준 | aim | gyro·top | gyro·back | gyro·? | cam | fused |') && bmd.includes('참고용 — 최종 결정은 팀이') && bmd.includes('프로젝터 확인 (P4-2): 통과'), bmd.split('\n')[0]);
  await admin.setViewportSize({ width: 1280, height: 1150 });
  await admin.evaluate(() => { document.getElementById('bd-out').hidden = true; document.getElementById('bd-copied').textContent = ''; window.scrollTo(0, 0); });
  await admin.screenshot({ path: path.join(SHOTS, 'decision-board.png'), fullPage: true });
  check('B 캡처 decision-board.png', fs.existsSync(path.join(SHOTS, 'decision-board.png')));
  await admin.setViewportSize({ width: 1280, height: 900 });

  // ── T: 고급 설정 → 새 참여부터 ──
  out('\n── T 고급 설정 ──');
  await admin.click('#tabs button[data-tab="ops"]');
  await admin.click('#tu-summary');
  const camHzSel = '[id="tu-fusion.camHz"]';
  await admin.waitForSelector(camHzSel);
  await admin.fill(camHzSel, '40');
  await admin.press(camHzSel, 'Enter');
  check('T 범위 밖(40) 거절, 그대로', await until(() => admin.evaluate(() => /범위 밖 \(2~30\)/.test(document.querySelector('.tu-err')?.textContent || '')), 3000) && srv.gallery && (await (await fetch(`${base}/api/config`)).json()).fusion.camHz === 12);
  await admin.fill(camHzSel, '8');
  await admin.press(camHzSel, 'Enter');
  check('T 운영자: 바꾼 값 1개', await until(() => admin.evaluate(() => /바꾼 값 1개/.test(document.getElementById('tu-summary').textContent)), 3000));
  const tP = await until(() => P.evaluate(() => window.gyeopbit.tuning.pending != null && window.gyeopbit.tuning), 3000);
  check('T 그리는 중인 폰: 알림은 받아 두고 지금은 그대로 (12)', tP && tP.fusion.camHz === 12 && tP.pending === 1, JSON.stringify(tP && { v: tP.version, pending: tP.pending, camHz: tP.fusion.camHz }));
  const Q = await openPhone(B1, 'tuning-new', { query: '?engine=fused', hue: 200 });
  const tQ = await until(() => Q.evaluate(() => window.gyeopbit.tuning.version === 1 && window.gyeopbit.tuning), 3000);
  check('T 새로 연 폰: /api/config로 8', tQ && tQ.fusion.camHz === 8, JSON.stringify(tQ && { v: tQ.version, camHz: tQ.fusion.camHz }));
  srv.gallery.finish(cidP, 'admin');
  await P.waitForSelector('#btn-again', { state: 'visible', timeout: 5000 });
  await P.click('#btn-again');
  const tP2 = await until(() => P.evaluate(() => window.gyeopbit.tuning.version === 1 && window.gyeopbit.tuning), 5000);
  check('T 그리던 폰: 다음 참여 탭에서 8', tP2 && tP2.fusion.camHz === 8 && tP2.pending == null, JSON.stringify(tP2 && { v: tP2.version, pending: tP2.pending, camHz: tP2.fusion.camHz }));
  check('T 다음 참여도 융합으로 그리기 화면', await until(() => P.evaluate(() => window.gyeopbit.state.current === 'draw'), 15000, 50));
  const hist = fs.readFileSync(path.join(dataDir, 'settings-history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  check('T 변경 이력 data/settings-history.jsonl', hist.some((h) => h.key === 'tuning.fusion.camHz' && h.old === 12 && h.new === 8 && h.by === 'admin'), JSON.stringify(hist.at(-1)));

  // ── R(AR-1): 카메라 auto + 카메라 못 씀 + 자이로 점검 실패 → aim, 그리기 화면에 '폰 윗부분' ──
  out('\n── R P3 후속 ──');
  const Rp = await openPhone(B1, 'aim-top', { query: '?engine=auto', hue: 300, sim: { motion: false, noCam: true } });
  await Rp.click('#btn-join-saved');
  const sR = await until(() => Rp.evaluate(() => window.gyeopbit.state.current === 'calib' && window.gyeopbit.state), 10000, 50);
  check('R 카메라 거절 + 회전 속도 없음 → 간단 모드(aim) 보정 화면', sR && sR.inputMode === 'aim' && sR.sensorQ?.ok === false, sR && `${sR.inputMode} ${sR.sensorQ?.failReason} ${sR.tierInfo?.tier}`);
  await Rp.click('#btn-calib');
  await until(() => Rp.evaluate(() => window.gyeopbit.state.current === 'draw'), 5000);
  const hint = await Rp.evaluate(() => { const e = document.getElementById('cam-hint'); return e && !e.hidden ? e.textContent : null; });
  check('R 그리기 화면 한 줄: "이 폰은 폰 윗부분으로 벽을 가리켜 주세요."', hint === '이 폰은 폰 윗부분으로 벽을 가리켜 주세요.', hint);
  const Rn = await openPhone(B1, 'aim-normal', { query: '?engine=aim', hue: 310, camera: false });
  await Rn.click('#btn-join-saved');
  await until(() => Rn.evaluate(() => window.gyeopbit.state.current === 'calib'), 8000);
  await Rn.click('#btn-calib');
  await until(() => Rn.evaluate(() => window.gyeopbit.state.current === 'draw'), 5000);
  check('R 자이로 점검을 하지 않은 aim(강제)에는 그 줄 없음', await Rn.evaluate(() => document.getElementById('cam-hint').hidden));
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
