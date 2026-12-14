// 겨누어 그리기: 폰 방향 센서 → 캔버스 위 커서 좌표(0~1)
//
// 폰 윗변(기기 y축)이 가리키는 방향만 쓴다. 이 방향은 폰을 축으로 돌리는 것(gamma)과 무관해서
// 펜처럼 쥐고 겨눌 때 안정적이다. 기준점 탭에서 잡은 방향이 캔버스 가운데(0.5, 0.5)가 된다.

const D2R = Math.PI / 180;

/** W3C DeviceOrientation(Z-X'-Y'') → 기기 y축의 세계 좌표 방향 → yaw/pitch(도) */
export function pointingAngles(alpha, beta) {
  const a = alpha * D2R, b = beta * D2R;
  const v = [-Math.sin(a) * Math.cos(b), Math.cos(a) * Math.cos(b), Math.sin(b)];
  return { yaw: Math.atan2(v[0], v[1]) / D2R, pitch: Math.asin(Math.max(-1, Math.min(1, v[2]))) / D2R };
}
const wrap180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

/** One Euro filter: 천천히 움직일 땐 떨림을 강하게, 빨리 움직일 땐 지연을 적게 */
class OneEuro {
  constructor({ minCutoff = 1.2, beta = 8, dCutoff = 1 } = {}) {
    Object.assign(this, { minCutoff, beta, dCutoff, x: null, dx: 0, t: null });
  }
  static alpha(cutoff, dt) { const r = 2 * Math.PI * cutoff * dt; return r / (r + 1); }
  filter(x, t) {
    if (this.x === null) { this.x = x; this.t = t; return x; }
    const dt = Math.max(1e-3, (t - this.t) / 1000);
    this.t = t;
    const dx = (x - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (dx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (x - this.x);
    return this.x;
  }
  reset() { this.x = null; this.dx = 0; }
}

export function createAim({ fovX = 40, aspect = 16 / 9 } = {}) {
  let fovY = fovX / aspect; // 세로 시야각 = 가로 시야각 / 그림 영역 비율
  let ref = null;
  let last = null;
  const fx = new OneEuro(), fy = new OneEuro();
  let listening = false;

  const onOrientation = (e) => {
    if (e.alpha === null || e.beta === null) return;
    last = pointingAngles(e.alpha, e.beta);
  };

  return {
    /** iOS 13+는 사용자 동작 안에서 권한을 받아야 한다 */
    async requestPermission() {
      const DOE = window.DeviceOrientationEvent;
      if (!DOE) return false;
      if (typeof DOE.requestPermission === 'function') {
        try {
          if ((await DOE.requestPermission()) !== 'granted') return false;
        } catch { return false; }
      }
      return true;
    },
    start() {
      if (listening) return;
      listening = true;
      addEventListener('deviceorientation', onOrientation);
    },
    stop() {
      listening = false;
      removeEventListener('deviceorientation', onOrientation);
    },
    /** 실제로 센서 값이 들어오는지 잠깐 기다려 본다 */
    async probe(ms = 1200) {
      this.start();
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        if (last) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return !!last;
    },
    calibrate() {
      if (!last) return false;
      ref = { ...last };
      fx.reset(); fy.reset();
      return true;
    },
    get calibrated() { return !!ref; },
    /** 그림 영역 비율(가로/세로)을 서버 설정에서 늦게 받았을 때 세로 시야각을 다시 맞춘다 */
    setAspect(a) { if (a > 0 && Number.isFinite(a)) fovY = fovX / a; },
    get aspect() { return fovX / fovY; },
    /** 현재 커서 (0~1, 범위 밖이면 가장자리에 붙음) */
    read(now = performance.now()) {
      if (!ref || !last) return null;
      const dx = wrap180(last.yaw - ref.yaw) / fovX;
      const dy = (last.pitch - ref.pitch) / fovY;
      const x = Math.min(1, Math.max(0, 0.5 + dx));
      const y = Math.min(1, Math.max(0, 0.5 - dy));
      return { x: fx.filter(x, now), y: fy.filter(y, now) };
    },
  };
}
