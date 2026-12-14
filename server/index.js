// 겹빛 서버 진입점: 설정을 읽어 서버를 켜고, 종료 신호를 받으면 저장 후 끈다.
// 서버 로직은 app.js의 startServer()에 있다.
import { config } from './config.js';
import { startServer } from './app.js';

const { gallery, store } = startServer(config);

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    store.saveToday(gallery.serialize());
    console.log('\n[store] 저장 후 종료');
    process.exit(0);
  });
}
