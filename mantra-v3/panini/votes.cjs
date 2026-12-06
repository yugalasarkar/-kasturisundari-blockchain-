'use strict';

const { digest, exactKeys, HASH, requireRule, uint } = require('./format.cjs');
const { verifyApproval } = require('./wallet.cjs');

const PHASES = { proposal: 'BFT_PROPOSAL', prevote: 'BFT_PREVOTE', precommit: 'BFT_PRECOMMIT' };

function voteSubject(network, height, round, id, validRound = null) {
  return digest('Mantra/BFT/message/v1', { network, height, round, id, validRound });
}

function roundNumber(round) { return Number(uint(round, 65535n)); }

function verifyVotes(policy, phase, subject, approvals) {
  requireRule(Array.isArray(approvals) && approvals.length === policy.threshold, 'QUORUM_THRESHOLD');
  const seen = new Set();
  for (const signature of approvals) {
    const keys = policy.identities.get(signature?.member);
    requireRule(keys && !seen.has(signature.member), 'QUORUM_VOTER');
    verifyApproval(signature, keys, phase, subject);
    seen.add(signature.member);
  }
}

function checkVote(policy, { network, height, round, id, phase, signature }) {
  roundNumber(round);
  requireRule(id === null || (typeof id === 'string' && HASH.test(id)), 'BFT_BLOCK_ID');
  const keys = policy.identities.get(signature?.member);
  requireRule(keys, 'QUORUM_VOTER');
  verifyApproval(signature, keys, PHASES[phase], voteSubject(network, height, round, id));
}

function verifyRoundCommit(policy, header, id, certificate) {
  exactKeys(certificate, ['round','votes']);
  roundNumber(certificate.round);
  verifyVotes(policy, PHASES.precommit, voteSubject(header.network, header.height, certificate.round, id), certificate.votes);
}

module.exports = { PHASES, voteSubject, roundNumber, checkVote, verifyVotes, verifyRoundCommit };
