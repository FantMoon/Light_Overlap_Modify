// 운영자 화면 공용 도구 (P4): 탭, 글자 이스케이프, 내려받기, 복사.
export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** 파일로 내려받기 (CSV는 엑셀 한글을 위해 BOM) */
export function download(name, text, type = 'text/csv') {
  const body = type.startsWith('text/csv') ? '\uFEFF' + text : text;
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([body], { type })), download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export const stamp = () => new Date().toISOString().slice(0, 19).replace(/:/g, '');

/**
 * 글자를 클립보드에 복사. https·localhost가 아니면 clipboard API가 없으므로 예전 방식으로, 그것도 안 되면 false.
 * 어느 경우든 out(textarea)에 같은 글자를 보여 손으로도 복사할 수 있게 한다.
 */
export async function copyText(text, out = null) {
  if (out) { out.value = text; out.hidden = false; }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* 아래 */ }
  try {
    const ta = out || Object.assign(document.createElement('textarea'), { value: text });
    if (!out) document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    if (!out) ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** 탭: header의 button[data-tab] ↔ main[data-tab]. 주소 #탭이름으로 바로 열 수 있다 */
export function mountTabs(onShow = () => {}) {
  const buttons = [...document.querySelectorAll('#tabs button[data-tab]')];
  const show = (name) => {
    if (!buttons.some((b) => b.dataset.tab === name)) name = 'ops';
    buttons.forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    document.querySelectorAll('main[data-tab]').forEach((m) => { m.hidden = m.dataset.tab !== name; });
    onShow(name);
  };
  buttons.forEach((b) => { b.onclick = () => { history.replaceState(null, '', b.dataset.tab === 'ops' ? location.pathname : `#${b.dataset.tab}`); show(b.dataset.tab); }; });
  window.addEventListener('hashchange', () => show(location.hash.slice(1)));
  show(location.hash.slice(1) || 'ops');
  return { show };
}
