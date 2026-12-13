'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { AbiCoder, Contract, JsonRpcProvider, Wallet, formatEther, parseEther, keccak256 } = require('ethers');
const { CorpusDisk, sequential } = require('./corpus-data.cjs');

const CODER = AbiCoder.defaultAbiCoder();
const RPC_URL = process.env.RPC_URL || 'https://rpc.yugala.org';
const ENGINE_ADDR = '0x74bb60cd6bd75eace4178ac7289cfeee0a50028b';
const FOUNDER_ADDR = '0xe01262D7D8E37c6BF36d6B52B2acf469B165a417';
const CORPUS_DIR = path.resolve(__dirname, '../out/akshara-narada');
const KEYSTORE_FILE = path.resolve(__dirname, '../miner-wallet/miner-keystore.json');
const PASSWORD_FILE = path.resolve(__dirname, '../miner-wallet/password.txt');

function solveNonce(seed, result, target) {
  let nonce = 0n;
  while (true) {
    const digest = BigInt(keccak256(CODER.encode(['bytes32', 'bytes32', 'uint64'], [seed, result, nonce])));
    if (digest <= target) return nonce;
    nonce += 1n;
  }
}

async function retry(fn, attempts = 5, ms = 2500) {
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i === attempts - 1) throw err;
      await delay(ms);
    }
  }
}

async function getGasPrice(provider) {
  try {
    const feeData = await provider.getFeeData();
    if (feeData && feeData.gasPrice && feeData.gasPrice > 0n) {
      return feeData.gasPrice;
    }
  } catch (_) {}
  try {
    const hex = await provider.send('eth_gasPrice', []);
    if (hex) return BigInt(hex);
  } catch (_) {}
  return 1000n;
}

async function main() {
  console.log('=== Proof of Rta: Automated First Mining Daemon ===');
  const provider = new JsonRpcProvider(RPC_URL, 108108, { staticNetwork: true });
  
  const keyJson = fs.readFileSync(KEYSTORE_FILE, 'utf8');
  const pass = fs.readFileSync(PASSWORD_FILE, 'utf8').trim();
  const rawWallet = await Wallet.fromEncryptedJson(keyJson, pass);
  const wallet = rawWallet.connect(provider);
  
  console.log('Miner Wallet Address:', wallet.address);
  console.log('Target Reward Recipient (Founder):', FOUNDER_ADDR);
  console.log('Mining Engine Address:', ENGINE_ADDR);

  const engineAbi = [
    'function forkBlock() view returns (uint256)',
    'function endBlock() view returns (uint256)',
    'function currentEpoch() view returns (uint256)',
    'function currentWindow() view returns (uint256 epoch, uint256 start, uint256 activeEnd, uint256 nextStart, uint256 tier, uint256 target, bool activeNow)',
    'function epochEnd(uint256) view returns (uint256)',
    'function budget(uint256) view returns (uint256)',
    'function bonds(address) view returns (uint128 amount, uint64 eligibleEpoch, uint64 unlockBlock)',
    'function bond() payable',
    'function challenge(uint256, address) view returns (tuple(bytes32 seed, bytes32 root, uint256 rounds, uint256 target, uint32 chunks, uint8 depth, uint32[4] indices))',
    'function verify(uint256, address, bytes32, uint64, tuple(bytes chunk, bytes32[] siblings)[4]) view returns (bool)',
    'function submit(uint256, bytes32, uint64, tuple(bytes chunk, bytes32[] siblings)[4])',
    'function weights(uint256, address) view returns (uint128)',
    'function claim(uint256)',
    'function rewardCredits(address) view returns (uint128 amount, uint128 checkpoint)',
    'function mintFulfilled() view returns (uint256)',
    'function withdrawRewards(address)',
    'function requestExit()',
    'function withdrawBond(address)'
  ];

  const engine = new Contract(ENGINE_ADDR, engineAbi, wallet);

  // 1. Wait for funds
  console.log('\n--- Step 1: Checking Miner Balance ---');
  console.log(`Waiting for transfer of at least 100 NILA to ${wallet.address}...`);
  let balance = 0n;
  while (true) {
    try {
      const b = await provider.getBalance(wallet.address);
      if (b !== null && b !== undefined) balance = b;
    } catch (_) {
      // transient RPC response ignore
    }
    if (balance >= parseEther('100')) {
      console.log(`\nFunds received! Balance: ${formatEther(balance)} NILA`);
      break;
    }
    process.stdout.write(`Current Balance: ${formatEther(balance)} NILA (polling every 3s...)\r`);
    await delay(3000);
  }

  // 2. Bond if not already bonded
  console.log('\n--- Step 2: Validator / Miner Bonding ---');
  let bondInfo = await retry(() => engine.bonds(wallet.address));
  if (bondInfo.amount === 0n) {
    console.log('Sending bond transaction (100 NILA)...');
    const gasPrice = await getGasPrice(provider);
    const tx = await engine.bond({ value: parseEther('100'), type: 0, gasPrice });
    console.log('Bond transaction submitted:', tx.hash);
    const receipt = await tx.wait();
    console.log('Bond confirmed in block:', receipt.blockNumber);
    bondInfo = await retry(() => engine.bonds(wallet.address));
  }
  
  const eligibleEpoch = Number(bondInfo.eligibleEpoch);
  console.log(`Bond active: ${formatEther(bondInfo.amount)} NILA. Eligible for Epoch: ${eligibleEpoch}`);

  // 3. Wait until eligible epoch becomes active
  console.log(`\n--- Step 3: Waiting for Eligible Epoch #${eligibleEpoch} ---`);
  const disk = new CorpusDisk(CORPUS_DIR);
  console.log('Corpus loaded:', disk.metadata().manifestHash, 'Root:', disk.metadata().root);

  while (true) {
    let win, blk;
    try {
      win = await engine.currentWindow();
      blk = await provider.getBlockNumber();
    } catch (e) {
      await delay(3000);
      continue;
    }

    const currEpoch = Number(win.epoch);
    const activeEnd = Number(win.activeEnd);

    if (currEpoch < eligibleEpoch) {
      console.log(`Current Block: ${blk} | Epoch: ${currEpoch} < Target Eligible: ${eligibleEpoch}. Waiting for next epoch...`);
      await delay(4000);
      continue;
    }

    if (currEpoch > eligibleEpoch) {
      console.log(`Note: Current Epoch is ${currEpoch} (Eligible was ${eligibleEpoch}). Mining for Epoch ${currEpoch}!`);
    }

    const targetEpoch = currEpoch;
    const isSubmitted = (await retry(() => engine.weights(targetEpoch, wallet.address))) > 0n;

    if (!isSubmitted) {
      if (!win.activeNow) {
        console.log(`Current Block: ${blk} | Epoch ${targetEpoch} not active yet or in wait window. Waiting...`);
        await delay(4000);
        continue;
      }

      console.log(`\n--- Step 4: Solving Challenge for Epoch #${targetEpoch} ---`);
      console.log(`Epoch ${targetEpoch} active until block ${activeEnd}. Current block: ${blk}`);
      
      const challenge = await retry(() => engine.challenge(targetEpoch, wallet.address));
      console.log('Challenge seed:', challenge.seed);
      console.log('Challenge rounds:', Number(challenge.rounds));
      console.log('PoW Target:', '0x' + challenge.target.toString(16));
      console.log('Corpus sample indices:', Array.from(challenge.indices));

      const samples = Array.from(challenge.indices, idx => disk.sample(Number(idx)));
      console.log('Extracted 4 Merkle samples from Narada corpus successfully.');

      console.log('Computing sequential hash...');
      const result = sequential(challenge.seed, Number(challenge.rounds));
      console.log('Sequential result:', result);

      console.log('Solving PoW nonce...');
      const startTime = Date.now();
      const nonce = solveNonce(challenge.seed, result, challenge.target);
      console.log(`Found valid nonce: ${nonce} in ${(Date.now() - startTime) / 1000}s`);

      console.log('Verifying proof locally against engine rules...');
      const valid = await retry(() => engine.verify(targetEpoch, wallet.address, result, nonce, samples));
      if (!valid) throw new Error('Local verification returned false! Aborting.');
      console.log('Verification: VALID!');

      console.log('Submitting proof to KasturiChain...');
      const submitGasPrice = await getGasPrice(provider);
      const submitTx = await engine.submit(targetEpoch, result, nonce, samples, { type: 0, gasPrice: submitGasPrice });
      console.log('Submit transaction submitted:', submitTx.hash);
      const submitReceipt = await submitTx.wait();
      console.log(`Proof confirmed on-chain in block ${submitReceipt.blockNumber}!`);
    } else {
      console.log(`Proof already submitted for Epoch #${targetEpoch}.`);
    }

    // 4. Wait for epoch to conclude
    const endBlock = Number(await retry(() => engine.epochEnd(targetEpoch)));
    console.log(`\n--- Step 5: Waiting for Epoch #${targetEpoch} to conclude at block ${endBlock} ---`);
    while (true) {
      let curBlk;
      try {
        curBlk = await provider.getBlockNumber();
      } catch (_) {
        await delay(2000);
        continue;
      }
      if (curBlk >= endBlock) break;
      const left = endBlock - curBlk;
      process.stdout.write(`Block ${curBlk}/${endBlock} (${left} blocks remaining, ~${left * 4}s)...\r`);
      await delay(4000);
    }
    console.log(`\nEpoch #${targetEpoch} concluded at block ${endBlock}!`);

    // 5. Claim reward
    console.log('\n--- Step 6: Claiming NILA Reward ---');
    const claimGasPrice = await getGasPrice(provider);
    const claimTx = await engine.claim(targetEpoch, { type: 0, gasPrice: claimGasPrice });
    console.log('Claim transaction submitted:', claimTx.hash);
    const claimReceipt = await claimTx.wait();
    console.log(`Reward claim confirmed on-chain in block ${claimReceipt.blockNumber}!`);

    console.log('Waiting for consensus reward processor to fulfill mint...');
    while (true) {
      const fulfilled = await retry(() => engine.mintFulfilled());
      const credit = await retry(() => engine.rewardCredits(wallet.address));
      if (fulfilled >= credit.checkpoint && credit.amount > 0n) {
        console.log(`Mint fulfilled by consensus! Fulfilled: ${formatEther(fulfilled)} NILA`);
        break;
      }
      await delay(3000);
    }

    // 6. Withdraw reward to Founder
    console.log(`\n--- Step 7: Withdrawing Rewards to Founder (${FOUNDER_ADDR}) ---`);
    const credit = await retry(() => engine.rewardCredits(wallet.address));
    console.log(`Reward Credit available: ${formatEther(credit.amount)} NILA`);

    const withdrawGasPrice = await getGasPrice(provider);
    const withdrawTx = await engine.withdrawRewards(FOUNDER_ADDR, { type: 0, gasPrice: withdrawGasPrice });
    console.log('Withdraw transaction submitted:', withdrawTx.hash);
    const withdrawReceipt = await withdrawTx.wait();
    console.log(`Withdrawal confirmed in block ${withdrawReceipt.blockNumber}!`);

    console.log('\n======================================================');
    console.log(`🎉 SUCCESS: First mining completed for Epoch #${targetEpoch}!`);
    console.log(`Newly Minted NILA: ~${formatEther(credit.amount)} NILA`);
    console.log(`Transferred directly to Founder: ${FOUNDER_ADDR}`);
    console.log('======================================================');
    break;
  }

  disk.close();
  provider.destroy();
}

main().catch(err => {
  console.error('Error executing mining:', err);
  process.exitCode = 1;
});
