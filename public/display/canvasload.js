// 표시 화면 다시 그리기 (P5 AU-3). 한 프레임에 전부 그리지 않고 프레임마다 정한 시간만큼 나눠 그린다.
//   full   (canvas:full: 처음 열기·새로고침·재접속·초기화) : 구운 층 PNG → 기록 범위(HTTP, 줄마다 획) → canvas:full의 dry
//            → 그동안 마른 획을 새 텍스처에 차례로 그리고, 다 되면 마른 획 캔버스(base)를 바꿔 끼운다.
//            그리는 도중 bake.every의 배수 번호마다 그 시점 그림을 구운 층으로 올린다 (이전 직후처럼 구운 층이 없을 때 채움).
//   repair (canvas:repair: 운영자 삭제) : 지운 획이 덮던 상자들만. 구운 층(없으면 빈 종이)에서 상자와 겹치는 획만 다시 그리고
//            상자 안 픽셀만 base로 옮긴다. 혼색은 픽셀마다 따로 계산되므로 상자 밖은 원래 값이 맞다. 그동안 화면은 지금 그림 그대로.
// 두 경우 모두 그리는 동안 새로 마른 획(strokes:commit)은 보이는 base에 바로 그리고, 끝에 새 텍스처에도 같은 순서로 그린다.
// 그리는 순서 = 마른 순서(n)라서 처음부터 한 번에 그린 것과 같은 픽셀이 된다 (test/e2e/p5-tokyo.e2e.mjs가 비교).
import { decodePng } from './png.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {object} o
 * @param {import('./renderer.js').PaintRenderer} o.renderer
 * @param {() => string} o.token  표시 화면 토큰 (X-Display-Token)
 * @param {(s: object) => object} o.prep  서버 획 → 렌더러 획 (seed, rgb, px)
 * @param {(info: object) => void} o.onFinish
 * @param {(e: Error, kind: string) => void} o.onError
 * @param {(target: object, n: number, epoch: number) => void} [o.onBakePoint]  full 중 bake.every 배수 번호에서
 */
export function createCanvasLoader({ renderer, token, prep, onFinish, onError, onBakePoint = () => {} }) {
  let job = null;
  let bakeCache = { url: null, px: null };
  const stats = { loads: 0, repairs: 0, lastKind: null, lastMs: null, lastCount: 0, errors: 0, lastError: null };
  const headers = () => ({ 'X-Display-Token': token() });
  const W = renderer.W, H = renderer.H;

  async function loadBake(bake) {
    if (bakeCache.url === bake.url && bakeCache.px) return bakeCache.px;
    const r = await fetch(bake.url, { headers: headers(), cache: 'no-store' });
    if (!r.ok) throw new Error(`구운 층 ${bake.n}을 받지 못함 (${r.status})`);
    const { w, h, px } = await decodePng(await r.arrayBuffer());
    if (w !== W || h !== H) throw new Error(`구운 층 크기 ${w}×${h} ≠ ${W}×${H}`);
    bakeCache = { url: bake.url, px };
    return px;
  }

  async function fetchRange(j, from, to, boxes) {
    const u = new URL('/api/canvas/strokes', location.origin);
    u.searchParams.set('from', String(from));
    u.searchParams.set('to', String(to));
    if (boxes) u.searchParams.set('boxes', JSON.stringify(boxes));
    const r = await fetch(u, { headers: headers(), cache: 'no-store' });
    if (!r.ok) throw new Error(`기록 범위 ${from}..${to}를 받지 못함 (${r.status})`);
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let rest = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (j.dead) { reader.cancel().catch(() => {}); return; }
      if (done) break;
      rest += dec.decode(value, { stream: true });
      let i;
      while ((i = rest.indexOf('\n')) >= 0) {
        const line = rest.slice(0, i);
        rest = rest.slice(i + 1);
        if (line) j.queue.push(prep(JSON.parse(line)));
      }
      // 너무 앞서 받지 않는다 (메모리): 그리기가 따라올 때까지
      while (j.queue.length - j.qi > 4000 && !j.dead) await sleep(16);
    }
    rest += dec.decode();
    if (rest.trim()) j.queue.push(prep(JSON.parse(rest)));
  }

  async function run(j) {
    try {
      if (j.msg.bake) {
        const px = await loadBake(j.msg.bake);
        if (j.dead) return;
        renderer.writeTarget(j.target, px);
        j.n = j.msg.bake.n;
      }
      j.ready = true;
      const f = j.kind === 'full' ? j.msg.fetch : { from: j.msg.from, to: j.msg.to };
      if (f && f.to >= f.from) await fetchRange(j, f.from, f.to, j.kind === 'repair' ? j.boxes : null);
      if (j.dead) return;
      if (j.kind === 'full') for (const s of j.msg.dry || []) j.queue.push(prep(s));
      j.fetched = true;
    } catch (e) {
      if (!j.dead) j.error = e;
    }
  }

  function start(kind, msg) {
    abort();
    const j = {
      kind, msg, epoch: msg.epoch ?? 0, target: renderer.makeTarget(), queue: [], qi: 0, commits: [], ci: 0,
      n: 0, count: 0, ready: false, fetched: false, dead: false, error: null, t0: performance.now(),
      boxes: kind === 'repair' ? msg.boxes || [] : null, serverBakeN: msg.bake?.n ?? 0, bakeEvery: msg.bakeEvery || 0,
    };
    job = j;
    run(j);
    return j;
  }

  /** 획 상자가 고칠 상자들과 겹치는지 (서버 canvas.js strokeBox와 같은 여유) */
  const hits = (s, boxes) => {
    const pad = s.width / 2 + 3;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of s.px) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
    return boxes.some((b) => x0 < b[2] && b[0] < x1 && y0 < b[3] && b[1] < y1);
  };

  function finish(j) {
    if (j.kind === 'full') {
      renderer.freeTarget(renderer.swapBase(j.target));
      stats.loads++;
    } else {
      for (const b of j.boxes) renderer.copyBox(j.target, renderer.base, b);
      renderer.freeTarget(j.target);
      stats.repairs++;
    }
    const ms = Math.round(performance.now() - j.t0);
    Object.assign(stats, { lastKind: j.kind, lastMs: ms, lastCount: j.count });
    job = null;
    onFinish({ kind: j.kind, n: j.n, count: j.count, ms, epoch: j.epoch });
  }

  /** 프레임마다: budgetMs 동안 그린다. 다 그렸으면 바꿔 끼운다. @returns 끝났으면 true */
  function step(budgetMs) {
    const j = job;
    if (!j) return false;
    if (j.error) {
      job = null;
      renderer.freeTarget(j.target);
      stats.errors++;
      stats.lastError = j.error.message;
      onError(j.error, j.kind);
      return false;
    }
    if (!j.ready) return false;
    const t0 = performance.now();
    while (performance.now() - t0 < budgetMs) {
      let s;
      let fromCommits = false;
      if (j.qi < j.queue.length) s = j.queue[j.qi++];
      else if (j.fetched && j.ci < j.commits.length) { s = j.commits[j.ci++]; fromCommits = true; }
      else break;
      if (fromCommits && j.kind === 'repair' && !hits(s, j.boxes)) continue;
      renderer.replayStroke(j.target, s);
      j.count++;
      if (s.n != null && s.n > j.n) j.n = s.n;
      if (j.kind === 'full' && j.bakeEvery && s.n != null && s.n % j.bakeEvery === 0 && s.n > j.serverBakeN) onBakePoint(j.target, s.n, j.epoch);
    }
    if (j.qi > 8000) { j.queue = j.queue.slice(j.qi); j.qi = 0; }
    if (j.fetched && j.qi >= j.queue.length && j.ci >= j.commits.length) { finish(j); return true; }
    return false;
  }

  function abort() {
    if (!job) return;
    job.dead = true;
    renderer.freeTarget(job.target);
    job = null;
  }

  return {
    startFull: (msg) => start('full', msg),
    // 고치는 중에 또 삭제: 앞 삭제의 상자도 같이 (앞 작업은 버리고 새 구운 층·범위로 처음부터. 서버는 두 삭제를 모두 거름)
    startRepair: (msg) => start('repair', job?.kind === 'repair' ? { ...msg, boxes: [...job.boxes, ...(msg.boxes || [])] } : msg),
    step,
    abort,
    /** 그리는 동안 새로 마른 획: 끝에 새 텍스처에도 같은 순서로 */
    noteCommit(list) { if (job) job.commits.push(...list); },
    /** 방금 올린 구운 층은 다음 다시 그리기에 바로 쓴다 (받지 않아도 됨) */
    rememberBake(url, px) { bakeCache = { url, px }; },
    get busy() { return !!job; },
    get kind() { return job?.kind ?? null; },
    get progress() { return job ? { kind: job.kind, n: job.n, count: job.count, queued: job.queue.length - job.qi, fetched: job.fetched, ready: job.ready } : null; },
    stats,
  };
}
