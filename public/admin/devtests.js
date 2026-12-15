// 운영자 '기기 시험' 탭 (P4 AN): 폰 ?test=device 결과 표 (최신부터), CSV, docs/기기시험.md 형식 복사.
// 같은 기종 이름으로 다시 보낸 것은 날짜로 나뉜 새 줄이다 (덮어쓰지 않음).
import { $, esc, download, stamp, copyText } from './util.js';
import { uaSummary, sensorText, camText, tierText, markdownRow, markdownRowP3, devtestsCsv } from '/shared/devicetest.js';

/** @param {{ socket: any, onSocket: (fn: (socket) => void) => void }} ctx */
export function mountDevtests(ctx) {
  let list = [];
  const selected = new Set();

  const filtered = () => {
    const f = $('dt-filter').value;
    return f ? list.filter((r) => r.deviceName === f) : list;
  };
  const target = () => {
    const rows = filtered();
    const sel = rows.filter((r) => selected.has(r.id));
    return sel.length ? sel : rows;
  };

  function render() {
    const names = [...new Set(list.map((r) => r.deviceName))].sort();
    const cur = $('dt-filter').value;
    $('dt-filter').innerHTML = `<option value="">전체 (${list.length})</option>${names.map((n) => `<option ${n === cur ? 'selected' : ''}>${esc(n)}</option>`).join('')}`;
    const rows = filtered();
    $('dt-note').textContent = `${rows.length}건${selected.size ? ` · 고른 줄 ${selected.size}` : ''} · 복사·CSV는 고른 줄(없으면 보이는 줄 전부)`;
    $('dt-table').innerHTML = rows.map((r) => {
      const c = r.cam;
      const camOk = r.camMode === 'auto' && c?.opened;
      return `<tr>
        <td><input type="checkbox" data-dt="${esc(r.id)}" ${selected.has(r.id) ? 'checked' : ''}></td>
        <td class="num">${esc(r.date)}</td>
        <td>${esc(r.deviceName)}</td>
        <td>${esc(uaSummary(r.ua).label)}</td>
        <td title="${esc(tierText(r))}">${esc(r.tier?.tier ?? '?')} <span class="muted">${esc(r.tier?.engine ?? '')}</span></td>
        <td class="num">${esc(sensorText(r.sensor))}</td>
        <td>${esc(camText(r))}</td>
        <td class="num">${camOk ? esc(c.msP90 ?? '?') : '–'}</td>
        <td class="num">${camOk ? `${esc(c.procStart ?? '?')}${c.procEnd !== c.procStart ? `→${esc(c.procEnd)}` : ''}${c.procAuto ? ' <span class="muted">자동</span>' : ''}` : '–'}</td>
        <td class="num">${camOk ? (c.markersSeen ? `${Math.round(c.okRatio * 100)}%` : '<span class="muted">표식 안 보임</span>') : '–'}</td>
        <td>${camOk ? esc(c.lagSource ?? '?') : '–'}</td>
        <td class="num">${r.clock?.synced ? `${esc(r.clock.offsetMs)} / ${esc(r.clock.rttMs)}` : '?'}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="12" class="muted">아직 없습니다. 폰에서 주소 끝에 ?test=device를 붙여 여세요.</td></tr>';
  }

  const load = () => ctx.socket?.emit('devtests', null, (r) => { if (r?.ok) { list = r.list; render(); } });
  ctx.onSocket((socket) => {
    socket.on('connect', load);
    socket.on('devtest', (rec) => { list.unshift(rec); render(); });
  });

  $('dt-filter').onchange = () => { selected.clear(); render(); };
  $('dt-refresh').onclick = load;
  $('dt-table').onchange = (e) => {
    const id = e.target?.dataset?.dt;
    if (!id) return;
    if (e.target.checked) selected.add(id); else selected.delete(id);
    render();
  };
  $('dt-all').onchange = (e) => {
    selected.clear();
    if (e.target.checked) filtered().forEach((r) => selected.add(r.id));
    render();
  };
  const copy = async (fn, what) => {
    const rows = target();
    if (!rows.length) return;
    const ok = await copyText(rows.map(fn).join('\n'), $('dt-out'));
    $('dt-copied').textContent = `${what} ${rows.length}줄${ok ? '을 복사했습니다' : ' (복사가 막혀 아래 글자를 직접 복사하세요)'} · 시험에서 재지 않는 칸은 ?`;
  };
  $('dt-copy').onclick = () => copy(markdownRow, '기기시험.md 결과 표');
  $('dt-copy-p3').onclick = () => copy(markdownRowP3, 'P3 융합 결과 표');
  $('dt-csv').onclick = () => { const rows = target(); if (rows.length) download(`devicetests-${stamp()}.csv`, devtestsCsv(rows)); };
  return { load, get list() { return list; } };
}
