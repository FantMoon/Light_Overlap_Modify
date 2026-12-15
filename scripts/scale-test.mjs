#!/usr/bin/env node
// 5일 누적 규모 측정 (P5 AU-2). 전시 규모(config.scale: 하루 300명 × 1인 40획 × 획당 150점 × 5일 = 60,000획 · 9,000,000점)의
// 0.1× · 0.3× · 1× 합성 캔버스를 만들고, 서버·표시 화면이 버티는지 잰다.
//
//   node scripts/scale-test.mjs --playwright <…/node_modules/playwright/index.mjs>
//   옵션: --scales 0.1,0.3,1   --gpu on|off (표시 화면 WebGL: on = 이 PC 그래픽 카드(D3D11), off = 소프트웨어 SwiftShader)
//         --skip-display (서버 쪽만)   --keep (만든 data 폴더를 지우지 않음)   --seed 1   --json (결과를 JSON 한 줄로도)
//         --redraw-timeout 240 (초)   --fps-seconds 10   --people 300 --strokes 40 --points 150 --days 5 (규모 가정 덮어쓰기)
//
// 합성 획은 실제 서버 규칙(server/gallery.js: 점 간격 2px, 소수 4자리, 지우개는 자기 젖은 선만, 완료하면 고정)을 그대로 거친다:
// 가상 참여자가 Gallery.pointer()로 30Hz 손 궤적(scripts/lib/synth-draw.mjs: 곡선·멈춤·가끔 빠른 휘두름, 반은 모이는 자리 근처라 겹침)을
// 보내고, 획의 5%는 지우개로 지운 뒤 완료한다. 색은 사람마다 무작위 색상 + 서버가 정한 명도, 붓·마커·크레용, 굵기 s·m·l.
//
// 재는 것:
//   서버 저장 1회 이벤트 루프 막힘 ≤ 50ms · 저장 크기(참고) · 서버 시작 불러오기 ≤ 10초 · 서버 메모리 ≤ 1GB
//   표시 화면에 보내는 canvas:full ≤ 20MB · 새로고침 → 전체 다시 그리기 ≤ 10초 · 운영자 삭제 1건 → 다시 그리기 ≤ 10초
//   그리는 중 표시 화면 프레임 (10명 동시) 60fps · 구운 층 + 나머지 vs 처음부터 픽셀 차이 (P5 AU-3 ④)
// 합성 캔버스는 이전 형식(version 2 current.json)으로 두고 시작한다: 처음 켤 때 한 번 이전 → 표시 화면이 그리며 구운 층을 올림
// → 새로고침·삭제 → 서버 다시 켜기(마지막 구운 층 뒤만 읽음) 순서로 잰다 (measureScale).
// 서버 쪽은 규모마다 따로 띄운 자식 프로세스(실제 startServer)에서 잰다 (메모리가 섞이지 않게).
// P5 AU-3 전(이전 구조) 결과는 docs/겹빛_입력정확도_개발계획.md 'P5 구현 기준' 표에 남아 있다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { seeded, logNormalMean, createHand, pickStart, makeHotspots } from './lib/synth-draw.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const DISPLAY_TOKEN = 'scale-display';
const ADMIN_PASSWORD = 'scale-admin';
const MARK = '@@SCALE ';

export const CRITERIA = { saveBlockMs: 50, loadMs: 10000, rssMB: 1024, canvasFullMB: 20, redrawMs: 10000, deleteMs: 10000, fps: 60 };

function args(argv = process.argv.slice(2)) {
  const o = { scales: [0.1, 0.3, 1], gpu: 'on', skipDisplay: false, keep: false, seed: 1, json: false, redrawTimeout: 240, fpsSeconds: 10, playwright: null, child: null, over: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => argv[++i];
    if (a === '--scales') o.scales = v().split(',').map(Number).filter((x) => x > 0);
    else if (a === '--gpu') o.gpu = v();
    else if (a === '--skip-display') o.skipDisplay = true;
    else if (a === '--keep') o.keep = true;
    else if (a === '--seed') o.seed = Number(v());
    else if (a === '--json') o.json = true;
    else if (a === '--redraw-timeout') o.redrawTimeout = Number(v());
    else if (a === '--fps-seconds') o.fpsSeconds = Number(v());
    else if (a === '--playwright') o.playwright = v();
    else if (a === '--child') o.child = v();
    else if (a === '--people') o.over.peoplePerDay = Number(v());
    else if (a === '--strokes') o.over.strokesPerPerson = Number(v());
    else if (a === '--points') o.over.pointsPerStroke = Number(v());
    else if (a === '--days') o.over.days = Number(v());
  }
  return o;
}

// ───────────────────────── 합성 캔버스 만들기 ─────────────────────────

/**
 * 가상 참여자들이 실제 Gallery 규칙으로 그린 캔버스. targetStrokes개의 고정된 선이 생길 때까지.
 * @returns {{ data: object, people: number, erased: number, ms: number }} data = gallery.serialize() (+ 사람마다 날짜)
 */
export async function generateCanvas({ config, scale, targetStrokes, seed = 1, onProgress = () => {} }) {
  const { Gallery } = await imp('server/gallery.js');
  const rnd = seeded(seed);
  const W = config.canvasW, H = config.canvasH;
  const hotspots = makeHotspots(rnd, { W, H });
  const day0 = Date.parse('2027-01-11T10:00:00+09:00');
  let now = day0;
  const g = new Gallery({ ...config }, { now: () => now, random: rnd });
  const widths = ['s', 'm', 'm', 'l'];
  let person = 0, erased = 0;
  const t0 = performance.now();
  while (g.dryOrder.length < targetStrokes) {
    // 날짜: 하루 peoplePerDay명을 10시~18시에 고르게
    const day = Math.floor(person / scale.peoplePerDay);
    now = Math.max(now, day0 + day * 86400000 + (person % scale.peoplePerDay) * ((8 * 3600000) / scale.peoplePerDay));
    const cid = `scale-${String(person).padStart(5, '0')}`;
    g.join(cid, { hue: Math.floor(rnd() * 360), family: rnd() < 0.5 ? 'warm' : 'cool', source: 'face' });
    const hand = createHand(rnd, { W, H });
    const nStrokes = Math.max(1, Math.round(logNormalMean(rnd, scale.strokesPerPerson, 0.4)));
    for (let k = 0; k < nStrokes && g.dryOrder.length + g.wetOrder.length < targetStrokes; k++) {
      const style = config.styles[Math.floor(rnd() * config.styles.length)];
      const width = widths[Math.floor(rnd() * widths.length)];
      const want = Math.min(1000, Math.max(5, Math.round(logNormalMean(rnd, scale.pointsPerStroke, 0.5))));
      const [sx, sy] = pickStart(rnd, { W, H, hotspots });
      hand.jump(sx, sy);
      const p = g.participants.get(cid);
      let ticks = 0;
      for (;;) {
        const q = ticks === 0 ? hand.pos : hand.next();
        g.pointer(cid, { x: q.x / W, y: q.y / H, down: true, tool: 'pen', style, width, src: 'gyro', q: 1 });
        now += 33;
        ticks++;
        const s = p.current && g.strokes.get(p.current);
        if ((s && s.points.length >= want) || ticks > want * 20) break;
      }
      const last = p.current && g.strokes.get(p.current);
      g.pointer(cid, { x: hand.pos.x / W, y: hand.pos.y / H, down: false, tool: 'pen', style, width, src: 'gyro' });
      now += 300 + Math.floor(rnd() * 1500);
      // 획의 5%는 지우개로 지운다 (자기 젖은 선만 지워지는 규칙 그대로)
      if (last && rnd() < 0.05) {
        const mid = last.points[last.points.length >> 1];
        g.pointer(cid, { x: mid[0], y: mid[1], down: true, tool: 'eraser', style, width, src: 'gyro' });
        g.pointer(cid, { x: mid[0], y: mid[1], down: false, tool: 'eraser', style, width, src: 'gyro' });
        if (!g.strokes.has(last.id)) erased++;
        now += 500;
      }
    }
    g.finish(cid, 'finished');
    now += 5000;
    person++;
    if (person % 100 === 0) onProgress(g.dryOrder.length, targetStrokes);
  }
  const data = g.serialize();
  return { data, people: person, erased, ms: performance.now() - t0 };
}

/** 고정된 선 앞 n개만 남긴 캔버스 (작은 규모 = 같은 전시의 앞부분) */
export function prefixCanvas(data, n) {
  const strokes = data.strokes.slice(0, n);
  const who = new Set(strokes.map((s) => s.clientId));
  return { ...data, strokes, colors: data.colors.filter(([id]) => who.has(id)) };
}

// ───────────────────────── 자식: 실제 서버 (규모마다) ─────────────────────────

/** data/canvas 크기 (archive/ 뺌, 따로) */
function canvasBytes(dataDir) {
  const dir = path.join(dataDir, 'canvas');
  const out = { logs: 0, bakes: 0, other: 0, archive: 0 };
  const walk = (d, key) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f, key ?? (e.name === 'archive' ? 'archive' : e.name === 'bake' ? 'bakes' : 'other'));
      else out[key ?? (/^strokes-.*\.jsonl$/.test(e.name) ? 'logs' : 'other')] += fs.statSync(f).size;
    }
  };
  walk(dir, null);
  return out;
}

async function childMain(dataDir) {
  const say = (o) => process.stdout.write(MARK + JSON.stringify(o) + '\n');
  console.log = () => {}; // 서버 안내문은 끈다 (결과 줄만)
  const { config } = await imp('server/config.js');
  const { startServer } = await imp('server/app.js');
  const t0 = performance.now();
  const srv = startServer({ ...config, dataDir, displayToken: DISPLAY_TOKEN, adminPassword: ADMIN_PASSWORD, publicUrl: '', debugToken: '', supabaseUrl: '', autosaveMs: 3600000 }, { port: 0 });
  const loadMs = performance.now() - t0;
  await new Promise((r) => (srv.http.listening ? r() : srv.http.once('listening', r)));
  global.gc?.();
  const memAfterLoad = process.memoryUsage();
  const g = srv.gallery;
  const fullBytes = () => Buffer.byteLength(JSON.stringify(srv.fullState()));
  /** 저장 1회 막힘: 3번 중 최대 (이벤트 루프 지연 감시로도) */
  async function saves() {
    const out = [];
    for (let k = 0; k < 3; k++) {
      const h = monitorEventLoopDelay({ resolution: 5 });
      h.enable();
      await new Promise((r) => setTimeout(r, 30));
      const s0 = performance.now();
      srv.saveNow();
      const ms = performance.now() - s0;
      await new Promise((r) => setTimeout(r, 30));
      h.disable();
      out.push({ ms, loopMaxMs: h.max / 1e6 });
    }
    return out;
  }
  // 운영자 삭제 대상: 가운데쯤 마른 획의 주인 (처음 켤 때는 모든 획이 메모리에 있다)
  const mem = g.dryOrder.map((id) => g.strokes.get(id));
  const mid = mem[mem.length >> 1];
  const victim = mid?.clientId ?? null;
  const victimStrokes = victim ? mem.filter((s) => s.clientId === victim).length : 0;
  let displayConnections = 0;
  srv.io.of('/display').on('connection', () => { displayConnections++; });
  let loop = null;
  const points = mem.reduce((a, s) => a + s.points.length, 0);
  say({
    kind: 'ready', port: srv.http.address().port, loadMs, rssMB: memAfterLoad.rss / 1e6, heapMB: memAfterLoad.heapUsed / 1e6,
    opened: srv.canvasOpened, canvasFullBytes: fullBytes(), strokes: srv.canvas.dryTotal, points, saves: await saves(), files: canvasBytes(dataDir),
    victim, victimStrokes, heapLimitMB: (await import('node:v8')).getHeapStatistics().heap_size_limit / 1e6,
  });
  process.stdin.setEncoding('utf8');
  let buf = '';
  process.stdin.on('data', async (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const cmd = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (cmd === 'mem') { global.gc?.(); const m = process.memoryUsage(); say({ kind: 'mem', rssMB: m.rss / 1e6, heapMB: m.heapUsed / 1e6, displayConnections }); }
      else if (cmd === 'state') say({ kind: 'state', status: srv.canvas.status(), memDry: g.dryOrder.length, canvasFullBytes: fullBytes(), files: canvasBytes(dataDir) });
      else if (cmd === 'saves') say({ kind: 'saves', saves: await saves() });
      else if (cmd === 'loop-start') { loop = monitorEventLoopDelay({ resolution: 5 }); loop.enable(); }
      else if (cmd === 'loop-stop') { loop?.disable(); say({ kind: 'loop', p50: loop ? loop.percentile(50) / 1e6 : null, p99: loop ? loop.percentile(99) / 1e6 : null, max: loop ? loop.max / 1e6 : null, lat: g.latencySummary(), parts: [...g.participants.values()].map((p) => [p.clientId, p.pointers, p.latency.values().length]) }); }
      else if (cmd === 'exit') { srv.saveNow(); await srv.close().catch(() => {}); process.exit(0); }
    }
  });
}

function startChild(dataDir) {
  const child = spawn(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), '--child', dataDir], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiters = [];
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.startsWith(MARK)) continue;
      const msg = JSON.parse(line.slice(MARK.length));
      const w = waiters.findIndex((x) => x.kind === msg.kind);
      if (w >= 0) waiters.splice(w, 1)[0].resolve(msg);
    }
  });
  const wait = (kind, ms = 600000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`자식 서버 응답 없음: ${kind}`)), ms);
    waiters.push({ kind, resolve: (m) => { clearTimeout(timer); resolve(m); } });
  });
  const send = (cmd) => child.stdin.write(cmd + '\n');
  const exited = new Promise((r) => child.once('exit', (code) => r(code)));
  return { child, wait, send, exited, ask: (cmd, kind) => { const p = wait(kind); send(cmd); return p; } };
}

// ───────────────────────── 표시 화면 (헤드리스 크로미움) ─────────────────────────

const PAGE_DONE = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
  const gl = window.gyeopbit.renderer.gl;
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); // GPU 작업이 끝날 때까지
  r();
})));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 브라우저 하나 + 표시 화면 탭. 다시 그리기·구운 층·삭제·픽셀 비교를 잰다 */
async function openDisplay({ chromium, gpu, redrawTimeout }) {
  const launch = { args: [...(gpu === 'on' ? ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] : []), '--enable-precise-memory-info'] };
  const browser = await chromium.launch(launch);
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const st = { crashed: false };
  page.on('crash', () => { st.crashed = true; });
  const timeout = redrawTimeout * 1000;
  const canvas = () => page.evaluate(() => window.gyeopbit?.canvas?.() ?? null);
  /** act()(페이지 열기·새로고침) 뒤 첫 다시 그리기(full)가 끝날 때까지 (새 페이지라 loads는 0부터) */
  const redraw = async (act) => {
    const t0 = Date.now();
    await act();
    await page.waitForFunction(() => { const c = window.gyeopbit?.canvas?.(); return c && !c.busy && (c.loads ?? 0) > 0; }, null, { polling: 50, timeout });
    await page.evaluate(PAGE_DONE);
    const ms = Date.now() - t0;
    const c = await canvas();
    return { ms, loaderMs: c.lastMs, count: c.lastCount, baseN: c.baseN };
  };
  const repaired = async (act) => {
    const prev = (await canvas())?.repairs ?? 0;
    const t0 = Date.now();
    await act();
    await page.waitForFunction((p) => { const c = window.gyeopbit?.canvas?.(); return c && !c.busy && (c.repairs ?? 0) > p; }, prev, { polling: 50, timeout });
    await page.evaluate(PAGE_DONE);
    const c = await canvas();
    return { ms: Date.now() - t0, loaderMs: c.lastMs, count: c.lastCount };
  };
  /** 서버에 구운 층이 따라왔는지 (마지막 층 뒤로 every획 안쪽, 올리는 중 없음) */
  const bakesSettled = async (child, ms = timeout) => {
    const end = Date.now() + ms;
    for (;;) {
      const s = await child.ask('state', 'state');
      const c = await canvas();
      if (s.status.sinceBake < s.status.bakeEvery && c && !c.busy && c.bake.pending === 0) return { state: s, page: c };
      if (Date.now() > end) throw new Error(`구운 층이 따라오지 않음 (마지막 층 뒤 ${s.status.sinceBake}획)`);
      await sleep(500);
    }
  };
  const renderer = () => page.evaluate(() => {
    const gl = window.gyeopbit.renderer.gl;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  });
  const diff = () => page.evaluate(() => window.gyeopbit.fullReplayDiff());
  const heap = () => page.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize / 1e6 : null));
  return { browser, page, st, canvas, redraw, repaired, bakesSettled, renderer, diff, heap, close: () => browser.close().catch(() => {}) };
}

/** 가상 폰 10대가 30Hz로 그리는 동안 표시 화면 rAF 간격을 잰다 (+ 3명 대기열). 서버 이벤트 루프 지연도 */
async function fpsWhileDrawing({ page, base, seconds, child, config, phones = 10, queue = 3 }) {
  const { io } = await import('socket.io-client');
  const W = config.canvasW, H = config.canvasH;
  const rnd = seeded(99);
  const socks = [];
  for (let i = 0; i < phones + queue; i++) {
    const s = io(`${base}/phone`, { transports: ['websocket'], forceNew: true });
    await new Promise((r) => s.once('connect', r));
    const cid = `fps-${i}`;
    await new Promise((r) => s.emit('hello', { clientId: cid, lang: 'ko', ua: 'scale-test' }, r));
    await new Promise((r) => s.emit('join', { hue: Math.floor(rnd() * 360), family: 'warm', source: 'face' }, r));
    socks.push({ s, hand: createHand(rnd, { W, H }), down: false, left: 0 });
  }
  const drawers = socks.slice(0, phones);
  const timer = setInterval(() => {
    for (const d of drawers) {
      d.left -= 1 / 30;
      if (d.left <= 0) { d.down = !d.down; d.left = d.down ? 2 + 3 * rnd() : 0.4 + 0.6 * rnd(); }
      const p = d.hand.next();
      d.s.emit('pointer', { x: +(p.x / W).toFixed(4), y: +(p.y / H).toFixed(4), down: d.down, tool: 'pen', style: 'brush', width: 'm', src: 'gyro', q: 1, t: Date.now() });
    }
  }, 1000 / 30);
  await sleep(1500);
  child?.send('loop-start');
  // 중간에 한 명이 완료해 자기 선을 고정한다 (commit 프레임 포함)
  setTimeout(() => drawers[0].s.emit('finish'), (seconds * 1000) / 2);
  const f = await page.evaluate((ms) => new Promise((r) => {
    const ts = [];
    const t0 = performance.now();
    const step = (t) => { ts.push(t); if (t - t0 < ms) requestAnimationFrame(step); else r(ts); };
    requestAnimationFrame(step);
  }), seconds * 1000);
  const loop = child ? await child.ask('loop-stop', 'loop') : null;
  clearInterval(timer);
  for (const { s } of socks) s.close();
  const gaps = f.slice(1).map((t, i) => t - f[i]);
  const span = (f[f.length - 1] - f[0]) / 1000;
  return {
    fps: Math.round(((f.length - 1) / span) * 10) / 10,
    worstFrameMs: Math.round(Math.max(...gaps)),
    longFrames: gaps.filter((g) => g > 1000 / 60 * 1.5).length,
    serverLoop: loop && { p50: loop.p50, p99: loop.p99, max: loop.max, parts: loop.parts },
    handToServer: loop?.lat?.server ?? null,
  };
}

/**
 * 한 규모: ① 이전 형식(version 2)으로 서버 켜기(= 처음 한 번 이전) → 표시 화면 처음 열기(구운 층 없음, 그리며 구움)
 *          → 구운 층 따라옴 → 새로고침(구운 층 + 나머지) → 픽셀 비교 → 운영자 삭제 1건(상자만 다시) → 픽셀 비교
 *          ② 서버 다시 켜기(마지막 구운 층 뒤만 읽음) → 표시 화면 열기 → 10명 그리는 동안 프레임
 */
async function measureScale({ chromium, o, config, dataDir, log, victim }) {
  const row = {};
  const c1 = startChild(dataDir);
  const r1 = await c1.wait('ready');
  Object.assign(r1, victim); // 삭제 대상: 캔버스 가운데 획의 주인 (부모가 합성 데이터에서 고름)
  row.first = r1;
  log(`  ① 처음 켜기(이전): ${(r1.loadMs / 1000).toFixed(2)}초 · RSS ${r1.rssMB.toFixed(0)}MB · 이전 ${r1.opened?.migrated ?? '–'}획 · canvas:full ${(r1.canvasFullBytes / 1e6).toFixed(1)}MB`);
  const disp = { error: null };
  row.display = disp;
  let D = null;
  if (chromium) {
    D = await openDisplay({ chromium, gpu: o.gpu, redrawTimeout: o.redrawTimeout });
    const base = `http://127.0.0.1:${r1.port}`;
    try {
      disp.first = await D.redraw(() => D.page.goto(`${base}/display?token=${DISPLAY_TOKEN}`));
      disp.renderer = await D.renderer();
      disp.gpu = !/SwiftShader|llvmpipe|software/i.test(disp.renderer || '');
      disp.firstHeapMB = await D.heap();
      log(`  표시 화면 (${disp.renderer}): 처음 열기 ${disp.first.ms}ms (획 ${disp.first.count}) · JS ${disp.firstHeapMB?.toFixed(0)}MB`);
      const t0 = Date.now();
      const settled = await D.bakesSettled(c1);
      disp.bakeSettleMs = Date.now() - t0;
      disp.bakes = settled.page.bake;
      disp.afterBake = { memDry: settled.state.memDry, status: settled.state.status, canvasFullBytes: settled.state.canvasFullBytes, files: settled.state.files };
      const m1 = await c1.ask('mem', 'mem');
      disp.afterBake.rssMB = m1.rssMB;
      log(`  구운 층: ${settled.state.status.bakes}장 (올림 ${disp.bakes.uploaded}, 실패 ${disp.bakes.failed}, 마지막 ${disp.bakes.lastMs}ms ${(disp.bakes.lastBytes / 1e6).toFixed(2)}MB) · 서버 메모리 획 ${settled.state.memDry} · RSS ${m1.rssMB.toFixed(0)}MB`);
      disp.reload = await D.redraw(() => D.page.reload());
      log(`  새로고침: ${disp.reload.ms}ms (구운 층 뒤 획 ${disp.reload.count})`);
      disp.pageHeapMB = await D.heap(); // 픽셀 비교(시험 고리가 전체를 받음) 전에
      disp.diffReload = await D.diff();
      log(`  픽셀 비교 (구운 층 + 나머지 vs 처음부터 ${disp.diffReload.strokes}획): 다른 바이트 ${disp.diffReload.diffBytes} / ${disp.diffReload.bytes} (최대 차 ${disp.diffReload.maxDiff})`);
      if (r1.victim) {
        const { io } = await import('socket.io-client');
        const admin = io(`${base}/admin`, { auth: { password: ADMIN_PASSWORD }, transports: ['websocket'], forceNew: true });
        await new Promise((r, j) => { admin.once('connect', r); admin.once('connect_error', j); });
        let ack = null;
        disp.del = await D.repaired(() => new Promise((r) => admin.emit('deleteUser', { clientId: r1.victim }, (a) => { ack = a; r(); })));
        disp.del.ack = ack;
        disp.del.victimStrokes = r1.victimStrokes;
        admin.close();
        log(`  운영자 삭제 (${r1.victimStrokes}획): ${disp.del.ms}ms (상자 안 다시 그린 획 ${disp.del.count}, 다시 구울 층 ${ack?.rebake ?? 0})`);
        disp.diffDelete = await D.diff();
        log(`  픽셀 비교 (삭제 고친 뒤 vs 처음부터): 다른 바이트 ${disp.diffDelete.diffBytes} (최대 차 ${disp.diffDelete.maxDiff})`);
        await D.bakesSettled(c1);
      }
    } catch (e) {
      disp.error = D.st.crashed ? '표시 화면 탭이 죽음 (메모리 부족 등)' : e.message.split('\n')[0];
      log(`  ⚠ 표시 화면: ${disp.error}`);
    }
    await D.close();
  }
  c1.send('exit');
  await c1.exited;

  // ② 다시 켜기
  const c2 = startChild(dataDir);
  const r2 = await c2.wait('ready');
  row.restart = r2;
  log(`  ② 다시 켜기: ${(r2.loadMs / 1000).toFixed(2)}초 (읽은 기록 ${(r2.opened.readBytes / 1e6).toFixed(1)}MB, 메모리 획 ${r2.opened.tail}, 구운 층 ${r2.opened.bake ?? '없음'}) · RSS ${r2.rssMB.toFixed(0)}MB · 저장 ${r2.saves.map((x) => `${x.ms.toFixed(1)}ms`).join('/')} · canvas:full ${(r2.canvasFullBytes / 1e6).toFixed(2)}MB`);
  if (chromium && !disp.error) {
    const D2 = await openDisplay({ chromium, gpu: o.gpu, redrawTimeout: o.redrawTimeout });
    const base = `http://127.0.0.1:${r2.port}`;
    try {
      disp.restartOpen = await D2.redraw(() => D2.page.goto(`${base}/display?token=${DISPLAY_TOKEN}`));
      log(`  다시 켠 뒤 표시 화면 열기: ${disp.restartOpen.ms}ms (획 ${disp.restartOpen.count})`);
      Object.assign(disp, await fpsWhileDrawing({ page: D2.page, base, seconds: o.fpsSeconds, child: c2, config }));
      disp.pageHeapMB2 = await D2.heap();
      if (process.env.SCALE_DEBUG) log(JSON.stringify(disp.serverLoop));
      log(`  10명 그리는 중: ${disp.fps}fps (가장 긴 ${disp.worstFrameMs}ms) · 손→서버 p95 ${disp.handToServer?.p95 ?? '–'}ms (n=${disp.handToServer?.n ?? 0}) · 표시 화면 JS ${disp.pageHeapMB2?.toFixed(0)}MB`);
    } catch (e) {
      disp.error = D2.st.crashed ? '표시 화면 탭이 죽음 (메모리 부족 등)' : e.message.split('\n')[0];
      log(`  ⚠ 표시 화면: ${disp.error}`);
    }
    await D2.close();
  }
  const mem = await c2.ask('mem', 'mem').catch(() => null);
  row.restart.rssAfterMB = mem?.rssMB ?? null;
  row.displayConnections = mem?.displayConnections ?? null;
  c2.send('exit');
  await c2.exited;
  return row;
}

// ───────────────────────── 표 ─────────────────────────

const fmt = (v, d = 0) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(d));
const okMark = (ok) => (ok == null ? '' : ok ? ' ✓' : ' ✗');

/** P5 AU-3 뒤 (추가 기록 + 구운 층) 결과 표 */
export function resultTable(rows) {
  const cols = rows.map((r) => `${r.scale}×`);
  const line = (label, crit, cells) => `| ${label} | ${crit} | ${cells.join(' | ')} |`;
  const out = [];
  out.push(`| 측정 | 기준 | ${cols.join(' | ')} |`);
  out.push(`|---|---|${cols.map(() => '---').join('|')}|`);
  out.push(line('획 / 점', '', rows.map((r) => `${r.first.strokes.toLocaleString()} / ${r.first.points.toLocaleString()}`)));
  const save = (r) => Math.max(...r.restart.saves.map((s) => Math.max(s.ms, s.loopMaxMs)));
  out.push(line('서버 저장 1회 이벤트 루프 막힘', `≤ ${CRITERIA.saveBlockMs}ms`, rows.map((r) => `${fmt(save(r))}ms${okMark(save(r) <= CRITERIA.saveBlockMs)}`)));
  const files = (r) => r.restart.files;
  out.push(line('저장 크기 (기록 파일 + 구운 층 / 상태 등)', '참고', rows.map((r) => `${fmt(files(r).logs / 1e6, 1)} + ${fmt(files(r).bakes / 1e6, 1)} / ${fmt(files(r).other / 1e6, 2)}MB`)));
  out.push(line('처음 켤 때 이전 (version 2 → 기록 파일, 한 번만)', `≤ ${CRITERIA.loadMs / 1000}초`, rows.map((r) => `${fmt(r.first.loadMs / 1000, 2)}초${okMark(r.first.loadMs <= CRITERIA.loadMs)}`)));
  out.push(line('서버 다시 켜기 불러오기 (읽은 기록)', `≤ ${CRITERIA.loadMs / 1000}초`, rows.map((r) => `${fmt(r.restart.loadMs / 1000, 2)}초 (${fmt(r.restart.opened.readBytes / 1e6, 1)}MB)${okMark(r.restart.loadMs <= CRITERIA.loadMs)}`)));
  const rssFirst = (r) => r.first.rssMB;
  out.push(line('서버 메모리 처음 켤 때 (이전 직후, 구운 층 전)', `≤ ${CRITERIA.rssMB}MB`, rows.map((r) => `${fmt(rssFirst(r))}MB${okMark(rssFirst(r) <= CRITERIA.rssMB)}`)));
  const rss2 = (r) => Math.max(r.restart.rssMB, r.restart.rssAfterMB ?? 0);
  out.push(line('서버 메모리 다시 켠 뒤 (불러온 뒤 / 표시 화면·10명 뒤)', `≤ ${CRITERIA.rssMB}MB`, rows.map((r) => `${fmt(r.restart.rssMB)} / ${fmt(r.restart.rssAfterMB)}MB${okMark(rss2(r) <= CRITERIA.rssMB)}`)));
  out.push(line('canvas:full 크기 (다시 켠 뒤)', `≤ ${CRITERIA.canvasFullMB}MB`, rows.map((r) => `${fmt(r.restart.canvasFullBytes / 1e6, 2)}MB${okMark(r.restart.canvasFullBytes / 1e6 <= CRITERIA.canvasFullMB)}`)));
  const d = (r) => r.display || {};
  const ms = (v, crit) => (v == null ? '–' : `${fmt(v / 1000, 2)}초${okMark(v <= crit)}`);
  out.push(line('표시 화면 처음 열기 (이전 직후, 구운 층 없음 → 그리며 구움)', `≤ ${CRITERIA.redrawMs / 1000}초`, rows.map((r) => ms(d(r).first?.ms, CRITERIA.redrawMs))));
  out.push(line('새로고침 → 다시 그리기 완료 (구운 층 + 나머지)', `≤ ${CRITERIA.redrawMs / 1000}초`, rows.map((r) => ms(d(r).reload?.ms, CRITERIA.redrawMs))));
  out.push(line('서버 다시 켠 뒤 표시 화면 열기', `≤ ${CRITERIA.redrawMs / 1000}초`, rows.map((r) => ms(d(r).restartOpen?.ms, CRITERIA.redrawMs))));
  out.push(line('운영자 삭제 1건 → 다시 그리기 (화면 유지, 상자만)', `≤ ${CRITERIA.deleteMs / 1000}초`, rows.map((r) => (d(r).del ? `${ms(d(r).del.ms, CRITERIA.deleteMs)} (${d(r).del.victimStrokes}획 지움, 상자 안 ${d(r).del.count}획)` : '–'))));
  const px = (x) => (x ? `${x.diffBytes} / ${(x.bytes / 1e6).toFixed(1)}M바이트 (최대 차 ${x.maxDiff})` : '–');
  out.push(line('픽셀 차이: 구운 층 + 나머지 vs 처음부터', '측정 (0 기대)', rows.map((r) => px(d(r).diffReload))));
  out.push(line('픽셀 차이: 삭제 고친 뒤 vs 처음부터', '측정 (0 기대)', rows.map((r) => px(d(r).diffDelete))));
  out.push(line('그리는 중 프레임 (10명, 가장 긴 프레임)', `${CRITERIA.fps}fps`, rows.map((r) => (d(r).fps == null ? '–' : `${d(r).fps}fps (${d(r).worstFrameMs}ms, 25ms 넘는 프레임 ${d(r).longFrames})${okMark(d(r).fps >= CRITERIA.fps * 0.95 && d(r).worstFrameMs <= 50)}`))));
  out.push(line('손 → 서버 p95 (그리는 중)', '< 200ms', rows.map((r) => (d(r).handToServer?.p95 == null ? '–' : `${d(r).handToServer.p95}ms (n=${d(r).handToServer.n})${okMark(d(r).handToServer.p95 < 200)}`))));
  out.push(line('표시 화면 JS 메모리 (처음 열기 뒤 / 새로고침 뒤 / 다시 켠 뒤 10명)', '참고', rows.map((r) => `${fmt(d(r).firstHeapMB)} / ${fmt(d(r).pageHeapMB)} / ${fmt(d(r).pageHeapMB2)}MB`)));
  out.push(line('구운 층 (장 수 · 1장 크기 · 올리기)', '참고', rows.map((r) => (d(r).bakes ? `${d(r).afterBake.status.bakes}장 · ${fmt(d(r).bakes.lastBytes / 1e6, 2)}MB · ${d(r).bakes.lastMs}ms` : '–'))));
  out.push(line('표시 화면 오류', '', rows.map((r) => d(r).error || '없음')));
  return out.join('\n');
}

// ───────────────────────── 실제 기록의 평균 (AU-1) ─────────────────────────

export function realAverages(dataDir) {
  const out = { sessions: 0, strokesPerSession: null, peoplePerDay: null, days: 0, canvasStrokes: 0, pointsPerStroke: null };
  const dir = path.join(dataDir, 'inputlog');
  if (fs.existsSync(dir)) {
    const days = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f));
    let n = 0, strokes = 0;
    const perDay = [];
    for (const f of days) {
      const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter((l) => l.trim());
      const ids = new Set();
      for (const l of lines) { try { const r = JSON.parse(l); n++; strokes += r.strokes || 0; ids.add(r.id); } catch { /* 깨진 줄 */ } }
      perDay.push(ids.size);
    }
    out.sessions = n;
    out.days = days.length;
    out.strokesPerSession = n ? strokes / n : null;
    out.peoplePerDay = perDay.length ? perDay.reduce((a, b) => a + b, 0) / perDay.length : null;
  }
  // 지금 캔버스: 기록 파일(P5) 또는 이전 형식 current.json
  const cdir = path.join(dataDir, 'canvas');
  const logs = fs.existsSync(cdir) ? fs.readdirSync(cdir).filter((f) => /^strokes-.*\.jsonl$/.test(f)) : [];
  let pts = 0;
  if (logs.length) {
    for (const f of logs) {
      for (const l of fs.readFileSync(path.join(cdir, f), 'utf8').split('\n')) {
        if (!l) continue;
        try { pts += JSON.parse(l).points.length; out.canvasStrokes++; } catch { /* 깨진 줄 */ }
      }
    }
  } else {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(cdir, 'current.json'), 'utf8'));
      out.canvasStrokes = d.strokes?.length || 0;
      pts = (d.strokes || []).reduce((a, s) => a + s.points.length, 0);
    } catch { /* 없음 */ }
  }
  out.pointsPerStroke = out.canvasStrokes ? pts / out.canvasStrokes : null;
  return out;
}

// ───────────────────────── 주 흐름 ─────────────────────────

async function main() {
  const o = args();
  if (o.child) return childMain(o.child);
  const { config } = await imp('server/config.js');
  const { createStore } = await imp('server/store.js');
  const scale = { ...config.scale, ...o.over };
  const total = scale.peoplePerDay * scale.strokesPerPerson * scale.days;
  console.log(`규모 가정: 하루 ${scale.peoplePerDay}명 × 1인 ${scale.strokesPerPerson}획 × 획당 ${scale.pointsPerStroke}점 × ${scale.days}일 = ${total.toLocaleString()}획 · ${(total * scale.pointsPerStroke).toLocaleString()}점`);
  const real = realAverages(config.dataDir);
  console.log(`실제 기록 (${path.relative(ROOT, config.dataDir) || config.dataDir}): 참여 ${real.sessions}회${real.sessions ? ` · 1회 평균 ${fmt(real.strokesPerSession, 1)}획 · 하루 평균 ${fmt(real.peoplePerDay, 1)}명 (${real.days}일)` : ''} · 지금 캔버스 ${real.canvasStrokes}획${real.pointsPerStroke ? ` · 획당 평균 ${fmt(real.pointsPerStroke, 1)}점` : ''}`);

  const maxScale = Math.max(...o.scales);
  const target = Math.round(total * maxScale);
  process.stdout.write(`합성 캔버스 만드는 중 (${target.toLocaleString()}획)…`);
  const gen = await generateCanvas({ config, scale, targetStrokes: target, seed: o.seed, onProgress: (n, t) => process.stdout.write(`\r합성 캔버스 만드는 중 (${n.toLocaleString()} / ${t.toLocaleString()}획)…`) });
  const genPoints = gen.data.strokes.reduce((a, s) => a + s.points.length, 0);
  console.log(`\r합성 캔버스: ${gen.data.strokes.length.toLocaleString()}획 · ${genPoints.toLocaleString()}점 (획당 평균 ${(genPoints / gen.data.strokes.length).toFixed(1)}점) · 참여 ${gen.people}명 · 지운 획 ${gen.erased} · ${(gen.ms / 1000).toFixed(1)}초`);

  let chromium = null;
  if (!o.skipDisplay) {
    const spec = o.playwright ? pathToFileURL(path.resolve(o.playwright)).href : process.env.PLAYWRIGHT_MODULE || 'playwright';
    try { ({ chromium } = await import(spec)); } catch (e) { console.log(`⚠ playwright를 불러오지 못해 표시 화면 측정은 건너뜁니다 (${e.message.split('\n')[0]}). --playwright <경로>`); }
  }

  const rows = [];
  for (const s of o.scales.sort((a, b) => a - b)) {
    const n = Math.round(total * s);
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `gyeopbit-scale-${s}-`));
    const store = createStore({ ...config, dataDir });
    const pre = prefixCanvas(gen.data, n);
    store.save(pre); // 이전 형식(version 2)으로 둔다 → 처음 켤 때 한 번 이전
    console.log(`\n── ${s}× (${n.toLocaleString()}획) ──`);
    const victim = pre.strokes[pre.strokes.length >> 1]?.clientId ?? null;
    const victimInfo = { victim, victimStrokes: victim ? pre.strokes.filter((x) => x.clientId === victim).length : 0 };
    const row = { scale: s, ...(await measureScale({ chromium, o, config, dataDir, log: (l) => console.log(l), victim: victimInfo })) };
    row.first.strokes = pre.strokes.length;
    row.first.points = pre.strokes.reduce((a, x) => a + x.points.length, 0);
    rows.push(row);
    if (!o.keep) fs.rmSync(dataDir, { recursive: true, force: true });
    else console.log(`  data 폴더: ${dataDir}`);
  }
  console.log(`\n${resultTable(rows)}`);
  console.log(`\n이 PC: ${os.cpus()[0].model.trim()} · ${(os.totalmem() / 2 ** 30).toFixed(0)}GB · Node ${process.version}. 표시 화면 측정은 헤드리스 크로미움 ${o.gpu === 'on' ? '(GPU 켬)' : '(소프트웨어 SwiftShader)'}, 표시 화면 연결 횟수 ${rows.map((r) => r.displayConnections ?? '–').join('/')}`);
  if (o.json) console.log(JSON.stringify({ scale, real, rows }));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) main().catch((e) => { console.error(e); process.exit(1); });
