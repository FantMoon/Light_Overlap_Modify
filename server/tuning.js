// 실행 중 조정 (P4 AQ, Q2 = 가): 운영자 화면 '고급 설정'에서 바꾸는 값.
// P3 '실기기 미검증 기본값' 전부 + 투사면 가로(physicalWidthM) + 카메라 시야각(cam.hfovDeg) + 처리 해상도 자동 조절 기준 + 표식 표시.
//
// - 값마다 허용 범위가 있고, 범위 밖·모르는 키는 거절한다 (현장에서 코드를 고치지 않는다: 계획서 P5-1).
// - 바꾼 값만 data/settings.json의 tuning에 남는다 ('기본값으로' = 그 키를 지움). 기본값 = config.js (환경변수 포함).
// - 폰 값(cam.*·fusion.*)은 새로 시작하는 참여부터: 폰은 /api/config로 받고, 이미 열린 폰은 'tuning' 알림을 받아 두었다가
//   다음 '참여' 탭에서 바꾼다 (그리는 중인 사람은 그대로).
//   서버·표시 화면 값(physicalWidthM, display.markers)은 바로 (과녁 크기·cm 환산은 다음 과녁부터).
// - 바꿀 때마다 data/settings-history.jsonl에 한 줄 (settings.js).
//
// 경로는 config 안의 위치다 ('fusion.states.holdMs' = config.fusion.states.holdMs). display.markers만 config에 없는 값 (기본 true).

/**
 * @typedef {{ key: string, label: string, group: string, unit?: string, type: 'number'|'bool'|'enum', min?: number, max?: number, step?: number, int?: boolean, options?: number[], note?: string, applies: 'phone'|'server'|'display' }} TuningItem
 * @type {TuningItem[]}
 */
export const TUNING = [
  // 설치
  { key: 'physicalWidthM', label: '투사면 가로', group: '설치', unit: 'm', type: 'number', min: 0.5, max: 30, step: 0.1, applies: 'server', note: '과녁 지름(20cm)과 cm 환산. 다음 과녁부터' },
  { key: 'display.markers', label: '표식 표시', group: '설치', type: 'bool', applies: 'display', note: '카메라 auto일 때 띠에 표식을 띄움. 끄면 카메라 엔진은 표식을 못 찾아 자이로로만 감 (사진 촬영 등 잠깐). 바꾸면 표시 화면에서 M 키로 뒤집어 둔 것은 풀림' },
  // 카메라
  { key: 'cam.hfovDeg', label: '카메라 가로 시야각', group: '카메라', unit: '°', type: 'number', min: 30, max: 100, step: 1, applies: 'phone', note: '융합 감도 초기값. 기종별 ?debug=cam 측정값이 있으면 그쪽이 먼저' },
  { key: 'cam.procShort', label: '처리 해상도 시작', group: '카메라', unit: 'px', type: 'enum', options: [360, 480, 640, 720], applies: 'phone', note: '짧은 변. 자동 조절의 시작값' },
  { key: 'cam.procAuto', label: '처리 해상도 자동 조절', group: '카메라', type: 'bool', applies: 'phone' },
  { key: 'cam.procAutoRule.upCellPx', label: '올리기: 표식 한 칸 <', group: '카메라', unit: 'px', type: 'number', min: 1, max: 10, step: 0.1, applies: 'phone' },
  { key: 'cam.procAutoRule.upOkRatio', label: '올리기: 인식률 <', group: '카메라', type: 'number', min: 0, max: 1, step: 0.05, applies: 'phone' },
  { key: 'cam.procAutoRule.upMaxMs', label: '올리기: 처리 ms ≤', group: '카메라', unit: 'ms', type: 'number', min: 5, max: 200, step: 1, int: true, applies: 'phone' },
  { key: 'cam.procAutoRule.downMs', label: '내리기: 처리 ms >', group: '카메라', unit: 'ms', type: 'number', min: 10, max: 500, step: 1, int: true, applies: 'phone' },
  // 융합 (P3 실기기 미검증 기본값)
  { key: 'fusion.measSigmaPx', label: '측정 잡음', group: '융합', unit: 'px', type: 'number', min: 0.5, max: 20, step: 0.1, applies: 'phone', note: '카메라 조준점 떨림 (q = 1)' },
  { key: 'fusion.accNoise', label: '가속 잡음 (서 있을 때)', group: '융합', unit: 'px/s²', type: 'number', min: 0.5, max: 200, step: 0.5, applies: 'phone' },
  { key: 'fusion.accNoiseMoving', label: '가속 잡음 (걷는 중)', group: '융합', unit: 'px/s²', type: 'number', min: 20, max: 5000, step: 10, applies: 'phone' },
  { key: 'fusion.moveAcc', label: '걷는 중: 가속도 >', group: '융합', unit: 'm/s²', type: 'number', min: 0.05, max: 3, step: 0.05, applies: 'phone' },
  { key: 'fusion.moveNis', label: '걷는 중: 잔차 >', group: '융합', type: 'number', min: 0, max: 50, step: 0.5, applies: 'phone', note: '0이면 끔' },
  { key: 'fusion.outlierFrac', label: '튀는 값: 그림 가로 ×', group: '융합', type: 'number', min: 0.01, max: 0.5, step: 0.01, applies: 'phone' },
  { key: 'fusion.huber', label: '튀는 값: Huber', group: '융합', unit: 'σ', type: 'number', min: 0, max: 10, step: 0.5, applies: 'phone', note: '0이면 끔' },
  { key: 'fusion.maxCorrDrawFrac', label: '그리는 중 보정 속도', group: '융합', unit: '가로/초', type: 'number', min: 0.005, max: 0.5, step: 0.005, applies: 'phone' },
  { key: 'fusion.states.lockedMs', label: 'LOCKED 유지', group: '조준 상태', unit: 'ms', type: 'number', min: 50, max: 5000, step: 50, int: true, applies: 'phone' },
  { key: 'fusion.states.coastMs', label: 'COAST까지', group: '조준 상태', unit: 'ms', type: 'number', min: 100, max: 10000, step: 100, int: true, applies: 'phone' },
  { key: 'fusion.states.holdMs', label: 'HOLD까지', group: '조준 상태', unit: 'ms', type: 'number', min: 1000, max: 60000, step: 500, int: true, applies: 'phone' },
  { key: 'fusion.states.retryMs', label: 'FALLBACK 재시도', group: '조준 상태', unit: 'ms', type: 'number', min: 500, max: 30000, step: 500, int: true, applies: 'phone' },
  { key: 'fusion.camHz', label: '카메라 처리 상한 (T1)', group: '융합', unit: 'Hz', type: 'number', min: 2, max: 30, step: 1, int: true, applies: 'phone', note: '발열·배터리' },
  { key: 'fusion.tierMaxMs', label: '등급: 카메라 처리 ms ≤', group: '등급', unit: 'ms', type: 'number', min: 20, max: 500, step: 5, int: true, applies: 'phone' },
  { key: 'fusion.tierWaitMs', label: '등급: 판단 기다림', group: '등급', unit: 'ms', type: 'number', min: 500, max: 10000, step: 100, int: true, applies: 'phone' },
  { key: 'fusion.lag.defaultMs', label: '지연 기본값', group: '융합', unit: 'ms', type: 'number', min: 0, max: 300, step: 5, int: true, applies: 'phone', note: '촬영 시각이 없을 때' },
  { key: 'fusion.minQ', label: '첫 결과 q ≥', group: '융합', type: 'number', min: 0.1, max: 1, step: 0.05, applies: 'phone' },
];
export const TUNING_KEYS = TUNING.map((t) => t.key);
const BY_KEY = new Map(TUNING.map((t) => [t.key, t]));
const VIRTUAL = { 'display.markers': true }; // config에 없는 값의 기본

const getPath = (obj, key) => key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
function setPath(obj, key, value) {
  const parts = key.split('.');
  let o = obj;
  for (const k of parts.slice(0, -1)) o = o[k] = { ...(o[k] || {}) };
  o[parts.at(-1)] = value;
}

/** 기본값 (config.js, 환경변수 포함) */
export function tuningDefault(cfg, key) {
  return key in VIRTUAL ? VIRTUAL[key] : getPath(cfg, key);
}

/**
 * 값 확인. 숫자 글자('3.5')도 받는다.
 * @returns {{ ok: true, value: any } | { ok: false, error: 'unknown-key'|'bad-type'|'out-of-range', range?: string }}
 */
export function checkTuning(key, value) {
  const it = BY_KEY.get(key);
  if (!it) return { ok: false, error: 'unknown-key' };
  if (it.type === 'bool') return typeof value === 'boolean' ? { ok: true, value } : { ok: false, error: 'bad-type' };
  const v = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false, error: 'bad-type' };
  if (it.type === 'enum') return it.options.includes(v) ? { ok: true, value: v } : { ok: false, error: 'out-of-range', range: it.options.join('·') };
  if (v < it.min || v > it.max) return { ok: false, error: 'out-of-range', range: `${it.min}~${it.max}` };
  if (it.int && !Number.isInteger(v)) return { ok: false, error: 'bad-type' };
  return { ok: true, value: v };
}

/** 파일에서 읽은 tuning 객체 중 올바른 것만 (모르는 키·범위 밖은 버림) */
export function cleanTuning(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const r = checkTuning(k, v);
    if (r.ok) out[k] = r.value;
  }
  return out;
}

/**
 * 적용한 값 (config + 바꾼 값). 폰에 보내는 cam·fusion, 서버·표시 화면이 쓰는 physicalWidthM·markers.
 * @returns {{ cam: object, fusion: object, physicalWidthM: number, markers: boolean }}
 */
export function effectiveTuning(cfg, overrides = {}) {
  const out = { cam: structuredClone(cfg.cam), fusion: structuredClone(cfg.fusion), physicalWidthM: cfg.physicalWidthM, display: { markers: VIRTUAL['display.markers'] } };
  for (const [k, v] of Object.entries(overrides)) if (BY_KEY.has(k)) setPath(out, k, v);
  return { cam: out.cam, fusion: out.fusion, physicalWidthM: out.physicalWidthM, markers: out.display.markers };
}

/** 운영자 화면용: 항목마다 지금 값·기본값·바꿨는지 */
export function describeTuning(cfg, overrides = {}) {
  return TUNING.map((it) => {
    const def = tuningDefault(cfg, it.key);
    const changed = it.key in overrides;
    return { ...it, value: changed ? overrides[it.key] : def, default: def, changed };
  });
}
