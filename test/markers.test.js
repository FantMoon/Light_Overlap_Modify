// 카메라 표식 (P2 X): SVG가 사전 비트와 같은지, 배치가 띠·여백·안내·QR 규칙을 지키는지, 라이브러리로 다시 읽히는지
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, markerLayout, calibDotsLayout } from '../server/config.js';
import { markerSvg, parseMarkerSvg, dictionary } from '../public/display/markers.js';
import { AR } from '../public/vendor/js-aruco2/aruco.esm.js';

const { size, quiet, layout, dict } = config.markers;

test('표식 SVG: 사전 비트 그대로 (6×6, 흰 칸 = 1), 순수 #000/#fff, crispEdges, 정수 px, 흰 사각형 140px', () => {
  const d = dictionary(dict);
  assert.equal(d.codeList.length, 250);
  for (const id of [...layout.map(([i]) => i), 100, 249]) {
    const svg = markerSvg(id, { size, quiet, dict });
    assert.match(svg, /shape-rendering="crispEdges"/);
    const fills = new Set([...svg.matchAll(/fill="([^"]+)"/g)].map((m) => m[1]));
    assert.deepEqual([...fills].sort(), ['#000', '#fff']);
    for (const [, v] of svg.matchAll(/\s(?:x|y|width|height)="([^"]+)"/g)) assert.ok(Number.isInteger(Number(v)), `정수 px: ${v}`);
    const p = parseMarkerSvg(svg, { size, quiet });
    assert.equal(p.box, size + 2 * quiet);
    assert.equal(p.box, 140);
    assert.deepEqual([p.black.x, p.black.y, p.black.w, p.black.h], [quiet, quiet, size, size]);
    assert.equal(p.bits, d.codeList[id], `id ${id}`);
  }
});

test('라이브러리 generateSVG 자체도 사전 비트를 그린다 (10칸 = 여백 1 + 테두리 1 + 6 + 테두리 1 + 여백 1)', () => {
  const d = dictionary(dict);
  for (const id of [0, 7, 13, 200]) {
    const svg = d.generateSVG(id);
    assert.match(svg, /viewBox="0 0 10 10"/);
    const grid = Array.from({ length: 6 }, () => Array(6).fill('0'));
    for (const [, x, y] of svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="1" height="1" fill="white"\/>/g)) grid[y - 2][x - 2] = '1';
    assert.equal(grid.map((r) => r.join('')).join(''), d.codeList[id]);
  }
});

test('Q4 비교용 120/10도 같은 140px 흰 사각형에 정수 px로 그린다. 칸이 정수가 아니면 거절', () => {
  const p = parseMarkerSvg(markerSvg(5, { size: 120, quiet: 10 }), { size: 120, quiet: 10 });
  assert.equal(p.box, 140);
  assert.deepEqual([p.black.x, p.black.w], [10, 120]);
  assert.equal(p.bits, dictionary().codeList[5]);
  assert.throws(() => markerSvg(5, { size: 100, quiet: 20 }), /정수/);
});

test('배치: ID 0~13이 겹치지 않고, 위 0~7·아래 8~13, 흰 사각형이 띠 안·서로 떨어짐·안내와 QR 밖. 기본값 결과는 config 주석과 같다', () => {
  const ids = layout.map(([id]) => id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(layout.filter(([, , y]) => y < config.paint.y).map(([id]) => id), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(layout.filter(([, , y]) => y > config.paint.y).map(([id]) => id), [8, 9, 10, 11, 12, 13]);
  assert.deepEqual(layout, [[0, 64, 14], [1, 304, 14], [2, 544, 14], [3, 784, 14], [4, 1024, 14], [5, 1264, 14], [6, 1504, 14], [7, 1744, 14],
    [8, 514, 954], [9, 694, 954], [10, 874, 954], [11, 1054, 954], [12, 1234, 954], [13, 1414, 954]]);
  const box = (x, y) => [x - quiet, y - quiet, x + size + quiet, y + size + quiet];
  for (const [i, [, xa, ya]] of layout.entries()) {
    for (const [, xb, yb] of layout.slice(i + 1)) {
      const a = box(xa, ya), b = box(xb, yb);
      const apart = a[2] + 20 <= b[0] || b[2] + 20 <= a[0] || a[3] <= b[1] || b[3] <= a[1];
      assert.ok(apart, '흰 사각형끼리 20px 이상');
    }
  }
  // 120/10도 같은 규칙으로 배치된다 (Q4 비교)
  const alt = markerLayout({ stage: config.stage, paint: config.paint, band: config.band, size: 120, quiet: 10, minGap: 20, top: 8, bottom: 6 });
  assert.deepEqual(alt[0], [0, 60, 10]);
  assert.deepEqual(alt[8], [8, 510, 950]);
});

test('보정 점: 그림 영역 10/50/90% 3×3, 무대 좌표', () => {
  assert.deepEqual(config.calibDots.points, calibDotsLayout(config.paint));
  assert.deepEqual(config.calibDots.points.slice(0, 3), [[192, 220], [960, 220], [1728, 220]]);
  assert.deepEqual(config.calibDots.points[8], [1728, 860]);
  assert.deepEqual([config.calibDots.dot, config.calibDots.ring], [24, 8]);
});

test('그린 표식을 js-aruco2(ES 모듈, 엄격 모드)가 다시 읽는다: ID와 꼭짓점 순서 = 표식 왼쪽 위부터 시계 방향', () => {
  // 표식 3개를 칸당 5px로 회색 RGBA 이미지에 그린다 (흰 사각형 + 종이색 배경)
  const scale = 5 / 14; // 14px 칸 → 5px
  const W = 420, H = 140;
  const rgba = new Uint8ClampedArray(W * H * 4).fill(235);
  const put = (x0, y0, w, h, v) => {
    for (let y = Math.round(y0); y < Math.round(y0 + h); y++) for (let x = Math.round(x0); x < Math.round(x0 + w); x++) {
      const i = (y * W + x) * 4;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = v;
    }
  };
  const placed = [[2, 20, 40], [9, 160, 40], [13, 300, 40]];
  for (const [id, ox, oy] of placed) {
    const p = parseMarkerSvg(markerSvg(id, { size, quiet }), { size, quiet });
    for (const r of p.rects) put(ox + r.x * scale, oy + r.y * scale, r.w * scale, r.h * scale, r.fill === '#000' ? 20 : 250);
  }
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  const det = new AR.Detector({ dictionaryName: dict, maxHammingDistance: 1 }); // tau 1 = 정확히 같은 것만
  const found = det.detect({ width: W, height: H, data: rgba }).sort((a, b) => a.corners[0].x - b.corners[0].x);
  assert.deepEqual(found.map((m) => m.id), [2, 9, 13]);
  for (const [k, m] of found.entries()) {
    const [, ox, oy] = placed[k];
    const tl = { x: ox + quiet * scale, y: oy + quiet * scale }, s = size * scale;
    const want = [[tl.x, tl.y], [tl.x + s, tl.y], [tl.x + s, tl.y + s], [tl.x, tl.y + s]]; // 왼쪽 위 → 오른쪽 위 → 오른쪽 아래 → 왼쪽 아래
    m.corners.forEach((c, i) => assert.ok(Math.hypot(c.x - want[i][0], c.y - want[i][1]) < 2, `id ${m.id} 꼭짓점 ${i}: ${c.x},${c.y} vs ${want[i]}`));
  }
});
