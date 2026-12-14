// 파일 저장. 캔버스는 날짜가 바뀌어도 지우지 않고 끝까지 쌓는다.
//   data/canvas/current.json              지금 캔버스 (1분 자동 저장, 서버를 켜면 이것을 복구)
//   data/canvas/daily/YYYY-MM-DD.json     그날의 마지막 상태 (백업, 저장할 때마다 덮어씀)
//   data/canvas/archive/<시각>.json       운영자 '캔버스 초기화' 직전 상태
//   data/snapshots/YYYY-MM-DD/*.jpg       타임랩스용 스냅샷
import fs from 'node:fs';
import path from 'node:path';

const DATE_FILE = /^\d{4}-\d{2}-\d{2}\.json$/; // 이전 형식 YYYY-MM-DD.json (_archived_ 파일은 걸리지 않음)
const stampNow = () => new Date().toISOString().replace(/[:.]/g, '-'); // 파일 이름에 쓸 수 있는 ISO 시각

export function createStore(cfg) {
  const dateKey = () => new Intl.DateTimeFormat('sv-SE', { timeZone: cfg.timezone }).format(new Date());
  const canvasDir = path.join(cfg.dataDir, 'canvas');
  const dailyDir = path.join(canvasDir, 'daily');
  const archiveDir = path.join(canvasDir, 'archive');
  const snapDir = path.join(cfg.dataDir, 'snapshots');
  const currentFile = path.join(canvasDir, 'current.json');
  for (const dir of [canvasDir, dailyDir, archiveDir, snapDir]) fs.mkdirSync(dir, { recursive: true });

  const writeAtomic = (file, data) => {
    fs.writeFileSync(file + '.tmp', data);
    fs.renameSync(file + '.tmp', file);
  };
  const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

  /** dir 안의 YYYY-MM-DD.json을 최신부터 읽어 처음으로 읽히는 것을 돌려준다. */
  const latestDated = (dir) => {
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => DATE_FILE.test(f)).sort().reverse() : [];
    for (const name of files) {
      try {
        return { name, data: readJson(path.join(dir, name)) };
      } catch (e) {
        console.warn(`[store] ⚠ ${path.relative(cfg.dataDir, path.join(dir, name))} 읽기 실패 (${e.message})`);
      }
    }
    return null;
  };

  const snapCounters = new Map();
  const nextSnapIndex = (dir) => {
    if (!snapCounters.has(dir)) {
      const n = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).length : 0;
      snapCounters.set(dir, n);
    }
    const i = snapCounters.get(dir) + 1;
    snapCounters.set(dir, i);
    return i;
  };

  return {
    dateKey,
    /** 서버를 켤 때 복구할 캔버스. 없으면 null */
    load() {
      // 1. 주 파일
      if (fs.existsSync(currentFile)) {
        try {
          return readJson(currentFile);
        } catch (e) {
          // 3. 깨졌으면 daily/의 가장 최근 파일로 대체. 깨진 파일은 다음 저장에 덮이기 전에 따로 남긴다.
          const broken = path.join(canvasDir, `current.broken-${stampNow()}.json`);
          try { fs.copyFileSync(currentFile, broken); } catch { /* 무시 */ }
          console.warn(`[store] ⚠ current.json이 깨졌습니다 (${e.message}). 원본은 ${path.basename(broken)}로 남깁니다.`);
          const daily = latestDated(dailyDir);
          if (daily) {
            console.warn(`[store] ⚠ daily/${daily.name}로 대체합니다`);
            return daily.data;
          }
          console.warn('[store] ⚠ 대체할 daily 백업이 없어 빈 캔버스로 시작합니다');
          return null;
        }
      }
      // 2. 이전 버전(data/canvas/YYYY-MM-DD.json)에서 넘어온 경우: 이름이 가장 늦은 파일
      const legacy = latestDated(canvasDir);
      if (legacy) {
        console.log(`[store] 이전 형식 캔버스에서 이전: ${legacy.name}`);
        return legacy.data;
      }
      // current.json만 없어진 경우: 빈 캔버스로 시작하면 다음 저장이 오늘 백업까지 덮으므로 백업에서 살린다.
      const daily = latestDated(dailyDir);
      if (daily) {
        console.warn(`[store] ⚠ current.json이 없어 daily/${daily.name}에서 복구합니다`);
        return daily.data;
      }
      return null;
    },
    /** 지금 캔버스를 저장하고, 같은 내용을 오늘 날짜 백업에도 덮어쓴다. */
    save(data) {
      const json = JSON.stringify(data);
      writeAtomic(currentFile, json);
      writeAtomic(path.join(dailyDir, `${dateKey()}.json`), json);
      return currentFile;
    },
    /** 운영자 '캔버스 초기화' 직전 상태 보관 */
    archive(data) {
      const file = path.join(archiveDir, `${stampNow()}.json`);
      writeAtomic(file, JSON.stringify(data));
      return file;
    },
    saveSnapshot(buf) {
      const dir = path.join(snapDir, dateKey());
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${String(nextSnapIndex(dir)).padStart(6, '0')}.jpg`);
      fs.writeFileSync(file, buf);
      writeAtomic(path.join(snapDir, 'latest.jpg'), buf);
      return file;
    },
    latestSnapshotPath: () => path.join(snapDir, 'latest.jpg'),
  };
}
