#!/usr/bin/env node
// 장시간 시험 (P5 AV-2): 부하 시험(scripts/loadtest.mjs)을 오래 걸며 5분마다 한 줄씩 data/soak/soak-<시각>.jsonl에 남기고,
// 끝나면 서버 메모리·표시 화면 메모리·디스크가 늘어나는 기울기로 8시간(하루 운영)을 추정한다.
//
//   node scripts/soak.mjs --minutes 30 --phones 10 --playwright <…/node_modules/playwright/index.mjs>
//   옵션: --log-every 5 (분)  --midnight-at 15 (시작 뒤 몇 분에 자정을 넘길지, 0이면 안 넘김)  --gpu on|off  --keep
//
// 자정: 서버를 시간대 '+HH:MM'(분 단위 오프셋, Node 24 Intl)로 켜서 시작 뒤 midnight-at분에 그 시간대의 자정이 오게 한다.
//       서버를 멈추지 않고 날짜 파일이 나뉘는지(기록·입력 기록·daily·스냅샷) 그리고 캔버스가 이어지는지(기록 줄 수 = 마지막 번호,
//       표시 화면이 그린 마지막 번호 = 서버) 확인한다. 실제 시계는 건드리지 않는다.
// 합격: 부하 시험 기준(오류 0, 손 → 화면 p95 < 200ms, 60fps) + 8시간 추정 서버 메모리 증가 < 200MB + 자정 확인.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { args as loadArgs, runLoadTest, tickLine, summaryTable } from './loadtest.mjs';
import { slope } from './lib/load.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SOAK = { rss8hMB: 200 };

/** 시작 뒤 m분에 그 시간대 자정이 오는 오프셋 '+HH:MM' (−12:00 초과 ~ +12:00) */
export function offsetForMidnight(startMs, m) {
  const at = new Date(startMs + m * 60000);
  const utcMin = at.getUTCHours() * 60 + at.getUTCMinutes() + (at.getUTCSeconds() > 0 ? 1 : 0);
  let off = (1440 - utcMin) % 1440; // 로컬 = UTC + off → 자정
  if (off > 720) off -= 1440;
  const sign = off < 0 ? '-' : '+';
  const a = Math.abs(off);
  return `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/** 날짜 파일이 나뉘었는지·캔버스가 이어지는지 */
export function midnightCheck(dataDir, { head, baseN }) {
  const list = (d, re) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => re.test(f)).sort() : []);
  const canvasDir = path.join(dataDir, 'canvas');
  const logs = list(canvasDir, /^strokes-\d{4}-\d{2}-\d{2}\.jsonl$/);
  let lines = 0, last = 0, ordered = true;
  for (const f of logs) {
    for (const l of fs.readFileSync(path.join(canvasDir, f), 'utf8').split('\n')) {
      if (!l) continue;
      const n = JSON.parse(l).n;
      if (n !== last + 1) ordered = false;
      last = n;
      lines++;
    }
  }
  const out = {
    strokeLogs: logs,
    inputlog: list(path.join(dataDir, 'inputlog'), /^\d{4}-\d{2}-\d{2}\.jsonl$/),
    daily: list(path.join(canvasDir, 'daily'), /^\d{4}-\d{2}-\d{2}\.json$/),
    snapshots: list(path.join(dataDir, 'snapshots'), /^\d{4}-\d{2}-\d{2}$/),
    lines, lastN: last, ordered, head, baseN,
  };
  out.split = { strokes: logs.length >= 2, inputlog: out.inputlog.length >= 2, daily: out.daily.length >= 2, snapshots: out.snapshots.length >= 2 };
  out.continuous = ordered && lines === head && (baseN == null || baseN === head);
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const o = { ...loadArgs(argv), tick: 60, statsCmd: 'stats-gc' };
  let logEvery = 5, midnightAt = 15;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--log-every') logEvery = Number(argv[++i]);
    if (argv[i] === '--midnight-at') midnightAt = Number(argv[++i]);
  }
  if (!argv.includes('--minutes') && !argv.includes('--seconds')) o.seconds = 30 * 60;
  const { config } = await import(pathToFileURL(path.join(ROOT, 'server/config.js')).href);
  const outDir = path.join(config.dataDir, 'soak');
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outFile = path.join(outDir, `soak-${stamp}.jsonl`);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-soak-'));
  const t0 = Date.now();
  const tz = midnightAt > 0 ? offsetForMidnight(t0, midnightAt) : config.timezone;
  console.log(`장시간 시험: 폰 ${o.phones}대 · ${(o.seconds / 60).toFixed(0)}분 · ${logEvery}분마다 기록 → ${path.relative(ROOT, outFile)}`);
  console.log(`서버 시간대 ${tz}${midnightAt > 0 ? ` (시작 뒤 ${midnightAt}분에 자정)` : ''} · data ${dataDir}`);
  const write = (obj) => fs.appendFileSync(outFile, JSON.stringify(obj) + '\n');
  write({ kind: 'start', t: t0, phones: o.phones, minutes: o.seconds / 60, timezone: tz, midnightAt, cpu: os.cpus()[0].model.trim(), node: process.version });
  const samples = [];
  let lastLog = 0;
  const { summary, rows } = await runLoadTest({ ...o, dataDir }, {
    server: { overrides: { timezone: tz } },
    onTick: (r) => {
      console.log(tickLine(r));
      samples.push({ min: (r.t - t0) / 60000, rssMB: r.rssMB, heapMB: r.heapMB, heapTotalMB: r.heapTotalMB, externalMB: r.externalMB, displayHeapMB: r.displayHeapMB, dataMB: r.dataBytes / 1e6 });
      if (r.sec - lastLog >= logEvery * 60 - 1) {
        lastLog = r.sec;
        write({ kind: 'sample', t: r.t, min: Math.round((r.t - t0) / 60000), server: { rssMB: r.rssMB, heapMB: r.heapMB, heapTotalMB: r.heapTotalMB, externalMB: r.externalMB, arrayBuffersMB: r.arrayBuffersMB, loopP99: r.loopP99, errors: r.serverErrors, warnings: r.serverWarnings }, display: { heapMB: r.displayHeapMB, fps: r.fps, worstFrameMs: r.worstFrameMs, p95: r.displayP95, n: r.displayN, baseN: r.baseN, bakes: r.bakes }, phones: { sessions: r.sessions, pointers: r.pointers, errors: r.phoneErrors }, canvas: { head: r.head, ...(r.canvas && { latestBake: r.canvas.latestBake?.n ?? null, logBytes: r.canvas.logBytes, bakeBytes: r.canvas.bakeBytes }) }, dataMB: r.dataBytes / 1e6 });
      }
    },
  });
  // 기울기 (처음 5분은 데우는 시간이라 뺌)
  const warm = samples.filter((s) => s.min >= Math.min(5, (o.seconds / 60) / 3));
  const per = (key) => { const xs = warm.filter((s) => s[key] != null); const k = slope(xs.map((s) => s.min), xs.map((s) => s[key])); return k == null ? null : k * 60; };
  const growth = { rssMBperH: per('rssMB'), heapMBperH: per('heapMB'), heapTotalMBperH: per('heapTotalMB'), externalMBperH: per('externalMB'), displayHeapMBperH: per('displayHeapMB'), dataMBperH: per('dataMB') };
  const est8h = { rssMB: growth.rssMBperH == null ? null : growth.rssMBperH * 8, displayHeapMB: growth.displayHeapMBperH == null ? null : growth.displayHeapMBperH * 8, dataMB: growth.dataMBperH == null ? null : growth.dataMBperH * 8 };
  const last = rows.at(-1) || {};
  const mid = midnightAt > 0 ? midnightCheck(dataDir, { head: summary.server?.head ?? last.head, baseN: summary.display?.baseN ?? null }) : null;
  const pass = {
    ...summary.pass,
    rss8h: est8h.rssMB == null ? null : est8h.rssMB < SOAK.rss8hMB,
    midnight: mid ? Object.values(mid.split).every(Boolean) && mid.continuous : null,
  };
  const ok = Object.values(pass).every((v) => v !== false);
  write({ kind: 'summary', t: Date.now(), ok, pass, growth, est8h, midnight: mid, summary: { ...summary, errorList: summary.errorList.slice(0, 10) } });
  console.log(`\n${summaryTable(summary)}`);
  const f = (v, d = 1) => (v == null ? '–' : v.toFixed(d));
  console.log('\n| 장시간 | 기준 | 결과 |\n|---|---|---|');
  console.log(`| 서버 메모리 기울기 → 8시간 추정 | < ${SOAK.rss8hMB}MB | ${f(growth.rssMBperH)}MB/시간 → ${f(est8h.rssMB)}MB${pass.rss8h == null ? '' : pass.rss8h ? ' ✓' : ' ✗'} (힙 ${f(growth.heapMBperH)}MB/시간) |`);
  console.log(`| 표시 화면 JS 메모리 기울기 → 8시간 | 참고 | ${f(growth.displayHeapMBperH)}MB/시간 → ${f(est8h.displayHeapMB)}MB |`);
  console.log(`| 디스크 증가 → 8시간 | 참고 | ${f(growth.dataMBperH)}MB/시간 → ${f(est8h.dataMB)}MB |`);
  if (mid) {
    console.log(`| 자정 날짜 파일 나뉨 (기록·입력·daily·스냅샷) | 모두 2개 이상 | ${mid.strokeLogs.length}·${mid.inputlog.length}·${mid.daily.length}·${mid.snapshots.length}${Object.values(mid.split).every(Boolean) ? ' ✓' : ' ✗'} (${mid.strokeLogs.join(', ')}) |`);
    console.log(`| 캔버스 이어짐 (기록 줄 = 마지막 번호 = 표시 화면) | 같음 | ${mid.lines} = ${mid.head} = ${mid.baseN ?? '–'}${mid.continuous ? ' ✓' : ' ✗'} |`);
  }
  console.log(`\n${ok ? '합격' : '불합격'} · 기록: ${path.relative(ROOT, outFile)}`);
  if (!argv.includes('--keep')) fs.rmSync(dataDir, { recursive: true, force: true });
  else console.log(`data 폴더: ${dataDir}`);
  process.exit(ok ? 0 : 1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) main().catch((e) => { console.error(e); process.exit(1); });
