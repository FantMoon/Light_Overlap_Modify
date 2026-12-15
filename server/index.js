// 겹빛 서버 진입점: 설정을 읽어 서버를 켜고, 종료 신호를 받으면 저장 후 끈다.
// 서버 로직은 app.js의 startServer()에, 운영 모드 검사는 boot.js에 있다.
// 폰으로 시험할 때는 npm run dev:phone (scripts/tunnel.mjs: 이 서버 + HTTPS 터널 + QR)
import { config } from './config.js';
import { bootServer } from './boot.js';

const { gallery, store } = bootServer(config);

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    store.save(gallery.serialize());
    console.log('\n[store] 저장 후 종료');
    process.exit(0);
  });
}
