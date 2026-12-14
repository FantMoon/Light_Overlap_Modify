import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../server/store.js';

// 테스트마다 빈 임시 data 폴더를 만들고, 끝나면 지운다.
function tmpStore(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-store-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = createStore({ dataDir, timezone: 'Asia/Seoul' });
  return { store, dataDir, canvasDir: path.join(dataDir, 'canvas') };
}

const canvas = (tag, n = 1) => ({
  version: 2,
  mode: 'basic',
  strokes: Array.from({ length: n }, (_, i) => ({ id: `${tag}-${i}`, clientId: 'c', color: '#808080', style: 'brush', width: 18, points: [[0.1, 0.1]], dry: true })),
  colors: [['c', { hue: 30, family: 'warm', source: 'face', firstAt: 1 }]],
});
const writeJson = (file, data) => fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));

test('store: save → load 왕복, 같은 내용이 오늘 날짜 백업에도 남는다', (t) => {
  const { store, canvasDir } = tmpStore(t);
  assert.equal(store.load(), null, '처음에는 복구할 캔버스가 없다');
  const data = canvas('a', 3);
  const file = store.save(data);
  assert.equal(file, path.join(canvasDir, 'current.json'));
  assert.deepEqual(store.load(), data);
  const daily = path.join(canvasDir, 'daily', `${store.dateKey()}.json`);
  assert.deepEqual(JSON.parse(fs.readFileSync(daily, 'utf8')), data);

  const next = canvas('b', 5);
  store.save(next);
  assert.deepEqual(store.load(), next, '다시 저장하면 덮어쓴다');
  assert.deepEqual(JSON.parse(fs.readFileSync(daily, 'utf8')), next, '그날의 마지막 상태가 남는다');
  assert.deepEqual(fs.readdirSync(path.join(canvasDir, 'daily')), [`${store.dateKey()}.json`]);
});

test('store: current.json이 없으면 이전 형식 YYYY-MM-DD.json 중 가장 늦은 것에서 이전한다 (_archived_ 무시)', (t) => {
  const { store, canvasDir } = tmpStore(t);
  writeJson(path.join(canvasDir, '2026-11-30.json'), canvas('nov30'));
  writeJson(path.join(canvasDir, '2026-12-02.json'), canvas('dec02'));
  writeJson(path.join(canvasDir, '2026-12-01.json'), canvas('dec01'));
  writeJson(path.join(canvasDir, '2026-12-09_archived_2026-12-09T10-00-00-000Z.json'), canvas('archived'));
  const loaded = store.load();
  assert.equal(loaded.strokes[0].id, 'dec02-0');

  // 이전한 뒤 저장하면 current.json이 생기고, 그 다음부터는 current.json을 읽는다.
  store.save(canvas('after'));
  writeJson(path.join(canvasDir, '2026-12-31.json'), canvas('later-legacy'));
  assert.equal(store.load().strokes[0].id, 'after-0');
});

test('store: current.json이 깨졌으면 daily/의 가장 최근 파일로 대체한다', (t) => {
  const { store, canvasDir } = tmpStore(t);
  const dailyDir = path.join(canvasDir, 'daily');
  writeJson(path.join(dailyDir, '2026-12-01.json'), canvas('d01'));
  writeJson(path.join(dailyDir, '2026-12-03.json'), canvas('d03'));
  writeJson(path.join(dailyDir, '2026-12-02.json'), canvas('d02'));
  writeJson(path.join(canvasDir, 'current.json'), '{"version":2,"strokes":[{"id":');
  assert.equal(store.load().strokes[0].id, 'd03-0');
  assert.ok(fs.readdirSync(canvasDir).some((f) => f.startsWith('current.broken-')), '깨진 원본은 따로 남긴다');
});

test('store: archive는 archive/ 폴더에 파일을 만들고 current.json은 건드리지 않는다', (t) => {
  const { store, canvasDir } = tmpStore(t);
  store.save(canvas('cur'));
  const file = store.archive(canvas('old', 2));
  assert.equal(path.dirname(file), path.join(canvasDir, 'archive'));
  assert.match(path.basename(file), /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).strokes.length, 2);
  assert.equal(store.load().strokes[0].id, 'cur-0');
});

test('store: 화면 구조 이전(layoutVersion 2)은 한 번만 일어나고, 원본은 archive/에 그대로 보관된다', (t) => {
  const { store, canvasDir } = tmpStore(t);
  const old = canvas('v1', 3); // layoutVersion 없음 = 1920×1080 좌표
  writeJson(path.join(canvasDir, 'current.json'), old);

  const first = store.migrateLayout(store.load());
  assert.ok(first.archived, '보관 파일');
  assert.match(path.basename(first.archived), /_layout-v1\.json$/);
  assert.deepEqual(JSON.parse(fs.readFileSync(first.archived, 'utf8')), old, '원본 그대로');
  assert.equal(first.data.layoutVersion, 2);
  assert.deepEqual(first.data.strokes, [], 'Q2(가): 빈 캔버스로 시작');
  assert.deepEqual(first.data.colors, old.colors, '사람의 색은 유지');
  assert.equal(store.load().layoutVersion, 2, '바꾼 결과를 바로 저장');

  const second = store.migrateLayout(store.load());
  assert.equal(second.archived, null, '두 번째 실행에서는 다시 하지 않는다');
  assert.equal(fs.readdirSync(path.join(canvasDir, 'archive')).length, 1);
});

test('store: 입력 기록·과녁 테스트는 날짜별 jsonl에 한 줄씩 덧붙인다', (t) => {
  const { store, dataDir } = tmpStore(t);
  const a = store.appendInputLog({ id: 'a', reason: 'finished' });
  store.appendInputLog({ id: 'b', reason: 'timeout' });
  const b = store.appendTargetTest({ id: 'a', success: true });
  assert.equal(path.dirname(a), path.join(dataDir, 'inputlog'));
  assert.equal(path.basename(a), `${store.dateKey()}.jsonl`);
  assert.equal(path.dirname(b), path.join(dataDir, 'targettest'));
  const lines = fs.readFileSync(a, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.id), ['a', 'b']);
});
