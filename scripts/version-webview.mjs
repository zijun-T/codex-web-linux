// Upstream hashes name the unpatched chunks. Give each local change a new
// cache key, including dynamic imports resolved by the browser's module loader.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve('scratch/asar/webview');
const index = path.join(root, 'index.html');
let html = readFileSync(index, 'utf8');
const imports = {};
const targets = new Set();
for (const file of readdirSync('patches').filter(f => f.endsWith('.patch'))) {
  const patch = readFileSync(path.join('patches', file), 'utf8');
  for (const [, url] of patch.matchAll(/^\+\+\+ b\/webview(\/assets\/(?:async\/)?[\w.-]+\.js)$/gm)) {
    targets.add(url);
  }
}
for (const url of [...targets].sort()) {
  const data = readFileSync(path.join(root, url));
  const stamp = createHash('sha256').update(data).digest('hex').slice(0, 16);
  const versioned = `${url}?cw=${stamp}`;
  if (url.startsWith('/assets/async/')) imports[url] = versioned;
  // Match direct module script tags and the primary runtime preload hint.
  html = html.replaceAll(`"${url}"`, `"${versioned}"`);
}
const marker = '<base href="/" />';
if (!html.includes(marker) || html.includes('type="importmap"') || !Object.keys(imports).length) {
  throw new Error('Expected a fresh patched webview and async module targets');
}
html = html.replace(marker, () => `${marker}\n    <script type="importmap">${JSON.stringify({ imports })}</script>`);
writeFileSync(index, html);
