// 모든 운영 수치는 여기서 한 곳에 모아 둔다. 환경변수로 덮어쓸 수 있다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
const num = (key, fallback) => (env[key] !== undefined && env[key] !== '' ? Number(env[key]) : fallback);
/** 폰 입력 엔진 이름 (pointer.src와 같은 이름) */
export const ENGINES = ['aim', 'gyro', 'touch'];
/** 카메라 모드 (P2): 'off' = 표식 없음·cam 엔진 불가, 'auto' = 표식을 띄우고 cam 엔진 허용 (등급 자동 판단은 P3) */
export const CAM_MODES = ['off', 'auto'];
const envAimEngine = ENGINES.includes(env.AIM_ENGINE) ? env.AIM_ENGINE : null;
const envCamMode = CAM_MODES.includes(env.CAM_MODE) ? env.CAM_MODE : null;

// ── 화면 구조 (P0-3) ──
// 무대 = 프로젝터에 나가는 전체 화면 (일반적인 1080p 16:9 기준)
const stage = { w: 1920, h: 1080 };
// 그림 영역 = 관객이 그리는 곳 (무대 좌표, px). 위아래 140px는 띠
const paint = { x: 0, y: 140, w: 1920, h: 800 };
// 아래 띠의 왼쪽 안내 영역과 오른쪽 QR 영역 가로 길이 (px). 표식은 이 자리를 피한다.
const band = { guideW: 480, qrW: 360 };
const MARKER = { size: 120, margin: 10, minGap: 20, top: 8, bottom: 6 };

/**
 * 카메라 표식 자리: [id, x, y] (무대 좌표, 표식 왼쪽 위).
 * 위 띠는 가로 전체를 top칸으로, 아래 띠는 안내·QR 영역을 뺀 나머지를 bottom칸으로 나눠 각 칸 가운데에 둔다.
 */
export function markerLayout({ stage: st, paint: pa, band: bd, size, margin, minGap, top, bottom }) {
  const row = (x0, x1, n, y, id0) => {
    const cell = (x1 - x0) / n;
    if (cell - size < minGap) throw new Error(`표식 사이 여백이 ${minGap}px보다 좁습니다 (${x0}~${x1}, ${n}개)`);
    return Array.from({ length: n }, (_, i) => [id0 + i, Math.round(x0 + cell * i + (cell - size) / 2), y]);
  };
  const layout = [
    ...row(0, st.w, top, margin, 0),
    ...row(bd.guideW, st.w - bd.qrW, bottom, st.h - margin - size, top),
  ];
  // 띠 안에 들어가는지 확인 (그림 영역을 침범하면 안 됨)
  for (const [id, , y] of layout) {
    const inTop = y + size <= pa.y, inBottom = y >= pa.y + pa.h && y + size <= st.h;
    if (!inTop && !inBottom) throw new Error(`표식 ${id}이 띠 밖으로 나갑니다`);
  }
  return layout;
}
// 결과 (기본값 기준):
//   위 띠  [0,60,10] [1,300,10] [2,540,10] [3,780,10] [4,1020,10] [5,1260,10] [6,1500,10] [7,1740,10]   (칸 240px, 표식 사이 120px)
//   아래 띠 [8,510,950] [9,690,950] [10,870,950] [11,1050,950] [12,1230,950] [13,1410,950]          (480~1560px, 칸 180px, 표식 사이 60px)

export const config = {
  port: num('PORT', 3000),
  // QR 코드에 들어갈 공개 주소 (터널 주소). 비워 두면 요청 들어온 호스트를 그대로 쓴다.
  publicUrl: env.PUBLIC_URL || '',
  adminPassword: env.ADMIN_PASSWORD || 'gyeopbit',
  // 테스트·시연용 폰 주소 옵션(?reset, ?hue)을 여는 토큰. 비워 두면 그 옵션은 아무도 못 쓴다.
  debugToken: env.DEBUG_TOKEN || '',
  // 디버그 토큰 확인(/api/debug-check) 시도 제한: IP별로 windowMs 동안 max회를 넘으면 429. 카운터는 clearMs마다 비운다.
  debugCheckLimit: { max: 10, windowMs: 60 * 1000, clearMs: 5 * 60 * 1000 },
  // 표시 화면(/display) 소켓과 스냅샷 업로드를 여는 토큰.
  // 비워 두면: 개발 중에는 data/.display-token에 만들어 두고 다시 쓴다. 운영 모드(NODE_ENV=production)는 필수.
  displayToken: env.DISPLAY_TOKEN || '',
  timezone: env.TZ_NAME || 'Asia/Seoul',

  // 화면 구조: 무대 1920×1080 = 위 띠 + 그림 영역 1920×800 + 아래 띠
  stage,
  paint,
  band,
  // 카메라 표식 자리 (P2에서 실제 표식을 그림). 위 띠 8개(id 0~7), 아래 띠 6개(id 8~13)
  markers: {
    dict: 'ARUCO_MIP_36h12',
    size: MARKER.size,
    layout: markerLayout({ stage, paint, band, ...MARKER }),
  },
  // 투사면 실제 가로 길이(m). 과녁 크기(지름 20cm) 계산에 씀
  physicalWidthM: num('PHYSICAL_WIDTH_M', 3.0),

  // 캔버스 = 그림 영역 크기 (선 좌표 0~1의 기준). 서버 규칙(점 간격, 지우개 반지름)이 이 값을 쓴다.
  canvasW: paint.w,
  canvasH: paint.h,

  // 참여 규칙
  maxActive: num('MAX_ACTIVE', 10), // 동시에 그리는 최대 인원
  sessionMs: num('SESSION_MS', 10 * 60 * 1000), // 1인 참여 시간 (최대 10분)
  graceMs: num('GRACE_MS', 60 * 1000), // 연결이 끊겨도 자리를 지켜 주는 시간

  // 밝기 자동 균형 (CIE L*, 0~100)
  brightnessIntervalMs: num('BRIGHTNESS_INTERVAL_MS', 5000),
  brightnessStat: env.BRIGHTNESS_STAT || 'mean', // 'mean'(신청서) | 'median'(피치덱)
  recoveryEnter: num('RECOVERY_ENTER', 45), // 이 값 미만이면 회복 모드
  recoveryExit: num('RECOVERY_EXIT', 60), // 이 값 이상이면 기본 모드로 복귀
  lightnessBasic: [60, 80],
  lightnessRecovery: [85, 95],
  maxChroma: 75,

  // 그리기
  minPointDistPx: 2, // 이보다 가까운 점은 버림
  eraserRadiusPx: 36,
  widths: { s: 8, m: 18, l: 34 },
  styles: ['brush', 'marker', 'crayon'],

  // 지연 측정 (P0-2): 손 → 서버는 참여자별 최근 buffer개, 손 → 화면은 표시 화면이 reportMs마다 보고.
  // maxMs를 넘거나 음수인 값(시계 오차·멈춘 탭)은 버린다. 화면 보고가 staleMs 넘게 없으면 운영자 화면에 '–'.
  // 표시 화면은 최근 displayWindowMs 안에 그린 값만 모아 보고한다 (없으면 n: 0 → 운영자 화면 '–').
  latency: { buffer: 600, maxMs: 5000, reportMs: 5000, staleMs: 15000, displayWindowMs: 10000 },
  // 시계 맞추기 (폰·표시 화면): 접속할 때 rounds번, 페이지가 보이는 동안 resyncMs마다 resyncRounds번 (최단 왕복).
  // 새 offset이 이전과 jumpLogMs 넘게 다르면 브라우저 콘솔에 한 줄 남긴다.
  clock: { rounds: 5, resyncMs: 60 * 1000, resyncRounds: 3, jumpLogMs: 100 },

  // 과녁 테스트 (운영자 화면에서 켬): 지름 diameterM(m) 원 = diameterM × paint.w / physicalWidthM px.
  // minStrokeMs 이상 누른 획만 시도로 센다. 시험 획은 놓은 뒤 removeAfterMs에 지운다 (고정하지 않음).
  // distanceM = 운영자 화면 '측정 거리(m)' 기본값 (시도마다 함께 기록)
  targetTest: { diameterM: 0.2, minStrokeMs: 300, removeAfterMs: 500, sweepMs: 100, keep: 10000, distanceM: 3 },

  // ── 겨누기 입력 (P1) ──
  // 입력 엔진: 'aim'(기존 방향 센서) | 'gyro'(자이로 적분) | 'touch'.
  // 폰 주소 ?engine= → 이 값(AIM_ENGINE, 운영자 토글) 순서로 정한다. 운영자 토글은 새로 시작하는 참여부터 적용.
  // 개선 전(aim) 과녁 기준 측정이 끝날 때까지 기본은 'aim' (P1 결정 Q0 = 나). 끝나면 AIM_ENGINE=gyro로 바꾼다.
  aimEngine: envAimEngine || 'aim',
  // 카메라 모드 (P2, CAM_MODE): 'off'(기본) | 'auto'. 운영자 화면에서 바꾸면 data/settings.json에 남는다.
  camMode: envCamMode || 'off',
  // 운영자 설정의 출처 (data/settings.json이 없을 때). 우선순위는 파일 → 환경변수 → 기본값 (P2 Q2 = 가).
  // 측정 거리(targetTest.distanceM)는 환경변수가 없어 파일·기본값만.
  settingSources: {
    aimEngine: envAimEngine ? 'env' : 'default',
    camMode: envCamMode ? 'env' : 'default',
    targetDistanceM: 'default',
  },
  // 자이로 엔진 (public/phone/gyro-core.js). /api/config로 폰에 전달된다. 값의 뜻은 gyro-core.js GYRO_DEFAULTS 참고.
  gyro: {
    // 전송: 조준 중(버튼 안 누름)·그리는 중 최대 Hz. 조준 중엔 무대 좌표로 minMovePx 이상 움직였을 때만, 가만히 있으면 heartbeatMs마다 1번.
    sendHzAim: 30,
    sendHzDraw: 30,
    minMovePx: 0.5,
    heartbeatMs: 500,
    // 정지 패킷 (P2 V-2): 겨누는 중 minMovePx 미만 움직임이 stopAfterMs 이어지면 하트비트를 기다리지 않고 지금 위치를 1번 보낸다.
    // 표시 화면이 움직이던 속도로 외삽한 채 멈추지 않게 (모든 겨누기 엔진 aim·gyro·cam 공통)
    stopAfterMs: 100,
    // 출력 좌표(그림 영역 px)에 거는 One Euro 필터. 폰 주소 ?oe=minCutoff,beta로 덮어쓸 수 있다.
    oneEuro: { minCutoff: 1.2, beta: 0.03, dCutoff: 1.0 },
    kp: 1.0, // 중력 보정 이득 (1/s, Mahony식 상보 필터)
    gravity: 9.81,
    dynamicTolerance: 1.5, // 가속도 크기가 gravity ± 이 값을 벗어나면 그 샘플은 중력 보정을 하지 않는다 (m/s²)
    maxDtMs: 100, // 샘플 간격이 이보다 길거나 0 이하면 적분하지 않는다 (끊김)
    gapRecalibMs: 1000, // 보정 뒤 이보다 긴 끊김(화면 꺼짐 등)이 있으면 '다시 맞추기'를 띄운다
    // 바이어스 추정: windowMs 동안 ω가 평균에서 maxDevDegS 넘게 벗어나지 않고, 평균이 maxBiasDegS 이하이며,
    // 가속도 크기의 표준편차가 maxAccStd 이하이면 정지로 보고 그 평균을 바이어스로 (tauMs로 천천히) 갱신한다. 그리는 중엔 갱신하지 않음.
    still: { windowMs: 700, maxDevDegS: 0.6, maxBiasDegS: 3, maxAccStd: 0.15, tauMs: 500 },
    // 센서 점검 (참여 직후, 화면엔 '준비 중…'). noise는 durationMs 안에서 가장 조용한 noiseWindowMs 구간의 ω 표준편차
    check: { durationMs: 1500, minHz: 30, gravityMin: 8.5, gravityMax: 11, maxNoiseDegS: 3, noiseWindowMs: 300 },
    // 보정: 빨리 시작(중앙 1점)은 가로 시야각 defaultFovXDeg로 감도를 정한다. 2점 보정 감도가 기본값의 kRange 배를 벗어나거나
    // 두 점 사이 각도가 minAngleDeg 미만이면 다시 받는다. tapAvgMs = 탭 순간 조준 방향을 평균 내는 시간
    calib: { defaultFovXDeg: 40, kRange: [0.3, 3], minAngleDeg: 5, tapAvgMs: 100 },
    behindDot: 0.05, // 조준 방향과 기준 방향의 내적이 이 값 이하면(뒤쪽) 위치를 갱신하지 않고 outside
    // 어긋남 감지: 버튼을 안 누른 채 커서가 range 밖에 holdMs 이상 머물면 알림 칩. 마지막 보정 후 quietAfterMs가 지나면 칩을 띄우지 않는다.
    lost: { range: [-0.25, 1.25], holdMs: 1500, quietAfterMs: 5 * 60 * 1000 },
    // pointer.q: 2점 보정 + 센서 점검 통과 / 빨리 시작 보정 / 어긋남(커서가 lost.range 밖)
    quality: { full: 1.0, quick: 0.5, lost: 0.3 },
    // 자동 판별 (gyro-core.js 참고)
    //  중력 부호: signWindowMs 동안 가만히 있을 때(원시 |ω| < signMaxRawOmega) 가속도와 deviceorientation beta·gamma의 '위'를 비교.
    //    signMinVotes개를 못 모으면 signMaxWaitMs에 있는 값으로(없으면 쥐는 자세로) 정한다.
    //  rotationRate 단위: 중력 방향이 unitMinAngleDeg 이상 바뀐 구간(보정 두 탭 사이는 unitTapMinAngleDeg)에서
    //    적분 각도 ÷ 중력 방향 변화 ≈ 1이면 deg/s, ≈ 0.0175면 rad/s. 움직임 구간은 unitVotes번 같은 결과가 나와야 정한다.
    detect: { signWindowMs: 1000, signMinVotes: 10, signMaxWaitMs: 3000, signMaxRawOmega: 30, unitMinAngleDeg: 12, unitTapMinAngleDeg: 5, unitVotes: 3 },
  },
  // 폰 한 대(소켓)당 pointer 상한 (토큰 버킷, 초당 perSec개). 넘치는 것(플러딩)은 버린다.
  pointerLimit: { perSec: 45 },
  // 서버 → 표시 화면 커서 묶음 전송 주기 (ms). 33ms = 30fps
  cursorMs: 33,
  // '내 커서 찾기' 확산 링: 사람당 minIntervalMs에 1번, 표시 화면에서 durationMs 동안
  pulse: { minIntervalMs: 2000, durationMs: 1200 },
  // 표시 화면 커서 보간 (public/shared/interp.js): serverNow() − delay 시각의 위치를 그린다.
  // delay = 기본 delayMs, 평균 도착 간격 × gapFactor가 더 크면 그만큼 (minDelayMs~maxDelayMs).
  // 최신 샘플 뒤로는 maxExtrapMs까지만 외삽하고, 그 뒤 returnMs에 걸쳐 마지막 샘플 위치로 되돌아온다 (P2 V-2).
  // 샘플 간격이 jumpGapMs를 넘으면 보간 없이 바로 이동.
  cursorInterp: { keep: 4, delayMs: 70, minDelayMs: 40, maxDelayMs: 120, gapFactor: 1.5, maxExtrapMs: 50, jumpGapMs: 300, returnMs: 80 },

  // 저장
  autosaveMs: num('AUTOSAVE_MS', 60 * 1000),
  snapshotMs: num('SNAPSHOT_MS', 10 * 1000),
  // URL.pathname은 Windows에서 '/C:/...'가 되고 공백·한글이 %인코딩되므로 fileURLToPath로 바꾼다.
  dataDir: path.resolve(env.DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url))),

  // 선택: Supabase (재방문 시 같은 색). 비워 두면 기기 내 저장만 사용
  supabaseUrl: env.SUPABASE_URL || '',
  supabaseAnonKey: env.SUPABASE_ANON_KEY || '',
};
