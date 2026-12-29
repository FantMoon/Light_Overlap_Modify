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
import { Gallery, strokeTouchesBox, insideShare } from './gallery.js';
import { createStore } from './store.js';
import { createCanvasLog } from './canvas.js';
import { createSettings } from './settings.js';
import { sanitizeDeviceTest } from '../public/shared/devicetest.js';
import { createMeasure, MEASURE_LABEL, measureText } from './measure.js';
import { checkMeasureNote, noteText } from '../public/shared/measurefmt.js';
import { phoneJoinUrl } from '../public/shared/publicurl.js';
import { createBackup } from './backup.js';
import { siteChecks, estimateDataBytes, DEFAULT_ADMIN_PASSWORD } from '../public/shared/sitecheck.js';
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

/**
 * 요청한 쪽 IP (Express 요청·Socket.io handshake 모두).
 * 운영 모드(Fly): 프록시가 붙이는 Fly-Client-IP를 우선 쓴다 (직접 들어오는 길이 없어 속일 수 없다).
 * 그 밖에는 터널(cloudflared·ngrok)이 같은 PC에서 들어올 때만 전달 헤더를 믿는다.
 */
export function clientIp(req, env = process.env) {
  const h = (k) => (typeof req.get === 'function' ? req.get(k) : req.headers?.[k]);
  const remote = req.socket?.remoteAddress || req.conn?.remoteAddress || req.address || '';
  if (env.NODE_ENV === 'production') {
    const fly = h('fly-client-ip');
    if (typeof fly === 'string' && fly.trim()) return fly.trim();
  }
  const loopback = remote === '::1' || remote.startsWith('127.') || remote.startsWith('::ffff:127.');
  if (!loopback) return remote;
  return h('cf-connecting-ip') || h('x-forwarded-for')?.split(',')[0].trim() || remote;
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
  // P6 Fly: 운영 모드에서만 프록시 뒤라고 믿는다 (req.protocol·req.ip가 X-Forwarded-*를 따름). 개발은 그대로
  if (process.env.NODE_ENV === 'production') app.set('trust proxy', true);
  // 이름은 http 그대로 (기존 코드·시험 호환). tls가 있으면 node:https 서버이고 Socket.io도 여기에 붙는다
  const http = tls ? createHttpsServer({ cert: tls.cert, key: tls.key }, app) : createServer(app);
  const scheme = tls ? 'https' : 'http';
  const io = new Server(http, { maxHttpBufferSize: 1e6 });
  const store = createStore(cfg);
  // P5 AU-3: 캔버스 = 마른 획 추가 기록 + 구운 층 (server/canvas.js). 갤러리는 마지막 구운 층 뒤 획만 메모리에 둔다
  const canvas = createCanvasLog(cfg, { store });
  let userDeleted = null; // gallery.deleteUser가 낸 'user:deleted' 처리 결과 (같은 호출 안에서 운영자 답에 씀)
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
  let rosterDirty = false;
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
        // 3차 피드백: 명단은 바뀐 때만, 아래 0.25초 묶음에서 한 번에 (상태 요약에 매번 싣지 않는다)
        case 'roster':
          rosterDirty = true;
          break;
        case 'own:start': // 그 사람 폰에만: 패드의 획 번호 ↔ 서버 획, 지워진 내 획
        case 'own:remove':
          phones.to(`c:${clientId}`).emit(type, payload);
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
        case 'joinPaused': // P5 AY-2 비상 스위치: 폰은 '잠시 참여를 멈췄어요' 한 줄
          phones.emit('joinPaused', payload);
          stateDirty = true;
          break;
        case 'mode':
          console.log(`[mode] ${payload.from} → ${payload.mode} (L*=${payload.value.toFixed(1)})`);
          stateDirty = true;
          break;
        // P5 AU-3: 마른 획은 바로 기록 파일에 덧붙이고 (Q3 가), 표시 화면에는 ids·ns만 (strokes는 서버 안에서만)
        case 'strokes:commit':
          canvas.append(payload.strokes);
          writeWet(true);
          displays.emit('strokes:commit', { ids: payload.ids, ns: payload.ns });
          maybeRequestBake();
          trimMemory();
          break;
        case 'canvas:full': // 운영자 '캔버스 초기화' 등: 구운 층·기록 범위 정보를 붙여 보낸다
          displays.emit('canvas:full', fullState());
          break;
        case 'user:deleted':
          userDeleted = onUserDeleted(payload);
          break;
        // 측정 기록은 파일에만 남긴다 (표시 화면으로 보내지 않음). 쓰기에 실패해도 경고만.
        case 'inputlog':
          appendLog('inputlog', () => store.appendInputLog(payload));
          break;
        case 'targettest':
          appendLog('targettest', () => store.appendTargetTest(payload));
          break;
        // 개선안: 다른 사람 선과 겹침 → 표시 화면은 그 자리에 잠깐 빛, 두 사람의 폰은 '새 색이 생겼어요' (상대 색을 알려 줌)
        case 'overlap': {
          const { to, ...pub } = payload;
          displays.emit('overlap', pub);
          for (const c of to) {
            const mine = c.startsWith(pub.a.id) ? pub.a : pub.b;
            const other = mine === pub.a ? pub.b : pub.a;
            phones.to(`c:${c}`).emit('overlap', { x: pub.x, y: pub.y, mine: mine.color, other: other.color, otherNo: other.no, first: pub.first });
          }
          break;
        }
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

  // 캔버스는 날짜와 상관없이 끝까지 쌓는다 → 기록 파일에서 복구 (마지막 구운 층 뒤 줄만 읽음, P5 AU-3)
  // 이전 형식(current.json에 모든 획)이면 한 번만 옮기고 원본은 archive/에 (화면 구조 이전도 그 안에서)
  let canvasOpened = null; // 시작할 때 읽은 것 (scale-test·현장 점검)
  {
    const t0 = Date.now();
    const opened = canvas.open();
    gallery.loadTail(opened);
    canvasOpened = { ms: Date.now() - t0, migrated: opened.migrated, restoredWet: opened.restoredWet, bake: opened.bake, readBytes: opened.readBytes, tail: opened.tail.length, head: opened.head, dryTotal: opened.dryTotal };
    if (opened.head || opened.colors.length) {
      console.log(`[store] 캔버스 복구: 선 ${opened.dryTotal}개 (메모리 ${opened.tail.length}개, 구운 층 ${opened.bake ?? '없음'}, 읽은 기록 ${(opened.readBytes / 1e6).toFixed(1)}MB), 색 ${gallery.colors.size}명 · ${Date.now() - t0}ms`
        + `${opened.restoredWet ? ` · 그리던 획 ${opened.restoredWet}개 되살림` : ''}`);
    }
  }
  /** canvas:full = 갤러리 상태(dry = 메모리의 마지막 획들, wet) + 구운 층·기록 범위 (P5 AU-3) */
  const fullState = () => {
    const st = gallery.canvasState();
    const { dry, extra } = canvas.fullInfo(st.dry);
    return { ...st, dry, ...extra };
  };
  /** 운영자 삭제 뒤: 메모리 밖까지 지우고, 마른 획이 있었으면 표시 화면에 그 자리만 다시 그리게 한다 */
  function onUserDeleted({ clientId, memDry, wetIds }) {
    let r;
    try {
      r = canvas.deleteUser(clientId, { memDry, wetIds });
    } catch (e) {
      console.error(`[canvas] ⚠ 삭제 기록 실패 (${e.message}) — 표시 화면은 지금 메모리 기준으로 다시 그림`);
      displays.emit('canvas:full', fullState());
      return { count: memDry.length + wetIds.length, error: e.message };
    }
    repairDisplays(r);
    return r;
  }
  /** 마른 획을 지운 뒤: 표시 화면이 B(없으면 빈 종이)에서 시작해 상자와 겹치는 획만 다시 그려 그 상자만 바꿔 끼운다 */
  function repairDisplays(r) {
    if (r.disk) gallery.dryTotal = canvas.dryTotal;
    if (!r.dry) return;
    const B = canvas.bakeRef();
    displays.emit('canvas:repair', { boxes: r.boxes, bake: B, from: (B?.n ?? 0) + 1, to: canvas.head, epoch: canvas.epoch, deleted: r.dry, invalidated: r.invalidated });
    maybeRequestBake(true);
  }
  /** 디스크(기록 파일)에만 있는 마른 획 읽기: 번호 목록 중 상자 box(px)와 겹치는 것 */
  async function readDiskStrokes(ns, box) {
    if (!ns.length) return [];
    const want = new Set(ns);
    const chunks = [];
    await canvas.streamRange({ from: Math.min(...ns), to: Math.max(...ns), boxes: [box] }, (c) => { chunks.push(c); }, () => []);
    const out = [];
    for (const line of chunks.join('').split('\n')) {
      if (!line) continue;
      try { const st = JSON.parse(line); if (want.has(st.n)) out.push({ ...st, dry: true }); } catch { /* 깨진 줄은 건너뜀 */ }
    }
    return out;
  }
  /** 화면에 보낼 만큼 점을 솎는다 (운영자 미리 보기 강조용) */
  const thinPoints = (pts, max = 160) => (pts.length <= max ? pts : Array.from({ length: max }, (_, i) => pts[Math.round((i * (pts.length - 1)) / (max - 1))]));
  /**
   * 개선안(2차 피드백): 운영자 획 고르기. box = [x0,y0,x1,y1] (그림 영역 0~1). 누른 자리면 작은 상자, 끌어서 고르면 큰 상자.
   * 메모리(그리는 중·최근 마른 획) + 기록 파일(오래된 마른 획) 모두에서, 위에 그려진 것부터.
   */
  async function pickStrokes(box) {
    const W = cfg.canvasW, H = cfg.canvasH;
    const b = box.map((v, i) => Math.min(1, Math.max(0, Number(v))) * (i % 2 ? H : W));
    const px = [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
    const mem = gallery.strokesInBox(px);
    const memN = new Set(mem.map((st) => st.n).filter((n) => n != null));
    const ns = canvas.strokesIn(px).filter((n) => !memN.has(n));
    const disk = (await readDiskStrokes(ns.slice(0, 150), px)).filter((st) => strokeTouchesBox(st, px, W, H)).sort((a, c) => c.n - a.n);
    const all = [...mem, ...disk];
    const max = cfg.admin?.pickMax ?? 60;
    const items = all.slice(0, max).map((st) => ({
      id: st.id, n: st.n ?? null, dry: !!st.dry, clientId: st.clientId, no: gallery.colors.get(st.clientId)?.no ?? null, name: gallery.colors.get(st.clientId)?.name ?? null,
      color: st.color, style: st.style ?? 'brush', width: st.width, inside: +insideShare(st, px, W, H).toFixed(2), points: thinPoints(st.points),
    }));
    return { items, more: Math.max(0, all.length - max) };
  }
  /** 운영자가 고른 획들을 지운다. items = [{ id, n }]. 메모리의 획은 갤러리에서, 기록 파일의 획은 canvas에서, 표시 화면은 한 번에 고친다 */
  async function deleteStrokes(items) {
    const ids = [], ns = [], mem = [];
    let wet = 0;
    const diskNs = [];
    for (const it of items.slice(0, 300)) {
      const st = typeof it?.id === 'string' ? gallery.deleteStroke(it.id) : null;
      if (st) {
        ids.push(st.id);
        if (st.dry && st.n != null) { ns.push(st.n); mem.push(st.n); } else if (!st.dry) wet++;
      } else if (Number.isInteger(it?.n)) diskNs.push(it.n);
    }
    // 기록 파일에만 있는 획: 겹침 칸에서도 빼려고 한 번 읽는다 (지운 자리 위를 지나가도 '겹쳤어요'가 뜨지 않게)
    if (diskNs.length) {
      const W = cfg.canvasW, H = cfg.canvasH;
      const disk = await readDiskStrokes(diskNs, [0, 0, W, H]);
      for (const st of disk) {
        ids.push(st.id);
        ns.push(st.n);
        gallery.unmarkOverlap(st.clientId, [st]);
        const r = gallery.recent.get(st.clientId);
        if (r) r.strokeCount = Math.max(0, r.strokeCount - 1);
      }
    }
    let r;
    try {
      r = canvas.deleteStrokes({ ns, ids, wet, mem });
    } catch (e) {
      console.error(`[canvas] ⚠ 삭제 기록 실패 (${e.message}) — 표시 화면은 지금 메모리 기준으로 다시 그림`);
      displays.emit('canvas:full', fullState());
      return { deleted: ids.length, error: e.message };
    }
    repairDisplays(r);
    gallery.emitState();
    return { deleted: r.count, ...(r.invalidated?.length && { rebake: r.invalidated.length }) };
  }
  /** 서버 메모리의 마른 획이 memMax를 넘으면 (기록 파일에 쓴 것만) 마지막 fullMaxDry개만 남긴다 */
  function trimMemory() {
    const ids = gallery.dryOrder;
    if (ids.length <= (cfg.bake?.memMax ?? 6000)) return;
    const s = gallery.strokes.get(ids[ids.length - (cfg.bake?.fullMaxDry ?? 2000) - 1]);
    if (s?.n != null && canvas.trimTo(s.n)) gallery.dropDryUpTo(s.n);
  }
  // P5 AU-3·Q3: 그리는 중인 획은 wetSaveMs(10초)마다, 바뀌었을 때만 wet.json에 (강제 종료 때 그만큼만 잃음)
  let wetSavedVersion = -1;
  function writeWet(force = false) {
    if (!force && gallery.wetVersion === wetSavedVersion) return;
    wetSavedVersion = gallery.wetVersion;
    canvas.writeWet(gallery.wetStrokes());
  }
  timers.push(setInterval(writeWet, cfg.bake?.wetSaveMs ?? 10000));
  // 구운 층 요청: 마지막 층 뒤로 bake.every획이 쌓이면 표시 화면에 지금 그림을 올려 달라고 한다 (retryMs마다 다시)
  let bakeAskedAt = 0;
  function maybeRequestBake(force = false) {
    const n = canvas.wantBake();
    if (n == null || !displays.sockets.size) return;
    if (!force && Date.now() - bakeAskedAt < (cfg.bake?.retryMs ?? 30000)) return;
    bakeAskedAt = Date.now();
    displays.emit('canvas:bake', { n, epoch: canvas.epoch });
  }
  timers.push(setInterval(maybeRequestBake, 5000));
  // 과녁 표(메모리)를 오늘 기록 파일에서 다시 채운다. 운영자가 '결과 초기화'한 시각 뒤의 시도만 (P2 V-1)
  try {
    const n = gallery.restoreTargetResults(store.readTargetTests(), settings.targetResetAt);
    if (n) console.log(`[targettest] 오늘 과녁 기록 ${n}개를 운영자 표에 다시 채움`);
  } catch (e) {
    console.warn(`[targettest] 오늘 기록을 읽지 못했습니다 (${e.message})`);
  }
  const srcNote = (k) => ({ file: 'settings.json', env: '환경변수', default: '기본값' })[settings.source(k)];
  console.log(`[settings] 엔진 ${gallery.aimEngine}(${srcNote('aimEngine')}) · 측정 거리 ${gallery.targetDistanceM}m(${srcNote('targetDistanceM')}) · 카메라 ${gallery.camMode}(${srcNote('camMode')})`);
  // P5 AY-2: 켜 둔 비상 스위치는 다시 켜도 그대로 (touchOnly·카메라 끄기는 엔진·camMode로 이미 저장돼 있음)
  {
    const e = settings.emergency;
    if (e.joinPaused) gallery.setJoinPaused(true);
    const on = [e.joinPaused && '새 참여 멈춤', e.touchOnly && '터치 전용', e.maintenance && "표시 화면 '잠시 점검 중'"].filter(Boolean);
    if (on.length) console.warn(`[emergency] ⚠ 켜진 비상 스위치: ${on.join(', ')} (운영자 화면 위쪽에서 끔)`);
  }
  if (gallery.engineDemoted) console.log(`[settings] ⚠ 기본 엔진이 ${gallery.engineDemoted}인데 카메라 모드가 off라서 ${gallery.aimEngine}(으)로 시작합니다 (운영자 화면에서 카메라를 auto로 켜면 ${gallery.engineDemoted}을(를) 다시 고를 수 있음)`);
  // 새 색이 생기면 2초 안에 한 번 저장 (여러 명이 한꺼번에 들어와도 한 번)
  let saveSoonTimer = null;
  function saveSoon() {
    if (saveSoonTimer) return;
    saveSoonTimer = setTimeout(() => { saveSoonTimer = null; save(); }, 2000);
    saveSoonTimer.unref?.();
  }
  // 저장 (P5 AU-3): 마른 획은 이미 기록 파일에 있다. 여기서는 작은 상태(번호·구운 층·색)와 그리는 중인 획만
  const save = () => {
    try {
      writeWet(true);
      return canvas.saveState({ colors: [...gallery.colors], mode: gallery.mode });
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
  const adminState = () => ({
    ...gallery.adminState(), settings: settings.describe(), publicUrl: publicUrlState(), measure: measure.state(), tuning: { items: describeTuning(cfg, settings.tuning), version: tuningVersion },
    emergency: emergencyState(), backup: backup.status(), // P5 AY
  });

  // ─── P5 AY-2 비상 스위치 (운영자 화면 위쪽, 확인 창 1회). 모두 settings.json에 남고 변경 이력(by 'emergency')에 ───
  const emergencyState = () => {
    const e = settings.emergency;
    // camOff: 지금 카메라가 꺼져 있나 (버튼 눌림). camOffBySwitch: 비상 스위치로 껐나 (경고 색) — 평소 설정 off는 경고가 아니다
    return { joinPaused: e.joinPaused, touchOnly: e.touchOnly, camOff: gallery.camMode === 'off', camOffBySwitch: e.camOff && gallery.camMode === 'off', maintenance: e.maintenance };
  };
  /** 카메라 모드 바꾸기 (운영자 토글·비상 스위치 공통, P2·P3 규칙 그대로) */
  function applyCamMode(mode, by = 'admin') {
    const before = gallery.aimEngine;
    const engineIsDefault = settings.source('aimEngine') === 'default'; // 파일·환경변수 어디에도 엔진이 없다
    const ok = gallery.setCamMode(mode);
    if (ok) {
      try { settings.set({ camMode: gallery.camMode }, by); } catch (e) { console.warn(`[settings] 저장 실패 (${e.message}). 이번 실행 동안만 적용됩니다`); }
      // P3: 엔진을 아무도 정하지 않았으면 기본값을 따른다 = 카메라 auto면 '자동 (등급 판단)', off면 원래 기본값 (저장하지 않음)
      if (engineIsDefault) gallery.setAimEngine(settings.get('aimEngine'));
      // 정한 엔진이 카메라 엔진이었는데 카메라를 끄면 그 전 엔진으로 내려간다 (그것도 저장, P2)
      else if (gallery.aimEngine !== before) { try { settings.set({ aimEngine: gallery.aimEngine }, by); } catch { /* 위와 같음 */ } }
      // 운영자가 카메라 모드를 직접 정하면 '비상 스위치로 껐음' 표시는 지운다 (이제 평소 설정)
      if (by !== 'emergency' && settings.emergency.camOff) { try { settings.setEmergency('camOff', false, { by }); } catch { /* 위와 같음 */ } }
    }
    return { ok, before };
  }
  /** @returns {{ ok: boolean, error?: string, changed?: boolean }} */
  function setEmergencySwitch(key, on, log) {
    if (typeof on !== 'boolean') return { ok: false, error: 'bad-value' };
    try {
      if (key === 'joinPaused' || key === 'maintenance') {
        const r = settings.setEmergency(key, on);
        if (!r.ok) return r;
        if (key === 'joinPaused') gallery.setJoinPaused(on);
        else displays.emit('maintenance', { on });
        if (r.changed) log(`비상 스위치 ${key === 'joinPaused' ? '새 참여 멈춤' : "표시 화면 '잠시 점검 중'"} ${on ? '켬' : '끔'}`);
        stateDirty = true;
        return r;
      }
      if (key === 'touchOnly') {
        const cur = settings.emergency;
        if (cur.touchOnly === on) return { ok: true, changed: false };
        if (on) {
          // 켜기 전 엔진: 운영자가 정한 것(파일)이면 기억해 끌 때 되돌리고, 기본값·환경변수였으면 끌 때 그쪽으로
          const prev = settings.source('aimEngine') === 'file' ? gallery.aimEngine : null;
          settings.setEmergency('touchOnly', true, { prevEngine: prev });
          gallery.setAimEngine('touch');
          settings.set({ aimEngine: 'touch' }, 'emergency');
        } else {
          const prev = cur.prevEngine;
          settings.setEmergency('touchOnly', false);
          if (prev && gallery.setAimEngine(prev)) settings.set({ aimEngine: gallery.aimEngine }, 'emergency');
          else { settings.revert(['aimEngine']); gallery.setAimEngine(settings.get('aimEngine')); }
        }
        log(`비상 스위치 터치 전용 ${on ? '켬' : '끔'} (새 참여부터 엔진 ${gallery.aimEngine})`);
        stateDirty = true;
        return { ok: true, changed: true };
      }
      if (key === 'camOff') {
        const want = on ? 'off' : 'auto';
        if (gallery.camMode === want) {
          if (!on) settings.setEmergency('camOff', false); // 이미 켜져 있으면 표시만 정리
          return { ok: true, changed: false };
        }
        const { ok, before } = applyCamMode(want, 'emergency');
        if (ok) settings.setEmergency('camOff', on);
        if (ok) log(`비상 스위치 카메라 ${on ? '끄기' : '다시 켜기'}${gallery.aimEngine !== before ? ` · 기본 입력 엔진 ${before} → ${gallery.aimEngine}` : ''}`);
        stateDirty = true;
        return { ok, changed: ok };
      }
    } catch (e) {
      console.warn(`[emergency] ⚠ 비상 스위치 저장 실패 (${e.message}). 이번 실행 동안은 적용됨`);
      stateDirty = true;
      return { ok: true, changed: true, warning: 'save-failed' };
    }
    return { ok: false, error: 'bad-switch' };
  }

  // ─── P5 AY-3 백업: BACKUP_DIR가 있으면 firstDelayMs 뒤 한 번, 그 뒤 everyMs마다 ───
  const backup = createBackup(cfg);
  async function runBackup(reason) {
    const r = await backup.run(reason);
    stateDirty = true;
    return r;
  }
  if (backup.enabled) {
    timers.push(setTimeout(() => runBackup('start'), cfg.backup?.firstDelayMs ?? 60000));
    timers.push(setInterval(() => runBackup('timer'), cfg.backup?.everyMs ?? 3600e3));
  }

  // ─── P5 AY-1 현장 점검: 값을 모아 shared/sitecheck.js로 판정 ───
  /** 시간대의 UTC 차이 (분) */
  const tzOffsetMin = (timeZone, t) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
    return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000) / 60000);
  };
  const dataDirBytes = (dir) => {
    let n = 0;
    let list = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
    for (const e of list) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) n += dataDirBytes(f);
      else { try { n += fs.statSync(f).size; } catch { /* 지워짐 */ } }
    }
    return n;
  };
  function siteCheckInputs(browser = {}) {
    const now = Date.now();
    let disk = null;
    try { const s = fs.statfsSync(cfg.dataDir); disk = { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch { /* 모름 */ }
    let snapshotBytes = 300e3;
    try { snapshotBytes = fs.statSync(store.latestSnapshotPath()).size || snapshotBytes; } catch { /* 아직 없음 */ }
    return {
      now, publicUrl: publicUrlState(), displays: displayHealthList(), warp: settings.warp,
      camMode: gallery.camMode, aimEngine: gallery.aimEngine, markersShown: tuned.markers !== false, physicalWidthM: tuned.physicalWidthM,
      physicalWidthTuned: 'physicalWidthM' in settings.tuning || !!process.env.PHYSICAL_WIDTH_M,
      adminPasswordDefault: cfg.adminPassword === DEFAULT_ADMIN_PASSWORD, adminPasswordLength: String(cfg.adminPassword || '').length,
      displayTokenSource: tokenInfo.how === 'env' ? 'env' : 'generated', displayTokenLength: cfg.displayToken.length,
      disk, need: estimateDataBytes({ scale: cfg.scale, bakeEvery: cfg.bake?.every, snapshotMs: cfg.snapshotMs, snapshotBytes }), dataBytes: dataDirBytes(cfg.dataDir),
      canvas: canvas.status(), autosaveMs: cfg.autosaveMs,
      timezone: cfg.timezone, serverTime: store.localStamp(now), serverOffsetMin: tzOffsetMin(cfg.timezone, now),
      browserOffsetMin: Number.isFinite(browser.offsetMin) ? browser.offsetMin : null, clockDiffMs: Number.isFinite(browser.now) ? now - browser.now : 0,
      latency: gallery.latencySummary(), backup: backup.status(), backupEveryMs: cfg.backup?.everyMs,
    };
  }

  // 상태 요약은 최대 4회/초로 묶어서 보낸다.
  timers.push(setInterval(() => {
    if (rosterDirty) { rosterDirty = false; displays.emit('roster', gallery.roster()); }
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
  // 정상 폰은 최대 30Hz + 누름/뗌이라 걸리지 않는다. 버린 수는 counters.pointerDropped (부하 시험·현장 점검)
  const counters = { pointerDropped: 0 };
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
      const before = gallery.colorsVersion;
      ack?.(gallery.join(clientId, msg || {}));
      if (gallery.colorsVersion !== before) saveSoon(); // 새 색·이름: 강제 종료돼도 남게 (P5 AW, 2초 안에 상태 저장)
    });

    socket.on('pointer', (msg) => {
      if (!allowPointer()) { counters.pointerDropped++; return; }
      if (clientId) gallery.pointer(clientId, msg);
    });
    socket.on('finish', () => clientId && gallery.finish(clientId, 'finished'));
    // 개선안: 되돌리기 (내 가장 최근 한 획). ack { ok, left }
    socket.on('undo', (ack) => {
      const r = clientId ? gallery.undo(clientId) : { ok: false, left: 0 };
      if (typeof ack === 'function') ack(r);
    });
    // 3차 피드백: 터치 패드에 남는 내 그림. 새로고침·재접속한 폰이 다시 받아 간다 / 확대하려다 그어진 짧은 획 거두기
    let ownAt = 0;
    socket.on('mystrokes', (ack) => {
      if (typeof ack !== 'function') return;
      const now = Date.now();
      if (!clientId || now - ownAt < 300) return ack({ ok: false });
      ownAt = now;
      ack({ ok: true, strokes: gallery.ownStrokes(clientId) });
    });
    socket.on('cancelStroke', (msg, ack) => {
      const r = clientId ? gallery.cancelStroke(clientId, msg?.k) : { ok: false, left: 0 };
      if (typeof ack === 'function') ack(r);
    });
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
      bake: { loadBudgetMs: cfg.bake?.loadBudgetMs, repairBudgetMs: cfg.bake?.repairBudgetMs }, // P5 AU-3: 다시 그리기 프레임당 시간
      warp: settings.warp, // P5 AW: 투사 보정 (브라우저 저장소가 비었을 때 되살림)
      maintenance: settings.emergency.maintenance, // P5 AY-2: '잠시 점검 중' 안내. 바뀌면 'maintenance' 이벤트
      watchdog: cfg.display?.watchdog, // P5 AW: 멈춤 감시·WebGL 복구 기다림
      ...layoutConfig(),
    };
  };
  // P5 AW: 표시 화면 상태 (socket.id → 마지막 보고)
  const displayHealth = new Map();
  const pickHealth = (m) => {
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return {
      fps: num(m.fps), frames: num(m.frames), glLost: !!m.glLost, glRestores: num(m.glRestores), webgl: typeof m.webgl === 'string' ? m.webgl.slice(0, 160) : null,
      baseN: num(m.baseN), busy: !!m.busy, loads: num(m.loads), bakeFailed: num(m.bakeFailed), sockDrops: num(m.sockDrops), wakeLock: typeof m.wakeLock === 'string' ? m.wakeLock.slice(0, 20) : null,
      warp: !!m.warp, visible: m.visible !== false, reloads: num(m.reloads), lastReload: typeof m.lastReload === 'string' ? m.lastReload.slice(0, 40) : null, heapMB: num(m.heapMB),
    };
  };
  /** 지금 표시 화면들 (현장 점검·키오스크 감시) */
  const displayHealthList = () => [...displayHealth.values()].map((h) => ({ ...h, ageMs: Date.now() - h.at }));
  function pushDisplayConfig() {
    for (const s of displays.sockets.values()) s.emit('config', displayConfig(s));
  }
  displays.on('connection', (socket) => {
    socket.emit('config', displayConfig(socket));
    socket.emit('canvas:full', fullState());
    // P5: 표시 화면이 다시 처음부터 그리고 싶을 때 (WebGL 컨텍스트 복구, 다시 그리기 실패)
    socket.on('canvas:sync', () => socket.emit('canvas:full', fullState()));
    socket.emit('state', gallery.publicState());
    socket.emit('roster', gallery.roster());
    // 커서는 바뀔 때만 보내므로, 새로 붙은 화면에는 지금 목록을 바로 준다 (빈 목록이어도).
    socket.emit('cursors', gallery.cursors());
    lastCursorJson = '';
    socket.emit('target', gallery.targetState());
    for (const c of gallery.calibState()) socket.emit('calib', c); // 지금 보정 중인 사람의 링
    answerClock(socket);
    socket.on('brightness', (msg) => gallery.setBrightness(msg));
    socket.on('latency', (msg) => gallery.setDisplayLatency(socket.id, msg || {}));
    // P5 AW: 표시 화면 상태 (5초마다: 프레임 수·WebGL·다시 그리기·구운 층·화면 꺼짐 막기). 현장 점검과 키오스크 감시가 본다
    socket.on('display:health', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      displayHealth.set(socket.id, { ...pickHealth(msg), at: Date.now(), since: displayHealth.get(socket.id)?.since ?? Date.now() });
    });
    // P5 AW: 투사 보정이 바뀜 (C 키 네 모서리) → settings.json에도
    socket.on('warp:save', (msg) => {
      const r = settings.setWarp({ corners: msg?.corners ?? null, viewport: msg?.viewport ?? null }, 'display');
      if (!r.ok) console.warn(`[warp] 표시 화면이 보낸 투사 보정 값이 맞지 않아 버림 (${r.error})`);
      else if (r.changed) console.log(`[warp] 투사 보정 저장 (settings.json)${msg?.corners ? '' : ' — 초기화'}`);
    });
    socket.on('disconnect', () => { gallery.dropDisplay(socket.id); displayHealth.delete(socket.id); });
  });

  // ─── 소켓: 운영자 ───
  admins.use((socket, next) => {
    if (sameSecret(socket.handshake.auth?.password, cfg.adminPassword)) return next();
    next(new Error('unauthorized'));
  });
  admins.on('connection', (socket) => {
    socket.emit('state', adminState());
    const log = (what) => console.log(`[admin] ${what}`);
    socket.on('deleteUser', ({ clientId } = {}, ack) => {
      if (typeof clientId !== 'string' || !clientId) return ack?.({ deleted: 0 });
      userDeleted = null;
      const n = gallery.deleteUser(clientId); // → 'user:deleted' → onUserDeleted (메모리 밖·구운 층까지)
      const r = userDeleted;
      const total = r?.count ?? n;
      log(`선 삭제 ${clientId.slice(0, 8)} (${total}개${r?.disk ? `, 메모리 밖 ${r.disk}` : ''}${r?.invalidated?.length ? `, 구운 층 ${r.invalidated.length}개 다시 굽기` : ''})`);
      ack?.({ deleted: total, ...(r?.invalidated?.length && { rebake: r.invalidated.length }) });
    });
    // 개선안(2차 피드백): 특정 획만 골라 지우기 — 미리 보기에서 누르거나 끌어서 고른 자리의 획 목록 → 고른 획만 삭제
    socket.on('strokesIn', async ({ box } = {}, ack) => {
      if (!Array.isArray(box) || box.length !== 4 || !box.every((v) => Number.isFinite(Number(v)))) return ack?.({ items: [], more: 0 });
      try { ack?.(await pickStrokes(box)); } catch (e) { console.warn(`[admin] 획 고르기 실패 (${e.message})`); ack?.({ items: [], more: 0, error: e.message }); }
    });
    socket.on('deleteStrokes', async ({ items } = {}, ack) => {
      if (!Array.isArray(items) || !items.length) return ack?.({ deleted: 0 });
      const r = await deleteStrokes(items);
      log(`획 ${r.deleted}개 골라 삭제${r.rebake ? ` (구운 층 ${r.rebake}개 다시 굽기)` : ''}`);
      ack?.(r);
    });
    // 3차 피드백: 알맞지 않은 이름 숨기기·다시 보이기 (큰 화면에는 No.번호로)
    socket.on('setNameHidden', ({ clientId, on } = {}, ack) => {
      const ok = typeof clientId === 'string' && gallery.setNameHidden(clientId, !!on);
      if (ok) { log(`이름 ${on ? '숨김' : '다시 보임'} ${clientId.slice(0, 8)}`); saveSoon(); }
      ack?.({ ok });
    });
    socket.on('endSession', ({ clientId }) => gallery.finish(clientId, 'admin'));
    // P5 AY-2 비상 스위치 { key: 'joinPaused'|'touchOnly'|'camOff'|'maintenance', on }
    socket.on('emergency', (msg, ack) => {
      const r = setEmergencySwitch(String(msg?.key || ''), msg?.on, log);
      ack?.({ ...r, emergency: emergencyState(), engine: gallery.aimEngine, camMode: gallery.camMode });
    });
    // P5 AY-3 '지금 백업'
    socket.on('backupNow', async (_, ack) => {
      if (!backup.enabled) return ack?.({ ok: false, error: 'disabled', backup: backup.status() });
      log('지금 백업');
      const r = await runBackup('admin');
      ack?.({ ok: !r.error && !r.lastError, error: r.error || r.lastError || null, backup: backup.status() });
    });
    // P5 AY-1 현장 점검 { now, offsetMin } (운영자 기기 시계·시간대와 비교)
    socket.on('siteCheck', (msg, ack) => {
      const x = siteCheckInputs(msg || {});
      ack?.({ at: store.localStamp(x.now), checks: siteChecks(x) });
    });
    socket.on('setArtist', ({ clientId, on }) => gallery.setArtist(clientId, on));
    socket.on('resetCanvas', (_, ack) => {
      save();
      let file = null;
      try { file = canvas.reset(); } catch (e) { console.error(`[canvas] ⚠ 초기화 보관 실패 (${e.message})`); return ack?.({ archived: null, error: e.message }); }
      gallery.clearCanvas(); // 사람의 색(gallery.colors)은 지우지 않는다. 표시 화면에 canvas:full
      save();
      log(`캔버스 초기화 (보관: ${file})`);
      ack?.({ archived: file });
    });
    socket.on('saveNow', (_, ack) => ack?.({ file: save() }));
    // P5 AW: 투사 보정 내보내기·불러오기 (표시 화면 C 키 값. 불러오면 표시 화면이 저장소에 넣고 새로고침)
    socket.on('warp:get', (_, ack) => ack?.({ warp: settings.warp, displays: displayHealthList().length }));
    socket.on('warp:import', (msg, ack) => {
      const v = msg?.kind === 'gyeopbit-warp' ? msg.warp : msg;
      const r = settings.setWarp({ corners: v?.corners ?? null, viewport: v?.viewport ?? null }, 'import');
      if (!r.ok) return ack?.({ ok: false, error: r.error });
      displays.emit('warp', settings.warp);
      log(`투사 보정 불러오기${r.changed ? '' : ' (같은 값)'}`);
      ack?.({ ok: true, changed: r.changed, warp: settings.warp });
    });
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
      const { ok, before } = applyCamMode(msg?.camMode, 'admin'); // 규칙은 applyCamMode (비상 스위치 '카메라 끄기'와 같음)
      if (ok) log(`카메라 모드 ${gallery.camMode}${gallery.aimEngine !== before ? ` · 기본 입력 엔진 ${before} → ${gallery.aimEngine}` : ''}`);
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
  // P6 F7: Fly 상태 확인·smoke용. 비밀값(토큰·비밀번호·주소)은 넣지 않는다. 인증 없음
  app.get('/healthz', (_req, res) => {
    const mem = process.memoryUsage();
    const mb = (b) => Math.round((b / 1048576) * 10) / 10;
    res.set('Cache-Control', 'no-store').json({
      ok: true, uptimeS: Math.round(process.uptime()), strokes: canvas.head, rssMB: mb(mem.rss), heapMB: mb(mem.heapUsed),
      displays: displays.sockets.size, phones: phones.sockets.size,
    });
  });
  app.get('/', page('phone/index.html'));
  app.get('/display', page('display/index.html'));
  app.get('/admin', page('admin/index.html'));
  app.get('/admin/poster', page('admin/poster.html')); // P5 AX-3 참여 포스터 (A4·A3)
  app.use('/vendor/flags', express.static(path.join(pub, 'vendor/flags'), { maxAge: '7d' })); // 국기: 이름표가 흐를 때마다 다시 묻지 않게
  app.use(express.static(pub, { extensions: ['html'] }));
  app.use('/vendor/mixbox', express.static(path.join(root, 'node_modules/mixbox')));
  app.use('/vendor/tasks-vision', express.static(path.join(root, 'node_modules/@mediapipe/tasks-vision')));
  app.use('/vendor/socket.io', express.static(path.join(root, 'node_modules/socket.io/client-dist')));

  const publicUrl = (req) => resolvePublicUrl(req).url;

  // 표시 화면은 공개 주소가 바뀌면 ?u=<주소>를 바꿔 다시 받는다 (캐시 피하기용, 내용은 늘 서버가 정한 주소)
  app.get('/qr.svg', async (req, res) => {
    const svg = await QRCode.toString(phoneJoinUrl(publicUrl(req), cfg.qr), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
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
      lostLongMs: cfg.phone?.lostLongMs, // P5 AW: 오래 끊기면 QR 다시 찍기 안내
      qrOpenExternal: cfg.qr?.openExternalBrowser !== false, // P5 AX-2: QR 주소에 openExternalBrowser=1 (포스터가 같은 주소를 적음)
      draw: { widths: cfg.widths, eraserRadiusPx: cfg.eraserRadiusPx, minPointDistPx: cfg.minPointDistPx }, // 3차 피드백: 폰 패드에 내 그림을 큰 화면과 같은 굵기로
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

  // ── P5 AU-3: 구운 층·기록 범위 (표시 화면만) ──
  // 구운 층 올리기: 표시 화면이 그림 영역 픽셀(base 텍스처 그대로, RGBA 무손실 PNG)을 n번 획까지 그린 상태로 올린다
  app.post('/api/canvas/bake', displayOnly, express.raw({ type: 'image/png', limit: cfg.bake?.maxBytes ?? 40e6 }), (req, res) => {
    const r = canvas.acceptBake(req.query.n, req.query.epoch, req.body);
    if (r.dropUpTo) {
      const k = gallery.dropDryUpTo(r.dropUpTo);
      console.log(`[canvas] 구운 층 ${r.dropUpTo} (${(req.body.length / 1e6).toFixed(1)}MB) · 메모리에서 뺀 획 ${k}`);
    } else if (r.ok && !r.dup) console.log(`[canvas] 구운 층 ${req.query.n} (${(req.body.length / 1e6).toFixed(1)}MB)`);
    res.status(r.ok ? 200 : 409).json(r);
  });
  app.get('/api/canvas/bake/:n', displayOnly, (req, res) => {
    const f = canvas.bakePath(req.params.n);
    if (!f || !fs.existsSync(f)) return res.status(404).end();
    res.set('Cache-Control', 'no-store').type('image/png').sendFile(f);
  });
  // 기록 범위: from..to 번호의 마른 획 한 줄씩 (지운 것 뺌). boxes=[[x0,y0,x1,y1],…]면 그 상자와 겹치는 획만
  app.get('/api/canvas/strokes', displayOnly, async (req, res) => {
    const from = Number(req.query.from), to = Number(req.query.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return res.status(400).end();
    let boxes = null;
    if (req.query.boxes) {
      try { boxes = JSON.parse(req.query.boxes); } catch { return res.status(400).end(); }
      if (!Array.isArray(boxes) || !boxes.every((b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite))) return res.status(400).end();
    }
    res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
    let closed = false;
    res.on('close', () => { closed = true; });
    const write = async (chunk) => {
      if (closed) throw new Error('closed');
      // 받는 쪽이 느리면 기다린다. 그 사이 끊기면 'drain'이 오지 않으므로 'close'도 같이 (기다린 뒤 둘 다 뗀다)
      if (!res.write(chunk)) {
        await new Promise((resolve) => {
          const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
          res.on('drain', done);
          res.on('close', done);
        });
      }
    };
    try {
      await canvas.streamRange({ from, to, boxes }, write, (a, b) => gallery.dryRange(a, b));
      res.end();
    } catch (e) {
      if (!closed) { console.warn(`[canvas] 기록 범위 보내기 실패 (${e.message})`); res.destroy(); }
    }
  });
  // P5 AW: 표시 화면 상태 (scripts/display-kiosk.mjs가 멈춤을 알아챌 때). 표시 화면 토큰 필요
  app.get('/api/display/health', displayOnly, (req, res) => res.set('Cache-Control', 'no-store').json({ now: Date.now(), displays: displayHealthList() }));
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

  const onListening = () => {
    const actualPort = http.address().port;
    console.log(`겹빛 서버 실행 중 → ${scheme}://localhost:${actualPort}`);
    console.log(`  관객 폰:    /          운영자: /admin`);
    // 운영 모드는 로그가 서비스에 남으므로 토큰을 앞 2글자만 보인다 (P6)
    const shownToken = process.env.NODE_ENV === 'production' ? `${cfg.displayToken.slice(0, 2)}…` : encodeURIComponent(cfg.displayToken);
    console.log(`  표시 화면: ${scheme}://localhost:${actualPort}/display?token=${shownToken}`);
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
  };
  if (cfg.host) http.listen(port, cfg.host, onListening);
  else http.listen(port, onListening);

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
    /** P5 AU-3: 캔버스 기록 (시험·scale-test·현장 점검) */
    canvas,
    canvasOpened,
    /** 버린 pointer 수 등 (P5 AV) */
    counters,
    /** 표시 화면 상태 (P5 AW) */
    displayHealthList,
    /** canvas:full로 보내는 것 (scale-test가 크기를 잼) */
    fullState,
    /** P4 AO: 측정 시험 관리 (시험용) */
    measure,
    /** 주기 작업을 멈추고 소켓·HTTP 서버를 닫는다. 저장은 하지 않는다 (필요하면 호출하는 쪽에서). */
    async close() {
      for (const t of timers) clearInterval(t);
      clearTimeout(saveSoonTimer);
      timers.length = 0;
      measure.dispose(); // 진행 중인 측정 시험은 기록하지 않고 버린다
      await new Promise((resolve) => io.close(() => resolve())); // 모든 소켓을 끊고 http.close()까지 부른다
      if (http.listening) await new Promise((resolve) => http.close(() => resolve()));
      if (redirect?.listening) await new Promise((resolve) => redirect.close(() => resolve()));
    },
  };
}
