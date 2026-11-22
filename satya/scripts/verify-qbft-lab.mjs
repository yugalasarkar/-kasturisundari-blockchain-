import {readFileSync} from 'node:fs';
import {exercise} from '../test/registry-cases.mjs';

const signersPath = process.argv[2];
if (!signersPath) throw new Error('Pass the lab-only signers file.');
const [owner, other] = JSON.parse(readFileSync(signersPath,'utf8'));
const verified = await exercise({
  first: 'http://127.0.0.1:18645', second: 'http://127.0.0.1:18646',
  owner, other, chainId: 9108108, timeout: 60000,
});
console.log(JSON.stringify(verified, null, 2));
