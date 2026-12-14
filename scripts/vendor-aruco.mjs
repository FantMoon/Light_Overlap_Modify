// js-aruco2 원본(public/vendor/js-aruco2/aruco.js, cv.js)을 ES 모듈 aruco.esm.js로 감싼다 (P2 Q0 = vendor 폴더).
// 원본은 고치지 않는다. 라이브러리를 새로 받으면 두 파일만 바꾸고 이 스크립트를 다시 돌린다:
//   node scripts/vendor-aruco.mjs
//
// 원본은 브라우저 전역(this.CV, this.AR) 또는 CommonJS(require('./cv'))를 쓴다.
// 여기서는 두 파일을 각각 함수로 감싸고 같은 객체를 this로 넘겨, CV를 먼저 만든 뒤 AR이 this.CV를 쓰게 한다.
// (aruco.js 첫 줄 `var CV = this.CV || require('./cv').CV;`는 this.CV가 있으므로 require를 부르지 않는다.)
// ES 모듈은 엄격 모드이므로 원본이 엄격 모드에서도 도는지 테스트(test/markers.test.js, camtrack 테스트)가 확인한다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'public/vendor/js-aruco2');
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

const cv = read('cv.js');
const aruco = read('aruco.js');
const out = `// 자동 생성 파일 — 고치지 마세요. scripts/vendor-aruco.mjs가 만든다.
// js-aruco2 2.0.0 (MIT, https://github.com/damianofalcioni/js-aruco2) 의 src/cv.js, src/aruco.js를 그대로 감싼 ES 모듈.
// 라이선스: 같은 폴더 LICENSE.txt. posit1/2.js·svd.js(AForge.NET LGPL 부분)는 넣지 않았다.
// 원본 sha256 앞 16자리: cv.js ${sha(cv)}, aruco.js ${sha(aruco)}
const scope = {};
(function () {
${cv}
}).call(scope);
(function () {
${aruco}
}).call(scope);
export const CV = scope.CV;
export const AR = scope.AR;
`;
fs.writeFileSync(path.join(DIR, 'aruco.esm.js'), out);
console.log(`aruco.esm.js ${(out.length / 1024).toFixed(1)}KB (cv ${sha(cv)}, aruco ${sha(aruco)})`);
