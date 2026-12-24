// 개선안(2차 피드백): 운영자가 특정 획만 골라 지우기 — 누른 자리·끈 네모의 획 목록, 고른 획만 삭제
// (메모리의 마른 획, 구운 층에 들어가 기록 파일에만 있는 획, 그리는 중인 획 모두), 표시 화면 고치기, 다시 켜도 지운 획 없음.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start, until, ask, DISPLAY_TOKEN, ADMIN_PASSWORD } from './helpers.js';
import { strokeTouchesBox, insideShare } from '../server/gallery.js';

const W = 1920, H = 800;
function fakePng(w = W, h = H) {
  const b = Buffer.alloc(64, 0);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); b[24] = 8; b[25] = 6;
  return b;
}

test('획 고르기: 상자를 지나가는가, 상자 안 비율', () => {
  const st = { width: 18, points: [[0.1, 0.5], [0.2, 0.5]] };
  assert.equal(strokeTouchesBox(st, [280, 390, 300, 410], W, H), true, '선분 위');
  assert.equal(strokeTouchesBox(st, [600, 390, 620, 410], W, H), false, '멀리');
  const long = { width: 10, points: [[0, 0.5], [1, 0.5]] }; // 점 사이가 먼 긴 선분
  assert.equal(strokeTouchesBox(long, [950, 395, 970, 405], W, H), true);
  assert.equal(insideShare(st, [0, 0, 400, 800], W, H), 1); // 점 x = 192, 384px
  assert.equal(insideShare(st, [0, 0, 250, 800], W, H), 0.5);
});

test('운영자 획 골라 지우기: 메모리·기록 파일·그리는 중 획, 고른 획만, 표시 화면 고침, 다시 켜도 없음', async (t) => {
  for (const m of ['log', 'warn']) t.mock.method(console, m, () => {});
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-pick-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const extra = { dataDir, bake: { ...(await import('../server/config.js')).config.bake, every: 2 } };
  const s1 = start(t, extra);
  const disp = s1.connect('/display', { token: DISPLAY_TOKEN });
  const got = { commit: [], repair: [], bake: [], remove: [] };
  disp.on('strokes:commit', (m) => got.commit.push(m));
  disp.on('canvas:repair', (m) => got.repair.push(m));
  disp.on('canvas:bake', (m) => got.bake.push(m));
  disp.on('strokes:remove', (m) => got.remove.push(m));
  await new Promise((r) => disp.once('canvas:full', r));
  const g = s1.srv.gallery;
  const line = (id, x, y) => {
    g.pointer(id, { x, y, down: true });
    g.pointer(id, { x: x + 0.05, y, down: true });
    g.pointer(id, { x: 0, y: 0, down: false });
  };
  // A: 왼쪽 위에 두 획(나중에 구운 층으로), B: 가운데 한 획 → 마름
  g.join('pA', { hue: 10 }); line('pA', 0.1, 0.2); line('pA', 0.1, 0.3); g.finish('pA');
  g.join('pB', { hue: 200 }); line('pB', 0.5, 0.5); g.finish('pB');
  await until(() => got.commit.length === 2);
  await until(() => got.bake.length >= 1);
  const bk = got.bake.at(-1);
  const up = await fetch(`${s1.base}/api/canvas/bake?n=${bk.n}&epoch=${bk.epoch}`, { method: 'POST', headers: { 'Content-Type': 'image/png', 'X-Display-Token': DISPLAY_TOKEN }, body: fakePng() });
  assert.equal((await up.json()).ok, true);
  assert.ok(!g.dryOrder.some((id) => g.strokes.get(id)?.clientId === 'pA'), 'A의 획은 구운 층 안 (기록 파일에만)');
  // C: 그리는 중 (젖은 획), A의 두 번째 획과 같은 자리를 지나감
  g.join('pC', { hue: 120 }); line('pC', 0.1, 0.3);

  const admin = s1.connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => admin.once('state', r));
  // 누른 자리 (A의 두 번째 획 + C의 획이 겹친 자리) → 위에 그려진 C가 먼저, 그다음 A(기록 파일)
  const at = await ask(admin, 'strokesIn', { box: [0.12, 0.29, 0.13, 0.31] });
  assert.deepEqual(at.items.map((it) => it.clientId), ['pC', 'pA']);
  assert.equal(at.items[0].dry, false);
  assert.equal(at.items[1].dry, true);
  assert.ok(Number.isInteger(at.items[1].n));
  assert.ok(at.items[1].points.length >= 2, '미리 보기 강조용 점');
  // 빈 자리 → 없음, 엉터리 상자 → 없음
  assert.equal((await ask(admin, 'strokesIn', { box: [0.9, 0.9, 0.95, 0.95] })).items.length, 0);
  assert.equal((await ask(admin, 'strokesIn', { box: ['x'] })).items.length, 0);

  // A의 두 번째 획만 지운다 (기록 파일에만 있는 획) → 표시 화면 고침, A의 첫 획·C·B는 그대로
  const target = at.items[1];
  const del = await ask(admin, 'deleteStrokes', { items: [{ id: target.id, n: target.n }] });
  assert.equal(del.deleted, 1);
  await until(() => got.repair.length === 1);
  assert.equal(got.repair[0].deleted, 1);
  const left = await ask(admin, 'strokesIn', { box: [0, 0, 1, 1] });
  assert.deepEqual(left.items.map((it) => it.clientId).sort(), ['pA', 'pB', 'pC']);
  assert.ok(!left.items.some((it) => it.n === target.n));
  // 그리는 중인 C의 획 → strokes:remove (표시 화면에서 바로), 메모리의 B(마른 획) → 고침
  const cItem = left.items.find((it) => it.clientId === 'pC');
  const bItem = left.items.find((it) => it.clientId === 'pB');
  const del2 = await ask(admin, 'deleteStrokes', { items: [{ id: cItem.id, n: null }, { id: bItem.id, n: bItem.n }] });
  assert.equal(del2.deleted, 2);
  await until(() => got.remove.some((m) => m.ids.includes(cItem.id)));
  await until(() => got.repair.length === 2);
  assert.deepEqual((await ask(admin, 'strokesIn', { box: [0, 0, 1, 1] })).items.map((it) => it.clientId), ['pA']);
  assert.equal(g.publicState().strokeCount.dry, 1, '마른 획 수: A의 첫 획만');
  s1.srv.saveNow();
  await s1.srv.close();

  // 다시 켜도 지운 획은 없다
  const s2 = start(t, { ...extra, dataDir });
  const d2 = s2.connect('/display', { token: DISPLAY_TOKEN });
  const full = await new Promise((r) => d2.once('canvas:full', r));
  const a2 = s2.connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => a2.once('state', r));
  const after = await ask(a2, 'strokesIn', { box: [0, 0, 1, 1] });
  assert.deepEqual(after.items.map((it) => it.clientId), ['pA']);
  assert.equal(full.dryTotal, 1);
});
