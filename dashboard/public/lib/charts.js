const NS = 'http://www.w3.org/2000/svg';
function el(tag, attrs, content) { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); if (content != null) n.textContent = content; return n; }
export function drawChart(container, samples = [], fields = ['roll', 'pitch']) {
  if (!container) return;
  const width = Math.max(280, container.clientWidth), height = Math.max(170, container.clientHeight);
  const svg = el('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': fields.includes('temperature') ? 'Biểu đồ nhiệt độ theo thời gian' : 'Biểu đồ roll và pitch theo thời gian' });
  const left = 38, right = width - 18, top = 18, bottom = height - 32;
  const valid = samples.flatMap(s => fields.map(f => s[f])).filter(x => x != null);
  let min = fields.includes('temperature') ? 0 : -20, max = fields.includes('temperature') ? 80 : 20;
  if (valid.length) { min = Math.min(min, Math.floor(Math.min(...valid) / 10) * 10); max = Math.max(max, Math.ceil(Math.max(...valid) / 10) * 10); }
  const y = v => bottom - (v - min) / (max - min) * (bottom - top);
  for (const value of [min, (min + max) / 2, max]) {
    svg.append(el('line', { x1: left, x2: right, y1: y(value), y2: y(value), stroke: '#e3e9eb', 'stroke-width': 1 }));
    svg.append(el('text', { x: 27, y: y(value) + 4, 'text-anchor': 'end', fill: '#66707d', 'font-size': 12 }, `${value}°`));
  }
  const start = samples[0]?.t ?? Date.now() - 60000, end = Math.max(start + 60000, samples.at(-1)?.t ?? Date.now());
  const x = t => left + (t - start) / (end - start) * (right - left);
  for (let i = 0; i < 5; i++) {
    const t = start + i / 4 * (end - start), px = x(t);
    svg.append(el('line', { x1: px, x2: px, y1: top, y2: bottom, stroke: '#edf1f2', 'stroke-width': 1 }));
    svg.append(el('text', { x: px, y: height - 7, 'text-anchor': i === 4 ? 'end' : 'middle', fill: '#66707d', 'font-size': 11 }, new Date(t).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })));
  }
  fields.forEach((f, i) => {
    let d = '', connected = false, previousTime = null;
    for (const s of samples) { if (s[f] == null) { connected = false; continue; } if (previousTime != null && s.t - previousTime > 5000) connected = false; d += `${connected ? 'L' : 'M'}${x(s.t).toFixed(2)},${y(s[f]).toFixed(2)} `; connected = true; previousTime = s.t; }
    svg.append(el('path', { d, fill: 'none', stroke: ['#4b657d', '#929da8'][i], 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  });
  if (!valid.length) svg.append(el('text', { x: (left + right) / 2, y: (top + bottom) / 2, 'text-anchor': 'middle', fill: '#66707d', 'font-size': 13 }, 'Chưa có dữ liệu'));
  container.replaceChildren(svg);
}
