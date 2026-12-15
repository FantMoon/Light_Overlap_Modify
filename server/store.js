// 파일 저장. 캔버스는 날짜가 바뀌어도 지우지 않고 끝까지 쌓는다.
//   data/canvas/current.json              지금 캔버스 (1분 자동 저장, 서버를 켜면 이것을 복구)
//   data/canvas/daily/YYYY-MM-DD.json     그날의 마지막 상태 (백업, 저장할 때마다 덮어씀)
//   data/canvas/archive/<시각>.json       운영자 '캔버스 초기화' 직전 상태
//   data/snapshots/YYYY-MM-DD/*.jpg       타임랩스용 스냅샷
//   data/inputlog/YYYY-MM-DD.jsonl        참여 1회 = 1줄 (입력 방식·지연 요약. 사진·영상·얼굴 정보 없음)
//   data/targettest/YYYY-MM-DD.jsonl      과녁 테스트 시도 1회 = 1줄
//   data/devicetests.jsonl                폰 ?test=device 결과 1건 = 1줄 (P4 AN. 숫자·짧은 글자만, 사진·영상·얼굴 없음)
//   data/devices.json                     clientId → 기종 이름 (P5 AT-1. 기기 시험을 보낼 때 기억, 재접속하면 폰에 알려 준다)
//   data/measure/YYYY-MM-DD.jsonl         측정 시험 1회 = 1줄 (P4 AO. 결과 숫자만, 좌표 표본·사진·영상 없음)
//   data/measure/notes.jsonl              10분 시험에 운영자가 적은 배터리 %·발열 (P5 AT-5. 기록 줄은 고치지 않고 따로 덧붙임)
import fs from 'node:fs';
import path from 'node:path';
import { needsLayoutUpgrade, upgradeLayout } from './layout.js';

const DATE_FILE = /^\d{4}-\d{2}-\d{2}\.json$/; // 이전 형식 YYYY-MM-DD.json (_archived_ 파일은 걸리지 않음)
const stampNow = () => new Date().toISOString().replace(/[:.]/g, '-'); // 파일 이름에 쓸 수 있는 ISO 시각

export function createStore(cfg) {
  const dateKey = () => new Intl.DateTimeFormat('sv-SE', { timeZone: cfg.timezone }).format(new Date());
  const canvasDir = path.join(cfg.dataDir, 'canvas');
  const dailyDir = path.join(canvasDir, 'daily');
  const archiveDir = path.join(canvasDir, 'archive');
  const snapDir = path.join(cfg.dataDir, 'snapshots');
  const inputLogDir = path.join(cfg.dataDir, 'inputlog');
  const targetTestDir = path.join(cfg.dataDir, 'targettest');
  const deviceTestFile = path.join(cfg.dataDir, 'devicetests.jsonl');
  const devicesFile = path.join(cfg.dataDir, 'devices.json');
  const measureDir = path.join(cfg.dataDir, 'measure');
  const currentFile = path.join(canvasDir, 'current.json');
  for (const dir of [canvasDir, dailyDir, archiveDir, snapDir]) fs.mkdirSync(dir, { recursive: true });

  const writeAtomic = (file, data) => {
    fs.writeFileSync(file + '.tmp', data);
    fs.renameSync(file + '.tmp', file);
  };
  const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  /** dir/YYYY-MM-DD.jsonl 끝에 한 줄 덧붙인다 (폴더는 처음 쓸 때 만든다). 실패하면 예외 → 호출하는 쪽에서 경고만 */
  const appendLine = (dir, record) => {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${dateKey()}.jsonl`);
    fs.appendFileSync(file, JSON.stringify(record) + '\n');
    return file;
  };

  /** jsonl 파일을 읽는다. 없으면 빈 목록, 깨진 줄(쓰다 끊김)은 건너뛴다 */
  const readJsonl = (file) => {
    if (!fs.existsSync(file)) return [];
    const out = [];
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch { /* 쓰다 끊긴 줄 */ }
    }
    return out;
  };

  /** dir 안의 날짜별 jsonl을 모두 (날짜 순으로) 읽는다. days가 있으면 최근 그만큼의 날만 */
  const readDatedJsonl = (dir, days = 0) => {
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort() : [];
    return (days > 0 ? files.slice(-days) : files).flatMap((f) => readJsonl(path.join(dir, f)));
  };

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
    /** 운영자 '캔버스 비우기' 직전 상태 보관. tag가 있으면 파일 이름 뒤에 붙인다. */
    archive(data, tag = '') {
      const file = path.join(archiveDir, `${stampNow()}${tag ? `_${tag}` : ''}.json`);
      writeAtomic(file, JSON.stringify(data));
      return file;
    },
    /**
     * 화면 구조가 예전(layoutVersion 없음 = 1920×1080 좌표)인 데이터를 한 번만 지금 구조로 바꾼다.
     * 원본은 먼저 archive/에 보관하고, 바꾼 결과를 바로 저장해 다음 실행부터는 다시 처리하지 않는다.
     * @returns {{ data, archived: string|null }}
     */
    migrateLayout(data) {
      if (!needsLayoutUpgrade(data)) return { data, archived: null };
      const archived = this.archive(data, `layout-v${Number(data.layoutVersion) || 1}`);
      const upgraded = upgradeLayout(data);
      this.save(upgraded);
      return { data: upgraded, archived };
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
    appendInputLog: (record) => appendLine(inputLogDir, record),
    appendTargetTest: (record) => appendLine(targetTestDir, record),
    /** 기기 시험 (P4 AN): data/devicetests.jsonl 한 파일에 덧붙인다 */
    appendDeviceTest(record) {
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      fs.appendFileSync(deviceTestFile, JSON.stringify(record) + '\n');
      return deviceTestFile;
    },
    /** clientId → 기종 이름 (P5 AT-1). { clients: { [clientId]: { name, t } } }. 없거나 깨졌으면 빈 것 */
    readDevices() {
      try {
        const d = readJson(devicesFile);
        return d && typeof d.clients === 'object' && d.clients ? d : { clients: {} };
      } catch (e) {
        if (e.code !== 'ENOENT') console.warn(`[저장] devices.json 읽기 실패 (${e.message}) → 빈 목록으로 시작`);
        return { clients: {} };
      }
    },
    writeDevices(data) {
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      writeAtomic(devicesFile, JSON.stringify(data));
      return devicesFile;
    },
    /** 아무 jsonl 파일 (설정 변경 이력 등). 없으면 빈 목록 */
    readJsonlFile: (file) => readJsonl(file),
    /** 기기 시험 전부 (파일 순서 = 오래된 것부터) */
    readDeviceTests: () => readJsonl(deviceTestFile),
    /** 측정 시험 (P4 AO): data/measure/날짜.jsonl */
    appendMeasure: (record) => appendLine(measureDir, record),
    /** 측정 시험 전부 (오래된 것부터). days > 0이면 최근 그만큼의 날만 */
    readMeasures(days = 0) {
      const list = readDatedJsonl(measureDir, days);
      // P5 AT-5: 운영자 메모를 기록의 operator 칸으로 (같은 기록이면 마지막 메모)
      const notes = new Map(readJsonl(path.join(measureDir, 'notes.jsonl')).map((n) => [n.id, n]));
      if (!notes.size) return list;
      return list.map((r) => {
        const n = notes.get(r.id);
        return n ? { ...r, operator: { batteryStartPct: n.batteryStartPct ?? null, batteryEndPct: n.batteryEndPct ?? null, heat: n.heat ?? null, t: n.t } } : r;
      });
    },
    /** 측정 기록에 운영자 메모 덧붙이기 (P5 AT-5) */
    appendMeasureNote(note) {
      fs.mkdirSync(measureDir, { recursive: true });
      fs.appendFileSync(path.join(measureDir, 'notes.jsonl'), JSON.stringify(note) + '\n');
    },
    /** 참여 기록 전부 (결정 보드 지연, P4 AP). days > 0이면 최근 그만큼의 날만 */
    readAllInputLogs: (days = 0) => readDatedJsonl(inputLogDir, days),
    /** 과녁 기록 전부 (결정 보드, P4 AP). days > 0이면 최근 그만큼의 날만 */
    readAllTargetTests: (days = 0) => readDatedJsonl(targetTestDir, days),
    /** 서버 시간대(config.timezone)의 'YYYY-MM-DD HH:mm' (기기시험.md 날짜 칸) */
    localStamp(t = Date.now()) {
      return new Intl.DateTimeFormat('sv-SE', { timeZone: cfg.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t));
    },
    /**
     * 오늘(또는 day) 과녁 기록을 읽는다 (P2 V-1: 서버를 켤 때 운영자 표를 다시 채움).
     * 파일이 없으면 빈 목록, 깨진 줄은 건너뛴다.
     */
    readTargetTests(day = dateKey()) {
      const file = path.join(targetTestDir, `${day}.jsonl`);
      if (!fs.existsSync(file)) return [];
      const out = [];
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { out.push(JSON.parse(line)); } catch { /* 쓰다 끊긴 줄 */ }
      }
      return out;
    },
  };
}
