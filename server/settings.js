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
import fs from 'node:fs';
import path from 'node:path';
import { ENGINE_CHOICES, CAM_MODES } from './config.js';
import { normalizePublicUrl } from '../public/shared/publicurl.js';

/** 운영자가 바꿀 수 있는 설정 키 (되돌리기 대상) */
export const SETTING_KEYS = ['aimEngine', 'targetDistanceM', 'camMode'];

const VALID = {
  aimEngine: (v) => ENGINE_CHOICES.includes(v),
  targetDistanceM: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0.1 && v <= 100,
  camMode: (v) => CAM_MODES.includes(v),
  targetResetAt: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  publicUrl: (v) => normalizePublicUrl(v) === v,
  publicUrlBy: (v) => v === 'admin' || v === 'tunnel',
};

/** 파일에서 읽은 값 중 올바른 것만 */
function clean(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, ok] of Object.entries(VALID)) if (k in obj && ok(obj[k])) out[k] = obj[k];
  return out;
}

/**
 * @param {object} cfg config (dataDir, aimEngine, camMode, targetTest.distanceM, settingSources)
 * @param {{ now?: () => number, log?: (m: string) => void }} [opts]
 */
export function createSettings(cfg, { now = Date.now, log = (m) => console.warn(m) } = {}) {
  const file = path.join(cfg.dataDir, 'settings.json');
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

  const api = {
    file,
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
    set(patch = {}) {
      const ok = clean(patch);
      if (!Object.keys(ok).length) return false;
      Object.assign(saved, ok);
      write();
      return true;
    },
    /** 운영자 설정을 파일에서 지운다 (환경변수·기본값으로 되돌리기). targetResetAt은 남긴다. @returns 되돌린 뒤 값 */
    revert(keys = SETTING_KEYS) {
      for (const k of keys) if (SETTING_KEYS.includes(k)) delete saved[k];
      write();
      return api.values();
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
      if (url == null || url === '') {
        delete saved.publicUrl;
        delete saved.publicUrlBy;
        write();
        return true;
      }
      const norm = normalizePublicUrl(url);
      if (!norm || !VALID.publicUrlBy(by)) return false;
      saved.publicUrl = norm;
      saved.publicUrlBy = by;
      write();
      return true;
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
