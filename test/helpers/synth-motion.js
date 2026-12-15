// 합성 움직임 (P3 AJ-1): 벽 앞에 선 사람이 사진 자세(뒷면 카메라가 벽)로 폰을 들고 그림 영역을 겨눈다.
// 자이로 샘플(60Hz)은 실제 자이로 코어(gyro-core.js, aimAxis 'back')에 넣고, 그 조준 방향과 카메라 결과를 융합 코어에 넣는다.
// 정답 = 매 시각 실제 조준점 (카메라 축과 벽의 교점, 그림 영역 px).
//
// 세계 좌표: X = 벽을 따라 오른쪽, Y = 벽 쪽, Z = 위 (m). 벽은 Y = 0, 사람은 Y = −dist.
// 그림 영역: 벽 위 가로 wallW(m) (기본 3m), 세로는 그림 영역 비율대로, 가운데 높이 centerZ.
// 폰 자세: 카메라 축 f = 폰 → 조준점, 기기 x = 수평 오른쪽, 기기 y = 위쪽, 기기 z = −f (사진 자세), 그 위에 카메라 축 둘레 roll.
import { createGyroCore, qmul, qconj, qrot, qFromMatrix, qFromAxisAngle, normalize, cross } from '../../public/phone/gyro-core.js';
import { createFusionCore } from '../../public/phone/fusion-core.js';
import { OneEuro } from '../../public/phone/gyro-core.js';
import { solve4, solveDLT, apply, invert } from '../../public/shared/homography.js';
import { aimJacobian } from '../../public/phone/camtrack-core.js';

const D2R = Math.PI / 180, R2D = 180 / Math.PI;

/** 결정적 난수 (mulberry32)와 정규분포 */
export function rng(seed = 1) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  u.gauss = () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u());
  return u;
}

/**
 * 장면: 그림 영역 ↔ 벽 좌표, 자세, 카메라(바늘구멍) 사영.
 * @param {{ W?, H?, wallW?, centerZ?, imgW?, imgH?, fovDeg? }} o fovDeg = 실제 카메라 가로 시야각 (영상 가로 imgW 기준)
 */
export function createScene({ W = 1920, H = 800, wallW = 3, centerZ = 1.5, imgW = 480, imgH = 640, fovDeg = 50 } = {}) {
  const wallH = (wallW * H) / W;
  const f = imgW / 2 / Math.tan((fovDeg / 2) * D2R); // 실제 초점 거리 (영상 px)
  const toWall = (p) => [(p[0] / W) * wallW - wallW / 2, 0, centerZ + wallH / 2 - (p[1] / H) * wallH];
  const toPaint = (X, Z) => [((X + wallW / 2) / wallW) * W, ((centerZ + wallH / 2 - Z) / wallH) * H];
  /** 위치 pos에서 그림 영역 점 aim을 겨누는 자세 (roll도) */
  function poseFor(pos, aim, rollDeg = 0) {
    const T = toWall(aim);
    const fw = normalize([T[0] - pos[0], T[1] - pos[1], T[2] - pos[2]]);
    const r = normalize(cross(fw, [0, 0, 1]));
    const u = cross(r, fw);
    // 기기 x = r, y = u, z = −fw. qFromMatrix는 행 = 세계 축을 기기 좌표로 = [x_dev, y_dev, z_dev]의 각 성분
    const m = [[r[0], u[0], -fw[0]], [r[1], u[1], -fw[1]], [r[2], u[2], -fw[2]]];
    const q = qFromMatrix(m);
    return rollDeg ? qmul(q, qFromAxisAngle([0, 0, 1], -rollDeg * D2R)) : q;
  }
  /** 자세 q, 위치 pos에서 기기 방향 ray_dev가 벽에 닿는 그림 영역 px (뒤쪽이면 null) */
  function hit(q, pos, rayDev) {
    const d = qrot(q, rayDev);
    if (!(d[1] > 1e-6)) return null;
    const s = -pos[1] / d[1];
    return toPaint(pos[0] + s * d[0], pos[2] + s * d[2]);
  }
  /** 영상 점 (u, v) (가운데 기준, v는 아래로) → 기기 방향 */
  const rayOfPixel = (u, v) => normalize([u / f, -v / f, -1]);
  /** 실제 자코비안 (영상 px → 그림 px, 영상 중심, 수치 미분) */
  function jacobian(q, pos) {
    const e = 0.5;
    const a = hit(q, pos, rayOfPixel(e, 0)), b = hit(q, pos, rayOfPixel(-e, 0)), c = hit(q, pos, rayOfPixel(0, e)), d = hit(q, pos, rayOfPixel(0, -e));
    if (!a || !b || !c || !d) return null;
    return [[(a[0] - b[0]) / (2 * e), (c[0] - d[0]) / (2 * e)], [(a[1] - b[1]) / (2 * e), (c[1] - d[1]) / (2 * e)]];
  }
  /** 그림 px 점 → 영상 px (camtrack-core와 같은 기준: 가운데 = ((w−1)/2, (h−1)/2)). 카메라 뒤면 null */
  function project(q, pos, p) {
    const Wp = toWall(p);
    const dv = qrot(qconj(q), [Wp[0] - pos[0], Wp[1] - pos[1], Wp[2] - pos[2]]); // 기기 좌표
    const cz = -dv[2];
    if (!(cz > 1e-6)) return null;
    return [(imgW - 1) / 2 + (f * dv[0]) / cz, (imgH - 1) / 2 + (f * -dv[1]) / cz];
  }
  /** 실제 호모그래피 (그림 px → 영상 px, camtrack-core 결과의 homography와 같은 뜻. 무대 = 그림 영역으로 둔다) */
  function homography(q, pos) {
    const pts = [[0, 0], [W, 0], [W, H], [0, H]];
    const pairs = [];
    for (const p of pts) { const im = project(q, pos, p); if (!im) return null; pairs.push([p[0], p[1], im[0], im[1]]); }
    const Hm = solve4(pairs);
    return Hm && Array.from(Hm);
  }
  /**
   * 잡음 있는 카메라 측정 (camtrack-core가 하는 것과 같은 길): 표식 점(그림 영역 둘레·가운데 격자)을 영상에 사영하고
   * 영상 좌표에 잡음 sigmaImg(px)를 더해 호모그래피를 푼 다음, 영상 가운데의 조준점·자코비안을 낸다.
   * @returns {{ P: [x, y], J, homography, n } | null}
   */
  function measure(q, pos, sigmaImg, gauss) {
    const pairs = [];
    for (let i = 0; i <= 4; i++) for (let j = 0; j <= 2; j++) {
      const p = [(W * i) / 4, (H * j) / 2];
      const im = project(q, pos, p);
      if (!im || im[0] < 0 || im[0] > imgW - 1 || im[1] < 0 || im[1] > imgH - 1) continue;
      pairs.push([p[0], p[1], im[0] + sigmaImg * gauss(), im[1] + sigmaImg * gauss()]);
    }
    if (pairs.length < 4) return null;
    const Hm = pairs.length === 4 ? solve4(pairs) : solveDLT(pairs);
    const Hi = Hm && invert(Hm);
    const s = Hi && apply(Hi, (imgW - 1) / 2, (imgH - 1) / 2);
    if (!s) return null;
    return { P: s, J: aimJacobian(Hi, (imgW - 1) / 2, (imgH - 1) / 2), homography: Array.from(Hm), n: pairs.length };
  }
  return { W, H, wallW, wallH, f, imgW, imgH, fovDeg, toWall, toPaint, poseFor, hit, rayOfPixel, jacobian, project, homography, measure };
}

const vsub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/**
 * 시나리오 하나를 돌린다.
 * @param {object} o
 * @param {number} o.durationMs
 * @param {(t: number) => [number, number]} o.aim 정답 조준점 (그림 px), t = 시작부터 ms
 * @param {(t: number) => [number, number, number]} [o.pos] 폰 위치 (m). 기본 (0, −3, 1.4)
 * @param {(t: number) => number} [o.roll] 카메라 축 둘레 기울기 (도)
 * @param {object} [o.gyro] { hz: 60, biasDegS: [x, y, z] (기기 축), noiseDegS: 0.3, accNoise: 0.02,
 *   jump: { at, yawDeg } (그 시각부터 융합 코어에 넣는 자이로 방향을 세계 수직축 둘레로 돌린다: 자이로 자세가 갑자기 어긋나는 사건) }
 * @param {object} [o.cam] { fps: 30, lagMs: 60, lagJitterMs: 0, sigmaImg: 1.8 (영상 px, 표식 점 잡음 → 조준점 잡음 σ 약 3px), q: 0.9, withCapture: true, miss: 0, outlier: 0,
 *   gaps: [[from, to], …] (프레임 없음), fail: [[from, to], …] (프레임은 처리하지만 표식 못 찾음), offset(t) → [dx, dy] (카메라 결과에 더함: 보정값이 어긋나는 사건), ms: 25, startMs: 300 }
 * @param {object} [o.fusion] createFusionCore 옵션 덮어쓰기 ({ cfg, fovDeg (가정한 시야각) })
 * @param {(t: number) => boolean} [o.drawing] 누르고 있는가
 * @param {boolean} [o.camOnly] P2 카메라 단독(One Euro)도 같은 카메라 결과(30Hz 전부)로 계산해 함께 기록
 * @param {number} [o.seed]
 * @param {number} [o.sampleMs] 기록 간격 (기본 1000/60)
 * @returns {{ rows: {t, truth, fused, state, cam?}[], fusion, gyro, scene, events, camResults }}
 */
export function simulate({
  durationMs, aim, pos = () => [0, -3, 1.4], roll = () => 0,
  gyro: g = {}, cam: cm = {}, fusion: fu = {}, drawing = () => false, camOnly = false, seed = 1, sampleMs = 1000 / 60, scene: sc = {},
  beforeRead = null, gyroCore = {},
}) {
  const scene = createScene(sc);
  const R = rng(seed);
  const gy = { hz: 60, biasDegS: [0, 0, 0], noiseDegS: 0.3, accNoise: 0.02, ...g };
  const c = { fps: 30, lagMs: 60, lagJitterMs: 0, sigmaImg: 1.8, q: 0.9, withCapture: true, miss: 0, outlier: 0, gaps: [], fail: [], offset: null, ms: 25, startMs: 300, ...cm };
  const events = [];
  const T0 = 10_000; // 폰 시계 기준 (performance.now처럼 0이 아닌 값)
  const core = createGyroCore({ W: scene.W, H: scene.H, aimAxis: 'back', ...gyroCore });
  const fusion = createFusionCore({ W: scene.W, H: scene.H, onEvent: (ev) => events.push({ t: lastT - T0, ...ev }), ...fu });
  let lastT = T0;
  const poseAt = (t) => scene.poseFor(pos(t), aim(t), roll(t));
  const posAcc = (t) => { const h = 10; const a = pos(t - h), b = pos(t), c2 = pos(t + h); return [0, 1, 2].map((i) => ((a[i] - 2 * b[i] + c2[i]) / (h * h)) * 1e6); };

  // 처음 자세를 잡도록 1.2초 가만히 (aim(0) 자세) → 그다음 t = 0부터
  const dtG = 1000 / gy.hz;
  let qPrev = poseAt(0);
  let tg = -1200;
  const emitGyro = (t, q, qp) => {
    const dq = qmul(qconj(qp), q);
    const v = [dq[1], dq[2], dq[3]], vl = Math.hypot(...v), ang = 2 * Math.atan2(vl, dq[0]);
    const omega = vl > 1e-15 ? v.map((x) => (x / vl) * (ang / (dtG / 1000))) : [0, 0, 0];
    const degS = omega.map((w, i) => w * R2D + gy.biasDegS[i] + gy.noiseDegS * R.gauss());
    const tt = Math.max(0, t);
    const aw = vsub(posAcc(tt), [0, 0, -9.81]); // 측정 가속도 = 선형 가속도 − 중력 (위로 +9.81)
    const ad = qrot(qconj(q), aw).map((x) => x + gy.accNoise * R.gauss());
    const up = qrot(qconj(q), [0, 0, 1]);
    const ts = T0 + t;
    core.pushMotion({ t: ts, rr: { alpha: degS[2], beta: degS[0], gamma: degS[1] }, acc: { x: ad[0], y: ad[1], z: ad[2] } });
    core.pushOrientation({ beta: Math.asin(Math.max(-1, Math.min(1, up[1]))) * R2D, gamma: Math.atan2(-up[0], up[2]) * R2D });
    const j = gy.jump && t >= gy.jump.at ? qFromAxisAngle([0, 0, 1], gy.jump.yawDeg * D2R) : null;
    const d = core.direction, qq = core.quat;
    fusion.pushGyro(ts, j && d ? qrot(j, d) : d, core.linAcc, j && qq ? qmul(j, qq) : qq);
  };
  for (; tg < 0; tg += dtG) emitGyro(tg, qPrev, qPrev);
  fusion.start(T0);

  // 카메라: 프레임마다 gate(camDue) → 처리 → lag 뒤 도착
  const pending = [];
  const camResults = [];
  const camAll = []; // 카메라 단독(P2)용: 모든 프레임 결과 (30Hz)
  let nextFrame = c.startMs;
  const inGap = (t) => c.gaps.some(([a, b]) => t >= a && t < b);
  const inFail = (t) => c.fail.some(([a, b]) => t >= a && t < b);
  function camMeasure(tc, use) {
    const q0 = poseAt(tc), p0 = pos(tc);
    const lag = c.lagMs + (c.lagJitterMs ? (R() * 2 - 1) * c.lagJitterMs : 0);
    const m = scene.measure(q0, p0, c.sigmaImg, R.gauss);
    let ok = !!m && R() >= c.miss && !inFail(tc);
    let P = m ? m.P : null;
    let isOutlier = false;
    if (ok && c.outlier && R() < c.outlier) { P = [R() * scene.W, R() * scene.H]; isOutlier = true; }
    if (ok && c.offset) { const o = c.offset(tc); P = [P[0] + o[0], P[1] + o[1]]; }
    const res = ok
      ? { ok: true, x: Math.min(1, Math.max(0, P[0] / scene.W)), y: Math.min(1, Math.max(0, P[1] / scene.H)), rawX: P[0] / scene.W, rawY: P[1] / scene.H, q: c.q, J: m.J, homography: c.noHomography ? undefined : m.homography, w: scene.imgW, h: scene.imgH, ms: c.ms, n: m.n }
      : { ok: false, reason: 'no-markers', ms: c.ms, n: 0 };
    if (c.withCapture) res.tCaptureLocal = T0 + tc;
    return { tArrive: T0 + tc + lag, res, tc, use, isOutlier };
  }
  // 카메라 단독 (P2 cam 엔진과 같은 One Euro, 그림 px)
  const ce = camOnly ? { fx: new OneEuro({ minCutoff: 1.0, beta: 0.02, dCutoff: 1.0 }), fy: new OneEuro({ minCutoff: 1.0, beta: 0.02, dCutoff: 1.0 }), pos: null } : null;

  const rows = [];
  let nextSample = 0;
  for (let t = 0; t <= durationMs; t += dtG) {
    const q = poseAt(t);
    emitGyro(t, q, qPrev);
    qPrev = q;
    lastT = T0 + t;
    // 카메라 프레임 (이 자이로 샘플 시각까지)
    while (nextFrame <= t) {
      const tc = nextFrame;
      nextFrame += 1000 / c.fps;
      if (inGap(tc)) continue;
      const use = fusion.camDue(T0 + tc);
      if (use || camOnly) pending.push(camMeasure(tc, use));
    }
    pending.sort((a, b) => a.tArrive - b.tArrive);
    while (pending.length && pending[0].tArrive <= T0 + t) {
      const m = pending.shift();
      if (m.use) { const how = fusion.pushCam(m.res, m.tArrive); camResults.push({ ...m, how }); }
      if (ce && m.res.ok) {
        const tt = m.res.tCaptureLocal ?? m.tArrive;
        ce.pos = [ce.fx.filter(m.res.rawX * scene.W, tt), ce.fy.filter(m.res.rawY * scene.H, tt)];
      }
    }
    fusion.setDrawing(drawing(t));
    if (t >= nextSample) {
      nextSample += sampleMs;
      if (beforeRead) beforeRead(t, fusion);
      const r = fusion.read(T0 + t);
      const row = { t, truth: aim(t), fused: r.ready && r.rawX != null ? [r.rawX * scene.W, r.rawY * scene.H] : null, state: r.state, read: r, gyroDir: core.direction, trueDir: qrot(q, [0, 0, -1]) };
      if (ce) row.cam = ce.pos && [...ce.pos];
      rows.push(row);
    }
  }
  return { rows, fusion, gyro: core, scene, events, camResults, T0 };
}

// ── 지표 ──
export const quantile = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
/** 행들의 오차 크기 (px). key = 'fused' | 'cam' */
export const errors = (rows, key = 'fused') => rows.filter((r) => r[key]).map((r) => Math.hypot(r[key][0] - r.truth[0], r[key][1] - r.truth[1]));
/** 고주파 떨림: 오차 벡터에서 ±winMs 이동 평균을 뺀 나머지의 RMS (px) */
export function jitterRms(rows, key = 'fused', winMs = 125) {
  const rs = rows.filter((r) => r[key]);
  let s = 0, n = 0;
  for (let i = 0; i < rs.length; i++) {
    const t = rs[i].t;
    if (t - rs[0].t < winMs || rs[rs.length - 1].t - t < winMs) continue;
    let mx = 0, my = 0, k = 0;
    for (let j = i; j >= 0 && t - rs[j].t <= winMs; j--) { mx += rs[j][key][0] - rs[j].truth[0]; my += rs[j][key][1] - rs[j].truth[1]; k++; }
    for (let j = i + 1; j < rs.length && rs[j].t - t <= winMs; j++) { mx += rs[j][key][0] - rs[j].truth[0]; my += rs[j][key][1] - rs[j].truth[1]; k++; }
    const ex = rs[i][key][0] - rs[i].truth[0] - mx / k, ey = rs[i][key][1] - rs[i].truth[1] - my / k;
    s += ex * ex + ey * ey;
    n++;
  }
  return Math.sqrt(s / Math.max(1, n));
}

/** 그림을 그리는 듯한 조준 궤적: 가운데에서 리사주 (속도 대략 speed px/s) */
export function lissajous({ W = 1920, H = 800, ax = 0.3, ay = 0.25, f1 = 0.23, f2 = 0.37, phase = 0.6, cx = 0.5, cy = 0.5 } = {}) {
  return (t) => {
    const s = t / 1000;
    return [W * (cx + ax * Math.sin(2 * Math.PI * f1 * s)), H * (cy + ay * Math.sin(2 * Math.PI * f2 * s + phase))];
  };
}
