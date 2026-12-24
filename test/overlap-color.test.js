// 개선안(2차 피드백 7·8): 겹친 자리의 새 색이 두 색과 확 구분되는지, 내 색끼리는 엉뚱한 색이 되지 않는지,
// 번짐 붓이 넓게 퍼지는 만큼 서버 획 상자(지우기·운영자 골라 지우기 때 다시 그리는 자리)도 넓은지, 예전 상자 목록은 한 번 다시 만드는지.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mixbox from 'mixbox';
import { distinctMix, toLab, labDist, DISTINCT } from '../public/shared/overlapcolor.js';
import { PALETTE, paletteLightness } from '../public/shared/palette.js';
import { lchToHex, hexToRgb } from '../public/shared/color.js';
import { strokeReach, BLEED_REACH, BOX_VERSION } from '../public/shared/brushreach.js';
import { createStore } from '../server/store.js';
import { createCanvasLog, strokeBox } from '../server/canvas.js';

const rgbOf = (h, range) => hexToRgb(lchToHex(paletteLightness(h, range), h, 75)).map((v) => v / 255);
const mixOf = (a, b) => mixbox.lerp(a.map((v) => v * 255), b.map((v) => v * 255), 0.5).map((v) => v / 255);
const hueOf = (l) => Math.atan2(l[2], l[1]);
const hueDiff = (p, q) => Math.abs(Math.atan2(Math.sin(hueOf(p) - hueOf(q)), Math.cos(hueOf(p) - hueOf(q))));

test('겹침 색: 팔레트 13색의 모든 짝에서 새 색이 두 색 모두와 확 다르다 (물감 섞기만 할 때보다)', () => {
  const cols = PALETTE.map(([h]) => rgbOf(h, [60, 80]));
  let worstNew = Infinity, worstOld = Infinity, hard = 0;
  for (let i = 0; i < cols.length; i++) for (let j = 0; j < cols.length; j++) {
    if (i === j) continue;
    const m = mixOf(cols[i], cols[j]);
    const A = toLab(cols[i]), B = toLab(cols[j]);
    const x = distinctMix(cols[i], cols[j], m, 0);
    assert.ok(x.every((v) => v >= 0 && v <= 1), '화면에 낼 수 있는 색');
    const dNew = Math.min(labDist(toLab(x), A), labDist(toLab(x), B));
    const dOld = Math.min(labDist(toLab(m), A), labDist(toLab(m), B));
    worstNew = Math.min(worstNew, dNew); worstOld = Math.min(worstOld, dOld);
    if (dNew < 0.08) hard++;
  }
  assert.ok(worstOld < 0.05, `예전(물감 섞기만): 거의 같은 색이 되는 짝이 있었다 (${worstOld.toFixed(3)})`);
  assert.ok(worstNew > DISTINCT - 0.01, `새: 가장 가까운 짝도 ${worstNew.toFixed(3)} (목표 ${DISTINCT})`);
  assert.equal(hard, 0, '구분이 어려운 짝 없음');
});

test('겹침 색: 내 색끼리(색상 같음)는 색상을 돌리지 않고 깊고 진한 같은 색이 된다', () => {
  for (const [h] of PALETTE) {
    const c = rgbOf(h, [60, 80]);
    const under = c.map((v) => v * 0.9); // 겹 바르기로 조금 어두워진 내 색
    const x = toLab(distinctMix(under, c, mixOf(under, c), 0));
    assert.ok(hueDiff(x, toLab(c)) < 0.05, `hue ${h}: 색상 그대로 (${(hueDiff(x, toLab(c)) * 57.3).toFixed(1)}°)`);
    assert.ok(x[0] <= toLab(c)[0], '조금 더 깊게');
  }
});

test('번짐 붓: 닿는 거리(굵기의 몇 배 + 최소 px)와 서버 획 상자가 같다', () => {
  assert.equal(strokeReach('brush', 18), 9);
  assert.equal(strokeReach('spray', 18), 9 * 1.3);
  assert.equal(strokeReach('bleed', 18), BLEED_REACH(9));
  assert.ok(BLEED_REACH(9) > 9 * 3, '번짐은 반지름의 3배 넘게 퍼진다');
  assert.ok(BLEED_REACH(2) >= 8, '가는 선도 최소한은 번진다');
  const W = 1920, H = 800, pts = [[0.5, 0.5], [0.6, 0.5]];
  const brush = strokeBox({ style: 'brush', width: 18, points: pts }, W, H);
  const bleed = strokeBox({ style: 'bleed', width: 18, points: pts }, W, H);
  assert.equal(brush[0] - bleed[0], Math.floor(960 - 12) - Math.floor(960 - BLEED_REACH(9) - 3));
  assert.ok(bleed[2] - bleed[0] > brush[2] - brush[0] + 40);
});

test('획 상자 목록: 예전 형식(boxVersion 없음)은 처음 켤 때 기록 파일에서 한 번 다시 만든다 (번짐 상자가 넓어짐)', (t) => {
  for (const m of ['log', 'warn']) t.mock.method(console, m, () => {});
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-boxv-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const W = 1920, H = 800;
  const cfg = { dataDir, canvasW: W, canvasH: H, timezone: 'Asia/Seoul', bake: { every: 100, fullMaxDry: 2000 } };
  const openLog = () => { const log = createCanvasLog(cfg, { store: createStore(cfg) }); log.open(); return log; };
  let log = openLog();
  const s = { id: 'b1', clientId: 'pA', color: '#336699', style: 'bleed', width: 34, points: [[0.5, 0.5], [0.55, 0.5]], dry: true, n: 1, t: Date.now() };
  log.append([s]);
  log.saveState();
  const dir = path.join(dataDir, 'canvas');
  // 예전처럼 만든다: 상자 = 반지름 + 3px, 상태에 boxVersion 없음
  const old = [Math.floor(960 - 20), Math.floor(400 - 20), Math.ceil(1056 + 20), Math.ceil(400 + 20)];
  fs.writeFileSync(path.join(dir, 'index.jsonl'), JSON.stringify({ c: 'pA', s: [[1, ...old]] }) + '\n');
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8'));
  delete st.boxVersion;
  fs.writeFileSync(path.join(dir, 'current.json'), JSON.stringify(st));
  // 번짐이 닿는 자리(선에서 40px 위)를 누르면 찾아야 한다
  const probe = [1000, 400 - 45, 1004, 400 - 41];
  log = openLog();
  assert.deepEqual(log.strokesIn(probe), [1], '다시 만든 상자로 번짐 자리에서 찾음');
  const idx = fs.readFileSync(path.join(dir, 'index.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(idx[0].s[0], [1, ...strokeBox(s, W, H)], 'index.jsonl도 새 상자로');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).boxVersion, BOX_VERSION, '다음부터는 다시 만들지 않음');
  log = openLog();
  assert.deepEqual(log.strokesIn(probe), [1]);
});
