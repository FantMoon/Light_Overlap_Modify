// E2E 문서용 캡처를 어디에 쓸지 (P5 AT-4).
//   기본: 임시 폴더 (docs/screenshots를 건드리지 않음 → E2E를 돌려도 git에 변경이 생기지 않는다)
//   --update-screenshots: docs/screenshots에 덮어쓴다 (문서 그림을 새로 찍을 때만)
// 어느 쪽이든 끝에 경로를 찍어 둔다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const UPDATE_SCREENSHOTS = process.argv.includes('--update-screenshots');

/** 문서용 캡처 폴더. name = 임시 폴더 이름에 붙일 E2E 이름 */
export function docShotsDir(name) {
  const dir = UPDATE_SCREENSHOTS ? path.join(ROOT, 'docs', 'screenshots') : fs.mkdtempSync(path.join(os.tmpdir(), `gyeopbit-docshots-${name}-`));
  fs.mkdirSync(dir, { recursive: true });
  console.log(UPDATE_SCREENSHOTS ? `문서용 캡처: docs/screenshots에 덮어씀 (--update-screenshots)` : `문서용 캡처: 임시 폴더 ${dir} (docs/screenshots에 쓰려면 --update-screenshots)`);
  return dir;
}
