// 현장 점검 판정 (P5 AY-1): 운영자 '현장 점검' 탭. 서버가 값을 모아(app.js siteCheckInputs) 여기서 판정하고,
// 운영자 화면은 같은 함수로 표와 '점검 결과 복사'(마크다운)를 만든다. DOM·Node API 없음 (Node 시험이 같은 함수를 부른다).
//   status: 'pass'(통과) | 'warn'(주의: 열어도 되지만 확인) | 'fail'(실패: 고친 뒤 개장)
// 운영자용 글이라 한국어만 쓴다.
import { qrWarning } from './publicurl.js';

export const SITE_CHECK_LABEL = { pass: '통과', warn: '주의', fail: '실패' };
const MB = (b) => `${(b / 1e6).toFixed(0)}MB`;
const GB = (b) => `${(b / 1e9).toFixed(1)}GB`;
const ago = (ms) => (ms == null ? '–' : ms < 90e3 ? `${Math.round(ms / 1000)}초 전` : ms < 90 * 60e3 ? `${Math.round(ms / 60e3)}분 전` : `${(ms / 3600e3).toFixed(1)}시간 전`);
const offsetText = (min) => `${min >= 0 ? '+' : '−'}${String(Math.floor(Math.abs(min) / 60)).padStart(2, '0')}:${String(Math.abs(min) % 60).padStart(2, '0')}`;

/** 기본 비밀번호 (config.js의 ADMIN_PASSWORD 기본값) */
export const DEFAULT_ADMIN_PASSWORD = 'gyeopbit';

/**
 * 5일 동안 data 폴더가 늘어날 크기 (바이트, 대략). 캔버스는 P5 AU-2 1× 측정(획당 약 2.5KB, 구운 층 장당 약 3.5MB),
 * 스냅샷은 snapshotMs마다 한 장 × 운영 시간 (장 크기는 지금 latest.jpg).
 */
export function estimateDataBytes({ scale, bakeEvery = 2000, snapshotMs = 10000, snapshotBytes = 300e3 }) {
  const strokes = (scale?.peoplePerDay ?? 300) * (scale?.strokesPerPerson ?? 40) * (scale?.days ?? 5);
  const canvas = strokes * 2500 + Math.ceil(strokes / bakeEvery) * 3.5e6;
  const snaps = (3600e3 / snapshotMs) * (scale?.hoursPerDay ?? 8) * (scale?.days ?? 5) * snapshotBytes;
  return { canvas, snapshots: snaps, total: canvas + snaps };
}

/**
 * @param {object} x 서버가 모은 값 (app.js siteCheckInputs)
 * @returns {{ id: string, title: string, status: 'pass'|'warn'|'fail', detail: string }[]}
 */
export function siteChecks(x) {
  const out = [];
  const add = (id, title, status, detail) => out.push({ id, title, status, detail });

  // 1. https·터널 (QR이 가리키는 주소)
  {
    const url = x.publicUrl?.url || '';
    const src = { tunnel: '터널', admin: '운영자가 넣음', env: '환경변수 PUBLIC_URL' }[x.publicUrl?.source] || '';
    const w = url ? qrWarning(url) : null;
    if (!url) add('https', 'HTTPS·터널 (QR 주소)', 'fail', '공개 주소가 없습니다: QR이 표시 화면을 연 주소(localhost 등)를 따릅니다 → npm run dev:phone 또는 PUBLIC_URL');
    else if (w?.kind === 'localhost') add('https', 'HTTPS·터널 (QR 주소)', 'fail', `QR이 폰에서 열 수 없는 주소(${w.host})입니다`);
    else if (w?.kind === 'insecure') add('https', 'HTTPS·터널 (QR 주소)', 'fail', `HTTPS가 아닙니다(${url}): 폰에서 카메라·움직임 센서가 막힙니다`);
    else add('https', 'HTTPS·터널 (QR 주소)', 'pass', `${url}${src ? ` (${src})` : ''}${x.publicUrl?.source === 'tunnel' ? ' · 임시 터널: 끊겨 다시 열리면 주소와 QR이 바뀜' : ''}`);
  }

  // 2. 표시 화면 연결·프레임·WebGL
  {
    const ds = (x.displays || []).slice().sort((a, b) => a.ageMs - b.ageMs);
    const d = ds[0];
    if (!d) add('display', '표시 화면 (연결·프레임·WebGL)', 'fail', '연결된 표시 화면이 없습니다 (npm run kiosk 또는 /display)');
    else {
      const problems = [];
      let st = 'pass';
      const bad = (s, m) => { problems.push(m); if (s === 'fail' || st === 'pass') st = s; };
      if (d.ageMs > 15000) bad('warn', `상태 보고가 ${Math.round(d.ageMs / 1000)}초 없음`);
      if (d.glLost) bad('fail', 'WebGL을 잃음 (되살아나기를 기다리는 중)');
      if (d.fps != null && d.fps < 50) bad('warn', `프레임 ${d.fps.toFixed(0)}fps (60 아래)`);
      if (/SwiftShader|llvmpipe|Basic Render|Microsoft Basic/i.test(d.webgl || '')) bad('warn', `그래픽 카드가 아니라 소프트웨어로 그림 (${d.webgl})`);
      if (d.reloads > 0) bad('warn', `스스로 새로고침 ${d.reloads}번 (마지막: ${d.lastReload || '?'})`);
      if (d.busy) problems.push('다시 그리는 중');
      const base = `${d.fps != null ? `${d.fps.toFixed(0)}fps` : 'fps ?'} · WebGL ${d.webgl || '?'}${ds.length > 1 ? ` · 표시 화면 ${ds.length}개` : ''}`;
      add('display', '표시 화면 (연결·프레임·WebGL)', st, problems.length ? `${problems.join(' · ')} — ${base}` : base);
    }
  }

  // 3. 투사 보정 저장
  {
    const w = x.warp;
    const d = (x.displays || [])[0];
    if (!w?.corners) add('warp', '투사 보정 저장', 'warn', '투사 보정이 서버에 없습니다 (표시 화면에서 C로 네 모서리를 맞추면 저장됨)');
    else if (d && !d.warp) add('warp', '투사 보정 저장', 'warn', '서버에는 있는데 지금 표시 화면 저장소에는 없습니다 (새로고침하면 되살림)');
    else add('warp', '투사 보정 저장', 'pass', `서버 settings.json에 저장 (${w.at || '시각 모름'}${w.viewport ? ` · 화면 ${w.viewport.w}×${w.viewport.h}` : ''})`);
  }

  // 4. 카메라 (표식·camMode·엔진·투사면 가로)
  {
    const parts = [`카메라 ${x.camMode}`, `엔진 ${x.aimEngine}`, `투사면 가로 ${x.physicalWidthM}m${x.physicalWidthTuned ? '' : ' (기본값)'}`];
    if (x.camMode === 'auto') {
      parts.splice(1, 0, `표식 ${x.markersShown ? '보임' : '숨김'}`);
      const warns = [];
      if (!x.markersShown) warns.push('표식이 꺼져 있어 카메라 엔진이 벽을 못 찾습니다');
      if (!x.physicalWidthTuned) warns.push("투사면 가로를 실측해 '고급 설정'에 넣으세요");
      add('camera', '카메라 (표식·모드·엔진·투사면 가로)', warns.length ? 'warn' : 'pass', `${warns.length ? `${warns.join(' · ')} — ` : ''}${parts.join(' · ')}`);
    } else {
      add('camera', '카메라 (표식·모드·엔진·투사면 가로)', 'pass', `${parts.join(' · ')} (카메라를 안 씀: 자이로·간단 모드·터치)`);
    }
  }

  // 5. 운영자 비밀번호·표시 화면 토큰
  {
    const warns = [];
    let st = 'pass';
    if (x.adminPasswordDefault) { st = 'fail'; warns.push(`운영자 비밀번호가 기본값('${DEFAULT_ADMIN_PASSWORD}')입니다 → ADMIN_PASSWORD`); }
    else if ((x.adminPasswordLength ?? 0) < 8) { st = 'warn'; warns.push('운영자 비밀번호가 8자보다 짧습니다'); }
    if (x.displayTokenSource === 'env' && (x.displayTokenLength ?? 0) < 16) { if (st === 'pass') st = 'warn'; warns.push('표시 화면 토큰(DISPLAY_TOKEN)이 16자보다 짧습니다'); }
    add('secrets', '운영자 비밀번호·표시 화면 토큰', st, warns.length ? warns.join(' · ') : `비밀번호 기본값 아님 · 표시 화면 토큰 ${x.displayTokenSource === 'env' ? '환경변수' : '서버가 만든 임의 값'}`);
  }

  // 6. 디스크 (5일 예상 대비)
  {
    const need = x.need?.total ?? 0;
    if (!x.disk) add('disk', '디스크 남은 공간', 'warn', '남은 공간을 읽지 못했습니다 (탐색기에서 확인)');
    else {
      const free = x.disk.free;
      const detail = `남음 ${GB(free)} · 5일 예상 ${MB(need)} (캔버스 ${MB(x.need.canvas)} + 스냅샷 ${MB(x.need.snapshots)}) · 지금 data ${MB(x.dataBytes ?? 0)}`;
      add('disk', '디스크 남은 공간', free < need ? 'fail' : free < need * 3 ? 'warn' : 'pass', detail);
    }
  }

  // 7. 마지막 저장·구운 층
  {
    const c = x.canvas || {};
    const now = x.now;
    const saveAge = c.lastSaveAt ? now - c.lastSaveAt : null;
    const bakeAge = c.lastBakeAt ? now - c.lastBakeAt : null;
    const detail = `마지막 저장 ${ago(saveAge)} · 마지막 구운 층 ${c.latestBake ? `${c.latestBake.n}번 ${ago(bakeAge)}` : '없음'} · 그 뒤 획 ${c.sinceBake ?? 0}개 (${c.bakeEvery}개마다)`;
    if (c.appendError || c.saveError) add('saved', '마지막 저장·구운 층', 'fail', `저장 실패: ${c.appendError || c.saveError} — ${detail}`);
    else if (saveAge == null || saveAge > (x.autosaveMs ?? 30000) * 3) add('saved', '마지막 저장·구운 층', 'warn', `저장이 늦습니다 — ${detail}`);
    else if ((c.sinceBake ?? 0) > (c.bakeEvery ?? 2000) * 2) add('saved', '마지막 저장·구운 층', 'warn', `표시 화면이 구운 층을 오래 못 올렸습니다 (표시 화면 연결 확인) — ${detail}`);
    else add('saved', '마지막 저장·구운 층', 'pass', detail);
  }

  // 8. 서버 시각·시간대 (운영자 기기와 비교)
  {
    const detail = `서버 ${x.serverTime} (${x.timezone} ${offsetText(x.serverOffsetMin)}) · 이 기기 ${offsetText(x.browserOffsetMin)} · 시계 차이 ${(Math.abs(x.clockDiffMs) / 1000).toFixed(0)}초`;
    const warns = [];
    if (x.browserOffsetMin != null && x.serverOffsetMin !== x.browserOffsetMin) warns.push('서버 시간대가 이 기기와 다릅니다: 날짜별 파일이 현지 자정에 나뉘지 않습니다 (TZ_NAME)');
    if (Math.abs(x.clockDiffMs) > 60000) warns.push('서버 시계가 1분 넘게 다릅니다 (Windows 시간 동기화)');
    add('clock', '서버 시각·시간대', warns.length ? 'warn' : 'pass', warns.length ? `${warns.join(' · ')} — ${detail}` : detail);
  }

  // 9. 최근 손 → 서버 지연
  {
    const s = x.latency?.server;
    if (!s?.n) add('latency', '최근 손→서버 p95', 'warn', '지금 그리는 사람이 없어 모릅니다 (운영자 폰으로 한 번 그려 보세요)');
    else add('latency', '최근 손→서버 p95', s.p95 <= 100 ? 'pass' : s.p95 <= 200 ? 'warn' : 'fail', `p95 ${s.p95.toFixed(0)}ms · p50 ${s.p50.toFixed(0)}ms (n ${s.n})`);
  }

  // 10. 최근 백업
  {
    const b = x.backup || {};
    const every = x.backupEveryMs ?? 3600e3;
    if (!b.enabled) add('backup', '최근 백업', 'warn', 'BACKUP_DIR가 없어 백업이 꺼져 있습니다 (USB 등에 BACKUP_DIR)');
    else if (b.lastError && (!b.lastOk || b.lastAt > b.lastOk)) add('backup', '최근 백업', 'fail', `마지막 백업 실패: ${b.lastError} (${b.dir})`);
    else if (!b.lastOk) add('backup', '최근 백업', 'warn', `아직 백업하지 않았습니다 ('지금 백업') — ${b.dir}`);
    else {
      const age = x.now - Date.parse(b.lastOk);
      add('backup', '최근 백업', age > every * 2 ? 'warn' : 'pass', `${ago(age)} · ${b.lastFolder} · 파일 ${b.lastFiles}개 (바뀐 것 ${b.lastCopied}개) — ${b.dir}`);
    }
  }
  return out;
}

/** 전체 판정: 실패가 하나라도 있으면 fail, 주의가 있으면 warn */
export function overallStatus(checks) {
  return checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass';
}

/** '점검 결과 복사' 마크다운 */
export function siteCheckMarkdown(checks, { at = '', who = '' } = {}) {
  const icon = { pass: '✅', warn: '⚠️', fail: '❌' };
  const all = overallStatus(checks);
  const lines = [`## 겹빛 현장 점검 ${at}`.trim(), '', `전체: ${icon[all]} ${SITE_CHECK_LABEL[all]}${who ? ` · ${who}` : ''}`, '', '| 항목 | 판정 | 내용 |', '|---|---|---|'];
  for (const c of checks) lines.push(`| ${c.title} | ${icon[c.status]} ${SITE_CHECK_LABEL[c.status]} | ${c.detail.replace(/\|/g, '\\|')} |`);
  return lines.join('\n');
}
