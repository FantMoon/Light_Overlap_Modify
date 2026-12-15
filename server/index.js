// 겹빛 서버 진입점: 설정을 읽어 서버를 켜고, 종료 신호를 받으면 저장 후 끈다.
// 서버 로직은 app.js의 startServer()에, 운영 모드 검사는 boot.js에 있다.
// 폰으로 시험할 때는 npm run dev:phone (scripts/tunnel.mjs: 이 서버 + HTTPS 터널 + QR)
// 현장 설정 묶음 (P4 AQ, P5 AT-3): npm start -- --config config/tokyo.env (= npm run start:tokyo)
//   config.js는 읽을 때 환경변수를 보므로, 설정 파일을 먼저 읽고 config·boot를 동적으로 부른다.
//   Node의 --env-file에 기대지 않는다 (envfile.js 머리말). 파일이 주어졌는데 없으면 한국어 안내 후 exit 1.
import path from 'node:path';
import { envFileArg, loadEnvFile, configFileHelp } from './envfile.js';

const envFile = envFileArg();
if (envFile != null) {
  const abs = envFile ? path.resolve(envFile) : '';
  try {
    if (!envFile) throw Object.assign(new Error('no path'), { code: 'NOPATH' });
    loadEnvFile(abs);
  } catch (e) {
    console.error(configFileHelp(envFile, abs, e));
    process.exit(1);
  }
}

const { config } = await import('./config.js');
const { bootServer } = await import('./boot.js');
const { createShutdown } = await import('./shutdown.js');
const srv = bootServer(config);

// P6: 새 접속 차단 → 저장 → 소켓 닫기, 20초를 넘기면 강제 종료 (server/shutdown.js)
const shutdown = createShutdown(srv);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => shutdown(sig));
