// 시험용 자체 서명 인증서 (P4 AM). Node 기본 crypto에는 인증서를 만드는 함수가 없으므로
// X.509 v3 구조(DER)를 직접 짜고 ECDSA P-256 + SHA-256으로 서명한다. openssl 없이 Windows·macOS·Linux에서 같다.
// 시험 전용: 이름(CN) localhost, 다른 이름 DNS:localhost + IP:127.0.0.1, 유효 기간 하루.
import crypto from 'node:crypto';

const len = (n) => (n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]));
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(body.length), body]); };
const seq = (...p) => tlv(0x30, ...p);
const set = (...p) => tlv(0x31, ...p);
function oid(dotted) {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const bytes = [40 * a + b];
  for (const v of rest) {
    const stack = [v & 0x7f];
    for (let x = v >>> 7; x > 0; x >>>= 7) stack.unshift((x & 0x7f) | 0x80);
    bytes.push(...stack);
  }
  return tlv(0x06, Buffer.from(bytes));
}
const utcTime = (d) => tlv(0x17, Buffer.from(d.toISOString().replace(/^\d\d(\d\d)-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d).*$/, '$1$2$3$4$5$6Z')));
const name = (cn) => seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn)))));
const pem = (label, der) => `-----BEGIN ${label}-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;

/** @returns {{ cert: string, key: string }} PEM 두 개 */
export function makeSelfSigned({ cn = 'localhost', dns = ['localhost'], ips = ['127.0.0.1'], days = 1 } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const sigAlg = seq(oid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
  const serial = crypto.randomBytes(8);
  serial[0] = (serial[0] & 0x3f) | 0x40; // 양수이면서 0으로 시작하지 않게 (0으로 시작하면 256번에 한 번꼴로 'illegal padding' 오류)
  const now = Date.now();
  const san = seq(
    ...dns.map((d) => tlv(0x82, Buffer.from(d))),
    ...ips.map((ip) => tlv(0x87, Buffer.from(ip.split('.').map(Number)))),
  );
  const extensions = tlv(0xa3, seq(seq(oid('2.5.29.17'), tlv(0x04, san))));
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), // v3
    tlv(0x02, serial),
    sigAlg,
    name(cn),
    seq(utcTime(new Date(now - 60_000)), utcTime(new Date(now + days * 86_400_000))),
    name(cn),
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions,
  );
  const sig = crypto.sign('sha256', tbs, privateKey); // DER(ECDSA-Sig-Value)
  const certDer = seq(tbs, sigAlg, tlv(0x03, Buffer.from([0]), sig));
  return { cert: pem('CERTIFICATE', certDer), key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}
