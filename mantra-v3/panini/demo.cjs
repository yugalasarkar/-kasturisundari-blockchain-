'use strict';

const { ethers, network } = require('hardhat');
const { rehearse } = require('./rehearsal.cjs');

async function main() {
  if (network.name !== 'hardhat') throw new Error('use the in-process lab network');
  const [legacy, relay, historic] = await ethers.getSigners();
  const { report } = await rehearse({ provider: ethers.provider, legacy, relay, historic: historic.address,
    afterSubmissions: () => network.provider.send('hardhat_mine', ['0x46']) });
  console.log(JSON.stringify(report, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
