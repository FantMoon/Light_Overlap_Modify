// 서버 시계 맞추기 (폰·표시 화면 공용).
// 접속할 때마다 clock 왕복을 rounds번 하고, 왕복 시간이 가장 짧은 측정으로
//   offset = 서버시각 − (t0 + t1) / 2
// 를 정한다. 왕복이 짧을수록 보낼 때와 받을 때의 지연 차이(오차)가 작기 때문이다.
// serverNow() = Date.now() + offset → 서버 Date.now()와 같은 기준의 시각.

/**
 * @param {import('socket.io-client').Socket} socket
 * @returns {{ now: () => number, sync: () => Promise<void>, readonly synced: boolean, readonly offset: number, readonly rtt: number|null }}
 */
export function createClock(socket, { rounds = 5, timeoutMs = 2000 } = {}) {
  let offset = 0;
  let rtt = null;
  let synced = false;
  let gen = 0; // 재접속이 겹치면 예전 측정 결과는 버린다

  const once = () => new Promise((resolve) => {
    const t0 = Date.now();
    socket.timeout(timeoutMs).emit('clock', t0, (err, server) => {
      const t1 = Date.now();
      resolve(err || !Number.isFinite(server) ? null : { rtt: t1 - t0, offset: server - (t0 + t1) / 2 });
    });
  });

  async function sync() {
    const my = ++gen;
    let best = null;
    for (let i = 0; i < rounds; i++) {
      if (!socket.connected || my !== gen) return;
      const m = await once();
      if (m && (!best || m.rtt < best.rtt)) best = m;
    }
    if (!best || my !== gen) return;
    offset = Math.round(best.offset);
    rtt = best.rtt;
    synced = true;
  }

  socket.on('connect', () => { sync(); });
  if (socket.connected) sync();

  return {
    now: () => Date.now() + offset,
    sync,
    get synced() { return synced; },
    get offset() { return offset; },
    get rtt() { return rtt; },
  };
}
