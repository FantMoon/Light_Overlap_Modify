// 운영자 화면: 사용자 선 삭제, 캔버스 초기화, 참여자·대기열·명도 확인
// P4: 탭(운영 · 기기 시험 …)과 탭마다 모듈 (devtests.js …). 모듈은 ctx.onSocket으로 새 소켓에 이벤트를 붙인다
import { mountTabs } from './util.js';
import { mountDevtests } from './devtests.js';
import { mountMeasure } from './measure.js';
import { mountBoard } from './board.js';
import { mountTuning } from './tuning.js';
import { mountSiteCheck } from './sitecheck.js';
import { mountStrokePick } from './strokepick.js';
const $ = (id) => document.getElementById(id);
const short = (id) => id.slice(0, 8);
const fmtMs = (ms) => (ms == null ? '∞ (작가)' : `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// { p50, p95, n } → '23 / 61 n=480' (값이 없으면 '–')
const fmtLat = (l) => (l ? `${l.p50} / ${l.p95}<small>n=${l.n}</small>` : '–');
let socket = null;
const socketHooks = [];
const stateHooks = []; // 탭 모듈이 서버 상태('state')를 받아 볼 곳
const ctx = { get socket() { return socket; }, onSocket: (fn) => socketHooks.push(fn), onState: (fn) => stateHooks.push(fn) };

function connect(password) {
  socket?.close();
  socket = io('/admin', { auth: { password } });
  for (const fn of socketHooks) fn(socket);
  socket.on('connect', () => {
    sessionStorage.setItem('gyeopbit.admin', password);
    $('login').hidden = true;
    $('app').hidden = false;
    $('conn').classList.remove('off');
    refreshPreview(); // 처음 로그인하면 10초를 기다리지 않고 바로 보여 준다
  });
  socket.on('connect_error', (e) => {
    if (e.message === 'unauthorized') {
      sessionStorage.removeItem('gyeopbit.admin');
      $('app').hidden = true;
      $('login').hidden = false;
      $('login-err').textContent = '비밀번호가 맞지 않습니다';
      socket.close();
    }
  });
  socket.on('disconnect', () => $('conn').classList.add('off'));
  socket.on('state', render);
}

mountDevtests(ctx);
mountMeasure(ctx);
mountTuning(ctx);
const board = mountBoard(ctx);
const siteCheck = mountSiteCheck(ctx); // P5 AY: 현장 점검 탭·비상 스위치·지금 백업
mountTabs((name) => { board.shown(name === 'board'); siteCheck.shown(name === 'sitecheck'); });

$('login').onsubmit = (e) => { e.preventDefault(); connect($('pw').value); };
const saved = sessionStorage.getItem('gyeopbit.admin');
if (saved) connect(saved); else $('login').hidden = false;

$('btn-save').onclick = () => socket.emit('saveNow', null, ({ file }) => alert(`저장했습니다\n${file}`));
$('btn-reset').onclick = () => {
  // 캔버스는 끝까지 쌓는 것이 원칙이므로 실수로 누르지 않게 두 번 묻는다.
  if (!confirm('캔버스는 원래 끝까지 쌓는 것이 원칙입니다. 정말 비울까요? 현재 캔버스는 보관됩니다.')) return;
  if (!confirm('한 번 더 확인합니다. 지금 캔버스를 비우고 새로 시작할까요?\n(보관 위치: data/canvas/archive/)')) return;
  socket.emit('resetCanvas', null, ({ archived }) => alert(`초기화했습니다. 보관 파일:\n${archived}`));
};

// ── 과녁 테스트 (P0-2) ──
let targetOn = false;
$('btn-target').onclick = () => socket.emit('targetTest', { on: !targetOn });
$('btn-target-reset').onclick = () => {
  if (!confirm('과녁 테스트 결과(이 화면의 표)를 초기화할까요?\n파일 기록(data/targettest/)은 지워지지 않습니다.')) return;
  socket.emit('targetReset');
};
$('btn-target-csv').onclick = () => socket.emit('targetResults', null, (rows) => {
  // P1: distance_m(측정 거리), engine(그 사람의 입력 엔진)을 뒤에 붙임
  // P4: moved(옆으로 1m 이동 후), tier, device 뒤에 붙임
  const head = ['t', 'id', 'src', 'success', 'distance_px', 'distance_cm', 'points', 'duration_ms', 'target_x', 'target_y', 'target_d_px', 'distance_m', 'engine', 'moved', 'tier', 'device'];
  const dev = (v) => (v == null ? '' : /[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v);
  const lines = rows.map((r) => [r.t, r.id, r.src ?? '', r.success ? 1 : 0, r.distancePx, r.distanceCm, r.points, r.durationMs, r.target.x, r.target.y, r.target.d, r.distanceM ?? '', r.engine ?? '', r.moved ? 1 : 0, r.tier ?? '', dev(r.deviceName)].join(','));
  const blob = new Blob([[head.join(','), ...lines].join('\n') + '\n'], { type: 'text/csv' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `targettest-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.csv` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// P4 AO: 옆으로 1m 이동 후 (P3-6). 켠 동안 시작한 시도는 표에서 따로 묶인다
$('target-moved').onchange = () => socket.emit('targetMoved', { on: $('target-moved').checked });

// 측정 거리(m): 이후 시작하는 시험 획에 기록된다 (P1)
$('target-distance').onchange = () => {
  const m = Number($('target-distance').value);
  socket.emit('targetDistance', { m }, (r) => { if (!r?.ok) alert('측정 거리는 0.1~100m 사이로 넣어 주세요'); });
};

// ── 입력 엔진 (P1): 서버 기본값. 새로 시작하는 참여부터 ──
$('engine-seg').onclick = (e) => {
  const b = e.target.closest('button[data-engine]');
  if (!b || b.classList.contains('on')) return;
  const eng = b.dataset.engine;
  const more = {
    cam: '\n\ncam(실험): 폰 뒷면 카메라로 벽의 표식을 읽습니다. 보정 단계가 없고, 카메라를 열 수 없는 폰은 자이로 → aim → 터치로 내려갑니다.',
    fused: '\n\nfused(강제): 자이로 + 카메라 융합. 카메라를 열 수 없는 폰은 자이로 → aim → 터치, 자이로가 안 되는 폰은 카메라 단독으로 내려갑니다.',
    auto: '\n\n자동: 폰마다 참여할 때 카메라 처리 속도와 자이로 센서를 확인해 T1 융합 · T2 카메라 · T3 자이로 · T4 터치 중에서 고릅니다.',
  }[eng] || '';
  if (!confirm(`기본 입력 엔진을 ${ENGINE_LABEL[eng] || eng}(으)로 바꿀까요?\n지금 그리는 관객은 그대로이고, 새로 시작하는 참여부터 적용됩니다.${more}`)) return;
  socket.emit('setEngine', { engine: eng }, (r) => {
    if (!r?.ok) alert(r?.reason === 'camMode' ? `${ENGINE_LABEL[eng] || eng}은(는) 카메라 표식이 auto일 때만 고를 수 있습니다` : '바꾸지 못했습니다');
  });
};
const ENGINE_LABEL = { auto: '자동 (등급 판단)', fused: 'fused (융합)' };
const NEEDS_CAM = ['cam', 'fused', 'auto'];
function renderEngine(engine, camMode) {
  document.querySelectorAll('#engine-seg button').forEach((b) => {
    const e = b.dataset.engine;
    b.classList.toggle('on', e === engine);
    if (NEEDS_CAM.includes(e)) b.disabled = camMode !== 'auto' && engine !== e;
    if (e === 'auto' || e === 'fused') b.hidden = camMode !== 'auto' && engine !== e; // off면 P2와 같은 버튼만
  });
  $('engine-note').textContent = engine
    ? `지금 기본값: ${ENGINE_LABEL[engine] || engine}${camMode !== 'auto' ? ' · cam은 카메라 표식 auto일 때만' : engine === 'auto' ? ' · 폰마다 T1 융합 · T2 카메라 · T3 자이로 · T4 터치' : ' · 강제 (등급 판단 안 함)'}`
    : '';
}

// ── 카메라 (P2): 표식 off/auto (settings.json에 남음), 보정 점 9개 (녹화 시험용, 저장 안 함) ──
$('cam-seg').onclick = (e) => {
  const b = e.target.closest('button[data-cam]');
  if (!b || b.classList.contains('on')) return;
  const msg = b.dataset.cam === 'auto'
    ? '카메라 표식을 auto로 바꿀까요?\n표시 화면 위·아래 띠에 표식이 뜨고(위 띠 로고는 숨김), 폰이 cam 엔진을 쓸 수 있습니다.'
    : '카메라 표식을 off로 바꿀까요?\n표식이 사라지고 cam 엔진은 쓸 수 없습니다 (기본 엔진이 cam이면 그 전 엔진으로, cam으로 그리는 폰은 자이로 → aim → 터치로).';
  if (!confirm(msg)) return;
  socket.emit('setCamMode', { camMode: b.dataset.cam }, (r) => { if (!r?.ok) alert('바꾸지 못했습니다'); });
};
let dotsOn = false;
$('btn-dots').onclick = () => socket.emit('setCalibDots', { on: !dotsOn });
function renderCam(camMode, dots) {
  document.querySelectorAll('#cam-seg button').forEach((b) => b.classList.toggle('on', b.dataset.cam === camMode));
  dotsOn = !!dots;
  $('btn-dots').textContent = dotsOn ? '보정 점 끄기' : '보정 점 켜기';
  $('btn-dots').classList.toggle('on', dotsOn);
  $('cam-note').textContent = `표식 ${camMode ?? '–'} · 보정 점 ${dotsOn ? '켜짐 (그림 영역 10/50/90% 9개)' : '꺼짐'}`;
}

// ── 운영자 설정 저장 (P2): 값마다 출처(파일/환경변수/기본값), 환경변수 값으로 되돌리기 ──
const SOURCE_LABEL = { file: '파일', env: '환경변수', default: '기본값' };
function renderSettings(st) {
  if (!st) return;
  const item = (label, s, unit = '') => `${label} <b>${esc(s.value)}${unit}</b> <small>(${SOURCE_LABEL[s.source] || s.source})</small>`;
  const saved = st.updatedAt ? ` · 마지막 저장 ${new Date(st.updatedAt).toLocaleString('ko-KR')}` : ' · 저장된 파일 없음';
  $('settings-note').innerHTML = `${item('엔진', st.aimEngine)} · ${item('측정 거리', st.targetDistanceM, 'm')} · ${item('카메라', st.camMode)}${saved}`;
  const anyFile = ['aimEngine', 'targetDistanceM', 'camMode'].some((k) => st[k].source === 'file');
  $('btn-settings-revert').disabled = !anyFile;
  $('btn-settings-revert').title = `되돌리면: 엔진 ${st.aimEngine.base} · 측정 거리 ${st.targetDistanceM.base}m · 카메라 ${st.camMode.base}`;
}
$('btn-settings-revert').onclick = () => {
  if (!confirm(`운영자가 바꾼 설정을 지우고 환경변수(없으면 기본값)로 되돌릴까요?\n${$('btn-settings-revert').title}\n엔진은 새로 시작하는 참여부터 적용됩니다.`)) return;
  socket.emit('revertSettings', null, (r) => { if (!r?.ok) alert('되돌리지 못했습니다'); });
};

// ── 공개 주소 (P4 AL-1): QR이 가리키는 주소 ──
const PUB_SOURCE = { env: '환경변수 PUBLIC_URL', admin: '운영자가 넣음', tunnel: '터널 (npm run dev:phone · tunnel)', request: '표시 화면을 연 주소를 따름' };
function renderPublicUrl(p) {
  if (!p) return;
  const extra = p.envOverride && p.saved ? ` · 저장한 값 ${esc(p.saved)}은(는) 환경변수 때문에 쓰이지 않음` : '';
  $('pub-note').innerHTML = `${p.url ? `<b>${esc(p.url)}</b> ` : ''}<small>(${PUB_SOURCE[p.source] || esc(p.source)})</small>${extra}`;
  $('btn-pub-clear').disabled = !p.saved;
}
const setPub = (url) => socket.emit('setPublicUrl', { url }, (r) => {
  if (!r?.ok) alert('주소 형식이 맞지 않습니다 (예: https://example.com)');
  else if (r.warning === 'env') alert('저장했지만 환경변수 PUBLIC_URL이 있어 QR은 그 주소를 그대로 가리킵니다.');
});
$('btn-pub-save').onclick = () => { const v = $('pub-url').value.trim(); if (v) setPub(v); };
$('btn-pub-clear').onclick = () => { if (confirm('넣어 둔 공개 주소를 지울까요? QR은 표시 화면을 연 주소를 따라갑니다.')) setPub(''); };

const SRC_LABEL = { aim: '겨누기 (aim)', gyro: '자이로 (gyro)', touch: '터치 (touch)', cam: '카메라 (cam)', fused: '융합 (fused)' };
function renderTarget(tg) {
  if (!tg) return;
  targetOn = tg.on;
  $('btn-target').textContent = tg.on ? '과녁 테스트 끝내기' : '과녁 테스트 시작';
  $('btn-target').classList.toggle('on', tg.on);
  $('target-note').textContent = tg.on
    ? `진행 중 · 과녁 지름 ${tg.d}px (투사면 가로 ${tg.physicalWidthM}m 기준 ${Math.round(tg.diameterM * 100)}cm) · 0.3초 이상 누른 획 = 시도 1회`
    : `꺼짐 · 투사면 가로 ${tg.physicalWidthM}m (PHYSICAL_WIDTH_M)`;
  const cells = (g) => `<td class="num">${g.attempts}</td><td class="num">${g.successes}</td>
    <td class="num">${g.rate == null ? '–' : `${Math.round(g.rate * 100)}%`}</td><td class="num">${g.avgCm ?? '–'}</td>`;
  const row = (label, g) => `<tr><td>${label}</td>${cells(g)}</tr>`;
  const s = tg.summary;
  // cam(P2)·fused(P3) 줄은 시도가 있을 때만 (카메라를 안 쓰면 P1과 같은 표)
  $('target-table').innerHTML = row(SRC_LABEL.aim, s.aim) + row(SRC_LABEL.gyro, s.gyro) + row(SRC_LABEL.touch, s.touch)
    + (s.cam?.attempts ? row(SRC_LABEL.cam, s.cam) : '') + (s.fused?.attempts ? row(SRC_LABEL.fused, s.fused) : '') + row('<strong>전체</strong>', s.all);
  $('target-compare').innerHTML = (s.byMethodDistance || []).map((g) => `<tr><td>${SRC_LABEL[g.src] || esc(g.src ?? '–')}</td>
    <td class="num">${g.distanceM ?? '–'}${g.moved ? ' <span class="tag">1m 이동 후</span>' : ''}</td>${cells(g)}</tr>`).join('') || '<tr><td colspan="6" class="muted">아직 시도가 없습니다</td></tr>';
  // 입력 중이 아닐 때만 서버 값으로 맞춘다
  if (tg.distanceM != null && document.activeElement !== $('target-distance')) $('target-distance').value = tg.distanceM;
  $('target-moved').checked = !!tg.moved;
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const { act, id } = b.dataset;
  if (act === 'delete' && confirm(`${short(id)} 관객의 선을 모두 지울까요? (고정된 선 포함)`)) {
    socket.emit('deleteUser', { clientId: id }, ({ deleted }) => alert(`선 ${deleted}개를 지웠습니다`));
  } else if (act === 'end' && confirm(`${short(id)} 관객의 참여를 끝내고 선을 고정할까요?`)) {
    socket.emit('endSession', { clientId: id });
  } else if (act === 'artist') {
    socket.emit('setArtist', { clientId: id, on: b.dataset.on === '1' });
  } else if (act === 'name') {
    socket.emit('setNameHidden', { clientId: id, on: b.dataset.on === '1' });
  }
});

function render(s) {
  const rec = s.mode === 'recovery';
  $('k-mode').textContent = rec ? '회복' : '기본';
  $('k-mode').className = 'v' + (rec ? ' mode-recovery' : '');
  $('k-l').textContent = s.brightness ? s.brightness.value.toFixed(1) : '–';
  $('k-active').textContent = `${s.participants.length} / ${s.maxActive}`;
  $('k-strokes').textContent = `${s.strokeCount.dry} · ${s.strokeCount.wet}`;
  // 지연 (P0-2): 손 → 서버는 지금 참여자 기준, 손 → 화면은 표시 화면 보고(5초마다) 기준
  $('k-lat-server').innerHTML = fmtLat(s.latency?.server);
  $('k-lat-display').innerHTML = fmtLat(s.latency?.display);
  // P3: 지금 참여자 등급 분포
  const tc = s.tiers || {};
  $('k-tiers').innerHTML = `${tc.T1 ?? 0} · ${tc.T2 ?? 0} · ${tc.T3 ?? 0} · ${tc.T4 ?? 0}${tc.none ? `<small>판단 전 ${tc.none}</small>` : ''}`;
  $('queue-info').textContent = `대기 ${s.queue.length}명`;
  $('chart-note').textContent = `5초마다 · 회복 진입 < ${s.thresholds.enter} · 복귀 ≥ ${s.thresholds.exit}`;

  // 3차 피드백: 관객이 적은 국적·이름. 알맞지 않은 이름은 '이름 숨기기' → 큰 화면에는 번호로
  const who = (p) => `${p.cc ? `<img src="/vendor/flags/${esc(p.cc.toLowerCase())}.svg" alt="${esc(p.cc)}" title="${esc(p.cc)}" width="21" height="14" style="vertical-align:-2px;border-radius:2px;box-shadow:0 0 0 1px rgba(0,0,0,.15)"> ` : ''}${p.name ? `<b>${esc(p.name)}</b>${p.nameHidden ? ' <span class="tag">이름 숨김</span>' : ''} ` : ''}<span class="muted">${p.no != null ? `No.${p.no} · ` : ''}${short(p.clientId)}</span>`;
  const nameBtn = (p) => (p.name ? `<button data-act="name" data-id="${p.clientId}" data-on="${p.nameHidden ? 0 : 1}">${p.nameHidden ? '이름 보이기' : '이름 숨기기'}</button>` : '');
  $('active').innerHTML = s.participants.map((p) => `<tr>
      <td><span class="sw" style="background:${p.color}"></span>${who(p)}
        ${p.artist ? '<span class="tag">작가</span>' : ''}${p.connected ? '' : '<span class="tag">연결 끊김</span>'}</td>
      <td class="num">${p.L} <span class="muted">(${p.modeAtJoin === 'recovery' ? '회복' : '기본'})</span></td>
      <td>${{ face: '얼굴', random: '임의', account: '계정', test: '테스트' }[p.source] || esc(p.source || '-')}</td>
      <td>${p.engine ? esc(p.engine) : '–'} <span class="muted">${p.qMean == null ? '' : `(${p.qMean})`}</span></td>
      <td>${p.tier ? esc(p.tier) : '–'}${p.aimState ? ` <span class="tag st-${esc(p.aimState.toLowerCase())}">${esc(p.aimState)}</span>` : ''}</td>
      <td class="num">${p.lockRatio == null ? '–' : `${Math.round(p.lockRatio * 100)}%`}</td>
      <td class="num">${fmtMs(p.remainingMs)}</td>
      <td class="num">${p.wetStrokes}</td>
      <td class="num">${p.latency ? `${p.latency.p50} / ${p.latency.p95}` : '–'}</td>
      <td>
        <button data-act="artist" data-id="${p.clientId}" data-on="${p.artist ? 0 : 1}">${p.artist ? '작가 해제' : '작가 지정'}</button>
        <button data-act="end" data-id="${p.clientId}">종료·고정</button>
        ${nameBtn(p)}
        <button data-act="delete" data-id="${p.clientId}" class="danger">선 삭제</button>
      </td></tr>`).join('') || '<tr><td colspan="10" class="muted">참여 중인 관객이 없습니다</td></tr>';

  $('recent').innerHTML = s.recent.map((r) => `<tr>
      <td><span class="sw" style="background:${r.color}"></span>${who(r)}</td>
      <td class="num">${r.strokeCount}</td>
      <td class="num">${new Date(r.lastSeen).toLocaleTimeString('ko-KR')}</td>
      <td>${nameBtn(r)} <button data-act="delete" data-id="${r.clientId}" class="danger" ${r.strokeCount ? '' : 'disabled'}>선 삭제</button></td>
    </tr>`).join('') || '<tr><td colspan="4" class="muted">아직 없습니다</td></tr>';

  drawChart(s.brightnessLog, s.thresholds);
  renderTarget(s.target);
  renderEngine(s.aimEngine, s.camMode);
  renderSettings(s.settings);
  renderCam(s.camMode, s.calibDots);
  renderPublicUrl(s.publicUrl);
  for (const fn of stateHooks) fn(s);
}

function drawChart(log, th) {
  const W = 600, H = 180, pad = 6;
  const y = (v) => H - pad - (v / 100) * (H - pad * 2);
  const n = Math.max(2, log.length);
  const x = (i) => pad + (i / (n - 1)) * (W - pad * 2);
  const bands = [];
  log.forEach((p, i) => {
    if (p.mode === 'recovery') bands.push(`<rect x="${x(i) - (W / n) / 2}" y="0" width="${W / n + 0.5}" height="${H}" fill="#f5c542" opacity=".18"/>`);
  });
  const line = log.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  $('chart').innerHTML = `${bands.join('')}
    <line x1="0" x2="${W}" y1="${y(th.exit)}" y2="${y(th.exit)}" stroke="#4f7cf7" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>
    <line x1="0" x2="${W}" y1="${y(th.enter)}" y2="${y(th.enter)}" stroke="#ec3a6d" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>
    <text x="4" y="${y(th.exit) - 4}" font-size="11" fill="#4f7cf7">${th.exit}</text>
    <text x="4" y="${y(th.enter) + 13}" font-size="11" fill="#ec3a6d">${th.enter}</text>
    ${log.length ? `<polyline points="${line}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>` : ''}`;
}

// 스냅샷 미리보기 (10초마다). 운영자 비밀번호를 key로 붙여야 받을 수 있다.
// P4 AR-2: 스냅샷이 없으면(404) 깨진 그림 대신 '표시 화면이 연결되면 나타나요'
$('preview').addEventListener('load', () => { $('preview').hidden = false; $('preview-empty').hidden = true; });
mountStrokePick(ctx, { img: $('preview'), overlay: $('pick-ov'), panel: $('pick-panel') }); // 개선안(2차): 특정 획만 골라 지우기
$('preview').onerror = () => { $('preview').hidden = true; $('preview-empty').hidden = false; };
const refreshPreview = () => {
  const key = sessionStorage.getItem('gyeopbit.admin');
  if (!key) return; // 아직 로그인 전
  $('preview').src = `/api/snapshot/latest.jpg?key=${encodeURIComponent(key)}&t=${Date.now()}`;
};
refreshPreview();
setInterval(refreshPreview, 10000);
