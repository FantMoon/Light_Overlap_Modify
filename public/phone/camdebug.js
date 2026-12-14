// 카메라 디버그 화면 ?debug=cam (P2 Z, 운영자·개발용. 관객 화면이 아니라 한국어만)
//
// 1. 카메라 미리보기 위에 찾은 표식(초록, RANSAC에서 빠진 것은 주황)·버린 표식(빨강: 모르는 ID·중복)·조준점 십자선·
//    그림 영역 테두리와 보정 점(H로 옮긴 것)을 그리고, 처리 수치를 보여 준다.
// 2. "10초 녹화": 워커에 들어가는 축소 프레임(회색)을 초당 cam.recFps장 모아 <이름>.gray(.gz) + <이름>.json을 만든다.
//    파일은 이 폰에서 내려받기만 한다. 서버로 보내지 않는다.
// 3. "줄무늬 검사": cam.bandingSeconds 동안 행 평균 밝기로 줄무늬 크기·주기 (cam.bandingWarn 넘으면 "줄무늬 큼")
// 4. "시야각 측정": H와 영상 크기로 화면 양끝이 닿는 무대 위치, 거리(m)를 넣으면 시야각 → 표식px 표(Y-5)를 그 값으로 다시 계산
import { packGray, recordMeta, safeName, rowMeans, bandingStats, fovFromH, markerPxTable } from './camrec.js';
import { apply } from '../shared/homography.js';

const f = (v, k = 1) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(k));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
const FOV_KEY = 'gyeopbit.camFov';

/**
 * @param {object} o
 * @param {object} o.track createCamTrack(…, debug: true) 결과
 * @param {object} o.cfg /api/config (cam, markers, paint, stage, calibDots, physicalWidthM)
 * @param {(fn: (res, info) => void) => () => void} o.subscribe 결과 받기 (돌려준 함수로 끊는다)
 * @param {string} o.privacyText 관객용 카메라 안내 (권한을 묻기 전에 보인다)
 * @param {() => Promise<void>} [o.start] 카메라 켜기 (없으면 track.start)
 */
export function mountCamDebug({ track, cfg, subscribe, privacyText, start = () => track.start() }) {
  const cam = cfg.cam;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const button = (text, onclick) => { const b = el('button', null, text); b.type = 'button'; b.onclick = onclick; return b; };
  const input = (ph, value = '', type = 'text') => { const i = el('input'); i.type = type; i.placeholder = ph; i.value = value; if (type === 'number') { i.step = '0.1'; i.min = '0.5'; i.inputMode = 'decimal'; } return i; };

  const box = el('div', 'cdebug');
  const head = el('div', 'cd-head');
  const title = el('b', null, 'cam debug');
  const fold = button('접기', () => { box.classList.toggle('folded'); fold.textContent = box.classList.contains('folded') ? '펼치기' : '접기'; });
  head.append(title, fold);
  const privacy = el('p', 'cd-note', `${privacyText} · 녹화는 운영자용으로 이 폰에 파일로만 내려받아요 (서버로 보내지 않음).`);
  const view = el('div', 'cd-view');
  const overlay = el('canvas');
  view.append(overlay);
  const stats = el('pre', 'cd-stats', '카메라 꺼짐');

  const camBtn = button('카메라 켜기', () => toggleCam());
  const rowCam = el('div', 'cd-row');
  rowCam.append(camBtn);

  const nameIn = input('기종_거리m_각도_조명_프로젝터');
  const noteIn = input('메모: 거리·각도·조명·프로젝터');
  const recBtn = button(`${cam.recSeconds}초 녹화`, () => record());
  const recOut = el('div', 'cd-files');
  const rowRec = el('div', 'cd-row');
  rowRec.append(nameIn, noteIn, recBtn);

  const bandBtn = button('줄무늬 검사', () => banding());
  bandBtn.title = '투사면을 화면 가득 비추고, 폰을 움직이지 말고';
  const bandOut = el('span', 'cd-out');
  const rowBand = el('div', 'cd-row');
  rowBand.append(bandBtn, bandOut);

  const distIn = input('벽까지 수직 거리 m', '', 'number');
  const widthIn = input('투사면 가로 m', String(cfg.physicalWidthM ?? 3), 'number');
  const fovBtn = button('시야각 측정', () => measureFov());
  const fovOut = el('span', 'cd-out');
  const table = el('pre', 'cd-table');
  const rowFov = el('div', 'cd-row');
  rowFov.append(distIn, widthIn, fovBtn, fovOut);

  box.append(head, privacy, view, stats, rowCam, rowRec, recOut, rowBand, rowFov, table);
  document.body.appendChild(box);
  const ctx = overlay.getContext('2d');

  // ── 결과 받기 ──
  let last = null;
  let lastFail = null;
  const recent = []; // [시각, ok] 최근 3초
  const fovWaiters = new Set();
  subscribe((res, info) => {
    last = res;
    if (!res.ok) lastFail = res.reason;
    const t = performance.now();
    recent.push([t, res.ok]);
    while (recent.length && recent[0][0] < t - 3000) recent.shift();
    draw(res);
    for (const fn of fovWaiters) fn(res, info);
  });

  // ── 미리보기와 겹쳐 그리기 ──
  function attachVideo() {
    const v = track.video;
    if (v && v.parentNode !== view) view.prepend(v);
  }
  function draw(res) {
    const { w, h } = res;
    if (!w || !h) return;
    if (overlay.width !== w || overlay.height !== h) {
      overlay.width = w; overlay.height = h;
      view.style.aspectRatio = `${w} / ${h}`;
    }
    ctx.clearRect(0, 0, w, h);
    const lw = Math.max(1.5, w / 240);
    ctx.lineWidth = lw;
    ctx.font = `bold ${Math.round(lw * 7)}px ui-monospace, Menlo, Consolas, monospace`;
    const d = res.debug || {};
    const H = d.H;
    if (H) { // 그림 영역 테두리·보정 점 (무대 → 영상)
      const p = cfg.paint;
      const pts = [[p.x, p.y], [p.x + p.w, p.y], [p.x + p.w, p.y + p.h], [p.x, p.y + p.h]].map(([x, y]) => apply(H, x, y));
      if (pts.every(Boolean)) {
        ctx.setLineDash([lw * 3, lw * 2]);
        ctx.strokeStyle = 'rgba(80, 220, 255, .9)';
        ctx.beginPath();
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // 보정 점: 고리로 (가운데의 실제 검은 점이 보이게)
      const dotR = Math.max(lw * 2.5, (cfg.calibDots?.dot ?? 24) * 0.75 * Math.sqrt(Math.abs(H[0] * H[4] - H[1] * H[3])));
      ctx.strokeStyle = 'rgba(80, 220, 255, .9)';
      for (const [x, y] of cfg.calibDots?.points || []) {
        const q = apply(H, x, y);
        if (q) { ctx.beginPath(); ctx.arc(q[0], q[1], dotR, 0, Math.PI * 2); ctx.stroke(); }
      }
    }
    const quad = (m, color, label) => {
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.beginPath();
      m.corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.stroke();
      const [x0, y0] = m.corners[0];
      ctx.fillRect(x0 - lw, y0 - lw, lw * 2, lw * 2); // 0번 꼭짓점 (왼쪽 위)
      ctx.fillText(label, x0 + lw * 2, y0 - lw * 2);
    };
    for (const m of d.markers || []) quad(m, m.ok ? '#3dff6a' : '#ffae2b', String(m.id));
    for (const m of d.rejected || []) quad(m, '#ff3b3b', `${m.id} ${m.why}`);
    // 조준점 = 영상 가운데
    const cx = (w - 1) / 2, cy = (h - 1) / 2, r = Math.min(w, h) * 0.06;
    for (const [color, width] of [['rgba(0,0,0,.7)', lw * 2.5], [res.ok ? '#fff' : '#ff3b3b', lw]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(cx - r, cy); ctx.lineTo(cx - r * 0.3, cy); ctx.moveTo(cx + r * 0.3, cy); ctx.lineTo(cx + r, cy);
      ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy - r * 0.3); ctx.moveTo(cx, cy + r * 0.3); ctx.lineTo(cx, cy + r);
      ctx.stroke();
    }
    ctx.lineWidth = lw;
  }

  // ── 수치 ──
  function render() {
    const i = track.info;
    if (!track.running) { stats.textContent = '카메라 꺼짐'; return; }
    const r = last || {};
    const okRatio = recent.length ? recent.filter(([, ok]) => ok).length / recent.length : null;
    stats.textContent = [
      `${r.ok ? 'OK' : `– ${r.reason ?? '…'}`}${r.outside ? ' (그림 영역 밖)' : ''} · q ${f(r.q, 2)} · x ${f(r.rawX, 3)} y ${f(r.rawY, 3)}`,
      `ms ${f(i.msMedian)} / ${f(i.msP90)} (중앙값/p90) · 초당 ${i.fps}회 · 버림 ${i.dropped}`,
      `RMS ${f(r.rms, 2)} · 표식 ${r.n ?? 0}개 [${(r.ids || []).join(' ')}] · 최대 표식 ${f(r.maxMarkerPx)}px · σ ${f(r.aimStd)}`,
      `인식 ${okRatio == null ? '–' : `${Math.round(okRatio * 100)}%`} (3초) · 마지막 실패 ${lastFail ?? '–'} · ROI ${r.roi ? 'on' : 'off'} · 2차 이진화 ${i.second ?? 0}`,
      `렌즈 "${i.lens ?? '–'}" (후보 ${i.lensCandidates}) · ${i.facing ?? '?'}`,
      `처리 ${i.procShort} (${i.w}×${i.h}, 영상 ${i.videoW}×${i.videoH}) · 워커 ${i.worker ? '예' : '아니오'} · rVFC ${i.rvfc ? '예' : '아니오'}`,
    ].join('\n');
  }
  setInterval(render, 250);

  async function toggleCam() {
    camBtn.disabled = true;
    try {
      if (track.running) track.stop('debug');
      else {
        await start();
        attachVideo();
      }
    } catch (e) {
      stats.textContent = `카메라를 열 수 없음: ${e.name} ${e.message}`;
    }
    camBtn.disabled = false;
    camBtn.textContent = track.running ? '카메라 끄기' : '카메라 켜기';
    render();
  }

  const busy = (on) => { for (const b of [recBtn, bandBtn, fovBtn, camBtn]) b.disabled = on; };
  const needCam = (out) => { if (track.running) return true; out.textContent = '카메라를 먼저 켜 주세요'; return false; };

  // ── 10초 녹화 ──
  let urls = [];
  async function record() {
    if (!needCam(recOut)) return;
    busy(true);
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls = [];
    recOut.textContent = '';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const name = safeName(nameIn.value, `cam_${stamp}`);
    const frames = [], times = [];
    let w = 0, h = 0, skipped = 0;
    const period = 1000 / cam.recFps;
    const t0 = performance.now();
    let next = t0;
    try {
      const want = Math.round(cam.recFps * cam.recSeconds);
      while (track.running && frames.length < want && performance.now() - t0 < (cam.recSeconds + 5) * 1000) {
        const wait = next - performance.now();
        if (wait > 0) await sleep(wait);
        const g = await track.nextGray();
        if (!g) break;
        if (!w) { w = g.w; h = g.h; }
        if (g.w !== w || g.h !== h) { skipped++; continue; } // 폰을 돌려 크기가 바뀐 프레임
        frames.push(g.gray);
        times.push(Math.round(performance.now() - t0));
        next = Math.max(next + period, performance.now());
        recOut.textContent = `녹화 중 ${frames.length}장 · ${((performance.now() - t0) / 1000).toFixed(1)}초`;
      }
      if (!frames.length) { recOut.textContent = '녹화된 프레임이 없어요'; return; }
      const parts = packGray({ w, h, frames, times, fps: cam.recFps });
      let blob = new Blob(parts, { type: 'application/octet-stream' });
      const gzip = typeof CompressionStream === 'function';
      if (gzip) blob = await new Response(blob.stream().pipeThrough(new CompressionStream('gzip'))).blob();
      const i = track.info;
      const meta = recordMeta({
        name, w, h, fps: cam.recFps, frames: frames.length, ua: navigator.userAgent, lens: i.lens, procShort: i.procShort,
        cfg, note: noteIn.value.trim(), gzip, times,
        extra: { worker: i.worker, video: { w: i.videoW, h: i.videoH }, skipped, savedAt: new Date().toISOString(), cam: { maxHamming: cam.maxHamming, refine: cam.refine } },
      });
      const metaBlob = new Blob([JSON.stringify(meta)], { type: 'application/json' });
      recOut.textContent = `${frames.length}장 (${w}×${h}, ${(blob.size / 1e6).toFixed(1)}MB${gzip ? ' gzip' : ''}${skipped ? `, 크기 바뀜 ${skipped}장 뺌` : ''}) · 둘 다 받아 주세요: `;
      for (const [b, file] of [[blob, meta.file], [metaBlob, `${name}.json`]]) {
        const a = el('a', 'cd-dl', file);
        a.href = URL.createObjectURL(b);
        a.download = file;
        urls.push(a.href);
        recOut.append(a, ' ');
      }
    } catch (e) {
      recOut.textContent = `녹화 실패: ${e.message}`;
    } finally {
      busy(false);
    }
  }

  // ── 줄무늬 검사 ──
  async function banding() {
    if (!needCam(bandOut)) return;
    busy(true);
    const profiles = [];
    const t0 = performance.now();
    let h0 = 0;
    try {
      while (track.running && performance.now() - t0 < cam.bandingSeconds * 1000) {
        const g = await track.nextGray();
        if (!g) break;
        if (!h0) h0 = g.h;
        if (g.h !== h0) continue;
        profiles.push(rowMeans(g.gray, g.w, g.h));
        bandOut.textContent = `검사 중 ${profiles.length}장`;
      }
      const b = bandingStats(profiles, { warn: cam.bandingWarn });
      bandOut.textContent = b
        ? `${b.warn ? '줄무늬 큼 · ' : ''}${(b.ratio * 100).toFixed(1)}% (기준 ${Math.round(cam.bandingWarn * 100)}%) · 주기 ${b.periodPx}px · 흐르는 성분 ${(b.moving * 100).toFixed(1)}% · 행 그대로 ${(b.rawRatio * 100).toFixed(1)}% · ${b.frames}장`
        : '프레임이 없거나 너무 어두워요';
      bandOut.classList.toggle('warn', !!b?.warn);
    } finally {
      busy(false);
    }
  }

  // ── 시야각 측정 ──
  function renderTable(fovDeg, measured) {
    const widthM = Number(widthIn.value) || cfg.physicalWidthM || 3;
    const procShort = track.info.procShort || cam.procShort;
    const rows = markerPxTable({ procShort, fovDeg, widthM, markerPx: cfg.markers?.size ?? 112, stageW: cfg.stage?.w ?? 1920 });
    table.textContent = `표식px (처리 ${procShort}, 투사면 ${widthM}m, 짧은 변 시야각 ${fovDeg}° ${measured ? '잰 값' : '가정'}) · 칸 = 표식/8\n`
      + rows.map((r) => `${r.distanceM}m ${f(r.markerPx)}px (칸 ${f(r.cellPx)})`).join(' · ');
  }
  let savedFov = null;
  try { savedFov = JSON.parse(localStorage.getItem(FOV_KEY)); } catch { /* 없음 */ }
  renderTable(savedFov?.shortDeg ?? 50, !!savedFov);
  widthIn.onchange = () => renderTable(savedFov?.shortDeg ?? 50, !!savedFov);

  function measureFov() {
    if (!needCam(fovOut)) return;
    const distanceM = Number(distIn.value), widthM = Number(widthIn.value);
    if (!(distanceM > 0 && widthM > 0)) { fovOut.textContent = '거리와 투사면 가로(m)를 넣어 주세요'; return; }
    busy(true);
    fovOut.textContent = '재는 중… (폰을 움직이지 마세요)';
    const got = [];
    let lastRes = null;
    const done = () => {
      fovWaiters.delete(onRes);
      clearTimeout(timer);
      busy(false);
      if (!got.length) { fovOut.textContent = '표식이 4개 이상 보이게 해서 다시 재 주세요'; return; }
      const pick = (k) => Math.round(median(got.map((g) => g[k])) * 10) / 10;
      const r = { shortDeg: pick('shortDeg'), hDeg: pick('hDeg'), vDeg: pick('vDeg'), fShortPx: Math.round(median(got.map((g) => g.fShortPx))), n: got.length, distanceM, widthM, procShort: track.info.procShort, lens: track.info.lens, at: new Date().toISOString() };
      savedFov = r;
      try { localStorage.setItem(FOV_KEY, JSON.stringify(r)); } catch { /* 무시 */ }
      fovOut.textContent = `짧은 변 ${r.shortDeg}° · 가로 ${r.hDeg}° · 세로 ${r.vDeg}° · f ${r.fShortPx}px (${r.n}장) · 화면 양끝 → 무대 x ${lastRes.left?.[0]} ~ ${lastRes.right?.[0]}`;
      renderTable(r.shortDeg, true);
    };
    const onRes = (res) => {
      // 표식이 적으면 H가 흔들린다: 4개 이상, RMS 기준 안인 것만
      if (!res.ok || !res.debug?.H || res.n < 4) return;
      const g = fovFromH(res.debug.H, res.w, res.h, { stageW: cfg.stage.w, widthM, distanceM });
      if (!g) return;
      got.push(g);
      lastRes = g;
      fovOut.textContent = `재는 중 ${got.length}/15`;
      if (got.length >= 15) done();
    };
    fovWaiters.add(onRes);
    const timer = setTimeout(done, 5000);
  }

  return { el: box, render, get last() { return last; } };
}
