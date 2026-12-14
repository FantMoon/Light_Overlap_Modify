// 모든 운영 수치는 여기서 한 곳에 모아 둔다. 환경변수로 덮어쓸 수 있다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
const num = (key, fallback) => (env[key] !== undefined && env[key] !== '' ? Number(env[key]) : fallback);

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

  // 캔버스 (표시 화면 내부 해상도, 16:9)
  canvasW: 1920,
  canvasH: 1080,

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

  // 저장
  autosaveMs: num('AUTOSAVE_MS', 60 * 1000),
  snapshotMs: num('SNAPSHOT_MS', 10 * 1000),
  // URL.pathname은 Windows에서 '/C:/...'가 되고 공백·한글이 %인코딩되므로 fileURLToPath로 바꾼다.
  dataDir: path.resolve(env.DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url))),

  // 선택: Supabase (재방문 시 같은 색). 비워 두면 기기 내 저장만 사용
  supabaseUrl: env.SUPABASE_URL || '',
  supabaseAnonKey: env.SUPABASE_ANON_KEY || '',
};
