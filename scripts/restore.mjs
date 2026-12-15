#!/usr/bin/env node
// 백업 되살리기 (P5 AY-3): node scripts/restore.mjs <백업 폴더> [--data <data 폴더>] [--config config/tokyo.env] [--force] [--dry-run]
//
//   <백업 폴더> = BACKUP_DIR 안의 YYYY-MM-DD_HHMMSS 폴더 하나 (그 시각의 전체 data. 바뀌지 않은 파일은 앞 폴더에 있어 같은 BACKUP_DIR 안에 함께 있어야 한다)
//   1. 서버가 켜져 있으면 멈춘다 (끄고 다시 실행. --force면 그래도 진행)
//   2. 백업 목록의 파일이 모두 있는지 먼저 확인한다 (하나라도 없으면 아무것도 바꾸지 않음)
//   3. 지금 data의 canvas·inputlog·measure·settings.json·settings-history.jsonl을 data/archive/<시각>_before-restore/로 옮긴다 (지우지 않음)
//   4. 백업의 파일을 data로 복사한다
//   끝나면 평소처럼 서버를 켠다 (npm start 등). 표시 화면은 다시 열면 되살린 캔버스를 그린다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { envFileArg, loadEnvFile, configFileHelp } from '../server/envfile.js';
import { BACKUP_SOURCES, readManifest } from '../server/backup.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function args(argv) {
  const o = { folder: null, data: null, force: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') o.data = argv[++i];
    else if (a === '--config' || a === '--env-file') i++;
    else if (a === '--force') o.force = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (!a.startsWith('--') && !o.folder) o.folder = a;
  }
  return o;
}

/**
 * 백업 폴더 → 되살릴 파일 목록 [{ rel, src }]. 빠진 파일이 있으면 missing에.
 * @param {string} folder
 */
export function planRestore(folder) {
  const abs = path.resolve(folder);
  const root = path.dirname(abs);
  const m = readManifest(abs);
  const files = [], missing = [];
  for (const [rel, f] of Object.entries(m.files)) {
    const src = path.join(root, f.in, ...rel.split('/'));
    if (!fs.existsSync(src)) missing.push(`${f.in}/${rel}`);
    else files.push({ rel, src, size: f.size });
  }
  return { manifest: m, files, missing };
}

/**
 * 지금 data를 archive로 옮기고 백업을 복사한다.
 * @returns {{ archived: string, moved: string[], copied: number, bytes: number }}
 */
export function applyRestore(plan, dataDir, { stamp = new Date().toISOString().replace(/[:.]/g, '-') } = {}) {
  const archived = path.join(dataDir, 'archive', `${stamp}_before-restore`);
  const moved = [];
  for (const s of BACKUP_SOURCES) {
    const from = path.join(dataDir, s);
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(archived, { recursive: true });
    fs.renameSync(from, path.join(archived, s));
    moved.push(s);
  }
  let copied = 0, bytes = 0;
  for (const f of plan.files) {
    const dst = path.join(dataDir, ...f.rel.split('/'));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(f.src, dst);
    copied++;
    bytes += fs.statSync(dst).size;
  }
  return { archived, moved, copied, bytes };
}

async function main() {
  const argv = process.argv.slice(2);
  const cfgFile = envFileArg(argv);
  if (cfgFile != null) {
    const abs = cfgFile ? path.resolve(cfgFile) : '';
    try {
      if (!cfgFile) throw Object.assign(new Error('no path'), { code: 'NOPATH' });
      loadEnvFile(abs);
    } catch (e) { console.error(configFileHelp(cfgFile, abs, e)); process.exit(1); }
  }
  const o = args(argv);
  if (!o.folder) {
    console.error('쓰는 법: node scripts/restore.mjs <백업 폴더 (BACKUP_DIR/YYYY-MM-DD_HHMMSS)> [--data <data 폴더>] [--config config/tokyo.env] [--dry-run] [--force]');
    process.exit(2);
  }
  const { config } = await import(pathToFileURL(path.join(ROOT, 'server/config.js')).href);
  const dataDir = path.resolve(o.data || config.dataDir);
  let plan;
  try {
    plan = planRestore(o.folder);
  } catch (e) {
    console.error(`⚠ 백업 폴더를 읽지 못했습니다: ${e.message}\n  BACKUP_DIR 안의 'YYYY-MM-DD_HHMMSS' 폴더(backup.json이 있는 것)를 주세요.`);
    process.exit(1);
  }
  const total = plan.files.reduce((a, f) => a + f.size, 0);
  console.log(`백업: ${path.resolve(o.folder)} (${plan.manifest.at}, 파일 ${plan.files.length}개, ${(total / 1e6).toFixed(1)}MB)`);
  console.log(`되살릴 곳: ${dataDir}`);
  if (plan.missing.length) {
    console.error(`⚠ 백업에 빠진 파일이 ${plan.missing.length}개 있습니다 (앞 백업 폴더가 같은 BACKUP_DIR 안에 있어야 합니다). 아무것도 바꾸지 않았습니다:`);
    for (const m of plan.missing.slice(0, 10)) console.error(`  ${m}`);
    process.exit(1);
  }
  // 서버가 켜져 있으면 멈춘다 (켜진 서버가 곧 덮어쓴다)
  try {
    const r = await fetch(`http://127.0.0.1:${config.port}/api/config`, { signal: AbortSignal.timeout(1500) });
    if (r.ok && !o.force) {
      console.error(`⚠ 서버가 켜져 있습니다 (포트 ${config.port}). 서버 창에서 Ctrl+C로 끈 뒤 다시 실행하세요. (그래도 하려면 --force)`);
      process.exit(1);
    }
  } catch { /* 꺼져 있음 */ }
  if (o.dryRun) {
    console.log('--dry-run: 바꾸지 않았습니다.');
    return;
  }
  const r = applyRestore(plan, dataDir);
  console.log(`지금 data를 옮김: ${r.moved.join(', ') || '(없음)'} → ${r.archived}`);
  console.log(`되살림: 파일 ${r.copied}개 (${(r.bytes / 1e6).toFixed(1)}MB). 이제 서버를 평소처럼 켜세요.`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) main().catch((e) => { console.error(e); process.exit(1); });
