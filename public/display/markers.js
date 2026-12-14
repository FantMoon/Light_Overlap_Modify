// 카메라 표식 띠 (P2 X): 폰 뒷면 카메라가 읽는 ArUco 표식(ARUCO_MIP_36h12)과 보정 점 9개.
//
// - 표식 그림은 js-aruco2의 generateSVG(사전 비트 그대로)를 정수 px로 옮긴 SVG다. 순수 #000/#fff, crispEdges.
//   한 변 size px(검은 테두리 포함 8칸, 112면 칸 14px) + 사방 quiet px 흰 여백 = (size + 2·quiet) px 흰 사각형.
// - 표식은 무대(#stage) 안 띠 요소(#band-top, #band-bottom)에 붙인다. 투사 보정(warp.js)이 무대 전체에 걸리므로 함께 휜다.
// - 보정 점은 그림 영역의 커서 층(DOM)에 그린다. 캔버스(렌더러)에 그리지 않으므로 명도 측정·스냅샷에 섞이지 않는다.
// markerSvg·parseMarkerSvg는 DOM 없이 돌아서 Node 테스트가 쓴다.
import { AR } from '../vendor/js-aruco2/aruco.esm.js';

const dicts = new Map();
/** 사전 (한 번만 만든다) */
export function dictionary(name = 'ARUCO_MIP_36h12') {
  if (!dicts.has(name)) dicts.set(name, new AR.Dictionary(name));
  return dicts.get(name);
}

/**
 * 표식 하나의 SVG 문자열. generateSVG의 viewBox(10칸 = 흰 여백 1칸 + 검은 테두리 8칸 + 흰 여백 1칸)에서
 * 검은 사각형과 흰 비트만 가져와 칸 = size / 8 px로 옮기고, 흰 여백은 quiet px로 따로 그린다 (120/10처럼 칸과 여백이 달라도 됨).
 * @returns {string} 가로·세로 (size + 2·quiet) px SVG
 */
export function markerSvg(id, { size = 112, quiet = 14, dict = 'ARUCO_MIP_36h12' } = {}) {
  const d = dictionary(dict);
  const n = d.markSize; // 8 (6×6 비트 + 테두리)
  const cell = size / n;
  if (!Number.isInteger(cell) || !Number.isInteger(quiet) || quiet < 0) throw new Error(`표식 크기 ${size}/${quiet}: 칸(${cell})과 여백이 정수 px여야 합니다`);
  const box = size + 2 * quiet;
  const px = (v) => (v - 1) * cell + quiet; // generateSVG 좌표(칸) → 이 SVG 좌표(px)
  const rects = [];
  for (const m of d.generateSVG(id).matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)" fill="(\w+)"\/>/g)) {
    const [, x, y, w, h, fill] = m;
    if (+x === 0 && +y === 0) continue; // 바깥 흰 여백(1칸)은 quiet로 따로 그린다
    rects.push(`<rect x="${px(+x)}" y="${px(+y)}" width="${w * cell}" height="${h * cell}" fill="${fill === 'black' ? '#000' : '#fff'}"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${box}" height="${box}" viewBox="0 0 ${box} ${box}" shape-rendering="crispEdges" data-marker="${id}">`
    + `<rect x="0" y="0" width="${box}" height="${box}" fill="#fff"/>${rects.join('')}</svg>`;
}

/**
 * markerSvg를 다시 읽어 6×6 비트(흰 칸 = '1')로 (테스트용). 검은 사각형 위치·크기도 돌려준다.
 * @returns {{ box: number, black: {x, y, w, h}, bits: string }}
 */
export function parseMarkerSvg(svg, { size = 112, quiet = 14 } = {}) {
  const box = Number(/width="(\d+)"/.exec(svg)[1]);
  const rects = [...svg.matchAll(/<rect x="(-?\d+(?:\.\d+)?)" y="(-?\d+(?:\.\d+)?)" width="(\d+(?:\.\d+)?)" height="(\d+(?:\.\d+)?)" fill="(#\w+)"\/>/g)]
    .map(([, x, y, w, h, fill]) => ({ x: +x, y: +y, w: +w, h: +h, fill }));
  const black = rects.find((r) => r.fill === '#000');
  const cell = size / 8;
  const grid = Array.from({ length: 6 }, () => Array(6).fill('0'));
  for (const r of rects) {
    if (r.fill !== '#fff' || r.w === box) continue;
    const cx = (r.x - quiet) / cell - 1, cy = (r.y - quiet) / cell - 1;
    for (let j = 0; j < r.h / cell; j++) for (let i = 0; i < r.w / cell; i++) grid[cy + j][cx + i] = '1';
  }
  return { box, black, bits: grid.map((row) => row.join('')).join(''), rects };
}

/**
 * 표식을 띠에 붙인다. 처음엔 숨김. 띠 테두리(1px)를 고려해 무대 좌표 그대로 놓이게 한다.
 * @param {{ markers: {dict, size, quiet, layout}, paint: {y, h}, bandTop: HTMLElement, bandBottom: HTMLElement }} o
 * @returns {{ show(on: boolean): void, readonly shown: boolean, elements: HTMLElement[] }}
 */
export function createMarkerBand({ markers, paint, bandTop, bandBottom }) {
  const { size, quiet = 0, dict, layout = [] } = markers || {};
  const box = size + 2 * quiet;
  const layers = new Map();
  const layerOf = (band) => {
    if (!layers.has(band)) {
      const el = document.createElement('div');
      el.className = 'marker-layer';
      el.hidden = true;
      band.appendChild(el);
      layers.set(band, el);
    }
    return layers.get(band);
  };
  const elements = [];
  for (const [id, x, y] of layout) {
    const band = y < paint.y ? bandTop : bandBottom;
    const el = document.createElement('div');
    el.className = 'marker';
    el.dataset.id = id;
    el.innerHTML = markerSvg(id, { size, quiet, dict });
    // 띠 안 좌표 = 무대 좌표 − (띠 위치 + 테두리). 위치는 CSS 변수로 정해지므로 그려질 때 잰다
    el._stage = { x: x - quiet, y: y - quiet };
    Object.assign(el.style, { width: `${box}px`, height: `${box}px` });
    layerOf(band).appendChild(el);
    elements.push(el);
  }
  const place = () => {
    for (const el of elements) {
      const band = el.parentElement.parentElement;
      el.style.left = `${el._stage.x - band.offsetLeft - band.clientLeft}px`;
      el.style.top = `${el._stage.y - band.offsetTop - band.clientTop}px`;
    }
  };
  let shown = false;
  return {
    elements,
    get shown() { return shown; },
    show(on) {
      shown = !!on;
      for (const l of layers.values()) l.hidden = !shown;
      if (shown) place();
    },
  };
}

/**
 * 보정 점 9개 (무대 좌표 → 그림 영역 좌표). 검은 원 지름 dot px + 흰 테두리 ring px.
 * @returns {{ show(on: boolean): void, readonly shown: boolean }}
 */
export function createCalibDots(layer, calibDots, paint) {
  const { points = [], dot = 24, ring = 8 } = calibDots || {};
  for (const [x, y] of points) {
    const el = document.createElement('div');
    el.className = 'calib-dot';
    Object.assign(el.style, {
      left: `${x - paint.x - dot / 2}px`, top: `${y - paint.y - dot / 2}px`, width: `${dot}px`, height: `${dot}px`,
      boxShadow: `0 0 0 ${ring}px #fff`,
    });
    layer.appendChild(el);
  }
  let shown = false;
  layer.hidden = true;
  return {
    get shown() { return shown; },
    show(on) { shown = !!on; layer.hidden = !shown; },
  };
}
