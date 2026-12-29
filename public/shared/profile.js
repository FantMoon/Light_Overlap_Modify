// 관객이 적은 이름 (3차 피드백 '그림을 그린 게 누구인지'). 폰은 적을 때, 서버는 받을 때 같은 규칙으로 다듬는다. DOM 없음.
//   한 줄 글자만, NAME_MAX자까지. 제어 문자·보이지 않는 글자·글 방향을 바꾸는 글자는 뺀다 (큰 화면 배치가 깨지지 않게).
//   화면에는 늘 textContent로 넣는다 (HTML로 읽히지 않게).
import { cleanCountry } from './countries.js';

export const NAME_MAX = 16;

/** 이름을 다듬는다. 남는 글자가 없으면 null */
export function cleanName(v) {
  if (typeof v !== 'string') return null;
  const s = v.slice(0, 200).normalize('NFC')
    .replace(/[\p{Cc}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0]/g, '')
    .replace(/(\p{M}{3})\p{M}+/gu, '$1') // 글자 위아래로 길게 쌓는 기호
    .replace(/\s+/g, ' ').trim();
  const cut = [...s].slice(0, NAME_MAX).join('').trim();
  return /[\p{L}\p{N}\p{S}\p{P}]/u.test(cut) ? cut : null;
}

/** { name, country } → { name, cc } (각각 없거나 맞지 않으면 null) */
export const cleanProfile = (p) => ({ name: cleanName(p?.name), cc: cleanCountry(p?.country) });
