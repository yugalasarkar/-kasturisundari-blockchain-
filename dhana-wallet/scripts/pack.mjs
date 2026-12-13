import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const dist = resolve(root, 'dist');
const satyaPublic = resolve(root, '..', 'satya-kasturi', 'public');
const downloadsDir = resolve(satyaPublic, 'downloads');
const webDir = resolve(satyaPublic, 'dhana-web');

mkdirSync(downloadsDir, { recursive: true });
const outZip = resolve(downloadsDir, 'dhana-wallet-extension.zip');
const firefoxZip = resolve(downloadsDir, 'dhana-wallet-firefox.zip');

for (const old of ['kasturi-mantra-wallet-extension.zip', 'dhana-wallet-extension.zip', 'dhana-wallet-firefox.zip']) {
  const p = resolve(downloadsDir, old);
  if (existsSync(p)) rmSync(p, { force: true });
}

// 1. Pack clean Chrome / Edge MV3 archive + Firefox MV3 archive with gecko ID
const ffManifest = JSON.parse(readFileSync(resolve(dist, 'manifest.json'), 'utf8'));
ffManifest.background = { scripts: ['background.js'], type: 'module' };
ffManifest.browser_specific_settings = {
  gecko: { id: 'dhana-wallet@yugala.org', strict_min_version: '121.0' },
};

execFileSync('python3', [
  '-c',
  `import zipfile, os
root = ${JSON.stringify(dist)}
out_chrome = ${JSON.stringify(outZip)}
out_ff = ${JSON.stringify(firefoxZip)}
ff_manifest = ${JSON.stringify(JSON.stringify(ffManifest, null, 2) + '\n')}

with zipfile.ZipFile(out_chrome, 'w', zipfile.ZIP_DEFLATED) as zc, \
     zipfile.ZipFile(out_ff, 'w', zipfile.ZIP_DEFLATED) as zf:
    for dirpath, _, filenames in os.walk(root):
        for fn in filenames:
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, root)
            zc.write(full, rel)
            if rel == 'manifest.json':
                zf.writestr(rel, ff_manifest)
            else:
                zf.write(full, rel)
print("Packed Chrome/Edge:", out_chrome, os.path.getsize(out_chrome), "bytes")
print("Packed Firefox:", out_ff, os.path.getsize(out_ff), "bytes")`,
], { stdio: 'inherit' });

// 2. Sync standalone Web Wallet / PWA build into satya-kasturi/public/dhana-web/
rmSync(webDir, { recursive: true, force: true });
mkdirSync(webDir, { recursive: true });
for (const entry of ['popup.js', 'assets', 'chunks', 'icons']) {
  const src = resolve(dist, entry);
  if (existsSync(src)) cpSync(src, resolve(webDir, entry), { recursive: true });
}
const popupHtml = readFileSync(resolve(dist, 'popup.html'), 'utf8')
  .replace('./popup.js', `./popup.js?v=${ffManifest.version}`)
  .replace('</head>', '  <meta name="theme-color" content="#0c0f13">\n  <link rel="manifest" href="./manifest.webmanifest">\n</head>');
writeFileSync(resolve(webDir, 'index.html'), popupHtml);
writeFileSync(resolve(webDir, 'manifest.webmanifest'), JSON.stringify({
  name: 'Dhana Wallet · धना',
  short_name: 'Dhana',
  description: 'Dhana Wallet for KasturiChain Mantra, with separate vaults and hybrid transaction signatures.',
  start_url: '/dhana-web/',
  scope: '/dhana-web/',
  display: 'standalone',
  background_color: '#0c0f13',
  theme_color: '#0c0f13',
  icons: [
    { src: './icons/icon48.png', sizes: '48x48', type: 'image/png' },
    { src: './icons/icon128.png', sizes: '128x128', type: 'image/png' },
  ],
}, null, 2) + '\n');
console.log('Synced Web Wallet / PWA to', webDir);
