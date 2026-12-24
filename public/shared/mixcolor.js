// 개선안: 두 관객 색이 겹쳤을 때 캔버스에 생기는 색을 미리 계산 (브라우저 전용: mixbox를 /vendor에서 불러옴).
// 렌더러 paintO()의 한 겹 겹침(물감 섞기 → overlapcolor.js distinctMix)을 그대로 따라 한 값이다.
// 폰의 '겹치면 이런 색이 생겨요' 견본·새 색 알림, 표시 화면의 겹침 빛 색에 쓴다.
import mixbox from '/vendor/mixbox/mixbox.esm.js';
import { distinctMix } from './overlapcolor.js';

const hex = (rgb) => '#' + rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
const lum = (rgb) => rgb.reduce((a, v, i) => a + ((v / 255) ** 2.2) * [0.2126, 0.7152, 0.0722][i], 0);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** a 위에 b를 칠했을 때의 색 ('#rrggbb'). mixT는 렌더러 기본값과 같다 */
export function mixHex(a, b, { mixT = 0.5 } = {}) {
  try {
    const bRgb = mixbox.lerp(b, b, 0);
    const bright = smooth(0.55, 0.72, lum(bRgb));
    const t = mixT + (0.8 - mixT) * bright;
    const m = mixbox.lerp(a, b, t).map((v) => v / 255);
    return hex(distinctMix(mixbox.lerp(a, a, 0).map((v) => v / 255), bRgb.map((v) => v / 255), m, bright).map((v) => v * 255));
  } catch {
    return b;
  }
}
