// 겹빛의 규칙을 담은 서버 상태. 소켓과 분리되어 있어 단위 테스트가 가능하다.
//
//  - 참여자/대기열 관리 (최대 maxActive명, 1인 sessionMs)
//  - 선 기록: wet(아직 지울 수 있음) → dry(캔버스에 고정)
//  - 밝기 모드 판단 (회복/기본, 히스테리시스)
//  - 한 사람에게 한 색: clientId별로 처음 정해진 색상(hue)을 끝까지 쓴다
//  - 측정 (P0-2): 손 → 서버 지연, 참여 1회 입력 기록(inputlog), 과녁 테스트
//  - 겨누기 입력 (P1): 입력 엔진(aim·gyro·touch) 선택, 보정 중 표시(calib), 내 커서 찾기(pulse), 입력 정보(inputinfo)
//
// 바깥으로 나가는 알림은 모두 emit(type, payload, clientId?) 하나로 보낸다.
import { lchToHex } from '../public/shared/color.js';
import { paletteLightness, COLOR_V } from '../public/shared/palette.js';
import { LAYOUT_VERSION } from './layout.js';
import { createRing, summarize } from '../public/shared/latency.js';
import { cleanDeviceName } from '../public/shared/devicetest.js';
import { createOverlapGrid } from './overlap.js';
import { cleanProfile } from '../public/shared/profile.js';
import { zoomedWidth, zoomedEraser, ZOOM_MAX } from '../public/shared/zoomwidth.js';

const round4 = (v) => Math.round(v * 10000) / 10000;
const clamp01 = (v) => Math.min(1, Math.max(0, Number(v) || 0));
const normHue = (h) => ((Number(h) % 360) + 360) % 360;
const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;
const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** 입력 방식 이름 = pointer.src = 엔진 이름 */
const SRC_LIST = ['aim', 'gyro', 'touch', 'cam', 'fused'];
const SRC = new Set(SRC_LIST);
// fused(P3)는 쓴 사람에게만 생긴다: 카메라를 안 쓰면 입력 기록이 P2와 같다
const srcCounts = () => ({ aim: 0, touch: 0, gyro: 0, cam: 0 });
/** 기기 등급 (P3 AH): 엔진 → 등급 (public/phone/capability.js와 같다) */
const TIERS = ['T1', 'T2', 'T3', 'T4'];
const TIER_OF = { fused: 'T1', cam: 'T2', gyro: 'T3', aim: 'T3', touch: 'T4' };
/** 융합 조준 상태 (P3 AG) */
const AIM_STATES = ['SEARCH', 'LOCKED', 'COAST', 'HOLD', 'FALLBACK'];
const STATE_KEYS = ['locked', 'coast', 'hold', 'fallback', 'search'];
/** 운영자가 고를 수 있는 기본 엔진 (P3): 입력 방식 + 'auto'(폰마다 기기 등급 판단). cam·fused·auto는 camMode auto일 때만 */
const ENGINE_CHOICES = new Set(['aim', 'gyro', 'touch', 'cam', 'fused', 'auto']);
const NEEDS_CAM = new Set(['cam', 'fused', 'auto']);
/** 범위 안의 유한한 수면 그 값, 아니면 null */
const numIn = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
const intIn = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const strMax = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
/** 폰이 알려 준 카메라 엔진 수치 (P2 AA). 이름·범위가 맞는 값만 */
function camStats(c) {
  if (!c || typeof c !== 'object') return null;
  return {
    procShort: intIn(c.procShort, 0, 4096),
    procAuto: typeof c.procAuto === 'boolean' ? c.procAuto : null, // P3 AD-2: 처리 해상도 자동 조절을 썼는가
    procChanges: intIn(c.procChanges, 0, 1e6) ?? 0, // P3 AD-2: 자동 조절로 바꾼 횟수
    worker: typeof c.worker === 'boolean' ? c.worker : null,
    lens: strMax(c.lens, 60),
    msMedian: numIn(c.msMedian, 0, 1e5),
    msP90: numIn(c.msP90, 0, 1e5),
    fps: numIn(c.fps, 0, 1000),
    okRatio: numIn(c.okRatio, 0, 1),
    rmsMedian: numIn(c.rmsMedian, 0, 1e4),
    maxMarkerPxMedian: numIn(c.maxMarkerPxMedian, 0, 1e4),
    lagMs: numIn(c.lagMs, 0, 1e5),
    lost: intIn(c.lost, 0, 1e6) ?? 0,
  };
}

/** 상태별 ms { locked, coast, hold, fallback, search } */
function stateMsOf(o) {
  if (!o || typeof o !== 'object') return null;
  return Object.fromEntries(STATE_KEYS.map((k) => [k, numIn(o[k], 0, 1e9) == null ? 0 : Math.round(o[k])]));
}
const kPair = (k) => (k && typeof k === 'object' && numIn(k.kx, 0, 1e7) != null && numIn(k.ky, 0, 1e7) != null ? { kx: Math.round(k.kx), ky: Math.round(k.ky) } : null);
/** 폰이 알려 준 융합 수치 (P3 AG·AI). 이름·범위가 맞는 값만 (영상 없음) */
function fusionStats(f) {
  if (!f || typeof f !== 'object') return null;
  return {
    stateMs: stateMsOf(f.stateMs), // 상태별 시간
    drawMs: stateMsOf(f.drawMs), // 그리는 동안 상태별 시간
    lockRatio: numIn(f.lockRatio, 0, 1), // 그리기 시간 중 LOCKED + COAST
    relocks: intIn(f.relocks, 0, 1e6) ?? 0,
    recenters: intIn(f.recenters, 0, 1e6) ?? 0,
    results: intIn(f.results, 0, 1e8) ?? 0,
    accepted: intIn(f.accepted, 0, 1e8) ?? 0,
    outliers: intIn(f.outliers, 0, 1e8) ?? 0,
    lagMs: numIn(f.lagMs, 0, 5000),
    lagSource: f.lagSource === 'capture' || f.lagSource === 'estimated' ? f.lagSource : null,
    lagCapture: numIn(f.lagCapture, 0, 5000),
    lagEstimated: numIn(f.lagEstimated, 0, 5000),
    kInit: kPair(f.kInit),
    kFinal: kPair(f.kFinal),
    camHzActual: numIn(f.camHzActual, 0, 1000),
    fovDeg: numIn(f.fovDeg, 1, 179),
    wallAnchored: typeof f.wallAnchored === 'boolean' ? f.wallAnchored : null,
    reanchors: intIn(f.reanchors, 0, 1e6) ?? 0,
  };
}

/** 관객 흐름 시간 (개선안 L): 페이지를 연 뒤 각 단계까지 걸린 ms. 드라이 리허설에서 '어디서 망설이는지' 본다 */
const FUNNEL_KEYS = ['faceMs', 'colorMs', 'joinMs', 'drawMs', 'firstStrokeMs', 'touchSwitches', 'faceRetries'];
function funnelStats(f) {
  if (!f || typeof f !== 'object') return null;
  const out = {};
  for (const k of FUNNEL_KEYS) {
    const v = numIn(f[k], 0, 1e8);
    if (v != null) out[k] = Math.round(v);
  }
  return Object.keys(out).length ? out : null;
}

export class Gallery {
  constructor(cfg, { now = Date.now, emit = () => {}, random = Math.random } = {}) {
    this.cfg = cfg;
    this.now = now;
    this.emit = emit;
    this.random = random;

    this.participants = new Map(); // clientId → participant
    this.queue = []; // [{ clientId, hue, family, source, connected, disconnectedAt }]
    this.recent = new Map(); // clientId → { clientId, color, strokeCount, lastSeen } (운영자 화면용)
    // clientId → { hue, family, source, firstAt }. 처음 참여할 때 정해지고 바뀌지 않는다.
    // 캔버스와 별개이므로 운영자 '캔버스 초기화'에도 지우지 않는다.
    // 3차 피드백: name·cc(직접 적은 이름·국적), nameHidden(운영자가 숨김), lastAt(마지막으로 그린 시각, 명단 순서)도 여기에
    this.colors = new Map();
    this.colorsVersion = 0; // 색·이름 기록이 바뀔 때마다 +1 (app.js가 곧 저장하려고)

    this.mode = 'basic';
    this.brightness = null;
    this.brightnessLog = []; // [{ t, value, mode }]
    this.seq = 0;
    // 지연 측정 (P0-2)
    this.lat = { buffer: 600, maxMs: 5000, staleMs: 15000, ...cfg.latency };
    this.displayLatency = new Map(); // 표시 화면 소켓 id → { p50, p95, n, at }
    this.clients = new Map(); // clientId → { ua, lang } (hello에서 받음, inputlog용)
    // 과녁 테스트
    this.tt = { diameterM: 0.2, minStrokeMs: 300, removeAfterMs: 500, keep: 10000, ...cfg.targetTest };
    this.target = null; // { id, x, y, d } 그림 영역 px. null = 꺼짐
    this.targetSeq = 0;
    this.targetResults = []; // 운영자가 '결과 초기화'하기 전까지의 시도 (파일에는 모두 남음)
    this.targetDistanceM = numIn(this.tt.distanceM, 0.1, 100) ?? 3; // 운영자 화면 '측정 거리(m)'. 시도마다 기록
    this.targetMoved = false; // P4 AO: 운영자 '옆으로 1m 이동 후' 체크. 켠 동안 시작한 시도에 moved: true
    this.pointerTap = null; // P4 AO: 측정 시험이 좌표를 받아 보는 곳 (clientId, {x, y, down}) — server/measure.js
    // 카메라 모드 (P2): 'off' | 'auto'. auto면 표시 화면이 표식을 띄우고 cam 엔진을 고를 수 있다.
    this.camMode = cfg.camMode === 'auto' ? 'auto' : 'off';
    // 입력 엔진 (P1): 폰이 새로 참여할 때 쓰는 기본 엔진. 운영자 토글로 바뀐다 (그리는 중인 사람에겐 적용하지 않음).
    // cam(P2)·fused·auto(P3)는 camMode가 auto일 때만. 아니면 카메라 없는 기본 엔진(engineFallback: 환경변수·기본값)으로 내려간다.
    this.engineFallback = ENGINE_CHOICES.has(cfg.engineFallback) && !NEEDS_CAM.has(cfg.engineFallback) ? cfg.engineFallback : 'aim';
    this.aimEngine = ENGINE_CHOICES.has(cfg.aimEngine) ? cfg.aimEngine : 'aim';
    this.engineDemoted = null; // camMode off라 카메라 엔진 대신 쓰는 중이면 그 엔진 (시작 안내용)
    if (NEEDS_CAM.has(this.aimEngine) && this.camMode !== 'auto') { this.engineDemoted = this.aimEngine; this.aimEngine = this.engineFallback; }
    this.lastNonCamEngine = NEEDS_CAM.has(this.aimEngine) ? this.engineFallback : this.aimEngine; // 카메라를 끄면 돌아갈 엔진
    // 보정 점 9개 (P2 X-4): 녹화 시험용. 운영자 토글 (저장하지 않음, 서버를 켜면 꺼짐)
    this.calibDotsOn = false;
    // P5 AY-2 비상 스위치 '새 참여 멈춤': 그리는 사람·이미 줄 선 사람은 그대로, 새 참여·새 줄서기만 받지 않는다
    this.joinPaused = false;
    this.pulseCfg = { minIntervalMs: 2000, ...cfg.pulse };
    // 조준 상태 요약 (P3 AI-2): 폰 한 대당 aimstateMs(1초)에 1번만 받는다
    this.aimStateMinMs = cfg.fusion?.aimstateMs ?? 1000;
    // P5 AU-3: 마른 획 번호 n (마른 순서, 1부터, 줄지 않음). 메모리에는 마지막 구운 층 뒤의 마른 획만 둔다 (server/canvas.js)
    this.head = 0; // 마지막으로 매긴 번호
    this.dryTotal = 0; // 지금 캔버스의 마른 획 수 (메모리 밖·지운 것 포함 계산은 canvas.js가 알려 줌)
    this.wetVersion = 0; // 젖은 획이 바뀔 때마다 +1 (wet.json을 바뀌었을 때만 쓰려고)
    // 개선안: 겹침 감지 (다른 사람 선과 겹친 순간 → 표시 화면 빛·폰 알림·참여 요약). 그림에는 영향 없음
    this.ov = { cellPx: 12, keep: 4, minIntervalMs: 700, minDistPx: 90, maxPartners: 24, ...cfg.overlap };
    this.overlapGrid = createOverlapGrid({ W: cfg.canvasW, H: cfg.canvasH, cell: this.ov.cellPx, keep: this.ov.keep });
    this.visitorSeq = 0; // 관객 번호 (No.1, No.2 …): 처음 색을 받을 때 하나씩. 색과 함께 저장되어 다시 와도 같은 번호
    this.overlapTotal = 0; // 서버를 켠 뒤 겹침 횟수 (운영자·표시 화면 요약)
    this.clearCanvas(false);
  }

  // ───────────────────────── 캔버스 ─────────────────────────

  clearCanvas(notify = true) {
    this.strokes = new Map();
    this.dryOrder = [];
    this.wetOrder = [];
    this.testStrokes = new Map(); // 선 id → { clientId, src, startedAt, endedAt, target } (과녁 테스트 시험 획)
    this.pendingRemove = []; // [{ id, at }] 놓은 뒤 지울 시험 획
    for (const p of this.participants.values()) p.current = null;
    this.dryTotal = 0;
    this.wetVersion++;
    this.overlapGrid?.clear();
    if (!notify) return;
    this.emit('canvas:full', this.canvasState());
    // 그림이 모두 없어졌으니 '누가 그렸는지' 명단도 비운다 (이름·색 기록은 그대로). 그리던 폰의 패드도 비운다
    for (const c of this.colors.values()) if (c.lastAt) c.lastAt = 0;
    for (const p of this.participants.values()) { p.drew = false; this.emit('own:remove', { all: true, left: 0 }, p.clientId); }
    this.colorsVersion++;
    this.emit('roster', null);
  }

  /**
   * P5 AU-3: 서버를 켤 때 canvas.js가 읽은 것 (마지막 구운 층 뒤 마른 획만). 마른 획 수·마지막 번호는 기록 전체 기준.
   * @param {{ tail: object[], colors?: any[], mode?: string, head: number, dryTotal: number }} d
   */
  loadTail({ tail = [], colors = [], mode, head = 0, dryTotal = null } = {}) {
    this.clearCanvas(false);
    for (const s of tail) {
      this.strokes.set(s.id, { ...s, dry: true });
      this.dryOrder.push(s.id);
      this.touchRecent(s.clientId, s.color, 1);
    }
    this.head = Math.max(head, tail.at(-1)?.n ?? 0);
    this.dryTotal = dryTotal ?? tail.length;
    if (mode === 'recovery' || mode === 'basic') this.mode = mode;
    for (const entry of colors) {
      const [clientId, c] = Array.isArray(entry) ? entry : [];
      if (typeof clientId === 'string' && c && Number.isFinite(c.hue)) this.colors.set(clientId, c);
    }
    this.afterLoad();
  }

  /** 불러온 뒤: 관객 번호를 이어 매기고, 메모리의 마른 획으로 겹침 칸을 다시 채운다 */
  afterLoad() {
    for (const c of this.colors.values()) if (Number.isInteger(c.no) && c.no > this.visitorSeq) this.visitorSeq = c.no;
    this.overlapGrid.clear();
    for (const id of this.dryOrder) {
      const s = this.strokes.get(id);
      if (!s?.points?.length || !s.clientId) continue;
      const no = this.colors.get(s.clientId)?.no ?? null;
      for (let i = 0; i < s.points.length; i++) this.markOverlap(null, s, s.points[Math.max(0, i - 1)], s.points[i], no);
    }
  }

  /** 메모리의 마른 획 중 번호 from..to (번호 순) */
  dryRange(from, to) {
    const out = [];
    for (const id of this.dryOrder) {
      const s = this.strokes.get(id);
      if (!s || s.n == null) continue;
      if (s.n > to) break;
      if (s.n >= from) out.push(s);
    }
    return out;
  }

  /** 구운 층이 생겼다: 번호 n까지의 마른 획은 메모리에서 뺀다 (기록 파일·구운 층에 있음) */
  dropDryUpTo(n) {
    let k = 0;
    while (k < this.dryOrder.length && (this.strokes.get(this.dryOrder[k])?.n ?? Infinity) <= n) this.strokes.delete(this.dryOrder[k++]);
    if (k) this.dryOrder = this.dryOrder.slice(k);
    return k;
  }

  /** 그리는 중인(젖은) 획, 시험 획 뺌 (wet.json) */
  wetStrokes() {
    return this.wetOrder.map((id) => this.strokes.get(id)).filter((s) => s && !s.test);
  }

  canvasState() {
    const pick = (ids) => ids.map((id) => this.strokes.get(id)).filter(Boolean);
    return { w: this.cfg.canvasW, h: this.cfg.canvasH, dry: pick(this.dryOrder), wet: pick(this.wetOrder) };
  }

  serialize() {
    // 재시작 시 젖은 선은 모두 고정된 선으로 복구한다. 과녁 테스트 시험 획은 저장하지 않는다.
    const ids = [...this.dryOrder, ...this.wetOrder].filter((id) => !this.strokes.get(id)?.test);
    return {
      version: 2, // 2: colors 추가
      layoutVersion: LAYOUT_VERSION, // 선 좌표의 기준 (2 = 그림 영역 1920×800)
      savedAt: new Date(this.now()).toISOString(),
      mode: this.mode,
      strokes: ids.map((id) => ({ ...this.strokes.get(id), dry: true })),
      colors: [...this.colors],
    };
  }

  load(data) {
    this.clearCanvas(false);
    for (const s of data?.strokes || []) {
      this.strokes.set(s.id, { ...s, dry: true, n: ++this.head });
      this.dryOrder.push(s.id);
      this.touchRecent(s.clientId, s.color, 1);
    }
    this.dryTotal = this.dryOrder.length;
    if (data?.mode === 'recovery' || data?.mode === 'basic') this.mode = data.mode;
    // version 1 파일에는 colors가 없다 → 지금 목록을 그대로 둔다.
    if (Array.isArray(data?.colors)) {
      for (const entry of data.colors) {
        const [clientId, c] = Array.isArray(entry) ? entry : [];
        if (typeof clientId === 'string' && c && Number.isFinite(c.hue)) this.colors.set(clientId, c);
      }
    }
    this.afterLoad();
  }

  // ───────────────────────── 참여 ─────────────────────────

  statusOf(clientId) {
    const p = this.participants.get(clientId);
    if (p) {
      return {
        state: 'active',
        color: p.color,
        hue: p.hue,
        family: p.family,
        L: p.L,
        artist: p.artist,
        remainingMs: p.endsAt ? Math.max(0, p.endsAt - this.now()) : null,
        no: p.no, // 개선안: 관객 번호 (표시 화면 커서 이름표와 같은 번호)
        overlaps: p.overlaps, // 개선안: 지금까지 다른 사람 선과 겹친 횟수 (새로고침해도 이어서 보이게)
        partners: p.partners.size,
        undoable: this.undoableOf(clientId), // 개선안: 되돌릴 수 있는 내 획 수 (새로고침해도 되돌리기 버튼이 맞게)
      };
    }
    // 대기·idle이어도 이미 정해진 색이 있으면 알려 준다 (폰은 서버 값을 기준으로 맞춘다).
    const c = this.colors.get(clientId);
    const color = c ? { hue: c.hue, family: c.family, ...(Number.isInteger(c.no) && { no: c.no }), ...(Number.isFinite(c.L) && { L: c.L }) } : {};
    const qi = this.queue.findIndex((q) => q.clientId === clientId);
    if (qi >= 0) return { state: 'queued', position: qi + 1, queueLength: this.queue.length, ...color };
    // P5 AY-2: 새 참여를 멈췄으면 paused (폰은 '잠시 참여를 멈췄어요' 한 줄). 멈추지 않았으면 P4와 같은 모양
    return { state: 'idle', ...color, ...(this.joinPaused && { paused: true }) };
  }

  /** P5 AY-2 비상 스위치: 새 참여 멈춤. 바뀌면 'joinPaused' 알림 (폰). @returns 바뀌었는가 */
  setJoinPaused(on) {
    on = !!on;
    if (on === this.joinPaused) return false;
    this.joinPaused = on;
    this.emit('joinPaused', { paused: on });
    this.emitState();
    return true;
  }

  /** 이 사람의 색. 처음이면 msg로 정해 저장하고, 이미 있으면 msg를 무시한다. 거절하면 { error }. */
  colorFor(clientId, { hue, family, source, debugToken, v } = {}) {
    const saved = this.colors.get(clientId);
    if (saved) {
      // 개선안(2차 피드백 1): 예전 얼굴 색 방식(청색 쏠림 버그)으로 정해진 색은 새 방식 얼굴 색이 오면 한 번만 바꾼다.
      // 관객 번호·처음 온 시각은 그대로, 밝기는 새 색상으로 다시 정함. 그 뒤로는 다시 바뀌지 않는다 (같은 기기 = 같은 색)
      if (saved.source === 'face' && saved.v !== COLOR_V && source === 'face' && Number(v) === COLOR_V && hue !== '' && Number.isFinite(Number(hue))) {
        Object.assign(saved, { hue: normHue(hue), family: null, v: COLOR_V });
        delete saved.L;
      }
      return saved;
    }
    // 색상 직접 지정(테스트·시연용)은 운영자가 정한 디버그 토큰이 있을 때만
    if (source === 'test' && !(this.cfg.debugToken && debugToken === this.cfg.debugToken)) return { error: 'debug-only' };
    // 한 번 저장하면 바뀌지 않으므로 잘못된 값은 저장하지 않는다.
    if (hue == null || hue === '' || !Number.isFinite(Number(hue))) return { error: 'bad-hue' };
    const color = {
      hue: normHue(hue),
      family: family === 'warm' || family === 'cool' ? family : null,
      source: typeof source === 'string' ? source.slice(0, 16) : null,
      firstAt: this.now(),
      no: ++this.visitorSeq, // 개선안: 관객 번호. 색처럼 한 번 정해지면 바뀌지 않는다
      ...(Number(v) === COLOR_V && { v: COLOR_V }),
    };
    this.colors.set(clientId, color);
    this.colorsVersion++;
    return color;
  }

  /**
   * 3차 피드백: 관객이 적은 이름·국적 { name, country }를 색 기록에 적는다 (빈 값이면 지움: '이름 없이').
   * 운영자가 숨긴 사람(nameHidden)은 이름을 다시 적어도 숨긴 채로 둔다. @returns 바뀌었는가
   */
  setProfile(clientId, profile) {
    const c = this.colors.get(clientId);
    if (!c || !profile || typeof profile !== 'object') return false;
    const { name, cc } = cleanProfile(profile);
    if ((c.name ?? null) === name && (c.cc ?? null) === cc) return false;
    if (name) c.name = name; else delete c.name;
    if (cc) c.cc = cc; else delete c.cc;
    this.colorsVersion++;
    this.emit('roster', null);
    return true;
  }

  /** 운영자: 알맞지 않은 이름을 큰 화면에서 숨긴다 (No.번호로 보임) / 다시 보인다 */
  setNameHidden(clientId, on) {
    const c = this.colors.get(clientId);
    if (!c || !!c.nameHidden === !!on) return false;
    if (on) c.nameHidden = true; else delete c.nameHidden;
    this.colorsVersion++;
    this.emit('roster', null);
    this.emitState();
    return true;
  }

  /**
   * 큰 화면 위 띠의 명단: 지금 그리는 사람 + 캔버스에 그림을 남긴 사람, 최근 순으로 roster.max명까지.
   * { id(앞 8자), no, name|null, cc|null, color, on: 지금 그리는 중 }
   */
  roster() {
    const rows = [];
    for (const [clientId, c] of this.colors) {
      const p = this.participants.get(clientId);
      if (!p && !c.lastAt) continue;
      rows.push({ clientId, c, p, at: p ? p.joinedAt : c.lastAt });
    }
    rows.sort((a, b) => !!b.p - !!a.p || b.at - a.at);
    return rows.slice(0, this.cfg.roster?.max ?? 150).map(({ clientId, c, p }) => ({
      id: clientId.slice(0, 8), no: c.no ?? null, name: (!c.nameHidden && c.name) || null, cc: c.cc ?? null,
      color: p?.color ?? lchToHex(Number.isFinite(c.L) ? c.L : paletteLightness(c.hue, this.cfg.lightnessBasic), c.hue, this.cfg.maxChroma),
      on: !!p,
    }));
  }

  join(clientId, msg = {}) {
    if (!clientId) return { state: 'idle' };
    const color = this.colorFor(clientId, msg || {});
    if (color.error) return { state: 'idle', error: color.error };
    this.setProfile(clientId, msg?.profile);
    const { hue, family, source } = color;
    if (this.participants.has(clientId)) return this.statusOf(clientId);
    const existing = this.queue.find((q) => q.clientId === clientId);
    if (existing) {
      Object.assign(existing, { hue, family, source, connected: true, disconnectedAt: null });
      return this.statusOf(clientId);
    }
    if (this.joinPaused) return this.statusOf(clientId); // { state: 'idle', paused: true } (색은 정해 둠)
    const entry = { clientId, hue, family, source, connected: true, disconnectedAt: null };
    if (this.participants.size < this.cfg.maxActive) this.activate(entry);
    else this.queue.push(entry);
    this.emitQueueStatus();
    this.emitState();
    return this.statusOf(clientId);
  }

  /**
   * 명도(L). 개선안(2차 피드백 '같은 기기면 늘 같은 색'): 예전에는 참여할 때마다 범위 안에서 무작위로 골라
   * 같은 사람도 참여마다 밝기가 달랐다. 이제는 처음 참여할 때 한 번 정해 색 기록(colors)에 같이 저장한다.
   * 처음 값은 그때 캔버스 상태(기본/회복)의 범위 안에서 팔레트 색마다 정한 위치 (palette.js) → 같은 얼굴이면 같은 밝기.
   */
  lightnessFor(clientId, hue) {
    const c = this.colors.get(clientId);
    if (c && Number.isFinite(c.L)) return c.L;
    const L = paletteLightness(hue, this.mode === 'recovery' ? this.cfg.lightnessRecovery : this.cfg.lightnessBasic);
    if (c) c.L = L;
    return L;
  }

  /** 관객 번호 (예전 색 기록에는 번호가 없으므로 처음 참여할 때 매김) */
  numberOf(clientId) {
    const c = this.colors.get(clientId);
    if (!c) return null;
    if (!Number.isInteger(c.no)) c.no = ++this.visitorSeq;
    return c.no;
  }

  activate(entry) {
    const L = this.lightnessFor(entry.clientId, entry.hue);
    const now = this.now();
    const p = {
      no: this.numberOf(entry.clientId),
      // 개선안: 겹침 기록. partners = 겹친 사람 clientId → { color, no } (지난 관객의 마른 선 포함)
      overlaps: 0,
      partners: new Map(),
      firstOverlapAt: null,
      lastOverlap: null, // { at, x, y } 같은 자리에서 알림이 쏟아지지 않게
      firstStrokeAt: null,
      clientId: entry.clientId,
      hue: entry.hue,
      family: entry.family,
      source: entry.source,
      L,
      color: lchToHex(L, entry.hue, this.cfg.maxChroma),
      modeAtJoin: this.mode,
      joinedAt: now,
      endsAt: now + this.cfg.sessionMs,
      artist: false,
      connected: entry.connected !== false,
      disconnectedAt: entry.disconnectedAt ?? null,
      current: null, // 지금 그리고 있는 선 id
      cursor: null,
      // 측정용 (P0-2): 손 → 서버 지연(ms) 최근 값, 받은 좌표 수, 입력 방식별 좌표 수
      latency: createRing(this.lat.buffer),
      pointers: 0,
      src: srcCounts(),
      qSum: 0, // pointer.q 합과 개수 (inputlog qMean)
      qN: 0,
      // P1: 보정 단계(0 왼쪽 위, 1 오른쪽 아래, 2 가운데, null = 보정 중 아님), 마지막 pulse 시각, 폰이 알려 준 입력 정보
      calibStep: null,
      lastPulseAt: -Infinity,
      input: null,
      inputAt: null, // 마지막 inputinfo 시각
      aim: null, // P3: 조준 상태 요약 { tier, state, lockRatio, at } (aimstate)
      strokeK: null, strokeId: null, // 마지막에 시작한 획의 폰 쪽 번호와 서버 번호 (폰이 자기 패드의 획과 짝짓는다)
      drew: false, // 이번 참여에서 획을 그었나 (명단의 lastAt)
      lastAtBefore: this.colors.get(entry.clientId)?.lastAt ?? 0,
    };
    this.participants.set(p.clientId, p);
    this.emit('roster', null);
    this.touchRecent(p.clientId, p.color, 0);
    this.emit('status', this.statusOf(p.clientId), p.clientId);
    return p;
  }

  leaveQueue(clientId) {
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => q.clientId !== clientId);
    if (this.queue.length !== before) {
      this.emit('status', this.statusOf(clientId), clientId);
      this.emitQueueStatus();
      this.emitState();
    }
  }

  /** 완료 / 시간 종료 / 운영자 종료: 그 사람의 젖은 선을 캔버스에 고정한다. */
  finish(clientId, reason = 'finished') {
    const p = this.participants.get(clientId);
    if (!p) return [];
    this.endStroke(p); // 누르고 있던 시험 획도 놓은 것으로 판정
    if (p.calibStep != null) this.setCalib(clientId, null); // 표시 화면의 보정 링을 지운다
    const mine = this.wetOrder.filter((id) => this.strokes.get(id)?.clientId === clientId);
    // 과녁 테스트 시험 획은 고정하지 않고 바로 지운다
    const ids = mine.filter((id) => !this.strokes.get(id).test);
    this.removeStrokes(mine.filter((id) => this.strokes.get(id).test));
    if (ids.length) {
      this.wetOrder = this.wetOrder.filter((id) => !ids.includes(id));
      const t = this.now();
      const ns = [];
      for (const id of ids) {
        const st = this.strokes.get(id);
        st.dry = true;
        st.n = ++this.head; // P5 AU-3: 마른 순서 번호 → 기록 파일 한 줄 (server/canvas.js)
        st.t = t;
        ns.push(st.n);
        this.dryOrder.push(id);
      }
      this.dryTotal += ids.length;
      this.wetVersion++;
      // ns·strokes는 P5 추가 (표시 화면은 ids·ns만 받는다. strokes는 서버가 기록 파일에 덧붙일 때 씀)
      this.emit('strokes:commit', { ids, ns, strokes: ids.map((id) => this.strokes.get(id)) });
    }
    this.emit('inputlog', this.inputLogRecord(p, reason, ids.length), clientId);
    this.participants.delete(clientId);
    // 명단: 이번에 남긴 선이 없으면(모두 되돌림·지움) 참여 전 상태로
    const c = this.colors.get(clientId), now = this.now();
    if (c && p.drew) c.lastAt = ids.length ? now : p.lastAtBefore;
    this.colorsVersion++;
    this.emit('roster', null);
    this.emit('ended', { reason, strokeCount: ids.length, summary: this.summaryOf(p, ids.length) }, clientId);
    // 개선안: 표시 화면에 '이 사람의 선이 캔버스에 남았다' 연출 (선 id·번호·색만)
    if (ids.length) this.emit('signature', { id: clientId.slice(0, 8), no: p.no, color: p.color, ids, overlaps: p.overlaps, partners: p.partners.size });
    this.emit('status', this.statusOf(clientId), clientId);
    this.promote();
    this.emitState();
    return ids;
  }

  promote() {
    while (this.participants.size < this.cfg.maxActive && this.queue.length) {
      this.activate(this.queue.shift());
    }
    this.emitQueueStatus();
  }

  emitQueueStatus() {
    this.queue.forEach((q) => this.emit('status', this.statusOf(q.clientId), q.clientId));
  }

  setConnected(clientId, connected) {
    const t = connected ? null : this.now();
    const p = this.participants.get(clientId);
    if (p) Object.assign(p, { connected, disconnectedAt: t });
    if (p && !connected) {
      this.endStroke(p);
      p.current = null;
      if (p.calibStep != null) this.setCalib(clientId, null); // 다시 붙으면 폰이 보정 단계를 다시 알린다
    }
    const q = this.queue.find((e) => e.clientId === clientId);
    if (q) Object.assign(q, { connected, disconnectedAt: t });
  }

  setArtist(clientId, on) {
    const p = this.participants.get(clientId);
    if (!p) return;
    p.artist = !!on;
    p.endsAt = on ? null : this.now() + this.cfg.sessionMs;
    this.emit('status', this.statusOf(clientId), clientId);
    this.emitState();
  }

  /** 1초마다 호출: 시간 초과·연결 끊김 정리 */
  tick() {
    const now = this.now();
    for (const p of [...this.participants.values()]) {
      if (p.endsAt && now >= p.endsAt) this.finish(p.clientId, 'timeout');
      else if (!p.connected && now - p.disconnectedAt > this.cfg.graceMs) this.finish(p.clientId, 'disconnect');
    }
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => q.connected || now - q.disconnectedAt <= this.cfg.graceMs);
    if (this.queue.length !== before) {
      this.emitQueueStatus();
      this.emitState();
    }
  }

  // ───────────────────────── 그리기 ─────────────────────────

  pointer(clientId, msg = {}) {
    const p = this.participants.get(clientId);
    if (!p) return;
    p.pointers++;
    if (SRC.has(msg.src)) p.src[msg.src] = (p.src[msg.src] || 0) + 1;
    const q = numIn(msg.q, 0, 1);
    if (q != null) { p.qSum += q; p.qN++; }
    const t = this.recordLatency(p, msg.t);
    const tag = t == null ? {} : { t }; // 표시 화면이 손 → 화면 지연을 잴 수 있게 그대로 넘긴다
    const x = clamp01(msg.x), y = clamp01(msg.y);
    const down = !!msg.down;
    this.pointerTap?.(clientId, { x, y, down });
    const tool = msg.tool === 'eraser' ? 'eraser' : 'pen';
    const style = this.cfg.styles.includes(msg.style) ? msg.style : this.cfg.styles[0];
    // 3차 피드백: 터치 패드를 확대해 그리면(z > 1) 선·지우개가 그만큼 가늘어진다 (zoomwidth.js). 확대하지 않으면 예전 그대로
    const z = numIn(msg.z, 1, ZOOM_MAX) ?? 1;
    const width = zoomedWidth(this.cfg.widths[msg.width] || this.cfg.widths.m, z);
    const eraserR = zoomedEraser(this.cfg.eraserRadiusPx, z);
    // t = 보낸 쪽 시각 (P1): 표시 화면이 커서를 이 시각 기준으로 보간한다. 받아들인 t만 싣는다.
    p.cursor = { x: round4(x), y: round4(y), down, tool, width, ...(tool === 'eraser' && z > 1 && { er: eraserR }), ...tag };

    if (tool === 'eraser' || !down) {
      this.endStroke(p);
      p.current = null;
      if (tool === 'eraser' && down) this.eraseAt(clientId, x, y, eraserR);
      return;
    }

    const pt = [round4(x), round4(y)];
    let cur = p.current && this.strokes.get(p.current);
    // k = 폰이 획마다 매긴 번호. 번호가 바뀌었으면 뗌 신호를 못 받았어도 새 획이다 (두 획이 직선으로 이어지지 않게)
    const k = intIn(msg.k, 0, Number.MAX_SAFE_INTEGER);
    if (cur && k != null && p.strokeK != null && k !== p.strokeK) {
      this.endStroke(p);
      p.current = null;
      cur = null;
    }
    if (!cur) {
      const id = `s${this.now().toString(36)}${(this.seq++).toString(36)}`;
      const stroke = { id, clientId, color: p.color, style, width, points: [pt], dry: false };
      if (this.target) {
        // 과녁 테스트 중: 시험 획. 판정은 시작할 때의 과녁 기준 (그 사이 다른 사람 시도로 과녁이 옮겨 가도)
        // 측정 거리·엔진도 시작할 때 값으로 기록한다.
        stroke.test = true;
        this.testStrokes.set(id, {
          clientId,
          src: SRC.has(msg.src) ? msg.src : null,
          engine: p.input?.engine ?? null,
          distanceM: this.targetDistanceM,
          moved: this.targetMoved, // P4 AO: 옆으로 1m 이동 후 시험
          tier: this.tierOf(p),
          deviceName: p.input?.deviceName ?? null,
          posture: p.input?.posture ?? null, // P5 AT-2: 쥐는 자세 (결정 보드 gyro·top/back)
          startedAt: this.now(),
          endedAt: null,
          target: { ...this.target },
        });
      }
      this.strokes.set(id, stroke);
      this.wetOrder.push(id);
      this.wetVersion++;
      p.current = id;
      p.strokeK = k;
      p.strokeId = id;
      if (k != null) this.emit('own:start', { id, k }, clientId); // 그 사람 폰에: 패드의 k번 획 = 서버의 이 획
      if (!p.drew && !stroke.test) {
        p.drew = true;
        const c = this.colors.get(clientId);
        if (c) c.lastAt = this.now();
      }
      this.touchRecent(clientId, p.color, stroke.test ? 0 : 1); // 시험 획은 곧 지워지므로 선 수에 넣지 않는다
      this.emit('stroke:start', { ...stroke, ...tag });
      if (!stroke.test) {
        p.firstStrokeAt ??= this.now();
        this.markOverlap(p, stroke, pt, pt, p.no);
      }
      return;
    }
    const last = cur.points[cur.points.length - 1];
    const dx = (pt[0] - last[0]) * this.cfg.canvasW, dy = (pt[1] - last[1]) * this.cfg.canvasH;
    if (dx * dx + dy * dy < (this.cfg.minPointDistPx / z) ** 2) return; // 확대해 그리면 더 촘촘한 점도 받는다
    cur.points.push(pt);
    this.wetVersion++;
    this.emit('stroke:point', { id: cur.id, p: pt, ...tag });
    if (!cur.test) this.markOverlap(p, cur, last, pt, p.no);
  }

  /**
   * 개선안: 선분 a→b(0~1)를 겹침 칸에 칠하고, 다른 사람 선과 겹쳤으면 알린다.
   * p = 지금 그리는 참여자 (불러올 때는 null: 칸만 채움).
   * 알림 'overlap' { x, y (0~1), a: {id, no, color}, b: {id, no, color}, to: [clientId…] } — 같은 사람이 같은 자리에서
   * minIntervalMs 안에 또 겹치면 기록만 하고 알리지 않는다 (minDistPx 넘게 떨어진 새 자리면 바로 알림).
   */
  markOverlap(p, stroke, a, b, no) {
    const W = this.cfg.canvasW, H = this.cfg.canvasH;
    const hits = this.overlapGrid.mark(stroke.clientId, stroke.color, no, a[0] * W, a[1] * H, b[0] * W, b[1] * H, (stroke.width || 18) / 2);
    if (!p || !hits.length) return;
    const now = this.now();
    for (const h of hits) {
      const known = p.partners.has(h.owner);
      if (!known && p.partners.size < this.ov.maxPartners) p.partners.set(h.owner, { color: h.color, no: h.no });
      // 함께 그린 사람은 알림 간격과 상관없이 양쪽에 다 적는다 (한 선분이 두 사람과 동시에 겹쳐도 둘 다 남게)
      const other = this.participants.get(h.owner);
      if (other && !other.partners.has(p.clientId) && other.partners.size < this.ov.maxPartners) other.partners.set(p.clientId, { color: p.color, no: p.no });
      const last = p.lastOverlap;
      const near = last && Math.hypot(h.x - last.x, h.y - last.y) < this.ov.minDistPx;
      if (known && last && now - last.at < this.ov.minIntervalMs && near) continue;
      // 한 선분이 여러 사람과 겹쳐도 알림은 짧게 한 번씩. 단, 처음 만난 사람은 건너뛰지 않는다 (아니면 '처음 겹침' 알림을 영영 못 받음)
      if (known && last && now - last.at < 120) continue;
      p.lastOverlap = { at: now, x: h.x, y: h.y };
      p.overlaps++;
      p.firstOverlapAt ??= now;
      this.overlapTotal++;
      this.emit('overlap', {
        x: round4(h.x / W), y: round4(h.y / H),
        a: { id: p.clientId.slice(0, 8), no: p.no, color: p.color },
        b: { id: h.owner.slice(0, 8), no: h.no, color: h.color, live: !!other },
        first: !known, // 이 사람과 처음 겹침
        to: other ? [p.clientId, h.owner] : [p.clientId],
      });
      if (other) other.overlaps++;
    }
    this.emitState();
  }

  /** 개선안: 참여가 끝났을 때 폰에 보여 줄 요약 (색·번호·선 수·겹침·함께 겹친 사람들) */
  summaryOf(p, strokes) {
    return {
      no: p.no,
      color: p.color,
      strokes,
      overlaps: p.overlaps,
      partners: [...p.partners.values()].slice(0, this.ov.maxPartners),
      durationMs: this.now() - p.joinedAt,
    };
  }

  /**
   * 손 → 서버 지연 기록. t = 폰이 보낸 시각(서버 시계 기준, ms).
   * t가 없거나 음수이거나, 받은 시각 − t가 음수(시계 오차)이거나 maxMs를 넘으면 무시한다.
   * @returns 기록했으면 t, 아니면 null
   */
  recordLatency(p, t) {
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) return null;
    const d = this.now() - t;
    if (d < 0 || d > this.lat.maxMs) return null;
    p.latency.push(d);
    return t;
  }

  /**
   * 표시 화면이 보낸 손 → 화면 지연 요약 { p50, p95, n }.
   * 화면은 최근 10초 안에 그린 값만 보고하므로, 그 안에 값이 없으면 { n: 0 }이 온다 → 이전 값을 지우고 '없음'으로 둔다.
   */
  setDisplayLatency(displayId, { p50, p95, n } = {}) {
    const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= this.lat.maxMs;
    const empty = n === 0;
    if (!empty && (!ok(p50) || !ok(p95) || !Number.isInteger(n) || n < 0)) return false;
    const id = String(displayId);
    this.displayLatency.delete(id);
    this.displayLatency.set(id, empty ? { p50: null, p95: null, n: 0, at: this.now() } : { p50: Math.round(p50), p95: Math.round(p95), n, at: this.now() });
    if (this.displayLatency.size > 20) this.displayLatency.delete(this.displayLatency.keys().next().value);
    this.emitState();
    return true;
  }

  dropDisplay(displayId) {
    this.displayLatency.delete(String(displayId));
  }

  /**
   * 운영자 화면용 지연 요약.
   *  server: 지금 참여 중인 사람들의 손 → 서버 지연 (각자 최근 buffer개를 합쳐서)
   *  display: 최근 staleMs 안에 보고한 표시 화면 중 p95가 가장 나쁜 화면의 손 → 화면 지연
   */
  latencySummary() {
    const now = this.now();
    const server = summarize([...this.participants.values()].flatMap((p) => p.latency.values()));
    const fresh = [...this.displayLatency.values()].filter((d) => now - d.at <= this.lat.staleMs);
    // 최근 10초 안에 그린 값이 없는 화면(n: 0)은 빼고 고른다. 모두 없으면 null → 운영자 화면 '–'
    const worst = fresh.filter((d) => d.n > 0).reduce((a, b) => (!a || b.p95 > a.p95 ? b : a), null);
    return { server, display: worst && { p50: worst.p50, p95: worst.p95, n: worst.n }, displays: fresh.length };
  }

  // ───────────────────────── 과녁 테스트 ─────────────────────────

  targetState() {
    return this.target ? { on: true, ...this.target } : { on: false };
  }

  /** 운영자 토글. 켜면 과녁을 놓고, 끄면 치운다. 이미 그 상태면 아무것도 하지 않는다. */
  setTargetTest(on) {
    if (!!on !== !!this.target) {
      if (on) this.moveTarget();
      else {
        this.target = null;
        this.emit('target', this.targetState());
      }
      this.emitState();
    }
    return this.targetState();
  }

  /** 과녁을 새 무작위 위치로: 그림 영역 가장자리에서 지름만큼 안쪽 */
  moveTarget() {
    const W = this.cfg.canvasW, H = this.cfg.canvasH;
    const d = Math.round((this.tt.diameterM * W) / (this.cfg.physicalWidthM || 3));
    const x = Math.round(d + this.random() * Math.max(0, W - 2 * d));
    const y = Math.round(d + this.random() * Math.max(0, H - 2 * d));
    this.target = { id: ++this.targetSeq, x, y, d };
    this.emit('target', this.targetState());
  }

  /** 획을 놓았을 때: 시험 획이면 지울 시각을 잡고 시도로 판정한다. */
  endStroke(p) {
    const id = p.current;
    const info = id && this.testStrokes.get(id);
    if (!info || info.endedAt != null) return null;
    info.endedAt = this.now();
    this.pendingRemove.push({ id, at: info.endedAt + this.tt.removeAfterMs });
    const s = this.strokes.get(id);
    return s ? this.judgeAttempt(s, info) : null;
  }

  /**
   * 시도 판정: minStrokeMs 이상 누른 획만 센다.
   * 점들의 x 중앙값, y 중앙값이 과녁 원 안이면 성공. 기록 후 (그 과녁이 아직 그대로면) 과녁을 옮긴다.
   */
  judgeAttempt(s, info) {
    const durationMs = info.endedAt - info.startedAt;
    if (durationMs < this.tt.minStrokeMs) return null;
    const W = this.cfg.canvasW, H = this.cfg.canvasH;
    const T = info.target;
    const mx = median(s.points.map((q) => q[0] * W));
    const my = median(s.points.map((q) => q[1] * H));
    const distPx = Math.hypot(mx - T.x, my - T.y);
    const cmPerPx = ((this.cfg.physicalWidthM || 3) * 100) / W;
    const rec = {
      t: new Date(info.endedAt).toISOString(),
      id: info.clientId.slice(0, 8),
      src: info.src,
      success: distPx <= T.d / 2,
      distancePx: round1(distPx),
      distanceCm: round1(distPx * cmPerPx),
      points: s.points.length,
      durationMs,
      target: { x: T.x, y: T.y, d: T.d },
      distanceM: info.distanceM ?? null, // 시험자가 선 거리 (운영자 화면 입력, P1)
      engine: info.engine ?? null, // 그 사람의 입력 엔진 (폰이 알려 준 값). src는 그 획의 실제 입력 방식
      // P4 AO·AP: 옆으로 1m 이동 후 시험인지, 등급, 기종 이름 (기기 시험에서 적은 것, 결정 보드 기종 거르기)
      moved: info.moved === true,
      tier: info.tier ?? null,
      deviceName: info.deviceName ?? null,
      posture: info.posture ?? null, // P5 AT-2: 'top' | 'back' | null(터치)
    };
    this.targetResults.push(rec);
    if (this.targetResults.length > this.tt.keep) this.targetResults.shift();
    this.emit('targettest', rec);
    if (this.target && this.target.id === T.id) this.moveTarget();
    this.emitState();
    return rec;
  }

  resetTargetResults() {
    this.targetResults = [];
    this.emitState();
  }

  /**
   * 서버를 켤 때 과녁 표를 다시 채운다 (P2 V-1): 오늘 기록 파일의 시도 중 since(ms, 운영자 '결과 초기화' 시각) 뒤의 것.
   * 형식이 맞지 않는 줄은 버린다. @returns 채운 개수
   */
  restoreTargetResults(records = [], since = null) {
    const ok = (r) => r && typeof r === 'object' && typeof r.success === 'boolean' && Number.isFinite(r.distanceCm)
      && (since == null || Date.parse(r.t) > since);
    this.targetResults = records.filter(ok).slice(-this.tt.keep);
    this.emitState();
    return this.targetResults.length;
  }

  /**
   * 입력 방식별 요약: 시도 수, 성공 수, 성공률(0~1), 평균 거리(cm).
   * byMethodDistance: 입력 방식(aim·gyro·touch) × 측정 거리(m)별 같은 요약 (개선 전후 비교표, P1)
   */
  targetSummary() {
    const group = (list) => {
      const ok = list.filter((r) => r.success).length;
      const avg = list.length ? list.reduce((a, r) => a + r.distanceCm, 0) / list.length : null;
      return { attempts: list.length, successes: ok, rate: list.length ? ok / list.length : null, avgCm: avg == null ? null : round1(avg) };
    };
    const all = this.targetResults;
    const cells = new Map(); // 'src|거리' → 시도 목록
    for (const r of all) {
      if (!SRC.has(r.src)) continue;
      const key = `${r.src}|${r.distanceM ?? ''}|${r.moved ? 1 : ''}`; // P4: 이동 후 시험은 따로
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(r);
    }
    const byMethodDistance = [...cells.values()]
      .map((list) => ({ src: list[0].src, distanceM: list[0].distanceM ?? null, moved: !!list[0].moved, ...group(list) }))
      .sort((a, b) => SRC_LIST.indexOf(a.src) - SRC_LIST.indexOf(b.src) || (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity) || a.moved - b.moved);
    return {
      aim: group(all.filter((r) => r.src === 'aim')),
      gyro: group(all.filter((r) => r.src === 'gyro')),
      touch: group(all.filter((r) => r.src === 'touch')),
      cam: group(all.filter((r) => r.src === 'cam')),
      fused: group(all.filter((r) => r.src === 'fused')),
      all: group(all),
      byMethodDistance,
    };
  }

  /** P4 AO: 운영자 '옆으로 1m 이동 후' 체크. 이후 시작하는 시험 획에 moved로 기록된다 */
  setTargetMoved(on) {
    this.targetMoved = !!on;
    this.emitState();
    return this.targetMoved;
  }

  /** 운영자 화면 '측정 거리(m)': 이후 시작하는 시험 획에 기록된다 */
  setTargetDistance(m) {
    const v = numIn(Number(m), 0.1, 100);
    if (v == null) return false;
    this.targetDistanceM = round2(v);
    this.emitState();
    return true;
  }

  // ───────────────────────── 겨누기 입력 (P1) ─────────────────────────

  /**
   * 운영자 토글: 새로 시작하는 참여부터 이 엔진을 쓴다. 폰에는 'engine' 알림으로 알린다.
   * cam·fused·auto(P3: 폰마다 기기 등급 판단)는 camMode auto일 때만
   */
  setAimEngine(engine) {
    if (!ENGINE_CHOICES.has(engine)) return false;
    if (NEEDS_CAM.has(engine) && this.camMode !== 'auto') return false;
    if (!NEEDS_CAM.has(engine)) this.lastNonCamEngine = engine;
    this.engineDemoted = null;
    if (engine !== this.aimEngine) {
      this.aimEngine = engine;
      this.emit('engine', { engine });
      this.emitState();
    }
    return true;
  }

  /** 운영자 토글 (P2): 카메라 모드 'off' | 'auto'. 바뀌면 'camMode' 알림 (표시 화면·폰). @returns 받아들였는가 */
  setCamMode(mode) {
    if (mode !== 'off' && mode !== 'auto') return false;
    if (mode !== this.camMode) {
      this.camMode = mode;
      this.emit('camMode', { camMode: mode });
      // 카메라를 끄면 카메라 엔진(cam·fused·auto)은 쓸 수 없다: 그 전 엔진으로 (새로 시작하는 참여부터)
      // (P3: 엔진을 아무도 정하지 않았으면 카메라 auto의 기본은 'auto' — 설정 출처를 아는 app.js가 정한다)
      if (mode === 'off' && NEEDS_CAM.has(this.aimEngine)) this.setAimEngine(this.lastNonCamEngine || this.engineFallback);
      this.emitState();
    }
    return true;
  }

  /** 운영자 토글 (P2): 보정 점 9개를 표시 화면에 띄운다. 바뀌면 'calibDots' 알림 (표시 화면) */
  setCalibDots(on) {
    on = !!on;
    if (on !== this.calibDotsOn) {
      this.calibDotsOn = on;
      this.emit('calibDots', { on });
      this.emitState();
    }
    return true;
  }

  /**
   * 폰의 보정 단계: 0 = 왼쪽 위, 1 = 오른쪽 아래, 2 = 가운데(빨리 시작), null = 끝.
   * 표시 화면은 그림 영역의 해당 자리에 그 사람 색의 링을 띄운다. 보정 중에는 커서를 숨긴다.
   */
  setCalib(clientId, step) {
    const p = this.participants.get(clientId);
    if (!p) return false;
    const s = step === 0 || step === 1 || step === 2 ? step : null;
    if (s === p.calibStep) return true;
    p.calibStep = s;
    this.emit('calib', { id: p.clientId.slice(0, 8), color: p.color, step: s });
    return true;
  }

  /** 표시 화면이 새로 붙었을 때 보여 줄 보정 링 목록 */
  calibState() {
    return [...this.participants.values()]
      .filter((p) => p.calibStep != null)
      .map((p) => ({ id: p.clientId.slice(0, 8), color: p.color, step: p.calibStep }));
  }

  /** 내 커서 찾기: 표시 화면에 그 사람 색의 확산 링. 사람당 minIntervalMs에 1번 */
  pulse(clientId) {
    const p = this.participants.get(clientId);
    if (!p) return false;
    const now = this.now();
    if (now - p.lastPulseAt < this.pulseCfg.minIntervalMs) return false;
    p.lastPulseAt = now;
    this.emit('pulse', { id: p.clientId.slice(0, 8), color: p.color, ...(p.cursor && { x: p.cursor.x, y: p.cursor.y }) });
    return true;
  }

  /**
   * 폰이 알려 주는 입력 정보 (inputlog용, 사진·영상·얼굴 정보 없음). 참여 중일 때만 받는다. 받을 때마다 통째로 바꾼다.
   * { engine, fallbackFrom, sensorQ: {hz, noiseDegS, gravity, unit, ok, failReason}, calib: {kx, ky, count, mode, at}, recenter, lost, unitGuessed }
   * P2 추가: unitGuessed = rotationRate 단위를 정하지 못해 보정이 2번 실패해서 deg/s로 보고 진행함
   *   fallbackReason = 처음 고른 엔진을 못 쓴 이유 (cam: NotAllowedError·NotFoundError·NotSupportedError·camMode-off 등)
   *   cam = { procShort, worker, lens, msMedian, msP90, fps, okRatio, rmsMedian, maxMarkerPxMedian, lagMs, lost } (카메라 엔진 처리 수치. 영상 없음)
   */
  setInputInfo(clientId, info = {}) {
    const p = this.participants.get(clientId);
    if (!p || !info || typeof info !== 'object') return false;
    const eng = (v) => (SRC.has(v) ? v : null);
    const sq = info.sensorQ && typeof info.sensorQ === 'object' ? info.sensorQ : null;
    const cal = info.calib && typeof info.calib === 'object' ? info.calib : null;
    p.input = {
      engine: eng(info.engine),
      fallbackFrom: eng(info.fallbackFrom),
      sensorQ: sq && {
        hz: numIn(sq.hz, 0, 10000),
        noiseDegS: numIn(sq.noiseDegS, 0, 1e6),
        gravity: numIn(sq.gravity, 0, 1000),
        unit: ['deg', 'rad', 'unknown'].includes(sq.unit) ? sq.unit : null,
        ok: !!sq.ok,
        failReason: strMax(sq.failReason, 32),
      },
      calib: cal && {
        kx: numIn(cal.kx, 0, 1e7) == null ? null : round1(cal.kx),
        ky: numIn(cal.ky, 0, 1e7) == null ? null : round1(cal.ky),
        count: intIn(cal.count, 0, 1e6) ?? 0,
        mode: cal.mode === '2pt' || cal.mode === 'quick' ? cal.mode : null,
        at: numIn(cal.at, 0, 1e15), // 마지막 보정 시각 (서버 시계 ms)
      },
      recenter: intIn(info.recenter, 0, 1e6) ?? 0,
      lost: intIn(info.lost, 0, 1e6) ?? 0,
      unitGuessed: info.unitGuessed === true,
      fallbackReason: strMax(info.fallbackReason, 40),
      cam: camStats(info.cam),
      // P3: 기기 등급(지금 엔진의 등급)과 판단 근거, 쥐는 자세, '카메라 없이 그리기', 융합 수치
      tier: TIERS.includes(info.tier) ? info.tier : null,
      tierReasons: Array.isArray(info.tierReasons) ? info.tierReasons.slice(0, 16).map((r) => strMax(r, 40)).filter(Boolean).slice(0, 8) : null,
      tierCamMs: numIn(info.tierCamMs, 0, 1e5),
      posture: info.posture === 'top' || info.posture === 'back' ? info.posture : null,
      userOptOut: info.userOptOut === true,
      fusion: fusionStats(info.fusion),
      deviceName: cleanDeviceName(info.deviceName), // P4: 기기 시험에서 적은 기종 이름 (없으면 null)
      funnel: funnelStats(info.funnel), // 개선안: 관객 흐름 시간 (드라이 리허설)
    };
    p.inputAt = this.now();
    this.emitState();
    return true;
  }

  /**
   * 조준 상태 요약 (P3 AI-2, 폰 → 'aimstate'): { tier, state, lockRatio }. 운영자 표(등급·조준 유지 비율)와 등급 분포에 쓴다.
   * 폰은 바뀔 때 1초에 1번 이하로 보낸다. 서버도 폰 한 대당 aimStateMinMs에 1번만 받는다 (더 자주 오면 버림, 10% 여유).
   * @returns 받아들였는가
   */
  setAimState(clientId, msg = {}) {
    const p = this.participants.get(clientId);
    if (!p || !msg || typeof msg !== 'object') return false;
    const now = this.now();
    if (p.aim && now - p.aim.at < this.aimStateMinMs * 0.9) return false;
    p.aim = {
      tier: TIERS.includes(msg.tier) ? msg.tier : null,
      state: AIM_STATES.includes(msg.state) ? msg.state : null,
      lockRatio: numIn(msg.lockRatio, 0, 1),
      at: now,
    };
    this.emitState();
    return true;
  }

  /** 이 사람의 지금 등급: aimstate와 inputinfo 중 나중 값 → 엔진 */
  tierOf(p) {
    const a = p?.aim?.tier, i = p?.input?.tier;
    if (a && (!i || p.aim.at >= (p.inputAt ?? 0))) return a;
    return i ?? a ?? TIER_OF[p?.input?.engine] ?? null;
  }
  /** 조준 유지 비율: aimstate와 inputinfo 중 나중 값 */
  lockRatioOf(p) {
    const a = p?.aim, f = p?.input?.fusion;
    if (a?.lockRatio != null && (f?.lockRatio == null || a.at >= (p.inputAt ?? 0))) return a.lockRatio;
    return f?.lockRatio ?? null;
  }

  /** 놓은 지 removeAfterMs가 지난 시험 획을 지운다. app.js가 짧은 주기로 부른다. */
  sweep() {
    if (!this.pendingRemove.length) return [];
    const now = this.now();
    const due = this.pendingRemove.filter((e) => e.at <= now).map((e) => e.id);
    if (!due.length) return [];
    this.pendingRemove = this.pendingRemove.filter((e) => e.at > now);
    return this.removeStrokes(due);
  }

  /** 아직 고정되지 않은 선을 지우고 표시 화면에 알린다. */
  removeStrokes(ids) {
    const set = new Set(ids.filter((id) => this.strokes.has(id) && !this.strokes.get(id).dry));
    ids.forEach((id) => this.testStrokes.delete(id));
    if (!set.size) return [];
    const byOwner = new Map();
    for (const id of set) {
      const who = this.strokes.get(id).clientId;
      byOwner.set(who, [...(byOwner.get(who) || []), id]);
    }
    this.wetOrder = this.wetOrder.filter((id) => !set.has(id));
    for (const id of set) this.strokes.delete(id);
    this.wetVersion++;
    for (const p of this.participants.values()) if (set.has(p.current)) p.current = null;
    this.emit('strokes:remove', { ids: [...set] });
    for (const [who, gone] of byOwner) this.tellOwner(who, gone);
    this.emitState();
    return [...set];
  }

  /** 3차 피드백: 지운 획을 그 사람 폰의 터치 패드에서도 지우게 한다. left = 남은 되돌릴 수 있는 획 수 */
  tellOwner(clientId, ids) {
    if (ids.length && this.participants.has(clientId)) this.emit('own:remove', { ids, left: this.undoableOf(clientId) }, clientId);
  }

  /**
   * 새로고침·재접속한 폰이 패드를 다시 채울 내 획 (아직 고정되지 않은 것). 오래 그린 사람은 최근 maxPoints점까지.
   * @returns [{ id, style, width, pts: [x0, y0, x1, y1, …] (0~10000) }]
   */
  ownStrokes(clientId, maxPoints = 60000) {
    const out = [];
    let n = 0;
    for (let i = this.wetOrder.length - 1; i >= 0; i--) {
      const s = this.strokes.get(this.wetOrder[i]);
      if (!s || s.clientId !== clientId) continue;
      n += s.points.length;
      if (n > maxPoints && out.length) break;
      out.push({ id: s.id, style: s.style, width: s.width, pts: s.points.flatMap((q) => [Math.round(q[0] * 1e4), Math.round(q[1] * 1e4)]) });
    }
    return out.reverse();
  }

  // ───────────────────────── 입력 기록 ─────────────────────────

  /** hello에서 받은 기기 정보 (inputlog에 남김). 최근 500명만 */
  setClientInfo(clientId, { ua, lang } = {}) {
    if (!clientId) return;
    this.clients.delete(clientId);
    this.clients.set(clientId, {
      ua: typeof ua === 'string' ? ua.slice(0, 160) : null,
      lang: typeof lang === 'string' ? lang.slice(0, 16) : null,
    });
    if (this.clients.size > 500) this.clients.delete(this.clients.keys().next().value);
  }

  /**
   * 참여 1회 요약 (data/inputlog/YYYY-MM-DD.jsonl 한 줄). 사진·영상·얼굴 정보는 넣지 않는다.
   * P1 추가: engine, sensorQ, calib {kx, ky, count, lastAgeS, mode}, recenter, lost, fallbackFrom, qMean
   * P2 추가: unitGuessed (자이로 단위를 추정으로 정함, 그때만 true), fallbackReason, cam (카메라 엔진 처리 수치)
   */
  inputLogRecord(p, reason, strokes) {
    const now = this.now();
    const info = this.clients.get(p.clientId) || {};
    const lat = summarize(p.latency.values());
    const input = p.input || {};
    const cal = input.calib;
    const fu = input.fusion;
    const age = cal?.at != null ? (now - cal.at) / 1000 : null;
    return {
      t: new Date(now).toISOString(),
      id: p.clientId.slice(0, 8),
      reason,
      durationMs: now - p.joinedAt,
      strokes,
      pointers: p.pointers,
      src: { ...p.src },
      latency: { p50: lat?.p50 ?? null, p95: lat?.p95 ?? null },
      ua: info.ua ?? null,
      lang: info.lang ?? null,
      engine: input.engine ?? null,
      sensorQ: input.sensorQ ?? null,
      calib: cal ? { kx: cal.kx, ky: cal.ky, count: cal.count, lastAgeS: age != null && age >= 0 && age < 86400 ? Math.round(age) : null, mode: cal.mode } : null,
      recenter: input.recenter ?? 0,
      lost: input.lost ?? 0,
      fallbackFrom: input.fallbackFrom ?? null,
      qMean: p.qN ? round2(p.qSum / p.qN) : null,
      unitGuessed: input.unitGuessed === true,
      fallbackReason: input.fallbackReason ?? null,
      cam: input.cam ?? null,
      // P3 AD-2: 끝날 때 처리 해상도(짧은 변)와 자동 조절로 바꾼 횟수. 카메라를 안 썼으면 null
      procShortFinal: input.cam?.procShort ?? null,
      procChanges: input.cam ? input.cam.procChanges ?? 0 : null,
      // P3 AI-4: 기기 등급·판단 근거·쥐는 자세·조준 상태 (융합을 안 썼으면 융합 수치는 null)
      tier: this.tierOf(p),
      tierReasons: input.tierReasons ?? null,
      tierCamMs: input.tierCamMs ?? null, // 등급 판단 때 카메라 처리 ms 중앙값
      posture: input.posture ?? null,
      stateMs: fu?.stateMs ?? null,
      lockRatio: this.lockRatioOf(p),
      relocks: fu ? fu.relocks : null,
      lagMs: fu?.lagMs ?? null,
      lagSource: fu?.lagSource ?? null,
      kInit: fu?.kInit ?? null,
      kFinal: fu?.kFinal ?? null,
      camHzActual: fu?.camHzActual ?? null,
      userOptOut: input.userOptOut === true,
      fusion: fu ?? null, // 나머지 융합 수치 (그리는 동안 상태별 시간, 버린 값, 지연 두 가지, 시야각 등)
      deviceName: input.deviceName ?? null, // P4: 기종 이름 (기기 시험에서 적은 것, 결정 보드 기종 거르기)
      // 개선안 (드라이 리허설 관찰용): 겹침 횟수, 함께 겹친 사람 수, 첫 획·첫 겹침까지 걸린 시간, 폰이 잰 단계별 시간
      overlaps: p.overlaps ?? 0,
      partners: p.partners?.size ?? 0,
      firstStrokeMs: p.firstStrokeAt != null ? p.firstStrokeAt - p.joinedAt : null,
      firstOverlapMs: p.firstOverlapAt != null ? p.firstOverlapAt - p.joinedAt : null,
      funnel: input.funnel ?? null,
    };
  }

  /** 개선안: 되돌릴 수 있는 내 획 수 (아직 고정되지 않은 내 선, 과녁 시험 획 제외) */
  undoableOf(clientId) {
    let n = 0;
    for (const id of this.wetOrder) {
      const s = this.strokes.get(id);
      if (s && s.clientId === clientId && !s.test) n++;
    }
    return n;
  }

  /**
   * 개선안: 되돌리기 — 내가 그은 선 중 아직 고정되지 않은 '가장 최근 한 획'을 지운다.
   * 다른 사람 선·이미 고정된(마른) 선은 건드리지 않는다. 누르고 있던 획이 있으면 놓은 것으로 보고 그 획을 지운다.
   * 너무 빨리 연달아 누르면(minUndoMs) 무시한다 (표시 화면은 지울 때마다 작업 중인 선을 다시 그린다).
   * @returns {{ ok: boolean, id?: string, left: number }} left = 남은 되돌릴 수 있는 획 수
   */
  undo(clientId) {
    const p = this.participants.get(clientId);
    if (!p) return { ok: false, left: 0 };
    const now = this.now();
    if (p.lastUndoAt != null && now - p.lastUndoAt < (this.cfg.minUndoMs ?? 150)) return { ok: false, busy: true, left: this.undoableOf(clientId) };
    let id = null;
    for (let i = this.wetOrder.length - 1; i >= 0; i--) {
      const s = this.strokes.get(this.wetOrder[i]);
      if (s && s.clientId === clientId && !s.test) { id = s.id; break; }
    }
    if (!id) return { ok: false, left: 0 };
    p.lastUndoAt = now;
    return this.removeOwn(p, id);
  }

  /** 되돌리기·긋자마자 취소: 내 젖은 획 하나를 지운다 */
  removeOwn(p, id) {
    const clientId = p.clientId;
    if (p.current === id) { this.endStroke(p); p.current = null; }
    const gone = [this.strokes.get(id)];
    this.wetOrder = this.wetOrder.filter((x) => x !== id);
    this.strokes.delete(id);
    this.wetVersion++;
    this.unmarkOverlap(clientId, gone);
    this.touchRecent(clientId, p.color, -1);
    this.emit('strokes:remove', { ids: [id] });
    this.tellOwner(clientId, [id]);
    this.emitState();
    return { ok: true, id, left: this.undoableOf(clientId) };
  }

  /**
   * 3차 피드백: 두 손가락으로 확대하려다 첫 손가락이 그은 짧은 획을 거둔다 (k = 폰이 매긴 획 번호, 지금·방금 그은 획만).
   */
  cancelStroke(clientId, k) {
    const p = this.participants.get(clientId);
    if (!p || intIn(k, 0, Number.MAX_SAFE_INTEGER) == null || p.strokeK !== k) return { ok: false, left: this.undoableOf(clientId) };
    const id = p.strokeId;
    p.strokeK = p.strokeId = null;
    const s = id && this.strokes.get(id);
    if (!s || s.dry || s.test) return { ok: false, left: this.undoableOf(clientId) };
    return this.removeOwn(p, id);
  }

  /** 지우개: 자기 선 중 아직 고정되지 않은 선만 지운다. */
  eraseAt(clientId, x, y, radius = this.cfg.eraserRadiusPx) {
    const W = this.cfg.canvasW, H = this.cfg.canvasH;
    const px = x * W, py = y * H;
    const removed = [];
    for (const id of this.wetOrder) {
      const s = this.strokes.get(id);
      if (s.clientId !== clientId) continue;
      const r = radius + s.width / 2;
      if (distToPolyline(px, py, s.points, W, H) <= r) removed.push(id);
    }
    if (!removed.length) return [];
    this.wetVersion++;
    this.wetOrder = this.wetOrder.filter((id) => !removed.includes(id));
    const gone = removed.map((id) => this.strokes.get(id)).filter(Boolean);
    removed.forEach((id) => {
      this.strokes.delete(id);
      this.testStrokes.delete(id);
    });
    this.unmarkOverlap(clientId, gone);
    this.emit('strokes:remove', { ids: removed });
    this.tellOwner(clientId, removed);
    return removed;
  }

  /**
   * 개선안(UX 점검): 지운 선이 있던 칸에서 그 사람을 빼고, 같은 사람의 남은 선(메모리)으로 다시 채운다.
   * 안 그러면 지운 자리 위를 다른 사람이 지나갈 때 '보이지 않는 선과 겹쳤어요' 알림이 뜬다.
   */
  unmarkOverlap(clientId, gone) {
    const W = this.cfg.canvasW, H = this.cfg.canvasH;
    let any = false;
    for (const s of gone) {
      if (s.test || !s.points?.length) continue;
      any = true;
      const r = (s.width || 18) / 2;
      for (let i = 0; i < s.points.length; i++) {
        const a = s.points[Math.max(0, i - 1)], b = s.points[i];
        this.overlapGrid.unmark(clientId, a[0] * W, a[1] * H, b[0] * W, b[1] * H, r);
      }
    }
    if (!any) return;
    const no = this.colors.get(clientId)?.no ?? this.participants.get(clientId)?.no ?? null;
    for (const s of this.strokes.values()) {
      if (s.clientId !== clientId || s.test || !s.points?.length) continue;
      for (let i = 0; i < s.points.length; i++) this.markOverlap(null, s, s.points[Math.max(0, i - 1)], s.points[i], no);
    }
  }

  /**
   * 운영자: 특정 사용자의 선을 고정 여부와 상관없이 모두 지운다 (메모리에 있는 것).
   * P5 AU-3: 젖은 획은 strokes:remove로 바로 지우고, 마른 획은 'user:deleted'로 서버(app.js)에 넘긴다 →
   * canvas.js가 메모리 밖(기록 파일·구운 층) 획까지 지우고 표시 화면에 그 자리만 다시 그리게 한다 (canvas:repair).
   * @returns 메모리에서 지운 수 (메모리 밖은 서버가 더함)
   */
  deleteUser(clientId) {
    const mine = [...this.strokes.values()].filter((s) => s.clientId === clientId);
    this.overlapGrid.removeOwner(clientId); // 개선안: 지운 사람과는 더 겹치지 않는다
    const wetIds = mine.filter((s) => !s.dry).map((s) => s.id);
    const memDry = mine.filter((s) => s.dry);
    const testIds = new Set(wetIds.filter((id) => this.strokes.get(id)?.test));
    mine.forEach((s) => { this.strokes.delete(s.id); this.testStrokes.delete(s.id); });
    this.dryOrder = this.dryOrder.filter((id) => this.strokes.has(id));
    this.wetOrder = this.wetOrder.filter((id) => this.strokes.has(id));
    this.dryTotal = Math.max(0, this.dryTotal - memDry.length);
    this.wetVersion++;
    const p = this.participants.get(clientId);
    if (p) p.current = null;
    const r = this.recent.get(clientId);
    if (r) r.strokeCount = 0;
    if (wetIds.length) this.emit('strokes:remove', { ids: wetIds });
    this.tellOwner(clientId, wetIds);
    // 명단: 그림이 모두 지워졌으니 지금 그리는 중이 아니면 이름도 내린다
    const c = this.colors.get(clientId);
    if (c?.lastAt) { c.lastAt = 0; this.colorsVersion++; }
    if (p) Object.assign(p, { drew: false, lastAtBefore: 0 });
    this.emit('roster', null);
    this.emit('user:deleted', { clientId, memDry, wetIds: wetIds.filter((id) => !testIds.has(id)) });
    this.emitState();
    return mine.length;
  }

  /**
   * 개선안(2차 피드백 '특정 획만 골라 지우기'): 운영자 획 고르기 — 메모리의 획(그리는 중·마른 획) 가운데
   * 상자 [x0,y0,x1,y1](그림 영역 px)를 지나가는 것. 위에 그려진(나중) 것부터. 디스크에만 있는 획은 app.js가 canvas에서 더 찾는다.
   */
  strokesInBox(box) {
    const out = [];
    const pick = (id) => {
      const st = this.strokes.get(id);
      if (st && !st.test && st.points?.length && strokeTouchesBox(st, box, this.cfg.canvasW, this.cfg.canvasH)) out.push(st);
    };
    for (let i = this.wetOrder.length - 1; i >= 0; i--) pick(this.wetOrder[i]);
    for (let i = this.dryOrder.length - 1; i >= 0; i--) pick(this.dryOrder[i]);
    return out;
  }

  /**
   * 운영자: 메모리에 있는 획 하나를 지운다 (그리는 중이든 마른 획이든). 없으면 null (디스크에만 있는 획은 app.js가 canvas로).
   * 젖은 획은 strokes:remove로 바로 지운다. 마른 획의 기록·구운 층·표시 화면 그림은 app.js가 여러 획을 모아 한 번에 고친다.
   */
  deleteStroke(id) {
    const st = this.strokes.get(id);
    if (!st || st.test) return null;
    const p = this.participants.get(st.clientId);
    if (p?.current === id) { this.endStroke(p); p.current = null; }
    this.strokes.delete(id);
    if (st.dry) {
      this.dryOrder = this.dryOrder.filter((x) => x !== id);
      this.dryTotal = Math.max(0, this.dryTotal - 1);
    } else {
      this.wetOrder = this.wetOrder.filter((x) => x !== id);
    }
    this.wetVersion++;
    this.unmarkOverlap(st.clientId, [st]);
    const r = this.recent.get(st.clientId);
    if (r) r.strokeCount = Math.max(0, r.strokeCount - 1);
    if (!st.dry) { this.emit('strokes:remove', { ids: [id] }); this.tellOwner(st.clientId, [id]); }
    this.emitState();
    return st; // 기록 파일·구운 층·표시 화면 그림(마른 획)은 부르는 쪽(app.js deleteStrokes)이 한 번에
  }

  /** 표시 화면 커서 목록. 보정 중인 사람은 커서 대신 보정 링을 보이므로 뺀다. t = 보낸 쪽 시각 (있을 때만) */
  cursors() {
    return [...this.participants.values()]
      .filter((p) => p.cursor && p.connected && p.calibStep == null)
      .map((p) => ({ id: p.clientId.slice(0, 8), color: p.color, no: p.no, ...p.cursor }));
  }

  touchRecent(clientId, color, addStrokes) {
    const r = this.recent.get(clientId) || { clientId, color, strokeCount: 0 };
    r.color = color;
    r.strokeCount = Math.max(0, r.strokeCount + addStrokes); // 되돌리기는 -1
    r.lastSeen = this.now();
    this.recent.delete(clientId);
    this.recent.set(clientId, r);
    if (this.recent.size > 200) this.recent.delete(this.recent.keys().next().value);
  }

  // ───────────────────────── 밝기 균형 ─────────────────────────

  setBrightness({ mean, median } = {}) {
    const value = this.cfg.brightnessStat === 'median' ? median : mean;
    if (!Number.isFinite(value)) return this.mode;
    this.brightness = { mean, median, value };
    const prev = this.mode;
    if (this.mode === 'basic' && value < this.cfg.recoveryEnter) this.mode = 'recovery';
    else if (this.mode === 'recovery' && value >= this.cfg.recoveryExit) this.mode = 'basic';
    this.brightnessLog.push({ t: this.now(), value: Math.round(value * 10) / 10, mode: this.mode });
    if (this.brightnessLog.length > 720) this.brightnessLog.shift(); // 1시간 분량
    if (prev !== this.mode) this.emit('mode', { mode: this.mode, from: prev, value });
    this.emitState();
    return this.mode;
  }

  // ───────────────────────── 상태 요약 ─────────────────────────

  publicState() {
    const now = this.now();
    return {
      mode: this.mode,
      brightness: this.brightness,
      thresholds: { enter: this.cfg.recoveryEnter, exit: this.cfg.recoveryExit },
      maxActive: this.cfg.maxActive,
      participants: [...this.participants.values()].map((p) => ({
        clientId: p.clientId,
        color: p.color,
        L: p.L,
        modeAtJoin: p.modeAtJoin,
        source: p.source,
        artist: p.artist,
        connected: p.connected,
        remainingMs: p.endsAt ? Math.max(0, p.endsAt - now) : null,
        wetStrokes: this.wetOrder.filter((id) => this.strokes.get(id)?.clientId === p.clientId).length,
        no: p.no, // 개선안
        overlaps: p.overlaps,
        partners: p.partners.size,
      })),
      // 개선안: 표시 화면 띠의 '오늘의 색' (최근 참여한 사람들의 색, 최신이 앞) · 지금까지 참여 인원 · 겹침 횟수
      palette: [...this.recent.values()].reverse().slice(0, 28).map((r) => r.color),
      visitors: this.visitorSeq,
      overlapTotal: this.overlapTotal,
      queue: this.queue.map((q) => ({ clientId: q.clientId, connected: q.connected })),
      strokeCount: { dry: Math.max(this.dryTotal, this.dryOrder.length), wet: this.wetOrder.length }, // dry = 지금 캔버스 전체 (P5: 메모리 밖 포함)
    };
  }

  adminState() {
    const pub = this.publicState();
    // 3차 피드백: 이름·국적은 운영자 화면에만 (숨긴 이름도 운영자는 본다)
    const who = (clientId) => { const c = this.colors.get(clientId); return { no: c?.no ?? null, name: c?.name ?? null, cc: c?.cc ?? null, nameHidden: !!c?.nameHidden }; };
    return {
      ...pub,
      participants: pub.participants.map((x) => {
        const p = this.participants.get(x.clientId);
        return {
          ...x, ...who(x.clientId), latency: summarize(p?.latency.values() || []), engine: p?.input?.engine ?? null, qMean: p?.qN ? round2(p.qSum / p.qN) : null,
          // P3 AI-2: 등급, 조준 상태, 조준 유지 비율 (그리기 시간 중 LOCKED + COAST), 쥐는 자세
          tier: this.tierOf(p), aimState: p?.aim?.state ?? null, lockRatio: this.lockRatioOf(p), posture: p?.input?.posture ?? null,
          deviceName: p?.input?.deviceName ?? null, // P4: 측정 시험 대상 고르기
        };
      }),
      // P3 AI-3: 지금 참여자 등급 분포 (아직 모르면 none)
      tiers: this.tierCounts(),
      latency: this.latencySummary(),
      aimEngine: this.aimEngine,
      camMode: this.camMode,
      calibDots: this.calibDotsOn,
      joinPaused: this.joinPaused, // P5 AY-2
      target: {
        ...this.targetState(),
        summary: this.targetSummary(),
        physicalWidthM: this.cfg.physicalWidthM,
        diameterM: this.tt.diameterM,
        distanceM: this.targetDistanceM,
        moved: this.targetMoved,
      },
      brightnessLog: this.brightnessLog.slice(-120),
      recent: [...this.recent.values()].reverse().slice(0, 50).map((r) => ({ ...r, ...who(r.clientId) })),
    };
  }

  /** 지금 참여자 등급 분포 { T1, T2, T3, T4, none } */
  tierCounts() {
    const out = { T1: 0, T2: 0, T3: 0, T4: 0, none: 0 };
    for (const p of this.participants.values()) out[this.tierOf(p) ?? 'none']++;
    return out;
  }

  emitState() {
    this.emit('state', null);
  }
}

/** 점(px,py)과 정규화 좌표 폴리라인 사이의 최소 거리(px) */
/** 획이 상자 [x0,y0,x1,y1](px)를 지나가는가: 점이 상자 안이거나, 선분이 상자 가운데에서 (굵기/2 + 상자 반지름) 안 */
export function strokeTouchesBox(st, box, W, H) {
  const [x0, y0, x1, y1] = box;
  const r = (st.width || 18) / 2;
  for (const p of st.points) {
    const x = p[0] * W, y = p[1] * H;
    if (x >= x0 - r && x <= x1 + r && y >= y0 - r && y <= y1 + r) return true;
  }
  // 점 사이가 먼 긴 선분이 상자를 가로지르는 경우
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, half = Math.hypot(x1 - x0, y1 - y0) / 2;
  return distToPolyline(cx, cy, st.points, W, H) <= r + half * 0.5;
}

/** 획의 점 중 상자 안 비율 (0~1). 운영자 영역 고르기에서 '통째로 안에 든 획'을 미리 골라 두는 데 쓴다 */
export function insideShare(st, box, W, H) {
  if (!st.points?.length) return 0;
  let k = 0;
  for (const p of st.points) {
    const x = p[0] * W, y = p[1] * H;
    if (x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]) k++;
  }
  return k / st.points.length;
}

export function distToPolyline(px, py, pts, W, H) {
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const ax = pts[i][0] * W, ay = pts[i][1] * H;
    const b = pts[Math.min(i + 1, pts.length - 1)];
    const bx = b[0] * W, by = b[1] * H;
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    const qx = ax + dx * t - px, qy = ay + dy * t - py;
    best = Math.min(best, Math.hypot(qx, qy));
  }
  return best;
}
