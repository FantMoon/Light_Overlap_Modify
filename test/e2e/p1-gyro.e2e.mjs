// 겹빛 P1 헤드리스 E2E: 합성 DeviceMotionEvent·DeviceOrientationEvent로 폰 여러 대를 흉내 내어
// 자이로 엔진 흐름 전체(센서 점검·폴백, 2점 보정과 표시 화면 링, 30Hz 전송·보간, 스윕 선 길이, 두 폰 독립, aim 경로, 운영자 전환)를 확인한다.
//
// npm test에는 들어가지 않는다 (playwright는 프로젝트 의존성이 아니다). 프로젝트 밖 임시 폴더에 설치해서 돌린다:
//   mkdir <임시폴더> && cd <임시폴더> && npm init -y && npm i playwright && npx playwright install chromium
//   node <프로젝트>/test/e2e/p1-gyro.e2e.mjs --playwright <임시폴더>/node_modules/playwright/index.mjs
// 이미 받아 둔 크롬을 쓰려면 CHROME=<chrome 실행 파일 경로>.
// 서버는 이 프로세스 안에서 임시 data 폴더·임의 포트로 켜고 끝나면 지운다.
// 결과: 콘솔에 PASS/FAIL, calibration.png (두 사람 보정 링, 기본은 임시 폴더 · --update-screenshots면 docs/screenshots), 폰·운영자 화면 캡처는 임시 폴더에.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argPw = process.argv.indexOf('--playwright');
const pwSpec = argPw > 0 ? pathToFileURL(path.resolve(process.argv[argPw + 1])).href : process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(pwSpec);
const HERE = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-e2e-shots-'));
const { docShotsDir } = await import('./shots.mjs');
const DOCS = docShotsDir('p1'); // P5 AT-4
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const { config } = await imp('server/config.js');
const { startServer } = await imp('server/app.js');

const CHROME = process.env.CHROME || undefined;
const DISPLAY_TOKEN = 'e2e-display';
const ADMIN_PASSWORD = 'e2e-admin';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-e2e-'));
const logs = [];
const origLog = console.log;
console.log = (...a) => logs.push(a.join(' '));
const srv = startServer({ ...config, displayToken: DISPLAY_TOKEN, adminPassword: ADMIN_PASSWORD, debugToken: '', publicUrl: '', supabaseUrl: '', dataDir, aimEngine: 'aim' }, { port: 0 });
const base = `http://127.0.0.1:${srv.http.address().port}`;
const out = (...a) => origLog(...a);
const W = config.canvasW, H = config.canvasH;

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

// ── 폰 센서 흉내: 60Hz로 DeviceMotionEvent·DeviceOrientationEvent를 만든다 ──
// 자세 = Rz(−(yaw + baseYaw)) · Rx(pitch). yaw +는 오른쪽, pitch +는 위. 화면은 위를 보고 폰 윗변이 벽 쪽 (겨누는 자세).
// rotationRate = 이전 샘플 → 이번 샘플의 기기 좌표 회전 / dt (deg/s 또는 rad/s), accelerationIncludingGravity = 기기 좌표의 +g 위쪽.
const SIM = (opts) => {
  if (!/^https?:$/.test(location.protocol)) return; // 탐색 전 about:blank에서는 돌리지 않는다
  const o = Object.assign({ hz: 60, unit: 'deg', motion: true, orientation: true, baseYaw: 0 }, opts);
  const D = Math.PI / 180;
  const qmul = (a, b) => [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2], a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
  const qconj = (q) => [q[0], -q[1], -q[2], -q[3]];
  const qrot = (q, v) => qmul(qmul(q, [0, ...v]), qconj(q)).slice(1);
  const axis = (ax, ang) => { const h = ang / 2, s = Math.sin(h); return [Math.cos(h), ax[0] * s, ax[1] * s, ax[2] * s]; };
  const pose = (yaw, pitch) => qmul(axis([0, 0, 1], -(yaw + o.baseYaw) * D), axis([1, 0, 0], pitch * D));
  const sim = { yaw: 0, pitch: 0, move: null, opts: o, sent: 0 };
  // 직선 이동: dur ms 동안 지금 자세에서 (yaw, pitch)로
  sim.moveTo = (yaw, pitch, dur = 400) => new Promise((res) => {
    sim.move = { t0: performance.now(), dur, y0: sim.yaw, p0: sim.pitch, y1: yaw, p1: pitch, res };
  });
  let prev = null;
  function tick() {
    const now = performance.now();
    if (sim.move) {
      const m = sim.move;
      const k = Math.min(1, (now - m.t0) / m.dur);
      sim.yaw = m.y0 + (m.y1 - m.y0) * k;
      sim.pitch = m.p0 + (m.p1 - m.p0) * k;
      if (k >= 1) { sim.move = null; m.res(); }
    }
    const q = pose(sim.yaw, sim.pitch);
    const up = qrot(qconj(q), [0, 0, 1]);
    if (o.orientation) {
      const ev = new DeviceOrientationEvent('deviceorientation', { alpha: ((-(sim.yaw + o.baseYaw)) % 360 + 360) % 360, beta: sim.pitch, gamma: 0, absolute: false });
      dispatchEvent(ev);
    }
    if (o.motion) {
      let rr = { alpha: 0, beta: 0, gamma: 0 };
      if (prev) {
        const dt = (now - prev.t) / 1000;
        const dq = qmul(qconj(prev.q), q);
        const s = Math.hypot(dq[1], dq[2], dq[3]);
        const ang = 2 * Math.atan2(s, dq[0]);
        const w = s > 1e-12 && dt > 0 ? [dq[1] / s * ang / dt, dq[2] / s * ang / dt, dq[3] / s * ang / dt] : [0, 0, 0]; // rad/s, 기기 x,y,z
        const k = o.unit === 'deg' ? 180 / Math.PI : 1;
        rr = { alpha: w[2] * k, beta: w[0] * k, gamma: w[1] * k };
      }
      const g = 9.81;
      const ev = new DeviceMotionEvent('devicemotion', {
        acceleration: { x: 0, y: 0, z: 0 },
        accelerationIncludingGravity: { x: up[0] * g, y: up[1] * g, z: up[2] * g },
        rotationRate: rr,
        interval: 1000 / o.hz,
      });
      dispatchEvent(ev);
      sim.sent++;
    }
    prev = { t: now, q };
  }
  sim.timer = setInterval(tick, 1000 / o.hz);
  window.__sim = sim;
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const consoleLines = new Map();
async function openPhone(name, { query = '', sim = {}, hue = 200 } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, acceptDownloads: true });
  await ctx.addInitScript(({ hue }) => {
    localStorage.setItem('gyeopbit.color', JSON.stringify({ hue, family: 'warm', source: 'random' }));
    localStorage.setItem('gyeopbit.profile', JSON.stringify({ name: null, country: null })); // 이름 화면(3차 피드백)은 '이름 없이'로 지나간 것으로
    localStorage.setItem('gyeopbit.lang', '"ko"'.slice(1, -1));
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

async function join(p) {
  await p.click('#btn-join-saved');
  return until(async () => ['gcalib', 'calib', 'draw', 'queue'].includes(await screen(p)), 10000);
}
/** 2점 보정: TL·BR 각도 (yaw, pitch). 단위가 바뀌어 '다시 해 주세요'가 나오면 다시 한다 */
async function calibrate2pt(p, tl, br, { tries = 3, onStep } = {}) {
  let retries = 0;
  for (let i = 0; i < tries; i++) {
    await until(() => p.evaluate(() => !document.getElementById('gcal-tap').disabled), 5000);
    await p.evaluate(([y, pt]) => window.__sim.moveTo(y, pt, 500), tl);
    await sleep(350);
    await p.click('#gcal-tap');
    await onStep?.(1);
    await p.evaluate(([y, pt]) => window.__sim.moveTo(y, pt, 600), br);
    await sleep(350);
    await p.click('#gcal-tap');
    if (await until(async () => (await screen(p)) === 'draw', 1000)) return { ok: true, retries };
    retries++;
  }
  return { ok: false, retries };
}
const displayCursor = (d, id) => d.evaluate((id) => {
  const el = document.querySelector(`.cursor[data-id="${id}"]`);
  if (!el) return null;
  const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(el.style.transform);
  return m && { x: +m[1], y: +m[2], pulses: el.querySelectorAll('.pulse').length };
}, id);
const serverCursor = (cid) => srv.gallery.cursors().find((c) => c.id === cid.slice(0, 8));
const rings = (d) => d.evaluate(() => [...document.querySelectorAll('.calib-ring')].map((e) => ({ id: e.dataset.id, step: +e.dataset.step, w: parseFloat(e.style.width) })));

try {
  // ── 표시 화면 ──
  const dctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const display = await dctx.newPage();
  display.on('pageerror', (e) => out('display PAGEERROR', e.message));
  await display.goto(`${base}/display?token=${DISPLAY_TOKEN}`);
  await display.waitForFunction(() => window.gyeopbit?.renderer);

  // ── 폰 A: ?engine=gyro, deg/s ──
  const A = await openPhone('A', { query: '?engine=gyro', sim: { unit: 'deg' }, hue: 20 });
  await join(A);
  const sA = await state(A);
  check('A: ?engine=gyro → 센서 점검 통과 → 2점 보정 화면', sA.inputMode === 'gyro' && sA.current === 'gcalib' && sA.sensorQ?.ok, JSON.stringify(sA.sensorQ));
  const idA = await clientIdOf(A);
  const ringA0 = await until(async () => (await rings(display)).find((r) => r.id === idA.slice(0, 8) && r.step === 0), 3000);
  check('표시 화면: A 보정 1/2 → 왼쪽 위 모서리 링', !!ringA0);
  check('A: 보정 단계 표시 1/2와 왼쪽 위 안내', (await A.textContent('#gcal-step')) === '1/2' && (await A.textContent('#gcal-prompt')).includes('왼쪽 위 모서리'));

  const calA = await calibrate2pt(A, [-20, 8], [20, -8], {
    onStep: async () => {
      const r = await until(async () => (await rings(display)).find((x) => x.id === idA.slice(0, 8) && x.step === 1), 3000);
      check('표시 화면: A 보정 2/2 → 오른쪽 아래 모서리 링 (왼쪽 위 링은 사라짐)', !!r && !(await rings(display)).some((x) => x.id === idA.slice(0, 8) && x.step === 0));
      check('A: 보정 단계 2/2 안내', (await A.textContent('#gcal-step')) === '2/2' && (await A.textContent('#gcal-prompt')).includes('오른쪽 아래 모서리'));
    },
  });
  check('A: 2점 보정 완료 → 그리기 화면', calA.ok, JSON.stringify(calA));
  check('표시 화면: A 보정이 끝나면 링이 사라짐', await until(async () => !(await rings(display)).some((r) => r.id === idA.slice(0, 8)), 3000));
  const stA = await state(A);
  const K = W / (2 * Math.tan(20 * Math.PI / 180));
  // 탄젠트 사영: 왼쪽 위(yaw −20°, pitch 8°)의 y = tan8°/cos20° → Ky = H·cos20°/(2·tan8°)
  const KY = (H * Math.cos(20 * Math.PI / 180)) / (2 * Math.tan(8 * Math.PI / 180));
  check('A: Kx·Ky가 각도로 계산한 값과 같음', Math.abs(stA.calib.kx - K) / K < 0.03 && Math.abs(stA.calib.ky - KY) / KY < 0.03, `kx ${stA.calib.kx.toFixed(0)} (기대 ${K.toFixed(0)}), ky ${stA.calib.ky.toFixed(0)} (기대 ${KY.toFixed(0)})`);

  // 보정 직후 '내 커서 찾기' 링
  const pulse = await until(async () => (await displayCursor(display, idA.slice(0, 8)))?.pulses > 0, 3000);
  check('표시 화면: 보정 직후 A 커서에 내 커서 찾기 링', !!pulse);

  // 커서 위치: yaw −10° → x = 0.5 − 0.5·tan10/tan20
  await A.evaluate(() => window.__sim.moveTo(-10, 0, 300));
  await sleep(900);
  const expAx = 0.5 - 0.5 * Math.tan(10 * Math.PI / 180) / Math.tan(20 * Math.PI / 180);
  const cA = serverCursor(idA);
  check('A: 커서 x가 탄젠트 사영 기대값 (서버)', cA && Math.abs(cA.x - expAx) * W < 6 && Math.abs(cA.y - 0.5) * H < 6, cA && `x ${(cA.x * W).toFixed(1)}px (기대 ${(expAx * W).toFixed(1)}), y ${(cA.y * H).toFixed(1)}px`);
  const dA = await displayCursor(display, idA.slice(0, 8));
  check('표시 화면: 보간한 A 커서가 같은 자리', dA && Math.abs(dA.x - expAx * W) < 8, dA && `x ${dA.x.toFixed(1)}px`);
  const interp = await display.evaluate(() => window.gyeopbit.cursors());
  check('표시 화면: 커서 보간 기록 (샘플·지연)', interp.some((c) => c.samples >= 2 && c.delay >= 40 && c.delay <= 120), JSON.stringify(interp));

  // 30Hz 전송: 움직이는 동안 1초에 서버가 받은 pointer 수
  const pA = srv.gallery.participants.get(idA);
  await A.evaluate(() => { window.__sim.moveTo(10, 3, 1000); }); // 이동이 끝나길 기다리지 않는다
  await sleep(50);
  // 서버가 받은 수는 커서 t 갱신 횟수로 센다
  let lastT = null; let changes = -1;
  const t0 = Date.now();
  while (Date.now() - t0 < 900) {
    const c = serverCursor(idA);
    if (c && c.t !== lastT) { changes++; lastT = c.t; }
    await sleep(5);
  }
  check('A: 겨누며 움직이는 동안 전송 약 30Hz (서버가 받은 커서 갱신)', changes / 0.9 >= 24 && changes / 0.9 <= 36, `${(changes / 0.9).toFixed(1)}회/초`);
  await sleep(300);
  // 가만히 있으면 0.5초마다 하트비트
  await sleep(400);
  lastT = serverCursor(idA)?.t; changes = 0;
  const t1 = Date.now();
  while (Date.now() - t1 < 2100) {
    const c = serverCursor(idA);
    if (c && c.t !== lastT) { changes++; lastT = c.t; }
    await sleep(10);
  }
  check('A: 가만히 있으면 500ms마다 하트비트만', changes >= 3 && changes <= 5, `2.1초에 ${changes}회`);

  // ── 스윕: −15° → +15° 2초, 누른 채 → 선 가로 길이 ±15% ──
  await A.evaluate(() => window.__sim.moveTo(-15, 0, 300));
  await sleep(500);
  const hold = await A.locator('#hold').boundingBox();
  await A.mouse.move(hold.x + hold.width / 2, hold.y + hold.height / 2);
  await A.mouse.down();
  await sleep(150);
  await A.evaluate(() => { window.__sim.moveTo(15, 0, 2000); });
  await sleep(2300);
  await A.mouse.up();
  await sleep(300);
  const strokesA = [...srv.gallery.strokes.values()].filter((s) => s.clientId === idA);
  const st = strokesA[strokesA.length - 1];
  const xs = st ? st.points.map((p) => p[0] * W) : [];
  const span = xs.length ? Math.max(...xs) - Math.min(...xs) : 0;
  const expSpan = W * Math.tan(15 * Math.PI / 180) / Math.tan(20 * Math.PI / 180);
  check('A: yaw −15°→+15° 2초 스윕 선 가로 길이가 기대값 ±15%', st && Math.abs(span - expSpan) / expSpan <= 0.15, `${span.toFixed(0)}px (기대 ${expSpan.toFixed(0)}px, ${((span / expSpan - 1) * 100).toFixed(1)}%), 점 ${xs.length}개`);
  const ys = st ? st.points.map((p) => p[1] * H) : [];
  check('A: 스윕 중 세로 흔들림 작음 (pitch 0)', ys.length && Math.max(...ys) - Math.min(...ys) < 12, ys.length && `${(Math.max(...ys) - Math.min(...ys)).toFixed(1)}px`);
  check('서버: A의 pointer src = gyro, q 평균 1.0', pA.src.gyro > 0 && pA.qN && Math.abs(pA.qSum / pA.qN - 1) < 1e-9, JSON.stringify(pA.src));

  // ── 폰 B: rad/s 보고, 기준 방향 40° 돌아가 있음, 다른 보정 ──
  const B = await openPhone('B', { query: '?engine=gyro', sim: { unit: 'rad', baseYaw: 40 }, hue: 250 });
  await join(B);
  const idB = await clientIdOf(B);
  // A도 다시 맞추기 → 두 사람이 동시에 보정 중: 스크린샷
  await A.click('#btn-recalib');
  await until(async () => (await screen(A)) === 'gcalib');
  await until(() => A.evaluate(() => !document.getElementById('gcal-tap').disabled), 3000);
  await A.evaluate(() => window.__sim.moveTo(-20, 8, 300));
  await sleep(400);
  await A.click('#gcal-tap'); // A → 2/2 (오른쪽 아래)
  const both = await until(async () => {
    const r = await rings(display);
    return r.some((x) => x.id === idA.slice(0, 8) && x.step === 1) && r.some((x) => x.id === idB.slice(0, 8) && x.step === 0) && r;
  }, 3000);
  check('표시 화면: 두 사람 보정 링이 각자 색·모서리로 (A 오른쪽 아래, B 왼쪽 위)', !!both, JSON.stringify(both));
  await display.screenshot({ path: path.join(DOCS, 'calibration.png') });
  await B.screenshot({ path: path.join(HERE, 'phone-gcalib.png') });
  // A 마무리
  await A.evaluate(() => window.__sim.moveTo(20, -8, 500));
  await sleep(400);
  await A.click('#gcal-tap');
  check('A: 다시 맞추기 완료', await until(async () => (await screen(A)) === 'draw', 2000));
  // B 보정 (같은 모서리에 둘이면 링이 겹치지 않게 바깥으로)
  const calB = await calibrate2pt(B, [-30, 12], [30, -12]);
  const sB = await state(B);
  check('B: rad/s 기기도 2점 보정 완료 (단위 판별 후)', calB.ok && sB.current === 'draw', `${JSON.stringify(calB)} unit ${await B.evaluate(() => window.gyeopbit.gyro.core.stats.unit + '/' + window.gyeopbit.gyro.core.stats.unitSource)}`);
  // 독립 커서: A는 yaw −10°, B는 yaw +10° (B 기준)
  await A.evaluate(() => window.__sim.moveTo(-10, 0, 300));
  await B.evaluate(() => window.__sim.moveTo(10, 0, 300));
  await sleep(1000);
  const expBx = 0.5 + 0.5 * Math.tan(10 * Math.PI / 180) / Math.tan(30 * Math.PI / 180);
  const cA2 = serverCursor(idA), cB2 = serverCursor(idB);
  check('A·B 커서가 서로 섞이지 않고 각자 보정대로', cA2 && cB2 && Math.abs(cA2.x - expAx) * W < 8 && Math.abs(cB2.x - expBx) * W < 8 && Math.abs(cB2.y - 0.5) * H < 8,
    `A x ${(cA2?.x * W).toFixed(1)} (기대 ${(expAx * W).toFixed(1)}), B x ${(cB2?.x * W).toFixed(1)} (기대 ${(expBx * W).toFixed(1)}), B y ${(cB2?.y * H).toFixed(1)}`);
  const dB = await displayCursor(display, idB.slice(0, 8));
  check('표시 화면: B 커서가 B 자리', dB && Math.abs(dB.x - expBx * W) < 10, dB && `x ${dB.x.toFixed(1)}`);

  // 어긋남: B가 화면 밖(yaw 60°)을 1.5초 넘게 → 칩
  await B.evaluate(() => window.__sim.moveTo(60, 0, 200));
  const chip = await until(async () => (await state(B)).chip === 'lost', 4000);
  check('B: 누르지 않은 채 화면 밖 1.5초 → "화면이 어긋났어요 · 다시 맞추기" 칩', chip && (await B.textContent('#gyro-chip')) === '화면이 어긋났어요 · 다시 맞추기');
  await B.evaluate(() => window.__sim.moveTo(0, 0, 200));
  check('B: 화면 안으로 돌아오면 칩이 사라짐', await until(async () => (await state(B)).chip == null, 3000));
  check('B: lost 횟수 기록', (await state(B)).lost === 1);
  // q = 0.3 (화면 밖)
  check('서버: B의 q 평균 < 1 (화면 밖 0.3이 섞임)', srv.gallery.participants.get(idB).qSum / srv.gallery.participants.get(idB).qN < 1);

  // 내 커서 찾기 버튼: 2초에 1번
  let pulses = 0;
  const origEmit = srv.gallery.emit;
  // (gallery 'pulse' 이벤트 수를 센다)
  const unhook = (() => { const f = srv.gallery.emit.bind(srv.gallery); srv.gallery.emit = (ev, ...a) => { if (ev === 'pulse') pulses++; return f(ev, ...a); }; return () => { srv.gallery.emit = origEmit; }; })();
  await B.click('#btn-find');
  await B.click('#btn-find');
  await sleep(300);
  unhook();
  check('B: "내 커서 찾기" 두 번 연속 → 서버 pulse 1번', pulses === 1, `${pulses}`);

  // 화면 꺼짐 흉내: 센서 1.5초 멈춤 → '다시 맞추기' 칩
  await B.evaluate(() => { clearInterval(window.__sim.timer); });
  await sleep(1500);
  await B.evaluate(`(${SIM.toString()})({ unit: 'rad', baseYaw: 40 })`); // 다시 켬 (새 시뮬레이터)
  const gap = await until(async () => (await state(B)).chip === 'gap', 3000);
  check('B: 센서가 1초 넘게 멈췄다 돌아오면 "다시 맞추기" 칩', gap && (await B.textContent('#gyro-chip')) === '다시 맞추기');

  // 입력 정보 (inputlog용)
  const inA = srv.gallery.participants.get(idA).input;
  check('서버: A inputinfo (engine gyro, sensorQ ok, calib 2pt count 2, recenter 1)', inA?.engine === 'gyro' && inA.sensorQ?.ok && inA.calib?.mode === '2pt' && inA.calib.count === 2 && inA.recenter === 1, JSON.stringify(inA));
  const inB = srv.gallery.participants.get(idB).input;
  check('서버: B inputinfo unit rad, lost 1', inB?.sensorQ?.unit === 'rad' && inB.lost === 1, JSON.stringify(inB));

  // ── 폰 C: ?engine=aim (P0 경로 그대로) ──
  const C = await openPhone('C', { query: '?engine=aim', sim: { unit: 'deg' }, hue: 120 });
  await join(C);
  check('C: ?engine=aim → 기존 가운데 기준점 화면', (await screen(C)) === 'calib' && (await state(C)).inputMode === 'aim');
  await C.click('#btn-calib');
  await until(async () => (await screen(C)) === 'draw');
  await C.evaluate(() => window.__sim.moveTo(10, 0, 300));
  await sleep(1000);
  const idC = await clientIdOf(C);
  const cC = serverCursor(idC);
  check('C: aim 커서 = 0.5 + 10°/40° (선형, 기존과 같음)', cC && Math.abs(cC.x - 0.75) < 0.01, cC && `x ${cC.x}`);
  check('서버: C의 src = aim', srv.gallery.participants.get(idC).src.aim > 0 && srv.gallery.participants.get(idC).src.gyro === 0);

  // ── 폰 F: 자이로 센서 없음 → 터치 / 폰 G: 방향 센서만 → 간단 모드 ──
  const F = await openPhone('F', { query: '?engine=gyro', sim: null, hue: 300 });
  await join(F);
  const sF = await state(F);
  check('F: 움직임 센서 없음 → 터치로, 안내 문구', sF.inputMode === 'touch' && sF.fallbackFrom === 'gyro' && (await F.textContent('#notice')) === '이 폰에서는 센서가 불안정해서 터치로 그려요.', `${sF.inputMode} ${sF.sensorQ?.failReason}`);
  const G = await openPhone('G', { query: '?engine=gyro', sim: { motion: false }, hue: 60 });
  await join(G);
  const sG = await state(G);
  check('G: 회전 속도 없음 → 간단 모드(aim), 안내 문구', sG.inputMode === 'aim' && sG.current === 'calib' && (await G.textContent('#notice')) === '이 폰에서는 간단 모드로 그려요.', `${sG.inputMode} ${sG.sensorQ?.failReason}`);

  // 터치 패드 바깥 상자 (Q1): 둥근 모서리 바깥 상자를 눌러도 (0,0)
  const pad = await F.locator('#pad').boundingBox();
  await F.mouse.move(pad.x - 6, pad.y - 6);
  await F.mouse.down();
  await sleep(120);
  const idF = await clientIdOf(F);
  const cF = serverCursor(idF);
  await F.mouse.up();
  check('F: 패드 바깥 상자(모서리 밖 6px)를 누르면 그림 영역 (0,0)', cF && cF.x === 0 && cF.y === 0, cF && `(${cF.x}, ${cF.y})`);

  // ── 운영자: 엔진 전환 → 새 참여부터 ──
  const actx = await browser.newContext({ viewport: { width: 1280, height: 1400 } });
  const admin = await actx.newPage();
  admin.on('dialog', (d) => d.accept());
  await admin.goto(`${base}/admin`);
  await admin.fill('#pw', ADMIN_PASSWORD);
  await admin.click('#login button');
  await admin.waitForSelector('#engine-seg button.on');
  check('운영자: 엔진 기본값 aim 표시', (await admin.getAttribute('#engine-seg button.on', 'data-engine')) === 'aim');
  await admin.fill('#target-distance', '5');
  await admin.dispatchEvent('#target-distance', 'change');
  check('운영자: 측정 거리 5m', await until(() => srv.gallery.targetDistanceM === 5, 2000));
  check('운영자: 비교표·엔진 열 있음', (await admin.$('#target-compare')) && (await admin.textContent('#active')).includes('gyro'));
  await admin.click('#engine-seg button[data-engine="gyro"]');
  check('운영자: 엔진 gyro로 전환', await until(() => srv.gallery.aimEngine === 'gyro', 2000));
  const E = await openPhone('E', { query: '', sim: { unit: 'deg' }, hue: 180 });
  await sleep(300);
  await join(E);
  check('E: 주소에 engine 없음 → 서버 기본(gyro)으로 참여', (await state(E)).inputMode === 'gyro' && (await screen(E)) === 'gcalib');
  check('A: 엔진을 바꿔도 지금 참여는 그대로 gyro, C는 aim', (await state(A)).inputMode === 'gyro' && (await state(C)).inputMode === 'aim');
  await admin.screenshot({ path: path.join(HERE, 'admin.png'), fullPage: true });

  // 빨리 시작 (E)
  await until(() => E.evaluate(() => !document.getElementById('gcal-tap').disabled), 3000);
  await E.click('#gcal-quick');
  const idE = (await clientIdOf(E)).slice(0, 8);
  const ringE = await until(async () => (await rings(display)).find((r) => r.id === idE && r.step === 2), 2000);
  check('E: 빨리 시작 → 표시 화면 가운데 링', !!ringE);
  await E.click('#gcal-tap');
  await until(async () => (await screen(E)) === 'draw');
  check('E: 빨리 시작 보정 = quick, Kx = 기본 시야각 40°', (await state(E)).calib?.mode === 'quick' && Math.abs((await state(E)).calib.kx - K) < 1);
  await sleep(400);
  const pE = srv.gallery.participants.get(await clientIdOf(E));
  check('서버: 빨리 시작 q = 0.5', pE.qN > 0 && Math.abs(pE.qSum / pE.qN - 0.5) < 1e-9, `${pE.qSum / pE.qN}`);

  // 디버그 오버레이 (?debug=gyro)
  const Dg = await openPhone('Dg', { query: '?engine=gyro&debug=gyro&oe=1.0,0.05', sim: { unit: 'deg' }, hue: 90 });
  await join(Dg);
  await sleep(500);
  const dbgText = await Dg.textContent('.gdebug pre');
  check('?debug=gyro 오버레이 (Hz, bias, sensorQ …)', /Hz \d/.test(dbgText) && dbgText.includes('sensorQ ok') && dbgText.includes('sign +'), dbgText.split('\n').slice(0, 3).join(' | '));
  check('?oe=1.0,0.05 → One Euro 값 바뀜', await Dg.evaluate(() => { const o = window.gyeopbit.gyro.core.options.oneEuro; return o.minCutoff === 1 && o.beta === 0.05; }));
  const [dl] = await Promise.all([Dg.waitForEvent('download'), Dg.click('.gdebug button')]);
  const dlPath = await dl.path();
  const dump = JSON.parse(fs.readFileSync(dlPath, 'utf8'));
  check('"기록" → 최근 30초 원시 샘플 JSON 내려받기', dump.samples.length > 60 && dump.samples[0].r && dump.samples[0].a && dump.stats, `${dump.samples.length}개, ${dl.suggestedFilename()}`);

  // 다시 참여: 자이로 기준은 참여마다 새로 맞춘다
  await A.click('#btn-finish');
  await until(async () => (await screen(A)) === 'done', 3000);
  await A.click('#btn-again');
  check('A: 완료 후 다시 참여 → 자이로 보정부터 (이전 참여의 기준을 쓰지 않음)', await until(async () => (await screen(A)) === 'gcalib', 6000) && (await state(A)).calib == null);

  // 페이지 오류 없음
  const errs = [...consoleLines].flatMap(([n, l]) => l.filter((x) => x.startsWith('PAGEERROR')).map((x) => `${n}: ${x}`));
  check('폰 페이지 오류 없음', !errs.length, errs.join(' / '));
  out('\n[폰 콘솔: gyro 로그]');
  for (const [n, l] of consoleLines) for (const x of l.filter((x) => x.startsWith('[gyro]'))) out(`  ${n}: ${x}`);
} catch (e) {
  out('E2E 예외', e);
  results.push({ name: 'exception', ok: false, detail: String(e) });
} finally {
  await browser.close();
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  const fail = results.filter((r) => !r.ok);
  out(`\n${results.length - fail.length}/${results.length} 통과 · 화면 캡처: ${HERE}`);
  process.exit(fail.length ? 1 : 0);
}
