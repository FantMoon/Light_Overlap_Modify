#!/usr/bin/env node
// 카메라 녹화 평가 (P2 AB): ?debug=cam "10초 녹화" 파일(<이름>.gray(.gz) + <이름>.json)을 폰과 같은 코어(camtrack-core.js)로 돌려
// 인식률·보정 점 오차·처리 시간을 표로 낸다. 녹화 직후 사람이 바로 확인하는 용도이고, test/camtrack.fixture.test.js도 이 함수들을 쓴다.
//
//   node scripts/cam-eval.mjs                       test/fixtures/cam 폴더 전체
//   node scripts/cam-eval.mjs <파일 또는 폴더> …    .json 또는 .gray(.gz) 하나, 또는 폴더 (하위 폴더는 보지 않음)
//   --frames  프레임마다 한 줄    --json  요약을 JSON으로
//
// 정답 비교 (사람이 십자선을 맞출 필요 없음): 녹화할 때 표시 화면에 보정 점 9개(G 키 또는 운영자 '보정 점')를 띄워 둔다.
//   프레임마다 코어가 구한 H(무대 → 영상)로 보정 점이 영상의 어디에 있어야 하는지 계산 → 그 주변 반경 searchPx(20px)에서
//   '흰 고리 안의 검은 원'을 찾아 무게중심 → 다시 H⁻¹로 무대 좌표 → 알려진 보정 점 위치와의 거리 = 오차 (무대 px = 그림 영역 px).
// 인식률의 분모 = 띠가 하나 이상 화면에 들어온 프레임 (계획서 P2-5). 녹화에는 정답이 없으므로 추정한다:
//   (a) 코어가 아는 표식을 하나라도 찾았거나, (b) 1초 안의 성공 프레임의 H로 옮긴 표식 자리에 실제로
//   '검은 테두리 + 흰 여백' 대비(bandContrast 이상)가 보이는 프레임. 폰을 딴 데로 돌렸거나 사람이 띠를 다 가린 프레임은 빠진다.
// 처리 시간은 이 PC(Node) 값이다. 폰 값은 ?debug=cam 화면에서 읽는다.
// 기준 (계획서 P2-5): 인식률 ≥ 95%, 보정 점 오차 중앙값 ≤ 6px, p95 ≤ 15px. 메타데이터에 "criteria": false를 넣은 녹화는 표만 낸다 (손에 들고 흔들기 등).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { config } from '../server/config.js';
import { createCamTracker, quantile } from '../public/phone/camtrack-core.js';
import { unpackGray } from '../public/phone/camrec.js';
import { apply, invert } from '../public/shared/homography.js';

export const CRITERIA = { rate: 0.95, median: 6, p95: 15 };
export const EVAL_DEFAULTS = { searchPx: 20, minContrast: 20, bandContrast: 30, minDotPx: 1 };
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE_DIR = path.join(ROOT, 'test/fixtures/cam');

const median = (a) => quantile(a, 0.5);
const r2 = (v, k = 2) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** k) / 10 ** k);

/**
 * 녹화 찾기: 폴더면 그 안의 *.json, 파일이면 그 녹화 하나. 짝 파일은 메타데이터의 file → <이름>.gray.gz → <이름>.gray 순서.
 * @returns {{ name: string, json: string, gray: string|null, error?: string }[]}
 */
export function listRecordings(target = FIXTURE_DIR) {
  if (!fs.existsSync(target)) return [];
  const st = fs.statSync(target);
  let jsons;
  if (st.isDirectory()) jsons = fs.readdirSync(target).filter((f) => f.toLowerCase().endsWith('.json')).sort().map((f) => path.join(target, f));
  else {
    const base = target.replace(/\.gray(\.gz)?$/i, '').replace(/\.json$/i, '');
    jsons = [`${base}.json`];
  }
  return jsons.map((json) => {
    const name = path.basename(json, '.json');
    const dir = path.dirname(json);
    let file = null;
    try { file = JSON.parse(fs.readFileSync(json, 'utf8')).file || null; } catch { /* 아래에서 오류로 */ }
    const cands = [file && path.join(dir, path.basename(file)), path.join(dir, `${name}.gray.gz`), path.join(dir, `${name}.gray`)].filter(Boolean);
    const gray = cands.find((f) => fs.existsSync(f)) || null;
    return { name, json, gray, ...(!fs.existsSync(json) ? { error: '메타데이터(.json) 없음' } : !gray ? { error: '짝 파일(.gray 또는 .gray.gz) 없음' } : {}) };
  });
}

/** 녹화 읽기: { meta, header, frames } (gzip이면 풀어서) */
export function loadRecording({ json, gray }) {
  const meta = JSON.parse(fs.readFileSync(json, 'utf8'));
  let buf = fs.readFileSync(gray);
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  const { header, frames } = unpackGray(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  return { meta, header, frames };
}

/**
 * 보정 점 하나 찾기: H(무대 → 영상)로 옮긴 자리 주변 반경 searchPx에서 '흰 고리 안의 검은 원' 점수가 가장 큰 곳 → 무게중심.
 * 점수 = 고리 평균 − 원 평균 (원·고리 반지름은 그 자리의 H 배율로). 무게중심은 (고리 밝기 − 값)/(고리 − 원)을 0~1로 자른 무게.
 * @returns {{ x, y, score, rIn, offPx } | { reason: 'edge'|'tiny'|'contrast'|'project', ... }}
 */
export function findDot(g, w, h, H, sx, sy, { dot = 24, ring = 8, searchPx = EVAL_DEFAULTS.searchPx, minContrast = EVAL_DEFAULTS.minContrast, minDotPx = EVAL_DEFAULTS.minDotPx } = {}) {
  const p = apply(H, sx, sy), px = apply(H, sx + 1, sy), py = apply(H, sx, sy + 1);
  if (!p || !px || !py) return { reason: 'project' };
  const s = Math.sqrt(Math.abs((px[0] - p[0]) * (py[1] - p[1]) - (px[1] - p[1]) * (py[0] - p[0]))); // 영상 px / 무대 px
  const rIn = (dot / 2) * s, rOut = (dot / 2 + ring) * s;
  if (rIn < minDotPx) return { reason: 'tiny', rIn: r2(rIn) };
  const a0 = rIn * 0.75, a1 = rIn * 1.3, a2 = Math.max(a1 + 1, rOut * 0.9);
  const lim = Math.ceil(a2) + 1;
  const R = searchPx + lim + 2;
  if (p[0] - R < 0 || p[1] - R < 0 || p[0] + R > w - 1 || p[1] + R > h - 1) return { reason: 'edge' };
  const disc = [], ann = [];
  for (let dy = -lim; dy <= lim; dy++) for (let dx = -lim; dx <= lim; dx++) {
    const r = Math.hypot(dx, dy);
    if (r <= a0) disc.push(dy * w + dx);
    else if (r >= a1 && r <= a2) ann.push(dy * w + dx);
  }
  if (!disc.length) disc.push(0);
  const cx0 = Math.round(p[0]), cy0 = Math.round(p[1]);
  let best = null;
  for (let dy = -searchPx; dy <= searchPx; dy++) for (let dx = -searchPx; dx <= searchPx; dx++) {
    if (dx * dx + dy * dy > searchPx * searchPx) continue;
    const c = (cy0 + dy) * w + cx0 + dx;
    let sd = 0, sa = 0;
    for (const o of disc) sd += g[c + o];
    for (const o of ann) sa += g[c + o];
    const dm = sd / disc.length, am = sa / ann.length;
    if (!best || am - dm > best.score) best = { score: am - dm, x: cx0 + dx, y: cy0 + dy, dm, am };
  }
  if (best.score < minContrast) return { reason: 'contrast', score: r2(best.score, 1) };
  let cx = best.x, cy = best.y;
  const rr = rIn + 1.5;
  for (let it = 0; it < 3; it++) {
    let sw = 0, swx = 0, swy = 0;
    for (let y = Math.floor(cy - rr); y <= Math.ceil(cy + rr); y++) for (let x = Math.floor(cx - rr); x <= Math.ceil(cx + rr); x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > rr * rr) continue;
      const k = Math.min(1, Math.max(0, (best.am - g[y * w + x]) / (best.am - best.dm)));
      sw += k; swx += k * x; swy += k * y;
    }
    if (!(sw > 0)) break;
    cx = swx / sw; cy = swy / sw;
  }
  return { x: cx, y: cy, score: r2(best.score, 1), rIn: r2(rIn), offPx: r2(Math.hypot(cx - p[0], cy - p[1])) };
}

/**
 * 띠가 보이는가 (b): H로 옮긴 표식 자리(여백까지 영상 안)에서 테두리 칸 가운데 밝기와 여백 가운데 밝기의 중앙값 차이가 bandContrast 이상인 표식이 있다.
 */
export function bandLooksVisible(g, w, h, H, markers, { bandContrast = EVAL_DEFAULTS.bandContrast } = {}) {
  const { size, quiet = size / 8, layout = [] } = markers;
  const cell = size / 8;
  const at = (x, y) => { const p = apply(H, x, y); return p ? g[Math.round(p[1]) * w + Math.round(p[0])] : null; };
  for (const [, mx, my] of layout) {
    const box = [[mx - quiet, my - quiet], [mx + size + quiet, my - quiet], [mx + size + quiet, my + size + quiet], [mx - quiet, my + size + quiet]].map(([x, y]) => apply(H, x, y));
    if (box.some((c) => !c || c[0] < 1 || c[1] < 1 || c[0] > w - 2 || c[1] > h - 2)) continue;
    const border = [], white = [];
    const cc = (i) => (i + 0.5) * cell; // 칸 가운데
    for (let k = 0; k < 8; k++) {
      border.push(at(mx + cc(k), my + cc(0)), at(mx + cc(k), my + cc(7)), at(mx + cc(0), my + cc(k)), at(mx + cc(7), my + cc(k)));
      white.push(at(mx + cc(k), my - quiet / 2), at(mx + cc(k), my + size + quiet / 2), at(mx - quiet / 2, my + cc(k)), at(mx + size + quiet / 2, my + cc(k)));
    }
    if (median(white) - median(border) >= bandContrast) return true;
  }
  return false;
}

/**
 * 녹화 하나 평가. 표식 배치·그림 영역·보정 점은 녹화 메타데이터의 값을 쓴다 (없으면 지금 config).
 * @param {{ meta, header, frames }} rec @param {{ cam?: object, frames?: boolean }} [o] frames: 프레임별 결과도 돌려준다
 */
export function evaluateRecording({ meta, header, frames }, { cam = config.cam, frames: wantFrames = false, ...eo } = {}) {
  const o = { ...EVAL_DEFAULTS, ...eo };
  const w = header.w, h = header.h;
  const markers = meta.markers?.layout?.length ? meta.markers : config.markers;
  const paint = meta.paint?.w ? meta.paint : config.paint;
  const dots = meta.calibDots?.length ? meta.calibDots : config.calibDots.points;
  const dotCfg = { dot: meta.calibDot?.dot ?? config.calibDots.dot, ring: meta.calibDot?.ring ?? config.calibDots.ring };
  const fps = header.fps || meta.fps || config.cam.recFps;
  const tracker = createCamTracker({ markers, paint, cam });
  const res = frames.map((g) => tracker.process({ data: g, width: w, height: h, format: 'gray' }, { debug: true }));

  // 띠가 보이는 프레임 (추정)
  const okIdx = res.map((r, i) => (r.ok && r.debug?.H ? i : -1)).filter((i) => i >= 0);
  const win = Math.max(1, Math.round(fps));
  const visible = res.map((r, i) => {
    if (r.ok || r.debug?.markers?.length || r.debug?.rejected?.some((m) => m.why === 'dup')) return 'seen';
    let near = -1;
    for (const j of okIdx) if (Math.abs(j - i) <= win && (near < 0 || Math.abs(j - i) < Math.abs(near - i))) near = j;
    if (near < 0) return null;
    return bandLooksVisible(frames[i], w, h, res[near].debug.H, markers, o) ? 'nearby' : null;
  });

  // 보정 점 오차
  const errs = [], centerErrs = [], miss = {};
  const perFrame = [];
  const cxy = [(w - 1) / 2, (h - 1) / 2];
  res.forEach((r, i) => {
    const fr = { i, ok: r.ok, reason: r.reason ?? null, n: r.n, rms: r.rms, maxMarkerPx: r.maxMarkerPx, ms: r.ms, x: r.x, y: r.y, visible: visible[i], dots: [] };
    if (r.ok && r.debug?.H) {
      const H = r.debug.H, Hi = invert(H);
      const aimStage = Hi && apply(Hi, cxy[0], cxy[1]);
      let nearest = null;
      for (const [sx, sy] of dots) {
        const d = findDot(frames[i], w, h, H, sx, sy, { ...dotCfg, ...o });
        if (d.reason) { miss[d.reason] = (miss[d.reason] || 0) + 1; continue; }
        const q = Hi && apply(Hi, d.x, d.y);
        if (!q) continue;
        const e = Math.hypot(q[0] - sx, q[1] - sy);
        errs.push(e);
        fr.dots.push(r2(e));
        const toAim = aimStage ? Math.hypot(sx - aimStage[0], sy - aimStage[1]) : Infinity;
        if (!nearest || toAim < nearest.toAim) nearest = { toAim, e };
      }
      if (nearest) centerErrs.push(nearest.e);
    }
    perFrame.push(fr);
  });

  const nVisible = visible.filter(Boolean).length;
  const nOkVisible = res.filter((r, i) => r.ok && visible[i]).length;
  const reasons = {};
  res.forEach((r, i) => { if (!r.ok && visible[i]) reasons[r.reason] = (reasons[r.reason] || 0) + 1; });
  const ms = res.map((r) => r.ms).filter(Number.isFinite);
  const summary = {
    name: meta.name ?? null, note: meta.note ?? '', device: meta.device ?? '', lens: meta.lens ?? '',
    w, h, fps, frames: frames.length,
    visible: nVisible, visibleSeen: visible.filter((v) => v === 'seen').length, ok: res.filter((r) => r.ok).length, okVisible: nOkVisible,
    rate: nVisible ? nOkVisible / nVisible : null,
    dots: errs.length, dotMiss: miss,
    errMedian: r2(median(errs)), errP95: r2(quantile(errs, 0.95)), errMax: r2(errs.length ? Math.max(...errs) : null),
    centerErrMedian: r2(median(centerErrs)), // 조준점에 가장 가까운 보정 점
    msMedian: r2(median(ms), 1), msP90: r2(quantile(ms, 0.9), 1),
    markersMean: r2(res.reduce((a, r) => a + (r.ids?.length || 0), 0) / Math.max(1, res.length), 1),
    rmsMedian: r2(median(res.filter((r) => r.ok).map((r) => r.rms))),
    maxMarkerPxMedian: r2(median(res.filter((r) => r.ok).map((r) => r.maxMarkerPx)), 1),
    reasons,
    criteria: meta.criteria !== false,
  };
  summary.failures = judge(summary);
  summary.pass = summary.failures.length === 0;
  return wantFrames ? { summary, frames: perFrame } : { summary };
}

/** 기준을 못 넘은 항목 (설명 문장들). 빈 배열이면 통과 */
export function judge(s, c = CRITERIA) {
  const f = [];
  if (!s.visible) f.push('띠가 보이는 프레임이 없음');
  else if (s.rate < c.rate) f.push(`인식률 ${(s.rate * 100).toFixed(1)}% < ${c.rate * 100}%`);
  if (!s.dots) f.push('보정 점을 하나도 재지 못함 (녹화할 때 보정 점을 켰는지 확인)');
  else {
    if (s.errMedian > c.median) f.push(`보정 점 오차 중앙값 ${s.errMedian}px > ${c.median}px`);
    if (s.errP95 > c.p95) f.push(`보정 점 오차 p95 ${s.errP95}px > ${c.p95}px`);
  }
  return f;
}

/** 요약 한 줄 (사람용) */
export function formatSummary(s) {
  const f = (v, k = 1) => (v == null ? '–' : Number(v).toFixed(k));
  const verdict = !s.criteria ? '표만' : s.pass ? '통과' : `실패: ${s.failures.join(', ')}`;
  return `${s.name ?? '?'} · ${s.frames}장 ${s.w}×${s.h} ${f(s.fps, 0)}fps · 띠 보임 ${s.visible}장(직접 ${s.visibleSeen}) · 인식 ${s.okVisible}/${s.visible} = ${s.rate == null ? '–' : `${(s.rate * 100).toFixed(1)}%`}`
    + ` · 보정 점 ${s.dots}개 오차 중앙값 ${f(s.errMedian, 2)} p95 ${f(s.errP95, 2)} 최대 ${f(s.errMax)}px (조준점 가까운 점 ${f(s.centerErrMedian, 2)})`
    + ` · 표식 ${f(s.markersMean)}개 RMS ${f(s.rmsMedian, 2)} 최대 표식 ${f(s.maxMarkerPxMedian)}px · 처리 ${f(s.msMedian)}/${f(s.msP90)}ms (이 PC)`
    + `${Object.keys(s.reasons).length ? ` · 실패 이유 ${JSON.stringify(s.reasons)}` : ''}${Object.keys(s.dotMiss).length ? ` · 못 잰 점 ${JSON.stringify(s.dotMiss)}` : ''} → ${verdict}`;
}

// ── 명령줄 ──
function main(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const targets = argv.filter((a) => !a.startsWith('--'));
  const recs = (targets.length ? targets : [FIXTURE_DIR]).flatMap((t) => listRecordings(path.resolve(t)));
  if (!recs.length) {
    console.log(`녹화가 없습니다 (${targets.length ? targets.join(', ') : path.relative(process.cwd(), FIXTURE_DIR)}). ?debug=cam '10초 녹화'로 받은 <이름>.gray.gz + <이름>.json을 넣어 주세요.`);
    return 0;
  }
  const out = [];
  let bad = 0;
  for (const r of recs) {
    if (r.error) { console.log(`${r.name}: ${r.error}`); bad++; continue; }
    let ev;
    try { ev = evaluateRecording(loadRecording(r), { frames: flags.has('--frames') }); } catch (e) { console.log(`${r.name}: 읽기 실패 (${e.message})`); bad++; continue; }
    const s = ev.summary;
    if (s.name == null) s.name = r.name;
    out.push(s);
    if (flags.has('--json')) continue;
    console.log(formatSummary(s));
    if (s.note) console.log(`  메모: ${s.note}`);
    if (ev.frames) for (const fr of ev.frames) {
      console.log(`  #${String(fr.i).padStart(3)} ${fr.ok ? 'OK ' : '–  '}${(fr.reason ?? '').padEnd(10)} 띠 ${fr.visible ?? '안 보임'} · 표식 ${fr.n} · RMS ${fr.rms ?? '–'} · 최대 ${fr.maxMarkerPx}px · ${fr.ms}ms`
        + `${fr.ok ? ` · (${fr.x?.toFixed(3)}, ${fr.y?.toFixed(3)}) · 점 오차 [${fr.dots.join(' ')}]` : ''}`);
    }
    if (s.criteria && !s.pass) bad++;
  }
  if (flags.has('--json')) console.log(JSON.stringify(out, null, 2));
  else if (out.length > 1) {
    const all = out.filter((s) => s.criteria);
    console.log(`\n${out.length}개 녹화 · 기준 적용 ${all.length}개 중 통과 ${all.filter((s) => s.pass).length}개 (기준: 인식률 ≥ ${CRITERIA.rate * 100}%, 보정 점 오차 중앙값 ≤ ${CRITERIA.median}px, p95 ≤ ${CRITERIA.p95}px)`);
  }
  return bad ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
