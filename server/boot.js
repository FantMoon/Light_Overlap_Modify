// 서버 시작 공통 (npm start = server/index.js, npm run dev:phone = scripts/tunnel.mjs --serve).
// 운영 모드 검사를 한 다음 startServer()로 켠다. 종료 신호(Ctrl+C) 처리는 부르는 쪽이 한다
// (index.js는 저장 후 종료, tunnel.mjs는 터널·공개 주소까지 정리한 뒤 저장 후 종료).
import { startServer } from './app.js';

/**
 * 운영 모드(NODE_ENV=production)에서 서버를 열면 안 되는 이유들.
 * 기본 비밀번호나 매번 바뀌는 표시 화면 토큰으로 전시를 열지 않는다.
 * @returns {string[]} 비어 있으면 문제 없음
 */
export function productionProblems(cfg, env = process.env) {
  if (env.NODE_ENV !== 'production') return [];
  const problems = [];
  if (!cfg.adminPassword || cfg.adminPassword === 'gyeopbit') problems.push('ADMIN_PASSWORD가 비어 있거나 기본값(gyeopbit)입니다');
  if (!cfg.displayToken) problems.push('DISPLAY_TOKEN이 비어 있습니다');
  return problems;
}

/** 운영 모드 검사 → 서버 시작. 문제가 있으면 이유를 출력하고 프로세스를 끝낸다. (시험은 startServer를 직접 부른다) */
export function bootServer(cfg) {
  const problems = productionProblems(cfg);
  if (problems.length) {
    console.error('[운영 모드] 서버를 시작할 수 없습니다:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  return startServer(cfg);
}
