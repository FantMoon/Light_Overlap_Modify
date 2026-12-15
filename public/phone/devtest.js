// 기기 시험 (P4 AN): 폰 주소 ?test=device. 대기열에 들어가지 않고 그리지도 않는다.
// '시험 시작' 탭 한 번 → 동작 센서 권한 두 개와 뒷면 카메라를 await 없이 이어서 요청한다 (P3 AG-2와 같은 흐름) → 자동으로 잰다:
//   센서 점검 (Hz·잡음·단위·부호·실패 이유), 카메라 모드 auto면 카메라 10초 (렌즈·후보 수·영상 크기·방향·워커·처리 ms 중앙값·p90·
//   해상도 자동 조절 결과·표식이 보이면 인식률·lagSource), 등급 T1~T4와 판단 근거, 서버 시계 차·왕복 시간.
// 결과 카드 → '서버로 보내기' (socket 'devtest' → data/devicetests.jsonl). 숫자와 짧은 글자만 보낸다 (사진·영상 없음).
// 시험하는 사람(팀원)용 화면이라 한국어로만 쓴다. 기기 이름은 이 폰(localStorage gyeopbit.deviceName)에 남는다.
import { decideTier } from './capability.js';
import { summarizeCamSamples, cleanDeviceName, uaSummary, sensorText, camText, tierText } from '/shared/devicetest.js';

const named = (name, msg = name) => Object.assign(new Error(msg), { name });
const errName = (e) => (!window.isSecureContext ? 'insecure' : String(e?.name || e?.message || 'error').slice(0, 40));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `
.devtest { position: fixed; inset: 0; z-index: 50; overflow-y: auto; padding: 22px 18px calc(30px + env(safe-area-inset-bottom));
  background: var(--bg, #f4f2fb); color: var(--ink, #17161f); font-family: Pretendard, -apple-system, system-ui, sans-serif; }
.devtest h1 { font-size: 22px; margin: 0 0 4px; }
.devtest .dt-sub { margin: 0 0 16px; font-size: 13px; color: #6c6a7c; line-height: 1.45; }
.devtest label { display: grid; gap: 6px; font-size: 13px; font-weight: 600; }
.devtest .dt-prev { margin-top: 10px; }
.devtest select { font: inherit; font-size: 15px; padding: 10px 12px; border-radius: 12px; border: 1px solid #d9d6e6; background: #fff; color: inherit; }
.devtest input { font: inherit; font-size: 16px; padding: 11px 12px; border-radius: 12px; border: 1px solid #d9d6e6; background: #fff; color: inherit; }
.devtest .dt-meta { margin: 10px 0 16px; font-size: 12px; color: #6c6a7c; }
.devtest button { font: inherit; font-weight: 700; font-size: 16px; width: 100%; padding: 14px; border-radius: 14px; border: 0; background: #17161f; color: #fff; margin-top: 8px; }
.devtest button.sub { background: #fff; color: #17161f; border: 1px solid #d9d6e6; font-weight: 600; }
.devtest button:disabled { opacity: .45; }
.devtest ol { margin: 14px 0; padding-left: 20px; font-size: 14px; line-height: 1.7; }
.devtest ol li.on { font-weight: 700; } .devtest ol li.done { color: #1a8f47; } .devtest ol li.skip { color: #9a98ab; }
.devtest .dt-card { background: #fff; border-radius: 16px; padding: 12px 14px; box-shadow: 0 2px 12px rgba(40,30,80,.08); margin-top: 12px; }
.devtest table { width: 100%; border-collapse: collapse; font-size: 13px; }
.devtest th { text-align: left; vertical-align: top; color: #6c6a7c; font-weight: 600; padding: 6px 8px 6px 0; white-space: nowrap; }
.devtest td { padding: 6px 0; word-break: break-word; font-variant-numeric: tabular-nums; }
.devtest tr + tr th, .devtest tr + tr td { border-top: 1px solid #eeecf4; }
.devtest .dt-msg { font-size: 13px; margin: 10px 0 0; min-height: 1.4em; }
.devtest .dt-msg.err { color: #c23d33; } .devtest .dt-msg.ok { color: #1a8f47; }
.devtest .dt-count { font-variant-numeric: tabular-nums; }
`;

/**
 * @param {object} ctx phone.js가 넘기는 것
 * @param {*} ctx.gyro @param {*} ctx.aim @param {*} ctx.clock @param {*} ctx.socket
 * @param {() => any} ctx.camTrackNow @param {() => Promise<any>} ctx.getCamTrack
 * @param {(fn: Function) => Function} ctx.camSubscribe
 * @param {() => any} ctx.getConfig  받은 /api/config (없으면 null)
 * @param {() => string|null} ctx.getCamMode  @param {() => object} ctx.getFusionCfg
 * @param {{ get(k), set(k, v) }} ctx.store  phone.js 로컬 저장 (gyeopbit.<k>)
 */
export function mountDeviceTest(ctx) {
  document.head.insertAdjacentHTML('beforeend', `<style>${CSS}</style>`);
  const root = document.createElement('section');
  root.className = 'devtest';
  root.id = 'devtest';
  const ua = uaSummary(navigator.userAgent);
  root.innerHTML = `
    <h1>기기 시험</h1>
    <p class="dt-sub">대기열에 들어가지 않고 이 폰의 움직임 센서·카메라·등급·서버 시계를 잽니다. 서버에는 숫자만 갑니다 (사진·영상 없음).
      결과는 운영자 화면 '기기 시험'에서 보고 docs/기기시험.md에 옮깁니다.</p>
    <label>기종 이름 <input id="dt-name" maxlength="40" autocomplete="off" placeholder="예: 갤럭시 A54 (민수 폰)"></label>
    <label class="dt-prev" hidden>이전 기종 이름 고르기 <select id="dt-prev"><option value="">(서버에 남은 이름에서 고르기)</option></select></label>
    <div class="dt-meta" id="dt-meta"></div>
    <button id="dt-start">시험 시작</button>
    <ol id="dt-steps">
      <li data-step="perm">권한 (동작 센서·카메라를 탭 한 번에)</li>
      <li data-step="sensor">움직임 센서 점검 (1.5초, 폰을 가만히)</li>
      <li data-step="cam">카메라 10초 (벽의 표식을 비추면 인식률도 잽니다)</li>
      <li data-step="tier">등급 판단</li>
      <li data-step="clock">서버 시계</li>
    </ol>
    <div id="dt-card" class="dt-card" hidden></div>
    <button id="dt-send" hidden>서버로 보내기</button>
    <button id="dt-again" class="sub" hidden>다시 시험</button>
    <p id="dt-msg" class="dt-msg" role="status"></p>`;
  document.body.appendChild(root);
  const $ = (id) => root.querySelector(`#${id}`);
  const nameInput = $('dt-name');
  nameInput.value = ctx.store.get('deviceName') || '';
  // P5 AT-1: 서버에 남은 기종 이름 (devices.json + 기기 시험 기록, 최근 것부터). 접속할 때마다 다시 받는다
  const prev = $('dt-prev');
  prev.onchange = () => { if (prev.value) nameInput.value = prev.value; };
  const loadNames = () => ctx.socket.emit('deviceNames', null, (res) => {
    const names = Array.isArray(res?.names) ? res.names.filter((n) => typeof n === 'string' && n) : [];
    prev.length = 1;
    for (const n of names) prev.add(new Option(n, n));
    root.querySelector('.dt-prev').hidden = names.length === 0;
    // hello 답(먼저 옴)에서 서버가 이 폰의 이름을 되살렸으면 채운다
    if (!nameInput.value) nameInput.value = ctx.store.get('deviceName') || '';
  });
  ctx.socket.on('connect', loadNames);
  if (ctx.socket.connected) loadNames();
  const meta = () => {
    const cm = ctx.getCamMode();
    $('dt-meta').textContent = `${ua.label} · 카메라 모드 ${cm ?? '…'}${cm === 'off' ? ' (카메라 시험 없음, 운영자 화면에서 auto로 바꾸면 함께 잽니다)' : ''}`;
  };
  meta();
  const metaTimer = setInterval(meta, 1000);

  const state = { phase: 'ready', rec: null, sent: null, error: null };
  const msg = (text, kind = '') => { const el = $('dt-msg'); el.textContent = text; el.className = `dt-msg ${kind}`; };
  const step = (name, cls, text) => {
    const li = root.querySelector(`li[data-step="${name}"]`);
    if (!li) return;
    li.className = cls || '';
    if (text != null) li.dataset.extra = text;
    li.querySelector('.dt-count')?.remove();
    if (text) li.insertAdjacentHTML('beforeend', ` <span class="dt-count">${esc(text)}</span>`);
  };

  $('dt-start').onclick = () => {
    const name = cleanDeviceName(nameInput.value);
    if (!name) { msg('기종 이름을 먼저 적어 주세요 (예: 갤럭시 A54).', 'err'); nameInput.focus(); return; }
    ctx.store.set('deviceName', name);
    // ── 탭 안, await 전에: 동작 센서 권한 두 개 → 카메라 (P3 AG-2) ──
    const camMode = ctx.getCamMode();
    const permission = ctx.gyro.requestPermission();
    let camOpen = null, track = null;
    if (camMode === 'auto') {
      try {
        track = ctx.camTrackNow();
        camOpen = track ? track.start() : ctx.getCamTrack().then((tr) => { track = tr; return tr.start(); });
      } catch (e) { camOpen = Promise.reject(e); }
      camOpen.catch(() => {});
    }
    run({ name, camMode, permission, camOpen, getTrack: () => track || ctx.camTrackNow() });
  };
  $('dt-again').onclick = () => {
    state.phase = 'ready'; state.rec = null; state.sent = null;
    $('dt-card').hidden = true; $('dt-send').hidden = true; $('dt-again').hidden = true; $('dt-start').hidden = false;
    root.querySelectorAll('#dt-steps li').forEach((li) => { li.className = ''; li.querySelector('.dt-count')?.remove(); });
    msg('');
  };
  $('dt-send').onclick = () => {
    if (!state.rec) return;
    $('dt-send').disabled = true;
    msg('보내는 중…');
    ctx.socket.timeout(5000).emit('devtest', state.rec, (err, res) => {
      $('dt-send').disabled = false;
      if (err || !res?.ok) {
        state.sent = { ok: false, error: err ? 'timeout' : res?.error || 'error' };
        msg(`보내지 못했습니다 (${state.sent.error}). 연결을 확인하고 다시 눌러 주세요.`, 'err');
        return;
      }
      state.sent = res;
      $('dt-send').hidden = true;
      msg(`보냈습니다 ✓ ${res.date} · 운영자 화면 '기기 시험'에 새 줄로 들어갑니다. 같은 이름으로 다시 보내도 날짜로 나뉩니다.`, 'ok');
    });
  };

  async function run({ name, camMode, permission, camOpen, getTrack }) {
    state.phase = 'running';
    $('dt-start').hidden = true;
    nameInput.disabled = true;
    msg('');
    const t0 = performance.now();
    const fcfg = ctx.getFusionCfg() || {};
    const cfg = ctx.getConfig() || {};
    const camMeasureMs = cfg.devtest?.camMeasureMs ?? 10000;
    step('perm', 'on');
    step('sensor', 'on');
    step('cam', camMode === 'auto' ? 'on' : 'skip', camMode === 'auto' ? '' : '카메라 모드 off');

    // 카메라 결과를 처음부터 모은다 (등급 판단 속도 시험 + 10초 측정)
    const samples = [];
    let firstAt = null;
    const off = ctx.camSubscribe((res) => {
      const t = performance.now();
      firstAt ??= t;
      const lagMs = Number.isFinite(res?.tCapture) && ctx.clock.synced ? ctx.clock.now() - res.tCapture : null;
      samples.push({ t, ms: res?.ms, ok: !!res?.ok, tCaptureLocal: res?.tCaptureLocal ?? null, lagMs });
    });
    let permOk = null, camOpened = false, camError = null, procStart = null, changesStart = 0;
    if (camOpen) {
      camOpen.then(() => {
        camOpened = true;
        const i = getTrack()?.info || {};
        procStart = i.procShort ?? null;
        changesStart = i.procChanges ?? 0;
      }, (e) => { camError = errName(e); });
    }
    const speedTest = (n, waitMs) => new Promise((resolve) => {
      const from = samples.length;
      const end = performance.now() + waitMs;
      const tick = () => {
        const got = samples.slice(from).map((s) => s.ms).filter(Number.isFinite);
        if (got.length >= n || performance.now() >= end) resolve(got.slice(0, n));
        else setTimeout(tick, 50);
      };
      tick();
    });

    let r;
    try {
      r = await decideTier({
        cfg: fcfg,
        cameraTest: async () => {
          if (camMode !== 'auto' || !camOpen) throw named('camMode-off');
          await camOpen;
          return speedTest(fcfg.tierFrames ?? 10, fcfg.tierWaitMs ?? 2000);
        },
        sensorCheck: async () => {
          permOk = await permission;
          step('perm', 'done', permOk ? '동작 센서 허용' : '동작 센서 거부·없음');
          if (!permOk) return { hz: 0, noiseDegS: null, gravity: null, unit: 'unknown', ok: false, failReason: 'permission' };
          ctx.gyro.start();
          return ctx.gyro.check();
        },
        aimProbe: async () => (await ctx.aim.requestPermission()) && (await ctx.aim.probe()),
        now: () => performance.now(),
      });
    } catch (e) {
      r = { tier: null, engine: null, reasons: [`error:${errName(e)}`], camMs: null, camFrames: 0, sensorQ: { ok: false, failReason: errName(e) }, ms: 0 };
    }
    const sq = r.sensorQ || {};
    const gs = ctx.gyro.core?.stats || {};
    const sensor = {
      ok: !!sq.ok, failReason: sq.failReason ?? null, hz: sq.hz ?? null, noiseDegS: sq.noiseDegS ?? null, gravity: sq.gravity ?? null,
      unit: gs.unitSource && gs.unitSource !== 'default' ? gs.unit : sq.unit ?? 'unknown', unitSource: gs.unitSource ?? null,
      sign: gs.sign ?? null, signSource: gs.signSource ?? null, permission: permOk,
    };
    step('sensor', 'done', sensorText(sensor));
    if (camMode === 'auto') step('perm', 'done', `${permOk ? '동작 센서 허용' : '동작 센서 거부·없음'} · ${camOpened ? '카메라 열림' : `카메라 ${camError || '…'}`}`);

    // ── 카메라 10초 (처음 결과부터) ──
    let cam = null;
    if (camMode === 'auto') {
      await Promise.resolve(camOpen).catch(() => {});
      if (camOpened) {
        const startAt = firstAt ?? performance.now();
        while (performance.now() - startAt < camMeasureMs) {
          const left = Math.max(0, Math.ceil((camMeasureMs - (performance.now() - startAt)) / 1000));
          step('cam', 'on', `${left}초 · 결과 ${samples.length}장 · 인식 ${samples.filter((s) => s.ok).length}장`);
          await sleep(250);
        }
      }
      off();
      const tr = getTrack();
      const i = tr?.info || {};
      const sum = summarizeCamSamples(samples.filter((s) => firstAt != null && s.t <= firstAt + camMeasureMs), camMeasureMs);
      const so = globalThis.screen?.orientation?.type || (innerWidth > innerHeight ? 'landscape' : 'portrait');
      cam = camOpened
        ? {
            opened: true, error: null, lens: i.lens ?? null, lensCandidates: i.lensCandidates ?? null, facing: i.facing ?? null,
            videoW: i.videoW || null, videoH: i.videoH || null,
            videoOrientation: i.videoW && i.videoH ? (i.videoW > i.videoH ? 'landscape' : i.videoW < i.videoH ? 'portrait' : 'square') : null,
            screenOrientation: so, worker: i.worker ?? null, rvfc: i.rvfc ?? null, measureMs: camMeasureMs,
            frames: sum.frames, fps: sum.fps, msMedian: sum.msMedian, msP90: sum.msP90,
            procAuto: i.procAuto ?? null, procStart, procEnd: i.procShort ?? null, procChanges: Math.max(0, (i.procChanges ?? 0) - changesStart),
            okFrames: sum.okFrames, okRatio: sum.okRatio, markersSeen: sum.markersSeen, lagSource: sum.lagSource, lagMsMedian: sum.lagMsMedian,
          }
        : { opened: false, error: camError || 'error' };
      tr?.stop?.('devtest');
      step('cam', 'done', camOpened ? camText({ camMode, cam }) : `못 엶 (${cam.error})`);
    } else off();
    ctx.gyro.stop();
    step('tier', 'done', tierText({ tier: r }));

    // ── 서버 시계 (다시 맞춘 뒤) ──
    step('clock', 'on');
    try { await Promise.race([ctx.clock.sync(3), sleep(4000)]); } catch { /* 끊김 */ }
    const clock = { synced: !!ctx.clock.synced, offsetMs: ctx.clock.synced ? ctx.clock.offset : null, rttMs: ctx.clock.rtt ?? null };
    step('clock', 'done', clock.synced ? `차 ${clock.offsetMs}ms · 왕복 ${clock.rttMs}ms` : '맞추지 못함 (연결 확인)');

    state.rec = {
      deviceName: name, ua: navigator.userAgent.slice(0, 200), lang: navigator.language?.slice(0, 10) ?? null,
      camMode, oneTap: camMode === 'auto' ? !!(permOk && camOpened) : null,
      durationMs: Math.round(performance.now() - t0),
      sensor, cam, clock,
      tier: { tier: r.tier ?? null, engine: r.engine ?? null, reasons: r.reasons || [], camMs: r.camMs ?? null, camFrames: r.camFrames ?? 0, ms: r.ms ?? null },
    };
    state.phase = 'done';
    renderCard(state.rec);
    $('dt-send').hidden = false;
    $('dt-again').hidden = false;
    nameInput.disabled = false;
    msg('결과를 확인하고 서버로 보내 주세요.');
  }

  function renderCard(rec) {
    const c = rec.cam;
    const rows = [
      ['기종', rec.deviceName],
      ['OS·브라우저', ua.label],
      ['등급', tierText(rec)],
      ['센서 (Hz / 잡음 / 단위 / 부호)', sensorText(rec.sensor)],
      ['중력', rec.sensor.gravity ?? '?'],
      ['카메라 (ms 중앙값 / 초당 / 렌즈)', camText(rec)],
    ];
    if (c?.opened) {
      rows.push(
        ['처리 ms p90', c.msP90 ?? '?'],
        ['렌즈 후보', c.lensCandidates ?? '?'],
        ['영상', `${c.videoW ?? '?'}×${c.videoH ?? '?'} (${c.videoOrientation ?? '?'}) · 화면 ${c.screenOrientation ?? '?'}`],
        ['워커 · rVFC', `${c.worker ? '예' : '아니오'} · ${c.rvfc ? '예' : '아니오'}`],
        ['처리 해상도', `${c.procStart ?? '?'} → ${c.procEnd ?? '?'}${c.procAuto ? ` (자동, ${c.procChanges}번 바꿈)` : ' (고정)'}`],
        ['표식 인식', c.markersSeen ? `${Math.round(c.okRatio * 100)}% (${c.okFrames}/${c.frames})` : `안 보임 (${c.frames}장)`],
        ['lagSource', c.lagSource ?? '?'],
      );
    }
    rows.push(
      ['탭 한 번 권한', rec.oneTap == null ? '–' : rec.oneTap ? '예' : '아니오'],
      ['서버 시계', rec.clock.synced ? `차 ${rec.clock.offsetMs}ms · 왕복 ${rec.clock.rttMs}ms` : '?'],
      ['걸린 시간', `${(rec.durationMs / 1000).toFixed(1)}초`],
    );
    $('dt-card').innerHTML = `<table>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>`;
    $('dt-card').hidden = false;
  }

  window.addEventListener('pagehide', () => clearInterval(metaTimer));
  return { get state() { return state; } };
}
