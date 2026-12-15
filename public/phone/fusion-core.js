// 자이로 + 카메라 융합 코어 (P3 AF). DOM에 의존하지 않는다 — Node 시험(test/fusion.test.js)이 같은 코드를 쓴다.
//
// 시간 (AF-1): 모든 계산은 폰 단조 시계(performance.now() ms). devicemotion event.timeStamp, 카메라 tCaptureLocal과 같은 기준.
//   서버 시계는 보낼 때만 쓴다 (phone.js).
//
// 출력 p(t) = G(t) + o   (그림 영역 px)
//   G(t) = (Kx·gx(t), −Ky·gy(t)): 자이로 조준 방향 d(t)의 탄젠트 좌표. 기준 d0·r·u는 첫 카메라 결과의 촬영 시각에 정한다 (AF-4)
//   기준 방향 d0 = 벽의 법선 (지시서는 '촬영 시각의 조준 방향'. 보고서 5항): 카메라 호모그래피와 가정한 초점 거리로 벽 법선을
//     카메라 좌표에서 구하고, 촬영 시각의 자이로 자세로 세계 좌표로 옮겨 수평으로 눕힌다(벽은 수직). 이 기준이면 폰이 한자리에서
//     돌 때 탄젠트 좌표와 그림 영역 좌표가 정확히 1차 관계라서, 비스듬히 서 있거나 화면 끝을 겨눠도 K·g + o가 맞는다
//     (조준 방향을 기준으로 하면 7° 기울어진 것만으로 그리는 동안 오차 p95 18px — 합성). 감도 K 초기값 = 벽까지 거리(무대 px).
//     호모그래피나 자세가 없으면 지시서대로 d0 = 조준 방향, K = |J 열|·f.
//   자이로의 수평 방향(yaw)은 천천히 흐르므로, 결과마다 벽 법선을 다시 재서 걸러 두고 기준과 headingDeg보다 벌어지면 기준을 옮긴다.
//     옮길 때 지금 자세의 p가 그대로이게 o를 같이 옮긴다 (선형화 지점만 바뀌고 출력은 튀지 않는다).
//   o    = 카메라 보정값 (px). 카메라 결과마다 r = Pcam − G(tc)를 재서 고친다 (AF-5)
//   손 움직임(빠름)은 자이로가, 자이로가 모르는 것(바이어스 흐름·폰 위치 이동·감도 오차)은 카메라가 맡는다.
//
// o를 고치는 방법 (AF-5, 지시서와 다른 점은 보고서 5항):
//   지시서의 1차 갱신 o ← o + α(r − o)는 자이로 바이어스 흐름(1°/s ≈ 초당 30px 넘게 꾸준히 밀림)을 늘 한 걸음 늦게 따라가고
//   (합성 60초 p95 ≈ 16px), 걸어서 자리를 옮기면 수백 px 늦는다. 그래서 축마다 o와 그 변화 속도 v를 함께 추정하는
//   칼만 필터(등속 모형)로 바꿨다. 가속 잡음 accNoise는 q = 1, 12Hz에서 정상상태 위치 게인이 지시서의 α ≈ 0.3이 되게 골랐고,
//   측정 잡음은 (measSigmaPx / q)²라서 q가 낮으면 게인도 낮아진다 (지시서의 α × q와 같은 뜻).
//   걷는 중(자이로 코어의 선형 가속도가 moveAcc를 넘음)에는 accNoiseMoving으로 게인을 올리고 부드럽게 하기도 짧게(smoothMovingMs).
//   화면의 o는 목표 o를 smoothMs로 따라가되, 속도 v만큼은 미리 옮겨서(외삽) 흐름 때문에 늦지 않는다. 튀는 보정만 부드러워진다.
//
// 튀는 값: |r − o 예측| > 그림 가로 × outlierFrac이면 버린다. 버린 값이 relockCount번 연속이고 서로 가까우면(같은 새 자리)
//   o = r로 즉시 다시 맞춘다 (relock). 무작위로 튀는 값은 서로 멀어서 relock하지 않는다.
// 그리는 중: 화면 o의 변화 속도 ≤ 그림 가로 × maxCorrDrawFrac (초당). relock은 제한 없이 즉시 (부르는 쪽이 획을 끝낸다).
//
// 감도 (AF-7, 지시서와 다른 점은 보고서 5항): K = ρ × 벽까지 거리. 거리는 카메라 결과마다 호모그래피로 재서 거르므로
//   걸어서 가까워지거나 멀어지면 K가 바로 따라간다. ρ(가정한 시야각의 오차, 기기마다 정해진 값)는 최근 k.window개 결과(창)의
//   P = ρ·(거리·g) + a + b·t 최소제곱(= 창 안 모든 두 결과 사이의 ΔP = K·Δg + b·Δt, b·t가 바이어스 흐름을 흡수)을
//   칼만 필터로 모아서 배운다: 처음에는 빨리, 쌓이면 천천히. 폰이 옮겨지는 중(가속도계)이면 창을 비운다.
//   K가 바뀌면 그 자세에서 p가 그대로이게 o를 옮기고, 눈에 띄게 바뀌었으면 창의 결과로 o 필터를 새 K로 다시 돌린다.
// 지연 추정 (AF-6): 최근 lag.windowMs의 결과로 L = 0~lag.maxMs (lag.stepMs 간격)마다 Pcam(도착) − G(도착 − L)의 분산,
//   가장 작은 L을 지수 평균. 촬영 시각(tCaptureLocal)이 있으면 그것을 쓰고(lagSource 'capture') 추정값은 검증용.
// 상태 (AG-1): SEARCH(첫 결과 전) → LOCKED(마지막 결과 ≤ lockedMs) / COAST(≤ coastMs) / HOLD(≤ holdMs) / FALLBACK
//   (그보다 오래 또는 처리 속도 미달). FALLBACK은 자이로 단독: 가운데 1점(recenter)으로 다시 맞추고, 카메라는 retryMs마다 시도.
import { frameFrom, dot, cross, normalize, vlen, qrot, defaultK, OneEuro, GYRO_DEFAULTS } from './gyro-core.js';

const D2R = Math.PI / 180;

/** server/config.js의 fusion과 같은 값 (test/fusion.test.js가 둘이 같은지 확인한다) */
export const FUSION_DEFAULTS = {
  camHz: 12, // T1(융합)에서 카메라 처리 상한 (AF-8)
  minQ: 0.5, // 첫 결과(초기화)에 필요한 카메라 q
  outlierFrac: 0.08,
  relockCount: 3,
  measSigmaPx: 3, // q = 1일 때 카메라 조준점 잡음 (그림 영역 px)
  accNoise: 9, // o의 가속 잡음 (px/s², 서 있을 때). q = 1·12Hz에서 정상상태 위치 게인 ≈ 0.3 (지시서 α)
  accNoiseMoving: 500, // 걷는 중
  moveAcc: 0.35, // 선형 가속도(m/s², 150ms 평균)가 이보다 크면 걷는 중
  moveHoldMs: 600, // 마지막으로 넘은 뒤 이만큼은 걷는 중으로 본다
  moveNis: 4, // 카메라가 예측과 계속 어긋남(정규화한 잔차 제곱의 지수 평균 > 이 값)도 걷는 중으로 본다. 0이면 끔
  nisEma: 0.3,
  nisMax: 10,
  huber: 3, // 정규화한 잔차가 이 배수(σ)를 넘으면 그 결과의 무게를 줄인다. 0이면 끔
  smoothMs: 120,
  smoothMovingMs: 30,
  maxCorrDrawFrac: 0.04,
  maxVelFrac: 1, // o 변화 속도 상한 (초당 그림 가로 × 이 값). 터무니없는 외삽 방지
  oneEuro: null, // 출력 p에 One Euro (그림 영역 px). null이면 안 씀
  heading: { gain: 0.1, maxDeg: 0.5 }, // 벽 법선 방향(자이로 yaw 흐름) 거르기 게인과, 기준을 옮기는 차이
  lag: { defaultMs: 60, maxMs: 200, stepMs: 10, windowMs: 3000, ema: 0.3, minMotionPx: 60, minResults: 8 },
  k: { window: 30, minRows: 8, minDg: 0.01, range: [0.5, 2], maxStep: 0.1, rhoSigma: 0.3, rhoQ: 0.0005, refilterFrac: 0.003, distGain: 0.1, distGainMoving: 0.5 },
  states: { lockedMs: 300, coastMs: 1500, holdMs: 10000, retryMs: 2000 },
  q: { coast: 0.7, fallback: 0.5 },
  slowMs: 100, // 처리 ms 중앙값(최근 10개)이 이보다 크면 FALLBACK ('slow')
  gyroKeepMs: 2000, // 자이로 방향 기록 (AF-2)
  // 기기 등급 (AH, capability.js)
  tierMaxMs: 100,
  tierFrames: 10,
  tierWaitMs: 2000,
  aimstateMs: 1000, // 폰 → 서버 상태 요약 간격 (AI)
};

function mergeDeep(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) out[k] = mergeDeep(base[k], v);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * 호모그래피(무대 px → 영상 px)와 초점 거리 f로 벽 평면을 카메라 좌표(x 오른쪽, y 아래, z 앞)에서 구한다.
 * H ∝ Kf·[r1 r2 t] (r1·r2 = 무대 가로·세로 축, t = 무대 원점, 단위 무대 px) → n = r1 × r2 (벽 안쪽), 거리 = n·t.
 * @returns {{ n: number[], dist: number } | null}
 */
export function wallFromHomography(Hm, w, h, f) {
  if (!Hm || Hm.length !== 9 || !(f > 0)) return null;
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  const col = (j) => [(Hm[j] - cx * Hm[6 + j]) / f, (Hm[3 + j] - cy * Hm[6 + j]) / f, Hm[6 + j]];
  const m1 = col(0), m2 = col(1), m3 = col(2);
  let lam = Math.sqrt(vlen(m1) * vlen(m2));
  if (!(lam > 0)) return null;
  if (m3[2] / lam < 0) lam = -lam; // 무대 원점이 카메라 앞에 있게
  const r1 = normalize(m1.map((v) => v / lam));
  const r2raw = m2.map((v) => v / lam);
  const r2 = normalize(r2raw.map((v, i) => v - dot(r1, r2raw) * r1[i]));
  const n = cross(r1, r2);
  const t = m3.map((v) => v / lam);
  const dist = dot(n, t);
  return dist > 0 ? { n, dist } : null;
}
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);

// ── 칼만 필터 한 축: 상태 [o, v], 공분산 [P00, P01, P11] (단위 px, px/s) ──
function kfNew(o, sigma, v = 0, sigmaV = 100) { return { x: [o, v], P: [sigma * sigma, 0, sigmaV * sigmaV] }; }
function kfPredicted(k, dt, qa) {
  const [o, v] = k.x, [p0, p1, p2] = k.P;
  return {
    x: [o + v * dt, v],
    P: [p0 + 2 * dt * p1 + dt * dt * p2 + (qa * dt ** 3) / 3, p1 + dt * p2 + (qa * dt * dt) / 2, p2 + qa * dt],
  };
}
function kfUpdate(k, z, R) {
  const [p0, p1, p2] = k.P;
  const S = p0 + R, k0 = p0 / S, k1 = p1 / S, e = z - k.x[0];
  k.x = [k.x[0] + k0 * e, k.x[1] + k1 * e];
  k.P = [(1 - k0) * p0, (1 - k0) * p1, p2 - k1 * p1];
}

/**
 * 정상상태 위치 게인 (o 필터가 카메라 결과 하나에 얼마나 따라가나: 지시서의 α와 같은 뜻). 문서·시험용.
 * @param {{ accNoise: number, measSigmaPx: number, hz: number, q?: number }} o
 */
export function steadyGain({ accNoise, measSigmaPx, hz, q = 1 }) {
  const k = kfNew(0, measSigmaPx), R = (measSigmaPx / Math.max(0.1, q)) ** 2;
  let g = 0;
  for (let i = 0; i < 500; i++) {
    const p = kfPredicted(k, 1 / hz, accNoise ** 2);
    k.x = p.x; k.P = p.P;
    g = k.P[0] / (k.P[0] + R);
    kfUpdate(k, 0, R);
  }
  return g;
}

/**
 * @param {object} o
 * @param {number} o.W, o.H 그림 영역 px
 * @param {object} [o.cfg] FUSION_DEFAULTS 덮어쓰기 (server config.fusion)
 * @param {number} [o.fovDeg] 카메라 가로 시야각 (도): ?debug=cam '시야각 측정' 저장값, 없으면 config.cam.hfovDeg
 * @param {number} [o.gyroFovXDeg] 카메라 없이 가운데 1점으로 시작할 때의 감도 (P1 빨리 시작과 같은 기본 시야각)
 * @param {(ev: object) => void} [o.onEvent] { type: 'init'|'relock'|'state'|'recenter'|'k', ... }
 * @param {(msg: string) => void} [o.log]
 */
export function createFusionCore({ W = 1920, H = 800, cfg = {}, fovDeg = 50, gyroFovXDeg = GYRO_DEFAULTS.calib.defaultFovXDeg, onEvent = () => {}, log = () => {} } = {}) {
  const c = mergeDeep(FUSION_DEFAULTS, cfg);
  const S = c.states;
  const gate = () => W * c.outlierFrac;

  // 자이로 방향 기록 (AF-2): 최근 gyroKeepMs. 방향을 두고 탄젠트는 그때그때 계산한다 (기준을 나중에 정해도 되게)
  const gyro = []; // { t, d: [x,y,z], q: [w,x,y,z] | null }
  let lastMoveAt = -Infinity, lastAccMoveAt = -Infinity, nisF = 1; // 걷는 중 (가속도계 또는 잔차), 가속도계만

  // 기준·감도
  let frame = null; // { d0, r, u }
  let kx = null, ky = null, kInit = null, kFromCam = false;
  // 벽 법선 기준일 때 K = ρ × 벽까지 거리: 거리(distF)는 결과마다 호모그래피에서 재서 걸러 두고(걸어가면 바로 따라감),
  // ρ는 가정한 초점 거리의 오차(실제 f / 가정 f)라서 최소제곱으로 천천히 배운다
  let distF = null;
  let headingF = null, frameHeading = null, headingN = 0, wallAnchored = false, reanchors = 0; // 벽 법선 방향 (거른 값, 지금 기준, 거른 개수)
  // o (칼만 두 축) — x: 그림 가로, y: 그림 세로
  let kfx = null, kfy = null, tU = null; // tU = 마지막으로 고친 시각 (촬영 시각)
  let od = null, tRead = null; // 화면 o (부드럽게 한 값)과 마지막 read 시각
  const corr = [0, 0]; // 화면에 보인 보정의 누적 (px): 기준·K를 바꿀 때 p가 그대로이게 o를 옮긴 것은 빼고, 따라간 움직임만
  let jumpPending = false; // relock·다시 맞춤: 화면 o를 바로 옮긴다
  const oe = c.oneEuro ? [new OneEuro(c.oneEuro), new OneEuro(c.oneEuro)] : null;
  let drawing = false;

  // 상태
  let t0 = null; // 시작 (start 또는 첫 샘플)
  let lastAcceptArrive = -Infinity, lastQ = 0, recentered = false;
  let state = 'SEARCH', stateSince = null, lastTick = null;
  const stateMs = { search: 0, locked: 0, coast: 0, hold: 0, fallback: 0 };
  let slow = false;
  const msWin = [];
  // 카메라 처리 간격 (AF-8)
  let credit = 1, lastDueT = null, lastRetry = -Infinity, reacquireUntil = -Infinity;
  const resultTimes = []; // 최근 결과 도착 (camHz 실측)
  let firstResultAt = null, lastResultAt = null;
  // 통계
  let results = 0, accepted = 0, outliers = 0, relocks = 0, recenters = 0;
  let streak = []; // 연속으로 버린 값 { r, tc, tArrive, q }
  let lastResidual = null; // 마지막 결과의 Pcam − p(tc) (px) — 디버그
  // 지연
  let lagCap = null; // 촬영 시각이 있는 결과의 (도착 − 촬영) 지수 평균
  let lagEst = null; // 분산 최소로 추정한 값
  let capSeen = false;
  const lagRows = []; // { t, rs: Float64Array }
  const nL = Math.floor(c.lag.maxMs / c.lag.stepMs) + 1;

  const emit = (ev) => { try { onEvent(ev); } catch (e) { log(`[fusion] onEvent 오류: ${e.message}`); } };

  // ── 자이로 기록 ──
  function dirAt(t) {
    const n = gyro.length;
    if (!n || !Number.isFinite(t)) return null;
    const last = gyro[n - 1];
    if (t >= last.t) {
      // 마지막 샘플 뒤: 최근 두 샘플로 50ms까지만 외삽 (read가 샘플 사이에 불려도 늦지 않게)
      if (n < 2 || t - last.t > 50) return last.d;
      const p = gyro[n - 2], k = (t - last.t) / Math.max(1e-3, last.t - p.t);
      return normalize([last.d[0] + (last.d[0] - p.d[0]) * k, last.d[1] + (last.d[1] - p.d[1]) * k, last.d[2] + (last.d[2] - p.d[2]) * k]);
    }
    if (t < gyro[0].t) return null; // 기록보다 오래 전
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (gyro[m].t <= t) lo = m; else hi = m; }
    const a = gyro[lo], b = gyro[hi], k = (t - a.t) / Math.max(1e-6, b.t - a.t);
    return normalize([a.d[0] + (b.d[0] - a.d[0]) * k, a.d[1] + (b.d[1] - a.d[1]) * k, a.d[2] + (b.d[2] - a.d[2]) * k]);
  }
  /** t 시각의 자세 (가까운 두 샘플 사이 선형 보간 후 정규화). 없으면 null */
  function quatAt(t) {
    const n = gyro.length;
    if (!n || !gyro[n - 1].q) return null;
    if (t >= gyro[n - 1].t) return gyro[n - 1].q;
    if (t < gyro[0].t) return null;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (gyro[m].t <= t) lo = m; else hi = m; }
    const a = gyro[lo].q, b0 = gyro[hi].q;
    if (!a || !b0) return a || b0;
    const sgn = a[0] * b0[0] + a[1] * b0[1] + a[2] * b0[2] + a[3] * b0[3] < 0 ? -1 : 1;
    const k = (t - gyro[lo].t) / Math.max(1e-6, gyro[hi].t - gyro[lo].t);
    const q = a.map((v, i) => v + (sgn * b0[i] - v) * k);
    const l = Math.hypot(...q);
    return q.map((v) => v / l);
  }
  /**
   * 카메라 결과 하나로 벽 법선의 세계 수평 방향(라디안)과 거리(무대 px). 카메라 좌표 → 기기 (x, −y, −z) → 세계 (촬영 시각 자세)
   */
  function wallOf(res, tc) {
    const q = quatAt(tc);
    if (!q || !res.homography || !(res.w > 0)) return null;
    // 초점 거리: 가정한 시야각 f0. 방향은 배운 ρ로 고친 f로 잰다. 거리는 f0로 잰다 (K = ρ × 거리라서)
    const f0 = res.w / 2 / Math.tan((fovDeg / 2) * D2R);
    const f = distF != null ? f0 * Math.sqrt(rho.x * rho.y) : f0;
    const wl = wallFromHomography(res.homography, res.w, res.h, f);
    if (!wl) return null;
    const nw = qrot(q, [wl.n[0], -wl.n[1], -wl.n[2]]);
    if (Math.hypot(nw[0], nw[1]) < 0.5) return null; // 벽이 수직이 아닌 것처럼 보임 (잘못 잰 값)
    const dist = f === f0 ? wl.dist : wallFromHomography(res.homography, res.w, res.h, f0)?.dist;
    if (!(dist > 0)) return null;
    return { heading: Math.atan2(nw[1], nw[0]), dist };
  }
  const dirOfHeading = (h) => [Math.cos(h), Math.sin(h), 0];
  /** 기준을 벽 법선 방향 h로 옮긴다. 지금 자세(dNow)의 p가 그대로이게 o를 같이 옮긴다 */
  function reanchor(h, dNow) {
    const gOld = tangentOf(dNow);
    frame = { d0: dirOfHeading(h), ...frameFrom(dirOfHeading(h)) };
    frameHeading = h;
    const gNew = tangentOf(dNow);
    if (!gOld || !gNew) return;
    const Go = Gof(gOld), Gn = Gof(gNew);
    const dox = Go[0] - Gn[0], doy = Go[1] - Gn[1];
    kfx.x[0] += dox; kfy.x[0] += doy;
    if (od) od = [od[0] + dox, od[1] + doy];
    reanchors++;
  }
  /** 탄젠트 좌표 (기준 frame). 뒤쪽이면 null */
  function tangentOf(d) {
    if (!d || !frame) return null;
    const z = dot(d, frame.d0);
    if (!(z > GYRO_DEFAULTS.behindDot)) return null;
    return { x: dot(d, frame.r) / z, y: dot(d, frame.u) / z };
  }
  const Gof = (g) => [kx * g.x, -ky * g.y];
  const movingAt = (t) => t - lastMoveAt <= c.moveHoldMs;
  const qaAt = (t) => (movingAt(t) ? c.accNoiseMoving : c.accNoise) ** 2;
  const lagNow = () => (capSeen && lagCap != null ? lagCap : lagEst ?? c.lag.defaultMs);

  // ── o ──
  /** o를 새로 (keepV: relock — 흐름 속도는 자세가 뛰어도 그대로일 것이라 두고, 불확실성만 조금 키운다) */
  function resetO(o, t, keepV = false) {
    const vx = keepV && kfx ? kfx.x[1] : 0, vy = keepV && kfy ? kfy.x[1] : 0, sv = keepV ? 30 : 100;
    kfx = kfNew(o[0], c.measSigmaPx, vx, sv);
    kfy = kfNew(o[1], c.measSigmaPx, vy, sv);
    tU = t;
    jumpPending = true;
  }
  /** t 시각의 목표 o (마지막 갱신에서 v로 외삽. coastMs가 넘으면 더 외삽하지 않는다) */
  function targetO(t) {
    const dt = clamp(t - tU, 0, S.coastMs) / 1000;
    return [kfx.x[0] + kfx.x[1] * dt, kfy.x[0] + kfy.x[1] * dt];
  }
  function velO(t) { return t - tU <= S.coastMs ? [kfx.x[1], kfy.x[1]] : [0, 0]; }
  /** 화면 o를 now까지 움직인다 (부드럽게 + 그리는 중 속도 제한) */
  function advanceDisplay(now) {
    const target = targetO(now);
    if (od == null || jumpPending || tRead == null) { od = target; jumpPending = false; tRead = now; if (oe) { oe[0].reset(); oe[1].reset(); } return; }
    const dt = (now - tRead) / 1000;
    tRead = now;
    if (!(dt > 0)) return;
    const v = velO(now);
    let nx = od[0] + v[0] * dt, ny = od[1] + v[1] * dt;
    const tau = movingAt(now) ? c.smoothMovingMs : c.smoothMs;
    const a = 1 - Math.exp((-dt * 1000) / tau);
    nx += (target[0] - nx) * a;
    ny += (target[1] - ny) * a;
    if (drawing) {
      const lim = W * c.maxCorrDrawFrac * dt, dx = nx - od[0], dy = ny - od[1], len = Math.hypot(dx, dy);
      if (len > lim) { nx = od[0] + (dx * lim) / len; ny = od[1] + (dy * lim) / len; }
    }
    corr[0] += nx - od[0]; corr[1] += ny - od[1];
    od = [nx, ny];
  }
  /** K가 바뀌었다: 탄젠트 g에서의 p가 그대로이게 o를 옮긴다 */
  function shiftForK(nkx, nky, g) {
    const dox = (kx - nkx) * g.x, doy = -(ky - nky) * g.y;
    kfx.x[0] += dox; kfy.x[0] += doy;
    if (od) od = [od[0] + dox, od[1] + doy];
    kx = nkx; ky = nky;
  }

  // ── 감도 학습 ──
  // K = ρ × 기준값. 기준값 = 벽까지 거리 distF (벽 법선 기준, 결과마다 호모그래피로 잰다) 또는 초기 K (조준 방향 기준).
  // ρ는 가정한 초점 거리(시야각)의 오차라서 기기마다 정해진 값: 축마다 칼만 필터(값, 분산)로 배운다 — 처음에는 빨리, 데이터가
  // 쌓이면 천천히 (걷는 동안의 흔들린 창 몇 개가 ρ를 끌고 가지 못하게).
  /**
   * 최근 k.window개 결과(창)로 최소제곱. o가 창 안에서 시간에 대해 1차라고 보고
   *   Px = ρx·(sx·gx) + a + b·t,   −Py = ρy·(sy·gy) + a' + b'·t   (s = 그 결과 때의 기준값: 창 안에서 거리가 바뀌어도 맞게)
   * (= 창 안 아무 두 결과 사이의 ΔP = K·Δg + b·Δt를 한꺼번에 푼 것. 이웃한 두 결과만 쓰면 Δg가 작아 K가 몇 % 흔들린다).
   * b·t가 바이어스 흐름을 흡수한다. g는 맞출 때의 기준으로 다시 계산한다 (방향 d를 둔다) → 기준을 옮겨도 창이 그대로 쓸모 있다.
   * 창의 g 흩어짐(표준편차, 탄젠트)이 k.minDg보다 작으면(거의 안 움직임) null.
   * @returns {{ est: number, se: number } | null}
   */
  const kRows = []; // { tc, d, P, qa, R, base }
  const kHat = { x: null, y: null }; // 마지막 최소제곱 값과 표준오차 (디버그)
  const rho = { x: 1, y: 1 }, rhoP = { x: 0, y: 0 };
  function fitAxis(rows, base) {
    const n = rows.length;
    let mg = 0, mt = 0, mp = 0;
    for (const r of rows) { mg += r.g; mt += r.t; mp += r.p; }
    mg /= n; mt /= n; mp /= n;
    let Sgg = 0, Sgt = 0, Stt = 0, SgP = 0, StP = 0;
    for (const r of rows) {
      const g = r.g - mg, t = r.t - mt, p = r.p - mp;
      Sgg += g * g; Sgt += g * t; Stt += t * t; SgP += g * p; StP += t * p;
    }
    if (!(Math.sqrt(Sgg / n) / base >= c.k.minDg)) return null;
    const det = Sgg * Stt - Sgt * Sgt;
    const full = Stt > 0 && Math.abs(det) > 1e-9 * Sgg * Stt;
    const est = full ? (SgP * Stt - StP * Sgt) / det : SgP / Sgg;
    const B = full ? (StP * Sgg - SgP * Sgt) / det : 0;
    if (!(est > 0) || !Number.isFinite(est)) return null;
    let rss = 0;
    for (const r of rows) rss += (r.p - mp - est * (r.g - mg) - B * (r.t - mt)) ** 2;
    const s2 = rss / Math.max(1, n - (full ? 3 : 2));
    const se = Math.sqrt(s2 * (full ? Stt / det : 1 / Sgg));
    return Number.isFinite(se) ? { est, se } : null;
  }
  /**
   * ρ 칼만 한 걸음. 창은 결과 하나마다 한 칸씩 밀리므로(겹침) 측정 분산을 창 크기만큼 키운다 (se² × window).
   * 4σ 밖이면 버린다. 한 번에 k.maxStep 이하, k.range 안.
   */
  function updateRho(axis, fit) {
    if (!fit) return false;
    kHat[axis] = { rho: Math.round(fit.est * 1000) / 1000, se: Math.round(fit.se * 1000) / 1000 };
    const P = rhoP[axis] + c.k.rhoQ ** 2, Rm = fit.se ** 2 * c.k.window, e = fit.est - rho[axis];
    if (e * e > 16 * (P + Rm)) { rhoP[axis] = P; return false; }
    const gain = P / (P + Rm);
    const v = rho[axis];
    rho[axis] = clamp(clamp(v + gain * e, c.k.range[0], c.k.range[1]), v * (1 - c.k.maxStep), v * (1 + c.k.maxStep));
    rhoP[axis] = (1 - gain) * P;
    return true;
  }
  const baseNow = () => ({ x: distF ?? kInit.kx, y: distF ?? kInit.ky });
  /**
   * o 필터 한 걸음: 예측값(px, py)을 받아 잔차 r로 고친다. 정규화한 잔차 제곱 m² = (e²/S의 두 축 평균)이 huber²를 넘으면
   * 측정 잡음을 (m/huber)²배로 키운다 (Huber): 문턱(outlierFrac) 안으로 들어온 튀는 값 하나가 o와 속도를 끌고 가지 않게.
   * 진짜로 계속 어긋나면 걷는 중(moveNis)이 되어 예측 불확실성 S가 커지므로 곧 제 빠르기로 따라간다.
   * @returns {number} m² (걷는 중 판단용)
   */
  function kfStep(px, py, r, R) {
    const ex = r[0] - px.x[0], ey = r[1] - py.x[0];
    const m2 = (ex * ex / (px.P[0] + R) + ey * ey / (py.P[0] + R)) / 2;
    const Reff = c.huber > 0 && m2 > c.huber ** 2 ? R * (m2 / c.huber ** 2) : R;
    kfx.x = px.x; kfx.P = px.P; kfy.x = py.x; kfy.P = py.P;
    kfUpdate(kfx, r[0], Reff);
    kfUpdate(kfy, r[1], Reff);
    const vmax = W * c.maxVelFrac;
    kfx.x[1] = clamp(kfx.x[1], -vmax, vmax);
    kfy.x[1] = clamp(kfy.x[1], -vmax, vmax);
    return m2;
  }
  /**
   * K가 바뀐 뒤: 창의 결과들로 o 칼만 필터를 새 K로 다시 돌린다. 틀린 K로 보던 동안 r = P − K·g가 조준을 따라 움직여서
   * 필터의 속도 v가 그것을 배워 버렸기 때문 (그대로 두면 K가 맞은 뒤에도 1초쯤 끌려간다).
   */
  function refilter() {
    let t = null;
    for (const row of kRows) {
      const g = tangentOf(row.d);
      if (!g) continue;
      const G = Gof(g), r = [row.P[0] - G[0], row.P[1] - G[1]];
      if (t == null) { kfx = kfNew(r[0], c.measSigmaPx); kfy = kfNew(r[1], c.measSigmaPx); t = row.tc; continue; }
      const dt = (row.tc - t) / 1000;
      if (!(dt > 0)) continue;
      kfStep(kfPredicted(kfx, dt, row.qa), kfPredicted(kfy, dt, row.qa), r, row.R);
      t = row.tc;
    }
    if (t != null) tU = t;
  }
  /** 벽까지 거리 (호모그래피, 결과마다): 걸러서 K = ρ × 거리. 옮기는 중(가속도계)이면 빨리 따라간다 */
  function trackDist(dist, tc, d) {
    const next = distF + (movingAt(tc) ? c.k.distGainMoving : c.k.distGain) * (dist - distF);
    distF = clamp(next, distF * (1 - c.k.maxStep), distF * (1 + c.k.maxStep));
    const g = tangentOf(d);
    if (g) shiftForK(rho.x * distF, rho.y * distF, g);
  }
  function learnK(row) {
    const { tc, d } = row;
    // 폰이 옮겨지는 중(가속도계)이면 o가 시간에 대해 1차가 아니다: 창을 비우고, 멈춘 뒤의 결과로 새로 배운다
    // (걷는 동안 배우면 K가 ±20% 흔들린다 — 합성). 잔차로 판단한 '걷는 중'은 K가 틀려도 생기므로 여기서는 쓰지 않는다
    if (tc - lastAccMoveAt <= c.moveHoldMs) { kRows.length = 0; return; }
    kRows.push(row);
    while (kRows.length > c.k.window) kRows.shift();
    if (!kInit || kRows.length < c.k.minRows) return;
    const xs = [], ys = [];
    for (const r of kRows) {
      const g = tangentOf(r.d);
      if (!g) continue;
      const t = (r.tc - tc) / 1000;
      xs.push({ g: g.x * r.base.x, t, p: r.P[0] });
      ys.push({ g: g.y * r.base.y, t, p: -r.P[1] });
    }
    if (xs.length < c.k.minRows) return;
    const b = baseNow();
    const ux = updateRho('x', fitAxis(xs, b.x)), uy = updateRho('y', fitAxis(ys, b.y));
    if (!ux && !uy) return;
    const nkx = rho.x * b.x, nky = rho.y * b.y;
    const g = tangentOf(d);
    if (!g) return;
    const big = Math.abs(nkx / kx - 1) > c.k.refilterFrac || Math.abs(nky / ky - 1) > c.k.refilterFrac;
    shiftForK(nkx, nky, g);
    if (big) refilter(); // K가 눈에 띄게 바뀌었을 때만 (o 필터의 긴 기억을 아끼려고)
  }

  // ── 지연 추정 ──
  function lagSample(tArrive, P) {
    const rs = new Float64Array(nL * 2);
    let gNow = null;
    for (let i = 0; i < nL; i++) {
      const g = tangentOf(dirAt(tArrive - i * c.lag.stepMs));
      if (!g) return;
      const G = Gof(g);
      if (i === 0) gNow = G;
      rs[2 * i] = P[0] - G[0]; rs[2 * i + 1] = P[1] - G[1];
    }
    lagRows.push({ t: tArrive, rs, G: gNow });
    while (lagRows.length && tArrive - lagRows[0].t > c.lag.windowMs) lagRows.shift();
    if (lagRows.length < c.lag.minResults) return;
    // 움직임이 충분할 때만 (가만히 있으면 모든 L이 같다)
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const row of lagRows) { x0 = Math.min(x0, row.G[0]); x1 = Math.max(x1, row.G[0]); y0 = Math.min(y0, row.G[1]); y1 = Math.max(y1, row.G[1]); }
    if (Math.hypot(x1 - x0, y1 - y0) < c.lag.minMotionPx) return;
    let best = Infinity, bestL = null;
    const n = lagRows.length;
    for (let i = 0; i < nL; i++) {
      let sx = 0, sy = 0, sxx = 0, syy = 0;
      for (const row of lagRows) { const a = row.rs[2 * i], b = row.rs[2 * i + 1]; sx += a; sy += b; sxx += a * a; syy += b * b; }
      const v = sxx / n - (sx / n) ** 2 + syy / n - (sy / n) ** 2;
      if (v < best) { best = v; bestL = i * c.lag.stepMs; }
    }
    lagEst = lagEst == null ? bestL : lagEst + c.lag.ema * (bestL - lagEst);
  }

  // ── 상태 ──
  function computeState(now) {
    if (!frame) return t0 != null && now - t0 > S.holdMs ? 'FALLBACK' : 'SEARCH';
    if (!kFromCam) return 'FALLBACK'; // 카메라 없이 가운데 1점으로 시작함
    if (slow) return 'FALLBACK';
    const since = now - lastAcceptArrive;
    if (since <= S.lockedMs) return 'LOCKED';
    if (since <= S.coastMs) return 'COAST';
    if (since <= S.holdMs) return 'HOLD';
    return 'FALLBACK';
  }
  function tick(now) {
    if (t0 == null) t0 = now;
    if (lastTick != null && now > lastTick) stateMs[state.toLowerCase()] += now - lastTick;
    lastTick = Math.max(lastTick ?? now, now);
    const next = computeState(now);
    if (next !== state) {
      const from = state;
      state = next;
      stateSince = now;
      if (next === 'FALLBACK') recentered = false; // 다시 가운데를 맞춰야 새 획
      log(`[fusion] 상태 ${from} → ${next}${slow ? ' (처리 속도 미달)' : ''}`);
      emit({ type: 'state', from, to: next, slow });
    }
    return state;
  }

  function init(d, tc, P, res, tArrive) {
    const wasDrawingBase = !!frame; // 가운데 1점으로 시작했던 것을 카메라 기준으로 바꿈
    const f = res.w / 2 / Math.tan((fovDeg / 2) * D2R);
    const wall = wallOf(res, tc);
    if (wall) {
      // 벽 법선 기준: K = 벽까지 거리 (무대 px)
      frame = { d0: dirOfHeading(wall.heading), ...frameFrom(dirOfHeading(wall.heading)) };
      headingF = frameHeading = wall.heading;
      headingN = 1;
      wallAnchored = true;
      distF = wall.dist;
      kx = ky = distF;
    } else {
      // 지시서 그대로: 조준 방향 기준, K = |J 열|·f
      frame = { d0: d, ...frameFrom(d) };
      wallAnchored = false;
      const J = res.J;
      kx = Math.hypot(J[0][0], J[1][0]) * f;
      ky = Math.hypot(J[0][1], J[1][1]) * f;
    }
    kInit = { kx, ky };
    kFromCam = true;
    rho.x = rho.y = 1;
    rhoP.x = rhoP.y = c.k.rhoSigma ** 2;
    const g0 = tangentOf(d) || { x: 0, y: 0 };
    kRows.length = 0;
    kRows.push({ tc, d, P, qa: qaAt(tc), R: (c.measSigmaPx / Math.max(0.1, res.q)) ** 2, base: baseNow() });
    lagRows.length = 0;
    const G0 = Gof(g0);
    resetO([P[0] - G0[0], P[1] - G0[1]], tc); // o = Pcam − G(tc)
    lastAcceptArrive = tArrive;
    lastQ = res.q;
    accepted++;
    log(`[fusion] 기준 잡음 (${wallAnchored ? '벽 법선' : '조준 방향'}): Kx ${kx.toFixed(0)} Ky ${ky.toFixed(0)} (시야각 ${fovDeg}°, f ${f.toFixed(0)}px)`);
    if (wasDrawingBase) { relocks++; emit({ type: 'relock', reason: 'camera', jumpPx: null }); }
    emit({ type: 'init', kx, ky });
  }

  const api = {
    options: c,
    /** 시작 시각 (SEARCH 10초 → FALLBACK을 이때부터 센다). 부르지 않으면 첫 샘플 시각 */
    start(now) { t0 = now; lastTick = now; stateSince = now; },
    /** 자이로 샘플 (AF-2): t = 폰 시계 ms, d = 조준 방향 (세계, 단위 벡터), linAcc = 선형 가속도 (m/s²) */
    pushGyro(t, d, linAcc = null, q = null) {
      if (!d || !Number.isFinite(t)) return;
      if (gyro.length && t <= gyro[gyro.length - 1].t) return;
      gyro.push({ t, d, q: q || null });
      while (gyro.length > 2 && t - gyro[0].t > c.gyroKeepMs) gyro.shift();
      if (linAcc != null && linAcc > c.moveAcc) lastMoveAt = lastAccMoveAt = t;
      if (t0 == null) { t0 = t; lastTick = t; }
    },
    /**
     * 카메라 결과 (camtrack-core 출력 + tCaptureLocal, J). tArrive = 결과를 받은 폰 시각.
     * @returns {'init'|'accept'|'outlier'|'relock'|'skip'}
     */
    pushCam(res, tArrive) {
      tick(tArrive);
      results++;
      firstResultAt ??= tArrive;
      lastResultAt = tArrive;
      resultTimes.push(tArrive);
      while (resultTimes.length && tArrive - resultTimes[0] > 2000) resultTimes.shift();
      if (Number.isFinite(res?.ms)) {
        msWin.push(res.ms);
        if (msWin.length > 10) msWin.shift();
        const was = slow;
        slow = msWin.length >= 5 && median(msWin) > c.slowMs;
        if (slow !== was) tick(tArrive);
      }
      if (!res?.ok) return 'skip';
      const hasCap = Number.isFinite(res.tCaptureLocal);
      if (hasCap) {
        capSeen = true;
        const l = tArrive - res.tCaptureLocal;
        if (l >= 0 && l < 2000) lagCap = lagCap == null ? l : lagCap + c.lag.ema * (l - lagCap);
      }
      const tc = hasCap ? res.tCaptureLocal : tArrive - lagNow();
      const P = [(res.rawX ?? res.x) * W, (res.rawY ?? res.y) * H];
      const q = Number.isFinite(res.q) ? res.q : 0.5;
      const d = dirAt(tc);
      if (!d) return 'skip';
      if (state === 'FALLBACK') reacquireUntil = tArrive + 1000; // 잡혔다: 잠깐 원래 빠르기로 시도
      if (!kFromCam) {
        if (q < c.minQ || !res.J || !(res.w > 0)) return 'skip';
        init(d, tc, P, res, tArrive);
        tick(tArrive);
        return 'init';
      }
      const g = tangentOf(d);
      if (!g) return 'skip';
      const G = Gof(g);
      const r = [P[0] - G[0], P[1] - G[1]];
      if (!(tc > tU)) return 'skip'; // 순서가 뒤바뀐 결과
      const dt = (tc - tU) / 1000, qa = qaAt(tc);
      const px = kfPredicted(kfx, dt, qa), py = kfPredicted(kfy, dt, qa);
      const e = [r[0] - px.x[0], r[1] - py.x[0]];
      lastResidual = { t: tArrive, e, outlier: Math.hypot(e[0], e[1]) > gate() }; // 카메라 − 융합 예측 (?debug=fusion 그래프)
      if (Math.hypot(e[0], e[1]) > gate()) {
        outliers++;
        const cur = { r, tc, tArrive, q };
        if (streak.length && Math.hypot(r[0] - streak[streak.length - 1].r[0], r[1] - streak[streak.length - 1].r[1]) > gate()) streak = [];
        streak.push(cur);
        if (streak.length < c.relockCount) return 'outlier';
        // relock: 같은 새 자리가 relockCount번 → 즉시 o = r
        const jump = Math.hypot(e[0], e[1]);
        // 자이로 자세가 뛰었을 수도 있다: 벽 법선 기준도 이번 결과로 바로 다시 잡는다 (천천히 거르면 그동안 기준이 기울어 있다)
        let rr = r;
        const wall = wallAnchored ? wallOf(res, tc) : null;
        if (wall) {
          headingF = wall.heading;
          headingN = 1;
          reanchor(headingF, d);
          const g2 = tangentOf(d);
          if (g2) { const G2 = Gof(g2); rr = [P[0] - G2[0], P[1] - G2[1]]; }
        }
        resetO(rr, tc, true);
        streak = [];
        relocks++;
        lastAcceptArrive = tArrive;
        lastQ = q;
        kRows.length = 0; // o가 뛰었다: 창을 새로
        log(`[fusion] relock (${jump.toFixed(0)}px)`);
        emit({ type: 'relock', reason: 'outliers', jumpPx: Math.round(jump) });
        tick(tArrive);
        return 'relock';
      }
      streak = [];
      const R = (c.measSigmaPx / Math.max(0.1, q)) ** 2;
      const m2 = kfStep(px, py, r, R);
      // 잔차가 예측 불확실성보다 계속 크면 o가 가속하고 있다 (가속도계가 못 느끼는 일정한 걷기 등).
      // 결과 하나의 몫은 nisMax까지만: 튀는 값 하나로 걷는 중이 되지 않게
      nisF += c.nisEma * (Math.min(m2, c.nisMax) - nisF);
      if (c.moveNis > 0 && nisF > c.moveNis) lastMoveAt = Math.max(lastMoveAt, tArrive);
      tU = tc;
      accepted++;
      lastAcceptArrive = tArrive;
      lastQ = q;
      const wall = wallAnchored ? wallOf(res, tc) : null;
      if (wall) trackDist(wall.dist, tc, d);
      learnK({ tc, d, P, qa, R, base: baseNow() });
      lagSample(tArrive, P);
      // 자이로 수평 방향 흐름: 벽 법선 방향을 걸러 두고 기준과 많이 벌어지면 옮긴다
      {
        if (wall) {
          // 처음 몇 개는 평균(1/n), 그다음은 gain으로 거른다
          headingF += Math.max(c.heading.gain, 1 / ++headingN) * wrapPi(wall.heading - headingF);
          if (Math.abs(wrapPi(headingF - frameHeading)) > c.heading.maxDeg * D2R) reanchor(headingF, gyro[gyro.length - 1].d);
        }
      }
      tick(tArrive);
      return 'accept';
    },
    setDrawing(v) { drawing = !!v; },
    /**
     * 가운데 1점 (FALLBACK, P1 빨리 시작): 지금 방향을 그림 영역 가운데로. 카메라 기준이 없으면 지금 방향을 기준으로 잡고
     * 감도는 P1 기본 시야각. @returns {boolean}
     */
    recenter(now) {
      const d = dirAt(now);
      if (!d) return false;
      if (!frame) {
        frame = { d0: d, ...frameFrom(d) };
        kx = ky = defaultK(W, gyroFovXDeg);
      }
      const g = tangentOf(d);
      if (!g) return false;
      const G = Gof(g);
      resetO([W / 2 - G[0], H / 2 - G[1]], now);
      recentered = true;
      recenters++;
      streak = [];
      emit({ type: 'recenter' });
      return true;
    },
    /**
     * 이 시각의 카메라 프레임을 처리할까 (AF-8, camtrack.js gate). 융합 중에는 초당 camHz, FALLBACK에서는 retryMs마다
     * (잡히면 1초 동안 원래 빠르기).
     */
    camDue(now) {
      const st = tick(now);
      if (st === 'FALLBACK' && now > reacquireUntil) {
        if (now - lastRetry >= S.retryMs) { lastRetry = now; return true; }
        return false;
      }
      if (lastDueT != null) credit = Math.min(1.5, credit + ((now - lastDueT) * c.camHz) / 1000);
      lastDueT = now;
      if (credit >= 1) { credit -= 1; return true; }
      return false;
    },
    /**
     * 지금 위치 (AF-9). x, y = 0~1로 자른 그림 영역 좌표, rawX/rawY = 자르기 전, oPx = 화면 o
     */
    read(now) {
      const st = tick(now);
      const base = { ready: false, state: st, x: null, y: null, rawX: null, rawY: null, outside: false, out: false, q: 0, canStart: false, lagMs: r1(lagNow()), lagSource: capSeen ? 'capture' : 'estimated', kx, ky, oPx: null, moving: movingAt(now), relocks };
      if (!frame || !kfx) return base;
      const g = tangentOf(dirAt(now));
      advanceDisplay(now);
      if (!g) return { ...base, ready: true, outside: true, oPx: od };
      const G = Gof(g);
      let px = G[0] + od[0], py = G[1] + od[1];
      if (oe) { px = oe[0].filter(px, now); py = oe[1].filter(py, now); }
      const nx = px / W, ny = py / H;
      const q = st === 'LOCKED' ? lastQ : st === 'COAST' ? c.q.coast * lastQ : st === 'SEARCH' ? 0 : c.q.fallback;
      return {
        ...base,
        ready: true,
        x: clamp(nx, 0, 1), y: clamp(ny, 0, 1), rawX: nx, rawY: ny,
        out: !(nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1),
        q: Math.round(q * 100) / 100,
        canStart: st === 'LOCKED' || st === 'COAST' || (st === 'FALLBACK' && recentered),
        oPx: [od[0], od[1]],
        corrPx: [corr[0], corr[1]],
      };
    },
    get state() { return state; },
    get ready() { return !!frame; },
    get recentered() { return recentered; },
    /** 마지막 카메라 결과와 그 촬영 시각의 융합 예측의 차이 { t, e: [x, y] px, outlier } (?debug=fusion) */
    get lastResidual() { return lastResidual; },
    /** 디버그·입력 기록용 */
    get stats() {
      const span = firstResultAt != null && lastResultAt > firstResultAt ? (lastResultAt - firstResultAt) / 1000 : 0;
      return {
        state, stateMs: Object.fromEntries(Object.entries(stateMs).map(([k, v]) => [k, Math.round(v)])),
        results, accepted, outliers, relocks, recenters,
        lagMs: r1(lagNow()), lagSource: capSeen ? 'capture' : 'estimated', lagCapture: r1(lagCap), lagEstimated: r1(lagEst),
        kInit: kInit && { kx: Math.round(kInit.kx), ky: Math.round(kInit.ky) },
        kFinal: kx != null ? { kx: Math.round(kx), ky: Math.round(ky) } : null,
        camHz: r1(resultTimes.length >= 2 ? ((resultTimes.length - 1) * 1000) / (resultTimes[resultTimes.length - 1] - resultTimes[0]) : 0),
        camHzActual: span > 0 ? r1((results - 1) / span) : null, // 이번 참여 평균 (입력 기록)
        oPx: od && [r1(od[0]), r1(od[1])], vPx: kfx && [r1(kfx.x[1]), r1(kfy.x[1])],
        moving: lastTick != null && movingAt(lastTick), slow, fovDeg, kFromCam,
        kRows: kRows.length, kHat: { ...kHat },
        wallAnchored, reanchors, headingDeg: headingF == null ? null : r1(headingF / D2R),
        distPx: distF == null ? null : Math.round(distF), rho: [Math.round(rho.x * 1000) / 1000, Math.round(rho.y * 1000) / 1000],
      };
    },
    /** 모든 것을 처음부터 (새 참여) */
    reset() {
      gyro.length = 0; lagRows.length = 0; msWin.length = 0; resultTimes.length = 0;
      frame = null; kx = ky = kInit = null; kFromCam = false; headingF = frameHeading = null; headingN = 0; wallAnchored = false; reanchors = 0; distF = null; rho.x = rho.y = 1; rhoP.x = rhoP.y = 0; kHat.x = kHat.y = null; kfx = kfy = null; tU = null; od = null; tRead = null;
      t0 = null; lastAcceptArrive = -Infinity; lastQ = 0; recentered = false; state = 'SEARCH'; stateSince = null; lastTick = null;
      for (const k of Object.keys(stateMs)) stateMs[k] = 0;
      slow = false; credit = 1; lastDueT = null; lastRetry = -Infinity; reacquireUntil = -Infinity;
      firstResultAt = lastResultAt = null; results = accepted = outliers = relocks = recenters = 0; streak = []; lastResidual = null;
      lagCap = lagEst = null; capSeen = false; kRows.length = 0; lastMoveAt = lastAccMoveAt = -Infinity; nisF = 1; drawing = false;
    },
  };
  return api;
}
