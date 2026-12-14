// 겹빛 서버 진입점: 설정을 읽어 서버를 켜고, 종료 신호를 받으면 저장 후 끈다.
// 서버 로직은 app.js의 startServer()에 있다.
import { config } from './config.js';
import { startServer } from './app.js';

// 운영 모드 보호: 기본 비밀번호나 매번 바뀌는 표시 화면 토큰으로 전시를 열지 않는다.
// (테스트는 startServer를 직접 부르므로 이 검사를 거치지 않는다)
if (process.env.NODE_ENV === 'production') {
  const problems = [];
  if (!config.adminPassword || config.adminPassword === 'gyeopbit') problems.push('ADMIN_PASSWORD가 비어 있거나 기본값(gyeopbit)입니다');
  if (!config.displayToken) problems.push('DISPLAY_TOKEN이 비어 있습니다');
  if (problems.length) {
    console.error('[운영 모드] 서버를 시작할 수 없습니다:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
}

const { gallery, store } = startServer(config);

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    store.saveToday(gallery.serialize());
    console.log('\n[store] 저장 후 종료');
    process.exit(0);
  });
}
