// 서버 시계 맞추기 (폰·표시 화면 공용).
// 접속할 때마다(재접속 포함) clock 왕복을 rounds번 하고, 왕복 시간이 가장 짧은 측정으로
//   offset = 서버시각 − (t0 + t1) / 2
// 를 정한다. 왕복이 짧을수록 보낼 때와 받을 때의 지연 차이(오차)가 작기 때문이다.
// serverNow() = Date.now() + offset → 서버 Date.now()와 같은 기준의 시각.
//
// 폰·노트북 시계는 몇 분 사이에도 조금씩 어긋나므로(P1), 페이지가 보이는 동안 resyncMs마다 resyncRounds번 다시 맞추고,
// 탭이 다시 보이게 될 때(visibilitychange)도 한 번 맞춘다. 새 offset이 이전과 jumpLogMs 넘게 다르면 콘솔에 한 줄 남긴다.
// 기본값은 server/config.js의 clock과 같다 (configure()로 서버 값을 늦게 받아 바꿀 수 있다).

/**
 * @param {import('socket.io-client').Socket} socket
 * @param {{ rounds?: number, resyncMs?: number, resyncRounds?: number, jumpLogMs?: number, timeoutMs?: number,
 *           log?: (msg: string) => void, doc?: Document | null }} [opts]
 */
export function createClock(socket, opts = {}) {
  const o = { rounds: 5, resyncMs: 60_000, resyncRounds: 3, jumpLogMs: 100, timeoutMs: 2000, log: (m) => console.log(m), ...opts };
  const doc = 'doc' in opts ? opts.doc : globalThis.document ?? null;
  let offset = 0;
  let rtt = null;
  let synced = false;
  let syncs = 0; // 맞춘 횟수 (테스트·디버그용)
  let gen = 0; // 재접속·주기 동기가 겹치면 예전 측정 결과는 버린다
  let timer = null;

  const once = () => new Promise((resolve) => {
    const t0 = Date.now();
    socket.timeout(o.timeoutMs).emit('clock', t0, (err, server) => {
      const t1 = Date.now();
      resolve(err || !Number.isFinite(server) ? null : { rtt: t1 - t0, offset: server - (t0 + t1) / 2 });
    });
  });

  async function sync(rounds = o.rounds) {
    const my = ++gen;
    let best = null;
    for (let i = 0; i < rounds; i++) {
      if (!socket.connected || my !== gen) return;
      const m = await once();
      if (m && (!best || m.rtt < best.rtt)) best = m;
    }
    if (!best || my !== gen) return;
    const next = Math.round(best.offset);
    if (synced && Math.abs(next - offset) > o.jumpLogMs) {
      o.log(`[clock] 서버 시계 차이가 ${next - offset > 0 ? '+' : ''}${next - offset}ms 바뀜 (offset ${offset} → ${next}ms, 왕복 ${best.rtt}ms)`);
    }
    offset = next;
    rtt = best.rtt;
    synced = true;
    syncs++;
  }

  const visible = () => !doc || doc.visibilityState !== 'hidden';
  const resync = () => { if (socket.connected && visible()) sync(o.resyncRounds); };
  function schedule() {
    clearInterval(timer);
    timer = o.resyncMs > 0 ? setInterval(resync, o.resyncMs) : null;
    timer?.unref?.(); // node(테스트)에서 프로세스 종료를 막지 않게
  }

  socket.on('connect', () => { sync(); });
  if (socket.connected) sync();
  schedule();
  doc?.addEventListener?.('visibilitychange', () => { if (doc.visibilityState === 'visible') resync(); });

  return {
    now: () => Date.now() + offset,
    sync,
    /** 서버 설정(config.clock)을 늦게 받았을 때 */
    configure(next = {}) {
      for (const k of ['rounds', 'resyncMs', 'resyncRounds', 'jumpLogMs']) if (Number.isFinite(next[k])) o[k] = next[k];
      schedule();
    },
    stop() { clearInterval(timer); timer = null; },
    get synced() { return synced; },
    get offset() { return offset; },
    get rtt() { return rtt; },
    get syncs() { return syncs; },
  };
}
