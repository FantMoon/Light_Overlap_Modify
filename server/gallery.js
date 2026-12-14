// 겹빛의 규칙을 담은 서버 상태. 소켓과 분리되어 있어 단위 테스트가 가능하다.
//
//  - 참여자/대기열 관리 (최대 maxActive명, 1인 sessionMs)
//  - 선 기록: wet(아직 지울 수 있음) → dry(캔버스에 고정)
//  - 밝기 모드 판단 (회복/기본, 히스테리시스)
//  - 한 사람에게 한 색: clientId별로 처음 정해진 색상(hue)을 끝까지 쓴다
//  - 측정 (P0-2): 손 → 서버 지연, 참여 1회 입력 기록(inputlog), 과녁 테스트
//
// 바깥으로 나가는 알림은 모두 emit(type, payload, clientId?) 하나로 보낸다.
import { lchToHex } from '../public/shared/color.js';
import { LAYOUT_VERSION } from './layout.js';
import { createRing, summarize } from '../public/shared/latency.js';

const round4 = (v) => Math.round(v * 10000) / 10000;
const clamp01 = (v) => Math.min(1, Math.max(0, Number(v) || 0));
const normHue = (h) => ((Number(h) % 360) + 360) % 360;
const round1 = (v) => Math.round(v * 10) / 10;
const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const SRC = new Set(['aim', 'touch']);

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
    this.colors = new Map();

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
    if (notify) this.emit('canvas:full', this.canvasState());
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
      this.strokes.set(s.id, { ...s, dry: true });
      this.dryOrder.push(s.id);
      this.touchRecent(s.clientId, s.color, 1);
    }
    if (data?.mode === 'recovery' || data?.mode === 'basic') this.mode = data.mode;
    // version 1 파일에는 colors가 없다 → 지금 목록을 그대로 둔다.
    if (Array.isArray(data?.colors)) {
      for (const entry of data.colors) {
        const [clientId, c] = Array.isArray(entry) ? entry : [];
        if (typeof clientId === 'string' && c && Number.isFinite(c.hue)) this.colors.set(clientId, c);
      }
    }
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
      };
    }
    // 대기·idle이어도 이미 정해진 색이 있으면 알려 준다 (폰은 서버 값을 기준으로 맞춘다).
    const c = this.colors.get(clientId);
    const color = c ? { hue: c.hue, family: c.family } : {};
    const qi = this.queue.findIndex((q) => q.clientId === clientId);
    if (qi >= 0) return { state: 'queued', position: qi + 1, queueLength: this.queue.length, ...color };
    return { state: 'idle', ...color };
  }

  /** 이 사람의 색. 처음이면 msg로 정해 저장하고, 이미 있으면 msg를 무시한다. 거절하면 { error }. */
  colorFor(clientId, { hue, family, source, debugToken } = {}) {
    const saved = this.colors.get(clientId);
    if (saved) return saved;
    // 색상 직접 지정(테스트·시연용)은 운영자가 정한 디버그 토큰이 있을 때만
    if (source === 'test' && !(this.cfg.debugToken && debugToken === this.cfg.debugToken)) return { error: 'debug-only' };
    // 한 번 저장하면 바뀌지 않으므로 잘못된 값은 저장하지 않는다.
    if (hue == null || hue === '' || !Number.isFinite(Number(hue))) return { error: 'bad-hue' };
    const color = {
      hue: normHue(hue),
      family: family === 'warm' || family === 'cool' ? family : null,
      source: typeof source === 'string' ? source.slice(0, 16) : null,
      firstAt: this.now(),
    };
    this.colors.set(clientId, color);
    return color;
  }

  join(clientId, msg = {}) {
    if (!clientId) return { state: 'idle' };
    const color = this.colorFor(clientId, msg || {});
    if (color.error) return { state: 'idle', error: color.error };
    const { hue, family, source } = color;
    if (this.participants.has(clientId)) return this.statusOf(clientId);
    const existing = this.queue.find((q) => q.clientId === clientId);
    if (existing) {
      Object.assign(existing, { hue, family, source, connected: true, disconnectedAt: null });
      return this.statusOf(clientId);
    }
    const entry = { clientId, hue, family, source, connected: true, disconnectedAt: null };
    if (this.participants.size < this.cfg.maxActive) this.activate(entry);
    else this.queue.push(entry);
    this.emitQueueStatus();
    this.emitState();
    return this.statusOf(clientId);
  }

  /** 명도는 참여 시점의 캔버스 상태(모드)로 정한다. 색상(hue)은 얼굴로 고정. */
  pickLightness() {
    const [lo, hi] = this.mode === 'recovery' ? this.cfg.lightnessRecovery : this.cfg.lightnessBasic;
    return Math.round(lo + (hi - lo) * this.random());
  }

  activate(entry) {
    const L = this.pickLightness();
    const now = this.now();
    const p = {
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
      src: { aim: 0, touch: 0 },
    };
    this.participants.set(p.clientId, p);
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
    const mine = this.wetOrder.filter((id) => this.strokes.get(id)?.clientId === clientId);
    // 과녁 테스트 시험 획은 고정하지 않고 바로 지운다
    const ids = mine.filter((id) => !this.strokes.get(id).test);
    this.removeStrokes(mine.filter((id) => this.strokes.get(id).test));
    if (ids.length) {
      this.wetOrder = this.wetOrder.filter((id) => !ids.includes(id));
      for (const id of ids) {
        this.strokes.get(id).dry = true;
        this.dryOrder.push(id);
      }
      this.emit('strokes:commit', { ids });
    }
    this.emit('inputlog', this.inputLogRecord(p, reason, ids.length), clientId);
    this.participants.delete(clientId);
    this.emit('ended', { reason, strokeCount: ids.length }, clientId);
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
    if (msg.src === 'aim' || msg.src === 'touch') p.src[msg.src]++;
    const t = this.recordLatency(p, msg.t);
    const tag = t == null ? {} : { t }; // 표시 화면이 손 → 화면 지연을 잴 수 있게 그대로 넘긴다
    const x = clamp01(msg.x), y = clamp01(msg.y);
    const down = !!msg.down;
    const tool = msg.tool === 'eraser' ? 'eraser' : 'pen';
    const style = this.cfg.styles.includes(msg.style) ? msg.style : this.cfg.styles[0];
    const width = this.cfg.widths[msg.width] || this.cfg.widths.m;
    p.cursor = { x: round4(x), y: round4(y), down, tool, width };

    if (tool === 'eraser' || !down) {
      this.endStroke(p);
      p.current = null;
      if (tool === 'eraser' && down) this.eraseAt(clientId, x, y);
      return;
    }

    const pt = [round4(x), round4(y)];
    const cur = p.current && this.strokes.get(p.current);
    if (!cur) {
      const id = `s${this.now().toString(36)}${(this.seq++).toString(36)}`;
      const stroke = { id, clientId, color: p.color, style, width, points: [pt], dry: false };
      if (this.target) {
        // 과녁 테스트 중: 시험 획. 판정은 시작할 때의 과녁 기준 (그 사이 다른 사람 시도로 과녁이 옮겨 가도)
        stroke.test = true;
        this.testStrokes.set(id, { clientId, src: SRC.has(msg.src) ? msg.src : null, startedAt: this.now(), endedAt: null, target: { ...this.target } });
      }
      this.strokes.set(id, stroke);
      this.wetOrder.push(id);
      p.current = id;
      this.touchRecent(clientId, p.color, stroke.test ? 0 : 1); // 시험 획은 곧 지워지므로 선 수에 넣지 않는다
      this.emit('stroke:start', { ...stroke, ...tag });
      return;
    }
    const last = cur.points[cur.points.length - 1];
    const dx = (pt[0] - last[0]) * this.cfg.canvasW, dy = (pt[1] - last[1]) * this.cfg.canvasH;
    if (dx * dx + dy * dy < this.cfg.minPointDistPx ** 2) return;
    cur.points.push(pt);
    this.emit('stroke:point', { id: cur.id, p: pt, ...tag });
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

  /** 표시 화면이 보낸 손 → 화면 지연 요약 { p50, p95, n } */
  setDisplayLatency(displayId, { p50, p95, n } = {}) {
    const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= this.lat.maxMs;
    if (!ok(p50) || !ok(p95) || !Number.isInteger(n) || n < 0) return false;
    const id = String(displayId);
    this.displayLatency.delete(id);
    this.displayLatency.set(id, { p50: Math.round(p50), p95: Math.round(p95), n, at: this.now() });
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
    const worst = fresh.reduce((a, b) => (!a || b.p95 > a.p95 ? b : a), null);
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

  /** 입력 방식별 요약: 시도 수, 성공 수, 성공률(0~1), 평균 거리(cm) */
  targetSummary() {
    const group = (list) => {
      const ok = list.filter((r) => r.success).length;
      const avg = list.length ? list.reduce((a, r) => a + r.distanceCm, 0) / list.length : null;
      return { attempts: list.length, successes: ok, rate: list.length ? ok / list.length : null, avgCm: avg == null ? null : round1(avg) };
    };
    const all = this.targetResults;
    return { aim: group(all.filter((r) => r.src === 'aim')), touch: group(all.filter((r) => r.src === 'touch')), all: group(all) };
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
    this.wetOrder = this.wetOrder.filter((id) => !set.has(id));
    for (const id of set) this.strokes.delete(id);
    for (const p of this.participants.values()) if (set.has(p.current)) p.current = null;
    this.emit('strokes:remove', { ids: [...set] });
    this.emitState();
    return [...set];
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

  /** 참여 1회 요약 (data/inputlog/YYYY-MM-DD.jsonl 한 줄). 사진·영상·얼굴 정보는 넣지 않는다. */
  inputLogRecord(p, reason, strokes) {
    const now = this.now();
    const info = this.clients.get(p.clientId) || {};
    const lat = summarize(p.latency.values());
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
    };
  }

  /** 지우개: 자기 선 중 아직 고정되지 않은 선만 지운다. */
  eraseAt(clientId, x, y) {
    const W = this.cfg.canvasW, H = this.cfg.canvasH;
    const px = x * W, py = y * H;
    const removed = [];
    for (const id of this.wetOrder) {
      const s = this.strokes.get(id);
      if (s.clientId !== clientId) continue;
      const r = this.cfg.eraserRadiusPx + s.width / 2;
      if (distToPolyline(px, py, s.points, W, H) <= r) removed.push(id);
    }
    if (!removed.length) return [];
    this.wetOrder = this.wetOrder.filter((id) => !removed.includes(id));
    removed.forEach((id) => {
      this.strokes.delete(id);
      this.testStrokes.delete(id);
    });
    this.emit('strokes:remove', { ids: removed });
    return removed;
  }

  /** 운영자: 특정 사용자의 선을 고정 여부와 상관없이 모두 지운다. */
  deleteUser(clientId) {
    const ids = [...this.strokes.values()].filter((s) => s.clientId === clientId).map((s) => s.id);
    if (!ids.length) return 0;
    ids.forEach((id) => this.strokes.delete(id));
    this.dryOrder = this.dryOrder.filter((id) => this.strokes.has(id));
    this.wetOrder = this.wetOrder.filter((id) => this.strokes.has(id));
    const p = this.participants.get(clientId);
    if (p) p.current = null;
    const r = this.recent.get(clientId);
    if (r) r.strokeCount = 0;
    this.emit('canvas:full', this.canvasState());
    this.emitState();
    return ids.length;
  }

  cursors() {
    return [...this.participants.values()]
      .filter((p) => p.cursor && p.connected)
      .map((p) => ({ id: p.clientId.slice(0, 8), color: p.color, ...p.cursor }));
  }

  touchRecent(clientId, color, addStrokes) {
    const r = this.recent.get(clientId) || { clientId, color, strokeCount: 0 };
    r.color = color;
    r.strokeCount += addStrokes;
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
      })),
      queue: this.queue.map((q) => ({ clientId: q.clientId, connected: q.connected })),
      strokeCount: { dry: this.dryOrder.length, wet: this.wetOrder.length },
    };
  }

  adminState() {
    const pub = this.publicState();
    return {
      ...pub,
      participants: pub.participants.map((x) => ({ ...x, latency: summarize(this.participants.get(x.clientId)?.latency.values() || []) })),
      latency: this.latencySummary(),
      target: { ...this.targetState(), summary: this.targetSummary(), physicalWidthM: this.cfg.physicalWidthM, diameterM: this.tt.diameterM },
      brightnessLog: this.brightnessLog.slice(-120),
      recent: [...this.recent.values()].reverse().slice(0, 50),
    };
  }

  emitState() {
    this.emit('state', null);
  }
}

/** 점(px,py)과 정규화 좌표 폴리라인 사이의 최소 거리(px) */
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
