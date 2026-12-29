// 폰 화면 자동 점검 (UX 점검, docs/UX_점검.md): 기기 × 언어 × 화면마다
//   가로 넘침, 44px보다 작은 버튼, 다른 것에 가려진 버튼, 스크롤해야 보이는 핵심 버튼, 버튼 밖으로 삐져나온 글, 언어 버튼과 겹침
// 흐름: 첫 화면 → 얼굴(건너뛰기) → 나의 색 → 기준점 → 그리기(겨누기·지우개·겹침 알림) → 터치 → 완료. 방향 센서는 흉내 낸다.
// 준비: npm i --no-save playwright && npx playwright install chromium
// 사용: npm run ux-audit -- [출력 폴더=ux-audit] [기기=all|"iPhone SE,Pixel 7"] [언어=ko,ja,en]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
let chromium, devices;
try { ({ chromium, devices } = require('playwright')); } catch {
  console.error('playwright가 없습니다: npm i --no-save playwright && npx playwright install chromium');
  process.exit(1);
}
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [OUT = 'ux-audit', DEV_ARG, LANG_ARG] = process.argv.slice(2);
const PORT = 3900 + Math.floor(Math.random() * 90);
const { io } = await import('socket.io-client');
fs.mkdirSync(OUT, { recursive: true });
const DEVICES = DEV_ARG && DEV_ARG !== 'all' ? DEV_ARG.split(',') : [
  'iPhone SE', 'iPhone SE3 Safari', 'iPhone 13 Mini', 'iPhone 13', 'iPhone 13 Pro Max', 'Galaxy S8', 'Android 360x600', 'Galaxy S9+', 'Pixel 7', 'iPhone 13 landscape', 'Galaxy S9+ landscape',
];
// 실제 브라우저 창 크기 (주소창·아래 막대를 뺀 높이)
devices['iPhone SE3 Safari'] = { ...devices['iPhone SE'], viewport: { width: 375, height: 548 }, screen: { width: 375, height: 667 }, deviceScaleFactor: 2 };
devices['Android 360x600'] = { ...devices['Galaxy S8'], viewport: { width: 360, height: 600 } };
const LANGS = (LANG_ARG || 'ko,ja,en').split(',');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer(extraEnv = {}) {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-ux-'));
  const srv = spawn('node', ['server/index.js'], { cwd: REPO, env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, DISPLAY_TOKEN: 't', ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
  return { srv, ready: (async () => { for (let i = 0; i < 60 && !log.includes(String(PORT)); i++) await sleep(150); })() };
}

// 페이지 안에서 도는 점검
const AUDIT = (essentials) => {
  const vw = innerWidth, vh = innerHeight;
  const out = [];
  const vis = (el) => {
    if (el.closest('[hidden]')) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const nameOf = (el) => el.id || el.dataset?.i18n || el.dataset?.style || el.dataset?.tool || (el.dataset?.width && `w-${el.dataset.width}`) || el.dataset?.lang || (typeof el.className === 'string' && el.className) || el.tagName;
  if (document.documentElement.scrollWidth > vw + 1) out.push({ t: 'h-overflow', w: document.documentElement.scrollWidth, vw });
  const ctrls = [...document.querySelectorAll('button, a[href], input, select, [role=button], #pad-hit')].filter(vis);
  // 보이지 않게 넓힌 누름 범위 (::after { position:absolute; inset:음수 })
  const hitRect = (el) => {
    const r = el.getBoundingClientRect();
    const a = getComputedStyle(el, '::after');
    if (a.content === 'none' || a.position !== 'absolute') return r;
    const px = (v) => (v.endsWith('px') ? parseFloat(v) : 0);
    return { width: r.width - px(a.left) - px(a.right), height: r.height - px(a.top) - px(a.bottom) };
  };
  for (const el of ctrls) {
    const r = el.getBoundingClientRect();
    const n = nameOf(el);
    const hr = hitRect(el);
    const m = Math.min(hr.width, hr.height);
    if (m < 44) out.push({ t: m < 36 ? 'small!' : 'small', n, w: Math.round(r.width), h: Math.round(r.height) });
    if (r.right > vw + 1 || r.left < -1) out.push({ t: 'off-x', n, l: Math.round(r.left), r: Math.round(r.right) });
    if (el.tagName === 'BUTTON' && el.scrollWidth > el.clientWidth + 1) out.push({ t: 'text-overflow', n, sw: el.scrollWidth, cw: el.clientWidth });
    for (const [fx, fy] of [[.5, .5], [.15, .5], [.85, .5], [.5, .15], [.5, .85]]) {
      const x = r.left + r.width * fx, y = r.top + r.height * fy;
      if (x < 0 || y < 0 || x >= vw || y >= vh) continue;
      const top = document.elementFromPoint(x, y);
      if (top && top !== el && !el.contains(top)) { out.push({ t: 'covered', n, by: nameOf(top), at: `${fx},${fy}` }); break; }
    }
  }
  for (const el of document.querySelectorAll('main *, .lang, .banner, #ov-toast')) {
    if (!vis(el) || el.closest('svg')) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1.5) out.push({ t: 'beyond-right', n: nameOf(el), right: Math.round(r.right), vw });
    const cs = getComputedStyle(el);
    if ((cs.overflowX === 'hidden' || cs.textOverflow === 'ellipsis') && el.scrollWidth > el.clientWidth + 1) out.push({ t: 'clipped', n: nameOf(el) });
  }
  // 핵심 버튼은 스크롤 없이 화면 안에 다 보여야 한다
  for (const id of essentials) {
    const el = document.getElementById(id);
    if (!el || !vis(el)) { out.push({ t: 'essential-missing', n: id }); continue; }
    const r = el.getBoundingClientRect();
    if (r.top < -1 || r.bottom > vh + 1) out.push({ t: 'needs-scroll', n: id, top: Math.round(r.top), bottom: Math.round(r.bottom), vh });
  }
  // 고정 언어 버튼이 다른 것과 겹치는지
  const lang = document.getElementById('lang');
  if (lang && vis(lang)) {
    const L = lang.getBoundingClientRect();
    for (const el of document.querySelectorAll('main h1, main h2, main button, .draw-head, #ov-toast, .banner')) {
      if (!vis(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.left < L.right && r.right > L.left && r.top < L.bottom && r.bottom > L.top) out.push({ t: 'lang-overlap', n: nameOf(el) });
    }
  }
  return out;
};

const ESS = {
  intro: ['btn-start'], introSaved: ['btn-join-saved'], profile: ['prof-name', 'prof-next', 'prof-skip'], face: [], color: ['btn-join'], calib: ['btn-calib', 'btn-to-touch'],
  gcalib: ['gcal-tap'], 'draw-aim': ['hold', 'btn-finish', 'btn-recalib', 'btn-find', 'btn-mode'], 'draw-aim-eraser': ['hold', 'btn-finish', 'btn-mode'], 'draw-aim-toast': ['hold'],
  'draw-touch': ['pad-hit', 'btn-finish', 'btn-mode', 'zoom-in', 'pad-zoom'], 'draw-touch-zoom': ['pad-hit', 'pad-map', 'zoom-in', 'zoom-out', 'btn-mode'], done: ['btn-again'], queue: ['btn-leave'],
};
const results = [];
const { srv, ready } = startServer();
await ready;
const base = `http://localhost:${PORT}`;
const browser = await chromium.launch();
const curScreen = (ph) => ph.evaluate(() => [...document.querySelectorAll('.screen')].find((e) => !e.hidden)?.dataset.screen);
async function audit(ph, dev, lang, name, shot = false) {
  await sleep(350);
  // 잠깐 뜨는 안내 띠(탭하면 닫힘)는 기록만 하고 닫은 뒤 화면을 잰다
  const note = await ph.evaluate(() => { const n = document.getElementById('notice'); return n && !n.hidden ? n.textContent : null; });
  if (note) { results.push({ dev, lang, screen: name, issues: [{ t: 'notice-shown', m: note.slice(0, 40) }] }); await ph.click('#notice'); await sleep(150); }
  const issues = await ph.evaluate(AUDIT, ESS[name] || []);
  const metrics = await ph.evaluate(() => {
    const h = document.getElementById('hold'), s = document.getElementById('style-seg'), head = document.querySelector('.draw-head');
    return { hold: h?.offsetParent ? Math.round(h.getBoundingClientRect().width) : null, styleOneRow: s?.classList.contains('one-row') ?? null,
      head: head?.offsetParent ? Math.round(head.getBoundingClientRect().height) : null,
      headW: head?.offsetParent ? [Math.round(head.clientWidth), ...[...head.children].map((c) => Math.round(c.getBoundingClientRect().width))] : null,
      scrollH: document.documentElement.scrollHeight, vh: innerHeight };
  });
  results.push({ dev, lang, screen: name, issues, metrics });
  if (shot) await ph.screenshot({ path: `${OUT}/${dev.replace(/\s+/g, '_')}-${lang}-${name}.png` });
}
let fakeN = 0;
for (const dev of DEVICES) {
  for (const lang of LANGS) {
    const ctx = await browser.newContext({ ...devices[dev] });
    const ph = await ctx.newPage();
    const errs = [];
    ph.on('pageerror', (e) => errs.push(e.message));
    ph.on('dialog', (d) => d.accept());
    await ph.addInitScript((l) => {
      localStorage.setItem('gyeopbit.lang', l);
      // 방향 센서 흉내 (aim): 30Hz로 '가운데를 가리킴'
      setInterval(() => { try { window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: 80, gamma: 0 })); } catch {} }, 33);
    }, lang);
    const shot = lang === 'ko' || dev === 'iPhone SE' || !!process.env.AUDIT_SHOT_ALL;
    await ph.goto(`${base}/?engine=aim`);
    await sleep(1200);
    await audit(ph, dev, lang, 'intro', shot);
    await ph.click('#btn-start');
    await ph.fill('#prof-name', '田中 Alexandria 지우');
    await ph.click(`#prof-chips button >> nth=${LANGS.indexOf(lang)}`);
    await audit(ph, dev, lang, 'profile', shot);
    await ph.click('#prof-next');
    await sleep(1800);
    await audit(ph, dev, lang, 'face', shot && lang === 'ko');
    if (await ph.isVisible('#btn-skip')) await ph.click('#btn-skip');
    else { await sleep(6000); await ph.click('#btn-skip'); }
    await sleep(1400);
    await audit(ph, dev, lang, 'color', shot);
    await ph.click('#btn-join');
    await sleep(1800);
    let s = await curScreen(ph);
    if (s === 'calib') { await audit(ph, dev, lang, 'calib', shot); await ph.click('#btn-calib'); await sleep(900); s = await curScreen(ph); }
    if (s === 'draw') {
      await audit(ph, dev, lang, 'draw-aim', shot);
      await ph.click('[data-tool="eraser"]');
      await audit(ph, dev, lang, 'draw-aim-eraser', shot && dev.includes('SE'));
      await ph.click('[data-tool="pen"]');
      // 그리는 중 겹침 알림: 이 폰은 가운데를 누르고, 가짜 폰이 가운데를 가로지른다
      const hold = await ph.locator('#hold').boundingBox();
      if (hold) {
        await ph.mouse.move(hold.x + hold.width / 2, hold.y + hold.height / 2);
        await ph.mouse.down();
        const f = io(`${base}/phone`, { transports: ['websocket'] });
        await new Promise((r) => f.on('connect', r));
        await new Promise((r) => f.emit('hello', { clientId: `fake-${++fakeN}-xxxx`, lang: 'ko' }, r));
        await new Promise((r) => f.emit('join', { hue: 40, family: 'warm', source: 'face' }, r));
        await sleep(400);
        for (let i = 0; i <= 30; i++) { f.emit('pointer', { x: 0.5, y: 0.2 + i * 0.02, down: true, tool: 'pen', style: 'brush', width: 'l', src: 'touch' }); await sleep(15); }
        f.emit('pointer', { x: 0.5, y: 0.8, down: false, tool: 'pen', style: 'brush', width: 'l', src: 'touch' });
        await sleep(300);
        await audit(ph, dev, lang, 'draw-aim-toast', shot);
        await ph.mouse.up();
        f.emit('finish'); f.close();
      }
      await ph.click('#btn-mode');
      await sleep(700);
      await audit(ph, dev, lang, 'draw-touch', shot);
      if (await ph.isVisible('#zoom-in')) { await ph.click('#zoom-in'); await ph.click('#zoom-in'); await audit(ph, dev, lang, 'draw-touch-zoom', shot); await ph.click('#zoom-out'); await ph.click('#zoom-out'); }
      await ph.click('#btn-finish');
      await sleep(1800);
      await audit(ph, dev, lang, 'done', shot);
    } else results.push({ dev, lang, screen: 'flow', issues: [{ t: 'flow-stuck', at: s }] });
    if (errs.length) results.push({ dev, lang, screen: 'js', issues: errs.map((m) => ({ t: 'js-error', m })) });
    await ctx.close();
  }
}
await browser.close();
srv.kill();
fs.writeFileSync(`${OUT}/audit.json`, JSON.stringify(results, null, 1));
// 요약
const sum = new Map();
for (const r of results) for (const i of r.issues) {
  const k = `${r.screen} | ${i.t} | ${i.n ?? i.at ?? i.m ?? ''}${i.by ? ` ← ${i.by}` : ''}`;
  const e = sum.get(k) || { n: 0, where: new Set(), ex: i };
  e.n++; e.where.add(`${r.dev}/${r.lang}`); sum.set(k, e);
}
for (const [k, e] of [...sum].sort()) console.log(`${String(e.n).padStart(3)}  ${k}   e.g. ${JSON.stringify(e.ex)}  [${[...e.where].slice(0, 4).join(', ')}${e.where.size > 4 ? ', …' : ''}]`);
console.log('total issue kinds:', sum.size);
// 그리기 화면 수치: 원 지름(펜·지우개), 붓 한 줄 여부, 스크롤 높이
console.log('\n[draw metrics] dev/lang: hold(pen) hold(eraser) styleOneRow head scrollH/vh');
const m = new Map();
for (const r of results) if (r.metrics && r.screen.startsWith('draw-aim')) {
  const k = `${r.dev}/${r.lang}`;
  const e = m.get(k) || {};
  if (r.screen === 'draw-aim') Object.assign(e, { pen: r.metrics.hold, one: r.metrics.styleOneRow, head: r.metrics.head, sh: r.metrics.scrollH, vh: r.metrics.vh });
  if (r.screen === 'draw-aim-eraser') e.er = r.metrics.hold;
  m.set(k, e);
}
for (const [k, e] of m) console.log(`  ${k.padEnd(28)} ${e.pen} ${e.er} ${e.one} ${e.head} ${e.sh}/${e.vh}`);
