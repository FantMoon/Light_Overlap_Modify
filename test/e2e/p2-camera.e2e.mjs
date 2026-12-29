// 겹빛 P2 헤드리스 E2E: 크로미움 가짜 카메라(합성 Y4M)로 카메라 실험 엔진(?engine=cam)과 표식 띠를 확인한다.
//   S0 표시 화면: camMode off면 표식 없음 → M 키로 뒤집기 → 운영자 auto로 표식 → G 키 보정 점 → markers.png
//   S1 표식이 보이는 고정 자세: 준비 화면 안내(권한 묻기 전) → 그리기 → 서버·표시 화면 커서가 정답 ±15px → 과녁 시험 cam 줄
//      → ?debug=cam 화면 → debug-cam.png → 끝내기 → inputlog cam 수치
//   (문서용 캡처는 기본 임시 폴더, --update-screenshots면 docs/screenshots — P5 AT-4)
//   S2 표식 1초 / 빈 화면 2초 되풀이: 첫 결과 전 그리기 잠금, 놓침 안내·전송 멈춤, 누른 채 놓치면 획 끝, 다시 눌러야 새 획
//   S3 카메라 권한 없음: 자이로 → aim → 터치 폴백, fallbackFrom 'cam' + 이유
//   운영자 camMode off: 그리던 cam 폰은 획을 끝내고 폴백('camMode-off'), 표시 화면 표식 사라짐
//   S4 camMode off + ?engine=cam: 카메라를 열지 않고 기본 엔진으로
//
// npm test에는 들어가지 않는다 (playwright는 프로젝트 의존성이 아니다). P1 E2E와 같은 방법으로 돌린다:
//   node <프로젝트>/test/e2e/p2-camera.e2e.mjs --playwright <임시폴더>/node_modules/playwright/index.mjs
// 가짜 카메라 파일은 크로미움 실행 옵션이라 영상마다 브라우저를 따로 띄운다. 데스크톱 크롬은 세로 파일을 제약(1280×720)에 맞춰
// 잘라 버리므로 가로 854×480 파일을 쓴다 (실제 폰이 세로 영상을 주는지는 실기기에서 확인할 일).
// 서버는 이 프로세스 안에서 임시 data 폴더·임의 포트로 켜고 끝나면 지운다. Y4M·폰 캡처는 임시 폴더에.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argPw = process.argv.indexOf('--playwright');
const pwSpec = argPw > 0 ? pathToFileURL(path.resolve(process.argv[argPw + 1])).href : process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(pwSpec);
const HERE = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-e2e-cam-'));
const { docShotsDir } = await import('./shots.mjs');
const DOCS = docShotsDir('p2'); // P5 AT-4: 기본 임시 폴더, --update-screenshots면 docs/screenshots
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

// ── 가짜 카메라 영상: 무대(표식 띠 + 그림 + 보정 점)를 한 자세로 찍은 회색 프레임 ──
const VW = 854, VH = 480;
const { stage, paint } = config;
const t0 = Date.now();
const stageImg = renderStage({ stage, paint, markers: config.markers, dots: config.calibDots.points, strokes: 12, darkTouch: 3, rnd: seededRandom(11) });
// 3m 앞, 오른쪽으로 15°·아래로 8° 비스듬히, 5° 기울여 그림 영역 (0.3, 0.62)을 겨눔
const POSE = { d: 3, yaw: 15, pitch: -8, roll: 5, aim: [0.3, 0.62] };
const shot = cameraPose({ stage, paint, widthM: config.physicalWidthM, ...POSE, short: VH, aspect: VW / VH, portrait: false, fovShort: 50 });
if (shot.w !== VW || shot.h !== VH) throw new Error(`영상 크기 ${shot.w}×${shot.h}`);
const markerFrames = Array.from({ length: 6 }, (_, k) => renderFrame(stageImg, stage, shot, { blur: 0.8, noise: 1.5, black: 0.15, rnd: seededRandom(100 + k) }));
const blankFrame = (seed) => { // 표식이 안 보이는 벽 (어두운 회색 + 잡음)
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
const S1_FILE = writeY4m('s1-fixed.y4m', markerFrames, 30);
// S2: 빈 화면 2초(30장) → 표식 1초(15장), 15fps로 되풀이. 카메라를 켜면 빈 화면부터라 첫 결과 전 잠금을 볼 수 있다
const S2_FILE = writeY4m('s2-blink.y4m', [...Array.from({ length: 30 }, (_, k) => blankFrame(500 + k)), ...Array.from({ length: 15 }, (_, k) => markerFrames[k % markerFrames.length])], 15);
const TRUTH = { x: shot.truth.x * W, y: shot.truth.y * H }; // 그림 영역 px
out(`가짜 카메라 영상 ${VW}×${VH} 만듦 (${Date.now() - t0}ms) · 정답 조준점 (${TRUTH.x.toFixed(1)}, ${TRUTH.y.toFixed(1)})px`);

// ── 서버: camMode off로 시작 (운영자 화면에서 auto로 바꾼다) ──
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-e2e-'));
const logs = [];
console.log = (...a) => logs.push(a.join(' '));
const srv = startServer({ ...config, displayToken: DISPLAY_TOKEN, adminPassword: ADMIN_PASSWORD, debugToken: '', publicUrl: '', supabaseUrl: '', dataDir, aimEngine: 'aim', camMode: 'off' }, { port: 0 });
const base = `http://127.0.0.1:${srv.http.address().port}`;
const inputlogs = [];
{
  const emit = srv.gallery.emit.bind(srv.gallery);
  srv.gallery.emit = (ev, ...a) => { if (ev === 'inputlog') inputlogs.push(a[0]); return emit(ev, ...a); };
}

const fakeCam = (file) => ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`, '--use-fake-ui-for-media-stream'];
const browsers = [];
const launch = async (args = []) => { const b = await chromium.launch({ executablePath: CHROME, headless: true, args }); browsers.push(b); return b; };
const consoleLines = new Map();

/** 폰 한 대. camera: 카메라 권한을 준다 (가짜 카메라 브라우저에서) */
async function openPhone(browser, name, { query = '', hue = 200, camera = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, acceptDownloads: true, ...(camera && { permissions: ['camera'] }) });
  await ctx.addInitScript(({ hue }) => {
    localStorage.setItem('gyeopbit.color', JSON.stringify({ hue, family: 'warm', source: 'random' }));
    localStorage.setItem('gyeopbit.profile', JSON.stringify({ name: null, country: null })); // 이름 화면(3차 피드백)은 '이름 없이'로 지나간 것으로
    localStorage.setItem('gyeopbit.lang', 'ko');
    // 카메라 권한을 묻는 순간 준비 화면 안내가 보였는지 기록한다
    window.__gum = [];
    const md = navigator.mediaDevices;
    if (md?.getUserMedia) {
      const orig = md.getUserMedia.bind(md);
      md.getUserMedia = (c) => {
        const n = document.getElementById('prep-note');
        window.__gum.push({ t: performance.now(), note: n && !n.hidden ? n.textContent : null });
        return orig(c);
      };
    }
  }, { hue });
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
const holdDisabled = (p) => p.evaluate(() => document.getElementById('hold').disabled);
const displayCursor = (d, id) => d.evaluate((id) => {
  const el = document.querySelector(`.cursor[data-id="${id}"]`);
  if (!el) return null;
  const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(el.style.transform);
  return m && { x: +m[1], y: +m[2] };
}, id);
const serverCursor = (cid) => srv.gallery.cursors().find((c) => c.id === cid.slice(0, 8));
const part = (cid) => srv.gallery.participants.get(cid);
const strokesOf = (cid) => [...srv.gallery.strokes.values()].filter((s) => s.clientId === cid).length;
const holdCenter = async (p) => { const b = await p.locator('#hold').boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const errPx = (c) => c && Math.hypot(c.x - TRUTH.x, c.y - TRUTH.y);
const KO = { privacy: '뒷면 카메라 영상은 이 폰 안에서 위치 계산에만 쓰이고 저장·전송되지 않아요.', posture: '사진 찍듯 폰 뒷면을 벽으로 향해 주세요', lost: '벽의 표식이 보이게 폰을 들어 주세요' };

try {
  const B1 = await launch(fakeCam(S1_FILE));

  // ── S0 표시 화면: 표식 띠 ──
  const dctx = await B1.newContext({ viewport: { width: 1920, height: 1080 } });
  const display = await dctx.newPage();
  display.on('pageerror', (e) => out('display PAGEERROR', e.message));
  await display.goto(`${base}/display?token=${DISPLAY_TOKEN}`);
  await display.waitForFunction(() => window.gyeopbit?.renderer && document.querySelectorAll('.marker').length > 0);
  const mk = () => display.evaluate(() => ({
    ...window.gyeopbit.markers(),
    visible: [...document.querySelectorAll('.marker')].filter((e) => e.offsetParent !== null).length,
    on: document.body.classList.contains('markers-on'),
  }));
  let m0 = await mk();
  check('표시 화면: camMode off → 표식 없음 (P1 액자 그대로)', m0.camMode === 'off' && !m0.shown && m0.visible === 0 && !m0.on, JSON.stringify(m0));
  await display.keyboard.press('m');
  m0 = await mk();
  check('표시 화면: M 키 → 표식 14개 (위 8 + 아래 6)', m0.shown && m0.visible === 14 && m0.on, JSON.stringify(m0));
  await display.keyboard.press('m');
  m0 = await mk();
  check('표시 화면: M 키 한 번 더 → 표식 숨김', !m0.shown && m0.visible === 0, JSON.stringify(m0));

  // 운영자: 로그인, cam 엔진 버튼은 camMode off면 못 누름 → 카메라 표식 auto
  const actx = await B1.newContext({ viewport: { width: 1280, height: 1600 } });
  const admin = await actx.newPage();
  admin.on('dialog', (d) => d.accept());
  await admin.goto(`${base}/admin`);
  await admin.fill('#pw', ADMIN_PASSWORD);
  await admin.click('#login button');
  await admin.waitForSelector('#engine-seg button.on');
  const camBtnDisabled = () => admin.evaluate(() => document.querySelector('#engine-seg button[data-engine="cam"]')?.disabled);
  check('운영자: 엔진 "cam (실험)" 버튼이 있고 camMode off면 막힘', (await camBtnDisabled()) === true && (await admin.textContent('#engine-seg button[data-engine="cam"]')).includes('cam'));
  await admin.click('#cam-seg button[data-cam="auto"]');
  check('운영자: 카메라 표식 auto', await until(() => srv.gallery.camMode === 'auto', 3000));
  m0 = await until(async () => { const v = await mk(); return v.shown && v; }, 3000);
  check('표시 화면: camMode auto → 표식이 뜸', m0 && m0.camMode === 'auto' && m0.visible === 14, JSON.stringify(m0));
  check('운영자: auto면 cam 엔진 버튼을 누를 수 있음', await until(async () => (await camBtnDisabled()) === false, 2000));
  await display.keyboard.press('g');
  m0 = await mk();
  check('표시 화면: G 키 → 보정 점 9개', m0.dots && (await display.evaluate(() => [...document.querySelectorAll('#calib-dots *')].filter((e) => e.offsetParent !== null).length)) >= 9, JSON.stringify(m0));
  await display.screenshot({ path: path.join(DOCS, 'markers.png') });

  // ── S1 폰 P: ?engine=cam, 표식이 보이는 고정 자세 ──
  const P = await openPhone(B1, 'P', { query: '?engine=cam', hue: 20 });
  const idP = await clientIdOf(P);
  await P.click('#btn-join-saved');
  const prepNote = await until(async () => (await screen(P)) === 'prep' && text(P, '#prep-note'), 3000, 20);
  check('P: 준비 화면에 카메라 안내 한 줄', prepNote === KO.privacy, prepNote);
  check('P: 그리기 화면 (보정 단계 없음)', await until(async () => (await screen(P)) === 'draw', 10000));
  const gumP = await P.evaluate(() => window.__gum);
  check('P: 카메라 권한을 묻는 순간 안내가 보이고 있었음', gumP.length >= 1 && gumP[0].note === KO.privacy, JSON.stringify(gumP));
  const sP = await state(P);
  check('P: 입력 방식 cam, 폴백 없음', sP.inputMode === 'cam' && sP.camMode === 'auto' && !sP.fallbackFrom, `${sP.inputMode} ${sP.fallbackFrom}`);
  check('P: 쥐는 자세 안내', (await text(P, '#cam-hint')) === KO.posture);
  check('P: 카메라 엔진은 "다시 맞추기" 버튼 없음', await P.evaluate(() => document.getElementById('btn-recalib').hidden));
  check('P: 첫 결과를 받으면 그리기 버튼이 풀림', await until(async () => (await state(P)).cam.firstOk && !(await holdDisabled(P)), 5000));
  await sleep(1200); // One Euro가 자리 잡을 때까지
  const cP = serverCursor(idP);
  const cPpx = cP && { x: cP.x * W, y: cP.y * H };
  check('P: 서버 커서가 정답 조준점 ±15px', cPpx && errPx(cPpx) <= 15, cPpx && `(${cPpx.x.toFixed(1)}, ${cPpx.y.toFixed(1)}) 오차 ${errPx(cPpx).toFixed(1)}px`);
  const dP = await until(() => displayCursor(display, idP.slice(0, 8)), 2000);
  check('표시 화면: P 커서가 정답 조준점 ±15px', dP && errPx(dP) <= 15, dP && `(${dP.x.toFixed(1)}, ${dP.y.toFixed(1)}) 오차 ${errPx(dP).toFixed(1)}px`);
  await P.screenshot({ path: path.join(HERE, 'phone-cam-draw.png') });
  const pP = part(idP);
  check('서버: P의 pointer src = cam, q는 코어 값 (0.3~1)', pP.src.cam > 0 && pP.src.aim === 0 && pP.qN && pP.qSum / pP.qN >= 0.3 && pP.qSum / pP.qN <= 1, `${JSON.stringify(pP.src)} q ${(pP.qSum / pP.qN).toFixed(3)}`);
  const camP = (await state(P)).cam;
  check('P: 카메라 결과 인식률 (고정 자세)', camP.n > 10 && camP.ok / camP.n > 0.9, `${camP.ok}/${camP.n}`);

  // 과녁 시험: 과녁을 정답 자리에 두고 0.8초 누름 → cam 시도 성공
  await admin.click('#btn-target');
  await until(() => srv.gallery.target, 2000);
  srv.gallery.target = { ...srv.gallery.target, x: Math.round(TRUTH.x), y: Math.round(TRUTH.y) };
  srv.gallery.emit('target', srv.gallery.targetState());
  await P.mouse.move(...(await holdCenter(P)));
  await P.mouse.down();
  await sleep(800);
  await P.mouse.up();
  const rec = await until(() => srv.gallery.targetResults.find((r) => r.id === idP.slice(0, 8)), 3000);
  check('과녁: cam 시도 기록 (src cam, engine cam, 성공)', rec?.src === 'cam' && rec.engine === 'cam' && rec.success, rec && `${rec.distancePx}px, 점 ${rec.points}개`);
  check('운영자: 과녁 표에 카메라 (cam) 줄이 생김', await until(() => admin.evaluate(() => document.getElementById('target-table').textContent.includes('카메라 (cam)') && document.getElementById('target-compare').textContent.includes('카메라 (cam)')), 3000));
  await admin.click('#btn-target'); // 과녁 끝
  await until(() => !srv.gallery.target, 2000);

  // ?debug=cam (같은 가짜 카메라)
  const Dc = await openPhone(B1, 'Dc', { query: '?debug=cam', hue: 90 });
  await Dc.waitForSelector('.cdebug');
  await Dc.locator('.cdebug button', { hasText: '카메라 켜기' }).click();
  const dbgOk = await until(() => Dc.evaluate(() => /^OK/.test(document.querySelector('.cd-stats')?.textContent || '')), 8000);
  await sleep(1000);
  const dbgStats = await Dc.textContent('.cd-stats');
  check('?debug=cam: 표식 인식 OK · 처리 480 · 워커 예 · 수치', dbgOk && dbgStats.includes('처리 480') && dbgStats.includes('워커 예') && /ms \d/.test(dbgStats), dbgStats.split('\n').slice(0, 3).join(' | '));
  await Dc.screenshot({ path: path.join(DOCS, 'debug-cam.png'), fullPage: true });
  await Dc.locator('.cdebug button', { hasText: '카메라 끄기' }).click();

  // 끝내기 → inputlog cam 수치
  await sleep(4000); // 5초마다 보내는 inputinfo가 한 번은 지나가게
  await P.click('#btn-finish');
  check('P: 끝내기 → 완료 화면, 카메라 꺼짐', await until(async () => (await screen(P)) === 'done', 3000) && !(await P.evaluate(() => window.gyeopbit.cam.running)));
  const logP = await until(() => inputlogs.find((r) => r.id === idP.slice(0, 8)), 3000);
  const cs = logP?.cam;
  check('inputlog: engine cam, src.cam, cam 수치 (procShort·worker·lens·ms·fps·okRatio·RMS·표식px·지연)',
    logP?.engine === 'cam' && logP.src.cam > 0 && !logP.fallbackFrom && cs && cs.procShort === 480 && cs.worker === true && typeof cs.lens === 'string'
      && cs.msMedian > 0 && cs.msP90 >= cs.msMedian && cs.fps > 5 && cs.okRatio > 0.9 && cs.rmsMedian < 2 && cs.maxMarkerPxMedian >= 14 && cs.lagMs >= 0,
    JSON.stringify(cs));

  // ── S2 폰 Q: 표식 1초 / 빈 화면 2초 ──
  const B2 = await launch(fakeCam(S2_FILE));
  const Q = await openPhone(B2, 'Q', { query: '?engine=cam', hue: 250 });
  const idQ = await clientIdOf(Q);
  await Q.click('#btn-join-saved');
  await until(async () => (await screen(Q)) === 'draw', 10000, 20);
  const lockQ = { disabled: await holdDisabled(Q), firstOk: (await state(Q)).cam.firstOk, hint: await text(Q, '#cam-hint') };
  check('Q: 첫 결과 전에는 그리기 버튼 잠금', lockQ.disabled && !lockQ.firstOk && lockQ.hint === KO.posture, JSON.stringify(lockQ));
  check('Q: 표식이 보이면 잠금이 풀림', await until(async () => (await state(Q)).cam.firstOk && !(await holdDisabled(Q)), 4000, 20));
  await Q.mouse.move(...(await holdCenter(Q)));
  await Q.mouse.down();
  check('Q: 누르면 획 시작', await until(() => part(idQ).current, 600, 20));
  const strokesQ1 = strokesOf(idQ);
  check('Q: 표식을 500ms 넘게 못 보면 놓침 안내', await until(async () => (await state(Q)).cam.lost, 2500, 20) && (await text(Q, '#cam-hint')) === KO.lost);
  check('Q: 누른 채 놓치면 획을 끝냄', await until(() => !part(idQ).current, 500, 20) && !(await Q.evaluate(() => document.getElementById('hold').classList.contains('active'))));
  await Q.screenshot({ path: path.join(HERE, 'phone-cam-lost.png') });
  const tLost = serverCursor(idQ)?.t;
  await sleep(700);
  check('Q: 놓친 동안 위치 전송(하트비트 포함)이 멈춤', serverCursor(idQ)?.t === tLost, `${tLost} → ${serverCursor(idQ)?.t}`);
  check('Q: 다시 보이면 안내가 자세 문구로 돌아옴', await until(async () => !(await state(Q)).cam.lost, 2500, 20) && (await text(Q, '#cam-hint')) === KO.posture);
  await sleep(250);
  check('Q: 버튼을 누른 채여도 새 획은 시작하지 않음', !part(idQ).current && strokesOf(idQ) === strokesQ1, `획 ${strokesQ1} → ${strokesOf(idQ)}`);
  await Q.mouse.up();
  await Q.mouse.down();
  check('Q: 다시 누르면 새 획', await until(() => part(idQ).current, 500, 20) && strokesOf(idQ) === strokesQ1 + 1);
  await Q.mouse.up();
  check('Q: 놓침 횟수 기록', (await state(Q)).cam.lostCount >= 1 && part(idQ).input?.cam?.lost >= 1, `${(await state(Q)).cam.lostCount} / 서버 ${part(idQ).input?.cam?.lost}`);

  // ── S3 폰 R: 카메라 권한 없음 → 폴백 ──
  const B3 = await launch();
  const R = await openPhone(B3, 'R', { query: '?engine=cam', hue: 300, camera: false });
  const idR = await clientIdOf(R);
  await R.click('#btn-join-saved');
  await until(async () => ['draw', 'calib', 'gcalib'].includes(await screen(R)), 15000);
  const sR = await state(R);
  check('R: 카메라를 못 열면 자이로 → aim → 터치로 (fallbackFrom cam + 이유)', sR.inputMode !== 'cam' && sR.fallbackFrom === 'cam' && /^(NotAllowedError|NotFoundError|NotReadableError|NotSupportedError|insecure)$/.test(sR.fallbackReason), `${sR.inputMode} ${sR.fallbackFrom} ${sR.fallbackReason}`);
  await R.click('#btn-finish');
  const logR = await until(() => inputlogs.find((r) => r.id === idR.slice(0, 8)), 3000);
  check('inputlog: R fallbackFrom cam, fallbackReason', logR?.fallbackFrom === 'cam' && logR.fallbackReason === sR.fallbackReason && logR.engine === sR.inputMode, logR && `${logR.engine} ${logR.fallbackFrom} ${logR.fallbackReason}`);

  // ── 그리는 중 운영자가 camMode off → 폰 T는 획을 끝내고 폴백 ──
  const T = await openPhone(B1, 'T', { query: '?engine=cam', hue: 60 });
  const idT = await clientIdOf(T);
  await T.click('#btn-join-saved');
  await until(async () => (await screen(T)) === 'draw', 10000);
  await until(async () => (await state(T)).cam.firstOk, 4000);
  await T.mouse.move(...(await holdCenter(T)));
  await T.mouse.down();
  check('T: cam으로 그리는 중', await until(() => part(idT).current, 800, 20));
  await admin.click('#cam-seg button[data-cam="off"]');
  check('운영자: 카메라 표식 off', await until(() => srv.gallery.camMode === 'off', 3000));
  const sT = await until(async () => { const s = await state(T); return s.inputMode !== 'cam' && s.fallbackReason && s; }, 10000);
  check('T: camMode off → 폴백 (fallbackFrom cam, fallbackReason camMode-off)', sT && sT.fallbackFrom === 'cam' && sT.fallbackReason === 'camMode-off', sT && `${sT.inputMode} ${sT.fallbackFrom} ${sT.fallbackReason}`);
  check('T: 그리던 획을 끝내고 카메라를 끔', !part(idT).current && !(await T.evaluate(() => window.gyeopbit.cam.running)));
  await T.mouse.up();
  const m1 = await until(async () => { const v = await mk(); return !v.shown && v; }, 3000);
  check('표시 화면: camMode off → 표식 사라짐', m1 && m1.camMode === 'off' && m1.visible === 0, JSON.stringify(m1));
  check('운영자: off면 cam 엔진 버튼이 다시 막힘', await until(async () => (await camBtnDisabled()) === true, 2000));
  const sPdone = await state(P);
  check('P: 이미 끝낸 폰은 camMode off를 받아도 완료 화면 그대로 (카메라도 다시 안 켬)', sPdone.current === 'done' && !sPdone.fallbackReason && !(await P.evaluate(() => window.gyeopbit.cam.running)), `${sPdone.current} ${sPdone.inputMode} ${sPdone.fallbackReason}`);

  // ── S4 camMode off + ?engine=cam → 카메라를 열지 않음 ──
  const U = await openPhone(B1, 'U', { query: '?engine=cam', hue: 150 });
  await U.click('#btn-join-saved');
  await until(async () => ['draw', 'calib', 'gcalib'].includes(await screen(U)), 15000);
  const sU = await state(U);
  check('U: camMode off면 ?engine=cam이어도 cam을 쓰지 않고 카메라도 안 엶', sU.inputMode !== 'cam' && sU.fallbackFrom !== 'cam' && !sU.fallbackReason && (await U.evaluate(() => window.__gum.length)) === 0 && !(await U.evaluate(() => window.gyeopbit.cam)),
    `${sU.inputMode} ${sU.fallbackFrom} ${sU.fallbackReason}`);

  // 폰 캡처 (임시 폴더)
  await admin.screenshot({ path: path.join(HERE, 'admin.png'), fullPage: true });

  // 개인정보: 폰 → 서버 메시지에 영상이 없는지는 코드 구조로 보장 (camtrack.js는 소켓을 모름). 여기서는 서버가 받은 inputinfo 크기만 본다
  const infoSize = Math.max(...[idP, idQ, idT].map((id) => JSON.stringify(part(id)?.input || {}).length));
  check('서버가 받은 입력 정보가 작음 (영상·프레임 없음)', infoSize < 2000, `${infoSize}바이트`);

  // 페이지 오류 없음
  const errs = [...consoleLines].flatMap(([n, l]) => l.filter((x) => x.startsWith('PAGEERROR')).map((x) => `${n}: ${x}`));
  check('폰 페이지 오류 없음', !errs.length, errs.join(' / '));
  out('\n[폰 콘솔: cam 로그]');
  for (const [n, l] of consoleLines) for (const x of l.filter((x) => x.startsWith('[cam]'))) out(`  ${n}: ${x}`);
} catch (e) {
  out('E2E 예외', e);
  results.push({ name: 'exception', ok: false, detail: String(e) });
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  for (const f of fs.readdirSync(HERE).filter((f) => f.endsWith('.y4m'))) fs.rmSync(path.join(HERE, f)); // 수십 MB
  const fail = results.filter((r) => !r.ok);
  out(`\n${results.length - fail.length}/${results.length} 통과 · 화면 캡처: ${HERE}`);
  process.exit(fail.length ? 1 : 0);
}
