// 운영자 '결정 보드' 탭 (P4 AP): 항목 × 엔진 판정, 기종 거르기, P4-3 권장 결정(참고용), 마크다운 복사.
// 판정은 public/shared/board.js (Node 시험과 같은 코드). 자료는 서버 'board' (과녁·측정 시험·참여 기록 파일).
import { $, esc, copyText } from './util.js';
import { buildBoard, boardMarkdown, VERDICT_LABEL, DECISION_LABEL, BOARD_NOTE, POSTURE_LABEL } from '/shared/board.js';

const PROJECTOR_KEY = 'gyeopbit.board.projector'; // 프로젝터 확인(P4-2)은 이 브라우저에만 남는다 (보드는 참고용)

/** @param {{ socket: any, onSocket: (fn: (socket) => void) => void }} ctx */
export function mountBoard(ctx) {
  let data = null;
  let board = null;
  let visible = false;
  $('bd-projector').value = localStorage.getItem(PROJECTOR_KEY) || '';

  function render() {
    if (!data) return;
    const device = $('bd-device').value;
    const projector = $('bd-projector').value || null;
    board = buildBoard({ ...data, device, projector });
    $('bd-device').innerHTML = `<option value="">전체 (${board.devices.length})</option>${board.devices.map((n) => `<option ${n === device ? 'selected' : ''}>${esc(n)}</option>`).join('')}`;
    // P5 AT-2: 열 = 엔진, gyro는 쥐는 자세로 나눔 (gyro·top 윗변 / gyro·back 사진 자세 / gyro·? 자세 기록 없음)
    const engines = board.columns.map((c) => c.key);
    $('bd-head').innerHTML = `<th>계획</th><th>항목</th><th>통과 기준</th>${board.columns.map((c) => `<th${c.posture ? ` title="${esc(POSTURE_LABEL[c.posture])}"` : ''}>${esc(c.key)}${c.posture ? `<br><small class="muted">${esc(POSTURE_LABEL[c.posture])}</small>` : ''}</th>`).join('')}`;
    const many = !device && board.devices.length > 1;
    $('bd-table').innerHTML = board.items.map((it) => `<tr>
      <td>${esc(it.plan)}</td>
      <td>${esc(it.label)}${it.note ? `<br><small class="muted">${esc(it.note)}</small>` : ''}</td>
      <td>${esc(it.rule)}</td>
      ${engines.map((e) => {
        const x = it.cells[e];
        const devs = many && x.devices.pass + x.devices.fail > 1 ? ` · 기종 ${x.devices.pass}/${x.devices.pass + x.devices.fail} 통과` : '';
        const who = many && x.verdict === 'fail' && x.device ? ` · ${esc(x.device)}` : '';
        return `<td class="bd-cell"><span class="v v-${x.verdict}">${VERDICT_LABEL[x.verdict]}</span>${x.text ? `<div>${esc(x.text)}</div>` : ''}${x.n ? `<small class="muted">n=${x.n}${devs}${who}</small>` : ''}</td>`;
      }).join('')}
    </tr>`).join('');
    const s = board.stillVsCam;
    $('bd-still').innerHTML = s
      ? `정지 떨림 fused ÷ cam: ${s.fused}px ÷ ${s.cam}px = <b>${s.pct}%</b> (P3 합성 기준 ≤ ${s.limitPct}%, 참고 · 알고리즘은 그대로)${s.sameDevice ? '' : ' · 서로 다른 기종 값이니 기종을 골라 보세요'}`
      : '정지 떨림 fused ÷ cam: fused와 cam 정지 떨림 기록이 둘 다 있어야 나옵니다 (P3 합성 기준 ≤ 50%, 참고)';
    const p = board.p43;
    $('bd-p43').innerHTML = `
      <div class="p43-note">${esc(BOARD_NOTE)}</div>
      <div class="p43-title">P4-3 권장: <b>${p.decision ? esc(DECISION_LABEL[p.decision]) : '아직 권장할 수 없음'}</b> <small class="muted">(${esc(p.engine)} 기준${device ? ` · ${esc(device)}만` : ' · 전체 기종'})</small></div>
      <div>이유: ${esc(p.reasons.join(', ') || '–')}</div>
      ${p.fallback ? `<div>끌 때 근거 (${esc(p.fallback.column)}, P1-7): ${p.fallback.rows.map((x) => `${esc(x.name)} <span class="v v-${x.verdict}">${VERDICT_LABEL[x.verdict]}</span>`).join(' · ')}</div>` : ''}
      ${p.missing.length ? `<div class="muted">데이터 부족: ${esc(p.missing.join(', '))}</div>` : ''}
      ${p.uncovered ? `<div class="muted">주의: ${esc(p.uncovered)}</div>` : ''}
      <table class="p43-table"><thead><tr><th>결과 (계획서 P4-3)</th><th>결정</th></tr></thead><tbody>
        <tr class="${p.decision === 'auto' ? 'on' : ''}"><td>P3-6 모두 통과 + 프로젝터 확인 통과</td><td>camMode: auto</td></tr>
        <tr class="${p.decision === 'standby' ? 'on' : ''}"><td>과녁·10분 시험은 통과, 가림이나 일부 기종 미달</td><td>auto로 가되 운영자가 현장에서 끌 수 있게 대기</td></tr>
        <tr class="${p.decision === 'off' ? 'on' : ''}"><td>과녁 시험 미달 또는 프로젝터 미달</td><td>camMode: off (윗변 자세 자이로 gyro·top으로 진행)</td></tr>
      </tbody></table>`;
    $('bd-note').textContent = `과녁 ${data.targets.length} · 측정 시험 ${data.measures.length} · 참여 기록 ${data.sessions.length}`
      + (board.unknownPosture ? ` · gyro 자세 기록 없음 ${board.unknownPosture}건 (P5 전 기록, gyro·? 열 — 판정 근거로 쓰지 않음)` : '');
  }

  const load = () => ctx.socket?.connected && ctx.socket.emit('board', null, (r) => { if (r?.ok) { data = r; render(); } });
  ctx.onSocket((socket) => {
    socket.on('connect', () => { if (visible) load(); });
    socket.on('measure', () => { if (visible) load(); }); // 측정 시험이 끝나면 바로 반영
  });
  $('bd-device').onchange = render;
  $('bd-projector').onchange = () => { localStorage.setItem(PROJECTOR_KEY, $('bd-projector').value); render(); };
  $('bd-refresh').onclick = load;
  $('bd-copy').onclick = async () => {
    if (!board) return;
    const proj = $('bd-projector').value || null;
    const md = boardMarkdown(board, { date: new Date().toLocaleString('ko-KR'), projector: proj });
    const ok = await copyText(md, $('bd-out'));
    $('bd-copied').textContent = ok ? '마크다운을 복사했습니다' : '복사가 막혀 아래 글자를 직접 복사하세요';
  };
  return {
    load,
    /** 탭이 보일 때만 자료를 받는다 */
    shown(on) { visible = on; if (on) load(); },
    get board() { return board; },
  };
}
