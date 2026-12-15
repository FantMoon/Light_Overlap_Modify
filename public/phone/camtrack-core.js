// 카메라 추적 핵심 (P2 Y-3): 회색(또는 RGBA) 프레임 → 표식 인식 → 호모그래피 → 조준점 (그림 영역 0~1).
// DOM 없음: 폰의 모듈 워커(camtrack.worker.js), 워커가 없을 때의 메인 스레드, Node 테스트가 같은 코드를 쓴다.
//
// 처리 순서
//  1. RGBA면 회색으로 (0.299R + 0.587G + 0.114B, js-aruco2와 같은 식)
//  2. js-aruco2 단계를 직접 부른다: 적응 이진화 → 윤곽선 → 사각형 후보 → 시계 방향 → 너무 가까운 후보 빼기
//  3. 꼭짓점 부분 화소 다듬기 (refine): 각 변을 따라 법선 방향 밝기 변화가 가장 큰 곳(검정 → 흰 여백)을 찾아 직선으로 맞추고, 이웃 변의 교점
//  4. 비트 읽기: 다듬은 꼭짓점으로 8×8칸 격자를 잡고 칸 가운데(3×3 표본)를 읽는다. 문턱 = 검은 테두리 칸과 바깥 흰 여백의 가운데.
//     테두리가 모두 검정이어야 하고, 네 방향 중 사전(ARUCO_MIP_36h12)과 해밍 거리 maxHamming 이하(기본 0 = 정확히 같음)인 것.
//     (js-aruco2의 findMarkers = 49px로 펴고 Otsu 하나로 칸 전체를 세는 방식은 한 칸 3px 안팎의 작은 표식에서 비트 오류가 많아 쓰지 않는다)
//  5. 배치에 없는 ID와, 한 프레임에 두 번 나온 ID는 버린다 (어느 쪽이 맞는지 모르므로 둘 다)
//  6. 꼭짓점 쌍 (무대 → 영상): 꼭짓점 순서는 표식 왼쪽 위부터 시계 방향 (test/markers.test.js가 고정)
//     표식 1개(4쌍) = solve4, 2개 이상(8쌍 이상) = ransac (ransacPx, 영상 px 기준) 후 인라이어로 다시 맞춤
//  7. 거절: 재투영 RMS > maxRms(영상 px), 가장 큰 표식 한 변 < minMarkerPx(영상 px)
//  8. 조준점 = H⁻¹ · 영상 가운데 → 무대 → 그림 영역 0~1 (자르고, 밖이면 outside)
// 좌표: 영상 화소 (i, j)의 중심 = (i, j). 영상 가운데 = ((w−1)/2, (h−1)/2).
import { CV, AR } from '../vendor/js-aruco2/aruco.esm.js';
import { solve4, solveDLT, ransac, apply, invert, reprojRms } from '../shared/homography.js';

/** 기본 수치 (server/config.js의 cam과 같아야 한다: 테스트가 확인) */
export const CAM_DEFAULTS = {
  procShort: 480, // 처리 해상도 짧은 변 (px). 360 / 480 / 640 / 720
  maxHamming: 0, // 비트 오류 허용 개수 (0 = 사전과 정확히 같아야 함)
  ransacPx: 3, // RANSAC 인라이어 재투영 오차 (영상 px)
  ransacIters: 200,
  maxRms: 2.0, // 이보다 크면 이 프레임을 버림 (영상 px)
  minMarkerPx: 14, // 가장 큰 표식의 한 변이 이보다 작으면 버림 (영상 px)
  refine: true, // 꼭짓점 부분 화소 다듬기
  roi: true, // 처리 시간 중앙값이 roiSlowMs를 넘으면 이전 영역(+roiMargin)부터 찾는다
  roiSlowMs: 60,
  roiMargin: 0.3,
  statWindow: 60, // 처리 시간 중앙값·p90을 낼 최근 프레임 수
  // q = min + (1 − min) × min(1, n / fullMarkers) × (1 − rms / maxRms) × min(1, maxMarkerPx / fullPx) × (1 − aimStd / maxAimStdPx)
  //   (aimStd를 재지 않았으면 마지막 항 = 1). 그림 영역 밖이면 min
  q: { min: 0.3, fullMarkers: 4, fullPx: 28 },
  adaptive: { kernel: 2, threshold: 7 }, // js-aruco2 detect()와 같은 값
  // 첫 이진화로 표식이 2개 미만이면 한 번 더: 창을 넓히고 문턱을 낮춘다 (흐리거나 명암이 약할 때·DLP 줄무늬). null이면 안 함
  adaptive2: { kernel: 4, threshold: 4 },
  sharpen: 3, // 비트 읽기: 이웃 칸과 섞인 만큼 되돌리는 세기 (decodeMarker)
  // 조준점 불확실성: 꼭짓점마다 σ = max(cornerSigmaPx, 재투영 RMS/√2) (영상 px) 흔들림을 가정해 조준점이 흔들리는 정도
  // (그림 영역 px, 표준편차)를 잰다. 표식이 적고 작으면(멀리 외삽) 커진다. maxAimStdPx를 넘으면 버린다.
  // 쓴 표식이 aimStdMaxMarkers개 이하일 때만 잰다 (많으면 충분히 안정하고, 계산이 표식 수의 제곱으로 는다)
  cornerSigmaPx: 0.3,
  maxAimStdPx: 10,
  aimStdMaxMarkers: 6,
};

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const round = (v, k = 2) => Math.round(v * 10 ** k) / 10 ** k;

/** 정렬된 사본의 분위수 (0~1) */
export function quantile(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))));
  return s[i];
}

/** RGBA → 회색 (dst 재사용) */
export function rgbaToGray(rgba, w, h, dst = new Uint8Array(w * h)) {
  for (let i = 0, j = 0, n = w * h; j < n; i += 4, j++) dst[j] = (rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114 + 0.5) | 0;
  return dst;
}

/** 쌍선형 표본 (가장자리는 잘라서) */
function sample(g, w, h, x, y) {
  if (x < 0) x = 0; else if (x > w - 1) x = w - 1;
  if (y < 0) y = 0; else if (y > h - 1) y = h - 1;
  const x0 = x | 0, y0 = y | 0;
  const x1 = x0 < w - 1 ? x0 + 1 : x0, y1 = y0 < h - 1 ? y0 + 1 : y0;
  const fx = x - x0, fy = y - y0;
  const a = g[y0 * w + x0], b = g[y0 * w + x1], c = g[y1 * w + x0], d = g[y1 * w + x1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

/**
 * 꼭짓점 부분 화소 다듬기. c = 4점(시계 방향). 각 변에서 법선 방향 밝기 변화(안 → 밖으로 밝아짐)가 가장 큰 곳을 찾아
 * 직선을 맞추고 이웃 변의 교점을 새 꼭짓점으로. 실패하거나 원래 점에서 너무 멀면 null.
 */
export function refineQuad(g, w, h, c) {
  const cx = (c[0].x + c[1].x + c[2].x + c[3].x) / 4, cy = (c[0].y + c[1].y + c[2].y + c[3].y) / 4;
  const lines = [];
  const prof = new Float64Array(64);
  let sideSum = 0;
  for (let s = 0; s < 4; s++) {
    const a = c[s], b = c[(s + 1) % 4];
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    if (len < 6) return null;
    sideSum += len;
    let nx = dy / len, ny = -dx / len;
    if (((a.x + b.x) / 2 - cx) * nx + ((a.y + b.y) / 2 - cy) * ny < 0) { nx = -nx; ny = -ny; }
    const range = Math.max(1, Math.min(3, (len / 8) * 0.8)); // 한 칸(len/8)보다 좁게: 안쪽 비트·바깥 여백 끝을 잡지 않게
    const step = 0.25;
    const m = Math.min(prof.length - 2, Math.floor((2 * range) / step) + 3);
    const K = Math.max(4, Math.min(16, Math.round(len / 2)));
    let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, n = 0;
    for (let k = 0; k < K; k++) {
      const t = 0.12 + (0.76 * (k + 0.5)) / K;
      const px = a.x + dx * t, py = a.y + dy * t;
      const o0 = -range - step;
      for (let i = 0; i < m; i++) { const o = o0 + i * step; prof[i] = sample(g, w, h, px + nx * o, py + ny * o); }
      let best = 0, bi = -1;
      for (let i = 1; i < m - 1; i++) {
        const d = prof[i + 1] - prof[i - 1];
        if (d > best) { best = d; bi = i; }
      }
      if (bi < 2 || bi > m - 3 || best < 2) continue; // 가장자리에 걸리면(더 바깥에 진짜 경계) 쓰지 않음
      const dm = prof[bi] - prof[bi - 2], dp = prof[bi + 2] - prof[bi];
      const den = dm - 2 * best + dp;
      const sub = den < 0 ? (0.5 * (dm - dp)) / den : 0; // 미분의 포물선 꼭대기 (칸 단위)
      const o = o0 + (bi + Math.max(-1, Math.min(1, sub))) * step;
      const ex = px + nx * o, ey = py + ny * o;
      sx += ex; sy += ey; sxx += ex * ex; syy += ey * ey; sxy += ex * ey; n++;
    }
    if (n < 3) return null;
    const mx = sx / n, my = sy / n;
    const cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
    const ang = 0.5 * Math.atan2(2 * cxy, cxx - cyy); // 주성분 방향
    lines.push({ x: mx, y: my, ux: Math.cos(ang), uy: Math.sin(ang) });
  }
  const out = [];
  const lim = Math.max(1.5, Math.min(3, sideSum / 4 / 8)); // 한 칸 또는 3px
  for (let s = 0; s < 4; s++) {
    const L1 = lines[(s + 3) % 4], L2 = lines[s];
    const det = L1.ux * L2.uy - L1.uy * L2.ux;
    if (Math.abs(det) < 1e-6) return null;
    const t = ((L2.x - L1.x) * L2.uy - (L2.y - L1.y) * L2.ux) / det;
    const p = { x: L1.x + L1.ux * t, y: L1.y + L1.uy * t };
    if (Math.hypot(p.x - c[s].x, p.y - c[s].y) > lim) return null;
    out.push(p);
  }
  return out;
}

/**
 * 사각형 c(시계 방향 4점) 안의 표식 비트를 읽는다.
 * 칸 가운데 한 점씩 읽어 흰 여백 고리까지 10×10 격자를 만들고, 흐림으로 이웃 칸과 섞인 만큼을 되돌린다:
 *   v' = v + sharpen × (v − 상하좌우 이웃 평균)   (작은 칸이 흐려지면 흰 칸은 어두워지고 검은 칸은 밝아지므로)
 * 문턱 = 검은 테두리 칸(원래 값) 중앙값과 흰 여백 고리 중앙값의 가운데. 테두리(되돌린 값)는 모두 문턱 아래여야 한다.
 * 합성 시험(4m, 흐림 1px)에서 칸 전체 평균 61% → 가운데 + 되돌리기(3) 100% (보고서 참고).
 * @param {{ codes: object, codeList: string[], markSize: number }} dict js-aruco2 사전
 * @param {{ maxHamming?: number, quietCells?: number, sharpen?: number, minContrast?: number }} o quietCells = 흰 여백 폭(칸 단위)
 * @returns {{ id, dist, corners, contrast } | null} corners = 표식 왼쪽 위부터 시계 방향으로 돌린 c
 */
export function decodeMarker(g, w, h, c, dict, { maxHamming = 0, quietCells = 1, sharpen = 3, minContrast = 12 } = {}) {
  const n = dict.markSize; // 8 (테두리 포함)
  const Hm = solve4([[0, 0, c[0].x, c[0].y], [n, 0, c[1].x, c[1].y], [n, n, c[2].x, c[2].y], [0, n, c[3].x, c[3].y]]);
  if (!Hm) return null;
  const at = (u, v) => {
    const Z = Hm[6] * u + Hm[7] * v + Hm[8];
    return sample(g, w, h, (Hm[0] * u + Hm[1] * v + Hm[2]) / Z, (Hm[3] * u + Hm[4] * v + Hm[5]) / Z);
  };
  // 격자 G: 칸 −1(여백 고리)…n(여백 고리). 고리는 여백 가운데(칸 경계에서 quietCells/2 바깥)를 읽는다
  const N = n + 2;
  const G = new Float64Array(N * N);
  const q = Math.min(1, quietCells) / 2;
  const pos = (k) => (k < 0 ? -q : k >= n ? n + q : k + 0.5);
  for (let j = -1; j <= n; j++) for (let i = -1; i <= n; i++) G[(j + 1) * N + (i + 1)] = at(pos(i), pos(j));
  const cell = (i, j) => G[(j + 1) * N + (i + 1)];
  const border = [], ring = [];
  for (let k = -1; k <= n; k++) {
    ring.push(cell(k, -1), cell(k, n));
    if (k >= 0 && k < n) ring.push(cell(-1, k), cell(n, k));
  }
  for (let k = 0; k < n; k++) {
    border.push(cell(k, 0), cell(k, n - 1));
    if (k > 0 && k < n - 1) border.push(cell(0, k), cell(n - 1, k));
  }
  const black = quantile(border, 0.5), white = quantile(ring, 0.5);
  if (!(white - black >= minContrast)) return null; // 명암이 너무 약하면 읽지 않음
  const thr = (black + white) / 2;
  const sharp = (i, j) => {
    const v = cell(i, j);
    return v + sharpen * (v - (cell(i - 1, j) + cell(i + 1, j) + cell(i, j - 1) + cell(i, j + 1)) / 4);
  };
  for (let k = 0; k < n; k++) {
    if (sharp(k, 0) > thr || sharp(k, n - 1) > thr || sharp(0, k) > thr || sharp(n - 1, k) > thr) return null; // 테두리는 모두 검정
  }
  const m = n - 2;
  const bits = [];
  for (let j = 1; j <= m; j++) for (let i = 1; i <= m; i++) bits.push(sharp(i, j) > thr ? 1 : 0);
  // 네 방향: 왼쪽 위 꼭짓점이 c[k]일 때의 비트 문자열
  let best = null;
  for (let k = 0; k < 4; k++) {
    let str = '';
    for (let v = 0; v < m; v++) for (let u = 0; u < m; u++) {
      // k번 꼭짓점에서 시작하는 틀의 (u, v) = 처음 틀(c[0]에서 u → c[1], v → c[3])의 어느 칸 (i, j)인가
      //  k=1: 원점 c[1], u → c[2] (+j), v → c[0] (−i)   k=2: 원점 c[2], u → c[3] (−i), v → c[1] (−j)   k=3: 원점 c[3], u → c[0] (−j), v → c[2] (+i)
      const [i, j] = k === 0 ? [u, v] : k === 1 ? [m - 1 - v, u] : k === 2 ? [m - 1 - u, m - 1 - v] : [v, m - 1 - u];
      str += bits[j * m + i];
    }
    const exact = dict.codes[str];
    if (exact) { best = { id: exact.id, dist: 0, k }; break; }
    if (maxHamming > 0) {
      for (let id = 0; id < dict.codeList.length; id++) {
        const code = dict.codeList[id];
        let d = 0;
        for (let t = 0; t < code.length && d <= maxHamming; t++) if (code[t] !== str[t]) d++;
        if (d <= maxHamming && (!best || d < best.dist)) best = { id, dist: d, k };
      }
    }
  }
  if (!best) return null;
  const k = best.k;
  return { id: best.id, dist: best.dist, corners: [c[k], c[(k + 1) % 4], c[(k + 2) % 4], c[(k + 3) % 4]], contrast: white - black };
}

const sideMean = (c) => (Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y) + Math.hypot(c[2].x - c[1].x, c[2].y - c[1].y)
  + Math.hypot(c[3].x - c[2].x, c[3].y - c[2].y) + Math.hypot(c[0].x - c[3].x, c[0].y - c[3].y)) / 4;

/**
 * 영상 점 (u, v)에서 영상 px → 무대 px 자코비안 (P3 AF-4). Hi = 무대 ← 영상 호모그래피 (3×3 행 우선 9개).
 * X = (h0·u + h1·v + h2)/w, w = h6·u + h7·v + h8 → ∂X/∂u = (h0·w − X·w·h6)/w² … (몫의 미분)
 * @returns {number[][] | null} [[∂X/∂u, ∂X/∂v], [∂Y/∂u, ∂Y/∂v]]
 */
export function aimJacobian(Hi, u, v) {
  if (!Hi) return null;
  const w = Hi[6] * u + Hi[7] * v + Hi[8];
  if (!(Math.abs(w) > 1e-12)) return null;
  const X = (Hi[0] * u + Hi[1] * v + Hi[2]) / w, Y = (Hi[3] * u + Hi[4] * v + Hi[5]) / w;
  return [
    [(Hi[0] - X * Hi[6]) / w, (Hi[1] - X * Hi[7]) / w],
    [(Hi[3] - Y * Hi[6]) / w, (Hi[4] - Y * Hi[7]) / w],
  ];
}

/**
 * @param {{ markers: {dict, size, layout}, paint: {x, y, w, h}, cam?: object }} o
 *   markers.layout = [[id, x, y], ...] 무대 좌표 (표식 검은 정사각형 왼쪽 위), size = 한 변(px)
 */
export function createCamTracker({ markers, paint, cam = {} }) {
  const opt = {
    ...CAM_DEFAULTS, ...cam, q: { ...CAM_DEFAULTS.q, ...cam.q }, adaptive: { ...CAM_DEFAULTS.adaptive, ...cam.adaptive },
    adaptive2: cam.adaptive2 === null ? null : { ...CAM_DEFAULTS.adaptive2, ...cam.adaptive2 },
  };
  const S = markers.size;
  /** id → 무대 꼭짓점 4개 (왼쪽 위부터 시계 방향) */
  const stageCorners = new Map(markers.layout.map(([id, x, y]) => [id, [[x, y], [x + S, y], [x + S, y + S], [x, y + S]]]));
  // js-aruco2 검출기는 후보 사각형 찾기에만 쓰고, 비트는 decodeMarker가 읽는다 (같은 사전)
  const detector = new AR.Detector({ dictionaryName: markers.dict || 'ARUCO_MIP_36h12', maxHammingDistance: opt.maxHamming + 1 });
  const dict = detector.dictionary;
  const quietCells = (markers.quiet ?? S / 8) / (S / 8); // 흰 여백 폭 (칸 단위, 112/14 = 1칸)
  const dec = { maxHamming: opt.maxHamming, quietCells, sharpen: opt.sharpen };

  // 크기별 작업 버퍼 (프레임마다 새로 만들지 않음)
  let bw = 0, bh = 0, grayBuf = null, roiBuf = null;
  const grey = new CV.Image(), thres = new CV.Image();
  let binary = null;
  const ensure = (w, h) => {
    if (w === bw && h === bh) return;
    bw = w; bh = h;
    grayBuf = new Uint8Array(w * h);
    roiBuf = new Uint8Array(w * h);
    thres.data = new Uint8Array(w * h);
    binary = new Int32Array((w + 2) * (h + 2)); // findContours가 음수 표시를 쓰므로 부호 있는 32비트
  };

  const times = [];
  let prevRoi = null; // 이전 프레임 표식이 있던 영역 (영상 px)
  let frames = 0;
  let lastGray = null;

  /** 영역 하나에서 후보 사각형 찾기 → [[{x, y}×4], ...] (전체 영상 좌표, 시계 방향) */
  function candidatesIn(g, w, h, r, ad = opt.adaptive) {
    let data = g, rw = w, rh = h;
    if (r) {
      rw = r.x1 - r.x0; rh = r.y1 - r.y0;
      for (let y = 0; y < rh; y++) roiBuf.set(g.subarray((r.y0 + y) * w + r.x0, (r.y0 + y) * w + r.x0 + rw), y * rw);
      data = roiBuf.subarray(0, rw * rh);
    }
    grey.width = rw; grey.height = rh; grey.data = data;
    thres.width = rw; thres.height = rh;
    const t = thres.data;
    thres.data = t.subarray(0, rw * rh);
    CV.adaptiveThreshold(grey, thres, ad.kernel, ad.threshold);
    const contours = CV.findContours(thres, binary);
    thres.data = t;
    let cands = detector.findCandidates(contours, rw * 0.01, 0.05, 10);
    cands = detector.clockwiseCorners(cands);
    cands = detector.notTooNear(cands, 10);
    const ox = r ? r.x0 : 0, oy = r ? r.y0 : 0;
    return cands.map((q) => q.map((p) => ({ x: p.x + ox, y: p.y + oy })));
  }

  /** 후보 → 다듬기 → 비트 읽기 → [{ id, corners, refined }] */
  function readMarkers(g, w, h, cands) {
    const out = [];
    for (const q of cands) {
      const r = opt.refine ? refineQuad(g, w, h, q) : null;
      let m = r && decodeMarker(g, w, h, r, dict, dec);
      if (!m && r) m = decodeMarker(g, w, h, q, dict, dec); // 다듬기가 틀렸을 때
      if (m) out.push({ id: m.id, dist: m.dist, corners: m.corners, refined: !!r });
      else if (!r) {
        const m2 = decodeMarker(g, w, h, q, dict, dec);
        if (m2) out.push({ id: m2.id, dist: m2.dist, corners: m2.corners, refined: false });
      }
    }
    return out;
  }
  /**
   * 같은 표식을 두 번 찾은 것(같은 ID, 가운데가 한 변의 1/4 안)은 하나로 합친다: 다듬은 쪽을 남긴다.
   * 테두리 안쪽·바깥쪽 윤곽이 둘 다 후보가 되면 다듬은 뒤 같은 자리에 겹친다.
   */
  const center = (m) => [(m.corners[0].x + m.corners[2].x) / 2, (m.corners[0].y + m.corners[2].y) / 2];
  function merge(into, list) {
    for (const m of list) {
      const [mx, my] = center(m);
      const same = into.findIndex((f) => {
        if (f.id !== m.id) return false;
        const [fx, fy] = center(f);
        return Math.hypot(fx - mx, fy - my) < Math.max(4, sideMean(f.corners) / 4);
      });
      if (same < 0) into.push(m);
      else if (m.refined && !into[same].refined) into[same] = m;
    }
    return into;
  }
  /** 영역 하나에서 표식 읽기. 2개 미만이면 두 번째 이진화로 다시 (찾은 것은 합친다) */
  let second = 0;
  function detectIn(g, w, h, r) {
    const found = merge([], readMarkers(g, w, h, candidatesIn(g, w, h, r)));
    if (!opt.adaptive2 || found.filter((m) => stageCorners.has(m.id)).length >= 2) return found;
    second++;
    return merge(found, readMarkers(g, w, h, candidatesIn(g, w, h, r, opt.adaptive2)));
  }

  /**
   * 프레임 하나 처리.
   * @param {{ data: Uint8Array|Uint8ClampedArray, width: number, height: number, format?: 'gray'|'rgba' }} frame
   * @param {{ tCapture?: number, tCaptureLocal?: number, debug?: boolean }} [o]
   *   tCaptureLocal (P3 AF-1): 같은 촬영 시각을 폰 단조 시계(performance.now)로. 주면 결과에 그대로 싣는다.
   * @returns {{ ok, x, y, outside, q, n, ids, rms, maxMarkerPx, ms, tCapture, tCaptureLocal?, J?, reason?, roi, w, h, debug? }}
   *   J (P3 AF-4, ok일 때): 영상 중심에서 영상 px → 무대 px 자코비안 [[∂X/∂u, ∂X/∂v], [∂Y/∂u, ∂Y/∂v]] (H⁻¹를 해석 미분)
   *   homography (P3, ok일 때): 무대 px → 영상 px 호모그래피 (행 우선 9개, 정규화 그대로). 융합이 벽의 법선·거리를 구한다
   */
  function process(frame, { tCapture = null, tCaptureLocal = null, debug = false } = {}) {
    const t0 = now();
    const w = frame.width, h = frame.height;
    ensure(w, h);
    const g = frame.format === 'rgba' || frame.data.length === w * h * 4 ? rgbaToGray(frame.data, w, h, grayBuf) : frame.data;
    lastGray = g;
    frames++;

    // 느리면 이전 영역부터 (실패하면 전체)
    const slow = opt.roi && prevRoi && times.length >= 5 && quantile(times, 0.5) > opt.roiSlowMs;
    let usedRoi = false;
    let raw = null;
    if (slow) {
      raw = detectIn(g, w, h, prevRoi);
      usedRoi = true;
      if (raw.filter((m) => stageCorners.has(m.id)).length < 2) { raw = detectIn(g, w, h, null); usedRoi = false; }
    } else raw = detectIn(g, w, h, null);

    // 모르는 ID·겹친 ID 버리기
    const count = new Map();
    for (const m of raw) count.set(m.id, (count.get(m.id) || 0) + 1);
    const rejected = [];
    const good = [];
    for (const m of raw) {
      if (!stageCorners.has(m.id)) rejected.push({ ...m, why: 'unknown' });
      else if (count.get(m.id) > 1) rejected.push({ ...m, why: 'dup' });
      else good.push(m);
    }
    const refined = good.filter((m) => m.refined).length;
    let maxMarkerPx = 0;
    for (const m of good) maxMarkerPx = Math.max(maxMarkerPx, sideMean(m.corners));

    const base = { ok: false, x: null, y: null, outside: false, q: 0, n: good.length, ids: good.map((m) => m.id), rms: null, maxMarkerPx: round(maxMarkerPx, 1), tCapture, roi: usedRoi, w, h, refined };
    if (tCaptureLocal != null) base.tCaptureLocal = tCaptureLocal;
    const finish = (res) => {
      const ms = now() - t0;
      times.push(ms);
      if (times.length > opt.statWindow) times.shift();
      res.ms = round(ms, 1);
      if (debug) res.debug = { markers: good.map((m) => ({ id: m.id, corners: m.corners.map((p) => [round(p.x, 2), round(p.y, 2)]), ok: !res.outliers?.has(m.id) })), rejected: rejected.map((m) => ({ id: m.id, why: m.why, corners: m.corners.map((p) => [p.x, p.y]) })), H: res.H || null };
      delete res.outliers;
      delete res.H;
      return res;
    };
    if (!good.length) return finish({ ...base, reason: raw.length ? 'unknown-ids' : 'no-markers' });
    if (maxMarkerPx < opt.minMarkerPx) return finish({ ...base, reason: 'small' });

    const pairs = [], owner = [];
    for (const m of good) {
      const sc = stageCorners.get(m.id);
      for (let k = 0; k < 4; k++) { pairs.push([sc[k][0], sc[k][1], m.corners[k].x, m.corners[k].y]); owner.push(m.id); }
    }
    let H = null, inl = null;
    if (pairs.length === 4) {
      H = solve4(pairs);
      inl = [0, 1, 2, 3];
    } else {
      const r = ransac(pairs, { thresh: opt.ransacPx, iters: opt.ransacIters, minInliers: Math.max(4, Math.ceil(pairs.length * 0.5)), seed: 1 });
      if (r) { H = r.H; inl = r.inliers; }
    }
    if (!H) return finish({ ...base, reason: pairs.length === 4 ? 'degenerate' : 'ransac' });
    const rms = reprojRms(H, inl.map((i) => pairs[i]));
    // 표식별 인라이어 꼭짓점 수 (3개 이상이면 쓴 표식)
    const per = new Map();
    for (const i of inl) per.set(owner[i], (per.get(owner[i]) || 0) + 1);
    const used = good.filter((m) => (per.get(m.id) || 0) >= 3).map((m) => m.id);
    const outliers = new Set(good.map((m) => m.id).filter((id) => !used.includes(id)));
    const res = { ...base, n: used.length, ids: used, rms: round(rms, 3), H, outliers };
    if (!(rms <= opt.maxRms)) return finish({ ...res, reason: 'rms' });
    const cxy = [(w - 1) / 2, (h - 1) / 2];
    const aimOf = (Hx) => { const iv = Hx && invert(Hx); return iv && apply(iv, cxy[0], cxy[1]); };
    const s = aimOf(H);
    if (!s) return finish({ ...res, reason: 'degenerate' });
    // 조준점 불확실성 (표식이 적을 때): 인라이어 꼭짓점을 하나씩 ε만큼 옮겨 다시 맞춘 조준점 변화로 기울기를 잰다
    let aimStd = null;
    if (used.length <= opt.aimStdMaxMarkers) {
      const P = inl.map((i) => [...pairs[i]]);
      const fit = (Q) => (Q.length === 4 ? solve4(Q) : solveDLT(Q));
      const H0 = fit(P) || H;
      const a0 = aimOf(H0) || s;
      const eps = 0.5;
      let v = 0;
      for (let k = 0; k < P.length && Number.isFinite(v); k++) for (const ax of [2, 3]) {
        P[k][ax] += eps;
        const a1 = aimOf(fit(P));
        P[k][ax] -= eps;
        if (!a1) { v = Infinity; break; }
        v += ((a1[0] - a0[0]) / eps) ** 2 + ((a1[1] - a0[1]) / eps) ** 2;
      }
      aimStd = Math.max(opt.cornerSigmaPx, rms / Math.SQRT2) * Math.sqrt(v);
      res.aimStd = Number.isFinite(aimStd) ? round(aimStd, 1) : null;
      if (!(aimStd <= opt.maxAimStdPx)) return finish({ ...res, reason: 'uncertain' });
    }
    const px = (s[0] - paint.x) / paint.w, py = (s[1] - paint.y) / paint.h;
    const outside = !(px >= 0 && px <= 1 && py >= 0 && py <= 1);
    const Q = opt.q;
    const q = outside ? Q.min : Q.min + (1 - Q.min) * Math.min(1, used.length / Q.fullMarkers) * Math.max(0, 1 - rms / opt.maxRms)
      * Math.min(1, maxMarkerPx / Q.fullPx) * (aimStd == null ? 1 : Math.max(0, 1 - aimStd / opt.maxAimStdPx));

    // 다음 프레임 영역: 쓴 표식 꼭짓점을 감싸는 상자 + 사방 roiMargin
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const m of good) if (used.includes(m.id)) for (const p of m.corners) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    const mx = (x1 - x0) * opt.roiMargin, my = (y1 - y0) * opt.roiMargin;
    prevRoi = { x0: Math.max(0, Math.floor(x0 - mx)), y0: Math.max(0, Math.floor(y0 - my)), x1: Math.min(w, Math.ceil(x1 + mx)), y1: Math.min(h, Math.ceil(y1 + my)) };
    if (prevRoi.x1 - prevRoi.x0 < 16 || prevRoi.y1 - prevRoi.y0 < 16) prevRoi = null;

    const J = aimJacobian(invert(H), cxy[0], cxy[1]); // 감도 초기값(융합 P3 AF-4)용. 반올림하지 않는다
    return finish({ ...res, ok: true, x: round(clamp01(px), 5), y: round(clamp01(py), 5), rawX: round(px, 5), rawY: round(py, 5), outside, q: round(q), ...(J && { J }), homography: Array.from(H) });
  }

  return {
    process,
    options: opt,
    /** 최근 statWindow 프레임의 처리 시간 (ms) */
    stats() {
      return { msMedian: quantile(times, 0.5), msP90: quantile(times, 0.9), frames, second, roi: prevRoi };
    },
    reset() { prevRoi = null; times.length = 0; },
    /** 마지막으로 처리한 회색 프레임 (작업 버퍼를 그대로 돌려준다: 다음 process 전에 복사해서 쓸 것) */
    lastGray() { return lastGray; },
  };
}
