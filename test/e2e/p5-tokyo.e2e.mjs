// 겹빛 P5 헤드리스 E2E (도쿄 준비). 실제 GPU로 표시 화면을 띄워 확인한다 (헤드리스여도 --use-angle=d3d11).
//   W  장애 복구 (AW)
//      W1 WebGL 컨텍스트를 잃었다 되살아남 → 새 렌더러로 다시 그림, 마른 획 픽셀 차이 0, 새로고침 없음
//      W2 WebGL이 안 돌아옴 → glRestoreWaitMs 뒤 스스로 새로고침 ('webgl-lost'), 다시 그려 픽셀 차이 0
//      W3 서버가 35초 꺼짐 (표시 화면 소켓 30초 넘게 끊김) → 프레임은 계속, 다시 켜면 저절로 붙어 이어서 그림, 새로고침 없음
//      W4 프레임이 멈춤 (noFrameMs) → 스스로 새로고침 ('no-frames'), 투사 보정 그대로
//      W5 새 프로필(키오스크 첫 실행)의 표시 화면 → 서버 settings.json의 투사 보정을 되살림
//   X  일본어 폰·LINE·포스터 (AX)
//      X1 ja-JP 폰은 일본어, 360px 폭에서 모든 화면 글·버튼이 넘치지 않음 (캡처 phone-ja.png)
//      X2 한·日·EN 전환·기억, navigator.language별 기본 언어
//      X3 LINE·인스타그램 앱 안 브라우저 안내, LINE은 openExternalBrowser=1로 다시 열기
//      X4 QR이 localhost면 포스터 인쇄 막힘
//      X5 HTTPS 공개 주소면 A4·A3 인쇄: QR ≥ 8cm, 3단계 일·영·한, 자세 그림, 개인정보·촬영 안내, PDF 한 장 (캡처 poster.png)
//   Y  비상 스위치·현장 점검 (AY)
//      Y1 새 참여 멈춤 → 폰 안내(한·일), 참여 안 됨, 끄면 다시 참여
//      Y2 표시 화면 '잠시 점검 중' 켜고 끄기
//      Y3 스위치마다 설정 이력
//      Y4 현장 점검 탭 10항목, 점검 결과 복사 (캡처 site-check.png)
//
// npm test에는 들어가지 않는다 (playwright는 프로젝트 의존성이 아니다). P1~P4 E2E와 같은 방법으로 돌린다:
//   node test/e2e/p5-tokyo.e2e.mjs --playwright <임시폴더>/node_modules/playwright/index.mjs [--only W|X|Y] [--update-screenshots]
// 서버는 이 프로세스 안에서 임시 data 폴더·임의 포트로 켜고 끝나면 지운다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const argOf = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const pwSpec = argOf('--playwright') ? pathToFileURL(path.resolve(argOf('--playwright'))).href : process.env.PLAYWRIGHT_MODULE || 'playwright';
const ONLY = (argOf('--only') || '').toUpperCase();
const { chromium } = await import(pwSpec);
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const { config } = await imp('server/config.js');
const { startServer } = await imp('server/app.js');
const { docShotsDir } = await import('./shots.mjs');

const DISPLAY_TOKEN = 'e2e-display';
const ADMIN_PASSWORD = 'e2e-admin';
const GPU_ARGS = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'];
const origLog = console.log;
const out = (...a) => origLog(...a);
const SHOTS = ONLY && !/[XY]/.test(ONLY) ? null : docShotsDir('p5');

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); out(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 100) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return v;
    await sleep(step);
  }
}
const want = (k) => !ONLY || ONLY.includes(k);

/** 서버 켜기 (같은 data 폴더·포트로 다시 켤 수 있게) */
function serve(dataDir, port = 0, extra = {}) {
  for (const m of ['log', 'info']) console[m] = () => {};
  return startServer({
    ...config, displayToken: DISPLAY_TOKEN, adminPassword: ADMIN_PASSWORD, debugToken: '', publicUrl: '', supabaseUrl: '',
    display: { ...config.display, watchdog: { ...config.display.watchdog, noFrameMs: 3000, glRestoreWaitMs: 3000, healthMs: 1000 } },
    ...extra, dataDir,
  }, { port });
}

/** 서버 안에서 사람 몇 명이 그리고 끝냄 (마른 획) + 한 명은 그리는 중 (젖은 획) */
function drawSome(g, tag, people = 4, wet = true) {
  for (let i = 0; i < people; i++) {
    const id = `${tag}-${i}`;
    g.join(id, { hue: 20 + i * 70, family: i % 2 ? 'cool' : 'warm', source: 'face' });
    for (let k = 0; k < 3; k++) {
      const x0 = 0.1 + 0.2 * i + 0.03 * k, y0 = 0.2 + 0.15 * k;
      for (let j = 0; j <= 12; j++) g.pointer(id, { x: x0 + 0.01 * j, y: y0 + 0.02 * Math.sin(j), down: true, tool: 'pen', style: 'brush', width: 'm', src: 'touch' });
      g.pointer(id, { x: x0, y: y0, down: false });
    }
    g.finish(id);
  }
  if (wet) {
    const id = `${tag}-wet`;
    g.join(id, { hue: 300, family: 'cool', source: 'face' });
    for (let j = 0; j <= 15; j++) g.pointer(id, { x: 0.3 + 0.02 * j, y: 0.7, down: true, tool: 'pen', style: 'brush', width: 'l', src: 'touch' });
    g.pointer(id, { x: 0.3, y: 0.7, down: false });
  }
}

async function openDisplay(browser, base, { context = null } = {}) {
  const ctx = context || await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${base}/display?token=${DISPLAY_TOKEN}`);
  await page.waitForFunction(() => window.gyeopbit?.canvas?.()?.loads > 0, null, { timeout: 60000 });
  return { ctx, page, errors };
}
/** 표시 화면이 서버의 마지막 마른 획까지 다 그렸나 */
const synced = (page, head) => page.evaluate((h) => { const c = window.gyeopbit.canvas(); return !c.busy && c.baseN === h && !c.inconsistent; }, head);
/** 마른 획 캔버스(base) 픽셀을 페이지 안에 남겨 둔다 */
const keepBase = (page) => page.evaluate(() => { const r = window.gyeopbit.renderer; window.__before = r.readTarget(r.base); return window.__before.length; });
/** 남겨 둔 것과 지금 base의 차이 (다시 불러온 페이지면 남겨 둔 것이 없다 → 주어진 배열과) */
const diffBase = (page) => page.evaluate(() => {
  const r = window.gyeopbit.renderer;
  const a = window.__before, b = r.readTarget(r.base);
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
});
const baseHash = (page) => page.evaluate(() => {
  const r = window.gyeopbit.renderer;
  const b = r.readTarget(r.base);
  let h = 2166136261;
  for (let i = 0; i < b.length; i += 1) h = Math.imul(h ^ b[i], 16777619);
  let ink = 0;
  for (let i = 3; i < b.length; i += 4) if (b[i]) ink++;
  return { hash: h >>> 0, ink };
});

// ───────────────────────── W: 장애 복구 ─────────────────────────
async function sectionW(browser) {
  out('\n── W 장애 복구 (AW) ──');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-e2e-p5w-'));
  let srv = serve(dataDir);
  const port = srv.http.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    drawSome(srv.gallery, 'w', 4, true);
    const d = await openDisplay(browser, base);
    const head0 = srv.canvas.head;
    await until(() => synced(d.page, head0));
    const h0 = await baseHash(d.page);
    out(`  마른 획 ${head0}개, 잉크 픽셀 ${h0.ink}`);
    await keepBase(d.page);
    const webgl = await d.page.evaluate(() => window.gyeopbit.recovery().webgl);
    out(`  WebGL: ${webgl}`);

    // W1 잃었다 되살아남
    await d.page.evaluate(() => {
      const ext = window.gyeopbit.renderer.gl.getExtension('WEBGL_lose_context');
      window.__lose = ext;
      ext.loseContext();
      setTimeout(() => ext.restoreContext(), 1000);
    });
    await until(() => d.page.evaluate(() => window.gyeopbit.recovery().glRestores === 1), 15000);
    await until(() => synced(d.page, head0), 20000);
    const rec1 = await d.page.evaluate(() => ({ ...window.gyeopbit.recovery(), wet: window.gyeopbit.canvas().wet }));
    check('W1 WebGL 잃음 → 되살아나면 새 렌더러로 다시 그림 (새로고침 없음)', rec1.glRestores === 1 && rec1.reloads === 0 && !rec1.glLost, JSON.stringify({ glRestores: rec1.glRestores, reloads: rec1.reloads, wet: rec1.wet }));
    const diff1 = await diffBase(d.page);
    check('W1 되살린 뒤 마른 획 픽셀 차이 0', diff1 === 0, `다른 바이트 ${diff1}`);
    check('W1 그리는 중인 획도 다시', rec1.wet === 1, `젖은 획 ${rec1.wet}`);

    // W2 안 돌아옴 → 스스로 새로고침
    await d.page.evaluate(() => window.gyeopbit.renderer.gl.getExtension('WEBGL_lose_context').loseContext());
    const t2 = Date.now();
    await until(() => d.page.evaluate(() => window.gyeopbit?.recovery?.().reloads === 1).catch(() => false), 15000);
    await d.page.waitForFunction(() => window.gyeopbit?.canvas?.()?.loads > 0, null, { timeout: 30000 });
    await until(() => synced(d.page, head0), 20000);
    const rec2 = await d.page.evaluate(() => window.gyeopbit.recovery());
    const h2 = await baseHash(d.page);
    check('W2 WebGL이 안 돌아오면 glRestoreWaitMs 뒤 스스로 새로고침', rec2.reloads === 1 && /webgl-lost/.test(rec2.lastReload || ''), `${Math.round((Date.now() - t2) / 100) / 10}초 · ${rec2.lastReload}`);
    check('W2 새로고침 뒤 같은 그림 (base 해시)', h2.hash === h0.hash, `${h2.hash} vs ${h0.hash}`);

    // W3 서버가 35초 꺼짐
    await keepBase(d.page);
    const before3 = await d.page.evaluate(() => ({ ...window.gyeopbit.socket(), reloads: window.gyeopbit.recovery().reloads }));
    srv.saveNow();
    const errs3 = d.errors.length; // 꺼져 있는 동안 소켓 재접속 시도의 ERR_CONNECTION_REFUSED는 예상된 것
    await srv.close();
    const off0 = Date.now();
    await d.page.evaluate(() => { window.__f = 0; const step = () => { window.__f++; requestAnimationFrame(step); }; requestAnimationFrame(step); });
    await sleep(35000);
    const offFrames = await d.page.evaluate(() => window.__f);
    const offShown = await d.page.evaluate(() => !document.getElementById('error')?.classList.contains('hidden') && document.getElementById('error')?.textContent || '');
    srv = serve(dataDir, port);
    drawSome(srv.gallery, 'w3', 1, false); // 꺼져 있던 사이가 아니라 다시 켠 뒤에 새로 그린 획
    const head3 = srv.canvas.head;
    const back = await until(() => d.page.evaluate(() => window.gyeopbit.socket().connected), 20000);
    const backMs = Date.now() - off0 - 35000;
    const offErrors = d.errors.splice(errs3);
    const unexpectedOff = offErrors.filter((e) => !/ERR_CONNECTION_REFUSED/.test(e));
    d.errors.push(...unexpectedOff);
    await until(() => synced(d.page, head3), 20000);
    const after3 = await d.page.evaluate(() => ({ ...window.gyeopbit.socket(), reloads: window.gyeopbit.recovery().reloads }));
    check('W3 서버가 35초 꺼져도 표시 화면 프레임은 계속', offFrames > 35 * 30, `${offFrames}프레임 · 안내 '${offShown.trim().slice(0, 30)}'`);
    check('W3 다시 켜면 저절로 붙음 (새로고침 없음)', back && after3.reloads === before3.reloads && after3.drops > before3.drops, `다시 켠 뒤 ${Math.round(backMs / 100) / 10}초 · 끊김 ${after3.drops}번`);
    const c3 = await d.page.evaluate(() => window.gyeopbit.canvas());
    check('W3 다시 붙은 뒤 새 획까지 이어서 (baseN = head)', c3.baseN === head3, `${c3.baseN} / ${head3}`);
    console.log(`  꺼져 있던 동안 브라우저 콘솔: 연결 거부 ${offErrors.length - unexpectedOff.length}줄 (예상), 그 밖 ${unexpectedOff.length}줄`);
    await d.page.screenshot({ path: path.join(os.tmpdir(), 'gyeopbit-e2e-p5-w3.png') }).catch(() => {});

    // W4 프레임 멈춤 → 스스로 새로고침, 투사 보정 그대로
    const warp = [[30, 20], [1880, 12], [1900, 1060], [10, 1070]];
    await d.page.evaluate((w) => localStorage.setItem('gyeopbit.warp', JSON.stringify(w)), warp);
    await until(() => srv.displayHealthList().some((h) => h.warp), 8000);
    const savedWarp = await until(() => JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).warp, 8000);
    check('W4 투사 보정이 서버 settings.json에도 저장', JSON.stringify(savedWarp?.corners) === JSON.stringify(warp), JSON.stringify(savedWarp?.corners));
    const r4 = await d.page.evaluate(() => window.gyeopbit.recovery().reloads);
    const t4 = Date.now();
    await d.page.evaluate(() => window.gyeopbit.stallFramesForTest());
    await until(() => d.page.evaluate(() => { const r = window.gyeopbit?.recovery?.(); return !!r && /no-frames/.test(r.lastReload || ''); }).catch(() => false), 15000);
    await d.page.waitForFunction(() => window.gyeopbit?.canvas?.()?.loads > 0, null, { timeout: 30000 });
    await until(() => synced(d.page, head3), 20000);
    const rec4 = await d.page.evaluate(() => window.gyeopbit.recovery());
    check('W4 프레임이 멈추면 noFrameMs 뒤 스스로 새로고침', rec4.reloads === r4 + 1 && /no-frames/.test(rec4.lastReload || ''), `${Math.round((Date.now() - t4) / 100) / 10}초 · ${rec4.lastReload}`);
    check('W4 새로고침 뒤 투사 보정 그대로', rec4.warp === JSON.stringify(warp), rec4.warp);
    // 새로고침한 화면의 첫 보고는 healthMs 뒤에 온다
    const health = (await until(() => { const l = srv.displayHealthList(); return l.some((h) => h.reloads === rec4.reloads) && l; }, 8000)) || srv.displayHealthList();
    check('W4 상태 보고에 새로고침 수·이유', health.some((h) => h.reloads === rec4.reloads && /no-frames/.test(h.lastReload || '')), JSON.stringify(health.map((h) => [h.reloads, h.lastReload])));

    // W5 새 프로필 (저장소가 빔) → 서버의 투사 보정
    const d5 = await openDisplay(browser, base);
    const rec5 = await d5.page.evaluate(() => window.gyeopbit.recovery());
    check('W5 새 프로필 표시 화면이 서버의 투사 보정을 되살림', rec5.warp === JSON.stringify(warp), rec5.warp);
    await d5.ctx.close();
    check('W 페이지 오류 없음', d.errors.length === 0 && d5.errors.length === 0, [...d.errors, ...d5.errors].slice(0, 3).join(' | '));
    await d.ctx.close();
  } finally {
    await srv.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

/** 폰 페이지 열기 (언어·UA·저장된 색) */
async function openPhonePage(browser, base, { locale = 'ja-JP', lang = null, userAgent = null, hue = null, query = '' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale, ...(userAgent && { userAgent }) });
  await ctx.addInitScript(({ lang, hue }) => {
    if (lang) localStorage.setItem('gyeopbit.lang', lang);
    if (hue != null) localStorage.setItem('gyeopbit.color', JSON.stringify({ hue, family: 'warm', source: 'random' }));
    localStorage.setItem('gyeopbit.profile', JSON.stringify({ name: null, country: null })); // 이름 화면(3차 피드백)은 '이름 없이'로 지나간 것으로
  }, { lang, hue });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(`${base}/${query}`);
  await page.waitForFunction(() => window.gyeopbit?.socket?.connected, null, { timeout: 20000 });
  return { ctx, page, errors };
}
async function openAdminPage(browser, base, hash = '') {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept()); // 비상 스위치 확인 창 1회
  await page.goto(`${base}/admin${hash}`);
  await page.fill('#pw', ADMIN_PASSWORD);
  await page.click('#login button');
  await page.waitForSelector('#app:not([hidden])');
  return { ctx, page, errors };
}
/** 화면(section.screen)마다 하나씩 보이게 하고 넘치는 글·버튼을 찾는다 (360px 폭) */
const phoneOverflow = (page) => page.evaluate(() => {
  const bad = [];
  const screens = [...document.querySelectorAll('section.screen')];
  const was = screens.map((s) => s.hidden);
  const banners = ['inapp', 'paused', 'offline'].map((id) => document.getElementById(id));
  const bwas = banners.map((b) => b.hidden);
  banners.forEach((b) => { b.hidden = false; });
  const look = (scope, where) => {
    for (const el of scope.querySelectorAll('button, p, h1, h2, h3, label, .banner, .hint, .chip, span[data-i18n], div[data-i18n]')) {
      if (!el.getClientRects().length || el.closest('[hidden]')) continue;
      const r = el.getBoundingClientRect();
      const txt = el.textContent.trim().slice(0, 24);
      if (r.right > innerWidth + 1 || r.left < -1) bad.push(`${where}: '${txt}' 화면 밖 (${Math.round(r.left)}~${Math.round(r.right)})`);
      const cs = getComputedStyle(el);
      if (cs.display !== 'inline' && el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') bad.push(`${where}: '${txt}' 글 넘침 ${el.scrollWidth}>${el.clientWidth}`);
    }
  };
  look(document.body, '띠');
  for (const s of screens) {
    screens.forEach((x) => { x.hidden = x !== s; });
    look(s, s.dataset.screen);
    if (document.documentElement.scrollWidth > innerWidth + 1) bad.push(`${s.dataset.screen}: 가로 스크롤 ${document.documentElement.scrollWidth}`);
  }
  screens.forEach((x, i) => { x.hidden = was[i]; });
  banners.forEach((b, i) => { b.hidden = bwas[i]; });
  return bad;
});
const KANA = /[\u3040-\u30ff]/;

// ── X 일본어·LINE·포스터 (AX) ──
async function sectionX(browser) {
  out('\n── X 일본어 폰·LINE·포스터 (AX) ──');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-e2e-p5x-'));
  let srv = serve(dataDir, 0);
  let base = `http://127.0.0.1:${srv.http.address().port}`;
  try {
    // X1 navigator.language ja-JP → 처음부터 일본어, 모서리 한·日·EN
    const p = await openPhonePage(browser, base, { locale: 'ja-JP' });
    const s1 = await p.page.evaluate(() => ({ lang: document.documentElement.lang, start: document.getElementById('btn-start').textContent, sw: [...document.querySelectorAll('#lang button')].map((b) => `${b.textContent}:${b.getAttribute('aria-pressed')}`) }));
    check('X1 ja-JP 폰은 처음부터 일본어', s1.lang === 'ja' && KANA.test(s1.start), `${s1.lang} · '${s1.start}'`);
    check('X1 모서리 언어 전환 한·日·EN (日이 눌림)', s1.sw.join(' ') === '한:false 日:true EN:false', s1.sw.join(' '));
    const bad = await phoneOverflow(p.page);
    check('X1 360px 폭 일본어: 모든 화면에서 글·버튼이 넘치지 않음', bad.length === 0, bad.slice(0, 5).join(' | ') || '화면 전부 + 띠 3개');
    if (SHOTS) await p.page.screenshot({ path: path.join(SHOTS, 'phone-ja.png') });
    // X2 전환 → 저장
    await p.page.click('#lang button:has-text("EN")');
    const en = await p.page.evaluate(() => [document.documentElement.lang, document.getElementById('btn-start').textContent, localStorage.getItem('gyeopbit.lang')]);
    await p.page.click('#lang button:has-text("한")');
    const ko = await p.page.evaluate(() => [document.documentElement.lang, document.getElementById('btn-start').textContent]);
    check('X2 EN·한 누르면 바로 바뀌고 기억', en[0] === 'en' && /^[\x20-\x7e]+$/.test(en[1]) && en[2] === 'en' && ko[0] === 'ko' && /[가-힣]/.test(ko[1]), `${en.join('/')} → ${ko.join('/')}`);
    await p.page.reload();
    await p.page.waitForFunction(() => window.gyeopbit?.socket?.connected);
    check('X2 다시 열어도 고른 언어', await p.page.evaluate(() => document.documentElement.lang) === 'ko');
    const pe = p.errors.slice();
    await p.ctx.close();
    // X2b 영어권·그 밖 → 영어, ko-KR → 한국어
    const langs = {};
    for (const loc of ['en-US', 'ko-KR', 'fr-FR']) {
      const q = await openPhonePage(browser, base, { locale: loc });
      langs[loc] = await q.page.evaluate(() => document.documentElement.lang);
      await q.ctx.close();
    }
    check('X2 navigator.language: en-US→en, ko-KR→ko, 그 밖(fr-FR)→en', langs['en-US'] === 'en' && langs['ko-KR'] === 'ko' && langs['fr-FR'] === 'en', JSON.stringify(langs));

    // X3 LINE 앱 안 브라우저 → 일본어 안내, 'Safari・Chromeで開く' → openExternalBrowser=1
    const LINE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.9.0';
    const l = await openPhonePage(browser, base, { locale: 'ja-JP', userAgent: LINE_UA });
    const ls = await l.page.evaluate(() => ({ shown: !document.getElementById('inapp').hidden, kind: document.body.dataset.inapp, text: document.getElementById('inapp').textContent.replace(/\s+/g, ' ').trim() }));
    check('X3 LINE에서 열면 일본어로 바깥 브라우저 안내', ls.shown && ls.kind === 'line' && /Safari・Chrome/.test(ls.text), `${ls.kind} · ${ls.text.slice(0, 60)}`);
    await Promise.all([l.page.waitForURL(/openExternalBrowser=1/, { timeout: 10000 }).catch(() => {}), l.page.click('#inapp-open')]);
    check('X3 누르면 같은 주소 + openExternalBrowser=1 (LINE이 바깥 브라우저로 넘김)', /\?openExternalBrowser=1$/.test(l.page.url()), l.page.url().replace(base, ''));
    await l.ctx.close();
    const ig = await openPhonePage(browser, base, { locale: 'ja-JP', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 330.0.0.0 (iPhone14,5; iOS 17_5; ja_JP; ja)' });
    const igs = await ig.page.evaluate(() => [!document.getElementById('inapp').hidden, document.body.dataset.inapp]);
    check('X3 인스타그램(같은 길)도 안내', igs[0] && igs[1] === 'instagram', igs.join(' · '));
    await ig.ctx.close();
    check('X 폰 페이지 오류 없음', pe.length === 0 && l.errors.length === 0 && ig.errors.length === 0, [...pe, ...l.errors, ...ig.errors].slice(0, 3).join(' | '));

    // X4 포스터: localhost QR이면 인쇄 막힘
    const ctxP = await browser.newContext({ viewport: { width: 1100, height: 1500 } });
    const pp = await ctxP.newPage();
    const posterErrors = [];
    pp.on('pageerror', (e) => posterErrors.push(e.message));
    pp.on('dialog', (d) => d.accept());
    await pp.goto(`${base}/admin/poster`);
    await pp.waitForSelector('body[data-ready]');
    const blk = await pp.evaluate(() => ({ blocked: document.body.classList.contains('blocked'), printDisabled: document.getElementById('print').disabled, warn: !document.getElementById('warn').hidden && document.getElementById('warn').textContent }));
    await pp.emulateMedia({ media: 'print' });
    const sheetPrint = await pp.evaluate(() => getComputedStyle(document.getElementById('sheet')).display);
    await pp.emulateMedia({ media: 'screen' });
    check('X4 localhost QR이면 인쇄 막힘 (버튼 꺼짐, 인쇄하면 경고만)', blk.blocked && blk.printDisabled && /인쇄할 수 없습니다/.test(blk.warn || '') && sheetPrint === 'none', `인쇄 시 포스터 display=${sheetPrint}`);
    await ctxP.close();
    await srv.close();

    // X5 HTTPS 공개 주소 → 인쇄 가능, A4·A3 QR ≥ 8cm, 한 장
    srv = serve(dataDir, 0, { publicUrl: 'https://gyeopbit-tokyo.trycloudflare.com' });
    base = `http://127.0.0.1:${srv.http.address().port}`;
    for (const size of ['a4', 'a3']) {
      const ctx = await browser.newContext({ viewport: { width: 1100, height: 1500 } });
      const pg = await ctx.newPage();
      pg.on('pageerror', (e) => posterErrors.push(e.message));
      await pg.goto(`${base}/admin/poster?size=${size}`);
      await pg.waitForSelector('body[data-ready]');
      await pg.waitForFunction(() => document.getElementById('qr').complete && document.getElementById('qr').naturalWidth > 0);
      const info = await pg.evaluate(() => window.gyeopbitPoster);
      await pg.emulateMedia({ media: 'print' });
      const m = await pg.evaluate(() => {
        const mm = (px) => (px * 25.4) / 96;
        const q = document.getElementById('qr').getBoundingClientRect();
        const sheet = document.getElementById('sheet');
        const sr = sheet.getBoundingClientRect();
        const out = [...sheet.querySelectorAll('*')].filter((el) => { const r = el.getBoundingClientRect(); return r.width && (r.right > sr.right + 1 || r.bottom > sr.bottom + 1 || r.left < sr.left - 1); }).map((el) => el.id || el.className || el.tagName);
        const text = sheet.innerText;
        return {
          qrMm: [mm(q.width), mm(q.height)], sheetMm: [mm(sr.width), mm(sr.height)], out,
          steps: [...document.querySelectorAll('#steps li')].map((li) => ['.ja', '.en', '.ko'].every((s) => li.querySelector(s)?.textContent.trim())),
          cam: /기본 카메라 앱/.test(text) && /標準カメラ/.test(text) && /built-in camera/.test(text), figure: !!document.querySelector('#figure svg'),
          privacy: ['privacyJa', 'privacyEn', 'privacyKo', 'filmJa', 'filmEn', 'filmKo'].every((k) => document.querySelector(`[data-t="${k}"]`)?.textContent.trim()),
        };
      });
      const pdf = await pg.pdf({ preferCSSPageSize: true, printBackground: true });
      const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page(?![a-z])/g) || []).length;
      const S = size.toUpperCase();
      check(`X5 ${S} 인쇄 가능 (HTTPS 공개 주소), QR 주소에 openExternalBrowser=1`, !info.blocked && /^https:\/\/gyeopbit-tokyo\.trycloudflare\.com\/\?openExternalBrowser=1$/.test(info.join), info.join);
      check(`X5 ${S} QR ≥ 8cm`, m.qrMm[0] >= 80 && m.qrMm[1] >= 80, `${m.qrMm.map((v) => v.toFixed(1)).join('×')}mm · 종이 ${m.sheetMm.map((v) => v.toFixed(0)).join('×')}mm`);
      check(`X5 ${S} 3단계 일·영·한, '기본 카메라 앱', 자세 그림(${info.posture}), 개인정보·촬영 안내`, m.steps.length === 3 && m.steps.every(Boolean) && m.cam && m.figure && m.privacy, JSON.stringify({ steps: m.steps, cam: m.cam, figure: m.figure, privacy: m.privacy }));
      check(`X5 ${S} 종이 밖으로 넘치지 않고 PDF 한 장`, m.out.length === 0 && pages === 1, `넘침 ${m.out.slice(0, 3).join(',') || '없음'} · PDF ${pages}쪽`);
      await pg.emulateMedia({ media: 'screen' });
      if (SHOTS && size === 'a4') await pg.locator('#sheet').screenshot({ path: path.join(SHOTS, 'poster.png') });
      await ctx.close();
    }
    check('X 포스터 페이지 오류 없음', posterErrors.length === 0, posterErrors.slice(0, 3).join(' | '));
  } finally {
    await srv.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

// ── Y 비상 스위치·현장 점검 (AY) ──
async function sectionY(browser) {
  out('\n── Y 비상 스위치·현장 점검 (AY) ──');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-e2e-p5y-'));
  const srv = serve(dataDir, 0);
  const base = `http://127.0.0.1:${srv.http.address().port}`;
  try {
    drawSome(srv.gallery, 'y', 3, false);
    const d = await openDisplay(browser, base);
    const guide = await d.page.evaluate(() => [document.getElementById('guide').lang, document.getElementById('guide-main').textContent, document.getElementById('guide-sub').textContent]);
    check('Y0 표시 화면 안내는 기본 일본어 + 영어', guide[0] === 'ja' && KANA.test(guide[1]) && /^[\x20-\x7e]+$/.test(guide[2]), guide.join(' · '));
    const a = await openAdminPage(browser, base);
    const ko = await openPhonePage(browser, base, { locale: 'ko-KR', hue: 40 });
    const ja = await openPhonePage(browser, base, { locale: 'ja-JP', hue: 200 });

    // Y0 평소 camMode off: 카메라 버튼은 눌린 모양이지만 비상 띠는 조용함
    await until(() => a.page.evaluate(() => document.querySelector('button[data-em="camOff"]').getAttribute('aria-pressed') === 'true'), 5000);
    const calm = await a.page.evaluate(() => ({ active: document.getElementById('emergency').classList.contains('active'), cam: document.querySelector('button[data-em="camOff"]').className }));
    check('Y0 평소 설정 camMode off는 비상 경고가 아님 (띠 조용, 버튼은 눌림)', !calm.active && /plain/.test(calm.cam) && !/\bon\b/.test(calm.cam), calm.cam);

    // Y1 새 참여 멈춤
    await a.page.click('button[data-em="joinPaused"]');
    await until(() => a.page.evaluate(() => document.querySelector('button[data-em="joinPaused"]').getAttribute('aria-pressed') === 'true'), 5000);
    await until(() => ko.page.isVisible('#paused'), 5000);
    const banner = [await ko.page.textContent('#paused'), await ja.page.textContent('#paused')];
    check('Y1 새 참여 멈춤 → 폰에 바로 안내 (한·일)', banner[0] === '잠시 참여를 멈췄어요. 곧 다시 열려요.' && KANA.test(banner[1]), banner.join(' / '));
    const cid = await ko.page.evaluate(() => window.gyeopbit.clientId);
    await ko.page.click('#btn-join-saved');
    await until(() => ko.page.isVisible('#notice'), 5000);
    const after = await ko.page.evaluate(() => ({ notice: document.getElementById('notice').textContent, intro: !document.querySelector('[data-screen="intro"]').hidden }));
    check('Y1 멈춘 동안 참여 누르면 첫 화면 그대로 + 같은 안내', after.intro && after.notice === '잠시 참여를 멈췄어요. 곧 다시 열려요.' && !srv.gallery.participants.has(cid) && !srv.gallery.queue.some((q) => q.clientId === cid), after.notice);
    const bar = await a.page.evaluate(() => document.getElementById('emergency').classList.contains('active'));
    check('Y1 운영자 화면: 스위치 켜짐 표시 (위쪽 띠 강조)', bar);
    if (SHOTS) await ko.page.screenshot({ path: path.join(os.tmpdir(), 'gyeopbit-e2e-p5-paused.png') });
    await a.page.click('button[data-em="joinPaused"]');
    await until(() => ko.page.isHidden('#paused'), 5000);
    await ko.page.click('#btn-join-saved');
    const joined = await until(() => srv.gallery.participants.has(cid) || srv.gallery.queue.some((q) => q.clientId === cid), 8000);
    check('Y1 끄면 안내가 사라지고 다시 참여됨', joined && await ko.page.isHidden('#paused'));

    // Y2 표시 화면 '잠시 점검 중'
    await a.page.click('button[data-em="maintenance"]');
    await until(() => d.page.isVisible('#maint'), 5000);
    const mt = await d.page.evaluate(() => ({ text: document.getElementById('maint').innerText.replace(/\s+/g, ' '), frames: window.gyeopbit.canvas().baseN }));
    check('Y2 표시 화면 \'잠시 점검 중\' (일본어+영어), 캔버스는 그대로', KANA.test(mt.text) && /[A-Za-z]/.test(mt.text) && mt.frames === srv.canvas.head, mt.text);
    await a.page.click('button[data-em="maintenance"]');
    check('Y2 끄면 안내가 내려감', !!(await until(() => d.page.isHidden('#maint'), 5000)));

    // Y3 터치 전용·카메라 끄기 버튼이 켜지고 꺼짐 (서버 상태와 같게)
    await a.page.click('button[data-em="touchOnly"]');
    await until(() => a.page.evaluate(() => document.querySelector('button[data-em="touchOnly"]').getAttribute('aria-pressed') === 'true'), 5000);
    await a.page.click('button[data-em="touchOnly"]');
    await until(() => a.page.evaluate(() => document.querySelector('button[data-em="touchOnly"]').getAttribute('aria-pressed') === 'false'), 5000);
    const hist = fs.readFileSync(path.join(dataDir, 'settings-history.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x)).map((h) => `${h.key}:${h.new}`);
    check('Y3 스위치를 누를 때마다 설정 이력', ['emergency.joinPaused:true', 'emergency.joinPaused:false', 'emergency.maintenance:true', 'emergency.maintenance:false', 'emergency.touchOnly:true', 'emergency.touchOnly:false'].every((k) => hist.includes(k)), hist.join(', '));

    // Y4 현장 점검 탭
    await a.page.goto(`${base}/admin#sitecheck`);
    await a.page.fill('#pw', ADMIN_PASSWORD).catch(() => {});
    await a.page.click('#login button').catch(() => {});
    await a.page.waitForSelector('#app:not([hidden])');
    await a.page.waitForFunction(() => document.querySelectorAll('#sc-table tr').length === 10, null, { timeout: 15000 });
    const sc = await a.page.evaluate(() => ({
      visible: !document.querySelector('main[data-tab="sitecheck"]').hidden,
      rows: [...document.querySelectorAll('#sc-table tr')].map((tr) => `${tr.dataset.id}:${tr.className.match(/sc-(pass|warn|fail)/)?.[1]}`),
      overall: document.getElementById('sc-overall').textContent,
    }));
    check('Y4 #sitecheck로 열면 현장 점검 탭, 10항목 판정', sc.visible && sc.rows.length === 10 && sc.rows.every((r) => /:(pass|warn|fail)$/.test(r)), `${sc.overall} · ${sc.rows.join(' ')}`);
    const disp = sc.rows.find((r) => r.startsWith('display:'));
    check('Y4 표시 화면이 붙어 있으면 \'표시 화면\' 통과, localhost면 HTTPS 실패', disp === 'display:pass' && sc.rows.includes('https:fail'), `${disp} · ${sc.rows.find((r) => r.startsWith('https:'))}`);
    await a.page.click('#sc-copy');
    const md = await a.page.evaluate(() => document.getElementById('sc-out').value);
    check('Y4 점검 결과 복사: 마크다운 표', /^## 겹빛 현장 점검/.test(md) && md.split('\n').filter((x) => x.startsWith('| ')).length === 11, md.split('\n').slice(0, 2).join(' / '));
    if (SHOTS) await a.page.screenshot({ path: path.join(SHOTS, 'site-check.png'), fullPage: true });
    check('Y 페이지 오류 없음', [d, a, ko, ja].every((x) => x.errors.length === 0), [d, a, ko, ja].flatMap((x) => x.errors).slice(0, 3).join(' | '));
    for (const x of [d, a, ko, ja]) await x.ctx.close();
  } finally {
    await srv.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

const browser = await chromium.launch({ args: [...GPU_ARGS, '--enable-precise-memory-info'] });
try {
  if (want('W')) await sectionW(browser);
  if (want('X')) await sectionX(browser);
  if (want('Y')) await sectionY(browser);
} catch (e) {
  check('예외 없이 끝남', false, e.stack);
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
out(`\n${results.length - failed.length}/${results.length} 통과${SHOTS ? ` · 캡처 ${SHOTS}` : ''}`);
process.exit(failed.length ? 1 : 0);
