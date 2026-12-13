'use strict';

const { blockId } = require('./continuation.cjs');
const { canonical, exactKeys, requireRule } = require('./format.cjs');
const { approve, verifyApproval } = require('./wallet.cjs');
const { PHASES, voteSubject, roundNumber, checkVote, verifyVotes } = require('./votes.cjs');

const MAX_FUTURE_ROUNDS = 16;

class Consensus {
  constructor(store, wallet, timeout, emptyPeriod = 0) {
    this.store = store;
    this.chain = store.chain;
    this.wallet = wallet;
    this.network = this.chain.plan.network;
    this.policy = this.chain.policy;
    requireRule(this.chain.plan.consensus === 'bft-v1' && this.policy.identities.has(wallet.address), 'CONSENSUS_POLICY');
    this.members = [...this.policy.identities.keys()].sort();
    this.timeout = timeout;
    this.emptyPeriod = emptyPeriod;
    this.reset();
  }

  reset() {
    this.height = String(this.chain.height + 1n);
    this.messages = new Map();
    this.previous = this.store.loadValidatorState(this.wallet.address);
    const saved = this.previous ? JSON.parse(this.previous) : null;
    this.state = saved?.height === this.height ? saved : {
      height: this.height, round: 0, locked: null, valid: null, outbox: [],
    };
    this.step = 'proposal';
    this.emptyAt = performance.now() + this.emptyPeriod;
    this.deadline = Math.max(this.clock(), this.emptyAt + this.timeout);
    for (const event of this.state.outbox) this.receive(event);
    for (const phase of ['precommit','prevote']) {
      if (this.state.outbox.some(message => message.phase === phase && message.round === String(this.state.round))) {
        this.step = phase;
        this.deadline = null;
        break;
      }
    }
  }

  clock() { return performance.now() + this.timeout + Math.min(this.timeout * 9, this.state.round * 100); }

  bucket(round) {
    if (!this.messages.has(round)) this.messages.set(round, { proposal: null, prevote: new Map(), precommit: new Map() });
    return this.messages.get(round);
  }

  proposer(round) {
    const index = (BigInt(this.height) - BigInt(this.chain.plan.height) + BigInt(round)) % BigInt(this.members.length);
    return this.members[Number(index)];
  }

  persist() {
    this.previous = this.store.saveValidatorState(this.wallet.address, this.state, this.previous);
  }

  receive(envelope) {
    const { phase } = envelope;
    requireRule(Object.hasOwn(PHASES, phase), 'BFT_PHASE');
    const fields = ['phase','network','height','round','id','signature'];
    if (phase === 'proposal') fields.push('block','validRound','proof');
    exactKeys(envelope, fields);
    if (envelope.height !== this.height) return;
    requireRule(envelope.network === this.network, 'BFT_NETWORK');
    const round = roundNumber(envelope.round);
    if (round < Math.max(0, this.state.round - MAX_FUTURE_ROUNDS) || round > this.state.round + MAX_FUTURE_ROUNDS) return;
    const bucket = this.bucket(round);
    const member = envelope.signature?.member;
    if (phase !== 'proposal') {
      if (bucket[phase].has(member)) return;
      checkVote(this.policy, envelope);
      bucket[phase].set(member, envelope);
      return;
    }
    if (bucket.proposal) return;
    requireRule(member === this.proposer(round) && envelope.block?.header?.network === this.network &&
      envelope.block.header.height === this.height && blockId(envelope.block.header) === envelope.id, 'BFT_PROPOSAL');
    const { id, validRound, block, proof } = envelope;
    verifyApproval(envelope.signature, this.policy.identities.get(member), PHASES.proposal,
      voteSubject(this.network, this.height, envelope.round, id, validRound));
    if (validRound === null) requireRule(proof === null, 'BFT_POLKA');
    else {
      requireRule(roundNumber(validRound) < round, 'BFT_POLKA');
      verifyVotes(this.policy, PHASES.prevote, voteSubject(this.network, this.height, validRound, id), proof);
    }
    requireRule(canonical(this.chain.propose(block.transactions)) === canonical(block), 'BLOCK_DIVERGENCE');
    bucket.proposal = envelope;
  }

  emit(phase, id, extras = {}) {
    const round = String(this.state.round);
    const previous = this.state.outbox.find(item => item.round === round && item.phase === phase);
    if (previous) return previous;
    const message = { phase, id, height: this.height, round, network: this.network, ...extras,
      signature: approve(this.wallet, PHASES[phase], voteSubject(this.network, this.height, round, id, extras.validRound)) };
    this.state.outbox.push(message);
    this.persist();
    this.receive(message);
    return message;
  }

  quorum(votes, id) {
    const matching = [...votes.values()].filter(message => message.id === id);
    if (matching.length < this.policy.threshold) return null;
    return matching.sort((a, b) => this.members.indexOf(a.signature.member) - this.members.indexOf(b.signature.member))
      .slice(0, this.policy.threshold).map(message => message.signature);
  }

  advance(round) {
    this.state.round = round;
    this.state.outbox = this.state.outbox.filter(item => Number(item.round) >= round - 2);
    for (const key of this.messages.keys()) if (key < round - MAX_FUTURE_ROUNDS) this.messages.delete(key);
    this.persist();
    this.step = 'proposal';
    this.deadline = Math.max(this.clock(), this.emptyAt + this.timeout);
  }

  tick() {
    this.store.status();
    if (this.height !== String(this.chain.height + 1n)) this.reset();
    for (const [round, bucket] of this.messages) {
      const proposed = bucket.proposal;
      const commit = proposed && this.quorum(bucket.precommit, proposed.id);
      if (commit) {
        const block = { block: proposed.block, certificate: { round: String(round), votes: commit } };
        this.store.ingest([block]);
        this.reset();
        return;
      }
    }

    const round = this.state.round;
    let future = round;
    for (const [number, bucket] of this.messages) {
      const authors = new Set([...bucket.prevote.keys(), ...bucket.precommit.keys()]);
      if (number > future && authors.size >= 2) future = number;
    }
    if (future > round) return this.advance(future);
    const bucket = this.bucket(round);
    if (this.step === 'proposal' && this.proposer(round) === this.wallet.address && !bucket.proposal) {
      const valid = this.state.valid;
      const pending = valid ? null : this.store.pendingInputs();
      if (valid || pending.length || performance.now() >= this.emptyAt) {
        const block = valid ? valid.block : this.chain.propose(pending);
        this.emit('proposal', blockId(block.header), { block, validRound: valid?.round ?? null, proof: valid?.proof ?? null });
      }
    }

    const proposed = bucket.proposal;
    if (this.step === 'proposal' && (proposed || performance.now() >= this.deadline)) {
      const lock = this.state.locked;
      const usable = proposed && (!lock || lock.id === proposed.id ||
        (proposed.validRound !== null && Number(lock.round) <= Number(proposed.validRound)));
      this.emit('prevote', usable ? proposed.id : null);
      this.step = 'prevote';
      this.deadline = null;
    }

    const proof = proposed && this.quorum(bucket.prevote, proposed.id);
    if (this.step !== 'proposal' && proof && this.state.valid?.round !== String(round)) {
      this.state.valid = { round: String(round), id: proposed.id, block: proposed.block, proof };
      this.persist();
    }

    if (this.step === 'prevote') {
      if (proof) {
        this.state.locked = { round: String(round), id: proposed.id };
        this.persist();
        this.emit('precommit', proposed.id);
        this.step = 'precommit';
        this.deadline = null;
      } else if (this.quorum(bucket.prevote, null) || (this.deadline !== null && performance.now() >= this.deadline)) {
        this.emit('precommit', null);
        this.step = 'precommit';
        this.deadline = null;
      } else if (bucket.prevote.size >= this.policy.threshold && this.deadline === null) this.deadline = this.clock();
    }

    if (this.step === 'precommit') {
      if (this.deadline !== null && performance.now() >= this.deadline) this.advance(round + 1);
      else if (bucket.precommit.size >= this.policy.threshold && this.deadline === null) this.deadline = this.clock();
    }
  }
}

module.exports = { Consensus };
