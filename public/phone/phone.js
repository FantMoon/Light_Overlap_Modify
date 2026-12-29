// 관객 폰 웹앱: QR 접속 → 얼굴로 나의 색 → (센서 점검) → (대기) → 기준점 → 그리기 → 완료
import { t, applyI18n, setLang, getLang, LANGS, LANG_LABELS } from './i18n.js';
import { inAppKind, externalOpenUrl } from './inapp.js';
import { createAim } from './aim.js';
import { createGyro, parseOneEuro, mountGyroDebug } from './gyro.js';
import { solveTwoPoint, quickCalibration, GYRO_DEFAULTS, OneEuro, postureFor } from './gyro-core.js';
import { randomColor } from './face-color.js';
import { lchToHex } from '/shared/color.js';
import { colorName } from '/shared/colorname.js';
import { PALETTE, PALETTE_SIZE, paletteHue, paletteLightness, nearestSlot, PREVIEW_RANGE, COLOR_V } from '/shared/palette.js';
import { logoSvg } from '/shared/logo.js';
import { createClock } from '/shared/clock.js';
import * as account from './account.js';
import { createCamTrack } from './camtrack.js';
import { createFusionCore, FUSION_DEFAULTS } from './fusion-core.js';
import { ENGINES, CAM_ENGINES, engineAllowed as engineAllowedIn, pickEngine as pickEngineIn, decideTier, tierOf } from './capability.js';
import { createSendState, decideSend } from './sendrule.js';
// 3차 피드백: 이름·국적 / 터치 패드에 남는 내 그림 / 두 손가락 확대
import { NAME_MAX, cleanName, cleanProfile } from '/shared/profile.js';
import { COUNTRIES, commonFor, countryNamer, flagUrl } from '/shared/countries.js';
import { zoomedEraser, ZOOM_MAX } from '/shared/zoomwidth.js';
import { createPadView } from './padview.js';
import { createMyDrawing } from './mydrawing.js';
import { createPadPainter } from './padpaint.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// P4 AN: ?test=device = 기기 시험 화면 (devtest.js). 대기열·그리기 흐름을 타지 않는다 (서버 접속·시계는 그대로 쓴다)
const deviceTest = params.get('test') === 'device';

// ── 로컬 저장 (실패해도 동작) ──
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('gyeopbit.' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('gyeopbit.' + k, JSON.stringify(v)); } catch { /* 무시 */ } },
  del(k) { try { localStorage.removeItem('gyeopbit.' + k); } catch { /* 무시 */ } },
};
const uuid = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
let clientId = store.get('clientId') || uuid(); // ?reset(디버그)일 때만 바뀐다
store.set('clientId', clientId);

let myColor = store.get('color'); // { hue, slot, source, v, L } — 서버가 기억하는 색이 기준
// 개선안(2차 피드백 1): 예전 얼굴 색 방식(청색 쏠림 버그)으로 받은 색은 한 번 버리고 얼굴을 다시 본다 (palette.js COLOR_V)
if (myColor?.source === 'face' && myColor.v !== COLOR_V) { myColor = null; store.del('color'); }
let myHex = null; // 서버가 정해 준 실제 색 (명도 포함)
// 입력 방식 (= pointer.src): 'aim'(방향 센서, aim.js) | 'gyro'(자이로 엔진, P1) | 'touch' | 'cam'(뒷면 카메라, P2 실험)
//   | 'fused'(자이로 + 카메라 융합, P3 T1). 'auto' = 기기 등급 판단으로 정한다 (P3 AH, capability.js)
// 참여할 때 고르는 순서: 주소 ?engine= (예전 ?input=도 받음) → 이 기기에서 터치를 고른 적이 있으면 터치
//   → 서버 기본 엔진(aimEngine: AIM_ENGINE 환경 변수, 운영자 화면 전환. 새로 시작하는 참여부터. camMode auto면 기본 'auto') → aim
// cam·fused·auto는 카메라 모드(camMode)가 auto일 때만. 아니면 없는 것으로 보고 다음 순서로 내려간다.
const isEngineChoice = (v) => ENGINES.includes(v) || v === 'auto';
const urlEngine = [params.get('engine'), params.get('input')].find(isEngineChoice) || null;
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

// ── 개선안: 관객 흐름 시간 (드라이 리허설에서 '어느 단계에서 망설이는지' 보려고). 페이지를 연 뒤 ms, 서버 입력 기록에만 ──
const T0 = performance.now();
const funnel = { touchSwitches: 0, faceRetries: 0 };
const markFunnel = (k) => { funnel[k] ??= Math.round(performance.now() - T0); };
// ── 개선안: 두 색이 겹쳤을 때 캔버스에 생기는 색 (mixbox 170KB라 첫 화면 뒤에 천천히 불러온다) ──
let mixFn = null;
let mixLoad = null;
const loadMix = () => (mixLoad ??= import('/shared/mixcolor.js').then((m) => (mixFn = m.mixHex)).catch(() => null));
setTimeout(loadMix, 1500);
const mixOf = (a, b) => (mixFn ? mixFn(a, b) : b);
// 겹침 현황 (서버 status·overlap 알림으로)
const ov = { n: 0, partners: 0, dots: [], firstStrokeAt: null, nudged: false, toastAt: 0 };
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
let fcfg = FUSION_DEFAULTS; // 융합 수치 (서버 config.fusion)
// 터치 패드에 남는 내 그림 (3차 피드백, mydrawing.js): 서버와 같은 굵기·점 간격을 쓴다. 값은 설정이 오면 서버 것으로
const drawCfg = { PW, PH, minDistPx: 2, widths: { s: 8, m: 18, l: 34 }, eraserPx: 36 };
const drawing = createMyDrawing(drawCfg);
let cfgCache = null; // 받은 서버 설정 (참여 탭 안에서 카메라를 await 없이 열 때 쓴다)
configReady.then((cfg) => {
  cfgCache = cfg;
  if (cfg?.fusion) fcfg = cfg.fusion;
  if (cfg?.gyro) {
    gcfg = { ...GYRO_DEFAULTS, ...cfg.gyro };
    gyro.core.configure(cfg.gyro);
    if (oeParam) gyro.core.configure(oeParam);
  }
  if (!serverEngine && isEngineChoice(cfg?.aimEngine)) serverEngine = cfg.aimEngine;
  if (camMode == null && (cfg?.camMode === 'off' || cfg?.camMode === 'auto')) camMode = cfg.camMode;
  renderJoinPrivacy();
  if (cfg?.cam) ccfg = { ...ccfg, ...cfg.cam };
  if (cfg?.clock) clock.configure(cfg.clock); // 시계 재동기 주기 (서버 config.clock)
  if (cfg?.draw) Object.assign(drawCfg, { widths: cfg.draw.widths, minDistPx: cfg.draw.minPointDistPx, eraserPx: cfg.draw.eraserRadiusPx });
  const p = cfg?.paint;
  if (!(p?.w > 0 && p?.h > 0)) return;
  aim.setAspect(p.w / p.h);
  PW = p.w; PH = p.h;
  Object.assign(drawCfg, { PW, PH });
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
    ['color', 'clientId', 'inputMode', 'profile'].forEach(store.del);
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
  document.body.dataset.screen = name; // phone.css: 그리기 화면에서는 알림 띠를 겹쳐 띄운다 (화면이 밀리지 않게)
  scrollTo(0, 0);
  if (prev === 'draw' && name !== 'draw') stopDrawInput(); // 화면이 바뀌면 누르고 있던 상태를 놓는다 (돌아왔을 때 저절로 그려지지 않게)
  if (prev === 'gcalib' && name !== 'gcalib') emitCalib(null); // 표시 화면의 보정 링을 지운다
  // 카메라 엔진(cam·fused): 그리기·준비·융합 시작 화면이 아니면 카메라를 끈다 (대기·완료 화면에서 켜 두지 않음)
  if (CAM_ENGINES.includes(inputMode) && camTrack?.running && !['draw', 'prep', 'fstart'].includes(name)) camTrack.stop(`screen:${name}`);
  if (name === 'draw') enterDraw();
  if (name === 'gcalib') enterGcalib();
  if (name !== 'face') setFillLight(false);
  if (name !== 'draw') $('ov-toast').hidden = true;
  if (['calib', 'gcalib', 'draw'].includes(name)) maybeRotateHint();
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
// 겨누기·자이로는 폰 윗변(기기 y축)이 가리키는 방향을 쓴다. 폰을 가로로 들면 위아래로 기울여도 커서가 거의 움직이지 않으므로,
// 기준점 맞추기·그리기 중에 가로로 돌리면 세로로 들라고 한 번 알려 준다 (20초에 한 번까지, 터치·카메라 방식은 해당 없음)
const landscapeMq = matchMedia('(orientation: landscape) and (max-height: 500px)');
let rotateHintAt = -Infinity;
function maybeRotateHint() {
  if (!landscapeMq.matches || !['aim', 'gyro'].includes(inputMode) || !['calib', 'gcalib', 'draw'].includes(current)) return;
  if (performance.now() - rotateHintAt < 20000) return;
  rotateHintAt = performance.now();
  notice('rotateHint', 6000);
}
landscapeMq.addEventListener?.('change', maybeRotateHint);
function setMe(hex) {
  document.documentElement.style.setProperty('--me', hex);
  document.body.dataset.me = hex ? '1' : ''; // 개선안: 내 색이 정해지면 버튼의 '빛의 실'·바탕의 은은한 빛이 내 색으로
}
// 개선안(2차): 미리 보기도 실제와 같은 밝기로 (서버가 정한 L이 있으면 그것, 없으면 팔레트의 밝기)
const previewHex = (c) => lchToHex(Number.isFinite(c.L) ? c.L : paletteLightness(c.hue, PREVIEW_RANGE), c.hue);

// ── 첫 화면 ──
$('logo').innerHTML = logoSvg(96);
applyI18n();
// 언어 바꾸기 (P5 AX-1): 구석의 한·日·EN. 처음에는 브라우저 언어로 (i18n.js pickLang)
function renderLangSwitch() {
  for (const b of $('lang').querySelectorAll('button[data-lang]')) b.setAttribute('aria-pressed', String(b.dataset.lang === getLang()));
}
for (const l of LANGS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.dataset.lang = l;
  b.lang = l;
  b.textContent = LANG_LABELS[l];
  b.onclick = () => {
    if (l === getLang()) return;
    setLang(l);
    renderLangSwitch();
    refreshDynamicText();
    if (noticeKey) $('notice').textContent = t(noticeKey);
    if (current === 'gcalib') renderGcalib();
    renderChip();
    refreshLangText(); // 색 이름·겹침 현황·대기 순서·완료 요약처럼 코드가 넣은 글도 새 언어로
    fitStyleRow();
  };
  $('lang').appendChild(b);
}
renderLangSwitch();
$('notice').onclick = hideNotice;

function renderIntro() {
  const has = !!myColor;
  $('saved').hidden = !has;
  $('btn-join-saved').hidden = !has;
  $('btn-start').hidden = has;
  if (has) {
    $('saved-swatch').style.background = previewHex(myColor);
    setMe(previewHex(myColor));
    renderSavedProfile();
  }
  renderJoinPrivacy();
}
/**
 * 참여 버튼 위의 카메라 안내 (P3 AG-2): 참여 탭 한 번에 카메라 권한도 묻기 때문에, 카메라를 쓸 엔진이면 탭 전에 보인다.
 * 첫 화면은 저장된 색으로 바로 참여할 때만 (처음이면 얼굴 화면이 먼저다).
 */
function renderJoinPrivacy() {
  const e = pickEngine(true);
  const on = e === 'auto' || CAM_ENGINES.includes(e);
  document.querySelectorAll('.join-privacy').forEach((el) => {
    el.hidden = !on || (el.closest('[data-screen="intro"]') && !myColor);
  });
}
renderIntro();

// 앱 안 브라우저(LINE·카카오톡·인스타그램·페이스북 등) 안내 (P5 AX-2: 판별·옮길 주소는 inapp.js)
// QR 주소에 openExternalBrowser=1이 있어 LINE은 보통 처음부터 바깥 브라우저로 열린다. 그래도 앱 안이면 이 띠가 보인다
const ua = navigator.userAgent;
const inApp = inAppKind(ua);
if (inApp) {
  $('inapp').hidden = false;
  document.body.dataset.inapp = inApp;
  $('inapp-open').onclick = () => {
    const to = externalOpenUrl(location.href, ua);
    if (to) location.href = to;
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
  if (!store.get('profile')) return openProfile('face'); // 3차 피드백: 얼굴을 보기 전에 이름·국적을 먼저
  startFace();
};
$('btn-join-saved').onclick = () => (store.get('profile') ? join() : openProfile('join'));

// ── 이름 · 국적 (3차 피드백 '그린 게 누구인지'): 큰 화면 위 띠에 국기·이름·색으로 보인다. 이 기기에 기억하고 참여할 때 서버로 보낸다 ──
let profNext = 'face'; // 적은 뒤 갈 곳: 'face' 얼굴 화면 | 'join' 바로 참여 (색이 이미 있음) | 'intro' 고치기
let profCountry = null;
function flagImg(cc) { return Object.assign(new Image(), { src: flagUrl(cc), alt: '', className: 'flag', draggable: false }); }
function openProfile(next) {
  profNext = next;
  const p = cleanProfile(store.get('profile') || {});
  $('prof-name').value = p.name || '';
  profCountry = p.cc;
  $('prof-error').hidden = true;
  renderProfile();
  show('profile');
}
function renderProfile() {
  const lang = getLang();
  const nameOf = countryNamer(lang);
  const common = commonFor(lang);
  $('prof-next').textContent = t({ face: 'profNext', join: 'join', intro: 'profSave' }[profNext]);
  $('prof-chips').replaceChildren(...common.map((cc) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.cc = cc;
    b.setAttribute('role', 'radio');
    const n = document.createElement('span');
    n.textContent = nameOf(cc);
    b.append(flagImg(cc), n);
    return b;
  }));
  const rest = COUNTRIES.filter((c) => !common.includes(c)).map((c) => [c, nameOf(c)]).sort((a, b) => a[1].localeCompare(b[1], lang));
  $('prof-cc').replaceChildren(new Option(t('profOther'), ''), ...rest.map(([c, n]) => new Option(n, c)));
  pickCountry(profCountry);
}
function pickCountry(cc) {
  profCountry = cc;
  let onChip = false;
  for (const b of $('prof-chips').children) {
    const on = b.dataset.cc === cc;
    onChip ||= on;
    b.setAttribute('aria-checked', String(on));
  }
  $('prof-cc').value = cc && !onChip ? cc : '';
  $('prof-cc').classList.toggle('on', !!cc && !onChip);
  if (cc) $('prof-error').hidden = true;
  renderProfTag();
}
/** 큰 화면에 보일 모습 미리 보기 */
function renderProfTag() {
  const name = cleanName($('prof-name').value);
  const label = document.createElement('b');
  label.textContent = name || t('profNamePh');
  label.classList.toggle('ph', !name);
  const flag = profCountry ? flagImg(profCountry) : Object.assign(document.createElement('i'), { className: 'flag empty' });
  $('prof-tag').replaceChildren(flag, label, Object.assign(document.createElement('i'), { className: 'dot' }));
}
function renderSavedProfile() {
  const p = cleanProfile(store.get('profile') || {});
  $('saved-prof').hidden = !store.get('profile');
  $('saved-prof-tag').replaceChildren(...(p.cc ? [flagImg(p.cc)] : []), document.createTextNode(p.name || t('profNone')));
}
function saveProfile(profile) {
  store.set('profile', profile);
  $('prof-name').blur();
  if (profNext === 'face') startFace();
  else if (profNext === 'join') join(); // iOS 센서 권한은 이 탭 안에서 묻는다
  else { renderIntro(); show('intro'); }
}
$('prof-form').onsubmit = (e) => { // '다음' 단추와 자판의 완료 키
  e.preventDefault();
  const name = cleanName($('prof-name').value);
  const need = !name ? 'profNeedName' : !profCountry ? 'profNeedCountry' : null;
  if (need) {
    $('prof-error').textContent = t(need);
    $('prof-error').dataset.key = need;
    $('prof-error').hidden = false;
    if (need === 'profNeedName') $('prof-name').focus(); else $('prof-name').blur(); // 자판을 닫아 나라 단추가 보이게
    return;
  }
  saveProfile({ name, country: profCountry });
};
$('prof-skip').onclick = () => saveProfile({ name: null, country: null });
$('prof-name').maxLength = NAME_MAX * 2; // 이모지처럼 두 칸을 쓰는 글자도 NAME_MAX자까지
$('prof-name').oninput = () => { $('prof-error').hidden = true; renderProfTag(); };
$('prof-chips').onclick = (e) => { const b = e.target.closest('button'); if (b) pickCountry(b.dataset.cc); };
$('prof-cc').onchange = () => pickCountry($('prof-cc').value || null);
$('btn-prof-edit').onclick = () => openProfile('intro');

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
    let noFaceSince = null;
    const res = await captureFaceColor($('video'), ({ progress, hint }) => {
      setRingProgress(progress);
      $('face-hint').textContent = t(hint);
      // 개선안: 어두운 전시장 — 얼굴을 2초 넘게 못 찾으면 폰 화면을 하얗게 밝혀 얼굴을 비춘다 (셀카 플래시처럼)
      if (hint === 'faceNoFace') {
        noFaceSince ??= performance.now();
        if (performance.now() - noFaceSince > 2000) setFillLight(true);
      } else if (hint !== 'faceLoading') noFaceSince = null;
    }, faceAbort.signal);
    clearTimeout(skipTimer);
    markFunnel('faceMs');
    setColor({ hue: res.hue, slot: res.slot, source: 'face' }, res);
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
  setColor({ hue: r.hue, slot: r.slot, source: 'random' }, r);
};

function setFillLight(on) {
  document.body.classList.toggle('fill-light', on);
  $('face-light').hidden = !on;
}

const familyKey = (c) => (c.source === 'random' ? 'familyRandom' : 'familyFace');
/** 언어를 바꿨을 때: data-i18n이 아닌 (코드가 넣은) 글을 다시 쓴다 */
function refreshLangText() {
  if (myColor) {
    const name = colorName(myColor.hue, getLang());
    $('color-name').textContent = name;
    $('color-family').textContent = t(familyKey(myColor));
    if ($('me-name').textContent) $('me-name').textContent = name;
    if ($('done-name').textContent) $('done-name').textContent = name;
    if (!$('why').hidden) renderWhy();
  }
  if (current === 'profile') renderProfile();
  if (!$('prof-error').hidden) $('prof-error').textContent = t($('prof-error').dataset.key);
  if (myColor) renderSavedProfile();
  renderOv();
  if (current === 'draw' && inputMode === 'touch') sizePad(); // '전체 보기'·안내 글
  if (lastQueuePos != null) $('queue-pos').textContent = t('queuePos', lastQueuePos);
  if (lastDone) {
    $('done-title').textContent = t(doneTitleKey(lastDone.reason));
    $('done-msg').textContent = lastDone.partners ? t('doneMsgOverlap', lastDone.partners) : t('doneMsgNone');
  }
}
/**
 * @param c 저장·전송하는 색 { hue, slot, source } (얼굴 비율은 넣지 않는다)
 * @param [res] 얼굴 결과 (이유 설명용 why·t). 메모리에만 두고 화면을 떠나면 버린다
 */
function setColor(c, res = null) {
  c = { ...c, v: COLOR_V };
  myColor = c;
  lastWhy = res && { why: res.why, t: res.t, slot: res.slot, source: c.source };
  store.set('color', c);
  account.accountEnabled() && account.saveColor(c);
  const hex = previewHex(c);
  setMe(hex);
  $('color-big').style.background = hex;
  $('color-hex').textContent = hex.toUpperCase();
  $('color-family').textContent = t(familyKey(c));
  renderColorReveal(c, hex);
  renderWhy();
  markFunnel('colorMs');
  show('color');
}

// 개선안: 나의 색 화면 — 색상환 위 내 자리, 색 이름, 겹치면 생기는 색 견본 2개
const WHEEL = Array.from({ length: 25 }, (_, i) => `${lchToHex(72, i * 15)} ${i * 15}deg`).join(', ');
function renderColorReveal(c, hex) {
  $('hue-wheel').style.background = `conic-gradient(${WHEEL})`;
  $('hue-mark').style.transform = `rotate(${c.hue}deg)`;
  $('color-name').textContent = colorName(c.hue, getLang());
  const card = $('color-big');
  card.classList.remove('reveal');
  void card.offsetWidth; // 애니메이션 다시
  card.classList.add('reveal');
  const draw = () => {
    // 다른 관객도 팔레트 색이므로, 색상환에서 멀리 떨어진 팔레트 색 둘과 섞어 보인다
    const s0 = Number.isInteger(c.slot) ? c.slot : nearestSlot(c.hue);
    const others = [4, 8].map((d) => { const h = paletteHue(s0 + d); return lchToHex(paletteLightness(h, PREVIEW_RANGE), h); });
    $('mix-rows').innerHTML = others.map((o) => `<div class="mix-row"><i style="background:${hex}"></i><span>+</span><i style="background:${o}"></i><span>=</span><i class="new" style="background:${mixOf(hex, o)}"></i></div>`).join('');
  };
  draw();
  if (!mixFn) loadMix().then(() => current === 'color' && draw());
}

// 개선안(2차 피드백 '색이 배정된 이유'): 얼굴 비율 6가지 → 평균과의 차이 → 합 → 13칸 중 한 칸
let lastWhy = null;
function renderWhy() {
  const box = $('why');
  const w = lastWhy;
  box.hidden = !w || (w.source !== 'face' && w.source !== 'random');
  if (box.hidden) return;
  const name = colorName(paletteHue(w.slot), getLang());
  $('why-strip').innerHTML = PALETTE.map(([h], i) => `<i class="${i === w.slot ? 'on' : ''}" style="background:${lchToHex(paletteLightness(h, PREVIEW_RANGE), h)}"></i>`).join('')
    + (w.t != null ? `<b class="why-pin" style="left:${(w.t * 100).toFixed(1)}%"></b>` : '');
  if (w.source === 'random') {
    $('why-lead').textContent = t('whyRandom');
    $('why-rows').innerHTML = '';
    $('why-result').textContent = '';
    $('why-note').textContent = '';
    return;
  }
  $('why-lead').textContent = t('whyLead');
  const big = [...w.why].sort((a, b) => b.share - a.share).slice(0, 2).map((x) => x.key);
  $('why-rows').innerHTML = w.why.map((x) => {
    const [label, lo, hi] = t(`why_${x.key}`).split('|');
    const pos = 50 + Math.max(-2.5, Math.min(2.5, x.z)) * 18; // ±2.5 표준편차를 막대 양 끝(5%~95%)으로
    const lvl = x.level < 0 ? lo : x.level > 0 ? hi : t('whyMid');
    return `<div class="why-row${big.includes(x.key) ? ' big' : ''}"><span class="wf">${label}</span>`
      + `<span class="wt"><i class="avg"></i><i class="dot" style="left:${pos.toFixed(1)}%"></i></span>`
      + `<span class="wl">${lvl}${big.includes(x.key) ? `<em>${t('whyBig')}</em>` : ''}</span></div>`;
  }).join('');
  $('why-result').textContent = t('whyResult', w.slot + 1, PALETTE_SIZE, name);
  $('why-note').textContent = t('whyNote');
}
$('btn-join').onclick = () => join();

// ── 참여 ──
/** cam·fused·auto는 카메라 모드 auto일 때만 고를 수 있다 (규칙은 capability.js) */
function engineAllowed(e) { return engineAllowedIn(e, camMode); }
/** @param {boolean} [quiet] 화면 문구용으로 미리 볼 때: 로그를 남기지 않는다 */
function pickEngine(quiet = false) {
  if (urlEngine && !engineAllowed(urlEngine) && !quiet) console.log(`[cam] ?engine=${urlEngine}이지만 카메라 모드가 off라서 기본 엔진으로`);
  // 이 기기에서 터치를 고른 적이 있으면 터치
  return pickEngineIn({ urlEngine, touchPref: store.get('inputMode') === 'touch', serverEngine, camMode });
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
  fusedResetParticipation(); // 융합 기록·'카메라 없이 그리기'도 참여 단위
  tierInfo = null;
  joinCamMode = camMode;
  applyPosture(engine);
  // 등급 판단(auto)·융합 강제(fused): 첫 await 전에 동작 센서·카메라 권한을 함께 요청한다
  if (engine === 'auto' || engine === 'fused') return prepareCamEngines(engine);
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
  if (p.aimAxis && (engine === 'gyro' || engine === 'fused')) gyro.core.setAimAxis(p.aimAxis);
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
  const fromCam = CAM_ENGINES.includes(fallbackFrom);
  console.log(`[gyro] 센서 점검 ${q.ok ? '통과' : `실패 (${q.failReason})`}: ${q.hz}Hz, 정지 잡음 ${q.noiseDegS ?? '–'}°/s, 중력 ${q.gravity ?? '–'}m/s², 단위 ${q.unit}`);
  if (q.ok) {
    inputMode = pointEngine = 'gyro';
    applyPosture('gyro');
    if (fromCam && announce) notice('camFallbackGyro');
  } else {
    gyro.stop();
    fallbackFrom = fallbackFrom || 'gyro'; // cam·fused에서 내려온 것이면 그대로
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

// ── 실행 중 조정 (P4 AQ): 운영자가 고급 설정을 바꾸면 서버가 'tuning' {version, cam, fusion, physicalWidthM}을 보낸다.
// 받아 두었다가 다음 '참여' 탭에서 바꾼다 (그리는 중에는 그대로: 새로 시작하는 참여부터).
let tuningVersion = 0;
let pendingTuning = null;
configReady.then((cfg) => { if (Number.isFinite(cfg?.tuningVersion)) tuningVersion = cfg.tuningVersion; });
// 'tuning' 받기는 socket을 만든 뒤 (아래 측정 시험 옆)
/** 참여 탭 안에서 await 없이 부른다 (권한·카메라 요청보다 먼저, AG-2) */
function applyPendingTuning() {
  const t = pendingTuning;
  if (!t || !cfgCache) return;
  pendingTuning = null;
  tuningVersion = t.version;
  cfgCache = { ...cfgCache, cam: t.cam, fusion: t.fusion, physicalWidthM: t.physicalWidthM, tuningVersion: t.version };
  if (t.fusion) fcfg = t.fusion;
  if (t.cam) ccfg = { ...ccfg, ...t.cam };
  if (camTrack && !camTrack.running) camTrack = null; // 처리 해상도 등 카메라 값은 다음에 열 때 새 값으로
  console.log(`[tuning] 고급 설정 판 ${t.version}을 이번 참여부터 씀`);
}

async function join() {
  markFunnel('joinMs');
  applyPendingTuning();
  for (const b of [$('btn-join'), $('btn-join-saved'), $('btn-again'), $('prof-next'), $('prof-skip')]) b.disabled = true;
  try {
    await decideInputMode(); // iOS 권한 요청은 버튼 탭 안에서 해야 한다
    requestWakeLock();
    // 색상 직접 지정(?hue)은 서버가 디버그 토큰을 확인한다
    const profile = store.get('profile'); // { name, country } — 이름 없이 참여하면 둘 다 null
    const msg = { ...myColor, ...(myColor?.source === 'test' && { debugToken }), ...(profile && { profile }) };
    const status = await new Promise((r) => socket.emit('join', msg, r));
    if (status?.paused) notice('joinPaused'); // 새 참여 멈춤: 지금 화면 그대로 (띠는 route가)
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
    for (const b of [$('btn-join'), $('btn-join-saved'), $('btn-again'), $('prof-next'), $('prof-skip')]) b.disabled = false;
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
  // 융합: 융합 코어는 그대로 두고 카메라만 다시 켠다 (그동안 HOLD·FALLBACK으로 넘어갔으면 다시 찾을 때 relock 규칙)
  if (document.visibilityState === 'visible' && inputMode === 'fused' && fz.core && ['draw', 'fstart'].includes(current) && camTrack && !camTrack.running) {
    camTrack.start().then(() => renderFusionUi(), (e) => switchFromCam(camErrorName(e)));
  }
});

// 한 사람에게 한 색: 서버가 기억하는 색이 기준이다. 다르면 서버 값으로 맞추고 기기에도 저장한다.
function syncColor(status) {
  if (status.hue == null || (status.hue === myColor?.hue && (!Number.isFinite(status.L) || status.L === myColor?.L))) return;
  myColor = { ...myColor, hue: status.hue, family: status.family ?? myColor?.family, ...(Number.isFinite(status.L) && { L: status.L }) };
  store.set('color', myColor);
  if (current === 'intro') renderIntro();
}

let myNo = null; // 개선안: 관객 번호 (서버가 정함)
let lastQueuePos = null, lastDone = null; // 언어를 바꿨을 때 다시 쓰려고 (refreshLangText)
let sessionActive = false; // 서버가 참여 중(active)이라고 했다 (융합 첫 LOCKED에 그리기 화면으로 가도 되는지)
// P5 AY-2: 운영자가 새 참여를 멈춤 → 맨 위 띠 '잠시 참여를 멈췄어요' (그리는 중·대기 중이면 안 보임)
let joinPausedNow = false, lastState = 'idle';
function renderPaused() { $('paused').hidden = !joinPausedNow || lastState !== 'idle'; }

function route(status) {
  if (!status) return;
  syncColor(status);
  lastState = status.state;
  if (status.state === 'idle') joinPausedNow = !!status.paused;
  renderPaused();
  sessionActive = status.state === 'active';
  if (status.state === 'active') {
    myHex = status.color;
    setMe(myHex);
    // 개선안: 내 번호·색 이름, 겹침 현황 (새로고침해도 서버 값으로 이어서)
    if (status.no != null) { myNo = status.no; $('me-no').textContent = `No.${status.no}`; }
    $('me-name').textContent = myColor ? colorName(myColor.hue, getLang()) : '';
    if (Number.isFinite(status.overlaps) && status.overlaps >= ov.n) { ov.n = status.overlaps; ov.partners = Math.max(ov.partners, status.partners || 0); }
    if (Number.isFinite(status.undoable)) setUndo(status.undoable);
    renderOv();
    artist = status.artist;
    endAt = status.remainingMs == null ? null : Date.now() + status.remainingMs;
    if (!inputMode) {
      // 새로고침 뒤 이어서 그리기: 이 기기에 저장한 방식으로. 자이로는 보정 화면의 첫 탭에서 센서를 다시 켠다 (iOS 권한)
      // 'auto'(등급 판단)는 엔진이 아니다: 이 기기에서 정해진 엔진(저장값)으로, 그것도 없으면 융합(못 하면 폴백 순서)
      inputMode = [urlEngine, store.get('inputMode'), serverEngine].find((v) => v && v !== 'auto')
        || ([urlEngine, serverEngine].includes('auto') && camMode === 'auto' ? 'fused' : 'aim');
      pointEngine = inputMode === 'touch' ? null : inputMode;
    }
    sendInputInfo();
    if (preparing) { updateTimer(); return; }
    // 카메라 엔진: 카메라가 꺼져 있으면(대기에서 올라옴·새로고침 뒤) 다시 켠다
    if (inputMode === 'cam' && !camTrack?.running) { resumeCam(); return; }
    // 융합: 꺼져 있으면 다시 켜고, 켜져 있으면 첫 LOCKED 전에는 시작 화면, 그 뒤로는 그리기 화면
    if (inputMode === 'fused') {
      if (!fz.core || !camTrack?.running) { resumeFused(); return; }
      if (current === 'draw') { updateTimer(); return; }
      show(fz.firstLock ? 'draw' : 'fstart');
      return;
    }
    if (['draw', 'calib', 'gcalib'].includes(current)) { updateTimer(); return; }
    if (inputMode === 'aim' && !aim.calibrated) show('calib');
    else if (inputMode === 'gyro' && !gyro.core.calibration) show('gcalib');
    else show('draw');
  } else if (status.state === 'queued') {
    if (CAM_ENGINES.includes(inputMode)) camTrack?.stop('queue'); // 대기 중에는 카메라를 끈다 (차례가 되면 다시 켬)
    if (inputMode === 'fused') fusedStop();
    lastQueuePos = status.position;
    $('queue-pos').textContent = t('queuePos', status.position);
    show('queue');
  } else if (status.state === 'idle' && ['queue', 'draw', 'calib', 'gcalib', 'fstart'].includes(current)) {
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
const toTouch = () => { funnel.touchSwitches++; inputMode = 'touch'; store.set('inputMode', 'touch'); show('draw'); sendInputInfo(); };
$('btn-to-touch').onclick = toTouch;
$('btn-recalib').onclick = () => {
  recenterCount++;
  // 융합 FALLBACK: 가운데 1점 다시 (다음에 그리기 버튼을 누르면 그때 방향이 가운데)
  if (inputMode === 'fused') { fz.wantCenter = true; renderFusionUi(); return; }
  show(inputMode === 'gyro' ? 'gcalib' : 'calib');
};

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
    posture, // P3: 'back'(사진 자세) | 'top'(P1 윗변) | null(터치)
    tier: tierOf(inputMode), // P3 AH: 지금 엔진의 등급 T1~T4
    tierReasons: tierInfo?.reasons ?? null, // 등급 판단을 했으면 그 이유 (카메라 처리 ms, 자이로 점검…). 강제 엔진이면 null
    tierCamMs: tierInfo?.camMs ?? null, // 등급 판단 때 카메라 처리 ms 중앙값
    userOptOut: fz.optOut, // P3 AG-3: '카메라 없이 그리기'를 눌렀다
    fusion: fusionSummary(), // P3: 조준 상태 시간·조준 유지 비율·relock·지연·감도 (융합을 쓴 적이 없으면 null)
    deviceName: store.get('deviceName') || null, // P4 AN: 기기 시험에서 적은 기종 이름 (과녁·측정 기록을 기종별로 보려고)
    funnel, // 개선안: 관객 흐름 시간 (얼굴·색 화면·참여 탭·그리기 화면·첫 획까지 ms, 터치로 바꾼 횟수)
  });
  sendAimState(); // 엔진·등급이 바뀌었으면 조준 상태도 바로 (1초 제한 안에서)
}

// P3 AI: 조준 상태 알림 (aimstate {tier, state, lockRatio}) — 바뀔 때 보내되 1초에 1번까지, 마지막 값은 늦게라도 보낸다
const aimSend = { key: null, at: -Infinity, timer: null };
function aimStatePayload() {
  const sum = fz.core || fz.acc ? fusionSummary() : null;
  return { tier: tierOf(inputMode), state: inputMode === 'fused' ? fz.core?.state ?? null : null, lockRatio: sum?.lockRatio ?? null };
}
function sendAimState() {
  if (!inputMode || !sessionActive || !socket.connected) return;
  const msg = aimStatePayload();
  const key = `${msg.tier}|${msg.state}|${msg.lockRatio == null ? '' : Math.round(msg.lockRatio * 100)}`; // 비율은 1% 단위로만 바뀜을 본다
  if (key === aimSend.key) return;
  const wait = (fcfg.aimstateMs ?? 1000) - (performance.now() - aimSend.at);
  if (wait > 0) {
    if (!aimSend.timer) aimSend.timer = setTimeout(() => { aimSend.timer = null; sendAimState(); }, wait);
    return;
  }
  aimSend.key = key;
  aimSend.at = performance.now();
  socket.emit('aimstate', msg);
}
setInterval(sendAimState, 1000);

// ── 그리기 ──
function enterDraw() {
  markFunnel('drawMs');
  store.set('inputMode', inputMode);
  $('my-swatch').style.background = myHex;
  $('aim-area').hidden = inputMode === 'touch'; // aim·gyro·cam은 같은 '누르는 동안 그리기' 화면
  $('touch-area').hidden = inputMode !== 'touch';
  $('btn-recalib').hidden = CAM_ENGINES.includes(inputMode); // 카메라는 보정 단계가 없다 (융합은 FALLBACK에서만, renderFusionUi)
  if (inputMode !== 'gyro') hideChip();
  refreshDynamicText(); // 카메라 안내(renderCamHint)도
  placeStatus();
  renderToolState(); // 지우개였으면 붓 줄을 숨긴 채로 (안에서 터치 패드 크기도 맞춘다)
  if (inputMode === 'touch') sizePad();
  fitStyleRow();
  updateTimer();
}

// 머리 줄(내 색·번호·남은 시간·되돌리기·완료)이 한 줄에 안 들어가면 간격·글자를 줄이고, 그래도 모자라면 색 이름을 숨긴다
// (남은 시간 '10:00'이 두 줄로 꺾이면 머리가 높아져 아래 버튼이 화면 밖으로 밀린다: 좁은 폰·가로 화면·긴 색 이름)
function fitHead() {
  const head = document.querySelector('.draw-head'), g = head.querySelector('.grow');
  head.classList.remove('tight', 'tighter');
  for (const step of ['tight', 'tighter']) {
    if (g.scrollWidth <= g.clientWidth + 1) return;
    head.classList.add(step);
  }
}

// 붓 6개: 한 줄에 글자가 다 들어가면 한 줄, 아니면 두 줄 (언어·글꼴·폰 너비마다 다르므로 실제로 재 본다)
// 한 줄이 빠듯하면 글자를 13px → 12px까지 줄여 본다 (그보다 작게는 줄이지 않고 두 줄로)
function fitStyleRow() {
  const seg = $('style-seg');
  if (current !== 'draw' || !seg.offsetWidth) return;
  fitHead();
  // 글자 폭 + 양쪽 여백 5px이 버튼 안에 들어가야 '들어간다' (딱 붙으면 '마커크레용'처럼 이어 보인다)
  const range = document.createRange();
  const textW = (b) => { range.selectNodeContents(b); return range.getBoundingClientRect().width; };
  const fits = () => [...seg.children].every((b) => textW(b) + 10 <= b.clientWidth);
  seg.classList.remove('fs13', 'fs12');
  seg.classList.add('one-row');
  for (const step of ['', 'fs13', 'fs12']) {
    if (step) seg.classList.add(step);
    if (fits()) return;
    if (step) seg.classList.remove(step);
  }
  seg.classList.remove('one-row');
}
document.fonts?.ready?.then(() => fitStyleRow());
document.fonts?.addEventListener?.('loadingdone', () => fitStyleRow()); // 글꼴이 늦게 오면 글자 폭이 바뀐다

function refreshDynamicText() {
  renderCamHint();
  renderFusionUi(); // 융합이면 안내·버튼 테두리 (renderCamHint 뒤에: 같은 안내 줄을 쓴다)
  $('btn-mode').textContent = inputMode !== 'touch' ? t('useTouch') : t('useAim');
  $('hold-label').textContent = tool.tool === 'eraser' ? t('holdErase') : t('hold');
  $('time-label').textContent = artist ? t('artist') : t('remaining');
}

$('btn-mode').onclick = async () => {
  if (inputMode !== 'touch') {
    setHold(false);
    if (CAM_ENGINES.includes(inputMode)) camTrack?.stop('touch');
    if (inputMode === 'fused') fusedStop();
    funnel.touchSwitches++;
    inputMode = 'touch'; show('draw'); sendInputInfo(); return;
  }
  // 터치 → 겨누기: 이번 참여의 겨누기 엔진으로 (자이로가 켜져 있고 보정도 살아 있으면 바로 그리기)
  // '카메라 없이 그리기'를 골랐으면 이번 참여 동안 카메라 엔진으로 돌아가지 않는다
  const engine = pointEngine || [urlEngine, serverEngine].find((e) => e && e !== 'touch' && engineAllowed(e) && !(fz.optOut && (e === 'auto' || CAM_ENGINES.includes(e)))) || 'aim';
  if (engine === 'cam') { await resumeCam(); return; }
  if (engine === 'fused') { await resumeFused({ tap: true }); return; }
  if (engine === 'auto') { await prepareCamEngines('auto'); sendInputInfo(); showAfterPrepare(); return; } // 이번 참여에서 아직 겨눈 적 없음
  if (engine === 'gyro') {
    if (gyro.running && sensorQ?.ok) { inputMode = 'gyro'; show(gyro.core.calibration ? 'draw' : 'gcalib'); sendInputInfo(); return; }
    await resumePointing(); // 권한 → 점검 → (실패하면 간단 모드·터치)
    return;
  }
  const ok = (await aim.requestPermission()) && (await aim.probe());
  if (!ok) { alert(t('sensorUnavailable')); return; }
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
    renderToolState();
    refreshDynamicText();
  });
}
// 개선안(2차 피드백): 지우개일 때는 붓 종류(붓·마커·크레용…) 줄을 숨긴다 (지우개에는 붓 종류가 없다). 굵기는 지우개 크기라 남긴다.
function renderToolState() {
  const erasing = tool.tool === 'eraser';
  $('hold').classList.toggle('eraser', erasing);
  $('eraser-note').hidden = !erasing;
  $('style-seg').hidden = erasing;
  document.querySelector('.tools').classList.toggle('erasing', erasing);
  if (current === 'draw' && inputMode === 'touch') sizePad(); // 붓 줄이 빠진 만큼 패드가 커진다
  if (!erasing) fitStyleRow();
}
bindSeg('tool-seg', 'tool');
bindSeg('style-seg', 'style');
bindSeg('width-seg', 'width');

// 누르는 동안 그리기 (겨누기 모드)
let holding = false;
const hold = $('hold');
// 누르고 있는 손가락들: 두 손가락으로 눌렀다가 하나만 떼도 그리기가 끊기지 않게 (마지막 손가락을 뗄 때 멈춤)
const holdPointers = new Set();
const setHold = (v) => {
  if (!v) holdPointers.clear();
  holding = v;
  hold.classList.toggle('active', v);
  gyro.core.setDrawing(v); // 그리는 동안은 자이로 바이어스를 추정하지 않는다
  if (!v) fz.core?.setDrawing(false);
  if (v) navigator.vibrate?.(10);
};
hold.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  if (inputMode === 'fused' && fusedCenterTap()) return; // FALLBACK: 이 탭은 가운데 1점 (그리지 않음)
  hold.setPointerCapture(e.pointerId);
  holdPointers.add(e.pointerId);
  if (!holding) setHold(true);
});
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  hold.addEventListener(ev, (e) => {
    holdPointers.delete(e.pointerId);
    if (!holdPointers.size && holding) setHold(false);
  });
}
hold.addEventListener('contextmenu', (e) => e.preventDefault());

// 터치 패드 (터치 모드): 패드 = 그림 영역과 같은 비율 (1920×800 = 2.4:1, phone.css --paint-aspect).
// 네 모서리가 그림 영역의 네 모서리. 손가락은 패드를 둘러싼 네모난 바깥 상자(.pad-hit, 패드보다 사방 10px 큼)에서 받으므로 (Q1),
// 둥근 모서리 바로 위나 테두리 바로 밖을 눌러도 0~1로 잘려 모서리·가장자리에 닿는다. 좌표는 캔버스 기준이다.
const pad = $('pad');
const padHit = $('pad-hit');
const padCtx = pad.getContext('2d');
const padMap = $('pad-map');
const padMapCv = $('pad-map-cv');
const padMapCtx = padMapCv.getContext('2d');
let touchPos = null;
let touching = false;
// 개선안(2차 피드백 '터치 화면이 훨씬 커져야'): 크게 그리기 = 패드가 남은 높이를 모두 쓰고, 그림 영역의 한 부분(창)을 맡는다.
// '전체'를 누르면 패드 = 그림 영역 전체(같은 비율). 고른 방식은 이 기기에 기억한다.
// 3차 피드백: 어느 쪽이든 두 손가락(또는 ＋/－)으로 5배까지 확대하고, 내가 그린 그림은 완료할 때까지 패드에 남는다.
//   창 계산 padview.js · 내 그림 mydrawing.js · 그리기 padpaint.js
let padZoom = store.get('padZoom') !== false;
const view = createPadView();
const painter = createPadPainter(drawCfg);
let viewPlaced = false;
const dpr = () => Math.min(3, devicePixelRatio || 1);
function sizePad() {
  const area = $('touch-area');
  area.classList.toggle('full', !padZoom);
  let r = pad.getBoundingClientRect();
  let ww = padZoom && r.height > 0 ? Math.min(1, r.width / r.height / (PW / PH)) : 1;
  if (ww > 0.9) { // 패드가 이미 그림 영역만큼 넓으면(가로 폰 등) 창을 쓸 까닭이 없다
    ww = 1;
    area.classList.add('full');
    r = pad.getBoundingClientRect();
  }
  view.setBase(ww, !viewPlaced);
  viewPlaced = true;
  const fit = (cv, box) => {
    const w = Math.round(box.width * dpr()), h = Math.round(box.height * dpr());
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  };
  fit(pad, r);
  painter.resize(pad.width, pad.height);
  $('pad-zoom').textContent = t(padZoom ? 'padWhole' : 'padZoom');
  $('pad-zoom').setAttribute('aria-label', t(padZoom ? 'padWholeAria' : 'padZoomAria'));
  $('pad-zoom').hidden = padZoom && ww === 1; // 크게 그릴 자리가 없으면(가로 폰 등) 버튼을 숨긴다
  $('touch-hint').textContent = t('touchHint');
  renderPadWin();
  fit(padMapCv, padMap.getBoundingClientRect());
  padKey = '';
  // 처음 터치로 그리는 기기: 두 손가락 확대·작은 지도 안내를 한 번
  if (!store.get('zoomHintShown')) { store.set('zoomHintShown', true); notice('touchHintZoom', 6000); }
}
/** 터치 모드: 겹침 현황·지우개 안내를 패드 위(가운데 위)에 얹어 패드가 그만큼 커지게. 다른 모드는 원래 자리 */
function placeStatus() {
  const st = $('draw-status');
  const onPad = current === 'draw' && inputMode === 'touch';
  if (onPad && st.parentElement !== padHit) padHit.appendChild(st);
  else if (!onPad && st.parentElement === padHit) $('touch-area').parentElement.insertBefore(st, $('aim-area'));
  st.classList.toggle('on-pad', onPad);
}
/** 작은 지도 위의 창·배율 글 (창이 움직일 때마다) */
function renderPadWin() {
  const area = $('touch-area');
  if (area.classList.contains('zoomed') === view.whole) { // 창이 전체면 지도 대신 안내 글
    area.classList.toggle('zoomed', !view.whole);
    const m = padMap.getBoundingClientRect();
    padMapCv.width = Math.round(m.width * dpr());
    padMapCv.height = Math.round(m.height * dpr());
  }
  const w = $('pad-win');
  w.style.left = `${view.x0 * 100}%`;
  w.style.width = `${view.ww * 100}%`;
  w.style.top = `${view.y0 * 100}%`;
  w.style.height = `${view.hh * 100}%`;
  padMap.setAttribute('aria-valuenow', String(Math.round((view.x0 / Math.max(1e-6, 1 - view.ww)) * 100)));
  $('zoom-label').textContent = `${view.z.toFixed(1)}×`;
  $('zoom-out').disabled = view.z <= 1;
  $('zoom-in').disabled = view.z >= ZOOM_MAX;
}
$('zoom-in').onclick = () => { view.step(1); renderPadWin(); };
$('zoom-out').onclick = () => { view.step(-1); renderPadWin(); };
$('zoom-label').onclick = () => { view.zoomTo(1); renderPadWin(); };
$('pad-zoom').onclick = () => {
  padZoom = !padZoom;
  store.set('padZoom', padZoom);
  view.zoomTo(1);
  sizePad();
};
addEventListener('resize', () => {
  if (current !== 'draw') return;
  if (inputMode === 'touch') sizePad();
  fitStyleRow(); // 가로·세로를 바꾸면 붓 줄 수가 달라질 수 있다
});
// 손가락 자리: 패드 기준 0~1 → 그림 영역 0~1
const padUV = (x, y, r = pad.getBoundingClientRect()) => [Math.min(1, Math.max(0, (x - r.left) / r.width)), Math.min(1, Math.max(0, (y - r.top) / r.height))];
const padPoint = (e) => view.toPaint(...padUV(e.clientX, e.clientY));
// 작은 지도: 누른 자리로 창 가운데를 옮기고, 끌면 따라간다 (확대하면 위아래로도)
let mapPointer = null;
function moveWindowTo(e) {
  const r = padMap.getBoundingClientRect();
  view.moveTo((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
  renderPadWin();
}
padMap.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  mapPointer = e.pointerId;
  padMap.setPointerCapture(e.pointerId);
  moveWindowTo(e);
});
padMap.addEventListener('pointermove', (e) => { if (e.pointerId === mapPointer) moveWindowTo(e); });
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) padMap.addEventListener(ev, (e) => { if (e.pointerId === mapPointer) mapPointer = null; });
padMap.addEventListener('keydown', (e) => { // 키보드·보조 기기: 화살표로 창의 절반씩, +/-로 배율
  const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key] || [0, 0];
  const dz = e.key === '+' || e.key === '=' ? 1 : e.key === '-' ? -1 : 0;
  if (!dx && !dy && !dz) return;
  e.preventDefault();
  if (dz) view.step(dz);
  else view.moveTo(view.center.x + (dx * view.ww) / 2, view.center.y + (dy * view.hh) / 2);
  renderPadWin();
});

// 패드 손가락 (3차 피드백): 한 손가락 = 그리기, 두 손가락 = 확대·이동.
//   첫 손가락은 PEND_MS 동안 또는 PEND_PX만큼 움직일 때까지 기다렸다가 처음 닿은 자리부터 긋는다 (확대하려는 손가락이 점을 찍지 않게).
//   그래도 막 시작한 짧은 획 위에 두 번째 손가락이 오면 그 획을 거두고 확대로 바꾼다. 한참 긋던 중이면 두 번째 손가락은 무시한다 (예전 그대로).
//   확대한 뒤에는 손가락을 모두 뗐다가 다시 대야 그려진다.
const PEND_MS = 70, PEND_PX = 6, YOUNG_MS = 250, YOUNG_PX = 24;
const fingers = new Map(); // pointerId → { x, y }
let pend = null; // 막 닿아 아직 선인지 확대인지 모르는 손가락 { id, x, y, at, p }
let drawFinger = null; // 긋는 중인 손가락 { id, x, y, at, far }
let strokeStart = null; // 아직 보내지 않은 새 획의 첫 점 (보낼 때까지 손을 떼도 남는다 → 톡 찍은 점도 그려진다)
let pinch = null; // { ids, g }
function padDown() {
  touching = true;
  touchPos = strokeStart = pend.p;
  drawFinger = { id: pend.id, x: pend.x, y: pend.y, at: performance.now(), far: 0 };
  drawing.breakStroke(); // 뗐다 바로 다시 대도 앞 획과 이어지지 않게
  pend = null;
}
function padUp() { touching = false; drawFinger = null; }
function startPinch() {
  pend = null;
  if (touching) { // 막 시작한 짧은 획: 없던 일로
    padUp();
    strokeStart = null;
    const k = drawing.cancelLive();
    if (k != null) {
      setUndo(undoLeft - 1);
      socket.emit('cancelStroke', { k }, (r) => { if (r) setUndo(r.left); });
    }
  }
  const [a, b] = [...fingers.keys()];
  pinch = { ids: [a, b], g: view.pinchStart(...pinchNow(a, b)) };
}
function pinchNow(a, b) {
  const p = fingers.get(a), q = fingers.get(b);
  return [Math.hypot(p.x - q.x, p.y - q.y), ...padUV((p.x + q.x) / 2, (p.y + q.y) / 2)];
}
padHit.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  if (fingers.size >= 2) return; // 셋째 손가락부터는 무시
  const lifted = !fingers.size;
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  padHit.setPointerCapture(e.pointerId);
  if (lifted) {
    pend = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now(), p: padPoint(e) };
    if (e.pointerType !== 'touch') padDown(); // 마우스·펜은 확대 손짓이 없으니 바로
  } else if (pend || (touching && performance.now() - drawFinger.at < YOUNG_MS && drawFinger.far < YOUNG_PX)) startPinch();
});
padHit.addEventListener('pointermove', (e) => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  f.x = e.clientX; f.y = e.clientY;
  if (pinch) {
    if (!pinch.ids.includes(e.pointerId)) return;
    view.pinchMove(pinch.g, ...pinchNow(...pinch.ids));
    renderPadWin();
    return;
  }
  if (pend?.id === e.pointerId && Math.hypot(f.x - pend.x, f.y - pend.y) >= PEND_PX) padDown();
  if (!touching || e.pointerId !== drawFinger.id) return;
  drawFinger.far = Math.max(drawFinger.far, Math.hypot(f.x - drawFinger.x, f.y - drawFinger.y));
  touchPos = padPoint(e);
});
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  padHit.addEventListener(ev, (e) => {
    if (!fingers.delete(e.pointerId)) return;
    if (pinch?.ids.includes(e.pointerId)) { pinch = null; return; } // 남은 손가락은 뗄 때까지 그리지 않는다
    if (pend?.id === e.pointerId) { if (ev === 'pointerup') padDown(); else pend = null; } // 톡 찍은 점
    if (drawFinger?.id === e.pointerId) padUp();
  });
}
/** 그리기 화면을 떠나거나 앱이 가려질 때: 누르고 있던 상태를 모두 놓는다 */
function stopDrawInput() {
  if (holding) setHold(false);
  fingers.clear();
  pend = pinch = strokeStart = null;
  padUp();
}
// 전화·알림 센터·다른 앱으로 가면 손을 뗀 것으로 (pointerup이 오지 않는 기기가 있다)
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') stopDrawInput(); });
addEventListener('pagehide', stopDrawInput);

// 패드에 내 그림을 그린다. 바뀐 것이 없으면 아무것도 하지 않는다
let padKey = '';
function drawPad(now) {
  const eraser = tool.tool === 'eraser' && touching && touchPos ? { ...touchPos, r: zoomedEraser(drawCfg.eraserPx, view.z) } : null;
  const tail = touching && !eraser ? touchPos : null;
  const key = [view.x0, view.y0, view.ww, view.hh, drawing.epoch, drawing.list.length, drawing.live?.pts.length, touchPos?.x, touchPos?.y, touching, tool.tool, myHex, pad.width].join();
  if (key === padKey) return;
  padHit.classList.toggle('busy', touching || !!pinch);
  painter.setColor(myHex);
  const again = painter.draw(padCtx, drawing, view, now, { tail, eraser });
  if (!view.whole) painter.drawMap(padMapCtx, drawing, touchPos);
  padKey = again ? '' : key;
}
/** 새로고침·재접속: 서버가 가진 내 그림으로 패드를 다시 채운다 (고정된 그림은 큰 화면에만) */
function syncDrawing() {
  const after = drawing.breakStroke();
  socket.emit('mystrokes', (r) => { if (r?.ok) drawing.sync(r.strokes, after); });
}

// 좌표 전송 루프 (P1): 그리는 중 최대 sendHzDraw(30)회/초, 겨누는 중(누르지 않음) 최대 sendHzAim(30)회/초.
// 겨누는 중에는 그림 영역에서 minMovePx(0.5px) 넘게 움직였을 때만 보내고, 가만히 있어도 heartbeatMs(500ms)마다 한 번 보낸다.
// 누름/뗌은 바로 보낸다. 서버는 폰 한 대당 초당 45개까지만 받는다.
// 정지 패킷 (P2 V-2): 움직여서 보낸 뒤 마지막 전송 위치에서 minMovePx 미만으로 stopAfterMs 머물면 지금 위치를 1번 보낸다.
// 표시 화면은 마지막 두 샘플의 속도로 외삽하므로, 움직이던 도중의 샘플이 마지막이면 커서가 앞으로 튀어 나간 채 남는다.
// 측정 시험 (P4 AO, 서버 'testmode'): 그 동안은 testMode.hz(30)회/초 고정, 0.5px 생략·하트비트 없음.
// 규칙은 sendrule.js (Node 시험 test/p4-measure.test.js)
const sendSt = createSendState();
let testMode = null; // 측정 시험 중이면 { kind, hz }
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
  if (current === 'fstart' && fz.core) fz.core.read(now); // 융합 시작 화면: 상태를 움직인다 (첫 LOCKED → 그리기)
  if (current !== 'draw') return;
  sendPointer(now);
  if (inputMode === 'touch') drawPad(now);
}
function sendPointer(now) {
  let pos = null, down = false, q = 1;
  if (inputMode === 'aim') { pos = aim.read(now); down = holding && !!pos; }
  else if (inputMode === 'cam') {
    const c = readCam(now); // 아직 처음 결과 전이거나 놓쳤으면 null: 보내지 않는다
    if (c) { pos = c.pos; q = c.q; down = holding; }
  } else if (inputMode === 'gyro') {
    const g = readGyro(now);
    if (g) { pos = g.pos; q = g.q; down = holding; lastGyroRead = g.pos; }
  } else if (inputMode === 'fused') {
    const f = readFused(now); // 처음 기준을 잡기 전이면 null
    if (f) { pos = f.pos; q = f.q; down = f.down; }
  } else {
    if (pend && now - pend.at >= PEND_MS) padDown();
    pos = strokeStart ?? touchPos;
    down = touching || !!strokeStart;
  }
  if (!pos) return;
  if (!socket.connected) { drawing.breakStroke(); strokeStart = null; sendSt.wasDown = false; return; } // 끊긴 동안의 좌표는 서버가 받지 못한다. 다시 붙으면 새 획부터
  const msg = { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4), down, tool: tool.tool, style: tool.style, width: tool.width, ...(inputMode === 'touch' && view.z > 1 && { z: +view.z.toFixed(2) }) }; // z: 확대 배율 (선이 그만큼 가늘게)
  if (!decideSend(sendSt, { now, msg, touch: inputMode === 'touch', PW, PH }, gcfg, testMode)) return;
  // 지연 측정(P0-2): t = 보낸 시각(서버 시계 기준), src = 입력 방식, q = 입력 품질
  // (gyro: 2점 보정 1.0, 빨리 시작 0.5, 화면에서 크게 벗어남 0.3. aim·touch는 1).
  // 시계를 맞추기 전에는 t를 빼고 보낸다 (서버는 t 없는 값은 지연 기록에서 무시).
  // k = 이 획의 번호: 서버가 { id, k }로 답하면 패드의 획과 짝짓는다 (mydrawing.js)
  const { k, started } = drawing.add(msg);
  strokeStart = null;
  socket.emit('pointer', { ...msg, ...(k != null && { k }), src: inputMode, q, ...(clock.synced && { t: clock.now() }) });
  if (started) setUndo(undoLeft + 1); // 새 획 → 되돌리기 켬 (정확한 수는 서버 답으로)
  if (down && tool.tool === 'pen' && ov.firstStrokeAt == null) { ov.firstStrokeAt = Date.now(); markFunnel('firstStrokeMs'); }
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

// ── 되돌리기 (개선안): 내가 그은 선 중 아직 고정되지 않은 가장 최근 한 획. 서버가 남은 수(left)를 알려 준다 ──
let undoLeft = 0, undoBusy = false;
function setUndo(n) { undoLeft = Math.max(0, n | 0); $('btn-undo').disabled = undoLeft === 0; }
$('btn-undo').onclick = () => {
  if (undoBusy || holding || touching) return; // 그리는 중(누르는 중)에는 무시: 손을 뗀 뒤에
  undoBusy = true;
  const timer = setTimeout(() => { undoBusy = false; }, 3000); // 연결이 끊겨 답이 안 와도 다시 누를 수 있게
  socket.emit('undo', (r) => {
    clearTimeout(timer);
    undoBusy = false;
    if (!r || r.busy) return;
    setUndo(r.left);
    if (r.ok) notice('undone', 1600); else notice('undoNothing', 3000);
  });
};

$('btn-finish').onclick = () => {
  if (!confirm(t('finishConfirm'))) return;
  sendInputInfo(); // P3 AI: 끝나기 직전 값(조준 상태 시간·조준 유지 비율)이 inputlog에 남도록
  socket.emit('finish');
};

// ── 완료 ──
const doneTitleKey = (reason) => ({ timeout: 'doneTimeout', admin: 'doneAdmin', disconnect: 'doneDisconnect', lost: 'doneLost' }[reason] || 'doneTitle');
function showDone(reason, summary) {
  sessionActive = false;
  lastDone = { reason, partners: 0 };
  renderDoneSummary(summary);
  $('done-swatch').style.background = myHex || previewHex(myColor);
  $('done-title').textContent = t(doneTitleKey(reason));
  setHold(false);
  stopDrawInput();
  drawing.clear();
  setUndo(0);
  hideChip();
  camTrack?.stop('done');
  fusedStop();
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
  aimSend.key = null; // 재접속하면 서버가 모를 수 있으니 조준 상태를 다시 보낸다
  // ua는 입력 기록(inputlog)에서 기기별 정확도·지연을 나눠 보려고 보낸다 (160자까지)
  socket.emit('hello', { clientId, lang: getLang(), ua: navigator.userAgent.slice(0, 160) }, ({ status, engine, camMode: camModeIn, deviceName } = {}) => {
    if (isEngineChoice(engine)) serverEngine = engine; // 서버 기본 엔진 (새로 시작하는 참여에 쓴다)
    // P5 AT-1: 전에 기기 시험에서 적은 기종 이름을 서버가 기억하고 있으면 (이 폰 저장소가 비었을 때) 되살린다
    if (typeof deviceName === 'string' && deviceName && !store.get('deviceName')) store.set('deviceName', deviceName.slice(0, 40));
    if (camModeIn === 'off' || camModeIn === 'auto') camMode = camModeIn;
    renderJoinPrivacy();
    if (deviceTest) return; // 기기 시험: 참여 상태로 화면을 옮기지 않는다
    // 새로고침·재접속: 진행 중이던 상태로 복귀. idle도 넘겨야 그리던 화면이 멈추지 않는다.
    route(status);
    if (status?.state === 'active') syncDrawing();
    // 끊긴 동안 서버가 지운 보정 링을 다시 띄운다
    if (current === 'gcalib' && gyro.running && calibStepSent != null) emitCalib(calibStepSent);
  });
});
// P5 AW: 오래 끊기면(터널을 다시 열어 주소가 바뀌었을 수 있음) QR을 다시 찍으라고 안내. 다시 붙으면 원래 문구로
let lostLongTimer = null;
socket.on('disconnect', () => {
  $('offline').textContent = t('lostConnection');
  $('offline').hidden = false;
  clearTimeout(lostLongTimer);
  configReady.then((c) => {
    lostLongTimer = setTimeout(() => { if (!socket.connected) $('offline').textContent = t('lostConnectionLong'); }, c?.lostLongMs ?? 20000);
  });
});
socket.on('connect', () => clearTimeout(lostLongTimer));
socket.on('status', route);
// 3차 피드백: 내 획의 서버 번호 / 지워진 내 획 (되돌리기·지우개·운영자 삭제·새 캔버스) → 패드에서도 지운다
socket.on('own:start', (m) => drawing.onStart(m));
socket.on('own:remove', (m) => { drawing.remove(m); if (Number.isFinite(m?.left)) setUndo(m.left); });
socket.on('joinPaused', ({ paused } = {}) => { joinPausedNow = !!paused; renderPaused(); }); // P5 AY-2
socket.on('ended', ({ reason, summary } = {}) => showDone(reason, summary));

// ── 개선안: 겹침 알림 — 내 선이 다른 사람 선과 겹친 순간 (내가 겹쳤든, 남이 내 위를 지나갔든) ──
function renderOv() {
  $('ov-chip').classList.toggle('has', ov.n > 0);
  $('ov-text').textContent = ov.n > 0 ? t('ovCount', ov.n, ov.partners) : t('ovNone');
  $('ov-dots').innerHTML = ov.dots.slice(-6).map((c) => `<i style="background:${c}"></i>`).join('');
}
let toastTimer = null;
socket.on('overlap', (o = {}) => {
  if (!o.other) return;
  ov.n++;
  if (o.first) { ov.partners++; if (!ov.dots.includes(o.other)) ov.dots.push(o.other); }
  renderOv();
  if (current !== 'draw') return;
  const now = Date.now();
  if (!o.first && now - ov.toastAt < 2500) return; // 같은 사람과 계속 겹칠 때는 2.5초에 한 번만
  ov.toastAt = now;
  const mine = o.mine || myHex;
  const head = o.first && o.otherNo != null ? t('ovToastFirst', o.otherNo) : t('ovToast');
  $('ov-toast').innerHTML = `<b>${head}</b><span class="eq"><i style="background:${mine}"></i>+<i style="background:${o.other}"></i>=<i class="new" style="background:${mixOf(o.other, mine)}"></i></span>`;
  $('ov-toast').hidden = false;
  $('ov-toast').classList.remove('pop');
  void $('ov-toast').offsetWidth;
  $('ov-toast').classList.add('pop');
  navigator.vibrate?.(o.first ? [30, 50, 30, 50, 60] : 25);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('ov-toast').hidden = true), 2600);
});
// 첫 획 뒤 45초가 지나도 한 번도 겹치지 않았으면 한 번 살짝 권한다 (교수님 피드백: 협업을 유도하는 간단한 안내)
setInterval(() => {
  if (current !== 'draw' || ov.nudged || ov.n > 0 || ov.firstStrokeAt == null) return;
  if (Date.now() - ov.firstStrokeAt < 45000) return;
  ov.nudged = true;
  notice('nudgeOverlap', 9000);
  $('ov-chip').classList.add('nudge'); // 겹침 칩도 잠깐 빛나게 (애니메이션 3번)
  setTimeout(() => $('ov-chip').classList.remove('nudge'), 3800);
}, 1000);

function renderDoneSummary(sm) {
  $('done-card').hidden = !sm;
  if (!sm) { Object.assign(ov, { n: 0, partners: 0, dots: [], firstStrokeAt: null, nudged: false, toastAt: 0 }); return; }
  const name = myColor ? colorName(myColor.hue, getLang()) : '';
  $('done-no').textContent = sm.no != null ? `No.${sm.no}` : '';
  $('done-name').textContent = name;
  $('done-strokes').textContent = sm.strokes ?? 0;
  $('done-ov').textContent = sm.overlaps ?? 0;
  const partners = Array.isArray(sm.partners) ? sm.partners : [];
  $('done-pt').textContent = partners.length;
  const mine = sm.color || myHex;
  $('done-mix-wrap').hidden = !partners.length;
  const draw = () => {
    $('done-mixes').innerHTML = partners.slice(0, 8).map((p) => `<span class="mix-chip"><i style="background:${p.color}"></i><i class="new" style="background:${mixOf(p.color, mine)}"></i>${p.no != null ? `<small>No.${p.no}</small>` : ''}</span>`).join('');
  };
  draw();
  if (!mixFn) loadMix().then(draw);
  $('done-msg').textContent = partners.length ? t('doneMsgOverlap', partners.length) : t('doneMsgNone');
  lastDone = { ...lastDone, partners: partners.length };
  // 다음 참여를 위해 겹침 현황을 비운다
  Object.assign(ov, { n: 0, partners: 0, dots: [], firstStrokeAt: null, nudged: false, toastAt: 0 });
}
// 운영자가 기본 엔진을 바꿈: 지금 참여는 그대로, 다음 참여부터
socket.on('engine', ({ engine } = {}) => { if (isEngineChoice(engine)) serverEngine = engine; renderJoinPrivacy(); });
// 운영자가 카메라 모드를 바꿈 (P2): off면 cam으로 그리던 폰은 자이로 → aim → 터치로.
// 그리기 화면일 때만 바로 바꾼다. 대기 중인 폰은 차례가 오면 prepareCam이 camMode를 보고 폴백하고,
// 완료 화면의 폰은 다음 참여에서 엔진을 새로 고른다 (완료 화면을 떠나게 하지 않는다).
socket.on('camMode', ({ camMode: m } = {}) => {
  if (m !== 'off' && m !== 'auto') return;
  camMode = m;
  renderJoinPrivacy();
  if (m === 'off' && inputMode === 'cam' && current === 'draw') switchFromCam('camMode-off');
  if (m === 'off' && inputMode === 'fused' && ['draw', 'fstart'].includes(current)) switchFromCam('camMode-off');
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
function makeCamTrack(cfg) {
  if (!cfg?.cam || !cfg?.markers?.layout) throw Object.assign(new Error('서버 설정에 카메라 값이 없음'), { name: 'ConfigError' });
  camTrack = createCamTrack({
    cam: cfg.cam, markers: cfg.markers, paint: cfg.paint, now: () => clock.now(),
    procShort: params.get('campx'), debug: camDebug,
    onResult: (res, info) => camListeners.forEach((fn) => fn(res, info)),
  });
  return camTrack;
}
async function getCamTrack() {
  return camTrack || makeCamTrack(await configReady);
}
/** 설정을 이미 받았으면 await 없이 (참여 탭 안에서 getUserMedia를 바로 부르려고). 아직이면 null */
function camTrackNow() {
  return camTrack || (cfgCache ? makeCamTrack(cfgCache) : null);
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
  if (!CAM_ENGINES.includes(inputMode)) return;
  const tl = performance.now();
  cam.n++;
  cam.firstAt ??= tl;
  cam.lastAt = tl;
  if (res.ok) {
    cam.ok++;
    camKeep(cam.rms, res.rms);
    camKeep(cam.maxPx, res.maxMarkerPx);
    if (Number.isFinite(res.tCapture) && clock.synced) camKeep(cam.lag, clock.now() - res.tCapture); // 촬영 → 결과 (ms)
  }
  // 융합: 실패한 결과도 넘긴다 (처리 시간으로 '처리 속도 미달'을 본다)
  if (inputMode === 'fused') { fz.core?.pushCam(res, tl); return; }
  if (!res.ok) return;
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
/**
 * 그리던 획을 마지막으로 보낸 위치에서 끝낸다 (뗌을 바로 보냄): 카메라 놓침(cam), 보정값이 크게 바뀜(fused relock), 엔진 바꿈.
 * 버튼을 계속 누르고 있어도 다시 누르기 전에는 새 획이 시작되지 않는다.
 */
function endStroke(src, q) {
  setHold(false);
  drawing.breakStroke(); // 패드에 남는 내 그림도 여기서 끊는다
  if (!sendSt.wasDown || !sendSt.lastXY) return;
  socket.emit('pointer', { x: sendSt.lastXY.x, y: sendSt.lastXY.y, down: false, tool: tool.tool, style: tool.style, width: tool.width, src, q, ...(clock.synced && { t: clock.now() }) });
  Object.assign(sendSt, { wasDown: false, lastMsg: '', lastSent: performance.now(), stopPending: false });
}
function camEndStroke() { endStroke('cam', cam.q); }
function camLostNow() {
  cam.lost = true;
  cam.lostCount++;
  console.log(`[cam] 표식을 놓침 (${ccfg.lostMs}ms 넘게 결과 없음, ${cam.lostCount}회)${holding ? ' → 획을 끝냄' : ''}`);
  if (holding || sendSt.wasDown) camEndStroke(); // 다시 찾았을 때 직선이 길게 그어지지 않게. 다시 그리려면 버튼을 다시 누른다
  renderCamHint();
  sendInputInfo();
}
/** 그리기 화면 안내: 쥐는 자세 / 놓쳤을 때. 처음 결과 전에는 그리기 버튼을 잠근다 */
/**
 * P4 AR-1: 카메라 auto에서 자이로 점검이 실패해 aim(T3)이 된 폰. 이 행사에서 다른 폰은 '뒷면을 벽으로'(사진 찍듯) 쥐지만
 * aim은 폰 윗부분이 가리키는 곳을 쓰므로, 그리기 화면에 한 줄로 알려 준다.
 */
const aimTopHint = () => inputMode === 'aim' && (joinCamMode ?? camMode) === 'auto' && sensorQ?.ok === false;
function renderCamHint() {
  const el = $('cam-hint');
  const on = inputMode === 'cam';
  el.hidden = !on;
  hold.disabled = on && !cam.firstOk;
  if (!on && aimTopHint()) {
    el.hidden = false;
    el.textContent = t('aimTopPosture');
    el.classList.remove('lost');
  }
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
setInterval(() => { if (CAM_ENGINES.includes(inputMode) && current === 'draw') sendInputInfo(); }, 5000); // 끝날 때 inputlog에 최근 값이 남도록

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
/**
 * 카메라를 못 씀 → P1 폴백 순서 (자이로 → aim → 터치)
 * @param {string} reason
 * @param {{ from?: 'cam'|'fused', permission?: Promise<boolean>|null }} [o]
 *   from: 처음 고른 엔진 (fallbackFrom). permission: 같은 탭에서 이미 요청한 동작 센서 권한 (융합 시작 탭)
 */
async function camFallback(reason, { from = 'cam', permission = null } = {}) {
  console.log(`[cam] 카메라를 쓸 수 없음 (${reason}) → 자이로 → aim → 터치`);
  fusedStop();
  camTrack?.stop('fallback');
  fallbackFrom = from;
  fallbackReason = reason;
  // 융합에서 내려옴: 자이로가 이미 점검을 통과해 켜져 있으면 그대로 자이로 (사진 자세 그대로, 보정 화면에서 맞춘다)
  if (from === 'fused' && gyro.running && sensorQ?.ok) {
    inputMode = pointEngine = 'gyro';
    applyPosture('gyro');
    notice('camFallbackGyro');
    return inputMode;
  }
  if (permission) return runGyroCheck(permission, { announce: true });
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
  if (!CAM_ENGINES.includes(inputMode)) return;
  const from = inputMode;
  endStroke(from, from === 'cam' ? cam.q : fz.read?.q ?? 0);
  preparing = true;
  show('prep');
  try { await camFallback(reason, { from }); } finally { preparing = false; }
  sendInputInfo();
  if (inputMode === 'gyro') show('gcalib');
  else if (inputMode === 'aim') show(aim.calibrated ? 'draw' : 'calib');
  else show('draw');
}

// ── 융합 엔진 fused (P3 AG, 등급 T1): 자이로가 매 순간 위치를 내고, 카메라 결과가 보정값 o·감도 K·지연을 고친다 ──
// 계산은 fusion-core.js (DOM 없음). 쥐는 자세는 사진 자세 (뒷면 카메라가 벽, aimAxis 'back', Q1 (가)).
// 시작 (AG-2): 참여 탭 한 번에 동작 센서 두 권한과 카메라를 await 없이 연달아 요청한다 (카메라 안내 camPrivacy는 탭 전 화면에).
//   → 자세 안내(fstart) + 벽의 표식을 찾는 중 → 첫 LOCKED면 보정 탭 없이 그리기 화면 + '내 커서 찾기' 링 한 번.
// 조준 상태 (AG-1) = 그리기 버튼(아래 큰 원) 테두리 색:
//   LOCKED 초록 / COAST 노랑 (자이로로 계속) / HOLD 빨강: 새 획 못 시작, 긋던 획은 떼면 끝, camLost 문구 + 짧은 진동
//   / FALLBACK 회색: fusionFallback 문구, 그리기 버튼을 누르면 가운데 1점 (P1 빨리 시작). 그다음부터 자이로만으로 그리고
//     카메라는 2초마다 다시 시도해서 잡히면 LOCKED ('다시 찾았어요').
// 그리는 중 relock(카메라가 보정값을 크게 바꿈)이면 획을 끝낸다 (다시 누르면 새 획).
// '카메라 없이 그리기' (AG-3): 카메라를 끄고 이번 참여 동안 자이로(T3, 사진 자세) → aim → 터치. inputlog userOptOut.
// 영상은 이 폰 안에서만 처리한다. 서버로는 조준점(pointer, src 'fused')과 처리 수치(inputinfo)만 간다.
const fz = {
  core: null, unsub: null,
  optOutNow: null, // 등급 판단·융합 시작 중 '카메라 없이 그리기'를 받는 함수
  optOut: false, // 이번 참여에서 '카메라 없이 그리기'를 눌렀다
  firstLock: false, // 이번 시작에서 처음 LOCKED(또는 FALLBACK)가 됐다 → 그리기 화면
  waitTap: false, // 새로고침 뒤 (iOS): 동작 센서 권한을 다시 받을 탭을 기다린다
  wantCenter: false, // FALLBACK에서 '다시 맞추기': 다음 누름이 가운데 1점
  read: null, uiState: null, lastAt: null, lastDown: false,
  drawMs: null, // 누르고 그린 시간 (상태별, 조준 유지 비율 = (locked + coast) / 합)
  acc: null, // 이번 참여에서 앞서 쓴 융합 코어들의 누적 (대기·터치 전환으로 다시 만들 때)
};
const FZ_STATES = ['locked', 'coast', 'hold', 'fallback', 'search'];
const zeroStates = () => Object.fromEntries(FZ_STATES.map((k) => [k, 0]));
/** 새 참여: 융합 기록을 처음부터 */
function fusedResetParticipation() {
  fusedStop();
  Object.assign(fz, { optOut: false, firstLock: false, waitTap: false, wantCenter: false, read: null, uiState: null, lastAt: null, lastDown: false, drawMs: zeroStates(), acc: null });
}
fusedResetParticipation();

/** 카메라 가로 시야각: ?debug=cam '시야각 측정' 저장값 (이 기기), 없으면 config.cam.hfovDeg */
function fusionFovDeg() {
  const v = Number(store.get('camFov')?.hDeg);
  return v > 10 && v < 150 ? v : (cfgCache?.cam?.hfovDeg ?? 50);
}

function startFusion() {
  fusedStop();
  const core = createFusionCore({
    W: PW, H: PH, cfg: fcfg, fovDeg: fusionFovDeg(), gyroFovXDeg: gyro.core.options.calib.defaultFovXDeg,
    onEvent: onFusionEvent, log: (m) => console.log(m),
  });
  fz.core = core;
  Object.assign(fz, { firstLock: false, wantCenter: false, read: null, uiState: null, lastAt: null, lastDown: false });
  core.start(performance.now());
  // 자이로 샘플마다 조준 방향·선형 가속도·자세를 넣는다 (시각 = devicemotion timeStamp, performance.now()와 같은 기준)
  fz.unsub = gyro.onSample((t) => { const c = gyro.core; core.pushGyro(t, c.direction, c.linAcc, c.quat); });
  camTrack?.setGate((tl) => core.camDue(tl)); // 카메라 처리는 초당 camHz, FALLBACK에서는 2초마다
}
/** 융합을 멈춘다 (카메라는 부른 쪽이 끈다). 지금까지의 수치는 이번 참여 누적에 더해 둔다 */
function fusedStop() {
  fz.unsub?.();
  fz.unsub = null;
  camTrack?.setGate(null);
  if (!fz.core) return;
  const s = fz.core.stats;
  const a = fz.acc || (fz.acc = { stateMs: zeroStates(), relocks: 0, recenters: 0, results: 0, accepted: 0, outliers: 0, kInit: null, last: null });
  for (const k of FZ_STATES) a.stateMs[k] += s.stateMs[k] || 0;
  for (const k of ['relocks', 'recenters', 'results', 'accepted', 'outliers']) a[k] += s[k] || 0;
  a.kInit ??= s.kInit;
  a.last = s;
  fz.core = null;
  renderFusionUi();
}

function onFusionEvent(ev) {
  if (ev.type === 'state') {
    if (ev.to === 'HOLD') navigator.vibrate?.(80); // 표식을 놓침: 짧은 진동 1번
    if (ev.to === 'LOCKED' && (ev.from === 'HOLD' || ev.from === 'FALLBACK') && fz.firstLock) notice('fusionRelocked', 2500);
    if (ev.to === 'FALLBACK') fz.wantCenter = false;
    if (ev.to === 'LOCKED' || ev.to === 'FALLBACK') fusedFirstLock(ev.to);
    renderFusionUi();
    sendAimState();
  } else if (ev.type === 'relock') {
    // 카메라가 보정값을 크게 바꿨다: 그리던 획을 끝낸다 (새 자리까지 선이 그어지지 않게)
    if (holding || sendSt.wasDown) endStroke('fused', fz.read?.q ?? 0);
    console.log(`[fusion] relock (${ev.reason}${ev.jumpPx != null ? `, ${ev.jumpPx}px` : ''})${sendSt.wasDown ? ' → 획을 끝냄' : ''}`);
    if (ev.reason === 'camera' && fz.firstLock) notice('fusionRelocked', 2500); // 카메라 없이 그리다가 벽을 찾음
  } else if (ev.type === 'recenter') {
    renderFusionUi();
  }
}
/** 처음 LOCKED(또는 10초 못 찾아 FALLBACK) → 보정 탭 없이 그리기 화면. LOCKED면 첫 좌표 뒤 '내 커서 찾기' 링 */
function fusedFirstLock(st) {
  if (fz.firstLock) return;
  fz.firstLock = true;
  if (st === 'LOCKED') pulsePending = true;
  console.log(`[fusion] 처음 ${st} → 그리기 화면`);
  // 참여 응답 전이면 route가 그리기 화면으로 보낸다 (내 색을 받은 뒤에)
  if (current === 'fstart' && !preparing && sessionActive) show('draw');
}

/** 그리기 루프에서: 보낼 위치·품질·누름 (처음 기준 전이면 null) */
function readFused(now) {
  const core = fz.core;
  if (!core) return null;
  const r = core.read(now);
  fz.read = r;
  if (fz.lastAt != null && fz.lastDown) fz.drawMs[r.state.toLowerCase()] += now - fz.lastAt;
  fz.lastAt = now;
  if (r.state !== fz.uiState) renderFusionUi();
  if (!r.ready || r.x == null) { fz.lastDown = false; return null; }
  // 새 획은 LOCKED·COAST(·가운데를 맞춘 FALLBACK)에서만 시작한다. 긋던 획은 HOLD여도 뗄 때까지 (AG-1)
  const down = holding && (sendSt.wasDown || r.canStart);
  core.setDrawing(down);
  fz.lastDown = down;
  return { pos: r, q: r.q, down };
}
/** FALLBACK의 그리기 버튼 누름 = 가운데 1점 (가운데를 아직 안 맞췄거나 '다시 맞추기'를 눌렀으면). @returns {boolean} 이 탭을 썼다 */
function fusedCenterTap() {
  const core = fz.core;
  if (!core || core.state !== 'FALLBACK' || (core.recentered && !fz.wantCenter)) return false;
  if (!core.recenter(performance.now())) return true; // 자세를 아직 못 잡음: 그리지도 않는다
  fz.wantCenter = false;
  pulsePending = true;
  navigator.vibrate?.(40);
  console.log('[fusion] 가운데 1점 (FALLBACK, 자이로 단독)');
  renderFusionUi();
  sendInputInfo();
  return true;
}

const ST_CLASSES = FZ_STATES.map((k) => `st-${k}`);
/** 그리기 화면: 버튼 테두리 = 조준 상태, 안내 문구, '다시 맞추기'(FALLBACK)·'카메라 없이 그리기' 버튼 */
function renderFusionUi() {
  const on = inputMode === 'fused' && !!fz.core;
  const st = on ? fz.core.state : null;
  fz.uiState = st;
  $('aim-area').classList.toggle('fused', inputMode === 'fused');
  hold.classList.toggle('st', on);
  hold.classList.remove(...ST_CLASSES);
  if (on) hold.classList.add(`st-${st.toLowerCase()}`);
  hold.classList.toggle('blocked', on && (st === 'HOLD' || st === 'SEARCH'));
  $('btn-nocam').hidden = !CAM_ENGINES.includes(inputMode);
  if (!on) return;
  const needCenter = st === 'FALLBACK' && (!fz.core.recentered || fz.wantCenter);
  const key = st === 'SEARCH' ? 'fusionStarting' : st === 'HOLD' ? 'camLost' : needCenter ? 'fusionFallback' : null;
  const el = $('cam-hint');
  el.hidden = !key;
  if (key) el.textContent = t(key);
  el.classList.toggle('lost', st === 'HOLD');
  $('btn-recalib').hidden = st !== 'FALLBACK' || needCenter;
}
/** 시작 화면: 새로고침 뒤 탭을 기다리면 '시작하기', 아니면 찾는 중 */
function renderFstart() {
  $('btn-fstart-resume').hidden = !fz.waitTap;
  $('fstart-status').hidden = fz.waitTap;
}

const named = (name, msg) => Object.assign(new Error(msg), { name });
let tierInfo = null; // 등급 판단 결과 (P3 AH) { tier, reasons, camMs, camFrames, ms }. 판단하지 않았으면(강제 엔진) null
/** 카메라 속도 시험 (AH): 카메라가 열린 뒤 결과 n장의 처리 ms (waitMs 안에 모인 만큼. 표식이 안 보여도 센다) */
function camSpeedTest(n, waitMs) {
  return new Promise((resolve) => {
    const ms = [];
    let timer = null;
    const off = camSubscribe((res) => {
      if (Number.isFinite(res?.ms)) ms.push(res.ms);
      if (ms.length >= n) done();
    });
    function done() { off(); clearTimeout(timer); resolve(ms); }
    timer = setTimeout(done, waitMs);
  });
}
/**
 * 카메라 엔진 준비 (P3): mode 'auto' = 기기 등급 판단 (AH, capability.js), 'fused' = 융합 강제 (?engine=fused·운영자, 속도 시험 없이).
 * 버튼 탭 안에서 불러야 한다: 첫 await 전에 동작 센서 두 권한 → 카메라를 연달아 요청한다 (AG-2).
 * 그동안 자세 안내 화면 (camMode auto면 모든 등급이 사진 자세, Q1). 판단 중에도 '카메라 없이 그리기'를 누를 수 있다.
 *   T1 fused: 융합 시작 (첫 LOCKED면 그리기) / T2 cam: 카메라 단독 / 카메라를 못 씀: 자이로 → aim → 터치 + AD-1 문구
 * 강제 fused가 융합이 못 되면 fallbackFrom 'fused' + 이유. 등급 판단은 폴백이 아니라서 fallbackFrom 없이 tierReasons에 남는다.
 * @param {'auto'|'fused'} mode
 * @returns {Promise<string>} 정해진 inputMode
 */
async function prepareCamEngines(mode) {
  const needCheck = !(gyro.running && sensorQ?.ok); // 대기에서 올라옴 등: 이미 점검을 통과해 켜져 있으면 다시 하지 않는다
  const permission = needCheck ? gyro.requestPermission() : Promise.resolve(true);
  let camOpen;
  try {
    const track = camTrackNow();
    camOpen = track ? track.start() : getCamTrack().then((tr) => tr.start());
  } catch (e) { camOpen = Promise.reject(e); }
  camOpen.catch(() => {}); // 결과는 아래에서 모은다
  preparing = true;
  fz.waitTap = false;
  show('fstart');
  renderFstart();
  let optOutNow;
  const optedOut = new Promise((r) => { optOutNow = () => r('optout'); });
  fz.optOutNow = optOutNow;
  try {
    const decision = decideTier({
      cfg: fcfg,
      cameraTest: async () => {
        await camOpen;
        if (camMode !== 'auto') throw named('camMode-off', '카메라 모드 off');
        return mode === 'auto' ? camSpeedTest(fcfg.tierFrames, fcfg.tierWaitMs) : null;
      },
      sensorCheck: async () => {
        if (!needCheck) return sensorQ;
        if (!(await permission)) return { hz: 0, noiseDegS: null, gravity: null, unit: 'unknown', ok: false, failReason: 'permission' };
        gyro.start();
        return gyro.check();
      },
      aimProbe: async () => (await aim.requestPermission()) && (await aim.probe()),
      now: () => performance.now(),
    });
    const r = await Promise.race([decision, optedOut]);
    if (r === 'optout') {
      // 판단 중에 '카메라 없이 그리기': 카메라는 열리는 중이었으면 열린 뒤에 끈다
      console.log('[fusion] 카메라 없이 그리기 (판단 중) → 자이로 → aim → 터치 (이번 참여 동안)');
      camOpen.then(() => camTrack?.stop('optout'), () => {});
      show('prep');
      await runGyroCheck(permission);
      return inputMode;
    }
    await applyTier(r, mode, { camOpen, permission });
  } finally {
    preparing = false;
    fz.optOutNow = null;
    renderFstart();
  }
  return inputMode;
}
/** 판단 결과를 적용한다 */
async function applyTier(r, mode, { camOpen, permission }) {
  sensorQ = r.sensorQ;
  const q = sensorQ;
  console.log(`[fusion] 자이로 점검 ${q.ok ? '통과' : `실패 (${q.failReason})`}: ${q.hz ?? '–'}Hz, 정지 잡음 ${q.noiseDegS ?? '–'}°/s`);
  if (mode === 'auto') {
    tierInfo = { tier: r.tier, reasons: r.reasons, camMs: r.camMs, camFrames: r.camFrames, ms: r.ms };
    console.log(`[tier] ${r.tier} → ${r.engine} (${r.reasons.join(', ')}; 카메라 ${r.camMs ?? '–'}ms ${r.camFrames}장, ${r.ms}ms)`, { tier: r.tier, reasons: r.reasons, camMs: r.camMs, sensorQ: q });
  }
  const engine = r.engine;
  // 판단하는 사이 운영자가 카메라 모드를 껐다: 카메라 엔진은 쓸 수 없다
  if (CAM_ENGINES.includes(engine) && camMode !== 'auto') { await camFallback('camMode-off', { from: engine, permission }); return; }
  if (engine === 'fused') {
    camRestart();
    inputMode = pointEngine = 'fused';
    applyPosture('fused');
    startFusion();
    const i = camTrack?.info || {};
    console.log(`[fusion] 융합 시작: 렌즈 "${i.lens}", 처리 ${i.procShort}, 워커 ${i.worker}, 시야각 ${fusionFovDeg()}°`);
    return;
  }
  if (engine === 'cam') {
    // 카메라는 되고 자이로가 안 됨 → 카메라 단독 (T2)
    camRestart();
    gyro.stop();
    inputMode = pointEngine = 'cam';
    applyPosture('cam');
    if (mode === 'fused') { fallbackFrom = 'fused'; fallbackReason = `gyro:${q.failReason}`; }
    console.log(`[fusion] 자이로를 쓸 수 없어 카메라 단독 (${q.failReason})`);
    return;
  }
  // 카메라를 쓸 수 없음 (권한·없음·느림) → 자이로 → aim → 터치. 카메라 문구 (AD-1)
  camOpen.then(() => camTrack?.stop('tier'), () => {});
  if (engine !== 'gyro') gyro.stop();
  inputMode = engine;
  pointEngine = engine === 'touch' ? null : engine;
  applyPosture(inputMode);
  fallbackReason = r.camError || (r.camMs != null ? 'slow' : 'no-frames');
  if (mode === 'fused') fallbackFrom = 'fused';
  console.log(`[cam] 카메라를 쓸 수 없음 (${fallbackReason}) → ${engine}`);
  notice(engine === 'gyro' ? 'camFallbackGyro' : engine === 'aim' ? 'camFallbackAim' : 'camFallbackTouch');
}
/** 준비가 끝난 뒤 알맞은 화면으로 */
function showAfterPrepare() {
  if (inputMode === 'fused') show(fz.firstLock ? 'draw' : 'fstart');
  else if (inputMode === 'gyro') show(gyro.core.calibration ? 'draw' : 'gcalib');
  else if (inputMode === 'aim') show(aim.calibrated ? 'draw' : 'calib');
  else show('draw');
}
const needsMotionTap = () => typeof globalThis.DeviceMotionEvent?.requestPermission === 'function' && !gyro.running;
/**
 * 참여 중에 융합을 다시 켠다: 대기 → 차례, 새로고침 뒤, 터치 → 겨누기. 등급은 다시 판단하지 않는다 (fused 그대로).
 * iOS에서 동작 센서가 꺼져 있으면(새로고침 뒤) 권한을 탭 안에서 다시 받아야 하므로 시작 화면의 '시작하기'를 기다린다.
 * @param {{ tap?: boolean }} [o] tap: 버튼 탭 안에서 불렀다
 */
async function resumeFused({ tap = false } = {}) {
  if (preparing) return;
  if (!tap && needsMotionTap()) {
    fz.waitTap = true;
    show('fstart');
    renderFstart();
    return;
  }
  await prepareCamEngines('fused');
  sendInputInfo();
  showAfterPrepare();
}
$('btn-fstart-resume').onclick = () => resumeFused({ tap: true });

/** '카메라 없이 그리기' (AG-3): 카메라를 끄고 이번 참여 동안 자이로 (T3, 사진 자세) → aim → 터치 */
async function optOutCamera() {
  if (preparing) {
    // 등급 판단·융합 시작 중이면 그쪽이 받아서 처리한다 (권한 창이 떠 있어도 빠져나갈 수 있게)
    if (fz.optOutNow) { fz.optOut = true; fz.optOutNow(); }
    return;
  }
  fz.optOut = true;
  console.log('[fusion] 카메라 없이 그리기 → 자이로 → aim → 터치 (이번 참여 동안)');
  if (CAM_ENGINES.includes(inputMode)) endStroke(inputMode, inputMode === 'cam' ? cam.q : fz.read?.q ?? 0);
  fusedStop();
  camTrack?.stop('optout');
  preparing = true;
  show('prep');
  try {
    if (gyro.running && sensorQ?.ok) {
      inputMode = pointEngine = 'gyro';
      applyPosture('gyro');
    } else {
      await runGyroCheck(gyro.requestPermission()); // 이 탭 안에서 권한 (iOS)
    }
  } finally {
    preparing = false;
  }
  sendInputInfo();
  showAfterPrepare();
}
$('btn-nocam').onclick = optOutCamera;
$('btn-nocam-start').onclick = optOutCamera;

/** inputlog fusion: 이번 참여에서 융합을 쓴 적이 없으면 null */
function fusionSummary() {
  const a = fz.acc, cur = fz.core?.stats;
  if (!a && !cur) return null;
  const s = cur || a.last;
  const stateMs = zeroStates();
  const sum = (k) => (a?.[k] || 0) + (cur?.[k] || 0);
  for (const k of FZ_STATES) stateMs[k] = Math.round((a?.stateMs[k] || 0) + (cur?.stateMs[k] || 0));
  const d = fz.drawMs;
  const total = FZ_STATES.reduce((x, k) => x + d[k], 0);
  return {
    stateMs,
    drawMs: Object.fromEntries(FZ_STATES.map((k) => [k, Math.round(d[k])])),
    lockRatio: total > 0 ? Math.round(((d.locked + d.coast) / total) * 1000) / 1000 : null, // 그리기 시간 중 LOCKED + COAST
    relocks: sum('relocks'), recenters: sum('recenters'), results: sum('results'), accepted: sum('accepted'), outliers: sum('outliers'),
    lagMs: s.lagMs, lagSource: s.lagSource, lagCapture: s.lagCapture, lagEstimated: s.lagEstimated,
    kInit: a?.kInit ?? s.kInit, kFinal: s.kFinal, camHzActual: s.camHzActual,
    fovDeg: s.fovDeg, wallAnchored: s.wallAnchored, reanchors: s.reanchors,
  };
}

// ?debug=fusion: 융합 디버그 오버레이 (AG-4). 화면에만 그린다
if (params.get('debug') === 'fusion') {
  import('./fusiondebug.js').then(({ mountFusionDebug }) => mountFusionDebug({ getCore: () => fz.core, getCam: () => camTrack, gyro, getW: () => PW }))
    .catch((e) => console.warn('[fusion] 디버그 화면을 열 수 없음', e));
}

// ?debug=cam: 카메라 디버그 화면 (운영자·개발용). 녹화는 이 폰에 파일로만 내려받는다
if (camDebug) {
  configReady.then(async (cfg) => {
    if (!cfg?.cam) return;
    const [track, { mountCamDebug }] = await Promise.all([getCamTrack(), import('./camdebug.js')]);
    mountCamDebug({ track, cfg, subscribe: camSubscribe, privacyText: t('camPrivacy') });
  }).catch((e) => console.warn('[cam] 디버그 화면을 열 수 없음', e));
}

// ── 측정 시험 (P4 AO): 운영자가 이 폰을 골라 시험을 시작하면 서버가 'testmode' {kind, on, hz}를 보낸다 ──
// 그동안 전송 규칙을 hz(30)회/초 고정으로 바꾸고(sendrule.js), 시작·끝·(10분 시험은 1분마다 'testsnap') 이 폰의 수치를 돌려준다.
// 영상·사진은 없다: 엔진·등급·자세·재보정 횟수·융합 상태 시간·카메라 처리 수치·배터리 %만.
let battery = null; // Battery API (있는 기기만: 안드로이드 크롬 등. iOS 사파리는 없음 → 배터리 '–')
navigator.getBattery?.().then((b) => { battery = b; }, () => {});
function testSnapshot() {
  const i = camTrack?.info;
  const f = fusionSummary();
  return {
    t: clock.now(),
    deviceName: store.get('deviceName') || null,
    engine: inputMode, tier: tierOf(inputMode), posture,
    battery: battery ? { level: battery.level, charging: battery.charging } : null,
    recenter: recenterCount,
    fusion: f && { stateMs: f.stateMs, drawMs: f.drawMs, relocks: f.relocks, recenters: f.recenters },
    cam: cam.n ? { n: cam.n, ok: cam.ok, procShort: i?.procShort ?? null, msMedian: i?.msMedian ?? null, msP90: i?.msP90 ?? null } : null,
  };
}
socket.on('testmode', ({ kind, on, hz } = {}, ack) => {
  testMode = on && Number.isFinite(hz) && hz > 0 ? { kind: String(kind || ''), hz } : null;
  console.log(`[measure] 측정 시험 ${testMode ? `시작 (${testMode.kind}, ${hz}Hz 고정 전송)` : '끝 (보통 전송 규칙)'}`);
  if (typeof ack === 'function') ack(testSnapshot());
});
socket.on('testsnap', (_, ack) => { if (typeof ack === 'function') ack(testSnapshot()); });
// 실행 중 조정 (P4 AQ): 받아 두었다가 다음 참여 탭에서 applyPendingTuning()
socket.on('tuning', (t) => { if (t && t.version !== tuningVersion) pendingTuning = t; });
socket.on('disconnect', () => { testMode = null; }); // 서버가 다시 붙을 때 이어서 알려 준다

// ?test=device: 기기 시험 화면 (P4 AN). 카메라·센서·등급 판단은 이 파일과 같은 것을 쓴다
let devtestUi = null;
if (deviceTest) {
  import('./devtest.js').then(({ mountDeviceTest }) => {
    devtestUi = mountDeviceTest({
      gyro, aim, clock, socket, camTrackNow, getCamTrack, camSubscribe, store,
      getConfig: () => cfgCache, getCamMode: () => camMode, getFusionCfg: () => fcfg,
    });
  }).catch((e) => console.warn('[devtest] 기기 시험 화면을 열 수 없음', e));
}

window.gyeopbit = {
  aim, gyro, socket, clock,
  get devtest() { return devtestUi?.state ?? null; },
  get testMode() { return testMode; },
  get tuning() { return { version: tuningVersion, pending: pendingTuning?.version ?? null, fusion: fcfg, cam: ccfg }; },
  get cam() { return camTrack; },
  get clientId() { return clientId; },
  get state() { return { current, inputMode, tier: tierOf(inputMode), tierInfo, myHex, myColor, pointEngine, serverEngine, fallbackFrom, fallbackReason, camMode, posture, aimAxis: gyro.core.aimAxis, sensorQ, calib: calibInfo, chip, lost: lostCount, recenter: recenterCount, gcalStep: gcal.step, cam: { firstOk: cam.firstOk, lost: cam.lost, lostCount: cam.lostCount, n: cam.n, ok: cam.ok, pos: cam.pos, summary: camSummary() }, fused: { on: !!fz.core, state: fz.core?.state ?? null, firstLock: fz.firstLock, recentered: fz.core?.recentered ?? false, waitTap: fz.waitTap, optOut: fz.optOut, read: fz.read && { x: fz.read.x, y: fz.read.y, q: fz.read.q, state: fz.read.state, canStart: fz.read.canStart }, summary: fusionSummary() } }; },
  get fusion() { return fz.core; },
};
