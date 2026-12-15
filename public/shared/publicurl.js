// 공개 주소(QR이 가리키는 주소) 검사 (P4 AL-3). 표시 화면·서버·시험이 함께 쓴다 (DOM 없음).
//
// 폰은 표시 화면의 QR로 들어온다. 그 주소가
//   - 이 PC 자신(localhost, 127.x, ::1)이면 폰에서 열 수 없다 → QR 자리에 큰 경고 ('block')
//   - http://(HTTPS 아님)이면 열리기는 해도 카메라·움직임 센서 권한이 막힌다 → 작은 경고 ('note')
//     (지시는 '사설 IP http'. 공인 도메인이어도 http면 같은 이유로 막히므로 http 전체에 띄운다)
//   - https://면 경고 없음

/** 이 PC 자신을 가리키는 호스트인가 (폰에서 열 수 없음) */
export function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0.0.0.0' || /^127(\.\d{1,3}){3}$/.test(h) || h === '::ffff:127.0.0.1';
}

/** 사설·링크 로컬 IPv4 (같은 와이파이 안에서만 열리는 주소) */
export function isPrivateIPv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(host || ''));
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/**
 * QR 주소 경고.
 * @param {string} url 공개 주소 (예: https://xxxx.trycloudflare.com)
 * @returns {null | { level: 'block' | 'note', kind: 'localhost' | 'insecure', host: string }} 주소를 읽을 수 없으면 null
 */
export function qrWarning(url) {
  let u;
  try {
    u = new URL(String(url || ''));
  } catch {
    return null;
  }
  const host = u.hostname;
  if (isLoopbackHost(host)) return { level: 'block', kind: 'localhost', host };
  if (u.protocol === 'http:') return { level: 'note', kind: 'insecure', host };
  return null;
}

/**
 * 폰이 여는 주소 (QR·포스터, P5 AX-2): 공개 주소 + '/' (+ ?openExternalBrowser=1).
 * openExternalBrowser=1: LINE에서 연 주소를 바깥 브라우저로 (LINE Developers 'Opening a URL in an external browser', LIFF 앱 제외)
 */
export function phoneJoinUrl(base, { openExternalBrowser = true } = {}) {
  const root = String(base || '').replace(/\/+$/, '') + '/';
  return openExternalBrowser ? `${root}?openExternalBrowser=1` : root;
}

/** 관리자가 넣는 공개 주소: http(s)://호스트[:포트][/경로], 300자 이하. 끝의 / 는 뗀다. 아니면 null */
export function normalizePublicUrl(url) {
  if (typeof url !== 'string') return null;
  const s = url.trim();
  if (!s || s.length > 300 || /\s/.test(s)) return null;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname || u.username || u.password || u.search || u.hash) return null;
  return `${u.protocol}//${u.host}${u.pathname}`.replace(/\/+$/, '');
}
