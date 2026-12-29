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
    // 개선안: 대기 화면·오늘의 색·완료 서명·참여 인원
    concept: '빛을 잣는 방 · The Room that Spins Light', // 개선안: 전시 이름
    attractTag: '함께 겹쳐야 완성되는 캔버스',
    attractTagEn: 'A canvas woven only by overlapping',
    attractRule1: '① 얼굴로 나만의 색을 받아요 · Get your own color',
    attractRule2: '② 폰을 겨누거나 터치해 그려요 · Paint with your phone',
    attractRule3: '③ 다른 사람의 선과 겹치면 새 색이 태어나요 · Overlap to make new colors',
    attractScan: 'QR을 찍어 참여하세요 · Scan to join',
    paletteLabel: '오늘의 색 · Today\'s colors',
    visitors: (n) => `지금까지 ${n}명이 함께 그렸어요 · ${n} painters so far`,
    named: (n) => `${n}님`,
    signed: '의 선이 캔버스에 남았어요',
    signedWith: (n) => `· ${n}명과 겹쳤어요`,
  },
  ja: {
    guideMain: 'QRコードで参加して、いっしょに描こう',
    guideSub: 'Scan to paint together',
    slots: (a, max) => `描いている人 ${a} / ${max} · Painting ${a} / ${max}`,
    slotsQueue: (a, q) => `描いている人 ${a}・待ち ${q} · Painting ${a} · Waiting ${q}`,
    qrAlt: '参加用QRコード / QR code to join',
    maintMain: 'ただいま点検中です。まもなく再開します',
    maintSub: 'Short maintenance — back in a moment',
    concept: '光を紡ぐ部屋 · The Room that Spins Light',
    attractTag: '重ねてはじめて完成するキャンバス',
    attractTagEn: 'A canvas woven only by overlapping',
    attractRule1: '① 顔から自分だけの色を受け取る · Get your own color',
    attractRule2: '② スマホを向けて、またはタッチで描く · Paint with your phone',
    attractRule3: '③ ほかの人の線と重なると新しい色が生まれる · Overlap to make new colors',
    attractScan: 'QRコードを読み取って参加 · Scan to join',
    paletteLabel: '今日の色 · Today\'s colors',
    visitors: (n) => `これまで ${n} 人が描きました · ${n} painters so far`,
    named: (n) => `${n}さん`,
    signed: 'の線がキャンバスに残りました',
    signedWith: (n) => `· ${n} 人と重なりました`,
  },
};

/** 주소 ?lang= → 'ja' | 'ko' (그 밖은 'ja') */
export function displayLang(search = '') {
  const l = new URLSearchParams(search).get('lang');
  return DISPLAY_LANGS.includes(l) ? l : 'ja';
}
