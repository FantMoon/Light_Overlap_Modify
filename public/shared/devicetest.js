// 기기 시험 (P4 AN): 폰 ?test=device 결과 한 건의 모양, 서버 정리, 운영자 표·CSV·기기시험.md 행.
// 폰(public/phone/devtest.js)·서버(server/app.js)·운영자(public/admin/devtests.js)·시험(test/p4-devtest.test.js)이 함께 쓴다.
// 개인정보: 숫자와 짧은 글자만 (사진·영상·얼굴 정보 없음). 기기 이름은 시험하는 사람이 직접 적은 것.

export const DEVICE_TEST_VERSION = 1;

/** docs/기기시험.md '결과 표' 머리 (열 순서 그대로. 시험이 문서 머리와 같은지 확인한다) */
export const DOC_COLUMNS = [
  '기종', 'OS·브라우저', '날짜', '센서 점검 (Hz / 잡음 °/s / 단위 / 부호)', '폴백 결과', '정지 1분 흐름 (px)',
  '과녁 3m aim / gyro (%)', '과녁 5m aim / gyro (%)', '보정 시간 (2점 / 빨리, 초)',
  '카메라 (인식 ms 중앙값 / 초당 처리 / 선택된 렌즈)', '비고',
];
/** docs/기기시험.md 'P3 융합 결과 표' 머리 */
export const DOC_P3_COLUMNS = [
  '기종', 'OS·브라우저', '날짜', '등급 (판단 근거, 카메라 ms)', '자세', '탭 한 번 권한 (예/아니오)', '첫 LOCKED까지 (초)',
  '과녁 3m / 5m fused (%)', '조준 유지 비율 (%)', 'relock (회)', 'lagMs (출처)', 'Kx 초기 / 최종',
  '자리 이동 1m 뒤 과녁 (%)', '10분 연속 (재보정 / 유지 % / 배터리 % 감소 / 발열)', '가림 5명 (유지 %)', '비고',
];

const str = (v, n = 60) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : null);
const num = (v, lo = -1e9, hi = 1e9) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v * 100) / 100)) : null);
const bool = (v) => (typeof v === 'boolean' ? v : null);
const pick = (v, list) => (list.includes(v) ? v : null);

/** 기기 이름: 앞뒤 공백 정리, 40자. 비면 null */
export const cleanDeviceName = (v) => str(v, 40) || null;

/**
 * User-Agent → OS·브라우저 (기기시험.md 'OS·브라우저' 칸 꼴: 'iOS 17.4 · 사파리')
 * @returns {{ os: string, osVersion: string|null, browser: string, label: string }}
 */
export function uaSummary(ua = '') {
  const s = String(ua || '');
  let os = '?', osVersion = null;
  let m;
  if ((m = s.match(/(?:iPhone|iPad|iPod).*? OS (\d+)[_.](\d+)/))) { os = 'iOS'; osVersion = `${m[1]}.${m[2]}`; }
  else if (/iPhone|iPad|iPod/.test(s)) os = 'iOS';
  else if ((m = s.match(/Android (\d+(?:\.\d+)?)/))) { os = '안드로이드'; osVersion = m[1]; }
  else if (/Android/.test(s)) os = '안드로이드';
  else if (/Windows/.test(s)) os = 'Windows';
  else if (/Mac OS X|Macintosh/.test(s)) os = 'macOS';
  else if (/Linux|X11/.test(s)) os = 'Linux';
  const browser =
    /KAKAOTALK/i.test(s) ? '카카오톡'
      : /NAVER\(|NAVER\//.test(s) ? '네이버'
        : /\bLine\//.test(s) ? 'LINE'
          : /Instagram/.test(s) ? '인스타그램'
            : /FBAN|FBAV/.test(s) ? '페이스북'
              : /SamsungBrowser/.test(s) ? '삼성인터넷'
                : /Whale\//.test(s) ? '웨일'
                  : /EdgiOS|EdgA|Edg\//.test(s) ? '엣지'
                    : /OPR\/|OPiOS/.test(s) ? '오페라'
                      : /FxiOS|Firefox\//.test(s) ? '파이어폭스'
                        : /CriOS|Chrome\//.test(s) ? '크롬'
                          : /Safari\//.test(s) ? '사파리'
                            : '?';
  return { os, osVersion, browser, label: `${os}${osVersion ? ` ${osVersion}` : ''} · ${browser}` };
}

/** 정렬한 배열의 p 분위수 (0~1, 가장 가까운 순위) */
export function percentile(arr, p) {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return null;
  return a[Math.min(a.length - 1, Math.max(0, Math.ceil(p * a.length) - 1))];
}
const median = (arr) => {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);

/**
 * 카메라 결과 묶음(10초)을 요약한다 (DOM 없음).
 * @param {{ t: number, ms?: number, ok?: boolean, tCaptureLocal?: number|null, lagMs?: number|null }[]} samples
 * @param {number} durationMs 잰 시간
 * @returns {{ frames, fps, msMedian, msP90, okFrames, okRatio, markersSeen, lagSource, lagMsMedian }}
 */
export function summarizeCamSamples(samples = [], durationMs = 0) {
  const frames = samples.length;
  const ms = samples.map((s) => s.ms);
  const okFrames = samples.filter((s) => s.ok).length;
  const span = frames >= 2 ? samples[frames - 1].t - samples[0].t : 0;
  return {
    frames,
    fps: span > 0 ? r1(((frames - 1) * 1000) / span) : durationMs > 0 && frames ? r1((frames * 1000) / durationMs) : null,
    msMedian: r1(median(ms)),
    msP90: r1(percentile(ms, 0.9)),
    okFrames,
    okRatio: frames ? Math.round((okFrames / frames) * 1000) / 1000 : null,
    markersSeen: okFrames > 0,
    // 융합 코어와 같은 기준: 촬영 시각(requestVideoFrameCallback captureTime)이 한 번이라도 오면 'capture', 아니면 추정
    lagSource: frames ? (samples.some((s) => Number.isFinite(s.tCaptureLocal)) ? 'capture' : 'estimated') : null,
    lagMsMedian: r1(median(samples.filter((s) => s.ok).map((s) => s.lagMs))),
  };
}

const ENGINES = ['fused', 'cam', 'gyro', 'aim', 'touch'];
const TIERS = ['T1', 'T2', 'T3', 'T4'];

/**
 * 폰이 보낸 기기 시험 결과를 정해진 칸만 남겨 정리한다 (서버). 모양이 틀리면 null.
 * 서버가 붙이는 칸(t, date, id)은 여기서 받지 않는다.
 */
export function sanitizeDeviceTest(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const deviceName = cleanDeviceName(raw.deviceName);
  if (!deviceName) return null;
  const sn = raw.sensor && typeof raw.sensor === 'object' ? raw.sensor : {};
  const sensor = {
    ok: bool(sn.ok) ?? false,
    failReason: str(sn.failReason, 40),
    hz: num(sn.hz, 0, 2000),
    noiseDegS: num(sn.noiseDegS, 0, 1e4),
    gravity: num(sn.gravity, 0, 100),
    unit: pick(sn.unit, ['deg', 'rad', 'unknown']),
    unitSource: str(sn.unitSource, 20),
    sign: sn.sign === 1 || sn.sign === -1 ? sn.sign : null,
    signSource: str(sn.signSource, 20),
    permission: bool(sn.permission),
  };
  let cam = null;
  if (raw.cam && typeof raw.cam === 'object') {
    const c = raw.cam;
    cam = {
      opened: bool(c.opened) ?? false,
      error: str(c.error, 40),
      lens: str(c.lens, 60),
      lensCandidates: num(c.lensCandidates, 0, 50),
      facing: str(c.facing, 20),
      videoW: num(c.videoW, 0, 10000), videoH: num(c.videoH, 0, 10000),
      videoOrientation: pick(c.videoOrientation, ['landscape', 'portrait', 'square']),
      screenOrientation: str(c.screenOrientation, 30),
      worker: bool(c.worker), rvfc: bool(c.rvfc),
      measureMs: num(c.measureMs, 0, 600000),
      frames: num(c.frames, 0, 1e6), fps: num(c.fps, 0, 1000),
      msMedian: num(c.msMedian, 0, 1e5), msP90: num(c.msP90, 0, 1e5),
      procAuto: bool(c.procAuto), procStart: num(c.procStart, 0, 4000), procEnd: num(c.procEnd, 0, 4000), procChanges: num(c.procChanges, 0, 1000),
      okFrames: num(c.okFrames, 0, 1e6), okRatio: num(c.okRatio, 0, 1), markersSeen: bool(c.markersSeen),
      lagSource: pick(c.lagSource, ['capture', 'estimated']), lagMsMedian: num(c.lagMsMedian, -1e4, 1e5),
    };
  }
  const tr = raw.tier && typeof raw.tier === 'object' ? raw.tier : {};
  const tier = {
    tier: pick(tr.tier, TIERS),
    engine: pick(tr.engine, ENGINES),
    reasons: Array.isArray(tr.reasons) ? tr.reasons.slice(0, 8).map((r) => str(r, 40)).filter(Boolean) : [],
    camMs: num(tr.camMs, 0, 1e5), camFrames: num(tr.camFrames, 0, 1e4), ms: num(tr.ms, 0, 1e6),
  };
  const ck = raw.clock && typeof raw.clock === 'object' ? raw.clock : {};
  const clock = { synced: bool(ck.synced) ?? false, offsetMs: num(ck.offsetMs, -1e12, 1e12), rttMs: num(ck.rttMs, 0, 1e6) };
  return {
    v: DEVICE_TEST_VERSION,
    deviceName,
    ua: str(raw.ua, 200),
    lang: str(raw.lang, 10),
    camMode: pick(raw.camMode, ['off', 'auto']),
    oneTap: bool(raw.oneTap),
    durationMs: num(raw.durationMs, 0, 600000),
    sensor, cam, tier, clock,
  };
}

// ── 운영자 표·문서 행 ──

const cell = (v) => String(v ?? '?').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim() || '?';
const q = (v, unit = '') => (v == null ? '?' : `${v}${unit}`);
const signText = (s) => (s === 1 ? '+' : s === -1 ? '−' : '?');
/** 기기시험.md '날짜' 칸 (서버가 저장할 때 붙인 date, 없으면 t를 ISO로) */
const dateText = (r) => r.date || (Number.isFinite(r.t) ? new Date(r.t).toISOString().slice(0, 16).replace('T', ' ') : '?');

export function sensorText(s) {
  if (!s) return '?';
  const base = `${q(s.hz)} / ${q(s.noiseDegS)} / ${s.unit && s.unit !== 'unknown' ? s.unit : '?'} / ${signText(s.sign)}`;
  return s.ok ? base : `${base} (FAIL ${s.failReason || '?'})`;
}
export function fallbackText(r) {
  const s = r.sensor || {};
  const e = r.tier?.engine;
  if (s.ok) return '없음';
  return `${e || '?'} (FAIL ${s.failReason || '?'})`;
}
export function camText(r) {
  if (r.camMode !== 'auto' || !r.cam) return '–';
  const c = r.cam;
  if (!c.opened) return `못 엶 (${c.error || '?'})`;
  return `${q(c.msMedian)} / ${q(c.fps)} / ${c.lens || '?'}`;
}
export function tierText(r) {
  const t = r.tier || {};
  const why = (t.reasons || []).join(', ');
  return `${t.tier || '?'}${t.engine ? ` ${t.engine}` : ''}${why ? ` (${why}${t.camMs != null ? `; 카메라 ${t.camMs}ms` : ''})` : ''}`;
}
/** 비고: 표 칸에 안 들어가는 기기 시험 값 */
export function noteText(r) {
  const parts = [`기기 시험 ${tierText(r)}`];
  const c = r.cam;
  if (r.camMode === 'auto' && c?.opened) {
    parts.push(`p90 ${q(c.msP90)}ms`);
    if (c.procStart != null) parts.push(`해상도 ${c.procStart}${c.procEnd != null && c.procEnd !== c.procStart ? `→${c.procEnd}` : ''}${c.procAuto ? ' 자동' : ''}`);
    parts.push(`렌즈 후보 ${q(c.lensCandidates)}`);
    if (c.videoW) parts.push(`영상 ${c.videoW}×${c.videoH}`);
    parts.push(c.markersSeen ? `인식 ${Math.round((c.okRatio || 0) * 100)}%` : '표식 안 보임');
    parts.push(`워커 ${c.worker ? '예' : '아니오'}`);
    if (c.lagSource) parts.push(`lag ${c.lagSource}`);
  }
  if (r.camMode === 'off') parts.push('카메라 모드 off');
  if (r.clock?.synced) parts.push(`시계 차 ${q(r.clock.offsetMs)}ms · 왕복 ${q(r.clock.rttMs)}ms`);
  return parts.join(' · ');
}

/** docs/기기시험.md '결과 표' 한 줄 (DOC_COLUMNS 순서). 시험에서 재지 않는 칸은 '?' */
export function markdownRow(r) {
  const cols = [
    r.deviceName, uaSummary(r.ua).label, dateText(r), sensorText(r.sensor), fallbackText(r),
    '?', '?', '?', '?', camText(r), noteText(r),
  ];
  return `| ${cols.map(cell).join(' | ')} |`;
}

const POSTURE_TEXT = { back: '사진 (뒷면)', top: '윗변', null: '–' };
/** docs/기기시험.md 'P3 융합 결과 표' 한 줄 (DOC_P3_COLUMNS 순서) */
export function markdownRowP3(r) {
  const e = r.tier?.engine;
  // camMode auto면 모든 등급이 사진 자세 (P3 Q1), off면 윗변, 터치는 없음
  const posture = e === 'touch' ? null : r.camMode === 'auto' ? 'back' : 'top';
  const oneTap = r.oneTap == null ? '?' : r.oneTap ? '예' : '아니오';
  const lag = r.cam?.lagSource ? `? (${r.cam.lagSource})` : '?';
  const cols = [
    r.deviceName, uaSummary(r.ua).label, dateText(r), tierText(r), POSTURE_TEXT[posture], oneTap, '?',
    '?', '?', '?', lag, '?', '?', '?', '?', noteText(r),
  ];
  return `| ${cols.map(cell).join(' | ')} |`;
}

const CSV_COLS = [
  ['date', (r) => dateText(r)], ['device', (r) => r.deviceName], ['os', (r) => uaSummary(r.ua).os], ['os_version', (r) => uaSummary(r.ua).osVersion],
  ['browser', (r) => uaSummary(r.ua).browser], ['cam_mode', (r) => r.camMode], ['tier', (r) => r.tier?.tier], ['engine', (r) => r.tier?.engine],
  ['tier_reasons', (r) => (r.tier?.reasons || []).join(' ')], ['tier_cam_ms', (r) => r.tier?.camMs], ['one_tap', (r) => r.oneTap],
  ['sensor_ok', (r) => r.sensor?.ok], ['sensor_fail', (r) => r.sensor?.failReason], ['sensor_hz', (r) => r.sensor?.hz], ['sensor_noise_deg_s', (r) => r.sensor?.noiseDegS],
  ['sensor_gravity', (r) => r.sensor?.gravity], ['sensor_unit', (r) => r.sensor?.unit], ['sensor_unit_source', (r) => r.sensor?.unitSource],
  ['sensor_sign', (r) => r.sensor?.sign], ['sensor_sign_source', (r) => r.sensor?.signSource],
  ['cam_opened', (r) => r.cam?.opened], ['cam_error', (r) => r.cam?.error], ['cam_lens', (r) => r.cam?.lens], ['cam_lens_candidates', (r) => r.cam?.lensCandidates],
  ['cam_video_w', (r) => r.cam?.videoW], ['cam_video_h', (r) => r.cam?.videoH], ['cam_video_orientation', (r) => r.cam?.videoOrientation], ['screen_orientation', (r) => r.cam?.screenOrientation],
  ['cam_worker', (r) => r.cam?.worker], ['cam_rvfc', (r) => r.cam?.rvfc], ['cam_frames', (r) => r.cam?.frames], ['cam_fps', (r) => r.cam?.fps],
  ['cam_ms_median', (r) => r.cam?.msMedian], ['cam_ms_p90', (r) => r.cam?.msP90], ['cam_proc_auto', (r) => r.cam?.procAuto], ['cam_proc_start', (r) => r.cam?.procStart],
  ['cam_proc_end', (r) => r.cam?.procEnd], ['cam_proc_changes', (r) => r.cam?.procChanges], ['cam_ok_ratio', (r) => r.cam?.okRatio], ['cam_markers_seen', (r) => r.cam?.markersSeen],
  ['cam_lag_source', (r) => r.cam?.lagSource], ['cam_lag_ms_median', (r) => r.cam?.lagMsMedian],
  ['clock_synced', (r) => r.clock?.synced], ['clock_offset_ms', (r) => r.clock?.offsetMs], ['clock_rtt_ms', (r) => r.clock?.rttMs], ['ua', (r) => r.ua],
];
const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** CSV (엑셀에서 한글이 깨지지 않게 BOM은 내려받을 때 붙인다) */
export function devtestsCsv(list) {
  return [CSV_COLS.map(([h]) => h).join(','), ...list.map((r) => CSV_COLS.map(([, f]) => csvCell(f(r))).join(','))].join('\n') + '\n';
}
