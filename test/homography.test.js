// 호모그래피 (P2 W): solve4 · solveDLT · ransac · apply · invert · reprojRms
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solve4, solveDLT, ransac, apply, invert, reprojRms, mul, seededRandom, quadDegenerate } from '../public/shared/homography.js';
import { matrix3d } from '../public/display/warp.js';

/** 벽(무대 px) → 카메라 영상(px) H: 거리 d(m), yaw·pitch·roll(°), 무대 가로 widthM, 영상 w×h, 가로 시야각 fov */
function cameraH({ d = 3, yaw = 0, pitch = 0, roll = 0, widthM = 3, stageW = 1920, stageH = 1080, w = 640, h = 480, fov = 60, aimX = 0.5, aimY = 0.5 } = {}) {
  const m = widthM / stageW; // m/px
  const f = w / 2 / Math.tan((fov * Math.PI) / 360);
  const [a, b, c] = [yaw, pitch, roll].map((v) => (v * Math.PI) / 180);
  // 카메라 좌표: x 오른쪽, y 아래, z 앞(벽 쪽). 벽 점 Pw = (X, Y, 0) (m, 무대 왼쪽 위 기준, Y 아래)
  const Ry = [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
  const Rx = [1, 0, 0, 0, Math.cos(b), -Math.sin(b), 0, Math.sin(b), Math.cos(b)];
  const Rz = [Math.cos(c), -Math.sin(c), 0, Math.sin(c), Math.cos(c), 0, 0, 0, 1];
  const R = mul(Rz, mul(Rx, Ry)); // 세계 → 카메라
  // 카메라 중심을 겨눈 점 앞쪽 d에 둔다: 카메라 광축(R의 셋째 행)이 겨눈 점을 지나게
  const target = [aimX * stageW * m, aimY * stageH * m, 0];
  const zAxis = [R[6], R[7], R[8]];
  const C = [target[0] - d * zAxis[0], target[1] - d * zAxis[1], target[2] - d * zAxis[2]];
  const t = [-(R[0] * C[0] + R[1] * C[1] + R[2] * C[2]), -(R[3] * C[0] + R[4] * C[1] + R[5] * C[2]), -(R[6] * C[0] + R[7] * C[1] + R[8] * C[2])];
  const P = [R[0] * m, R[1] * m, t[0], R[3] * m, R[4] * m, t[1], R[6] * m, R[7] * m, t[2]]; // [r1 r2 t]·S
  const K = [f, 0, w / 2, 0, f, h / 2, 0, 0, 1];
  const H = mul(K, P);
  return H.map((v) => v / H[8]);
}
const relClose = (a, b, tol, msg) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= tol * Math.max(1, Math.abs(b[i])), `${msg} [${i}] ${v} vs ${b[i]}`));
const grid = (n, W = 1920, H = 1080) => {
  const out = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out.push([(W * (i + 0.5)) / n, (H * (j + 0.5)) / n]);
  return out;
};
const pairsOf = (H, pts) => pts.map(([x, y]) => [x, y, ...apply(H, x, y)]);
function gauss(rnd) { // 박스-뮬러
  const u = Math.max(rnd(), 1e-12), v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

test('solve4: 아는 H로 옮긴 4점에서 H를 그대로 되찾는다 (여러 자세)', () => {
  const rnd = seededRandom(7);
  for (let k = 0; k < 50; k++) {
    const H = cameraH({ d: 2 + 4 * rnd(), yaw: -35 + 70 * rnd(), pitch: -20 + 40 * rnd(), roll: -15 + 30 * rnd() });
    const quad = [[100 + 300 * rnd(), 100 + 200 * rnd()], [1500 + 300 * rnd(), 80 + 200 * rnd()], [120 + 300 * rnd(), 800 + 200 * rnd()], [1550 + 300 * rnd(), 850 + 200 * rnd()]];
    const got = solve4(pairsOf(H, quad));
    relClose(got, H, 1e-9, `자세 ${k}`);
  }
});

test('solve4는 warp.js의 matrix3d와 1e-9 안에서 같다 (warp.js는 그대로)', () => {
  const rnd = seededRandom(11);
  for (let k = 0; k < 30; k++) {
    const src = [[0, 0], [1920, 0], [0, 1080], [1920, 1080]];
    const dst = src.map(([x, y]) => [x * (0.6 + 0.3 * rnd()) + 200 * rnd(), y * (0.6 + 0.3 * rnd()) + 150 * rnd()]);
    const css = matrix3d(src, dst).match(/matrix3d\((.*)\)/)[1].split(',').map(Number);
    // matrix3d는 열 우선 4×4: [h11 h21 0 h31, h12 h22 0 h32, 0 0 1 0, h13 h23 0 h33]
    const fromCss = [css[0], css[4], css[12], css[1], css[5], css[13], css[3], css[7], css[15]];
    const H = solve4(src.map((s, i) => [...s, ...dst[i]]));
    relClose(H, fromCss, 1e-9, `사각형 ${k}`);
  }
});

test('solveDLT: 30점에서 정확한 H, 잡음 σ = 0.5px(2차원 RMS)면 재투영 RMS ≈ 0.5, 참 위치 오차는 더 작다', () => {
  const H = cameraH({ d: 4, yaw: 25, pitch: -10, roll: 8 });
  const pts = grid(6).slice(0, 30);
  relClose(solveDLT(pairsOf(H, pts)), H, 1e-9, '잡음 없음');

  const rnd = seededRandom(3);
  const big = grid(12); // 144점
  const s = 0.5 / Math.SQRT2; // 축마다 σ → 2차원 RMS 0.5
  const noisy = pairsOf(H, big).map(([x, y, u, v]) => [x, y, u + s * gauss(rnd), v + s * gauss(rnd)]);
  const est = solveDLT(noisy);
  const rms = reprojRms(est, noisy);
  assert.ok(rms > 0.4 && rms < 0.6, `재투영 RMS ${rms}`);
  const truth = reprojRms(est, pairsOf(H, big));
  assert.ok(truth < 0.2, `참 위치와의 RMS ${truth}`);
});

test('ransac: 인라이어가 30%뿐이어도 찾고, 인라이어로 다시 맞춘다. 시드가 같으면 결과도 같다', () => {
  const H = cameraH({ d: 3, yaw: -20, pitch: 12, roll: -5 });
  const rnd = seededRandom(5);
  const inl = pairsOf(H, grid(6).slice(0, 18)).map(([x, y, u, v]) => [x, y, u + 0.3 * gauss(rnd), v + 0.3 * gauss(rnd)]);
  const out = Array.from({ length: 42 }, () => [1920 * rnd(), 1080 * rnd(), 640 * rnd(), 480 * rnd()]);
  // 섞는다
  const all = [...inl.map((p) => ({ p, ok: true })), ...out.map((p) => ({ p, ok: false }))].sort(() => rnd() - 0.5);
  const pairs = all.map((e) => e.p);
  const res = ransac(pairs, { thresh: 3, iters: 3000, minInliers: 8, seed: 42 });
  assert.ok(res, '찾음');
  const truthIdx = all.map((e, i) => (e.ok ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(res.inliers, truthIdx);
  assert.ok(res.rms < 1, `rms ${res.rms}`);
  assert.ok(reprojRms(res.H, truthIdx.map((i) => pairsOf(H, [all[i].p.slice(0, 2)])[0])) < 0.5);
  assert.deepEqual(ransac(pairs, { thresh: 3, iters: 3000, minInliers: 8, seed: 42 }), res, '같은 시드 = 같은 결과');
  assert.equal(ransac(out, { thresh: 3, iters: 300, minInliers: 8, seed: 1 }), null, '모두 이상하면 null');
});

test('거의 일직선인 점은 null (solve4·solveDLT·ransac)', () => {
  // 세 점이 한 줄
  assert.equal(solve4([[0, 0, 0, 0], [100, 100, 50, 50], [200, 200.00001, 100, 100], [0, 300, 0, 200]]), null);
  assert.equal(quadDegenerate([[0, 0], [100, 0], [0, 100], [100, 100]]), false);
  // dst 쪽이 한 줄
  assert.equal(solve4([[0, 0, 0, 0], [100, 0, 100, 0], [0, 100, 200, 0.00001], [100, 100, 300, 0]]), null);
  // 모든 점이 거의 한 줄 (1000px 위에 높이 1e-4px 흔들림)
  const rnd = seededRandom(9);
  const line = Array.from({ length: 20 }, (_, i) => { const x = i * 50; return [x, 0.5 * x + 1e-4 * (rnd() - 0.5), x * 0.3, 10 + x * 0.2 + 1e-4 * (rnd() - 0.5)]; });
  assert.equal(solveDLT(line), null);
  assert.equal(ransac(line, { iters: 100 }), null);
  // 한 점만 빼고 모두 한 줄 → 4점 중 세 점이 늘 한 줄이라 풀 수 없다
  const H = cameraH();
  const almost = pairsOf(H, [...Array.from({ length: 12 }, (_, i) => [100 + i * 140, 300 + i * 40]), [900, 1000]]);
  assert.equal(solveDLT(almost), null);
  assert.equal(solveDLT(pairsOf(H, [[0, 0], [10, 0], [0, 10]])), null, '3쌍');
});

test('apply · invert · reprojRms', () => {
  const H = cameraH({ d: 5, yaw: 30, pitch: 15, roll: 10 });
  const Hi = invert(H);
  const I = mul(H, Hi).map((v, _, a) => v / a[8]);
  relClose(I, [1, 0, 0, 0, 1, 0, 0, 0, 1], 1e-9, 'H·H⁻¹');
  for (const [x, y] of grid(5)) {
    const [u, v] = apply(H, x, y);
    const [bx, by] = apply(Hi, u, v);
    assert.ok(Math.hypot(bx - x, by - y) < 1e-7);
  }
  assert.equal(invert([1, 2, 3, 2, 4, 6, 0, 0, 1]), null, '특이 행렬');
  assert.equal(apply([1, 0, 0, 0, 1, 0, 1, 0, 0], 0, 5), null, 'w = 0');
  assert.equal(reprojRms(H, pairsOf(H, grid(3))), 0);
  assert.ok(Math.abs(reprojRms([1, 0, 0, 0, 1, 0, 0, 0, 1], [[0, 0, 3, 4]]) - 5) < 1e-12);
});
