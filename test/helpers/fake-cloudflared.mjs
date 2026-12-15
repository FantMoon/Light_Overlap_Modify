// 시험용 가짜 cloudflared (P4 AL). scripts/tunnel.mjs는 환경변수 CLOUDFLARED가 .mjs면 node로 이것을 띄운다.
// 진짜 cloudflared처럼 stderr에 잡음 섞인 로그 → 상자 안 주소 → '연결됨' 줄을 쓴다.
//   FAKE_CF_LABEL   주소 이름 (기본 fake-tunnel-words) → https://<이름>.trycloudflare.com
//   FAKE_CF_MODE    ok(기본, 계속 살아 있음) | ratelimit(429로 끝) | silent(주소 없이 계속)
//   FAKE_CF_ARGS    받은 인자를 이 파일에 JSON으로 쓴다
// 부모(tunnel.mjs)가 사라지면 스스로 끝난다 (Windows에서는 시험이 부모를 강제로 끄므로 고아로 남지 않게).
import fs from 'node:fs';

const label = process.env.FAKE_CF_LABEL || 'fake-tunnel-words';
const mode = process.env.FAKE_CF_MODE || 'ok';
if (process.env.FAKE_CF_ARGS) fs.writeFileSync(process.env.FAKE_CF_ARGS, JSON.stringify(process.argv.slice(2)));

const ts = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const log = (lvl, msg) => process.stderr.write(`\x1b[90m${ts()}\x1b[0m \x1b[32m${lvl}\x1b[0m ${msg}\n`);

log('INF', 'Thank you for trying Cloudflare Tunnel. ... (https://www.cloudflare.com/website-terms/) ... https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/get-started');
log('INF', 'Requesting new quick Tunnel on trycloudflare.com...');
if (mode === 'ratelimit') {
  log('ERR', 'failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": 429 Too Many Requests');
  process.exit(1);
}
if (mode === 'ok') {
  const url = `https://${label}.trycloudflare.com`;
  const w = 92;
  log('INF', `+${'-'.repeat(w)}+`);
  log('INF', `|  ${'Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):'.padEnd(w - 2)}|`);
  // 주소 줄을 두 조각으로 나눠 보낸다 (줄 단위로 모으는지)
  const line = `\x1b[90m${ts()}\x1b[0m \x1b[32mINF\x1b[0m |  ${url.padEnd(w - 2)}|\n`;
  process.stderr.write(line.slice(0, 40));
  setTimeout(() => {
    process.stderr.write(line.slice(40));
    log('INF', `+${'-'.repeat(w)}+`);
    log('INF', 'Version 2025.1.0');
    setTimeout(() => log('INF', 'Registered tunnel connection connIndex=0 connection=0000 event=0 ip=198.41.192.7 location=icn06 protocol=quic'), 50);
  }, 30);
}

const ppid = process.ppid;
setInterval(() => {
  try { process.kill(ppid, 0); } catch { process.exit(0); }
}, 300);
setTimeout(() => process.exit(0), 60000); // 안전장치
