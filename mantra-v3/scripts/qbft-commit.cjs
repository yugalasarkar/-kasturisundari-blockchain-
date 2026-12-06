'use strict';

const { decodeRlp, encodeRlp, toBeHex, getBytes, keccak256 } = require('ethers');

function scalar(value) { return BigInt(value) === 0n ? '0x' : toBeHex(value); }

function commitEvidence(block, { headerSelection = false } = {}) {
  const [vanity, validators, vote, round, seals] = decodeRlp(block.extraData);
  if (getBytes(vanity).length !== 32 || !Array.isArray(validators) ||
      (!headerSelection && validators.length !== 0) || !Array.isArray(vote) || vote.length !== 0 || !Array.isArray(seals)) {
    throw new Error('unsupported QBFT header');
  }
  const extra = encodeRlp([vanity, validators, [], round, []]);
  const header = [
    block.parentHash, block.sha3Uncles, block.miner, block.stateRoot, block.transactionsRoot, block.receiptsRoot,
    block.logsBloom, scalar(block.difficulty), scalar(block.number), scalar(block.gasLimit), scalar(block.gasUsed),
    scalar(block.timestamp), extra, block.mixHash, block.nonce,
  ];
  const optional = [
    ['baseFeePerGas', scalar], ['withdrawalsRoot'], ['blobGasUsed', scalar], ['excessBlobGas', scalar],
    ['parentBeaconBlockRoot'], ['requestsHash'], ['blockAccessListHash'], ['slotNumber', scalar],
  ];
  for (const [field, format] of optional) {
    if (block[field] == null) break;
    header.push(format ? format(block[field]) : block[field]);
  }
  const signed = encodeRlp(header);
  header[12] = encodeRlp([vanity, validators, [], '0x', []]);
  return { header: signed, blockHash: keccak256(encodeRlp(header)), validators, seals,
    round: round === '0x' ? 0n : BigInt(round) };
}

module.exports = { commitEvidence };
