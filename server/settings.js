// 운영자 설정 저장 (P2 V-1): data/settings.json
//   { aimEngine, targetDistanceM, camMode, targetResetAt, publicUrl, publicUrlBy, updatedAt }
// 서버를 다시 켜도 운영자가 바꾼 엔진·측정 거리·카메라 모드가 남게 한다.
//
// 우선순위 (P2 결정 Q2 = 가): 파일 → 환경변수 → 기본값.
//  - 파일에는 운영자가 바꾼 값만 들어간다. '환경변수 값으로 되돌리기'는 그 키를 파일에서 지운다.
//  - targetResetAt: 운영자가 과녁 표를 '결과 초기화'한 시각 (ms). 서버를 켤 때 오늘 과녁 기록에서 이 시각 뒤의 시도만 표에 다시 채운다.
//    운영자 설정이 아니므로 되돌리기로 지우지 않는다.
// 저장은 임시 파일에 쓴 뒤 이름을 바꾸는 방식(원자적 쓰기). 깨진 파일은 settings.broken-<시각>.json으로 남기고 무시한다.
//
// 공개 주소 publicUrl (P4 AL-1): QR이 가리키는 주소를 서버를 끄지 않고 바꾼다 (POST /api/admin/public-url, 터널 스크립트).
//   우선순위는 다른 설정과 다르다: 환경변수 PUBLIC_URL → 이 파일 → 요청 주소 (app.js resolvePublicUrl).
//   publicUrlBy: 'admin'(운영자가 넣음) | 'tunnel'(npm run tunnel·dev:phone이 넣은 임시 터널 주소).
//   임시 터널 주소는 그 실행이 끝나면 죽으므로, 서버를 다시 켤 때 'tunnel' 값은 쓰지 않고 지운다
//   (터널을 강제로 끈 뒤 npm start만 하면 QR이 죽은 주소를 가리키는 일을 막는다).
//   '환경변수 값으로 되돌리기'(revert)는 공개 주소를 건드리지 않는다 (따로 지움).
//
// 실행 중 조정 tuning (P4 AQ): { 'fusion.measSigmaPx': 2.5, … } 운영자가 바꾼 고급 설정만 (키·범위는 tuning.js).
//   '기본값으로'는 그 키를 지운다. 되돌리기(revert)는 건드리지 않는다 (고급 설정 패널에 따로 '모두 기본값으로').
// 변경 이력 (P4 AQ): data/settings-history.jsonl 한 줄 = { t, key, old, new, by }. by: admin | tunnel | revert | import
//   공개 주소 줄도 남긴다 (터널이 켜고 끌 때 2줄). 과녁 초기화 시각(targetResetAt)은 설정이 아니라 남기지 않는다.
// 내보내기·불러오기 (P4 AQ): { kind: 'gyeopbit-settings', v: 1, exportedAt, settings: {aimEngine, targetDistanceM, camMode}, tuning: {…} }.
//   불러오기는 하나라도 틀리면 아무것도 바꾸지 않고, 맞으면 settings 세 값과 tuning 전체를 그 파일대로 바꾼다.
//   공개 주소·비밀번호·토큰은 넣지 않는다 (현장마다 다름, 비밀).
// 투사 보정 warp (P5 AW): { corners: [[x,y]×4] | null, viewport: { w, h }, at } 표시 화면 C 키 네 모서리 (화면 px).
//   표시 화면 브라우저 저장소(localStorage 'gyeopbit.warp')에 더해 여기에도 둔다 → 새 프로필(키오스크)·다른 브라우저에서 되살림.
//   표시 화면이 바뀌면 보내고(by 'display'), 운영자 '투사 보정 불러오기'(by 'import'). 변경 이력에 남긴다.
// 비상 스위치 emergency (P5 AY-2): { joinPaused, touchOnly, maintenance, prevEngine } 운영자 화면 위쪽 스위치.
//   서버를 다시 켜도 그대로 (켜 둔 채 꺼졌으면 켜진 채로 시작). 이력 키는 'emergency.<이름>', by 'emergency'.
//   카메라 끄기는 camMode 'off'를 쓰고 (이력은 camMode 줄, by 'emergency'), camOff에는 '비상 스위치로 껐음' 표시만 남긴다
//   (평소 설정으로 camMode가 off인 것과 구별해 운영자 화면이 늘 빨갛지 않게. 운영자가 카메라 모드를 바꾸면 지운다).
//   touchOnly는 켜기 전 엔진(prevEngine)을 기억해 끌 때 되돌린다.
import fs from 'node:fs';
import path from 'node:path';
import { ENGINE_CHOICES, CAM_MODES } from './config.js';
import { normalizePublicUrl } from '../public/shared/publicurl.js';
import { checkTuning, cleanTuning } from './tuning.js';

export const EXPORT_KIND = 'gyeopbit-settings';

/** 운영자가 바꿀 수 있는 설정 키 (되돌리기 대상) */
export const SETTING_KEYS = ['aimEngine', 'targetDistanceM', 'camMode'];

const VALID = {
  aimEngine: (v) => ENGINE_CHOICES.includes(v),
  targetDistanceM: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0.1 && v <= 100,
  camMode: (v) => CAM_MODES.includes(v),
  targetResetAt: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  publicUrl: (v) => normalizePublicUrl(v) === v,
  publicUrlBy: (v) => v === 'admin' || v === 'tunnel',
  warp: (v) => checkWarp(v) === null,
  emergency: (v) => !!v && typeof v === 'object' && EMERGENCY_KEYS.every((k) => v[k] === undefined || typeof v[k] === 'boolean')
    && (v.prevEngine == null || ENGINE_CHOICES.includes(v.prevEngine)),
};

/** 비상 스위치 (camMode 'off'는 따로) */
export const EMERGENCY_KEYS = ['joinPaused', 'touchOnly', 'maintenance', 'camOff'];

/** 투사 보정 값 확인. 맞으면 null, 아니면 이유 */
export function checkWarp(v) {
  if (!v || typeof v !== 'object') return 'not-object';
  const num = (x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 100000;
  if (v.corners !== null && !(Array.isArray(v.corners) && v.corners.length === 4 && v.corners.every((c) => Array.isArray(c) && c.length === 2 && c.every(num)))) return 'bad-corners';
  if (v.viewport != null && !(num(v.viewport.w) && num(v.viewport.h) && v.viewport.w > 0 && v.viewport.h > 0)) return 'bad-viewport';
  return null;
}
const cleanWarp = (v) => ({ corners: v.corners === null ? null : v.corners.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]), viewport: v.viewport ? { w: Math.round(v.viewport.w), h: Math.round(v.viewport.h) } : null, at: typeof v.at === 'string' ? v.at : null });

/** 파일에서 읽은 값 중 올바른 것만 */
function clean(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, ok] of Object.entries(VALID)) if (k in obj && ok(obj[k])) out[k] = obj[k];
  const tuning = cleanTuning(obj.tuning);
  if (Object.keys(tuning).length) out.tuning = tuning;
  return out;
}

/**
 * @param {object} cfg config (dataDir, aimEngine, camMode, targetTest.distanceM, settingSources)
 * @param {{ now?: () => number, log?: (m: string) => void }} [opts]
 */
export function createSettings(cfg, { now = Date.now, log = (m) => console.warn(m) } = {}) {
  const file = path.join(cfg.dataDir, 'settings.json');
  const historyFile = path.join(cfg.dataDir, 'settings-history.jsonl');
  /** 환경변수(또는 기본값)에서 온 값 = 되돌리기 목표 */
  const base = {
    aimEngine: cfg.aimEngine,
    targetDistanceM: cfg.targetTest?.distanceM ?? 3,
    camMode: cfg.camMode ?? 'off',
  };
  const baseSource = { aimEngine: 'default', targetDistanceM: 'default', camMode: 'default', ...cfg.settingSources };
  let saved = {}; // 파일에 있는 값
  let updatedAt = null;
  /** 기본값 (P3): 엔진은 파일·환경변수 어디에도 없고 카메라 모드가 auto면 'auto'(기기 등급 판단) */
  const baseOf = (key) => (key === 'aimEngine' && baseSource.aimEngine === 'default' && api.get('camMode') === 'auto' ? 'auto' : base[key]);

  function write() {
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    updatedAt = new Date(now()).toISOString();
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ ...saved, updatedAt }, null, 2) + '\n');
    fs.renameSync(tmp, file);
  }

  /** 변경 이력 한 줄씩. 쓰기에 실패해도 설정 저장은 그대로 (경고만) */
  function history(changes, by) {
    if (!changes.length) return;
    try {
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const t = new Date(now()).toISOString();
      fs.appendFileSync(historyFile, changes.map(([key, o, n]) => JSON.stringify({ t, key, old: o ?? null, new: n ?? null, by })).join('\n') + '\n');
    } catch (e) {
      log(`[settings] 변경 이력을 남기지 못했습니다 (${e.message})`);
    }
  }
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

  const api = {
    file,
    historyFile,
    /** 파일을 읽는다. 없으면 빈 설정. 깨졌으면 따로 남기고 빈 설정. */
    load() {
      saved = {};
      updatedAt = null;
      if (!fs.existsSync(file)) return api.values();
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        saved = clean(raw);
        updatedAt = typeof raw?.updatedAt === 'string' ? raw.updatedAt : null;
        if (!saved.publicUrl) delete saved.publicUrlBy;
        if (saved.publicUrlBy === 'tunnel') {
          // 지난 실행의 임시 터널 주소: 이미 죽었다
          log(`[settings] 지난 실행의 터널 주소(${saved.publicUrl})는 쓰지 않습니다 (터널을 다시 띄우면 새 주소가 들어감)`);
          delete saved.publicUrl;
          delete saved.publicUrlBy;
          try { write(); } catch { /* 이번 실행에서만 무시해도 된다 */ }
        }
      } catch (e) {
        const broken = path.join(cfg.dataDir, `settings.broken-${new Date(now()).toISOString().replace(/[:.]/g, '-')}.json`);
        try { fs.renameSync(file, broken); } catch { /* 무시 */ }
        log(`[settings] ⚠ settings.json이 깨졌습니다 (${e.message}). ${path.basename(broken)}로 옮기고 환경변수·기본값으로 시작합니다`);
      }
      return api.values();
    },
    /** 지금 적용할 값 (파일 → 환경변수 → 기본값) */
    values() {
      const v = {};
      for (const k of SETTING_KEYS) v[k] = api.get(k);
      return v;
    },
    get(key) { return key in saved ? saved[key] : baseOf(key); },
    /** 값의 출처: 'file' | 'env' | 'default' */
    source(key) { return key in saved ? 'file' : baseSource[key] ?? 'default'; },
    /** 바뀐 값을 파일에 남긴다. 잘못된 값은 무시. @returns 저장했는가 */
    set(patch = {}, by = 'admin') {
      const ok = clean(patch);
      delete ok.tuning; // 고급 설정은 setTuning으로
      delete ok.warp; // 투사 보정은 setWarp로
      delete ok.emergency; // 비상 스위치는 setEmergency로
      if (!Object.keys(ok).length) return false;
      const changes = SETTING_KEYS.filter((k) => k in ok && !same(api.get(k), ok[k])).map((k) => [k, api.get(k), ok[k]]);
      Object.assign(saved, ok);
      write();
      history(changes, by);
      return true;
    },
    /** 운영자 설정을 파일에서 지운다 (환경변수·기본값으로 되돌리기). targetResetAt은 남긴다. @returns 되돌린 뒤 값 */
    revert(keys = SETTING_KEYS) {
      const before = api.values();
      for (const k of keys) if (SETTING_KEYS.includes(k)) delete saved[k];
      write();
      const after = api.values();
      history(SETTING_KEYS.filter((k) => !same(before[k], after[k])).map((k) => [k, before[k], after[k]]), 'revert');
      return after;
    },
    get targetResetAt() { return saved.targetResetAt ?? null; },
    /** 파일의 공개 주소 (P4 AL-1). 없으면 null */
    get publicUrl() { return saved.publicUrl ?? null; },
    /** 'admin' | 'tunnel' | null */
    get publicUrlBy() { return saved.publicUrl ? saved.publicUrlBy ?? 'admin' : null; },
    /**
     * 공개 주소를 바꾼다. url이 비었거나 null이면 지운다 (요청 주소로 돌아감).
     * @param {string|null} url @param {'admin'|'tunnel'} [by]
     * @returns {boolean} 받아들였는가 (주소 형식이 틀리면 false)
     */
    setPublicUrl(url, by = 'admin') {
      const old = saved.publicUrl ?? null;
      if (url == null || url === '') {
        delete saved.publicUrl;
        delete saved.publicUrlBy;
        write();
        if (old) history([['publicUrl', old, null]], by);
        return true;
      }
      const norm = normalizePublicUrl(url);
      if (!norm || !VALID.publicUrlBy(by)) return false;
      saved.publicUrl = norm;
      saved.publicUrlBy = by;
      write();
      if (old !== norm) history([['publicUrl', old, norm]], by);
      return true;
    },
    /** 투사 보정 (P5 AW). 없으면 null */
    get warp() { return saved.warp ? { ...saved.warp } : null; },
    /**
     * 투사 보정 저장. 네 모서리가 같으면 아무것도 하지 않는다.
     * @returns {{ ok: true, changed: boolean } | { ok: false, error: string }}
     */
    setWarp(v, by = 'display') {
      const bad = checkWarp(v);
      if (bad) return { ok: false, error: bad };
      const next = { ...cleanWarp(v), at: new Date(now()).toISOString() };
      const old = saved.warp ?? null;
      if (old && same(old.corners, next.corners) && same(old.viewport, next.viewport)) return { ok: true, changed: false };
      saved.warp = next;
      write();
      history([['warp', old && { corners: old.corners, viewport: old.viewport }, { corners: next.corners, viewport: next.viewport }]], by);
      return { ok: true, changed: true };
    },
    /** 비상 스위치 (P5 AY-2). 없으면 모두 꺼짐 */
    get emergency() {
      const e = saved.emergency || {};
      return { joinPaused: !!e.joinPaused, touchOnly: !!e.touchOnly, maintenance: !!e.maintenance, camOff: !!e.camOff, prevEngine: e.prevEngine ?? null };
    },
    /**
     * 비상 스위치 하나를 켜거나 끈다. 같은 값이면 아무것도 하지 않는다. prevEngine은 touchOnly와 함께만.
     * @returns {{ ok: true, changed: boolean } | { ok: false, error: string }}
     */
    setEmergency(key, on, { prevEngine, by = 'emergency' } = {}) {
      if (!EMERGENCY_KEYS.includes(key) || typeof on !== 'boolean') return { ok: false, error: 'bad-switch' };
      const cur = api.emergency;
      if (cur[key] === on) return { ok: true, changed: false };
      const next = { ...cur, [key]: on };
      if (key === 'touchOnly') next.prevEngine = on ? (ENGINE_CHOICES.includes(prevEngine) ? prevEngine : null) : null;
      saved.emergency = next;
      write();
      history([[`emergency.${key}`, cur[key], on]], by);
      return { ok: true, changed: true };
    },
    /** 이력에만 남긴다 (비상 스위치가 기존 설정을 바꿀 때: by 'emergency') */
    note(key, oldValue, newValue, by = 'emergency') { history([[key, oldValue, newValue]], by); },
    /** 고급 설정 (P4 AQ): 운영자가 바꾼 값만 { key: value } (복사본) */
    get tuning() { return { ...(saved.tuning || {}) }; },
    /**
     * 고급 설정 하나를 바꾼다. 범위 밖·모르는 키는 거절. 기본값과 같은 값을 넣으면 그 키를 지운다 (바꾼 것으로 치지 않음).
     * @param {(key: string) => any} defaultOf 기본값 (tuning.js tuningDefault)
     * @returns {{ ok: true, value, changed: boolean } | { ok: false, error: string, range?: string }}
     */
    setTuning(key, value, defaultOf, by = 'admin') {
      const r = checkTuning(key, value);
      if (!r.ok) return r;
      const t = { ...(saved.tuning || {}) };
      const old = key in t ? t[key] : defaultOf(key);
      if (same(r.value, defaultOf(key))) delete t[key]; else t[key] = r.value;
      if (Object.keys(t).length) saved.tuning = t; else delete saved.tuning;
      write();
      if (!same(old, r.value)) history([[`tuning.${key}`, old, r.value]], by);
      return { ok: true, value: r.value, changed: !same(old, r.value) };
    },
    /** '기본값으로': key가 없으면 모두. @returns 지운 키 */
    resetTuning(key, defaultOf, by = 'admin') {
      const t = { ...(saved.tuning || {}) };
      const keys = key ? (key in t ? [key] : []) : Object.keys(t);
      const changes = keys.map((k) => [`tuning.${k}`, t[k], defaultOf(k)]); // 지우기 전 값 → 기본값
      for (const k of keys) delete t[k];
      if (Object.keys(t).length) saved.tuning = t; else delete saved.tuning;
      write();
      history(changes, by);
      return keys;
    },
    /** 내보내기 (P4 AQ): 지금 쓰는 세 값 + 바꾼 고급 설정 */
    exportJson() {
      return { kind: EXPORT_KIND, v: 1, exportedAt: new Date(now()).toISOString(), settings: api.values(), tuning: api.tuning };
    },
    /**
     * 불러오기 (P4 AQ): 하나라도 틀리면 아무것도 바꾸지 않는다.
     * @returns {{ ok: true, changes: string[] } | { ok: false, errors: string[] }}
     */
    importJson(obj, defaultOf, by = 'import') {
      const errors = [];
      if (!obj || typeof obj !== 'object' || obj.kind !== EXPORT_KIND) return { ok: false, errors: ['겹빛 설정 파일이 아닙니다 (kind)'] };
      if (obj.v !== 1) errors.push(`지원하지 않는 형식 버전: ${obj.v}`);
      const st = obj.settings && typeof obj.settings === 'object' ? obj.settings : {};
      for (const [k, v] of Object.entries(st)) {
        if (!SETTING_KEYS.includes(k)) errors.push(`모르는 설정: ${k}`);
        else if (!VALID[k](v)) errors.push(`${k}: 값이 맞지 않음 (${JSON.stringify(v)})`);
      }
      const tu = obj.tuning && typeof obj.tuning === 'object' && !Array.isArray(obj.tuning) ? obj.tuning : {};
      const tuning = {};
      for (const [k, v] of Object.entries(tu)) {
        const r = checkTuning(k, v);
        if (r.ok) tuning[k] = r.value;
        else errors.push(r.error === 'unknown-key' ? `모르는 고급 설정: ${k}` : `${k}: ${r.error === 'out-of-range' ? `범위 밖 (${r.range})` : '값 형식이 틀림'} ${JSON.stringify(v)}`);
      }
      if (errors.length) return { ok: false, errors };
      const before = { ...api.values() }, beforeT = api.tuning;
      for (const k of SETTING_KEYS) if (k in st) saved[k] = st[k];
      for (const k of Object.keys(tuning)) if (same(tuning[k], defaultOf(k))) delete tuning[k];
      if (Object.keys(tuning).length) saved.tuning = tuning; else delete saved.tuning;
      write();
      const after = api.values(), afterT = api.tuning;
      const changes = SETTING_KEYS.filter((k) => !same(before[k], after[k])).map((k) => [k, before[k], after[k]]);
      for (const k of new Set([...Object.keys(beforeT), ...Object.keys(afterT)])) {
        const o = k in beforeT ? beforeT[k] : defaultOf(k), n = k in afterT ? afterT[k] : defaultOf(k);
        if (!same(o, n)) changes.push([`tuning.${k}`, o, n]);
      }
      history(changes, by);
      return { ok: true, changes: changes.map(([k]) => k) };
    },
    /** 운영자 화면용: 값마다 { value, source, base } + updatedAt */
    describe() {
      const out = { updatedAt };
      for (const k of SETTING_KEYS) out[k] = { value: api.get(k), source: api.source(k), base: baseOf(k), baseSource: baseSource[k] };
      return out;
    },
  };
  return api;
}
