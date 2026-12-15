// 운영자 '측정 시험' 탭 (P4 AO): 참여 중인 폰 하나를 골라 정지 떨림 · 흐름 · 10분 연속 · 가림을 잰다.
// 시험 동안 그 폰은 30회/초 고정 전송(0.5px 생략·하트비트 없음). 측정 거리는 '과녁 테스트'의 값을 쓴다.
// 기록은 data/measure/YYYY-MM-DD.jsonl (서버). 여기서는 목록·CSV·진행 상황만.
import { $, esc, download, stamp } from './util.js';
import { MEASURE_LABEL, measureText, measureStatus, minuteText, measuresCsv, HEAT_LABEL } from '/shared/measurefmt.js';

const HOWTO = {
  still: '참여자에게 표시 화면의 한 곳을 겨누고 10초 동안 가만히 있게 하세요 (그리기 버튼은 누르지 않아도 됩니다). 커서 위치의 RMS를 잽니다.',
  drift: '참여자에게 60초 동안 그리지 말고 같은 곳을 겨누고 있게 하세요. 처음 1초와 마지막 1초의 평균 위치 차이를 잽니다.',
  long: '참여자에게 10분 동안 자유롭게 그리게 하세요. 참여 시간(10분)보다 길어야 하므로 운영 탭에서 그 관객을 먼저 “작가 지정”하세요. 1분마다 카메라 처리 수치를 받습니다.',
  occlusion: '시작을 누른 뒤 사람들이 폰과 화면 사이를 지나가게 하고, 끝나면 “끝내기”를 누르세요. 그 구간의 조준 상태 비율을 잽니다 (융합 엔진일 때만 값이 있음).',
};
const ERROR = {
  busy: '이미 측정 중입니다. 끝내거나 버린 뒤 다시 시작하세요.',
  'no-participant': '그 관객은 지금 참여 중이 아닙니다.',
  'not-enough-time': '남은 참여 시간이 시험보다 짧습니다. 운영 탭에서 그 관객을 “작가 지정”한 뒤 다시 시작하세요.',
  'no-answer': '폰이 대답하지 않습니다. 폰 화면이 켜져 있고 연결돼 있는지 확인하세요.',
  'bad-kind': '알 수 없는 시험 종류입니다.',
  cancelled: '시작하기 전에 버렸습니다.',
};
// P5 AT-5: 배터리·발열 메모 저장 실패 이유
const NOTE_ERROR = {
  'bad-battery': '배터리는 0~100 사이 정수로 적어 주세요 (모르면 비워 두기).',
  'bad-heat': '발열은 없음·약간·뜨거움 중에서 고르세요.',
  'no-record': '그 기록을 서버에서 찾지 못했습니다.',
  'save-failed': '저장하지 못했습니다 (서버 디스크 확인).',
};
const fmtSec = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;

/** @param {{ socket: any, onSocket: (fn: (socket) => void) => void, onState: (fn: (s) => void) => void }} ctx */
export function mountMeasure(ctx) {
  let kind = 'still';
  let list = [];
  let running = null;
  let participants = [];
  let distanceM = null;

  function renderControls() {
    document.querySelectorAll('#ms-kind button').forEach((b) => {
      b.classList.toggle('on', b.dataset.kind === kind);
      b.disabled = !!running;
    });
    $('ms-howto').textContent = HOWTO[kind];
    $('ms-dist').textContent = distanceM == null ? '' : `측정 거리 ${distanceM}m (과녁 테스트에서 바꿈)`;
    const who = $('ms-who');
    const cur = who.value;
    who.innerHTML = participants.length
      ? participants.map((p) => `<option value="${esc(p.clientId)}" ${p.clientId === cur ? 'selected' : ''}>${esc(p.clientId.slice(0, 8))}${p.deviceName ? ` · ${esc(p.deviceName)}` : ''} · ${esc(p.engine ?? '?')}${p.tier ? ` ${esc(p.tier)}` : ''}${p.artist ? ' · 작가' : ''}</option>`).join('')
      : '<option value="">참여 중인 관객 없음</option>';
    who.disabled = !!running;
    $('ms-start').hidden = !!running;
    $('ms-start').disabled = !participants.length;
    $('ms-stop').hidden = !running;
    $('ms-cancel').hidden = !running;
    const live = $('ms-live');
    if (!running) { live.hidden = true; return; }
    live.hidden = false;
    const left = running.durationMs ? Math.max(0, running.durationMs - running.elapsedMs) : null;
    live.innerHTML = `<b>${esc(MEASURE_LABEL[running.kind])}</b> · ${esc(running.clientId.slice(0, 8))} · ${running.started
      ? `${fmtSec(running.elapsedMs)}${left == null ? ' (끝내기를 누를 때까지)' : ` · 남은 ${fmtSec(left)}`} · 표본 ${running.n}${running.live?.rmsPx != null ? ` · 지금 RMS ${running.live.rmsPx}px` : ''}`
      : '폰에 시험 시작을 알리는 중…'}`;
  }

  const filtered = () => {
    const f = $('ms-filter').value;
    return f ? list.filter((r) => (r.deviceName ?? '(이름 없음)') === f) : list;
  };
  function renderList() {
    const names = [...new Set(list.map((r) => r.deviceName ?? '(이름 없음)'))].sort();
    const cur = $('ms-filter').value;
    $('ms-filter').innerHTML = `<option value="">전체 (${list.length})</option>${names.map((n) => `<option ${n === cur ? 'selected' : ''}>${esc(n)}</option>`).join('')}`;
    $('ms-table').innerHTML = filtered().map((r) => {
      const st = measureStatus(r);
      const minutes = r.result?.minutes?.length
        ? `<details><summary class="muted">분당 ${r.result.minutes.length}줄</summary>${r.result.minutes.map((m) => esc(minuteText(m))).join('<br>')}</details>` : '';
      return `<tr>
        <td class="num">${esc(r.date ?? '')}</td>
        <td>${esc(MEASURE_LABEL[r.kind] ?? r.kind)}</td>
        <td>${esc(r.deviceName ?? '–')}</td>
        <td>${esc(r.engine ?? '?')} <span class="muted">${esc(r.tier ?? '')}</span></td>
        <td>${esc(r.posture ?? '–')}</td>
        <td class="num">${esc(r.distanceM ?? '–')}</td>
        <td>${esc(measureText(r))}${minutes}</td>
        <td class="num">${esc(r.result?.n ?? 0)} <span class="muted">${r.result?.hz == null ? '' : `${esc(r.result.hz)}Hz`}</span></td>
        <td class="num">${fmtSec(r.durationMs ?? 0)}</td>
        <td>${st === '완료' ? st : `<span class="tag">${esc(st)}</span>`}${r.kind === 'long' ? ` <button class="ms-note-open" data-id="${esc(r.id)}">배터리·발열</button>` : ''}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="10" class="muted">아직 없습니다</td></tr>';
  }

  // ── P5 AT-5: 10분 시험 배터리 %(시작·끝)·발열. 폰 Battery API 값이 있으면 미리 채운다 (iOS 사파리는 없음 → 운영자가 폰 설정에서 보고 적기) ──
  let noteId = null;
  let heat = null;
  const renderHeat = () => document.querySelectorAll('#ms-note-heat button').forEach((b) => b.classList.toggle('on', b.dataset.heat === heat));
  function openNote(id) {
    const r = list.find((x) => x.id === id);
    if (!r) return;
    noteId = id;
    const op = r.operator || {};
    const res = r.result || {};
    const pick = (a, b) => (a != null ? a : b != null ? b : '');
    $('ms-note-b0').value = pick(op.batteryStartPct, res.batteryStart);
    $('ms-note-b1').value = pick(op.batteryEndPct, res.batteryEnd);
    heat = op.heat ?? null;
    renderHeat();
    $('ms-note-who').textContent = `${r.date ?? ''} · ${r.deviceName ?? '(이름 없음)'} · ${r.engine ?? '?'}`;
    const api = res.batteryStart != null || res.batteryEnd != null;
    $('ms-note-hint').textContent = op.t
      ? `이미 적은 값입니다 (${new Date(op.t).toLocaleString('ko-KR')}). 고쳐서 다시 저장하면 마지막 것이 쓰입니다.`
      : api ? '폰이 알려 준 배터리 값(Battery API)으로 미리 채웠습니다. 맞는지 보고 저장하세요.'
        : '이 폰은 배터리 값을 알려 주지 않습니다 (iOS 사파리 등). 폰 설정 → 배터리에서 보고 적어 주세요.';
    $('ms-note').hidden = false;
  }
  $('ms-note-heat').onclick = (e) => {
    const b = e.target.closest('button[data-heat]');
    if (!b) return;
    heat = heat === b.dataset.heat ? null : b.dataset.heat;
    renderHeat();
  };
  $('ms-note-close').onclick = () => { $('ms-note').hidden = true; noteId = null; };
  $('ms-note-save').onclick = () => {
    if (!noteId) return;
    ctx.socket.emit('measureNote', { id: noteId, batteryStartPct: $('ms-note-b0').value, batteryEndPct: $('ms-note-b1').value, heat }, (r) => {
      if (!r?.ok) { $('ms-note-hint').textContent = NOTE_ERROR[r?.error] || `저장하지 못했습니다 (${r?.error ?? '?'})`; return; }
      $('ms-msg').textContent = `적었습니다: 배터리 ${r.record.operator.batteryStartPct ?? '–'}→${r.record.operator.batteryEndPct ?? '–'}% · 발열 ${HEAT_LABEL[r.record.operator.heat] ?? '–'}`;
      $('ms-note').hidden = true;
      noteId = null;
    });
  };
  $('ms-table').addEventListener('click', (e) => {
    const b = e.target.closest('button.ms-note-open');
    if (b) openNote(b.dataset.id);
  });

  const load = () => ctx.socket?.emit('measureList', null, (r) => { if (r?.ok) { list = r.list; renderList(); } });
  ctx.onSocket((socket) => {
    socket.on('connect', load);
    socket.on('measure', (rec) => {
      list.unshift(rec);
      renderList();
      if (rec?.kind === 'long') openNote(rec.id); // 10분 시험이 끝나면 바로 적을 칸을 연다
    });
    socket.on('measureNote', (rec) => {
      const i = list.findIndex((x) => x.id === rec?.id);
      if (i >= 0) { list[i] = rec; renderList(); }
    });
  });
  ctx.onState((s) => {
    running = s.measure?.running ?? null;
    participants = s.participants || [];
    distanceM = s.target?.distanceM ?? null;
    renderControls();
  });

  $('ms-kind').onclick = (e) => {
    const b = e.target.closest('button[data-kind]');
    if (!b || running) return;
    kind = b.dataset.kind;
    renderControls();
  };
  $('ms-start').onclick = () => {
    const clientId = $('ms-who').value;
    if (!clientId) return;
    $('ms-msg').textContent = '';
    ctx.socket.emit('measureStart', { kind, clientId }, (r) => {
      $('ms-msg').textContent = r?.ok ? '' : (ERROR[r?.error] || `시작하지 못했습니다 (${r?.error ?? '?'})`);
    });
  };
  $('ms-stop').onclick = () => ctx.socket.emit('measureStop', null, (r) => {
    $('ms-msg').textContent = r?.record ? `기록했습니다: ${measureText(r.record)}` : '';
  });
  $('ms-cancel').onclick = () => {
    if (!confirm('이 측정을 버릴까요? 기록하지 않습니다.')) return;
    ctx.socket.emit('measureCancel', null, () => { $('ms-msg').textContent = '버렸습니다 (기록 안 함)'; });
  };
  $('ms-filter').onchange = renderList;
  $('ms-refresh').onclick = load;
  $('ms-csv').onclick = () => { const rows = filtered(); if (rows.length) download(`measure-${stamp()}.csv`, measuresCsv(rows)); };
  renderControls();
  return { load, get list() { return list; } };
}
