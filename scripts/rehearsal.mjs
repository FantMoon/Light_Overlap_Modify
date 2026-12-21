// 드라이 리허설 요약 (개선안): data/inputlog/*.jsonl → 마크다운 한 장
// 교수님 피드백 "실제 관객 테스트"를 숫자로 본다: 몇 명이 겹쳤는지, 첫 선까지 몇 초인지, 어디서 망설이는지(얼굴·색·참여),
// 터치로 바꾼 사람이 몇 명인지, 10분을 다 쓰는지. 기록에는 사진·영상·얼굴 정보가 없다 (store.js 참고).
// 사용: npm run rehearsal                 오늘
//       npm run rehearsal -- 2027-06-01   그날
//       npm run rehearsal -- all          모든 날
//       npm run rehearsal -- all --out docs/리허설_결과.md   파일로 저장
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const median = (xs) => {
  const a = xs.filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : '–');
const sec = (ms) => (ms == null ? '–' : `${(ms / 1000).toFixed(1)}초`);
const count = (xs) => xs.reduce((m, k) => m.set(k, (m.get(k) || 0) + 1), new Map());
const list = (m, total) => [...m].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}명(${pct(n, total)})`).join(', ') || '–';

/** 참여 기록 배열 → 요약 수치 (시험용으로 따로 내보냄) */
export function summarize(records) {
  const rs = records.filter((r) => r && typeof r === 'object');
  const n = rs.length;
  const drew = rs.filter((r) => (r.strokes ?? 0) > 0);
  const overlapped = rs.filter((r) => (r.overlaps ?? 0) > 0);
  const f = (k) => median(rs.map((r) => r.funnel?.[k]));
  return {
    n,
    drew: drew.length,
    overlapped: overlapped.length,
    reasons: count(rs.map((r) => r.reason || '?')),
    engines: count(rs.map((r) => r.engine || r.src || '?')),
    langs: count(rs.map((r) => r.lang || '?')),
    durationMs: median(rs.map((r) => r.durationMs)),
    strokes: median(rs.map((r) => r.strokes)),
    overlaps: median(overlapped.map((r) => r.overlaps)),
    partners: median(overlapped.map((r) => r.partners)),
    firstStrokeMs: median(rs.map((r) => r.firstStrokeMs)),
    firstOverlapMs: median(rs.map((r) => r.firstOverlapMs)),
    neverDrew: n - drew.length,
    touchSwitched: rs.filter((r) => (r.funnel?.touchSwitches ?? 0) > 0).length,
    faceRetried: rs.filter((r) => (r.funnel?.faceRetries ?? 0) > 0).length,
    funnel: { faceMs: f('faceMs'), colorMs: f('colorMs'), joinMs: f('joinMs'), drawMs: f('drawMs'), firstStrokeMs: f('firstStrokeMs') },
  };
}

/** 요약 → 마크다운 */
export function toMarkdown(s, label) {
  const L = [];
  L.push(`# 겹빛 리허설 요약 — ${label}`, '');
  if (!s.n) { L.push('참여 기록이 없습니다.'); return L.join('\n'); }
  L.push('## 한눈에', '');
  L.push(`- 참여 ${s.n}명 · 선을 그은 사람 ${s.drew}명(${pct(s.drew, s.n)}) · 한 줄도 안 그은 사람 ${s.neverDrew}명`);
  L.push(`- **다른 사람과 겹친 사람 ${s.overlapped}명(${pct(s.overlapped, s.n)})** ← 작품의 핵심 경험. 낮으면 겹치게 하는 신호(실·빛·안내)를 더 키운다`);
  L.push(`- 머문 시간(중앙값) ${sec(s.durationMs)} · 선 ${s.strokes ?? '–'}개 · 끝난 이유: ${list(s.reasons, s.n)}`);
  L.push(`- 겹친 사람 기준: 겹침 ${s.overlaps ?? '–'}번, 함께한 사람 ${s.partners ?? '–'}명 (중앙값)`);
  L.push('');
  L.push('## 어디서 망설이나 (페이지를 연 뒤 걸린 시간, 중앙값)', '');
  L.push('| 단계 | 시간 |', '|---|---|');
  L.push(`| 얼굴 인식 끝 | ${sec(s.funnel.faceMs)} |`);
  L.push(`| 색 받음 | ${sec(s.funnel.colorMs)} |`);
  L.push(`| 참여 누름 | ${sec(s.funnel.joinMs)} |`);
  L.push(`| 그리기 화면 | ${sec(s.funnel.drawMs)} |`);
  L.push(`| 첫 선 | ${sec(s.funnel.firstStrokeMs)} |`);
  L.push('');
  L.push(`- 참여 후 첫 선까지 ${sec(s.firstStrokeMs)} · 첫 겹침까지 ${sec(s.firstOverlapMs)}`);
  L.push(`- 얼굴 인식을 다시 한 사람 ${s.faceRetried}명(${pct(s.faceRetried, s.n)}) ← 높으면 조명(화면 밝히기)·안내 문구 점검`);
  L.push(`- 터치로 바꾼 사람 ${s.touchSwitched}명(${pct(s.touchSwitched, s.n)}) ← 높으면 센서 그리기가 어렵다는 뜻`);
  L.push('');
  L.push('## 기기·언어', '');
  L.push(`- 입력 방식: ${list(s.engines, s.n)}`);
  L.push(`- 언어: ${list(s.langs, s.n)}`);
  L.push('');
  L.push('> 숫자와 함께, 현장에서 본 것(어디서 멈칫했는지, 혼자 왔는지 함께 왔는지, 무슨 말을 했는지)을 아래에 적어 두세요.', '');
  return L.join('\n');
}

function readDay(dir, file) {
  return fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

async function main() {
  const { config } = await import('../server/config.js');
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const out = outIdx >= 0 ? args[outIdx + 1] : null;
  const arg = args.find((a, i) => !a.startsWith('--') && (outIdx < 0 || i !== outIdx + 1))
    || new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone }).format(new Date());
  const dir = path.join(config.dataDir, 'inputlog');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort() : [];
  const pick = arg === 'all' ? files : files.filter((f) => f.startsWith(arg));
  const md = toMarkdown(summarize(pick.flatMap((f) => readDay(dir, f))), arg === 'all' ? `전체 ${pick.length}일` : arg);
  if (out) { fs.writeFileSync(out, md + '\n'); console.log(`저장: ${out}`); } else console.log(md);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
