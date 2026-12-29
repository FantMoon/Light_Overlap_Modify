// 국적 · 지역 목록 (3차 피드백 '이름이랑 국적'). 유엔 회원국 + VA·PS·TW·HK·MO·XK·PR·GU = 201개.
// 이름은 코드에 넣지 않고 브라우저의 Intl.DisplayNames로 그 언어 이름을 얻는다 (한국어·일본어·영어 모두).
// 국기 그림은 우리 서버에서: public/vendor/flags/<코드>.svg (country-flag-icons, MIT. 모두 합쳐 117KB).
// 이모지 국기를 쓰지 않는 까닭: Windows Chrome(표시 화면 PC)은 국기 이모지를 'KR' 같은 글자로 보여 준다. DOM 없음.
export const COUNTRIES = (''
  + 'AD AE AF AG AL AM AO AR AT AU AZ BA BB BD BE BF BG BH BI BJ BN BO BR BS BT BW BY BZ '
  + 'CA CD CF CG CH CI CL CM CN CO CR CU CV CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI '
  + 'FJ FM FR GA GB GD GE GH GM GN GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IN IQ IR IS '
  + 'IT JM JO JP KE KG KH KI KM KN KP KR KW KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD '
  + 'ME MG MH MK ML MM MN MO MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NR NZ OM PA PE '
  + 'PG PH PK PL PR PS PT PW PY QA RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS '
  + 'ST SV SY SZ TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VN VU WS '
  + 'XK YE ZA ZM ZW '
).trim().split(' ');
const SET = new Set(COUNTRIES);

/** 폰 첫 줄에 단추로 보일 나라 (도쿄 전시 관객이 많을 순). 보는 언어의 나라가 맨 앞 */
export const COMMON = ['JP', 'KR', 'CN', 'TW', 'HK', 'VN', 'TH', 'US'];
export const commonFor = (lang) => (lang === 'ko' ? ['KR', ...COMMON.filter((c) => c !== 'KR')] : COMMON);

/** 목록에 있는 나라 코드면 대문자 두 글자, 아니면 null */
export function cleanCountry(v) {
  const c = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return SET.has(c) ? c : null;
}
export const flagUrl = (cc) => `/vendor/flags/${cc.toLowerCase()}.svg`;

/** 그 언어의 나라 이름 (모르는 브라우저면 코드 그대로) */
export function countryNamer(lang) {
  let dn = null;
  try { dn = new Intl.DisplayNames([lang], { type: 'region', style: 'short' }); } catch { /* 코드로 */ }
  return (cc) => { try { return dn?.of(cc) || cc; } catch { return cc; } };
}
