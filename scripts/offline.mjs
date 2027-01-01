import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const file = name => readFile('site/' + name, 'utf8');
const [page, css, icon, wasm, license, notice] = await Promise.all([
  file('index.html'), file('style.css'), file('icon.svg'), readFile('site/engine.wasm'), readFile('LICENSE.txt', 'utf8'),
  readFile('NOTICE.md', 'utf8'),
]);

const result = await build({
  entryPoints: ['site/studio.mjs'],
  bundle: true, minify: true, platform: 'browser', format: 'iife', target: 'es2022',
  write: false,
  plugins: [{
    name: 'wasm-in-html',
    setup(build) {
      build.onLoad({ filter: /engine\.mjs$/ }, async () => {
        const original = await file('engine.mjs');
        const boundary = original.indexOf('let compiled;');
        if (boundary < 0) throw new Error('Missing WASM loader boundary.');
        const bytes = JSON.stringify(wasm.toString('base64'));
        return { contents: 'async function loadBinary(){return Uint8Array.from(atob(' + bytes +
          '), c => c.charCodeAt(0))}\n' + original.slice(boundary), loader: 'js' };
      });
    },
  }],
});
const js = result.outputFiles[0].text;
const html = page
  .replace('./icon.svg', 'data:image/svg+xml,' + encodeURIComponent(icon))
  .replace('<link rel="stylesheet" href="./style.css">', () => '<style>' + css + '</style>')
  .replace('<script type="module" src="./studio.mjs"></script>', () =>
    '<script type="module">' + js + '</script>')
  .replace('</html>', () => '<!--\n' + notice + '\n' + license + '\n-->\n</html>');
if (!html.includes(js) || !html.includes(css) || !html.includes(license) || /(?:href|src)="\.\//.test(html)) {
  throw new Error('Incomplete offline bundle.');
}
await mkdir('out', { recursive: true });
await writeFile('out/Loopstamp.html', html);
console.log('out/Loopstamp.html', Buffer.byteLength(html), 'bytes');
