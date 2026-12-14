// 지연 시간 기록: 최근 size개만 남기는 링 버퍼와 백분위수.
// 서버(손 → 서버)와 표시 화면(손 → 화면)이 같은 방식으로 계산하도록 함께 쓴다.

/** 최근 size개 값만 남기는 링 버퍼 */
export function createRing(size) {
  const buf = new Array(size);
  let next = 0, count = 0;
  return {
    push(v) {
      buf[next] = v;
      next = (next + 1) % size;
      if (count < size) count++;
    },
    values: () => (count < size ? buf.slice(0, count) : buf.slice(next).concat(buf.slice(0, next))),
    get length() { return count; },
    clear() { next = count = 0; },
  };
}

/** 정렬된 배열의 p 백분위수 (가장 가까운 순위 방식: 값은 항상 실제 측정값 중 하나) */
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

/** 값 목록 → { p50, p95, n } (ms, 정수). 값이 없으면 null */
export function summarize(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return { p50: Math.round(percentile(s, 0.5)), p95: Math.round(percentile(s, 0.95)), n: s.length };
}
