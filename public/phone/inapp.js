// 앱 안 브라우저 (P5 AX-2): 카메라·동작 센서가 막히는 경우가 많아 바깥 브라우저로 열게 한다.
// 화면 없는 순수 함수만 둔다 (Node 시험: test/p5-ax.test.js).
//
// LINE: 주소에 openExternalBrowser=1을 붙이면 바깥 브라우저로 연다.
//   LINE Developers 'Use LINE features with the LINE URL scheme' → 'Opening a URL in an external browser'
//   (https://developers.line.biz/en/docs/messaging-api/using-line-url-scheme/#opening-url-in-external-browser):
//   iOS·Android LINE에서 'LINE 앱에서 연 모든 URL'에 적용 (LIFF 앱은 안 됨). LINE QR 리더가 따로 적혀 있지는 않다 → 실기기 확인.
// 카카오톡: kakaotalk://web/openExternal?url=… (P4 그대로)
// 인스타그램·페이스북 등: 안드로이드는 크롬 intent, iOS는 막는 방법이 없어 주소 복사 + 'Safari·Chrome으로 열기' 안내

/** 'line' | 'kakao' | 'instagram' | 'facebook' | 'naver' | 'other' | null(앱 안 아님) */
export function inAppKind(ua = '') {
  if (/\bLine\//i.test(ua)) return 'line';
  if (/KAKAOTALK/i.test(ua)) return 'kakao';
  if (/Instagram/i.test(ua)) return 'instagram';
  if (/FBAN|FBAV|FB_IAB/i.test(ua)) return 'facebook';
  if (/NAVER\(inapp/i.test(ua)) return 'naver';
  if (/everytimeApp|DaumApps/i.test(ua)) return 'other';
  return null;
}

/** 주소에 openExternalBrowser=1 (이미 있으면 그대로) */
export function withExternalBrowser(href) {
  try {
    const u = new URL(href);
    u.searchParams.set('openExternalBrowser', '1');
    return u.href;
  } catch {
    return href;
  }
}

/**
 * '바깥 브라우저로 열기'를 누르면 갈 주소. null이면 옮길 방법이 없음 → 주소 복사.
 * @param {string} href 지금 주소
 * @param {string} ua
 */
export function externalOpenUrl(href, ua = '') {
  const kind = inAppKind(ua);
  if (!kind) return null;
  if (kind === 'line') return withExternalBrowser(href);
  if (kind === 'kakao') return 'kakaotalk://web/openExternal?url=' + encodeURIComponent(href);
  if (/Android/i.test(ua)) return `intent://${href.replace(/^https?:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;end`;
  return null;
}
