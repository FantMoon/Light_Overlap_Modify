// 참여 포스터 (P5 AX-3): /admin/poster. A4·A3 세로 인쇄.
//   QR = 공개 주소 (/qr.svg, 표시 화면과 같은 주소 + ?openExternalBrowser=1). 폰에서 열 수 없는 주소(localhost)거나
//   http(카메라·센서가 막힘)면 인쇄를 막고 경고한다 (인쇄해도 경고 한 장만 나옴).
//   쥐는 자세 그림·3단계 글은 지금 카메라 모드의 자세 (gyro-core.js postureFor: auto → 사진 자세, off → 윗변).
// 비밀 정보가 없어 운영자 비밀번호를 묻지 않는다 (/api/config는 폰도 읽는 공개 설정).
import { qrWarning, phoneJoinUrl } from '/shared/publicurl.js';
import { POSTER_TEXT, posterSteps } from '/shared/poster-text.js';
import { postureFor } from '/phone/gyro-core.js';
import { logoSvg } from '/shared/logo.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

// 옆에서 본 모습 (폰 화면 그림과 같은 모양): 사람 → 폰 → 벽의 표식
const FIGURES = {
  back: `<svg viewBox="0 0 260 150" aria-hidden="true">
    <rect x="214" y="8" width="16" height="134" rx="3" fill="#fff" stroke="#1e14462e"/>
    <rect x="216" y="24" width="12" height="12" fill="#17161f"/><rect x="216" y="70" width="12" height="12" fill="#17161f"/><rect x="216" y="114" width="12" height="12" fill="#17161f"/>
    <circle cx="28" cy="58" r="13" fill="none" stroke="#17161f" stroke-width="3"/>
    <path d="M44 60 L86 62" stroke="#5d5a6e" stroke-width="2" stroke-dasharray="3 4" fill="none"/>
    <rect x="90" y="30" width="12" height="74" rx="4" fill="#fff" stroke="#17161f" stroke-width="3"/>
    <rect x="88" y="34" width="3" height="66" rx="1.5" fill="#4f7cff"/>
    <rect x="101" y="38" width="5" height="9" rx="1.5" fill="#17161f"/>
    <path d="M108 43 L212 43" stroke="#ec3a6d" stroke-width="3" stroke-dasharray="6 5" fill="none"/>
    <path d="M74 118 q16 -10 22 -14" stroke="#17161f" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`,
  // 윗변 자세: 폰을 눕혀 들고 윗변이 벽을 가리킴 (화면은 위를 봄)
  top: `<svg viewBox="0 0 260 150" aria-hidden="true">
    <rect x="214" y="8" width="16" height="134" rx="3" fill="#fff" stroke="#1e14462e"/>
    <circle cx="28" cy="40" r="13" fill="none" stroke="#17161f" stroke-width="3"/>
    <path d="M40 50 L92 74" stroke="#5d5a6e" stroke-width="2" stroke-dasharray="3 4" fill="none"/>
    <rect x="80" y="76" width="74" height="12" rx="4" fill="#fff" stroke="#17161f" stroke-width="3"/>
    <rect x="84" y="74" width="66" height="3" rx="1.5" fill="#4f7cff"/>
    <path d="M156 82 L212 82" stroke="#ec3a6d" stroke-width="3" stroke-dasharray="6 5" fill="none"/>
    <circle cx="212" cy="82" r="5" fill="#ec3a6d"/>
    <path d="M70 116 q14 -12 22 -26" stroke="#17161f" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`,
};

function setSize(size) {
  document.body.classList.toggle('a3', size === 'a3');
  $('page-size').textContent = `@page { size: ${size === 'a3' ? 'A3' : 'A4'} portrait; margin: 0; }`;
  for (const b of document.querySelectorAll('button[data-size]')) b.setAttribute('aria-pressed', String(b.dataset.size === size));
}
for (const b of document.querySelectorAll('button[data-size]')) b.onclick = () => setSize(b.dataset.size);
setSize(params.get('size') === 'a3' ? 'a3' : 'a4');

$('logo').innerHTML = logoSvg(80);
const T = POSTER_TEXT;
const fill = { leadJa: T.lead.ja, leadEn: T.lead.en, leadKo: T.lead.ko, camJa: T.cam.ja, camEn: T.cam.en, camKo: T.cam.ko,
  privacyJa: T.privacy.ja, privacyEn: T.privacy.en, privacyKo: T.privacy.ko, filmJa: `${T.film.ja}${T.photo.ja}`, filmEn: `${T.film.en} ${T.photo.en}`, filmKo: `${T.film.ko} ${T.photo.ko}` };
for (const el of document.querySelectorAll('[data-t]')) el.textContent = fill[el.dataset.t];

let blocked = true;
const cfg = await (await fetch('/api/config', { cache: 'no-store' })).json();
// 자세: 지금 카메라 모드 (주소 ?posture=back|top으로 바꿔 볼 수 있음)
const posture = ['back', 'top'].includes(params.get('posture')) ? params.get('posture') : (postureFor(cfg.camMode).posture || 'back');
$('figure').innerHTML = FIGURES[posture];
$('pose-ja').textContent = T.posture[posture].ja;
$('pose-en').textContent = T.posture[posture].en;
$('pose-ko').textContent = T.posture[posture].ko;
$('steps').innerHTML = '';
posterSteps(posture).forEach((s, i) => {
  const li = document.createElement('li');
  li.innerHTML = `<span class="n">${i + 1}</span><div><div class="ja" lang="ja"></div><div class="en" lang="en"></div><div class="ko" lang="ko"></div></div>`;
  li.querySelector('.ja').textContent = s.ja;
  li.querySelector('.en').textContent = s.en;
  li.querySelector('.ko').textContent = s.ko;
  $('steps').appendChild(li);
});

const url = cfg.publicUrl;
const join = phoneJoinUrl(url, { openExternalBrowser: cfg.qrOpenExternal !== false });
$('qr').src = `/qr.svg?u=${encodeURIComponent(url)}`;
$('url').textContent = join;
const w = qrWarning(url);
blocked = !!w;
document.body.classList.toggle('blocked', blocked);
$('print').disabled = blocked;
if (w) {
  $('warn').hidden = false;
  $('warn').innerHTML = w.kind === 'localhost'
    ? `인쇄할 수 없습니다: QR이 폰에서 열 수 없는 주소(<code>${w.host}</code>)를 가리킵니다. <code>npm run dev:phone</code>(터널)으로 켜거나 운영자 화면에서 공개 주소(HTTPS)를 정한 뒤 이 페이지를 새로고침하세요.`
    : `인쇄할 수 없습니다: QR 주소가 HTTPS가 아니라(<code>${w.host}</code>) 폰에서 카메라·움직임 센서를 쓸 수 없습니다. 공개 주소를 HTTPS로 정한 뒤 새로고침하세요.`;
}
$('info').textContent = `자세: ${posture === 'back' ? '사진 자세 (카메라 auto)' : '윗변 자세 (카메라 off)'} · QR: ${join}`;
$('print').onclick = () => { if (!blocked) print(); };
addEventListener('beforeprint', () => { if (blocked) alert('QR 주소가 폰에서 열 수 없는 주소라 포스터 대신 경고 한 장만 인쇄됩니다.'); });
// 시험용
window.gyeopbitPoster = { posture, url, join, blocked, warn: w };
document.body.dataset.ready = '1';
