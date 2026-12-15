// 백업 (P5 AY-3): BACKUP_DIR가 있으면 1시간마다 data/canvas·data/inputlog·data/measure·settings.json(+변경 이력)을
// BACKUP_DIR/<YYYY-MM-DD_HHMMSS>/로 복사한다. 운영자 '지금 백업' 버튼도 같은 일을 한다.
//
// 바뀐 파일만 복사한다: 폴더마다 backup.json(목록)이 있고, 파일마다 크기·수정 시각과 '어느 폴더에 실제로 있는지(in)'를 적는다.
//   지난번과 크기·수정 시각이 같은 파일은 복사하지 않고 지난번 목록의 in을 그대로 적는다.
//   → 폴더 하나의 backup.json만 보면 그 시각의 전체 data를 되살릴 수 있다 (scripts/restore.mjs <폴더>).
//   USB(exFAT)에서도 되도록 하드 링크를 쓰지 않는다. 그래서 백업 폴더는 지우지 않는다 (뒤 폴더가 앞 폴더의 파일을 가리킴).
// 실패해도 서버는 멈추지 않는다: 경고만 남기고 다음 시각에 다시 한다 (현장 점검 '최근 백업'에 보임).
import fs from 'node:fs';
import path from 'node:path';

export const BACKUP_KIND = 'gyeopbit-backup';
/** data 폴더 안에서 백업하는 것 (폴더는 안의 파일 전부) */
export const BACKUP_SOURCES = ['canvas', 'inputlog', 'measure', 'settings.json', 'settings-history.jsonl'];
const NAME = /^\d{4}-\d{2}-\d{2}_\d{6}$/;

/** 폴더 이름: 서버 시간대의 YYYY-MM-DD_HHMMSS */
export function backupStamp(t, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}_${p.hour}${p.minute}${p.second}`;
}

/** data 폴더의 백업할 파일 목록 { 상대 경로(/) → { size, mtimeMs, abs } } */
export function listDataFiles(dataDir) {
  const out = {};
  const walk = (rel) => {
    const abs = path.join(dataDir, rel);
    let st;
    try { st = fs.statSync(abs); } catch { return; }
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(abs).sort()) {
        if (name.endsWith('.tmp')) continue; // 쓰는 중인 임시 파일
        walk(rel ? `${rel}/${name}` : name);
      }
    } else if (st.isFile()) {
      out[rel] = { size: st.size, mtimeMs: Math.floor(st.mtimeMs), abs };
    }
  };
  for (const s of BACKUP_SOURCES) walk(s);
  return out;
}

/** 백업 폴더들 (오래된 것부터). backup.json이 있는 것만 */
export function listBackups(dir) {
  try {
    return fs.readdirSync(dir).filter((n) => NAME.test(n) && fs.existsSync(path.join(dir, n, 'backup.json'))).sort();
  } catch {
    return [];
  }
}

/** 백업 폴더의 목록. 깨졌으면 예외 */
export function readManifest(folder) {
  const m = JSON.parse(fs.readFileSync(path.join(folder, 'backup.json'), 'utf8'));
  if (m?.kind !== BACKUP_KIND || typeof m.files !== 'object') throw new Error('겹빛 백업 목록(backup.json)이 아닙니다');
  return m;
}

/**
 * @param {object} cfg config (dataDir, timezone, backup: { dir, everyMs, firstDelayMs })
 * @param {{ now?: () => number, log?: (m: string) => void, warn?: (m: string) => void }} [o]
 */
export function createBackup(cfg, { now = Date.now, log = (m) => console.log(m), warn = (m) => console.warn(m) } = {}) {
  const dir = cfg.backup?.dir ? path.resolve(cfg.backup.dir) : '';
  const status = { enabled: !!dir, dir, running: false, lastAt: null, lastOk: null, lastError: null, lastFolder: null, lastCopied: 0, lastFiles: 0, lastBytes: 0, lastMs: null, count: 0 };
  // 시작할 때 이미 있는 마지막 백업 (서버를 다시 켜도 '최근 백업'이 이어지게)
  if (dir) {
    const prev = listBackups(dir).at(-1);
    if (prev) {
      try {
        const m = readManifest(path.join(dir, prev));
        Object.assign(status, { lastAt: m.at, lastOk: m.at, lastFolder: prev, lastFiles: Object.keys(m.files).length });
      } catch { /* 깨진 목록: 다음 백업이 전부 새로 복사 */ }
    }
  }

  /** 한 번 백업. 실패해도 던지지 않는다. @returns 상태 복사본 */
  async function run(reason = 'timer') {
    if (!dir) return { ...status, error: 'disabled' };
    if (status.running) return { ...status, error: 'busy' };
    status.running = true;
    const t0 = now();
    const name = backupStamp(t0, cfg.timezone);
    const folder = path.join(dir, name);
    try {
      fs.mkdirSync(dir, { recursive: true });
      // 지난 목록 (가장 최근 폴더). 깨졌으면 없는 것으로 보고 전부 복사
      let prev = { files: {} };
      const prevName = listBackups(dir).filter((n) => n < name).at(-1);
      if (prevName) { try { prev = readManifest(path.join(dir, prevName)); } catch { prev = { files: {} }; } }
      const files = listDataFiles(cfg.dataDir);
      const manifest = { kind: BACKUP_KIND, v: 1, at: new Date(t0).toISOString(), name, reason, dataDir: cfg.dataDir, files: {} };
      let copied = 0, bytes = 0;
      fs.mkdirSync(folder, { recursive: true });
      for (const [rel, f] of Object.entries(files)) {
        const old = prev.files[rel];
        const oldThere = old && fs.existsSync(path.join(dir, old.in, rel));
        if (old && oldThere && old.size === f.size && old.mtimeMs === f.mtimeMs) {
          manifest.files[rel] = { size: f.size, mtimeMs: f.mtimeMs, in: old.in };
          continue;
        }
        const dst = path.join(folder, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        try {
          await fs.promises.copyFile(f.abs, dst);
        } catch (e) {
          if (e.code === 'ENOENT') continue; // 그 사이 지워진 파일 (wet.json 등)
          throw e;
        }
        const size = fs.statSync(dst).size; // 덧붙이는 중이었으면 복사한 만큼
        manifest.files[rel] = { size, mtimeMs: f.mtimeMs, in: name };
        copied++;
        bytes += size;
      }
      fs.writeFileSync(path.join(folder, 'backup.json.tmp'), JSON.stringify(manifest, null, 1));
      fs.renameSync(path.join(folder, 'backup.json.tmp'), path.join(folder, 'backup.json'));
      Object.assign(status, { lastAt: manifest.at, lastOk: manifest.at, lastError: null, lastFolder: name, lastCopied: copied, lastFiles: Object.keys(manifest.files).length, lastBytes: bytes, lastMs: now() - t0, count: status.count + 1 });
      log(`[backup] ${name}: 파일 ${status.lastFiles}개 중 바뀐 ${copied}개 복사 (${(bytes / 1e6).toFixed(1)}MB, ${status.lastMs}ms)`);
    } catch (e) {
      Object.assign(status, { lastAt: new Date(t0).toISOString(), lastError: `${e.code || ''} ${e.message}`.trim(), lastMs: now() - t0 });
      warn(`[backup] ⚠ 백업 실패 (${e.message}). 서버는 계속 동작합니다. ${cfg.backup?.everyMs ? `${Math.round(cfg.backup.everyMs / 60000)}분 뒤 다시 합니다` : ''}`);
    } finally {
      status.running = false;
    }
    return { ...status };
  }

  return {
    run,
    status: () => ({ ...status }),
    get enabled() { return !!dir; },
  };
}
