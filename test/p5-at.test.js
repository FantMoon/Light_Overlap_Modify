// P5 AT: P4 후속. 기종 이름 서버 기억(devices.json), 결정 보드 자세 열(gyro·top / gyro·back), E2E 캡처 폴더,
// 10분 시험 배터리·발열 메모. (설정 파일 --config 안내는 test/p4-tuning.test.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildBoard, boardMarkdown, boardColumns, offBasis } from '../public/shared/board.js';
import { checkMeasureNote, noteText, measureText, measuresCsv, MEASURE_CSV_HEAD } from '../public/shared/measurefmt.js';
import { config } from '../server/config.js';
import { start, ask, until, ADMIN_PASSWORD } from './helpers.js';

const C = config.criteria;
const ROOT = new URL('../', import.meta.url);

/** 기기 시험 결과 하나 (test/p4-devtest.test.js의 sample과 같은 모양, 짧게) */
const devtest = (deviceName) => ({
  deviceName,
  ua: 'Mozilla/5.0 (Linux; Android 14; SM-S911N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  lang: 'ko-KR', camMode: 'off', oneTap: true, durationMs: 4000,
  sensor: { ok: true, failReason: null, hz: 60, noiseDegS: 0.5, gravity: 9.8, unit: 'deg', unitSource: 'motion', sign: -1, signSource: 'orientation', permission: true },
  cam: null,
  tier: { tier: 'T3', engine: 'gyro', reasons: ['camMode:off'], camMs: null, camFrames: 0, ms: 100 },
  clock: { synced: true, offsetMs: 0, rttMs: 20 },
});

test('AT-1 기종 이름: devtest를 보내면 data/devices.json에 clientId → 이름, 다시 붙으면 hello 답에 실림, 이전 이름 목록', async (t) => {
  const { srv, connect, dataDir } = start(t);
  const p1 = connect('/phone');
  const hello1 = await ask(p1, 'hello', { clientId: 'dev-phone-1', ua: 'x', lang: 'ko' });
  assert.equal(hello1.deviceName, null, '처음에는 모름');
  assert.equal((await ask(p1, 'devtest', devtest('갤럭시 S23 (민수)'))).ok, true);
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'devices.json'), 'utf8'));
  assert.equal(saved.clients['dev-phone-1'].name, '갤럭시 S23 (민수)');
  assert.equal(typeof saved.clients['dev-phone-1'].t, 'number');

  // 다른 폰(clientId 없이 보낸 devtest는 기록만, 기억은 안 함)
  const p2 = connect('/phone');
  await until(() => p2.connected);
  assert.equal((await ask(p2, 'devtest', devtest('아이폰 13'))).ok, true);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(dataDir, 'devices.json'), 'utf8')).clients).length, 1);

  // 다시 붙음 (새 소켓, 같은 clientId) → 서버가 이름을 알려 줌
  p1.close();
  const p1b = connect('/phone');
  const hello2 = await ask(p1b, 'hello', { clientId: 'dev-phone-1', ua: 'x', lang: 'ko' });
  assert.equal(hello2.deviceName, '갤럭시 S23 (민수)');

  // 이전 기종 이름 고르기: devices.json + 기기 시험 기록, 최근 것부터, 같은 이름은 한 번
  const names = await ask(p1b, 'deviceNames', null);
  assert.equal(names.ok, true);
  assert.deepEqual(names.names, ['아이폰 13', '갤럭시 S23 (민수)']);

  // 폰이 inputinfo에 이름을 안 보내도 서버가 기억한 이름이 참여 기록에 들어간다
  assert.equal((await ask(p1b, 'join', { hue: 120, source: 'random' })).state, 'active');
  p1b.emit('inputinfo', { engine: 'gyro', posture: 'top' });
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await until(() => admin.connected);
  let me = null;
  await until(() => { me = srv.gallery.participants.get('dev-phone-1'); return me?.input?.engine === 'gyro'; });
  assert.equal(me.input.deviceName, '갤럭시 S23 (민수)');

  // 서버를 다시 켜도 기억 (devices.json을 시작할 때 읽음)
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-at1-'));
  fs.copyFileSync(path.join(dataDir, 'devices.json'), path.join(dir2, 'devices.json'));
  const second = start(t, { dataDir: dir2 });
  const p3 = second.connect('/phone');
  assert.equal((await ask(p3, 'hello', { clientId: 'dev-phone-1', ua: 'x', lang: 'ko' })).deviceName, '갤럭시 S23 (민수)');
});

test('AT-1 devices.json이 깨져 있어도 서버는 켜지고 빈 목록으로 시작', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-at1b-'));
  fs.writeFileSync(path.join(dir, 'devices.json'), '{ 깨짐');
  const { connect } = start(t, { dataDir: dir });
  const p = connect('/phone');
  assert.equal((await ask(p, 'hello', { clientId: 'x', ua: 'x', lang: 'ko' })).deviceName, null);
  assert.deepEqual((await ask(p, 'deviceNames', null)).names, []);
});

// ── AT-2 결정 보드 자세 열 ──
let clock = Date.UTC(2026, 11, 16, 6, 0);
const at = () => new Date((clock += 1000)).toISOString();
const attempts = (src, distanceM, n, ok, extra = {}) => Array.from({ length: n }, (_, i) => ({ t: at(), src, success: i < ok, distanceM, moved: false, deviceName: '갤럭시', ...extra }));
const measure = (kind, engine, result, extra = {}) => ({ v: 1, t: (clock += 1000), kind, engine, complete: true, enough: true, distanceM: 3, deviceName: '갤럭시', result, ...extra });
const cell = (b, id, key) => b.items.find((x) => x.id === id).cells[key];

test('AT-2 보드 열: gyro는 gyro·top / gyro·back으로 나뉘고 따로 판정, 자세 없는 옛 기록은 gyro·? 열 (있을 때만)', () => {
  assert.deepEqual(boardColumns(C).map((c) => c.key), ['aim', 'gyro·top', 'gyro·back', 'cam', 'fused']);
  assert.deepEqual(boardColumns(C, true).map((c) => c.key), ['aim', 'gyro·top', 'gyro·back', 'gyro·?', 'cam', 'fused']);
  const b = buildBoard({
    criteria: C,
    targets: [
      ...attempts('gyro', 3, 20, 19, { posture: 'top' }), ...attempts('gyro', 5, 20, 18, { posture: 'top' }), // 윗변: 95%·90% → P1-7 통과
      ...attempts('gyro', 3, 20, 10, { posture: 'back' }), ...attempts('gyro', 5, 20, 9, { posture: 'back' }), // 사진 자세: 미달
    ],
    measures: [
      measure('still', 'gyro', { rmsPx: 2.5, rmsCm: 0.4 }, { distanceM: 4, posture: 'top' }),
      measure('still', 'gyro', { rmsPx: 7, rmsCm: 1.1 }, { distanceM: 4, posture: 'back' }),
    ],
    sessions: [{ t: at(), engine: 'gyro', posture: 'back', deviceName: '갤럭시', p95: 150 }, { t: at(), engine: 'gyro', posture: 'top', deviceName: '갤럭시', p95: 90 }],
  });
  assert.deepEqual(b.columns.map((c) => c.key), ['aim', 'gyro·top', 'gyro·back', 'cam', 'fused'], '자세 없는 기록이 없으면 gyro·? 열 없음');
  assert.equal(b.unknownPosture, 0);
  assert.equal(cell(b, 'p17-target', 'gyro·top').verdict, 'pass');
  assert.equal(cell(b, 'p17-target', 'gyro·back').verdict, 'fail');
  assert.equal(cell(b, 'p17-target', 'gyro·top').n, 40, '사진 자세 기록이 섞이지 않음');
  assert.deepEqual([cell(b, 'p17-still', 'gyro·top').verdict, cell(b, 'p17-still', 'gyro·back').verdict], ['pass', 'fail']);
  assert.deepEqual([cell(b, 'p17-latency', 'gyro·top').text, cell(b, 'p17-latency', 'gyro·back').text], ['p95 90ms', 'p95 150ms']);

  // 자세 없는 옛 gyro 과녁 (P5 전) → gyro·? 열, top·back 어디에도 세지 않음
  const old = buildBoard({ criteria: C, targets: [...attempts('gyro', 3, 20, 20), ...attempts('gyro', 3, 5, 5, { posture: 'top' })] });
  assert.equal(old.unknownPosture, 20);
  assert.ok(old.columns.some((c) => c.key === 'gyro·?'));
  assert.equal(cell(old, 'p17-target', 'gyro·?').n, 20);
  assert.equal(cell(old, 'p17-target', 'gyro·top').n, 5);
  const md = boardMarkdown(old);
  assert.ok(md.includes('| aim | gyro·top | gyro·back | gyro·? | cam | fused |'));
  assert.match(md, /gyro·\? = 자세 기록 없음 \(P5 전\) 20건, 판정 근거로 쓰지 않음/);
  // aim·cam·fused는 자세와 상관없이 (기록에 posture가 있어도 그대로)
  const f = buildBoard({ criteria: C, targets: attempts('fused', 3, 20, 20, { posture: 'back' }) });
  assert.equal(cell(f, 'p17-target', 'fused').n, 20);
});

test('AT-2 P4-3 권장: off·현장 대기면 끌 때 근거 gyro·top의 P1-7을 붙이고, 그것도 미달이면 이유에 적음', () => {
  assert.equal(C.offBasis, 'gyro·top');
  // fused 과녁이 모든 기종에서 미달 → off. gyro·top은 P1-7 모두 통과
  const topPass = [
    ...attempts('fused', 3, 20, 10, { posture: 'back' }), ...attempts('fused', 5, 20, 10, { posture: 'back' }),
    ...attempts('gyro', 3, 20, 19, { posture: 'top' }), ...attempts('gyro', 5, 20, 18, { posture: 'top' }),
  ];
  const ms = [
    measure('still', 'gyro', { rmsPx: 2, rmsCm: 0.3 }, { distanceM: 4, posture: 'top' }),
    measure('drift', 'gyro', { driftPx: 20, driftPct: 1 }, { posture: 'top' }),
  ];
  const ss = [{ t: at(), engine: 'gyro', posture: 'top', deviceName: '갤럭시', p95: 80 }];
  const ok = buildBoard({ criteria: C, targets: topPass, measures: ms, sessions: ss }).p43;
  assert.equal(ok.decision, 'off');
  assert.equal(ok.fallback.column, 'gyro·top');
  assert.equal(ok.fallback.verdict, 'pass');
  assert.equal(ok.reasons.length, 1, '근거가 통과면 이유는 그대로');
  assert.ok(boardMarkdown(buildBoard({ criteria: C, targets: topPass, measures: ms, sessions: ss })).includes('끌 때 근거 (gyro·top, P1-7): 정지 떨림 통과 · 흐름 통과 · 과녁 통과 · 지연 통과'));

  // gyro·back만 통과하고 gyro·top은 과녁 미달 → off이지만 '끌 때 쓰는 gyro·top도 미달'
  const topFail = [
    ...attempts('fused', 3, 20, 10, { posture: 'back' }), ...attempts('fused', 5, 20, 10, { posture: 'back' }),
    ...attempts('gyro', 3, 20, 10, { posture: 'top' }), ...attempts('gyro', 5, 20, 10, { posture: 'top' }),
    ...attempts('gyro', 3, 20, 20, { posture: 'back' }), ...attempts('gyro', 5, 20, 20, { posture: 'back' }),
  ];
  const bad = buildBoard({ criteria: C, targets: topFail, measures: ms, sessions: ss }).p43;
  assert.equal(bad.decision, 'off');
  assert.equal(bad.fallback.verdict, 'fail');
  assert.ok(bad.reasons.some((r) => r.includes('끌 때 쓰는 gyro·top도 P1-7 미달 (과녁)')), bad.reasons.join(' / '));

  // gyro·top 기록이 없음 → off 권장에 데이터 부족으로 적음
  const none = buildBoard({ criteria: C, targets: topFail.filter((r) => r.posture !== 'top') }).p43;
  assert.equal(none.decision, 'off');
  assert.ok(none.missing.some((m) => m.startsWith('gyro·top P1-7')), none.missing.join(' / '));
  // auto 권장에는 근거를 붙이지 않는다
  assert.equal(offBasis(buildBoard({ criteria: C }).items, C).verdict, 'nodata');
});

test('AT-2 과녁 기록에 쥐는 자세가 남는다 (서버 board 자료에도)', async (t) => {
  const { srv, connect } = start(t);
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => admin.once('state', r));
  await ask(admin, 'targetTest', { on: true });
  const p = connect('/phone');
  await until(() => p.connected);
  await ask(p, 'hello', { clientId: 'tt-posture-01' });
  assert.equal((await ask(p, 'join', { hue: 120, source: 'random' })).state, 'active');
  p.emit('inputinfo', { engine: 'gyro', posture: 'top', deviceName: '픽셀' });
  const T = srv.gallery.target;
  p.emit('pointer', { x: T.x / 1920, y: T.y / 800, down: true, src: 'gyro', q: 1 });
  await new Promise((r) => setTimeout(r, 350));
  p.emit('pointer', { x: T.x / 1920, y: (T.y + 4) / 800, down: true, src: 'gyro', q: 1 });
  p.emit('pointer', { x: T.x / 1920, y: (T.y + 4) / 800, down: false, src: 'gyro', q: 0.5 });
  let rows = [];
  for (let i = 0; i < 100 && !rows.length; i++) { await new Promise((r) => setTimeout(r, 20)); rows = await ask(admin, 'targetResults', null); }
  assert.equal(rows[0].posture, 'top');
  const board = await ask(admin, 'board', null);
  assert.equal(board.targets.at(-1).posture, 'top');
});

test('AT-4 E2E 캡처: 기본은 임시 폴더, --update-screenshots일 때만 docs/screenshots (E2E 파일이 docs/screenshots에 직접 쓰지 않음)', async () => {
  const dir = new URL('e2e/', import.meta.url);
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.e2e.mjs'))) {
    const src = fs.readFileSync(new URL(f, dir), 'utf8');
    assert.ok(!/path\.join\(ROOT, ['"]docs\/screenshots/.test(src) && !/'docs', 'screenshots'/.test(src), `${f}: docs/screenshots에 직접 씀`);
    if (/\.screenshot\(/.test(src) && /calibration|markers|fusion-phone|device-test/.test(src)) assert.ok(src.includes("docShotsDir("), `${f}: docShotsDir를 씀`);
  }
  const { docShotsDir, UPDATE_SCREENSHOTS } = await import('./e2e/shots.mjs');
  assert.equal(UPDATE_SCREENSHOTS, false);
  const orig = console.log;
  console.log = () => {};
  try {
    const d = docShotsDir('unit');
    assert.ok(d.startsWith(os.tmpdir()), d);
    assert.ok(!d.includes(path.join('docs', 'screenshots')));
    fs.rmSync(d, { recursive: true, force: true });
  } finally { console.log = orig; }
});

test('AT-5 10분 시험 배터리·발열: 검사, 글자, CSV 칸(뒤에 붙임)', () => {
  assert.deepEqual(checkMeasureNote({ id: 'm1', batteryStartPct: '92', batteryEndPct: 85, heat: 'mild' }), { id: 'm1', batteryStartPct: 92, batteryEndPct: 85, heat: 'mild' });
  assert.deepEqual(checkMeasureNote({ id: 'm1', batteryStartPct: '', batteryEndPct: null, heat: '' }), { id: 'm1', batteryStartPct: null, batteryEndPct: null, heat: null });
  assert.equal(checkMeasureNote({ id: 'm1', batteryStartPct: 101 }).error, 'bad-battery');
  assert.equal(checkMeasureNote({ id: 'm1', batteryStartPct: 50.5 }).error, 'bad-battery');
  assert.equal(checkMeasureNote({ id: 'm1', heat: 'warm' }).error, 'bad-heat');
  assert.equal(checkMeasureNote({}).error, 'bad-id');
  assert.equal(noteText({ batteryStartPct: 92, batteryEndPct: 85, heat: 'hot' }), '배터리 92→85% · 발열 뜨거움');
  const rec = { id: 'm1', kind: 'long', result: { recalib: 0, lockRatio: 0.95, relocks: 1, batteryDeltaPct: null }, operator: { batteryStartPct: 92, batteryEndPct: 85, heat: 'none' } };
  assert.match(measureText(rec), /운영자: 배터리 92→85% · 발열 없음$/);
  assert.deepEqual(MEASURE_CSV_HEAD.slice(-3), ['op_battery_start', 'op_battery_end', 'heat']);
  assert.equal(MEASURE_CSV_HEAD.indexOf('minutes'), 30, '앞 칸 위치는 P4 그대로');
  const row = measuresCsv([rec]).split('\n')[1].split(',');
  assert.deepEqual(row.slice(-3), ['92', '85', 'none']);
});

test('AT-5 서버: measureNote → data/measure/notes.jsonl (기록 줄은 그대로), 목록에 operator로 합쳐짐, 다시 적으면 마지막 것', async (t) => {
  const { connect, dataDir } = start(t);
  const mdir = path.join(dataDir, 'measure');
  fs.mkdirSync(mdir, { recursive: true });
  const line = { v: 1, t: Date.now(), date: '2026-12-16 10:00', id: 'long-1', kind: 'long', engine: 'fused', complete: true, enough: true, result: { n: 100, batteryStart: 90, batteryEnd: 84 } };
  fs.writeFileSync(path.join(mdir, '2026-12-16.jsonl'), JSON.stringify(line) + '\n');
  const before = fs.readFileSync(path.join(mdir, '2026-12-16.jsonl'), 'utf8');
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => admin.once('state', r));
  const pushed = new Promise((r) => admin.once('measureNote', r));
  const r1 = await ask(admin, 'measureNote', { id: 'long-1', batteryStartPct: 91, batteryEndPct: 83, heat: 'mild' });
  assert.equal(r1.ok, true);
  assert.deepEqual({ ...r1.record.operator, t: 0 }, { batteryStartPct: 91, batteryEndPct: 83, heat: 'mild', t: 0 });
  assert.equal((await pushed).id, 'long-1');
  assert.equal((await ask(admin, 'measureNote', { id: 'nope', heat: 'hot' })).error, 'no-record');
  assert.equal((await ask(admin, 'measureNote', { id: 'long-1', heat: 'boiling' })).error, 'bad-heat');
  await ask(admin, 'measureNote', { id: 'long-1', batteryStartPct: 91, batteryEndPct: 80, heat: 'hot' });
  const list = (await ask(admin, 'measureList', null)).list;
  assert.equal(list.length, 1, '메모 줄이 기록으로 보이지 않음');
  assert.deepEqual([list[0].operator.batteryEndPct, list[0].operator.heat], [80, 'hot']);
  assert.equal(fs.readFileSync(path.join(mdir, '2026-12-16.jsonl'), 'utf8'), before, '원래 기록 줄은 고치지 않음');
  assert.equal(fs.readFileSync(path.join(mdir, 'notes.jsonl'), 'utf8').trim().split('\n').length, 2);
  const board = await ask(admin, 'board', null);
  assert.equal(board.measures.length, 1);
});

test('AT-3 package.json: start:tokyo는 우리 --config 옵션 (Node --env-file에 기대지 않음)', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('package.json', ROOT), 'utf8'));
  assert.equal(pkg.scripts['start:tokyo'], 'node server/index.js --config config/tokyo.env');
  for (const [k, v] of Object.entries(pkg.scripts)) assert.ok(!/--env-file/.test(v), `${k}: --env-file`);
  const ex = fs.readFileSync(new URL('config/tokyo.env.example', ROOT), 'utf8');
  assert.ok(ex.includes('--config config/tokyo.env'));
});
