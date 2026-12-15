// 구운 층 PNG (P5 AU-3): 렌더러 텍스처 바이트(RGBA8)를 한 바이트도 바꾸지 않고 저장·복원한다.
// canvas 2D·createImageBitmap은 알파를 미리 곱하거나 색 공간을 바꿀 수 있어(알파 = 물감 유무라 그러면 혼색 결과가 달라짐)
// 직접 만든다. 압축은 브라우저 내장 CompressionStream('deflate') = PNG IDAT가 쓰는 zlib 형식. 새 의존성 없음.
// 픽셀 배열은 WebGL readPixels 순서(아래 행부터). 파일은 PNG 규칙대로 위 행부터 (그림 뷰어로 열어도 바로 보이게).

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes, start = 0, end = bytes.length, c = 0xffffffff) {
  for (let i = start; i < end; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return c;
}

async function pipe(bytes, transform) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer());
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, (crc32(out, 4, 8 + data.length) ^ 0xffffffff) >>> 0);
  return out;
}

/**
 * RGBA(아래 행부터) → PNG 바이트. 행마다 Sub 필터(왼쪽 픽셀과의 차)로 압축이 잘 되게 한다 (복원하면 같은 바이트).
 * @param {Uint8Array} px  w*h*4
 * @returns {Promise<Uint8Array>}
 */
export async function encodePng(px, w, h) {
  const row = w * 4;
  const raw = new Uint8Array(h * (row + 1));
  for (let y = 0; y < h; y++) {
    const src = (h - 1 - y) * row; // 파일 y행 = GL 아래에서 (h-1-y)행
    const dst = y * (row + 1);
    raw[dst] = 1; // Sub
    for (let i = 0; i < 4; i++) raw[dst + 1 + i] = px[src + i];
    for (let i = 4; i < row; i++) raw[dst + 1 + i] = (px[src + i] - px[src + i - 4]) & 0xff;
  }
  const z = await pipe(raw, new CompressionStream('deflate'));
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8비트, RGBA, deflate, 필터 방식 0, 인터레이스 없음
  const parts = [Uint8Array.from(SIG), chunk('IHDR', ihdr), chunk('IDAT', z), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/**
 * PNG(8비트 RGBA, 인터레이스 없음) → RGBA(아래 행부터). 다른 형식이면 예외.
 * @param {ArrayBuffer|Uint8Array} buf
 * @returns {Promise<{ w: number, h: number, px: Uint8Array }>}
 */
export async function decodePng(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < 33 || SIG.some((v, i) => b[i] !== v)) throw new Error('PNG가 아님');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let w = 0, h = 0;
  const idat = [];
  for (let o = 8; o + 8 <= b.length;) {
    const len = dv.getUint32(o);
    const type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
    const data = b.subarray(o + 8, o + 8 + len);
    if (o + 12 + len > b.length) throw new Error('PNG가 잘림');
    const crc = (crc32(b, o + 4, o + 8 + len) ^ 0xffffffff) >>> 0;
    if (crc !== dv.getUint32(o + 8 + len)) throw new Error(`PNG ${type} CRC 틀림`);
    if (type === 'IHDR') {
      w = dv.getUint32(o + 8); h = dv.getUint32(o + 12);
      if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) throw new Error('RGBA 8비트 PNG가 아님');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    o += 12 + len;
  }
  const z = new Uint8Array(idat.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of idat) { z.set(p, o); o += p.length; }
  const raw = await pipe(z, new DecompressionStream('deflate'));
  const row = w * 4;
  if (raw.length < h * (row + 1)) throw new Error('PNG 픽셀이 모자람');
  const px = new Uint8Array(w * h * 4);
  const prev = new Uint8Array(row);
  const cur = new Uint8Array(row);
  for (let y = 0; y < h; y++) {
    const s = y * (row + 1);
    const f = raw[s];
    for (let i = 0; i < row; i++) {
      const x = raw[s + 1 + i];
      const a = i >= 4 ? cur[i - 4] : 0, up = prev[i], c = i >= 4 ? prev[i - 4] : 0;
      let v;
      if (f === 0) v = x;
      else if (f === 1) v = x + a;
      else if (f === 2) v = x + up;
      else if (f === 3) v = x + ((a + up) >> 1);
      else if (f === 4) {
        const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c);
      } else throw new Error(`PNG 필터 ${f}`);
      cur[i] = v & 0xff;
    }
    px.set(cur, (h - 1 - y) * row); // 위 행부터 → 아래 행부터
    prev.set(cur);
  }
  return { w, h, px };
}
