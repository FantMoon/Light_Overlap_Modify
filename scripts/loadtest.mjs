#!/usr/bin/env node
// 부하 시험 (P5 AV-1): 실제 폰 프로토콜로 그리는 가상 폰 N대 + 헤드리스 표시 화면. 합격이면 종료 코드 0.
//
//   node scripts/loadtest.mjs --phones 10 --queue 3 --minutes 30 --playwright <…/node_modules/playwright/index.mjs>
//   npm run test:load            (짧은 판: 2분, 폰 5대 — P5 BA. npm test와 따로. 표시 화면까지 재려면 PLAYWRIGHT_MODULE=<…/playwright/index.mjs>)
//   옵션: --phones 10 (그리는 자리) --queue 3 (그 위로 대기열에서 기다리는 자리) --minutes 10 (기본)
//         --seconds N (분 대신)  --tick 10 (초마다 한 줄)  --gpu on|off  --session 20,60 (관객 1명 참여 초)
//         --url http://주소:포트 --display-token 토큰  (이미 켠 서버에. 없으면 임시 data 폴더로 서버를 따로 켬)
//         --keep (임시 data 폴더를 남김)  --json (결과 JSON 한 줄)  --no-display (서버 쪽만)
//
// 합격 기준 (P5 AV-1): 오류 0 (폰 연결 실패·끊김·응답 없음, 서버 console.error, 표시 화면 오류·연결 끊김)
//                      손 → 화면 p95 < 200ms (표시 화면이 그린 모든 점), 표시 화면 60fps (구간마다 57fps 이상)
// 표시 화면은 playwright가 있어야 잰다 (프로젝트 의존성이 아님, README '테스트'). 없으면 서버 쪽만 재고 그렇다고 알린다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnServer } from './lib/server-child.mjs';
import { createLoad, openDisplayPage, pct, loadChromium } from './lib/load.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CRITERIA = { errors: 0, handToScreenP95: 200, fpsMin: 57 };
const DISPLAY_TOKEN = 'loadtest-display';
// 표본이 수십만 개라 Math.max(...xs)는 호출 스택을 넘긴다 → 반복문으로
export const maxOf = (xs) => { let m = -Infinity; for (const v of xs) if (v > m) m = v; return m; };
export const minOf = (xs) => { let m = Infinity; for (const v of xs) if (v < m) m = v; return m; };
const ADMIN_PASSWORD = 'loadtest-admin';

export function args(argv = process.argv.slice(2)) {
  const o = { phones: 10, queue: 3, seconds: 10 * 60, tick: 10, gpu: 'on', session: [20, 60], url: null, displayToken: null, playwright: null, keep: false, json: false, seed: 1, tz: null, dataDir: null, display: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => argv[++i];
    if (a === '--phones') o.phones = Number(v());
    else if (a === '--queue') o.queue = Number(v());
    else if (a === '--minutes') o.seconds = Number(v()) * 60;
    else if (a === '--seconds') o.seconds = Number(v());
    else if (a === '--tick') o.tick = Number(v());
    else if (a === '--gpu') o.gpu = v();
    else if (a === '--session') o.session = v().split(',').map(Number);
    else if (a === '--url') o.url = v().replace(/\/+$/, '');
    else if (a === '--display-token') o.displayToken = v();
    else if (a === '--playwright') o.playwright = v();
    else if (a === '--keep') o.keep = true;
    else if (a === '--json') o.json = true;
    else if (a === '--seed') o.seed = Number(v());
    else if (a === '--data') o.dataDir = v();
    else if (a === '--no-display') o.display = false;
  }
  return o;
}

/**
 * 부하를 걸고 tick초마다 onTick(row). 서버를 따로 켰으면 그 수치도.
 * @returns 요약 (summary)
 */
export async function runLoadTest(o, { onTick = () => {}, log = console.log, server: srvOpts = {} } = {}) {
  const { config } = await import(pathToFileURL(path.join(ROOT, 'server/config.js')).href);
  let base = o.url, token = o.displayToken, srv = null, dataDir = null;
  if (!base) {
    dataDir = o.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-load-'));
    srv = spawnServer({ dataDir, displayToken: DISPLAY_TOKEN, adminPassword: ADMIN_PASSWORD, overrides: srvOpts.overrides || {} });
    const ready = await srv.wait('ready');
    base = `http://127.0.0.1:${ready.port}`;
    token = DISPLAY_TOKEN;
    log(`서버 (따로 켬): ${base} · data ${dataDir}`);
  }
  const chromium = o.display === false ? null : await loadChromium(o.playwright);
  let disp = null;
  if (chromium) {
    disp = await openDisplayPage({ chromium, gpu: o.gpu, url: `${base}/display?token=${encodeURIComponent(token)}`, log });
    log(`표시 화면: ${disp.renderer}`);
  } else log('⚠ playwright가 없어 표시 화면(손 → 화면 지연·fps)은 재지 않습니다. --playwright <경로> 또는 PLAYWRIGHT_MODULE');

  const load = createLoad({ base, phones: o.phones, queue: o.queue, W: config.canvasW, H: config.canvasH, seed: o.seed, sessionSec: o.session, log });
  const t0 = Date.now();
  load.start();
  const rows = [];
  const allLat = [];
  const dispErrors = [];
  let lastDrops = 0;
  const end = t0 + o.seconds * 1000;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, Math.min(o.tick * 1000, Math.max(0, end - Date.now()))));
    const row = { t: Date.now(), sec: Math.round((Date.now() - t0) / 1000), ...load.counts, phoneErrors: load.errors.length };
    if (srv) {
      const st = await srv.ask(o.statsCmd || 'stats'); // soak은 'stats-gc' (메모리 기울기를 GC 뒤 값으로)
      Object.assign(row, { cpuPct: st.cpuPct, pointerDropped: st.pointerDropped, loopP50: st.loop.p50, rssMB: st.rssMB, heapMB: st.heapMB, heapTotalMB: st.heapTotalMB, externalMB: st.externalMB, arrayBuffersMB: st.arrayBuffersMB, loopP99: st.loop.p99, loopMax: st.loop.max, serverP95: st.lat.server?.p95 ?? null, active: st.active, queue: st.queue, head: st.head, serverErrors: st.errors, serverWarnings: st.warnings, dataBytes: st.dataBytes, canvas: st.canvas, lastErrors: st.lastErrors });
    }
    if (disp) {
      const d = await disp.sample();
      for (const v of d.lat) allLat.push(v);
      const drops = d.socket.drops - lastDrops;
      lastDrops = d.socket.drops;
      if (drops > 0) dispErrors.push({ t: Date.now(), kind: 'display-disconnect', detail: `${drops}번` });
      Object.assign(row, { fps: d.fps, longFrames: d.long, worstFrameMs: d.worstMs, displayP95: pct(d.lat, 95), displayN: d.lat.length, displayHeapMB: d.heapMB, baseN: d.canvas.baseN, bakes: d.canvas.bake?.uploaded ?? 0, bakeFailed: d.canvas.bake?.failed ?? 0 });
    }
    rows.push(row);
    onTick(row);
  }
  await load.stop();
  let finalDisp = null;
  if (disp) {
    await new Promise((r) => setTimeout(r, 1500));
    const d = await disp.sample();
    for (const v of d.lat) allLat.push(v);
    finalDisp = d;
    await disp.close();
  }
  let srvExit = null;
  if (srv) {
    srvExit = await srv.ask('exit');
    await srv.exited;
  }
  const errors = [...load.errors, ...(disp?.errors || []), ...dispErrors, ...((srvExit?.lastErrors || []).map((e) => ({ t: e.t, kind: 'server-error', detail: e.text })))];
  const fpsRows = rows.filter((r) => r.fps != null);
  const summary = {
    phones: o.phones, queue: o.queue, seconds: o.seconds, ...load.counts,
    errors: errors.length + Math.max(0, (srvExit?.errors ?? 0) - (srvExit?.lastErrors?.length ?? 0)),
    errorList: errors.slice(0, 30),
    serverWarnings: srvExit?.warnings ?? null, warningList: srvExit?.lastWarnings ?? [],
    handToScreen: allLat.length ? { p50: pct(allLat, 50), p95: pct(allLat, 95), p99: pct(allLat, 99), max: maxOf(allLat), n: allLat.length } : null,
    handToServerP95Max: rows.some((r) => r.serverP95 != null) ? maxOf(rows.map((r) => r.serverP95 ?? 0)) : null,
    fps: fpsRows.length ? { min: minOf(fpsRows.map((r) => r.fps)), mean: fpsRows.reduce((a, r) => a + r.fps, 0) / fpsRows.length, worstFrameMs: maxOf(fpsRows.map((r) => r.worstFrameMs)), longFrames: fpsRows.reduce((a, r) => a + r.longFrames, 0) } : null,
    server: rows.some((r) => r.rssMB != null) ? {
      rssStart: rows[0].rssMB, rssEnd: rows.at(-1).rssMB, rssMax: maxOf(rows.map((r) => r.rssMB)),
      loopP50Med: pct(rows.map((r) => r.loopP50), 50), loopP99Max: maxOf(rows.map((r) => r.loopP99)), loopMax: maxOf(rows.map((r) => r.loopMax)),
      cpuMean: rows.reduce((a, r) => a + r.cpuPct, 0) / rows.length, cpuMax: maxOf(rows.map((r) => r.cpuPct)), pointerDropped: rows.at(-1).pointerDropped, head: rows.at(-1).head,
    } : null,
    display: finalDisp ? { baseN: finalDisp.canvas.baseN, bakes: finalDisp.canvas.bake.uploaded, bakeFailed: finalDisp.canvas.bake.failed, heapMB: finalDisp.heapMB } : null,
    dataDir, measuredDisplay: !!disp,
  };
  summary.pass = {
    errors: summary.errors <= CRITERIA.errors,
    handToScreen: summary.handToScreen ? summary.handToScreen.p95 < CRITERIA.handToScreenP95 : null,
    fps: summary.fps ? summary.fps.min >= CRITERIA.fpsMin : null,
  };
  summary.ok = Object.values(summary.pass).every((v) => v !== false);
  if (dataDir && !o.keep && !o.dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  return { summary, rows };
}

const f1 = (v, d = 0) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(d));
export function tickLine(r) {
  return `${String(r.sec).padStart(5)}초 · 참여 끝 ${r.sessions} · 획 ${r.head ?? '–'} · 그리는 중 ${r.active ?? '–'}(대기 ${r.queue ?? '–'})`
    + ` · 손→서버 p95 ${f1(r.serverP95)}ms · 손→화면 p95 ${f1(r.displayP95)}ms (n=${r.displayN ?? 0}) · ${f1(r.fps, 1)}fps (최장 ${f1(r.worstFrameMs)}ms)`
    + ` · 서버 ${f1(r.rssMB)}MB(힙 ${f1(r.heapMB)}/${f1(r.heapTotalMB)} 외부 ${f1(r.externalMB)}) 루프 p99 ${f1(r.loopP99)}ms · 오류 ${r.phoneErrors + (r.serverErrors ?? 0)}`;
}

export function summaryTable(s) {
  const ok = (v) => (v == null ? ' (재지 않음)' : v ? ' ✓' : ' ✗');
  return [
    '| 항목 | 기준 | 결과 |',
    '|---|---|---|',
    `| 폰 · 시간 | | 그림 ${s.phones} + 대기 ${s.queue}자리 · ${f1(s.seconds / 60, 1)}분 · 참여 ${s.sessions}회 · 연결 ${s.connects}번 · 대기열 거침 ${s.queuedWaits}번 · pointer ${s.pointers.toLocaleString()} · 지우개 ${s.erases} |`,
    `| 오류 | 0 | ${s.errors}${ok(s.pass.errors)}${s.errorList.length ? ` (${[...new Set(s.errorList.map((e) => e.kind))].join(', ')})` : ''} |`,
    `| 손 → 화면 (표시 화면이 그린 모든 점) | p95 < ${CRITERIA.handToScreenP95}ms | ${s.handToScreen ? `p50 ${f1(s.handToScreen.p50)} · p95 ${f1(s.handToScreen.p95)} · p99 ${f1(s.handToScreen.p99)} · 최대 ${f1(s.handToScreen.max)}ms (n=${s.handToScreen.n.toLocaleString()})` : '–'}${ok(s.pass.handToScreen)} |`,
    `| 표시 화면 프레임 | 구간마다 ≥ ${CRITERIA.fpsMin}fps | ${s.fps ? `최저 ${f1(s.fps.min, 1)} · 평균 ${f1(s.fps.mean, 1)}fps · 가장 긴 프레임 ${f1(s.fps.worstFrameMs)}ms · 25ms 넘는 프레임 ${s.fps.longFrames}` : '–'}${ok(s.pass.fps)} |`,
    `| 손 → 서버 p95 (구간 최대) | 참고 | ${f1(s.handToServerP95Max)}ms |`,
    `| 서버 메모리 (처음 → 끝, 최대) | 참고 | ${s.server ? `${f1(s.server.rssStart)} → ${f1(s.server.rssEnd)}MB (최대 ${f1(s.server.rssMax)})` : '–'} |`,
    `| 서버 이벤트 루프 지연 (p50 중앙값 / 구간 p99 최대 / 최대) | 참고 | ${s.server ? `${f1(s.server.loopP50Med)} / ${f1(s.server.loopP99Max)} / ${f1(s.server.loopMax)}ms (Windows 타이머 간격 ~15.6ms 포함)` : '–'} |`,
    `| 서버 CPU (코어 하나 = 100%, 평균 / 최대) · 버린 pointer | 참고 | ${s.server ? `${f1(s.server.cpuMean)} / ${f1(s.server.cpuMax)}% · ${s.server.pointerDropped}` : '–'} |`,
    `| 서버 경고(⚠) | 참고 | ${s.serverWarnings ?? '–'} |`,
    `| 마른 획 · 구운 층 | 참고 | ${s.server?.head ?? '–'}획 · ${s.display ? `${s.display.bakes}장 올림 (실패 ${s.display.bakeFailed}), 표시 화면 JS ${f1(s.display.heapMB)}MB` : '–'} |`,
  ].join('\n');
}

async function main() {
  const o = args();
  console.log(`부하 시험: 그림 ${o.phones} + 대기 ${o.queue}자리 · ${f1(o.seconds / 60, 1)}분 · 관객 1명 ${o.session[0]}~${o.session[1]}초`);
  const { summary } = await runLoadTest(o, { onTick: (r) => console.log(tickLine(r)) });
  console.log(`\n${summaryTable(summary)}`);
  if (summary.errorList.length) console.log(`\n오류 (앞 30개):\n${summary.errorList.map((e) => `  ${new Date(e.t).toISOString()} ${e.kind} ${e.detail}`).join('\n')}`);
  if (summary.warningList?.length) console.log(`\n서버 경고 (마지막 20개):\n${summary.warningList.map((e) => `  ${e.text}`).join('\n')}`);
  console.log(`\n${summary.ok ? '합격' : '불합격'}${summary.measuredDisplay ? '' : ' (표시 화면은 재지 않음)'} · 이 PC: ${os.cpus()[0].model.trim()} · Node ${process.version}`);
  if (o.json) console.log(JSON.stringify(summary));
  process.exit(summary.ok ? 0 : 1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) main().catch((e) => { console.error(e); process.exit(1); });
