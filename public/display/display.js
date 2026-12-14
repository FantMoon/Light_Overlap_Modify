// 표시 화면: 서버가 보내는 선을 물감처럼 섞어 그리고, 캔버스 명도를 재서 서버에 알려 준다.
import { PaintRenderer } from './renderer.js';
import { createWarp } from './warp.js';
import { hexToRgb, srgbToLinear, yToL } from '/shared/color.js';
import { logoSvg } from '/shared/logo.js';

const $ = (id) => document.getElementById(id);
$('logo').innerHTML = logoSvg(36);

const W = 1920, H = 1080;
let renderer;
try {
  const q = new URLSearchParams(location.search); // 튜닝용: /display?mixT=0.5&glaze=0.22
  renderer = new PaintRenderer($('paint'), { w: W, h: H, mixT: Number(q.get('mixT') ?? 0.5), glaze: Number(q.get('glaze') ?? 0.22) });
} catch (e) {
  $('error').textContent = `렌더러 초기화 실패: ${e.message}`;
  $('error').classList.remove('hidden');
  throw e;
}
const warp = createWarp($('stage'), W, H);

// ── 선 모델 (서버 상태의 사본) ──
const strokes = new Map();
let dryOrder = [];
let wetOrder = [];

let needRebuildBase = false;
let needRebuildWet = false;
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

function addStroke(s) {
  const stroke = { ...s, seed: seedOf(s.id), rgb: hexToRgb(s.color).map((v) => v / 255), px: s.points.map(toPx) };
  strokes.set(s.id, stroke);
  return stroke;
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

const socket = io('/display', { auth: { token: displayToken } });
socket.on('connect_error', (e) => {
  if (e.message !== 'unauthorized') return;
  $('error').textContent = '표시 화면 토큰이 필요합니다. 서버 콘솔에 출력된 주소로 여세요.';
  $('error').classList.remove('hidden');
});

socket.on('canvas:full', (st) => {
  strokes.clear();
  dryOrder = st.dry.map((s) => addStroke(s).id);
  wetOrder = st.wet.map((s) => addStroke(s).id);
  needRebuildBase = true;
  dabQueue.length = 0;
  commitQueue.length = 0;
});

socket.on('stroke:start', (s) => {
  const st = addStroke(s);
  wetOrder.push(st.id);
  const p = st.px[0];
  dabQueue.push([st, p, p, null]);
});

socket.on('stroke:point', ({ id, p }) => {
  const st = strokes.get(id);
  if (!st) return;
  st.points.push(p);
  const px = toPx(p);
  st.px.push(px);
  const n = st.px.length;
  dabQueue.push([st, st.px[n - 2], px, st.px[n - 3] || st.px[n - 2]]);
});

socket.on('strokes:remove', ({ ids }) => {
  ids.forEach((id) => strokes.delete(id));
  wetOrder = wetOrder.filter((id) => strokes.has(id));
  needRebuildWet = true;
});

socket.on('strokes:commit', ({ ids }) => {
  const set = new Set(ids);
  wetOrder = wetOrder.filter((id) => !set.has(id));
  dryOrder.push(...ids);
  commitQueue.push(...ids);
});

// ── 프레임 루프 ──
function frame() {
  const t0 = performance.now();
  const pick = (ids) => ids.map((id) => strokes.get(id)).filter(Boolean);
  if (needRebuildBase) {
    renderer.rebuildBase(pick(dryOrder));
    renderer.rebuildWet(pick(wetOrder));
    needRebuildBase = needRebuildWet = false;
    commitQueue.length = dabQueue.length = 0;
    dirty = true;
  } else if (commitQueue.length) {
    renderer.commit(pick(commitQueue));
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
  if (dirty) {
    renderer.present();
    dirty = false;
    changedSinceSnapshot = true;
    const ms = performance.now() - t0;
    if (ms > 50) console.debug(`[frame] ${ms.toFixed(0)}ms`);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ── 캔버스 명도 측정 & 스냅샷 ──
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
const snapCanvas = document.createElement('canvas');
snapCanvas.width = W; snapCanvas.height = H;

async function sample() {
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
socket.on('config', (c) => {
  config = c;
  clearInterval(sampleTimer);
  sampleTimer = setInterval(sample, c.brightnessIntervalMs);
  setTimeout(sample, 1000);
});

// ── 커서 ──
const cursorEls = new Map();
socket.on('cursors', (list) => {
  const seen = new Set();
  for (const c of list) {
    seen.add(c.id);
    let el = cursorEls.get(c.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'cursor';
      el.innerHTML = '<div class="ring"></div><div class="dot"></div>';
      $('cursors').appendChild(el);
      cursorEls.set(c.id, el);
    }
    const eraser = c.tool === 'eraser';
    const size = eraser ? 72 : Math.max(26, c.width + 14);
    el.style.setProperty('--c', c.color);
    el.style.transform = `translate(${c.x * W}px, ${c.y * H}px)`;
    el.classList.toggle('down', c.down);
    el.classList.toggle('eraser', eraser);
    const ring = el.firstChild;
    ring.style.width = ring.style.height = `${size}px`;
  }
  for (const [id, el] of cursorEls) if (!seen.has(id)) { el.remove(); cursorEls.delete(id); }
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
    ? `지금 ${s.participants.length}명 그리는 중 · 대기 ${s.queue.length}명`
    : `지금 ${s.participants.length} / ${s.maxActive}명 그리는 중`;
});

socket.on('connect', () => {
  $('error').classList.add('hidden');
  // 끊긴 동안의 커서가 남지 않게 모두 지운다 (서버가 곧 현재 목록을 보낸다)
  for (const el of cursorEls.values()) el.remove();
  cursorEls.clear();
});
socket.on('disconnect', () => {
  $('error').textContent = '서버 연결이 끊겼습니다. 다시 연결하는 중…';
  $('error').classList.remove('hidden');
});

// ── 단축키 ──
addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'h') $('hud').classList.toggle('hidden');
  else if (k === 'q') $('qr').classList.toggle('hidden');
  else if (k === 'c') warp.toggle();
  else if (k === 'r' && document.body.classList.contains('warp-editing')) warp.reset();
  else if (k === 'f') document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
});

// 테스트·디버그용
window.gyeopbit = { renderer, strokes, measure: () => measure(renderer.readPixels()) };
