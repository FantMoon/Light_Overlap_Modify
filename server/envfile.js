// 현장 설정 묶음 (P4 AQ, 계획서 P5-1): config/tokyo.env 같은 KEY=값 파일을 환경변수로 읽는다.
//   npm start -- --config config/tokyo.env                  (P5 AT-3: 권장. 이 파일이 직접 읽음, Node 버전과 상관없이)
//   npm run start:tokyo                                     (= node server/index.js --config config/tokyo.env)
//   npm run dev:phone -- --config config/tokyo.env          (터널 스크립트도 같은 함수)
// 이미 있는 환경변수가 이긴다 (Node --env-file과 같은 규칙: 터미널에서 잠깐 바꿔 볼 수 있게).
// P5 AT-3: --env-file은 Node 자신의 옵션이라 Node 22+는 스크립트 뒤에 써도 가로챈다 — 파일이 없으면 이 코드까지 오지 않고
//   Node가 영어로 'node.exe: <파일>: not found'를 찍고 끝낸다 (exit 9, 이 PC Node 24에서 확인). 그래서 우리 옵션 이름은 --config.
//   --env-file도 예전 명령을 위해 받기는 한다 (파일이 있으면 읽는 것은 이 파일).
// 파일이 주어졌는데 없거나 못 읽으면 부르는 쪽(index.js·tunnel.mjs)이 한국어 안내(configFileHelp)를 찍고 exit 1.
// 형식: 빈 줄·# 주석, KEY=값, 값은 '…'·"…"로 감쌀 수 있고 "…" 안의 \n은 줄바꿈. 줄 끝 # 주석은 따옴표 밖에서만. export KEY=값도 받는다.
import fs from 'node:fs';

/** @returns {Array<[string, string]>} 파일 순서대로 (같은 키가 또 나오면 뒤의 것) */
export function parseEnv(text) {
  const out = new Map();
  for (const raw of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2];
    const q = v[0];
    if ((q === '"' || q === "'") && v.indexOf(q, 1) > 0) {
      v = v.slice(1, v.indexOf(q, 1));
      if (q === '"') v = v.replace(/\\n/g, '\n');
    } else {
      v = v.replace(/\s+#.*$/, '').trim();
    }
    out.set(m[1], v);
  }
  return [...out];
}

/**
 * 파일을 읽어 env에 없는 키만 넣는다.
 * @returns {{ file: string, set: string[], kept: string[] }} 넣은 키, 이미 있어서 그대로 둔 키
 */
export function loadEnvFile(file, env = process.env, log = (m) => console.log(m)) {
  const text = fs.readFileSync(file, 'utf8'); // 없으면 예외 (부르는 쪽이 안내)
  const set = [], kept = [];
  for (const [k, v] of parseEnv(text)) {
    if (env[k] !== undefined) { kept.push(k); continue; }
    env[k] = v;
    set.push(k);
  }
  // 값은 찍지 않는다 (비밀번호·토큰)
  log(`[env] ${file}: ${set.length}개 읽음${set.length ? ` (${set.join(', ')})` : ''}${kept.length ? ` · 이미 있는 환경변수가 이김: ${kept.join(', ')}` : ''}`);
  return { file, set, kept };
}

const FLAGS = ['--config', '--env-file'];

/**
 * 명령줄에서 --config <파일>, --config=<파일> (예전 이름 --env-file도). 없으면 null.
 * 옵션만 있고 파일 이름이 없으면 '' (부르는 쪽이 안내하고 끝냄)
 */
export function envFileArg(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i++) {
    for (const f of FLAGS) {
      if (argv[i] === f) return argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : '';
      if (argv[i].startsWith(`${f}=`)) return argv[i].slice(f.length + 1);
    }
  }
  return null;
}

/** 설정 파일을 못 읽었을 때 안내 (한국어, 여러 줄). file = 주어진 경로, abs = 찾아본 전체 경로 */
export function configFileHelp(file, abs, err) {
  if (!file) return ['[설정] --config 뒤에 설정 파일 경로가 없습니다.', '  예: npm start -- --config config/tokyo.env'].join('\n');
  const why = err?.code === 'ENOENT' ? '파일이 없습니다' : err?.code === 'EISDIR' ? '폴더입니다 (파일 경로를 주세요)' : `읽지 못했습니다 (${err?.code || err?.message || err})`;
  return [
    `[설정] 설정 파일을 읽지 못해 서버를 켜지 않았습니다: ${file}`,
    `  찾아본 곳: ${abs}`,
    `  이유: ${why}`,
    '  할 일: config/tokyo.env.example을 config/tokyo.env로 복사해 값을 채운 뒤 다시 켜세요.',
    '        (경로는 이 폴더 기준. 예: npm start -- --config config/tokyo.env 또는 npm run start:tokyo)',
  ].join('\n');
}
