// 시험용 서버 자식 프로세스 (P5 AV: scripts/loadtest.mjs · scripts/soak.mjs).
// 실제 startServer를 그대로 켜고, 부모가 stdin으로 한 줄씩 묻는 것(stats·exit)에 한 줄 JSON으로 답한다.
// 서버가 console.error로 쓴 줄은 '오류', '⚠'가 든 console.warn 줄은 '경고'로 센다 (부하 시험 기준: 오류 0).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MARK = '@@SRV ';
const SELF = fileURLToPath(import.meta.url);

/** data 폴더 크기 (바이트) */
export function dirBytes(dir) {
  let n = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) n += dirBytes(f);
    else { try { n += fs.statSync(f).size; } catch { /* 지워짐 */ } }
  }
  return n;
}

/**
 * 서버 자식 프로세스를 띄운다.
 * @param {{ dataDir: string, overrides?: object, displayToken: string, adminPassword: string }} o
 */
export function spawnServer(o) {
  const arg = Buffer.from(JSON.stringify(o)).toString('base64');
  const child = spawn(process.execPath, ['--expose-gc', SELF, '--run', arg], { stdio: ['pipe', 'pipe', 'pipe'] });
  const waiters = [];
  const stderr = [];
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.startsWith(MARK)) continue;
      const msg = JSON.parse(line.slice(MARK.length));
      const w = waiters.findIndex((x) => x.kind === msg.kind);
      if (w >= 0) waiters.splice(w, 1)[0].resolve(msg);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => { stderr.push(d); if (stderr.length > 50) stderr.shift(); });
  const exited = new Promise((r) => child.once('exit', (code) => r(code)));
  const wait = (kind, ms = 120000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`서버 자식 응답 없음: ${kind}${stderr.length ? ` (stderr: ${stderr.join('').slice(-300)})` : ''}`)), ms);
    waiters.push({ kind, resolve: (m) => { clearTimeout(timer); resolve(m); } });
  });
  const send = (cmd) => child.stdin.write(cmd + '\n');
  return { child, wait, send, exited, stderr, ask: (cmd, kind = cmd) => { const p = wait(kind); send(cmd); return p; } };
}

async function run(o) {
  const say = (m) => process.stdout.write(MARK + JSON.stringify(m) + '\n');
  const errors = [], warnings = [];
  const keep = (list, args) => { list.push({ t: Date.now(), text: args.map(String).join(' ').slice(0, 300) }); if (list.length > 200) list.shift(); };
  let errorCount = 0, warnCount = 0;
  console.log = () => {};
  console.info = () => {};
  console.debug = () => {};
  console.warn = (...a) => { if (a.some((x) => String(x).includes('⚠'))) { warnCount++; keep(warnings, a); } };
  console.error = (...a) => { errorCount++; keep(errors, a); };
  process.on('uncaughtException', (e) => { errorCount++; keep(errors, ['uncaughtException', e.stack]); });
  process.on('unhandledRejection', (e) => { errorCount++; keep(errors, ['unhandledRejection', e?.stack ?? e]); });
  const { config } = await import(pathToFileURL(path.join(ROOT, 'server/config.js')).href);
  const { startServer } = await import(pathToFileURL(path.join(ROOT, 'server/app.js')).href);
  const t0 = performance.now();
  const srv = startServer({ ...config, publicUrl: '', debugToken: '', supabaseUrl: '', ...(o.overrides || {}), dataDir: o.dataDir, displayToken: o.displayToken, adminPassword: o.adminPassword }, { port: o.port ?? 0 });
  await new Promise((r) => (srv.http.listening ? r() : srv.http.once('listening', r)));
  const loadMs = performance.now() - t0;
  let loop = monitorEventLoopDelay({ resolution: 5 });
  loop.enable();
  let cpu0 = process.cpuUsage(), wall0 = performance.now();
  const g = srv.gallery;
  say({ kind: 'ready', port: srv.http.address().port, loadMs, pid: process.pid });
  process.stdin.setEncoding('utf8');
  let buf = '';
  process.stdin.on('data', async (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const cmd = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (cmd === 'stats' || cmd === 'stats-gc') {
        if (cmd === 'stats-gc') global.gc?.();
        const m = process.memoryUsage();
        const l = { p50: loop.percentile(50) / 1e6, p99: loop.percentile(99) / 1e6, max: loop.max / 1e6 };
        loop.disable();
        loop = monitorEventLoopDelay({ resolution: 5 });
        loop.enable();
        const ps = g.publicState();
        const cpu = process.cpuUsage(cpu0), wall = performance.now() - wall0;
        cpu0 = process.cpuUsage(); wall0 = performance.now();
        const cpuPct = ((cpu.user + cpu.system) / 1000 / wall) * 100; // 코어 하나 = 100%
        say({
          kind: cmd, t: Date.now(), cpuPct, pointerDropped: srv.counters.pointerDropped, rssMB: m.rss / 1e6, heapMB: m.heapUsed / 1e6, heapTotalMB: m.heapTotal / 1e6, externalMB: m.external / 1e6, arrayBuffersMB: m.arrayBuffers / 1e6, loop: l,
          lat: g.latencySummary(), active: ps.participants.length, queue: ps.queue.length, dry: srv.canvas.dryTotal, head: srv.canvas.head,
          canvas: srv.canvas.status(), displays: srv.io.of('/display').sockets.size, phones: srv.io.of('/phone').sockets.size,
          errors: errorCount, warnings: warnCount, lastErrors: errors.slice(-5), lastWarnings: warnings.slice(-5), dataBytes: dirBytes(o.dataDir),
        });
      } else if (cmd === 'save') {
        srv.saveNow();
        say({ kind: 'save' });
      } else if (cmd === 'exit') {
        srv.saveNow();
        await srv.close().catch(() => {});
        say({ kind: 'exit', errors: errorCount, warnings: warnCount, lastErrors: errors.slice(-20), lastWarnings: warnings.slice(-20) });
        process.exit(0);
      }
    }
  });
}

if (process.argv[2] === '--run' && path.resolve(process.argv[1]).toLowerCase() === SELF.toLowerCase()) {
  run(JSON.parse(Buffer.from(process.argv[3], 'base64').toString('utf8'))).catch((e) => { process.stderr.write(String(e?.stack ?? e)); process.exit(1); });
}
