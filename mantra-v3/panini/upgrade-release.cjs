'use strict';

const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { canonical, digest, exactKeys, HASH, requireRule, uint } = require('./format.cjs');

const FILES = [
  'anchor.cjs', 'bft.cjs', 'continuation.cjs', 'editions.cjs', 'format.cjs',
  'language-rules.cjs', 'language.cjs', 'ledger.cjs', 'legacy-cutover.cjs', 'market-dex.cjs', 'node.cjs', 'rta-native.cjs',
  'state-tree.cjs', 'state-version.cjs', 'store.cjs', 'upgrade-release.cjs', 'votes.cjs', 'vr-time.cjs', 'wallet.cjs',
];
const FIELDS = ['network', 'version', 'height', 'anchorHeight', 'anchorHash', 'engineSha256', 'ephemerisSha256'];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fileHash = name => sha(readFileSync(join(__dirname, name)));
const releaseId = manifest => digest('Mantra/protocol-release/v1', manifest);

function releaseHashes() {
  return {
    engineSha256: sha(canonical([['package-lock.json', fileHash('../package-lock.json')],
      ...FILES.map(file => [file, fileHash(file)])])),
    ephemerisSha256: fileHash('yugala_ephemeris.wasm'),
  };
}

function checkRelease(release, network, initialHeight) {
  exactKeys(release, ['manifest', 'certificate']);
  const { manifest } = release;
  exactKeys(manifest, FIELDS);
  const height = uint(manifest.height, (1n << 64n) - 1n);
  const anchorHeight = uint(manifest.anchorHeight, height);
  requireRule(manifest.version === '5' && manifest.network === network && anchorHeight >= initialHeight &&
    height > anchorHeight && /^0x[0-9a-f]{64}$/.test(manifest.anchorHash) && HASH.test(manifest.engineSha256) &&
    HASH.test(manifest.ephemerisSha256), 'RELEASE_MANIFEST');
  const actual = releaseHashes();
  requireRule(manifest.engineSha256 === actual.engineSha256 && manifest.ephemerisSha256 === actual.ephemerisSha256, 'RELEASE_BUILD');
  return Object.freeze({ ...manifest, id: releaseId(manifest) });
}

module.exports = { checkRelease, releaseId, releaseHashes };
