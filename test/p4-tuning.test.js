// P4 AQ: 실행 중 조정. 범위 밖 거절, 기본값·바꾼 값, 이력, 내보내기·불러오기 왕복, /api/config 키 목록, 폰 알림,
// 표시 화면 표식, 투사면 가로, 현장 설정 묶음(config/tokyo.env.example, --env-file).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { TUNING, TUNING_KEYS, checkTuning, cleanTuning, effectiveTuning, describeTuning, tuningDefault } from '../server/tuning.js';
import { createSettings, EXPORT_KIND } from '../server/settings.js';
import { parseEnv, loadEnvFile, envFileArg } from '../server/envfile.js';
import { config } from '../server/config.js';
import { start, ask, until, outcome, ADMIN_PASSWORD, DISPLAY_TOKEN } from './helpers.js';

const ROOT = new URL('..', import.meta.url);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-tuning-'));
const defOf = (k) => tuningDefault(config, k);

test('고급 설정 키 목록 (폰·서버로 보내는 값). 바꾸면 이 목록과 운영자 화면·문서를 같이', () => {
  assert.deepEqual(TUNING_KEYS, [
    'physicalWidthM', 'display.markers',
    'cam.hfovDeg', 'cam.procShort', 'cam.procAuto', 'cam.procAutoRule.upCellPx', 'cam.procAutoRule.upOkRatio', 'cam.procAutoRule.upMaxMs', 'cam.procAutoRule.downMs',
    'fusion.measSigmaPx', 'fusion.accNoise', 'fusion.accNoiseMoving', 'fusion.moveAcc', 'fusion.moveNis', 'fusion.outlierFrac', 'fusion.huber', 'fusion.maxCorrDrawFrac',
    'fusion.states.lockedMs', 'fusion.states.coastMs', 'fusion.states.holdMs', 'fusion.states.retryMs',
    'fusion.camHz', 'fusion.tierMaxMs', 'fusion.tierWaitMs', 'fusion.lag.defaultMs', 'fusion.minQ',
  ]);
  // 모든 키가 config.js에 있고(표식 표시만 빼고), 기본값이 범위 안
  for (const it of TUNING) {
    const d = defOf(it.key);
    assert.notEqual(d, undefined, it.key);
    assert.equal(checkTuning(it.key, d).ok, true, `${it.key} 기본값 ${d}이 범위 밖`);
  }
  // 계획서 '실기기 미검증 기본값' 표의 값이 모두 들어 있다
  const plan = fs.readFileSync(new URL('docs/겹빛_입력정확도_개발계획.md', ROOT), 'utf8');
  const from = plan.indexOf('**실기기 미검증 기본값**');
  const table = plan.slice(from, plan.indexOf('**이 계획서와 달라진 점**', from));
  for (const name of ['hfovDeg', 'measSigmaPx', 'accNoise', 'accNoiseMoving', 'moveAcc', 'moveNis', 'outlierFrac', 'huber', 'maxCorrDrawFrac', 'states', 'camHz', 'tierMaxMs', 'tierWaitMs', 'lag.defaultMs', 'minQ']) {
    assert.ok(table.includes(`\`${name}\``) || table.includes(`\`cam.${name}\``), `계획서 표에 ${name}`);
    assert.ok(TUNING_KEYS.some((k) => k.endsWith(name) || k.includes(`.${name}.`)), `고급 설정에 ${name}`);
  }
});

test('checkTuning: 범위 밖·정수 아님·형식·모르는 키는 거절, 숫자 글자는 받음', () => {
  assert.deepEqual(checkTuning('fusion.measSigmaPx', 2.5), { ok: true, value: 2.5 });
  assert.deepEqual(checkTuning('fusion.measSigmaPx', '2.5'), { ok: true, value: 2.5 });
  assert.deepEqual(checkTuning('fusion.measSigmaPx', 0.1), { ok: false, error: 'out-of-range', range: '0.5~20' });
  assert.deepEqual(checkTuning('fusion.measSigmaPx', 21), { ok: false, error: 'out-of-range', range: '0.5~20' });
  assert.equal(checkTuning('fusion.camHz', 12.5).error, 'bad-type', '정수 칸');
  assert.equal(checkTuning('fusion.camHz', 'abc').error, 'bad-type');
  assert.equal(checkTuning('fusion.camHz', '').error, 'bad-type');
  assert.equal(checkTuning('fusion.camHz', null).error, 'bad-type');
  assert.equal(checkTuning('cam.procShort', 500).error, 'out-of-range');
  assert.equal(checkTuning('cam.procShort', 640).ok, true);
  assert.equal(checkTuning('cam.procAuto', 'false').error, 'bad-type', '켬·끔은 true/false만');
  assert.equal(checkTuning('display.markers', false).ok, true);
  assert.equal(checkTuning('fusion.k.window', 10).error, 'unknown-key', '목록에 없는 값은 바꿀 수 없음');
  assert.deepEqual(cleanTuning({ 'fusion.camHz': 8, 'fusion.minQ': 5, nope: 1 }), { 'fusion.camHz': 8 });
});

test('effectiveTuning: 깊은 경로에 덮어쓰고 config는 그대로', () => {
  const before = JSON.stringify(config.fusion);
  const t = effectiveTuning(config, { 'fusion.states.holdMs': 6000, 'cam.procAutoRule.downMs': 80, physicalWidthM: 4.5, 'display.markers': false });
  assert.equal(t.fusion.states.holdMs, 6000);
  assert.equal(t.fusion.states.coastMs, config.fusion.states.coastMs, '옆 값은 그대로');
  assert.equal(t.cam.procAutoRule.downMs, 80);
  assert.deepEqual(t.cam.procAutoRule.steps, config.cam.procAutoRule.steps);
  assert.equal(t.physicalWidthM, 4.5);
  assert.equal(t.markers, false);
  assert.equal(JSON.stringify(config.fusion), before);
  const d = describeTuning(config, { 'fusion.camHz': 8 });
  assert.deepEqual(d.find((x) => x.key === 'fusion.camHz') && { v: d.find((x) => x.key === 'fusion.camHz').value, def: d.find((x) => x.key === 'fusion.camHz').default, changed: true }, { v: 8, def: 12, changed: true });
});

test('settings: 고급 설정 저장·기본값과 같으면 지움·다시 읽기·이력 한 줄씩', () => {
  const dataDir = tmp();
  let t = Date.UTC(2026, 11, 15, 7, 0);
  const s = createSettings({ ...config, dataDir }, { now: () => (t += 1000), log: () => {} });
  s.load();
  assert.equal(s.setTuning('fusion.camHz', 12.5, defOf).error, 'bad-type');
  assert.equal(s.setTuning('fusion.camHz', 40, defOf).error, 'out-of-range');
  assert.equal(fs.existsSync(s.historyFile), false, '거절은 이력에 안 남음');
  assert.deepEqual(s.setTuning('fusion.camHz', 8, defOf), { ok: true, value: 8, changed: true });
  assert.deepEqual(s.setTuning('physicalWidthM', '4.2', defOf), { ok: true, value: 4.2, changed: true });
  assert.deepEqual(s.tuning, { 'fusion.camHz': 8, physicalWidthM: 4.2 });
  assert.deepEqual(JSON.parse(fs.readFileSync(s.file, 'utf8')).tuning, { 'fusion.camHz': 8, physicalWidthM: 4.2 });
  s.setTuning('fusion.camHz', 12, defOf); // 기본값과 같음 → 지움
  assert.deepEqual(s.tuning, { physicalWidthM: 4.2 });
  assert.deepEqual(s.resetTuning('physicalWidthM', defOf), ['physicalWidthM']);
  assert.deepEqual(s.tuning, {});
  assert.equal('tuning' in JSON.parse(fs.readFileSync(s.file, 'utf8')), false);
  s.set({ camMode: 'auto' });
  const lines = fs.readFileSync(s.historyFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((h) => [h.key, h.old, h.new, h.by]), [
    ['tuning.fusion.camHz', 12, 8, 'admin'],
    ['tuning.physicalWidthM', 3, 4.2, 'admin'],
    ['tuning.fusion.camHz', 8, 12, 'admin'],
    ['tuning.physicalWidthM', 4.2, 3, 'admin'],
    ['camMode', 'off', 'auto', 'admin'],
  ]);
  assert.deepEqual(Object.keys(lines[0]), ['t', 'key', 'old', 'new', 'by']);
  assert.match(lines[0].t, /^2026-12-15T07:00:\d\d\.000Z$/);
  // 파일을 손으로 고쳐 범위 밖 값을 넣어도 읽을 때 버린다
  fs.writeFileSync(s.file, JSON.stringify({ tuning: { 'fusion.camHz': 99, 'fusion.minQ': 0.6 } }));
  const s2 = createSettings({ ...config, dataDir }, { log: () => {} });
  s2.load();
  assert.deepEqual(s2.tuning, { 'fusion.minQ': 0.6 });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('설정 내보내기 → 바꿈 → 불러오기: 같은 값으로 돌아오고, 틀린 파일은 아무것도 바꾸지 않음', () => {
  const dataDir = tmp();
  const s = createSettings({ ...config, dataDir }, { log: () => {} });
  s.load();
  s.set({ camMode: 'auto', targetDistanceM: 5 });
  s.setTuning('fusion.states.holdMs', 6000, defOf);
  s.setTuning('display.markers', false, defOf);
  const exported = JSON.parse(JSON.stringify(s.exportJson()));
  assert.equal(exported.kind, EXPORT_KIND);
  assert.deepEqual(exported.settings, { aimEngine: 'auto', targetDistanceM: 5, camMode: 'auto' });
  assert.deepEqual(exported.tuning, { 'fusion.states.holdMs': 6000, 'display.markers': false });
  assert.ok(!JSON.stringify(exported).includes('password') && !('publicUrl' in exported.settings), '비밀·공개 주소 없음');
  // 바꾼다
  s.revert();
  s.resetTuning(null, defOf);
  s.setTuning('fusion.camHz', 6, defOf);
  // 틀린 파일: 범위 밖 하나 → 아무것도 바뀌지 않음
  const bad = { ...exported, tuning: { ...exported.tuning, 'fusion.minQ': 7, 'what.ever': 1 } };
  const r = s.importJson(bad, defOf);
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors, ['fusion.minQ: 범위 밖 (0.1~1) 7', '모르는 고급 설정: what.ever']);
  assert.deepEqual(s.tuning, { 'fusion.camHz': 6 });
  assert.equal(s.importJson({ kind: 'other' }, defOf).ok, false);
  // 맞는 파일: 그대로 돌아옴 (파일에 없는 고급 설정은 기본값)
  const ok = s.importJson(exported, defOf);
  assert.equal(ok.ok, true);
  assert.deepEqual(s.values(), exported.settings);
  assert.deepEqual(s.tuning, exported.tuning);
  assert.deepEqual(JSON.parse(JSON.stringify(s.exportJson())).tuning, exported.tuning);
  assert.ok(ok.changes.includes('tuning.fusion.camHz') && ok.changes.includes('camMode'));
  const hist = fs.readFileSync(s.historyFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((h) => h.by === 'import');
  assert.ok(hist.some((h) => h.key === 'tuning.fusion.camHz' && h.old === 6 && h.new === 12));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('/api/config: 최상위 키 목록 고정, cam·fusion에 고급 설정이 반영됨', async (t) => {
  const { base, connect } = start(t);
  const cfg0 = await (await fetch(`${base}/api/config`)).json();
  assert.deepEqual(Object.keys(cfg0).sort(), [
    'aimEngine', 'band', 'calibDots', 'cam', 'camMode', 'clock', 'devtest',
    'draw', // 3차 피드백: 붓 굵기·지우개·점 간격 (폰 패드에 내 그림을 같은 굵기로, 추가만)
    'fusion', 'gyro',
    'lostLongMs', // P5 AW: 폰이 오래 끊겼을 때 안내까지 (추가만)
    'markers', 'maxActive', 'paint', 'physicalWidthM', 'publicUrl',
    'qrOpenExternal', // P5 AX: QR 주소에 openExternalBrowser=1 (추가만)
    'sessionMs', 'stage', 'supabase', 'tuningVersion',
  ]);
  assert.equal(cfg0.fusion.camHz, 12);
  assert.equal(cfg0.tuningVersion, 0);
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => admin.once('state', r));
  const r = await ask(admin, 'tuningSet', { key: 'fusion.camHz', value: 8 });
  assert.equal(r.ok, true);
  assert.equal(r.version, 1);
  const cfg1 = await (await fetch(`${base}/api/config`)).json();
  assert.equal(cfg1.fusion.camHz, 8);
  assert.equal(cfg1.fusion.minQ, config.fusion.minQ, '안 바꾼 값은 그대로');
  assert.equal(cfg1.tuningVersion, 1);
});

test('서버: 고급 설정을 바꾸면 열린 폰에 tuning 알림(다음 참여부터 쓸 값), 범위 밖은 거절, 운영자 상태에 항목', async (t) => {
  const { connect, dataDir } = start(t);
  const phone = connect('/phone');
  await ask(phone, 'hello', { clientId: 'tuning-phone-1' });
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  const st = await new Promise((r) => admin.once('state', r));
  assert.equal(st.tuning.items.length, TUNING.length);
  assert.deepEqual(Object.keys(st.tuning.items[0]).sort(), ['applies', 'changed', 'default', 'group', 'key', 'label', 'max', 'min', 'note', 'step', 'type', 'unit', 'value'].sort());
  const bad = await ask(admin, 'tuningSet', { key: 'fusion.states.holdMs', value: 70000 });
  assert.deepEqual([bad.ok, bad.error, bad.range], [false, 'out-of-range', '1000~60000']);
  const got = outcome(phone, 'tuning');
  const r = await ask(admin, 'tuningSet', { key: 'fusion.states.holdMs', value: '6000' });
  assert.equal(r.ok, true);
  const { payload } = await got;
  assert.deepEqual(Object.keys(payload).sort(), ['cam', 'fusion', 'physicalWidthM', 'version']);
  assert.equal(payload.fusion.states.holdMs, 6000);
  assert.equal(r.items.find((x) => x.key === 'fusion.states.holdMs').changed, true);
  // 기본값으로
  const back = outcome(phone, 'tuning');
  const z = await ask(admin, 'tuningReset', { key: 'fusion.states.holdMs' });
  assert.deepEqual(z.reset, ['fusion.states.holdMs']);
  assert.equal((await back).payload.fusion.states.holdMs, config.fusion.states.holdMs);
  // 이력
  const h = await ask(admin, 'settingsHistory', null);
  assert.deepEqual(h.list.map((x) => [x.key, x.old, x.new]), [['tuning.fusion.states.holdMs', 6000, 10000], ['tuning.fusion.states.holdMs', 10000, 6000]]);
  assert.ok(fs.existsSync(path.join(dataDir, 'settings-history.jsonl')));
});

test('서버: 투사면 가로를 바꾸면 과녁 지름이 바뀌고, 표식 표시를 끄면 표시 화면에 markers 알림', async (t) => {
  const { connect, srv } = start(t);
  const display = connect('/display', { token: DISPLAY_TOKEN });
  const cfgEv = await outcome(display, 'config');
  assert.equal(cfgEv.payload.markersShown, true);
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => admin.once('state', r));
  await ask(admin, 'targetTest', { on: true });
  const d0 = srv.gallery.target.d;
  await ask(admin, 'tuningSet', { key: 'physicalWidthM', value: 6 });
  assert.equal(srv.gallery.target.d, Math.round(d0 / 2), '가로 3m → 6m면 지름 절반');
  const m = outcome(display, 'markers');
  await ask(admin, 'tuningSet', { key: 'display.markers', value: false });
  assert.deepEqual((await m).payload, { shown: false });
  // 새로 붙은 표시 화면도 꺼진 값으로
  const d2 = connect('/display', { token: DISPLAY_TOKEN });
  assert.equal((await outcome(d2, 'config')).payload.markersShown, false);
});

test('서버: 설정 불러오기는 엔진·카메라·거리와 고급 설정을 바로 적용, 틀린 JSON은 거절', async (t) => {
  const { connect, srv } = start(t);
  const admin = connect('/admin', { password: ADMIN_PASSWORD });
  await new Promise((r) => admin.once('state', r));
  assert.deepEqual(await ask(admin, 'settingsImport', { json: '{nope' }), { ok: false, errors: ['JSON 형식이 아닙니다'] });
  const json = { kind: EXPORT_KIND, v: 1, settings: { camMode: 'auto', aimEngine: 'fused', targetDistanceM: 5 }, tuning: { physicalWidthM: 4 } };
  const r = await ask(admin, 'settingsImport', { json: JSON.stringify(json) });
  assert.equal(r.ok, true);
  assert.deepEqual([srv.gallery.camMode, srv.gallery.aimEngine, srv.gallery.targetDistanceM, srv.gallery.cfg.physicalWidthM], ['auto', 'fused', 5, 4]);
  const ex = await ask(admin, 'settingsExport', null);
  assert.deepEqual([ex.json.settings, ex.json.tuning], [json.settings, json.tuning]);
});

test('현장 설정 묶음: config/tokyo.env.example에 필요한 키, env 파일 읽기(주석·따옴표·export, 이미 있는 값이 이김)', () => {
  const ex = Object.fromEntries(parseEnv(fs.readFileSync(new URL('config/tokyo.env.example', ROOT), 'utf8')));
  for (const k of ['PUBLIC_URL', 'ADMIN_PASSWORD', 'DISPLAY_TOKEN', 'CAM_MODE', 'AIM_ENGINE', 'PHYSICAL_WIDTH_M', 'HTTPS_CERT', 'HTTPS_KEY']) assert.ok(k in ex, k);
  assert.equal(ex.ADMIN_PASSWORD, '', '비밀번호는 비워 둠 (운영 모드면 채우기 전에는 서버가 안 켜짐)');
  assert.deepEqual(parseEnv('# 주석\n\nA=1\nexport B = two words # 꼬리 주석\nC="x # y"\nD=\'q\'\nE="a\\nb"\nbad line\nA=3\n'), [['A', '3'], ['B', 'two words'], ['C', 'x # y'], ['D', 'q'], ['E', 'a\nb']]);
  const dir = tmp();
  const file = path.join(dir, 'x.env');
  fs.writeFileSync(file, '\uFEFFFOO=from-file\r\nBAR=bar\r\n');
  const env = { FOO: 'from-shell' };
  const r = loadEnvFile(file, env, () => {});
  assert.deepEqual(env, { FOO: 'from-shell', BAR: 'bar' });
  assert.deepEqual([r.set, r.kept], [['BAR'], ['FOO']]);
  assert.equal(envFileArg(['--env-file', 'a.env']), 'a.env');
  assert.equal(envFileArg(['--x', '--env-file=b.env']), 'b.env');
  assert.equal(envFileArg([]), null);
  // P5 AT-3: 우리 옵션 이름 --config (Node가 가로채지 않음). 파일 이름이 빠지면 ''
  assert.equal(envFileArg(['--config', 'c.env']), 'c.env');
  assert.equal(envFileArg(['--config=d.env']), 'd.env');
  assert.equal(envFileArg(['--config']), '');
  assert.equal(envFileArg(['--config', '--verbose']), '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('node server/index.js --config: config.js가 설정 파일 값을 읽은 채로 켜짐, 없는 파일·빠진 경로는 한국어 안내 후 exit 1 (P5 AT-3)', async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'site.env');
  fs.writeFileSync(file, `PORT=0\nDISPLAY_TOKEN=from-env-file\nDATA_DIR=${dir.replace(/\\/g, '/')}/data\nCAM_MODE=auto\n`);
  const env = { ...process.env };
  for (const k of ['PORT', 'DISPLAY_TOKEN', 'DATA_DIR', 'CAM_MODE', 'NODE_ENV', 'PUBLIC_URL']) delete env[k];
  const run = (args) => spawn(process.execPath, ['server/index.js', ...args], { cwd: new URL('.', ROOT), env, stdio: ['ignore', 'pipe', 'pipe'] });
  const child = run(['--config', file]);
  let out = '';
  child.stdout.on('data', (b) => { out += b; });
  child.stderr.on('data', (b) => { out += b; });
  t.after(() => child.kill());
  await until(() => /display\?token=/.test(out), 10000);
  assert.match(out, /\[env\] .*site\.env: 4개 읽음 \(PORT, DISPLAY_TOKEN, DATA_DIR, CAM_MODE\)/);
  assert.match(out, /display\?token=from-env-file/);
  assert.match(out, /카메라 auto\(환경변수\)/);
  assert.ok(!out.includes('from-env-file') || !/\[env\].*from-env-file/.test(out), '값은 [env] 줄에 찍지 않음');
  child.kill();
  const exitOf = async (args) => {
    const c = run(args);
    let err = '';
    c.stderr.on('data', (b) => { err += b; });
    const code = await new Promise((r) => c.on('exit', r));
    return { code, err };
  };
  // 없는 파일: Node가 아니라 서버 코드가 한국어로 안내하고 끝낸다 (Node --env-file에 기대지 않음)
  const missing = await exitOf(['--config', path.join(dir, 'none.env')]);
  assert.equal(missing.code, 1, missing.err);
  assert.match(missing.err, /설정 파일을 읽지 못해 서버를 켜지 않았습니다: .*none\.env/);
  assert.match(missing.err, /이유: 파일이 없습니다/);
  assert.match(missing.err, /config\/tokyo\.env\.example을 config\/tokyo\.env로 복사/);
  const noPath = await exitOf(['--config']);
  assert.equal(noPath.code, 1);
  assert.match(noPath.err, /--config 뒤에 설정 파일 경로가 없습니다/);
  const folder = await exitOf(['--config', dir]);
  assert.equal(folder.code, 1);
  assert.match(folder.err, /이유: 폴더입니다/);
});
