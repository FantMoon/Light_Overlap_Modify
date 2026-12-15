// 부하 엔진 (P5 AV): 실제 폰 프로토콜로 그리는 가상 폰 N대 + 헤드리스 표시 화면 측정.
// scripts/loadtest.mjs(합격·불합격)와 scripts/soak.mjs(장시간, 5분마다 기록)가 같이 쓴다.
//
// 가상 폰 한 대 = 관객이 차례로 바뀌는 자리 하나:
//   연결(socket.io, 폰과 같은 transports) → clock 맞추기 → hello → join → (대기열이면 차례를 기다림) → inputinfo
//   → 30Hz pointer (t = 서버 시계 기준 보낸 시각. 누름 1.5~4초 / 뗌 0.3~1초, 손 궤적은 scripts/lib/synth-draw.mjs)
//     획의 5%쯤은 방금 그린 자리를 지우개로 문지름 · aimstate 1초에 1번
//   → 참여 시간(기본 20~60초)이 지나면 finish → 'ended'를 받고 연결을 닫음 → 1~3초 쉬고 다음 관객(새 clientId)
// 자리 수 = phones + queue. 서버 maxActive(기본 10)를 넘는 자리는 대기열에서 차례를 기다린다 (지시: 10 그림 + 3 대기열).
// 오류로 세는 것: 연결 실패, 우리가 닫지 않은 연결 끊김, ack·ended 5초 넘게 없음, join 실패.
import { io } from 'socket.io-client';
import { seeded, createHand } from './synth-draw.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** ack를 기다리는 emit (ms 넘으면 null) */
const ask = (s, ev, payload, ms = 5000) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(null), ms);
  s.emit(ev, payload, (res) => { clearTimeout(timer); resolve(res ?? {}); });
});

/** 서버 시계와 이 프로세스 시계의 차 (가장 짧은 왕복 3번 중) */
async function clockOffset(s) {
  let best = null;
  for (let k = 0; k < 3; k++) {
    const t0 = Date.now();
    const srv = await ask(s, 'clock', t0, 3000);
    const t1 = Date.now();
    if (typeof srv !== 'number') continue;
    if (!best || t1 - t0 < best.rtt) best = { rtt: t1 - t0, off: srv - (t0 + t1) / 2 };
  }
  return best?.off ?? 0;
}

export function createLoad({ base, phones, queue = 0, W, H, seed = 1, sessionSec = [20, 60], tag = 'load', log = () => {} }) {
  const rnd = seeded(seed);
  const errors = []; // { t, kind, detail }
  const counts = { pointers: 0, sessions: 0, strokes: 0, erases: 0, connects: 0, queuedWaits: 0 };
  let stopping = false;
  const live = new Set();
  const err = (kind, detail = '') => {
    if (stopping) return;
    errors.push({ t: Date.now(), kind, detail: String(detail).slice(0, 200) });
    log(`  ⚠ ${kind} ${detail}`);
  };

  async function person(slot, k) {
    const clientId = `${tag}-${slot}-${k}-${Math.floor(rnd() * 1e9).toString(36)}`;
    const s = io(`${base}/phone`, { transports: ['websocket', 'polling'], reconnection: true, forceNew: true });
    live.add(s);
    let closedByUs = false;
    let ended = false;
    s.on('connect_error', (e) => err('phone-connect', e.message));
    s.on('disconnect', (reason) => { if (!closedByUs) err('phone-disconnect', reason); });
    s.on('ended', () => { ended = true; });
    try {
      await new Promise((resolve, reject) => { s.once('connect', resolve); setTimeout(() => reject(new Error('연결 10초 넘음')), 10000); });
      counts.connects++;
      const off = await clockOffset(s);
      const hello = await ask(s, 'hello', { clientId, lang: 'ja', ua: 'loadtest (gyeopbit P5)' });
      if (!hello) return err('ack-timeout', 'hello');
      let st = await ask(s, 'join', { hue: Math.floor(rnd() * 360), family: rnd() < 0.5 ? 'warm' : 'cool', source: 'face' });
      if (!st) return err('ack-timeout', 'join');
      if (st.state === 'queued') {
        counts.queuedWaits++;
        st = await new Promise((resolve) => {
          const on = (x) => { if (x?.state === 'active') { s.off('status', on); resolve(x); } };
          s.on('status', on);
          const iv = setInterval(() => { if (stopping) { clearInterval(iv); resolve(null); } }, 200);
        });
        if (!st) return;
      }
      if (st.state !== 'active') return err('join', JSON.stringify(st).slice(0, 100));
      s.emit('inputinfo', { engine: 'gyro', tier: 'T3', posture: 'top', deviceName: 'loadtest', recenter: 0, lost: 0 });
      const hand = createHand(rnd, { W, H });
      const until = Date.now() + 1000 * (sessionSec[0] + rnd() * (sessionSec[1] - sessionSec[0]));
      let down = false, left = 0.3, tool = 'pen', lastAim = 0;
      let erasePt = null; // 지우개: 방금 그린 획의 한 점 근처를 문지름
      while (!stopping && !ended && Date.now() < until && s.connected) {
        left -= 1 / 30;
        if (left <= 0) {
          if (down && tool === 'pen') counts.strokes++;
          down = !down;
          tool = down && erasePt && rnd() < 0.05 ? 'eraser' : 'pen';
          if (tool === 'eraser') counts.erases++;
          left = down ? (tool === 'eraser' ? 0.5 : 1.5 + 2.5 * rnd()) : 0.3 + 0.7 * rnd();
        }
        let p = hand.next();
        if (tool === 'eraser') p = { x: erasePt.x + (rnd() - 0.5) * 20, y: erasePt.y + (rnd() - 0.5) * 20 };
        else if (down) erasePt = p;
        s.emit('pointer', { x: +(Math.min(W, Math.max(0, p.x)) / W).toFixed(4), y: +(Math.min(H, Math.max(0, p.y)) / H).toFixed(4), down, tool, style: 'brush', width: 'm', src: 'gyro', q: 1, t: Math.round(Date.now() + off) });
        counts.pointers++;
        if (Date.now() - lastAim > 1000) { lastAim = Date.now(); s.emit('aimstate', { tier: 'T3', state: 'gyro', lockRatio: null }); }
        await sleep(1000 / 30);
      }
      if (down && s.connected) s.emit('pointer', { x: 0.5, y: 0.5, down: false, tool: 'pen', style: 'brush', width: 'm', src: 'gyro', t: Math.round(Date.now() + off) });
      if (stopping) return;
      if (!ended) {
        s.emit('finish');
        const t0 = Date.now();
        while (!ended && Date.now() - t0 < 5000) await sleep(50);
        if (!ended) err('ended-timeout', clientId);
      }
      counts.sessions++;
    } catch (e) {
      err('phone', e.message);
    } finally {
      closedByUs = true;
      s.close();
      live.delete(s);
    }
  }

  async function slot(i) {
    await sleep(i * 300); // 한꺼번에 붙지 않게
    for (let k = 0; !stopping; k++) {
      await person(i, k);
      if (!stopping) await sleep(1000 + rnd() * 2000);
    }
  }

  let running = [];
  return {
    errors,
    counts,
    start() { running = Array.from({ length: phones + queue }, (_, i) => slot(i)); },
    async stop() {
      stopping = true;
      await Promise.race([Promise.all(running), sleep(8000)]);
      for (const s of live) s.close();
    },
  };
}

// ───────────────────────── 표시 화면 ─────────────────────────

/** 헤드리스 표시 화면: rAF 간격 누적, 손 → 화면 지연 값, 페이지 오류, 소켓 끊김 */
export async function openDisplayPage({ chromium, gpu = 'on', url, log = () => {} }) {
  const launch = { args: [...(gpu === 'on' ? ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] : []), '--enable-precise-memory-info'] };
  const browser = await chromium.launch(launch);
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on('pageerror', (e) => { errors.push({ t: Date.now(), kind: 'display-pageerror', detail: e.message.slice(0, 200) }); log(`  ⚠ 표시 화면 오류: ${e.message}`); });
  page.on('console', (m) => { if (m.type() === 'error') { errors.push({ t: Date.now(), kind: 'display-console', detail: m.text().slice(0, 200) }); log(`  ⚠ 표시 화면 console.error: ${m.text()}`); } });
  page.on('crash', () => errors.push({ t: Date.now(), kind: 'display-crash', detail: '' }));
  await page.goto(url);
  await page.waitForFunction(() => window.gyeopbit?.canvas?.()?.loads > 0, null, { timeout: 120000 });
  await page.evaluate(() => {
    const a = { frames: 0, long: 0, worst: 0, last: performance.now(), since: performance.now() };
    window.__fpsAcc = a;
    const step = (t) => {
      const d = t - a.last;
      a.last = t;
      a.frames++;
      if (d > 25) a.long++;
      if (d > a.worst) a.worst = d;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  const renderer = await page.evaluate(() => {
    const gl = window.gyeopbit.renderer.gl;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  });
  return {
    page, errors, renderer,
    /** 지난번 뒤로: fps, 긴 프레임, 가장 긴 프레임, 지연 값들, 소켓, JS 힙, 캔버스 상태 */
    async sample() {
      return page.evaluate(() => {
        const a = window.__fpsAcc;
        const now = performance.now();
        const out = { fps: (a.frames / (now - a.since)) * 1000, frames: a.frames, long: a.long, worstMs: a.worst, lat: window.gyeopbit.drainLatency(), socket: window.gyeopbit.socket(), heapMB: performance.memory ? performance.memory.usedJSHeapSize / 1e6 : null, canvas: window.gyeopbit.canvas() };
        Object.assign(a, { frames: 0, long: 0, worst: 0, since: now });
        return out;
      });
    },
    close: () => browser.close().catch(() => {}),
  };
}

// ───────────────────────── 집계 ─────────────────────────

export function pct(arr, p) {
  if (!arr.length) return null;
  const s = Float64Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

/** 최소제곱 기울기 (x: 시간(분), y) → 단위/분 */
export function slope(xs, ys) {
  const n = xs.length;
  if (n < 2) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  return den ? num / den : null;
}

/** playwright 불러오기 (--playwright 경로 > PLAYWRIGHT_MODULE > 'playwright'). 없으면 null */
export async function loadChromium(spec) {
  const { pathToFileURL } = await import('node:url');
  const path = await import('node:path');
  const s = spec ? pathToFileURL(path.resolve(spec)).href : process.env.PLAYWRIGHT_MODULE ? pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href : 'playwright';
  try { return (await import(s)).chromium; } catch { return null; }
}
