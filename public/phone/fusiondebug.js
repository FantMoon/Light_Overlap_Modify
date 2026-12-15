// ?debug=fusion: 융합 디버그 오버레이 (P3 AG-4, 운영자·개발용). 화면에만 그리고 아무것도 보내거나 저장하지 않는다.
// 상태, 지연(lagMs)·출처, Kx/Ky(처음 대비 비율), |o|·최근 1초 변화량, relock 수, 카메라 Hz·처리 해상도, 자이로 Hz,
// 카메라 결과 − 그 촬영 시각의 융합 예측 (x 파랑, y 분홍, 버린 값 빨강) 최근 5초 그래프.

const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : '–');

/**
 * @param {object} o
 * @param {() => object|null} o.getCore 지금 융합 코어 (없으면 null)
 * @param {() => object|null} o.getCam camtrack.js 인스턴스
 * @param {object} o.gyro gyro.js 인스턴스 (onSample)
 * @param {() => number} o.getW 그림 영역 가로 px (버림 문턱 표시)
 */
export function mountFusionDebug({ getCore, getCam, gyro, getW }) {
  const box = document.createElement('div');
  box.className = 'fdebug';
  const pre = document.createElement('pre');
  const cv = document.createElement('canvas');
  box.append(pre, cv);
  document.body.append(box);
  const ctx = cv.getContext('2d');

  const gyroTimes = [];
  gyro.onSample((t) => { gyroTimes.push(t); while (gyroTimes.length && t - gyroTimes[0] > 1000) gyroTimes.shift(); });
  const res = []; // { t, e: [x, y], outlier }
  const oHist = []; // { t, o: [x, y] }
  let lastRes = null, lastText = 0, core0 = null;

  function frame(now) {
    requestAnimationFrame(frame);
    const core = getCore();
    if (core !== core0) { core0 = core; res.length = 0; oHist.length = 0; lastRes = null; }
    if (core) {
      const lr = core.lastResidual;
      if (lr && lr !== lastRes) { lastRes = lr; res.push(lr); }
      const o = core.stats.oPx;
      if (o) oHist.push({ t: now, o });
    }
    while (res.length && now - res[0].t > 5000) res.shift();
    while (oHist.length && now - oHist[0].t > 1000) oHist.shift();
    if (now - lastText > 200) { lastText = now; text(core); }
    graph(now);
  }

  function text(core) {
    if (!core) { pre.textContent = 'fusion: 꺼짐'; return; }
    const s = core.stats;
    const ki = s.kInit, kf = s.kFinal;
    const ratio = (a, b) => (a && b ? (b / a).toFixed(3) : '–');
    const o = s.oPx, o0 = oHist[0]?.o;
    const dO = o && o0 ? Math.hypot(o[0] - o0[0], o[1] - o0[1]) : null;
    const info = getCam()?.info || {};
    const gHz = gyroTimes.length >= 2 ? ((gyroTimes.length - 1) * 1000) / (gyroTimes[gyroTimes.length - 1] - gyroTimes[0]) : 0;
    pre.textContent = [
      `상태 ${s.state}${s.slow ? ' (처리 느림)' : ''}${s.moving ? ' · 걷는 중' : ''}${core.recentered ? ' · 가운데 맞춤' : ''}`,
      `지연 ${r1(s.lagMs)}ms (${s.lagSource}; 촬영 ${r1(s.lagCapture)} · 추정 ${r1(s.lagEstimated)})`,
      `Kx ${kf?.kx ?? '–'} (×${ratio(ki?.kx, kf?.kx)}) Ky ${kf?.ky ?? '–'} (×${ratio(ki?.ky, kf?.ky)}) · ${s.wallAnchored ? `벽 법선, 거리 ${s.distPx}px, ρ ${s.rho.join('/')}` : '조준 방향 기준'}`,
      `|o| ${o ? r1(Math.hypot(o[0], o[1])) : '–'}px · 최근 1초 변화 ${r1(dO)}px · relock ${s.relocks} · 버림 ${s.outliers}/${s.results}`,
      `카메라 ${r1(s.camHz)}Hz (처리 ${info.procShort ?? '–'}, ${r1(info.msMedian)}ms, 거름 ${info.gated ?? 0}) · 자이로 ${r1(gHz)}Hz · 시야각 ${s.fovDeg}°`,
    ].join('\n');
  }

  function graph(now) {
    const dpr = devicePixelRatio || 1;
    const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
    if (!w || !h) return;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    ctx.clearRect(0, 0, w, h);
    const gate = (getW?.() || 1920) * (core0?.options?.outlierFrac ?? 0.08); // 버림 문턱 (config.fusion.outlierFrac)
    const span = Math.max(20, gate * 0.5); // 세로 ± (px)
    const X = (t) => w - ((now - t) / 5000) * w;
    const Y = (v) => h / 2 - (Math.max(-span, Math.min(span, v)) / span) * (h / 2 - 2);
    ctx.strokeStyle = 'rgba(255,255,255,.25)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,.55)';
    ctx.font = `${10 * dpr}px monospace`;
    ctx.fillText(`±${Math.round(span)}px · 5초`, 4, 11 * dpr);
    for (const [i, color] of [[0, '#5aa8ff'], [1, '#ff6fb1']]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      let started = false;
      for (const r of res) {
        if (r.outlier) continue;
        const x = X(r.t), y = Y(r.e[i]);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.fillStyle = '#ff4d4d';
    for (const r of res) if (r.outlier) ctx.fillRect(X(r.t) - 2 * dpr, Y(Math.hypot(r.e[0], r.e[1])) - 2 * dpr, 4 * dpr, 4 * dpr);
  }
  requestAnimationFrame(frame);
}
