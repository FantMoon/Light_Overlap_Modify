// 글꼴·스타일·스크립트를 외부 사이트에서 받지 않는다 (글꼴 CDN이 막히자 화면 전체가 멈춘 적이 있다)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const pub = new URL('../public/', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, pub), 'utf8');

test('화면 HTML은 외부 사이트의 스타일시트·스크립트를 쓰지 않는다', () => {
  for (const p of ['phone/index.html', 'display/index.html', 'admin/index.html', 'admin/poster.html']) {
    assert.doesNotMatch(read(p), /<(link|script)\b[^>]*(href|src)="(https?:)?\/\//, p);
  }
});

test('Pretendard 글꼴 파일이 모두 서버에 있다', () => {
  const css = read('vendor/pretendard/pretendard.css');
  const files = [...css.matchAll(/url\(\.\/([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(files.length > 50);
  for (const f of files) assert.equal(fs.readFileSync(new URL(`vendor/pretendard/${f}`, pub)).subarray(0, 4).toString(), 'wOF2', f);
  assert.match(css, /font-family: Pretendard;/);
});
