// 측정 시험 기록 (P4 AO) 보여 주기: 서버 로그·운영자 '측정 시험' 탭·결정 보드가 같은 글자를 쓴다.
// 기록 형식은 server/measure.js (data/measure/YYYY-MM-DD.jsonl 한 줄).

export const MEASURE_KINDS = ['still', 'drift', 'long', 'occlusion'];
export const MEASURE_LABEL = { still: '정지 떨림', drift: '흐름', long: '10분 연속', occlusion: '가림' };

// P5 AT-5: 10분 시험에 운영자가 적는 배터리 %(시작·끝)·발열. 기록 줄은 그대로 두고 data/measure/notes.jsonl에 따로 쌓는다
//   (같은 기록에 다시 적으면 마지막 것). 읽을 때 기록의 operator 칸으로 합쳐진다 (server/store.js readMeasures)
export const HEAT_LABEL = { none: '없음', mild: '약간', hot: '뜨거움' };
export const HEAT_KEYS = Object.keys(HEAT_LABEL);

/** 운영자 메모 검사: { id, batteryStartPct, batteryEndPct, heat } → 정리된 값 또는 { error } */
export function checkMeasureNote(msg) {
  const id = typeof msg?.id === 'string' ? msg.id.slice(0, 40) : '';
  if (!id) return { error: 'bad-id' };
  const pctOf = (v) => {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 100 ? n : undefined;
  };
  const batteryStartPct = pctOf(msg.batteryStartPct), batteryEndPct = pctOf(msg.batteryEndPct);
  if (batteryStartPct === undefined || batteryEndPct === undefined) return { error: 'bad-battery' };
  const heat = msg.heat == null || msg.heat === '' ? null : HEAT_KEYS.includes(msg.heat) ? msg.heat : undefined;
  if (heat === undefined) return { error: 'bad-heat' };
  return { id, batteryStartPct, batteryEndPct, heat };
}

/** 운영자 메모 → 글자 ('배터리 92→85% · 발열 약간'). 없으면 '' */
export function noteText(op) {
  if (!op) return '';
  const parts = [];
  if (op.batteryStartPct != null || op.batteryEndPct != null) parts.push(`배터리 ${dash(op.batteryStartPct)}→${dash(op.batteryEndPct)}%`);
  if (op.heat) parts.push(`발열 ${HEAT_LABEL[op.heat]}`);
  return parts.join(' · ');
}

const pct = (v) => (v == null ? '–' : `${Math.round(v * 100)}%`);
const dash = (v) => (v == null ? '–' : String(v));

/** 결과 한 줄 요약 */
export function measureText(rec) {
  const r = rec?.result || {};
  switch (rec?.kind) {
    case 'still': return `RMS ${dash(r.rmsPx)}px (${dash(r.rmsCm)}cm)`;
    case 'drift': return `이동 ${dash(r.driftPx)}px (가로 ${dash(r.driftPct)}%)`;
    case 'long': {
      const op = noteText(rec.operator);
      return `재보정 ${dash(r.recalib)} · 유지 ${pct(r.lockRatio)} · relock ${dash(r.relocks)} · 배터리 ${r.batteryDeltaPct == null ? '–' : `${r.batteryDeltaPct}%p`}${op ? ` · 운영자: ${op}` : ''}`;
    }
    case 'occlusion': {
      const s = r.states;
      if (!s) return '융합 상태 없음 (융합 엔진이 아님)';
      return `LOCKED ${pct(s.locked)} · COAST ${pct(s.coast)} · HOLD ${pct(s.hold)} · FALLBACK ${pct(s.fallback)}${s.search ? ` · SEARCH ${pct(s.search)}` : ''}`;
    }
    default: return '';
  }
}

/** 10분 시험의 분당 줄 → 글자 ('1분 29.8Hz 480 12ms 85%') */
export function minuteText(m) {
  return `${m.m}분 ${m.camHz == null ? '–' : `${m.camHz}Hz`} ${dash(m.procShort)} ${m.msMedian == null ? '–' : `${m.msMedian}ms`}${m.battery == null ? '' : ` ${m.battery}%`}`;
}

/** 기록 상태: 다 채움 / 덜 채움(이유) / 표본 부족 */
export function measureStatus(rec) {
  if (!rec) return '';
  if (!rec.complete) return { stop: '운영자가 일찍 끝냄', left: '참여가 끝남', done: '덜 채움' }[rec.reason] || '덜 채움';
  if (rec.enough === false) return '표본 부족';
  return '완료';
}

export const MEASURE_CSV_HEAD = [
  'date', 'id', 'kind', 'device', 'engine', 'tier', 'posture', 'distance_m', 'physical_width_m', 'duration_ms', 'n', 'hz', 'complete', 'enough', 'reason',
  'rms_px', 'rms_cm', 'drift_px', 'drift_pct', 'recalib', 'lock_ratio', 'relocks', 'battery_start', 'battery_end', 'battery_delta_pct',
  'locked', 'coast', 'hold', 'fallback', 'search', 'minutes',
  'op_battery_start', 'op_battery_end', 'heat', // P5 AT-5: 운영자가 적은 값 (뒤에 붙임: 앞 칸 위치는 그대로)
];

/** 기록 목록 → CSV (머리줄 포함). 분당 줄은 'minutes' 한 칸에 ' | '로 잇는다 */
export function measuresCsv(list) {
  const cell = (v) => {
    if (v == null) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = list.map((rec) => {
    const r = rec.result || {}, s = r.states || {};
    return [
      rec.date, rec.id, rec.kind, rec.deviceName, rec.engine, rec.tier, rec.posture, rec.distanceM, rec.physicalWidthM, rec.durationMs, r.n, r.hz,
      rec.complete ? 1 : 0, rec.enough === false ? 0 : 1, rec.reason,
      r.rmsPx, r.rmsCm, r.driftPx, r.driftPct, r.recalib, r.lockRatio, r.relocks, r.batteryStart, r.batteryEnd, r.batteryDeltaPct,
      s.locked, s.coast, s.hold, s.fallback, s.search, (r.minutes || []).map(minuteText).join(' | ') || null,
      rec.operator?.batteryStartPct, rec.operator?.batteryEndPct, rec.operator?.heat,
    ].map(cell).join(',');
  });
  return [MEASURE_CSV_HEAD.join(','), ...rows].join('\n') + '\n';
}
