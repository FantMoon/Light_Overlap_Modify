// 모든 운영 수치는 여기서 한 곳에 모아 둔다. 환경변수로 덮어쓸 수 있다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
const num = (key, fallback) => (env[key] !== undefined && env[key] !== '' ? Number(env[key]) : fallback);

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
  latency: { buffer: 600, maxMs: 5000, reportMs: 5000, staleMs: 15000 },

  // 과녁 테스트 (운영자 화면에서 켬): 지름 diameterM(m) 원 = diameterM × paint.w / physicalWidthM px.
  // minStrokeMs 이상 누른 획만 시도로 센다. 시험 획은 놓은 뒤 removeAfterMs에 지운다 (고정하지 않음).
  targetTest: { diameterM: 0.2, minStrokeMs: 300, removeAfterMs: 500, sweepMs: 100, keep: 10000 },

  // 저장
  autosaveMs: num('AUTOSAVE_MS', 60 * 1000),
  snapshotMs: num('SNAPSHOT_MS', 10 * 1000),
  // URL.pathname은 Windows에서 '/C:/...'가 되고 공백·한글이 %인코딩되므로 fileURLToPath로 바꾼다.
  dataDir: path.resolve(env.DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url))),

  // 선택: Supabase (재방문 시 같은 색). 비워 두면 기기 내 저장만 사용
  supabaseUrl: env.SUPABASE_URL || '',
  supabaseAnonKey: env.SUPABASE_ANON_KEY || '',
};
