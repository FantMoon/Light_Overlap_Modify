// 자이로 입력 엔진 코어 (P1): devicemotion 회전 속도 적분 → 기기 자세(쿼터니언) → 조준 방향 → 그림 영역 좌표.
// DOM에 의존하지 않는다 (node 테스트에서 합성 데이터로 확인). 나침반(webkitCompassHeading, deviceorientation alpha)은 쓰지 않는다.
//
// 좌표계
//   기기: x = 화면 오른쪽, y = 화면 위쪽(폰 윗변), z = 화면에서 나오는 쪽 (W3C DeviceOrientation과 같음)
//   세계: z = 위(중력 반대). 수평 방향(yaw)의 기준은 시작할 때 정해질 뿐 의미가 없고, 보정에서 잡은 기준 방향 d0이 기준이 된다.
//   q: 기기 → 세계 회전 (v_world = q·v·q*)
//
// 조준 축 aimAxis (P3 AE-1): 'top' = 폰 윗변(기기 y축)이 가리키는 방향 (P1, aim.js와 같은 자세. gamma와 무관),
//   'back' = 뒷면 카메라 방향(기기 −z축, 사진 찍는 자세. 폰을 카메라 축으로 돌리는 것(roll)과 무관).
//   계산식은 같고 축만 다르다. 기준 방향 d0의 오른쪽 r·위쪽 u는 두 축 모두 세계 위쪽(중력 반대) 기준이다 (frameFrom).
//
// 흐름 (샘플 하나마다, pushMotion)
//   1. dt = event.timeStamp 차이. 0 이하이거나 maxDtMs를 넘으면 적분하지 않는다 (끊김).
//   2. ω = rotationRate (기기 x=beta, y=gamma, z=alpha) × 단위 − 바이어스
//   3. 중력 보정(Mahony): 측정한 '위'(부호 보정한 가속도) × 예측한 '위' 를 kp배 해서 ω에 더한다.
//      가속도 크기가 gravity ± dynamicTolerance를 벗어나면(손을 휘두르는 중) 하지 않는다. pitch·roll만 맞춰지고 yaw는 보정되지 않는다.
//   4. q ← normalize(q ⊗ exp(ω·dt/2))
//   5. d = q·(조준 축) → 탄젠트 사영 x = (d·r)/(d·d0), y = (d·u)/(d·d0) → px = cx + Kx·x, py = cy − Ky·y → One Euro 필터

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

/** server/config.js의 gyro와 같은 값 (test/gyro-core.test.js가 둘이 같은지 확인한다) */
export const GYRO_DEFAULTS = {
  sendHzAim: 30,
  sendHzDraw: 30,
  minMovePx: 0.5,
  heartbeatMs: 500,
  stopAfterMs: 100, // 정지 패킷 (P2 V-2, phone.js 전송 루프)
  oneEuro: { minCutoff: 1.2, beta: 0.03, dCutoff: 1.0 },
  kp: 1.0,
  gravity: 9.81,
  dynamicTolerance: 1.5,
  maxDtMs: 100,
  gapRecalibMs: 1000,
  still: { windowMs: 700, maxDevDegS: 0.6, maxBiasDegS: 3, maxAccStd: 0.15, tauMs: 500 },
  check: { durationMs: 1500, minHz: 30, gravityMin: 8.5, gravityMax: 11, maxNoiseDegS: 3, noiseWindowMs: 300 },
  calib: { defaultFovXDeg: 40, kRange: [0.3, 3], minAngleDeg: 5, tapAvgMs: 100 },
  behindDot: 0.05,
  lost: { range: [-0.25, 1.25], holdMs: 1500, quietAfterMs: 5 * 60 * 1000 },
  quality: { full: 1.0, quick: 0.5, lost: 0.3 },
  detect: { signWindowMs: 1000, signMinVotes: 10, signMaxWaitMs: 3000, signMaxRawOmega: 30, unitMinAngleDeg: 12, unitTapMinAngleDeg: 5, unitVotes: 3 },
};

// 단위 판별의 비율 구간: 적분 각도(deg/s로 가정) ÷ 실제 중력 방향 변화. deg/s면 ≈ 1, rad/s면 ≈ π/180 ≈ 0.0175
const UNIT_RATIO = { deg: [0.5, 2], rad: [0.008, 0.035] };
const UNIT_CHECKPOINT_MS = 100; // 움직임 구간 판별용 기록 간격
const UNIT_KEEP_MS = 2500;
const UNIT_MIN_AGE_MS = 500;
const CALM_ACC = 0.5; // m/s². 판별 끝점은 가속도 크기와 저역 통과값이 이만큼 안에 있어야 (손을 휘두르는 순간 제외)
const ACC_LP_MS = 100; // 가속도 저역 통과 시간 상수
const RAW_KEEP_MS = 30_000; // 디버그 '기록'으로 내려받는 원시 샘플 (최근 30초)
const LIN_ACC_MS = 150; // 선형 가속도(중력을 뺀 가속도 크기) 평균 시간 상수 (P3: 융합이 '걷는 중'을 알아챌 때 씀)

// ───────────────────────── 벡터·쿼터니언 ─────────────────────────

export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const vlen = (a) => Math.hypot(a[0], a[1], a[2]);
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const normalize = (a) => { const n = vlen(a); return n > 0 ? scale(a, 1 / n) : [0, 0, 0]; };
/** 두 벡터 사이 각도 (도) */
export const angleDeg = (a, b) => Math.atan2(vlen(cross(a, b)), dot(a, b)) * R2D;

// 쿼터니언 [w, x, y, z]
export const qmul = (a, b) => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
];
export const qconj = (q) => [q[0], -q[1], -q[2], -q[3]];
export const qlen = (q) => Math.hypot(q[0], q[1], q[2], q[3]);
export const qnormalize = (q) => { const n = qlen(q); return [q[0] / n, q[1] / n, q[2] / n, q[3] / n]; };
/** v를 q로 돌린다 (q·v·q*) */
export function qrot(q, v) {
  const u = [q[1], q[2], q[3]];
  const t = scale(cross(u, v), 2);
  return add(add(v, scale(t, q[0])), cross(u, t));
}
/** exp(h): h = 회전 벡터의 절반 (rad). 결과는 단위 쿼터니언 */
export function qexp(h) {
  const a = vlen(h);
  if (a < 1e-12) return qnormalize([1, h[0], h[1], h[2]]);
  const s = Math.sin(a) / a;
  return [Math.cos(a), h[0] * s, h[1] * s, h[2] * s];
}
export const qFromAxisAngle = (axis, rad) => qexp(scale(normalize(axis), rad / 2));
/** 회전 행렬(행 = 세계 x·y·z축을 기기 좌표로 나타낸 것) → 쿼터니언 */
export function qFromMatrix(m) {
  const tr = m[0][0] + m[1][1] + m[2][2];
  let w, x, y, z;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = s / 4; x = (m[2][1] - m[1][2]) / s; y = (m[0][2] - m[2][0]) / s; z = (m[1][0] - m[0][1]) / s;
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
    w = (m[2][1] - m[1][2]) / s; x = s / 4; y = (m[0][1] + m[1][0]) / s; z = (m[0][2] + m[2][0]) / s;
  } else if (m[1][1] > m[2][2]) {
    const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
    w = (m[0][2] - m[2][0]) / s; x = (m[0][1] + m[1][0]) / s; y = s / 4; z = (m[1][2] + m[2][1]) / s;
  } else {
    const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
    w = (m[1][0] - m[0][1]) / s; x = (m[0][2] + m[2][0]) / s; y = (m[1][2] + m[2][1]) / s; z = s / 4;
  }
  return qnormalize([w, x, y, z]);
}

/**
 * 기기 좌표의 '위'(중력 반대, 단위 벡터)만으로 정한 자세. yaw는 정할 수 없으므로 폰 윗변의 수평 성분을 세계 +y로 둔다.
 * 폰 윗변이 거의 수직이면 화면 뒤쪽(−z)의 수평 성분을 쓴다.
 */
export function qFromUp(up) {
  const U = normalize(up);
  let h = sub([0, 1, 0], scale(U, U[1]));
  if (vlen(h) < 0.2) h = sub([0, 0, -1], scale(U, -U[2]));
  const N = normalize(h);
  const E = normalize(cross(N, U));
  return qFromMatrix([E, N, U]);
}

/** deviceorientation beta·gamma(도) → 기기 좌표의 '위'. R = Rz(α)·Rx(β)·Ry(γ)의 셋째 행이라 alpha와 무관하다 */
export function upFromOrientation(beta, gamma) {
  const b = beta * D2R, g = gamma * D2R;
  return [-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)];
}

// ───────────────────────── 보정·사영 ─────────────────────────

/** 가로 시야각 fovXDeg로 그림 영역 가로 W를 덮을 때의 감도 (px / tan) */
export const defaultK = (W, fovXDeg) => (W / 2) / Math.tan((fovXDeg / 2) * D2R);

/** 조준 축 (기기 좌표, P3 AE-1): 'top' = 윗변 (0, 1, 0), 'back' = 뒷면 카메라 (0, 0, −1) */
export const AIM_AXES = { top: [0, 1, 0], back: [0, 0, -1] };

/**
 * 쥐는 자세 (P3 AE-2, 질문 Q1 답 (가) camMode가 자세를 정한다). 자세 규칙은 이 함수 하나에만 둔다.
 *   camMode 'auto' → 사진 자세 (뒷면 카메라가 벽을 향함, aimAxis 'back'): 등급 T1~T3와 FALLBACK 모두
 *   camMode 'off'  → P1 윗변 자세 (aimAxis 'top')
 *   예외: 엔진 'aim'(간단 모드)은 aim.js가 윗변 자세로만 계산하므로 언제나 'top'. 터치(T4)는 자세가 없다.
 * @param {'auto'|'off'} camMode
 * @param {'T1'|'T2'|'T3'|'T4'|null} [tier]
 * @param {string} [engine] 실제로 쓰는 엔진 ('fused'|'cam'|'gyro'|'aim'|'touch')
 * @returns {{ posture: 'back'|'top'|null, aimAxis: 'back'|'top'|null }}
 */
export function postureFor(camMode, tier = null, engine = null) {
  if (tier === 'T4' || engine === 'touch') return { posture: null, aimAxis: null };
  if (engine === 'aim') return { posture: 'top', aimAxis: 'top' };
  const axis = camMode === 'auto' ? 'back' : 'top';
  return { posture: axis, aimAxis: axis };
}

/**
 * 기준 방향 d0에 대한 오른쪽 r(수평)과 위쪽 u. 벽의 가로는 수평이라고 본다.
 * 세계 위쪽(z) 기준: u = z에서 d0 성분을 뺀 단위벡터, r = d0 × u (= d0 × z를 정규화한 것과 같다).
 * 그래서 폰을 조준 축으로 돌려도(roll) 오른쪽·위쪽이 바뀌지 않는다 (aimAxis 'top'·'back' 공통).
 */
export function frameFrom(d0) {
  let r = cross(d0, [0, 0, 1]);
  if (vlen(r) < 1e-3) r = [1, 0, 0]; // 거의 수직을 가리킴: 아무 수평축
  r = normalize(r);
  return { r, u: normalize(cross(r, d0)) };
}

/** 탄젠트 사영: 기준 방향에 수직인 평면 위의 (x, y). 뒤쪽(d·d0 ≤ behindDot)이면 null */
export function tangent(d, cal, behindDot = GYRO_DEFAULTS.behindDot) {
  const z = dot(d, cal.d0);
  if (!(z > behindDot)) return null;
  return { x: dot(d, cal.r) / z, y: dot(d, cal.u) / z };
}

/** 조준 방향 → 그림 영역 px. 뒤쪽이면 { outside: true } */
export function project(d, cal, behindDot) {
  const p = tangent(d, cal, behindDot);
  if (!p) return { outside: true };
  return { outside: false, x: p.x, y: p.y, px: cal.cx + cal.Kx * p.x, py: cal.cy - cal.Ky * p.y };
}

/** 빨리 시작: 중앙 1점. 감도는 기본 시야각으로 (가로·세로 같은 감도 = 정사각 화소) */
export function quickCalibration(d, { W, H, fovXDeg = GYRO_DEFAULTS.calib.defaultFovXDeg }) {
  const d0 = normalize(d);
  const K = defaultK(W, fovXDeg);
  return { d0, ...frameFrom(d0), cx: W / 2, cy: H / 2, Kx: K, Ky: K, mode: 'quick' };
}

/**
 * 2점 보정: 그림 영역 왼쪽 위(0,0)를 가리킨 방향 d1, 오른쪽 아래(W,H)를 가리킨 방향 d2.
 * 기준 방향 d0 = 두 방향의 이등분선, r은 수평. 두 점의 사영 좌표로 감도와 중심을 푼다:
 *   0 = cx + Kx·x1, W = cx + Kx·x2  →  Kx = W / (x2 − x1),  cx = −Kx·x1
 *   0 = cy − Ky·y1, H = cy − Ky·y2  →  Ky = H / (y1 − y2),  cy = Ky·y1
 * 두 점이 minAngleDeg보다 가깝거나, 순서가 맞지 않거나(왼쪽 위가 오른쪽 아래보다 오른쪽·아래), 감도가 기본값의 kRange 배를 벗어나면 ok: false.
 */
export function solveTwoPoint(d1, d2, { W, H, fovXDeg = GYRO_DEFAULTS.calib.defaultFovXDeg, kRange = GYRO_DEFAULTS.calib.kRange, minAngleDeg = GYRO_DEFAULTS.calib.minAngleDeg } = {}) {
  const a = normalize(d1), b = normalize(d2);
  const angle = angleDeg(a, b);
  if (!(angle >= minAngleDeg)) return { ok: false, reason: 'too-close', angle };
  const d0 = normalize(add(a, b));
  const { r, u } = frameFrom(d0);
  const cal0 = { d0, r, u };
  const p1 = tangent(a, cal0, 0), p2 = tangent(b, cal0, 0);
  if (!p1 || !p2 || !(p2.x - p1.x > 1e-6) || !(p1.y - p2.y > 1e-6)) return { ok: false, reason: 'order', angle };
  const Kx = W / (p2.x - p1.x), Ky = H / (p1.y - p2.y);
  const K0 = defaultK(W, fovXDeg);
  const res = { d0, r, u, cx: -Kx * p1.x, cy: Ky * p1.y, Kx, Ky, mode: '2pt', angle };
  const inRange = (k) => k / K0 >= kRange[0] && k / K0 <= kRange[1];
  if (!inRange(Kx) || !inRange(Ky)) return { ok: false, reason: 'k-range', ...res };
  return { ok: true, ...res };
}

// ───────────────────────── 필터·감지 ─────────────────────────

/** One Euro 필터 (t: ms). 천천히 움직일 땐 떨림을 강하게, 빨리 움직일 땐 지연을 적게 */
export class OneEuro {
  constructor({ minCutoff = 1.2, beta = 0.03, dCutoff = 1 } = {}) {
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
  reset() { this.x = null; this.dx = 0; this.t = null; }
}

/**
 * 어긋남 감지: 버튼을 안 누른 채 커서(정규화 좌표)가 range 밖에 holdMs 이상 머물면 lost.
 * 누르고 있거나 범위 안으로 돌아오면 처음부터 다시 센다.
 */
export function createLostDetector({ range = GYRO_DEFAULTS.lost.range, holdMs = GYRO_DEFAULTS.lost.holdMs } = {}) {
  let since = null;
  return {
    update(x, y, now, { pressed = false, outside = false } = {}) {
      const inside = !outside && x >= range[0] && x <= range[1] && y >= range[0] && y <= range[1];
      if (inside || pressed) { since = null; return { lost: false, lostFor: 0, out: !inside }; }
      if (since == null) since = now;
      const lostFor = now - since;
      return { lost: lostFor >= holdMs, lostFor, out: true };
    },
    reset() { since = null; },
  };
}

const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (v, k = 10) => Math.round(v * k) / k;

/** 회전 속도 벡터들의 표준편차 (평균에서 벗어난 크기의 RMS) */
function spread(vs) {
  const m = scale(vs.reduce(add, [0, 0, 0]), 1 / vs.length);
  return Math.sqrt(vs.reduce((acc, v) => acc + dot(sub(v, m), sub(v, m)), 0) / vs.length);
}

/**
 * 센서 점검 결과. samples = 점검 시간 동안의 원시 샘플 [{t(ms), r: [alpha,beta,gamma] | null, a: [x,y,z] | null}]
 * unit = 원시 회전 속도의 단위 ('deg' | 'rad' | 'unknown'). 'rad'일 때만 잡음을 °/s로 바꾼다.
 *  - 이벤트 도착률 ≥ minHz, rotationRate가 null이 아님, 중력 크기 gravityMin~gravityMax, 정지 잡음 < maxNoiseDegS
 *  - 잡음은 관객이 점검 중에 폰을 움직일 수 있으므로, 점검 시간 안에서 가장 조용한 noiseWindowMs 구간의 표준편차로 잰다.
 * @returns {{ hz, noiseDegS, gravity, unit, ok, failReason }}
 */
export function evaluateSensorCheck(samples, cfg = {}, unit = 'unknown') {
  const c = { ...GYRO_DEFAULTS.check, ...cfg };
  const n = samples.length;
  const res = { hz: 0, noiseDegS: null, gravity: null, unit, ok: false, failReason: null };
  if (n >= 2) {
    const span = samples[n - 1].t - samples[0].t;
    res.hz = span > 0 ? round(((n - 1) * 1000) / span) : 0;
  }
  const rr = samples.filter((s) => s.r);
  const g = samples.map((s) => (s.a ? vlen(s.a) : NaN)).filter(Number.isFinite);
  if (g.length) res.gravity = round(median(g), 100);
  if (rr.length >= 2) {
    let best = Infinity;
    for (let i = 0; i < rr.length; i++) {
      const win = [];
      for (let j = i; j < rr.length && rr[j].t - rr[i].t <= c.noiseWindowMs; j++) win.push(rr[j].r);
      if (win.length >= 5) best = Math.min(best, spread(win));
    }
    const k = unit === 'rad' ? R2D : 1; // 원시 값이 rad/s로 판별됐으면 °/s로 바꿔 비교 (모르면 표준대로 °/s)
    res.noiseDegS = round(k * (Number.isFinite(best) ? best : spread(rr.map((s) => s.r))), 100);
  }
  const fail =
    n < 2 ? 'no-events'
      : rr.length < n / 2 ? 'no-rotation-rate'
        : res.hz < c.minHz ? 'low-hz'
          : res.gravity == null || res.gravity < c.gravityMin || res.gravity > c.gravityMax ? 'bad-gravity'
            : res.noiseDegS == null || res.noiseDegS >= c.maxNoiseDegS ? 'noisy'
              : null;
  res.ok = !fail;
  res.failReason = fail;
  return res;
}

function mergeDeep(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) out[k] = mergeDeep(base[k], v);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

// ───────────────────────── 엔진 ─────────────────────────

/**
 * @param {object} [options] GYRO_DEFAULTS를 덮어쓸 값 + { W, H (그림 영역 px), log(msg), aimAxis ('top' 기본 | 'back') }
 */
export function createGyroCore(options = {}) {
  let o = mergeDeep(GYRO_DEFAULTS, options);
  let W = options.W ?? 1920, H = options.H ?? 800;
  const log = options.log || (() => {});
  let aimAxis = AIM_AXES[options.aimAxis] ? options.aimAxis : 'top';
  let fx = new OneEuro(o.oneEuro), fy = new OneEuro(o.oneEuro);
  let lostDet = createLostDetector(o.lost);

  // 원시 샘플 (디버그 기록·센서 점검용): 고리 버퍼
  const RAW_CAP = 4096;
  const raw = new Array(RAW_CAP);
  let rawNext = 0;

  const st = {
    q: [1, 0, 0, 0],
    ready: false, // 중력 부호를 정하고 자세를 처음 잡았는가
    count: 0, // 받은 devicemotion 수
    lastT: null,
    drawing: false,
    // 중력 부호
    sign: null, signSource: null, signT0: null, signSum: 0, signN: 0, signSumAny: 0, signNAny: 0,
    orient: null, // 최근 deviceorientation { beta, gamma, atCount }
    accLP: null,
    lastAcc: null,
    // 단위
    unit: 'deg', unitSource: 'default', unitVersion: 0, unitRatio: null, unitVote: null, unitVotes: 0,
    Qraw: [1, 0, 0, 0], cps: [], lastCpT: -Infinity,
    // 바이어스 (rad/s)
    bias: [0, 0, 0], stillWin: [], still: false,
    // 출력
    dirs: [], // 최근 조준 방향 [{t, d}]
    cal: null, calT: null, outside: false, px: null, py: null, fpx: null, fpy: null,
    lastGapAt: null, // gapRecalibMs보다 긴 끊김이 있었던 샘플 시각
    // 디버그 통계
    dtMean: null, dtJitter: 0, omegaDegS: 0, gravErrDeg: null, corrOn: false,
    linAcc: null, // 선형 가속도 크기 (m/s², LIN_ACC_MS 평균). 자세가 맞으면 가만히 있을 때 ≈ 0, 걷거나 폰을 옮기면 커진다
  };
  const unitScale = () => (st.unit === 'deg' ? D2R : 1);

  /** 중력 방향으로 자세를 (다시) 잡는다. acc를 주지 않으면 저역 통과한 가속도 */
  function initFromGravity(acc = st.accLP) {
    if (!acc || vlen(acc) < 1e-6 || st.sign == null) return false;
    st.q = qFromUp(scale(acc, st.sign));
    st.ready = true;
    st.dirs = [];
    return true;
  }

  function setSign(sign, source) {
    st.sign = sign;
    st.signSource = source;
    log(`[gyro] 중력 부호 ${sign > 0 ? '+' : '−'} (${source})`);
    initFromGravity();
  }

  /** 첫 1초: 가만히 있을 때의 가속도 방향과 deviceorientation이 말하는 '위'를 비교해 부호를 정한다 */
  function detectSign(t, rrv, accv) {
    const d = o.detect;
    if (st.signT0 == null) st.signT0 = t;
    const m = vlen(accv);
    const or = st.orient;
    if (m > 0 && or && st.count - or.atCount <= 12) {
      const v = dot(scale(accv, 1 / m), upFromOrientation(or.beta, or.gamma));
      const quiet = (!rrv || vlen(rrv) < d.signMaxRawOmega) && Math.abs(m - o.gravity) < o.dynamicTolerance;
      if (quiet) { st.signSum += v; st.signN++; } else { st.signSumAny += v; st.signNAny++; }
    }
    const el = t - st.signT0;
    if (el >= d.signWindowMs && st.signN >= d.signMinVotes) return setSign(st.signSum >= 0 ? 1 : -1, 'orientation');
    if (el >= d.signMaxWaitMs) {
      if (st.signN + st.signNAny >= d.signMinVotes) return setSign(st.signSum + st.signSumAny >= 0 ? 1 : -1, 'orientation');
      // 방향 센서 값이 없다: 겨누는 자세(폰 윗변이 벽 쪽, 화면이 위·사용자 쪽)에서 '위'는 기기 +z·+y 쪽이라고 보고 정한다
      // (사진 자세(aimAxis 'back', 윗변이 위, 화면이 사용자 쪽)에서도 '위'는 기기 +y 쪽이라 같은 규칙이 맞다)
      return setSign(st.accLP[1] + st.accLP[2] >= 0 ? 1 : -1, 'posture');
    }
  }

  const calm = (accv) => {
    const m = vlen(accv);
    return Math.abs(m - o.gravity) < CALM_ACC && vlen(sub(accv, st.accLP)) < CALM_ACC;
  };
  /** 기록점 c0 → c1 사이에 원시 적분(deg/s로 가정)이 예측하는 중력 방향 변화 (도) */
  function predictedDeg(c0, Q1) {
    const dq = qmul(qconj(c0.Q), Q1);
    return angleDeg(c0.g, qrot(qconj(dq), c0.g));
  }
  function classify(ratio) {
    for (const [unit, [lo, hi]] of Object.entries(UNIT_RATIO)) if (ratio >= lo && ratio <= hi) return unit;
    return null;
  }
  /** acc: 판별한 순간의 가속도 (판별 끝점은 손이 멈춘 순간이라 저역 통과값보다 지금 값이 정확하다) */
  function decideUnit(unit, how, ratio, acc) {
    st.unitSource = how;
    st.unitRatio = ratio;
    const changed = unit !== st.unit;
    log(`[gyro] rotationRate 단위 ${unit === 'deg' ? 'deg/s' : 'rad/s'} (${how}, 적분/중력 비율 ${ratio.toFixed(4)})${changed ? ' → 단위를 바꾸고 자세·보정을 다시 잡습니다' : ''}`);
    if (!changed) return;
    st.unit = unit;
    st.unitVersion++;
    st.bias = [0, 0, 0];
    st.stillWin = [];
    if (st.ready) initFromGravity(acc);
    clearCalibration(); // 예전 단위로 잡은 기준은 쓸 수 없다
  }
  /** 움직임 구간 판별: 100ms마다 기록점을 남기고, 0.5~2.5초 전 기록점과 비교한다 */
  function unitCheckpoint(t, accv) {
    st.lastCpT = t;
    const cp = { t, Q: st.Qraw, g: normalize(st.accLP), calm: calm(accv) };
    st.cps.push(cp);
    while (st.cps.length && t - st.cps[0].t > UNIT_KEEP_MS) st.cps.shift();
    if (!cp.calm || st.unitSource !== 'default') return;
    let best = null;
    for (const c of st.cps) {
      if (t - c.t < UNIT_MIN_AGE_MS || !c.calm) continue;
      const meas = angleDeg(c.g, cp.g);
      if (meas >= o.detect.unitMinAngleDeg && (!best || meas > best.meas)) best = { c, meas };
    }
    if (!best) return;
    const ratio = predictedDeg(best.c, cp.Q) / best.meas;
    const unit = classify(ratio);
    if (!unit) { st.unitVote = null; st.unitVotes = 0; return; }
    st.unitVotes = unit === st.unitVote ? st.unitVotes + 1 : 1;
    st.unitVote = unit;
    if (st.unitVotes >= o.detect.unitVotes) decideUnit(unit, 'motion', ratio, accv);
  }

  /** 정지 판단과 바이어스 갱신 (ws: 단위를 맞춘 원시 ω, rad/s) */
  function updateBias(t, dtMs, ws, accv) {
    const s = o.still;
    st.stillWin.push({ t, w: ws, am: accv ? vlen(accv) : NaN });
    while (st.stillWin.length && t - st.stillWin[0].t > s.windowMs) st.stillWin.shift();
    const win = st.stillWin;
    st.still = false;
    if (st.drawing || win.length < 5 || t - win[0].t < s.windowMs * 0.9) return;
    const mean = scale(win.reduce((a, e) => add(a, e.w), [0, 0, 0]), 1 / win.length);
    let maxDev = 0;
    for (const e of win) maxDev = Math.max(maxDev, vlen(sub(e.w, mean)));
    const ams = win.map((e) => e.am);
    if (!ams.every(Number.isFinite)) return;
    const am = ams.reduce((a, v) => a + v, 0) / ams.length;
    const accStd = Math.sqrt(ams.reduce((a, v) => a + (v - am) ** 2, 0) / ams.length);
    if (maxDev > s.maxDevDegS * D2R || vlen(mean) > s.maxBiasDegS * D2R || accStd > s.maxAccStd) return;
    st.still = true;
    st.bias = add(st.bias, scale(sub(mean, st.bias), Math.min(1, dtMs / s.tauMs)));
  }

  function updateOutput(t) {
    const d = qrot(st.q, AIM_AXES[aimAxis]);
    st.dirs.push({ t, d });
    const keep = Math.max(o.calib.tapAvgMs, 50) * 3;
    while (st.dirs.length && t - st.dirs[0].t > keep) st.dirs.shift();
    if (!st.cal) return;
    const p = project(d, st.cal, o.behindDot);
    st.outside = p.outside;
    if (p.outside) return; // 뒤쪽을 향함: 위치를 갱신하지 않는다
    st.px = p.px; st.py = p.py;
    st.fpx = fx.filter(p.px, t);
    st.fpy = fy.filter(p.py, t);
  }

  function clearCalibration() {
    st.cal = null;
    st.fpx = st.fpy = st.px = st.py = null;
    st.outside = false;
    fx.reset(); fy.reset();
    lostDet.reset();
  }

  const core = {
    /** devicemotion 하나: { t: event.timeStamp(ms), rr: rotationRate | null, acc: accelerationIncludingGravity | null } */
    pushMotion({ t, rr, acc }) {
      if (!Number.isFinite(t)) return;
      const rrv = rr && [rr.beta, rr.gamma, rr.alpha].every(Number.isFinite) ? [rr.beta, rr.gamma, rr.alpha] : null; // 기기 x, y, z
      const accv = acc && [acc.x, acc.y, acc.z].every(Number.isFinite) ? [acc.x, acc.y, acc.z] : null;
      st.count++;
      raw[rawNext] = { t, r: rrv && [rr.alpha, rr.beta, rr.gamma], a: accv };
      rawNext = (rawNext + 1) % RAW_CAP;

      const prevT = st.lastT;
      st.lastT = t;
      const dtMs = prevT == null ? null : t - prevT;
      const okDt = dtMs != null && dtMs > 0 && dtMs <= o.maxDtMs;
      if (dtMs != null && dtMs > o.gapRecalibMs) st.lastGapAt = t;
      if (okDt) {
        st.dtMean = st.dtMean == null ? dtMs : st.dtMean + 0.05 * (dtMs - st.dtMean);
        st.dtJitter += 0.05 * (Math.abs(dtMs - st.dtMean) - st.dtJitter);
      }
      if (accv) {
        st.lastAcc = accv;
        if (!st.accLP || !okDt) st.accLP = accv;
        else st.accLP = add(st.accLP, scale(sub(accv, st.accLP), dtMs / (ACC_LP_MS + dtMs)));
      }
      if (st.sign == null && accv) detectSign(t, rrv, accv);
      if (!okDt || !rrv) return; // 끊김이거나 회전 속도가 없으면 적분하지 않는다

      // 단위 판별용 원시 적분 (deg/s로 가정, 바이어스·중력 보정 없이)
      if (st.unitSource === 'default') {
        st.Qraw = qnormalize(qmul(st.Qraw, qexp(scale(rrv, (D2R * dtMs) / 2000))));
        if (accv && st.accLP && t - st.lastCpT >= UNIT_CHECKPOINT_MS) unitCheckpoint(t, accv);
      }
      const ws = scale(rrv, unitScale());
      updateBias(t, dtMs, ws, accv);
      if (!st.ready) return;

      const w = sub(ws, st.bias);
      st.omegaDegS = vlen(w) * R2D;
      // 자이로로 이번 샘플 시각의 자세를 먼저 예측하고, 같은 시각의 가속도와 비교해 보정한다
      // (보정 전 자세로 비교하면 움직이는 동안 한 샘플만큼 늦은 '위'와 비교하게 되어 오차가 쌓인다)
      let q = qmul(st.q, qexp(scale(w, dtMs / 2000)));
      st.corrOn = false;
      if (accv) {
        const m = vlen(accv);
        const a = scale(accv, st.sign / m); // 측정한 '위'
        const v = qrot(qconj(q), [0, 0, 1]); // 자세로 예측한 '위' (기기 좌표)
        st.gravErrDeg = angleDeg(a, v);
        if (Math.abs(m - o.gravity) <= o.dynamicTolerance) {
          q = qmul(q, qexp(scale(cross(a, v), (o.kp * dtMs) / 2000))); // ω에 kp·(a × v)를 더한 것과 같다
          st.corrOn = true;
        }
      }
      st.q = qnormalize(q);
      if (accv) {
        // 선형 가속도 = 측정 가속도(부호 보정) − 자세로 예측한 중력. 손목 회전·걷기·폰 옮기기 (P3 융합의 '걷는 중' 판단)
        const lin = vlen(sub(scale(accv, st.sign), scale(qrot(qconj(st.q), [0, 0, 1]), o.gravity)));
        st.linAcc = st.linAcc == null ? lin : st.linAcc + (lin - st.linAcc) * (dtMs / (LIN_ACC_MS + dtMs));
      }
      updateOutput(t);
    },
    /** deviceorientation (중력 부호 판별과 폴백에만 씀. alpha는 쓰지 않는다) */
    pushOrientation({ beta, gamma }) {
      if (Number.isFinite(beta) && Number.isFinite(gamma)) st.orient = { beta, gamma, atCount: st.count };
    },
    setDrawing(v) { st.drawing = !!v; },
    setPaintSize(w, h) { if (w > 0 && h > 0) { W = w; H = h; } },
    /** 서버 설정(/api/config의 gyro)이나 ?oe= 를 늦게 받았을 때 */
    configure(next = {}) {
      o = mergeDeep(o, next);
      fx = new OneEuro(o.oneEuro); fy = new OneEuro(o.oneEuro);
      lostDet = createLostDetector(o.lost);
      st.fpx = st.fpy = null;
    },
    get options() { return o; },

    /** 지금 조준 방향 (최근 tapAvgMs 평균, 세계 좌표 단위 벡터). 자세를 아직 못 잡았으면 null */
    captureDir() {
      if (!st.ready || !st.dirs.length) return null;
      const from = st.lastT - o.calib.tapAvgMs;
      const sum = st.dirs.filter((e) => e.t >= from).reduce((a, e) => add(a, e.d), [0, 0, 0]);
      return vlen(sum) > 0 ? normalize(sum) : st.dirs[st.dirs.length - 1].d;
    },
    get direction() { return st.ready ? qrot(st.q, AIM_AXES[aimAxis]) : null; },
    get aimAxis() { return aimAxis; },
    /** 지금 자세 (기기 → 세계 쿼터니언 [w, x, y, z]). 자세를 못 잡았으면 null (P3 융합이 벽 법선을 세계로 옮길 때) */
    get quat() { return st.ready ? [...st.q] : null; },
    /** 선형 가속도 크기 (m/s², 150ms 평균). 자세를 못 잡았으면 null */
    get linAcc() { return st.ready ? st.linAcc : null; },
    /** 조준 축을 바꾼다 (P3 AE-1). 방향이 달라지므로 보정을 지운다. 바뀌었으면 true */
    setAimAxis(axis) {
      if (!AIM_AXES[axis] || axis === aimAxis) return false;
      aimAxis = axis;
      st.dirs = [];
      clearCalibration();
      log(`[gyro] 조준 축 → ${axis === 'back' ? '뒷면 카메라' : '윗변'}`);
      return true;
    },
    setCalibration(cal) {
      clearCalibration();
      st.cal = cal;
      st.calT = st.lastT;
      st.lastGapAt = null;
      if (st.ready && st.lastT != null) updateOutput(st.lastT); // 바로 지금 위치부터
    },
    clearCalibration,
    get calibration() { return st.cal; },
    /** 보정 두 탭 사이 단위 판별: 첫 탭에서 기록점을 받고, 둘째 탭에서 비교한다 */
    unitCheckpoint() {
      return st.accLP ? { t: st.lastT, Q: st.Qraw, g: normalize(st.accLP), unitVersion: st.unitVersion } : null;
    },
    unitCompare(cp) {
      if (!cp || !st.accLP || st.unitSource !== 'default') return null;
      const meas = angleDeg(cp.g, normalize(st.accLP));
      if (meas < o.detect.unitTapMinAngleDeg) return { decided: false, meas };
      const ratio = predictedDeg(cp, st.Qraw) / meas;
      const unit = classify(ratio);
      if (unit) decideUnit(unit, 'calib', ratio, st.lastAcc);
      return { decided: !!unit, meas, ratio, unit: st.unit };
    },
    /**
     * 지금 커서. now = 부르는 쪽 시계(ms, 어긋남 감지용).
     * x, y = 0~1로 자른 그림 영역 좌표, rawX/rawY = 자르기 전, lost = 버튼을 안 누른 채 범위 밖에 holdMs 이상
     */
    read(now) {
      const calibrated = !!st.cal;
      if (!calibrated || st.fpx == null) return { calibrated, x: null, y: null, outside: st.outside, lost: false, lostFor: 0, out: false };
      const nx = st.fpx / W, ny = st.fpy / H;
      const lost = lostDet.update(nx, ny, now, { pressed: st.drawing, outside: st.outside });
      return {
        calibrated,
        mode: st.cal.mode,
        x: Math.min(1, Math.max(0, nx)),
        y: Math.min(1, Math.max(0, ny)),
        rawX: nx,
        rawY: ny,
        outside: st.outside,
        out: lost.out, // 지금 어긋남 범위 밖인가 (pointer.q = 0.3)
        lost: lost.lost,
        lostFor: lost.lostFor,
      };
    },
    /** 원시 샘플 수 (센서 점검 구간 표시용) */
    get count() { return st.count; },
    /** 최근 sinceMs 동안의 원시 샘플 (시각 순) */
    rawSamples(sinceMs = RAW_KEEP_MS) {
      const out = [];
      for (let i = 0; i < RAW_CAP; i++) {
        const e = raw[(rawNext + i) % RAW_CAP];
        if (e && st.lastT - e.t <= sinceMs) out.push(e);
      }
      return out;
    },
    /** 디버그 오버레이·입력 기록용 상태 */
    get stats() {
      return {
        ready: st.ready,
        count: st.count,
        sign: st.sign,
        signSource: st.signSource,
        unit: st.unit,
        unitSource: st.unitSource,
        unitVersion: st.unitVersion,
        unitRatio: st.unitRatio,
        hz: st.dtMean ? 1000 / st.dtMean : 0,
        dtJitterMs: st.dtJitter,
        omegaDegS: st.omegaDegS,
        biasDegS: scale(st.bias, R2D),
        gravErrDeg: st.gravErrDeg,
        gravityCorrection: st.corrOn,
        linAcc: st.linAcc,
        still: st.still,
        drawing: st.drawing,
        lastT: st.lastT,
        aimAxis,
        // 보정 뒤에 gapRecalibMs보다 긴 끊김(화면 꺼짐 등)이 있었는가
        gapSinceCalib: st.cal != null && st.lastGapAt != null,
      };
    },
    // 테스트용: 자세를 직접 정한다 (부호를 모르면 +로)
    _setOrientation(q) {
      st.q = qnormalize(q);
      if (st.sign == null) { st.sign = 1; st.signSource = 'test'; }
      st.ready = true;
    },
    get _q() { return st.q; },
  };
  return core;
}
