// 캔버스 저장 (P5 AU-3, 질문 Q2·Q3 답 (가)): 추가 기록 + 구운 층.
//
// 5일 누적(6만 획·900만 점)에서 '60초마다 캔버스 전체를 JSON 하나로' 저장하면 저장 한 번에 서버가 1초 넘게 멈추고,
// 표시 화면은 새로고침마다 145MB를 받아 14초 동안 다시 그린다 (docs/겹빛_입력정확도_개발계획.md P5 구현 기준). 그래서
//   data/canvas/strokes-YYYY-MM-DD.jsonl  마른 획 1개 = 1줄, 마르는 순간 덧붙인다 (Q3 (가)). n = 마른 순서 번호 (1부터, 줄지 않음)
//                                          {"n":…,"id":…,"clientId":…,"color":…,"style":…,"width":…,"points":[[x,y],…],"t":…}
//   data/canvas/index.jsonl               마른 획 묶음마다 1줄 {"c":clientId,"s":[[n,x0,y0,x1,y1],…]} (그림 영역 px 상자)
//                                          → 운영자 삭제가 디스크를 다시 읽지 않고 그 사람 획 번호·자리를 안다
//   data/canvas/deleted.jsonl             운영자 삭제 1번 = 1줄 {"t","clientId","ns":[…],"ids":[…]} (기록 줄은 고치지 않음)
//   data/canvas/wet.json                  아직 안 마른(그리는 중인) 획 (wetSaveMs마다, 바뀌었을 때만). 다시 켜면 마른 획으로 덧붙인다
//   data/canvas/bake/<n 9자리>.png         구운 층: 1..n 번 획(삭제 뺌)을 차례로 그린 그림 영역 픽셀 (표시 화면이 올림, RGBA 무손실)
//   data/canvas/current.json              상태만 (version 3): 마지막 번호, 구운 층 목록(각각 '어느 기록 파일 몇 바이트까지'), 색 목록
//   data/canvas/daily/YYYY-MM-DD.json     current.json의 그날 마지막 사본
// 서버 메모리에는 마지막 구운 층 뒤의 마른 획(tail)과 젖은 획만 둔다. 시작할 때도 마지막 구운 층 뒤 줄만 읽는다.
// 표시 화면은 canvas:full = 구운 층 주소 + (필요하면) 기록 범위 주소 + 그 뒤 획으로 다시 그린다.
// 운영자 삭제: 지운 획이 덮던 상자만 다시 그린다 (혼색은 픽셀마다 따로 계산되므로 상자 밖 픽셀은 그대로 맞다).
//   구운 층 안 획이면 그 번호 이후의 구운 층을 버리고 그 앞 구운 층부터 상자 안만 다시 그린다 (표시 화면은 그동안 지금 그림 유지).
// 이전 형식(version 2, current.json 안에 모든 획)은 처음 켤 때 한 번만 옮기고 원본은 archive/에 그대로 둔다.
// 되돌리기: node scripts/canvas-export.mjs → version 2 current.json (README '저장 구조').
import fs from 'node:fs';
import path from 'node:path';
import { LAYOUT_VERSION } from './layout.js';
import { strokeReach, BOX_VERSION } from '../public/shared/brushreach.js';

export const STATE_VERSION = 3;
const LOG_RE = /^strokes-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const N_RE = /^\{"n":(\d+),/;
const pad9 = (n) => String(n).padStart(9, '0');
const stampNow = () => new Date().toISOString().replace(/[:.]/g, '-');

/** 획이 덮는 그림 영역 px 상자 [x0, y0, x1, y1] (렌더러 선분 상자와 같은 여유: 붓이 닿는 거리 + 3px. 번짐·스프레이는 반지름보다 넓다) */
export function strokeBox(s, W, H) {
  const pad = strokeReach(s.style, s.width) + 3;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of s.points || []) {
    const x = p[0] * W, y = p[1] * H;
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (!Number.isFinite(x0)) return [0, 0, 0, 0];
  return [Math.max(0, Math.floor(x0 - pad)), Math.max(0, Math.floor(y0 - pad)), Math.min(W, Math.ceil(x1 + pad)), Math.min(H, Math.ceil(y1 + pad))];
}
export const boxHit = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const near = (a, b, gap) => a[0] - gap < b[2] && b[0] - gap < a[2] && a[1] - gap < b[3] && b[1] - gap < a[3];
const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** 겹치거나 gap px 안으로 붙은 상자를 합친다. max개를 넘으면 하나로 */
export function mergeBoxes(boxes, gap = 8, max = 64) {
  let list = boxes.filter((b) => b && b[2] > b[0] && b[3] > b[1]).map((b) => [...b]);
  for (let changed = true; changed;) {
    changed = false;
    outer: for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (near(list[i], list[j], gap)) { list[i] = union(list[i], list[j]); list.splice(j, 1); changed = true; break outer; }
      }
    }
  }
  if (list.length > max) list = [list.reduce(union)];
  return list;
}

/** 기록 한 줄 (n이 맨 앞: 시작·범위 읽기가 줄 머리만 보고 번호를 안다) */
export const strokeLine = (s) => JSON.stringify({ n: s.n, id: s.id, clientId: s.clientId, color: s.color, style: s.style, width: s.width, points: s.points, t: s.t ?? null });

/** PNG 머리 확인: RGBA 8비트, 크기 w×h. 맞으면 null, 아니면 이유 */
export function checkPng(buf, w, h) {
  const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!buf || buf.length < 33 || SIG.some((v, i) => buf[i] !== v)) return 'not-png';
  if (buf.toString('latin1', 12, 16) !== 'IHDR') return 'no-ihdr';
  if (buf.readUInt32BE(16) !== w || buf.readUInt32BE(20) !== h) return 'bad-size';
  if (buf[24] !== 8 || buf[25] !== 6) return 'not-rgba8';
  return null;
}

/**
 * @param {object} cfg config (dataDir, canvasW, canvasH, bake, layoutVersion…)
 * @param {object} o
 * @param {ReturnType<import('./store.js').createStore>} o.store  이전 형식 읽기·날짜·archive
 * @param {() => number} [o.now]
 */
export function createCanvasLog(cfg, { store, now = Date.now }) {
  const W = cfg.canvasW, H = cfg.canvasH;
  const bc = { every: 2000, fullMaxDry: 2000, memMax: 6000, ...cfg.bake };
  const dir = path.join(cfg.dataDir, 'canvas');
  const bakeDir = path.join(dir, 'bake');
  const archiveDir = path.join(dir, 'archive');
  const dailyDir = path.join(dir, 'daily');
  const stateFile = path.join(dir, 'current.json');
  const indexFile = path.join(dir, 'index.jsonl');
  const deletedFile = path.join(dir, 'deleted.jsonl');
  const wetFile = path.join(dir, 'wet.json');
  for (const d of [dir, bakeDir, archiveDir, dailyDir]) fs.mkdirSync(d, { recursive: true });

  const writeAtomic = (file, data) => {
    fs.writeFileSync(file + '.tmp', data);
    fs.renameSync(file + '.tmp', file);
  };
  const listLogs = () => fs.readdirSync(dir).filter((f) => LOG_RE.test(f)).sort();
  const dateOf = (t) => new Intl.DateTimeFormat('sv-SE', { timeZone: cfg.timezone }).format(new Date(t));

  // ── 상태 ──
  let state = null; // current.json (version 3)
  const deleted = new Set(); // 지운 마른 획 번호
  const deletedIds = new Set(); // 지운 획 id (젖은 획 포함, wet.json 되살릴 때 거름)
  const boxes = new Map(); // n → [x0,y0,x1,y1]
  const owners = new Map(); // clientId → [n…]
  const positions = new Map(); // n → { file, byte } (그 줄 끝). tail과 every의 배수만
  let memFrom = 0; // 이 번호까지는 디스크에만 (메모리 tail은 그 뒤)
  let dryTotal = 0; // 지금 캔버스의 마른 획 수 (지운 것 뺌)
  let cur = null; // 덧붙이는 파일 { name, size }
  const pending = []; // 쓰지 못한 줄 (디스크 오류) → 다음에 다시
  const st = { lastAppendAt: null, lastSaveAt: null, lastBakeAt: null, appendError: null, saveError: null, wetSavedAt: null };

  const freshState = (head = 0) => ({
    version: STATE_VERSION, layoutVersion: LAYOUT_VERSION, boxVersion: BOX_VERSION, savedAt: null, mode: 'basic', colors: [],
    head, floor: head, epoch: 1, delCount: 0, bakes: [], // floor: 이 번호까지는 지금 캔버스에 없음 ('캔버스 초기화' 앞)
  });

  function indexAdd(clientId, n, box) {
    boxes.set(n, box);
    if (!owners.has(clientId)) owners.set(clientId, []);
    owners.get(clientId).push(n);
  }

  // ── 줄 읽기 (시작할 때, 동기) ──
  let readBytes = 0; // 시작할 때 읽은 기록 바이트 (구운 층 뒤만 읽는지 확인·측정)
  /** 파일의 from 바이트부터 끝까지 */
  function readFrom(file, from) {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.max(0, size - from));
      let got = 0;
      while (got < buf.length) {
        const k = fs.readSync(fd, buf, got, buf.length - got, from + got);
        if (!k) break;
        got += k;
      }
      return got === buf.length ? buf : buf.subarray(0, got);
    } finally {
      fs.closeSync(fd);
    }
  }
  /**
   * 위치(파일·바이트) 뒤의 줄을 차례로. pos 없으면 처음부터. 마지막 파일 끝의 끊긴 줄은 잘라 따로 남긴다.
   * 그 파일이 없으면(누가 옮김) 이름(날짜)이 그 뒤인 파일부터 읽는다 (구운 층 번호 이하 줄은 부르는 쪽이 거름).
   */
  function readLinesSync(pos, onLine) {
    const files = listLogs();
    let startIdx = pos ? files.indexOf(pos.file) : 0;
    let startByte = pos ? pos.byte : 0;
    if (pos && startIdx < 0) {
      startIdx = files.findIndex((f) => f > pos.file);
      startByte = 0;
      console.warn(`[canvas] ⚠ 구운 층이 가리키는 기록 파일 ${pos.file}이 없습니다. 그 뒤 파일부터 읽습니다`);
      if (startIdx < 0) return true;
    }
    for (let i = startIdx; i < files.length; i++) {
      const file = path.join(dir, files[i]);
      const from = i === startIdx ? startByte : 0;
      const buf = readFrom(file, from); // 구운 층 위치 앞 바이트는 읽지 않는다
      readBytes += buf.length;
      let s = 0;
      while (s < buf.length) {
        const e = buf.indexOf(10, s);
        if (e < 0) {
          // 쓰다 끊긴 줄 (강제 종료): 마지막 파일이면 잘라 내고 조각은 따로 남긴다 (다음 줄이 붙어 깨지지 않게)
          const frag = path.join(archiveDir, `${files[i]}.partial-${stampNow()}`);
          try { fs.writeFileSync(frag, buf.subarray(s)); } catch { /* 무시 */ }
          if (i === files.length - 1) fs.truncateSync(file, from + s);
          console.warn(`[canvas] ⚠ ${files[i]} 끝의 끊긴 줄 ${buf.length - s}바이트를 잘라 ${path.basename(frag)}로 남김`);
          break;
        }
        if (e > s) onLine(buf.toString('utf8', s, e), files[i], from + e + 1);
        s = e + 1;
      }
    }
    return true;
  }

  /**
   * 획 상자 목록(index.jsonl)을 기록 파일 전체에서 다시 만든다 (BOX_VERSION이 바뀐 뒤 처음 켤 때 한 번).
   * 예전 상자는 번짐 획의 넓은 번짐을 덮지 못해, 지운 뒤 상자 밖에 번짐 자국이 남을 수 있었다. 끝나면 가장 큰 번호를 돌려준다
   */
  function rebuildIndex() {
    const before = readBytes;
    let max = 0;
    const byClient = new Map();
    readLinesSync(null, (line) => {
      const m = N_RE.exec(line);
      const n = m ? Number(m[1]) : NaN;
      if (!Number.isFinite(n) || boxes.has(n)) return;
      let s;
      try { s = JSON.parse(line); } catch { return; }
      const box = strokeBox(s, W, H);
      indexAdd(s.clientId, n, box);
      if (!byClient.has(s.clientId)) byClient.set(s.clientId, []);
      byClient.get(s.clientId).push([n, ...box]);
      if (n > max) max = n;
    });
    readBytes = before; // 시작 측정(구운 층 뒤만 읽는지)에는 넣지 않는다: 이 한 번만 전체를 읽는다
    try {
      writeAtomic(indexFile, [...byClient].map(([c, s]) => JSON.stringify({ c, s }) + '\n').join(''));
      state.boxVersion = BOX_VERSION; // 다음 saveState 때 저장
      console.log(`[canvas] 획 상자 목록을 다시 만듦 (${boxes.size}개, 붓이 닿는 거리 반영)`);
    } catch (e) {
      console.warn(`[canvas] ⚠ 획 상자 목록을 다시 쓰지 못함 (${e.message}). 다음에 켤 때 다시 함`);
    }
    return max;
  }

  /** 이전 형식(version 2 이하) → 기록 파일로 한 번만. 원본은 archive/에 그대로 */
  function migrate(data, srcFile) {
    // 혹시 남은 새 형식 조각(반쯤 하다 끊긴 이전)은 따로 치운다
    const leftovers = [...listLogs(), 'index.jsonl', 'deleted.jsonl', 'wet.json'].filter((f) => fs.existsSync(path.join(dir, f)));
    if (leftovers.length) {
      const away = path.join(archiveDir, `${stampNow()}_stale-before-migration`);
      fs.mkdirSync(away, { recursive: true });
      for (const f of leftovers) fs.renameSync(path.join(dir, f), path.join(away, f));
    }
    for (const f of fs.readdirSync(bakeDir)) fs.rmSync(path.join(bakeDir, f), { force: true });
    const archived = path.join(archiveDir, `${stampNow()}_pre-p5-v${Number(data.version) || 1}.json`);
    if (srcFile && fs.existsSync(srcFile)) fs.copyFileSync(srcFile, archived);
    else writeAtomic(archived, JSON.stringify(data));
    const strokes = Array.isArray(data.strokes) ? data.strokes : [];
    const t = Date.parse(data.savedAt) || now();
    const name = `strokes-${dateOf(t)}.jsonl`;
    const lines = [], idx = [], recs = [];
    let byte = 0, n = 0;
    const byClient = new Map();
    for (const s of strokes) {
      const rec = { id: s.id, clientId: s.clientId, color: s.color, style: s.style, width: s.width, points: s.points, n: ++n, t };
      recs.push(rec);
      const line = strokeLine(rec) + '\n';
      lines.push(line);
      byte += Buffer.byteLength(line);
      if (n % bc.every === 0 || n === strokes.length) positions.set(n, { file: name, byte });
      const box = strokeBox(rec, W, H);
      if (!byClient.has(s.clientId)) byClient.set(s.clientId, []);
      byClient.get(s.clientId).push([n, ...box]);
    }
    for (const [c, s] of byClient) idx.push(JSON.stringify({ c, s }) + '\n');
    if (lines.length) writeAtomic(path.join(dir, name), lines.join(''));
    writeAtomic(indexFile, idx.join(''));
    state = { ...freshState(n), floor: 0, mode: data.mode === 'recovery' ? 'recovery' : 'basic', colors: Array.isArray(data.colors) ? data.colors : [] };
    state.migratedFrom = { version: Number(data.version) || 1, strokes: n, archive: path.relative(cfg.dataDir, archived), at: new Date(now()).toISOString() };
    saveState();
    console.log(`[canvas] 저장 구조 이전 (P5): 선 ${n}개를 ${name}로 옮김. 원본: ${path.relative(cfg.dataDir, archived)} (되돌리기: README '저장 구조')`);
    return recs; // 방금 쓴 기록을 다시 읽지 않고 그대로 (메모리 한 번만)
  }

  /** current.json 읽기. 깨졌으면 daily/ 최근 사본, 없으면 null */
  function readState() {
    const tryRead = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return e.code === 'ENOENT' ? undefined : null; } };
    const s = tryRead(stateFile);
    if (s && s.version === STATE_VERSION) return { state: s };
    if (s && s.version !== STATE_VERSION) return { legacy: s, file: stateFile };
    if (s === null) {
      const broken = path.join(dir, `current.broken-${stampNow()}.json`);
      try { fs.copyFileSync(stateFile, broken); } catch { /* 무시 */ }
      console.warn(`[canvas] ⚠ current.json이 깨졌습니다. 원본은 ${path.basename(broken)}로 남깁니다`);
    }
    const daily = fs.readdirSync(dailyDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse();
    for (const f of daily) {
      const d = tryRead(path.join(dailyDir, f));
      if (d && d.version === STATE_VERSION) { console.warn(`[canvas] ⚠ daily/${f}의 상태로 시작 (기록 파일은 그대로 읽음)`); return { state: d }; }
      if (d && !listLogs().length) return { legacy: d, file: path.join(dailyDir, f) }; // 이전 형식 백업
    }
    return {};
  }

  /**
   * 서버를 켤 때. 마지막으로 맞는 구운 층 뒤 줄만 읽는다.
   * @returns {{ tail: object[], restoredWet: number, colors: any[], mode: string, head: number, dryTotal: number, migrated: number|null, bake: number|null }}
   */
  function open() {
    let migrated = null;
    let migratedRecs = null;
    const r = readState();
    if (r.state) state = { ...freshState(), boxVersion: 1, ...r.state }; // boxVersion이 없는 저장 상태 = 예전 상자 (다시 만듦)
    else if (r.legacy || (!listLogs().length && store.load)) {
      // 이전 형식: current.json(version 2) 또는 그 백업. store.load가 이전 파일 이름·화면 구조 이전까지 맡는다
      let data = r.legacy ?? null;
      let file = r.file ?? null;
      if (!data) { data = store.load(); file = null; }
      if (data) {
        const m = store.migrateLayout(data);
        migratedRecs = migrate(m.data, m.archived ? null : file);
        migrated = migratedRecs.length;
      } else state = freshState();
    } else state = freshState();
    if (!state) state = freshState();

    // 삭제 기록
    const delLines = store.readJsonlFile(deletedFile);
    for (const d of delLines) {
      for (const n of d.ns || []) deleted.add(n);
      for (const id of d.ids || []) deletedIds.add(id);
    }
    state.delCount = delLines.length;
    // 획 상자 목록 (index.jsonl)
    let indexMax = 0;
    if ((state.boxVersion ?? 1) === BOX_VERSION) {
      for (const e of store.readJsonlFile(indexFile)) {
        for (const [n, ...b] of e.s || []) { indexAdd(e.c, n, b); if (n > indexMax) indexMax = n; }
      }
    } else indexMax = rebuildIndex(); // 상자 여유가 바뀜 (번짐이 넓어짐): 기록 파일에서 한 번 다시 만든다
    // 구운 층: 파일이 있고, 그 뒤 삭제가 그 안 획을 건드리지 않은 것만
    const valid = [];
    for (const b of (state.bakes || []).slice().sort((a, b2) => a.n - b2.n)) {
      const hitLater = delLines.slice(b.del ?? 0).some((d) => (d.ns || []).some((n) => n <= b.n));
      if (hitLater || !fs.existsSync(path.join(dir, b.file))) { console.warn(`[canvas] 구운 층 ${b.n} 버림 (${hitLater ? '그 뒤 삭제' : '파일 없음'})`); continue; }
      valid.push(b);
      positions.set(b.n, b.log);
    }
    state.bakes = valid;
    // 마지막 구운 층 뒤 줄 읽기 (그 파일이 없으면 처음부터)
    const tail = [];
    let head = 0;
    const read = (pos) => readLinesSync(pos, (line, file, end) => {
      const m = N_RE.exec(line);
      const n = m ? Number(m[1]) : NaN;
      if (!Number.isFinite(n)) return;
      if (pos && n <= (valid.at(-1)?.n ?? 0)) return;
      if (n > head) head = n;
      if (tail.length && n <= tail.at(-1).n) return; // 같은 번호 두 번 (있으면 안 됨) → 앞의 것
      let s;
      try { s = JSON.parse(line); } catch { console.warn(`[canvas] ⚠ ${file}의 깨진 줄 건너뜀 (n=${n})`); return; }
      positions.set(n, { file, byte: end });
      if (n > indexMax) indexAdd(s.clientId, n, strokeBox(s, W, H)); // 상자 목록에 빠진 것 (index를 쓰기 전에 꺼짐)
      if (!deleted.has(n)) tail.push({ ...s, dry: true });
    });
    const B = valid.at(-1) ?? null;
    if (migratedRecs) { // 방금 옮김: 구운 층·삭제 없음, 기록 = migratedRecs
      for (const s of migratedRecs) tail.push({ ...s, dry: true });
      head = migratedRecs.length;
    } else read(B ? B.log : null);
    memFrom = B?.n ?? 0;
    // 메모리에는 마지막 fullMaxDry개만 (나머지는 기록 파일에서 범위로 읽음). 이전 직후처럼 구운 층이 없어도 서버 메모리가 작게
    if (tail.length > bc.fullMaxDry) {
      const cut = tail.length - bc.fullMaxDry;
      memFrom = Math.max(memFrom, tail[cut - 1].n);
      tail.splice(0, cut);
    }
    head = Math.max(head, memFrom, state.head || 0);
    state.head = head;
    state.floor = state.floor ?? 0;
    dryTotal = Math.max(0, head - state.floor - deleted.size);
    // 덧붙일 파일
    const logs = listLogs();
    if (logs.length) cur = { name: logs.at(-1), size: fs.statSync(path.join(dir, logs.at(-1))).size };

    // 그리는 중이던 획 (wet.json) → 마른 획으로 덧붙임 (P5 Q3: 진행 중 획도 wetSaveMs 안쪽만 잃음)
    let restoredWet = 0;
    let wet = null;
    try { wet = JSON.parse(fs.readFileSync(wetFile, 'utf8')); } catch { /* 없음·깨짐 */ }
    const have = new Set(tail.map((s) => s.id));
    const back = (wet?.strokes || []).filter((s) => s?.id && Array.isArray(s.points) && s.points.length && !have.has(s.id) && !deletedIds.has(s.id));
    if (back.length) {
      const t = now();
      const committed = back.map((s) => ({ id: s.id, clientId: s.clientId, color: s.color, style: s.style, width: s.width, points: s.points, dry: true, n: ++state.head, t }));
      append(committed);
      tail.push(...committed);
      restoredWet = committed.length;
      console.log(`[canvas] 그리던 획 ${restoredWet}개를 마른 획으로 되살림 (wet.json)`);
    }
    writeWet([]);
    st.lastSaveAt = state.savedAt ? Date.parse(state.savedAt) : null;
    st.lastBakeAt = valid.at(-1)?.t ?? null;
    saveState();
    return { tail, restoredWet, colors: state.colors || [], mode: state.mode, head: state.head, dryTotal, migrated, bake: B?.n ?? null, readBytes };
  }

  // ── 덧붙이기 ──
  /** 새 파일로 넘어갈지: 날짜 이름이 지금 파일보다 뒤일 때만 (시계가 거꾸로 가도 앞 파일로 돌아가지 않음) */
  function target(t) {
    const name = `strokes-${dateOf(t)}.jsonl`;
    if (!cur || name > cur.name) {
      const f = path.join(dir, name);
      cur = { name, size: fs.existsSync(f) ? fs.statSync(f).size : 0 };
    }
    return cur;
  }

  function flushPending() {
    while (pending.length) {
      const job = pending[0];
      try {
        const f = target(job.t);
        fs.appendFileSync(path.join(dir, f.name), job.buf);
        let byte = f.size;
        for (const [n, len] of job.lens) { byte += len; positions.set(n, { file: f.name, byte }); }
        f.size = byte;
        if (job.index) fs.appendFileSync(indexFile, job.index);
        pending.shift();
        st.appendError = null;
        st.lastAppendAt = now();
      } catch (e) {
        st.appendError = e.message;
        console.error(`[canvas] ⚠ 마른 획 기록 실패 (${e.message}) — 메모리에는 있고 다음에 다시 씁니다`);
        return false;
      }
    }
    return true;
  }

  /** 마른 획 묶음 (n이 매겨진 것, 순서대로) → 기록 파일에 덧붙임 */
  function append(strokes) {
    if (!strokes.length) return;
    const t = strokes[0].t ?? now();
    const lens = [], parts = [];
    const byClient = new Map();
    for (const s of strokes) {
      const line = strokeLine(s) + '\n';
      parts.push(line);
      lens.push([s.n, Buffer.byteLength(line)]);
      const box = strokeBox(s, W, H);
      indexAdd(s.clientId, s.n, box);
      if (!byClient.has(s.clientId)) byClient.set(s.clientId, []);
      byClient.get(s.clientId).push([s.n, ...box]);
      if (s.n > state.head) state.head = s.n;
    }
    dryTotal += strokes.length;
    const index = [...byClient].map(([c, s]) => JSON.stringify({ c, s }) + '\n').join('');
    pending.push({ t, buf: parts.join(''), lens, index });
    flushPending();
  }

  // ── 젖은 획 ──
  function writeWet(strokes) {
    try {
      writeAtomic(wetFile, JSON.stringify({ savedAt: new Date(now()).toISOString(), strokes: strokes.map((s) => ({ id: s.id, clientId: s.clientId, color: s.color, style: s.style, width: s.width, points: s.points })) }));
      st.wetSavedAt = now();
      return true;
    } catch (e) {
      console.warn(`[canvas] 그리는 중인 획 저장 실패 (${e.message})`);
      return false;
    }
  }

  // ── 상태 저장 (작다: 번호·구운 층 목록·색) ──
  function saveState(extra = {}) {
    Object.assign(state, extra, { savedAt: new Date(now()).toISOString() });
    flushPending();
    try {
      const json = JSON.stringify(state);
      writeAtomic(stateFile, json);
      writeAtomic(path.join(dailyDir, `${dateOf(now())}.json`), json);
      st.lastSaveAt = now();
      st.saveError = null;
      return stateFile;
    } catch (e) {
      st.saveError = e.message;
      console.error(`[canvas] ⚠ 상태 저장 실패 (${e.message})`);
      return null;
    }
  }

  // ── 운영자 삭제 ──
  /**
   * @param {string} clientId
   * @param {{ memDry: object[], wetIds: string[] }} removed 갤러리 메모리에서 이미 뺀 마른 획(n 있음)과 젖은 획 id
   */
  function deleteUser(clientId, { memDry = [], wetIds = [] } = {}) {
    const memNs = new Set(memDry.map((s) => s.n));
    const disk = (owners.get(clientId) || []).filter((n) => !deleted.has(n) && !memNs.has(n));
    const ns = [...disk, ...memNs].sort((a, b) => a - b);
    const ids = [...memDry.map((s) => s.id), ...wetIds];
    return applyDelete({ clientId, ns, ids, disk: disk.length, wet: wetIds.length });
  }

  /**
   * 개선안(2차 피드백): 운영자가 고른 획만 지운다 (건전하지 않은 그림 하나만 지울 때). 사람 단위 삭제(deleteUser)와 같은 기록·처리.
   * @param {{ ns?: number[], ids?: string[], clientId?: string|null, wet?: number, mem?: number[] }} q
   *   ns = 지울 마른 획 번호, ids = 그 획들의 id와 젖은 획 id, wet = 그중 젖은 획 수, mem = ns 중 메모리에 있던 번호
   */
  function deleteStrokes({ ns = [], ids = [], clientId = null, wet = 0, mem = [] } = {}) {
    const floor = state.floor ?? 0;
    const memSet = new Set(mem);
    ns = [...new Set(ns)].filter((n) => Number.isInteger(n) && n > floor && n <= state.head && !deleted.has(n) && (boxes.has(n) || memSet.has(n))).sort((a, b) => a - b);
    return applyDelete({ clientId, ns, ids: [...new Set(ids)], disk: ns.filter((n) => !memSet.has(n)).length, wet, kind: 'strokes' });
  }

  function applyDelete({ clientId, ns, ids, disk, wet, kind }) {
    if (!ns.length && !ids.length) return { count: 0, ns: [], boxes: [], invalidated: [] };
    const rec = { t: now(), clientId, ns, ids, ...(kind && { kind }) };
    fs.appendFileSync(deletedFile, JSON.stringify(rec) + '\n'); // 실패하면 예외 → 부르는 쪽이 알림
    for (const n of ns) deleted.add(n);
    for (const id of ids) deletedIds.add(id);
    dryTotal = Math.max(0, dryTotal - ns.length);
    state.delCount++;
    if (ns.length) state.epoch++; // 마른 획을 지웠을 때만 (그리는 중인 획만이면 구운 층·표시 화면 그림은 그대로)
    // 지운 마른 획이 든 구운 층은 버린다 (그 앞 층은 그대로 맞음). 위치는 남겨 둔다 (다시 구울 때 씀)
    const minN = ns[0];
    const invalid = minN == null ? [] : state.bakes.filter((b) => b.n >= minN);
    if (invalid.length) {
      state.bakes = state.bakes.filter((b) => b.n < minN);
      for (const b of invalid) {
        positions.set(b.n, b.log);
        fs.rm(path.join(dir, b.file), { force: true }, () => {});
      }
    }
    saveState();
    const bx = ns.map((n) => boxes.get(n)).filter(Boolean);
    return { count: ns.length + wet, dry: ns.length, disk, ns, boxes: mergeBoxes(bx), invalidated: invalid.map((b) => b.n) };
  }

  /** 운영자 획 고르기: 상자 [x0,y0,x1,y1](그림 영역 px)와 겹치는 마른 획 번호 (지운 것·초기화 앞 뺌). 나중에 그린 것부터 */
  function strokesIn(box, limit = 300) {
    const floor = state.floor ?? 0;
    const out = [];
    for (const [n, b] of boxes) if (n > floor && !deleted.has(n) && boxHit(b, box)) out.push(n);
    return out.sort((a, b) => b - a).slice(0, limit);
  }

  // ── 구운 층 ──
  const latestBake = () => state.bakes.at(-1) ?? null;
  // 주소에 그 층을 구울 때의 epoch를 붙인다: 삭제 뒤 같은 번호로 다시 구운 층과 섞이지 않게 (표시 화면이 주소로 기억함)
  const bakeInfo = (b) => (b ? { n: b.n, url: `/api/canvas/bake/${b.n}?e=${b.epoch ?? 0}` } : null);

  /** 표시 화면이 올린 구운 층. @returns {{ ok: boolean, error?: string, dropUpTo?: number }} */
  function acceptBake(n, epoch, buf) {
    n = Number(n);
    if (Number(epoch) !== state.epoch) return { ok: false, error: 'stale-epoch' };
    if (!Number.isInteger(n) || n < 1 || n > state.head) return { ok: false, error: 'bad-n' };
    if (state.bakes.some((b) => b.n === n)) return { ok: true, dup: true };
    const pos = positions.get(n);
    if (!pos) return { ok: false, error: 'no-position' };
    const bad = checkPng(buf, W, H);
    if (bad) return { ok: false, error: bad };
    const file = `bake/${pad9(n)}.png`;
    writeAtomic(path.join(dir, file), buf);
    state.bakes.push({ n, file, log: pos, del: state.delCount, epoch: state.epoch, t: now(), bytes: buf.length });
    state.bakes.sort((a, b) => a.n - b.n);
    st.lastBakeAt = now();
    saveState();
    let dropUpTo = null;
    if (n > memFrom && n === latestBake().n) {
      memFrom = n;
      dropUpTo = n;
      for (const k of [...positions.keys()]) if (k < n && k % bc.every !== 0 && !state.bakes.some((b) => b.n === k)) positions.delete(k);
    }
    return { ok: true, dropUpTo, url: bakeInfo(state.bakes.find((b) => b.n === n)).url };
  }

  /**
   * 번호 n까지는 기록 파일에서만 읽는다 (서버 메모리에서 뺄 수 있음). 아직 못 쓴 줄(pending)이 그 안에 있으면 안 됨.
   * @returns 옮겼으면 true (부르는 쪽이 gallery.dropDryUpTo(n))
   */
  function trimTo(n) {
    if (n <= memFrom) return false;
    if (pending.some((job) => job.lens.some(([k]) => k <= n))) return false;
    memFrom = n;
    return true;
  }

  /** 새 구운 층이 필요하면 그 번호 (마지막 층 뒤로 every획 넘게 쌓임) */
  const wantBake = () => (state.head - (latestBake()?.n ?? 0) >= bc.every ? state.head : null);

  /**
   * canvas:full에 붙일 것. tail = 메모리의 마른 획 (번호 순)
   * @returns {{ extra: object, dry: object[] }} dry = canvas:full의 dry로 보낼 마지막 획들 (fullMaxDry개까지)
   */
  function fullInfo(tail) {
    const B = latestBake();
    let fetchTo = memFrom;
    let dry = tail;
    if (tail.length > bc.fullMaxDry) { dry = tail.slice(-bc.fullMaxDry); fetchTo = dry[0].n - 1; }
    const from = Math.max(B?.n ?? 0, state.floor ?? 0) + 1;
    return {
      dry,
      extra: { bake: bakeInfo(B), fetch: fetchTo >= from ? { from, to: fetchTo, url: '/api/canvas/strokes' } : null, head: state.head, epoch: state.epoch, bakeEvery: bc.every, dryTotal },
    };
  }

  // ── 기록 범위 보내기 (HTTP, 표시 화면이 받음) ──
  /** n 바로 뒤에서 읽기 시작할 위치. 모르면 그 앞 아는 위치 (거기서 n까지 건너뜀) */
  function startPos(n) {
    if (n <= 0) return null;
    if (positions.has(n)) return positions.get(n);
    let best = null, bestN = 0;
    for (const [k, p] of positions) if (k <= n && k > bestN) { best = p; bestN = k; }
    return best;
  }

  /**
   * from..to 번호의 마른 획(지운 것 뺌, boxes가 있으면 그 상자와 겹치는 것만)을 줄마다 write로. 디스크 부분은 스트림으로 읽어
   * 서버가 오래 멈추지 않는다. 메모리 부분(memFrom 뒤)은 memStrokes(from, to)로 받는다.
   * @param {{ from: number, to: number, boxes?: number[][]|null }} q
   * @param {(chunk: string) => Promise<void>|void} write
   * @param {(from: number, to: number) => object[]} memStrokes
   */
  async function streamRange({ from, to, boxes: want = null }, write, memStrokes) {
    from = Math.max(1, (state.floor ?? 0) + 1, Math.floor(from));
    to = Math.min(state.head, Math.floor(to));
    const hit = (n, s) => {
      if (!want) return true;
      const b = boxes.get(n) ?? (s && strokeBox(s, W, H));
      return !!b && want.some((w) => boxHit(w, b));
    };
    let out = [], outLen = 0, sent = 0;
    const flush = async (force) => {
      if (!out.length || (!force && outLen < 64 * 1024)) return;
      const chunk = out.join('');
      out = []; outLen = 0;
      await write(chunk);
    };
    const push = async (line) => { out.push(line, '\n'); outLen += line.length + 1; sent++; await flush(false); };
    const hi = Math.min(to, memFrom);
    if (from <= hi) {
      const pos = startPos(from - 1);
      const files = listLogs();
      let i = pos ? files.indexOf(pos.file) : 0;
      if (i < 0) i = 0;
      let done = false;
      for (; i < files.length && !done; i++) {
        const name = files[i];
        const startByte = pos && name === pos.file ? pos.byte : 0;
        const rs = fs.createReadStream(path.join(dir, name), { start: startByte, highWaterMark: 256 * 1024 });
        let rest = Buffer.alloc(0);
        let base = startByte; // rest[0]의 파일 안 위치
        for await (const chunk of rs) {
          const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
          let s = 0;
          for (let e = buf.indexOf(10, s); e >= 0; e = buf.indexOf(10, s)) {
            const head = buf.toString('latin1', s, Math.min(e, s + 24));
            const m = N_RE.exec(head);
            const n = m ? Number(m[1]) : NaN;
            const end = base + e + 1;
            if (Number.isFinite(n)) {
              if (n % bc.every === 0 && !positions.has(n)) positions.set(n, { file: name, byte: end });
              if (n > hi) { done = true; break; }
              if (n >= from && !deleted.has(n) && hit(n, null)) await push(buf.toString('utf8', s, e));
            }
            s = e + 1;
          }
          if (done) { rs.destroy(); break; }
          rest = buf.subarray(s);
          base += s;
        }
      }
    }
    if (to > memFrom) {
      for (const s of memStrokes(Math.max(from, memFrom + 1), to)) {
        if (!deleted.has(s.n) && hit(s.n, s)) await push(strokeLine(s));
      }
    }
    await flush(true);
    return sent;
  }

  // ── 운영자 '캔버스 초기화': 지금 기록을 통째로 archive/<시각>_reset/로 옮기고 빈 캔버스 (번호는 이어서) ──
  function reset() {
    const away = path.join(archiveDir, `${stampNow()}_reset`);
    fs.mkdirSync(away, { recursive: true });
    saveState();
    for (const f of [...listLogs(), 'index.jsonl', 'deleted.jsonl', 'wet.json', 'current.json']) {
      if (fs.existsSync(path.join(dir, f))) fs.renameSync(path.join(dir, f), path.join(away, f));
    }
    if (fs.readdirSync(bakeDir).length) fs.renameSync(bakeDir, path.join(away, 'bake'));
    fs.mkdirSync(bakeDir, { recursive: true });
    const head = state.head;
    const colors = state.colors;
    state = { ...freshState(head), colors, epoch: state.epoch + 1 };
    deleted.clear(); deletedIds.clear(); boxes.clear(); owners.clear(); positions.clear();
    memFrom = head;
    dryTotal = 0;
    cur = null;
    pending.length = 0;
    saveState();
    return away;
  }

  /** 현장 점검·운영자 화면 (AY-1): 숫자만 */
  function status() {
    let logBytes = 0, bakeBytes = 0;
    try { for (const f of listLogs()) logBytes += fs.statSync(path.join(dir, f)).size; } catch { /* 무시 */ }
    for (const b of state.bakes) bakeBytes += b.bytes || 0;
    const B = latestBake();
    return {
      head: state.head, dryTotal, epoch: state.epoch, memFrom, bakes: state.bakes.length, latestBake: B ? { n: B.n, t: B.t } : null,
      sinceBake: state.head - (B?.n ?? 0), bakeEvery: bc.every, logFiles: listLogs().length, logBytes, bakeBytes,
      lastAppendAt: st.lastAppendAt, lastSaveAt: st.lastSaveAt, lastBakeAt: st.lastBakeAt, wetSavedAt: st.wetSavedAt,
      appendError: st.appendError, saveError: st.saveError, pendingWrites: pending.length, migratedFrom: state.migratedFrom ?? null,
    };
  }

  return {
    open, append, writeWet, saveState, deleteUser, deleteStrokes, strokesIn, acceptBake, wantBake, fullInfo, streamRange, reset, status, latestBake, trimTo,
    /** 마지막 구운 층 { n, url } (없으면 null) */
    bakeRef: () => bakeInfo(latestBake()),
    bakePath: (n) => { const b = state.bakes.find((x) => x.n === Number(n)); return b ? path.join(dir, b.file) : null; },
    get epoch() { return state.epoch; },
    get head() { return state.head; },
    get memFrom() { return memFrom; },
    get dryTotal() { return dryTotal; },
    get bakeEvery() { return bc.every; },
    /** 기록 파일 목록 (scripts/canvas-export.mjs·백업) */
    files: () => ({ dir, logs: listLogs(), index: indexFile, deleted: deletedFile, wet: wetFile, state: stateFile, bakeDir }),
    isDeleted: (n) => deleted.has(n),
  };
}
