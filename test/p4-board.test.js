// P4 AP: 결정 보드. 기준값 = 계획서 표, 항목·엔진·기종 판정, 과녁 n<20 '데이터 부족', P4-3 권장 결정, 마크다운, 서버 자료.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard, recommendP43, boardMarkdown, boardItems, NONAME, BOARD_NOTE } from '../public/shared/board.js';
import { config } from '../server/config.js';
import { start, ask, ADMIN_PASSWORD } from './helpers.js';

const C = config.criteria;
const PLAN = fs.readFileSync(new URL('../docs/겹빛_입력정확도_개발계획.md', import.meta.url), 'utf8');

let clock = Date.UTC(2026, 11, 15, 6, 0);
const at = () => new Date((clock += 1000)).toISOString();
/** 과녁 시도 n개 (성공 ok개) */
function attempts(src, distanceM, n, ok, extra = {}) {
  return Array.from({ length: n }, (_, i) => ({ t: at(), src, success: i < ok, distanceM, moved: false, deviceName: '갤럭시', posture: postureFor(src), ...extra }));
}
const measure = (kind, engine, result, extra = {}) => ({ v: 1, t: (clock += 1000), kind, engine, complete: true, enough: true, distanceM: 3, deviceName: '갤럭시', posture: postureFor(engine), result, ...extra });
/** 시험 자료의 쥐는 자세 기본값 (P5 AT-2): gyro는 윗변, cam·fused는 사진 자세, aim·touch는 없음 */
function postureFor(e) { return e === 'gyro' ? 'top' : e === 'cam' || e === 'fused' ? 'back' : null; }
/** 'gyro'는 gyro·top 열 (P5 AT-2에서 gyro 열이 자세로 나뉨) */
const cellOf = (b, id, e) => b.items.find((x) => x.id === id).cells[e === 'gyro' ? 'gyro·top' : e];

/** fused가 P3-6을 모두 통과하는 자료 */
function allPass() {
  return {
    targets: [
      ...attempts('fused', 3, 20, 19), ...attempts('fused', 5, 20, 18),
      ...attempts('fused', 3, 20, 18, { moved: true }),
    ],
    measures: [
      measure('still', 'fused', { rmsPx: 0.4, rmsCm: 0.06 }, { distanceM: 4 }),
      measure('still', 'cam', { rmsPx: 0.85, rmsCm: 0.13 }, { distanceM: 4 }),
      measure('drift', 'fused', { driftPx: 10, driftPct: 0.52 }),
      measure('long', 'fused', { recalib: 0, lockRatio: 0.95 }),
      measure('occlusion', 'fused', { lockRatio: 0.85, states: {} }),
    ],
    sessions: [{ t: at(), engine: 'fused', deviceName: '갤럭시', p95: 80 }],
  };
}

test('config.criteria 값 = 계획서 P1-7·P3-6 표의 값', () => {
  const p17 = PLAN.slice(PLAN.indexOf('### P1-7. 시험과 통과 기준'), PLAN.indexOf('### P1 구현 기준'));
  const p36 = PLAN.slice(PLAN.indexOf('### P3-6. 통과 기준'), PLAN.indexOf('### P3 구현 기준'));
  assert.match(p17, new RegExp(`${C.p17.stillDistanceM}m 거리에서 10초.*RMS ≤ ${C.p17.stillRmsPx}px`));
  assert.match(p17, new RegExp(`${C.p17.driftDistanceM}m에서 1분.*가로의 ${C.p17.driftPct}%`));
  assert.match(p17, new RegExp(`${C.p17.targetDistancesM.join('m와 ')}m에서 ${C.targetMinN}회씩 \\| 성공률 ≥ ${C.p17.targetRate * 100}%`));
  assert.match(p17, new RegExp(`p95 ≤ ${C.p17.latencyP95Ms}ms`));
  assert.match(p36, new RegExp(`과녁 \\(${C.p36.targetDistancesM.join('m·')}m, 각 ${C.targetMinN}회\\) \\| 성공률 ≥ ${C.p36.targetRate * 100}%`));
  assert.match(p36, new RegExp(`재보정 ${C.p36.longRecalibMax}회, 조준 유지 비율 ≥ ${C.p36.longLockRatio * 100}%`));
  assert.match(p36, new RegExp(`사람 ${C.p36.occlusionPeople}명.*조준 유지 비율 ≥ ${C.p36.occlusionLockRatio * 100}%`));
  assert.deepEqual(C.engines, ['aim', 'gyro', 'cam', 'fused']);
  assert.equal(boardItems(C).length, 8);
});

test('과녁: 거리마다 20회 미만이면 데이터 부족, 최근 20회 성공률로 P1-7(85%)·P3-6(90%) 판정', () => {
  const few = buildBoard({ criteria: C, targets: [...attempts('gyro', 3, 19, 19), ...attempts('gyro', 5, 30, 30)] });
  assert.equal(cellOf(few, 'p17-target', 'gyro').verdict, 'nodata', '3m 19회');
  assert.equal(cellOf(few, 'p17-target', 'gyro').n, 49);
  // 3m 17/20 = 85%, 5m 20/20
  const b = buildBoard({ criteria: C, targets: [...attempts('gyro', 3, 20, 17), ...attempts('gyro', 5, 20, 20)] });
  assert.equal(cellOf(b, 'p17-target', 'gyro').verdict, 'pass');
  assert.equal(cellOf(b, 'p36-target', 'gyro').verdict, 'fail');
  assert.equal(cellOf(b, 'p17-target', 'gyro').text, '3m 85% (20) · 5m 100% (20)');
  assert.equal(cellOf(b, 'p17-target', 'aim').verdict, 'nodata', '시도가 없는 엔진');
  // 예전 실패 10회 뒤에 성공 20회 → 최근 20회만
  const later = buildBoard({ criteria: C, targets: [...attempts('aim', 3, 10, 0), ...attempts('aim', 3, 20, 20), ...attempts('aim', 5, 20, 20)] });
  assert.equal(cellOf(later, 'p36-target', 'aim').verdict, 'pass');
  // 측정 거리가 다르면(4m) 3m 칸에 안 들어감, 3.1m는 허용 안
  const off = buildBoard({ criteria: C, targets: [...attempts('aim', 4, 20, 20), ...attempts('aim', 3.1, 20, 20), ...attempts('aim', 5, 20, 20)] });
  assert.match(cellOf(off, 'p36-target', 'aim').text, /^3m 100% \(20\)/);
  // 이동 후 시도는 보통 과녁에 섞지 않는다
  const mv = buildBoard({ criteria: C, targets: [...attempts('aim', 3, 20, 0, { moved: true }), ...attempts('aim', 3, 20, 20), ...attempts('aim', 5, 20, 20)] });
  assert.equal(cellOf(mv, 'p36-target', 'aim').verdict, 'pass');
});

test('측정 시험: 정지 떨림(4m)·흐름(3m)은 다 채운 최근 기록, 덜 채운 것·표본 부족·다른 거리는 무시', () => {
  const measures = [
    measure('still', 'gyro', { rmsPx: 3.2, rmsCm: 0.5 }, { distanceM: 4 }),
    measure('still', 'gyro', { rmsPx: 9, rmsCm: 1.4 }, { distanceM: 4, complete: false }),
    measure('still', 'gyro', { rmsPx: 9, rmsCm: 1.4 }, { distanceM: 4, enough: false }),
    measure('still', 'gyro', { rmsPx: 9, rmsCm: 1.4 }, { distanceM: 3 }),
    measure('drift', 'gyro', { driftPx: 70, driftPct: 3.65 }),
  ];
  const b = buildBoard({ criteria: C, measures });
  assert.deepEqual([cellOf(b, 'p17-still', 'gyro').verdict, cellOf(b, 'p17-still', 'gyro').text, cellOf(b, 'p17-still', 'gyro').n], ['pass', '3.2px (0.5cm)', 1]);
  assert.deepEqual([cellOf(b, 'p17-drift', 'gyro').verdict, cellOf(b, 'p17-drift', 'gyro').text], ['fail', '3.65% (70px)']);
  // 10분: 재보정 1회면 미달, 융합이 아니면 유지 비율 없이 재보정만
  const long = buildBoard({ criteria: C, measures: [measure('long', 'gyro', { recalib: 1, lockRatio: null }), measure('long', 'fused', { recalib: 0, lockRatio: 0.89 }), measure('long', 'aim', { recalib: 0, lockRatio: null })] });
  assert.equal(cellOf(long, 'p36-long', 'gyro').verdict, 'fail');
  assert.equal(cellOf(long, 'p36-long', 'fused').verdict, 'fail', '유지 89%');
  assert.deepEqual([cellOf(long, 'p36-long', 'aim').verdict, cellOf(long, 'p36-long', 'aim').text], ['pass', '재보정 0 · 유지 –']);
  // 가림: 융합 상태가 없으면 해당 없음
  const occ = buildBoard({ criteria: C, measures: [measure('occlusion', 'aim', { lockRatio: null, states: null }), measure('occlusion', 'fused', { lockRatio: 0.8, states: {} })] });
  assert.equal(cellOf(occ, 'p36-occlusion', 'aim').verdict, 'na');
  assert.equal(cellOf(occ, 'p36-occlusion', 'fused').verdict, 'pass', '80%는 통과 (≥)');
});

test('지연: 최근 참여의 손 → 서버 p95 ≤ 120ms', () => {
  const sessions = [{ t: at(), engine: 'gyro', posture: 'top', deviceName: null, p95: 200 }, { t: at(), engine: 'gyro', posture: 'top', deviceName: null, p95: 110 }];
  const b = buildBoard({ criteria: C, sessions });
  assert.deepEqual([cellOf(b, 'p17-latency', 'gyro').verdict, cellOf(b, 'p17-latency', 'gyro').text, cellOf(b, 'p17-latency', 'gyro').n], ['pass', 'p95 110ms', 2]);
  assert.deepEqual(b.devices, [NONAME]);
});

test('자리 이동: 이동 후 성공률이 이동 전보다 10%p 넘게 떨어지면 미달, 이동 후 20회 미만은 데이터 부족', () => {
  const base = [...attempts('fused', 3, 20, 19)]; // 95%
  const ok = buildBoard({ criteria: C, targets: [...base, ...attempts('fused', 3, 20, 17, { moved: true })] }); // 85% → −10%p
  assert.equal(cellOf(ok, 'p36-moved', 'fused').verdict, 'pass');
  assert.match(cellOf(ok, 'p36-moved', 'fused').text, /이동 후 85% \(20\) · 전 95% \(20\) · 3m · −10%p$/);
  const bad = buildBoard({ criteria: C, targets: [...base, ...attempts('gyro', 3, 20, 20), ...attempts('gyro', 3, 20, 8, { moved: true }), ...attempts('fused', 3, 20, 16, { moved: true })] });
  assert.equal(cellOf(bad, 'p36-moved', 'fused').verdict, 'fail', '−15%p');
  assert.equal(cellOf(bad, 'p36-moved', 'gyro').verdict, 'fail', 'gyro 단독은 미달이 정상');
  const few = buildBoard({ criteria: C, targets: [...base, ...attempts('fused', 3, 10, 10, { moved: true })] });
  assert.equal(cellOf(few, 'p36-moved', 'fused').verdict, 'nodata');
});

test('기종: 전체는 한 기종이라도 미달이면 미달(그 기종 값), 기종을 고르면 그 기종만', () => {
  const targets = [
    ...attempts('fused', 3, 20, 20), ...attempts('fused', 5, 20, 20),
    ...attempts('fused', 3, 20, 14, { deviceName: '아이폰 8' }), ...attempts('fused', 5, 20, 20, { deviceName: '아이폰 8' }),
    ...attempts('fused', 3, 5, 5, { deviceName: '픽셀' }),
  ];
  const all = buildBoard({ criteria: C, targets });
  assert.deepEqual(all.devices, ['갤럭시', '아이폰 8', '픽셀']);
  const x = cellOf(all, 'p36-target', 'fused');
  assert.equal(x.verdict, 'fail');
  assert.equal(x.device, '아이폰 8');
  assert.deepEqual(x.devices, { pass: 1, fail: 1, nodata: 1 });
  assert.equal(cellOf(buildBoard({ criteria: C, targets, device: '갤럭시' }), 'p36-target', 'fused').verdict, 'pass');
  assert.equal(cellOf(buildBoard({ criteria: C, targets, device: '픽셀' }), 'p36-target', 'fused').verdict, 'nodata');
});

test('AR-3: 정지 떨림 fused ÷ cam (참고, P3 합성 기준 ≤ 50%)', () => {
  const b = buildBoard({ criteria: C, ...allPass() });
  assert.deepEqual(b.stillVsCam, { fused: 0.4, cam: 0.85, pct: 47, limitPct: 50, sameDevice: true });
  assert.equal(buildBoard({ criteria: C }).stillVsCam, null);
});

test('P4-3 권장: 모두 통과 + 프로젝터 통과 → auto, 가림 미달 → auto + 대기, 과녁 미달·프로젝터 미달 → off, 자료 없으면 권장 안 함', () => {
  const pass = allPass();
  assert.equal(buildBoard({ criteria: C, ...pass, projector: 'pass' }).p43.decision, 'auto');
  const noProj = buildBoard({ criteria: C, ...pass }).p43;
  assert.equal(noProj.decision, null, '프로젝터 확인 전');
  assert.deepEqual(noProj.missing, ['프로젝터 확인 (P4-2)']);
  assert.equal(buildBoard({ criteria: C, ...pass, projector: 'fail' }).p43.decision, 'off');

  const occFail = { ...pass, measures: [...pass.measures, measure('occlusion', 'fused', { lockRatio: 0.6, states: {} })] };
  const s = buildBoard({ criteria: C, ...occFail, projector: 'pass' }).p43;
  assert.equal(s.decision, 'standby');
  assert.deepEqual(s.reasons, ['가림 미달']);
  // 프로젝터를 아직 모르더라도 미달이 있으면 대기 (프로젝터 미달이면 off로 바뀜)
  assert.equal(buildBoard({ criteria: C, ...occFail }).p43.decision, 'standby');

  // 일부 기종 미달
  const someDev = { ...pass, targets: [...pass.targets, ...attempts('fused', 3, 20, 10, { deviceName: '아이폰 8' }), ...attempts('fused', 5, 20, 20, { deviceName: '아이폰 8' })] };
  const sd = buildBoard({ criteria: C, ...someDev, projector: 'pass' }).p43;
  assert.equal(sd.decision, 'standby');
  assert.deepEqual(sd.reasons, ['P3-6 과녁 미달 (기종 1곳)']);

  // 과녁 미달 (모든 기종)
  const tFail = { ...pass, targets: [...attempts('fused', 3, 20, 15), ...attempts('fused', 5, 20, 15)] };
  assert.equal(buildBoard({ criteria: C, ...tFail, projector: 'pass' }).p43.decision, 'off');

  // 10분만 미달 → 표에 없는 경우
  const lFail = { ...pass, measures: [...pass.measures, measure('long', 'fused', { recalib: 2, lockRatio: 0.95 })] };
  const lf = buildBoard({ criteria: C, ...lFail, projector: 'pass' }).p43;
  assert.equal(lf.decision, 'standby');
  assert.ok(lf.uncovered);

  // 자료 없음
  const none = buildBoard({ criteria: C }).p43;
  assert.equal(none.decision, null);
  assert.ok(none.missing.includes('P3-6 과녁'));
  assert.equal(none.note, BOARD_NOTE);
  assert.equal(recommendP43(buildBoard({ criteria: C, ...pass }).items, C, 'pass').decision, 'auto');
});

test('마크다운: 표 머리·항목 8줄·엔진 칸, 권장 결정과 "참고용 — 최종 결정은 팀이"', () => {
  const b = buildBoard({ criteria: C, ...allPass(), projector: 'pass' });
  const md = boardMarkdown(b, { date: '2026-12-15 16:05', projector: 'pass' });
  const lines = md.split('\n');
  const table = lines.filter((l) => l.startsWith('| '));
  assert.equal(table.length, 1 + 8);
  assert.equal(table[0], '| 계획 | 항목 | 통과 기준 | aim | gyro·top | gyro·back | cam | fused |');
  for (const row of table) assert.equal(row.split(/(?<!\\)\|/).length - 2, 8, row);
  assert.ok(md.includes('참고용 — 최종 결정은 팀이'));
  assert.ok(md.includes('권장: **camMode: auto**'));
  assert.ok(md.includes('프로젝터 확인 (P4-2): 통과'));
  assert.ok(md.includes('= **47%**'));
  // 기종 이름의 | 는 표를 깨지 않게
  const pipe = buildBoard({ criteria: C, targets: attempts('aim', 3, 20, 20, { deviceName: 'A|B' }), device: 'A|B' });
  const pmd = boardMarkdown(pipe);
  assert.ok(pmd.includes('기종: A\\|B'));
  for (const row of pmd.split('\n').filter((l) => l.startsWith('| '))) assert.equal(row.split(/(?<!\\)\|/).length - 2, 8, row);
});

test('서버: 운영자 board → 기준값과 과녁·측정 시험·참여 기록(파일)', async (t) => {
  const { connect, dataDir } = start(t);
  for (const [dir, rows] of [
    ['targettest', attempts('fused', 3, 3, 2)],
    ['measure', [measure('still', 'fused', { rmsPx: 1, rmsCm: 0.2 }, { distanceM: 4 })]],
    ['inputlog', [{ t: at(), id: 'x', engine: 'gyro', posture: 'top', latency: { p50: 30, p95: 90 }, deviceName: '갤럭시' }, { t: at(), id: 'y', engine: 'aim', latency: { p50: null, p95: null } }]],
  ]) {
    fs.mkdirSync(path.join(dataDir, dir), { recursive: true });
    fs.writeFileSync(path.join(dataDir, dir, '2026-12-14.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => admin.once('state', r));
  const r = await ask(admin, 'board', null);
  assert.equal(r.ok, true);
  assert.deepEqual(r.criteria, C);
  assert.equal(r.targets.length, 3);
  assert.deepEqual(Object.keys(r.targets[0]).sort(), ['deviceName', 'distanceM', 'engine', 'moved', 'posture', 'src', 'success', 't']);
  assert.equal(r.measures.length, 1);
  assert.deepEqual(r.sessions, [{ t: r.sessions[0].t, engine: 'gyro', deviceName: '갤럭시', p95: 90, posture: 'top' }], 'p95가 없는 참여는 뺌');
  const b = buildBoard(r);
  assert.equal(cellOf(b, 'p17-latency', 'gyro').verdict, 'pass');
});
