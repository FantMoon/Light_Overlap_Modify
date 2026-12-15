// P5 AU-3: 캔버스 저장 구조 (추가 기록 + 구운 층, 질문 Q2·Q3 답 (가)).
// server/canvas.js 단위 시험 + 서버를 켜서 보는 시험. 표시 화면 픽셀 비교(구운 층 + 나머지 = 처음부터)는 scripts/scale-test.mjs와
// test/e2e/p5-tokyo.e2e.mjs가 실제 WebGL로 한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createStore } from '../server/store.js';
import { createCanvasLog, strokeBox, mergeBoxes, checkPng, STATE_VERSION } from '../server/canvas.js';
import { encodePng, decodePng } from '../public/display/png.js';
import { start, until, DISPLAY_TOKEN } from './helpers.js';

const W = 1920, H = 800;
const KST = (s) => Date.parse(`${s}+09:00`);

function tmp(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-canvas-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  for (const m of ['log', 'warn', 'error']) t.mock.method(console, m, () => {});
  return dataDir;
}
/** 시계를 손으로 움직이는 캔버스 기록 */
function open(dataDir, { now = KST('2027-01-08T10:00:00'), every = 4, fullMaxDry = 2000 } = {}) {
  const clock = { now };
  const cfg = { dataDir, canvasW: W, canvasH: H, timezone: 'Asia/Seoul', bake: { every, fullMaxDry } };
  const store = createStore(cfg);
  const log = createCanvasLog(cfg, { store, now: () => clock.now });
  const opened = log.open();
  return { log, opened, clock, dir: path.join(dataDir, 'canvas') };
}
let seq = 0;
const stroke = (clientId, x = 0.5, y = 0.5, extra = {}) => ({
  id: `s${++seq}`, clientId, color: '#c08040', style: 'brush', width: 18, points: [[x, y], [x + 0.01, y + 0.01]], ...extra,
});
/** 마른 획 묶음 (n 매김) → append */
function dry(log, list, t) {
  let n = log.head;
  const out = list.map((s) => ({ ...s, dry: true, n: ++n, t: t ?? Date.now() }));
  log.append(out);
  return out;
}
/** 머리만 맞는 PNG (checkPng가 보는 것: 서명·IHDR·크기·RGBA8) */
function fakePng(w = W, h = H, tag = 0) {
  const b = Buffer.alloc(64, tag);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8; b[25] = 6;
  return b;
}
const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const logFiles = (dir) => fs.readdirSync(dir).filter((f) => /^strokes-.*\.jsonl$/.test(f)).sort();

test('AU-3 상자: 획 상자는 반지름 + 3px 여유, 가까운 상자는 합치고 너무 많으면 하나로', () => {
  const b = strokeBox({ width: 18, points: [[0.5, 0.5], [0.625, 0.625]] }, W, H);
  assert.deepEqual(b, [960 - 12, 400 - 12, 1200 + 12, 500 + 12]);
  assert.deepEqual(strokeBox({ width: 40, points: [[0, 0]] }, W, H), [0, 0, 23, 23], '그림 영역 밖으로 나가지 않음');
  assert.deepEqual(mergeBoxes([[0, 0, 10, 10], [15, 0, 20, 10], [100, 100, 110, 110]]), [[0, 0, 20, 10], [100, 100, 110, 110]]);
  const many = Array.from({ length: 70 }, (_, i) => [i * 30, 0, i * 30 + 5, 5]);
  assert.deepEqual(mergeBoxes(many, 8, 64), [[0, 0, 69 * 30 + 5, 5]]);
});

test('AU-3 덧붙이기: 마른 획 1개 = 1줄 (n이 맨 앞), 상자 목록, 다시 열면 같은 획', (t) => {
  const dataDir = tmp(t);
  const a = open(dataDir, { every: 100 });
  assert.equal(a.opened.head, 0);
  const t0 = KST('2027-01-08T10:00:00');
  const put = dry(a.log, [stroke('A'), stroke('B'), stroke('A', 0.1, 0.1)], t0);
  const file = path.join(a.dir, 'strokes-2027-01-08.jsonl');
  const raw = fs.readFileSync(file, 'utf8');
  assert.match(raw, /^\{"n":1,"id":"s\d+","clientId":"A"/);
  assert.deepEqual(lines(file).map((s) => s.n), [1, 2, 3]);
  const idx = lines(path.join(a.dir, 'index.jsonl'));
  assert.deepEqual(idx.map((e) => e.c).sort(), ['A', 'B']);
  assert.deepEqual(idx.find((e) => e.c === 'A').s.map((x) => x[0]), [1, 3]);
  a.log.saveState({ colors: [['A', { hue: 10 }]], mode: 'basic' });
  const state = JSON.parse(fs.readFileSync(path.join(a.dir, 'current.json'), 'utf8'));
  assert.equal(state.version, STATE_VERSION);
  assert.equal(state.head, 3);
  assert.ok(fs.statSync(path.join(a.dir, 'current.json')).size < 2000, '상태 파일은 작다 (획은 기록 파일에만)');

  const b = open(dataDir, { every: 100 });
  assert.deepEqual(b.opened.tail.map((s) => s.id), put.map((s) => s.id));
  assert.deepEqual(b.opened.tail.map((s) => s.n), [1, 2, 3]);
  assert.equal(b.opened.dryTotal, 3);
  assert.deepEqual(b.opened.colors, [['A', { hue: 10 }]]);
  dry(b.log, [stroke('C')], t0);
  assert.equal(b.log.head, 4, '번호는 이어서');
});

test('AU-3 이전: version 2 current.json → 기록 파일로 한 번만, 원본은 archive/에 바이트 그대로, 다시 켜도 다시 옮기지 않음', async (t) => {
  const dataDir = tmp(t);
  const dir = path.join(dataDir, 'canvas');
  fs.mkdirSync(dir, { recursive: true });
  const strokes = Array.from({ length: 10 }, (_, i) => ({ ...stroke(i % 2 ? 'A' : 'B', 0.1 + i * 0.05, 0.3), dry: true }));
  const v2 = { version: 2, layoutVersion: 2, savedAt: '2027-01-07T12:00:00.000Z', mode: 'recovery', strokes, colors: [['A', { hue: 30 }]] };
  const original = JSON.stringify(v2);
  fs.writeFileSync(path.join(dir, 'current.json'), original);

  const a = open(dataDir, { every: 4 });
  assert.equal(a.opened.migrated, 10);
  assert.deepEqual(a.opened.tail.map((s) => s.id), strokes.map((s) => s.id), '같은 순서, 하나도 잃지 않음');
  assert.equal(a.opened.mode, 'recovery');
  assert.equal(a.opened.dryTotal, 10);
  assert.equal(a.log.dryTotal, 10);
  let out = '';
  // 구운 층이 아직 없으니 모두 메모리(tail) 쪽 (서버에서는 gallery.dryRange)
  await a.log.streamRange({ from: 1, to: 10 }, (c) => { out += c; }, (f, to) => a.opened.tail.filter((s) => s.n >= f && s.n <= to));
  assert.equal(out.split('\n').filter(Boolean).length, 10, '옮긴 획 모두 범위로 받음');
  const arch = fs.readdirSync(path.join(dir, 'archive')).filter((f) => f.endsWith('_pre-p5-v2.json'));
  assert.equal(arch.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'archive', arch[0]), 'utf8'), original, '원본 그대로');
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8'));
  assert.equal(st.version, 3);
  assert.equal(st.migratedFrom.strokes, 10);
  assert.deepEqual(logFiles(dir), ['strokes-2027-01-07.jsonl'], '이전 저장 날짜의 기록 파일');
  const got = lines(path.join(dir, 'strokes-2027-01-07.jsonl'));
  for (let i = 0; i < 10; i++) assert.deepEqual(got[i].points, strokes[i].points);

  const b = open(dataDir, { every: 4 });
  assert.equal(b.opened.migrated, null, '두 번째는 옮기지 않음');
  assert.equal(b.opened.dryTotal, 10);
  assert.equal(fs.readdirSync(path.join(dir, 'archive')).filter((f) => f.endsWith('_pre-p5-v2.json')).length, 1);
  assert.deepEqual(b.opened.tail.map((s) => s.id), strokes.map((s) => s.id));
});

test('AU-3 이전: 화면 구조 이전(layoutVersion 없음, 결정대로 선은 비움)도 같이, 두 원본 모두 archive/에', (t) => {
  const dataDir = tmp(t);
  const dir = path.join(dataDir, 'canvas');
  fs.mkdirSync(dir, { recursive: true });
  const v1 = { version: 2, savedAt: '2027-01-07T12:00:00.000Z', mode: 'basic', strokes: [{ ...stroke('A', 0.5, 0.5), dry: true }], colors: [] };
  fs.writeFileSync(path.join(dir, 'current.json'), JSON.stringify(v1));
  const a = open(dataDir);
  assert.equal(a.opened.tail.length, 0, 'P0 결정(Q2, 2026-12-14): 예전 구조 선은 비움. 원본은 layout-v1 보관본에');
  const arch = fs.readdirSync(path.join(dir, 'archive'));
  assert.ok(arch.some((f) => f.includes('layout-v1')), arch.join(','));
  assert.ok(arch.some((f) => f.endsWith('_pre-p5-v2.json')), arch.join(','));
});

test('AU-3 강제 종료: 기록 파일 끝의 끊긴 줄은 잘라 archive/에 남기고, 다음 줄은 깨끗이 이어진다', (t) => {
  const dataDir = tmp(t);
  const a = open(dataDir, { every: 100 });
  dry(a.log, [stroke('A'), stroke('A')], KST('2027-01-08T10:00:00'));
  const file = path.join(a.dir, 'strokes-2027-01-08.jsonl');
  fs.appendFileSync(file, '{"n":3,"id":"half","clientId":"A","color":"#');
  const b = open(dataDir, { every: 100 });
  assert.deepEqual(b.opened.tail.map((s) => s.n), [1, 2]);
  assert.ok(fs.readdirSync(path.join(b.dir, 'archive')).some((f) => f.startsWith('strokes-2027-01-08.jsonl.partial-')));
  dry(b.log, [stroke('B')], KST('2027-01-08T10:00:00'));
  assert.deepEqual(lines(file).map((s) => s.n), [1, 2, 3]);
});

test('AU-3 그리는 중인 획: wet.json은 다시 켤 때 마른 획으로 덧붙임 (지운 획은 빼고), wet.json은 비움', (t) => {
  const dataDir = tmp(t);
  const a = open(dataDir, { every: 100 });
  dry(a.log, [stroke('A')]);
  const w1 = stroke('A', 0.2, 0.2), w2 = stroke('B', 0.7, 0.7);
  a.log.writeWet([w1, w2]);
  a.log.deleteUser('B', { memDry: [], wetIds: [w2.id] });
  const b = open(dataDir, { every: 100 });
  assert.equal(b.opened.restoredWet, 1);
  assert.deepEqual(b.opened.tail.map((s) => [s.id, s.n]), [[a.opened.tail[0]?.id ?? b.opened.tail[0].id, 1], [w1.id, 2]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b.dir, 'wet.json'), 'utf8')).strokes, []);
  const c = open(dataDir, { every: 100 });
  assert.equal(c.opened.restoredWet, 0, '두 번 되살리지 않음');
  assert.equal(c.opened.head, 2);
});

test('AU-3 구운 층: 확인(epoch·번호·PNG 크기), 받으면 메모리에서 뺄 번호, 다시 켤 때 그 뒤 줄만 읽음 (앞 기록 파일은 열지 않음)', (t) => {
  const dataDir = tmp(t);
  const a = open(dataDir, { every: 4 });
  dry(a.log, Array.from({ length: 6 }, () => stroke('A')), KST('2027-01-08T23:00:00'));
  assert.equal(a.log.wantBake(), 6, '마지막 층 뒤로 every(4)획 넘게');
  const ep = a.log.epoch;
  assert.equal(a.log.acceptBake(6, ep + 1, fakePng()).error, 'stale-epoch');
  assert.equal(a.log.acceptBake(7, ep, fakePng()).error, 'bad-n');
  assert.equal(a.log.acceptBake(6, ep, Buffer.from('nope')).error, 'not-png');
  assert.equal(a.log.acceptBake(6, ep, fakePng(100, 100)).error, 'bad-size');
  const r = a.log.acceptBake(6, ep, fakePng());
  assert.equal(r.ok, true);
  assert.equal(r.dropUpTo, 6);
  assert.match(r.url, /^\/api\/canvas\/bake\/6\?e=\d+$/);
  assert.ok(fs.existsSync(path.join(a.dir, 'bake', '000000006.png')));
  assert.equal(a.log.acceptBake(6, ep, fakePng()).dup, true);
  assert.equal(a.log.wantBake(), null);
  // 자정 넘어 다음 날 파일에 더
  a.clock.now = KST('2027-01-09T00:00:01');
  dry(a.log, [stroke('B'), stroke('B')], KST('2027-01-09T00:00:01'));
  assert.deepEqual(logFiles(a.dir), ['strokes-2027-01-08.jsonl', 'strokes-2027-01-09.jsonl']);
  // 구운 층이 가리키는 곳은 첫 파일 끝 → 다시 켤 때 둘째 파일만 읽음 (첫 파일은 열지 않음)
  const b = open(dataDir, { every: 4, now: KST('2027-01-09T00:10:00') });
  assert.equal(b.opened.readBytes, fs.statSync(path.join(a.dir, 'strokes-2027-01-09.jsonl')).size, '구운 층 뒤 바이트만 읽음');
  assert.deepEqual(b.opened.tail.map((s) => s.n), [7, 8]);
  assert.equal(b.opened.bake, 6);
  assert.equal(b.opened.dryTotal, 8);
  assert.equal(b.log.memFrom, 6);
  const fi = b.log.fullInfo(b.opened.tail);
  assert.equal(fi.extra.bake.n, 6);
  assert.equal(fi.extra.fetch, null, '구운 층 뒤는 모두 메모리 (canvas:full의 dry)');
  assert.deepEqual(fi.dry.map((s) => s.n), [7, 8]);
  // 첫 파일을 누가 치워도 구운 층은 그대로 쓰고 그 뒤 파일부터 읽는다
  fs.renameSync(path.join(a.dir, 'strokes-2027-01-08.jsonl'), path.join(dataDir, 'away.jsonl'));
  const c = open(dataDir, { every: 4, now: KST('2027-01-09T00:10:00') });
  assert.equal(c.opened.bake, 6);
  assert.deepEqual(c.opened.tail.map((s) => s.n), [7, 8]);
});

test('AU-3 운영자 삭제: 디스크·메모리 획 모두, 상자, 그 획이 든 구운 층은 버림, 다시 켜도 지운 획 없음', async (t) => {
  const dataDir = tmp(t);
  const a = open(dataDir, { every: 4 });
  const all = dry(a.log, [stroke('A', 0.1, 0.1), stroke('B'), stroke('B'), stroke('C'), stroke('B'), stroke('A', 0.8, 0.6), stroke('C')]);
  assert.equal(a.log.acceptBake(4, a.log.epoch, fakePng()).ok, true);
  const mem = all.filter((s) => s.n > 4);
  const ep = a.log.epoch;
  const r = a.log.deleteUser('A', { memDry: mem.filter((s) => s.clientId === 'A'), wetIds: [] });
  assert.deepEqual(r.ns, [1, 6]);
  assert.equal(r.disk, 1);
  assert.equal(r.dry, 2);
  assert.deepEqual(r.invalidated, [4], '1번이 든 구운 층');
  assert.equal(r.boxes.length, 2);
  assert.equal(a.log.epoch, ep + 1);
  assert.equal(a.log.latestBake(), null);
  assert.equal(a.log.dryTotal, 5);
  assert.equal(a.log.wantBake(), 7, '다시 구워야 함');
  // 젖은 획만 지우면 epoch 그대로
  const r2 = a.log.deleteUser('Z', { memDry: [], wetIds: ['w1'] });
  assert.equal(r2.dry, 0);
  assert.equal(a.log.epoch, ep + 1);
  // 범위 읽기: 지운 것 뺌, 상자와 겹치는 것만
  const memStrokes = (f, to) => mem.filter((s) => s.clientId !== 'A' && s.n >= f && s.n <= to);
  const read = async (q) => { let out = ''; await a.log.streamRange(q, (c) => { out += c; }, memStrokes); return out.split('\n').filter(Boolean).map((l) => JSON.parse(l).n); };
  assert.deepEqual(await read({ from: 1, to: 7 }), [2, 3, 4, 5, 7]);
  assert.deepEqual(await read({ from: 1, to: 7, boxes: r.boxes }), [], '다른 획은 A의 상자와 안 겹침');
  assert.deepEqual(await read({ from: 1, to: 7, boxes: [[940, 380, 980, 420]] }), [2, 3, 4, 5, 7], 'B·C는 모두 가운데');
  assert.deepEqual(await read({ from: 1, to: 7, boxes: [[0, 0, 50, 50]] }), [], '아무 획도 없는 상자');
  const b = open(dataDir, { every: 4 });
  assert.deepEqual(b.opened.tail.map((s) => s.n), [2, 3, 4, 5, 7]);
  assert.equal(b.opened.dryTotal, 5);
  assert.equal(b.opened.bake, null);
});

test('AU-3 범위 읽기: 자정으로 나뉜 파일을 건너, 구운 층 앞(디스크)과 뒤(메모리)를 이어서', async (t) => {
  const dataDir = tmp(t);
  const a = open(dataDir, { every: 3, now: KST('2027-01-08T23:59:00') });
  const d1 = dry(a.log, [stroke('A'), stroke('A'), stroke('A')], KST('2027-01-08T23:59:58'));
  const d2 = dry(a.log, [stroke('B'), stroke('B'), stroke('B')], KST('2027-01-09T00:00:02'));
  assert.equal(a.log.acceptBake(6, a.log.epoch, fakePng()).dropUpTo, 6);
  const d3 = dry(a.log, [stroke('C')], KST('2027-01-09T00:01:00'));
  const mem = (f, to) => d3.filter((s) => s.n >= f && s.n <= to);
  let out = '';
  const sent = await a.log.streamRange({ from: 2, to: 7 }, (c) => { out += c; }, mem);
  assert.equal(sent, 6);
  const got = out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(got.map((s) => s.id), [...d1.slice(1), ...d2, ...d3].map((s) => s.id));
  // 시계가 거꾸로 가도 앞 날짜 파일로 돌아가지 않음
  dry(a.log, [stroke('D')], KST('2027-01-08T22:00:00'));
  assert.deepEqual(logFiles(a.dir), ['strokes-2027-01-08.jsonl', 'strokes-2027-01-09.jsonl']);
  assert.equal(lines(path.join(a.dir, 'strokes-2027-01-09.jsonl')).at(-1).n, 8);
});

test('AU-3 캔버스 초기화: 기록을 archive/<시각>_reset/로 옮기고, 번호는 이어서, 다시 켜도 빈 캔버스', (t) => {
  const dataDir = tmp(t);
  const a = open(dataDir, { every: 2 });
  dry(a.log, [stroke('A'), stroke('A'), stroke('B')]);
  a.log.acceptBake(2, a.log.epoch, fakePng());
  const ep = a.log.epoch;
  const away = a.log.reset();
  assert.ok(fs.existsSync(path.join(away, 'index.jsonl')));
  assert.ok(fs.existsSync(path.join(away, 'bake', '000000002.png')));
  assert.equal(logFiles(a.dir).length, 0);
  assert.equal(a.log.epoch, ep + 1);
  assert.equal(a.log.dryTotal, 0);
  assert.equal(a.log.fullInfo([]).extra.fetch, null);
  dry(a.log, [stroke('C')]);
  assert.equal(a.log.head, 4);
  const b = open(dataDir, { every: 2 });
  assert.deepEqual(b.opened.tail.map((s) => s.n), [4]);
  assert.equal(b.opened.dryTotal, 1);
});

test('AU-3 깨진 current.json: 원본을 남기고 daily/ 사본 + 기록 파일로 복구', (t) => {
  const dataDir = tmp(t);
  const a = open(dataDir, { every: 100 });
  dry(a.log, [stroke('A'), stroke('B')]);
  a.log.saveState({ colors: [['A', { hue: 1 }]] });
  fs.writeFileSync(path.join(a.dir, 'current.json'), '{"version":3,"he');
  const b = open(dataDir, { every: 100 });
  assert.deepEqual(b.opened.tail.map((s) => s.n), [1, 2]);
  assert.deepEqual(b.opened.colors, [['A', { hue: 1 }]]);
  assert.ok(fs.readdirSync(b.dir).some((f) => f.startsWith('current.broken-')));
});

test('AU-3 PNG: 표시 화면 인코더 → 일반 zlib로 풀림, 디코더 왕복, 서버 확인 통과', async () => {
  const w = 37, h = 11;
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < px.length; i++) px[i] = (i * 7 + (i >> 5)) & 255;
  const png = await encodePng(px, w, h);
  assert.equal(checkPng(Buffer.from(png), w, h), null);
  const back = await decodePng(png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength));
  assert.deepEqual([back.w, back.h], [w, h]);
  assert.deepEqual(Buffer.from(back.px), Buffer.from(px));
  // 일반 PNG인지: IDAT를 zlib로 풀어 줄 수 확인
  const buf = Buffer.from(png);
  let o = 8, idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString('latin1', o + 4, o + 8);
    if (type === 'IDAT') idat.push(buf.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  assert.equal(zlib.inflateSync(Buffer.concat(idat)).length, h * (1 + w * 4));
});

test('AU-3 서버: 마르면 기록 파일·표시 화면 ns, 구운 층 올리기·받기, 범위 받기, 삭제 고치기, 다시 켜면 구운 층 + 나머지', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-au-'));
  const extra = { dataDir, bake: { ...(await import('../server/config.js')).config.bake, every: 3 } };
  const s1 = start(t, extra);
  const disp = s1.connect('/display', { token: DISPLAY_TOKEN });
  const got = { commit: [], repair: [], bake: [], full: [] };
  for (const k of ['commit', 'repair', 'bake', 'full']) disp.on(k === 'commit' ? 'strokes:commit' : `canvas:${k}`, (m) => got[k].push(m));
  await until(() => got.full.length === 1);
  const g = s1.srv.gallery;
  const drawFor = (id, n, x) => {
    g.join(id, { hue: 40 });
    for (let k = 0; k < n; k++) {
      g.pointer(id, { x: x + k * 0.02, y: 0.4, down: true });
      g.pointer(id, { x: x + k * 0.02 + 0.01, y: 0.42, down: true });
      g.pointer(id, { x: 0, y: 0, down: false });
    }
    g.finish(id);
  };
  drawFor('pA', 2, 0.1);
  drawFor('pB', 2, 0.6);
  await until(() => got.commit.length === 2);
  assert.deepEqual(got.commit.map((m) => m.ns), [[1, 2], [3, 4]]);
  assert.equal(got.commit[0].strokes, undefined, '표시 화면에는 ids·ns만');
  const day = logFiles(path.join(dataDir, 'canvas'));
  assert.equal(day.length, 1);
  assert.deepEqual(lines(path.join(dataDir, 'canvas', day[0])).map((s) => s.n), [1, 2, 3, 4]);
  await until(() => got.bake.length >= 1);
  assert.equal(got.bake[0].n, 4);
  // 구운 층 올리기 (토큰 없으면 401)
  const H0 = { 'Content-Type': 'image/png' };
  assert.equal((await fetch(`${s1.base}/api/canvas/bake?n=4&epoch=${got.bake[0].epoch}`, { method: 'POST', headers: H0, body: fakePng() })).status, 401);
  const up = await fetch(`${s1.base}/api/canvas/bake?n=4&epoch=${got.bake[0].epoch}`, { method: 'POST', headers: { ...H0, 'X-Display-Token': DISPLAY_TOKEN }, body: fakePng(W, H, 7) });
  const uj = await up.json();
  assert.equal(uj.ok, true);
  assert.equal(g.dryOrder.length, 0, '구운 층까지는 메모리에서 뺌');
  assert.equal(g.publicState().strokeCount.dry, 4, '마른 획 수는 그대로');
  const back = Buffer.from(await (await fetch(s1.base + uj.url, { headers: { 'X-Display-Token': DISPLAY_TOKEN } })).arrayBuffer());
  assert.deepEqual(back, fakePng(W, H, 7));
  drawFor('pC', 1, 0.3);
  await until(() => got.commit.length === 3);
  // 범위 받기 (디스크 1..4 + 메모리 5)
  const rr = await fetch(`${s1.base}/api/canvas/strokes?from=2&to=5`, { headers: { 'X-Display-Token': DISPLAY_TOKEN } });
  assert.deepEqual((await rr.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l).n), [2, 3, 4, 5]);
  // 삭제: A(1,2 — 구운 층 안) → 구운 층 버림, 표시 화면에 상자만 다시
  g.deleteUser('pA');
  await until(() => got.repair.length === 1);
  const rep = got.repair[0];
  assert.equal(rep.deleted, 2);
  assert.equal(rep.bake, null);
  assert.deepEqual([rep.from, rep.to], [1, 5]);
  assert.ok(rep.boxes.length >= 1);
  assert.deepEqual(rep.invalidated, [4]);
  const rb = await fetch(`${s1.base}/api/canvas/strokes?from=1&to=5&boxes=${encodeURIComponent(JSON.stringify(rep.boxes))}`, { headers: { 'X-Display-Token': DISPLAY_TOKEN } });
  const inBoxes = (await rb.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l).n);
  assert.ok(!inBoxes.includes(1) && !inBoxes.includes(2), '지운 획은 오지 않음');
  s1.srv.saveNow();
  await s1.srv.close();

  // 다시 켜기: 구운 층이 없으니 전부 메모리, 지운 획 없음
  const s2 = start(t, { ...extra, dataDir });
  const d2 = s2.connect('/display', { token: DISPLAY_TOKEN });
  const full = await new Promise((r) => d2.once('canvas:full', r));
  assert.deepEqual(full.dry.map((s) => s.n), [3, 4, 5]);
  assert.equal(full.bake, null);
  assert.equal(full.dryTotal, 3);
  assert.equal(full.epoch, rep.epoch);
});

test('AU-3 되돌리기: scripts/canvas-export.mjs → version 2 (지운 획 빼고, 그리던 획 포함), --replace 뒤 다시 켜면 한 번 이전해 같은 획', async (t) => {
  const { exportV2, rollback } = await import('../scripts/canvas-export.mjs');
  const dataDir = tmp(t);
  const a = open(dataDir, { every: 3 });
  const put = dry(a.log, [stroke('A'), stroke('B'), stroke('A'), stroke('C')]);
  a.log.acceptBake(3, a.log.epoch, fakePng());
  a.log.deleteUser('B', { memDry: [], wetIds: [] });
  const w = stroke('D');
  a.log.writeWet([w]);
  a.log.saveState({ colors: [['A', { hue: 3 }]], mode: 'basic' });
  const { data, info } = exportV2(a.dir);
  const want = [put[0], put[2], put[3]].map((s) => s.id).concat(w.id);
  assert.deepEqual(data.strokes.map((s) => s.id), want);
  assert.equal(data.version, 2);
  assert.equal(info.deleted, 1);
  assert.equal(info.wet, 1);
  assert.deepEqual(data.colors, [['A', { hue: 3 }]]);
  const away = rollback(a.dir, data);
  assert.ok(fs.existsSync(path.join(away, 'bake', '000000003.png')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(a.dir, 'current.json'), 'utf8')).version, 2);
  assert.equal(logFiles(a.dir).length, 0);
  const b = open(dataDir, { every: 3 });
  assert.equal(b.opened.migrated, 4);
  assert.deepEqual(b.opened.tail.map((s) => s.id), want);
});

test('AU-3 서버 메모리: 시작할 때 마지막 fullMaxDry개만 올리고, 나머지는 기록 파일에서 범위로 (구운 층이 없어도)', async (t) => {
  const dataDir = tmp(t);
  const a = open(dataDir, { every: 100, fullMaxDry: 3 });
  const all = dry(a.log, Array.from({ length: 8 }, (_, i) => stroke(i % 2 ? 'A' : 'B')));
  const b = open(dataDir, { every: 100, fullMaxDry: 3 });
  assert.deepEqual(b.opened.tail.map((s) => s.n), [6, 7, 8]);
  assert.equal(b.opened.dryTotal, 8);
  assert.equal(b.log.memFrom, 5);
  const fi = b.log.fullInfo(b.opened.tail);
  assert.deepEqual(fi.extra.fetch && [fi.extra.fetch.from, fi.extra.fetch.to], [1, 5]);
  let out = '';
  await b.log.streamRange({ from: 1, to: 8 }, (c) => { out += c; }, (f, to) => b.opened.tail.filter((s) => s.n >= f && s.n <= to));
  assert.deepEqual(out.split('\n').filter(Boolean).map((l) => JSON.parse(l).id), all.map((s) => s.id));
  // 디스크에 있는 A 획도 지운다 (상자 목록)
  const r = b.log.deleteUser('A', { memDry: b.opened.tail.filter((s) => s.clientId === 'A'), wetIds: [] });
  assert.deepEqual(r.ns, [2, 4, 6, 8]);
  assert.equal(r.disk, 2);
  // 실행 중에도: 쓴 줄만 메모리에서 뺄 수 있음
  assert.equal(b.log.trimTo(5), false, '이미 그 앞까지');
  assert.equal(b.log.trimTo(7), true);
  assert.equal(b.log.memFrom, 7);
});
