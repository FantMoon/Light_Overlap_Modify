// 겹빛 로고: 색 꽃잎이 겹쳐 만든 원 + 웃는 얼굴
export function logoSvg(size = 64) {
  const petals = Array.from({ length: 24 }, (_, i) => {
    const a = (i / 24) * Math.PI * 2;
    const cx = 50 + Math.cos(a) * 22, cy = 50 + Math.sin(a) * 22;
    return `<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="24" fill="hsl(${(i * 15 + 330) % 360} 85% 58%)" fill-opacity="0.38"/>`;
  }).join('');
  return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true">${petals}
    <g stroke="#fff" stroke-width="3.2" stroke-linecap="round" fill="none">
      <path d="M41 42v6M59 42v6"/><path d="M38 58q12 10 24 0"/>
    </g></svg>`;
}
