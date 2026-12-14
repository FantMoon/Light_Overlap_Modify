// 파일 저장: data/canvas/YYYY-MM-DD.json (1분 자동 저장), data/snapshots/YYYY-MM-DD/*.jpg
import fs from 'node:fs';
import path from 'node:path';

export function createStore(cfg) {
  const dateKey = () => new Intl.DateTimeFormat('sv-SE', { timeZone: cfg.timezone }).format(new Date());
  const canvasDir = path.join(cfg.dataDir, 'canvas');
  const snapDir = path.join(cfg.dataDir, 'snapshots');
  fs.mkdirSync(canvasDir, { recursive: true });
  fs.mkdirSync(snapDir, { recursive: true });

  const writeAtomic = (file, data) => {
    fs.writeFileSync(file + '.tmp', data);
    fs.renameSync(file + '.tmp', file);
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
    loadToday() {
      const file = path.join(canvasDir, `${dateKey()}.json`);
      if (!fs.existsSync(file)) return null;
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (e) {
        console.error('[store] 복구 실패', e.message);
        return null;
      }
    },
    saveToday(data) {
      const file = path.join(canvasDir, `${dateKey()}.json`);
      writeAtomic(file, JSON.stringify(data));
      return file;
    },
    archiveToday(data) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const file = path.join(canvasDir, `${dateKey()}_archived_${stamp}.json`);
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
