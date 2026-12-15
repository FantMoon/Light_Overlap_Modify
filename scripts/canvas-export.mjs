#!/usr/bin/env node
// 캔버스 되돌리기·내보내기 (P5 AU-3). 새 저장 구조(추가 기록 + 구운 층, data/canvas/strokes-*.jsonl …)를
// 이전 형식 한 파일(version 2 current.json: 모든 마른 획 + 색)로 만든다. 읽기만 하고, --replace일 때만 바꾼다.
//
//   node scripts/canvas-export.mjs                 → data/canvas/export-v2-<시각>.json (지금 캔버스 그대로, 서버를 켠 채로도 됨)
//   node scripts/canvas-export.mjs --out 파일.json → 그 파일로
//   node scripts/canvas-export.mjs --replace       → P4 코드로 되돌릴 때. 서버를 끈 뒤에.
//        지금 새 형식 파일(기록·상자 목록·삭제 기록·그리던 획·상태·구운 층)을 data/canvas/archive/<시각>_p5-rollback/로 옮기고
//        그 자리에 version 2 current.json을 쓴다. 그 다음 P4 코드(git checkout p4-field)로 켜면 그대로 이어진다.
//        다시 P5 코드로 켜면 처음 켤 때처럼 한 번 이전한다 (README '저장 구조').
//   --data <data 폴더>  (기본: 설정의 dataDir)
//
// 들어가는 것: '캔버스 초기화' 뒤(floor 다음 번호부터) 마른 획 중 운영자가 지우지 않은 것, 마른 순서대로.
// 그리던 획(wet.json)도 마른 획으로 덧붙인다 (서버가 다시 켤 때 하는 것과 같음).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG_RE = /^strokes-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

function args(argv = process.argv.slice(2)) {
  const o = { data: null, out: null, replace: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') o.data = argv[++i];
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--replace') o.replace = true;
    else if (a === '-h' || a === '--help') o.help = true;
  }
  return o;
}

const readJsonl = (file) => {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { out.push(JSON.parse(l)); } catch { /* 끊긴 줄 */ }
  }
  return out;
};

/**
 * 새 형식 data/canvas → version 2 캔버스 객체. 아무것도 바꾸지 않는다.
 * @returns {{ data: object, info: { strokes: number, deleted: number, wet: number, floor: number, head: number, files: string[] } }}
 */
export function exportV2(canvasDir) {
  const stateFile = path.join(canvasDir, 'current.json');
  let state = null;
  try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* 없음·깨짐 → daily */ }
  if (!state || state.version !== 3) {
    const daily = path.join(canvasDir, 'daily');
    const list = fs.existsSync(daily) ? fs.readdirSync(daily).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse() : [];
    for (const f of list) {
      try { const d = JSON.parse(fs.readFileSync(path.join(daily, f), 'utf8')); if (d.version === 3) { state = d; break; } } catch { /* 다음 */ }
    }
  }
  if (state && state.version !== 3) throw new Error(`current.json이 이미 이전 형식(version ${state.version})입니다. 되돌릴 것이 없습니다.`);
  const files = fs.readdirSync(canvasDir).filter((f) => LOG_RE.test(f)).sort();
  if (!state && !files.length) throw new Error(`${canvasDir}에 새 형식 캔버스가 없습니다.`);
  const floor = state?.floor ?? 0;
  const deleted = new Set(), deletedIds = new Set();
  for (const d of readJsonl(path.join(canvasDir, 'deleted.jsonl'))) {
    for (const n of d.ns || []) deleted.add(n);
    for (const id of d.ids || []) deletedIds.add(id);
  }
  const strokes = [];
  let last = 0, head = 0;
  for (const f of files) {
    for (const s of readJsonl(path.join(canvasDir, f))) {
      if (!Number.isFinite(s.n)) continue;
      if (s.n > head) head = s.n;
      if (s.n <= floor || deleted.has(s.n) || s.n <= last) continue;
      last = s.n;
      strokes.push({ id: s.id, clientId: s.clientId, color: s.color, style: s.style, width: s.width, points: s.points, dry: true });
    }
  }
  let wet = 0;
  try {
    const have = new Set(strokes.map((s) => s.id));
    for (const s of JSON.parse(fs.readFileSync(path.join(canvasDir, 'wet.json'), 'utf8')).strokes || []) {
      if (!s?.id || have.has(s.id) || deletedIds.has(s.id) || !Array.isArray(s.points) || !s.points.length) continue;
      strokes.push({ id: s.id, clientId: s.clientId, color: s.color, style: s.style, width: s.width, points: s.points, dry: true });
      wet++;
    }
  } catch { /* 없음 */ }
  const data = {
    version: 2,
    layoutVersion: state?.layoutVersion ?? 2,
    savedAt: new Date().toISOString(),
    mode: state?.mode === 'recovery' ? 'recovery' : 'basic',
    strokes,
    colors: Array.isArray(state?.colors) ? state.colors : [],
  };
  return { data, info: { strokes: strokes.length, deleted: deleted.size, wet, floor, head, files } };
}

/** --replace: 새 형식 파일을 archive/<시각>_p5-rollback/로 옮기고 version 2 current.json을 쓴다 */
export function rollback(canvasDir, data) {
  const away = path.join(canvasDir, 'archive', `${stamp()}_p5-rollback`);
  fs.mkdirSync(away, { recursive: true });
  const names = [...fs.readdirSync(canvasDir).filter((f) => LOG_RE.test(f)), 'index.jsonl', 'deleted.jsonl', 'wet.json', 'current.json'];
  for (const f of names) if (fs.existsSync(path.join(canvasDir, f))) fs.renameSync(path.join(canvasDir, f), path.join(away, f));
  if (fs.existsSync(path.join(canvasDir, 'bake'))) fs.renameSync(path.join(canvasDir, 'bake'), path.join(away, 'bake'));
  // daily/의 새 형식 사본도 옮긴다 (P4 코드가 current.json이 깨졌을 때 daily/를 읽으므로 이전 형식만 남긴다)
  const daily = path.join(canvasDir, 'daily');
  if (fs.existsSync(daily)) {
    fs.mkdirSync(path.join(away, 'daily'), { recursive: true });
    for (const f of fs.readdirSync(daily)) {
      try { if (JSON.parse(fs.readFileSync(path.join(daily, f), 'utf8')).version === 3) fs.renameSync(path.join(daily, f), path.join(away, 'daily', f)); } catch { /* 그대로 */ }
    }
  }
  const json = JSON.stringify(data);
  fs.writeFileSync(path.join(canvasDir, 'current.json.tmp'), json);
  fs.renameSync(path.join(canvasDir, 'current.json.tmp'), path.join(canvasDir, 'current.json'));
  return away;
}

async function main() {
  const o = args();
  if (o.help) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 14).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    return;
  }
  const { config } = await import(pathToFileURL(path.join(ROOT, 'server/config.js')).href);
  const dataDir = path.resolve(o.data || config.dataDir);
  const canvasDir = path.join(dataDir, 'canvas');
  const { data, info } = exportV2(canvasDir);
  console.log(`새 형식 캔버스: 기록 파일 ${info.files.length}개 · 마지막 번호 ${info.head} · 초기화 기준 ${info.floor} · 지운 획 ${info.deleted}`);
  console.log(`→ 이전 형식(version 2): 마른 획 ${info.strokes.toLocaleString()}개 (그리던 획 ${info.wet}개 포함) · 색 ${data.colors.length}명`);
  if (o.replace) {
    const away = rollback(canvasDir, data);
    console.log(`새 형식 파일을 ${path.relative(dataDir, away)}로 옮기고 canvas/current.json을 이전 형식으로 썼습니다.`);
    console.log('이제 P4 코드(git checkout p4-field)로 서버를 켜면 이어집니다. P5 코드로 다시 켜면 한 번 이전합니다.');
    return;
  }
  const out = path.resolve(o.out || path.join(canvasDir, `export-v2-${stamp()}.json`));
  fs.writeFileSync(out, JSON.stringify(data));
  console.log(`썼습니다: ${out} (${(fs.statSync(out).size / 1e6).toFixed(1)}MB)`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) main().catch((e) => { console.error(`⚠ ${e.message}`); process.exit(1); });
