// 기기 등급 (P3 AH): 카메라 모드가 auto이고 강제 엔진이 없을 때(엔진 'auto'), 참여 탭 뒤에 이 폰이 쓸 입력 방식을 정한다.
//   1. 카메라: 권한 + 뒷면 카메라 + 인식 시험 tierFrames(10)장의 처리 ms 중앙값 ≤ tierMaxMs(100)?
//      표식이 하나도 안 보여도 속도만으로 판단한다. 카메라가 열린 뒤 tierWaitMs(2초) 안에 모인 만큼으로.
//   2. 자이로 센서 점검 (P1, 1.5초. 카메라와 함께 돈다) 통과?
//   카메라 됨  → 자이로 됨: T1 융합 'fused'  / 안 됨: T2 카메라 단독 'cam'
//   카메라 안 됨 → 자이로 됨: T3 자이로 'gyro' (사진 자세, Q1)  / 안 됨: aim을 쓸 수 있으면 'aim' (T3), 아니면 T4 'touch'
// 강제 엔진(?engine=, 운영자가 고른 엔진)은 판단을 건너뛴다. ?engine=fused는 같은 길에서 속도 시험만 빼고 (못 하면 P1 폴백 순서).
// 결과 { tier, engine, reasons[], camMs, camFrames, sensorQ, ms }는 콘솔과 입력 기록(tier, tierReasons)에 남는다.
// DOM 없음: 카메라·센서·aim 확인은 부르는 쪽(phone.js)이 함수로 넘긴다 (Node 시험 test/capability.test.js).

/** 폰 입력 엔진 = pointer.src (server/config.js ENGINES와 같다) */
export const ENGINES = ['aim', 'gyro', 'touch', 'cam', 'fused'];
/** 뒷면 카메라를 쓰는 엔진 */
export const CAM_ENGINES = ['cam', 'fused'];
/** 엔진 → 등급 */
export const TIER_OF = Object.freeze({ fused: 'T1', cam: 'T2', gyro: 'T3', aim: 'T3', touch: 'T4' });
export const tierOf = (engine) => TIER_OF[engine] ?? null;

/** 이 엔진(또는 'auto' = 등급 판단)을 고를 수 있나: 카메라를 쓰는 것은 카메라 모드 auto일 때만 */
export function engineAllowed(engine, camMode) {
  if (engine === 'auto' || CAM_ENGINES.includes(engine)) return camMode === 'auto';
  return ENGINES.includes(engine);
}

/**
 * 참여할 때 쓸 엔진 (또는 'auto'). 순서: 주소 ?engine= → 이 기기에서 터치를 고른 적이 있으면 터치
 * → 서버 기본 엔진 (운영자 토글: camMode auto면 기본이 'auto') → aim. 고를 수 없는 것은 건너뛴다.
 * camMode off면 'auto'·cam·fused가 나오지 않는다 = 카메라를 열지 않는다 (P2와 같음).
 * @param {{ urlEngine?: string|null, touchPref?: boolean, serverEngine?: string|null, camMode?: string|null }} o
 */
export function pickEngine({ urlEngine = null, touchPref = false, serverEngine = null, camMode = null } = {}) {
  if (urlEngine && engineAllowed(urlEngine, camMode)) return urlEngine;
  if (touchPref) return 'touch';
  return serverEngine && engineAllowed(serverEngine, camMode) ? serverEngine : 'aim';
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const errName = (e) => String(e?.name || e?.message || e || 'error').slice(0, 40);

/**
 * 카메라 처리 시간으로 판정.
 * @param {number[]|null} msList 처리 ms 목록. null = 속도를 재지 않음 (강제 fused: 열리면 됨)
 * @param {{ tierMaxMs?: number }} [cfg]
 * @returns {{ ok: boolean, camMs: number|null, n: number, reason: string }}
 */
export function judgeCamera(msList, { tierMaxMs = 100 } = {}) {
  if (msList == null) return { ok: true, camMs: null, n: 0, reason: 'cam:open' };
  const ms = msList.filter(Number.isFinite);
  if (!ms.length) return { ok: false, camMs: null, n: 0, reason: 'cam:no-frames' };
  const camMs = Math.round(median(ms) * 10) / 10;
  return camMs <= tierMaxMs
    ? { ok: true, camMs, n: ms.length, reason: `cam:${camMs}ms` }
    : { ok: false, camMs, n: ms.length, reason: `cam:slow ${camMs}ms` };
}

/**
 * 등급 판단. 카메라 시험과 자이로 점검은 함께 돈다.
 * @param {object} o
 * @param {object} [o.cfg] config.fusion (tierMaxMs)
 * @param {() => Promise<number[]|null>} o.cameraTest 카메라를 열고 처리 ms 목록 (null = 속도 시험 없음). 못 열면 reject (e.name = 이유)
 * @param {() => Promise<object>} o.sensorCheck 자이로 센서 점검 (권한 포함) → sensorQ { ok, failReason, … }
 * @param {() => Promise<boolean>} o.aimProbe 방향 센서(aim)를 쓸 수 있나 (카메라·자이로가 모두 안 될 때만 부른다)
 * @param {() => number} [o.now]
 * @returns {Promise<{ tier: string, engine: string, reasons: string[], camOk: boolean, camMs: number|null, camFrames: number, camError: string|null, sensorQ: object, ms: number }>}
 */
export async function decideTier({ cfg = {}, cameraTest, sensorCheck, aimProbe, now = () => Date.now() }) {
  const t0 = now();
  const [cam, sens] = await Promise.allSettled([cameraTest(), sensorCheck()]);
  const reasons = [];
  let camOk = false, camMs = null, camFrames = 0, camError = null;
  if (cam.status === 'fulfilled') {
    const j = judgeCamera(cam.value, cfg);
    ({ ok: camOk, camMs, n: camFrames } = j);
    reasons.push(j.reason);
  } else {
    camError = errName(cam.reason);
    reasons.push(`cam:${camError}`);
  }
  const sensorQ = sens.status === 'fulfilled' && sens.value ? sens.value : { ok: false, failReason: errName(sens.reason) };
  reasons.push(sensorQ.ok ? 'gyro:ok' : `gyro:${sensorQ.failReason || 'fail'}`);
  let engine;
  if (camOk) engine = sensorQ.ok ? 'fused' : 'cam';
  else if (sensorQ.ok) engine = 'gyro';
  else {
    const aimOk = await Promise.resolve().then(aimProbe).catch(() => false);
    reasons.push(aimOk ? 'aim:ok' : 'aim:fail');
    engine = aimOk ? 'aim' : 'touch';
  }
  return { tier: tierOf(engine), engine, reasons, camOk, camMs, camFrames, camError, sensorQ, ms: Math.round(now() - t0) };
}
