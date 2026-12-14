// 카메라 녹화 파일과 디버그 계산 (P2 Z, DOM 없음).
// 폰(camdebug.js)과 Node(test/camtrack.fixture.test.js, scripts/cam-eval.mjs)가 함께 쓴다.
//
// 녹화 파일 <이름>.gray (CompressionStream('gzip')이 있으면 <이름>.gray.gz):
//   [0..3]  헤더 JSON 길이 (uint32, little endian)
//   [4..]   헤더 JSON (UTF-8) { v: 1, w, h, frames, fps, t: [프레임별 ms, 첫 프레임 = 0] }
//   그다음  프레임 w×h 바이트씩 frames개 (회색 0~255, 행 우선) = 워커에 들어간 축소 프레임 그대로
// 짝 파일 <이름>.json에는 기기·렌즈·표식 배치·보정 점 등 메타데이터 (recordMeta).
//
// 영상은 폰에서 파일로 내려받기만 한다. 서버로 보내지 않는다.
import { apply, invert } from '../shared/homography.js';

const round = (v, k = 2) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** k) / 10 ** k);

/**
 * 녹화 파일 조각 (Blob이나 Buffer.concat에 그대로 넣는다. 24MB를 한 번 더 복사하지 않게 합치지 않는다)
 * @param {{ w: number, h: number, frames: Uint8Array[], times?: number[], fps?: number }} rec
 * @returns {Uint8Array[]} [헤더, 프레임…]
 */
export function packGray({ w, h, frames, times = [], fps = null }) {
  for (const f of frames) if (f.length !== w * h) throw new Error(`프레임 크기 ${f.length} ≠ ${w}×${h}`);
  const json = new TextEncoder().encode(JSON.stringify({ v: 1, w, h, frames: frames.length, fps, t: times }));
  const head = new Uint8Array(4 + json.length);
  new DataView(head.buffer).setUint32(0, json.length, true);
  head.set(json, 4);
  return [head, ...frames];
}

/**
 * 녹화 파일 읽기 (압축은 부르는 쪽에서 푼다)
 * @param {Uint8Array} bytes
 * @returns {{ header: object, frames: Uint8Array[] }} frames는 bytes의 subarray (복사 없음)
 */
export function unpackGray(bytes) {
  if (bytes.length < 4) throw new Error('녹화 파일이 너무 짧음');
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
  if (4 + n > bytes.length) throw new Error('헤더 길이가 파일보다 김');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + n)));
  const { w, h } = header;
  if (!(w > 0 && h > 0)) throw new Error('헤더에 w·h 없음');
  const size = w * h;
  const body = bytes.length - 4 - n;
  const count = Math.floor(body / size);
  if (header.frames != null && header.frames !== count) throw new Error(`프레임 수 ${count} ≠ 헤더 ${header.frames}`);
  const frames = [];
  for (let i = 0; i < count; i++) frames.push(bytes.subarray(4 + n + i * size, 4 + n + (i + 1) * size));
  return { header, frames };
}

/**
 * 녹화 메타데이터 (<이름>.json). 작업 지시의 필드 + 재현에 필요한 것(stage·보정 점 크기·프레임 시각)
 * @param {object} o
 */
export function recordMeta({ name, w, h, fps, frames, ua = '', lens = '', procShort, cfg = {}, note = '', gzip = false, times = [], extra = {} }) {
  return {
    w, h, fps, frames,
    device: String(ua).slice(0, 120),
    lens, procShort,
    markers: cfg.markers ?? {},
    paint: cfg.paint ?? {},
    calibDots: cfg.calibDots?.points ?? [],
    note,
    // 추가 (재현·평가용)
    name,
    file: `${name}.gray${gzip ? '.gz' : ''}`,
    stage: cfg.stage ?? null,
    calibDot: cfg.calibDots ? { dot: cfg.calibDots.dot, ring: cfg.calibDots.ring } : null,
    physicalWidthM: cfg.physicalWidthM ?? null,
    times,
    ...extra,
  };
}

/** 파일 이름에 쓸 수 있게: 글자·숫자·한글·점·밑줄·빼기만 남긴다 */
export const safeName = (s, fallback = 'cam') => String(s || '').trim().replace(/[^\w.\-가-힣]+/g, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 80) || fallback;

// ── 줄무늬 검사 ──

/**
 * 행별 밝기 (가로 가운데 x0~x1 비율만: 가장자리 어두워짐을 덜 탄다).
 * stat 'median'(기본): 행 중앙값. 줄무늬는 행 전체를 고르게 밝히거나 어둡게 하지만 그림·표식은 행의 일부만 덮으므로,
 *   중앙값이면 벽에 그림이 있어도 줄무늬만 남는다. 'mean': 행 평균 (작업 지시 그대로의 정의, 흰 벽에서는 같다)
 */
export function rowMeans(gray, w, h, { x0 = 0.2, x1 = 0.8, stat = 'median' } = {}) {
  const a = Math.floor(w * x0), b = Math.max(a + 1, Math.ceil(w * x1));
  const n = b - a, half = n / 2;
  const out = new Float64Array(h);
  const hist = new Uint32Array(256);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    if (stat === 'mean') {
      let s = 0;
      for (let x = a; x < b; x++) s += gray[o + x];
      out[y] = s / n;
      continue;
    }
    hist.fill(0);
    for (let x = a; x < b; x++) hist[gray[o + x]]++;
    let c = 0, v = 0;
    while (v < 255 && c + hist[v] < half) c += hist[v++];
    out[y] = v;
  }
  return out;
}

/** 넓은 이동 평균을 빼서 느린 밝기 변화(렌즈 가장자리·프로젝터 밝기 고르지 않음)를 없앤다 */
function detrend(p, win) {
  const n = p.length, half = Math.max(1, Math.floor(win / 2));
  const cs = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + p[i];
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half), b = Math.min(n, i + half + 1);
    out[i] = p[i] - (cs[b] - cs[a]) / (b - a);
  }
  return out;
}

const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** 밝은 행이 가장 길게 이어진 구간 [a, b): 투사 밖(어두운 벽)을 뺀다. 3행 이하 끊김은 잇는다 */
function litRun(level, { frac = 0.6, gap = 3 } = {}) {
  const sorted = [...level].sort((x, y) => x - y);
  const ref = sorted[Math.floor(sorted.length * 0.95)] || 0;
  let best = [0, 0], start = -1, dark = 0;
  for (let y = 0; y <= level.length; y++) {
    const lit = y < level.length && level[y] >= frac * ref;
    if (lit) { if (start < 0) start = y; dark = 0; continue; }
    if (start < 0) continue;
    if (y < level.length && ++dark <= gap) continue;
    const end = y - (y < level.length ? dark - 1 : 0);
    if (end - start > best[1] - best[0]) best = [start, end];
    start = -1; dark = 0;
  }
  return best;
}

/**
 * 줄무늬 크기와 주기 (Z-3).
 * 투사가 비친 밝은 행 구간만 쓴다 (평균 행 모양에서 가장 길게 이어진 밝은 구간, 32행 이상).
 * 행 밝기에서 느린 변화(렌즈 가장자리·투사 밝기 고르지 않음)는 넓은 이동 평균을 빼서 없앤다.
 * ratio    = 주된 주기 성분의 (최대 − 최소) / 평균 = 2 × 사인 진폭 / 평균, 프레임 중앙값.
 *            줄무늬가 사인 모양이면 작업 지시의 "(최대 − 최소) / 평균"과 같고, 벽의 그림·표식(주기가 없음)은 거의 들어가지 않는다.
 *            프레임마다 Hann 창 DFT, 프레임 평균 세기가 가장 큰 주파수 k*와 양옆 칸의 에너지로 진폭을 낸다.
 * rawRatio = 행 밝기 그대로 (최대 − 최소) / 평균 (작업 지시 그대로. 흰 곳만 비출 때만 뜻이 있다)
 * moving   = (프레임 − 전체 평균 행 모양)의 (최대 − 최소) / 평균: 프레임마다 흘러가는 줄무늬만
 * periodPx = 주된 주기 (4px ~ 구간/3)
 * @param {Float64Array[]} profiles rowMeans 결과들 (같은 높이)
 * @returns {null | { frames, rows: [a, b], ratio, ratioMax, rawRatio, moving, periodPx, warn }}
 */
export function bandingStats(profiles, { warn = 0.12 } = {}) {
  if (!profiles.length) return null;
  const h = profiles[0].length;
  const mean = new Float64Array(h);
  for (const p of profiles) for (let y = 0; y < h; y++) mean[y] += p[y] / profiles.length;
  const [a, b] = litRun(mean);
  const L = b - a;
  if (L < 32) return null;
  const win = Math.max(9, Math.round(L / 3));
  const kMin = 3, kMax = Math.floor(L / 4); // 주기 L/3 ~ 4px
  const hann = new Float64Array(L);
  for (let y = 0; y < L; y++) hann[y] = 0.5 - 0.5 * Math.cos((2 * Math.PI * y) / (L - 1));
  const frames = [];
  const total = new Float64Array(kMax + 1);
  for (const p0 of profiles) {
    const p = p0.subarray(a, b);
    let avg = 0;
    for (let y = 0; y < L; y++) avg += p[y] / L;
    if (!(avg > 1)) continue; // 거의 검정: 비율이 뜻이 없음
    const d = detrend(p, win);
    let lo = Infinity, hi = -Infinity, lo2 = Infinity, hi2 = -Infinity;
    for (let y = 0; y < L; y++) {
      lo = Math.min(lo, d[y]); hi = Math.max(hi, d[y]);
      const m = p[y] - mean[a + y];
      lo2 = Math.min(lo2, m); hi2 = Math.max(hi2, m);
    }
    const pw = new Float64Array(kMax + 1);
    for (let k = kMin; k <= kMax; k++) {
      const wk = (2 * Math.PI * k) / L;
      let re = 0, im = 0;
      for (let y = 0; y < L; y++) { const v = hann[y] * d[y]; re += v * Math.cos(wk * y); im += v * Math.sin(wk * y); }
      pw[k] = re * re + im * im;
      total[k] += pw[k];
    }
    frames.push({ avg, pw, raw: (hi - lo) / avg, moving: (hi2 - lo2) / avg });
  }
  if (!frames.length) return null;
  let best = kMin;
  for (let k = kMin; k <= kMax; k++) if (total[k] > total[best]) best = k;
  // Hann 창: 칸에 딱 맞는 사인 A cos(…)이면 |X(k*)| = AL/4, 양옆 칸 AL/8 → 세 칸 에너지 = A²L²·3/32
  const ratios = frames.map((f) => {
    let e = 0;
    for (let k = Math.max(kMin, best - 1); k <= Math.min(kMax, best + 1); k++) e += f.pw[k];
    return (2 * Math.sqrt((e * 32) / 3)) / L / f.avg;
  });
  const ratio = median(ratios);
  return {
    frames: frames.length, rows: [a, b],
    ratio: round(ratio, 4), ratioMax: round(Math.max(...ratios), 4),
    rawRatio: round(median(frames.map((f) => f.raw)), 4), moving: round(median(frames.map((f) => f.moving)), 4),
    periodPx: round(L / best, 1), warn: ratio > warn,
  };
}

// ── 시야각 측정 ──

/**
 * f(초점 거리, 영상 px)를 가정했을 때 H로부터 구한 카메라 ~ 벽 수직 거리 (m).
 * H(무대 m → 영상, 가운데 원점) ~ K [r1 r2 t], K = diag(f, f, 1). 거리 = |r3 · t|, r3 = r1 × r2
 */
function wallDistance(H, w, h, m, f) {
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  const col = (j) => {
    const k = j < 2 ? 1 / m : 1; // 무대 px → m
    return [((H[j] - cx * H[6 + j]) * k) / f, ((H[3 + j] - cy * H[6 + j]) * k) / f, H[6 + j] * k];
  };
  const a = col(0), b = col(1), c = col(2);
  const s = (Math.hypot(...a) + Math.hypot(...b)) / 2;
  if (!(s > 0)) return NaN;
  const r3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]].map((v) => v / (s * s));
  return Math.abs((r3[0] * c[0] + r3[1] * c[1] + r3[2] * c[2]) / s);
}

/**
 * 시야각 측정 (Z-4): 같은 프레임의 H(무대 → 영상)와 영상 크기로 화면 양끝이 무대의 어디에 닿는지 구하고,
 * 사람이 잰 거리(폰 ~ 벽, m)로 시야각을 추정한다.
 * 방법: 화소가 정사각형이고 광축이 영상 가운데라고 놓고, H를 K[r1 r2 t]로 풀었을 때 벽까지 거리가 입력한 거리와 같아지는 f를 찾는다.
 * 폰이 벽을 비스듬히 봐도 맞는다 (정면이 아니어도 됨). 무대 px → m는 투사면 가로(widthM) / stageW.
 * @param {number[]} H 무대 → 영상 (camtrack-core 디버그의 H, 행 우선 9개)
 * @param {number} w @param {number} h 처리 영상 크기
 * @param {{ stageW: number, widthM: number, distanceM: number }} o
 * @returns {null | { hDeg, vDeg, shortDeg, fShortPx, left, right, top, bottom, center }} left·right… = 영상 끝이 닿는 무대 px
 */
export function fovFromH(H, w, h, { stageW, widthM, distanceM }) {
  const iv = H && invert(H);
  if (!iv || !(distanceM > 0) || !(widthM > 0) || !(stageW > 0)) return null;
  const m = widthM / stageW; // m / 무대 px
  const short = Math.min(w, h);
  // 거리(f)는 작은 f에서 f에 비례해 늘다가, 비스듬하면 아주 큰 f에서 다시 준다 → 짧은 f부터 훑어 처음 넘는 곳을 이분법으로.
  // 훑는 범위: 짧은 변 시야각 약 118° ~ 14° (f = 0.3 ~ 4 × 짧은 변)
  const g = (f) => wallDistance(H, w, h, m, f) - distanceM;
  let lo = 0.3 * short, glo = g(lo), hi = null;
  if (!Number.isFinite(glo) || glo > 0) return null;
  for (let f = lo * 1.05; f <= 4 * short; f *= 1.05) {
    const gf = g(f);
    if (!Number.isFinite(gf)) return null;
    if (gf >= 0) { hi = f; break; }
    lo = f; glo = gf;
  }
  if (hi == null) return null;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2, gm = g(mid);
    if (!Number.isFinite(gm)) return null;
    if (gm < 0) lo = mid; else hi = mid;
  }
  const f = (lo + hi) / 2;
  const deg = (n) => round((2 * Math.atan(n / 2 / f) * 180) / Math.PI, 1);
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  const hit = (x, y) => { const s = apply(iv, x, y); return s ? [round(s[0], 0), round(s[1], 0)] : null; };
  // 화소 가운데 = 정수 → 영상 끝 = −0.5, w − 0.5
  return {
    hDeg: deg(w), vDeg: deg(h), shortDeg: deg(short), fShortPx: round(f, 0),
    left: hit(-0.5, cy), right: hit(w - 0.5, cy), top: hit(cx, -0.5), bottom: hit(cx, h - 0.5), center: hit(cx, cy),
  };
}

/**
 * 계산식 참고 표 (Y-5): 표식px ≈ 처리 짧은 변 × 표식 실제 크기 / (2 × 거리 × tan(짧은 변 시야각 / 2))
 * 표식 실제 크기 = markerPx / stageW × 투사면 가로(m)
 * @returns {{ distanceM, markerPx, cellPx }[]} cellPx = 표식 한 칸 (8칸)
 */
export function markerPxTable({ procShort, fovDeg, widthM, markerPx = 112, stageW = 1920, distances = [2, 3, 4, 5, 6] }) {
  const size = (markerPx / stageW) * widthM;
  const t = Math.tan((fovDeg * Math.PI) / 360);
  return distances.map((d) => {
    const px = (procShort * size) / (2 * d * t);
    return { distanceM: d, markerPx: round(px, 1), cellPx: round(px / 8, 1) };
  });
}
