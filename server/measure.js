// 측정 시험 (P4 AO): 운영자가 참여자 한 명을 골라 P1-7·P3-6 통과 기준을 직접 잰다.
//   still     정지 떨림 10초: 한 곳을 겨누고 가만히 → 커서 위치 RMS (그림 영역 px, cm)
//   drift     흐름 60초: 그리지 않고 겨누기만 → 처음 1초 평균 대비 마지막 1초 평균 이동 (px, 그림 영역 가로 대비 %)
//   long      10분 연속: 자유롭게 그리기 → 재보정 횟수, 조준 유지 비율, relock, 분당 카메라 Hz·처리 해상도·ms, 배터리 % 변화
//   occlusion 가림: 운영자가 시작·끝, 그동안 앞에 사람 → 그 구간 상태 비율 (LOCKED/COAST/HOLD/FALLBACK/SEARCH)
// 시험 중에는 그 폰에 'testmode' {kind, on, hz}를 보내 전송 규칙을 hz(30)회/초 고정으로 바꾼다 (0.5px 생략·하트비트 없음).
// 폰은 시작·끝(10분은 1분마다 'testsnap')에 엔진·등급·자세·재보정·융합 상태 시간·카메라 수치·배터리를 돌려준다.
// 결과는 data/measure/YYYY-MM-DD.jsonl 한 줄. 좌표 표본은 서버가 pointer에서 모은다 (영상·사진 없음).
//
// 계산은 순수 함수(rmsJitter, driftOf, stateRatios, …)로 두어 Node 시험이 직접 확인한다 (test/p4-measure.test.js).

import { MEASURE_KINDS, MEASURE_LABEL, measureText } from '../public/shared/measurefmt.js';

export { MEASURE_KINDS, MEASURE_LABEL, measureText };
const STATES = ['locked', 'coast', 'hold', 'fallback', 'search'];

const r1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const r3 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1000) / 1000);
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);

/** 커서 위치 RMS: 평균 위치에서 떨어진 거리의 제곱 평균의 제곱근 (px). 표본 2개 미만이면 null */
export function rmsJitter(points) {
  if (!points || points.length < 2) return null;
  const mx = mean(points.map((p) => p.x)), my = mean(points.map((p) => p.y));
  return Math.sqrt(mean(points.map((p) => (p.x - mx) ** 2 + (p.y - my) ** 2)));
}

/**
 * 흐름: 처음 windowMs 평균 위치 → 마지막 windowMs 평균 위치 거리 (px).
 * @param {{ t: number, x: number, y: number }[]} samples 시각 순
 */
export function driftOf(samples, windowMs = 1000) {
  if (!samples || samples.length < 2) return null;
  const t0 = samples[0].t, t1 = samples[samples.length - 1].t;
  if (t1 - t0 < 2 * windowMs) return null;
  const a = samples.filter((s) => s.t <= t0 + windowMs), b = samples.filter((s) => s.t >= t1 - windowMs);
  const pa = { x: mean(a.map((s) => s.x)), y: mean(a.map((s) => s.y)) }, pb = { x: mean(b.map((s) => s.x)), y: mean(b.map((s) => s.y)) };
  return Math.hypot(pb.x - pa.x, pb.y - pa.y);
}

/** 상태별 시간(누적 ms)의 차이 → 비율 { locked, coast, hold, fallback, search, lockRatio(locked+coast), ms } */
export function stateRatios(start, end) {
  if (!end) return null;
  const d = Object.fromEntries(STATES.map((k) => [k, Math.max(0, (end[k] || 0) - (start?.[k] || 0))]));
  const ms = STATES.reduce((s, k) => s + d[k], 0);
  if (!(ms > 0)) return null;
  return { ...Object.fromEntries(STATES.map((k) => [k, r3(d[k] / ms)])), lockRatio: r3((d.locked + d.coast) / ms), ms: Math.round(ms) };
}

/** 배터리 % 변화 (끝 − 시작, %p). 어느 쪽이든 없으면 null ('–') */
export function batteryDelta(a, b) {
  if (!Number.isFinite(a?.level) || !Number.isFinite(b?.level)) return null;
  return r1((b.level - a.level) * 100);
}

/** 1분 줄: 앞 스냅숏 → 이번 스냅숏 사이 카메라 처리 횟수/초, 지금 처리 해상도·ms */
export function minuteRow(m, prev, cur) {
  const dt = prev?.t != null && cur?.t != null ? (cur.t - prev.t) / 1000 : null;
  const dn = prev?.cam && cur?.cam ? cur.cam.n - prev.cam.n : null;
  return {
    m,
    camHz: dt > 0 && dn != null ? r1(dn / dt) : null,
    procShort: cur?.cam?.procShort ?? null,
    msMedian: cur?.cam?.msMedian ?? null,
    msP90: cur?.cam?.msP90 ?? null,
    battery: Number.isFinite(cur?.battery?.level) ? Math.round(cur.battery.level * 100) : null,
  };
}

/**
 * 시험 하나의 결과 칸.
 * @param {string} kind
 * @param {{ samples: {t,x,y,down}[], start: object|null, end: object|null, minutes: object[], paintW: number, cmPerPx: number, driftWindowMs: number, durationMs: number }} d
 */
export function measureResult(kind, { samples = [], start = null, end = null, minutes = [], paintW, cmPerPx, driftWindowMs = 1000, durationMs }) {
  const n = samples.length;
  const hz = durationMs > 0 ? r1((n * 1000) / durationMs) : null;
  if (kind === 'still') {
    const rms = rmsJitter(samples);
    return { n, hz, rmsPx: r2(rms), rmsCm: r2(rms == null ? null : rms * cmPerPx) };
  }
  if (kind === 'drift') {
    const px = driftOf(samples, driftWindowMs);
    return { n, hz, driftPx: r1(px), driftPct: r2(px == null ? null : (px / paintW) * 100), rmsPx: r2(rmsJitter(samples)) };
  }
  if (kind === 'long') {
    const df = (k) => (end?.fusion && start?.fusion ? Math.max(0, (end.fusion[k] || 0) - (start.fusion[k] || 0)) : null);
    const recFusion = df('recenters');
    const recGyro = end && start ? Math.max(0, (end.recenter || 0) - (start.recenter || 0)) : null;
    const draw = stateRatios(start?.fusion?.drawMs, end?.fusion?.drawMs);
    return {
      n, hz,
      recalib: recGyro == null && recFusion == null ? null : (recGyro || 0) + (recFusion || 0),
      lockRatio: draw?.lockRatio ?? null,
      relocks: df('relocks'),
      minutes,
      batteryStart: Number.isFinite(start?.battery?.level) ? Math.round(start.battery.level * 100) : null,
      batteryEnd: Number.isFinite(end?.battery?.level) ? Math.round(end.battery.level * 100) : null,
      batteryDeltaPct: batteryDelta(start?.battery, end?.battery),
    };
  }
  if (kind === 'occlusion') {
    const st = stateRatios(start?.fusion?.stateMs, end?.fusion?.stateMs);
    return { n, hz, states: st, lockRatio: st?.lockRatio ?? null };
  }
  return { n, hz };
}

/**
 * 측정 시험 관리 (서버에 하나). 한 번에 한 시험만.
 * @param {object} o
 * @param {object} o.cfg config (measure, paint, physicalWidthM)
 * @param {import('./gallery.js').Gallery} o.gallery
 * @param {(clientId: string, event: string, payload: object, timeoutMs: number) => Promise<object|null>} o.phoneAsk  폰에 보내고 ack를 기다림
 * @param {(rec: object) => void} o.save  기록 (data/measure)
 * @param {(what: 'state'|'done', payload?: object) => void} [o.notify]
 * @param {() => number} [o.now]
 * @param {() => number} [o.getPhysicalWidthM]  실행 중 조정(AQ)으로 바뀔 수 있음
 * @param {(t: number) => string|null} [o.stamp]  기록의 date 칸 (서버 시간대 'YYYY-MM-DD HH:mm')
 */
export function createMeasure({ cfg, gallery, phoneAsk, save, notify = () => {}, now = () => Date.now(), getPhysicalWidthM = () => cfg.physicalWidthM, stamp = () => null }) {
  const mc = cfg.measure;
  const durationOf = (kind) => ({ still: mc.stillMs, drift: mc.driftMs, long: mc.longMs }[kind] ?? null); // 가림은 운영자가 끝냄
  let run = null;
  let seq = 0;

  function onPointer(clientId, { x, y, down }) {
    if (!run || !run.started || clientId !== run.clientId) return;
    run.samples.push({ t: now(), x: x * cfg.paint.w, y: y * cfg.paint.h, down: !!down });
    if (run.samples.length > mc.maxSamples) run.samples.shift();
  }

  async function start(kind, clientId) {
    if (run) return { ok: false, error: 'busy' };
    if (!MEASURE_KINDS.includes(kind)) return { ok: false, error: 'bad-kind' };
    const p = gallery.participants.get(clientId);
    if (!p) return { ok: false, error: 'no-participant' };
    const durationMs = durationOf(kind);
    if (durationMs && p.endsAt != null && p.endsAt - now() < durationMs + mc.marginMs) return { ok: false, error: 'not-enough-time' };
    const id = `m${now().toString(36)}${(seq++).toString(36)}`;
    run = { id, kind, clientId, durationMs, started: false, samples: [], start: null, minutes: [], prevSnap: null, timers: [], distanceM: gallery.targetDistanceM };
    const me = run;
    notify('state');
    const snap = await phoneAsk(clientId, 'testmode', { kind, on: true, hz: mc.sendHz }, mc.ackMs);
    if (run !== me) return { ok: false, error: 'cancelled' };
    if (!snap) {
      // 폰이 대답하지 않으면 시험 전송 규칙(30Hz 고정)으로 바뀌었는지 알 수 없다 → 시작하지 않는다 (0.5px 생략이 떨림 값을 바꿈)
      run = null;
      notify('state');
      return { ok: false, error: 'no-answer' };
    }
    me.start = snap;
    me.prevSnap = snap;
    me.startedAt = now();
    me.started = true;
    if (durationMs) me.timers.push(setTimeout(() => finish('done'), durationMs));
    if (kind === 'long') {
      me.timers.push(setInterval(async () => {
        const s = await phoneAsk(clientId, 'testsnap', {}, mc.ackMs);
        if (run !== me || !s) return;
        me.minutes.push(minuteRow(me.minutes.length + 1, me.prevSnap, s));
        me.prevSnap = s;
      }, mc.minuteMs));
    }
    me.timers.push(setInterval(() => notify('state'), 1000)); // 운영자 화면 경과 시간·표본 수
    notify('state');
    return { ok: true, id, kind, durationMs };
  }

  /**
   * 시험을 끝낸다. reason: 'done'(정한 시간이 됨) | 'stop'(운영자가 끝냄) | 'cancel'(버림, 기록 안 함) | 'left'(참여자가 나감)
   * @returns {Promise<{ ok: boolean, record?: object, error?: string }>}
   */
  async function finish(reason = 'stop') {
    const me = run;
    if (!me) return { ok: false, error: 'not-running' };
    run = null;
    me.timers.forEach((t) => { clearTimeout(t); clearInterval(t); });
    // 참여가 끝나 나간 경우에도 폰이 붙어 있으면 보통 전송으로 돌리고 끝 수치를 받는다 (끊겼으면 ackMs 뒤 null)
    const end = await phoneAsk(me.clientId, 'testmode', { kind: me.kind, on: false }, mc.ackMs);
    notify('state');
    if (reason === 'cancel' || !me.started) return { ok: true, cancelled: true };
    const t1 = now();
    const durationMs = t1 - me.startedAt;
    const paintW = cfg.paint.w;
    const physicalWidthM = getPhysicalWidthM();
    const cmPerPx = (physicalWidthM * 100) / paintW;
    if (me.kind === 'long' && end && me.prevSnap && (!me.minutes.length || end.t - me.prevSnap.t > mc.minuteMs / 2)) {
      me.minutes.push(minuteRow(me.minutes.length + 1, me.prevSnap, end)); // 마지막 1분 조각
    }
    const samples = me.samples.filter((s) => s.t >= me.startedAt);
    const result = measureResult(me.kind, { samples, start: me.start, end, minutes: me.minutes, paintW, cmPerPx, driftWindowMs: mc.driftWindowMs, durationMs });
    const p = gallery.participants.get(me.clientId);
    const snap = end || me.start || {};
    const record = {
      v: 1,
      t: t1,
      date: stamp(t1),
      id: me.id,
      kind: me.kind,
      // 정한 시간을 다 채웠는가 = 타이머가 끝냄 (가림은 운영자가 끝내므로 참여가 끝나 버린 것만 false). 결정 보드는 다 채운 것만 쓴다
      complete: me.durationMs ? reason === 'done' : reason !== 'left',
      reason,
      clientId: me.clientId.slice(0, 8),
      deviceName: snap.deviceName ?? p?.input?.deviceName ?? null,
      engine: snap.engine ?? p?.input?.engine ?? null,
      tier: snap.tier ?? gallery.tierOf(p) ?? null,
      posture: snap.posture ?? p?.input?.posture ?? null,
      distanceM: me.distanceM,
      physicalWidthM,
      durationMs,
      enough: samples.length >= mc.minSamples,
      result,
    };
    try { save(record); } catch (e) { console.warn(`[measure] 저장 실패 (${e.message})`); }
    console.log(`[measure] ${MEASURE_LABEL[me.kind]} ${record.engine ?? '?'} ${record.distanceM}m: ${measureText(record)} (표본 ${samples.length}, ${Math.round(durationMs / 1000)}초${record.complete ? '' : ', 덜 채움'})`);
    notify('done', record);
    return { ok: true, record };
  }

  /** 참여자가 나가면 시험을 끝낸다 (기록은 남기되 complete false) */
  function onLeave(clientId) {
    if (run?.clientId === clientId) finish('left');
  }
  /** 그 폰이 다시 붙었을 때 시험 중이면 다시 알려 준다 */
  function onPhoneHello(clientId) {
    if (run?.clientId === clientId && run.started) phoneAsk(clientId, 'testmode', { kind: run.kind, on: true, hz: mc.sendHz }, mc.ackMs);
  }

  function state() {
    if (!run) return { running: null };
    const el = run.started ? now() - run.startedAt : 0;
    const live = run.kind === 'still' && run.samples.length >= 2 ? { rmsPx: r2(rmsJitter(run.samples)) } : null;
    return { running: { id: run.id, kind: run.kind, clientId: run.clientId, started: run.started, elapsedMs: el, durationMs: run.durationMs, n: run.samples.length, distanceM: run.distanceM, live } };
  }

  /** 서버를 닫을 때: 타이머만 멈추고 기록하지 않는다 */
  function dispose() {
    if (!run) return;
    run.timers.forEach((t) => { clearTimeout(t); clearInterval(t); });
    run = null;
  }

  return { start, finish, onPointer, onLeave, onPhoneHello, state, dispose, get running() { return run; } };
}
