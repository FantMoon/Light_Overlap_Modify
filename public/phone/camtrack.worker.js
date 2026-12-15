// 카메라 추적 워커 (P2 Y): 메인 스레드가 줄인 RGBA 프레임 버퍼를 넘기면(transfer, 복사 없음) 회색으로 바꿔 camtrack-core로 처리한다.
// 모듈 워커로만 연다 (new Worker(url, { type: 'module' })). 영상은 이 워커와 폰 메모리 밖으로 나가지 않는다.
//
// 메시지 (메인 → 워커)
//   { type: 'init', opts }                            → { type: 'ready' }
//   { type: 'frame', id, buf, w, h, tCapture, tCaptureLocal, debug, wantGray }
//                                                     → { type: 'result', id, res, stats, gray? }  (gray는 요청했을 때만, transfer)
import { createCamTracker } from './camtrack-core.js';

let tracker = null;

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    try {
      tracker = createCamTracker(m.opts);
      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({ type: 'error', message: String(err?.message || err) });
    }
    return;
  }
  if (m.type === 'reset') { tracker?.reset(); return; }
  if (m.type !== 'frame' || !tracker) return;
  let res;
  try {
    res = tracker.process({ data: new Uint8ClampedArray(m.buf), width: m.w, height: m.h, format: 'rgba' }, { tCapture: m.tCapture, tCaptureLocal: m.tCaptureLocal, debug: m.debug });
  } catch (err) {
    res = { ok: false, reason: `error: ${String(err?.message || err).slice(0, 80)}`, ms: null, tCapture: m.tCapture, tCaptureLocal: m.tCaptureLocal, ids: [], n: 0 };
  }
  let gray = null;
  if (m.wantGray) gray = tracker.lastGray()?.slice(0, m.w * m.h) || null; // 작업 버퍼는 다음 프레임에 덮이므로 복사해서 넘긴다
  self.postMessage({ type: 'result', id: m.id, res, stats: tracker.stats(), gray, w: m.w, h: m.h }, gray ? [gray.buffer] : []);
};
