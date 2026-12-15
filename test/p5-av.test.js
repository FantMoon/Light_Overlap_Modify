// P5 AV 부하·장시간 시험 도구 (scripts/loadtest.mjs, scripts/soak.mjs, scripts/lib/load.mjs).
// 실제 30분 부하·장시간 결과는 npm test가 아니라 `npm run test:load`·`node scripts/soak.mjs`로 (README '규모·부하·장시간 시험').
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { args, CRITERIA, maxOf, minOf, runLoadTest, summaryTable } from '../scripts/loadtest.mjs';
import { offsetForMidnight, midnightCheck, SOAK } from '../scripts/soak.mjs';
import { pct, slope } from '../scripts/lib/load.mjs';

const tmp = (t, name) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `gyeopbit-av-${name}-`));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

test('AV 부하 시험 옵션: 기본 그림 10 + 대기 3, 기준 오류 0·손→화면 p95 < 200ms·57fps, npm run test:load는 폰 5대 2분 (P5 BA 짧은 판)', () => {
  const o = args([]);
  assert.deepEqual([o.phones, o.queue, o.display], [10, 3, true]);
  assert.deepEqual(CRITERIA, { errors: 0, handToScreenP95: 200, fpsMin: 57 });
  const m = args(['--phones', '4', '--queue', '1', '--minutes', '2', '--session', '5,9', '--no-display']);
  assert.deepEqual([m.phones, m.queue, m.seconds, m.session, m.display], [4, 1, 120, [5, 9], false]);
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts['test:load'], 'node scripts/loadtest.mjs --phones 5 --queue 0 --minutes 2');
  assert.equal(SOAK.rss8hMB, 200);
});

test('AV 통계: 백분위·기울기, 표본 수십만 개에서도 최대·최소 (Math.max(...) 스택 넘침 회귀)', () => {
  assert.equal(pct([], 95), null);
  assert.equal(pct([5, 1, 3, 2, 4], 50), 3);
  assert.equal(pct([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
  assert.equal(slope([0, 1, 2, 3], [10, 12, 14, 16]), 2);
  assert.equal(slope([1], [1]), null);
  const big = Array.from({ length: 600000 }, (_, i) => (i * 7919) % 100003);
  assert.throws(() => Math.max(...big), RangeError, '이 크기면 펼치기가 실제로 넘친다');
  assert.equal(maxOf(big), 100002);
  assert.equal(minOf(big), 0);
});

test('AV-2 자정: 시작 뒤 m분에 그 시간대 자정이 오는 오프셋, 날짜 파일 나뉨·이어짐 판정', (t) => {
  const start = Date.UTC(2026, 11, 15, 10, 16, 51);
  const off = offsetForMidnight(start, 15);
  assert.match(off, /^[+-]\d{2}:\d{2}$/);
  // 그 오프셋의 현지 시각으로 시작 15분(+1분 안) 뒤가 자정
  const [, sign, hh, mm] = off.match(/^([+-])(\d{2}):(\d{2})$/);
  const offMin = (sign === '-' ? -1 : 1) * (Number(hh) * 60 + Number(mm));
  const local = new Date(start + 15 * 60000 + offMin * 60000);
  const minOfDay = local.getUTCHours() * 60 + local.getUTCMinutes();
  assert.ok(minOfDay === 0 || minOfDay === 1439, `${off} → ${local.toISOString()}`);
  // 가짜 data: 두 날짜에 걸친 기록 (번호 이어짐)
  const d = tmp(t, 'mid');
  const c = path.join(d, 'canvas');
  for (const dir of [c, path.join(c, 'daily'), path.join(d, 'inputlog'), path.join(d, 'snapshots', '2026-12-14'), path.join(d, 'snapshots', '2026-12-15')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(c, 'strokes-2026-12-14.jsonl'), [1, 2, 3].map((n) => JSON.stringify({ n })).join('\n') + '\n');
  fs.writeFileSync(path.join(c, 'strokes-2026-12-15.jsonl'), [4, 5].map((n) => JSON.stringify({ n })).join('\n') + '\n');
  for (const day of ['2026-12-14', '2026-12-15']) {
    fs.writeFileSync(path.join(c, 'daily', `${day}.json`), '{}');
    fs.writeFileSync(path.join(d, 'inputlog', `${day}.jsonl`), '{}\n');
  }
  const ok = midnightCheck(d, { head: 5, baseN: 5 });
  assert.deepEqual(ok.split, { strokes: true, inputlog: true, daily: true, snapshots: true });
  assert.equal(ok.continuous, true);
  assert.equal(midnightCheck(d, { head: 6, baseN: 5 }).continuous, false, '서버 마지막 번호와 기록 줄 수가 다르면');
  fs.appendFileSync(path.join(c, 'strokes-2026-12-15.jsonl'), JSON.stringify({ n: 7 }) + '\n');
  assert.equal(midnightCheck(d, { head: 6, baseN: null }).continuous, false, '번호가 건너뛰면');
});

test('AV-1 부하 시험 (서버 쪽만, 짧게): 가상 폰이 실제 프로토콜로 그리고 오류 0, 요약 표', async (t) => {
  const dataDir = tmp(t, 'load');
  const ticks = [];
  const { summary, rows } = await runLoadTest({ ...args(['--phones', '2', '--queue', '1', '--seconds', '5', '--tick', '2', '--session', '2,3', '--no-display', '--data', dataDir]) }, { onTick: (r) => ticks.push(r), log: () => {} });
  assert.equal(summary.measuredDisplay, false);
  assert.ok(rows.length >= 2 && ticks.length === rows.length);
  assert.equal(summary.errors, 0, JSON.stringify(summary.errorList));
  assert.ok(summary.connects >= 3, `연결 ${summary.connects}`);
  assert.ok(summary.server.head > 0, '마른 획이 생김');
  assert.equal(summary.pass.errors, true);
  assert.equal(summary.ok, true);
  assert.ok(fs.readdirSync(path.join(dataDir, 'canvas')).some((f) => /^strokes-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)));
  assert.match(summaryTable(summary), /\|/);
});
