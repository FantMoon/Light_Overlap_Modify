// 합성 카메라 프레임 (P2 Y-6): 무대(표식 띠 + 그림 영역)를 그리고, 임의의 자세로 폰 카메라에 비친 회색 영상을 만든다.
// 정답 조준점(영상 가운데가 가리키는 그림 영역 좌표)을 정확히 안다. 이름이 *.test.js가 아니므로 npm test가 따로 실행하지 않는다.
//
// 무대 1920×1080 (값 0~1 = 투사된 밝기 비율): 종이 0.92, 표식 흰 사각형 1.0·검정 0.0, 획(밝기 0.05~0.85, 띠에 닿는 어두운 획 포함), 보정 점 9개
// 카메라: 거리 d(m), yaw·pitch·roll(°), 짧은 변 short px, 짧은 변 시야각 fovShort(°). 화소 (i, j)의 중심 = (i, j), 주점 = 영상 가운데
// 화질: 흐림(가우스 σ px), 잡음(σ/255), 검은 수준(투사 검정의 밝기), DLP 줄무늬(행 방향 사인 진폭), 가림(띠 가로의 비율)
import { mul, apply, invert, seededRandom } from '../../public/shared/homography.js';
import { markerSvg, parseMarkerSvg } from '../../public/display/markers.js';

export { seededRandom };

export function gauss(rnd) {
  const u = Math.max(rnd(), 1e-12), v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const lerp = (a, b, t) => a + (b - a) * t;

/** 두께 있는 선분(둥근 끝)을 칠한다 */
function capsule(img, W, H, x0, y0, x1, y1, r, v, clip) {
  const minX = Math.max(clip.x0, Math.floor(Math.min(x0, x1) - r)), maxX = Math.min(clip.x1 - 1, Math.ceil(Math.max(x0, x1) + r));
  const minY = Math.max(clip.y0, Math.floor(Math.min(y0, y1) - r)), maxY = Math.min(clip.y1 - 1, Math.ceil(Math.max(y0, y1) + r));
  const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1e-9;
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / L2));
    const ex = x - (x0 + dx * t), ey = y - (y0 + dy * t);
    if (ex * ex + ey * ey <= r * r) img[y * W + x] = v;
  }
}
function disc(img, W, H, cx, cy, r, v) {
  for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(H - 1, Math.ceil(cy + r)); y++)
    for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(W - 1, Math.ceil(cx + r)); x++)
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) img[y * W + x] = v;
}

/**
 * 무대를 그린다.
 * @param {object} o
 * @param {{w,h}} o.stage @param {{x,y,w,h}} o.paint @param {{size, quiet, layout, dict}} o.markers
 * @param {number} [o.strokes] 그림 영역 안 무작위 획 수 @param {number} [o.darkTouch] 띠 경계에 붙은 어두운 획 수 (위·아래 각각)
 * @param {number[][]} [o.dots] 보정 점 (무대 좌표) @param {number} [o.occlusion] 띠 가로 중 가리는 비율 (0~1)
 * @returns {Float32Array} stage.w × stage.h
 */
export function renderStage({ stage, paint, markers, paper = 0.92, strokes = 12, darkTouch = 3, dots = null, dot = 24, ring = 8, occlusion = 0, rnd = seededRandom(1) }) {
  const W = stage.w, H = stage.h;
  const img = new Float32Array(W * H).fill(paper);
  const all = { x0: 0, y0: 0, x1: W, y1: H };
  const paintClip = { x0: paint.x, y0: paint.y, x1: paint.x + paint.w, y1: paint.y + paint.h };
  // 표식 (흰 사각형 + 검정 + 흰 비트), 정수 px
  const { size, quiet, layout, dict } = markers;
  for (const [id, mx, my] of layout) {
    const p = parseMarkerSvg(markerSvg(id, { size, quiet, dict }), { size, quiet });
    for (const r of p.rects) {
      const v = r.fill === '#000' ? 0 : 1;
      for (let y = my - quiet + r.y; y < my - quiet + r.y + r.h; y++) img.fill(v, y * W + mx - quiet + r.x, y * W + mx - quiet + r.x + r.w);
    }
  }
  // 그림 영역의 획 (밝기 0.05~0.85, 두께 8~34px)
  for (let k = 0; k < strokes; k++) {
    const v = lerp(0.05, 0.85, rnd()), r = lerp(4, 17, rnd());
    let x = paint.x + rnd() * paint.w, y = paint.y + rnd() * paint.h, a = rnd() * Math.PI * 2;
    const n = 4 + Math.floor(rnd() * 8);
    for (let i = 0; i < n; i++) {
      a += (rnd() - 0.5) * 1.2;
      const nx = x + Math.cos(a) * lerp(40, 160, rnd()), ny = y + Math.sin(a) * lerp(40, 160, rnd());
      capsule(img, W, H, x, y, nx, ny, r, v, paintClip);
      x = nx; y = ny;
    }
  }
  // 띠 경계에 닿는 어두운 획: 그림 영역 위·아래 가장자리를 따라 (표식 흰 여백 바로 옆)
  for (const edgeY of [paint.y, paint.y + paint.h - 1]) {
    for (let k = 0; k < darkTouch; k++) {
      const v = lerp(0.03, 0.2, rnd()), r = lerp(6, 17, rnd());
      const x0 = rnd() * W, len = lerp(300, 900, rnd());
      const y = edgeY === paint.y ? edgeY + r * 0.5 : edgeY - r * 0.5;
      capsule(img, W, H, x0, y, x0 + len, y + (rnd() - 0.5) * 20, r, v, paintClip);
    }
  }
  // 보정 점: 검은 원(지름 dot) + 흰 테두리(ring)
  for (const [x, y] of dots || []) {
    disc(img, W, H, x, y, dot / 2 + ring, 1);
    disc(img, W, H, x, y, dot / 2, 0);
  }
  // 가림: 띠마다 가로 occlusion 비율만큼 연속 구간을 사람 그림자처럼 (띠 높이 전체 + 그림 영역 쪽 조금)
  if (occlusion > 0) {
    for (const [y0, y1] of [[0, paint.y + 60], [paint.y + paint.h - 60, H]]) {
      const len = occlusion * W, x0 = rnd() * (W - len);
      const v = lerp(0.1, 0.4, rnd());
      for (let y = y0; y < y1; y++) for (let x = Math.floor(x0); x < Math.min(W, x0 + len); x++) img[y * W + x] = v + 0.03 * Math.sin(x * 0.05 + y * 0.03);
    }
  }
  void all;
  return img;
}

/**
 * 자세 → 무대(px) → 영상(px) 호모그래피. 카메라 광축이 그림 영역 aim(0~1)을 지나고 그 점까지 거리 d(m).
 * @returns {{ H: number[], w: number, h: number, f: number, truth: {x, y} }} truth = 정답 조준점 (그림 영역 0~1)
 */
export function cameraPose({ stage, paint, widthM = 3, d = 3, yaw = 0, pitch = 0, roll = 0, aim = [0.5, 0.5], short = 480, aspect = 16 / 9, portrait = true, fovShort = 50 }) {
  const w = portrait ? short : Math.round(short * aspect), h = portrait ? Math.round(short * aspect) : short;
  const f = short / 2 / Math.tan((fovShort * Math.PI) / 360);
  const m = widthM / stage.w; // m/px
  const [a, b, c] = [yaw, pitch, roll].map((v) => (v * Math.PI) / 180);
  const Ry = [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
  const Rx = [1, 0, 0, 0, Math.cos(b), -Math.sin(b), 0, Math.sin(b), Math.cos(b)];
  const Rz = [Math.cos(c), -Math.sin(c), 0, Math.sin(c), Math.cos(c), 0, 0, 0, 1];
  const R = mul(Rz, mul(Rx, Ry)); // 세계(벽: x 오른쪽, y 아래, z 벽 안쪽) → 카메라
  const sx = paint.x + aim[0] * paint.w, sy = paint.y + aim[1] * paint.h;
  const target = [sx * m, sy * m, 0];
  const C = [target[0] - d * R[6], target[1] - d * R[7], target[2] - d * R[8]];
  const t = [0, 1, 2].map((i) => -(R[3 * i] * C[0] + R[3 * i + 1] * C[1] + R[3 * i + 2] * C[2]));
  const P = [R[0] * m, R[1] * m, t[0], R[3] * m, R[4] * m, t[1], R[6] * m, R[7] * m, t[2]];
  const K = [f, 0, (w - 1) / 2, 0, f, (h - 1) / 2, 0, 0, 1];
  const H = mul(K, P).map((v, _, arr) => v / arr[8]);
  return { H, w, h, f, truth: { x: aim[0], y: aim[1] } };
}

/**
 * 영상을 만든다 (회색 Uint8Array, w×h).
 * @param {Float32Array} stageImg renderStage 결과 @param {{w,h}} stage
 * @param {object} cam cameraPose 결과
 * @param {{ ss?: number, blur?: number, noise?: number, black?: number, banding?: number, bandPeriod?: number, bandPhase?: number, ambient?: number, rnd?: () => number }} q
 *   black: 투사 검정의 밝기 (0.15~0.3), 흰색 = 1. banding: 행 방향 사인 진폭 (0~0.25). noise: σ (0~6, 0~255 단위). ambient: 무대 밖 벽 밝기
 */
export function renderFrame(stageImg, stage, cam, { ss = 2, blur = 1, noise = 2, black = 0.15, banding = 0, bandPeriod = 40, bandPhase = 0, ambient = 0.05, gain = 0.95, rnd = seededRandom(2) } = {}) {
  const { w, h } = cam;
  const W = stage.w, SH = stage.h;
  const inv = invert(cam.H);
  const out = new Float32Array(w * h);
  const offs = [];
  for (let a = 0; a < ss; a++) offs.push((a + 0.5) / ss - 0.5);
  const sampleStage = (x, y) => {
    if (x < 0 || y < 0 || x > W - 1 || y > SH - 1) return -1;
    const x0 = x | 0, y0 = y | 0, x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(SH - 1, y0 + 1);
    const fx = x - x0, fy = y - y0;
    return (stageImg[y0 * W + x0] * (1 - fx) + stageImg[y0 * W + x1] * fx) * (1 - fy) + (stageImg[y1 * W + x0] * (1 - fx) + stageImg[y1 * W + x1] * fx) * fy;
  };
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let s = 0;
      for (const oy of offs) for (const ox of offs) {
        const u = i + ox, v = j + oy;
        const Z = inv[6] * u + inv[7] * v + inv[8];
        let L;
        if (Z <= 0) L = ambient;
        else {
          const val = sampleStage((inv[0] * u + inv[1] * v + inv[2]) / Z, (inv[3] * u + inv[4] * v + inv[5]) / Z);
          L = val < 0 ? ambient : black + (1 - black) * val; // 투사: 검정도 black만큼 밝다
        }
        s += L;
      }
      out[j * w + i] = (s / (ss * ss)) * gain * (banding ? 1 + banding * Math.sin((2 * Math.PI * j) / bandPeriod + bandPhase) : 1);
    }
  }
  const img = blur > 0 ? gaussianBlur(out, w, h, blur) : out;
  const g = new Uint8Array(w * h);
  for (let k = 0; k < w * h; k++) g[k] = Math.max(0, Math.min(255, Math.round(img[k] * 255 + (noise ? noise * gauss(rnd) : 0))));
  return g;
}

/** 분리 가우스 흐림 */
export function gaussianBlur(src, w, h, sigma) {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp((-i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(w * h), dst = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += src[y * w + Math.min(w - 1, Math.max(0, x + i))] * k[i + r];
    tmp[y * w + x] = s;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x] * k[i + r];
    dst[y * w + x] = s;
  }
  return dst;
}

/** 범위 [a, b]에서 고르게 */
export const uniform = (rnd, a, b) => a + (b - a) * rnd();

/**
 * 장면 하나 (자세 + 화질)를 무작위로. preset: 'clean' (2~4m, 약한 흐림·잡음), 'hard' (5~6m, 줄무늬 25%, 검은 수준 0.3, 가림 50%), 'any' (지시의 전체 범위)
 */
export function randomScene(rnd, preset = 'any', over = {}) {
  const P = {
    clean: { d: [2, 4], blur: [0.5, 1.2], noise: [0, 2], black: [0.15, 0.15], banding: [0, 0], occlusion: [0, 0] },
    hard: { d: [5, 6], blur: [1, 3], noise: [2, 6], black: [0.3, 0.3], banding: [0.25, 0.25], occlusion: [0.5, 0.5] },
    any: { d: [2, 6], blur: [1, 3], noise: [0, 6], black: [0.15, 0.3], banding: [0, 0.25], occlusion: [0, 0.6] },
  }[preset];
  const pick = ([a, b]) => uniform(rnd, a, b);
  return {
    pose: { d: pick(P.d), yaw: uniform(rnd, -35, 35), pitch: uniform(rnd, -20, 20), roll: uniform(rnd, -15, 15), aim: [uniform(rnd, 0.08, 0.92), uniform(rnd, 0.1, 0.9)] },
    quality: { blur: pick(P.blur), noise: pick(P.noise), black: pick(P.black), banding: pick(P.banding), bandPeriod: uniform(rnd, 20, 90), bandPhase: uniform(rnd, 0, 6.28) },
    occlusion: pick(P.occlusion),
    ...over,
  };
}

/** 정답 조준점과 결과의 차이 (그림 영역 px) */
export const aimErrorPx = (res, truth, paint) => Math.hypot((res.rawX ?? res.x) * paint.w - truth.x * paint.w, (res.rawY ?? res.y) * paint.h - truth.y * paint.h);

export { apply };

/**
 * 회색 프레임들을 Y4M(4:2:0, 색 없음) 조각으로: 크롬 가짜 카메라(--use-file-for-fake-video-capture)에 넣는다 (E2E).
 * w·h는 짝수여야 한다. 크롬은 파일 끝에서 처음으로 돌아가 되풀이한다.
 * @param {Uint8Array[]} frames @returns {Buffer[]}
 */
export function y4mParts(frames, w, h, fps = 30) {
  if (w % 2 || h % 2) throw new Error('Y4M 4:2:0은 가로·세로가 짝수여야 함');
  const chroma = Buffer.alloc((w / 2) * (h / 2) * 2, 128);
  const parts = [Buffer.from(`YUV4MPEG2 W${w} H${h} F${fps}:1 Ip A1:1 C420jpeg\n`)];
  for (const f of frames) parts.push(Buffer.from('FRAME\n'), Buffer.from(f.buffer, f.byteOffset, f.byteLength), chroma);
  return parts;
}
