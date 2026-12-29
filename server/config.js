// 모든 운영 수치는 여기서 한 곳에 모아 둔다. 환경변수로 덮어쓸 수 있다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
const num = (key, fallback) => (env[key] !== undefined && env[key] !== '' ? Number(env[key]) : fallback);
/** 폰 입력 엔진 이름 (pointer.src와 같은 이름). cam(P2 실험)·fused(P3 융합)는 camMode가 auto일 때만 고를 수 있다 */
export const ENGINES = ['aim', 'gyro', 'touch', 'cam', 'fused'];
/** 운영자가 고를 수 있는 기본 엔진 (P3): 엔진 + 'auto' (폰마다 기기 등급 판단, public/phone/capability.js) */
export const ENGINE_CHOICES = [...ENGINES, 'auto'];
/** 카메라 모드 auto일 때만 고를 수 있는 것 */
export const CAM_ONLY_ENGINES = ['cam', 'fused', 'auto'];
/** 카메라 모드 (P2): 'off' = 표식 없음·cam 엔진 불가, 'auto' = 표식을 띄우고 cam 엔진 허용 (등급 자동 판단은 P3) */
export const CAM_MODES = ['off', 'auto'];
const envAimEngine = ENGINE_CHOICES.includes(env.AIM_ENGINE) ? env.AIM_ENGINE : null;
const envCamMode = CAM_MODES.includes(env.CAM_MODE) ? env.CAM_MODE : null;

// ── 화면 구조 (P0-3) ──
// 무대 = 프로젝터에 나가는 전체 화면 (일반적인 1080p 16:9 기준)
const stage = { w: 1920, h: 1080 };
// 그림 영역 = 관객이 그리는 곳 (무대 좌표, px). 위아래 140px는 띠
const paint = { x: 0, y: 140, w: 1920, h: 800 };
// 아래 띠의 왼쪽 안내 영역과 오른쪽 QR 영역 가로 길이 (px). 표식은 이 자리를 피한다.
const band = { guideW: 480, qrW: 360 };
// 카메라 표식 (P2 X): 한 변 size px 표식(검은 테두리 포함, ARUCO_MIP_36h12 = 8칸 → 칸 14px)을
// 사방 quiet px 흰 여백과 함께 (size + 2·quiet) = 140px 흰 사각형 위에 둔다. 흰 사각형은 띠 높이(140)를 꽉 채운다.
// Q4(112/14 대 120/10)는 합성 시험 결과를 보고 정한다. 답이 오기 전까지 112/14.
const MARKER = { size: 112, quiet: 14, minGap: 20, top: 8, bottom: 6 };

/**
 * 카메라 표식 자리: [id, x, y] (무대 좌표, 표식 = 검은 정사각형의 왼쪽 위).
 * 위 띠는 가로 전체를 top칸으로, 아래 띠는 안내·QR 영역을 뺀 나머지를 bottom칸으로 나눠 각 칸 가운데에 둔다.
 * 흰 사각형(사방 quiet)이 띠 안에 들어가고, 흰 사각형끼리 minGap 이상 떨어지며, 아래 띠에서는 안내·QR 자리를 피해야 한다.
 */
export function markerLayout({ stage: st, paint: pa, band: bd, size, quiet, minGap, top, bottom }) {
  const box = size + 2 * quiet; // 흰 사각형 한 변
  const row = (x0, x1, n, y, id0) => {
    const cell = (x1 - x0) / n;
    if (cell - box < minGap) throw new Error(`표식 흰 여백 사이가 ${minGap}px보다 좁습니다 (${x0}~${x1}, ${n}개)`);
    return Array.from({ length: n }, (_, i) => [id0 + i, Math.round(x0 + cell * i + (cell - size) / 2), y]);
  };
  const layout = [
    ...row(0, st.w, top, quiet, 0),
    ...row(bd.guideW, st.w - bd.qrW, bottom, st.h - quiet - size, top),
  ];
  // 흰 사각형이 띠 안에 들어가는지 (그림 영역을 침범하면 안 됨), 아래 띠는 안내·QR 자리 밖인지
  for (const [id, x, y] of layout) {
    const y0 = y - quiet, y1 = y + size + quiet;
    const inTop = y0 >= 0 && y1 <= pa.y, inBottom = y0 >= pa.y + pa.h && y1 <= st.h;
    if (!inTop && !inBottom) throw new Error(`표식 ${id}이 띠 밖으로 나갑니다`);
    if (inBottom && (x - quiet < bd.guideW || x + size + quiet > st.w - bd.qrW)) throw new Error(`표식 ${id}이 안내·QR 자리와 겹칩니다`);
  }
  return layout;
}
// 결과 (기본값 112/14 기준, 흰 사각형 = 표식 − 14px):
//   위 띠  [0,64,14] [1,304,14] [2,544,14] [3,784,14] [4,1024,14] [5,1264,14] [6,1504,14] [7,1744,14]
//          (칸 240px, 흰 사각형 50~190 … 1730~1870, 흰 사각형 사이 100px)
//   아래 띠 [8,514,954] [9,694,954] [10,874,954] [11,1054,954] [12,1234,954] [13,1414,954]
//          (480~1560px를 6칸, 칸 180px, 흰 사각형 500~1540, 사이 40px. 안내 0~480·QR 1560~1920과 안 겹침)

/**
 * 보정 점 (P2 X-4): 그림 영역 가로·세로 10/50/90% 3×3 = 9개 (무대 좌표 px). 녹화 시험에서 오차를 재는 기준점.
 * 검은 원 지름 dot px + 흰 테두리 ring px. 커서 층(DOM)에 그리므로 캔버스·명도·스냅샷에 섞이지 않는다.
 */
export function calibDotsLayout(pa, fr = [0.1, 0.5, 0.9]) {
  const out = [];
  for (const fy of fr) for (const fx of fr) out.push([Math.round(pa.x + fx * pa.w), Math.round(pa.y + fy * pa.h)]);
  return out;
}

export const config = {
  port: num('PORT', 3000),
  // 서버가 열리는 주소 (P6 Fly). HOST가 있으면 그것, 운영 모드(NODE_ENV=production)는 0.0.0.0 (Fly 프록시가 들어오는 곳).
  // 비워 두면(개발) Node 기본(::, 이중 스택)이라 localhost가 IPv4·IPv6 어느 쪽으로 풀려도 열린다
  host: env.HOST || (env.NODE_ENV === 'production' ? '0.0.0.0' : ''),
  // 직접 HTTPS (P4 AM, docs/현장_HTTPS.md): 인증서·키 파일(PEM) 경로를 둘 다 주면 node:https로 연다 (Socket.io도 같은 서버).
  //  redirectPort: 0이 아니면 그 포트에서 http로 들어온 요청을 https로 넘긴다 (예: 80 → 443). 비우면 넘기지 않음
  https: { cert: env.HTTPS_CERT || '', key: env.HTTPS_KEY || '', redirectPort: num('HTTP_REDIRECT_PORT', 0) },
  // QR 코드에 들어갈 공개 주소 (터널 주소). 비워 두면 data/settings.json의 publicUrl(운영자 API·npm run tunnel, P4 AL-1),
  // 그것도 없으면 요청 들어온 호스트를 그대로 쓴다. 이 환경변수가 있으면 늘 이것이 먼저다.
  publicUrl: env.PUBLIC_URL || '',
  // 터널 자동 실행 (P4 AL-2, scripts/tunnel.mjs: npm run dev:phone · npm run tunnel)
  //  urlWaitMs: cloudflared 출력에서 https://….trycloudflare.com 주소를 기다리는 시간
  //  재시작: 터널이 끊기면 maxRestarts번까지 다시 띄운다. 기다리는 시간 = min(maxDelayMs, baseDelayMs × 2^(n−1))
  //  stableMs 넘게 살아 있던 터널이 끊기면 횟수를 처음부터 다시 센다
  //  registerWaitMs: 주소가 나온 뒤 '연결됨'(Registered tunnel connection)을 기다리는 최대 시간. 새 주소는 DNS가 퍼지기 전에
  //   폰으로 열면 '주소를 찾을 수 없음'이 폰에 한동안 기억되므로, 연결된 다음에 QR을 바꾼다 (이 시간이 지나면 그냥 바꾼다)
  tunnel: { urlWaitMs: 30000, maxRestarts: 5, baseDelayMs: 2000, maxDelayMs: 30000, stableMs: 60000, registerWaitMs: 10000 },
  adminPassword: env.ADMIN_PASSWORD || 'gyeopbit',
  // 기기 시험 (P4 AN, 폰 ?test=device): 카메라를 재는 시간, 접속 하나당 보낼 수 있는 건수, 운영자 표에 보이는 최대 건수
  //  namesMax: 기기 시험 화면 '이전 기종 이름 고르기' 목록 길이 (P5 AT-1, 최근 것부터)
  devtest: { camMeasureMs: 10000, maxPerSocket: 20, listMax: 500, namesMax: 60 },
  // 측정 시험 (P4 AO, 운영자 '측정 시험' 탭 → data/measure/날짜.jsonl)
  //   sendHz: 시험 중 폰 전송 고정 횟수/초 (0.5px 생략·하트비트 없음)
  //   stillMs·driftMs·longMs: 정지 떨림·흐름·10분 시험 길이 (가림은 운영자가 끝냄)
  //   minuteMs: 10분 시험에서 폰 수치(카메라 Hz·해상도·ms·배터리)를 묻는 간격
  //   driftWindowMs: 흐름의 처음·마지막 평균 구간, ackMs: 폰 대답 기다리는 시간
  //   minSamples: 이보다 적으면 결과에 enough: false (결정 보드가 안 씀)
  //   marginMs: 남은 참여 시간이 시험 길이 + 이만큼 안 되면 시작 거절 ('작가 지정'으로 시간 제한 끄기)
  //   maxSamples: 한 시험에서 모으는 좌표 최대 개수 (10분 × 30Hz = 18000), listMax: 운영자 표 최대 건수
  measure: { sendHz: 30, stillMs: 10000, driftMs: 60000, longMs: 600000, minuteMs: 60000, driftWindowMs: 1000, ackMs: 3000, minSamples: 20, marginMs: 15000, maxSamples: 20000, listMax: 300 },
  // 결정 보드 통과 기준 (P4 AP). 값은 docs/겹빛_입력정확도_개발계획.md P1-7·P3-6 표와 같다 (바꾸면 문서도 같이)
  //   targetMinN: 과녁은 거리마다 최근 이만큼의 시도로 성공률을 내고, 이보다 적으면 '데이터 부족'
  //   movedMinN: 옆으로 1m 이동 후 과녁 최소 시도 (지시서 20회. docs/기기시험.md는 10회라고 적혀 있어 팀 확인 필요)
  //   distanceTolM: 측정 거리 맞춤 허용 (4m 시험에 3.9m를 넣어도 같은 거리로 봄)
  //   p36.movedDropPp: 이동 후 성공률이 이동 전보다 이 %p 넘게 떨어지면 미달
  //   p4_3Engine: P4-3 권장 결정이 보는 엔진 (P3-6은 융합 기준)
  //   postureSplit: 쥐는 자세(top 윗변 / back 사진 자세)로 열을 나누는 엔진 (P5 AT-2). gyro → gyro·top, gyro·back
  //   offBasis: camMode off 권장(·현장 대기)의 근거 열. off면 관객은 윗변 자세 자이로로 그린다
  criteria: {
    engines: ['aim', 'gyro', 'cam', 'fused'],
    postureSplit: ['gyro'],
    offBasis: 'gyro·top',
    targetMinN: 20,
    movedMinN: 20,
    distanceTolM: 0.25,
    p17: { stillRmsPx: 4, stillDistanceM: 4, driftPct: 3, driftDistanceM: 3, targetRate: 0.85, targetDistancesM: [3, 5], latencyP95Ms: 120 },
    p36: { targetRate: 0.9, targetDistancesM: [3, 5], movedDropPp: 10, longRecalibMax: 0, longLockRatio: 0.9, occlusionLockRatio: 0.8, occlusionPeople: 5, stillVsCamPct: 50 },
    p4_3Engine: 'fused',
  },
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
  // 카메라 표식 (P2). 위 띠 8개(id 0~7), 아래 띠 6개(id 8~13). quiet = 사방 흰 여백(px)
  markers: {
    dict: 'ARUCO_MIP_36h12',
    size: MARKER.size,
    quiet: MARKER.quiet,
    layout: markerLayout({ stage, paint, band, ...MARKER }),
  },
  // 보정 점 9개 (무대 좌표). 운영자 화면 '보정 점' 또는 표시 화면 G 키로 켠다. 녹화 파일에도 들어간다
  calibDots: { points: calibDotsLayout(paint), dot: 24, ring: 8 },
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
  minUndoMs: 150, // 개선안: 되돌리기 연타 간격 (이보다 빠르면 무시)
  widths: { s: 8, m: 18, l: 34 },
  styles: ['brush', 'marker', 'crayon', 'watercolor', 'spray', 'bleed'], // 개선안: 수채(watercolor)·스프레이(spray)·번짐(bleed) 추가
  // 개선안: 겹침 감지 (server/overlap.js). 칸 크기 px, 같은 자리 알림 간격, 새 자리로 볼 거리 px
  overlap: { cellPx: 12, keep: 4, minIntervalMs: 700, minDistPx: 90, maxPartners: 24 },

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
  // P3: 'fused'(융합)·'auto'(기기 등급 판단)도 고를 수 있다 (camMode auto일 때만). 파일·환경변수 어디에도 엔진이 없고
  // camMode가 auto면 기본은 'auto' (server/settings.js). 운영자가 카메라를 auto로 켜면 엔진도 'auto'가 된다.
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
  roster: { max: num('ROSTER_MAX', 150) }, // 큰 화면 위 띠 명단에 도는 최대 인원 (최근 순, 3차 피드백)
  cursorMs: 33,
  // '내 커서 찾기' 확산 링: 사람당 minIntervalMs에 1번, 표시 화면에서 durationMs 동안
  pulse: { minIntervalMs: 2000, durationMs: 1200 },
  // 표시 화면 커서 보간 (public/shared/interp.js): serverNow() − delay 시각의 위치를 그린다.
  // delay = 기본 delayMs, 평균 도착 간격 × gapFactor가 더 크면 그만큼 (minDelayMs~maxDelayMs).
  // 최신 샘플 뒤로는 maxExtrapMs까지만 외삽하고, 그 뒤 returnMs에 걸쳐 마지막 샘플 위치로 되돌아온다 (P2 V-2).
  // 샘플 간격이 jumpGapMs를 넘으면 보간 없이 바로 이동.
  cursorInterp: { keep: 4, delayMs: 70, minDelayMs: 40, maxDelayMs: 120, gapFactor: 1.5, maxExtrapMs: 50, jumpGapMs: 300, returnMs: 80 },

  // 카메라 추적 (P2, 실험 엔진 cam). 앞부분은 public/phone/camtrack-core.js의 CAM_DEFAULTS와 같아야 한다 (테스트가 확인).
  // 영상은 폰 안에서만 처리하고, 서버로는 조준점만 간다. 단위: 영상 px = 처리 해상도(짧은 변 procShort) 기준
  cam: {
    procShort: num('CAM_PROC_SHORT', 480), // 처리 해상도 짧은 변 (자동 조절의 시작값). 폰 주소 ?campx=로 고정할 수 있음
    maxHamming: 0, // 비트 오류 허용 (0 = 사전과 정확히 같아야)
    ransacPx: 3, // 표식 2개 이상일 때 RANSAC 인라이어 재투영 오차
    ransacIters: 200,
    maxRms: 2.0, // 재투영 RMS가 이보다 크면 그 프레임을 버림
    minMarkerPx: 14, // 가장 큰 표식 한 변이 이보다 작으면 버림
    refine: true, // 꼭짓점 부분 화소 다듬기
    roi: true, // 처리 시간 중앙값이 roiSlowMs를 넘으면 이전 표식 영역(+roiMargin)부터 찾기
    roiSlowMs: 60,
    roiMargin: 0.3,
    statWindow: 60, // 처리 시간 중앙값·p90을 낼 최근 프레임 수
    // q = min + (1 − min) × min(1, n/fullMarkers) × (1 − rms/maxRms) × min(1, 표식px/fullPx) × (1 − aimStd/maxAimStdPx). 그림 영역 밖이면 min
    q: { min: 0.3, fullMarkers: 4, fullPx: 28 },
    adaptive: { kernel: 2, threshold: 7 }, // 1차 이진화 (js-aruco2 기본)
    adaptive2: { kernel: 4, threshold: 4 }, // 표식이 2개 미만이면 2차 이진화
    sharpen: 3, // 비트 읽기 되돌리기 세기
    cornerSigmaPx: 0.3, // 조준점 불확실성 계산의 꼭짓점 흔들림 (영상 px)
    maxAimStdPx: 10, // 조준점 표준편차(그림 영역 px)가 이보다 크면 버림
    aimStdMaxMarkers: 6,
    // 폰(camtrack.js)만 쓰는 값
    // 처리 해상도 자동 조절 (P3 AD-2). procShort에서 시작해 steps 사이를 한 칸씩 오간다. 폰 주소 ?campx=가 있으면 끈다.
    //  최근 windowMs 동안의 결과로: 올리기 = (표식 한 칸 maxMarkerPx/8 < upCellPx 또는 인식률 < upOkRatio) 이고 처리 ms 중앙값 ≤ upMaxMs,
    //  내리기 = 처리 ms 중앙값 > downMs. 바꾼 뒤 holdMs 동안은 다시 바꾸지 않는다. 카메라 영상의 짧은 변보다 크게는 올리지 않는다.
    procAuto: true,
    procAutoRule: { steps: [480, 640, 720], windowMs: 2000, holdMs: 3000, upCellPx: 3.5, upOkRatio: 0.7, upMaxMs: 35, downMs: 60 },
    lensDenylist: ['ultra', '초광각', 'tele', '망원', '0.5', 'depth'], // 이 말이 이름에 들어간 렌즈는 고르지 않음
    frontWords: ['front', '전면', 'facing front'],
    backWords: ['back', 'rear', '후면', 'environment', 'facing back'],
    mainThreadMaxFps: 8, // 모듈 워커가 없으면 메인 스레드에서 이 횟수 이하로
    captureLagMs: 60, // requestVideoFrameCallback이 없을 때 촬영 시각 = 도착 − 이 값
    hfovDeg: 50, // 카메라 가로 시야각 기본값 (P3 융합 감도 초기화 f = (영상 가로/2)/tan(이 값/2)). ?debug=cam '시야각 측정' 값이 있으면 그것을 쓴다
    oneEuro: { minCutoff: 1.0, beta: 0.02, dCutoff: 1.0 }, // 그림 영역 px 단위
    lostMs: 500, // 표식을 이만큼 못 보면 보내기를 멈추고 안내 (그리는 중이면 획을 끝냄)
    recFps: 6, // 디버그 '10초 녹화' 프레임 수/초
    recSeconds: 10,
    bandingSeconds: 3, // 디버그 '줄무늬 검사' 시간
    bandingWarn: 0.12, // 행 평균 흔들림이 이 비율을 넘으면 '줄무늬 큼'
  },

  // 자이로 + 카메라 융합 (P3, public/phone/fusion-core.js FUSION_DEFAULTS와 같은 값. test/fusion.test.js가 확인)
  // 출력 = 자이로 탄젠트 × 감도 + 카메라 보정값 o. 자세한 계산은 fusion-core.js 머리말.
  fusion: {
    camHz: 12, // T1(융합)에서 카메라 처리 상한 (배터리·발열)
    minQ: 0.5, // 첫 결과(기준 잡기)에 필요한 카메라 q
    outlierFrac: 0.08, // |r − o 예측| > 그림 가로 × 이 값이면 튀는 값으로 버림
    relockCount: 3, // 서로 가까운 튀는 값이 이만큼 연속이면 즉시 다시 맞춤(relock)
    measSigmaPx: 3, // q = 1일 때 카메라 조준점 잡음 (그림 영역 px). 측정 잡음 = (이 값 / q)²
    accNoise: 9, // o의 가속 잡음 (px/s², 서 있을 때). q = 1·12Hz에서 정상상태 위치 게인 ≈ 0.3
    accNoiseMoving: 500, // 걷는 중 (자리 이동을 따라감)
    moveAcc: 0.35, // 선형 가속도(m/s², 150ms 평균)가 이보다 크면 걷는 중
    moveHoldMs: 600,
    moveNis: 4, // 카메라가 예측과 계속 어긋남(정규화한 잔차 제곱의 지수 평균 > 이 값)도 걷는 중으로 봄 (가속도가 작은 일정한 걷기). 0이면 끔
    nisEma: 0.3,
    nisMax: 10, // 결과 하나가 걷는 중 판단에 주는 몫의 상한 (튀는 값 하나로 걷는 중이 되지 않게)
    huber: 3, // 정규화한 잔차가 이 배수(σ)를 넘는 결과는 무게를 줄임 (문턱 안의 튀는 값이 o를 끌고 가지 않게). 0이면 끔
    smoothMs: 120, // 화면 o가 목표를 따라가는 시간 상수 (흐름 속도만큼은 미리 옮김)
    smoothMovingMs: 30,
    maxCorrDrawFrac: 0.04, // 그리는 중 화면 o 변화 속도 상한 (초당 그림 가로 × 이 값)
    maxVelFrac: 1,
    oneEuro: null, // 출력 p에 One Euro를 걸려면 { minCutoff, beta, dCutoff } (실기기 자이로 잡음이 크면). 기본은 끔: 그리는 중 늦어진다
    heading: { gain: 0.1, maxDeg: 0.5 }, // 벽 법선 방향(자이로 수평 흐름) 거르기 게인, 기준을 옮기는 차이(도)
    lag: { defaultMs: 60, maxMs: 200, stepMs: 10, windowMs: 3000, ema: 0.3, minMotionPx: 60, minResults: 8 }, // 촬영 시각이 없을 때 지연 추정
    // 감도 K = ρ × 벽까지 거리(호모그래피, 결과마다 distGain으로 거름, 걷는 중 distGainMoving). ρ(가정한 시야각의 오차)는 최근 window개
    // 결과 최소제곱을 칼만 필터로 모은다: 처음 불확실성 rhoSigma, 결과마다 rhoQ만큼만 다시 풀림. range 안, 한 번에 maxStep 이하.
    // K가 refilterFrac보다 많이 바뀌면 창의 결과로 o 필터를 다시 돌린다
    k: { window: 30, minRows: 8, minDg: 0.01, range: [0.5, 2], maxStep: 0.1, rhoSigma: 0.3, rhoQ: 0.0005, refilterFrac: 0.003, distGain: 0.1, distGainMoving: 0.5 },
    states: { lockedMs: 300, coastMs: 1500, holdMs: 10000, retryMs: 2000 }, // LOCKED / COAST / HOLD / FALLBACK 경계, FALLBACK 재시도 간격
    q: { coast: 0.7, fallback: 0.5 }, // pointer.q: COAST = 0.7 × 마지막 카메라 q, HOLD·FALLBACK = 0.5
    slowMs: 100, // 처리 ms 중앙값(최근 10개)이 이보다 크면 FALLBACK
    gyroKeepMs: 2000,
    // 기기 등급 (capability.js): 인식 시험 tierFrames장의 처리 ms 중앙값 ≤ tierMaxMs면 카메라 가능. 시작 탭 뒤 최대 tierWaitMs
    tierMaxMs: 100,
    tierFrames: 10,
    tierWaitMs: 2000,
    aimstateMs: 1000, // 폰 → 서버 조준 상태 요약 간격 (aimstate)
  },

  // 전시 규모 가정 (P5 AU-1): 하루 참여 인원 × 1인 평균 획 × 획당 평균 점 × 날 수
  //   기본 300 × 40 × 150 × 5 = 60,000획 · 9,000,000점. scripts/scale-test.mjs의 합성 규모, 현장 점검의 '5일 예상 디스크 사용량'에 쓴다.
  //   운영자 '고급 설정'(scale.*)이나 환경변수(SCALE_PEOPLE_PER_DAY 등)로 바꾼다
  scale: {
    peoplePerDay: num('SCALE_PEOPLE_PER_DAY', 300),
    strokesPerPerson: num('SCALE_STROKES_PER_PERSON', 40),
    pointsPerStroke: num('SCALE_POINTS_PER_STROKE', 150),
    days: num('SCALE_DAYS', 5),
    hoursPerDay: num('SCALE_HOURS_PER_DAY', 8), // 현장 점검 디스크 예상 (스냅샷 수)
  },

  // 저장
  //  autosaveMs: 상태(current.json: 번호·구운 층·색) 저장 간격. 마른 획은 마르는 순간 기록 파일에 덧붙인다 (P5 AU-3, Q3 가)
  autosaveMs: num('AUTOSAVE_MS', 60 * 1000),
  // 구운 층 (P5 AU-3, Q2 가)
  //  every: 마지막 구운 층 뒤로 이만큼 마른 획이 쌓이면 표시 화면에 지금 그림을 올려 달라고 한다 (새로고침 = 구운 층 + 이만큼 이하)
  //  retryMs: 요청에 답이 없으면 다시 묻는 간격 · fullMaxDry: canvas:full에 획을 직접 싣는 최대 수 (나머지는 기록 범위 주소)
  //  memMax: 서버 메모리에 두는 마른 획 최대 수. 넘으면 (이미 기록 파일에 쓴 것만) fullMaxDry개만 남기고 뺀다.
  //          표시 화면이 오래 굽지 못해도(꺼짐 등) 서버 메모리가 늘지 않게. 시작할 때도 fullMaxDry개만 올린다
  //  wetSaveMs: 그리는 중인 획 저장 간격 (강제 종료 때 이만큼만 잃음) · maxBytes: 구운 층 PNG 최대 크기
  //  loadBudgetMs·repairBudgetMs: 표시 화면이 한 프레임에 다시 그리는 데 쓰는 최대 시간 (처음 열기 / 삭제 뒤 고치기: 화면이 보이는 동안이라 짧게)
  // 표시 화면 자동 회복 (P5 AW)
  //  noFrameMs: 화면이 보이는데 이만큼 프레임이 없으면 스스로 새로고침 (투사 보정은 저장소·서버에, 전체 화면은 키오스크가 유지)
  //  glRestoreWaitMs: WebGL 컨텍스트를 잃은 뒤 되살아나기를 기다리는 시간 (넘으면 새로고침) · healthMs: 서버에 상태 보고 간격
  //  kioskStaleMs: scripts/display-kiosk.mjs가 이만큼 상태 보고가 없으면 브라우저를 다시 띄움
  // 폰 (P5 AW): 서버 연결이 이만큼 넘게 끊기면 'QR 코드를 다시 찍어 주세요' (터널을 다시 열어 주소가 바뀌었을 수 있음)
  phone: { lostLongMs: 20 * 1000 },
  // 백업 (P5 AY-3): BACKUP_DIR가 있으면 firstDelayMs 뒤 한 번, 그 뒤 everyMs마다 data/canvas·inputlog·measure·settings를
  //  BACKUP_DIR/<날짜_시각>/로 (바뀐 파일만 복사, backup.json이 전체 목록). 되살리기: scripts/restore.mjs <폴더>
  backup: { dir: env.BACKUP_DIR || '', everyMs: num('BACKUP_EVERY_MS', 60 * 60 * 1000), firstDelayMs: 60 * 1000 },
  // QR (P5 AX-2): 폰 주소에 openExternalBrowser=1을 붙인다 (LINE이 앱 안 브라우저 대신 바깥 브라우저로 엶. 다른 앱·카메라는 무시).
  //  QR_OPEN_EXTERNAL=0이면 P4처럼 공개 주소 + '/'만
  qr: { openExternalBrowser: env.QR_OPEN_EXTERNAL !== '0' },
  display: { watchdog: { noFrameMs: 10 * 1000, glRestoreWaitMs: 10 * 1000, healthMs: 5 * 1000, kioskStaleMs: 45 * 1000 } },
  bake: { every: 2000, retryMs: 30 * 1000, fullMaxDry: 2000, memMax: 6000, wetSaveMs: 10 * 1000, maxBytes: 40e6, loadBudgetMs: 40, repairBudgetMs: 10 },
  snapshotMs: num('SNAPSHOT_MS', 10 * 1000),
  // URL.pathname은 Windows에서 '/C:/...'가 되고 공백·한글이 %인코딩되므로 fileURLToPath로 바꾼다.
  dataDir: path.resolve(env.DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url))),

  // 선택: Supabase (재방문 시 같은 색). 비워 두면 기기 내 저장만 사용
  supabaseUrl: env.SUPABASE_URL || '',
  supabaseAnonKey: env.SUPABASE_ANON_KEY || '',
};
