// 호모그래피(평면 → 평면 사영 변환) 계산 (P2 W). DOM 없음: 폰 카메라 워커·표시 화면·Node 테스트가 함께 쓴다.
//
// H는 길이 9 배열(행 우선). 점 (x, y) → [X, Y, w] = H·[x, y, 1] → (X/w, Y/w). 마지막 원소 h33을 1로 맞춘다.
// 대응점 쌍 pairs = [[sx, sy, dx, dy], ...] (src → dst).
//
// - solve4: 정확히 4쌍 (닫힌 식: 사영 기저). warp.js의 matrix3d와 같은 결과 (테스트로 확인).
// - solveDLT: 4쌍 이상 최소제곱. 좌표 정규화(평균 0, 원점까지 평균 거리 √2) → h33 = 1로 둔 8×8 정규방정식.
//   SVD 없이 부분 피벗 가우스 소거로 푼다. 고윳값 분해가 필요 없어 Jacobi도 쓰지 않는다.
// - ransac: 4쌍을 뽑아 solve4 → 재투영 오차 thresh 안의 쌍을 세고, 가장 많은 쪽을 인라이어로 DLT 재적합.
//   난수는 시드로 고정할 수 있다 (같은 입력 = 같은 결과).
// 퇴화(세 점이 거의 일직선, 모든 점이 거의 한 줄)이면 null.

/** 시드가 같으면 같은 수열 (mulberry32, 0 ≤ x < 1) */
export function seededRandom(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 3×3 곱 (행 우선) */
export function mul(a, b) {
  const c = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) c[3 * i + j] = a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j];
  return c;
}

const adj = (m) => [
  m[4] * m[8] - m[5] * m[7], m[2] * m[7] - m[1] * m[8], m[1] * m[5] - m[2] * m[4],
  m[5] * m[6] - m[3] * m[8], m[0] * m[8] - m[2] * m[6], m[2] * m[3] - m[0] * m[5],
  m[3] * m[7] - m[4] * m[6], m[1] * m[6] - m[0] * m[7], m[0] * m[4] - m[1] * m[3],
];
const det3 = (m) => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
const frob = (m) => Math.sqrt(m.reduce((s, v) => s + v * v, 0));

/** h33 = 1로 맞춘다. h33이 0에 가까우면 크기 1로. 숫자가 아니면 null */
export function normalizeH(m) {
  if (!m || m.some((v) => !Number.isFinite(v))) return null;
  const n = frob(m);
  if (!(n > 0)) return null;
  const s = Math.abs(m[8]) > 1e-12 * n ? m[8] : n;
  return m.map((v) => v / s);
}

/** 점 하나 옮기기. w가 0에 가까우면(무한 원점) null */
export function apply(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  if (!(Math.abs(w) > 1e-12)) return null;
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/** 역변환. 특이하면 null */
export function invert(H) {
  const d = det3(H);
  const n = frob(H);
  if (!(Math.abs(d) > 1e-14 * n * n * n)) return null;
  return normalizeH(adj(H));
}

/** 재투영 오차 RMS (px, dst 기준): sqrt(평균 |H·src − dst|²). 옮길 수 없는 점이 있으면 Infinity */
export function reprojRms(H, pairs) {
  if (!H || !pairs.length) return Infinity;
  let s = 0;
  for (const [sx, sy, dx, dy] of pairs) {
    const p = apply(H, sx, sy);
    if (!p) return Infinity;
    s += (p[0] - dx) ** 2 + (p[1] - dy) ** 2;
  }
  return Math.sqrt(s / pairs.length);
}

// ── 퇴화 판정 ──

/** 세 점이 이루는 삼각형 넓이 × 2 */
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/**
 * 4점 중 어느 세 점이 거의 일직선이면 true. 기준: 삼각형 넓이×2 < minArea × (네 점 크기)²,
 * 크기 = 중심에서 평균 거리. minArea 1e-6이면 1000px 크기에서 높이 약 1e-3px 미만.
 */
export function quadDegenerate(p, minArea = 1e-6) {
  const cx = (p[0][0] + p[1][0] + p[2][0] + p[3][0]) / 4, cy = (p[0][1] + p[1][1] + p[2][1] + p[3][1]) / 4;
  const s = p.reduce((a, q) => a + Math.hypot(q[0] - cx, q[1] - cy), 0) / 4;
  if (!(s > 0)) return true;
  const lim = minArea * s * s;
  return Math.abs(cross(p[0], p[1], p[2])) < lim || Math.abs(cross(p[0], p[1], p[3])) < lim
    || Math.abs(cross(p[0], p[2], p[3])) < lim || Math.abs(cross(p[1], p[2], p[3])) < lim;
}

/**
 * 점들이 거의 한 줄에 있는가: 공분산의 작은 고윳값 / 큰 고윳값 < minSpread² (표준편차 비율 < minSpread).
 * 2×2라 닫힌 식으로 구한다.
 */
function lineLike(pts, minSpread) {
  const n = pts.length;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of pts) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
  const tr = sxx + syy, disc = Math.sqrt(Math.max(0, ((sxx - syy) / 2) ** 2 + sxy * sxy));
  const big = tr / 2 + disc, small = tr / 2 - disc;
  return !(big > 0) || small < minSpread * minSpread * big;
}

// ── 4쌍: 사영 기저 (warp.js와 같은 방법) ──

/** 표준 사영 기저 e1, e2, e3, (1,1,1)을 점 p0, p1, p2, p3으로 보내는 행렬 */
function basis(p) {
  const m = [p[0][0], p[1][0], p[2][0], p[0][1], p[1][1], p[2][1], 1, 1, 1];
  const a = adj(m);
  const x = p[3][0], y = p[3][1];
  const v = [a[0] * x + a[1] * y + a[2], a[3] * x + a[4] * y + a[5], a[6] * x + a[7] * y + a[8]];
  return [m[0] * v[0], m[1] * v[1], m[2] * v[2], m[3] * v[0], m[4] * v[1], m[5] * v[2], v[0], v[1], v[2]];
}

/**
 * 정확히 4쌍으로 H를 구한다 (src 4점 → dst 4점). 어느 세 점이라도 거의 일직선이면 null.
 * @param {number[][]} pairs [[sx, sy, dx, dy] × 4]
 */
export function solve4(pairs, { minArea = 1e-6 } = {}) {
  if (!pairs || pairs.length !== 4) return null;
  const src = pairs.map((q) => [q[0], q[1]]), dst = pairs.map((q) => [q[2], q[3]]);
  if (quadDegenerate(src, minArea) || quadDegenerate(dst, minArea)) return null;
  return normalizeH(mul(basis(dst), adj(basis(src))));
}

// ── 4쌍 이상: 정규화 DLT ──

/** 평균 0, 원점까지 평균 거리 √2로 옮기는 행렬 (행 우선) */
function normTransform(pts) {
  const n = pts.length;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= n; my /= n;
  let d = 0;
  for (const [x, y] of pts) d += Math.hypot(x - mx, y - my);
  d /= n;
  if (!(d > 0)) return null;
  const s = Math.SQRT2 / d;
  return [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1];
}

/** 대칭 8×8 A·x = b, 부분 피벗 가우스 소거. 피벗이 대각 최댓값의 minPivot배 미만이면 null (특이) */
function solveLinear(A, b, n, minPivot) {
  let maxDiag = 0;
  for (let i = 0; i < n; i++) maxDiag = Math.max(maxDiag, Math.abs(A[i * n + i]));
  if (!(maxDiag > 0)) return null;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r * n + c]) > Math.abs(A[p * n + c])) p = r;
    if (!(Math.abs(A[p * n + c]) > minPivot * maxDiag)) return null;
    if (p !== c) {
      for (let k = 0; k < n; k++) { const t = A[c * n + k]; A[c * n + k] = A[p * n + k]; A[p * n + k] = t; }
      const t = b[c]; b[c] = b[p]; b[p] = t;
    }
    const piv = A[c * n + c];
    for (let r = c + 1; r < n; r++) {
      const f = A[r * n + c] / piv;
      if (f === 0) continue;
      for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
      b[r] -= f * b[c];
    }
  }
  const x = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r * n + k] * x[k];
    x[r] = s / A[r * n + r];
  }
  return x;
}

/**
 * 4쌍 이상 최소제곱 (정규화 DLT, h33 = 1).
 * @param {number[][]} pairs [[sx, sy, dx, dy], ...]
 * @param {{ minSpread?: number, minPivot?: number }} [opts] minSpread: 점들이 한 줄로 보이는 기준(짧은 축/긴 축 표준편차 비율)
 * @returns H 또는 null (쌍이 4개 미만, 한 줄, 특이)
 */
export function solveDLT(pairs, { minSpread = 1e-3, minPivot = 1e-10 } = {}) {
  if (!pairs || pairs.length < 4) return null;
  const src = pairs.map((q) => [q[0], q[1]]), dst = pairs.map((q) => [q[2], q[3]]);
  if (lineLike(src, minSpread) || lineLike(dst, minSpread)) return null;
  const Ts = normTransform(src), Td = normTransform(dst);
  if (!Ts || !Td) return null;
  const A = new Float64Array(64), b = new Float64Array(8);
  const r = new Float64Array(8);
  const add = (bv) => {
    for (let i = 0; i < 8; i++) {
      if (r[i] === 0) continue;
      for (let j = 0; j < 8; j++) A[i * 8 + j] += r[i] * r[j];
      b[i] += r[i] * bv;
    }
  };
  for (let i = 0; i < pairs.length; i++) {
    const x = Ts[0] * src[i][0] + Ts[2], y = Ts[4] * src[i][1] + Ts[5];
    const X = Td[0] * dst[i][0] + Td[2], Y = Td[4] * dst[i][1] + Td[5];
    // X·(h31 x + h32 y + 1) = h11 x + h12 y + h13,  Y·(…) = h21 x + h22 y + h23
    r.set([x, y, 1, 0, 0, 0, -x * X, -y * X]); add(X);
    r.set([0, 0, 0, x, y, 1, -x * Y, -y * Y]); add(Y);
  }
  const h = solveLinear(A, b, 8, minPivot);
  if (!h || h.some((v) => !Number.isFinite(v))) return null;
  const Hn = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  const TdInv = [1 / Td[0], 0, -Td[2] / Td[0], 0, 1 / Td[4], -Td[5] / Td[4], 0, 0, 1];
  return normalizeH(mul(mul(TdInv, Hn), Ts));
}

// ── RANSAC ──

/**
 * 이상한 쌍이 섞여 있어도 H를 찾는다.
 * @param {number[][]} pairs [[sx, sy, dx, dy], ...] (4쌍 이상)
 * @param {{ thresh?: number, iters?: number, minInliers?: number, seed?: number, random?: () => number, confidence?: number }} [opts]
 *   thresh: 인라이어 재투영 오차 (dst 단위, px). iters: 최대 반복. confidence: 이 확률로 충분히 뽑았으면 일찍 멈춤 (0이면 끝까지)
 * @returns {{ H, inliers: number[], rms: number, iters: number } | null} inliers = 쌍 번호, rms = 인라이어 재투영 오차
 */
export function ransac(pairs, { thresh = 3, iters = 200, minInliers = 4, seed = 1, random, confidence = 0.999 } = {}) {
  const n = pairs?.length ?? 0;
  if (n < 4) return null;
  const rnd = random || seededRandom(seed);
  const t2 = thresh * thresh;
  const err2 = (H, q) => {
    const p = apply(H, q[0], q[1]);
    return p ? (p[0] - q[2]) ** 2 + (p[1] - q[3]) ** 2 : Infinity;
  };
  const inliersOf = (H) => {
    const idx = [];
    let s = 0;
    for (let i = 0; i < n; i++) {
      const e = err2(H, pairs[i]);
      if (e <= t2) { idx.push(i); s += e; }
    }
    return { idx, s };
  };
  let best = null;
  let need = iters;
  let it = 0;
  const pick = [0, 0, 0, 0];
  for (; it < need; it++) {
    // 서로 다른 4개
    for (let k = 0; k < 4; k++) {
      let j;
      do j = Math.floor(rnd() * n); while (pick.slice(0, k).includes(j));
      pick[k] = j;
    }
    const H = solve4(pick.map((j) => pairs[j]));
    if (!H) continue;
    const r = inliersOf(H);
    if (!best || r.idx.length > best.idx.length || (r.idx.length === best.idx.length && r.s < best.s)) {
      best = { H, ...r };
      // 남은 반복 수: 인라이어 비율 w일 때 4개가 모두 인라이어일 확률 w⁴
      if (confidence > 0) {
        const w = r.idx.length / n;
        const p4 = w ** 4;
        if (p4 >= 1) need = Math.min(need, it + 1);
        else if (p4 > 0) need = Math.min(need, it + 1 + Math.ceil(Math.log(1 - confidence) / Math.log(1 - p4)));
      }
    }
  }
  const minN = Math.max(4, minInliers);
  if (!best || best.idx.length < minN) return null;
  // 인라이어로 다시 맞춘다 (최소제곱). 다시 맞춘 H로 인라이어가 바뀌면 두 번까지 더
  const fit = (idx) => (idx.length === 4 ? solve4(idx.map((i) => pairs[i])) : solveDLT(idx.map((i) => pairs[i])));
  let idx = best.idx;
  let H = fit(idx) || best.H;
  for (let round = 0; round < 2; round++) {
    const r = inliersOf(H);
    if (r.idx.length < minN || (r.idx.length === idx.length && r.idx.every((v, k) => v === idx[k]))) break;
    const Hr = fit(r.idx);
    if (!Hr) break;
    H = Hr; idx = r.idx;
  }
  return { H, inliers: idx, rms: reprojRms(H, idx.map((i) => pairs[i])), iters: it };
}
