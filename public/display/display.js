// 표시 화면: 서버가 보내는 선을 물감처럼 섞어 그리고, 캔버스 명도를 재서 서버에 알려 준다.
// 무대(stage) = 위 띠 + 그림 영역(paint) + 아래 띠. 크기는 서버 config 이벤트로 받는다.
// 렌더러는 그림 영역 크기로 만들므로 명도 측정·스냅샷에는 띠가 섞이지 않는다.
import { PaintRenderer, PAPER } from './renderer.js';
import { createWarp } from './warp.js';
import { hexToRgb, srgbToLinear, yToL } from '/shared/color.js';
import { logoSvg } from '/shared/logo.js';
import { createClock } from '/shared/clock.js';
import { createRing, summarize } from '/shared/latency.js';
import { createTrack } from '/shared/interp.js';
import { createRoster } from './roster.js';
import { createMarkerBand, createCalibDots } from './markers.js';
import { qrWarning } from '/shared/publicurl.js';
import { DISPLAY_TEXT, displayLang } from './text.js';
import { createCanvasLoader } from './canvasload.js';
import { encodePng } from './png.js';
import { mixHex } from '/shared/mixcolor.js';

const $ = (id) => document.getElementById(id);
$('logo').innerHTML = logoSvg(34);
// 띠 배경 = 렌더러의 빈 종이색과 같은 색
document.documentElement.style.setProperty('--paper', `rgb(${PAPER.map((v) => Math.round(v * 255)).join(' ')})`);
const q = new URLSearchParams(location.search); // 튜닝: ?mixT=0.5&glaze=0.22, 표식 자리 보기: ?slots=1, 커서 보간 끄기: ?interp=0
// 카메라 표식 (P2): camMode가 auto면 띄운다. M 키는 이 화면에서만 지금 상태를 뒤집는다 (camMode가 바뀌면 다시 따름)
let camMode = 'off';
let markersShown = true; // P4 AQ: 운영자 고급 설정 '표식 표시' (끄면 camMode auto여도 숨김)
let markerOverride = null; // null | true | false
let markerBand = null;
// 보정 점 (P2): 운영자 토글을 따르고, G 키는 이 화면에서만 뒤집는다
let dotsOn = false;
let dotsOverride = null;
let calibDots = null;
function applyMarkers() {
  const on = markerOverride ?? (camMode === 'auto' && markersShown);
  markerBand?.show(on);
  document.body.classList.toggle('markers-on', on);
  calibDots?.show(dotsOverride ?? dotsOn);
}

const showError = (msg) => {
  $('error').textContent = msg;
  $('error').classList.remove('hidden');
};

// ── 무대 배치와 렌더러 (config를 받은 뒤에 만든다) ──
let renderer = null;
let warp = null;
let W = 0, H = 0; // 그림 영역 크기 (px)
const snapCanvas = document.createElement('canvas');

function setupStage(c) {
  const css = document.documentElement.style;
  const px = (v) => `${v}px`;
  css.setProperty('--stage-w', px(c.stage.w));
  css.setProperty('--stage-h', px(c.stage.h));
  css.setProperty('--paint-x', px(c.paint.x));
  css.setProperty('--paint-y', px(c.paint.y));
  css.setProperty('--paint-w', px(c.paint.w));
  css.setProperty('--paint-h', px(c.paint.h));
  if (c.band) {
    css.setProperty('--guide-w', px(c.band.guideW));
    css.setProperty('--qr-w', px(c.band.qrW));
  }
  W = c.paint.w;
  H = c.paint.h;
  try {
    makeRenderer();
  } catch (e) {
    showError(`렌더러 초기화 실패: ${e.message}`);
    throw e;
  }
  snapCanvas.width = W;
  snapCanvas.height = H;
  // P5 AW: WebGL 컨텍스트를 잃으면(그래픽 드라이버 재시작 등) 되살아날 때 렌더러를 새로 만들고 구운 층 + 나머지로 다시 그린다
  $('paint').addEventListener('webglcontextlost', onGlLost);
  $('paint').addEventListener('webglcontextrestored', onGlRestored);
  restoreWarpFromServer(c.warp); // 브라우저 저장소가 비었으면(새 프로필·키오스크) 서버에 둔 투사 보정으로 (warp.js가 읽기 전에)
  warp = createWarp($('stage'), c.stage.w, c.stage.h); // 투사 보정은 무대 전체(띠 포함)에 건다
  warpSent = readWarpRaw();
  markerBand = createMarkerBand({ markers: c.markers, paint: c.paint, bandTop: $('band-top'), bandBottom: $('band-bottom') });
  calibDots = createCalibDots($('calib-dots'), c.calibDots, c.paint);
  if (q.get('slots') === '1') drawMarkerSlots(c.markers);
  $('sig').width = W;
  $('sig').height = H;
  applyBg();
  requestAnimationFrame(frame);
}

// ── 개선안: 배경 (주소 ?bg=dark 또는 B 키). 빈 종이 자리를 어둡게 보여 준다. 명도 측정·스냅샷·타임랩스는 종이색 그대로 ──
const BG_DARK = [0.075, 0.07, 0.09];
let bgDark = q.get('bg') === 'dark';
function applyBg() {
  document.body.classList.toggle('dark', bgDark);
  if (!renderer) return;
  renderer.bg = bgDark ? BG_DARK : null;
  dirty = true;
}

/** 렌더러와 다시 그리기 도구를 만든다 (처음, 그리고 WebGL 컨텍스트를 되살린 뒤). lutTexture: 새 mixbox 모듈의 LUT */
function makeRenderer(lutTexture) {
  renderer = new PaintRenderer($('paint'), { w: W, h: H, mixT: Number(q.get('mixT') ?? 0.5), glaze: Number(q.get('glaze') ?? 0.22), vivid: Number(q.get('vivid') ?? 0.6), distinct: Number(q.get('distinct') ?? (q.get('vivid') === '0' ? 0 : 0.15)), ...(lutTexture && { lutTexture }) });
  renderer.bg = bgDark ? BG_DARK : null; // 개선안: 어두운 배경 (화면에만)
  try {
    const gl = renderer.gl;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    webglName = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  } catch { webglName = null; }
  loader = createCanvasLoader({
    renderer,
    token: () => displayToken,
    prep: prepStroke,
    onFinish: onLoaded,
    onError: (e, kind) => {
      console.warn(`[canvas] 다시 그리기 실패 (${kind}): ${e.message} → 3초 뒤 처음부터`);
      setTimeout(() => socket.emit('canvas:sync'), 3000);
    },
    onBakePoint: (target, n, ep) => queueBake(renderer.readTarget(target), n, ep),
  });
}

// ── 자동 회복 (P5 AW) ──
let webglName = null;
let glLost = false, glLostAt = 0, glRestores = 0;
let lastFrameAt = performance.now(), visibleSince = performance.now(), healthFrames = 0, healthT0 = performance.now();
let stallForTest = false;
const reloadsSoFar = (() => { try { return Number(sessionStorage.getItem('gyeopbit.reloads') || 0); } catch { return 0; } })();
const lastReload = (() => { try { return sessionStorage.getItem('gyeopbit.lastReload'); } catch { return null; } })();
function onGlLost(e) {
  e.preventDefault(); // 이걸 해야 브라우저가 컨텍스트를 되살려 준다
  if (glLost) return;
  glLost = true;
  glLostAt = performance.now();
  loader?.abort();
  bakeJobs.length = 0;
  bakeWanted = null;
  console.warn('[display] ⚠ WebGL 컨텍스트를 잃었습니다. 되살아나면 다시 그립니다');
  sendHealth();
}
async function onGlRestored() {
  try {
    // mixbox는 LUT 텍스처를 모듈 안에 한 번만 만들어 두므로(잃은 컨텍스트의 것), 새 모듈 인스턴스에서 다시 받는다. 계산은 같다
    const mb = (await import(`/vendor/mixbox/mixbox.esm.js?ctx=${Date.now()}`)).default;
    makeRenderer((gl) => mb.lutTexture(gl));
    glLost = false;
    glRestores++;
    baseN = 0;
    needRebuildWet = true;
    dirty = true;
    socket.emit('canvas:sync'); // 구운 층 + 나머지로 다시 그림 (젖은 획도 서버가 다시 보냄)
    console.info('[display] WebGL 컨텍스트를 되살려 다시 그립니다');
  } catch (err) {
    reloadSelf(`webgl-restore-failed: ${err.message}`);
  }
}
/** 스스로 새로고침. 투사 보정은 브라우저 저장소·서버에, 전체 화면은 키오스크(scripts/display-kiosk.mjs)·F11이 유지 */
function reloadSelf(reason) {
  try {
    sessionStorage.setItem('gyeopbit.reloads', String(reloadsSoFar + 1));
    sessionStorage.setItem('gyeopbit.lastReload', `${new Date().toISOString()} ${reason}`);
  } catch { /* 무시 */ }
  console.warn(`[display] ⚠ 스스로 새로고침 (${reason})`);
  location.reload();
}
// 멈춤 감시: 화면이 보이는데 프레임이 noFrameMs 넘게 없거나, 잃은 WebGL이 glRestoreWaitMs 안에 안 돌아오면 새로고침
setInterval(() => {
  if (!renderer) return;
  const wd = config.watchdog || {};
  const now = performance.now();
  if (glLost && now - glLostAt > (wd.glRestoreWaitMs ?? 10000)) return reloadSelf('webgl-lost');
  if (!glLost && document.visibilityState === 'visible' && now - Math.max(lastFrameAt, visibleSince) > (wd.noFrameMs ?? 10000)) reloadSelf('no-frames');
}, 1000);
// 화면 꺼짐 막기 (Wake Lock). 보안 연결(localhost·https)에서만 된다. 화면이 다시 보이면 다시 요청
let wakeLock = null, wakeState = 'none';
async function keepAwake() {
  if (!('wakeLock' in navigator)) { wakeState = 'unsupported'; return; }
  if (wakeLock && !wakeLock.released) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeState = 'on';
    wakeLock.addEventListener('release', () => { wakeState = 'released'; });
  } catch (e) {
    wakeState = `error:${e.name}`;
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  visibleSince = performance.now();
  keepAwake();
});
keepAwake();
/** 서버에 상태 보고 (현장 점검·키오스크 감시) */
function sendHealth() {
  if (!socket.connected) return;
  const now = performance.now();
  const fps = (healthFrames / Math.max(1, now - healthT0)) * 1000;
  healthFrames = 0;
  healthT0 = now;
  socket.emit('display:health', {
    fps, glLost, glRestores, webgl: webglName, baseN, busy: !!loader?.busy, loads: loader?.stats.loads ?? 0, bakeFailed: bakeStats.failed,
    sockDrops, wakeLock: wakeState, warp: !!readWarpRaw(), visible: document.visibilityState === 'visible', reloads: reloadsSoFar, lastReload,
    heapMB: performance.memory ? performance.memory.usedJSHeapSize / 1e6 : null,
  });
}
let healthTimer = null;

// ── 투사 보정 서버 보관 (P5 AW): warp.js는 그대로 두고 같은 저장소 키를 읽고 쓴다 ──
const WARP_KEY = 'gyeopbit.warp';
let warpSent = null;
const readWarpRaw = () => { try { return localStorage.getItem(WARP_KEY); } catch { return null; } };
function restoreWarpFromServer(w) {
  if (!w?.corners || readWarpRaw()) return;
  try {
    localStorage.setItem(WARP_KEY, JSON.stringify(w.corners));
    console.info('[display] 투사 보정을 서버에 둔 값으로 되살림');
  } catch { /* 저장소 없음 */ }
}
/** 저장소 값이 바뀌었으면 서버에 (C 키로 모서리를 옮기거나 R로 지움) */
function syncWarp() {
  const raw = readWarpRaw();
  if (raw === warpSent || !socket.connected) return;
  warpSent = raw;
  let corners = null;
  try { corners = raw ? JSON.parse(raw) : null; } catch { return; }
  socket.emit('warp:save', { corners, viewport: { w: innerWidth, h: innerHeight } });
}
setInterval(syncWarp, 3000);

/** 카메라 표식 자리를 점선 사각형과 ID로 보여 준다 (배치 확인용. 표식과 함께 켜도 됨) */
function drawMarkerSlots(markers) {
  for (const [id, x, y] of markers?.layout || []) {
    const el = document.createElement('div');
    el.className = 'slot-mark';
    Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${markers.size}px`, height: `${markers.size}px` });
    el.textContent = id;
    $('stage').appendChild(el);
  }
}

// ── 선 모델 (서버 상태의 사본) ──
// P5 AU-3: 메모리에는 젖은 획만 둔다. 마른 획은 base 텍스처에 그린 뒤 버린다 (다시 그릴 때는 서버의 구운 층·기록 범위에서 받음)
const strokes = new Map();
const liveStroke = new Map(); // 커서 id(clientId 앞 8자) → 지금 그리는 획 id (stroke:start에서). 누르는 동안 커서 링을 이 획 끝에 붙인다 (V-3)
let wetOrder = [];

let needRebuildWet = false;
// P5 AU-3: 마른 획 캔버스(base) 상태
let loader = null; // canvasload.js (처음 열기·새로고침·삭제 고치기를 나눠 그림)
let baseN = 0; // base에 그린 마지막 마른 획 번호
let epoch = 0; // 서버 캔버스 epoch (운영자 삭제·초기화마다 바뀜). 구운 층 올릴 때 같이 보냄
let serverBakeN = 0; // 서버에 있는 마지막 구운 층 번호
let bakeWanted = null; // 서버가 구운 층을 달라고 함 { n, epoch }
let inconsistent = false; // 모르는 획이 마름 (있으면 안 됨) → 처음부터 다시 받고, 그 전에는 굽지 않음
const bakeStats = { uploaded: 0, failed: 0, lastN: null, lastMs: null, lastBytes: null, lastError: null };
const commitQueue = [];
const dabQueue = [];
let dirty = true;
let changedSinceSnapshot = true;

const seedOf = (id) => {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10000) / 10000;
};
const toPx = (p) => [p[0] * W, p[1] * H];

const prepStroke = (s) => ({ ...s, seed: seedOf(s.id), rgb: hexToRgb(s.color).map((v) => v / 255), px: s.points.map(toPx) });
function addStroke(s) {
  const stroke = prepStroke(s);
  strokes.set(s.id, stroke);
  return stroke;
}

// ── 구운 층 올리기 (P5 AU-3): base(또는 다시 그리는 중인 텍스처) 픽셀을 그대로 무손실 PNG로 ──
// 한 번에 둘까지만 줄 세운다 (픽셀 한 장 6MB). 서버는 번호·epoch·크기를 확인하고 data/canvas/bake/에 둔다.
const bakeJobs = [];
let bakeBusy = false;
function queueBake(px, n, ep) {
  if (bakeJobs.length >= 2) return;
  bakeJobs.push({ px, n, ep });
  if (!bakeBusy) runBakes();
}
async function runBakes() {
  bakeBusy = true;
  while (bakeJobs.length) {
    const { px, n, ep } = bakeJobs.shift();
    const t0 = performance.now();
    try {
      const png = await encodePng(px, W, H);
      const r = await fetch(`/api/canvas/bake?n=${n}&epoch=${ep}`, { method: 'POST', headers: { 'Content-Type': 'image/png', 'X-Display-Token': displayToken }, body: png });
      const j = await r.json().catch(() => ({}));
      if (!j.ok) throw new Error(j.error || `HTTP ${r.status}`);
      serverBakeN = Math.max(serverBakeN, n);
      if (j.url) loader.rememberBake(j.url, px);
      Object.assign(bakeStats, { uploaded: bakeStats.uploaded + 1, lastN: n, lastMs: Math.round(performance.now() - t0), lastBytes: png.length, lastError: null });
    } catch (e) {
      bakeStats.failed++;
      bakeStats.lastError = e.message;
      console.warn(`[canvas] 구운 층 ${n} 올리기 실패: ${e.message}`);
    }
  }
  bakeBusy = false;
}

/** 다시 그리기가 끝남: 젖은 획을 새 base 위에 다시 */
function onLoaded({ kind, n, ms, count }) {
  if (kind === 'full') baseN = Math.max(baseN, n);
  needRebuildWet = true;
  dirty = true;
  console.info(`[canvas] ${kind === 'full' ? '다시 그리기' : '삭제 자리 고치기'} 끝: 획 ${count}개 · ${ms}ms`);
}

// ── 표시 화면 토큰 ──
// 서버 콘솔에 나온 /display?token=... 주소로 한 번 열면 이 기기에 저장하고, 주소에서는 지운다.
const TOKEN_KEY = 'gyeopbit.displayToken';
const urlParams = new URLSearchParams(location.search);
let displayToken = urlParams.get('token');
if (displayToken) {
  try { localStorage.setItem(TOKEN_KEY, displayToken); } catch { /* 저장 못 해도 이번 접속은 동작 */ }
  urlParams.delete('token');
  const qs = urlParams.toString();
  history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
} else {
  try { displayToken = localStorage.getItem(TOKEN_KEY); } catch { /* 무시 */ }
}
displayToken = displayToken || '';

// ── 관객이 읽는 글 (P5 AX-1): 기본 일본어 + 영어, ?lang=ko면 한국어 + 영어 (text.js) ──
const DLANG = displayLang(location.search);
const DT = DISPLAY_TEXT[DLANG];
function applyDisplayText() {
  $('guide').lang = DLANG;
  $('maint').lang = DLANG;
  $('maint-main').textContent = DT.maintMain;
  $('maint-sub').textContent = DT.maintSub;
  $('guide-main').textContent = DT.guideMain;
  $('guide-sub').textContent = DT.guideSub;
  $('qr-img').alt = DT.qrAlt;
  // 개선안: 대기 화면·오늘의 색
  $('attract').lang = DLANG;
  $('attract-concept').textContent = DT.concept;
  $('attract-tag').textContent = DT.attractTag;
  $('attract-tag-en').textContent = DT.attractTagEn;
  $('attract-r1').textContent = DT.attractRule1;
  $('attract-r2').textContent = DT.attractRule2;
  $('attract-r3').textContent = DT.attractRule3;
  $('attract-scan').textContent = DT.attractScan;
  $('palette-label').textContent = DT.paletteLabel;
}
applyDisplayText();

const socket = io('/display', { auth: { token: displayToken } });
const clock = createClock(socket); // 접속·재접속마다 서버 시계와 맞춘다

// ── 손 → 화면 지연 (P0-2) ──
// 선 이벤트에 실린 t(폰이 보낸 시각, 서버 시계 기준)를 모아 두었다가,
// 그 선분이 실제로 그려지는 프레임에서 serverNow() − t를 기록한다. (투사기·화면 자체 지연은 빠짐)
// 보고에는 최근 latencyWindowMs(기본 10초) 안에 그린 값만 쓴다. 아무도 안 그리면 n: 0 (운영자 화면은 '–').
const latPending = [];
const latRing = createRing(600); // [그린 시각(performance.now), 지연 ms]
const latDrain = []; // 시험용 (scripts/loadtest.mjs가 가져가며 비움). 아무도 안 가져가면 2만 개에서 멈춤
let sockDrops = 0; // 서버 연결이 끊긴 횟수 (시험·현장 점검)
const noteT = (t) => Number.isFinite(t) && latPending.push(t);
function recordLatency() {
  if (!latPending.length) return;
  if (clock.synced) {
    const now = clock.now();
    for (const t of latPending) {
      const d = now - t;
      if (d >= 0 && d <= (config.latencyMaxMs || 5000)) {
        latRing.push([performance.now(), d]);
        if (latDrain.length < 20000) latDrain.push(d);
      }
    }
  }
  latPending.length = 0;
}
socket.on('connect_error', (e) => {
  if (e.message !== 'unauthorized') return;
  showError('표시 화면 토큰이 필요합니다. 서버 콘솔에 출력된 주소로 여세요.');
});

// 렌더러가 생기기 전(config 전)에 온 캔버스 이벤트는 모아 두었다가 순서대로 적용한다.
const early = [];
const onCanvas = (event, fn) => socket.on(event, (msg) => (renderer ? fn(msg) : early.push([fn, msg])));

// canvas:full (P5 AU-3) = 구운 층(bake) + 기록 범위(fetch, HTTP로 받음) + dry(그 뒤 획) + wet. 나눠 그리고 다 되면 바꿔 끼운다
onCanvas('canvas:full', (st) => {
  strokes.clear();
  wetOrder = st.wet.map((s) => addStroke(s).id);
  dabQueue.length = 0;
  commitQueue.length = 0;
  epoch = st.epoch ?? 0;
  serverBakeN = st.bake?.n ?? 0;
  bakeWanted = null;
  inconsistent = false;
  baseN = 0;
  loader.startFull(st);
  needRebuildWet = true;
});
// 운영자 삭제 (P5 AU-3): 지운 획이 덮던 상자만 다시 그린다. 그동안 화면은 지금 그림 그대로
onCanvas('canvas:repair', (msg) => {
  epoch = msg.epoch ?? epoch;
  serverBakeN = msg.bake?.n ?? 0;
  if (loader.kind === 'full') { socket.emit('canvas:sync'); return; } // 처음부터 그리는 중이면 새로 받는다
  loader.startRepair(msg);
});
onCanvas('canvas:bake', (msg) => { bakeWanted = msg; });

onCanvas('stroke:start', (s) => {
  const st = addStroke(s);
  wetOrder.push(st.id);
  if (s.clientId) liveStroke.set(s.clientId.slice(0, 8), st.id); // 커서 링을 이 획 끝에 붙인다 (V-3)
  const p = st.px[0];
  dabQueue.push([st, p, p, null]);
  noteT(s.t);
});

onCanvas('stroke:point', ({ id, p, t }) => {
  const st = strokes.get(id);
  if (!st) return;
  noteT(t);
  st.points.push(p);
  const px = toPx(p);
  st.px.push(px);
  const n = st.px.length;
  dabQueue.push([st, st.px[n - 2], px, st.px[n - 3] || st.px[n - 2]]);
});

onCanvas('strokes:remove', ({ ids }) => {
  ids.forEach((id) => strokes.delete(id));
  wetOrder = wetOrder.filter((id) => strokes.has(id));
  needRebuildWet = true;
});

onCanvas('strokes:commit', ({ ids, ns }) => {
  const set = new Set(ids);
  wetOrder = wetOrder.filter((id) => !set.has(id));
  ids.forEach((id, i) => {
    const s = strokes.get(id);
    if (!s) { inconsistent = true; return; } // 모르는 획 (있으면 안 됨): 처음부터 다시 받는다
    if (ns) s.n = ns[i];
    sigCache.set(id, { px: s.px, width: s.width, color: s.color, at: performance.now() }); // 개선안: 완료 연출용 (곧 'signature'가 옴)
    commitQueue.push(id);
  });
});

// ── 프레임 루프 ──
function frame() {
  requestAnimationFrame(frame);
  if (stallForTest || glLost) return;
  const t0 = performance.now();
  lastFrameAt = t0;
  healthFrames++;
  const pick = (ids) => ids.map((id) => strokes.get(id)).filter(Boolean);
  // P5 AU-3: 다시 그리는 중이면 이 프레임에 정한 시간만큼 (처음 열기는 길게, 화면이 보이는 동안 고치기는 짧게)
  if (loader?.busy) loader.step(loader.kind === 'full' ? (config.bake?.loadBudgetMs ?? 40) : (config.bake?.repairBudgetMs ?? 10));
  if (commitQueue.length) {
    const list = pick(commitQueue);
    renderer.commit(list); // 보이는 base에 바로
    for (const s of list) if (s.n > baseN) baseN = s.n;
    loader.noteCommit(list); // 다시 그리는 중이면 끝에 새 텍스처에도
    for (const s of list) strokes.delete(s.id); // 마른 획은 메모리에 두지 않는다
    renderer.rebuildWet(pick(wetOrder));
    needRebuildWet = false;
    commitQueue.length = dabQueue.length = 0;
    dirty = true;
  } else if (needRebuildWet) {
    renderer.rebuildWet(pick(wetOrder));
    needRebuildWet = false;
    dabQueue.length = 0;
    dirty = true;
  } else if (dabQueue.length) {
    for (const [st, a, b, prev] of dabQueue) if (strokes.has(st.id)) renderer.dab(st, a, b, prev);
    dabQueue.length = 0;
    dirty = true;
  }
  // 구운 층: 서버가 달라고 했고, 다시 그리는 중이 아니고, 모든 마른 획을 그렸으면 지금 base를 올린다
  if (bakeWanted && !loader.busy && !commitQueue.length) {
    if (!inconsistent && bakeWanted.epoch === epoch && baseN >= bakeWanted.n && baseN > serverBakeN) queueBake(renderer.readTarget(renderer.base), baseN, epoch);
    bakeWanted = null;
  }
  if (inconsistent && !loader.busy) { inconsistent = false; socket.emit('canvas:sync'); }
  updateCursors();
  drawSignatures(t0);
  if (dirty) {
    renderer.present();
    recordLatency();
    dirty = false;
    changedSinceSnapshot = true;
    const ms = performance.now() - t0;
    if (ms > 50) console.debug(`[frame] ${ms.toFixed(0)}ms`);
  }
}

// ── 캔버스 명도 측정 & 스냅샷 (그림 영역 픽셀만) ──
const lumLut = new Float32Array(256).map((_, i) => srgbToLinear(i / 255));
function measure(pixels) {
  const hist = new Uint32Array(101);
  let sum = 0, n = 0;
  const step = 4; // 4픽셀마다 1개 (가로·세로)
  for (let y = 0; y < H; y += step) {
    for (let x = 0; x < W; x += step) {
      const i = (y * W + x) * 4;
      const Y = 0.2126729 * lumLut[pixels[i]] + 0.7151522 * lumLut[pixels[i + 1]] + 0.072175 * lumLut[pixels[i + 2]];
      const L = yToL(Y);
      sum += L; n++;
      hist[Math.max(0, Math.min(100, Math.round(L)))]++;
    }
  }
  let acc = 0, median = 0;
  for (let i = 0; i <= 100; i++) { acc += hist[i]; if (acc >= n / 2) { median = i; break; } }
  return { mean: sum / n, median };
}

let config = { brightnessIntervalMs: 5000, snapshotMs: 10000 };
let lastSnapshot = 0;

async function sample() {
  if (!renderer || glLost) return;
  if (loader?.kind === 'full') return; // 처음부터 그리는 중에는 명도·스냅샷이 틀리므로 재지 않는다 (P5)
  const px = renderer.readPixels();
  const stats = measure(px);
  socket.emit('brightness', stats);
  if (changedSinceSnapshot && performance.now() - lastSnapshot >= config.snapshotMs) {
    lastSnapshot = performance.now();
    changedSinceSnapshot = false;
    const img = new ImageData(W, H);
    const row = W * 4;
    for (let y = 0; y < H; y++) img.data.set(px.subarray((H - 1 - y) * row, (H - y) * row), y * row);
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255; // 알파=물감 유무이므로 불투명으로
    snapCanvas.getContext('2d').putImageData(img, 0, 0);
    snapCanvas.toBlob((blob) => blob && fetch('/api/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg', 'X-Display-Token': displayToken },
      body: blob,
    }).catch(() => {}), 'image/jpeg', 0.85);
  }
}
let sampleTimer = null;
let latencyTimer = null;
const recentLatency = () => {
  const since = performance.now() - (config.latencyWindowMs || 10000);
  return latRing.values().filter(([at]) => at >= since).map(([, d]) => d);
};
const reportLatency = () => socket.emit('latency', summarize(recentLatency()) || { p50: null, p95: null, n: 0 });
socket.on('config', (c) => {
  if (renderer && (c.paint.w !== W || c.paint.h !== H)) {
    location.reload(); // 그림 영역 크기가 바뀌면 처음부터 다시 만든다
    return;
  }
  config = c;
  if (c.clock) clock.configure(c.clock);
  if (!renderer) {
    setupStage(c);
    for (const [fn, msg] of early.splice(0)) fn(msg);
    renderCalibs();
  }
  camMode = c.camMode === 'auto' ? 'auto' : 'off';
  markersShown = c.markersShown !== false;
  dotsOn = !!c.calibDotsOn;
  applyMarkers();
  renderQr(c.publicUrl);
  clearInterval(sampleTimer);
  sampleTimer = setInterval(sample, c.brightnessIntervalMs);
  setTimeout(sample, 1000);
  clearInterval(latencyTimer);
  latencyTimer = setInterval(reportLatency, c.latencyReportMs || 5000);
  clearInterval(healthTimer);
  healthTimer = setInterval(sendHealth, c.watchdog?.healthMs || 5000);
  $('maint').hidden = !c.maintenance; // P5 AY-2
});

// ── QR (P4 AL): 서버가 정한 공개 주소. 바뀌면 서버가 config를 다시 보낸다 → QR 그림을 다시 받고 경고를 정한다 ──
// 폰에서 열 수 없는 주소(localhost)면 QR 대신 큰 경고, http(HTTPS 아님)면 QR 옆에 작은 경고. 운영 모드에서도 보인다 (현장 실수 방지).
let qrUrl = null;
function renderQr(url) {
  if (!url || url === qrUrl) return;
  qrUrl = url;
  $('qr-img').src = `/qr.svg?u=${encodeURIComponent(url)}`;
  const w = qrWarning(url);
  const box = $('qr-warn');
  box.hidden = !w;
  box.className = `qr-warn${w ? ` ${w.level}` : ''}`;
  $('qr-img').hidden = w?.level === 'block';
  if (w?.kind === 'localhost') box.innerHTML = '이 QR은 폰에서 열 수 없는 주소(localhost)입니다. <code>npm run dev:phone</code>으로 실행하세요.';
  else if (w?.kind === 'insecure') box.textContent = '이 주소에서는 카메라·움직임 센서를 쓸 수 없어요 (HTTPS 아님).';
  document.body.dataset.qrWarn = w ? w.kind : '';
}

// ── 커서 (그림 영역 좌표) ──
// 받은 위치로 바로 옮기지 않고, 커서마다 최근 샘플 4개를 두고 'serverNow() − 지연' 시각의 위치를 매 프레임 그린다 (P1, interp.js).
// 샘플 시각은 폰이 보낸 t(서버 시계 기준). t가 없거나 시계를 아직 못 맞췄으면 받은 시각으로 대신한다.
// 누름·도구·굵기·색은 보간하지 않고 받은 즉시 바꾼다.
// 그리는 중(펜을 누르고 있음)에는 커서 링을 보간 위치가 아니라 그 사람 획의 마지막 점에 붙인다 (P2 V-3).
// 보간은 70ms쯤 뒤처지므로, 선 끝보다 링이 늦게 따라오는 것처럼 보이지 않게 한다. 손을 떼면 다시 보간한다. 렌더러는 그대로.
// 3차 피드백: 위 띠의 명단 (국기 · 이름 · 색). 바뀐 때만 온다
const rosterBand = createRoster({ el: $('roster'), band: $('band-top') });
socket.on('roster', (list) => { rosterBand.set(list); });
const cursorEls = new Map(); // id → { el, track, down }
const interpOn = q.get('interp') !== '0';
function placeCursor(c, pos) {
  const x = pos.x * W, y = pos.y * H;
  c.el.style.transform = `translate(${x}px, ${y}px)`;
  c.pos = { x, y };
  // 이름표(No.N)가 그림 영역 가장자리에서 잘리지 않게: 아래 끝이면 위로, 왼쪽·오른쪽 끝이면 안쪽으로 붙인다
  const edge = `${y > H - 56 ? 'b' : ''}${x < 48 ? 'l' : x > W - 48 ? 'r' : ''}`;
  if (c.edge !== edge) {
    c.edge = edge;
    c.el.classList.toggle('tag-up', edge.includes('b'));
    c.el.classList.toggle('tag-l', edge.includes('l'));
    c.el.classList.toggle('tag-r', edge.includes('r'));
  }
}
/** 누르고 있는 펜 커서면 그 획의 마지막 점 (그림 영역 0~1), 아니면 null */
function strokeTip(id, c) {
  if (!c.down) return null;
  const st = strokes.get(liveStroke.get(id));
  const p = st?.points[st.points.length - 1];
  return p ? { x: p[0], y: p[1] } : null;
}
function updateCursors() {
  const now = clock.now();
  for (const [id, c] of cursorEls) {
    const pos = strokeTip(id, c) || (interpOn ? c.track.at(now) : null);
    if (pos) placeCursor(c, pos);
  }
  drawThreads();
}
socket.on('cursors', (list) => {
  const seen = new Set();
  const now = clock.now();
  for (const c of list) {
    seen.add(c.id);
    let cur = cursorEls.get(c.id);
    if (!cur) {
      const el = document.createElement('div');
      el.className = 'cursor';
      el.innerHTML = '<div class="ring"></div><div class="dot"></div><div class="tag"></div>'; // 개선안: 이름표 (관객 번호)
      el.dataset.id = c.id;
      $('cursors').appendChild(el);
      cur = { el, track: createTrack(config.cursorInterp || {}) };
      cursorEls.set(c.id, cur);
      const pending = pendingPulse.get(c.id);
      if (pending && performance.now() - pending.at < 1000) startPulse(cur.el, pending.color);
      pendingPulse.delete(c.id);
    }
    const el = cur.el;
    cur.color = c.color;
    const tag = rosterBand.nameOf(c.id) ?? (c.no != null ? `No.${c.no}` : ''); // 이름을 적은 사람은 이름, 아니면 관객 번호
    if (cur.tag !== tag) { cur.tag = tag; el.querySelector('.tag').textContent = tag; }
    const eraser = c.tool === 'eraser';
    const size = eraser ? 72 : Math.max(26, c.width + 14);
    el.style.setProperty('--c', c.color);
    const t = clock.synced && Number.isFinite(c.t) ? c.t : now;
    const first = !cur.track.samples.length;
    cur.track.push({ t, x: c.x, y: c.y }, now);
    cur.down = c.down && !eraser;
    if (!c.down) liveStroke.delete(c.id); // 손을 뗐다: 다음 획은 stroke:start에서 다시 잡는다
    if ((!interpOn || first) && !strokeTip(c.id, cur)) placeCursor(cur, c); // 처음 나타날 때는 받은 자리에 바로
    el.classList.toggle('down', c.down);
    el.classList.toggle('eraser', eraser);
    const ring = el.firstChild;
    ring.style.width = ring.style.height = `${size}px`;
  }
  for (const [id, cur] of cursorEls) if (!seen.has(id)) { cur.el.remove(); cursorEls.delete(id); liveStroke.delete(id); }
});

// ── 보정 링 (P1): 폰이 2점 보정 중이면 그 사람 색 링을 겨눌 모서리에 띄운다 ──
// step 0 = 그림 영역 왼쪽 위 모서리, 1 = 오른쪽 아래 모서리, 2 = 가운데(빨리 시작), null = 지움.
// 같은 자리에서 여러 명이 보정하면 링을 겹치지 않게 바깥쪽으로 한 겹씩 넓힌다. 커서 층에만 그린다.
const calibs = new Map(); // id → { color, step }
const CALIB_R0 = 90, CALIB_GAP = 30; // 모서리에서는 1/4만 보이므로 멀리서도 보이게 크게
function renderCalibs() {
  const layer = $('cursors');
  layer.querySelectorAll('.calib-ring, .calib-spot').forEach((el) => el.remove());
  const groups = new Map();
  for (const [id, c] of calibs) {
    if (!groups.has(c.step)) groups.set(c.step, []);
    groups.get(c.step).push({ id, ...c });
  }
  for (const [step, list] of groups) {
    const [x, y] = step === 0 ? [0, 0] : step === 1 ? [W, H] : [W / 2, H / 2];
    const spot = document.createElement('div');
    spot.className = 'calib-spot';
    spot.style.transform = `translate(${x}px, ${y}px)`;
    layer.appendChild(spot);
    list.forEach((c, k) => {
      const el = document.createElement('div');
      el.className = 'calib-ring';
      el.dataset.id = c.id;
      el.dataset.step = String(step);
      const r = CALIB_R0 + k * CALIB_GAP;
      Object.assign(el.style, { width: `${2 * r}px`, height: `${2 * r}px`, transform: `translate(${x - r}px, ${y - r}px)` });
      el.style.setProperty('--c', c.color);
      layer.appendChild(el);
    });
  }
}
socket.on('calib', ({ id, color, step } = {}) => {
  if (!id) return;
  if (step === 0 || step === 1 || step === 2) calibs.set(id, { color, step });
  else calibs.delete(id);
  if (renderer) renderCalibs();
});

// ── 내 커서 찾기 (P1): 그 사람 커서에서 퍼지는 링 (pulseMs, 기본 1.2초). 커서가 아직 없으면 잠깐 기다렸다 붙인다 ──
const pendingPulse = new Map(); // id → { color, at }
function startPulse(host, color) {
  const ms = config.pulseMs || 1200;
  for (const delay of [0, 0.25]) {
    const el = document.createElement('div');
    el.className = 'pulse';
    el.style.setProperty('--c', color);
    el.style.animationDuration = `${ms * (1 - delay)}ms`;
    el.style.animationDelay = `${ms * delay}ms`;
    host.appendChild(el);
    setTimeout(() => el.remove(), ms + 50);
  }
}
socket.on('pulse', ({ id, color } = {}) => {
  const cur = cursorEls.get(id);
  if (cur) startPulse(cur.el, color);
  else pendingPulse.set(id, { color, at: performance.now() });
});

// ── 과녁 테스트 (운영자가 켬): 그림 영역 px 기준 { on, id, x, y, d } ──
socket.on('target', (tg) => {
  const layer = $('target-layer');
  let el = layer.firstElementChild;
  if (!tg?.on) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.className = 'target';
    layer.appendChild(el);
  }
  el.dataset.id = tg.id;
  Object.assign(el.style, { width: `${tg.d}px`, height: `${tg.d}px`, transform: `translate(${tg.x - tg.d / 2}px, ${tg.y - tg.d / 2}px)` });
});

// ── 상태 표시 ──
socket.on('state', (s) => {
  const recovery = s.mode === 'recovery';
  $('hud-mode').textContent = recovery ? '회복 (밝은 색 배분)' : '기본';
  $('hud-mode').className = 'mode' + (recovery ? ' recovery' : '');
  $('hud-l').textContent = s.brightness ? s.brightness.value.toFixed(1) : '–';
  $('hud-stat').textContent = s.brightness ? `(평균 ${s.brightness.mean.toFixed(1)} · 중앙값 ${s.brightness.median})` : '';
  $('hud-active').textContent = s.participants.length;
  $('hud-max').textContent = s.maxActive;
  $('hud-queue').textContent = s.queue.length;
  $('hud-dry').textContent = s.strokeCount.dry;
  $('hud-wet').textContent = s.strokeCount.wet;
  $('slots').textContent = s.queue.length
    ? DT.slotsQueue(s.participants.length, s.queue.length)
    : DT.slots(s.participants.length, s.maxActive);
  // 개선안: 오늘의 색(최근 참여한 사람들 색) · 지금까지 함께 그린 사람 수 · 대기 화면
  renderPalette(s.palette || []);
  // 개선안: 빈 캔버스의 빛의 실 — 선이 쌓일수록 옅어진다 (그림이 주인공. 다 지우면 다시 보임)
  const n = (s.strokeCount?.dry ?? 0) + (s.strokeCount?.wet ?? 0);
  $('ambient').style.opacity = String(Math.max(0.12, 1 - n / 30).toFixed(2));
  if (Number.isFinite(s.visitors)) { $('visitors').textContent = DT.visitors(s.visitors); $('attract-visitors').textContent = DT.visitors(s.visitors); }
  idleSince = s.participants.length || s.queue.length ? null : idleSince ?? performance.now();
  renderAttract();
});

socket.on('connect', () => {
  $('error').classList.add('hidden');
  // 끊긴 동안의 커서가 남지 않게 모두 지운다 (서버가 곧 현재 목록을 보낸다)
  for (const c of cursorEls.values()) c.el.remove();
  cursorEls.clear();
  calibs.clear(); // 보정 링도 서버가 곧 다시 보낸다
  if (renderer) renderCalibs();
});
socket.on('disconnect', () => { sockDrops++; showError('서버 연결이 끊겼습니다. 다시 연결하는 중…'); });
// P5 AY-2 비상 스위치 '잠시 점검 중' (캔버스·그리기는 그대로)
socket.on('maintenance', ({ on } = {}) => { $('maint').hidden = !on; });
// 운영자 '투사 보정 불러오기': 저장소에 넣고 새로고침 (warp.js가 처음에 읽으므로)
socket.on('warp', (w) => {
  if (!w) return;
  try {
    if (w.corners) localStorage.setItem(WARP_KEY, JSON.stringify(w.corners));
    else localStorage.removeItem(WARP_KEY);
  } catch { return; }
  if (readWarpRaw() !== warpSent) reloadSelf('warp-import');
});
// 운영자 토글 (P2): 카메라 모드·보정 점. 바뀌면 이 화면의 M·G 키 설정은 버리고 서버 값을 따른다
socket.on('camMode', ({ camMode: m }) => {
  camMode = m === 'auto' ? 'auto' : 'off';
  markerOverride = null;
  applyMarkers();
});
// P4 AQ: 고급 설정 '표식 표시'. 바뀌면 이 화면의 M 키 설정은 버린다
socket.on('markers', ({ shown }) => {
  markersShown = shown !== false;
  markerOverride = null;
  applyMarkers();
});
socket.on('calibDots', ({ on }) => {
  dotsOn = !!on;
  dotsOverride = null;
  applyMarkers();
});

// ── 단축키 ──
addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'h') $('hud').classList.toggle('hidden');
  else if (k === 'q') { $('qr').classList.toggle('hidden'); $('guide').classList.toggle('hidden'); renderAttract(); } // Q로 QR을 숨기면 대기 화면도 뜨지 않음
  else if (k === 'c') warp?.toggle();
  else if (k === 'r' && document.body.classList.contains('warp-editing')) warp?.reset();
  else if (k === 'f') document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  else if (k === 'm' && markerBand) { markerOverride = !markerBand.shown; applyMarkers(); }
  else if (k === 'g' && calibDots) { dotsOverride = !calibDots.shown; applyMarkers(); }
  else if (k === 'b') { bgDark = !bgDark; applyBg(); } // 개선안: 밝은 종이 ↔ 어두운 배경 비교
  else if (k === 'i') { attractForce = attractForce == null ? !attractShown : null; renderAttract(); } // 개선안: 대기 화면 미리 보기 / 자동으로
});

// ───────────────────────── 개선안: 관객 경험 연출 (캔버스 텍스처 밖, 화면에만) ─────────────────────────

// ① 겹침 빛: 다른 사람 선과 겹친 자리에서 '새로 생긴 색'이 잠깐 피어오른다. 선보다 튀지 않게 짧고 은은하게 (1.6초)
const FX_MAX = 14;
socket.on('overlap', (o) => {
  if (!renderer || !o || q.get('fx') === '0') return;
  const layer = $('fx');
  while (layer.childElementCount >= FX_MAX) layer.firstElementChild.remove();
  const mixed = mixHex(o.b.color, o.a.color);
  const el = document.createElement('div');
  el.className = `spark${o.first ? ' first' : ''}`;
  el.style.transform = `translate(${o.x * W}px, ${o.y * H}px)`;
  el.style.setProperty('--m', mixed);
  el.style.setProperty('--a', o.a.color);
  el.style.setProperty('--b', o.b.color);
  el.innerHTML = '<i class="glow"></i><i class="ring"></i>';
  layer.appendChild(el);
  setTimeout(() => el.remove(), 1700);
});

// ② 실(thread): 서로 다른 두 사람의 커서가 가까우면 두 색의 실로 잇는다 — '함께 그려 보세요'라는 신호이자 '잣다'
const THREAD_PX = 380;
const threadPool = [];
function drawThreads() {
  const svg = $('threads');
  if (!svg) return;
  const list = [...cursorEls.values()].filter((c) => c.pos && c.color);
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const d = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y);
      if (d > THREAD_PX || d < 1) continue;
      let el = threadPool[n];
      if (!el) {
        el = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        el.innerHTML = '<line class="t1"/><line class="t2"/><circle r="5"/>';
        svg.appendChild(el);
        threadPool[n] = el;
      }
      const mx = (a.pos.x + b.pos.x) / 2, my = (a.pos.y + b.pos.y) / 2;
      const [l1, l2, dot] = el.children;
      for (const [l, from, col] of [[l1, a, a.color], [l2, b, b.color]]) {
        l.setAttribute('x1', from.pos.x); l.setAttribute('y1', from.pos.y);
        l.setAttribute('x2', mx); l.setAttribute('y2', my);
        l.style.stroke = col;
      }
      dot.setAttribute('cx', mx); dot.setAttribute('cy', my);
      dot.style.fill = mixHexCached(a.color, b.color);
      el.style.opacity = String(Math.min(1, 1.25 * (1 - d / THREAD_PX)) * (a.down || b.down ? 1 : 0.75));
      el.style.display = '';
      n++;
    }
  }
  for (let k = n; k < threadPool.length; k++) threadPool[k].style.display = 'none';
}
const mixCache = new Map();
function mixHexCached(a, b) {
  const key = `${a}|${b}`;
  if (!mixCache.has(key)) { if (mixCache.size > 400) mixCache.clear(); mixCache.set(key, mixHex(a, b)); }
  return mixCache.get(key);
}

// ③ 완료 서명: 누군가 '완료'하면 그 사람의 선이 캔버스 위에서 잠깐 빛나고 이름표가 떠오른다 (3.5초)
const sigCache = new Map(); // 선 id → { px, width, color, at } (strokes:commit에서)
const signatures = []; // { strokes, color, no, t0 }
const SIG_MS = 3500;
socket.on('signature', (s) => {
  if (!renderer || !s?.ids?.length) return;
  const list = s.ids.map((id) => sigCache.get(id)).filter(Boolean);
  for (const id of s.ids) sigCache.delete(id);
  if (!list.length) return;
  signatures.push({ strokes: list, color: s.color, no: s.no, t0: performance.now() });
  const last = list.at(-1).px.at(-1);
  if (last && s.no != null) {
    const tag = document.createElement('div');
    tag.className = 'sig-tag';
    tag.style.setProperty('--c', s.color);
    const name = rosterBand.nameOf(s.id);
    tag.innerHTML = `<b></b> <span>${DT.signed}</span>${s.partners ? ` <em>${DT.signedWith(s.partners)}</em>` : ''}`;
    tag.firstChild.textContent = name ? DT.named(name) : `No.${s.no}`; // 관객이 적은 글자는 늘 textContent로
    $('fx').appendChild(tag);
    // 이름표 실제 폭·높이로 그림 영역 안에 넣는다 ('함께 그린 사람' 글이 붙으면 160px보다 넓어 오른쪽 끝에서 잘렸다)
    const tw = tag.offsetWidth || 160, th = tag.offsetHeight || 44;
    tag.style.transform = `translate(${Math.max(10, Math.min(W - tw - 10, last[0]))}px, ${Math.max(10, Math.min(H - th - 26, last[1]))}px)`;
    setTimeout(() => tag.remove(), SIG_MS + 300);
  }
});
setInterval(() => { const old = performance.now() - 10000; for (const [id, v] of sigCache) if (v.at < old) sigCache.delete(id); }, 5000);
function drawSignatures(now) {
  const cv = $('sig');
  if (!signatures.length) { if (cv.dataset.on) { cv.getContext('2d').clearRect(0, 0, W, H); delete cv.dataset.on; } return; }
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  cv.dataset.on = '1';
  for (let i = signatures.length - 1; i >= 0; i--) {
    const sg = signatures[i];
    const k = (now - sg.t0) / SIG_MS;
    if (k >= 1) { signatures.splice(i, 1); continue; }
    const alpha = k < 0.12 ? k / 0.12 : k > 0.6 ? (1 - k) / 0.4 : 1;
    ctx.save();
    ctx.globalAlpha = alpha * 0.9;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.shadowColor = sg.color;
    ctx.shadowBlur = 28;
    for (const st of sg.strokes) {
      ctx.beginPath();
      st.px.forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (st.px.length === 1) ctx.lineTo(st.px[0][0] + 0.1, st.px[0][1]);
      ctx.strokeStyle = 'rgba(255,255,255,.85)';
      ctx.lineWidth = Math.max(3, st.width * 0.35);
      ctx.stroke();
    }
    ctx.restore();
  }
}

// ④ 오늘의 색: 띠 가운데에 최근 참여한 사람들의 색 (다양한 사람이 올수록 팔레트가 풍성해진다)
let paletteKey = '';
function renderPalette(colors) {
  const key = colors.join(',');
  if (key === paletteKey) return;
  paletteKey = key;
  $('palette-dots').innerHTML = colors.map((c) => `<i style="background:${c}"></i>`).join('');
  $('palette').hidden = !colors.length;
}

// ⑤ 대기 화면: 아무도 그리지 않은 채 idleMs가 지나면 작품 제목·규칙·큰 QR을 캔버스 위에 은은하게 띄운다 (누가 참여하면 바로 사라짐)
const IDLE_MS = Number(q.get('idle') ?? 20) * 1000;
let idleSince = performance.now();
let attractShown = false, attractForce = null;
function renderAttract() {
  const on = attractForce ?? (q.get('idle') !== '0' && !$('guide').classList.contains('hidden') && idleSince != null && performance.now() - idleSince >= IDLE_MS);
  if (on === attractShown) return;
  attractShown = on;
  $('attract').classList.toggle('on', on);
  if (on) $('attract-qr').src = $('qr-img').src;
}
setInterval(renderAttract, 1000);

// 테스트·디버그용
window.gyeopbit = {
  get renderer() { return renderer; },
  strokes,
  // P5 AU-3: 마른 획 캔버스 상태 (시험·scale-test)
  canvas: () => ({ baseN, epoch, serverBakeN, busy: !!loader?.busy, kind: loader?.kind ?? null, progress: loader?.progress ?? null, ...loader?.stats, bake: { ...bakeStats, pending: bakeJobs.length + (bakeBusy ? 1 : 0) }, wet: wetOrder.length, inconsistent }),
  /** 시험용: 지금 base와 '처음부터 1..baseN을 한 번에 다시 그린 것'의 픽셀 차이 (구운 층 + 나머지 = 전체 확인, P5 AU-3 ④) */
  async fullReplayDiff() {
    const r = await fetch(`/api/canvas/strokes?from=1&to=${baseN}`, { headers: { 'X-Display-Token': displayToken } });
    const list = (await r.text()).split('\n').filter(Boolean).map((l) => prepStroke(JSON.parse(l)));
    const t = renderer.makeTarget();
    for (const s of list) renderer.replayStroke(t, s);
    const a = renderer.readTarget(t), b = renderer.readTarget(renderer.base);
    renderer.freeTarget(t);
    let diff = 0, max = 0;
    for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d) { diff++; if (d > max) max = d; } }
    return { strokes: list.length, bytes: a.length, diffBytes: diff, maxDiff: max };
  },
  clock,
  latency: () => summarize(recentLatency()),
  /** 시험용: 지난번 뒤로 그린 손 → 화면 지연 값들 (가져가면 비움) */
  drainLatency: () => latDrain.splice(0),
  socket: () => ({ connected: socket.connected, drops: sockDrops }),
  /** 자동 회복 상태 (P5 AW 시험) */
  recovery: () => ({ glLost, glRestores, reloads: reloadsSoFar, lastReload, wakeLock: wakeState, warp: readWarpRaw(), webgl: webglName }),
  /** 관객 글 (P5 AX·AY): 언어, '잠시 점검 중'이 보이는가 */
  text: () => ({ lang: DLANG, guide: $('guide-main').textContent, slots: $('slots').textContent, maintenance: !$('maint').hidden }),
  /** 시험용: 프레임을 멈춘 것처럼 (멈춤 감시가 새로고침하는지) */
  stallFramesForTest: () => { stallForTest = true; },
  cursors: () => [...cursorEls].map(([id, c]) => ({ id, samples: c.track.samples.length, delay: c.track.delay() })),
  calibs: () => [...calibs].map(([id, c]) => ({ id, ...c })),
  measure: () => measure(renderer.readPixels()),
  roster: () => rosterBand.debug(),
  markers: () => ({ camMode, shown: !!markerBand?.shown, dots: !!calibDots?.shown }),
  qr: () => ({ url: qrUrl, warn: qrWarning(qrUrl || '') }),
};
