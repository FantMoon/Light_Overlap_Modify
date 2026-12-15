// 현장 설정 묶음 (P4 AQ, 계획서 P5-1): config/tokyo.env 같은 KEY=값 파일을 환경변수로 읽는다.
//   node server/index.js --env-file config/tokyo.env        (이 파일이 직접 읽음, Node 버전과 상관없이)
//   node --env-file=config/tokyo.env server/index.js        (Node 20.6+가 읽음. 이 파일은 할 일 없음)
//   npm run dev:phone -- --env-file config/tokyo.env        (터널 스크립트도 같은 함수)
// 이미 있는 환경변수가 이긴다 (Node --env-file과 같은 규칙: 터미널에서 잠깐 바꿔 볼 수 있게).
// 참고: Node 22+는 스크립트 뒤에 쓴 --env-file도 파일이 있는지만 먼저 본다 (읽지는 않음). 파일이 없으면 이 코드까지 오지 않고
//   Node가 'node.exe: <파일>: not found'로 끝낸다 (exit 9). 있으면 읽는 것은 이 파일이다.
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

/** 명령줄에서 --env-file <파일> 또는 --env-file=<파일>. 없으면 null */
export function envFileArg(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--env-file') return argv[i + 1] ?? null;
    if (argv[i].startsWith('--env-file=')) return argv[i].slice('--env-file='.length);
  }
  return null;
}
