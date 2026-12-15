// 겹빛 실시간 서버: 폰(좌표·버튼) → 서버(규칙) → 표시 화면(렌더링)
// startServer()는 import만으로 서버를 띄우지 않으므로 테스트에서 임의 포트로 켜고 끌 수 있다.
import express from 'express';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Gallery } from './gallery.js';
import { createStore } from './store.js';
import { createSettings } from './settings.js';
import { sanitizeDeviceTest } from '../public/shared/devicetest.js';
import { createMeasure, MEASURE_LABEL, measureText } from './measure.js';
import { checkMeasureNote, noteText } from '../public/shared/measurefmt.js';
import { effectiveTuning, describeTuning, tuningDefault } from './tuning.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 비밀값 비교. 비밀값이 비어 있으면 항상 거짓. 해시끼리 비교해 길이·내용이 시간 차로 새지 않게 한다. */
function sameSecret(given, secret) {
  if (!secret || typeof given !== 'string') return false;
  const h = (s) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(given), h(secret));
}

/**
 * 표시 화면 토큰 정하기: 설정값 → (개발 중) data/.display-token → 새로 만듦.
 * 개발 중에는 만든 토큰을 파일에 남겨 서버를 다시 켜도(npm run dev 포함) 같은 주소를 쓸 수 있게 한다.
 */
function resolveDisplayToken(cfg) {
  if (cfg.displayToken) return { token: cfg.displayToken, how: 'env' };
  const make = () => crypto.randomBytes(9).toString('base64url');
  if (process.env.NODE_ENV === 'production') return { token: make(), how: 'generated' };
  const file = path.join(cfg.dataDir, '.display-token');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved) return { token: saved, how: 'file' };
  } catch { /* 아직 없음 */ }
  const token = make();
  try {
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    fs.writeFileSync(file, token + '\n');
    return { token, how: 'saved' };
  } catch (e) {
    console.warn(`[token] ${file}에 저장하지 못했습니다 (${e.message})`);
    return { token, how: 'generated' };
  }
}

/**
 * 요청이 들어온 주소 (공개 주소를 정하지 않았을 때 QR이 따라가는 주소). 터널은 x-forwarded-* 헤더를 붙인다.
 * @param {{ get?: (h: string) => string|undefined, headers?: object, protocol?: string, secure?: boolean }} req express 요청 또는 socket.io handshake
 */
function requestOrigin(req) {
  const h = (k) => (typeof req.get === 'function' ? req.get(k) : req.headers?.[k]);
  const first = (v) => (typeof v === 'string' ? v.split(',')[0].trim() : '');
  const proto = first(h('x-forwarded-proto')) || req.protocol || (req.secure ? 'https' : 'http');
  return `${proto}://${first(h('x-forwarded-host')) || h('host') || 'localhost'}`;
}

/** 요청한 쪽 IP. 터널(cloudflared·ngrok)은 같은 PC에서 들어오므로 그때만 전달 헤더를 믿는다. */
function clientIp(req) {
  const remote = req.socket.remoteAddress || '';
  const loopback = remote === '::1' || remote.startsWith('127.') || remote.startsWith('::ffff:127.');
  if (!loopback) return remote;
  return req.get('cf-connecting-ip') || req.get('x-forwarded-for')?.split(',')[0].trim() || remote;
}

/**
 * 직접 HTTPS 설정 읽기 (P4 AM). 둘 다 비었으면 null (http). 하나만 있거나 파일을 못 읽으면 이유를 담은 오류.
 * @returns {{ cert: Buffer, key: Buffer, certPath: string, keyPath: string } | null}
 */
export function loadTls(https = {}) {
  const { cert = '', key = '' } = https || {};
  if (!cert && !key) return null;
  if (!cert || !key) throw new Error(`HTTPS_CERT와 HTTPS_KEY를 둘 다 주어야 합니다 (지금: ${cert ? 'HTTPS_CERT만' : 'HTTPS_KEY만'})`);
  const read = (p, name) => {
    try { return fs.readFileSync(p); } catch (e) { throw new Error(`${name} 파일을 읽지 못했습니다: ${p} (${e.code || e.message})`); }
  };
  return { cert: read(cert, 'HTTPS_CERT'), key: read(key, 'HTTPS_KEY'), certPath: cert, keyPath: key };
}

/**
 * 서버를 만들고 cfg.port(또는 port 인자)로 연다. port 0이면 임의 포트.
 * cfg.displayToken이 비어 있으면 resolveDisplayToken()으로 정한다 (반환값의 cfg에 들어 있음).
 * cfg.https.cert·key가 있으면 https로 연다 (반환값 http는 그 https 서버, https: true).
 * @returns {{ http, io, gallery, store, cfg, https: boolean, redirect, close: () => Promise<void> }}
 */
export function startServer(cfg, { port = cfg.port } = {}) {
  const tokenInfo = resolveDisplayToken(cfg);
  cfg = { ...cfg, displayToken: tokenInfo.token };
  const tls = loadTls(cfg.https);
  const app = express();
  // 이름은 http 그대로 (기존 코드·시험 호환). tls가 있으면 node:https 서버이고 Socket.io도 여기에 붙는다
  const http = tls ? createHttpsServer({ cert: tls.cert, key: tls.key }, app) : createServer(app);
  const scheme = tls ? 'https' : 'http';
  const io = new Server(http, { maxHttpBufferSize: 1e6 });
  const store = createStore(cfg);
  // P5 AT-1: clientId → 기종 이름 (data/devices.json). 기기 시험을 보낼 때 기억하고, 그 폰이 다시 붙으면 hello 답에 실어 준다
  const devices = store.readDevices();
  const deviceNameOf = (clientId) => devices.clients[clientId]?.name ?? null;
  const rememberDevice = (clientId, name) => {
    if (!clientId || !name || devices.clients[clientId]?.name === name) return;
    devices.clients[clientId] = { name, t: Date.now() };
    try { store.writeDevices(devices); } catch (e) { console.warn(`[devtest] 기종 이름 저장 실패 (${e.message})`); }
  };
  /** 지금까지 적힌 기종 이름 (최근 것부터, 같은 이름은 한 번). devices.json + 기기 시험 기록 */
  const knownDeviceNames = () => {
    const latest = new Map();
    const add = (name, t) => { if (name && !(latest.get(name) >= t)) latest.set(name, t || 0); };
    for (const v of Object.values(devices.clients)) add(v?.name, v?.t);
    try { for (const r of store.readDeviceTests()) add(r.deviceName, r.t); } catch { /* 읽기 실패면 devices.json만 */ }
    return [...latest].sort((a, b) => b[1] - a[1]).slice(0, cfg.devtest.namesMax ?? 60).map(([name]) => name);
  };
  const timers = []; // close()에서 모두 해제한다

  const phones = io.of('/phone');
  const displays = io.of('/display');
  const admins = io.of('/admin');

  // 운영자 설정 (P2 V-1): data/settings.json → 환경변수 → 기본값 순서 (Q2 = 가)
  const settings = createSettings(cfg);
  const eff = settings.load();
  const persist = (patch) => {
    try {
      settings.set(patch);
    } catch (e) {
      console.warn(`[settings] 저장 실패 (${e.message}). 이번 실행 동안만 적용됩니다`);
    }
  };
  // 실행 중 조정 (P4 AQ): 고급 설정을 반영한 값. 폰 값(cam·fusion)은 /api/config와 'tuning' 알림으로, 서버·표시 화면 값은 바로
  const tuningDefaultOf = (key) => tuningDefault(cfg, key);
  let tuned = effectiveTuning(cfg, settings.tuning);
  let tuningVersion = 0; // 바뀔 때마다 하나씩 (폰 로그·시험용)
  const phoneTuning = () => ({ version: tuningVersion, cam: tuned.cam, fusion: tuned.fusion, physicalWidthM: tuned.physicalWidthM });
  {
    const changed = Object.keys(settings.tuning);
    if (changed.length) console.log(`[tuning] 고급 설정 ${changed.length}개를 settings.json 값으로 (${changed.join(', ')})`);
  }

  // ─── 규칙 엔진과 소켓 연결 ───
  let stateDirty = false;
  let measure = null; // 측정 시험 (P4 AO). 아래에서 만든다
  // engineFallback: cam을 쓸 수 없을 때(camMode off) 내려갈 기본 엔진 = 환경변수·기본값 (cam이면 aim)
  const galleryCfg = { ...cfg, physicalWidthM: tuned.physicalWidthM, aimEngine: eff.aimEngine, camMode: eff.camMode, engineFallback: cfg.aimEngine !== 'cam' ? cfg.aimEngine : 'aim', targetTest: { ...cfg.targetTest, distanceM: eff.targetDistanceM } };
  const gallery = new Gallery(galleryCfg, {
    emit(type, payload, clientId) {
      switch (type) {
        case 'status':
          phones.to(`c:${clientId}`).emit(type, payload);
          break;
        case 'ended':
          phones.to(`c:${clientId}`).emit(type, payload);
          measure?.onLeave(clientId); // 측정 시험 중이던 참여자가 끝나면 그 시험도 끝낸다 (complete: false)
          break;
        case 'state':
          stateDirty = true;
          break;
        case 'engine': // 운영자 토글 (P1): 폰은 새로 시작하는 참여부터 이 엔진을 쓴다
          console.log(`[engine] 기본 입력 엔진 → ${payload.engine}`);
          phones.emit('engine', payload);
          break;
        case 'camMode': // 운영자 토글 (P2): 표시 화면은 표식을 띄우거나 숨기고, 폰은 cam 엔진 허용 여부를 바꾼다
          console.log(`[camMode] 카메라 모드 → ${payload.camMode}`);
          displays.emit('camMode', payload);
          phones.emit('camMode', payload);
          break;
        case 'calibDots': // 운영자 토글 (P2): 표시 화면에 보정 점 9개
          displays.emit('calibDots', payload);
          break;
        case 'mode':
          console.log(`[mode] ${payload.from} → ${payload.mode} (L*=${payload.value.toFixed(1)})`);
          stateDirty = true;
          break;
        // 측정 기록은 파일에만 남긴다 (표시 화면으로 보내지 않음). 쓰기에 실패해도 경고만.
        case 'inputlog':
          appendLog('inputlog', () => store.appendInputLog(payload));
          break;
        case 'targettest':
          appendLog('targettest', () => store.appendTargetTest(payload));
          break;
        default: // stroke:start, stroke:point, strokes:remove, strokes:commit, canvas:full, target, calib, pulse
          displays.emit(type, payload);
      }
    },
  });

  function appendLog(what, write) {
    try {
      write();
    } catch (e) {
      console.warn(`[${what}] 기록 실패 (${e.message})`);
    }
  }

  // 캔버스는 날짜와 상관없이 끝까지 쌓는다 → 마지막으로 저장한 캔버스를 복구
  const saved = store.load();
  if (saved) {
    // 화면 구조가 바뀌기 전(1920×1080 좌표) 데이터는 원본을 보관하고 한 번만 지금 구조로 바꾼다.
    const { data, archived } = store.migrateLayout(saved);
    if (archived) {
      console.log(`[store] 화면 구조 변경 (그림 영역 ${cfg.paint.w}×${cfg.paint.h}): 이전 캔버스(선 ${data.upgradedFrom.strokes}개)를 보관하고 빈 캔버스로 시작합니다`);
      console.log(`[store]   보관: ${archived}`);
    }
    gallery.load(data);
    console.log(`[store] 캔버스 복구: 선 ${gallery.dryOrder.length}개, 색 ${gallery.colors.size}명`);
  }
  // 과녁 표(메모리)를 오늘 기록 파일에서 다시 채운다. 운영자가 '결과 초기화'한 시각 뒤의 시도만 (P2 V-1)
  try {
    const n = gallery.restoreTargetResults(store.readTargetTests(), settings.targetResetAt);
    if (n) console.log(`[targettest] 오늘 과녁 기록 ${n}개를 운영자 표에 다시 채움`);
  } catch (e) {
    console.warn(`[targettest] 오늘 기록을 읽지 못했습니다 (${e.message})`);
  }
  const srcNote = (k) => ({ file: 'settings.json', env: '환경변수', default: '기본값' })[settings.source(k)];
  console.log(`[settings] 엔진 ${gallery.aimEngine}(${srcNote('aimEngine')}) · 측정 거리 ${gallery.targetDistanceM}m(${srcNote('targetDistanceM')}) · 카메라 ${gallery.camMode}(${srcNote('camMode')})`);
  if (gallery.engineDemoted) console.log(`[settings] ⚠ 기본 엔진이 ${gallery.engineDemoted}인데 카메라 모드가 off라서 ${gallery.aimEngine}(으)로 시작합니다 (운영자 화면에서 카메라를 auto로 켜면 ${gallery.engineDemoted}을(를) 다시 고를 수 있음)`);
  const save = () => {
    try {
      return store.save(gallery.serialize());
    } catch (e) {
      // 저장 실패로 서버가 죽지 않게 (다음 주기에 다시 시도)
      console.error('[store] 저장 실패', e.message);
      return null;
    }
  };

  // ─── 공개 주소 (QR이 가리키는 주소, P4 AL-1) ───
  // 우선순위: 환경변수 PUBLIC_URL → data/settings.json publicUrl (운영자 API·터널 스크립트) → 요청이 들어온 주소
  const envPublicUrl = cfg.publicUrl ? cfg.publicUrl.replace(/\/+$/, '') : '';
  /** @returns {{ url: string, source: 'env'|'admin'|'tunnel'|'request' }} */
  function resolvePublicUrl(req) {
    if (envPublicUrl) return { url: envPublicUrl, source: 'env' };
    if (settings.publicUrl) return { url: settings.publicUrl, source: settings.publicUrlBy };
    return { url: requestOrigin(req), source: 'request' };
  }
  /** 운영자 화면·API용: 정해 둔 공개 주소 (요청 주소를 따르면 url null) */
  const publicUrlState = () => ({
    url: envPublicUrl || settings.publicUrl || null,
    source: envPublicUrl ? 'env' : settings.publicUrl ? settings.publicUrlBy : 'request',
    saved: settings.publicUrl, // 파일 값 (환경변수가 있으면 쓰이지 않음)
    savedBy: settings.publicUrlBy,
    envOverride: !!envPublicUrl,
  });
  /**
   * 공개 주소를 바꾸고 연결된 표시 화면에 config를 다시 보낸다 (QR 즉시 갱신). url이 비었으면 지운다.
   * 환경변수 PUBLIC_URL이 있으면 저장은 하되 QR은 환경변수 그대로다 (경고만).
   * @returns {{ ok: boolean, error?: string, warning?: string } & ReturnType<typeof publicUrlState>}
   */
  function setPublicUrl(url, by = 'admin') {
    let ok;
    try {
      ok = settings.setPublicUrl(url, by);
    } catch (e) {
      console.warn(`[publicUrl] 저장 실패 (${e.message})`);
      return { ok: false, error: 'save-failed', ...publicUrlState() };
    }
    if (!ok) return { ok: false, error: 'bad-url', ...publicUrlState() };
    const st = publicUrlState();
    const shown = url ? `${settings.publicUrl} (${by === 'tunnel' ? '터널' : '운영자'})` : '지움 → 요청 주소';
    console.log(`[publicUrl] 공개 주소 ${shown}`);
    if (envPublicUrl) console.warn(`[publicUrl] ⚠ 환경변수 PUBLIC_URL(${envPublicUrl})이 있어 QR은 그 주소를 가리킵니다 (저장한 값은 PUBLIC_URL을 지우면 쓰임)`);
    pushDisplayConfig();
    stateDirty = true;
    return { ok: true, ...(envPublicUrl && { warning: 'env' }), ...st };
  }

  // ─── 측정 시험 (P4 AO) ───
  /** 그 clientId의 폰(탭들)에 보내고 첫 대답을 기다린다. 대답이 없으면 ms 뒤 null */
  const phoneAsk = (clientId, ev, payload, ms) => new Promise((resolve) => {
    phones.to(`c:${clientId}`).timeout(ms).emit(ev, payload, (_err, res) => resolve(res?.[0] ?? null));
  });
  measure = createMeasure({
    cfg,
    gallery,
    phoneAsk,
    save: (rec) => store.appendMeasure(rec),
    notify: (what, rec) => {
      stateDirty = true;
      if (what === 'done') admins.emit('measure', rec);
    },
    now: () => gallery.now(),
    getPhysicalWidthM: () => tuned.physicalWidthM,
    stamp: (t) => store.localStamp(t),
  });
  gallery.pointerTap = measure.onPointer;

  /** 고급 설정이 바뀐 뒤: 서버 값 바로, 표시 화면 표식, 폰에는 다음 참여부터 쓸 값을 알림 */
  function applyTuning() {
    const before = tuned;
    tuned = effectiveTuning(cfg, settings.tuning);
    tuningVersion++;
    gallery.cfg.physicalWidthM = tuned.physicalWidthM; // 과녁 지름·cm 환산 (다음 과녁부터)
    if (before.physicalWidthM !== tuned.physicalWidthM && gallery.target) gallery.moveTarget?.(); // 지금 과녁도 새 지름으로
    if (before.markers !== tuned.markers) displays.emit('markers', { shown: tuned.markers });
    phones.emit('tuning', phoneTuning());
    stateDirty = true;
  }

  // 운영자 화면 상태 = 규칙 엔진 상태 + 설정의 출처 (P2) + 공개 주소 (P4) + 측정 시험 (P4 AO)
  const adminState = () => ({ ...gallery.adminState(), settings: settings.describe(), publicUrl: publicUrlState(), measure: measure.state(), tuning: { items: describeTuning(cfg, settings.tuning), version: tuningVersion } });

  // 상태 요약은 최대 4회/초로 묶어서 보낸다.
  timers.push(setInterval(() => {
    if (!stateDirty) return;
    stateDirty = false;
    displays.emit('state', gallery.publicState());
    admins.emit('state', adminState());
  }, 250));

  // 커서는 cfg.cursorMs(33ms = 30fps)마다 묶어서 보낸다 (유실돼도 괜찮음). 폰이 30Hz로 보내므로 이보다 느리면 안 된다.
  let lastCursorJson = '';
  timers.push(setInterval(() => {
    const cursors = gallery.cursors();
    const json = JSON.stringify(cursors);
    if (json === lastCursorJson) return;
    lastCursorJson = json;
    displays.volatile.emit('cursors', cursors);
  }, cfg.cursorMs ?? 33));

  timers.push(setInterval(() => gallery.tick(), 1000));
  timers.push(setInterval(() => gallery.sweep(), cfg.targetTest.sweepMs)); // 과녁 테스트 시험 획 지우기
  timers.push(setInterval(save, cfg.autosaveMs));

  // 화면 구조 (표시 화면 config 이벤트와 /api/config에 함께 실림)
  const layoutConfig = () => ({
    stage: cfg.stage,
    paint: cfg.paint,
    band: cfg.band,
    markers: cfg.markers,
    calibDots: cfg.calibDots, // 보정 점 9개 (무대 좌표, P2). 녹화 파일에도 들어간다
    physicalWidthM: tuned.physicalWidthM, // P4 AQ: 고급 설정
    clock: cfg.clock,
  });

  // 시계 맞추기 (P0-2): 폰·표시 화면이 emit('clock', t0, ack)하면 서버 시각으로 답한다.
  // 지연 기록(gallery.now() − t)과 같은 시계를 써야 하므로 gallery.now()로 답한다.
  const answerClock = (socket) => socket.on('clock', (_t0, ack) => typeof ack === 'function' && ack(gallery.now()));

  // 폰 한 대(소켓)당 pointer 상한: 토큰 버킷 (초당 perSec개, 한 번에 perSec개까지). 넘치는 것(플러딩)은 조용히 버린다.
  // 정상 폰은 최대 30Hz + 누름/뗌이라 걸리지 않는다.
  const pointerGate = () => {
    const perSec = cfg.pointerLimit?.perSec ?? 45;
    let tokens = perSec;
    let last = Date.now();
    return () => {
      const now = Date.now();
      tokens = Math.min(perSec, tokens + ((now - last) * perSec) / 1000);
      last = now;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    };
  };

  // ─── 소켓: 관객 폰 ───
  phones.on('connection', (socket) => {
    let clientId = null;
    answerClock(socket);
    const allowPointer = pointerGate();

    socket.on('hello', (msg, ack) => {
      clientId = String(msg?.clientId || '').slice(0, 64);
      if (!clientId) return;
      socket.join(`c:${clientId}`);
      gallery.setClientInfo(clientId, { ua: msg.ua, lang: msg.lang });
      gallery.setConnected(clientId, true);
      // engine = 지금 운영자가 정한 기본 입력 엔진 (폰은 새로 참여할 때 쓴다)
      // deviceName: 이 폰이 전에 기기 시험에서 적은 기종 이름 (P5 AT-1, 모르면 null. 폰 저장소가 비었을 때 되살린다)
      ack?.({ status: gallery.statusOf(clientId), sessionMs: cfg.sessionMs, engine: gallery.aimEngine, camMode: gallery.camMode, deviceName: deviceNameOf(clientId) });
      measure.onPhoneHello(clientId); // 측정 시험 중에 다시 붙었으면 시험 전송 규칙을 다시 알린다
    });

    socket.on('join', (msg, ack) => {
      if (!clientId) return;
      ack?.(gallery.join(clientId, msg || {}));
    });

    socket.on('pointer', (msg) => {
      if (!allowPointer()) return;
      if (clientId) gallery.pointer(clientId, msg);
    });
    socket.on('finish', () => clientId && gallery.finish(clientId, 'finished'));
    socket.on('leaveQueue', () => clientId && gallery.leaveQueue(clientId));
    // P1: 보정 단계 {step: 0|1|2|null}, 내 커서 찾기, 입력 정보(inputlog용)
    socket.on('calib', (msg) => clientId && gallery.setCalib(clientId, msg?.step ?? null));
    socket.on('pulse', () => clientId && gallery.pulse(clientId));
    // 기종 이름을 폰이 안 보냈으면 서버가 기억한 이름을 쓴다 (P5 AT-1)
    socket.on('inputinfo', (msg) => clientId && gallery.setInputInfo(clientId, msg?.deviceName || !deviceNameOf(clientId) ? msg : { ...msg, deviceName: deviceNameOf(clientId) }));
    // P3 AI-2: 조준 상태 요약 { tier, state, lockRatio } (폰 한 대당 1초에 1번 이하)
    socket.on('aimstate', (msg) => clientId && gallery.setAimState(clientId, msg));
    // P4 AN: 기기 시험 결과 (폰 ?test=device). 대기열·그리기와 상관없다. 정해진 칸만 남겨 data/devicetests.jsonl에 덧붙인다
    let devtestCount = 0;
    socket.on('devtest', (msg, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (++devtestCount > cfg.devtest.maxPerSocket) return reply({ ok: false, error: 'too-many' });
      const rec = sanitizeDeviceTest(msg);
      if (!rec) return reply({ ok: false, error: 'bad-format' });
      const t = Date.now();
      const full = { t, date: store.localStamp(t), id: crypto.randomBytes(6).toString('base64url'), ...rec };
      try {
        store.appendDeviceTest(full);
      } catch (e) {
        console.warn(`[devtest] 저장 실패 (${e.message})`);
        return reply({ ok: false, error: 'save-failed' });
      }
      rememberDevice(clientId, rec.deviceName);
      console.log(`[devtest] ${rec.deviceName} · ${rec.tier.tier ?? '?'} ${rec.tier.engine ?? ''} · 카메라 ${rec.camMode ?? '?'}`);
      admins.emit('devtest', full);
      reply({ ok: true, id: full.id, date: full.date });
    });

    // P5 AT-1: 기기 시험 화면 '이전 기종 이름 고르기' 목록
    socket.on('deviceNames', (_, ack) => typeof ack === 'function' && ack({ ok: true, names: knownDeviceNames() }));

    socket.on('disconnect', () => {
      if (!clientId) return;
      // 같은 clientId로 다른 탭이 붙어 있으면 연결 유지
      const room = phones.adapter.rooms.get(`c:${clientId}`);
      if (!room || room.size === 0) gallery.setConnected(clientId, false);
    });
  });

  // ─── 소켓: 표시 화면 (토큰 인증: 아무나 명도를 보내 회복 모드를 켜지 못하게) ───
  displays.use((socket, next) => {
    if (sameSecret(socket.handshake.auth?.token, cfg.displayToken)) return next();
    next(new Error('unauthorized'));
  });
  /** 표시 화면 config (접속할 때, 공개 주소가 바뀔 때 다시) */
  const displayConfig = (socket) => {
    const pub = resolvePublicUrl(socket.handshake);
    return {
      w: cfg.canvasW,
      h: cfg.canvasH,
      brightnessIntervalMs: cfg.brightnessIntervalMs,
      snapshotMs: cfg.snapshotMs,
      latencyReportMs: cfg.latency.reportMs,
      latencyMaxMs: cfg.latency.maxMs,
      latencyWindowMs: cfg.latency.displayWindowMs, // 최근 이 시간 안에 그린 값만 보고 (P1)
      cursorInterp: cfg.cursorInterp, // 커서 보간 (P1)
      pulseMs: cfg.pulse?.durationMs, // 내 커서 찾기 확산 링 시간
      camMode: gallery.camMode, // P2: auto면 표식을 띄운다. 바뀌면 'camMode' 이벤트
      calibDotsOn: gallery.calibDotsOn, // P2: 보정 점. 바뀌면 'calibDots' 이벤트
      markersShown: tuned.markers, // P4 AQ: 고급 설정 '표식 표시'. 바뀌면 'markers' 이벤트
      publicUrl: pub.url, // P4 AL: QR이 가리키는 주소. 바뀌면 config를 다시 보낸다 (표시 화면이 QR을 새로 받고 경고를 정함)
      publicUrlSource: pub.source,
      ...layoutConfig(),
    };
  };
  function pushDisplayConfig() {
    for (const s of displays.sockets.values()) s.emit('config', displayConfig(s));
  }
  displays.on('connection', (socket) => {
    socket.emit('config', displayConfig(socket));
    socket.emit('canvas:full', gallery.canvasState());
    socket.emit('state', gallery.publicState());
    // 커서는 바뀔 때만 보내므로, 새로 붙은 화면에는 지금 목록을 바로 준다 (빈 목록이어도).
    socket.emit('cursors', gallery.cursors());
    lastCursorJson = '';
    socket.emit('target', gallery.targetState());
    for (const c of gallery.calibState()) socket.emit('calib', c); // 지금 보정 중인 사람의 링
    answerClock(socket);
    socket.on('brightness', (msg) => gallery.setBrightness(msg));
    socket.on('latency', (msg) => gallery.setDisplayLatency(socket.id, msg || {}));
    socket.on('disconnect', () => gallery.dropDisplay(socket.id));
  });

  // ─── 소켓: 운영자 ───
  admins.use((socket, next) => {
    if (sameSecret(socket.handshake.auth?.password, cfg.adminPassword)) return next();
    next(new Error('unauthorized'));
  });
  admins.on('connection', (socket) => {
    socket.emit('state', adminState());
    const log = (what) => console.log(`[admin] ${what}`);
    socket.on('deleteUser', ({ clientId }, ack) => {
      const n = gallery.deleteUser(clientId);
      log(`선 삭제 ${clientId.slice(0, 8)} (${n}개)`);
      ack?.({ deleted: n });
    });
    socket.on('endSession', ({ clientId }) => gallery.finish(clientId, 'admin'));
    socket.on('setArtist', ({ clientId, on }) => gallery.setArtist(clientId, on));
    socket.on('resetCanvas', (_, ack) => {
      const file = store.archive(gallery.serialize());
      gallery.clearCanvas(); // 사람의 색(gallery.colors)은 지우지 않는다
      save();
      log(`캔버스 초기화 (보관: ${file})`);
      ack?.({ archived: file });
    });
    socket.on('saveNow', (_, ack) => ack?.({ file: save() }));
    // 과녁 테스트 (P0-2)
    socket.on('targetTest', (msg, ack) => {
      const st = gallery.setTargetTest(!!msg?.on);
      log(`과녁 테스트 ${st.on ? '시작' : '끝'}`);
      ack?.(st);
    });
    socket.on('targetReset', (_, ack) => {
      gallery.resetTargetResults();
      persist({ targetResetAt: gallery.now() }); // 다시 켜도 초기화 전 시도는 표에 채우지 않는다
      log('과녁 테스트 결과 초기화 (파일 기록은 그대로)');
      ack?.({ ok: true });
    });
    socket.on('targetResults', (_, ack) => ack?.(gallery.targetResults));
    // P1: 측정 거리(m), 기본 입력 엔진 (새로 시작하는 참여부터). P2: 바꾸면 data/settings.json에 남는다
    socket.on('targetDistance', (msg, ack) => {
      const ok = gallery.setTargetDistance(msg?.m);
      if (ok) {
        persist({ targetDistanceM: gallery.targetDistanceM });
        log(`과녁 측정 거리 ${gallery.targetDistanceM}m`);
      }
      ack?.({ ok, distanceM: gallery.targetDistanceM });
    });
    socket.on('setEngine', (msg, ack) => {
      const ok = gallery.setAimEngine(msg?.engine);
      if (ok) {
        persist({ aimEngine: gallery.aimEngine });
        log(`기본 입력 엔진 ${gallery.aimEngine}`);
      }
      // cam(P2)·fused·auto(P3)는 카메라 모드 auto일 때만
      ack?.({ ok, engine: gallery.aimEngine, ...(!ok && ['cam', 'fused', 'auto'].includes(msg?.engine) && { reason: 'camMode' }) });
    });
    // P2: 카메라 모드 'off' | 'auto'
    socket.on('setCamMode', (msg, ack) => {
      const before = gallery.aimEngine;
      const engineIsDefault = settings.source('aimEngine') === 'default'; // 파일·환경변수 어디에도 엔진이 없다
      const ok = gallery.setCamMode(msg?.camMode);
      if (ok) {
        persist({ camMode: gallery.camMode });
        // P3: 엔진을 아무도 정하지 않았으면 기본값을 따른다 = 카메라 auto면 '자동 (등급 판단)', off면 원래 기본값 (저장하지 않음)
        if (engineIsDefault) gallery.setAimEngine(settings.get('aimEngine'));
        // 정한 엔진이 카메라 엔진이었는데 카메라를 끄면 그 전 엔진으로 내려간다 (그것도 저장, P2)
        else if (gallery.aimEngine !== before) persist({ aimEngine: gallery.aimEngine });
        log(`카메라 모드 ${gallery.camMode}${gallery.aimEngine !== before ? ` · 기본 입력 엔진 ${before} → ${gallery.aimEngine}` : ''}`);
      }
      ack?.({ ok, camMode: gallery.camMode, engine: gallery.aimEngine });
    });
    // P2: 보정 점 9개 (녹화 시험용, 저장하지 않음)
    // P4 AL-1: 공개 주소 (QR). url ''이면 지움 (요청 주소를 따름)
    socket.on('setPublicUrl', (msg, ack) => {
      const r = setPublicUrl(typeof msg?.url === 'string' ? msg.url : null, 'admin');
      log(`공개 주소 ${r.ok ? r.url ?? '(요청 주소)' : `거절 (${r.error})`}`);
      ack?.(r);
    });
    // P4 AN: 기기 시험 목록 (최신부터)
    socket.on('devtests', (_, ack) => {
      let list = [];
      try { list = store.readDeviceTests(); } catch (e) { console.warn(`[devtest] 읽기 실패 (${e.message})`); }
      ack?.({ ok: true, list: list.reverse().slice(0, cfg.devtest.listMax) });
    });
    // P4 AO: 측정 시험. 시작 {kind, clientId} → {ok, id, durationMs} | {ok:false, error}. 끝(기록) · 버림(기록 안 함)
    socket.on('measureStart', async (msg, ack) => {
      const kind = String(msg?.kind || ''), id = String(msg?.clientId || '');
      const r = await measure.start(kind, id);
      log(`측정 시험 ${MEASURE_LABEL[kind] ?? kind} ${id.slice(0, 8)} ${r.ok ? '시작' : `거절 (${r.error})`}`);
      ack?.(r);
    });
    socket.on('measureStop', async (_, ack) => {
      const r = await measure.finish('stop');
      if (r.record) log(`측정 시험 끝: ${measureText(r.record)}`);
      ack?.(r);
    });
    socket.on('measureCancel', async (_, ack) => {
      const r = await measure.finish('cancel');
      if (r.ok) log('측정 시험 버림 (기록 안 함)');
      ack?.(r);
    });
    // P5 AT-5: 10분 시험 기록에 배터리 %(시작·끝)·발열을 적는다 (data/measure/notes.jsonl). 그 기록이 있어야 받는다
    socket.on('measureNote', (msg, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const n = checkMeasureNote(msg);
      if (n.error) return reply({ ok: false, error: n.error });
      let rec = null;
      try { rec = store.readMeasures().find((r) => r.id === n.id); } catch (e) { console.warn(`[measure] 읽기 실패 (${e.message})`); }
      if (!rec) return reply({ ok: false, error: 'no-record' });
      const note = { t: Date.now(), ...n };
      try { store.appendMeasureNote(note); } catch (e) { console.warn(`[measure] 메모 저장 실패 (${e.message})`); return reply({ ok: false, error: 'save-failed' }); }
      const merged = { ...rec, operator: { batteryStartPct: n.batteryStartPct, batteryEndPct: n.batteryEndPct, heat: n.heat, t: note.t } };
      log(`측정 시험 메모 ${n.id}: ${noteText(merged.operator) || '비움'}`);
      admins.emit('measureNote', merged);
      reply({ ok: true, record: merged });
    });
    socket.on('measureList', (_, ack) => {
      let list = [];
      try { list = store.readMeasures(); } catch (e) { console.warn(`[measure] 읽기 실패 (${e.message})`); }
      ack?.({ ok: true, list: list.reverse().slice(0, cfg.measure.listMax) });
    });
    // P4 AQ: 고급 설정. 범위 밖·모르는 키는 거절. 폰 값은 새로 시작하는 참여부터
    const tuningReply = (r) => ({ ...r, items: describeTuning(cfg, settings.tuning), version: tuningVersion });
    socket.on('tuningSet', (msg, ack) => {
      let r;
      try { r = settings.setTuning(String(msg?.key ?? ''), msg?.value, tuningDefaultOf); } catch (e) { r = { ok: false, error: 'save-failed' }; console.warn(`[tuning] 저장 실패 (${e.message})`); }
      if (r.ok && r.changed) { applyTuning(); log(`고급 설정 ${msg.key} = ${JSON.stringify(r.value)}`); }
      ack?.(tuningReply(r));
    });
    socket.on('tuningReset', (msg, ack) => {
      let keys = [];
      try { keys = settings.resetTuning(msg?.key ? String(msg.key) : null, tuningDefaultOf); } catch (e) { console.warn(`[tuning] 저장 실패 (${e.message})`); return ack?.(tuningReply({ ok: false, error: 'save-failed' })); }
      if (keys.length) { applyTuning(); log(`고급 설정 기본값으로: ${keys.join(', ')}`); }
      ack?.(tuningReply({ ok: true, reset: keys }));
    });
    socket.on('settingsExport', (_, ack) => ack?.({ ok: true, json: settings.exportJson() }));
    socket.on('settingsImport', (msg, ack) => {
      let obj = msg?.json;
      if (typeof obj === 'string') { try { obj = JSON.parse(obj); } catch { return ack?.({ ok: false, errors: ['JSON 형식이 아닙니다'] }); } }
      let r;
      try { r = settings.importJson(obj, tuningDefaultOf); } catch (e) { console.warn(`[settings] 불러오기 저장 실패 (${e.message})`); return ack?.({ ok: false, errors: ['저장하지 못했습니다'] }); }
      if (r.ok) {
        const v = settings.values();
        gallery.setCamMode(v.camMode);
        gallery.setAimEngine(v.aimEngine);
        gallery.setTargetDistance(v.targetDistanceM);
        applyTuning();
        log(`설정 불러오기: 바뀐 것 ${r.changes.length ? r.changes.join(', ') : '없음'}`);
      }
      ack?.(r);
    });
    socket.on('settingsHistory', (_, ack) => {
      let list = [];
      try { list = store.readJsonlFile(settings.historyFile); } catch (e) { console.warn(`[settings] 이력 읽기 실패 (${e.message})`); }
      ack?.({ ok: true, list: list.reverse().slice(0, 200) });
    });
    // P4 AP: 결정 보드 자료. 판정은 운영자 화면이 public/shared/board.js로 한다 (Node 시험과 같은 코드)
    socket.on('board', (_, ack) => {
      const read = (what, fn) => { try { return fn(); } catch (e) { console.warn(`[board] ${what} 읽기 실패 (${e.message})`); return []; } };
      const targets = read('과녁', () => store.readAllTargetTests()).map((r) => ({ t: r.t, src: r.src, success: !!r.success, distanceM: r.distanceM ?? null, moved: !!r.moved, deviceName: r.deviceName ?? null, engine: r.engine ?? null, posture: r.posture ?? null }));
      const measures = read('측정 시험', () => store.readMeasures());
      const sessions = read('참여 기록', () => store.readAllInputLogs()).filter((r) => r.latency?.p95 != null).map((r) => ({ t: r.t, engine: r.engine ?? null, deviceName: r.deviceName ?? null, p95: r.latency.p95, posture: r.posture ?? null }));
      ack?.({ ok: true, criteria: cfg.criteria, targets, measures, sessions });
    });
    // P4 AO: 과녁 '옆으로 1m 이동 후' (켠 동안 시작한 시도에 moved: true)
    socket.on('targetMoved', (msg, ack) => {
      const on = gallery.setTargetMoved(!!msg?.on);
      log(`과녁 '옆으로 1m 이동 후' ${on ? '켬' : '끔'}`);
      ack?.({ ok: true, moved: on });
    });
    socket.on('setCalibDots', (msg, ack) => {
      gallery.setCalibDots(!!msg?.on);
      log(`보정 점 ${gallery.calibDotsOn ? '켬' : '끔'}`);
      ack?.({ ok: true, on: gallery.calibDotsOn });
    });
    // P2: 운영자 설정을 환경변수(없으면 기본값)로 되돌린다 = settings.json에서 그 값들을 지운다
    socket.on('revertSettings', (_, ack) => {
      let v;
      try {
        v = settings.revert();
      } catch (e) {
        console.warn(`[settings] 되돌리기 저장 실패 (${e.message})`);
        v = settings.values();
      }
      gallery.setCamMode(v.camMode);
      gallery.setAimEngine(v.aimEngine);
      gallery.setTargetDistance(v.targetDistanceM);
      stateDirty = true;
      log(`설정 되돌리기: 엔진 ${gallery.aimEngine} · 측정 거리 ${gallery.targetDistanceM}m · 카메라 ${gallery.camMode}`);
      ack?.({ ok: true, settings: settings.describe() });
    });
  });

  // ─── HTTP ───
  app.disable('x-powered-by');
  const pub = path.join(root, 'public');
  const page = (file) => (_req, res) => res.sendFile(path.join(pub, file));
  app.get('/', page('phone/index.html'));
  app.get('/display', page('display/index.html'));
  app.get('/admin', page('admin/index.html'));
  app.use(express.static(pub, { extensions: ['html'] }));
  app.use('/vendor/mixbox', express.static(path.join(root, 'node_modules/mixbox')));
  app.use('/vendor/tasks-vision', express.static(path.join(root, 'node_modules/@mediapipe/tasks-vision')));
  app.use('/vendor/socket.io', express.static(path.join(root, 'node_modules/socket.io/client-dist')));

  const publicUrl = (req) => resolvePublicUrl(req).url;

  // 표시 화면은 공개 주소가 바뀌면 ?u=<주소>를 바꿔 다시 받는다 (캐시 피하기용, 내용은 늘 서버가 정한 주소)
  app.get('/qr.svg', async (req, res) => {
    const svg = await QRCode.toString(publicUrl(req) + '/', { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
  });

  // 공개 주소 (P4 AL-1): 운영자 비밀번호(X-Admin-Password 헤더)가 있어야 한다. 터널 스크립트(npm run tunnel)가 쓴다.
  //  GET  → { url, source, saved, savedBy, envOverride, displayToken, port, https }
  //  POST { url, by?: 'admin'|'tunnel' } → 바꾸고 연결된 표시 화면에 config를 다시 보낸다. url ''이면 지움 (요청 주소로)
  const adminOnly = (req, res, next) => (sameSecret(req.get('x-admin-password'), cfg.adminPassword) ? next() : res.status(401).json({ ok: false, error: 'unauthorized' }));
  const serverInfo = () => ({ displayToken: cfg.displayToken, port: http.address()?.port ?? null, https: !!tls });
  app.get('/api/admin/public-url', adminOnly, (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ ok: true, ...publicUrlState(), ...serverInfo() });
  });
  app.post('/api/admin/public-url', adminOnly, express.json({ limit: '4kb' }), (req, res) => {
    const by = req.body?.by === 'tunnel' ? 'tunnel' : 'admin';
    const r = setPublicUrl(typeof req.body?.url === 'string' ? req.body.url : null, by);
    res.status(r.ok ? 200 : 400).set('Cache-Control', 'no-store').json({ ...r, ...serverInfo() });
  });

  app.get('/api/config', (req, res) => {
    res.json({
      publicUrl: publicUrl(req),
      sessionMs: cfg.sessionMs,
      maxActive: cfg.maxActive,
      supabase: cfg.supabaseUrl ? { url: cfg.supabaseUrl, anonKey: cfg.supabaseAnonKey } : null,
      // 겨누기 입력 (P1): 지금 기본 엔진, 자이로 엔진 수치
      aimEngine: gallery.aimEngine,
      gyro: cfg.gyro,
      camMode: gallery.camMode, // P2: 'off' | 'auto'
      cam: tuned.cam, // P2: 카메라 추적 수치 (P4 AQ: 고급 설정 반영)
      fusion: tuned.fusion, // P3: 융합·조준 상태·기기 등급 수치 (폰 fusion-core·capability). P4 AQ: 고급 설정 반영
      tuningVersion, // P4 AQ: 고급 설정 판 (바뀔 때마다 하나씩, 'tuning' 알림과 같은 수)
      devtest: { camMeasureMs: cfg.devtest.camMeasureMs }, // P4 AN: 폰 ?test=device 카메라 측정 시간
      ...layoutConfig(),
    });
  });

  // 폰의 테스트·시연용 주소 옵션(?reset, ?hue)을 열어도 되는지 확인.
  // 토큰을 마구 넣어 보지 못하게 IP별로 시도 횟수를 센다 (의존성 없이 메모리에).
  const debugHits = new Map(); // ip → { n, since }
  timers.push(setInterval(() => debugHits.clear(), cfg.debugCheckLimit.clearMs));
  app.get('/api/debug-check', (req, res) => {
    const { max, windowMs } = cfg.debugCheckLimit;
    const ip = clientIp(req);
    const now = Date.now();
    let hit = debugHits.get(ip);
    if (!hit || now - hit.since >= windowMs) debugHits.set(ip, (hit = { n: 0, since: now }));
    res.set('Cache-Control', 'no-store');
    if (++hit.n > max) {
      res.set('Retry-After', String(Math.ceil((hit.since + windowMs - now) / 1000)));
      return res.status(429).json({ ok: false, error: 'too-many-requests' });
    }
    res.json({ ok: sameSecret(req.query.token, cfg.debugToken) });
  });

  // 표시 화면이 주기적으로 올리는 캔버스 스냅샷 (타임랩스 재료). 본문을 읽기 전에 토큰부터 확인한다.
  const displayOnly = (req, res, next) => (sameSecret(req.get('x-display-token'), cfg.displayToken) ? next() : res.status(401).end());
  app.post('/api/snapshot', displayOnly, express.raw({ type: 'image/jpeg', limit: '20mb' }), (req, res) => {
    if (!req.body?.length) return res.status(400).end();
    res.json({ file: store.saveSnapshot(req.body) });
  });
  // 최신 스냅샷 (운영자 화면 미리보기): ?key= 운영자 비밀번호 또는 표시 화면 토큰
  app.get('/api/snapshot/latest.jpg', (req, res) => {
    const key = req.query.key;
    if (!sameSecret(key, cfg.adminPassword) && !sameSecret(key, cfg.displayToken)) return res.status(401).end();
    const f = store.latestSnapshotPath();
    if (!fs.existsSync(f)) return res.status(404).end();
    res.set('Cache-Control', 'no-store').sendFile(f);
  });

  // http → https 넘기기 (P4 AM): HTTP_REDIRECT_PORT가 있을 때만. 경로·물음표 뒤는 그대로, 호스트는 요청 그대로 (포트만 https 포트로)
  let redirect = null;
  if (tls && cfg.https?.redirectPort) {
    redirect = createServer((req, res) => {
      const host = String(req.headers.host || 'localhost').replace(/:\d+$/, '');
      const p = http.address()?.port;
      const location = `https://${host}${p && p !== 443 ? `:${p}` : ''}${req.url || '/'}`;
      res.writeHead(308, { Location: location, 'Cache-Control': 'no-store' }).end();
    });
    redirect.on('error', (e) => console.warn(`[https] http 넘기기 포트 ${cfg.https.redirectPort}을 열지 못했습니다 (${e.code || e.message})`));
    redirect.listen(cfg.https.redirectPort, () => console.log(`  ℹ http://…:${redirect.address().port} 으로 들어오면 https로 넘깁니다 (HTTP_REDIRECT_PORT)`));
  }

  http.listen(port, () => {
    const actualPort = http.address().port;
    console.log(`겹빛 서버 실행 중 → ${scheme}://localhost:${actualPort}`);
    console.log(`  관객 폰:    /          운영자: /admin`);
    console.log(`  표시 화면: ${scheme}://localhost:${actualPort}/display?token=${encodeURIComponent(cfg.displayToken)}`);
    if (tls) console.log(`  ℹ 직접 HTTPS: ${tls.certPath} (인증서 이름과 같은 주소로 열어야 폰이 경고 없이 엽니다. docs/현장_HTTPS.md)`);
    const tokenNote = {
      file: 'ℹ DISPLAY_TOKEN 미설정: data/.display-token의 토큰을 다시 씁니다',
      saved: 'ℹ DISPLAY_TOKEN 미설정: 토큰을 새로 만들어 data/.display-token에 저장했습니다 (다음 실행부터 같은 주소)',
      generated: 'ℹ DISPLAY_TOKEN 미설정: 이번 실행용 토큰을 만들었습니다 (서버를 다시 켜면 바뀜)',
    }[tokenInfo.how];
    if (tokenNote) console.log(`  ${tokenNote}`);
    if (cfg.adminPassword === 'gyeopbit') console.log('  ⚠ ADMIN_PASSWORD 기본값 사용 중');
    const pub = publicUrlState();
    if (pub.source === 'env') console.log(`  ℹ 공개 주소(QR): ${pub.url} (환경변수 PUBLIC_URL)`);
    else if (pub.url) console.log(`  ℹ 공개 주소(QR): ${pub.url} (settings.json, 운영자가 넣음)`);
    else console.log('  ℹ 공개 주소 미설정: QR은 표시 화면을 연 주소를 따라갑니다. 폰 시험은 npm run dev:phone (터널 + QR 자동)');
  });

  return {
    http,
    /** P4 AM: 직접 HTTPS로 열었는지 */
    https: !!tls,
    /** P4 AM: http → https 넘기기 서버 (없으면 null) */
    redirect,
    io,
    gallery,
    store,
    cfg,
    /** P4 AL-1: 공개 주소 바꾸기 (같은 프로세스의 터널 스크립트가 부름). url ''·null이면 지움 */
    setPublicUrl,
    publicUrlState,
    /** 지금 캔버스를 저장 (터널 스크립트가 Ctrl+C 때 부름). 실패하면 null */
    saveNow: save,
    /** P4 AO: 측정 시험 관리 (시험용) */
    measure,
    /** 주기 작업을 멈추고 소켓·HTTP 서버를 닫는다. 저장은 하지 않는다 (필요하면 호출하는 쪽에서). */
    async close() {
      for (const t of timers) clearInterval(t);
      timers.length = 0;
      measure.dispose(); // 진행 중인 측정 시험은 기록하지 않고 버린다
      await new Promise((resolve) => io.close(() => resolve())); // 모든 소켓을 끊고 http.close()까지 부른다
      if (http.listening) await new Promise((resolve) => http.close(() => resolve()));
      if (redirect?.listening) await new Promise((resolve) => redirect.close(() => resolve()));
    },
  };
}
