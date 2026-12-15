// 종료 처리 (P6 F6): SIGTERM·SIGINT를 받으면 새 접속 차단 → 캔버스·기록 저장 → 소켓 닫기. 한도를 넘기면 강제 종료.
// Fly는 kill_signal=SIGTERM 뒤 kill_timeout(30초) 안에 끝나길 기다린다. 우리는 20초를 한도로 잡는다.
/**
 * @param {{ http: import('node:http').Server, saveNow: () => unknown, close: () => Promise<void> }} srv
 * @param {{ timeoutMs?: number, exit?: (code: number) => void, log?: (m: string) => void }} [o]
 * @returns {(signal?: string) => Promise<void>} 두 번째 호출부터는 무시한다
 */
export function createShutdown(srv, { timeoutMs = 20000, exit = (c) => process.exit(c), log = (m) => console.log(m) } = {}) {
  let started = false;
  return async function shutdown(signal = '') {
    if (started) return;
    started = true;
    log(`\n[종료] ${signal || '신호'} 받음: 새 접속 차단 → 저장 → 소켓 닫기`);
    const timer = setTimeout(() => { log(`[종료] ${timeoutMs / 1000}초를 넘겨 강제 종료합니다`); exit(1); }, timeoutMs);
    timer.unref?.();
    try {
      if (srv.http?.listening) srv.http.close(); // 1. 새 접속 차단 (이미 붙은 소켓은 3에서 닫는다)
      srv.saveNow(); // 2. 마른 획은 이미 기록 파일에 있고, 상태·그리는 중인 획을 저장한다
      log('[store] 저장 후 종료');
      await srv.close(); // 3. 소켓·남은 서버 닫기
      clearTimeout(timer);
      exit(0);
    } catch (e) {
      log(`[종료] 닫는 중 오류 (${e.message}) — 저장은 끝났으므로 종료합니다`);
      clearTimeout(timer);
      exit(0);
    }
  };
}
