// 겹빛 P3 헤드리스 E2E: 크로미움 가짜 카메라(합성 Y4M) + 합성 DeviceMotionEvent(사진 자세)로 기기 등급과 융합 엔진(fused)을 확인한다.
// 서버는 camMode auto, 엔진은 정하지 않음 → 운영자 기본 '자동 (등급 판단)'.
//   F  표식이 보이는 고정 자세: 참여 탭 한 번에 동작 센서 권한·카메라를 함께 요청 (탭 전 화면에 카메라 안내) → 등급 T1
//      → 자세 안내 화면 → 보정 탭 없이 LOCKED → 그리기 화면 (버튼 테두리 초록) → 서버 커서가 정답 ±20px → '내 커서 찾기' 링 한 번
//      → 누르면 획 → '카메라 없이 그리기' → 자이로 T3 (카메라 끔, userOptOut)
//   Ff ?engine=fused (강제): 등급 판단 없이 융합. ?debug=fusion 오버레이
//   G  표식이 안 보이는 벽: 속도만으로 T1 → 찾는 중 → 10초 뒤 FALLBACK (회색, 안내) → 누르면 가운데 1점 → 다시 누르면 획,
//      카메라는 2초마다 시도 → 그리는 중 운영자 camMode off → 폴백
//   N  동작 센서 이벤트 없음: T2 카메라 단독
//   R  카메라 권한 거부: T3 자이로 (AD-1 문구)
//   T  ?engine=touch: T4. F·N·R·T가 함께 참여한 동안 운영자 표(등급·조준 유지)·등급 분포 지표 → admin-tiers.png
//   U  camMode off + ?engine=fused: 카메라를 열지 않고 기본 엔진으로 (P2와 같음)
//
// npm test에는 들어가지 않는다 (playwright는 프로젝트 의존성이 아니다). P1·P2 E2E와 같은 방법으로 돌린다:
//   node <프로젝트>/test/e2e/p3-fusion.e2e.mjs --playwright <임시폴더>/node_modules/playwright/index.mjs
// 서버는 이 프로세스 안에서 임시 data 폴더·임의 포트로 켜고 끝나면 지운다. Y4M·확인용 캡처는 임시 폴더에,
// 문서용 2장(fusion-phone.png, admin-tiers.png): 기본 임시 폴더, --update-screenshots면 docs/screenshots (P5 AT-4).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argPw = process.argv.indexOf('--playwright');
const pwSpec = argPw > 0 ? pathToFileURL(path.resolve(process.argv[argPw + 1])).href : process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(pwSpec);
const HERE = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-e2e-fusion-'));
const { docShotsDir } = await import('./shots.mjs');
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const { config } = await imp('server/config.js');
const { startServer } = await imp('server/app.js');
const { renderStage, cameraPose, renderFrame, y4mParts, seededRandom, gauss } = await imp('test/helpers/synth-cam.js');

const CHROME = process.env.CHROME || undefined;
const DISPLAY_TOKEN = 'e2e-display';
const ADMIN_PASSWORD = 'e2e-admin';
const W = config.canvasW, H = config.canvasH;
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

// ── 가짜 카메라 영상 (P2 E2E와 같은 무대·자세) ──
const VW = 854, VH = 480;
const { stage, paint } = config;
const stageImg = renderStage({ stage, paint, markers: config.markers, dots: config.calibDots.points, strokes: 12, darkTouch: 3, rnd: seededRandom(11) });
const POSE = { d: 3, yaw: 15, pitch: -8, roll: 5, aim: [0.3, 0.62] };
const shot = cameraPose({ stage, paint, widthM: config.physicalWidthM, ...POSE, short: VH, aspect: VW / VH, portrait: false, fovShort: 50 });
const markerFrames = Array.from({ length: 6 }, (_, k) => renderFrame(stageImg, stage, shot, { blur: 0.8, noise: 1.5, black: 0.15, rnd: seededRandom(100 + k) }));
const blankFrame = (seed) => {
  const rnd = seededRandom(seed);
  const g = new Uint8Array(VW * VH);
  for (let i = 0; i < g.length; i++) g[i] = Math.max(0, Math.min(255, Math.round(48 + 2 * gauss(rnd))));
  return g;
};
const writeY4m = (name, frames, fps) => {
  const file = path.join(HERE, name);
  fs.writeFileSync(file, Buffer.concat(y4mParts(frames, VW, VH, fps)));
  return file;
};
const FIXED_FILE = writeY4m('fixed.y4m', markerFrames, 30);
const BLANK_FILE = writeY4m('blank.y4m', Array.from({ length: 6 }, (_, k) => blankFrame(700 + k)), 30);
const TRUTH = { x: shot.truth.x * W, y: shot.truth.y * H };
out(`가짜 카메라 ${VW}×${VH} · 정답 조준점 (${TRUTH.x.toFixed(1)}, ${TRUTH.y.toFixed(1)})px`);

// ── 폰 센서 흉내 (P1 E2E와 같은 방법, 사진 자세): 화면이 사람 쪽, 뒷면(−z)이 벽, 윗변(+y)이 위 ──
// 자세 = Rz(−yaw) · Rx(90° + pitch). iOS처럼 requestPermission을 만들어 두고, 부른 때가 참여 탭 안이었는지 기록한다.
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
  // 참여 탭 안인지: window 캡처 단계에서 켜고 버블 단계에서 끈다 (버튼 onclick은 그 사이)
  let inClick = false;
  addEventListener('click', () => { inClick = true; }, true);
  addEventListener('click', () => { inClick = false; });
  sim.inClick = () => inClick;
  if (o.ios) {
    for (const E of [globalThis.DeviceMotionEvent, globalThis.DeviceOrientationEvent]) {
      if (E) E.requestPermission = () => { sim.calls.push({ what: E.name, inClick, t: performance.now() }); return Promise.resolve('granted'); };
    }
  }
  const md = navigator.mediaDevices;
  if (md?.getUserMedia) {
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = (c) => {
      const n = [...document.querySelectorAll('.join-privacy')].find((e) => !e.hidden && e.offsetParent !== null);
      sim.calls.push({ what: 'getUserMedia', inClick, t: performance.now(), privacy: n ? n.textContent : null });
      // 사람이 권한 창에서 '차단'을 누른 것처럼 (헤드리스 크로미움은 권한 창을 띄우지 못해 NotSupportedError를 낸다)
      if (opts.denyCamera) return Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
      return orig(c);
    };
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
const inputlogs = [];
const pulses = [];
{
  const emit = srv.gallery.emit.bind(srv.gallery);
  srv.gallery.emit = (ev, ...a) => {
    if (ev === 'inputlog') inputlogs.push(a[0]);
    if (ev === 'pulse') pulses.push(a[0]);
    return emit(ev, ...a);
  };
}

const fakeCam = (file) => ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`, '--use-fake-ui-for-media-stream'];
const browsers = [];
const launch = async (args = []) => { const b = await chromium.launch({ executablePath: CHROME, headless: true, args }); browsers.push(b); return b; };
const consoleLines = new Map();

async function openPhone(browser, name, { query = '', hue = 200, camera = true, sim = {} } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, ...(camera && { permissions: ['camera'] }) });
  await ctx.addInitScript(({ hue }) => {
    localStorage.setItem('gyeopbit.color', JSON.stringify({ hue, family: 'warm', source: 'random' }));
    localStorage.setItem('gyeopbit.profile', JSON.stringify({ name: null, country: null })); // 이름 화면(3차 피드백)은 '이름 없이'로 지나간 것으로
    localStorage.setItem('gyeopbit.lang', 'ko');
  }, { hue });
  if (sim) await ctx.addInitScript(SIM, sim);
  const page = await ctx.newPage();
  const lines = [];
  consoleLines.set(name, lines);
  page.on('console', (m) => lines.push(m.text()));
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => lines.push(`PAGEERROR ${e.message} @ ${page.url()} ${(e.stack || '').split('\n').slice(1, 3).join(' ')}`));
  await page.goto(`${base}/${query}`);
  await page.waitForFunction(() => window.gyeopbit?.socket?.connected);
  return page;
}
const state = (p) => p.evaluate(() => window.gyeopbit.state);
const clientIdOf = (p) => p.evaluate(() => window.gyeopbit.clientId);
const screen = (p) => p.evaluate(() => window.gyeopbit.state.current);
const text = (p, sel) => p.evaluate((s) => { const e = document.querySelector(s); return e && !e.hidden ? e.textContent : null; }, sel);
const holdClass = (p) => p.evaluate(() => document.getElementById('hold').className);
const serverCursor = (cid) => srv.gallery.cursors().find((c) => c.id === cid.slice(0, 8));
const part = (cid) => srv.gallery.participants.get(cid);
const strokesOf = (cid) => [...srv.gallery.strokes.values()].filter((s) => s.clientId === cid).length;
const holdCenter = async (p) => { const b = await p.locator('#hold').boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const errPx = (c) => c && Math.hypot(c.x - TRUTH.x, c.y - TRUTH.y);
const KO = {
  privacy: '뒷면 카메라 영상은 이 폰 안에서 위치 계산에만 쓰이고 저장·전송되지 않아요.',
  posture: '사진 찍듯 폰 뒷면을 벽으로 향해 주세요',
  lost: '벽의 표식이 보이게 폰을 들어 주세요',
  starting: '벽의 표식을 찾는 중…',
  fallback: '카메라가 벽을 찾지 못해 센서로 이어 그려요. 화면 가운데를 가리키고 탭하세요.',
  noCam: '카메라 없이 그리기',
  camFallbackGyro: '카메라를 쓸 수 없어서 움직임 센서로 그려요.',
};

try {
  const B1 = await launch(fakeCam(FIXED_FILE));

  // 운영자: 카메라 표식 auto면 엔진 '자동 (등급 판단)'이 기본, fused도 보인다
  const actx = await B1.newContext({ viewport: { width: 1280, height: 1600 } });
  const admin = await actx.newPage();
  admin.on('dialog', (d) => d.accept());
  admin.on('pageerror', (e) => consoleLines.get('admin')?.push(`PAGEERROR ${e.message}`));
  consoleLines.set('admin', []);
  await admin.goto(`${base}/admin`);
  await admin.fill('#pw', ADMIN_PASSWORD);
  await admin.click('#login button');
  await admin.waitForSelector('#engine-seg button.on');
  const engBtns = () => admin.evaluate(() => Object.fromEntries([...document.querySelectorAll('#engine-seg button')].map((b) => [b.dataset.engine, `${b.hidden ? 'hidden' : 'shown'}${b.disabled ? '-disabled' : ''}${b.classList.contains('on') ? '-on' : ''}`])));
  const eb = await engBtns();
  check('운영자: camMode auto → 엔진 "자동 (등급 판단)" 켜짐, fused·cam도 고를 수 있음', eb.auto === 'shown-on' && eb.fused === 'shown' && eb.cam === 'shown' && (await admin.textContent('#engine-note')).includes('자동'), JSON.stringify(eb));

  // ── F1 ──
  const F = await openPhone(B1, 'F', { query: '', hue: 20 });
  check('서버: camMode auto + 엔진 기본값 → 자동 (등급 판단)', srv.gallery.aimEngine === 'auto' && (await state(F)).serverEngine === 'auto', srv.gallery.aimEngine);
  const idF = await clientIdOf(F);
  check('F: 탭 전 첫 화면(저장된 색으로 참여)에 카메라 안내', (await F.evaluate(() => [...document.querySelectorAll('.join-privacy')].filter((e) => !e.hidden && e.offsetParent !== null).map((e) => e.textContent)))[0] === KO.privacy);
  await F.click('#btn-join-saved');
  const fst = await until(async () => (await screen(F)) === 'fstart' && { title: await F.textContent('section[data-screen="fstart"] h2'), status: await text(F, '#fstart-status'), svg: await F.evaluate(() => !!document.querySelector('[data-screen="fstart"] svg.posture-figure')), noCam: await text(F, '#btn-nocam-start') }, 3000, 20);
  check('F: 자세 안내 화면 (문구 + 그림 + 찾는 중 + 카메라 없이 그리기)', fst && fst.title === KO.posture && fst.status === KO.starting && fst.svg && fst.noCam === KO.noCam, JSON.stringify(fst));
  const calls = await F.evaluate(() => window.__sim.calls);
  const want = ['DeviceMotionEvent', 'DeviceOrientationEvent', 'getUserMedia'];
  check('F: 참여 탭 한 번 안에서 동작 센서 두 권한 → 카메라를 차례로 요청', want.every((w, i) => calls[i]?.what === w && calls[i].inClick) && calls[2].privacy === KO.privacy, JSON.stringify(calls.map((c) => `${c.what}:${c.inClick}`)));
  const tJoin = Date.now();
  check('F: 보정 탭 없이 첫 LOCKED → 그리기 화면', await until(async () => (await screen(F)) === 'draw', 12000, 20), `${Date.now() - tJoin}ms`);
  const sF = await state(F);
  check('F: 등급 T1 → 입력 방식 fused, 사진 자세 (aimAxis back), 폴백 없음', sF.tier === 'T1' && sF.tierInfo?.tier === 'T1' && sF.inputMode === 'fused' && sF.posture === 'back' && sF.aimAxis === 'back' && !sF.fallbackFrom && sF.fused.on, `${sF.tier} ${sF.inputMode} ${sF.posture} ${sF.aimAxis} ${sF.fallbackFrom}`);
  check('F: 등급 판단 근거 (카메라 처리 ms ≤ 100, 10장, 자이로 통과)', sF.tierInfo && sF.tierInfo.camMs <= 100 && sF.tierInfo.camFrames === 10 && /^cam:[\d.]+ms$/.test(sF.tierInfo.reasons[0]) && sF.tierInfo.reasons[1] === 'gyro:ok', JSON.stringify(sF.tierInfo));
  check('F: 그리기 버튼 테두리 = LOCKED(초록), 안내 없음, 다시 맞추기 없음', await until(async () => /\bst-locked\b/.test(await holdClass(F)), 2000) && (await text(F, '#cam-hint')) == null && (await F.evaluate(() => document.getElementById('btn-recalib').hidden)), await holdClass(F));
  check('F: 그리기 화면에 "카메라 없이 그리기"', (await text(F, '#btn-nocam')) === KO.noCam);
  await sleep(1200);
  const cF = serverCursor(idF);
  const cFpx = cF && { x: cF.x * W, y: cF.y * H };
  check('F: 서버 커서가 정답 조준점 ±20px', cFpx && errPx(cFpx) <= 20, cFpx && `(${cFpx.x.toFixed(1)}, ${cFpx.y.toFixed(1)}) 오차 ${errPx(cFpx).toFixed(1)}px`);
  check('F: "내 커서 찾기" 링 한 번', pulses.filter((p) => p?.id === idF.slice(0, 8)).length === 1, `${pulses.filter((p) => p?.id === idF.slice(0, 8)).length}번`);
  const rF = (await state(F)).fused.read;
  check('F: 좌표 품질 q = 카메라 q (LOCKED)', rF && rF.state === 'LOCKED' && rF.q > 0.3 && rF.q <= 1, JSON.stringify(rF));
  const strokes0 = strokesOf(idF);
  await F.mouse.move(...(await holdCenter(F)));
  await F.mouse.down();
  check('F: 누르면 획 시작', await until(() => part(idF).current, 800, 20));
  await sleep(400);
  const DOCS = docShotsDir('p3'); // P5 AT-4: 기본 임시 폴더, --update-screenshots면 docs/screenshots
  await F.screenshot({ path: path.join(DOCS, 'fusion-phone.png') });
  await F.mouse.up();
  check('F: 떼면 획 끝', await until(() => !part(idF).current, 800, 20) && strokesOf(idF) === strokes0 + 1);
  const aimF = await until(() => part(idF).aim?.state === 'LOCKED' && part(idF).aim.lockRatio != null && part(idF).aim, 3000); // 획을 그은 뒤 1초 안에 비율이 온다
  check('F: 서버가 조준 상태 알림(aimstate)을 받음 (T1, LOCKED, 조준 유지 비율)', aimF && aimF.tier === 'T1' && aimF.lockRatio != null && aimF.lockRatio >= 0.9, JSON.stringify(aimF));

  // ── 등급 넷이 함께: F T1 융합 · N T2 카메라 단독 · R T3 자이로 · T T4 터치 ──
  // N 동작 센서 이벤트 없음 → T2 카메라 단독
  const N = await openPhone(B1, 'N', { query: '', hue: 330, sim: null });
  const idN = await clientIdOf(N);
  await N.click('#btn-join-saved');
  await until(async () => (await screen(N)) === 'draw', 12000);
  const sN = await state(N);
  check('N: 자이로 점검 실패 + 카메라 됨 → T2 cam (사진 자세, 폴백 아님)', sN.tier === 'T2' && sN.inputMode === 'cam' && sN.posture === 'back' && !sN.fallbackFrom && sN.tierInfo?.reasons[1]?.startsWith('gyro:') && sN.tierInfo.reasons[1] !== 'gyro:ok', `${sN.tier} ${sN.inputMode} ${JSON.stringify(sN.tierInfo?.reasons)}`);
  check('N: 카메라 단독은 처음 결과가 오면 그리기 버튼이 풀림', await until(async () => (await state(N)).cam.firstOk, 5000));
  // R 카메라 권한 거부 → T3 (가짜 카메라는 있고, 권한 창에서 '차단')
  const R = await openPhone(B1, 'R', { query: '', hue: 300, camera: false, sim: { denyCamera: true } });
  const idR = await clientIdOf(R);
  await R.click('#btn-join-saved');
  await until(async () => ['draw', 'calib', 'gcalib'].includes(await screen(R)), 15000);
  const sR = await state(R);
  check('R: 카메라 권한 거부 → T3 자이로 (사진 자세, 이유는 등급 판단에)', sR.tier === 'T3' && sR.inputMode === 'gyro' && sR.current === 'gcalib' && !sR.fallbackFrom && sR.fallbackReason === 'NotAllowedError' && sR.tierInfo?.reasons[0] === `cam:${sR.fallbackReason}` && sR.posture === 'back', `${sR.tier} ${sR.inputMode} ${sR.fallbackReason} ${JSON.stringify(sR.tierInfo?.reasons)} ${sR.posture}`);
  check('R: AD-1 문구 (카메라 → 움직임 센서)', (await text(R, '#notice')) === KO.camFallbackGyro, await text(R, '#notice'));
  // T 터치 → T4
  const B3 = await launch(); // 카메라 없는 브라우저
  const Tp = await openPhone(B3, 'T', { query: '?engine=touch', hue: 90, camera: false, sim: null });
  const idT = await clientIdOf(Tp);
  await Tp.click('#btn-join-saved');
  await until(async () => (await screen(Tp)) === 'draw', 8000);
  check('T: ?engine=touch → T4, 카메라·센서 요청 없음', (await state(Tp)).tier === 'T4' && (await state(Tp)).inputMode === 'touch', (await state(Tp)).tier);
  // 운영자 표: 등급·조준 상태·조준 유지 비율, 상단 등급 분포
  const rowOf = (id) => admin.evaluate((id) => {
    const tr = [...document.querySelectorAll('#active tr')].find((r) => r.querySelector(`[data-act="end"][data-id="${id}"]`));
    return tr && [...tr.children].map((td) => td.textContent.replace(/\s+/g, ' ').trim());
  }, id);
  const tbl = await until(async () => {
    const rows = await Promise.all([idF, idN, idR, idT].map(rowOf));
    return rows.every(Boolean) && rows[0][4].startsWith('T1') && rows[1][4] === 'T2' && rows[2][4] === 'T3' && rows[3][4] === 'T4' && rows;
  }, 6000);
  check('운영자 표: 등급 열 F T1 · N T2 · R T3 · T T4', tbl, tbl && tbl.map((r) => `${r[3]}|${r[4]}|${r[5]}`).join(' / '));
  check('운영자 표: 융합 폰은 조준 상태 LOCKED와 조준 유지 비율 %, 다른 등급은 –', tbl && tbl[0][4] === 'T1 LOCKED' && /^\d+%$/.test(tbl[0][5]) && parseInt(tbl[0][5], 10) >= 90 && tbl.slice(1).every((r) => r[5] === '–'), tbl && tbl.map((r) => r[5]).join(' '));
  const kpi = await admin.textContent('#k-tiers');
  check('운영자 지표: 등급 분포 T1 · T2 · T3 · T4 = 1 · 1 · 1 · 1', kpi.startsWith('1 · 1 · 1 · 1') && JSON.stringify(srv.gallery.tierCounts()) === JSON.stringify({ T1: 1, T2: 1, T3: 1, T4: 1, none: 0 }), `${kpi} ${JSON.stringify(srv.gallery.tierCounts())}`);
  await admin.evaluate(() => window.scrollTo(0, 0)); // 위에 붙는 머리줄이 지표를 가리지 않게
  await admin.screenshot({ path: path.join(DOCS, 'admin-tiers.png'), fullPage: true });
  await N.click('#btn-finish');
  await Tp.click('#btn-finish');
  // 카메라 없이 그리기
  await F.click('#btn-nocam');
  const sF2 = await until(async () => { const s = await state(F); return s.inputMode !== 'fused' && !s.fused.on && s; }, 6000);
  check('F: "카메라 없이 그리기" → 자이로 T3 (사진 자세), 카메라 끔, optOut', sF2 && sF2.inputMode === 'gyro' && sF2.tier === 'T3' && sF2.posture === 'back' && sF2.fused.optOut && !(await F.evaluate(() => window.gyeopbit.cam.running)), sF2 && `${sF2.inputMode} ${sF2.posture} ${sF2.current}`);
  check('F: 자이로 보정 화면으로', await until(async () => (await screen(F)) === 'gcalib', 3000));
  const inF = await until(() => part(idF).input?.engine === 'gyro' && part(idF).input, 7000);
  check('F: 서버 입력 정보에 userOptOut, 등급 T3, 사진 자세', inF && inF.userOptOut === true && srv.gallery.tierOf(part(idF)) === 'T3' && inF.posture === 'back', inF && `${inF.engine} optOut ${inF.userOptOut} ${srv.gallery.tierOf(part(idF))} ${inF.posture}`);

  // ?debug=fusion 오버레이
  const Dg = await openPhone(B1, 'Dg', { query: '?engine=fused&debug=fusion', hue: 120 });
  await Dg.click('#btn-join-saved');
  await until(async () => (await screen(Dg)) === 'draw', 12000);
  const sDg = await state(Dg);
  check('Ff: ?engine=fused (강제) → 등급 판단 없이 융합', sDg.inputMode === 'fused' && sDg.tier === 'T1' && sDg.tierInfo === null, `${sDg.inputMode} ${JSON.stringify(sDg.tierInfo)}`);
  await sleep(2500);
  const dbg = await Dg.evaluate(() => ({ text: document.querySelector('.fdebug pre')?.textContent || '', canvas: !!document.querySelector('.fdebug canvas') }));
  check('?debug=fusion: 상태·지연·감도·|o|·relock·카메라 Hz·자이로 Hz + 그래프', dbg.canvas && ['상태 LOCKED', '지연', 'Kx', '|o|', 'relock', '카메라', '자이로'].every((k) => dbg.text.includes(k)), dbg.text.replace(/\n/g, ' | '));
  await Dg.screenshot({ path: path.join(HERE, 'fusion-debug.png') });
  const idDg = await clientIdOf(Dg);
  await Dg.click('#btn-finish');
  const logDg = await until(() => inputlogs.find((r) => r.id === idDg.slice(0, 8)), 4000);
  check('입력 기록(fused): 등급·자세·조준 상태 시간·조준 유지 비율·relock·지연·감도·카메라 Hz', logDg && logDg.engine === 'fused' && logDg.tier === 'T1' && logDg.posture === 'back'
    && logDg.stateMs?.locked > 1000 && logDg.relocks != null && logDg.lagMs > 0 && ['capture', 'estimated'].includes(logDg.lagSource)
    && logDg.kInit?.kx > 0 && logDg.kFinal?.kx > 0 && logDg.camHzActual > 0 && logDg.userOptOut === false && logDg.tierReasons === null && logDg.fusion?.results > 0,
    logDg && JSON.stringify({ tier: logDg.tier, posture: logDg.posture, stateMs: logDg.stateMs, lockRatio: logDg.lockRatio, relocks: logDg.relocks, lagMs: logDg.lagMs, lagSource: logDg.lagSource, kInit: logDg.kInit, kFinal: logDg.kFinal, camHzActual: logDg.camHzActual }));

  // ── F2 표식이 안 보이는 벽 ──
  const B2 = await launch(fakeCam(BLANK_FILE));
  const G = await openPhone(B2, 'G', { query: '', hue: 250 });
  const idG = await clientIdOf(G);
  await G.click('#btn-join-saved');
  check('G: 찾는 중 (자세 안내 화면)', await until(async () => (await screen(G)) === 'fstart' && (await text(G, '#fstart-status')) === KO.starting, 3000, 20));
  const tierG = await until(async () => (await state(G)).tierInfo, 5000);
  check('G: 표식이 하나도 안 보여도 처리 속도만으로 T1', tierG && tierG.tier === 'T1' && tierG.camFrames === 10, JSON.stringify(tierG));
  await G.screenshot({ path: path.join(HERE, 'fusion-start.png') });
  await sleep(4000);
  check('G: 표식을 못 찾는 동안은 시작 화면 그대로', (await screen(G)) === 'fstart' && (await state(G)).fused.state === 'SEARCH');
  check('G: 10초 넘게 못 찾으면 FALLBACK → 그리기 화면 (회색, 안내)', await until(async () => (await screen(G)) === 'draw', 10000) && /\bst-fallback\b/.test(await holdClass(G)) && (await text(G, '#cam-hint')) === KO.fallback, await holdClass(G));
  const strokesG = strokesOf(idG);
  await G.mouse.move(...(await holdCenter(G)));
  await G.mouse.down();
  await sleep(300);
  await G.mouse.up();
  const sG = await state(G);
  check('G: FALLBACK에서 누르면 가운데 1점 (획 없음)', sG.fused.recentered && strokesOf(idG) === strokesG && (await text(G, '#cam-hint')) == null, JSON.stringify(sG.fused.read));
  await sleep(300);
  const cG = serverCursor(idG);
  check('G: 가운데 1점 뒤 커서가 그림 영역 가운데 ±10px', cG && Math.hypot(cG.x * W - W / 2, cG.y * H - H / 2) <= 10, cG && `(${(cG.x * W).toFixed(1)}, ${(cG.y * H).toFixed(1)})`);
  check('G: FALLBACK에서는 "다시 맞추기"가 보임', !(await G.evaluate(() => document.getElementById('btn-recalib').hidden)));
  await G.mouse.down();
  check('G: 다시 누르면 자이로만으로 획', await until(() => part(idG).current, 800, 20));
  await G.mouse.up();
  const gated0 = await G.evaluate(() => ({ n: window.gyeopbit.state.cam.n, gated: window.gyeopbit.cam.info.gated }));
  await sleep(4100);
  const gated1 = await G.evaluate(() => ({ n: window.gyeopbit.state.cam.n, gated: window.gyeopbit.cam.info.gated }));
  check('G: FALLBACK에서 카메라는 2초마다 한 번 시도', gated1.n - gated0.n >= 1 && gated1.n - gated0.n <= 3 && gated1.gated > gated0.gated, `4.1초 동안 처리 ${gated1.n - gated0.n}장, 거름 ${gated1.gated - gated0.gated}장`);
  await G.screenshot({ path: path.join(HERE, 'fusion-fallback.png') });

  // ── O 등급 판단 중 '카메라 없이 그리기' ──
  const O = await openPhone(B1, 'O', { query: '', hue: 45 });
  await O.click('#btn-join-saved');
  await until(async () => (await screen(O)) === 'fstart', 3000, 20);
  await O.click('#btn-nocam-start');
  const sO = await until(async () => { const s = await state(O); return s.current === 'gcalib' && s; }, 8000);
  await sleep(1500);
  check('O: 판단 중에 "카메라 없이 그리기" → 자이로 T3, 카메라 꺼짐, optOut', sO && sO.inputMode === 'gyro' && sO.fused.optOut && !sO.fused.on && !(await O.evaluate(() => window.gyeopbit.cam?.running)), sO && `${sO.inputMode} ${sO.current} optOut ${sO.fused.optOut}`);
  await O.click('#gcal-to-touch'); // 터치로
  await until(async () => (await state(O)).inputMode === 'touch', 3000);
  await O.click('#btn-mode'); // 다시 겨누기: 이번 참여 동안은 카메라 엔진으로 돌아가지 않는다
  const sO2 = await until(async () => { const s = await state(O); return ['gcalib', 'draw'].includes(s.current) && s.inputMode !== 'touch' && s; }, 5000);
  check('O: 터치 → 겨누기로 돌아와도 카메라 없이 (자이로)', sO2 && sO2.inputMode === 'gyro' && !(await O.evaluate(() => window.gyeopbit.cam?.running)), sO2 && sO2.inputMode);
  await O.click('#btn-finish').catch(() => {});

  // ── F4 camMode off + ?engine=fused ──
  srv.gallery.setCamMode('off');
  const sG2 = await until(async () => { const s = await state(G); return s.inputMode !== 'fused' && s.fallbackReason && s; }, 8000);
  check('G: 그리는 중 camMode off → 폴백 (fallbackFrom fused, camMode-off), 카메라 끔', sG2 && sG2.fallbackFrom === 'fused' && sG2.fallbackReason === 'camMode-off' && !(await G.evaluate(() => window.gyeopbit.cam.running)) && !sG2.fused.on, sG2 && `${sG2.inputMode} ${sG2.fallbackFrom} ${sG2.fallbackReason}`);
  const U = await openPhone(B1, 'U', { query: '?engine=fused', hue: 150 });
  await U.click('#btn-join-saved');
  await until(async () => ['draw', 'calib', 'gcalib'].includes(await screen(U)), 15000);
  const sU = await state(U);
  const gumU = (await U.evaluate(() => window.__sim.calls)).filter((c) => c.what === 'getUserMedia').length;
  check('U: camMode off면 ?engine=fused여도 카메라를 열지 않고 기본 엔진 (등급 판단 없음)', sU.inputMode !== 'fused' && sU.inputMode !== 'cam' && !sU.fallbackFrom && gumU === 0 && sU.posture !== 'back' && sU.tierInfo === null, `${sU.inputMode} ${sU.posture} gum ${gumU}`);
  check('서버: camMode off → 엔진은 원래 기본값 (aim)', srv.gallery.aimEngine === 'aim', srv.gallery.aimEngine);
  const eb2 = await until(async () => { const v = await engBtns(); return v.aim === 'shown-on' && v; }, 3000);
  check('운영자: camMode off → P2와 같은 버튼 (자동·fused 숨김, cam 막힘)', eb2 && eb2.auto.startsWith('hidden') && eb2.fused.startsWith('hidden') && eb2.cam === 'shown-disabled', JSON.stringify(eb2));

  const errs = [...consoleLines].flatMap(([n, l]) => l.filter((x) => x.startsWith('PAGEERROR')).map((x) => `${n}: ${x}`));
  check('폰 페이지 오류 없음', !errs.length, errs.join(' / '));
  out('\n[폰 콘솔: fusion 로그]');
  for (const [n, l] of consoleLines) for (const x of l.filter((x) => x.startsWith('[fusion]') || x.startsWith('[cam]'))) out(`  ${n}: ${x}`);
} catch (e) {
  out('E2E 예외', e);
  results.push({ name: 'exception', ok: false, detail: String(e) });
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  for (const f of fs.readdirSync(HERE).filter((f) => f.endsWith('.y4m'))) fs.rmSync(path.join(HERE, f));
  const fail = results.filter((r) => !r.ok);
  out(`\n${results.length - fail.length}/${results.length} 통과 · 화면 캡처: ${HERE}`);
  process.exit(fail.length ? 1 : 0);
}
