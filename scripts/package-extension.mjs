// Copies the built web app into the extension folder for Chrome loading.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'apps', 'web', 'dist');
const out = join(root, 'extension', 'dist');

if (!existsSync(dist)) {
  console.error('Build the web app first: npm run build:web');
  process.exit(1);
}
mkdirSync(out, { recursive: true });
cpSync(dist, out, { recursive: true });
for (const f of ['manifest.json', 'popup.html', 'panel.html']) {
  cpSync(join(root, 'extension', f), join(out, f));
}
console.log('Extension packaged at extension/dist — load it via chrome://extensions > Developer mode > Load unpacked.');
