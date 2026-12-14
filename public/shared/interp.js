// 표시 화면 커서 보간 (P1, DOM 없음 → node 테스트 가능).
//
// 폰은 커서를 최대 30Hz로 보내고 서버는 33ms마다 묶어서 보낸다. 받은 위치로 바로 옮기면 네트워크 흔들림만큼 끊겨 보이므로,
// 커서마다 최근 샘플 keep개({t, x, y}, t = 폰이 보낸 시각·서버 시계 기준)를 두고 'serverNow() − delay' 시각의 위치를 그린다.
//  - delay: 기본 delayMs. 평균 도착 간격 × gapFactor가 더 크면 그만큼 늘린다 (minDelayMs~maxDelayMs).
//  - 최신 샘플보다 뒤의 시각: 마지막 속도로 maxExtrapMs까지만 외삽한다. 그 뒤에는 그 자리에 머물지 않고
//    returnMs에 걸쳐 마지막 실제 샘플 위치로 부드럽게 되돌아온다 (P2 V-2: 폰이 멈췄을 때 커서가 앞으로 튀어 나간 채 남지 않게).
//  - 샘플 간격이 jumpGapMs를 넘으면 그 사이는 보간하지 않고 새 위치로 바로 옮긴다.
// 기본값은 server/config.js의 cursorInterp와 같다.

export const INTERP_DEFAULTS = { keep: 4, delayMs: 70, minDelayMs: 40, maxDelayMs: 120, gapFactor: 1.5, maxExtrapMs: 50, jumpGapMs: 300, returnMs: 80 };

const at = (s) => ({ x: s.x, y: s.y });

/**
 * 시각 T의 위치. samples는 t 오름차순.
 * @param {{t:number,x:number,y:number}[]} samples
 * @returns {{x:number,y:number}|null}
 */
export function sampleAt(samples, T, { maxExtrapMs = INTERP_DEFAULTS.maxExtrapMs, jumpGapMs = INTERP_DEFAULTS.jumpGapMs, returnMs = INTERP_DEFAULTS.returnMs } = {}) {
  const n = samples.length;
  if (!n) return null;
  const last = samples[n - 1];
  if (n === 1) return at(last);
  if (T >= last.t) {
    // 최신 샘플 뒤: 마지막 구간의 속도로 maxExtrapMs까지만 (끊긴 구간 뒤라면 외삽하지 않음).
    // 그 뒤 returnMs 동안 smoothstep으로 마지막 샘플 위치까지 되돌아오고, 그다음은 마지막 샘플에 머문다.
    const prev = samples[n - 2];
    const gap = last.t - prev.t;
    if (!(gap > 0) || gap > jumpGapMs) return at(last);
    const e = T - last.t;
    let k = Math.min(e, maxExtrapMs) / gap;
    if (e > maxExtrapMs) {
      const r = returnMs > 0 ? Math.min(1, (e - maxExtrapMs) / returnMs) : 1;
      k *= 1 - r * r * (3 - 2 * r);
    }
    if (k === 0) return at(last);
    return { x: last.x + (last.x - prev.x) * k, y: last.y + (last.y - prev.y) * k };
  }
  if (T <= samples[0].t) return at(samples[0]); // 가장 오래된 샘플보다 앞: 거꾸로 외삽하지 않음
  for (let i = n - 1; i > 0; i--) {
    const a = samples[i - 1], b = samples[i];
    if (T < a.t) continue;
    const gap = b.t - a.t;
    if (!(gap > 0) || gap > jumpGapMs) return at(b); // 끊김 뒤 새 위치: 바로 이동
    const k = (T - a.t) / gap;
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
  }
  return at(last);
}

/**
 * 커서 하나의 샘플 기록과 보간.
 * push(sample, arrival): sample.t = 보낸 시각, arrival = 받은 시각 (같은 시계, 없으면 sample.t). 평균 도착 간격 계산에 쓴다.
 */
export function createTrack(opts = {}) {
  const o = { ...INTERP_DEFAULTS, ...opts };
  let samples = [];
  let lastArrival = null;
  let avgGap = null; // 도착 간격 지수 평균 (jumpGapMs를 넘는 쉼은 빼고)

  return {
    push({ t, x, y }, arrival = t) {
      if (![t, x, y].every(Number.isFinite)) return false;
      const last = samples[samples.length - 1];
      if (last && t <= last.t) {
        if (t === last.t) { last.x = x; last.y = y; }
        return false; // 같은 샘플이거나 순서가 뒤바뀐 샘플 (유실 허용 전송이라 생길 수 있음)
      }
      if (lastArrival != null) {
        const g = arrival - lastArrival;
        if (g > 0 && g <= o.jumpGapMs) avgGap = avgGap == null ? g : avgGap + 0.2 * (g - avgGap);
      }
      lastArrival = arrival;
      samples.push({ t, x, y });
      if (samples.length > o.keep) samples = samples.slice(-o.keep);
      return true;
    },
    /** 지금 쓰는 지연 (ms) */
    delay() {
      const want = Math.max(o.delayMs, o.gapFactor * (avgGap ?? 0));
      return Math.min(o.maxDelayMs, Math.max(o.minDelayMs, want));
    },
    /** now(같은 시계) 기준으로 그릴 위치 */
    at(now) { return sampleAt(samples, now - this.delay(), o); },
    get samples() { return samples; },
    get avgGap() { return avgGap; },
    reset() { samples = []; lastArrival = null; avgGap = null; },
  };
}
