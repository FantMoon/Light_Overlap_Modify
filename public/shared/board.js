// 결정 보드 (P4 AP): 과녁·측정 시험·입력 기록을 통과 기준(config.criteria)에 대 보고 1/6 결정(계획서 P4-3)을 돕는다.
// DOM 없음: 운영자 '결정 보드' 탭과 Node 시험(test/p4-board.test.js)이 같은 코드를 쓴다.
//
// 판정 단위: 항목 × 열 × 기종. 열 = 엔진(aim/gyro/cam/fused), 단 criteria.postureSplit의 엔진(gyro)은 쥐는 자세로 나눈다 (P5 AT-2):
//   gyro·top = 윗변 자세 (camMode off일 때 자이로, P1), gyro·back = 사진 자세 (camMode auto에서 카메라 없이 자이로).
//   자세 기록이 없는 옛 기록(P5 전 과녁)은 'gyro·?' 열에 따로 모은다 (그런 기록이 있을 때만 보임, 어느 자세로도 세지 않음).
//   기종 하나를 고르면 그 기종의 최근 값으로 판정한다.
//   '전체'면 기종마다 판정한 뒤 합친다: 한 기종이라도 미달이면 미달 (그 기종 값을 보여 줌), 모두 통과면 통과.
//   기종 이름은 폰 ?test=device에서 적은 것 (inputinfo deviceName). 없으면 '(이름 없음)' 한 묶음.
// 과녁: 거리(3m·5m)마다 최근 targetMinN(20)회 성공률. 그보다 적으면 '데이터 부족'.
// 측정 시험: 정한 시간을 다 채우고(complete) 표본이 충분한(enough) 기록 중 가장 최근 것.
// 지연: 참여 1회(입력 기록)의 손 → 서버 p95 중 가장 최근 것.

export const NONAME = '(이름 없음)';
export const VERDICT_LABEL = { pass: '통과', fail: '미달', nodata: '데이터 부족', na: '해당 없음' };
export const BOARD_NOTE = '참고용 — 최종 결정은 팀이';

/** 항목 목록 (보드 줄 순서). rule은 통과 기준 글자 */
export function boardItems(c) {
  const pct = (v) => `${Math.round(v * 100)}%`;
  return [
    { id: 'p17-still', plan: 'P1-7', label: `정지 떨림 (${c.p17.stillDistanceM}m, 10초)`, rule: `RMS ≤ ${c.p17.stillRmsPx}px` },
    { id: 'p17-drift', plan: 'P1-7', label: `흐름 (${c.p17.driftDistanceM}m, 1분)`, rule: `이동 ≤ 그림 영역 가로 ${c.p17.driftPct}%` },
    { id: 'p17-target', plan: 'P1-7', label: `과녁 (${c.p17.targetDistancesM.join('m·')}m 각 ${c.targetMinN}회)`, rule: `성공률 ≥ ${pct(c.p17.targetRate)}` },
    { id: 'p17-latency', plan: 'P1-7', label: '지연 손 → 서버', rule: `p95 ≤ ${c.p17.latencyP95Ms}ms` },
    { id: 'p36-target', plan: 'P3-6', label: `과녁 (${c.p36.targetDistancesM.join('m·')}m 각 ${c.targetMinN}회)`, rule: `성공률 ≥ ${pct(c.p36.targetRate)}` },
    { id: 'p36-moved', plan: 'P3-6', label: `옆으로 1m 이동 후 과녁 (${c.movedMinN}회)`, rule: `이동 전 대비 −${c.p36.movedDropPp}%p 이내`, note: 'gyro 단독은 미달이 정상' },
    { id: 'p36-long', plan: 'P3-6', label: '10분 연속', rule: `재보정 ${c.p36.longRecalibMax}회 · 조준 유지 ≥ ${pct(c.p36.longLockRatio)}` },
    { id: 'p36-occlusion', plan: 'P3-6', label: `가림 (${c.p36.occlusionPeople}명)`, rule: `조준 유지 ≥ ${pct(c.p36.occlusionLockRatio)}`, note: '융합 엔진만' },
  ];
}

const tms = (r) => (typeof r.t === 'number' ? r.t : Date.parse(r.t) || 0);
const byTime = (a, b) => tms(a) - tms(b);
const devOf = (r) => (r.deviceName && String(r.deviceName).trim()) || NONAME;
const pctText = (v) => `${Math.round(v * 100)}%`;
const cell = (verdict, text = '', n = 0, value = null, t = 0) => ({ verdict, text, n, value, t });
const POSTURES = ['top', 'back'];
const UNKNOWN = '?';
const postureOf = (r) => (POSTURES.includes(r.posture) ? r.posture : UNKNOWN);

/**
 * 보드 열 (P5 AT-2). { key, engine, posture } — posture null이면 자세로 나누지 않는 엔진.
 * @param {object} c criteria
 * @param {boolean} [withUnknown] 자세 모름 열(gyro·?)도 넣을지
 */
export function boardColumns(c, withUnknown = false) {
  const split = c.postureSplit ?? [];
  return c.engines.flatMap((e) => (split.includes(e)
    ? [...POSTURES, ...(withUnknown ? [UNKNOWN] : [])].map((p) => ({ key: `${e}·${p}`, engine: e, posture: p }))
    : [{ key: e, engine: e, posture: null }]));
}
export const POSTURE_LABEL = { top: '윗변 자세', back: '사진 자세', [UNKNOWN]: '자세 기록 없음 (P5 전)' };
/** 기록 r이 열 col에 드는지. engineOf: 그 기록의 엔진 칸 (과녁은 src, 나머지는 engine) */
const inColumn = (r, col, engineOf) => engineOf(r) === col.engine && (col.posture == null || postureOf(r) === col.posture);
const srcOf = (r) => r.src;
const engOf = (r) => r.engine;

/** 기종 하나·열 하나의 판정 */
function judge(id, col, d, c) {
  const near = (m, want) => m != null && Math.abs(Number(m) - want) <= c.distanceTolM;
  const latestMeasure = (kind, distanceM) => {
    const list = d.measures.filter((r) => r.kind === kind && inColumn(r, col, engOf) && r.complete && r.enough !== false && (distanceM == null || near(r.distanceM, distanceM))).sort(byTime);
    return { last: list.at(-1) ?? null, n: list.length };
  };
  const targetRate = (want, rate) => {
    const parts = want.map((dist) => {
      const all = d.targets.filter((r) => inColumn(r, col, srcOf) && !r.moved && near(r.distanceM, dist)).sort(byTime);
      const win = all.slice(-c.targetMinN);
      const ok = win.filter((r) => r.success).length;
      const r = win.length ? ok / win.length : null;
      const v = all.length < c.targetMinN ? 'nodata' : r >= rate ? 'pass' : 'fail';
      return { dist, n: all.length, rate: r, verdict: v, t: all.length ? tms(all.at(-1)) : 0 };
    });
    const verdict = parts.some((p) => p.verdict === 'fail') ? 'fail' : parts.some((p) => p.verdict === 'nodata') ? 'nodata' : 'pass';
    const text = parts.map((p) => `${p.dist}m ${p.rate == null ? '–' : pctText(p.rate)} (${p.n})`).join(' · ');
    const n = parts.reduce((s, p) => s + p.n, 0);
    const low = Math.min(...parts.map((p) => p.rate ?? Infinity));
    return cell(verdict, n ? text : '', n, Number.isFinite(low) ? low : null, Math.max(...parts.map((p) => p.t)));
  };

  switch (id) {
    case 'p17-still': {
      const { last, n } = latestMeasure('still', c.p17.stillDistanceM);
      if (!last) return cell('nodata');
      const v = last.result.rmsPx;
      return cell(v <= c.p17.stillRmsPx ? 'pass' : 'fail', `${v}px (${last.result.rmsCm}cm)`, n, v, tms(last));
    }
    case 'p17-drift': {
      const { last, n } = latestMeasure('drift', c.p17.driftDistanceM);
      if (!last || last.result.driftPct == null) return cell('nodata', '', n);
      const v = last.result.driftPct;
      return cell(v <= c.p17.driftPct ? 'pass' : 'fail', `${v}% (${last.result.driftPx}px)`, n, v, tms(last));
    }
    case 'p17-target': return targetRate(c.p17.targetDistancesM, c.p17.targetRate);
    case 'p36-target': return targetRate(c.p36.targetDistancesM, c.p36.targetRate);
    case 'p17-latency': {
      const list = d.sessions.filter((s) => inColumn(s, col, engOf) && s.p95 != null).sort(byTime);
      const last = list.at(-1);
      if (!last) return cell('nodata');
      return cell(last.p95 <= c.p17.latencyP95Ms ? 'pass' : 'fail', `p95 ${last.p95}ms`, list.length, last.p95, tms(last));
    }
    case 'p36-moved': {
      const moved = d.targets.filter((r) => inColumn(r, col, srcOf) && r.moved).sort(byTime);
      if (!moved.length) return cell('nodata');
      const dist = moved.at(-1).distanceM;
      const mAll = moved.filter((r) => near(r.distanceM, dist));
      const bAll = d.targets.filter((r) => inColumn(r, col, srcOf) && !r.moved && near(r.distanceM, dist)).sort(byTime);
      const rate = (list) => (list.length ? list.filter((r) => r.success).length / list.length : null);
      const mr = rate(mAll.slice(-c.movedMinN)), br = rate(bAll.slice(-c.targetMinN));
      const text = `이동 후 ${mr == null ? '–' : pctText(mr)} (${mAll.length}) · 전 ${br == null ? '–' : pctText(br)} (${bAll.length}) · ${dist}m`;
      if (mAll.length < c.movedMinN || bAll.length < c.targetMinN) return cell('nodata', text, mAll.length);
      const drop = Math.round((br - mr) * 1000) / 10; // %p
      return cell(drop <= c.p36.movedDropPp ? 'pass' : 'fail', `${text} · ${drop > 0 ? '−' : '+'}${Math.abs(drop)}%p`, mAll.length, -drop, tms(mAll.at(-1)));
    }
    case 'p36-long': {
      const { last, n } = latestMeasure('long', null);
      if (!last || last.result.recalib == null) return cell('nodata', '', n);
      const { recalib, lockRatio } = last.result;
      const ok = recalib <= c.p36.longRecalibMax && (lockRatio == null || lockRatio >= c.p36.longLockRatio);
      return cell(ok ? 'pass' : 'fail', `재보정 ${recalib} · 유지 ${lockRatio == null ? '–' : pctText(lockRatio)}`, n, lockRatio, tms(last));
    }
    case 'p36-occlusion': {
      const { last, n } = latestMeasure('occlusion', null);
      if (!last) return cell('nodata');
      const v = last.result.lockRatio;
      if (v == null) return cell('na', '융합 상태 없음', n);
      return cell(v >= c.p36.occlusionLockRatio ? 'pass' : 'fail', `유지 ${pctText(v)}`, n, v, tms(last));
    }
    default: return cell('nodata');
  }
}

/** 기종별 판정을 하나로: 미달이 하나라도 있으면 미달(가장 최근 미달 기종 값), 아니면 통과(가장 최근 기종 값) */
function combine(cells) {
  const of = (v) => cells.filter((x) => x.verdict === v).sort((a, b) => b.t - a.t);
  const fail = of('fail'), pass = of('pass'), partial = of('nodata').filter((x) => x.n > 0), na = of('na');
  const n = cells.reduce((s, x) => s + x.n, 0);
  const devices = { pass: pass.length, fail: fail.length, nodata: partial.length };
  const show = fail[0] || pass[0] || partial[0] || na[0] || null;
  const verdict = fail.length ? 'fail' : pass.length ? 'pass' : na.length && !partial.length ? 'na' : 'nodata';
  return { verdict, text: show?.text ?? '', n, value: show?.value ?? null, device: show?.device ?? null, devices };
}

/**
 * @param {object} o
 * @param {object} o.criteria config.criteria
 * @param {object[]} o.targets 과녁 기록 (data/targettest)
 * @param {object[]} o.measures 측정 시험 기록 (data/measure)
 * @param {{ t, engine, deviceName, p95 }[]} o.sessions 참여 기록 요약 (data/inputlog)
 * @param {string} [o.device] 기종 거르기 ('' = 전체)
 * @param {'pass'|'fail'|null} [o.projector] P4-2 프로젝터 확인 (운영자가 보드에서 고름)
 */
export function buildBoard({ criteria: c, targets = [], measures = [], sessions = [], device = '', projector = null }) {
  const all = [...targets, ...measures, ...sessions];
  const devices = [...new Set(all.map(devOf))].sort((a, b) => (a === NONAME) - (b === NONAME) || a.localeCompare(b));
  const scope = device ? [device] : devices;
  const pick = (list, dev) => list.filter((r) => devOf(r) === dev);
  const data = scope.map((dev) => ({ dev, targets: pick(targets, dev), measures: pick(measures, dev), sessions: pick(sessions, dev) }));
  // 자세로 나누는 엔진의 기록 중 자세가 없는 것 (보이는 기종 범위에서)
  const split = c.postureSplit ?? [];
  const inScope = data.flatMap((d) => [...d.targets.map((r) => [r, srcOf]), ...d.measures.map((r) => [r, engOf]), ...d.sessions.map((r) => [r, engOf])]);
  const unknownPosture = inScope.filter(([r, f]) => split.includes(f(r)) && postureOf(r) === UNKNOWN).length;
  const columns = boardColumns(c, unknownPosture > 0);
  const items = boardItems(c).map((it) => ({
    ...it,
    cells: Object.fromEntries(columns.map((col) => {
      const perDevice = data.map((d) => ({ ...judge(it.id, col, d, c), device: d.dev }));
      return [col.key, combine(perDevice)];
    })),
  }));
  const get = (id) => items.find((x) => x.id === id).cells;
  // AR-3: 정지 떨림 fused와 cam을 나란히 (P3 합성 기준: 융합이 카메라 단독의 50% 이하, 참고)
  const st = get('p17-still');
  const f = st.fused, k = st.cam;
  const stillVsCam = f?.value != null && k?.value > 0
    ? { fused: f.value, cam: k.value, pct: Math.round((f.value / k.value) * 100), limitPct: c.p36.stillVsCamPct, sameDevice: f.device === k.device }
    : null;
  return { device, devices, columns, unknownPosture, items, stillVsCam, p43: recommendP43(items, c, projector), criteria: c };
}

/**
 * P4-3 표에 따른 권장 결정 (참고용). 보는 엔진은 criteria.p4_3Engine (fused).
 *   P3-6 모두 통과 + 프로젝터 통과                         → auto
 *   과녁·10분 통과, 가림·자리 이동·일부 기종 미달            → auto + 현장 대기
 *   과녁 미달(모든 기종) 또는 프로젝터 미달                   → off
 * 과녁·10분 데이터가 없으면 권장하지 않는다 (decision null). 표에 없는 경우(10분만 미달 등)는 가장 가까운 줄 + uncovered.
 * P5 AT-2: camMode off면 관객은 윗변 자세 자이로(gyro·top)로 그린다. 그래서 off·현장 대기 권장에는 그 근거 열
 * (criteria.offBasis = 'gyro·top')의 P1-7 판정을 fallback으로 붙이고, 그 열도 P1-7 미달이면 reasons에 적는다.
 */
export function recommendP43(items, c, projector = null) {
  const e = c.p4_3Engine;
  const cellOf = (id) => items.find((x) => x.id === id).cells[e];
  const T = cellOf('p36-target'), L = cellOf('p36-long'), M = cellOf('p36-moved'), O = cellOf('p36-occlusion');
  const name = { T: 'P3-6 과녁', L: '10분 연속', M: '자리 이동', O: '가림' };
  const set = { T, L, M, O };
  const missing = Object.entries(set).filter(([, x]) => x.verdict === 'nodata' || x.verdict === 'na').map(([k]) => name[k]);
  if (!projector) missing.push('프로젝터 확인 (P4-2)');
  const fails = Object.entries(set).filter(([, x]) => x.verdict === 'fail').map(([k, x]) => `${name[k]} 미달${x.devices.pass ? ` (기종 ${x.devices.fail}곳)` : ''}`);
  const fb = offBasis(items, c);
  const out = (decision, reasons, extra = {}) => {
    const r = { decision, engine: e, reasons, missing, note: BOARD_NOTE, ...extra };
    if (decision === 'off' || decision === 'standby') {
      r.fallback = fb;
      if (fb.verdict === 'fail') r.reasons = [...reasons, `끌 때 쓰는 ${fb.column}도 P1-7 미달 (${fb.fails.join(', ')}) — 터치 전용도 검토`];
      else if (fb.verdict === 'nodata' && decision === 'off') r.missing = [...missing, `${fb.column} P1-7 (${fb.nodata.join(', ')})`];
    }
    return r;
  };
  if (T.verdict === 'fail' && T.devices.pass === 0) return out('off', [`과녁 미달 (${T.text})`]);
  if (projector === 'fail') return out('off', ['프로젝터 확인 미달']);
  if (T.verdict === 'nodata' || L.verdict === 'nodata') return out(null, ['과녁·10분 연속 결과가 있어야 권장할 수 있음']);
  if (!fails.length) {
    if (!missing.length) return out('auto', ['P3-6 모두 통과', '프로젝터 확인 통과']);
    return out(null, ['아직 미달은 없음']);
  }
  // 미달이 있다: 과녁은 적어도 한 기종 통과
  const uncovered = L.verdict === 'fail' && L.devices.pass === 0; // 10분 연속만 모든 기종 미달: 표에 없는 경우
  return out('standby', fails, uncovered ? { uncovered: '10분 연속 미달은 P4-3 표에 없는 경우 — 가장 가까운 줄로 권장' } : {});
}

/** camMode off일 때 쓰는 열(criteria.offBasis, gyro·top)의 P1-7 네 항목 판정 요약 */
export function offBasis(items, c) {
  const column = c.offBasis ?? 'gyro·top';
  const label = { 'p17-still': '정지 떨림', 'p17-drift': '흐름', 'p17-target': '과녁', 'p17-latency': '지연' };
  const rows = items.filter((x) => x.plan === 'P1-7').map((x) => ({ id: x.id, name: label[x.id] ?? x.label, verdict: x.cells[column]?.verdict ?? 'nodata' }));
  const fails = rows.filter((x) => x.verdict === 'fail').map((x) => x.name);
  const nodata = rows.filter((x) => x.verdict === 'nodata').map((x) => x.name);
  const verdict = fails.length ? 'fail' : nodata.length ? 'nodata' : 'pass';
  return { column, verdict, fails, nodata, rows };
}

export const DECISION_LABEL = {
  auto: 'camMode: auto',
  standby: 'camMode: auto + 현장 대기 (운영자가 현장에서 끌 수 있게)',
  off: 'camMode: off (윗변 자세 자이로 gyro·top으로 진행, 카메라는 교내 파일럿에서 계속)',
};

const mdEsc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** 보드 → 마크다운 (기기시험.md나 회의록에 붙이기) */
export function boardMarkdown(b, { date = '', projector = null } = {}) {
  const c = b.criteria;
  const cols = (b.columns ?? boardColumns(c)).map((x) => x.key);
  const head = `| 계획 | 항목 | 통과 기준 | ${cols.join(' | ')} |`;
  const sep = `|${'---|'.repeat(3 + cols.length)}`;
  const many = !b.device && b.devices.length > 1;
  const rows = b.items.map((it) => {
    const cells = cols.map((e) => {
      const x = it.cells[e];
      const dev = many && (x.devices.pass + x.devices.fail) > 1 ? ` (기종 ${x.devices.pass}/${x.devices.pass + x.devices.fail} 통과)` : '';
      const who = many && x.verdict === 'fail' && x.device ? ` [${x.device}]` : '';
      return mdEsc(x.text ? `${x.text} · n=${x.n} · **${VERDICT_LABEL[x.verdict]}**${dev}${who}` : VERDICT_LABEL[x.verdict]);
    });
    return `| ${it.plan} | ${mdEsc(it.label)}${it.note ? ` (${mdEsc(it.note)})` : ''} | ${mdEsc(it.rule)} | ${cells.join(' | ')} |`;
  });
  const p = b.p43;
  const lines = [
    `## 겹빛 결정 보드${date ? ` — ${date}` : ''} · 기종: ${mdEsc(b.device || `전체 (${b.devices.length})`)}`,
    '',
    head, sep, ...rows,
    '',
    `gyro·top = ${POSTURE_LABEL.top} (camMode off), gyro·back = ${POSTURE_LABEL.back} (camMode auto에서 카메라 없이)${b.unknownPosture ? ` · gyro·? = ${POSTURE_LABEL['?']} ${b.unknownPosture}건, 판정 근거로 쓰지 않음` : ''}`,
    '',
  ];
  if (b.stillVsCam) {
    const s = b.stillVsCam;
    lines.push(`정지 떨림 fused ÷ cam: ${s.fused}px ÷ ${s.cam}px = **${s.pct}%** (P3 합성 기준 ≤ ${s.limitPct}%, 참고${s.sameDevice ? '' : ' · 서로 다른 기종 값'})`, '');
  }
  lines.push(
    `### P4-3 권장 결정 (${BOARD_NOTE})`,
    '',
    `- 권장: **${p.decision ? DECISION_LABEL[p.decision] : '아직 권장할 수 없음'}** (${p.engine} 기준)`,
    `- 이유: ${p.reasons.map(mdEsc).join(', ') || '–'}`,
    `- 프로젝터 확인 (P4-2): ${{ pass: '통과', fail: '미달' }[projector] || '확인 전'}`,
  );
  if (p.fallback) lines.push(`- 끌 때 근거 (${p.fallback.column}, P1-7): ${p.fallback.rows.map((x) => `${x.name} ${VERDICT_LABEL[x.verdict]}`).join(' · ')}`);
  if (p.missing.length) lines.push(`- 데이터 부족: ${p.missing.map(mdEsc).join(', ')}`);
  if (p.uncovered) lines.push(`- 주의: ${p.uncovered}`);
  return lines.join('\n') + '\n';
}
