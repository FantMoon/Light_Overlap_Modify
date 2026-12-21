// P5 AX 일본어·일본 관객 환경: 폰 세 언어(빠진 키 0, 모양 같음), 브라우저 언어로 고르기,
// 앱 안 브라우저(LINE·카카오톡·인스타그램·페이스북) 판별과 바깥 브라우저 주소, QR 주소의 openExternalBrowser=1,
// 표시 화면 글(일본어+영어 / ?lang=ko), 포스터 글·자세, /admin/poster.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import QRCode from 'qrcode';
import { STRINGS, LANGS, LANG_LABELS, pickLang } from '../public/phone/i18n.js';
import { inAppKind, externalOpenUrl, withExternalBrowser } from '../public/phone/inapp.js';
import { phoneJoinUrl } from '../public/shared/publicurl.js';
import { DISPLAY_TEXT, displayLang } from '../public/display/text.js';
import { POSTER_TEXT, posterSteps } from '../public/shared/poster-text.js';
import { postureFor } from '../public/phone/gyro-core.js';
import { config } from '../server/config.js';
import { start } from './helpers.js';

const shape = (v) => (typeof v === 'function' ? `fn${v.length}` : Array.isArray(v) ? `arr${v.length}` : typeof v);

test('AX-1 폰 글: 한·영·일 키가 같고 (빠진 키 0), 모양(글·함수 인자 수·배열 길이)도 같음, 빈 글 없음', () => {
  assert.deepEqual(LANGS, ['ko', 'ja', 'en']);
  assert.deepEqual(Object.keys(LANG_LABELS), LANGS);
  const keys = Object.keys(STRINGS.ko);
  for (const l of LANGS) {
    assert.deepEqual(Object.keys(STRINGS[l]).sort(), [...keys].sort(), `${l} 키`);
    for (const k of keys) {
      assert.equal(shape(STRINGS[l][k]), shape(STRINGS.ko[k]), `${l}.${k} 모양`);
      const v = STRINGS[l][k];
      const text = typeof v === 'function' ? v(3) : Array.isArray(v) ? v.join('') : v;
      assert.ok(text && text.trim(), `${l}.${k} 비었음`);
    }
  }
  // 일본어는 정말 일본어 (가나가 들어 있음) — 영어·한국어를 그대로 베끼지 않았는지
  const kana = /[぀-ヿ]/;
  const notJa = keys.filter((k) => { const v = STRINGS.ja[k]; const s = typeof v === 'function' ? v(3) : Array.isArray(v) ? v.join('') : v; return !kana.test(s) && !/[一-鿿]/.test(s); });
  assert.deepEqual(notJa, [], '가나·한자 없는 일본어 글');
  assert.ok(!keys.some((k) => /[가-힣]/.test(String(STRINGS.ja[k]))), '일본어에 한글 없음');
});

test('AX-1 언어 고르기: 브라우저 언어 목록에서 처음 맞는 것, 없으면 영어', () => {
  assert.equal(pickLang(['ja-JP', 'en-US']), 'ja');
  assert.equal(pickLang(['ja']), 'ja');
  assert.equal(pickLang(['ko-KR', 'ja-JP']), 'ko');
  assert.equal(pickLang(['zh-TW', 'ja-JP']), 'ja', '두 번째 언어라도 맞으면');
  assert.equal(pickLang(['en-GB']), 'en');
  assert.equal(pickLang(['fr-FR', 'de']), 'en');
  assert.equal(pickLang([]), 'en');
  assert.equal(pickLang([undefined, null, '']), 'en');
  assert.equal(pickLang(['JA_jp']), 'ja');
});

const UA = {
  lineIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.5.0',
  lineAndroid: 'Mozilla/5.0 (Linux; Android 14; SO-51D Build/64.2.C.0.165; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.82 Mobile Safari/537.36 Line/14.6.1/IAB',
  kakao: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.6.0',
  instaIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 330.0.0.0 (iPhone15,2; iOS 17_4; ja_JP; ja-JP; scale=3.00; 1179x2556; 600000000)',
  instaAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36 Instagram 330.0.0.0 Android',
  fbIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/460.0.0.0;FBBV/1;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.4;FBSS/3;FBID/phone;FBLC/ja_JP;FBOP/5]',
  safari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  chrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
  online: 'Mozilla/5.0 Online/1.0',
};

test('AX-2 앱 안 브라우저 판별: LINE(iOS·안드로이드)·카카오톡·인스타그램·페이스북, 일반 Safari·Chrome은 아님', () => {
  assert.equal(inAppKind(UA.lineIos), 'line');
  assert.equal(inAppKind(UA.lineAndroid), 'line');
  assert.equal(inAppKind(UA.kakao), 'kakao');
  assert.equal(inAppKind(UA.instaIos), 'instagram');
  assert.equal(inAppKind(UA.instaAndroid), 'instagram');
  assert.equal(inAppKind(UA.fbIos), 'facebook');
  assert.equal(inAppKind(UA.safari), null);
  assert.equal(inAppKind(UA.chrome), null);
  assert.equal(inAppKind(UA.online), null, "'Online/'은 LINE이 아님");
});

test('AX-2 바깥 브라우저 주소: LINE은 openExternalBrowser=1, 카카오는 kakaotalk://, 안드로이드는 크롬 intent, iOS 인스타·페북은 없음(주소 복사)', () => {
  const here = 'https://calm-sea.trycloudflare.com/?debug=0';
  assert.equal(externalOpenUrl(here, UA.lineIos), 'https://calm-sea.trycloudflare.com/?debug=0&openExternalBrowser=1');
  assert.equal(externalOpenUrl('https://a.example/?openExternalBrowser=1', UA.lineAndroid), 'https://a.example/?openExternalBrowser=1', '두 번 붙이지 않음');
  assert.equal(externalOpenUrl(here, UA.kakao), 'kakaotalk://web/openExternal?url=' + encodeURIComponent(here));
  assert.equal(externalOpenUrl(here, UA.instaAndroid), 'intent://calm-sea.trycloudflare.com/?debug=0#Intent;scheme=https;package=com.android.chrome;end');
  assert.equal(externalOpenUrl(here, UA.instaIos), null);
  assert.equal(externalOpenUrl(here, UA.fbIos), null);
  assert.equal(externalOpenUrl(here, UA.safari), null);
  assert.equal(withExternalBrowser('not a url'), 'not a url');
});

test('AX-2 QR 주소: 공개 주소 + /?openExternalBrowser=1 (설정으로 끌 수 있음)', async (t) => {
  assert.equal(phoneJoinUrl('https://x.trycloudflare.com'), 'https://x.trycloudflare.com/?openExternalBrowser=1');
  assert.equal(phoneJoinUrl('https://x.example/gyeopbit/'), 'https://x.example/gyeopbit/?openExternalBrowser=1');
  assert.equal(phoneJoinUrl('https://x.example', { openExternalBrowser: false }), 'https://x.example/');
  assert.equal(config.qr.openExternalBrowser, true, '기본 켬');
  const opts = { type: 'svg', margin: 1, errorCorrectionLevel: 'M' };
  const pub = 'https://calm-sea-words.trycloudflare.com';
  const on = start(t, { publicUrl: pub });
  assert.equal(await (await fetch(`${on.base}/qr.svg`)).text(), await QRCode.toString(`${pub}/?openExternalBrowser=1`, opts));
  assert.equal((await (await fetch(`${on.base}/api/config`)).json()).qrOpenExternal, true);
  const off = start(t, { publicUrl: pub, qr: { openExternalBrowser: false } });
  assert.equal(await (await fetch(`${off.base}/qr.svg`)).text(), await QRCode.toString(`${pub}/`, opts), '끄면 P4와 같은 QR');
  assert.equal((await (await fetch(`${off.base}/api/config`)).json()).qrOpenExternal, false);
});

test('AX-1 표시 화면 글: 기본 일본어(+영어), ?lang=ko면 한국어(P4 글 그대로), 키·모양 같음', () => {
  assert.equal(displayLang(''), 'ja');
  assert.equal(displayLang('?lang=ko'), 'ko');
  assert.equal(displayLang('?lang=ja&token=x'), 'ja');
  assert.equal(displayLang('?lang=fr'), 'ja');
  const keys = Object.keys(DISPLAY_TEXT.ko);
  assert.deepEqual(Object.keys(DISPLAY_TEXT.ja).sort(), [...keys].sort());
  for (const k of keys) assert.equal(shape(DISPLAY_TEXT.ja[k]), shape(DISPLAY_TEXT.ko[k]), k);
  // 한국어는 P4 글과 같다
  assert.equal(DISPLAY_TEXT.ko.guideMain, 'QR로 접속해 함께 그려요');
  assert.equal(DISPLAY_TEXT.ko.slots(0, 10), '지금 0 / 10명 그리는 중');
  assert.equal(DISPLAY_TEXT.ko.slotsQueue(10, 3), '지금 10명 그리는 중 · 대기 3명');
  // 일본어 화면에는 영어가 함께
  assert.match(DISPLAY_TEXT.ja.slots(2, 10), /描いている人 2 \/ 10.*Painting 2 \/ 10/);
  assert.match(DISPLAY_TEXT.ja.slotsQueue(10, 3), /待ち 3.*Waiting 3/);
  assert.equal(DISPLAY_TEXT.ja.guideSub, 'Scan to paint together');
});

test('AX-3 포스터 글: 모든 항목 한·영·일, 3단계, 자세는 postureFor(camMode)에 따라', () => {
  const each = (o, where) => { for (const l of ['ja', 'en', 'ko']) assert.ok(o[l]?.trim(), `${where}.${l}`); };
  for (const k of ['lead', 'cam', 'privacy', 'film', 'photo']) each(POSTER_TEXT[k], k);
  for (const p of ['back', 'top']) each(POSTER_TEXT.posture[p], `posture.${p}`);
  const back = posterSteps(postureFor('auto').posture);
  const top = posterSteps(postureFor('off').posture);
  assert.equal(back.length, 3);
  back.forEach((s, i) => each(s, `back.${i}`));
  top.forEach((s, i) => each(s, `top.${i}`));
  assert.match(back[2].ja, /背面/);
  assert.match(top[2].ja, /上の部分/);
  assert.equal(back[0], top[0]);
});

test('AX-3 /admin/poster: 페이지와 스크립트', async (t) => {
  const { base } = start(t);
  const r = await fetch(`${base}/admin/poster`);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /poster\.js/);
  assert.match(html, /@page \{ size: A4 portrait/);
  assert.equal((await fetch(`${base}/admin/poster.js`)).status, 200);
  assert.equal((await fetch(`${base}/shared/poster-text.js`)).status, 200);
});
