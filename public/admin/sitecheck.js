// 운영자 화면 P5 AY: '현장 점검' 탭 (AY-1), 위쪽 비상 스위치 (AY-2), '지금 백업' (AY-3).
// 판정은 서버가 shared/sitecheck.js로 하고 (같은 함수로 마크다운), 이 파일은 보여 주기·누르기만.
import { $, esc, copyText } from './util.js';
import { siteCheckMarkdown, overallStatus, SITE_CHECK_LABEL } from '/shared/sitecheck.js';

// 비상 스위치: 확인 창 1회. 관객 폰·표시 화면에 보이는 글은 docs/번역검토.md
export const SWITCHES = [
  { key: 'joinPaused', label: '새 참여 멈춤', on: '새 참여를 멈출까요?\n\n지금 그리는 사람과 이미 줄 선 사람은 그대로입니다. 새로 참여하려는 폰에는 \'잠시 참여를 멈췄어요. 곧 다시 열려요.\'가 보입니다.', off: '새 참여를 다시 받을까요?' },
  { key: 'touchOnly', label: '터치 전용', on: '모든 새 참여를 터치로 그리게 할까요?\n\n지금 그리는 사람은 그대로이고, 다음 참여부터 터치입니다. 끄면 원래 엔진으로 돌아갑니다.', off: '터치 전용을 끌까요? (새 참여부터 원래 엔진)' },
  { key: 'camOff', label: '카메라 끄기', on: '카메라를 끌까요? (camMode off)\n\n벽의 표식이 사라지고, 새 참여부터 자이로·간단 모드로 위치만 옮깁니다.', off: '카메라를 다시 켤까요? (camMode auto, 표식이 다시 보임)' },
  { key: 'maintenance', label: "표시 화면 '잠시 점검 중'", on: "표시 화면에 '잠시 점검 중' 안내를 띄울까요?\n\n캔버스는 그대로 보이고 위에 반투명 안내만 덮습니다.", off: "'잠시 점검 중' 안내를 내릴까요?" },
];

export function mountSiteCheck(ctx) {
  // ── 비상 스위치 ──
  const bar = $('emergency');
  bar.innerHTML = '<b>비상 스위치</b>' + SWITCHES.map((s) => `<button type="button" class="em" data-em="${s.key}" aria-pressed="false">${esc(s.label)}</button>`).join('') + '<span id="em-msg" class="muted"></span>';
  let em = {};
  for (const b of bar.querySelectorAll('button[data-em]')) {
    b.onclick = () => {
      const s = SWITCHES.find((x) => x.key === b.dataset.em);
      const next = !em[s.key];
      if (!confirm(next ? s.on : s.off)) return;
      b.disabled = true;
      ctx.socket.emit('emergency', { key: s.key, on: next }, (r) => {
        b.disabled = false;
        if (r?.emergency) renderEmergency(r.emergency);
        $('em-msg').textContent = r?.ok ? '' : `바꾸지 못함 (${r?.error || '응답 없음'})`;
      });
    };
  }
  // 경고 색은 비상 스위치로 켠 것만. 평소 설정으로 카메라가 off면 눌린 모양만 (띠가 늘 빨가면 정말 비상일 때 눈에 안 띈다)
  const alarm = (k) => (k === 'camOff' ? !!em.camOffBySwitch : !!em[k]);
  function renderEmergency(e) {
    em = e || {};
    let any = false;
    for (const b of bar.querySelectorAll('button[data-em]')) {
      const k = b.dataset.em, on = !!em[k], warn = alarm(k);
      any ||= warn;
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('on', warn);
      b.classList.toggle('plain', on && !warn);
      b.title = on && !warn && k === 'camOff' ? '평소 설정으로 카메라가 꺼져 있습니다 (camMode off). 누르면 카메라를 켭니다 (auto)' : '';
    }
    bar.classList.toggle('active', any);
  }

  // ── 지금 백업 (위쪽 버튼 + 점검 탭) ──
  const fmtBackup = (b) => {
    if (!b?.enabled) return '백업 꺼짐 (BACKUP_DIR 없음)';
    if (b.running) return '백업 중…';
    const last = b.lastOk ? new Date(b.lastOk).toLocaleString() : '아직 없음';
    return `마지막 백업 ${last}${b.lastError ? ` · ⚠ 실패: ${b.lastError}` : ''}`;
  };
  const backupNow = (btn) => {
    btn.disabled = true;
    ctx.socket.emit('backupNow', null, (r) => {
      btn.disabled = false;
      renderBackup(r?.backup);
      if (!r?.ok) alert(r?.error === 'disabled' ? 'BACKUP_DIR가 정해지지 않아 백업이 꺼져 있습니다 (config/tokyo.env에 BACKUP_DIR=…)' : `백업 실패: ${r?.error || '응답 없음'}`);
    });
  };
  $('btn-backup').onclick = () => backupNow($('btn-backup'));
  $('sc-backup').onclick = () => backupNow($('sc-backup'));
  function renderBackup(b) {
    $('btn-backup').title = fmtBackup(b);
    $('btn-backup').disabled = !b?.enabled || !!b?.running;
    $('sc-backup').disabled = !b?.enabled || !!b?.running;
    $('sc-backup-info').textContent = fmtBackup(b);
  }

  // ── 현장 점검 ──
  let last = null;
  function run() {
    $('sc-run').disabled = true;
    ctx.socket.emit('siteCheck', { now: Date.now(), offsetMin: -new Date().getTimezoneOffset() }, (r) => {
      $('sc-run').disabled = false;
      last = r;
      render(r);
    });
  }
  function render(r) {
    if (!r) return;
    const all = overallStatus(r.checks);
    $('sc-overall').className = `sc-badge sc-${all}`;
    $('sc-overall').textContent = `전체 ${SITE_CHECK_LABEL[all]}`;
    $('sc-at').textContent = `${r.at} 점검`;
    $('sc-table').innerHTML = r.checks.map((c) => `<tr class="sc-row sc-${c.status}" data-id="${c.id}"><td>${esc(c.title)}</td><td><span class="sc-badge sc-${c.status}">${SITE_CHECK_LABEL[c.status]}</span></td><td>${esc(c.detail)}</td></tr>`).join('');
  }
  $('sc-run').onclick = run;
  $('sc-copy').onclick = async () => {
    if (!last) return;
    const ok = await copyText(siteCheckMarkdown(last.checks, { at: last.at }), $('sc-out'));
    $('sc-copy').textContent = ok ? '복사했습니다' : '아래 글을 복사하세요';
    setTimeout(() => { $('sc-copy').textContent = '점검 결과 복사'; }, 2000);
  };

  ctx.onState((s) => {
    if (s.emergency) renderEmergency(s.emergency);
    if (s.backup) renderBackup(s.backup);
  });
  let timer = null, visible = false;
  ctx.onSocket((sock) => sock.on('connect', () => { if (visible) run(); })); // 주소 #sitecheck로 열었을 때
  return {
    /** 탭이 보이면 바로 점검하고 10초마다 다시 */
    shown(on) {
      visible = on;
      clearInterval(timer);
      if (!on) return;
      if (ctx.socket?.connected) run();
      timer = setInterval(() => ctx.socket?.connected && run(), 10000);
    },
    run,
  };
}
