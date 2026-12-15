// 겹빛 서버 진입점: 설정을 읽어 서버를 켜고, 종료 신호를 받으면 저장 후 끈다.
// 서버 로직은 app.js의 startServer()에, 운영 모드 검사는 boot.js에 있다.
// 폰으로 시험할 때는 npm run dev:phone (scripts/tunnel.mjs: 이 서버 + HTTPS 터널 + QR)
// 현장 설정 묶음 (P4 AQ): node server/index.js --env-file config/tokyo.env (또는 npm start -- --env-file config/tokyo.env)
//   config.js는 읽을 때 환경변수를 보므로, env 파일을 먼저 읽고 config·boot를 동적으로 부른다.
import path from 'node:path';
import { envFileArg, loadEnvFile } from './envfile.js';

const envFile = envFileArg();
if (envFile) {
  try {
    loadEnvFile(path.resolve(envFile));
  } catch (e) {
    console.error(`[env] 설정 파일을 읽지 못했습니다: ${envFile} (${e.code || e.message})`);
    console.error('  예: config/tokyo.env.example을 config/tokyo.env로 복사해 값을 채우세요');
    process.exit(1);
  }
}

const { config } = await import('./config.js');
const { bootServer } = await import('./boot.js');
const { gallery, store } = bootServer(config);

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    store.save(gallery.serialize());
    console.log('\n[store] 저장 후 종료');
    process.exit(0);
  });
}
