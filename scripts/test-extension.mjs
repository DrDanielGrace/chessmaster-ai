// Phase 5 guardrails: the extension must stay minimal and must never gain
// live-game assistance. Fails if permissions broaden or dist is missing.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`ok - ${name}`); }
  else { fail++; console.log(`FAIL - ${name} ${extra}`); }
}

const manifest = JSON.parse(readFileSync(join(root, 'extension', 'manifest.json'), 'utf8'));
check('manifest v3', manifest.manifest_version === 3);
check('no content scripts (cannot touch live games)', !manifest.content_scripts);
check(
  'permissions minimal',
  JSON.stringify((manifest.permissions || []).sort()) === JSON.stringify(['sidePanel', 'storage'].sort()),
  JSON.stringify(manifest.permissions)
);
const hosts = manifest.host_permissions || [];
check(
  'host permissions local-only',
  hosts.length > 0 && hosts.every((h) => h.includes('127.0.0.1') || h.includes('localhost')),
  JSON.stringify(hosts)
);
check('no chess.com host access', !JSON.stringify(manifest).includes('chess.com'));
check('extension dist packaged', existsSync(join(root, 'extension', 'dist', 'manifest.json')));
check('popup packaged', existsSync(join(root, 'extension', 'dist', 'popup.html')));
check('panel packaged', existsSync(join(root, 'extension', 'dist', 'panel.html')));

console.log(`\nextension: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
