// 표시 화면(프로젝터)에서 관객이 읽는 글 (P5 AX-1, Q1 (가)).
//   기본 'ja' = 일본어 + 영어 (도쿄). 주소 ?lang=ko면 한국어 + 영어 (P4 글 그대로).
//   일본어는 초안 — docs/번역검토.md에서 검토. 운영자용 글(QR 경고·HUD·투사 보정)은 한국어 그대로 둔다.
// DOM 없음 (Node 시험이 불러 빠진 키를 센다).

export const DISPLAY_LANGS = ['ja', 'ko'];

export const DISPLAY_TEXT = {
  ko: {
    guideMain: 'QR로 접속해 함께 그려요',
    guideSub: 'Scan to paint together',
    slots: (a, max) => `지금 ${a} / ${max}명 그리는 중`,
    slotsQueue: (a, q) => `지금 ${a}명 그리는 중 · 대기 ${q}명`,
    qrAlt: '참여 QR 코드',
    // P5 AY-2 비상 스위치 '잠시 점검 중' (캔버스 위 반투명 안내)
    maintMain: '잠시 점검 중이에요',
    maintSub: 'Short maintenance — back in a moment',
  },
  ja: {
    guideMain: 'QRコードで参加して、いっしょに描こう',
    guideSub: 'Scan to paint together',
    slots: (a, max) => `描いている人 ${a} / ${max} · Painting ${a} / ${max}`,
    slotsQueue: (a, q) => `描いている人 ${a}・待ち ${q} · Painting ${a} · Waiting ${q}`,
    qrAlt: '参加用QRコード / QR code to join',
    maintMain: 'ただいま点検中です。まもなく再開します',
    maintSub: 'Short maintenance — back in a moment',
  },
};

/** 주소 ?lang= → 'ja' | 'ko' (그 밖은 'ja') */
export function displayLang(search = '') {
  const l = new URLSearchParams(search).get('lang');
  return DISPLAY_LANGS.includes(l) ? l : 'ja';
}
