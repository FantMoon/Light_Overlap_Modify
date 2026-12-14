// 스냅샷 → 타임랩스 영상 (ffmpeg 필요)
// 사용: npm run timelapse -- 2027-06-01 [fps]   하루치
//       npm run timelapse -- all [fps]          모든 날짜를 날짜순으로 이어서 영상 하나로
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../server/config.js';

const arg = process.argv[2] || new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone }).format(new Date());
const fps = Number(process.argv[3] || 24);
const snapRoot = path.join(config.dataDir, 'snapshots');
const outDir = path.join(config.dataDir, 'timelapse');
// 스냅샷은 그림 영역만 담는다 (예전 1920×1080, 지금 1920×800). 비율을 지킨 채 1920×1080 영상 가운데에 놓고 위아래는 검은 여백.
const fit = 'scale=1920:-2:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2';
const encode = ['-vf', `${fit},format=yuv420p`, '-c:v', 'libx264', '-crf', '20', '-movflags', '+faststart'];

function runFfmpeg(args) {
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });
  if (r.error) { console.error('ffmpeg를 찾을 수 없습니다. https://ffmpeg.org 에서 설치하세요.'); return 1; }
  return r.status ?? 0;
}

if (arg === 'all') {
  // 날짜 폴더(YYYY-MM-DD)를 날짜순으로, 그 안의 000001.jpg… 를 번호순으로 이어 붙인다.
  const days = fs.existsSync(snapRoot)
    ? fs.readdirSync(snapRoot, { withFileTypes: true }).filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name)).map((d) => d.name).sort()
    : [];
  const frames = days.flatMap((day) => {
    const dir = path.join(snapRoot, day);
    return fs.readdirSync(dir).filter((f) => /^\d+\.jpg$/.test(f)).sort().map((f) => path.join(dir, f));
  });
  if (!frames.length) {
    console.error(`스냅샷이 없습니다: ${snapRoot}`);
    process.exit(1);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, 'gyeopbit-all.mp4');
  // ffmpeg concat 목록: 장마다 1/fps초. 마지막 장은 duration이 무시되므로 한 번 더 적는다.
  // 경로는 /로 바꾸고 작은따옴표는 '\'' 로 이스케이프한다.
  const quote = (f) => `file '${f.split(path.sep).join('/').replace(/'/g, "'\\''")}'`;
  const lines = frames.flatMap((f) => [quote(f), `duration ${1 / fps}`]);
  lines.push(quote(frames[frames.length - 1]));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gyeopbit-timelapse-'));
  const list = path.join(tmpDir, 'frames.txt');
  fs.writeFileSync(list, lines.join('\n') + '\n');
  console.log(`${days.length}일 (${days[0]} ~ ${days[days.length - 1]}), ${frames.length}장 → ${out} (${fps}fps, 약 ${(frames.length / fps).toFixed(1)}초)`);
  let status;
  try {
    status = runFfmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-r', String(fps), ...encode, out]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  process.exit(status);
}

// 하루치
const date = arg;
const dir = path.join(snapRoot, date);
if (!fs.existsSync(dir)) {
  console.error(`스냅샷 폴더가 없습니다: ${dir}`);
  process.exit(1);
}
const frames = fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).length;
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `gyeopbit-${date}.mp4`);
console.log(`${frames}장 → ${out} (${fps}fps, 약 ${(frames / fps).toFixed(1)}초)`);
process.exit(runFfmpeg(['-framerate', String(fps), '-i', path.join(dir, '%06d.jpg'), ...encode, out]));
