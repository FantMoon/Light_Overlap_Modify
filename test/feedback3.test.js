// 3차 피드백: 이름·국적 명단 / 터치 패드에 남는 내 그림 / 확대해서 그리기
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Gallery } from '../server/gallery.js';
import { cleanName, cleanProfile, NAME_MAX } from '../public/shared/profile.js';
import { COUNTRIES, COMMON, commonFor, cleanCountry, flagUrl } from '../public/shared/countries.js';
import { zoomedWidth, zoomedEraser, ZOOM_MAX } from '../public/shared/zoomwidth.js';
import { createPadView, ZOOM_STEPS } from '../public/phone/padview.js';
import { createMyDrawing } from '../public/phone/mydrawing.js';
import { start, until, ask, DISPLAY_TOKEN, ADMIN_PASSWORD } from './helpers.js';

const baseCfg = {
  canvasW: 1920, canvasH: 800, physicalWidthM: 3, maxActive: 4, sessionMs: 600_000, graceMs: 1_000,
  recoveryEnter: 45, recoveryExit: 60, lightnessBasic: [60, 80], lightnessRecovery: [85, 95], maxChroma: 75,
  brightnessStat: 'mean', minPointDistPx: 2, eraserRadiusPx: 36, widths: { s: 8, m: 18, l: 34 },
  styles: ['brush', 'marker', 'crayon', 'watercolor', 'spray', 'bleed'],
};
function setup(cfg = {}) {
  let now = 1_000_000;
  const events = [];
  const g = new Gallery({ ...baseCfg, ...cfg }, { now: () => now, emit: (type, payload, id) => events.push({ type, payload, id }), random: () => 0.5 });
  return { g, events, of: (type) => events.filter((e) => e.type === type), advance: (ms) => (now += ms) };
}
const draw = (g, id, pts, extra = {}) => { for (const [x, y] of pts) g.pointer(id, { x, y, down: true, ...extra }); g.pointer(id, { x: 0, y: 0, down: false }); };
const wet = (g, id) => [...g.strokes.values()].filter((s) => s.clientId === id && !s.dry);

test('이름 다듬기: 한 줄·16자, 안 보이는 글자·글 방향 바꾸는 글자·길게 쌓은 기호를 뺀다', () => {
  assert.equal(cleanName('  지우   김\n'), '지우 김');
  assert.equal(cleanName('유키\u202e tanaka\u200b'), '유키 tanaka');
  assert.equal(cleanName('\u200b\u3164 \n'), null, '보이는 글자가 없으면 없는 이름');
  assert.equal([...cleanName('가'.repeat(50))].length, NAME_MAX);
  assert.equal(cleanName('👩‍🎨 Mia'), '👩‍🎨 Mia', '이모지는 그대로');
  assert.equal(cleanName('नेहा'), 'नेहा');
  assert.ok(cleanName(`Z${'\u0301'.repeat(40)}a`).length < 8);
  for (const v of [null, undefined, 3, {}, []]) assert.equal(cleanName(v), null);
  assert.deepEqual(cleanProfile({ name: '<b>x</b>', country: 'kr' }), { name: '<b>x</b>', cc: 'KR' }, '글자는 그대로 두고 화면에서 textContent로');
  assert.deepEqual(cleanProfile(null), { name: null, cc: null });
});

test('국적: 목록에 있는 코드만, 모든 코드에 국기 파일이 우리 서버에 있고 스크립트가 없다', () => {
  assert.equal(new Set(COUNTRIES).size, COUNTRIES.length);
  assert.ok(COUNTRIES.length > 190);
  for (const c of COMMON) assert.ok(COUNTRIES.includes(c), c);
  assert.equal(commonFor('ko')[0], 'KR');
  assert.equal(commonFor('ja')[0], 'JP');
  assert.equal(cleanCountry('jp'), 'JP');
  for (const v of ['XX', '../a', '', null, 'KOR']) assert.equal(cleanCountry(v), null);
  for (const c of COUNTRIES) {
    const svg = fs.readFileSync(new URL(`../public${flagUrl(c)}`, import.meta.url), 'utf8');
    assert.match(svg, /^<svg /, c);
    assert.doesNotMatch(svg, /<script|href=|on\w+=/i, c);
  }
});

test('명단: 그리는 사람 + 그림을 남긴 사람, 이름·국적·색. 그리지 않고 나가면 빠진다. 새 캔버스면 비운다', () => {
  const { g, of, advance } = setup();
  g.join('alice---1', { hue: 20, profile: { name: ' 지우 ', country: 'KR' } });
  g.join('bob-----2', { hue: 220, profile: { name: '\u200b', country: 'ZZ' } });
  assert.ok(of('roster').length >= 2);
  let r = g.roster();
  assert.deepEqual(r.map((x) => [x.id, x.name, x.cc, x.on]), [['alice---', '지우', 'KR', true], ['bob-----', null, null, true]]);
  assert.match(r[0].color, /^#[0-9a-f]{6}$/i);
  assert.equal(r[1].no, 2);
  draw(g, 'alice---1', [[0.1, 0.1], [0.2, 0.1]]);
  advance(1000);
  g.finish('alice---1'); g.finish('bob-----2');
  r = g.roster();
  assert.deepEqual(r.map((x) => [x.name, x.on]), [['지우', false]], '아무것도 그리지 않은 사람은 명단에 남지 않는다');
  g.clearCanvas();
  assert.deepEqual(g.roster(), []);
  assert.equal(g.colors.get('alice---1').name, '지우', '이름·색 기록은 그대로');
});

test('명단: 모두 되돌리면 참여 전 상태로, 운영자가 이름을 숨기면 번호만 (다시 적어도 숨긴 채), 최대 인원', () => {
  const { g, advance } = setup({ roster: { max: 2 } });
  const P = (name) => ({ name, country: 'JP' });
  g.join('a', { hue: 10, profile: P('さくら') });
  draw(g, 'a', [[0.1, 0.1], [0.2, 0.1]]);
  advance(1000);
  assert.ok(g.undo('a').ok);
  g.finish('a');
  assert.deepEqual(g.roster(), []);
  for (const id of ['a', 'b', 'c']) { g.join(id, { hue: 10, profile: P(id) }); draw(g, id, [[0.1, 0.1], [0.2, 0.1]]); advance(1000); g.finish(id); }
  assert.deepEqual(g.roster().map((r) => r.name), ['c', 'b'], '최근 순 2명까지');
  assert.equal(g.setNameHidden('c', true), true);
  assert.equal(g.setNameHidden('c', true), false);
  g.join('c', { profile: P('다시') });
  const c = g.roster().find((r) => r.id === 'c');
  assert.deepEqual([c.name, c.cc, typeof c.no], [null, 'JP', 'number']);
  const adm = g.adminState().participants.find((p) => p.clientId === 'c');
  assert.deepEqual([adm.name, adm.nameHidden], ['다시', true], '운영자는 본다');
  g.setNameHidden('c', false);
  assert.equal(g.roster().find((r) => r.id === 'c').name, '다시');
  g.join('c', { hue: 1 });
  assert.equal(g.colors.get('c').name, '다시', '이름을 안 보내는 폰(예전 화면)이면 그대로');
  g.setProfile('c', { name: null, country: null });
  assert.equal(g.colors.get('c').name, undefined, "'이름 없이'면 지운다");
});

test('이름은 공개 상태·입력 기록에 싣지 않는다', () => {
  const { g, of } = setup();
  g.join('a', { hue: 10, profile: { name: 'ひみつ', country: 'JP' } });
  draw(g, 'a', [[0.1, 0.1], [0.2, 0.1]]);
  assert.doesNotMatch(JSON.stringify(g.publicState()), /ひみつ/);
  g.finish('a');
  assert.doesNotMatch(JSON.stringify([of('inputlog'), of('strokes:commit'), of('stroke:start')]), /ひみつ/);
});

test('폰 패드 짝짓기: own:start {id,k}, 번호가 바뀌면 뗌이 없어도 새 획, 번호 없는 폰은 예전 그대로', () => {
  const { g, of } = setup();
  g.join('a', { hue: 10 });
  g.pointer('a', { x: 0.1, y: 0.1, down: true, k: 7 });
  g.pointer('a', { x: 0.2, y: 0.1, down: true, k: 7 });
  g.pointer('a', { x: 0.7, y: 0.7, down: true, k: 8 });
  g.pointer('a', { x: 0.8, y: 0.7, down: true, k: 8 });
  assert.deepEqual(wet(g, 'a').map((s) => s.points.length), [2, 2]);
  assert.deepEqual(of('own:start').map((e) => [e.payload.k, e.id]), [[7, 'a'], [8, 'a']]);
  assert.deepEqual(of('own:start').map((e) => e.payload.id), wet(g, 'a').map((s) => s.id));
  g.join('b', { hue: 100 });
  draw(g, 'b', [[0.1, 0.1], [0.3, 0.3]]);
  assert.equal(of('own:start').length, 2);
  assert.equal(wet(g, 'b').length, 1);
});

test('지운 획은 그 사람 폰에만 own:remove (되돌리기·지우개·운영자 삭제·새 캔버스)', () => {
  const { g, of, advance } = setup();
  g.join('a', { hue: 10 }); g.join('b', { hue: 200 });
  for (const [k, y] of [[1, 0.1], [2, 0.3], [3, 0.5], [4, 0.7]]) draw(g, 'a', [[0.1, y], [0.4, y]], { k });
  const ids = wet(g, 'a').map((s) => s.id);
  advance(1000); g.undo('a');
  assert.deepEqual(of('own:remove').at(-1), { type: 'own:remove', payload: { ids: [ids[3]], left: 3 }, id: 'a' });
  g.pointer('a', { x: 0.2, y: 0.1, down: true, tool: 'eraser' });
  assert.deepEqual(of('own:remove').at(-1).payload, { ids: [ids[0]], left: 2 });
  g.pointer('a', { x: 0.2, y: 0.1, down: false });
  g.deleteStroke(ids[1]);
  assert.deepEqual(of('own:remove').at(-1).payload, { ids: [ids[1]], left: 1 });
  assert.equal(of('own:remove').every((e) => e.id === 'a'), true);
  assert.deepEqual(of('strokes:remove').at(-1).payload, { ids: [ids[1]] }, '표시 화면이 받는 모양은 그대로');
  g.clearCanvas();
  assert.deepEqual(of('own:remove').slice(-2).map((e) => [e.id, e.payload.all]), [['a', true], ['b', true]]);
});

test('확대하려다 그어진 획만 거둔다 (cancelStroke): 번호가 다르거나 이미 지운 획이면 다른 획을 건드리지 않는다', () => {
  const { g } = setup();
  g.join('a', { hue: 10 });
  draw(g, 'a', [[0.1, 0.1], [0.4, 0.1]], { k: 1 });
  g.pointer('a', { x: 0.5, y: 0.5, down: true, k: 2 });
  assert.equal(g.cancelStroke('a', 1).ok, false);
  assert.deepEqual([g.cancelStroke('a', 2).ok, wet(g, 'a').length, g.participants.get('a').current], [true, 1, null]);
  assert.equal(g.cancelStroke('a', 2).ok, false, '두 번은 안 된다');
  g.pointer('a', { x: 0.5, y: 0.5, down: true, k: 3 });
  g.deleteStroke(g.participants.get('a').current);
  g.cancelStroke('a', 3);
  assert.equal(wet(g, 'a').length, 1, '앞 획은 그대로');
  for (const k of [undefined, null, 'x', {}]) assert.equal(g.cancelStroke('a', k).ok, false);
  assert.equal(g.cancelStroke('none', 1).ok, false);
});

test('내 획 다시 받기: 아직 고정되지 않은 내 것만, 오래된 것부터, 너무 많으면 최근 것만', () => {
  const { g } = setup();
  g.join('a', { hue: 10 }); g.join('b', { hue: 200 });
  draw(g, 'a', [[0.1, 0.1], [0.4, 0.1]]); draw(g, 'b', [[0.1, 0.9], [0.4, 0.9]]); draw(g, 'a', [[0.1, 0.2], [0.4, 0.2], [0.6, 0.2]], { style: 'crayon', width: 'l' });
  const own = g.ownStrokes('a');
  assert.deepEqual(own.map((s) => [s.style, s.width, s.pts]), [['brush', 18, [1000, 1000, 4000, 1000]], ['crayon', 34, [1000, 2000, 4000, 2000, 6000, 2000]]]);
  assert.deepEqual(g.ownStrokes('a', 4).map((s) => s.style), ['crayon']);
  g.finish('a');
  assert.deepEqual(g.ownStrokes('a'), []);
});

test('확대해 그리면 선·지우개·점 간격이 그만큼 작아진다. 확대하지 않으면 예전 그대로, 엉뚱한 배율은 무시', () => {
  assert.deepEqual([8, 18, 34].map((w) => zoomedWidth(w, 1)), [8, 18, 34]);
  for (const w of [8, 18, 34]) for (let z = 1; z < ZOOM_MAX; z += 0.25) assert.ok(zoomedWidth(w, z + 0.25) <= zoomedWidth(w, z) && zoomedWidth(w, z) >= 3);
  assert.ok(zoomedWidth(8, 5) < zoomedWidth(18, 5) && zoomedWidth(18, 5) < zoomedWidth(34, 5), '굵기 세 단계가 구분된다');
  assert.deepEqual([zoomedEraser(36, 1), zoomedEraser(36, 3), zoomedEraser(36, 5)], [36, 12, 8]);
  const { g } = setup();
  g.join('a', { hue: 10 });
  const one = (z) => { draw(g, 'a', [[0.5, 0.5], [0.5 + 1 / 1920, 0.5], [0.6, 0.5]], z === undefined ? {} : { z }); return wet(g, 'a').at(-1); };
  assert.deepEqual([one().width, one().points.length], [18, 2], '1px 움직임은 버린다');
  const s = one(4);
  assert.deepEqual([s.width, s.points.length], [zoomedWidth(18, 4), 3], '4배에서는 1px도 받는다');
  for (const z of [0, -3, 99, 'x', NaN, null]) assert.equal(one(z).width, 18, `z=${z}`);
  // 지우개: 30px 떨어진 선은 확대했을 때 지워지지 않는다
  const { g: h } = setup();
  h.join('a', { hue: 10 });
  draw(h, 'a', [[0.1, 0.5], [0.9, 0.5]]);
  h.pointer('a', { x: 0.5, y: 0.5 + 30 / 800, down: true, tool: 'eraser', z: 5 });
  assert.equal(wet(h, 'a').length, 1);
  h.pointer('a', { x: 0.5, y: 0.5 + 30 / 800, down: true, tool: 'eraser' });
  assert.equal(wet(h, 'a').length, 0);
});

test('패드 창: 손가락 아래 그림이 손가락을 따라가고, 창은 그림 영역을 벗어나지 않는다', () => {
  const v = createPadView();
  v.setBase(0.4, true);
  assert.deepEqual([v.z, +v.x0.toFixed(3), v.y0, v.whole], [1, 0.3, 0, false]);
  const p = v.toPaint(0.7, 0.4);
  v.zoomTo(2.5, 0.7, 0.4);
  const p2 = v.toPaint(0.7, 0.4);
  assert.ok(Math.hypot(p.x - p2.x, p.y - p2.y) < 1e-9);
  const g = v.pinchStart(100, 0.5, 0.5), q = v.toPaint(0.5, 0.5);
  v.pinchMove(g, 150, 0.6, 0.55);
  const q2 = v.toPaint(0.6, 0.55);
  assert.ok(Math.hypot(q.x - q2.x, q.y - q2.y) < 1e-9);
  assert.equal(+v.z.toFixed(2), 3.75);
  for (const [x, y] of [[-9, -9], [9, 9]]) { v.moveTo(x, y); assert.ok(v.x0 >= 0 && v.y0 >= 0 && v.x0 + v.ww <= 1 + 1e-9 && v.y0 + v.hh <= 1 + 1e-9); }
  v.pinchMove(v.pinchStart(10, 0.5, 0.5), 9999, 0.5, 0.5); assert.equal(v.z, ZOOM_MAX);
  v.pinchMove(v.pinchStart(100, 0.5, 0.5), 1, 0.5, 0.5); assert.equal(v.z, 1);
  const seen = []; for (let i = 0; i < 6; i++) { seen.push(v.z); v.step(1); }
  assert.deepEqual(seen, ZOOM_STEPS);
  for (let i = 0; i < 8; i++) v.step(-1);
  assert.equal(v.z, 1);
  v.setBase(1); assert.equal(v.whole, true); v.step(1); assert.equal(v.whole, false);
});

test('내 그림: 시간이 지나도 남고, 서버가 지운 획만 빠지며, 다시 받을 때 그 사이 그은 획은 지킨다', () => {
  const cfg = { PW: 1920, PH: 800, minDistPx: 2, widths: baseCfg.widths };
  const d = createMyDrawing(cfg, { firstK: 100 });
  const pen = (x, y, o = {}) => d.add({ x, y, down: true, tool: 'pen', style: 'brush', width: 'm', ...o });
  const up = () => d.add({ x: 0, y: 0, down: false, tool: 'pen' });
  assert.deepEqual(pen(0.1, 0.1), { k: 101, started: true });
  assert.deepEqual(pen(0.1002, 0.1), { k: 101, started: false }, '서버가 버리는 가까운 점은 여기서도 버린다');
  pen(0.2, 0.1); up();
  assert.deepEqual(d.list[0].pts, [0.1, 0.1, 0.2, 0.1]);
  assert.deepEqual(d.add({ x: 0.5, y: 0.5, down: true, tool: 'eraser' }), { k: null, started: false });
  pen(0.3, 0.3, { z: 4 }); assert.equal(d.live.w, zoomedWidth(18, 4));
  assert.equal(d.live.k, 102);
  d.onStart({ id: 's1', k: 101 }); d.onStart({ id: 's2', k: 102 });
  const e0 = d.epoch;
  d.remove({ ids: ['다른 사람 것'] }); assert.equal(d.epoch, e0, '내 것이 아니면 다시 그리지 않는다');
  d.remove({ ids: ['s1'] }); assert.deepEqual([d.list.length, d.epoch > e0], [1, true]);
  pen(0.4, 0.3); d.remove({ ids: ['s2'] }); assert.deepEqual([d.live.pts, d.live.id], [[0.4, 0.3], null], '긋던 획이 지워지면 지금 자리부터');
  const after = d.breakStroke(); pen(0.8, 0.8);
  d.sync([{ id: 's9', style: 'spray', width: 8, pts: [1000, 2000] }], after);
  assert.deepEqual(d.list.map((s) => s.id ?? s.k), ['s9', 103]);
  assert.equal(d.live, d.list.at(-1), '긋던 획은 이어진다');
  assert.equal(d.cancelLive(), 103); assert.equal(d.cancelLive(), null);
  d.remove({ all: true }); assert.equal(d.list.length, 0);
});

test('서버 끝에서 끝까지: 이름을 보내 참여 → 표시 화면 명단, 새로고침한 폰이 내 획을 받음, 다시 켜도 명단이 남음', async (t) => {
  const { srv, connect, dataDir } = start(t);
  const display = connect('/display', { token: DISPLAY_TOKEN });
  const rosters = [];
  display.on('roster', (r) => rosters.push(r));
  await until(() => rosters.length);
  assert.deepEqual(rosters[0], []);
  const id = 'feedback3-client-0001';
  const phone = connect('/phone');
  const own = [];
  phone.on('own:start', (m) => own.push(m)); phone.on('own:remove', (m) => own.push(m));
  await ask(phone, 'hello', { clientId: id, lang: 'ja' });
  await ask(phone, 'join', { hue: 30, source: 'random', profile: { name: 'さくら', country: 'JP' } });
  await until(() => rosters.at(-1)?.[0]?.name === 'さくら');
  assert.deepEqual([rosters.at(-1)[0].id, rosters.at(-1)[0].cc, rosters.at(-1)[0].on], [id.slice(0, 8), 'JP', true]);
  phone.emit('pointer', { x: 0.2, y: 0.2, down: true, k: 5, src: 'touch', z: 2 });
  await new Promise((r) => setTimeout(r, 40));
  phone.emit('pointer', { x: 0.4, y: 0.2, down: true, k: 5, src: 'touch', z: 2 });
  phone.emit('pointer', { x: 0.4, y: 0.2, down: false, src: 'touch' });
  await until(() => own.length === 1);
  const again = connect('/phone');
  assert.equal((await ask(again, 'mystrokes')).ok, false, 'hello 전에는 주지 않는다');
  await ask(again, 'hello', { clientId: id });
  const r = await ask(again, 'mystrokes');
  assert.deepEqual([r.ok, r.strokes.length, r.strokes[0].id, r.strokes[0].width], [true, 1, own[0].id, zoomedWidth(18, 2)]);
  const other = connect('/phone');
  await ask(other, 'hello', { clientId: 'feedback3-client-0002' });
  assert.deepEqual((await ask(other, 'mystrokes')).strokes, [], '남의 획은 주지 않는다');
  // 운영자: 이름 숨기기
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await until(() => admin.connected);
  assert.equal((await ask(admin, 'setNameHidden', { clientId: id, on: true })).ok, true);
  await until(() => rosters.at(-1)[0].name === null);
  await ask(admin, 'setNameHidden', { clientId: id, on: false });
  again.emit('finish');
  await until(() => rosters.at(-1)?.[0]?.on === false);
  // 이름은 색 기록과 함께 저장된다 (저장은 2초 안에)
  await until(() => { try { return /さくら/.test(fs.readFileSync(`${dataDir}/canvas/current.json`, 'utf8')); } catch { return false; } }, 6000);
  const saved = JSON.parse(fs.readFileSync(`${dataDir}/canvas/current.json`, 'utf8'));
  const rec = saved.colors.find(([k]) => k === id)[1];
  assert.deepEqual([rec.name, rec.cc, rec.lastAt > 0], ['さくら', 'JP', true]);
  await srv.close();
  const { srv: srv2 } = start(t, { dataDir });
  assert.deepEqual(srv2.gallery.roster().map((x) => [x.name, x.cc, x.on]), [['さくら', 'JP', false]]);
});
