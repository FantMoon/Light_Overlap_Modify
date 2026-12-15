// 자이로 엔진의 브라우저 쪽 (P1): 센서 이벤트를 코어(gyro-core.js)에 넣고, 권한·센서 점검·디버그 화면을 맡는다.
// 계산은 모두 gyro-core.js에 있다 (DOM 없이 node에서 테스트).
import { createGyroCore, evaluateSensorCheck } from './gyro-core.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {object} [options] createGyroCore 옵션 ({ W, H, log, ...GYRO_DEFAULTS 덮어쓰기 })
 */
export function createGyro(options = {}) {
  const core = createGyroCore(options);
  let running = false;
  // event.timeStamp: 페이지 시작 기준 ms (devicemotion의 event.interval은 쓰지 않는다).
  // 0이나 이상한 값을 주는 브라우저면 performance.now()로 대신한다.
  const stamp = (e) => (Number.isFinite(e.timeStamp) && e.timeStamp > 0 ? e.timeStamp : performance.now());
  const sampleListeners = new Set(); // 샘플마다 (P3 융합: 조준 방향 기록)
  const onMotion = (e) => {
    const t = stamp(e);
    core.pushMotion({ t, rr: e.rotationRate, acc: e.accelerationIncludingGravity });
    for (const fn of sampleListeners) fn(t);
  };
  // deviceorientation은 중력 부호 판별에만 쓴다 (beta·gamma. 나침반 기준일 수 있는 alpha는 쓰지 않는다)
  const onOrientation = (e) => core.pushOrientation({ beta: e.beta, gamma: e.gamma });

  return {
    core,
    get running() { return running; },
    /** devicemotion 샘플마다 fn(t) (코어에 넣은 뒤). 돌려준 함수로 해제 */
    onSample(fn) { sampleListeners.add(fn); return () => sampleListeners.delete(fn); },

    /**
     * iOS 13+: 사용자 탭 안에서 불러야 한다. DeviceMotionEvent와 DeviceOrientationEvent 권한을 await 없이 이어서 요청한다
     * (탭 하나로 두 요청을 모두 보내기 위해). 방향 센서 권한 실패는 무시한다 (부호 판별만 '자세' 추정으로 바뀐다).
     * @returns {Promise<boolean>} 움직임 센서 권한을 받았는가
     */
    requestPermission() {
      const DME = globalThis.DeviceMotionEvent;
      const DOE = globalThis.DeviceOrientationEvent;
      if (!DME) return Promise.resolve(false);
      const call = (E) => {
        if (typeof E?.requestPermission !== 'function') return Promise.resolve('granted');
        try { return Promise.resolve(E.requestPermission()); } catch (err) { return Promise.reject(err); }
      };
      const motion = call(DME);
      call(DOE).catch(() => {});
      return motion.then((r) => r === 'granted', () => false);
    },
    start() {
      if (running) return;
      running = true;
      addEventListener('devicemotion', onMotion);
      addEventListener('deviceorientation', onOrientation);
    },
    stop() {
      running = false;
      removeEventListener('devicemotion', onMotion);
      removeEventListener('deviceorientation', onOrientation);
    },
    /**
     * 센서 점검: ms 동안 들어온 원시 샘플로 { hz, noiseDegS, gravity, unit, ok, failReason }.
     * 이벤트 수(core.count)로 구간을 잘라서, timeStamp 기준이 브라우저마다 달라도 상관없다.
     */
    async check(ms = core.options.check.durationMs) {
      this.start();
      const from = core.count;
      await sleep(ms);
      const n = core.count - from;
      const samples = n > 0 ? core.rawSamples(Infinity).slice(-n) : [];
      const s = core.stats;
      return evaluateSensorCheck(samples, core.options.check, s.unitSource === 'default' ? 'unknown' : s.unit);
    },
  };
}

/** ?oe=minCutoff,beta → { oneEuro: { minCutoff, beta } } (잘못된 값은 무시) */
export function parseOneEuro(text) {
  if (!text) return null;
  const [minCutoff, beta] = String(text).split(',').map(Number);
  const oneEuro = {};
  if (Number.isFinite(minCutoff) && minCutoff > 0) oneEuro.minCutoff = minCutoff;
  if (Number.isFinite(beta) && beta >= 0) oneEuro.beta = beta;
  return Object.keys(oneEuro).length ? { oneEuro } : null;
}

/**
 * ?debug=gyro 디버그 오버레이: 이벤트 Hz, dt 흔들림, |ω|, 바이어스, 중력 오차, 엔진, 센서 점검, Kx/Ky, 보정 뒤 시간.
 * '기록' 버튼은 최근 30초 원시 샘플을 이 폰에 JSON 파일로 내려받는다 (서버로 올리지 않는다).
 * @param {ReturnType<typeof createGyro>} gyro
 * @param {() => object} info  phone.js가 주는 { engine, sensorQ, calib, calibAgeS, pos, fallbackFrom }
 * @param {string} recordLabel 버튼 글자
 */
export function mountGyroDebug(gyro, info, recordLabel = '기록') {
  const box = document.createElement('div');
  box.className = 'gdebug';
  const pre = document.createElement('pre');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = recordLabel;
  box.append(pre, btn);
  document.body.appendChild(box);
  const f = (v, k = 1) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(k));

  function render() {
    const s = gyro.core.stats;
    const i = info() || {};
    const q = i.sensorQ;
    const c = i.calib;
    pre.textContent = [
      `engine ${i.engine ?? '–'}${i.fallbackFrom ? ` (← ${i.fallbackFrom})` : ''} · ${gyro.running ? 'on' : 'off'}`,
      `Hz ${f(s.hz)} · dt± ${f(s.dtJitterMs, 2)}ms · n ${s.count}`,
      `|ω| ${f(s.omegaDegS, 2)}°/s · bias ${s.biasDegS.map((v) => f(v, 2)).join(' ')}`,
      `grav err ${f(s.gravErrDeg, 2)}° ${s.gravityCorrection ? 'corr' : 'free'}${s.still ? ' · still' : ''}${s.drawing ? ' · draw' : ''}`,
      `sign ${s.sign == null ? '?' : s.sign > 0 ? '+' : '−'} (${s.signSource ?? '…'}) · unit ${s.unit} (${s.unitSource}${s.unitRatio ? ` ${s.unitRatio.toFixed(3)}` : ''})${i.unitGuessed ? ' · GUESSED' : ''}`,
      `sensorQ ${q ? `${q.ok ? 'ok' : `FAIL ${q.failReason}`} ${f(q.hz, 0)}Hz ${f(q.noiseDegS, 2)}°/s g ${f(q.gravity, 2)}` : '–'}`,
      `K ${c ? `${f(c.kx, 0)}/${f(c.ky, 0)} ${c.mode}` : '–'} · 보정 ${i.calibAgeS == null ? '–' : `${f(i.calibAgeS, 0)}s 전`}${s.gapSinceCalib ? ' · 끊김' : ''}`,
      `x ${f(i.pos?.rawX, 3)} y ${f(i.pos?.rawY, 3)}${i.pos?.outside ? ' behind' : ''}${i.pos?.lost ? ' LOST' : ''}`,
    ].join('\n');
  }
  setInterval(render, 250);
  render();

  btn.onclick = () => {
    const data = {
      savedAt: new Date().toISOString(),
      ua: navigator.userAgent,
      info: info(),
      stats: gyro.core.stats,
      options: gyro.core.options,
      // 원시 샘플: t = event.timeStamp(ms), r = rotationRate [alpha, beta, gamma], a = accelerationIncludingGravity [x, y, z]
      samples: gyro.core.rawSamples(30_000),
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `gyro-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  return { render, el: box };
}
