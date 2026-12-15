// 관객 폰 웹앱: QR 접속 → 얼굴로 나의 색 → (센서 점검) → (대기) → 기준점 → 그리기 → 완료
import { t, applyI18n, setLang, getLang } from './i18n.js';
import { createAim } from './aim.js';
import { createGyro, parseOneEuro, mountGyroDebug } from './gyro.js';
import { solveTwoPoint, quickCalibration, GYRO_DEFAULTS, OneEuro, postureFor } from './gyro-core.js';
import { randomColor } from './face-color.js';
import { lchToHex } from '/shared/color.js';
import { logoSvg } from '/shared/logo.js';
import { createClock } from '/shared/clock.js';
import * as account from './account.js';
import { createCamTrack } from './camtrack.js';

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
// 입력 방식 (= pointer.src): 'aim'(방향 센서, aim.js) | 'gyro'(자이로 엔진, P1) | 'touch' | 'cam'(뒷면 카메라, P2 실험)
// 참여할 때 고르는 순서: 주소 ?engine= (예전 ?input=도 받음) → 이 기기에서 터치를 고른 적이 있으면 터치
//   → 서버 기본 엔진(aimEngine: AIM_ENGINE 환경 변수, 운영자 화면 전환. 새로 시작하는 참여부터) → aim
// cam은 카메라 모드(camMode)가 auto일 때만. 아니면 없는 것으로 보고 다음 순서로 내려간다.
const ENGINES = ['aim', 'gyro', 'touch', 'cam'];
const urlEngine = [params.get('engine'), params.get('input')].find((v) => ENGINES.includes(v)) || null;
let serverEngine = null; // hello 응답·'engine' 이벤트·/api/config로 받는다
let inputMode = null; // 이번 참여의 입력 방식
let pointEngine = null; // 이번 참여에서 겨누기에 쓰는 엔진 ('aim' | 'gyro'). 터치로 바꿨다가 돌아올 때 쓴다
let fallbackFrom = null; // 처음 고른 엔진을 못 써서 다른 방식으로 바뀌었으면 그 엔진: 'gyro'(센서 점검 실패) | 'cam'(카메라를 못 엶)
let fallbackReason = null; // (P2) cam을 못 쓴 이유: NotAllowedError·NotFoundError·NotSupportedError·insecure·camMode-off 등
let camMode = null; // (P2) 'off' | 'auto' (/api/config, hello, 'camMode' 이벤트)
// (P3 AE-2) 쥐는 자세: 참여를 시작할 때의 camMode로 정하고(postureFor) 그 참여 동안 유지한다.
// 운영자가 참여 중에 camMode를 바꿔도 다음 참여부터 (카메라를 끄면 지금 참여는 같은 자세로 자이로에 내려간다).
let joinCamMode = null;
let posture = null; // 'back'(사진 자세, 뒷면 카메라가 벽) | 'top'(P1 윗변) | null(터치)
let sensorQ = null; // 자이로 센서 점검 결과 { hz, noiseDegS, gravity, unit, ok, failReason }
let current = 'intro';
let endAt = null;
let artist = false;
const tool = { tool: 'pen', style: 'brush', width: 'm' };
// 서버 설정 (그림 영역 비율 등). 한 번만 받아 여러 곳에서 쓴다.
const configReady = fetch('/api/config').then((r) => r.json()).catch(() => null);
// 겨누기: 세로 시야각은 그림 영역 비율로 정한다. 설정이 오기 전에는 같은 기본 비율(1920×800)을 쓴다.
const DEFAULT_PAINT_ASPECT = 1920 / 800;
const aim = createAim({ aspect: DEFAULT_PAINT_ASPECT });
// 자이로 엔진 (P1). 그림 영역 px 크기와 서버 설정(gyro)은 설정이 오면 넣는다. ?oe=minCutoff,beta로 One Euro 필터를 바꿔 볼 수 있다.
const gyro = createGyro({ log: (m) => console.log(m) });
const oeParam = parseOneEuro(params.get('oe'));
if (oeParam) gyro.core.configure(oeParam);
let gcfg = GYRO_DEFAULTS; // 전송 주기·움직임 문턱 등 (서버 config.gyro와 같은 값)
let PW = 1920, PH = 800; // 그림 영역 px (전송 문턱 minMovePx 계산용)
let ccfg = { oneEuro: { minCutoff: 1.0, beta: 0.02, dCutoff: 1.0 }, lostMs: 500 }; // 카메라 엔진 수치 (서버 config.cam)
configReady.then((cfg) => {
  if (cfg?.gyro) {
    gcfg = { ...GYRO_DEFAULTS, ...cfg.gyro };
    gyro.core.configure(cfg.gyro);
    if (oeParam) gyro.core.configure(oeParam);
  }
  if (!serverEngine && ENGINES.includes(cfg?.aimEngine)) serverEngine = cfg.aimEngine;
  if (camMode == null && (cfg?.camMode === 'off' || cfg?.camMode === 'auto')) camMode = cfg.camMode;
  if (cfg?.cam) ccfg = { ...ccfg, ...cfg.cam };
  if (cfg?.clock) clock.configure(cfg.clock); // 시계 재동기 주기 (서버 config.clock)
  const p = cfg?.paint;
  if (!(p?.w > 0 && p?.h > 0)) return;
  aim.setAspect(p.w / p.h);
  PW = p.w; PH = p.h;
  gyro.core.setPaintSize(p.w, p.h);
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
    inputMode = null;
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
  const prev = current;
  current = name;
  document.querySelectorAll('.screen').forEach((s) => (s.hidden = s.dataset.screen !== name));
  scrollTo(0, 0);
  if (prev === 'gcalib' && name !== 'gcalib') emitCalib(null); // 표시 화면의 보정 링을 지운다
  // 카메라 엔진: 그리기·준비 화면이 아니면 카메라를 끈다 (대기·완료 화면에서 켜 두지 않음)
  if (inputMode === 'cam' && camTrack?.running && name !== 'draw' && name !== 'prep') camTrack.stop(`screen:${name}`);
  if (name === 'draw') enterDraw();
  if (name === 'gcalib') enterGcalib();
}

// 잠깐 보이는 안내 (자이로 → 간단 모드·터치로 바뀜 등). 탭하면 닫힌다.
let noticeKey = null;
let noticeTimer = null;
function notice(key, ms = 7000) {
  noticeKey = key;
  $('notice').textContent = t(key);
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(hideNotice, ms);
}
function hideNotice() { noticeKey = null; $('notice').hidden = true; }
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
  if (noticeKey) $('notice').textContent = t(noticeKey);
  if (current === 'gcalib') renderGcalib();
  renderChip();
};
$('notice').onclick = hideNotice;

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
/** cam은 카메라 모드 auto일 때만 고를 수 있다 */
const engineAllowed = (e) => ENGINES.includes(e) && (e !== 'cam' || camMode === 'auto');
function pickEngine() {
  if (urlEngine && engineAllowed(urlEngine)) return urlEngine;
  if (urlEngine === 'cam') console.log('[cam] ?engine=cam이지만 카메라 모드가 off라서 기본 엔진으로');
  if (store.get('inputMode') === 'touch') return 'touch'; // 이 기기에서 터치를 고른 적이 있다
  return engineAllowed(serverEngine) ? serverEngine : 'aim';
}

/** 참여할 때 입력 방식을 정한다. 버튼 탭 안에서 불러야 한다 (iOS 센서 권한은 첫 await 전에 요청). */
async function decideInputMode() {
  const engine = pickEngine();
  fallbackFrom = null;
  fallbackReason = null;
  sensorQ = null;
  camReset();
  // 입력 기록은 참여 단위. 자이로 기준은 시간이 지나면 수평 방향이 흐르므로 새 참여마다 다시 맞춘다 (aim은 P0처럼 유지)
  calibInfo = null; recenterCount = 0; lostCount = 0; lostActive = false; unitGuessed = false;
  gyro.core.clearCalibration();
  joinCamMode = camMode;
  applyPosture(engine);
  if (engine === 'gyro') return prepareGyro();
  if (engine === 'cam') return prepareCam();
  if (engine === 'touch') { inputMode = 'touch'; pointEngine = null; return; }
  // aim: P0까지와 같은 경로. 이 기기에서 겨누기로 그린 적이 있거나 주소로 정했으면 점검 없이, 아니면 센서 값이 오는지 확인
  if (urlEngine === 'aim' || store.get('inputMode') === 'aim') {
    await aim.requestPermission(); aim.start();
    inputMode = pointEngine = 'aim';
    return;
  }
  const ok = (await aim.requestPermission()) && (await aim.probe());
  inputMode = ok ? 'aim' : 'touch';
  pointEngine = ok ? 'aim' : null;
  applyPosture(inputMode);
}

/**
 * 쓰는 엔진에 맞춰 자세를 정하고 자이로 조준 축을 맞춘다 (P3 AE-2). 자세 규칙은 gyro-core.js postureFor 하나에 있다.
 * 축이 바뀌면 자이로 보정이 지워진다 (보정 화면에서 다시 맞춘다).
 */
function applyPosture(engine) {
  const p = postureFor(joinCamMode ?? camMode, null, engine);
  posture = p.posture;
  if (p.aimAxis && engine === 'gyro') gyro.core.setAimAxis(p.aimAxis);
  return p;
}

let preparing = false; // 센서 점검 중에는 서버 상태가 와도 화면을 바꾸지 않는다 (끝나면 부른 쪽이 정한다)
/**
 * 자이로 엔진 준비: 권한 → '준비 중…' 동안 1.5초 센서 점검 → 통과하면 gyro.
 * 실패하면 간단 모드(aim) → 그것도 안 되면 터치로 바꾸고 안내한다 (Q2). 버튼 탭 안에서 불러야 한다.
 * @returns {Promise<string>} 정해진 inputMode
 */
async function prepareGyro() {
  const permission = gyro.requestPermission(); // await 전에 (탭 안에서) 두 권한을 함께 요청
  preparing = true;
  show('prep');
  try {
    return await runGyroCheck(permission);
  } finally {
    preparing = false;
  }
}
/**
 * @param {Promise<boolean>} permission
 * @param {{ announce?: boolean }} [o] announce: 카메라에서 내려와 자이로가 통과했을 때 'cam → gyro' 안내를 띄운다 (P3 AD-1).
 *   iOS처럼 점검을 보정 화면 첫 탭으로 미룬 경우에는 내려갈 때 이미 안내했으므로 다시 띄우지 않는다.
 */
async function runGyroCheck(permission, { announce = false } = {}) {
  const granted = await permission;
  if (granted) {
    gyro.start();
    sensorQ = await gyro.check();
  } else {
    sensorQ = { hz: 0, noiseDegS: null, gravity: null, unit: 'unknown', ok: false, failReason: 'permission' };
  }
  const q = sensorQ;
  const fromCam = fallbackFrom === 'cam';
  console.log(`[gyro] 센서 점검 ${q.ok ? '통과' : `실패 (${q.failReason})`}: ${q.hz}Hz, 정지 잡음 ${q.noiseDegS ?? '–'}°/s, 중력 ${q.gravity ?? '–'}m/s², 단위 ${q.unit}`);
  if (q.ok) {
    inputMode = pointEngine = 'gyro';
    applyPosture('gyro');
    if (fromCam && announce) notice('camFallbackGyro');
  } else {
    gyro.stop();
    fallbackFrom = fallbackFrom || 'gyro'; // cam에서 내려온 것이면 'cam' 그대로
    const ok = (await aim.requestPermission()) && (await aim.probe());
    inputMode = ok ? 'aim' : 'touch';
    pointEngine = ok ? 'aim' : null;
    applyPosture(inputMode);
    // 카메라에서 내려온 것이면 카메라 문구 (AD-1), 아니면 P1 문구 그대로
    notice(fromCam ? (ok ? 'camFallbackAim' : 'camFallbackTouch') : (ok ? 'fallbackAim' : 'fallbackTouch'));
    console.log(`[gyro] 최종 입력 방식: ${inputMode} (자이로 점검 실패: ${q.failReason})`);
  }
  return inputMode;
}

/** 참여 중에 겨누기를 (다시) 준비한 뒤 알맞은 화면으로: 새로고침 뒤 보정 화면의 첫 탭, 터치 → 겨누기 전환 */
async function resumePointing() {
  await prepareGyro();
  sendInputInfo();
  if (inputMode === 'gyro') show('gcalib');
  else if (inputMode === 'aim') show('calib');
  else show('draw');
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
  // 카메라 엔진: 화면을 떠나면 camtrack.js가 카메라를 끈다 → 돌아오면 다시 켠다
  if (document.visibilityState === 'visible' && inputMode === 'cam' && current === 'draw' && camTrack && !camTrack.running) {
    camTrack.start().then(() => { camRestart(); renderCamHint(); }, (e) => switchFromCam(camErrorName(e)));
  }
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
    if (!inputMode) {
      // 새로고침 뒤 이어서 그리기: 이 기기에 저장한 방식으로. 자이로는 보정 화면의 첫 탭에서 센서를 다시 켠다 (iOS 권한)
      inputMode = urlEngine || store.get('inputMode') || serverEngine || 'aim';
      pointEngine = inputMode === 'touch' ? null : inputMode;
    }
    sendInputInfo();
    if (preparing) { updateTimer(); return; }
    // 카메라 엔진: 카메라가 꺼져 있으면(대기에서 올라옴·새로고침 뒤) 다시 켠다
    if (inputMode === 'cam' && !camTrack?.running) { resumeCam(); return; }
    if (['draw', 'calib', 'gcalib'].includes(current)) { updateTimer(); return; }
    if (inputMode === 'aim' && !aim.calibrated) show('calib');
    else if (inputMode === 'gyro' && !gyro.core.calibration) show('gcalib');
    else show('draw');
  } else if (status.state === 'queued') {
    if (inputMode === 'cam') camTrack?.stop('queue'); // 대기 중에는 카메라를 끈다 (차례가 되면 다시 켬)
    $('queue-pos').textContent = t('queuePos', status.position);
    show('queue');
  } else if (status.state === 'idle' && ['queue', 'draw', 'calib', 'gcalib'].includes(current)) {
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
  calibInfo = { kx: null, ky: null, count: (calibInfo?.count || 0) + 1, mode: null, at: clock.now(), atLocal: performance.now() };
  pulsePending = true; // 첫 좌표를 보낸 뒤 표시 화면에 '내 커서' 링
  show('draw');
  sendInputInfo();
};
const toTouch = () => { inputMode = 'touch'; store.set('inputMode', 'touch'); show('draw'); sendInputInfo(); };
$('btn-to-touch').onclick = toTouch;
$('btn-recalib').onclick = () => { recenterCount++; show(inputMode === 'gyro' ? 'gcalib' : 'calib'); };

// ── 자이로 기준 맞추기 (Q3: 2점 + 빨리 시작) ──
// 2점: 그림 영역 왼쪽 위 모서리 → 오른쪽 아래 모서리를 차례로 가리키고 탭. 표시 화면에는 그 모서리에 내 색 링 (calib 이벤트).
// 빨리 시작: 가운데 1점 + 기본 시야각 감도 (pointer.q = 0.5).
// 두 점이 너무 가깝거나(5° 미만) 감도가 기본값의 0.3~3배를 벗어나면 '다시 해 주세요'로 처음부터.
let calibInfo = null; // { kx, ky, count, mode: '2pt' | 'quick' | null(aim), at: 서버 시계 ms, atLocal: performance.now() }
let recenterCount = 0; // '다시 맞추기'를 누른 횟수
// 단위 추정 (P2 V-4): rotationRate 단위를 정하지 못한 채 2점 보정이 unitFailMax번 연달아 실패하면
// 표준 단위(deg/s)로 보고 진행한다 (두 탭 방향의 가운데 + 기본 감도 = 빨리 시작과 같은 보정, pointer.q 0.5). inputlog에 unitGuessed
const UNIT_FAIL_MAX = 2;
let unitGuessed = false;
const gcal = { step: 0, quick: false, d1: null, cp: null, unitVersion: 0, retry: false, unitFails: 0 };
let calibStepSent; // 서버에 마지막으로 알린 보정 단계 (재접속 때 다시 알린다)
function emitCalib(step) {
  calibStepSent = step;
  socket.emit('calib', { step });
}
function enterGcalib() {
  setHold(false);
  Object.assign(gcal, { step: 0, quick: false, d1: null, cp: null, retry: false, unitFails: 0 });
  hideChip();
  renderGcalib();
  if (gyro.running) emitCalib(0); // 센서를 아직 안 켰으면(새로고침 뒤) 첫 탭에서 켠 다음에
}
function renderGcalib() {
  const quick = gcal.quick;
  $('gcal-step').textContent = quick ? '' : `${gcal.step + 1}/2`;
  $('gcal-step').hidden = quick;
  $('gcal-corner').dataset.corner = quick ? 'center' : gcal.step === 0 ? 'tl' : 'br';
  const prompt = $('gcal-prompt');
  prompt.replaceChildren();
  if (quick) prompt.textContent = t('calibBtn');
  else {
    const [pre, bold, post] = t(gcal.step === 0 ? 'calibTL' : 'calibBR');
    const b = document.createElement('b');
    b.textContent = bold;
    prompt.append(pre, b, post);
  }
  // 사진 자세(P3 AE-2)면 두 점 보정에서도 쥐는 법을 보인다. 윗변 자세의 '빨리 시작' 설명은 P1 그대로
  $('gcal-desc').textContent = t(posture === 'back' ? 'camPosture' : 'calibDesc');
  $('gcal-desc').hidden = !quick && posture !== 'back';
  $('gcal-quick').hidden = quick;
  $('gcal-retry').hidden = !gcal.retry;
}
function gcalRetry(reason) {
  console.log(`[gyro] 보정 다시: ${reason}`);
  navigator.vibrate?.([30, 60, 30]);
  Object.assign(gcal, { step: 0, d1: null, cp: null, retry: true });
  if (!gcal.quick) emitCalib(0);
  renderGcalib();
}
function finishGyroCalib(cal) {
  gyro.core.setCalibration(cal);
  calibInfo = { kx: cal.Kx, ky: cal.Ky, count: (calibInfo?.count || 0) + 1, mode: cal.mode, at: clock.now(), atLocal: performance.now() };
  console.log(`[gyro] 보정 ${cal.mode}: Kx ${cal.Kx.toFixed(0)} Ky ${cal.Ky.toFixed(0)}${cal.angle ? `, 두 점 ${cal.angle.toFixed(1)}°` : ''}`);
  lostActive = false;
  pulsePending = true;
  navigator.vibrate?.(40);
  show('draw');
  sendInputInfo();
}
$('gcal-tap').onclick = async () => {
  if (!gyro.running) { await resumePointing(); return; } // 새로고침 뒤: 센서 권한·점검부터 (탭 안에서)
  const core = gyro.core;
  const c = core.options.calib;
  const d = core.captureDir();
  if (!d) return gcalRetry('자세를 아직 못 잡음');
  if (gcal.quick) return finishGyroCalib(quickCalibration(d, { W: PW, H: PH, fovXDeg: c.defaultFovXDeg }));
  if (gcal.step === 0) {
    Object.assign(gcal, { step: 1, d1: d, cp: core.unitCheckpoint(), unitVersion: core.stats.unitVersion, retry: false });
    navigator.vibrate?.(20);
    emitCalib(1);
    renderGcalib();
    return;
  }
  core.unitCompare(gcal.cp); // 두 탭 사이 움직임으로 rotationRate 단위를 확인 (바뀌면 첫 점은 못 쓴다)
  if (core.stats.unitVersion !== gcal.unitVersion) return gcalRetry('rotationRate 단위가 바뀜');
  const d2 = core.captureDir() || d;
  const res = solveTwoPoint(gcal.d1, d2, { W: PW, H: PH, fovXDeg: c.defaultFovXDeg, kRange: c.kRange, minAngleDeg: c.minAngleDeg });
  if (!res.ok) {
    const why = `${res.reason} (두 점 ${res.angle?.toFixed(1)}°${res.Kx ? `, Kx ${res.Kx.toFixed(0)} Ky ${res.Ky.toFixed(0)}` : ''})`;
    // 단위를 아직 못 정했으면(움직임·두 탭으로 판별 안 됨) 실패를 센다. 정해졌으면 사람이 잘못 겨눈 것이므로 세지 않는다.
    gcal.unitFails = core.stats.unitSource === 'default' ? gcal.unitFails + 1 : 0;
    if (gcal.unitFails >= UNIT_FAIL_MAX) return finishUnitGuessed(gcal.d1, d2, why);
    return gcalRetry(why);
  }
  finishGyroCalib(res);
};
/** V-4: 단위를 모른 채 2번 연속 실패 → deg/s(표준)로 보고 두 탭 방향의 가운데를 화면 가운데로 (기본 감도, q 0.5) */
function finishUnitGuessed(d1, d2, why) {
  unitGuessed = true;
  const s = d1 && d2 ? [d1[0] + d2[0], d1[1] + d2[1], d1[2] + d2[2]] : d2 || d1;
  const center = Math.hypot(...s) > 1e-6 ? s : d2;
  console.log(`[gyro] rotationRate 단위를 정하지 못해 보정이 ${UNIT_FAIL_MAX}번 실패 (${why}) → deg/s로 보고 진행 (빨리 시작과 같은 보정, q ${gcfg.quality.quick})`);
  finishGyroCalib(quickCalibration(center, { W: PW, H: PH, fovXDeg: gyro.core.options.calib.defaultFovXDeg }));
}
$('gcal-quick').onclick = () => {
  Object.assign(gcal, { quick: true, step: 0, d1: null, cp: null, retry: false });
  if (gyro.running) emitCalib(2);
  renderGcalib();
};
$('gcal-to-touch').onclick = toTouch;

// ── 내 커서 찾기 / 어긋남 칩 ──
let pulsePending = false; // 보정 직후: 첫 좌표를 보낸 다음 pulse
let lastPulseAt = -Infinity;
function sendPulse() {
  const now = performance.now();
  if (now - lastPulseAt < 2000) return; // 서버도 사람당 2초에 1번만 받는다
  lastPulseAt = now;
  socket.emit('pulse');
}
$('btn-find').onclick = () => { sendPulse(); navigator.vibrate?.(15); };
let chip = null; // null | 'lost'(화면이 어긋났어요) | 'gap'(센서가 멈췄었음: 다시 맞추기)
let lostActive = false;
let lostCount = 0;
function renderChip() {
  $('gyro-chip').hidden = !chip;
  if (chip) $('gyro-chip').textContent = t(chip === 'lost' ? 'lostChip' : 'recalib');
}
function showChip(kind) { if (chip !== kind) { chip = kind; renderChip(); } }
function hideChip() { if (chip) { chip = null; renderChip(); } }
$('gyro-chip').onclick = () => { recenterCount++; show('gcalib'); };

// 입력 기록용 정보 (inputlog: engine, sensorQ, calib, recenter, lost, fallbackFrom). 참여 중일 때만 서버가 받는다.
function sendInputInfo() {
  if (!inputMode) return;
  const s = gyro.core.stats;
  const unit = s.unitSource !== 'default' ? s.unit : sensorQ?.unit;
  socket.emit('inputinfo', {
    engine: inputMode,
    fallbackFrom,
    sensorQ: sensorQ && { ...sensorQ, unit },
    calib: calibInfo && { kx: calibInfo.kx, ky: calibInfo.ky, count: calibInfo.count, mode: calibInfo.mode, at: calibInfo.at },
    recenter: recenterCount,
    lost: lostCount,
    unitGuessed, // P2 V-4: rotationRate 단위를 정하지 못해 deg/s로 보고 진행했다
    fallbackReason, // P2: cam을 못 쓴 이유
    cam: camSummary(), // P2: 카메라 엔진 처리 수치 (영상 없음). 카메라를 켠 적이 없으면 null
  });
}

// ── 그리기 ──
function enterDraw() {
  store.set('inputMode', inputMode);
  $('my-swatch').style.background = myHex;
  $('aim-area').hidden = inputMode === 'touch'; // aim·gyro·cam은 같은 '누르는 동안 그리기' 화면
  $('touch-area').hidden = inputMode !== 'touch';
  $('btn-recalib').hidden = inputMode === 'cam'; // 카메라는 보정 단계가 없다
  if (inputMode !== 'gyro') hideChip();
  refreshDynamicText(); // 카메라 안내(renderCamHint)도
  if (inputMode === 'touch') sizePad();
  updateTimer();
}

function refreshDynamicText() {
  renderCamHint();
  $('btn-mode').textContent = inputMode !== 'touch' ? t('useTouch') : t('useAim');
  $('hold-label').textContent = tool.tool === 'eraser' ? t('holdErase') : t('hold');
  $('time-label').textContent = artist ? t('artist') : t('remaining');
}

$('btn-mode').onclick = async () => {
  if (inputMode !== 'touch') {
    setHold(false);
    if (inputMode === 'cam') camTrack?.stop('touch');
    inputMode = 'touch'; show('draw'); sendInputInfo(); return;
  }
  // 터치 → 겨누기: 이번 참여의 겨누기 엔진으로 (자이로가 켜져 있고 보정도 살아 있으면 바로 그리기)
  const engine = pointEngine || [urlEngine, serverEngine].find((e) => e && e !== 'touch' && engineAllowed(e)) || 'aim';
  if (engine === 'cam') { await resumeCam(); return; }
  if (engine === 'gyro') {
    if (gyro.running && sensorQ?.ok) { inputMode = 'gyro'; show(gyro.core.calibration ? 'draw' : 'gcalib'); sendInputInfo(); return; }
    await resumePointing(); // 권한 → 점검 → (실패하면 간단 모드·터치)
    return;
  }
  const ok = (await aim.requestPermission()) && (await aim.probe());
  if (!ok) { alert('이 기기에서는 방향 센서를 쓸 수 없어요 / Motion sensor unavailable'); return; }
  inputMode = pointEngine = 'aim';
  applyPosture('aim');
  show('calib');
  sendInputInfo();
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
const setHold = (v) => {
  holding = v;
  hold.classList.toggle('active', v);
  gyro.core.setDrawing(v); // 그리는 동안은 자이로 바이어스를 추정하지 않는다
  if (v) navigator.vibrate?.(10);
};
hold.addEventListener('pointerdown', (e) => { e.preventDefault(); hold.setPointerCapture(e.pointerId); setHold(true); });
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) hold.addEventListener(ev, () => setHold(false));
hold.addEventListener('contextmenu', (e) => e.preventDefault());

// 터치 패드 (터치 모드): 패드 = 그림 영역과 같은 비율 (1920×800 = 2.4:1, phone.css --paint-aspect).
// 네 모서리가 그림 영역의 네 모서리. 손가락은 패드를 둘러싼 네모난 바깥 상자(.pad-hit, 패드보다 사방 10px 큼)에서 받으므로 (Q1),
// 둥근 모서리 바로 위나 테두리 바로 밖을 눌러도 0~1로 잘려 모서리·가장자리에 닿는다. 좌표는 캔버스 기준이다.
const pad = $('pad');
const padHit = $('pad-hit');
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
padHit.addEventListener('pointerdown', (e) => { e.preventDefault(); padHit.setPointerCapture(e.pointerId); touching = true; touchPos = padPoint(e); trail.push({ ...touchPos, t: performance.now(), start: true }); });
padHit.addEventListener('pointermove', (e) => { if (!touching) return; touchPos = padPoint(e); trail.push({ ...touchPos, t: performance.now() }); });
for (const ev of ['pointerup', 'pointercancel']) padHit.addEventListener(ev, () => { touching = false; });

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

// 좌표 전송 루프 (P1): 그리는 중 최대 sendHzDraw(30)회/초, 겨누는 중(누르지 않음) 최대 sendHzAim(30)회/초.
// 겨누는 중에는 그림 영역에서 minMovePx(0.5px) 넘게 움직였을 때만 보내고, 가만히 있어도 heartbeatMs(500ms)마다 한 번 보낸다.
// 누름/뗌은 바로 보낸다. 서버는 폰 한 대당 초당 45개까지만 받는다.
let lastSent = 0;
let lastMsg = '';
let lastXY = null;
let lastToolKey = '';
let wasDown = false;
// 정지 패킷 (P2 V-2): 움직여서 보낸 뒤 마지막 전송 위치에서 minMovePx 미만으로 stopAfterMs 머물면 지금 위치를 1번 보낸다.
// 표시 화면은 마지막 두 샘플의 속도로 외삽하므로, 움직이던 도중의 샘플이 마지막이면 커서가 앞으로 튀어 나간 채 남는다.
let stillSince = null; // 마지막 전송 위치에서 minMovePx 미만으로 머물기 시작한 시각
let stopPending = false; // 움직여서 보낸 뒤 아직 정지 패킷을 보내지 않았다
const period = (hz) => (1000 / hz) * 0.85; // 화면 주사율(60Hz) 프레임 경계에 걸려 한 프레임 늦어지지 않도록 조금 여유
function readGyro(now) {
  const r = gyro.core.read(now);
  if (!r.calibrated) {
    // 단위 판별이 바뀌는 등으로 기준이 사라졌다: 다시 맞추기
    if (current === 'draw') show('gcalib');
    return null;
  }
  // 어긋남: 누르지 않은 채 커서가 [-0.25, 1.25] 밖에 1.5초 → 칩 (보정한 지 5분이 넘었으면 칩 없이 기록만)
  if (r.lost && !lostActive) {
    lostActive = true;
    lostCount++;
    const ageMs = calibInfo ? now - calibInfo.atLocal : Infinity;
    if (ageMs <= gcfg.lost.quietAfterMs) showChip('lost');
    console.log(`[gyro] 커서가 화면 밖 (lost ${lostCount}회, 보정 ${Math.round(ageMs / 1000)}초 전)`);
    sendInputInfo();
  } else if (!r.lost && lostActive) {
    lostActive = false;
    if (chip === 'lost') hideChip();
  }
  // 화면 꺼짐·탭 전환 등으로 센서가 1초 넘게 멈췄었다: 수평 방향이 어긋났을 수 있으니 다시 맞추기 칩
  if (chip !== 'lost' && gyro.core.stats.gapSinceCalib) showChip('gap');
  if (r.x == null) return null;
  const Q = gcfg.quality;
  return { pos: r, q: r.out ? Q.lost : r.mode === 'quick' ? Q.quick : Q.full };
}
let lastGyroRead = null; // 디버그 화면용
function loop(now) {
  requestAnimationFrame(loop);
  // 보정 화면: 자세를 처음 잡기 전(중력 부호 판별 중)에는 탭 버튼을 잠근다
  if (current === 'gcalib') $('gcal-tap').disabled = gyro.running && !gyro.core.stats.ready;
  if (current !== 'draw') return;
  let pos = null, down = false, q = 1;
  if (inputMode === 'aim') { pos = aim.read(now); down = holding && !!pos; }
  else if (inputMode === 'cam') {
    const c = readCam(now); // 아직 처음 결과 전이거나 놓쳤으면 null: 보내지 않는다
    if (c) { pos = c.pos; q = c.q; down = holding; }
  } else if (inputMode === 'gyro') {
    const g = readGyro(now);
    if (g) { pos = g.pos; q = g.q; down = holding; lastGyroRead = g.pos; }
  } else { pos = touchPos; down = touching; drawTrail(now); }
  if (!pos) return;
  const msg = { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4), down, tool: tool.tool, style: tool.style, width: tool.width };
  const key = JSON.stringify(msg);
  const toolKey = `${msg.tool}|${msg.style}|${msg.width}`;
  const changed = key !== lastMsg;
  const since = now - lastSent;
  let send = false;
  if (down !== wasDown) { // 누름/뗌은 바로 보낸다. 뗀 뒤 가만히 있으면 정지 패킷도
    send = true;
    stopPending = !down;
    stillSince = null;
  } else if (down) send = changed && since >= period(gcfg.sendHzDraw);
  else if (inputMode !== 'touch') {
    // 겨누는 위치(커서)만 표시
    const moved = !lastXY || Math.hypot((msg.x - lastXY.x) * PW, (msg.y - lastXY.y) * PH) >= gcfg.minMovePx;
    const toolChanged = toolKey !== lastToolKey; // 커서 모양(지우개·굵기)은 바로 바뀌어야 한다
    if (moved) stillSince = null;
    else if (stillSince == null) stillSince = now;
    const stop = stopPending && stillSince != null && now - stillSince >= (gcfg.stopAfterMs ?? 100);
    send = ((moved || toolChanged) && since >= period(gcfg.sendHzAim)) || since >= gcfg.heartbeatMs || stop;
    if (send) stopPending = moved; // 움직여서 보냈으면 멈췄을 때 정지 패킷을 1번 더
  }
  if (!send) return;
  // 지연 측정(P0-2): t = 보낸 시각(서버 시계 기준), src = 입력 방식, q = 입력 품질
  // (gyro: 2점 보정 1.0, 빨리 시작 0.5, 화면에서 크게 벗어남 0.3. aim·touch는 1).
  // 시계를 맞추기 전에는 t를 빼고 보낸다 (서버는 t 없는 값은 지연 기록에서 무시).
  socket.emit('pointer', { ...msg, src: inputMode, q, ...(clock.synced && { t: clock.now() }) });
  lastSent = now; lastMsg = key; lastXY = { x: msg.x, y: msg.y }; lastToolKey = toolKey; wasDown = down;
  if (pulsePending && inputMode !== 'touch') { pulsePending = false; sendPulse(); } // 보정 직후 첫 좌표 뒤: 내 커서 찾기 링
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
  hideChip();
  camTrack?.stop('done');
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
  socket.emit('hello', { clientId, lang: getLang(), ua: navigator.userAgent.slice(0, 160) }, ({ status, engine, camMode: camModeIn } = {}) => {
    if (ENGINES.includes(engine)) serverEngine = engine; // 서버 기본 엔진 (새로 시작하는 참여에 쓴다)
    if (camModeIn === 'off' || camModeIn === 'auto') camMode = camModeIn;
    // 새로고침·재접속: 진행 중이던 상태로 복귀. idle도 넘겨야 그리던 화면이 멈추지 않는다.
    route(status);
    // 끊긴 동안 서버가 지운 보정 링을 다시 띄운다
    if (current === 'gcalib' && gyro.running && calibStepSent != null) emitCalib(calibStepSent);
  });
});
socket.on('disconnect', () => ($('offline').hidden = false));
socket.on('status', route);
socket.on('ended', ({ reason }) => showDone(reason));
// 운영자가 기본 엔진을 바꿈: 지금 참여는 그대로, 다음 참여부터
socket.on('engine', ({ engine } = {}) => { if (ENGINES.includes(engine)) serverEngine = engine; });
// 운영자가 카메라 모드를 바꿈 (P2): off면 cam으로 그리던 폰은 자이로 → aim → 터치로.
// 그리기 화면일 때만 바로 바꾼다. 대기 중인 폰은 차례가 오면 prepareCam이 camMode를 보고 폴백하고,
// 완료 화면의 폰은 다음 참여에서 엔진을 새로 고른다 (완료 화면을 떠나게 하지 않는다).
socket.on('camMode', ({ camMode: m } = {}) => {
  if (m !== 'off' && m !== 'auto') return;
  camMode = m;
  if (m === 'off' && inputMode === 'cam' && current === 'draw') switchFromCam('camMode-off');
});

// ?debug=gyro: 자이로 디버그 오버레이 (+ 최근 30초 원시 샘플 '기록' 내려받기, 이 폰에만 저장)
const debugInfo = () => ({
  engine: inputMode,
  fallbackFrom,
  sensorQ,
  calib: calibInfo,
  calibAgeS: calibInfo ? (performance.now() - calibInfo.atLocal) / 1000 : null,
  pos: lastGyroRead,
  serverEngine,
  recenter: recenterCount,
  lost: lostCount,
  unitGuessed,
});
if (params.get('debug') === 'gyro') mountGyroDebug(gyro, debugInfo, t('debugRecord'));

// ── 뒷면 카메라 (P2): 실험 엔진 cam과 ?debug=cam이 같은 카메라 하나를 쓴다 ──
// 영상은 이 폰 안에서만 처리한다. 서버로는 조준점(pointer)과 처리 수치(inputinfo)만 간다.
// ?campx=360|480|640|720: 처리 해상도 짧은 변 (없으면 서버 config.cam.procShort)
const camDebug = params.get('debug') === 'cam';
const camListeners = new Set();
let camTrack = null;
async function getCamTrack() {
  if (camTrack) return camTrack;
  const cfg = await configReady;
  if (!cfg?.cam || !cfg?.markers?.layout) throw Object.assign(new Error('서버 설정에 카메라 값이 없음'), { name: 'ConfigError' });
  camTrack = createCamTrack({
    cam: cfg.cam, markers: cfg.markers, paint: cfg.paint, now: () => clock.now(),
    procShort: params.get('campx'), debug: camDebug,
    onResult: (res, info) => camListeners.forEach((fn) => fn(res, info)),
  });
  return camTrack;
}
const camSubscribe = (fn) => { camListeners.add(fn); return () => camListeners.delete(fn); };

// ── 실험 엔진 cam (P2 AA): 뒷면 카메라로 벽의 표식을 읽어 겨눈 곳을 낸다 ──
// 쥐는 자세: 사진 찍듯 폰 뒷면을 벽으로. 보정 단계 없음: 처음 결과(ok)를 받으면 바로 그리기를 허용한다.
// 출력: One Euro 필터(config.cam.oneEuro, 그림 영역 px) → P1 전송 규칙 그대로 (30Hz 상한·0.5px·하트비트·정지 패킷).
//   위치는 결과가 올 때만 바뀌므로 결과가 초당 30회보다 적게 오면 받은 만큼만 보낸다. pointer.src 'cam', q = 코어 값.
// 놓침: ok 결과가 config.cam.lostMs(500ms) 넘게 없으면 보내기를 멈추고 안내. 그리는 중이었으면 획을 끝낸다 (다시 누르면 새 획).
// 카메라를 열 수 없으면 P1 폴백 순서(자이로 → aim → 터치), fallbackFrom 'cam' + fallbackReason.
const cam = {
  firstOk: false, lost: false, lastOkAt: -Infinity, pos: null, q: 1, fx: null, fy: null,
  // 참여 1회 통계 (inputlog cam)
  n: 0, ok: 0, lostCount: 0, firstAt: null, lastAt: null, rms: [], maxPx: [], lag: [],
};
const camKeep = (arr, v) => { if (Number.isFinite(v)) { arr.push(v); if (arr.length > 900) arr.shift(); } };
const camMedian = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return Math.round((s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) * 100) / 100;
};
/** 새 참여: 통계까지 처음부터 */
function camReset() {
  Object.assign(cam, { n: 0, ok: 0, lostCount: 0, firstAt: null, lastAt: null, rms: [], maxPx: [], lag: [] });
  camRestart();
}
/** 카메라를 (다시) 켤 때: 처음 결과를 다시 기다린다 (통계는 유지) */
function camRestart() {
  Object.assign(cam, { firstOk: false, lost: false, lastOkAt: -Infinity, pos: null, q: 1 });
  cam.fx?.reset(); cam.fy?.reset();
}
camSubscribe((res) => {
  if (inputMode !== 'cam') return;
  const tl = performance.now();
  cam.n++;
  cam.firstAt ??= tl;
  cam.lastAt = tl;
  if (!res.ok) return;
  cam.ok++;
  camKeep(cam.rms, res.rms);
  camKeep(cam.maxPx, res.maxMarkerPx);
  if (Number.isFinite(res.tCapture) && clock.synced) camKeep(cam.lag, clock.now() - res.tCapture); // 촬영 → 결과 (ms)
  if (!cam.fx) { cam.fx = new OneEuro(ccfg.oneEuro); cam.fy = new OneEuro(ccfg.oneEuro); }
  if (cam.lost) { cam.fx.reset(); cam.fy.reset(); } // 다시 찾음: 놓치기 전 위치에서 끌려오지 않게
  const t = Number.isFinite(res.tCapture) ? res.tCapture : clock.now();
  const px = cam.fx.filter(res.x * PW, t), py = cam.fy.filter(res.y * PH, t);
  cam.pos = { x: Math.min(1, Math.max(0, px / PW)), y: Math.min(1, Math.max(0, py / PH)) };
  cam.q = res.q;
  cam.lastOkAt = tl;
  if (!cam.firstOk) {
    cam.firstOk = true;
    pulsePending = true; // 첫 좌표를 보낸 뒤 표시 화면에 '내 커서' 링
    console.log('[cam] 첫 결과 → 그리기 허용');
    renderCamHint();
  }
  if (cam.lost) { cam.lost = false; renderCamHint(); }
});
/** 그리기 루프에서: 보낼 위치 (처음 결과 전·놓친 동안은 null) */
function readCam(now) {
  if (!cam.firstOk) return null;
  if (!cam.lost && now - cam.lastOkAt > ccfg.lostMs) camLostNow();
  if (cam.lost || !cam.pos) return null;
  return { pos: cam.pos, q: cam.q };
}
/** 그리던 획을 지금 위치에서 끝낸다 (뗌을 바로 보냄) */
function camEndStroke() {
  setHold(false);
  if (!wasDown || !lastXY) return;
  socket.emit('pointer', { x: lastXY.x, y: lastXY.y, down: false, tool: tool.tool, style: tool.style, width: tool.width, src: 'cam', q: cam.q, ...(clock.synced && { t: clock.now() }) });
  wasDown = false; lastMsg = ''; lastSent = performance.now(); stopPending = false;
}
function camLostNow() {
  cam.lost = true;
  cam.lostCount++;
  console.log(`[cam] 표식을 놓침 (${ccfg.lostMs}ms 넘게 결과 없음, ${cam.lostCount}회)${holding ? ' → 획을 끝냄' : ''}`);
  if (holding || wasDown) camEndStroke(); // 다시 찾았을 때 직선이 길게 그어지지 않게. 다시 그리려면 버튼을 다시 누른다
  renderCamHint();
  sendInputInfo();
}
/** 그리기 화면 안내: 쥐는 자세 / 놓쳤을 때. 처음 결과 전에는 그리기 버튼을 잠근다 */
function renderCamHint() {
  const el = $('cam-hint');
  const on = inputMode === 'cam';
  el.hidden = !on;
  hold.disabled = on && !cam.firstOk;
  if (!on) return;
  el.textContent = t(cam.lost ? 'camLost' : 'camPosture');
  el.classList.toggle('lost', cam.lost);
}
/** inputlog cam: 이번 참여에서 카메라를 쓴 적이 없으면 null */
function camSummary() {
  if (!cam.n) return null;
  const i = camTrack?.info || {};
  const spanS = cam.lastAt != null && cam.firstAt != null ? (cam.lastAt - cam.firstAt) / 1000 : 0;
  return {
    procShort: i.procShort ?? null, procAuto: i.procAuto ?? null, procChanges: i.procChanges ?? 0, // P3 AD-2: 끝날 때 해상도·자동 조절로 바꾼 횟수
    worker: i.worker ?? null, lens: i.lens ?? null,
    msMedian: i.msMedian ?? null, msP90: i.msP90 ?? null,
    fps: spanS > 0 ? Math.round(((cam.n - 1) / spanS) * 10) / 10 : null,
    okRatio: Math.round((cam.ok / cam.n) * 1000) / 1000,
    rmsMedian: camMedian(cam.rms), maxMarkerPxMedian: camMedian(cam.maxPx), lagMs: camMedian(cam.lag),
    lost: cam.lostCount,
  };
}
setInterval(() => { if (inputMode === 'cam' && current === 'draw') sendInputInfo(); }, 5000); // 끝날 때 inputlog에 최근 값이 남도록

const camErrorName = (e) => (!window.isSecureContext ? 'insecure' : String(e?.name || 'error').slice(0, 40));
const nextPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
/**
 * 카메라 엔진 준비: '준비 중…' 화면에 카메라 안내(영상은 폰 안에서만)를 보인 다음 뒷면 카메라를 연다 (권한 요청은 그 뒤).
 * 열 수 없으면 폴백. @returns {Promise<string>} 정해진 inputMode
 */
async function prepareCam() {
  preparing = true;
  show('prep');
  $('prep-note').textContent = t('camPrivacy');
  $('prep-note').hidden = false;
  try {
    await nextPaint();
    if (!store.get('camNotice')) { await new Promise((r) => setTimeout(r, 1500)); store.set('camNotice', true); } // 이 기기에서 처음: 읽을 틈
    if (camMode !== 'auto') throw Object.assign(new Error('카메라 모드 off'), { name: 'camMode-off' });
    const track = await getCamTrack();
    await track.start();
    if (camMode !== 'auto') throw Object.assign(new Error('카메라 모드 off'), { name: 'camMode-off' }); // 여는 사이 운영자가 끔
    camRestart();
    inputMode = pointEngine = 'cam';
    applyPosture('cam');
    const i = track.info;
    console.log(`[cam] 카메라 엔진: 렌즈 "${i.lens}", 처리 ${i.procShort}, 워커 ${i.worker}`);
  } catch (e) {
    await camFallback(camErrorName(e));
  } finally {
    preparing = false;
    $('prep-note').hidden = true;
  }
  return inputMode;
}
/** 카메라를 못 씀 → P1 폴백 순서 (자이로 → aim → 터치) */
async function camFallback(reason) {
  console.log(`[cam] 카메라를 쓸 수 없음 (${reason}) → 자이로 → aim → 터치`);
  camTrack?.stop('fallback');
  fallbackFrom = 'cam';
  fallbackReason = reason;
  // iOS는 동작 센서 권한을 탭 안에서만 물을 수 있다 → 자이로 보정 화면의 첫 탭에서 권한·점검 (새로고침 뒤와 같은 길)
  if (typeof globalThis.DeviceMotionEvent?.requestPermission === 'function') {
    inputMode = pointEngine = 'gyro';
    notice('camFallbackGyro'); // 점검이 실패하면 그때 runGyroCheck가 cam → aim·터치 문구로 바꾼다
    return inputMode;
  }
  return runGyroCheck(gyro.requestPermission(), { announce: true });
}
/** 참여 중에 카메라를 (다시) 켜고 알맞은 화면으로: 대기 → 차례, 새로고침 뒤, 터치 → 겨누기 */
async function resumeCam() {
  await prepareCam();
  sendInputInfo();
  if (inputMode === 'gyro') show('gcalib');
  else if (inputMode === 'aim') show(aim.calibrated ? 'draw' : 'calib');
  else show('draw');
}
/** 그리는 중에 카메라를 못 쓰게 됨 (운영자가 카메라 모드 off, 다시 켜기 실패) */
async function switchFromCam(reason) {
  if (inputMode !== 'cam') return;
  camEndStroke();
  preparing = true;
  show('prep');
  try { await camFallback(reason); } finally { preparing = false; }
  sendInputInfo();
  if (inputMode === 'gyro') show('gcalib');
  else if (inputMode === 'aim') show(aim.calibrated ? 'draw' : 'calib');
  else show('draw');
}

// ?debug=cam: 카메라 디버그 화면 (운영자·개발용). 녹화는 이 폰에 파일로만 내려받는다
if (camDebug) {
  configReady.then(async (cfg) => {
    if (!cfg?.cam) return;
    const [track, { mountCamDebug }] = await Promise.all([getCamTrack(), import('./camdebug.js')]);
    mountCamDebug({ track, cfg, subscribe: camSubscribe, privacyText: t('camPrivacy') });
  }).catch((e) => console.warn('[cam] 디버그 화면을 열 수 없음', e));
}

window.gyeopbit = {
  aim, gyro, socket, clock,
  get cam() { return camTrack; },
  get clientId() { return clientId; },
  get state() { return { current, inputMode, myHex, myColor, pointEngine, serverEngine, fallbackFrom, fallbackReason, camMode, posture, aimAxis: gyro.core.aimAxis, sensorQ, calib: calibInfo, chip, lost: lostCount, recenter: recenterCount, gcalStep: gcal.step, cam: { firstOk: cam.firstOk, lost: cam.lost, lostCount: cam.lostCount, n: cam.n, ok: cam.ok, pos: cam.pos, summary: camSummary() } }; },
};
