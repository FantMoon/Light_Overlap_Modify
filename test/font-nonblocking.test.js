// 외부 사이트의 스타일시트가 응답하지 않아도 화면이 떠야 한다 (막는 stylesheet는 뒤의 모든 스크립트를 멈춘다)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('외부 스타일시트는 화면·스크립트를 막지 않게 불러온다', () => {
  let n = 0;
  for (const p of ['phone/index', 'display/index', 'admin/index', 'admin/poster']) {
    const html = fs.readFileSync(new URL(`../public/${p}.html`, import.meta.url), 'utf8');
    for (const [tag] of html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="https?:[^>]*>/g)) {
      n++;
      assert.match(tag, /media="print"/, `${p}: ${tag}`);
    }
  }
  assert.ok(n >= 2);
});
