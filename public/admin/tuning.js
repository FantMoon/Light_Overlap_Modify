// 운영자 '고급 설정' (P4 AQ, 운영 탭의 접힘 패널): 실기기에서 다시 볼 값을 서버를 끄지 않고 바꾼다.
// 값마다 허용 범위(서버 server/tuning.js가 다시 확인), '기본값으로', 바꾼 값은 data/settings.json, 이력은 data/settings-history.jsonl.
// 폰 값은 새로 시작하는 참여부터 (그리는 중인 사람은 그대로). 설정 내보내기(JSON)·불러오기.
import { $, esc, download, stamp } from './util.js';

const APPLIES = { phone: '다음 참여부터', server: '바로', display: '바로' };
const ERROR = { 'unknown-key': '모르는 항목', 'bad-type': '값 형식이 틀림', 'out-of-range': '범위 밖', 'save-failed': '저장 실패' };
const fmt = (v) => (typeof v === 'boolean' ? (v ? '켬' : '끔') : String(v));

/** @param {{ socket: any, onState: (fn: (s) => void) => void }} ctx */
export function mountTuning(ctx) {
  let items = [];
  let version = 0;
  const rowMsg = new Map(); // key → 메시지 (거절 이유)

  function inputOf(it) {
    const id = `tu-${it.key}`;
    if (it.type === 'bool') return `<input type="checkbox" id="${esc(id)}" data-key="${esc(it.key)}" ${it.value ? 'checked' : ''}>`;
    if (it.type === 'enum') return `<select id="${esc(id)}" data-key="${esc(it.key)}">${it.options.map((o) => `<option ${o === it.value ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
    return `<input type="number" id="${esc(id)}" data-key="${esc(it.key)}" value="${esc(it.value)}" min="${it.min}" max="${it.max}" step="${it.step ?? 'any'}">`;
  }
  const rangeOf = (it) => (it.type === 'number' ? `${it.min}~${it.max}` : it.type === 'enum' ? it.options.join('·') : '켬·끔');

  function render() {
    // 입력 중인 칸은 다시 그리지 않는다 (치던 값이 지워지지 않게)
    const active = document.activeElement?.closest?.('#tu-table') ? document.activeElement.dataset.key : null;
    if (active) return;
    const changed = items.filter((x) => x.changed).length;
    $('tu-summary').textContent = `고급 설정 (실행 중 조정) · 바꾼 값 ${changed}개${version ? ` · 판 ${version}` : ''}`;
    let group = '';
    $('tu-table').innerHTML = items.map((it) => {
      const head = it.group !== group ? `<tr><th colspan="6" class="tu-group">${esc((group = it.group))}</th></tr>` : '';
      const msg = rowMsg.get(it.key);
      return `${head}<tr class="${it.changed ? 'tu-changed' : ''}">
        <td>${esc(it.label)}${it.note ? `<br><small class="muted">${esc(it.note)}</small>` : ''}<br><small class="muted"><code>${esc(it.key)}</code></small></td>
        <td>${inputOf(it)} <span class="muted">${esc(it.unit ?? '')}</span>${msg ? `<div class="tu-err">${esc(msg)}</div>` : ''}</td>
        <td class="num muted">${esc(rangeOf(it))}</td>
        <td class="num">${esc(fmt(it.default))}</td>
        <td class="muted">${APPLIES[it.applies] ?? ''}</td>
        <td><button data-reset="${esc(it.key)}" ${it.changed ? '' : 'disabled'}>기본값으로</button></td>
      </tr>`;
    }).join('');
    $('tu-reset-all').disabled = !changed;
  }
  const take = (r) => { if (r?.items) { items = r.items; version = r.version ?? version; } };

  ctx.onState((s) => {
    if (!s.tuning) return;
    items = s.tuning.items;
    version = s.tuning.version;
    render();
  });

  $('tu-table').onchange = (e) => {
    const el = e.target;
    const key = el?.dataset?.key;
    if (!key) return;
    const it = items.find((x) => x.key === key);
    const value = it.type === 'bool' ? el.checked : el.value;
    ctx.socket.emit('tuningSet', { key, value }, (r) => {
      if (r?.ok) rowMsg.delete(key);
      else rowMsg.set(key, `${ERROR[r?.error] ?? '바꾸지 못함'}${r?.range ? ` (${r.range})` : ''} — 그대로 둠`);
      take(r);
      el.blur();
      render();
    });
  };
  $('tu-table').onclick = (e) => {
    const key = e.target.closest('button[data-reset]')?.dataset.reset;
    if (!key) return;
    ctx.socket.emit('tuningReset', { key }, (r) => { rowMsg.delete(key); take(r); render(); });
  };
  $('tu-reset-all').onclick = () => {
    if (!confirm('바꾼 고급 설정을 모두 기본값(config.js·환경변수)으로 되돌릴까요?\n폰 값은 새로 시작하는 참여부터 적용됩니다.')) return;
    ctx.socket.emit('tuningReset', {}, (r) => { rowMsg.clear(); take(r); render(); });
  };
  $('tu-export').onclick = () => ctx.socket.emit('settingsExport', null, (r) => {
    if (r?.ok) download(`gyeopbit-settings-${stamp()}.json`, JSON.stringify(r.json, null, 2) + '\n', 'application/json');
  });
  $('tu-import').onclick = () => $('tu-file').click();
  $('tu-file').onchange = async () => {
    const file = $('tu-file').files?.[0];
    $('tu-file').value = '';
    if (!file) return;
    const text = await file.text();
    if (!confirm(`${file.name}의 설정으로 바꿀까요?\n엔진·측정 거리·카메라 모드와 고급 설정 전체가 그 파일대로 바뀝니다 (파일에 없는 고급 설정은 기본값).`)) return;
    ctx.socket.emit('settingsImport', { json: text }, (r) => {
      $('tu-msg').textContent = r?.ok
        ? `불러왔습니다 · 바뀐 것 ${r.changes.length ? r.changes.join(', ') : '없음'}`
        : `불러오지 못했습니다 (아무것도 바꾸지 않음): ${(r?.errors || ['?']).join(' / ')}`;
    });
  };
  // P5 AW: 투사 보정 내보내기·불러오기 (불러오면 열린 표시 화면이 그 값으로 새로고침)
  const warpText = (w) => (w?.corners ? `저장됨 (${w.viewport ? `${w.viewport.w}×${w.viewport.h} 화면` : '화면 크기 모름'}, ${w.at ? new Date(w.at).toLocaleString() : ''})` : '저장된 값 없음 (표시 화면에서 C 키로 맞추면 자동 저장)');
  const showWarp = () => ctx.socket.emit('warp:get', null, (r) => { $('warp-msg').textContent = warpText(r?.warp); });
  ctx.onSocket((sock) => sock.on('connect', showWarp)); // 소켓은 로그인 뒤에 생긴다
  $('warp-export').onclick = () => ctx.socket.emit('warp:get', null, (r) => {
    if (!r?.warp?.corners) { $('warp-msg').textContent = '내보낼 투사 보정 값이 없습니다'; return; }
    download(`gyeopbit-warp-${stamp()}.json`, JSON.stringify({ kind: 'gyeopbit-warp', v: 1, exportedAt: new Date().toISOString(), warp: r.warp }, null, 2) + '\n', 'application/json');
  });
  $('warp-import').onclick = () => $('warp-file').click();
  $('warp-file').onchange = async () => {
    const file = $('warp-file').files?.[0];
    $('warp-file').value = '';
    if (!file) return;
    let obj;
    try { obj = JSON.parse(await file.text()); } catch { $('warp-msg').textContent = 'JSON 파일이 아닙니다'; return; }
    if (!confirm(`${file.name}의 투사 보정으로 바꿀까요?\n열린 표시 화면이 새로고침됩니다 (그림은 그대로).`)) return;
    ctx.socket.emit('warp:import', obj, (r) => {
      $('warp-msg').textContent = r?.ok ? `불러왔습니다${r.changed ? '' : ' (같은 값)'} · ${warpText(r.warp)}` : `불러오지 못했습니다 (${r?.error ?? '?'})`;
    });
  };
  $('tu-history-btn').onclick = () => ctx.socket.emit('settingsHistory', null, (r) => {
    const list = r?.list || [];
    $('tu-history').hidden = false;
    $('tu-history').innerHTML = list.length
      ? `<table><thead><tr><th>시각</th><th>항목</th><th>이전</th><th>새 값</th><th>누가</th></tr></thead><tbody>${list.slice(0, 30).map((h) => `<tr>
          <td class="num">${esc(new Date(h.t).toLocaleString('ko-KR'))}</td><td><code>${esc(h.key)}</code></td>
          <td class="num">${esc(JSON.stringify(h.old))}</td><td class="num">${esc(JSON.stringify(h.new))}</td><td>${esc(h.by)}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">아직 바꾼 적이 없습니다</p>';
  });
  return { get items() { return items; } };
}
