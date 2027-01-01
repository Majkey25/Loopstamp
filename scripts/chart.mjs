import { readFile, writeFile } from 'node:fs/promises';

const { results } = JSON.parse(await readFile('docs/measurements.json', 'utf8'));
const number = n => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(n / 1024);
const scale = 520 / Math.max(...results.map(row => row.fullBytes));
const rows = results.map(({ width, height, fullBytes, deltaBytes, savingPercent }, index) => {
  const full = (fullBytes * scale).toFixed(1), delta = (deltaBytes * scale).toFixed(1);
  return `<g transform="translate(0 ${126 + 92 * index})">
    <text x="40" y="33" font-weight="600">${width} × ${height}</text>
    <rect x="200" width="${full}" height="22" rx="3" fill="#778891"/>
    <rect x="200" y="32" width="${delta}" height="22" rx="3" fill="#ccf242"/>
    <g font-size="17"><text x="${213 + Number(full)}" y="17">${number(fullBytes)} KiB</text>
      <text x="${213 + Number(delta)}" y="49">${number(deltaBytes)} KiB</text></g>
    <text x="954" y="33" fill="#ccf242" text-anchor="end" font-weight="600">${savingPercent}%</text>
  </g>`;
});
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="435" viewBox="0 0 1000 435" role="img" aria-labelledby="heading info">
  <title id="heading">Size of the same GIF with and without frame differences</title>
  <desc id="info">Identical decoded pixels and timing. Encoding differences saves between 85.7 and 86.1 percent for the Coast ride sample.</desc>
  <rect width="1000" height="435" rx="16" fill="#191b1e"/>
  <g font-family="Segoe UI, Arial, sans-serif" font-size="20" fill="#f3f5f5">
  <text x="40" y="48" font-size="29" font-weight="700">Same 50 frames, fewer bytes</text>
  <path d="M40 77h17v17H40z" fill="#778891"/><text x="69" y="92" font-size="17">Full frames</text>
  <path d="M200 77h17v17h-17z" fill="#ccf242"/><text x="229" y="92" font-size="17">Changed regions</text>
  <text x="954" y="92" font-size="17" text-anchor="end" fill="#b7c2ca">Size saved</text>
  ${rows.join('\n  ')}
  <text x="40" y="407" font-size="16" fill="#b7c2ca">Coast ride  /  5 seconds at 10 fps  /  Same palette and LZW encoder  /  1 KiB = 1,024 bytes</text>
  </g>
</svg>\n`;
await writeFile('docs/size.svg', svg);
