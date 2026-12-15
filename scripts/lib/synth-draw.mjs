// 사람처럼 그리는 합성 궤적 (P5 AU-2 scale-test, AV-1 loadtest가 함께 쓴다). DOM·의존성 없음.
//
// 폰이 그리는 중에 보내는 것처럼 초당 hz(30)번 위치를 낸다. 서버의 점 간격 규칙(minPointDistPx 2px, 소수 4자리)은
// 서버(Gallery.pointer)가 그대로 걸러 내므로 여기서는 손의 움직임만 흉내 낸다:
//   - 속도: 보통 120~600px/s (로그 정규), 가끔 멈춤(0.2~0.8초), 가끔 빠른 휘두름(1200~2000px/s, 0.1~0.3초)
//   - 방향: 곡률이 천천히 바뀌는 곡선 (곡률 자체가 무작위 걸음), 그림 영역 밖으로 나가려 하면 안쪽으로 돈다
//   - 손 떨림: 위치에 작은 잡음 (σ 0.6px)
// 획 시작점은 반은 그림 영역 전체에서, 반은 '모이는 자리'(hotspot) 근처에서 골라 다른 사람 선과 겹치게 한다.

/** 시드 고정 난수 (mulberry32) */
export function seeded(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** 표준 정규 난수 */
export function gauss(rnd) {
  let u = 0;
  while (u === 0) u = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}
/** 평균이 mean인 로그 정규 난수 (sigma = 로그 표준편차) */
export function logNormalMean(rnd, mean, sigma) {
  return mean * Math.exp(sigma * gauss(rnd) - (sigma * sigma) / 2);
}

/**
 * 손 하나. next()를 부를 때마다 1/hz초 뒤의 위치 {x, y} (그림 영역 px)를 준다.
 * @param {() => number} rnd
 * @param {{ W: number, H: number, hz?: number, start?: [number, number] }} o
 */
export function createHand(rnd, { W, H, hz = 30, start = null }) {
  const dt = 1 / hz;
  let x = start ? start[0] : W * (0.1 + 0.8 * rnd());
  let y = start ? start[1] : H * (0.1 + 0.8 * rnd());
  let th = rnd() * 2 * Math.PI;
  let kappa = 0; // 곡률 (rad/px)
  let v = logNormalMean(rnd, 300, 0.45);
  let mode = 'move', modeLeft = 0;
  const margin = 40;
  return {
    /** 새 획을 시작할 자리로 옮긴다 (손을 뗀 채 이동) */
    jump(px, py) { x = px; y = py; th = rnd() * 2 * Math.PI; kappa = 0; mode = 'move'; modeLeft = 0; },
    get pos() { return { x, y }; },
    next() {
      if (modeLeft <= 0) {
        const r = rnd();
        if (r < 0.04) { mode = 'pause'; modeLeft = 0.2 + 0.6 * rnd(); }
        else if (r < 0.07) { mode = 'flick'; modeLeft = 0.1 + 0.2 * rnd(); }
        else { mode = 'move'; modeLeft = 0.3 + 0.7 * rnd(); }
      }
      modeLeft -= dt;
      const target = mode === 'pause' ? 0 : mode === 'flick' ? 1200 + 800 * rnd() : Math.min(900, logNormalMean(rnd, 300, 0.45));
      v += (target - v) * (mode === 'move' ? 0.15 : 0.5);
      kappa += gauss(rnd) * 0.0008;
      kappa = Math.max(-0.02, Math.min(0.02, kappa * 0.97));
      // 그림 영역 밖으로 나가려 하면 가운데 쪽으로 돈다
      if (x < margin || x > W - margin || y < margin || y > H - margin) {
        const want = Math.atan2(H / 2 - y, W / 2 - x);
        let d = want - th;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        th += d * 0.25;
      }
      const step = v * dt;
      th += kappa * step;
      x += Math.cos(th) * step + gauss(rnd) * 0.6;
      y += Math.sin(th) * step + gauss(rnd) * 0.6;
      x = Math.max(0, Math.min(W, x));
      y = Math.max(0, Math.min(H, y));
      return { x, y };
    },
  };
}

/** 획 시작점: 반은 전체에서, 반은 모이는 자리(hotspots) 근처 (σ 150px) */
export function pickStart(rnd, { W, H, hotspots }) {
  if (hotspots?.length && rnd() < 0.5) {
    const [hx, hy] = hotspots[Math.floor(rnd() * hotspots.length)];
    return [Math.max(0, Math.min(W, hx + gauss(rnd) * 150)), Math.max(0, Math.min(H, hy + gauss(rnd) * 150))];
  }
  return [W * (0.05 + 0.9 * rnd()), H * (0.05 + 0.9 * rnd())];
}

export const makeHotspots = (rnd, { W, H, n = 30 }) => Array.from({ length: n }, () => [W * (0.1 + 0.8 * rnd()), H * (0.1 + 0.8 * rnd())]);

/** 서버와 같은 점 간격 규칙으로 몇 점이 남을지 셈 (획 길이 맞추기용) */
export function keepsPoint(last, p, minDistPx = 2) {
  if (!last) return true;
  const dx = p.x - last.x, dy = p.y - last.y;
  return dx * dx + dy * dy >= minDistPx * minDistPx;
}
