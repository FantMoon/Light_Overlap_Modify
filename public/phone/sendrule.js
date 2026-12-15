// 좌표 전송 규칙 (P1 + P2 V-2 정지 패킷 + P4 AO 측정 시험 모드). DOM 없음: phone.js 그리기 루프와 Node 시험이 같은 코드를 쓴다.
//   보통: 누름/뗌은 바로. 그리는 중 바뀌었을 때 최대 sendHzDraw회/초. 겨누는 중(누르지 않음, 터치 아님)에는
//         그림 영역에서 minMovePx 넘게 움직였을 때만 최대 sendHzAim회/초, 가만히 있어도 heartbeatMs마다 1번,
//         움직여서 보낸 뒤 minMovePx 미만으로 stopAfterMs 머물면 정지 패킷 1번.
//   측정 시험 (서버 'testmode' on): 누름/뗌은 바로, 그 밖에는 움직임·바뀜과 상관없이 testHz(30)회/초 고정.
//         minMovePx 생략과 하트비트를 쓰지 않는다 (가만히 있을 때의 떨림·흐름을 서버가 그대로 받도록).

/** 화면 주사율(60Hz) 프레임 경계에 걸려 한 프레임 늦어지지 않도록 조금 여유 */
export const period = (hz) => (1000 / hz) * 0.85;

/** 새 전송 상태 (참여·엔진을 바꿀 때마다 새로) */
export const createSendState = (now = 0) => ({ lastSent: now, lastMsg: '', lastXY: null, lastToolKey: '', wasDown: false, stillSince: null, stopPending: false });

/**
 * 이번 프레임에 보낼지 정하고, 보내면 상태를 갱신한다.
 * @param {ReturnType<typeof createSendState>} st 전송 상태 (고친다)
 * @param {{ now: number, msg: { x: number, y: number, down: boolean, tool: string, style: string, width: string }, touch: boolean, PW: number, PH: number }} input
 * @param {{ sendHzDraw: number, sendHzAim: number, minMovePx: number, heartbeatMs: number, stopAfterMs?: number }} cfg
 * @param {{ hz: number } | null} [testMode] 측정 시험 중이면 { hz }
 * @returns {boolean} 보낼까
 */
export function decideSend(st, { now, msg, touch, PW, PH }, cfg, testMode = null) {
  const key = JSON.stringify(msg);
  const toolKey = `${msg.tool}|${msg.style}|${msg.width}`;
  const changed = key !== st.lastMsg;
  const since = now - st.lastSent;
  const down = msg.down;
  let send = false;
  if (down !== st.wasDown) { // 누름/뗌은 바로 보낸다. 뗀 뒤 가만히 있으면 정지 패킷도
    send = true;
    st.stopPending = !down;
    st.stillSince = null;
  } else if (testMode) {
    send = since >= period(testMode.hz);
    st.stopPending = false;
    st.stillSince = null;
  } else if (down) send = changed && since >= period(cfg.sendHzDraw);
  else if (!touch) {
    // 겨누는 위치(커서)만 표시
    const moved = !st.lastXY || Math.hypot((msg.x - st.lastXY.x) * PW, (msg.y - st.lastXY.y) * PH) >= cfg.minMovePx;
    const toolChanged = toolKey !== st.lastToolKey; // 커서 모양(지우개·굵기)은 바로 바뀌어야 한다
    if (moved) st.stillSince = null;
    else if (st.stillSince == null) st.stillSince = now;
    const stop = st.stopPending && st.stillSince != null && now - st.stillSince >= (cfg.stopAfterMs ?? 100);
    send = ((moved || toolChanged) && since >= period(cfg.sendHzAim)) || since >= cfg.heartbeatMs || stop;
    if (send) st.stopPending = moved; // 움직여서 보냈으면 멈췄을 때 정지 패킷을 1번 더
  }
  if (send) {
    st.lastSent = now; st.lastMsg = key; st.lastXY = { x: msg.x, y: msg.y }; st.lastToolKey = toolKey; st.wasDown = down;
  }
  return send;
}
