// 하루 스냅샷 → 타임랩스 영상 (ffmpeg 필요)
// 사용: npm run timelapse -- 2027-06-01 [fps]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../server/config.js';

const date = process.argv[2] || new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone }).format(new Date());
const fps = Number(process.argv[3] || 24);
const dir = path.join(config.dataDir, 'snapshots', date);
if (!fs.existsSync(dir)) {
  console.error(`스냅샷 폴더가 없습니다: ${dir}`);
  process.exit(1);
}
const frames = fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).length;
const outDir = path.join(config.dataDir, 'timelapse');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `gyeopbit-${date}.mp4`);
console.log(`${frames}장 → ${out} (${fps}fps, 약 ${(frames / fps).toFixed(1)}초)`);
const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, '%06d.jpg'),
  '-vf', 'scale=1920:1080,format=yuv420p', '-c:v', 'libx264', '-crf', '20', '-movflags', '+faststart', out], { stdio: 'inherit' });
if (r.error) { console.error('ffmpeg를 찾을 수 없습니다. https://ffmpeg.org 에서 설치하세요.'); process.exit(1); }
process.exit(r.status ?? 0);
