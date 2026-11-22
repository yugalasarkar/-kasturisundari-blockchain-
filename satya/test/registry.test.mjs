import {test} from 'node:test';
import ganache from 'ganache';
import {Wallet} from 'ethers';
import {exercise} from './registry-cases.mjs';

test('canonical receipts, exclusive publishing, all five record types, versions and ERC-721', async () => {
  const signers = Array.from({length:2}, () => {
    const wallet = Wallet.createRandom();
    return {address:wallet.address, key:wallet.privateKey};
  });
  const server = ganache.server({
    logging:{quiet:true}, chain:{chainId:19108108},
    wallet:{accounts:signers.map(({key}) => ({secretKey:key, balance:'0x3635c9adc5dea00000'}))},
  });
  await server.listen(0, '127.0.0.1');
  try {
    await exercise({first:'http://127.0.0.1:' + server.address().port, owner:signers[0], other:signers[1], chainId:19108108});
  } finally { await server.close(); }
});
