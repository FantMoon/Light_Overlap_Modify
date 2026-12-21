// 개선안: 색상각(CIE LCh h, 도) → 부르기 쉬운 색 이름 (한·日·EN). 폰의 '나의 색' 화면·완료 요약에 쓴다.
// 이름은 사람이 기억하기 쉽게 붙인 것이고, 규칙(한 사람 한 색)과는 상관없다. DOM 없음 (Node 시험도 불러 씀).
export const HUE_NAMES = [
  // [시작 색상각, ko, ja, en]
  [0, '장미', '薔薇', 'Rose'],
  [20, '산호', '珊瑚', 'Coral'],
  [45, '살구', '杏', 'Apricot'],
  [70, '호박', '琥珀', 'Amber'],
  [95, '레몬', '檸檬', 'Lemon'],
  [115, '연두', '若葉', 'Sprout'],
  [140, '잎새', '若竹', 'Leaf'],
  [165, '민트', '薄荷', 'Mint'],
  [200, '물빛', '水色', 'Aqua'],
  [235, '하늘', '空色', 'Sky'],
  [265, '수국', '紫陽花', 'Hydrangea'],
  [295, '라벤더', '藤', 'Lavender'],
  [325, '모란', '牡丹', 'Peony'],
];
const COL = { ko: 1, ja: 2, en: 3 };

/** @param {number} hue 0~360 @param {'ko'|'ja'|'en'} lang */
export function colorName(hue, lang = 'en') {
  const h = ((Number(hue) % 360) + 360) % 360;
  let row = HUE_NAMES[0];
  for (const r of HUE_NAMES) if (h >= r[0]) row = r;
  return row[COL[lang] ?? 3];
}
