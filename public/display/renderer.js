// 물감식 혼색 렌더러 (WebGL2 + Mixbox)
//
// 텍스처 3장 + 보조 2장:
//   base : 고정된(dry) 선만 그린 캔버스
//   wet  : base + 아직 지울 수 있는(wet) 선 → 화면에 보이는 것
//   tmp  : 읽기용 복사본 (같은 텍스처를 읽으면서 쓸 수 없어서)
//   mask : 선 하나의 덮임 정도(재생용)
//
// 알파 채널 = '물감이 묻었는지'. 빈 종이(α=0)에 칠하면 그 색 그대로,
// 이미 물감이 있는 곳(α=1)에 칠하면 Mixbox로 mixT 비율만큼 섞이고 glaze만큼 깊어진다.
// (Mixbox 반반 섞기만으로는 명도가 두 색의 중간에 머물러 '겹칠수록 어두워짐'이 생기지 않는다.
//  그래서 물감층 효과(glaze)를 더하고, 밝은 색은 덮는 힘을 키워 다시 밝아질 수 있게 했다.)
import mixbox from '/vendor/mixbox/mixbox.esm.js';

export const STYLE_ID = { brush: 0, marker: 1, crayon: 2, watercolor: 3, spray: 4 }; // 개선안: 수채·스프레이
export const PAPER = [0.965, 0.949, 0.918]; // 따뜻한 흰 종이

const COMMON = /* glsl */ `
float hash11(float n){ return fract(sin(n) * 43758.5453); }
float hash21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise1(float x){ float i = floor(x), f = fract(x); f = f*f*(3.-2.*f); return mix(hash11(i), hash11(i+1.), f); }
float vnoise2(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash21(i), hash21(i+vec2(1,0)), f.x), mix(hash21(i+vec2(0,1)), hash21(i+vec2(1,1)), f.x), f.y);
}
// 캡슐(선분+반지름)까지 거리, side = 선에 수직 방향 좌표
float capsule(vec2 p, vec2 a, vec2 b, out float side){
  vec2 ab = b - a; float l2 = dot(ab, ab);
  float h = l2 > 1e-6 ? clamp(dot(p - a, ab) / l2, 0., 1.) : 0.;
  vec2 n = l2 > 1e-6 ? vec2(-ab.y, ab.x) / sqrt(l2) : vec2(0., 1.);
  side = dot(p - a, n);
  return length(p - (a + ab * h));
}
// 펜 스타일별 덮임 정도 (0~1)
float cover(vec2 p, vec2 a, vec2 b, float r, float style, float seed){
  float side; float d = capsule(p, a, b, side);
  if (style < 0.5) {            // 붓: 부드러운 가장자리 + 붓결
    float c = 1. - smoothstep(r * 0.78, r, d);
    float br = vnoise1(side / r * 14. + seed * 13.) * 0.6 + vnoise1(side / r * 31. + seed * 7.) * 0.4;
    float edge = smoothstep(0.5, 1.0, d / r);          // 가장자리로 갈수록 붓결이 더 드러남
    return c * mix(1.0, mix(0.55, 1.0, br), 0.35 + 0.65 * edge);
  } else if (style < 1.5) {     // 마커: 또렷한 가장자리
    return 1. - smoothstep(r - 1.2, r + 0.3, d);
  } else if (style < 2.5) {     // 크레용: 거친 입자
    float c = 1. - smoothstep(r - 1.5, r + 0.5, d);
    float g = vnoise2(p * 0.45 + seed * 31.) * 0.6 + hash21(floor(p)) * 0.4;
    return c * smoothstep(0.28, 0.55, g);
  } else if (style < 3.5) {     // 수채 (개선안): 안쪽은 옅게 번지고 가장자리에 물감이 고인다 + 큰 얼룩·종이결
    // 고임(rim)은 선분 끝 원이 아니라 '선에 수직인 거리'(side)로 잰다 → 선분 이음매마다 동그란 자국이 생기지 않는다
    float body = 1. - smoothstep(r * 0.72, r * 1.02, d);
    float rim = smoothstep(r * 0.45, r * 0.9, abs(side)) * (1. - smoothstep(r * 0.9, r * 1.02, d));
    float bloom = vnoise2(p * 0.03 + seed * 17.);
    float grain = vnoise2(p * 0.55 + seed * 5.);
    return body * clamp(0.38 + 0.32 * bloom + 0.55 * rim + 0.1 * grain, 0., 1.);
  }
  // 스프레이 (개선안): 가운데가 진하고 바깥(반지름 1.25배)으로 갈수록 점이 듬성듬성. 점 자리는 픽셀 해시라 다시 그려도 같다
  float k = clamp(1. - d / (r * 1.25), 0., 1.);
  float dens = k * k * (3. - 2. * k);
  vec2 cell = floor(p * 0.75);
  float dots = step(hash21(cell + seed * 91.), dens * 0.8);
  return max(dots * (0.65 + 0.35 * hash21(cell + 7.3)), dens * 0.2);
}
`;

const PAINT = /* glsl */ `
uniform sampler2D mixbox_lut;
${mixbox.glsl()}
uniform float u_mixT;   // 이미 칠해진 곳에서 새 물감 비율 (0.5 = 반반)
uniform float u_glaze;  // 한 번 겹칠 때마다 어두워지는 정도
uniform float u_vivid;  // 개선안: '다른 색' 위에 겹칠 때 새로 생긴 색의 채도를 올리는 정도 (0 = 예전과 같음)
float lumOf(vec3 c){ return dot(pow(c, vec3(2.2)), vec3(0.2126, 0.7152, 0.0722)); }
// 밝기(휘도)는 두고 채도만 k배 더 (물감 혼색은 채도가 떨어져 '그냥 덮인 것'처럼 보이기 쉽다)
vec3 vividen(vec3 c, float k){ float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); return clamp(mix(vec3(l), c, 1.0 + k), 0., 1.); }
vec4 paint(vec4 dst, vec3 col, float c){
  if (c <= 0.002) return dst;
  float over = dst.a;                                  // 그 자리에 이미 물감이 있는 정도
  float bright = smoothstep(0.55, 0.72, lumOf(col));   // 회복 모드의 밝은 색(L* 85~)은 덮는 힘이 세다
  float t = c * mix(1.0, mix(u_mixT, 0.8, bright), over);
  vec3 rgb = mixbox_lerp(dst.rgb, col, t);
  // 개선안: 아래 물감이 '다른 색'일 때만(= 다른 사람 선과 겹친 자리) 새 색을 또렷하게. 같은 색(내 선끼리)은 그대로
  float other = smoothstep(0.10, 0.30, distance(dst.rgb, col)) * over;
  rgb = vividen(rgb, u_vivid * other * c);
  rgb *= 1.0 - u_glaze * (1.0 - bright) * c * over;    // 물감층이 쌓일수록 깊어진다
  return vec4(rgb, max(dst.a, c));
}
`;

const SEG_VS = /* glsl */ `#version 300 es
in vec2 a_pos; in vec4 a_seg; in vec2 a_prev; in vec4 a_params;
uniform vec2 u_size;
out vec2 v_px; flat out vec4 v_seg; flat out vec2 v_prev; flat out vec4 v_params;
void main(){
  v_px = a_pos; v_seg = a_seg; v_prev = a_prev; v_params = a_params;
  gl_Position = vec4(a_pos.x / u_size.x * 2. - 1., 1. - a_pos.y / u_size.y * 2., 0., 1.);
}`;

const MASK_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_px; flat in vec4 v_seg; flat in vec2 v_prev; flat in vec4 v_params;
out vec4 o;
${COMMON}
void main(){ o = vec4(cover(v_px, v_seg.xy, v_seg.zw, v_params.x, v_params.y, v_params.z), 0., 0., 1.); }`;

const DAB_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_px; flat in vec4 v_seg; flat in vec2 v_prev; flat in vec4 v_params;
uniform sampler2D u_src; uniform vec2 u_size; uniform vec3 u_color;
out vec4 o;
${COMMON}
${PAINT}
void main(){
  float c = cover(v_px, v_seg.xy, v_seg.zw, v_params.x, v_params.y, v_params.z);
  if (v_params.w > 0.5) {
    // 직전 선분이 이미 칠한 만큼은 빼고 '모자란 만큼만' 더 칠한다 → 재생(mask MAX) 결과와 거의 같아짐
    float cp = cover(v_px, v_prev, v_seg.xy, v_params.x, v_params.y, v_params.z);
    c = max(0., c - cp) / max(1e-3, 1. - cp);
  }
  o = paint(texture(u_src, gl_FragCoord.xy / u_size), u_color, c);
}`;

const QUAD_VS = /* glsl */ `#version 300 es
in vec2 a_pos; uniform vec2 u_size;
void main(){ gl_Position = vec4(a_pos.x / u_size.x * 2. - 1., 1. - a_pos.y / u_size.y * 2., 0., 1.); }`;

const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_src; uniform sampler2D u_mask; uniform vec2 u_size; uniform vec3 u_color;
out vec4 o;
${PAINT}
void main(){
  vec2 uv = gl_FragCoord.xy / u_size;
  o = paint(texture(u_src, uv), u_color, texture(u_mask, uv).r);
}`;

// 화면에 내보내기. 개선안: u_bgMix = 1이면 빈 종이(α=0) 자리를 u_bg(어두운 배경 등)로 보여 준다.
// 화면에만 적용하고 텍스처(명도 측정·스냅샷·구운 층)는 그대로 종이색이다.
const PRESENT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_src; uniform vec2 u_size; uniform vec3 u_bg; uniform float u_bgMix; uniform vec3 u_paper;
out vec4 o;
void main(){
  vec4 s = texture(u_src, gl_FragCoord.xy / u_size);
  // 종이와 섞여 옅어진 가장자리·붓결은 종이색을 걷어 내고(근사) 물감 색만 어두운 바탕 위에 올린다 → 빛처럼 보이게
  float a = max(s.a, 1e-3);
  vec3 un = clamp((s.rgb - u_paper * (1. - a)) / max(a, 0.35), 0., 1.);
  vec3 onBg = mix(u_bg, un, smoothstep(0.0, 0.55, s.a));
  o = vec4(mix(s.rgb, onBg, u_bgMix), 1.);
}`;

const FLOATS_PER_VERTEX = 12;

export class PaintRenderer {
  /** lutTexture: mixbox LUT 텍스처를 만드는 함수 (WebGL 컨텍스트를 되살린 뒤에는 새 mixbox 모듈의 것, P5 AW). 계산은 같다 */
  constructor(canvas, { w, h, mixT = 0.5, glaze = 0.22, vivid = 0.6, lutTexture = (gl) => mixbox.lutTexture(gl) }) {
    this.W = w; this.H = h; this.mixT = mixT; this.glaze = glaze; this.vivid = vivid;
    this.bg = null; // 개선안: 화면 배경 (null = 종이 그대로)
    canvas.width = w; canvas.height = h;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2를 지원하지 않는 브라우저입니다');
    this.gl = gl;
    this.lut = lutTexture(gl);

    this.progMask = this.program(SEG_VS, MASK_FS);
    this.progDab = this.program(SEG_VS, DAB_FS);
    this.progComposite = this.program(QUAD_VS, COMPOSITE_FS);
    this.progPresent = this.program(QUAD_VS, PRESENT_FS);

    this.base = this.target();
    this.wet = this.target();
    this.tmp = this.target();
    this.mask = this.target();

    this.segBuf = gl.createBuffer();
    this.quadBuf = gl.createBuffer();
    this.segVao = this.makeSegVao();
    this.quadVao = this.makeQuadVao();

    this.clear(this.base);
    this.copyAll(this.base, this.wet);
  }

  // ── WebGL 준비 ──
  program(vsSrc, fsSrc) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fsSrc));
    // 모든 프로그램이 같은 속성 위치를 쓰도록 고정 (VAO 공유)
    ['a_pos', 'a_seg', 'a_prev', 'a_params'].forEach((name, i) => gl.bindAttribLocation(p, i, name));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const uniforms = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i).name;
      uniforms[name] = gl.getUniformLocation(p, name);
    }
    return { p, u: uniforms };
  }

  target() {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.W, this.H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb };
  }

  makeSegVao() {
    const gl = this.gl, vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.segBuf);
    const stride = FLOATS_PER_VERTEX * 4;
    const attrs = [['a_pos', 2, 0], ['a_seg', 4, 2], ['a_prev', 2, 6], ['a_params', 4, 8]];
    for (const prog of [this.progMask, this.progDab]) {
      for (const [name, size, off] of attrs) {
        const loc = gl.getAttribLocation(prog.p, name);
        if (loc < 0) continue;
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off * 4);
      }
    }
    gl.bindVertexArray(null);
    return vao;
  }

  makeQuadVao() {
    const gl = this.gl, vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    for (const prog of [this.progComposite, this.progPresent]) {
      const loc = gl.getAttribLocation(prog.p, 'a_pos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    }
    gl.bindVertexArray(null);
    return vao;
  }

  // ── 기본 연산 ──
  clear(t) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.viewport(0, 0, this.W, this.H);
    gl.clearColor(PAPER[0], PAPER[1], PAPER[2], 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** 픽셀 좌표(위가 0) 사각형을 프레임버퍼 좌표(아래가 0)로 복사 */
  blit(src, dst, box) {
    const gl = this.gl;
    const [x0, y0, x1, y1] = box ? [box[0], this.H - box[3], box[2], this.H - box[1]] : [0, 0, this.W, this.H];
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst.fb);
    gl.blitFramebuffer(x0, y0, x1, y1, x0, y0, x1, y1, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
  }
  copyAll(src, dst) { this.blit(src, dst, null); }

  clipBox(x0, y0, x1, y1) {
    const b = [Math.floor(Math.max(0, x0)), Math.floor(Math.max(0, y0)), Math.ceil(Math.min(this.W, x1)), Math.ceil(Math.min(this.H, y1))];
    return b[2] > b[0] && b[3] > b[1] ? b : null;
  }

  setSize(prog) { this.gl.uniform2f(prog.u.u_size, this.W, this.H); }

  /** 선분 하나 → 정점 6개 (선분 경계 상자) */
  pushSegment(arr, a, b, prev, r, style, seed) {
    const pad = r * (style === 4 ? 1.3 : 1) + 2; // 스프레이는 반지름 1.25배까지 퍼진다
    const x0 = Math.min(a[0], b[0]) - pad, x1 = Math.max(a[0], b[0]) + pad;
    const y0 = Math.min(a[1], b[1]) - pad, y1 = Math.max(a[1], b[1]) + pad;
    const pv = prev || a;
    const rest = [a[0], a[1], b[0], b[1], pv[0], pv[1], r, style, seed, prev ? 1 : 0];
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x0, y1], [x1, y0], [x1, y1]]) arr.push(x, y, ...rest);
    return [x0, y0, x1, y1];
  }

  /** 실시간: 새 선분 하나를 wet 캔버스에 바로 칠한다 */
  dab(stroke, a, b, prev) {
    const gl = this.gl;
    const r = stroke.width / 2;
    const data = [];
    const bb = this.pushSegment(data, a, b, prev, r, STYLE_ID[stroke.style] ?? 0, stroke.seed);
    const box = this.clipBox(...bb);
    if (!box) return;
    this.blit(this.wet, this.tmp, box);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.wet.fb);
    gl.viewport(0, 0, this.W, this.H);
    gl.useProgram(this.progDab.p);
    this.setSize(this.progDab);
    this.bindPaintUniforms(this.progDab, stroke.rgb);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tmp.tex);
    gl.uniform1i(this.progDab.u.u_src, 1);
    gl.bindVertexArray(this.segVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.segBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  bindPaintUniforms(prog, rgb) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lut);
    gl.uniform1i(prog.u.mixbox_lut, 0);
    gl.uniform1f(prog.u.u_mixT, this.mixT);
    gl.uniform1f(prog.u.u_glaze, this.glaze);
    gl.uniform1f(prog.u.u_vivid, this.vivid);
    gl.uniform3f(prog.u.u_color, rgb[0], rgb[1], rgb[2]);
  }

  /** 재생: 선 하나를 통째로 target에 칠한다 (mask에 모은 뒤 한 번에 섞음) */
  replayStroke(target, stroke) {
    const gl = this.gl;
    const pts = stroke.px;
    const r = stroke.width / 2;
    const style = STYLE_ID[stroke.style] ?? 0;
    const data = [];
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    const n = pts.length;
    for (let i = 0; i < Math.max(1, n - 1); i++) {
      const a = pts[i], b = pts[Math.min(i + 1, n - 1)];
      const bb = this.pushSegment(data, a, b, null, r, style, stroke.seed);
      bx0 = Math.min(bx0, bb[0]); by0 = Math.min(by0, bb[1]); bx1 = Math.max(bx1, bb[2]); by1 = Math.max(by1, bb[3]);
    }
    const box = this.clipBox(bx0, by0, bx1, by1);
    if (!box) return;
    const sc = [box[0], this.H - box[3], box[2] - box[0], box[3] - box[1]];

    // 1) mask에 덮임 정도를 MAX로 모은다
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.mask.fb);
    gl.viewport(0, 0, this.W, this.H);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(...sc);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    gl.useProgram(this.progMask.p);
    this.setSize(this.progMask);
    gl.bindVertexArray(this.segVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.segBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, data.length / FLOATS_PER_VERTEX);
    gl.disable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.SCISSOR_TEST);

    // 2) target 복사본을 읽으며 mask만큼 섞는다
    this.blit(target, this.tmp, box);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
    gl.viewport(0, 0, this.W, this.H);
    gl.useProgram(this.progComposite.p);
    this.setSize(this.progComposite);
    this.bindPaintUniforms(this.progComposite, stroke.rgb);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tmp.tex);
    gl.uniform1i(this.progComposite.u.u_src, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.mask.tex);
    gl.uniform1i(this.progComposite.u.u_mask, 2);
    this.drawQuad(box);
  }

  drawQuad([x0, y0, x1, y1]) {
    const gl = this.gl;
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([x0, y0, x1, y0, x0, y1, x0, y1, x1, y0, x1, y1]), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  rebuildBase(dryStrokes) {
    this.clear(this.base);
    for (const s of dryStrokes) this.replayStroke(this.base, s);
  }

  rebuildWet(wetStrokes) {
    this.copyAll(this.base, this.wet);
    for (const s of wetStrokes) this.replayStroke(this.wet, s);
  }

  commit(strokes) {
    for (const s of strokes) this.replayStroke(this.base, s);
  }

  present() {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.W, this.H);
    gl.useProgram(this.progPresent.p);
    this.setSize(this.progPresent);
    const bg = this.bg || PAPER;
    gl.uniform3f(this.progPresent.u.u_bg, bg[0], bg[1], bg[2]);
    gl.uniform1f(this.progPresent.u.u_bgMix, this.bg ? 1 : 0);
    gl.uniform3f(this.progPresent.u.u_paper, PAPER[0], PAPER[1], PAPER[2]);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.wet.tex);
    gl.uniform1i(this.progPresent.u.u_src, 1);
    this.drawQuad([0, 0, this.W, this.H]);
  }

  // ── P5 AU-3: 구운 층·나눠 다시 그리기 (셰이더·혼색 계산은 그대로. 텍스처를 만들고 읽고 쓰고 바꿔 끼우기만) ──
  /** 빈 종이로 채운 새 캔버스 텍스처 */
  makeTarget() {
    const t = this.target();
    this.clear(t);
    return t;
  }
  freeTarget(t) {
    if (!t || t === this.base || t === this.wet) return;
    this.gl.deleteTexture(t.tex);
    this.gl.deleteFramebuffer(t.fb);
  }
  /** 텍스처 픽셀 그대로 (RGBA8, 아래 행부터) */
  readTarget(t) {
    const gl = this.gl;
    const buf = new Uint8Array(this.W * this.H * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.readPixels(0, 0, this.W, this.H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  }
  /** 픽셀(RGBA8, 아래 행부터)을 텍스처에 그대로 (미리 곱하기·색 공간 바꾸기 없음) */
  writeTarget(t, px) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.W, this.H, gl.RGBA, gl.UNSIGNED_BYTE, px);
  }
  /** 마른 획 캔버스를 t로 바꿔 끼운다. 예전 것을 돌려준다 */
  swapBase(t) {
    const old = this.base;
    this.base = t;
    return old;
  }
  /** src의 상자(px, 위가 0) 안만 dst로 */
  copyBox(src, dst, box) { this.blit(src, dst, box); }

  /** 현재 보이는 캔버스 픽셀 (RGBA, 아래 행부터) */
  readPixels() {
    const gl = this.gl;
    const buf = new Uint8Array(this.W * this.H * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.wet.fb);
    gl.readPixels(0, 0, this.W, this.H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  }
}
