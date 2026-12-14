// 관객 폰 웹앱: QR 접속 → 얼굴로 나의 색 → (대기) → 기준점 → 그리기 → 완료
import { t, applyI18n, setLang, getLang } from './i18n.js';
import { createAim } from './aim.js';
import { randomColor } from './face-color.js';
import { lchToHex } from '/shared/color.js';
import { logoSvg } from '/shared/logo.js';
import { createClock } from '/shared/clock.js';
import * as account from './account.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

// ── 로컬 저장 (실패해도 동작) ──
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('gyeopbit.' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('gyeopbit.' + k, JSON.stringify(v)); } catch { /* 무시 */ } },
  del(k) { try { localStorage.removeItem('gyeopbit.' + k); } catch { /* 무시 */ } },
};
const uuid = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
let clientId = store.get('clientId') || uuid(); // ?reset(디버그)일 때만 바뀐다
store.set('clientId', clientId);

let myColor = store.get('color'); // { hue, family, source } — 서버가 기억하는 색이 기준
let myHex = null; // 서버가 정해 준 실제 색 (명도 포함)
let inputMode = params.get('input') || store.get('inputMode'); // 'aim' | 'touch'
let current = 'intro';
let endAt = null;
let artist = false;
const tool = { tool: 'pen', style: 'brush', width: 'm' };
// 서버 설정 (그림 영역 비율 등). 한 번만 받아 여러 곳에서 쓴다.
const configReady = fetch('/api/config').then((r) => r.json()).catch(() => null);
// 겨누기: 세로 시야각은 그림 영역 비율로 정한다. 설정이 오기 전에는 같은 기본 비율(1920×800)을 쓴다.
const DEFAULT_PAINT_ASPECT = 1920 / 800;
const aim = createAim({ aspect: DEFAULT_PAINT_ASPECT });
configReady.then((cfg) => {
  const p = cfg?.paint;
  if (!(p?.w > 0 && p?.h > 0)) return;
  aim.setAspect(p.w / p.h);
  // 터치 패드 = 그림 영역과 같은 비율 (phone.css의 .pad)
  document.documentElement.style.setProperty('--paint-aspect', `${p.w} / ${p.h}`);
  if (current === 'draw' && inputMode === 'touch') sizePad();
});

// ── 테스트·시연용 주소 옵션 ──
// ?reset(저장된 색·아이디 초기화)과 ?hue(색상각 직접 지정)는 ?debug=<토큰>이 서버에서 확인될 때만 쓴다.
// 확인되지 않으면 두 옵션을 무시하고 주소에서 지운다. ?input 같은 다른 옵션은 그대로 둔다.
// 서버 접속(hello)은 이 확인이 끝난 뒤에 한다 (?reset이면 새 clientId로 접속해야 하므로).
let debugToken = null; // 서버가 확인해 준 디버그 토큰
const debugReady = (async () => {
  const token = params.get('debug');
  const before = params.toString();
  if (token && (params.has('reset') || params.has('hue'))) {
    try {
      const res = await fetch('/api/debug-check?token=' + encodeURIComponent(token), { cache: 'no-store' });
      if ((await res.json()).ok === true) debugToken = token;
    } catch { /* 확인 실패 = 디버그 아님 */ }
  }
  if (!debugToken) {
    params.delete('reset');
    params.delete('hue');
  } else if (params.has('reset')) {
    ['color', 'clientId', 'inputMode'].forEach(store.del);
    clientId = uuid();
    store.set('clientId', clientId);
    myColor = null;
    inputMode = params.get('input');
    params.delete('reset'); // 새로고침해도 다시 초기화되지 않게
    document.documentElement.style.removeProperty('--me');
    renderIntro();
  }
  if (params.toString() !== before) {
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
  }
})();

// ── 화면 전환 ──
function show(name) {
  current = name;
  document.querySelectorAll('.screen').forEach((s) => (s.hidden = s.dataset.screen !== name));
  scrollTo(0, 0);
  if (name === 'draw') enterDraw();
}
function setMe(hex) {
  document.documentElement.style.setProperty('--me', hex);
}
const previewHex = (c) => lchToHex(72, c.hue);

// ── 첫 화면 ──
$('logo').innerHTML = logoSvg(96);
applyI18n();
$('lang').textContent = getLang() === 'ko' ? 'EN' : '한국어';
$('lang').onclick = () => {
  setLang(getLang() === 'ko' ? 'en' : 'ko');
  $('lang').textContent = getLang() === 'ko' ? 'EN' : '한국어';
  refreshDynamicText();
};

function renderIntro() {
  const has = !!myColor;
  $('saved').hidden = !has;
  $('btn-join-saved').hidden = !has;
  $('btn-start').hidden = has;
  if (has) {
    $('saved-swatch').style.background = previewHex(myColor);
    setMe(previewHex(myColor));
  }
}
renderIntro();

// 앱 안 브라우저(카카오톡·인스타그램 등) 안내
const ua = navigator.userAgent;
if (/KAKAOTALK|Instagram|FBAN|FBAV|Line\/|NAVER\(inapp|everytimeApp|DaumApps/i.test(ua)) {
  $('inapp').hidden = false;
  $('inapp-open').onclick = () => {
    const url = location.href;
    if (/KAKAOTALK/i.test(ua)) location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(url);
    else if (/Android/i.test(ua)) location.href = `intent://${url.replace(/^https?:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;end`;
    else $('inapp-copy').click();
  };
  $('inapp-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); $('inapp-copy').textContent = t('copied'); } catch { /* 무시 */ }
  };
}

// ── 선택: 계정에 색 저장 ──
(async () => {
  try {
    const cfg = await configReady;
    if (!(await account.initAccount(cfg))) return;
    const user = await account.currentUser();
    if (user) {
      const saved = await account.loadColor();
      if (saved) { myColor = saved; store.set('color', saved); renderIntro(); }
      else if (myColor) await account.saveColor(myColor);
      $('account-info').hidden = false;
      $('account-info').textContent = t('loggedIn', user.email || user.user_metadata?.name || 'account');
    } else {
      $('btn-login').hidden = false;
      $('btn-login').onclick = () => account.signIn('kakao');
    }
  } catch { /* 선택 기능이므로 무시 */ }
})();

$('btn-start').onclick = () => {
  // 테스트·시연용: ?debug=<토큰>&hue=200 처럼 주면 얼굴 인식을 건너뛰고 그 색상각을 쓴다
  if (debugToken && params.has('hue')) return setColor({ hue: Number(params.get('hue')), family: 'warm', source: 'test' });
  startFace();
};
$('btn-join-saved').onclick = () => join();

// ── 얼굴 등록 ──
const ring = $('face-ring');
const TICKS = 72;
ring.innerHTML = Array.from({ length: TICKS }, (_, i) => {
  const a = (i / TICKS) * Math.PI * 2 - Math.PI / 2;
  const r1 = 132, r2 = 146;
  return `<line x1="${150 + Math.cos(a) * r1}" y1="${150 + Math.sin(a) * r1}" x2="${150 + Math.cos(a) * r2}" y2="${150 + Math.sin(a) * r2}" data-h="${(i / TICKS) * 360}"/>`;
}).join('');
const tickEls = [...ring.querySelectorAll('line')];
function setRingProgress(p) {
  const lit = Math.round(p * TICKS);
  tickEls.forEach((el, i) => (el.style.stroke = i < lit ? `hsl(${el.dataset.h} 80% 60%)` : ''));
}

let faceAbort = null;
async function startFace() {
  show('face');
  setRingProgress(0);
  $('btn-skip').hidden = true;
  const skipTimer = setTimeout(() => ($('btn-skip').hidden = false), 7000);
  faceAbort = new AbortController();
  try {
    const { captureFaceColor } = await import('./face.js');
    const res = await captureFaceColor($('video'), ({ progress, hint }) => {
      setRingProgress(progress);
      $('face-hint').textContent = t(hint);
    }, faceAbort.signal);
    clearTimeout(skipTimer);
    setColor({ hue: res.hue, family: res.family, source: 'face' });
  } catch (e) {
    clearTimeout(skipTimer);
    if (e.name === 'AbortError') return;
    console.warn('얼굴 인식 실패', e);
    $('face-hint').textContent = t('faceCameraError');
    $('btn-skip').hidden = false;
  }
}
$('btn-skip').onclick = () => {
  faceAbort?.abort();
  const r = randomColor();
  setColor({ hue: r.hue, family: r.family, source: 'random' });
};

function setColor(c) {
  myColor = c;
  store.set('color', c);
  account.accountEnabled() && account.saveColor(c);
  const hex = previewHex(c);
  setMe(hex);
  $('color-big').style.background = hex;
  $('color-hex').textContent = hex.toUpperCase();
  $('color-family').textContent = t(c.source === 'random' ? 'familyRandom' : c.family === 'warm' ? 'familyWarm' : 'familyCool');
  show('color');
}
$('btn-join').onclick = () => join();

// ── 참여 ──
async function decideInputMode() {
  if (inputMode) {
    if (inputMode === 'aim') { await aim.requestPermission(); aim.start(); }
    return;
  }
  const ok = (await aim.requestPermission()) && (await aim.probe());
  inputMode = ok ? 'aim' : 'touch';
}

async function join() {
  for (const b of [$('btn-join'), $('btn-join-saved'), $('btn-again')]) b.disabled = true;
  try {
    await decideInputMode(); // iOS 권한 요청은 버튼 탭 안에서 해야 한다
    requestWakeLock();
    // 색상 직접 지정(?hue)은 서버가 디버그 토큰을 확인한다
    const msg = myColor?.source === 'test' ? { ...myColor, debugToken } : myColor;
    const status = await new Promise((r) => socket.emit('join', msg, r));
    if (status?.error) {
      // 서버가 이 색을 받지 않음 (토큰 없는 색 직접 지정 등) → 저장된 색을 버리고 처음부터
      myColor = null;
      store.del('color');
      renderIntro();
      show('intro');
      return;
    }
    route(status);
  } finally {
    for (const b of [$('btn-join'), $('btn-join-saved'), $('btn-again')]) b.disabled = false;
  }
}

let wakeLock = null;
async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* 무시 */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && (current === 'draw' || current === 'queue')) requestWakeLock();
});

// 한 사람에게 한 색: 서버가 기억하는 색이 기준이다. 다르면 서버 값으로 맞추고 기기에도 저장한다.
function syncColor(status) {
  if (status.hue == null || status.hue === myColor?.hue) return;
  myColor = { ...myColor, hue: status.hue, family: status.family ?? myColor?.family };
  store.set('color', myColor);
  if (current === 'intro') renderIntro();
}

function route(status) {
  if (!status) return;
  syncColor(status);
  if (status.state === 'active') {
    myHex = status.color;
    setMe(myHex);
    artist = status.artist;
    endAt = status.remainingMs == null ? null : Date.now() + status.remainingMs;
    if (current === 'draw' || current === 'calib') { updateTimer(); return; }
    if (inputMode === 'aim' && !aim.calibrated) show('calib');
    else show('draw');
  } else if (status.state === 'queued') {
    $('queue-pos').textContent = t('queuePos', status.position);
    show('queue');
  } else if (status.state === 'idle' && ['queue', 'draw', 'calib'].includes(current)) {
    if (current === 'queue') { renderIntro(); show('intro'); }
    // 그리는 중인데 서버는 참여가 끝났다고 함 (서버 재시작, 끊긴 동안 유예 시간 초과 등)
    // → 계속 그려도 좌표가 버려지므로 완료 화면으로 보낸다.
    else showDone('lost');
  }
  // intro·face·color·done 화면에서 idle을 받으면 아무것도 하지 않는다.
}

$('btn-leave').onclick = () => { socket.emit('leaveQueue'); renderIntro(); show('intro'); };

// ── 기준점 ──
$('btn-calib').onclick = async () => {
  // 새로고침 후에는 센서 권한을 다시 받아야 할 수 있다 (iOS)
  if (!aim.calibrate() && (await aim.requestPermission()) && (await aim.probe(800))) aim.calibrate();
  if (!aim.calibrated) { inputMode = 'touch'; show('draw'); return; }
  navigator.vibrate?.(40);
  show('draw');
};
$('btn-to-touch').onclick = () => { inputMode = 'touch'; store.set('inputMode', 'touch'); show('draw'); };
$('btn-recalib').onclick = () => show('calib');

// ── 그리기 ──
function enterDraw() {
  store.set('inputMode', inputMode);
  $('my-swatch').style.background = myHex;
  $('aim-area').hidden = inputMode !== 'aim';
  $('touch-area').hidden = inputMode !== 'touch';
  refreshDynamicText();
  if (inputMode === 'touch') sizePad();
  updateTimer();
}

function refreshDynamicText() {
  $('btn-mode').textContent = inputMode === 'aim' ? t('useTouch') : t('useAim');
  $('hold-label').textContent = tool.tool === 'eraser' ? t('holdErase') : t('hold');
  $('time-label').textContent = artist ? t('artist') : t('remaining');
}

$('btn-mode').onclick = async () => {
  if (inputMode === 'aim') { inputMode = 'touch'; show('draw'); return; }
  const ok = (await aim.requestPermission()) && (await aim.probe());
  if (!ok) { alert('이 기기에서는 방향 센서를 쓸 수 없어요 / Motion sensor unavailable'); return; }
  inputMode = 'aim';
  show('calib');
};

function bindSeg(id, key) {
  $(id).addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    tool[key] = b.dataset[key];
    $(id).querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    $('hold').classList.toggle('eraser', tool.tool === 'eraser');
    $('eraser-note').hidden = tool.tool !== 'eraser';
    refreshDynamicText();
  });
}
bindSeg('tool-seg', 'tool');
bindSeg('style-seg', 'style');
bindSeg('width-seg', 'width');

// 누르는 동안 그리기 (겨누기 모드)
let holding = false;
const hold = $('hold');
const setHold = (v) => { holding = v; hold.classList.toggle('active', v); if (v) navigator.vibrate?.(10); };
hold.addEventListener('pointerdown', (e) => { e.preventDefault(); hold.setPointerCapture(e.pointerId); setHold(true); });
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) hold.addEventListener(ev, () => setHold(false));
hold.addEventListener('contextmenu', (e) => e.preventDefault());

// 터치 패드 (터치 모드): 패드 = 그림 영역과 같은 비율 (1920×800 = 2.4:1, phone.css --paint-aspect).
// 네 모서리가 그림 영역의 네 모서리. 둥근 모서리는 바로 누를 수 없지만 누른 채 밖으로 끌면 0~1로 잘려 닿는다.
const pad = $('pad');
const padCtx = pad.getContext('2d');
let touchPos = null;
let touching = false;
let trail = [];
function sizePad() {
  const r = pad.getBoundingClientRect();
  pad.width = Math.round(r.width * devicePixelRatio);
  pad.height = Math.round(r.height * devicePixelRatio);
}
addEventListener('resize', () => current === 'draw' && inputMode === 'touch' && sizePad());
const padPoint = (e) => {
  const r = pad.getBoundingClientRect();
  return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
};
pad.addEventListener('pointerdown', (e) => { e.preventDefault(); pad.setPointerCapture(e.pointerId); touching = true; touchPos = padPoint(e); trail.push({ ...touchPos, t: performance.now(), start: true }); });
pad.addEventListener('pointermove', (e) => { if (!touching) return; touchPos = padPoint(e); trail.push({ ...touchPos, t: performance.now() }); });
for (const ev of ['pointerup', 'pointercancel']) pad.addEventListener(ev, () => { touching = false; });

function drawTrail(now) {
  const w = pad.width, h = pad.height;
  padCtx.clearRect(0, 0, w, h);
  trail = trail.filter((p) => now - p.t < 2500);
  padCtx.lineCap = padCtx.lineJoin = 'round';
  padCtx.lineWidth = ({ s: 3, m: 6, l: 11 })[tool.width] * devicePixelRatio;
  for (let i = 1; i < trail.length; i++) {
    const a = trail[i - 1], b = trail[i];
    if (b.start) continue;
    padCtx.globalAlpha = Math.max(0, 1 - (now - b.t) / 2500);
    padCtx.strokeStyle = tool.tool === 'eraser' ? '#999' : myHex;
    padCtx.beginPath();
    padCtx.moveTo(a.x * w, a.y * h);
    padCtx.lineTo(b.x * w, b.y * h);
    padCtx.stroke();
  }
  padCtx.globalAlpha = 1;
}

// 좌표 전송 루프: 그리는 중엔 최대 30회/초, 겨누기 모드에선 커서 표시용으로 5회/초
let lastSent = 0;
let lastMsg = '';
let wasDown = false;
function loop(now) {
  requestAnimationFrame(loop);
  if (current !== 'draw') return;
  let pos = null, down = false;
  if (inputMode === 'aim') { pos = aim.read(now); down = holding && !!pos; }
  else { pos = touchPos; down = touching; drawTrail(now); }
  if (!pos) return;
  const msg = { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4), down, tool: tool.tool, style: tool.style, width: tool.width };
  const key = JSON.stringify(msg);
  const changed = key !== lastMsg;
  let send = false;
  if (down !== wasDown) send = true; // 누름/뗌은 바로 보낸다
  else if (down) send = changed && now - lastSent >= 33;
  else if (inputMode === 'aim') send = changed && now - lastSent >= 200; // 겨누는 위치(커서)만 표시
  if (!send) return;
  // 지연 측정(P0-2): t = 보낸 시각(서버 시계 기준), src = 입력 방식, q = 입력 품질(지금은 항상 1).
  // 시계를 맞추기 전에는 t를 빼고 보낸다 (서버는 t 없는 값은 지연 기록에서 무시).
  socket.emit('pointer', { ...msg, src: inputMode, q: 1, ...(clock.synced && { t: clock.now() }) });
  lastSent = now; lastMsg = key; wasDown = down;
}
requestAnimationFrame(loop);

// 남은 시간
function updateTimer() {
  if (artist || endAt == null) { $('time-left').textContent = '∞'; return; }
  const ms = Math.max(0, endAt - Date.now());
  const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000);
  $('time-left').textContent = `${m}:${String(s).padStart(2, '0')}`;
}
setInterval(() => current === 'draw' && updateTimer(), 500);

$('btn-finish').onclick = () => {
  if (confirm(t('finishConfirm'))) socket.emit('finish');
};

// ── 완료 ──
function showDone(reason) {
  $('done-swatch').style.background = myHex || previewHex(myColor);
  $('done-title').textContent = t({ timeout: 'doneTimeout', admin: 'doneAdmin', disconnect: 'doneDisconnect', lost: 'doneLost' }[reason] || 'doneTitle');
  setHold(false); touching = false; trail = [];
  wakeLock?.release?.().catch(() => {});
  show('done');
}
$('btn-again').onclick = () => join();

// ── 서버 연결 ──
const socket = io('/phone', { transports: ['websocket', 'polling'], autoConnect: false });
const clock = createClock(socket); // 접속·재접속마다 서버 시계와 맞춘다
debugReady.then(() => socket.connect());
socket.on('connect', () => {
  $('offline').hidden = true;
  // ua는 입력 기록(inputlog)에서 기기별 정확도·지연을 나눠 보려고 보낸다 (160자까지)
  socket.emit('hello', { clientId, lang: getLang(), ua: navigator.userAgent.slice(0, 160) }, ({ status }) => {
    // 새로고침·재접속: 진행 중이던 상태로 복귀. idle도 넘겨야 그리던 화면이 멈추지 않는다.
    route(status);
  });
});
socket.on('disconnect', () => ($('offline').hidden = false));
socket.on('status', route);
socket.on('ended', ({ reason }) => showDone(reason));

window.gyeopbit = { aim, socket, clock, get clientId() { return clientId; }, get state() { return { current, inputMode, myHex, myColor }; } };
