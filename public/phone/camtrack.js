// 뒷면 카메라 (P2 Y-2): 열기 · 렌즈 고르기 · 프레임 줄이기 · 워커로 넘기기 · 결과 받기.
//
// 개인정보: 카메라 영상은 이 폰 안에서만 처리한다. 서버로 프레임·사진·영상을 어떤 경우에도 보내지 않는다.
// 이 모듈은 소켓을 모르고, 결과(조준점·품질·통계)만 onResult로 돌려준다. 디버그 녹화도 폰에서 파일로 내려받기만 한다(camdebug.js).
//
// 프레임 경로 (복사가 가장 적은 쪽, iOS Safari 15+에서도 되는 것):
//   video → (메인) canvas 2D drawImage로 짧은 변 procShort까지 줄임 → getImageData (GPU → CPU 읽기 1번, 줄인 크기만)
//   → ImageData 버퍼를 워커로 transfer (복사 없음) → 워커가 회색으로 바꾸며 작업 버퍼로 (어차피 필요한 한 번)
//   OffscreenCanvas 2D·VideoFrame.copyTo·createImageBitmap 크기 지정은 iOS 15·16에서 없거나 불완전해서 쓰지 않는다.
//   메인에서 회색으로 바꿔 넘기면 전송량은 1/4이지만 메인 스레드에서 한 번 더 도는 대신 워커에서 돌리는 편을 골랐다.
// 워커가 처리 중이면 새 프레임은 버린다 (쌓지 않음). 모듈 워커가 없으면 메인 스레드에서 초당 mainThreadMaxFps 이하로.
// 촬영 시각 tCapture (서버 시계 ms): requestVideoFrameCallback의 captureTime(없으면 expectedDisplayTime)을 서버 시계로 옮긴 값.
//   requestVideoFrameCallback이 없으면 requestAnimationFrame으로 돌고, 도착 시각 − captureLagMs.
//   tCaptureLocal (P3 AF-1): 같은 시각을 폰 단조 시계(performance.now, devicemotion event.timeStamp와 같은 기준)로. 융합은 이 값을 쓴다.
//   captureTime이 없으면 null (융합이 지연을 추정한다). expectedDisplayTime·rAF 추정값은 촬영 시각이 아니므로 싣지 않는다.
// 처리 거르기 gate(tLocal) (P3 AF-8): 주면 거짓인 프레임은 처리하지 않는다 (융합 중 초당 camHz 상한, FALLBACK 2초 간격).

const lower = (s) => String(s || '').toLowerCase();
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** 처리 해상도 자동 조절 기본값 (server/config.js cam.procAutoRule과 같다) */
export const PROC_AUTO_RULE = { steps: [480, 640, 720], windowMs: 2000, holdMs: 3000, upCellPx: 3.5, upOkRatio: 0.7, upMaxMs: 35, downMs: 60 };

/**
 * 처리 해상도 자동 조절 (P3 AD-2, DOM 없음: Node 테스트가 같은 코드를 쓴다).
 * 결과마다 push({ t(ms), ok, maxMarkerPx, ms }) → 해상도를 바꿀 때만 새 짧은 변, 아니면 null.
 *  - 지금 해상도로 windowMs 넘게 모인 뒤, 마지막으로 바꾼 지 holdMs가 지났을 때만 판단한다 (왔다 갔다 방지).
 *  - 내리기: 처리 ms 중앙값 > downMs. 올리기: (표식 한 칸 = maxMarkerPx 중앙값/8 < upCellPx 또는 인식률 < upOkRatio) 이고 ms 중앙값 ≤ upMaxMs.
 *    표식을 하나도 못 찾은 프레임만 있으면 한 칸 = 0으로 본다. limit(카메라 영상 짧은 변)보다 크게는 올리지 않는다.
 * @param {object} rule PROC_AUTO_RULE 꼴 @param {number} start 시작 짧은 변 (steps에 없으면 자동 조절 안 함)
 */
export function createProcAuto(rule = PROC_AUTO_RULE, start = rule.steps[0]) {
  const r = { ...PROC_AUTO_RULE, ...rule };
  let idx = r.steps.indexOf(start);
  const enabled = idx >= 0;
  if (!enabled) idx = 0;
  let win = [];
  let since = null; // 지금 해상도의 첫 결과 시각
  let lastChange = -Infinity;
  let changes = 0;
  let last = null; // 마지막 판단 근거 (디버그)
  return {
    enabled,
    get short() { return enabled ? r.steps[idx] : start; },
    get changes() { return changes; },
    get last() { return last; },
    /** @param {{ t: number, ok: boolean, maxMarkerPx?: number, ms?: number }} e @param {number} [limit] */
    push({ t, ok, maxMarkerPx = 0, ms = null }, limit = Infinity) {
      if (!enabled || !Number.isFinite(t)) return null;
      if (since == null) since = t;
      win.push({ t, ok: !!ok, px: Number.isFinite(maxMarkerPx) ? maxMarkerPx : 0, ms: Number.isFinite(ms) ? ms : null });
      while (win.length && win[0].t < t - r.windowMs) win.shift();
      if (t - since < r.windowMs || t - lastChange < r.holdMs) return null;
      const msMed = median(win.map((e) => e.ms).filter((v) => v != null));
      const okRatio = win.filter((e) => e.ok).length / win.length;
      const pxs = win.map((e) => e.px).filter((v) => v > 0);
      const cell = pxs.length ? median(pxs) / 8 : 0;
      last = { msMed, okRatio, cell, n: win.length };
      let next = idx;
      if (msMed != null && msMed > r.downMs && idx > 0) next = idx - 1;
      else if (msMed != null && msMed <= r.upMaxMs && (cell < r.upCellPx || okRatio < r.upOkRatio) && idx < r.steps.length - 1 && r.steps[idx] < limit) next = idx + 1;
      if (next === idx) return null;
      idx = next;
      changes++;
      lastChange = t;
      since = null;
      win = [];
      return r.steps[idx];
    },
  };
}

/**
 * @param {object} o
 * @param {object} o.cam config.cam
 * @param {{dict, size, quiet, layout}} o.markers @param {{x, y, w, h}} o.paint
 * @param {() => number} o.now 서버 시계 (ms)
 * @param {(res: object, info: object) => void} o.onResult
 * @param {number} [o.procShort] ?campx= 값 (없으면 cam.procShort)
 * @param {boolean} [o.debug] 결과에 표식 꼭짓점·H를 싣는다
 * @param {(msg: string) => void} [o.log]
 * @param {(tLocal: number) => boolean} [o.gate] 이 프레임을 처리할까 (setGate로 나중에 바꿀 수 있다)
 */
export function createCamTrack({ cam, markers, paint, now, onResult, procShort, debug = false, log = (m) => console.log(m), onStop = null, gate = null }) {
  // ?campx=가 있으면 그 해상도로 고정, 없으면 cam.procShort에서 시작해 자동 조절 (P3 AD-2, cam.procAuto)
  const fixed = [360, 480, 640, 720].includes(Number(procShort));
  let short = fixed ? Number(procShort) : cam.procShort;
  const auto = !fixed && cam.procAuto !== false ? createProcAuto(cam.procAutoRule, short) : null;
  const info = {
    procShort: short, procAuto: !!auto?.enabled, procChanges: 0, worker: null, lens: null, lensCandidates: 0, facing: null,
    w: 0, h: 0, videoW: 0, videoH: 0, fps: 0, msMedian: null, msP90: null, dropped: 0, frames: 0, rvfc: false, second: 0,
    gated: 0, // gate가 거른 프레임 수 (P3)
  };
  let stream = null;
  let video = null;
  let canvas = null, ctx = null;
  let worker = null, tracker = null; // 둘 중 하나
  let busy = false;
  let running = false;
  let frameId = 0;
  let rvfcHandle = null, rafHandle = null;
  let lastMainAt = -Infinity;
  let lastVideoTime = -1;
  const doneTimes = []; // 최근 결과 시각 (fps)
  const grayWaiters = []; // 회색 프레임을 기다리는 곳 (녹화·줄무늬 검사)

  // ── 카메라 열기 ──
  const constraints = (deviceId) => ({
    video: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }),
      width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 },
    },
    audio: false,
  });

  /** 렌즈 고르기: 앞면·거절 목록(초광각·망원·깊이 등)을 빼고 뒷면 중 첫 번째. 지금 것과 다르면 다시 연다 */
  async function pickLens() {
    const track = stream.getVideoTracks()[0];
    const cur = track.getSettings?.().deviceId;
    let devs = [];
    try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'); } catch { /* 목록을 못 받으면 지금 것 */ }
    const has = (d, words) => words.some((w) => lower(d.label).includes(lower(w)));
    const facing = (d) => { try { return d.getCapabilities?.().facingMode || []; } catch { return []; } };
    const front = (d) => has(d, cam.frontWords) || facing(d).includes('user');
    const back = (d) => has(d, cam.backWords) || facing(d).includes('environment');
    let cands = devs.filter((d) => !front(d) && !has(d, cam.lensDenylist));
    const backs = cands.filter(back);
    if (backs.length) cands = backs;
    info.lensCandidates = cands.length;
    const chosen = cands[0];
    if (chosen && chosen.deviceId && chosen.deviceId !== cur) {
      try {
        const next = await navigator.mediaDevices.getUserMedia(constraints(chosen.deviceId));
        stream.getTracks().forEach((t) => t.stop());
        stream = next;
      } catch (e) {
        log(`[cam] 렌즈 ${chosen.label.slice(0, 60)}로 다시 열기 실패 (${e.name}) → 처음 것 그대로`);
      }
    }
    const t = stream.getVideoTracks()[0];
    info.lens = (t.label || '').slice(0, 60);
    info.facing = t.getSettings?.().facingMode ?? null;
    log(`[cam] 렌즈 "${info.lens}" (후보 ${info.lensCandidates}개 / 카메라 ${devs.length}개, facing ${info.facing ?? '?'})`);
  }

  // ── 워커 ──
  function startWorker() {
    return new Promise((resolve) => {
      let w;
      try {
        w = new Worker(new URL('./camtrack.worker.js', import.meta.url), { type: 'module' });
      } catch {
        resolve(null);
        return;
      }
      const timer = setTimeout(() => { w.terminate(); resolve(null); }, 4000);
      w.onerror = () => { clearTimeout(timer); w.terminate(); resolve(null); };
      w.onmessage = (e) => {
        if (e.data?.type === 'ready') {
          clearTimeout(timer);
          w.onmessage = onWorkerMessage;
          w.onerror = (ev) => log(`[cam] 워커 오류: ${ev.message || ev}`);
          resolve(w);
        } else if (e.data?.type === 'error') {
          clearTimeout(timer); w.terminate(); resolve(null);
        }
      };
      w.postMessage({ type: 'init', opts: { markers, paint, cam } });
    });
  }
  function onWorkerMessage(e) {
    const m = e.data;
    if (m?.type !== 'result') return;
    busy = false;
    deliver(m.res, m.stats, m.gray ? new Uint8Array(m.gray.buffer || m.gray) : null, m.w, m.h);
  }

  function deliver(res, stats, gray, w, h) {
    const t = performance.now();
    doneTimes.push(t);
    while (doneTimes.length && doneTimes[0] < t - 1000) doneTimes.shift();
    info.fps = doneTimes.length;
    info.frames++;
    if (stats) { info.msMedian = stats.msMedian; info.msP90 = stats.msP90; info.second = stats.second; }
    if (gray && grayWaiters.length) for (const f of grayWaiters.splice(0)) f(gray, w, h);
    autoStep(res, t);
    if (running) onResult(res, info);
  }

  /** 처리 해상도 자동 조절 (P3 AD-2): 지금 해상도로 처리한 결과만 넣는다 (바꾸기 전에 보낸 프레임은 빼고) */
  function autoStep(res, t) {
    if (!auto?.enabled || !(res?.w > 0 && res?.h > 0)) return;
    const videoShort = Math.min(info.videoW || Infinity, info.videoH || Infinity);
    if (Math.min(res.w, res.h) !== Math.round(Math.min(short, videoShort))) return;
    const next = auto.push({ t, ok: !!res.ok, maxMarkerPx: res.maxMarkerPx, ms: res.ms }, videoShort);
    if (next == null) return;
    const why = auto.last;
    log(`[cam] 처리 해상도 ${short} → ${next} (최근 2초: ms 중앙값 ${why.msMed?.toFixed(1)}, 인식 ${Math.round(why.okRatio * 100)}%, 한 칸 ${why.cell.toFixed(1)}px)`);
    short = next;
    info.procShort = next;
    info.procChanges = auto.changes;
    worker?.postMessage({ type: 'reset' }); // 이전 영역(ROI)·처리 시간 기록은 해상도가 바뀌면 맞지 않는다
    tracker?.reset();
  }

  // ── 프레임 ──
  function grab(tCapture, tCaptureLocal, tLocal) {
    if (!running || !video || video.readyState < 2) return;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return;
    if (busy) { info.dropped++; return; }
    if (gate && !gate(tLocal)) { info.gated++; return; }
    if (!worker) { // 메인 스레드: 초당 mainThreadMaxFps 이하
      const t = performance.now();
      if (t - lastMainAt < 1000 / cam.mainThreadMaxFps) return;
      lastMainAt = t;
    }
    const k = Math.min(1, short / Math.min(vw, vh));
    const w = Math.round(vw * k), h = Math.round(vh * k);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    info.videoW = vw; info.videoH = vh; info.w = w; info.h = h;
    ctx.drawImage(video, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    const wantGray = grayWaiters.length > 0;
    if (worker) {
      busy = true;
      worker.postMessage({ type: 'frame', id: ++frameId, buf: img.data.buffer, w, h, tCapture, tCaptureLocal, debug, wantGray }, [img.data.buffer]);
    } else {
      busy = true;
      let res;
      try {
        res = tracker.process({ data: img.data, width: w, height: h, format: 'rgba' }, { tCapture, tCaptureLocal, debug });
      } catch (e) {
        res = { ok: false, reason: `error: ${e.message}`, ids: [], n: 0, tCapture, tCaptureLocal };
      }
      const gray = wantGray ? tracker.lastGray().slice(0, w * h) : null;
      busy = false;
      deliver(res, tracker.stats(), gray, w, h);
    }
  }

  function loopRvfc() {
    rvfcHandle = video.requestVideoFrameCallback((_now, meta) => {
      if (!running) return;
      const local = meta.captureTime ?? meta.expectedDisplayTime ?? performance.now() - cam.captureLagMs;
      grab(now() - (performance.now() - local), Number.isFinite(meta.captureTime) ? meta.captureTime : null, local);
      loopRvfc();
    });
  }
  function loopRaf() {
    rafHandle = requestAnimationFrame(() => {
      if (!running) return;
      if (video.currentTime !== lastVideoTime) { // 같은 프레임을 두 번 처리하지 않게
        lastVideoTime = video.currentTime;
        grab(now() - cam.captureLagMs, null, performance.now() - cam.captureLagMs);
      }
      loopRaf();
    });
  }

  const onHide = () => { if (document.visibilityState === 'hidden') api.stop('hidden'); };

  const api = {
    info,
    get running() { return running; },
    get video() { return video; },
    /** 처리 거르기를 바꾼다 (null = 모든 프레임). 융합 엔진이 켜질 때·꺼질 때 (P3 AF-8) */
    setGate(fn) { gate = typeof fn === 'function' ? fn : null; },
    /**
     * 카메라를 연다. 실패하면 Error(name: NotAllowedError, NotFoundError, NotReadableError, OverconstrainedError, SecurityError, TypeError …)
     * 처음 권한을 묻기 전에 안내 문구를 보여 주는 것은 부르는 쪽(phone.js) 몫.
     */
    async start() {
      if (running) return info;
      if (!navigator.mediaDevices?.getUserMedia) {
        const e = new Error('getUserMedia 없음 (HTTPS가 아니거나 이 브라우저가 지원하지 않음)');
        e.name = 'NotSupportedError';
        throw e;
      }
      stream = await navigator.mediaDevices.getUserMedia(constraints());
      await pickLens();
      if (!video) {
        video = document.createElement('video');
        video.setAttribute('playsinline', '');
        video.setAttribute('muted', '');
        video.setAttribute('autoplay', '');
        video.muted = true;
        video.playsInline = true;
        video.className = 'cam-video';
        // 미리보기는 디버그에서만. iOS는 화면에 붙어 있어야 재생되므로 1px 투명으로 둔다
        if (!debug) Object.assign(video.style, { position: 'fixed', left: '0', top: '0', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none' });
        document.body.appendChild(video);
      }
      video.srcObject = stream;
      try { await video.play(); } catch { /* autoplay muted는 보통 됨. 안 되면 rVFC/rAF가 readyState를 기다린다 */ }
      canvas = canvas || document.createElement('canvas');
      ctx = ctx || canvas.getContext('2d', { willReadFrequently: true });
      if (info.worker == null) {
        worker = await startWorker();
        info.worker = !!worker;
        if (!worker) {
          const { createCamTracker } = await import('./camtrack-core.js');
          tracker = createCamTracker({ markers, paint, cam });
          log(`[cam] 모듈 워커를 쓸 수 없어 메인 스레드에서 처리 (초당 ${cam.mainThreadMaxFps}회 이하, camWorker:false)`);
        }
      }
      running = true;
      busy = false;
      info.rvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
      if (info.rvfc) loopRvfc(); else loopRaf();
      document.addEventListener('visibilitychange', onHide);
      window.addEventListener('pagehide', onHide);
      log(`[cam] 시작: 영상 ${video.videoWidth}×${video.videoHeight} → 처리 짧은 변 ${short}px, 워커 ${info.worker}, rVFC ${info.rvfc}`);
      return info;
    },
    /** 카메라를 끈다 (트랙 stop). 세션 끝·화면 숨김·엔진 바꿈 */
    stop(reason = 'stop') {
      if (!running && !stream) return;
      running = false;
      if (rvfcHandle != null && video?.cancelVideoFrameCallback) video.cancelVideoFrameCallback(rvfcHandle);
      if (rafHandle != null) cancelAnimationFrame(rafHandle);
      rvfcHandle = rafHandle = null;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      if (video) video.srcObject = null;
      busy = false;
      grayWaiters.splice(0).forEach((f) => f(null));
      worker?.postMessage({ type: 'reset' });
      tracker?.reset();
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
      log(`[cam] 끔 (${reason})`);
      onStop?.(reason);
    },
    /** 다 쓴 뒤 워커까지 정리 */
    destroy() {
      api.stop('destroy');
      worker?.terminate();
      worker = null;
      info.worker = null;
      video?.remove();
      video = null;
    },
    /** 다음 처리 프레임의 회색 영상 (녹화·줄무늬 검사용, 폰 안에서만) → Promise<{gray, w, h} | null> */
    nextGray() {
      return new Promise((resolve) => grayWaiters.push((gray, w, h) => resolve(gray ? { gray, w, h } : null)));
    },
  };
  return api;
}
